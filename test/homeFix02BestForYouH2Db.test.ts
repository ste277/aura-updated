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
import { selectRightNowState } from '../apps/web/lib/rightNowSelection';
import { runConstrainedTimingSearch, isSuitableOpportunity } from '../apps/web/lib/constrainedTimingSearch';
import { describeIntervalCautionOverlaps } from '../apps/web/lib/cautionOverlapText';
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
  return { guidance, timeline, opportunities, rightNow: selectRightNowState(timeline, now) };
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

    // ---- Right Now during work hours ------------------------------------------------------------
    await setDailyWorkPreferences(user0.id, { workStart: '09:00', workEnd: '21:00', workDays: [1, 2, 3, 4, 5] });
    const work = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('During work hours (09:00-21:00): Right Now never offers a personal opportunity inside working hours', work.rightNow.kind !== 'OPPORTUNITY' || !overlapsSpan(work.rightNow.item.start, work.rightNow.item.end!, '09:00', '21:00'), work.rightNow.kind === 'OPPORTUNITY' ? ist(work.rightNow.item.start) : work.rightNow.kind);
    check('During work hours: personal opportunities move outside working hours (or none are offered)', work.opportunities.every((o) => !overlapsSpan(o.start, o.end!, '09:00', '21:00')), work.opportunities.map((o) => [o.title, ist(o.start)]));
    const afterWork = await homeAt((await getUserById(user0.id))!, at('21:00'));
    check('Outside work hours (21:00, same day): Right Now can offer a personal opportunity again', afterWork.rightNow.kind === 'OPPORTUNITY' || afterWork.opportunities.length === 0, afterWork.rightNow.kind);
    await clearDailyWorkPreferences(user0.id);

    // ---- Existing plans blocking the current window ---------------------------------------------
    await plan('Busy evening', '19:30', '21:00');
    const blocked = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Plan 19:30-21:00: Right Now is the plan itself, not an opportunity', blocked.rightNow.kind === 'ACTIVE_PLAN', blocked.rightNow.kind);
    check('Plan 19:30-21:00: no opportunity overlaps the plan', blocked.opportunities.every((o) => !overlapsSpan(o.start, o.end!, '19:30', '21:00')), blocked.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    await reset();

    // ---- Activity duration exceeding the remaining suitable window -------------------------------
    // Saved availability on Wednesdays ends at 20:30: a 90-minute activity starting 19:45 would run past it.
    await createUserAvailabilityPeriod(user0.id, 3, '06:00', '20:30');
    await setAvailabilityConfigured(user0.id, true);
    const tight = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Availability ends 20:30: every opportunity fits ENTIRELY inside it (duration respected)', tight.opportunities.every((o) => istMin(o.end!) <= istMin(at('20:30')) && istMin(o.start) >= istMin(at('06:00'))), tight.opportunities.map((o) => [o.title, ist(o.start), ist(o.end!)]));
    check('Availability ends 20:30: Right Now never offers an activity that would overrun it', tight.rightNow.kind !== 'OPPORTUNITY' || istMin(tight.rightNow.item.end!) <= istMin(at('20:30')), tight.rightNow.kind === 'OPPORTUNITY' ? [ist(tight.rightNow.item.start), ist(tight.rightNow.item.end!)] : tight.rightNow.kind);
    await reset();

    // ---- No suitable activity or time ------------------------------------------------------------
    await plan('All day', '05:00', '23:59');
    const none = await homeAt((await getUserById(user0.id))!, at('19:45'));
    check('Day fully booked: no personalised opportunity is invented', none.opportunities.length === 0, none.opportunities.map((o) => [o.title, ist(o.start)]));
    check('Day fully booked: Right Now is the plan (never a fabricated opportunity)', none.rightNow.kind === 'ACTIVE_PLAN', none.rightNow.kind);
    await reset();

    // ---- Multiple overlapping cautions: any midday opportunity names every overlap ---------------
    const midday = await homeAt((await getUserById(user0.id))!, at('09:30'));
    const dayWindows = [
      { name: 'GULIKA', startMinute: 636, endMinute: 722 },
      { name: 'ABHIJIT', startMinute: 698, endMinute: 744 },
      { name: 'RAHU KALAM', startMinute: 722, endMinute: 807 },
    ];
    const notes = midday.opportunities.map((o) => ({ o: [o.title, ist(o.start), ist(o.end!)], note: describeIntervalCautionOverlaps(o.start, o.end!, TZ, dayWindows) }));
    const crossing = notes.filter((n) => overlapsSpan(`${DATE}T${n.o[1]}:00+05:30`, `${DATE}T${n.o[2]}:00+05:30`, '11:38', '12:24'));
    check('Any opportunity spanning the Abhijit overlap names Gulika and/or Rahu (never just one silently)', crossing.every((n) => /Gulika Kalam|Rahu Kalam/.test(n.note)), crossing);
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
