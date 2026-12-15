/**
 * AURA-HOME-FIX-02 (H2) -- personalised Best For You / Right Now / timeline
 * opportunities now come from the SAME constrained recommendation engine as
 * Find a Time, Ask Aura and Daily Guidance (lib/constrainedTimingSearch.ts):
 * saved availability and existing plans as hard constraints, work hours as
 * the shared soft preference, every overlapping caution applied by the
 * engine. Live database (users/plans/availability are real rows); the guidance
 * pipeline, Home timeline composer and Right Now selector are the real code.
 *
 * Reference: Chennai, Wed 2026-12-09 (Gulika 10:36-12:02, Abhijit
 * 11:38-12:24, Rahu Kalam 12:02-13:27).
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/homeFix02BestForYouH2Db.test.ts
 */
import {
  upsertUserByEmail,
  updateBirthProfile,
  createPlannedActivity,
  deletePlannedActivity,
  cancelPlannedActivity,
  updateUserDayBuilderPrefs,
  setDailyWorkPreferences,
  clearDailyWorkPreferences,
  createUserAvailabilityPeriod,
  deleteUserAvailabilityPeriods,
  setAvailabilityConfigured,
  getUserById,
  listPlannedActivitiesForDay,
} from '../apps/web/lib/db';
import { buildPersonalDailyGuidance } from '../apps/web/lib/dailyGuidanceOrchestrator';
import { buildDailyAgenda } from '../apps/web/lib/dailyAgenda';
import { buildHomeTimeline } from '../apps/web/lib/homeTimelineComposer';
import { selectRightNowState, withoutStaleOpportunities, RIGHT_NOW_OPPORTUNITY_GRACE_MINUTES } from '../apps/web/lib/rightNowSelection';
import { runConstrainedTimingSearch, isSuitableOpportunity } from '../apps/web/lib/constrainedTimingSearch';
import { localDayBoundsUTC } from '../apps/web/lib/myDayOrchestrator';
import type { User } from '../apps/web/lib/db';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 600) : ''}`);
  if (!ok) failures++;
}

const TZ = 'Asia/Kolkata';
const DATE = '2026-12-09';
const at = (hhmm: string) => new Date(`${DATE}T${hhmm}:00+05:30`);
const ist = (iso: string | Date) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const istMin = (iso: string | Date) => { const [h, m] = ist(iso).split(':').map(Number); return h * 60 + m; };
const overlapsSpan = (s: string, e: string, from: string, to: string) => istMin(s) < istMin(at(to)) && istMin(at(from)) < istMin(e);

async function homeAt(user: User, now: Date) {
  const guidance = await buildPersonalDailyGuidance(user, now);
  const { from, to } = localDayBoundsUTC(DATE, TZ);
  const plans = await listPlannedActivitiesForDay(user.id, from, to);
  const agenda = buildDailyAgenda({ now, localDate: DATE, timezone: TZ, plans, moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] });
  const timeline = buildHomeTimeline({
    agenda,
    guidance: guidance.status === 'READY' ? guidance.guidance : null,
    selectedActivities: guidance.status === 'READY' ? guidance.selectedActivities : {},
    currentMinuteOfDay: istMin(now),
    timezone: TZ,
  });
  const opportunities = timeline.filter((i) => i.kind === 'OPPORTUNITY');
  return { guidance, timeline, opportunities, rightNow: selectRightNowState(withoutStaleOpportunities(timeline, now), now) };
}

async function main() {
  const user0 = await upsertUserByEmail({ email: 'test-home-fix-02-h2@example.com', cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  await updateBirthProfile(user0.id, { birthDate: '1990-06-15', birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.0827, birthLongitude: 80.2707, birthTimezone: TZ });
  await updateUserDayBuilderPrefs(user0.id, { dayBuilderEnabled: true, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], dayBuilderPrioritiesPromptDismissed: true });
  const planIds: string[] = [];
  const reset = async () => {
    // Every plan this test user has today (including leftovers from an aborted
    // run): only a completed or cancelled plan can be removed, so cancel first.
    planIds.splice(0);
    const { from, to } = localDayBoundsUTC(DATE, TZ);
    for (const p of await listPlannedActivitiesForDay(user0.id, from, to)) {
      if (p.status === 'UPCOMING') await cancelPlannedActivity(user0.id, p.id);
      await deletePlannedActivity(user0.id, p.id);
    }
    await clearDailyWorkPreferences(user0.id);
    await deleteUserAvailabilityPeriods(user0.id);
    await setAvailabilityConfigured(user0.id, false);
  };
  const plan = async (title: string, from: string, to: string) => {
    const p = await createPlannedActivity({ userId: user0.id, title, activityId: null, plannedStartAt: at(from), plannedEndAt: at(to), durationMinutes: (at(to).getTime() - at(from).getTime()) / 60000, windowType: 'NEUTRAL' });
    planIds.push(p.id);
  };

  try {
    await reset();

    // ---- Baseline: no work hours, no availability, no plans -----------------------------------
    const base = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Setup: guidance is READY with personalised opportunities today', base.guidance.status === 'READY' && base.opportunities.length > 0, base.guidance.status);
    const evening = base.opportunities.find((o) => istMin(o.start) === istMin(at('19:45')));
    check('Outside work hours (none set), 19:45: Right Now is the personalised opportunity starting now', base.rightNow.kind === 'OPPORTUNITY' && base.rightNow.item.start === evening?.start, { rn: base.rightNow.kind, item: base.rightNow.kind === 'OPPORTUNITY' ? [base.rightNow.item.title, ist(base.rightNow.item.start)] : null, opps: base.opportunities.map((o) => [o.title, ist(o.start), o.status]) });
    check('Every personalised opportunity is a suitable (non-Caution) engine result', base.opportunities.every((o) => o.status !== 'Caution'), base.opportunities.map((o) => o.status));

    // Consistency: each opportunity == the constrained Find a Time evaluation for the same activity/duration/constraints.
    if (base.guidance.status === 'READY' && base.rightNow.kind === 'OPPORTUNITY') {
      const item = base.rightNow.item;
      const activityId = item.metadata?.activityId!;
      const duration = item.metadata?.durationMinutes ?? Math.round((Date.parse(item.end!) - Date.parse(item.start)) / 60000);
      const u = (await getUserById(user0.id))!;
      const fat = await runConstrainedTimingSearch(u, { mode: 'FIND', activityId, durationMinutes: duration, horizon: 'TODAY', context: { now: at('19:45'), latitude: u.latitude, longitude: u.longitude, timezone: TZ, tzOffsetMinutes: 330, personalContext: undefined }, limit: 5 }, at('19:45'));
      const sameInstant = fat.candidates.find((c) => c.start === item.start);
      check('Consistency: the Right Now opportunity is a Find a Time candidate for identical inputs and constraints', !!sameInstant, { item: [activityId, duration, ist(item.start)], fat: fat.candidates.map((c) => ist(c.start) + ' ' + c.label) });
    }

    // Each constrained scenario below is CONTRASTED with this baseline: the same
    // 90-minute family dinner is offered at 19:45 when nothing constrains it.
    const baseDinner = base.opportunities.find((o) => o.metadata?.activityId === 'family-dinner');
    check('Baseline: a 90-minute family dinner is offered at 19:45 (positive control for the scenarios below)', !!baseDinner && ist(baseDinner.start) === '19:45' && istMin(baseDinner.end!) - istMin(baseDinner.start) === 90, baseDinner ? [ist(baseDinner.start), ist(baseDinner.end!)] : base.opportunities.map((o) => o.title));

    // ---- Right Now after work hours (work 09:00-18:00): offered, outside work ----------------
    await setDailyWorkPreferences(user0.id, { workStart: '09:00', workEnd: '18:00', workDays: [1, 2, 3, 4, 5] });
    const afterWork = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Outside work hours (work 09:00-18:00, now 19:45): Right Now offers a personalised opportunity', afterWork.rightNow.kind === 'OPPORTUNITY' && afterWork.opportunities.length > 0, afterWork.rightNow.kind);
    check('...and every personal opportunity lies outside working hours', afterWork.opportunities.length > 0 && afterWork.opportunities.every((o) => !overlapsSpan(o.start, o.end!, '09:00', '18:00')), afterWork.opportunities.map((o) => [o.title, ist(o.start)]));

    // ---- Right Now during work hours (work 09:00-21:00): the 19:45 dinner is NOT offered -----
    await setDailyWorkPreferences(user0.id, { workStart: '09:00', workEnd: '21:00', workDays: [1, 2, 3, 4, 5] });
    const work = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('During work hours (09:00-21:00, now 19:45): Right Now is NOT a personal opportunity (baseline offered one)', work.rightNow.kind !== 'OPPORTUNITY', work.rightNow.kind);
    check('During work hours: no personal opportunity is placed inside working hours (the baseline 19:45 dinner is gone)', !work.opportunities.some((o) => overlapsSpan(o.start, o.end!, '09:00', '21:00')) && !work.opportunities.some((o) => o.metadata?.activityId === 'family-dinner' && ist(o.start) === '19:45'), work.opportunities.map((o) => [o.title, ist(o.start)]));
    await clearDailyWorkPreferences(user0.id);

    // ---- Existing plans blocking the current window ---------------------------------------------
    await plan('Busy evening', '19:30', '21:00');
    const blocked = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Plan 19:30-21:00: Right Now is the plan itself, not an opportunity', blocked.rightNow.kind === 'ACTIVE_PLAN', blocked.rightNow.kind);
    check('Plan 19:30-21:00: no opportunity overlaps the plan (the baseline 19:45 dinner is gone)', blocked.opportunities.every((o) => !overlapsSpan(o.start, o.end!, '19:30', '21:00')), blocked.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    await reset();

    // ---- Activity duration vs the remaining suitable window ------------------------------------
    // Availability ending 21:30 leaves room for the full 90 minutes from 19:45 (positive) ...
    await createUserAvailabilityPeriod(user0.id, 3, '06:00', '21:30');
    await setAvailabilityConfigured(user0.id, true);
    const roomy = await homeAt((await getUserById(user0.id))!, at('19:45'));
    const roomyDinner = roomy.opportunities.find((o) => o.metadata?.activityId === 'family-dinner');
    check('Availability until 21:30: the 90-minute dinner at 19:45 fits and is offered', !!roomyDinner && ist(roomyDinner.start) === '19:45' && istMin(roomyDinner.end!) <= istMin(at('21:30')), roomy.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    await reset();
    // ... availability ending 21:00 leaves only 75 minutes: the 90-minute dinner must NOT be offered at 19:45.
    await createUserAvailabilityPeriod(user0.id, 3, '06:00', '21:00');
    await setAvailabilityConfigured(user0.id, true);
    const tight = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Availability until 21:00 (75 min left): the 90-minute dinner is NOT offered at 19:45 (duration exceeds the remaining window)', !tight.opportunities.some((o) => o.metadata?.activityId === 'family-dinner' && ist(o.start) === '19:45'), tight.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    check('Availability until 21:00: every offered opportunity fits entirely inside it', tight.opportunities.every((o) => istMin(o.end!) <= istMin(at('21:00'))), tight.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    check('Availability until 21:00: Right Now never offers an activity that would overrun it', tight.rightNow.kind !== 'OPPORTUNITY' || istMin(tight.rightNow.item.end!) <= istMin(at('21:00')), tight.rightNow.kind);
    await reset();

    // ---- No suitable activity or time ------------------------------------------------------------
    await plan('All day', '05:00', '23:59');
    const none = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Day fully booked: no personalised opportunity is invented', none.opportunities.length === 0, none.opportunities.map((o) => [o.title, ist(o.start)]));
    check('Day fully booked: Right Now is the plan (never a fabricated opportunity)', none.rightNow.kind === 'ACTIVE_PLAN', none.rightNow.kind);
    await reset();

    // ---- Right Now only while the evaluated start is fresh (review H-1) ------------------------
    const fresh = await homeAt((await getUserById(user0.id))!, at('19:45'));
    const dinner = fresh.opportunities.find((o) => o.metadata?.activityId === 'family-dinner')!;
    const rn = (hhmm: string) => selectRightNowState(withoutStaleOpportunities(fresh.timeline, at(hhmm)), at(hhmm));
    check(`Right Now offers the 19:45 dinner at 19:45 and within the ${RIGHT_NOW_OPPORTUNITY_GRACE_MINUTES}-minute grace (19:50)`, rn('19:45').kind === 'OPPORTUNITY' && rn('19:50').kind === 'OPPORTUNITY');
    check('...but not once its evaluated start is past the grace (19:51, 20:30, 21:10) -- most of it would already have elapsed', ['19:51', '20:30', '21:10'].every((t) => rn(t).kind !== 'OPPORTUNITY'), ['19:51', '20:30', '21:10'].map((t) => rn(t).kind));
    check('...while it stays on the full-day timeline', fresh.timeline.some((i) => i.id === dinner.id));
    const later = await homeAt((await getUserById(user0.id))!, at('20:30'));
    check('Fresh guidance fetched at 20:30 still finds opportunities, none starting before now', later.opportunities.length > 0 && later.opportunities.every((o) => istMin(o.start) >= istMin(at('20:30'))), later.opportunities.map((o) => [o.title, ist(o.start)]));
    check('Fresh guidance fetched at 20:30 re-evaluates from now: any Right Now opportunity starts within the grace of 20:30', later.rightNow.kind !== 'OPPORTUNITY' || Math.abs(istMin(later.rightNow.item.start) - istMin(at('20:30'))) <= RIGHT_NOW_OPPORTUNITY_GRACE_MINUTES, later.rightNow.kind === 'OPPORTUNITY' ? ist(later.rightNow.item.start) : later.rightNow.kind);
  } finally {
    await reset();
  }

  console.log(failures === 0 ? '\nALL HOME-FIX-02 H2 BEST-FOR-YOU (LIVE-DATABASE) CHECKS PASSED' : `\n${failures} HOME-FIX-02 H2 CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
