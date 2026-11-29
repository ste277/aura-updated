/**
 * HGR3-C2 -- Home Weekly Planning UI, live-database proof.
 *
 * Proves the CLIENT-SIDE pure functions (weeklyPlanReviewClient.ts) genuinely
 * compose with the REAL `weekly-proposal`/`weekly-accept` route handlers
 * end to end -- calling those two real routes directly (exactly like
 * every other Day Constructor DB test in this repo), feeding their real
 * response bodies through `buildSessionDraftsFromProposal` /
 * `selectSessionsPendingSubmission` / `buildWeeklyAcceptanceRequestBody` /
 * `applyAcceptanceSummaryToDrafts`, and inspecting the ACTUAL database rows
 * afterward -- never a mocked success response standing in for the real
 * backend's own decision.
 *
 * Specifically exercises the HGR3-C-R1 cancellation/rebooking journey this
 * ticket's own section 10 names, end to end, through the UI's OWN request-
 * building logic (not hand-written fixtures that happen to look similar):
 * accept -> cancel -> a FRESH real weekly-proposal re-offers the identical
 * slot -> the UI mints a fresh acceptanceId and accepts it -> a genuinely
 * new live commitment is created -> the stale original acceptanceId, if
 * retried through the same UI functions, still correctly fails closed.
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/weeklyPlanReviewClientDb.test.ts
 */
import { randomUUID } from 'crypto';
import { upsertUserByEmail, updateBirthProfile, createGoalWithActivities, addGoalActivity, beginTransaction, cancelPlannedActivity } from '../apps/web/lib/db';

import { getDatePartsInTimezone } from '../apps/web/lib/timezone';
import { localCalendarWeekBounds } from '../apps/web/lib/goalActivityRhythm';
import { addCivilDays, civilWeekday, fixtureAnchorMonday, realClockReferenceForFixture } from './lifecycleFixtureCalendar';
import { POST as weeklyProposalRoute } from '../apps/web/app/api/daily-assistant/goal-rhythm/weekly-proposal/route';
import { POST as weeklyAcceptRoute } from '../apps/web/app/api/daily-assistant/goal-rhythm/weekly-accept/route';
import {
  buildSessionDraftsFromProposal,
  selectSessionsPendingSubmission,
  buildWeeklyAcceptanceRequestBody,
  applyAcceptanceSummaryToDrafts,
  parseWeeklyProposalResponseBody,
  parseWeeklyAcceptanceResponseBody,
  isSessionLocked,
} from '../apps/web/lib/weeklyPlanReviewClient';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';

let allPassed = true;
function check(label: string, condition: boolean) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const TZ = 'Asia/Kolkata';

// HGR3-C2 remediation -- a FROZEN "now", threaded into every route call
// in this file via the repo's own existing, production-safe
// x-e2e-now/E2E_TIME_OVERRIDE_ENABLED test-time-override mechanism
// (testTimeOverride.ts, already honored unconditionally by both routes
// under test -- not a new mechanism). A real weekly-proposal call can
// legitimately return a same-day candidate only seconds in the future (a
// genuine, CORRECT TIME_ALREADY_ELAPSED rejection at acceptance time is
// not a backend bug); without this, ordinary CI latency between the
// propose and accept calls below can intermittently let that window
// elapse -- reproduced directly: a real run observed a proposed start of
// 06:44:00.000Z accepted at 06:44:45.936Z, 46 seconds later, correctly
// rejected. Freezing "now" removes this real-wall-clock race entirely,
// rather than merely hoping each run completes fast enough. Set once
// below, before any route call.
let frozenNowIso = '';

// `nowIso` (optional) overrides the frozen "now" for ONE request -- used only by section 8's own fixed clock (AURA-CI-10).
const fakeReq = (cookie: string | undefined, body: unknown, nowIso: string = frozenNowIso): any => ({
  cookies: { get: (n: string) => (cookie !== undefined && n === TEST_SESSION_COOKIE ? { value: cookie } : undefined) },
  json: async () => body,
  headers: new Headers(nowIso ? { 'x-e2e-now': nowIso } : {}),
});

async function sql(text: string, params: unknown[] = []): Promise<any[]> {
  const c = await beginTransaction();
  try {
    const r = await c.query(text, params);
    await c.query('COMMIT');
    return r.rows;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

/** `hh:mm` Asia/Kolkata wall time on civil `localDate`, as an ISO instant (fixed UTC+5:30, no DST). */
function istInstantIso(localDate: string, hhmm: string): string {
  return new Date(Date.parse(`${localDate}T${hhmm}:00.000Z`) - 5.5 * 3600000).toISOString();
}

async function main() {
  process.env.E2E_TIME_OVERRIDE_ENABLED = 'true';
  // AURA-CI-DEBT-13 -- the frozen "now" used to be the REAL clock + 10
  // minutes, and the planning week was derived from the real clock, so
  // every local Sunday (the last day of a Monday-start week) hard-failed
  // this suite's own precondition. It is now 06:00 Asia/Kolkata on the
  // shared fixture anchor Monday (lifecycleFixtureCalendar.ts: the first
  // Monday >= 28 days ahead of the real clock) -- the same anchor week
  // section 8 (AURA-CI-10) already uses -- so sections 1-7 see the same
  // full Monday..Sunday week on every execution date, and every proposed
  // instant stays in the future of the real wall clock and the database
  // clock. This also keeps the HGR3-C2 propose->accept latency race fix:
  // the clock is still frozen across both calls.
  const ANCHOR_MONDAY = fixtureAnchorMonday(realClockReferenceForFixture(), TZ);
  frozenNowIso = istInstantIso(ANCHOR_MONDAY, '06:00');
  const planningLocalDate = getDatePartsInTimezone(TZ, new Date(frozenNowIso)).dateStr;
  const weekBounds = localCalendarWeekBounds(planningLocalDate);
  const fixtureOk =
    planningLocalDate === ANCHOR_MONDAY &&
    civilWeekday(planningLocalDate) === 1 &&
    weekBounds.startDate === planningLocalDate &&
    weekBounds.endDate === addCivilDays(planningLocalDate, 6) &&
    civilWeekday(weekBounds.endDate) === 7 &&
    Date.parse(frozenNowIso) > Date.now() + 27 * 24 * 3600000;
  check(`fixture (CI-DEBT-13): frozen "now" is 06:00 Asia/Kolkata on Monday ${planningLocalDate}, >= 27 days ahead of the real clock, planning week ${weekBounds.startDate}..${weekBounds.endDate} -- independent of the execution date`, fixtureOk);
  if (!fixtureOk) {
    console.log('\nSOME WEEKLY PLAN REVIEW CLIENT DB CHECKS FAILED');
    process.exit(1);
  }
  /** A proposal session lies inside [fromDate, week's Sunday], after `nowIso`, and its start resolves to its own claimed local date. */
  const insideRemainingWeek = (p: { localDate: string; start: string }, fromDate: string, nowIso: string) =>
    p.localDate >= fromDate && p.localDate <= weekBounds.endDate && Date.parse(p.start) > Date.parse(nowIso) && getDatePartsInTimezone(TZ, new Date(p.start)).dateStr === p.localDate;

  const user = await upsertUserByEmail({ email: `hgr3c2-weekly-review-client-${Date.now()}@example.com`, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  await updateBirthProfile(user.id, { birthDate: '1990-06-15', birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.0827, birthLongitude: 80.2707, birthTimezone: TZ });
  const tok = await createTestSessionToken(user.id, user.email);

  const { goal } = await createGoalWithActivities({ userId: user.id, title: 'Get fit (HGR3-C2 fixture)', targetDate: null, activities: [] });
  const activity = await addGoalActivity(user.id, goal.id, { title: 'Run', activityId: 'workout', rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 1 } });
  if (!activity) throw new Error('fixture setup failed: addGoalActivity returned null');
  // AURA-MP-4-R1 -- a person-linked rhythm (direct fixture row; no switch needed): weekly acceptance carries the person.
  const linkedPersonId = `mp4r1-weekly-${user.id}`;
  await sql('INSERT INTO "SavedPerson" (id, "ownerUserId", name) VALUES ($1, $2, $3)', [linkedPersonId, user.id, 'Synthetic weekly person']);
  await sql('UPDATE "GoalActivity" SET "savedPersonId" = $1 WHERE id = $2', [linkedPersonId, activity.id]);

  const plansOf = async () => sql(`SELECT id, status, "plannedStartAt", "plannedEndAt" FROM "PlannedActivity" WHERE "userId" = $1 ORDER BY "plannedStartAt"`, [user.id]);

  const fetchProposal = async () => {
    const res = await weeklyProposalRoute(fakeReq(tok, { goalActivityId: activity.id }));
    return parseWeeklyProposalResponseBody(await res.json(), res.status);
  };
  const submitAcceptance = async (acceptanceId: string, sessions: { localDate: string; start: string; end: string }[]) => {
    const res = await weeklyAcceptRoute(fakeReq(tok, buildWeeklyAcceptanceRequestBody(activity.id, acceptanceId, sessions)));
    return parseWeeklyAcceptanceResponseBody(await res.json(), res.status);
  };

  try {
    check('precondition: zero PlannedActivity rows exist before any acceptance', (await plansOf()).length === 0);

    // ---------- 1. Real proposal, through the UI's own real request/response path ----------
    const proposal1 = await fetchProposal();
    check('1. the real weekly-proposal endpoint, parsed through this UI\'s own real response parser, returns a usable proposal', proposal1.status === 'OK' && proposal1.proposals.length >= 1);
    if (proposal1.status !== 'OK') throw new Error('fixture precondition failed: no proposal returned');
    const drafts1 = buildSessionDraftsFromProposal(proposal1.proposals);
    check('1. every projected draft starts PENDING, ready for the review screen', drafts1.every((d) => d.outcome === 'PENDING'));
    check('1. (CI-DEBT-13) every proposed session lies inside the frozen planning week (Monday..Sunday), after the frozen clock, on its own claimed Asia/Kolkata date', proposal1.proposals.every((p) => insideRemainingWeek(p, planningLocalDate, frozenNowIso)));

    // ---------- 2. Accept under identity A, via the UI's own selection/request-building functions ----------
    const acceptanceIdA = randomUUID();
    const pendingA = selectSessionsPendingSubmission(drafts1);
    check('2. selectSessionsPendingSubmission includes every freshly-proposed (PENDING) session', pendingA.length === drafts1.length);
    const acceptResultA = await submitAcceptance(acceptanceIdA, pendingA);
    const associated = await sql('SELECT "savedPersonId" FROM "PlannedActivity" WHERE "userId" = $1', [user.id]);
    check('AURA-MP-4-R1: weekly acceptance stores every plan for the person-linked rhythm with that person', associated.length > 0 && associated.every((plan: any) => plan.savedPersonId === linkedPersonId));
    check('2. the real weekly-accept endpoint, parsed through this UI\'s own real response parser, reports a genuine ACCEPTED outcome', acceptResultA.status === 'OK' && acceptResultA.summary.acceptedCount === pendingA.length);
    if (acceptResultA.status !== 'OK') throw new Error('fixture precondition failed: initial acceptance did not succeed');
    const draftsAfterA = applyAcceptanceSummaryToDrafts(drafts1, pendingA, acceptResultA.summary);
    check('2. applyAcceptanceSummaryToDrafts correctly locks the accepted session in the UI\'s own state', draftsAfterA.every((d) => isSessionLocked(d.outcome)));
    const plansAfterA = await plansOf();
    check('2. a REAL PlannedActivity row was created in the database by this exact UI-driven request', plansAfterA.length === 1 && plansAfterA[0].status === 'UPCOMING');
    const originalPlanId = plansAfterA[0].id;
    const acceptedDraft = draftsAfterA.find((d) => d.outcome === 'ACCEPTED');
    check('2. the UI\'s own draft now carries the real, authoritative plannedActivityId from the database', !!acceptedDraft && acceptedDraft.plannedActivityId === originalPlanId);

    // ---------- 3. Cancel the real commitment through the existing, unrelated cancel flow ----------
    await cancelPlannedActivity(user.id, originalPlanId);
    const plansAfterCancel = await plansOf();
    check('3. the real row is now CANCELLED, with its original start/end untouched (the existing cancel flow\'s own, unmodified behavior)', plansAfterCancel.length === 1 && plansAfterCancel[0].status === 'CANCELLED' && new Date(plansAfterCancel[0].plannedStartAt).getTime() === new Date(plansAfterA[0].plannedStartAt).getTime());

    // ---------- 4. A stale retry of the ORIGINAL acceptanceId, through this same UI's own functions, must fail closed ----------
    const staleRetry = await submitAcceptance(acceptanceIdA, pendingA);
    check('4. [HGR3-C-R1] a stale retry of the original acceptanceId correctly fails -- never silently "re-accepted" against the cancelled row', staleRetry.status === 'OK' && staleRetry.summary.acceptedCount === 0 && staleRetry.summary.alreadyAcceptedCount === 0 && staleRetry.summary.failedCount === 1);
    if (staleRetry.status === 'OK') {
      const draftsAfterStaleRetry = applyAcceptanceSummaryToDrafts(drafts1, pendingA, staleRetry.summary);
      check('4. the UI\'s own reconciliation correctly surfaces this as a FAILED draft (COMMITMENT_NO_LONGER_LIVE), never a false ACCEPTED/ALREADY_ACCEPTED', draftsAfterStaleRetry[0].outcome === 'FAILED' && draftsAfterStaleRetry[0].failureReason === 'COMMITMENT_NO_LONGER_LIVE');
    }
    const plansAfterStaleRetry = await plansOf();
    check('4. the stale retry created ZERO additional rows (still exactly 1, still CANCELLED)', plansAfterStaleRetry.length === 1 && plansAfterStaleRetry[0].status === 'CANCELLED');

    // ---------- 5. A FRESH real proposal, generated AFTER the cancellation, through the same UI path ----------
    const proposal2 = await fetchProposal();
    check('5. [HGR3-C-R1] a fresh weekly-proposal call, generated through the SAME real UI path, is eligible again now that the cancellation freed this week\'s demand', proposal2.status === 'OK' && proposal2.proposals.length >= 1);
    if (proposal2.status !== 'OK') throw new Error('fixture precondition failed: second proposal did not return OK');
    check('5. (CI-DEBT-13) every re-proposed session lies inside the frozen planning week, after the frozen clock', proposal2.proposals.every((p) => insideRemainingWeek(p, planningLocalDate, frozenNowIso)));
    const drafts2 = buildSessionDraftsFromProposal(proposal2.proposals);

    // ---------- 6. Accept the fresh proposal under a genuinely NEW identity B ----------
    const acceptanceIdB = randomUUID();
    check('6. a genuinely new confirmation uses a DIFFERENT acceptanceId than the original (the real lifecycle contract: fresh id per new decision)', acceptanceIdB !== acceptanceIdA);
    const pendingB = selectSessionsPendingSubmission(drafts2);
    const acceptResultB = await submitAcceptance(acceptanceIdB, pendingB);
    check('6. [HGR3-C-R1] the fresh, explicitly-approved re-booking succeeds -- the user CAN rebook the identical slot with a new confirmation', acceptResultB.status === 'OK' && acceptResultB.summary.acceptedCount === pendingB.length);
    if (acceptResultB.status !== 'OK') throw new Error('fixture precondition failed: rebooking did not succeed');
    const draftsAfterB = applyAcceptanceSummaryToDrafts(drafts2, pendingB, acceptResultB.summary);
    const newAcceptedDraft = draftsAfterB.find((d) => d.outcome === 'ACCEPTED');
    const plansAfterB = await plansOf();
    check('6. a GENUINELY NEW live row now exists, with a DIFFERENT id than the original cancelled row', plansAfterB.length === 2 && !!newAcceptedDraft && newAcceptedDraft.plannedActivityId !== originalPlanId);
    check('6. exactly one of the two rows is UPCOMING (the new booking) and the original remains CANCELLED, untouched', plansAfterB.filter((p) => p.status === 'UPCOMING').length === 1 && plansAfterB.find((p) => p.id === originalPlanId)?.status === 'CANCELLED');

    // ---------- 7. Retrying identity B (the genuinely new, now-live booking) correctly resolves ALREADY_ACCEPTED ----------
    const retryB = await submitAcceptance(acceptanceIdB, pendingB);
    check('7. retrying the NEW identity resolves ALREADY_ACCEPTED, pointing at the real new row -- never a duplicate', retryB.status === 'OK' && retryB.summary.alreadyAcceptedCount === pendingB.length && retryB.summary.acceptedCount === 0);
    if (retryB.status === 'OK') {
      const draftsAfterRetryB = applyAcceptanceSummaryToDrafts(drafts2, pendingB, retryB.summary);
      check('7. the UI\'s own reconciliation correctly re-locks the session with the SAME real plannedActivityId as before', isSessionLocked(draftsAfterRetryB[0].outcome) && draftsAfterRetryB[0].plannedActivityId === newAcceptedDraft!.plannedActivityId);
    }
    const plansAfterRetryB = await plansOf();
    check('7. retrying the new identity created ZERO additional rows (still exactly 2 total)', plansAfterRetryB.length === 2);

    // ---------- 8. [HGR3-C2 remediation] a same-date-different-time submission (what the pre-fix Adjust flow could construct) reconciles correctly ----------
    // A completely SEPARATE, freshly-seeded user and GoalActivity --
    // deliberately isolated from `user`'s own sections 1-7 above, whose
    // real bookings could otherwise coincide with whatever instant the
    // real proposal engine picks here and produce a genuine, unrelated
    // TIME_NO_LONGER_AVAILABLE conflict instead of the specific same-date
    // payload-binding scenario this section exists to exercise. This test
    // deliberately submits two sessions sharing one localDate -- the
    // exact shape the independent review's live repro produced against
    // the real backend -- to prove the UI's OWN reconciliation (section 2
    // of this file's remediation) correctly attributes the real success
    // and the real failure without misattributing either, using the REAL
    // route/backend response, not a fabricated one. The P1 fix
    // (SessionAdjuster's own collision guard, WeeklyPlanReviewModal.tsx)
    // prevents a real user from ever constructing this request through
    // the shipped UI going forward; this test proves the reconciliation
    // logic is independently correct as defense in depth, regardless of
    // that UI gate.
    //
    // AURA-CI-10: this section used to run at the suite's real-clock
    // frozen "now" and build the second instant as `first.start + 4h`.
    // The first proposal is the engine's best remaining slot, so whenever
    // it started after ~20:00 local (today's slot in the IST evening, or a
    // later day's 23:15 slot on other dates) the second instant crossed
    // local midnight and this setup failed (CI 46002683525 at 18:27 IST,
    // 46005075636 at 18:43 IST). The section now runs at its OWN fixed
    // instant -- 06:00 Asia/Kolkata on the Wednesday after the shared
    // CI-07 fixture anchor Monday (>= 28 days ahead) -- sent through the
    // same x-e2e-now seam, for this section's requests only. The second
    // instant is still the first +/- 4 hours with the same duration: +4h
    // when that ends inside the first's local date, otherwise -4h. With
    // the section clock at 06:00 one of the two always lies after "now"
    // and inside that date, so the same-date pair no longer depends on
    // when CI runs or which slot the engine ranks first.
    const SAME_DATE_DAY = addCivilDays(fixtureAnchorMonday(realClockReferenceForFixture(), TZ), 2); // a Wednesday
    const SAME_DATE_NOW_ISO = new Date(Date.parse(`${SAME_DATE_DAY}T06:00:00.000Z`) - 5.5 * 3600000).toISOString(); // 06:00 IST (fixed UTC+5:30, no DST)
    check('8. fixture (CI-10): the section clock is 06:00 Asia/Kolkata on a Wednesday at least 28 days ahead, independent of when this run happens',
      civilWeekday(SAME_DATE_DAY) === 3 && getDatePartsInTimezone(TZ, new Date(SAME_DATE_NOW_ISO)).dateStr === SAME_DATE_DAY && Date.parse(SAME_DATE_NOW_ISO) > Date.now() + 27 * 24 * 3600000);
    const user2 = await upsertUserByEmail({ email: `hgr3c2-weekly-review-client-samedate-${Date.now()}@example.com`, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
    await updateBirthProfile(user2.id, { birthDate: '1990-06-15', birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.0827, birthLongitude: 80.2707, birthTimezone: TZ });
    const tok2 = await createTestSessionToken(user2.id, user2.email);
    const { goal: goal2 } = await createGoalWithActivities({ userId: user2.id, title: 'Mindfulness (HGR3-C2 same-date fixture)', targetDate: null, activities: [] });
    const activity2 = await addGoalActivity(user2.id, goal2.id, { title: 'Meditate', activityId: 'meditation', rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 2 } });
    if (!activity2) throw new Error('fixture setup failed: second addGoalActivity returned null');
    const proposal3Res = await weeklyProposalRoute(fakeReq(tok2, { goalActivityId: activity2.id }, SAME_DATE_NOW_ISO));
    const proposal3 = parseWeeklyProposalResponseBody(await proposal3Res.json(), proposal3Res.status);
    check('8. setup: a real proposal for the isolated second user/GoalActivity returns at least one suitable session', proposal3.status === 'OK' && proposal3.proposals.length >= 1);
    if (proposal3.status === 'OK' && proposal3.proposals.length >= 1) {
      const first = proposal3.proposals[0];
      // A second, genuinely valid instant on the SAME local date as
      // `first` (the backend's own validateSelectionShape rejects a
      // start whose OWN local date disagrees with the claimed localDate
      // as TIME_DATE_MISMATCH, so this must be a real same-day instant,
      // not borrowed from a different day's proposal) -- a few hours
      // later (or, when that would leave the date, earlier), same
      // duration, exactly the shape an Adjust-onto-a-sibling's-date would
      // have produced pre-fix. See the AURA-CI-10 note above.
      const durationMs = first.durationMinutes * 60000;
      const secondStartFor = (offsetMs: number) => new Date(Date.parse(first.start) + offsetMs);
      const staysOnFirstDate = (s: Date) => getDatePartsInTimezone(TZ, s).dateStr === first.localDate && getDatePartsInTimezone(TZ, new Date(s.getTime() + durationMs - 1)).dateStr === first.localDate;
      const secondStart = staysOnFirstDate(secondStartFor(4 * 3600000)) ? secondStartFor(4 * 3600000) : secondStartFor(-4 * 3600000);
      const secondEnd = new Date(secondStart.getTime() + durationMs);
      const secondStillSameDay = getDatePartsInTimezone(TZ, secondStart).dateStr === first.localDate;
      check('8. fixture (CI-10): the proposal was generated for the fixed section clock -- its first session lies on or after the fixed Wednesday, after the section clock',
        first.localDate >= SAME_DATE_DAY && Date.parse(first.start) > Date.parse(SAME_DATE_NOW_ISO));
      check('8. setup: the constructed second instant genuinely falls on the SAME local date as the first (a real, valid same-date pair)', secondStillSameDay);
      check('8. setup (CI-10): the second instant is genuinely distinct and valid -- exactly 4 hours from the first, same duration, entirely inside that local date, and after the section clock (never already elapsed)',
        Math.abs(secondStart.getTime() - Date.parse(first.start)) === 4 * 3600000 && secondEnd.getTime() - secondStart.getTime() === Date.parse(first.end) - Date.parse(first.start) && staysOnFirstDate(secondStart) && secondStart.getTime() > Date.parse(SAME_DATE_NOW_ISO));
      if (secondStillSameDay) {
        const secondOnFirstDate = { localDate: first.localDate, start: secondStart.toISOString(), end: secondEnd.toISOString() };
        const firstSubmitted = { localDate: first.localDate, start: first.start, end: first.end };
        const sameDateSessions = [firstSubmitted, secondOnFirstDate];
        const acceptanceIdC = randomUUID();
        const res2 = await weeklyAcceptRoute(fakeReq(tok2, buildWeeklyAcceptanceRequestBody(activity2.id, acceptanceIdC, sameDateSessions), SAME_DATE_NOW_ISO));
        const sameDateResult = parseWeeklyAcceptanceResponseBody(await res2.json(), res2.status);
        check('8. the real backend, with these two same-date sessions genuinely isolated from any other booking, reproduces the live repro exactly: the first-processed session succeeds, the second is rejected as a payload-binding conflict -- never both silently failing or both silently succeeding', sameDateResult.status === 'OK' && sameDateResult.summary.acceptedCount === 1 && sameDateResult.summary.failedCount === 1 && sameDateResult.summary.sessions[0]?.outcome === 'ACCEPTED' && sameDateResult.summary.sessions[1]?.outcome === 'FAILED' && (sameDateResult.summary.sessions[1] as any)?.reason === 'ACCEPTANCE_IDENTITY_CONFLICT');
        if (sameDateResult.status === 'OK') {
          const draftsForSameDate = buildSessionDraftsFromProposal([first, { ...first, start: secondOnFirstDate.start, end: secondOnFirstDate.end }]);
          const reconciled = applyAcceptanceSummaryToDrafts(draftsForSameDate, sameDateSessions, sameDateResult.summary);
          check('8. the UI\'s own reconciliation correctly attributes the REAL success to the matching (localDate,start,end) draft, not the other same-date one', reconciled[0].outcome === 'ACCEPTED' && !!reconciled[0].plannedActivityId);
          check('8. ...and correctly attributes the REAL ACCEPTANCE_IDENTITY_CONFLICT failure to the OTHER draft, never misattributing either way', reconciled[1].outcome === 'FAILED' && reconciled[1].failureReason === 'ACCEPTANCE_IDENTITY_CONFLICT');
        }
      }
    }

    // ---------- 9. [AURA-CI-DEBT-13] the full UI propose -> accept journey with EVERY weekday as "today", including Sunday ----------
    // For each date of the frozen anchor week, the request clock is 06:00
    // Asia/Kolkata on that date (sent through the same x-e2e-now seam, for
    // this section's requests only). Each weekday has its own isolated
    // user + GoalActivity (target 1). The real weekly-proposal endpoint
    // must offer only sessions from today through this week's Sunday --
    // never yesterday, never next week, never an elapsed instant -- and
    // the UI's own selection/request/reconciliation functions must commit
    // exactly one real row inside that range. On Sunday this is the
    // same-day case the suite could previously never reach.
    {
      const weekDates = Array.from({ length: 7 }, (_, i) => addCivilDays(planningLocalDate, i));
      check('9. fixture: the frozen anchor week covers all seven ISO weekdays Monday..Sunday exactly once', weekDates.every((d, i) => civilWeekday(d) === i + 1));
      for (const today of weekDates) {
        const dayLabel = `9. [today=${today}, ISO weekday ${civilWeekday(today)}]`;
        const nowIso = istInstantIso(today, '06:00');
        const u = await upsertUserByEmail({ email: `ci-debt-13-weekday-${civilWeekday(today)}-${Date.now()}@example.com`, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
        await updateBirthProfile(u.id, { birthDate: '1990-06-15', birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.0827, birthLongitude: 80.2707, birthTimezone: TZ });
        const t = await createTestSessionToken(u.id, u.email);
        const { goal: g } = await createGoalWithActivities({ userId: u.id, title: `Get fit (CI-DEBT-13 weekday ${civilWeekday(today)})`, targetDate: null, activities: [] });
        const a = await addGoalActivity(u.id, g.id, { title: 'Run', activityId: 'workout', rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 1 } });
        if (!a) throw new Error(`fixture setup failed: addGoalActivity (${dayLabel}) returned null`);
        check(`${dayLabel} fixture: the request clock resolves to ${today} in Asia/Kolkata`, getDatePartsInTimezone(TZ, new Date(nowIso)).dateStr === today);

        const propRes = await weeklyProposalRoute(fakeReq(t, { goalActivityId: a.id }, nowIso));
        const prop = parseWeeklyProposalResponseBody(await propRes.json(), propRes.status);
        check(`${dayLabel}: the real weekly-proposal endpoint returns at least one session`, prop.status === 'OK' && prop.proposals.length >= 1);
        if (prop.status !== 'OK' || prop.proposals.length === 0) throw new Error(`${dayLabel}: no proposal returned`);
        check(`${dayLabel}: every proposed session lies between today (${today}) and this week's Sunday (${weekBounds.endDate}), after the 06:00 IST clock, on its own claimed local date`, prop.proposals.every((p) => insideRemainingWeek(p, today, nowIso)));

        const drafts = buildSessionDraftsFromProposal(prop.proposals);
        const pending = selectSessionsPendingSubmission(drafts);
        const accRes = await weeklyAcceptRoute(fakeReq(t, buildWeeklyAcceptanceRequestBody(a.id, randomUUID(), pending), nowIso));
        const acc = parseWeeklyAcceptanceResponseBody(await accRes.json(), accRes.status);
        check(`${dayLabel}: the UI-built acceptance is genuinely ACCEPTED by the real weekly-accept endpoint`, acc.status === 'OK' && acc.summary.acceptedCount === pending.length && acc.summary.failedCount === 0);
        if (acc.status !== 'OK') throw new Error(`${dayLabel}: acceptance did not succeed`);
        const reconciled = applyAcceptanceSummaryToDrafts(drafts, pending, acc.summary);
        const rows = await sql(`SELECT id, status, "plannedStartAt" FROM "PlannedActivity" WHERE "userId" = $1`, [u.id]);
        check(`${dayLabel}: exactly one real UPCOMING row was committed, inside [${today}, ${weekBounds.endDate}] local, and the UI's own draft carries its real id`,
          rows.length === 1 && rows[0].status === 'UPCOMING' &&
          getDatePartsInTimezone(TZ, new Date(rows[0].plannedStartAt)).dateStr >= today &&
          getDatePartsInTimezone(TZ, new Date(rows[0].plannedStartAt)).dateStr <= weekBounds.endDate &&
          reconciled.some((d) => d.outcome === 'ACCEPTED' && d.plannedActivityId === rows[0].id));
      }
    }
  } finally {
    console.log(allPassed ? '\nALL WEEKLY PLAN REVIEW CLIENT DB CHECKS PASSED' : '\nSOME WEEKLY PLAN REVIEW CLIENT DB CHECKS FAILED');
    if (!allPassed) process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
