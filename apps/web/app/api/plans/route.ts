import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../lib/session';
import { refuseUnboundWrite, refuseAccountMismatch } from '../../../lib/expectedAccount';
import { DIRECT_PLAN_SCHEDULING_MODE } from '../../../lib/plannedActivitySchedulingMode';
import { beginTransaction, carryGoalActivityPersonToPlan, createPlannedActivity, listPlannedActivities, getPlannedActivityForOwner, getGuestConversionRedemption, claimGuestConversionToken, fillGuestConversionRedemption, getPlanCreationClaim, claimPlanCreation, fillPlanCreationClaim, linkGoalActivityToPlannedActivity, linkedGoalActivityIdsForPlan, findIdenticalUpcomingPlan, releasePlanCreationClaim, TransactionRollbackError, lockGoalParentLifecycleForPlanning, lockLinkedPeopleForGoalActivities, materializeGoalActivityRhythmOccurrence, getUserById, getSavedPersonForOwner } from '../../../lib/db';
import { isMyPeopleServerEnabled } from '../../../lib/myPeopleGate';
import { parseJsonObject } from '../../../lib/request';
import { verifyGuestStateToken, hashGuestConversionToken } from '../../../lib/guestState';
import { parseEventLocationSnapshot } from '../../../lib/plansRequest';
import { getActivityProfileById } from '../../../../../packages/recommendation/src/personalizedTasks';
import { getDatePartsInTimezone } from '../../../lib/timezone';
import { findBlockingPlanForRange } from '../../../lib/planMove';
import { describeFirstBlockingPlanForRange, parseOverlapPolicy, PLAN_OVERLAP_CODE, type PlanOverlapConflict } from '../../../lib/findATimeConstraints';
import { markNotApplied } from '../../../lib/writeOutcomeContract';
import { SchedulingEligibilityError, SCHEDULING_ELIGIBILITY_STATUS_BY_CODE, materializeFailureToSchedulingEligibilityError, goalActivityNotAvailableError, goalNotActiveError } from '../../../lib/schedulingEligibilityError';

const MIN_PLAN_DURATION_MINUTES = 15;
const MAX_PLAN_DURATION_MINUTES = 360;
const DURATION_TOLERANCE_MINUTES = 1;
const VALID_MATCH_LABELS = new Set(['Best Match', 'Good Match']);
const VALID_WINDOW_TYPES = new Set(['BRAHMA', 'ABHIJIT', 'RAHU_KALAM', 'GULIKA', 'YAMA', 'NEUTRAL']);

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseScore(value: unknown): number | null {
  if (value == null) return null;
  const score = Math.round(Number(value));
  if (!Number.isFinite(score) || score < 0 || score > 100) return null;
  return score;
}

function cleanString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function parseMatchLabel(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return VALID_MATCH_LABELS.has(trimmed) ? trimmed : '';
}

function parseWindowType(value: unknown): string {
  if (value == null) return 'NEUTRAL';
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().toUpperCase();
  return VALID_WINDOW_TYPES.has(trimmed) ? trimmed : '';
}

/** E2E Journey Coverage V1.1 (brief section 4) -- a short, bounded poll
 * for the guest-conversion claim's WINNER to finish
 * createPlannedActivity + fillGuestConversionRedemption, closing the real
 * race a single immediate re-check missed. Five checks, 100ms apart
 * (~500ms worst case, far under any request timeout) -- deliberately not
 * a distributed lock, just enough real time for a genuinely fast concurrent
 * write to land. */
async function awaitGuestConversionFill(tokenHash: string, userId: string) {
  for (let attempt = 0; attempt < 5; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const redemption = await getGuestConversionRedemption(tokenHash);
    if (redemption?.plannedActivityId) {
      const plan = await getPlannedActivityForOwner(userId, redemption.plannedActivityId);
      if (plan) return plan;
    }
  }
  return null;
}

const MAX_CLIENT_REQUEST_ID_LENGTH = 200;

function parseCalendarUrl(value: unknown): string | null {
  const trimmed = cleanString(value, 2000);
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && url.hostname === 'calendar.google.com' && url.pathname === '/calendar/render'
      ? url.toString()
      : '';
  } catch {
    return '';
  }
}

// Event Location Plan Persistence V1: `parseEventLocationSnapshot` moved to
// lib/plansRequest.ts (imported above) -- Next's route modules may only
// export HTTP handlers, and this needs to be unit-testable without a live
// server/DB, same reasoning as muhurthamSearchRequest.ts's own extraction.

export async function GET(req: NextRequest) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });

  const plans = await listPlannedActivities(session.userId);
  return NextResponse.json(plans);
}


/** AURA-HPG5-V2-I1 -- internal control flow only: thrown inside the
 * transaction so the existing catch ROLLBACKs (nothing written, no goal link). */
class PlanOverlapRejection extends Error {
  constructor(readonly conflict: PlanOverlapConflict | null) {
    super('That time overlaps another plan.');
  }
}

export async function POST(req: NextRequest) {
  // AURA-ANDROID-REL-04 IR-01 (R2) -- plan creation REQUIRES the account the
  // user acted under: unbound (out-of-date client) -> retryable 503 before
  // authentication; another account's session -> 409. Nothing is read or
  // written in either case. The session stays the only authorization.
  const unbound = refuseUnboundWrite(req);
  if (unbound) return unbound;
  const session = await getSessionFromRequest(req, { enforceExpectedAccount: false }); // compared below: 409 (route-level guard)
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  const accountMismatch = refuseAccountMismatch(req, session.userId); // attested by accountMismatchResponse
  if (accountMismatch) return accountMismatch;

  // AURA-PLAN-WRITE-01 -- a refusal is attested not-applied (lib/writeOutcomeContract.ts) only while THIS request
  // has written nothing. The guest-conversion claim is the one write made BEFORE the save transaction
  // (autocommit): once it is written, no later refusal of this request is attested. The clientRequestId
  // claim is made INSIDE the save transaction, so a refusal there rolls it back with everything else; those
  // refusals are attested only after a SUCCESSFUL rollback (TransactionRollbackError otherwise).
  let claimWritten = false;
  const rejectBeforeWrite = (res: NextResponse) => (claimWritten ? res : markNotApplied(res));

  const body = await parseJsonObject(req);
  if (!body) return rejectBeforeWrite(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));

  // Recipient Conversion V1 Hardening (brief section 10) -- an OPTIONAL
  // idempotency key. Only the guest-conversion save path ever sends this;
  // every other caller (PlanWithAuraView, Muhurtham Finder, My Day) is
  // completely unaffected. Re-verified here (not just shape-checked) so an
  // arbitrary client string can never be used to manipulate the claim.
  const guestConversionToken = typeof body?.guestConversionToken === 'string' ? body.guestConversionToken : undefined;
  let guestConversionTokenHash: string | undefined;
  if (guestConversionToken) {
    if (!verifyGuestStateToken(guestConversionToken)) {
      return rejectBeforeWrite(NextResponse.json({ error: 'That guest session is no longer valid.' }, { status: 400 }));
    }
    guestConversionTokenHash = hashGuestConversionToken(guestConversionToken);

    const existing = await getGuestConversionRedemption(guestConversionTokenHash);
    if (existing?.plannedActivityId) {
      // Idempotent replay -- a double-click, a duplicate verification, a
      // refresh after a successful save, etc. Return the ALREADY-created
      // Plan rather than validating/creating a second one.
      const existingPlan = await getPlannedActivityForOwner(session.userId, existing.plannedActivityId);
      if (existingPlan) return NextResponse.json(existingPlan);
      // The referenced Plan is somehow gone -- fall through and create a
      // fresh one rather than returning a dead end.
    } else if (existing) {
      // E2E Journey Coverage V1.1 (brief section 4) -- someone else already
      // claimed this token but hasn't finished filling it in yet (a
      // concurrent request from the same code-entry/magic-link double-fire).
      // Wait for them rather than immediately creating a second Plan.
      const filled = await awaitGuestConversionFill(guestConversionTokenHash, session.userId);
      if (filled) return NextResponse.json(filled);
      // Still unfilled after the bounded wait -- an orphaned claim from a
      // genuinely failed prior attempt. Falls through and creates a fresh
      // Plan rather than blocking the user's save forever.
    } else {
      const claimed = await claimGuestConversionToken(guestConversionTokenHash, session.userId);
      if (claimed) claimWritten = true;
      if (!claimed) {
        // Lost a genuine sub-second race to a concurrent request from the
        // same user. Previously this checked ONCE immediately and gave up
        // -- under real concurrency the winner rarely finishes
        // createPlannedActivity + fillGuestConversionRedemption that fast,
        // so the loser almost always created its own duplicate Plan
        // (reproduced live: 5 simultaneous requests for one token produced
        // 3 distinct Plans). A short bounded wait for the winner closes
        // this without becoming a distributed lock.
        const filled = await awaitGuestConversionFill(guestConversionTokenHash, session.userId);
        if (filled) return NextResponse.json(filled);
      }
    }
  }

  // Intentional Day Builder V1 (brief section 20) -- a SECOND, independent
  // OPTIONAL idempotency key alongside guestConversionToken above (a
  // caller could in principle send either, never both -- Day Builder's
  // Add action is not part of the guest-conversion flow). Unlike a guest
  // token, a clientRequestId needs no signature verification: it carries
  // no claim of prior entitlement, it only deduplicates THIS authenticated
  // user's own repeated request (a double-tap, a duplicate render), so
  // ownership is already guaranteed by session.userId.
  const clientRequestId = typeof body?.clientRequestId === 'string' ? body.clientRequestId.trim() : undefined;
  if (clientRequestId && clientRequestId.length > MAX_CLIENT_REQUEST_ID_LENGTH) {
    return rejectBeforeWrite(NextResponse.json({ error: `clientRequestId must be ${MAX_CLIENT_REQUEST_ID_LENGTH} characters or fewer.` }, { status: 400 }));
  }
  // AURA-PLAN-WRITE-01 (F3/F4) -- the clientRequestId is the identity of ONE save action. It is claimed,
  // and a replay is recognised, INSIDE the save transaction below (after the per-user schedule lock), so
  // a refusal rolls the claim back with everything else and a concurrent duplicate waits for the first.

  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  const plannedStartAt = parseDate(body?.plannedStartAt);
  const plannedEndAt = parseDate(body?.plannedEndAt);
  const durationMinutes = Number(body?.durationMinutes);
  const status = typeof body?.status === 'string' ? body.status : 'UPCOMING';
  const score = parseScore(body?.score);
  const activityType = cleanString(body?.activityType, 200) ?? title;
  const icon = cleanString(body?.icon, 40);
  const windowType = parseWindowType(body?.windowType);
  const windowLabel = cleanString(body?.windowLabel, 120);
  const matchLabel = parseMatchLabel(body?.matchLabel);
  const recommendation = cleanString(body?.recommendation, 2000);
  const calendarUrl = parseCalendarUrl(body?.calendarUrl);
  const eventLocationSnapshot = parseEventLocationSnapshot(body?.eventLocation);

  // Planned Activity Canonical Identity Propagation V1 -- activityId is
  // UNTRUSTED client input, optional. Absent/null/empty -> persist NULL
  // (the legitimate, expected value for free-text/custom Plans -- never
  // treated as an error). Present -> must resolve to a REAL, current
  // FULL_ACTIVITY_CATALOG entry via an exact-id lookup (no alias/title/
  // fuzzy matching); an unknown id is rejected outright rather than
  // silently dropped to NULL or persisted unvalidated. `title` is NEVER
  // required to match the resolved activity's own catalog title -- a Plan's
  // title is what the user specifically intends to do; activityId is only
  // what KIND of activity it is (same discipline as C2's HabitLog.activityId,
  // apps/web/app/api/habit-logs/route.ts).
  const activityId = body?.activityId;
  let validatedActivityId: string | null = null;
  if (typeof activityId === 'string' && activityId.trim()) {
    const activity = getActivityProfileById(activityId.trim());
    if (!activity) {
      return rejectBeforeWrite(NextResponse.json({ error: 'Unknown activity.' }, { status: 400 }));
    }
    validatedActivityId = activity.id;
  }

  // HPG2 -- goalActivityId is UNTRUSTED client input, optional, and a
  // COMPLETELY SEPARATE identity space from activityId above: activityId
  // is a static, non-user-scoped catalog entry (packages/recommendation/
  // src/personalizedTasks.ts, no ownership concept at all); goalActivityId
  // is a real, per-user-owned "GoalActivity" database row. The two are
  // never interchangeable and this route never treats one as the other.
  // Only a well-formed string is accepted here -- the actual
  // existence/ownership/eligibility check happens atomically, inside the
  // transaction below, via the SAME linkGoalActivityToPlannedActivity this
  // app's Day Constructor acceptance path already relies on (db.ts) --
  // never a separate pre-check (that would be a TOCTOU race) and never by
  // matching this request's own `title` against any GoalActivity's title.
  const goalActivityId = typeof body?.goalActivityId === 'string' && body.goalActivityId.trim() ? body.goalActivityId.trim() : null;

  // AURA-HPG5-V2-I1 -- OPTIONAL, opt-in overlap enforcement. Absent (or
  // 'ALLOW') keeps the S2 contract exactly: an explicit manual overlap stays
  // allowed for every existing caller. 'REJECT_ACTIVE_OVERLAP' is sent by
  // Find a Time's "Use this time" so a stale recommendation can never be
  // saved silently; the client re-sends 'ALLOW' only after the user
  // explicitly chooses "Save anyway".
  const overlapPolicy = parseOverlapPolicy(body?.overlapPolicy);
  if (!overlapPolicy) {
    return rejectBeforeWrite(NextResponse.json({ error: 'overlapPolicy must be ALLOW or REJECT_ACTIVE_OVERLAP.' }, { status: 400 }));
  }

  if (!title || title.length > 200) return rejectBeforeWrite(NextResponse.json({ error: 'A title of up to 200 characters is required.' }, { status: 400 }));
  if (!plannedStartAt || !plannedEndAt || plannedEndAt <= plannedStartAt) {
    return rejectBeforeWrite(NextResponse.json({ error: 'Valid plannedStartAt and plannedEndAt values are required.' }, { status: 400 }));
  }
  if (!Number.isFinite(durationMinutes) || durationMinutes < MIN_PLAN_DURATION_MINUTES || durationMinutes > MAX_PLAN_DURATION_MINUTES) {
    return rejectBeforeWrite(NextResponse.json({ error: `durationMinutes must be between ${MIN_PLAN_DURATION_MINUTES} and ${MAX_PLAN_DURATION_MINUTES}.` }, { status: 400 }));
  }
  const timestampDurationMinutes = Math.round((plannedEndAt.getTime() - plannedStartAt.getTime()) / 60000);
  if (Math.abs(timestampDurationMinutes - durationMinutes) > DURATION_TOLERANCE_MINUTES) {
    return rejectBeforeWrite(NextResponse.json({ error: 'durationMinutes must match the planned start and end times.' }, { status: 400 }));
  }
  if (status !== 'UPCOMING') {
    return rejectBeforeWrite(NextResponse.json({ error: 'New plans must be created as upcoming.' }, { status: 400 }));
  }
  if (matchLabel === '') {
    return rejectBeforeWrite(NextResponse.json({ error: 'matchLabel must be Best Match or Good Match.' }, { status: 400 }));
  }
  if (!windowType) {
    return rejectBeforeWrite(NextResponse.json({ error: 'windowType must be a known Panchang window type.' }, { status: 400 }));
  }
  if (calendarUrl === '') {
    return rejectBeforeWrite(NextResponse.json({ error: 'calendarUrl must be a Google Calendar render URL.' }, { status: 400 }));
  }
  if (!eventLocationSnapshot.ok) {
    return rejectBeforeWrite(NextResponse.json({ error: eventLocationSnapshot.error }, { status: 400 }));
  }

  // AURA-MP-1 -- OPTIONAL My People link. Honoured ONLY while My People is
  // enabled (ignored, never written, when it is off). Must be the signed-in
  // user's own person: another user's id behaves exactly like an unknown one
  // (404). createPlannedActivity's INSERT additionally re-checks ownership
  // in SQL, so a cross-owner link can never be persisted.
  let savedPersonId: string | null = null;
  if (isMyPeopleServerEnabled() && typeof body?.savedPersonId === 'string' && body.savedPersonId.trim()) {
    const person = await getSavedPersonForOwner(session.userId, body.savedPersonId.trim());
    if (!person) return rejectBeforeWrite(NextResponse.json({ error: 'Person not found.' }, { status: 404 }));
    savedPersonId = person.id;
  }

  // HPG3-A2 -- cheap, pre-transaction gathering (same discipline as every
  // other validation above): a goalActivityId write may need to route
  // through materializeGoalActivityRhythmOccurrence, which requires the
  // owning user's timezone to derive the candidate local day. Only fetched
  // when actually needed -- the common, non-Goal-linked path is
  // unaffected. Same null-check precedent as persistAcceptedConstructedDay
  // (dayConstructorAcceptancePersistence.ts) for the identical lookup.
  const user = goalActivityId ? await getUserById(session.userId) : null;
  if (goalActivityId && !user) {
    return NextResponse.json({ error: 'Could not resolve the authenticated user.' }, { status: 500 });
  }

  // Schedule write consistency S2 -- this ordinary/manual writer takes the SAME per-user, transaction-scoped advisory
  // lock Constructor acceptance, Move and Recomposition acceptance take, and inserts inside that transaction, so a manual
  // write and an Aura automatic write for one user cannot make their write decisions concurrently. The lock only
  // SERIALIZES writers: no overlap check is added here, and an explicit manual overlap stays allowed. The lock identity is
  // the authenticated session's user, never anything the request supplies; it is released automatically at COMMIT/ROLLBACK.
  const client = await beginTransaction();
  let plan!: Awaited<ReturnType<typeof createPlannedActivity>>;
  // AURA-PLAN-WRITE-01 (F3/F4) -- a save that is a REPLAY of an earlier one, or that this request identity
  // refuses, writes nothing: it is decided inside the transaction (after the lock), COMMITted (nothing to
  // commit) and answered only after the transaction has ended, like every other outcome.
  let replayOf: Awaited<ReturnType<typeof createPlannedActivity>> | null = null;
  let identityRefusal: { code: 'PLAN_REQUEST_REUSED' | 'PLAN_REQUEST_SUPERSEDED'; error: string; planStatus?: 'REMOVED' } | null = null;
  let discard: Error | undefined;
  try {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`day-constructor-accept:${session.userId}`]);
    // A replay is recognised BEFORE the overlap and goal-link checks (its own plan would otherwise conflict
    // with it). Same request = same title, start, end, catalog activity and goal link as the plan it produced.
    const sameRequestAs = async (existing: { id: string; title: string; plannedStartAt: Date | string; plannedEndAt: Date | string; activityId?: string | null }) => {
      if (existing.title.toLowerCase() !== title.toLowerCase()) return false;
      if (new Date(existing.plannedStartAt).getTime() !== plannedStartAt.getTime() || new Date(existing.plannedEndAt).getTime() !== plannedEndAt.getTime()) return false;
      if ((existing.activityId ?? null) !== validatedActivityId) return false;
      const linked = await linkedGoalActivityIdsForPlan(session.userId, existing.id, client);
      return goalActivityId ? linked.has(goalActivityId) : linked.size === 0;
    };
    let claimToFill = false;
    if (clientRequestId) {
      const claim = await getPlanCreationClaim(session.userId, clientRequestId, client);
      const prior = claim?.plannedActivityId ? await getPlannedActivityForOwner(session.userId, claim.plannedActivityId, client) : null;
      if (prior && !(await sameRequestAs(prior))) {
        identityRefusal = { code: 'PLAN_REQUEST_REUSED', error: 'This save was already used for a different plan. Nothing was changed.' };
      } else if (prior) {
        // The established replay contract (planStatusPreservationDb): the SAME plan, in its CURRENT persisted
        // status -- a cancelled / skipped / completed / moved plan is never recreated or changed. The client
        // (lib/planWriteOutcome.ts sendPlanSave) never reports a non-UPCOMING replay as newly scheduled.
        replayOf = prior;
      } else if (claim) {
        // AURA-PLAN-WRITE-01 (removal tombstone) -- an UNLINKED claim is the identity of a plan that was explicitly
        // removed (deletePlannedActivity unlinks its claims, then deletes it, under this same per-user lock). A
        // replay of that identity is refused and never recreates the plan; scheduling it again is a NEW identity
        // (lib/planWriteOutcome.ts: the client ends this identity on PLAN_REQUEST_SUPERSEDED). This route never
        // leaves an unlinked claim of its own at rest (a claim is filled, released or rolled back in its own
        // transaction), so a pre-I1 orphan is the only other case: refused alike, nothing written.
        identityRefusal = { code: 'PLAN_REQUEST_SUPERSEDED', planStatus: 'REMOVED', error: 'This plan was already removed. Nothing was changed.' };
      } else {
        // No claim yet: this request claims it in THIS transaction.
        await claimPlanCreation(session.userId, clientRequestId, client);
        claimToFill = true;
      }
    }
    // Only a replay of THIS identity skips the overlap / goal-link checks. A keyless save, or a new identity,
    // takes the established path unchanged: the overlap check first (an identical upcoming plan blocks it under
    // REJECT_ACTIVE_OVERLAP), then createPlannedActivity's exact-payload soft-dedup. `identical` is looked up
    // only to tell whether that soft-dedup returned ANOTHER request's plan (see below).
    const identical = claimToFill ? await findIdenticalUpcomingPlan(session.userId, title, plannedStartAt, plannedEndAt, client) : null;
    if (!replayOf && !identityRefusal) {
      if (overlapPolicy === 'REJECT_ACTIVE_OVERLAP') {
        const overlapNow = new Date();
        if (await findBlockingPlanForRange(client, session.userId, [], plannedStartAt, plannedEndAt, overlapNow)) {
          const conflict = await describeFirstBlockingPlanForRange(client, session.userId, plannedStartAt, plannedEndAt, overlapNow);
          throw new PlanOverlapRejection(conflict);
        }
      }
      plan = await createPlannedActivity({
        userId: session.userId,
        title,
        activityType,
        icon,
        plannedStartAt,
        plannedEndAt,
        durationMinutes,
        windowType,
        windowLabel,
        matchLabel,
        score,
        recommendation,
        calendarUrl,
        eventTimezone: eventLocationSnapshot.eventTimezone,
        eventLocationName: eventLocationSnapshot.eventLocationName,
        activityId: validatedActivityId,
        savedPersonId,
        // F1: a direct plan is an explicit exact-time choice made outside the Constructor's flexible-placement flow.
        // Server constant, never read from the request body -- a client cannot grant recomposition permission.
        schedulingMode: DIRECT_PLAN_SCHEDULING_MODE,
      }, client);
      // HPG2 -- same transaction, same client, immediately after the Plan
      // insert that just happened: the exact pattern Day Constructor
      // acceptance already uses (dayConstructorAcceptancePersistence.ts).
      // AURA-MP-4 -- the linked rhythm's person is locked first (person -> rhythm
      // -> plan, the order a person DELETE uses); a no-op without a Goal link.
      await lockLinkedPeopleForGoalActivities(session.userId, goalActivityId ? [goalActivityId] : [], client);
      if (goalActivityId) {
        // HPG2 P0 fix -- Goal LIFECYCLE authorization, the same boundary Day
        // Constructor acceptance already enforces (dayConstructorAcceptancePersistence.ts,
        // lockGoalParentLifecycleForPlanning's own doc comment, db.ts): archiving
        // a Goal revokes its authority to produce NEW Goal-derived planning
        // state, so this must be checked -- on the SAME transaction client,
        // taking the SAME `FOR SHARE OF g` lock -- before the link write below,
        // not just left to linkGoalActivityToPlannedActivity's own WHERE clause
        // (which only ever looks at the GoalActivity row, never its parent
        // Goal). A GoalActivity this user doesn't own is simply absent from
        // `owned` -- unaffected, falls through to the existing fail-closed
        // ownership rejection at the link call below, exactly as before.
        const lifecycle = await lockGoalParentLifecycleForPlanning(session.userId, [goalActivityId], client);
        if (lifecycle.owned.has(goalActivityId) && !lifecycle.active.has(goalActivityId)) {
          throw goalNotActiveError();
        }
        // HPG3-A2 -- tried FIRST, the EXACT SAME ordering pattern
        // dayConstructorAcceptancePersistence.ts's own write loop already
        // established: a pure, side-effect-free read (`NOT_RHYTHM_ELIGIBLE`)
        // for any GoalActivity whose rhythmKind isn't N_PER_WEEK -- the
        // common, finite case, where this falls straight through to the
        // EXISTING, UNMODIFIED linkGoalActivityToPlannedActivity below,
        // which alone still owns every NONE/first-link/CANCELLED-or-
        // SKIPPED-relink case exactly as before A2 (the finite "once ever"
        // legacy path, and its completion/progress contract, are untouched
        // -- this is what keeps a finite GoalActivity finite, never
        // silently made indefinitely repeatable). For an N_PER_WEEK
        // GoalActivity this is also what applies the new daily cap (when
        // its own dailyFrequencyKind resolves to ONCE_PER_DAY) alongside
        // the existing weekly one -- both gates live inside this one
        // function, never duplicated here.
        const planningLocalDate = getDatePartsInTimezone(user!.timezone, plannedStartAt).dateStr;
        const materialized = await materializeGoalActivityRhythmOccurrence(session.userId, goalActivityId, plan.id, plannedStartAt, planningLocalDate, user!.timezone, client);
        if (!materialized.ok && materialized.reason !== 'NOT_RHYTHM_ELIGIBLE') {
          // A genuine Rhythm-specific refusal (live UPCOMING commitment,
          // weekly capacity exhausted, daily cap already met, or an
          // unresolved legacy attribution conflict) -- never fall through
          // to the legacy link below, which would refuse for the exact same
          // underlying reason anyway. Same all-or-nothing contract as every
          // other link failure in this route: the outer catch below ROLLBACKs
          // the whole transaction (this Plan insert included).
          // HPG3-A3a -- a typed, specific SchedulingEligibilityError instead
          // of a flat 'GOAL_ACTIVITY_LINK_FAILED' string, so the caller can
          // finally tell daily/weekly/legacy-attribution refusals apart.
          throw materializeFailureToSchedulingEligibilityError(materialized.reason);
        }
        if (!materialized.ok) {
          // NOT_RHYTHM_ELIGIBLE -- finite (NONE) or no Rhythm policy at all.
          // linkGoalActivityToPlannedActivity itself enforces ownership
          // (userId), non-DISMISSED, and the established eligibility rule
          // (currently unlinked, or linked only to a CANCELLED/SKIPPED
          // plan) -- one atomic conditional UPDATE, no separate
          // check-then-act. `false` means the id doesn't exist, isn't this
          // user's, is DISMISSED, or already retains a live link to a
          // DIFFERENT plan -- fails the WHOLE request closed (no orphan,
          // unlinked PlannedActivity silently created instead of the
          // Goal-linked one the caller explicitly asked for).
          const linked = await linkGoalActivityToPlannedActivity(session.userId, goalActivityId, plan.id, client);
          if (!linked) throw goalActivityNotAvailableError();
        }
        // AURA-MP-4 -- a plan for a person-linked rhythm keeps that person.
        const carried = await carryGoalActivityPersonToPlan(session.userId, goalActivityId, plan.id, client);
        if (carried) plan = carried; // AURA-MP-4-R1 (F2): respond with the persisted association
      }
      // createPlannedActivity's soft-dedup may still return an identical plan that is NOT this request (another
      // goal link / activity): the identity is then not bound to it (released), so an exact retry of this
      // request takes this same path again instead of being refused as a different request.
      if (claimToFill && identical && plan.id === identical.id) await releasePlanCreationClaim(session.userId, clientRequestId!, client);
      else if (claimToFill) await fillPlanCreationClaim(session.userId, clientRequestId!, plan.id, client);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch((rollbackErr: unknown) => { discard = new TransactionRollbackError(err, rollbackErr); });
    // AURA-PLAN-WRITE-01 -- a refusal is answered only after a SUCCESSFUL rollback (the claim included), and is
    // attested not-applied only then -- and only while this request wrote nothing before the transaction (a
    // guest-conversion claim). A failed ROLLBACK is a TransactionRollbackError: unattested 500, connection discarded.
    if (discard) throw discard;
    const attest = (res: NextResponse) => (claimWritten ? res : markNotApplied(res));
    if (err instanceof PlanOverlapRejection) {
      return attest(NextResponse.json({ error: 'That time overlaps another plan.', code: PLAN_OVERLAP_CODE, ...(err.conflict ? { conflict: err.conflict } : {}) }, { status: 409 }));
    }
    if (err instanceof SchedulingEligibilityError) {
      return attest(NextResponse.json({ error: err.message, code: err.code }, { status: SCHEDULING_ELIGIBILITY_STATUS_BY_CODE[err.code] }));
    }
    throw err;
  } finally {
    client.release(discard);
  }
  if (identityRefusal) {
    return rejectBeforeWrite(NextResponse.json({ error: identityRefusal.error, code: identityRefusal.code, ...(identityRefusal.planStatus ? { planStatus: identityRefusal.planStatus } : {}) }, { status: 409 }));
  }
  if (replayOf) plan = replayOf;

  if (guestConversionTokenHash) {
    await fillGuestConversionRedemption(guestConversionTokenHash, plan.id);
  }

  return NextResponse.json(plan);
}
