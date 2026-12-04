// HPG3-A3a -- live-database proof of the consistent, typed scheduling
// eligibility error contract across all three Goal-linked write paths:
// POST /api/plans, Day Constructor acceptance, and Move. Every instant is a
// fixed offset from one anchor (12:00 IST on a Tuesday), same convention as
// test/goalActivityDailyOccurrenceEligibilityDb.test.ts.
//
// AURA-CI-07 -- the anchor was the hard-coded 2026-12-15T06:30Z, which Move
// (future destinations only) would have rejected from that date. It is now
// the Tuesday two weeks after the shared lifecycleFixtureCalendar Monday
// (always >= 28 days ahead): still a Tuesday, still 14 days after the HPG3-A2
// file's own anchor, offsets 0..+3 days within one Monday-start week. Set
// LIFECYCLE_FIXTURE_REFERENCE_NOW to simulate a run date.
// Run with: npx ts-node test/schedulingEligibilityErrorContractDb.test.ts
import { POST as plansRoute } from '../apps/web/app/api/plans/route';
import { boundHeaders } from './rel04BoundTestHeaders';
import { POST as acceptRoute } from '../apps/web/app/api/day-constructor/accept/route';
import {
  upsertUserByEmail,
  createGoalWithActivities,
  addGoalActivity,
  archiveGoal,
  beginTransaction,
  logPlannedActivity,
  deletePlannedActivity,
} from '../apps/web/lib/db';

import { movePlannedActivity, MovePlanError } from '../apps/web/lib/planMove';
import { persistAcceptedConstructedDay } from '../apps/web/lib/dayConstructorAcceptancePersistence';
import type { AcceptConstructedDayRequest } from '../apps/web/lib/dayConstructorAcceptance';
import { signPreviewItem } from '../apps/web/lib/dayConstructorPreviewIntegrity';
import { parseAcceptResponseBody } from '../apps/web/lib/acceptConstructedDay';
import { classifyAcceptanceUiState } from '../apps/web/lib/dayPlanAcceptancePresentation';
import { fixtureAnchorMonday, addCivilDays, realClockReferenceForFixture } from './lifecycleFixtureCalendar';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';

let allPassed = true;
function check(label: string, condition: boolean) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const TZ = 'Asia/Kolkata';

function req(tok: string | null, body: Record<string, unknown>): any {
  return {
    cookies: { get: (n: string) => (tok && n === TEST_SESSION_COOKIE ? { value: tok } : undefined) },
    headers: boundHeaders(tok),
    nextUrl: new URL('http://localhost/api/plans'),
    json: async () => body,
  };
}

async function sql(t: string, p: unknown[] = []): Promise<any[]> {
  const c = await beginTransaction();
  try { const r = await c.query(t, p); await c.query('COMMIT'); return r.rows; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

// <Tuesday>T06:30:00Z = <Tuesday> 12:00 IST (mid-day, no midnight-adjacent ambiguity).
const ANCHOR_TUESDAY = addCivilDays(fixtureAnchorMonday(realClockReferenceForFixture(), TZ), 15);
const ANCHOR_MS = Date.parse(`${ANCHOR_TUESDAY}T06:30:00Z`);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
function plan(title: string, offsetMs: number, durationMin = 30) {
  const start = new Date(ANCHOR_MS + offsetMs);
  const end = new Date(start.getTime() + durationMin * 60_000);
  return { title, plannedStartAt: start.toISOString(), plannedEndAt: end.toISOString(), durationMinutes: durationMin, windowType: 'NEUTRAL' };
}
function isoDateOf(offsetMs: number): string {
  return new Date(ANCHOR_MS + offsetMs).toISOString().slice(0, 10);
}
function window(dateStr: string, fromIso: string, toIso: string) {
  return { date: dateStr, start: new Date(fromIso), end: new Date(toIso), timezone: TZ, source: 'EXPLICIT_RANGE' as const };
}
function item(intentId: string, startIso: string, endIso: string) {
  return { intentId, title: 'Strength training', placementSource: 'SELECTED_CANDIDATE' as const, start: new Date(startIso), end: new Date(endIso) };
}

async function freshUserAndGoal(emailTag: string, activityTitle: string, rhythm?: { kind: 'N_PER_WEEK'; targetPerWeek: number }) {
  const email = `hpg3-a3a-${emailTag}@example.com`;
  await sql(`DELETE FROM "GoalActivityExecution" WHERE "userId" IN (SELECT id FROM "User" WHERE email = $1)`, [email]).catch(() => {});
  await sql(`DELETE FROM "GoalActivityOccurrence" WHERE "userId" IN (SELECT id FROM "User" WHERE email = $1)`, [email]).catch(() => {});
  await sql(`DELETE FROM "GoalActivity" WHERE "userId" IN (SELECT id FROM "User" WHERE email = $1)`, [email]).catch(() => {});
  await sql(`DELETE FROM "PlannedActivity" WHERE "userId" IN (SELECT id FROM "User" WHERE email = $1)`, [email]).catch(() => {});
  await sql(`DELETE FROM "Goal" WHERE "userId" IN (SELECT id FROM "User" WHERE email = $1)`, [email]).catch(() => {});
  await sql(`DELETE FROM "User" WHERE email = $1`, [email]).catch(() => {});
  const user = await upsertUserByEmail({ email, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  const tok = await createTestSessionToken(user.id, user.email);
  const { goal, activities } = await createGoalWithActivities({ userId: user.id, title: `Goal ${emailTag}`, targetDate: null, activities: [{ title: activityTitle, activityId: null, rhythm }] });
  const ga = activities[0];
  return { email, user, tok, goal, ga };
}

async function wipe(email: string, userId: string) {
  await sql(`DELETE FROM "GoalActivityExecution" WHERE "userId" = $1`, [userId]).catch(() => {});
  await sql(`DELETE FROM "GoalActivityOccurrence" WHERE "userId" = $1`, [userId]).catch(() => {});
  await sql(`DELETE FROM "GoalActivity" WHERE "userId" = $1`, [userId]).catch(() => {});
  await sql(`DELETE FROM "PlannedActivity" WHERE "userId" = $1`, [userId]).catch(() => {});
  await sql(`DELETE FROM "Goal" WHERE "userId" = $1`, [userId]).catch(() => {});
  await sql(`DELETE FROM "User" WHERE email = $1`, [email]).catch(() => {});
}

const planCount = async (userId: string) => (await sql(`SELECT count(*)::int n FROM "PlannedActivity" WHERE "userId" = $1`, [userId]))[0].n as number;

async function main() {
  // ============================================================
  // GROUP 1 -- POST /api/plans
  // ============================================================
  {
    const { email, user, tok, ga } = await freshUserAndGoal('g1-weekly', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 1 });
    const res1 = await plansRoute(req(tok, { ...plan('Strength training', 0), goalActivityId: ga.id }));
    check('1a. setup: first occurrence saves (weekly target 1)', res1.status === 200);
    const before = await planCount(user.id);
    const res2 = await plansRoute(req(tok, { ...plan('Strength training', DAY), goalActivityId: ga.id }));
    const body2 = await res2.json();
    check('1a. weekly capacity exceeded -> 409, code CAPACITY_EXCEEDED', res2.status === 409 && body2.code === 'CAPACITY_EXCEEDED');
    check('1a. rejected transaction leaves no partial write (PlannedActivity count unchanged)', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const { email, user, tok, ga } = await freshUserAndGoal('g1-daily', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const res1 = await plansRoute(req(tok, { ...plan('Strength training', 0), goalActivityId: ga.id }));
    check('1b. setup: first occurrence saves (daily cap default ONCE_PER_DAY)', res1.status === 200);
    const before = await planCount(user.id);
    const res2 = await plansRoute(req(tok, { ...plan('Strength training', 2 * HOUR), goalActivityId: ga.id }));
    const body2 = await res2.json();
    check('1b. daily capacity exceeded -> 409, code DAILY_CAPACITY_EXCEEDED', res2.status === 409 && body2.code === 'DAILY_CAPACITY_EXCEEDED');
    check('1b. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const { email, user, tok, ga } = await freshUserAndGoal('g1-unresolved', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const res1 = await plansRoute(req(tok, { ...plan('Strength training', 0), goalActivityId: ga.id }));
    const body1 = await res1.json();
    check('1c. setup: first occurrence saves', res1.status === 200);
    // Real completion (creates the durable GoalActivityExecution via the
    // production writer), then simulate a pre-A2 legacy row (no snapshot)
    // and hard-delete the plan -- the exact same technique
    // test/goalActivityDailyOccurrenceEligibilityDb.test.ts's own
    // scenario 12b already established.
    await logPlannedActivity(user.id, body1.id);
    await sql(`UPDATE "GoalActivityOccurrence" SET "scheduledLocalDate" = NULL, "scheduledLocalTimezone" = NULL WHERE "goalActivityId" = $1`, [ga.id]);
    await deletePlannedActivity(user.id, body1.id);
    const before = await planCount(user.id);
    const res2 = await plansRoute(req(tok, { ...plan('Strength training', 3 * DAY), goalActivityId: ga.id }));
    const body2 = await res2.json();
    check('1c. unresolved legacy attribution -> 409, code DAILY_ATTRIBUTION_UNRESOLVED', res2.status === 409 && body2.code === 'DAILY_ATTRIBUTION_UNRESOLVED');
    check('1c. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const { email, user, tok, goal, ga } = await freshUserAndGoal('g1-archived', 'Strength training');
    await archiveGoal(user.id, goal.id);
    const before = await planCount(user.id);
    const res = await plansRoute(req(tok, { ...plan('Strength training', 0), goalActivityId: ga.id }));
    const body = await res.json();
    check('1d. archived Goal -> 400 (unchanged status), code GOAL_NOT_ACTIVE', res.status === 400 && body.code === 'GOAL_NOT_ACTIVE');
    check('1d. message text unchanged from pre-A3a', body.error === 'That goal is no longer active, so a new plan cannot be linked to it.');
    check('1d. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const owner = await freshUserAndGoal('g1-owner', 'Strength training');
    const other = await freshUserAndGoal('g1-other', 'Strength training');
    const before = await planCount(other.user.id);
    // other user's token, OWNER's goalActivityId.
    const res = await plansRoute(req(other.tok, { ...plan('Strength training', 0), goalActivityId: owner.ga.id }));
    const body = await res.json();
    check('1e. cross-user link attempt -> 400 (unchanged status), code GOAL_ACTIVITY_NOT_AVAILABLE', res.status === 400 && body.code === 'GOAL_ACTIVITY_NOT_AVAILABLE');
    check('1e. message text unchanged from pre-A3a', body.error === 'That goal activity is not available to link right now.');
    check('1e. rejected transaction leaves no partial write', (await planCount(other.user.id)) === before);
    await wipe(owner.email, owner.user.id);
    await wipe(other.email, other.user.id);
  }
  {
    const { email, user, tok, ga } = await freshUserAndGoal('g1-success', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 3 });
    const res = await plansRoute(req(tok, { ...plan('Strength training', 0), goalActivityId: ga.id }));
    const body = await res.json();
    check('1f. successful scheduling unchanged: 200, no code field, real plan body', res.status === 200 && body.code === undefined && typeof body.id === 'string');
    await wipe(email, user.id);
  }
  {
    // Existing authorization error (401) unchanged -- no session.
    const res = await plansRoute(req(null, { ...plan('Strength training', 0) }));
    check('1g. existing 401 unauthenticated behavior unchanged', res.status === 401);
  }

  // ============================================================
  // GROUP 2 -- Day Constructor acceptance (persistAcceptedConstructedDay)
  // ============================================================
  async function acceptOne(userId: string, tz: string, ga: { id: string }, offsetMs: number, intentId: string) {
    const startIso = new Date(ANCHOR_MS + offsetMs).toISOString();
    const endIso = new Date(ANCHOR_MS + offsetMs + 20 * 60_000).toISOString();
    const req: AcceptConstructedDayRequest = {
      clientRequestId: `a3a-${intentId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      constructionWindow: window(isoDateOf(offsetMs), new Date(ANCHOR_MS + offsetMs - HOUR).toISOString(), new Date(ANCHOR_MS + offsetMs + 23 * HOUR).toISOString()),
      proposedItems: [item(intentId, startIso, endIso)],
    };
    const links = new Map([[intentId, ga.id]]);
    return persistAcceptedConstructedDay(userId, req, new Date(ANCHOR_MS + offsetMs - 1800_000), links);
  }
  {
    const { email, user, ga } = await freshUserAndGoal('g2-weekly', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 1 });
    const r1 = await acceptOne(user.id, TZ, ga, 0, 'i1');
    check('2a. setup: first occurrence SAVED', r1.status === 'SAVED');
    const before = await planCount(user.id);
    const r2: any = await acceptOne(user.id, TZ, ga, DAY, 'i2');
    check('2a. weekly capacity exceeded -> SAVE_FAILED, code CAPACITY_EXCEEDED', r2.status === 'SAVE_FAILED' && r2.code === 'CAPACITY_EXCEEDED');
    check('2a. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const { email, user, ga } = await freshUserAndGoal('g2-daily', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const r1 = await acceptOne(user.id, TZ, ga, 0, 'i1');
    check('2b. setup: first occurrence SAVED', r1.status === 'SAVED');
    const before = await planCount(user.id);
    const r2: any = await acceptOne(user.id, TZ, ga, 2 * HOUR, 'i2');
    check('2b. daily capacity exceeded -> SAVE_FAILED, code DAILY_CAPACITY_EXCEEDED', r2.status === 'SAVE_FAILED' && r2.code === 'DAILY_CAPACITY_EXCEEDED');
    check('2b. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const { email, user, ga } = await freshUserAndGoal('g2-unresolved', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const r1: any = await acceptOne(user.id, TZ, ga, 0, 'i1');
    check('2c. setup: first occurrence SAVED', r1.status === 'SAVED');
    await logPlannedActivity(user.id, r1.plans[0].id);
    await sql(`UPDATE "GoalActivityOccurrence" SET "scheduledLocalDate" = NULL, "scheduledLocalTimezone" = NULL WHERE "goalActivityId" = $1`, [ga.id]);
    await deletePlannedActivity(user.id, r1.plans[0].id);
    const before = await planCount(user.id);
    const r2: any = await acceptOne(user.id, TZ, ga, 3 * DAY, 'i2');
    check('2c. unresolved legacy attribution -> SAVE_FAILED, code DAILY_ATTRIBUTION_UNRESOLVED', r2.status === 'SAVE_FAILED' && r2.code === 'DAILY_ATTRIBUTION_UNRESOLVED');
    check('2c. rejected transaction leaves no partial write', (await planCount(user.id)) === before);
    await wipe(email, user.id);
  }
  {
    const owner = await freshUserAndGoal('g2-owner', 'Strength training');
    const other = await freshUserAndGoal('g2-other', 'Strength training');
    const before = await planCount(other.user.id);
    const r: any = await acceptOne(other.user.id, TZ, owner.ga, 0, 'i1');
    check('2d. cross-user link attempt -> SAVE_FAILED, code GOAL_ACTIVITY_NOT_AVAILABLE', r.status === 'SAVE_FAILED' && r.code === 'GOAL_ACTIVITY_NOT_AVAILABLE');
    check('2d. rejected transaction leaves no partial write', (await planCount(other.user.id)) === before);
    await wipe(owner.email, owner.user.id);
    await wipe(other.email, other.user.id);
  }
  {
    const { email, user, ga } = await freshUserAndGoal('g2-success', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 3 });
    const r: any = await acceptOne(user.id, TZ, ga, 0, 'i1');
    check('2e. successful scheduling unchanged: SAVED, one plan, no code field', r.status === 'SAVED' && r.plans.length === 1 && r.code === undefined);
    await wipe(email, user.id);
  }

  // ============================================================
  // GROUP 3 -- Day Constructor accept ROUTE (HTTP layer): confirms the
  // thin status/code mapping wrapper itself, using a directly-signed
  // single-item token (bypassing the full preview pipeline, same
  // technique dayConstructorPreviewIntegrity.ts's own signPreviewItem
  // exposes for exactly this purpose).
  // ============================================================
  {
    const { email, user, ga } = await freshUserAndGoal('g3-daily', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const mkBody = (offsetMs: number, intentId: string) => {
      const win = window(isoDateOf(offsetMs), new Date(ANCHOR_MS + offsetMs - HOUR).toISOString(), new Date(ANCHOR_MS + offsetMs + 23 * HOUR).toISOString());
      const start = new Date(ANCHOR_MS + offsetMs);
      const end = new Date(start.getTime() + 20 * 60_000);
      const token = signPreviewItem({ userId: user.id, window: win, item: { intentId, activityId: undefined, title: 'Strength training', start, end, placementSource: 'SELECTED_CANDIDATE' } });
      return {
        clientRequestId: `a3a-route-${intentId}-${Date.now()}`,
        constructionWindow: { date: win.date, start: win.start.toISOString(), end: win.end.toISOString(), timezone: win.timezone, source: win.source },
        proposedItems: [{ intentId, title: 'Strength training', start: start.toISOString(), end: end.toISOString(), placementSource: 'SELECTED_CANDIDATE', acceptanceToken: token }],
        goalActivityLinks: [{ intentId, goalActivityId: ga.id }],
      };
    };
    const fakeReq = async (body: unknown): Promise<any> => { const token = await createTestSessionToken(user.id); return { cookies: { get: () => ({ value: token }) }, json: async () => body, headers: new Headers() }; };
    const res1 = await acceptRoute(await fakeReq(mkBody(0, 'i1')));
    const body1 = await res1.json();
    check('3a. route success unchanged: 200, SAVED, no code field', res1.status === 200 && body1.status === 'SAVED' && body1.code === undefined);
    const res2 = await acceptRoute(await fakeReq(mkBody(2 * HOUR, 'i2')));
    const body2 = await res2.json();
    check('3a. route daily capacity exceeded -> HTTP 409, status SAVE_FAILED, code DAILY_CAPACITY_EXCEEDED', res2.status === 409 && body2.status === 'SAVE_FAILED' && body2.code === 'DAILY_CAPACITY_EXCEEDED');
    await wipe(email, user.id);
  }

  // ============================================================
  // GROUP 4 -- Move (planMove.ts, UNCHANGED by this PR): regression-only
  // proof that Move's own, pre-existing typed codes still work exactly
  // as before -- this PR reuses their string values, never redefines them.
  // ============================================================
  {
    const { email, user, ga } = await freshUserAndGoal('g4-weekly', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 1 });
    const r1: any = await acceptOne(user.id, TZ, ga, 0, 'i1');
    check('4a. setup: first occurrence SAVED', r1.status === 'SAVED');
    const planId = r1.plans[0].id;
    // Fill week capacity with a second occurrence on a DIFFERENT GoalActivity-free day isn't needed: directly attempt
    // a Move INTO a day that would, combined with the existing occurrence, exceed the weekly target of 1.
    const moveCode = await (async () => {
      try { await movePlannedActivity(user.id, planId, { newStartAt: new Date(ANCHOR_MS + 2 * HOUR) }); return 'OK'; }
      catch (e) { return e instanceof MovePlanError ? e.code : 'OTHER'; }
    })();
    // Moving within the SAME week to a different day/time keeps weekly capacity satisfied (still exactly one
    // occurrence) -- this call should succeed, proving Move's own logic is untouched, not exercising a rejection.
    check('4a. Move regression smoke test: ordinary same-week Move still succeeds (code path untouched)', moveCode === 'OK');
    await wipe(email, user.id);
  }
  {
    const { email, user, ga } = await freshUserAndGoal('g4-daily', 'Strength training', { kind: 'N_PER_WEEK', targetPerWeek: 5 });
    const r1: any = await acceptOne(user.id, TZ, ga, 0, 'i1');
    const r2: any = await acceptOne(user.id, TZ, ga, DAY, 'i2');
    check('4b. setup: two occurrences on different days SAVED', r1.status === 'SAVED' && r2.status === 'SAVED');
    const planId2 = r2.plans[0].id;
    const moveCode = await (async () => {
      try { await movePlannedActivity(user.id, planId2, { newStartAt: new Date(ANCHOR_MS + 2 * HOUR) }); return 'OK'; }
      catch (e) { return e instanceof MovePlanError ? e.code : 'OTHER'; }
    })();
    check('4b. Move into an already-occupied day -> DAILY_CAPACITY_EXCEEDED (unchanged, pre-existing Move behavior)', moveCode === 'DAILY_CAPACITY_EXCEEDED');
    await wipe(email, user.id);
  }

  // ============================================================
  // GROUP 5 -- Existing UI consumer non-regression (pure, no DB).
  // ============================================================
  {
    const plain = parseAcceptResponseBody({ status: 'SAVE_FAILED' });
    check('5a. parseAcceptResponseBody: a bare SAVE_FAILED body (pre-A3a shape) still parses with no code', plain.status === 'SAVE_FAILED' && (plain as any).code === undefined);
    const withCode = parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'DAILY_CAPACITY_EXCEEDED' });
    check('5b. parseAcceptResponseBody: a known code is parsed through additively', withCode.status === 'SAVE_FAILED' && (withCode as any).code === 'DAILY_CAPACITY_EXCEEDED');
    const unknownCode = parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'NOT_A_REAL_CODE' });
    check('5c. parseAcceptResponseBody: an unrecognized code is dropped, never trusted blindly', unknownCode.status === 'SAVE_FAILED' && (unknownCode as any).code === undefined);

    // HPG3-A3b -- classifyAcceptanceUiState now intentionally DOES
    // differentiate by code (schedulingEligibilityPresentation.ts). The
    // old 5d assumed it never would ("no UI redesign") -- that assumption
    // is no longer valid and is replaced below by the actual intended
    // contract: a codeless failure keeps its exact pre-A3b generic
    // message (still proven here), while every known code gets its own
    // distinct, non-technical presentation, with unresolved attribution
    // kept distinguishable from ordinary daily capacity, and no known
    // code ever exposing the ordinary retry affordance (DayPlanPreview.tsx
    // renders "Try again" only when `actionState.kind === 'FAILED' &&
    // !actionState.code` -- so the presence/absence of `code` on the
    // classified state IS the retry-suppression signal this check proves).
    const stateNoCode = classifyAcceptanceUiState(plain);
    check("5d. classifyAcceptanceUiState: a codeless SAVE_FAILED keeps the exact pre-A3b generic message and safe fallback (no code -> ordinary retry stays available)", stateNoCode.kind === 'FAILED' && (stateNoCode as any).code === undefined && (stateNoCode as any).message === "We couldn't save your plan. Try again.");

    const stateWithCode = classifyAcceptanceUiState(withCode);
    const stateDailyCapacity = classifyAcceptanceUiState(parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'DAILY_CAPACITY_EXCEEDED' }));
    const stateWeeklyCapacity = classifyAcceptanceUiState(parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'CAPACITY_EXCEEDED' }));
    const stateUnresolved = classifyAcceptanceUiState(parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'DAILY_ATTRIBUTION_UNRESOLVED' }));
    const stateGoalNotActive = classifyAcceptanceUiState(parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'GOAL_NOT_ACTIVE' }));
    const stateGoalActivityNotAvailable = classifyAcceptanceUiState(parseAcceptResponseBody({ status: 'SAVE_FAILED', code: 'GOAL_ACTIVITY_NOT_AVAILABLE' }));
    const knownCodeStates = [stateWithCode, stateDailyCapacity, stateWeeklyCapacity, stateUnresolved, stateGoalNotActive, stateGoalActivityNotAvailable];
    check('5e. every known scheduling-eligibility code classifies to kind FAILED with that SAME code carried through (never dropped, never swapped)', stateWithCode.kind === 'FAILED' && (stateWithCode as any).code === 'DAILY_CAPACITY_EXCEEDED' && stateDailyCapacity.kind === 'FAILED' && (stateDailyCapacity as any).code === 'DAILY_CAPACITY_EXCEEDED' && stateWeeklyCapacity.kind === 'FAILED' && (stateWeeklyCapacity as any).code === 'CAPACITY_EXCEEDED' && stateUnresolved.kind === 'FAILED' && (stateUnresolved as any).code === 'DAILY_ATTRIBUTION_UNRESOLVED' && stateGoalNotActive.kind === 'FAILED' && (stateGoalNotActive as any).code === 'GOAL_NOT_ACTIVE' && stateGoalActivityNotAvailable.kind === 'FAILED' && (stateGoalActivityNotAvailable as any).code === 'GOAL_ACTIVITY_NOT_AVAILABLE');
    check('5f. all 5 known-code messages are mutually distinct from each other AND from the codeless generic message (genuinely differentiated, not just "has a code")', new Set([...knownCodeStates.map((s) => (s as any).message), (stateNoCode as any).message]).size === 6);
    check("5g. DAILY_ATTRIBUTION_UNRESOLVED's message is specifically distinguishable from DAILY_CAPACITY_EXCEEDED's -- never presented as an ordinary daily-capacity conflict", (stateUnresolved as any).message !== (stateDailyCapacity as any).message && /can.t.*confirm/i.test((stateUnresolved as any).message) && !/can.t.*confirm/i.test((stateDailyCapacity as any).message));
    check('5h. none of the 5 known codes ever classify to a codeless state -- every known code keeps `code` set, which is exactly what suppresses the ordinary "Try again" affordance in DayPlanPreview.tsx (no known scheduling conflict ever offers an ineffective retry)', knownCodeStates.every((s) => s.kind === 'FAILED' && (s as any).code !== undefined));

    const unknownCodeState = classifyAcceptanceUiState(unknownCode);
    check('5i. an unrecognized/unknown code still falls through to the exact same safe codeless fallback as a bare SAVE_FAILED (never crashes, never fabricates a code-specific message for an untrusted code)', JSON.stringify(unknownCodeState) === JSON.stringify(stateNoCode));
  }

  if (!allPassed) { console.error('SOME SCHEDULING ELIGIBILITY ERROR CONTRACT CHECKS FAILED'); process.exit(1); }
  console.log('ALL SCHEDULING ELIGIBILITY ERROR CONTRACT CHECKS PASSED');
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
