/**
 * AURA-HOME-FIX-02 -- Daily Guidance recommendation consistency and
 * truthful presentation. DB-free: every DB read is an injected fake; every
 * timing judgment is the REAL engine (runTimingSearch via the shared
 * runConstrainedTimingSearch that Find a Time, Ask Aura and Home's Daily
 * Guidance suggestion now all use).
 *
 * Reference day: Chennai (13.0827, 80.2707), Asia/Kolkata, Wed 2026-12-09.
 * Brahma 04:43-05:31, Gulika 10:36-12:02, Abhijit 11:38-12:24,
 * Rahu Kalam 12:02-13:27.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/homeFix02GuidanceConsistency.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { buildDailyBriefingResult, type DailyAssistantContext, type DailyBriefing } from '../packages/recommendation/src/dailyAssistant';
import { runTimingSearch, type TimingSearchRequest } from '../packages/recommendation/src/timingSearch';
import { describeCautionOverlaps, formatCautionOverlapList, findWindowOverlaps } from '../packages/panchang/src/windowOverlap';
import { computeDailyEnergyInsight } from '../apps/web/lib/scoreEngine';
import { runConstrainedTimingSearch, isSuitableOpportunity, type ConstrainedTimingUser, type ConstrainedTimingSearchDeps } from '../apps/web/lib/constrainedTimingSearch';
import { selectDailyGreenLight, type DailyGreenLightDeps } from '../apps/web/lib/dailyGreenLight';
import { memoizeConstraintLoader } from '../apps/web/lib/dailyGreenLightDeps';
import { describeIntervalCautionOverlaps } from '../apps/web/lib/cautionOverlapText';
import { orchestrateAskAura } from '../apps/web/lib/askAuraOrchestrator';
import { parseAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { getWindowTone } from '../apps/web/components/HomeDashboard';
import { FULL_ACTIVITY_CATALOG } from '../packages/recommendation/src/personalizedTasks';
import { toSolarWindowType } from '../apps/web/components/Timeline';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 600) : ''}`);
  if (!ok) failures++;
}

const TZ = 'Asia/Kolkata';
const CHENNAI = { latitude: 13.0827, longitude: 80.2707 };
const at = (iso: string): DailyAssistantContext => ({ now: new Date(iso), ...CHENNAI, timezone: TZ, tzOffsetMinutes: 330 });
const T0517 = '2026-12-08T23:47:00Z'; // 05:17 IST (inside Brahma)
const T1000 = '2026-12-09T04:30:00Z'; // 10:00 IST (Abhijit approaching)
const ist = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const istMinute = (iso: string) => { const [h, m] = ist(iso).split(':').map(Number); return h * 60 + m; };

const NO_WORK: ConstrainedTimingUser = { id: 'u-fix02', timezone: TZ, availabilityConfigured: false, dailyRhythmWorkStart: null, dailyRhythmWorkEnd: null, dailyRhythmWorkDays: [] } as ConstrainedTimingUser;
const OFFICE: ConstrainedTimingUser = { ...NO_WORK, dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: '18:00', dailyRhythmWorkDays: [1, 2, 3, 4, 5] } as ConstrainedTimingUser;

function constraintDeps(plans: Array<{ start: string; end: string }> = []): ConstrainedTimingSearchDeps {
  return {
    loadConstraintInputs: async () => ({
      availability: { configured: false, periods: [] },
      plans: plans.map((p) => ({ start: new Date(p.start), end: new Date(p.end), status: 'UPCOMING' as const })),
    }),
  };
}
function greenLightDeps(opts: { user?: ConstrainedTimingUser; goals?: string[]; preferred?: Record<string, number>; plannedIds?: string[]; plans?: Array<{ start: string; end: string }>; fail?: boolean; now: string }): DailyGreenLightDeps & { searches: TimingSearchRequest[] } {
  const searches: TimingSearchRequest[] = [];
  return {
    searches,
    loadGoalActivityIds: async () => { if (opts.fail) throw new Error('db down'); return opts.goals ?? []; },
    loadPreferredDurations: async () => opts.preferred ?? {},
    loadPlannedActivityIdsToday: async () => opts.plannedIds ?? [],
    constrainedTimingSearch: async (request) => {
      searches.push(request);
      return runConstrainedTimingSearch(opts.user ?? NO_WORK, request, new Date(opts.now), constraintDeps(opts.plans));
    },
  };
}
function briefingAt(iso: string): DailyBriefing {
  const r = buildDailyBriefingResult(at(iso));
  if (r.status !== 'OK') throw new Error(`briefing ${r.status}`);
  return r.briefing;
}

async function main() {
  // =========================================================================
  // 1. Chennai 2026-12-09: Brahma active, Abhijit overlapped by Gulika + Rahu
  // =========================================================================
  const b0517 = briefingAt(T0517);
  check('Chennai 05:17: Brahma is the active window, Abhijit peak UPCOMING', b0517.activeWindow === 'BRAHMA' && b0517.briefingState === 'UPCOMING' && b0517.peakWindow.windowType === 'ABHIJIT');
  const cw = b0517.commencementCaution.cautionWindows;
  check('Peak overlaps BOTH Gulika Kalam and Rahu Kalam (not Gulika only)', cw.map((w) => w.windowType).join(',') === 'GULIKA,RAHU_KALAM', cw.map((w) => w.windowType));
  check('Gulika overlap: 11:38-12:02, 24 min, PARTIAL', cw[0]?.overlapStartTime === '11:38 AM' && cw[0]?.overlapEndTime === '12:02 PM' && cw[0]?.overlapMinutes === 24 && cw[0]?.coverage === 'PARTIAL', cw[0]);
  check('Rahu overlap: 12:02-12:24, 22 min, PARTIAL', cw[1]?.overlapStartTime === '12:02 PM' && cw[1]?.overlapEndTime === '12:24 PM' && cw[1]?.overlapMinutes === 22 && cw[1]?.coverage === 'PARTIAL', cw[1]);
  check('Package briefing never fabricates a green light (null until evaluated)', b0517.greenLight === null);
  check('nextAction states timing only (no activity named)', b0517.nextAction === 'Abhijit Muhurtham begins at 11:38 AM.', b0517.nextAction);
  check('notificationText names no activity ("heavy lifting" gone)', !/heavy|lifting|green light/i.test(b0517.notificationText), b0517.notificationText);
  const brahmaTone = getWindowTone(computeDailyEnergyInsight([], 'BRAHMA', 0).score, 'BRAHMA');
  check('Brahma general rating unchanged: score 7.8, pill "Best Time"', computeDailyEnergyInsight([], 'BRAHMA', 0).score === 7.8 && brahmaTone.pill === 'Best Time');
  check('Brahma wording is contextual, not the generic "momentum-building work"', brahmaTone.label === 'Quiet Clarity' && /meditation|reflection/i.test(brahmaTone.description) && !/momentum/i.test(brahmaTone.description), brahmaTone);
  check('Brahma theme is contextual', /pre-dawn/i.test(computeDailyEnergyInsight([], 'BRAHMA', 0).themeText));

  // =========================================================================
  // 2. Shared overlap helper: partial, full, multiple, touching, filter
  // =========================================================================
  const W = [
    { type: 'GULIKA' as const, label: 'Gulika Kalam', start: 636, end: 722 },
    { type: 'ABHIJIT' as const, label: 'Abhijit Muhurtham', start: 698, end: 744 },
    { type: 'RAHU_KALAM' as const, label: 'Rahu Kalam', start: 722, end: 807 },
  ];
  const multi = describeCautionOverlaps(698, 744, W);
  check('Helper: Abhijit span -> two PARTIAL overlaps in time order, favourable windows ignored', multi.length === 2 && multi.every((o) => o.coverage === 'PARTIAL') && multi[0].type === 'GULIKA' && multi[1].type === 'RAHU_KALAM', multi);
  check('Helper: wording "Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)"', formatCautionOverlapList(multi.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapLength }))) === 'Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)');
  const full = describeCautionOverlaps(750, 765, W);
  check('Helper: a span entirely inside Rahu Kalam is FULL ("throughout")', full.length === 1 && full[0].coverage === 'FULL' && formatCautionOverlapList([{ label: full[0].label, coverage: full[0].coverage, minutes: full[0].overlapLength }]) === 'Rahu Kalam (throughout)');
  check('Helper: touching boundaries do not overlap (half-open)', describeCautionOverlaps(722, 722, W).length === 0 && describeCautionOverlaps(600, 636, W).length === 0);
  check('Helper: include filter reports favourable windows for a caution row', describeCautionOverlaps(636, 722, W, (t) => t === 'ABHIJIT').map((o) => `${o.type}:${o.overlapLength}:${o.coverage}`).join() === 'ABHIJIT:24:PARTIAL');
  check('Explore presence helper still symmetric (unchanged)', findWindowOverlaps([
    { type: 'ABHIJIT', label: 'A', start: '2026-12-09T06:08:00Z', end: '2026-12-09T06:54:00Z' },
    { type: 'RAHU_KALAM', label: 'R', start: '2026-12-09T06:32:00Z', end: '2026-12-09T07:57:00Z' },
  ] as any).every((o) => o.overlaps.length === 1));
  check('Timeline name mapping: "RAHU KALAM" -> RAHU_KALAM, "GULIKA" -> GULIKA, junk -> null', toSolarWindowType('RAHU KALAM') === 'RAHU_KALAM' && toSolarWindowType('GULIKA') === 'GULIKA' && toSolarWindowType('Next Shift') === null);

  // Timing candidates carry the same overlaps (Find a Time + Ask Aura)
  const check1138 = runTimingSearch({ mode: 'CHECK', activityId: 'workout', durationMinutes: 45, candidateStart: '2026-12-09T06:08:00Z', context: at(T0517) }).requestedCandidate!;
  check('CHECK workout 11:38-12:23: CAUTION (activity-specific suitability)', check1138.label === 'CAUTION' && !isSuitableOpportunity(check1138));
  check('CHECK workout 11:38-12:23: overlaps Gulika 24 min + Rahu 21 min, both PARTIAL', (check1138.cautionOverlaps ?? []).map((o) => `${o.windowType}:${o.overlapMinutes}:${o.coverage}`).join() === 'GULIKA:24:PARTIAL,RAHU_KALAM:21:PARTIAL', check1138.cautionOverlaps);
  const checkFull = runTimingSearch({ mode: 'CHECK', activityId: 'tea-break', durationMinutes: 15, candidateStart: '2026-12-09T07:00:00Z', context: at(T0517) }).requestedCandidate!;
  check('CHECK tea break 12:30-12:45: one FULL Rahu overlap (reported whatever the label)', (checkFull.cautionOverlaps ?? []).length === 1 && checkFull.cautionOverlaps![0].coverage === 'FULL' && checkFull.cautionOverlaps![0].windowType === 'RAHU_KALAM' && checkFull.cautionOverlaps![0].overlapMinutes === 15, { o: checkFull.cautionOverlaps, l: checkFull.label });
  check('Overlap facts are descriptive only: score/label identical to the engine run without them', (() => {
    const again = runTimingSearch({ mode: 'CHECK', activityId: 'tea-break', durationMinutes: 15, candidateStart: '2026-12-09T07:00:00Z', context: at(T0517) }).requestedCandidate!;
    return again.score === checkFull.score && again.label === checkFull.label;
  })());

  // =========================================================================
  // 3. Workout with an evening alternative (Abhijit approaching at 10:00)
  // =========================================================================
  {
    const briefing = briefingAt(T1000);
    const deps = greenLightDeps({ goals: ['workout'], now: T1000 });
    const g = await selectDailyGreenLight({ briefing, context: at(T1000) }, deps);
    check('10:00 goal workout: SUGGESTED for the goal', g.status === 'SUGGESTED' && g.activityId === 'workout' && g.source === 'GOAL', g);
    if (g.status === 'SUGGESTED') {
      const m = istMinute(g.opportunity.start);
      check('...at an evening time (not the approaching Abhijit/Rahu/Gulika span)', m >= 18 * 60 && !(m < 807 && m + g.durationMinutes > 636), ist(g.opportunity.start));
      check('...with a suitable engine label', g.opportunity.label !== ('CAUTION' as string));
      check('...evaluated over TODAY through the constrained Find a Time search', deps.searches[0]?.mode === 'FIND' && deps.searches[0]?.horizon === 'TODAY' && deps.searches[0]?.activityId === 'workout');
    }
  }

  // =========================================================================
  // 4. Workout during weekday working hours (Wed, work 09:00-18:00)
  // =========================================================================
  {
    const r = await runConstrainedTimingSearch(OFFICE, { mode: 'FIND', activityId: 'workout', durationMinutes: 45, horizon: 'TODAY', context: at(T0517), limit: 3 }, new Date(T0517), constraintDeps());
    check('Work hours: no workout candidate inside 09:00-18:00', r.candidates.length > 0 && r.candidates.every((c) => istMinute(c.end) <= 9 * 60 || istMinute(c.start) >= 18 * 60), r.candidates.map((c) => ist(c.start)));
    check('Work hours: constraintsApplied reports CONFIGURED work hours', r.constraintsApplied?.workHours === 'CONFIGURED');
    const midday = runTimingSearch({ mode: 'CHECK', activityId: 'workout', durationMinutes: 45, candidateStart: '2026-12-09T06:30:00Z', context: at(T0517) }).requestedCandidate!;
    check('A workout requested at 12:00 (work hours, peak overlap) is not suitable', !isSuitableOpportunity(midday), midday.label);
    const g = await selectDailyGreenLight({ briefing: briefingAt(T0517), context: at(T0517) }, greenLightDeps({ user: OFFICE, goals: ['workout'], now: T0517 }));
    check('Work hours: the goal workout suggestion is outside working hours', g.status === 'SUGGESTED' && (istMinute(g.opportunity.start) >= 18 * 60 || istMinute(g.opportunity.end) <= 9 * 60), g.status === 'SUGGESTED' ? ist(g.opportunity.start) : g);
  }

  // =========================================================================
  // 4b. H2 -- work-hours policy: PREFER (user-initiated searches) vs REQUIRE
  //     (recommendations Aura volunteers), one shared rule.
  // =========================================================================
  {
    // Work 05:00-23:59: no outside-work time is left today, so PREFER falls back to in-work times.
    const LONG: ConstrainedTimingUser = { ...NO_WORK, dailyRhythmWorkStart: '05:00', dailyRhythmWorkEnd: '23:59', dailyRhythmWorkDays: [1, 2, 3, 4, 5] } as ConstrainedTimingUser;
    const req = { mode: 'FIND' as const, activityId: 'workout', durationMinutes: 30, horizon: 'TODAY' as const, context: at(T1000), limit: 3 };
    const prefer = await runConstrainedTimingSearch(LONG, req, new Date(T1000), constraintDeps());
    const require = await runConstrainedTimingSearch(LONG, req, new Date(T1000), constraintDeps(), { workHours: 'REQUIRE' });
    const inWork = (c: { start: string; end: string }) => istMinute(c.start) < 23 * 60 + 59 && istMinute(c.end) > 5 * 60;
    check('PREFER (Find a Time/Ask Aura): falls back to in-work times when none are outside (user still sees options)', prefer.candidates.length > 0 && prefer.candidates.some(inWork), prefer.candidates.map((c) => ist(c.start)));
    check('REQUIRE (Home recommendations): never an in-work time for a personal activity', require.candidates.every((c) => !inWork(c)), require.candidates.map((c) => ist(c.start)));
    const office = await runConstrainedTimingSearch(OFFICE, req, new Date(T1000), constraintDeps());
    const officeReq = await runConstrainedTimingSearch(OFFICE, req, new Date(T1000), constraintDeps(), { workHours: 'REQUIRE' });
    check('When outside-work times exist, REQUIRE == PREFER (same instants, same order)', JSON.stringify(officeReq.candidates.map((c) => c.start)) === JSON.stringify(office.candidates.filter((c) => !(istMinute(c.start) < 18 * 60 && istMinute(c.end) > 9 * 60)).map((c) => c.start)), { prefer: office.candidates.map((c) => ist(c.start)), require: officeReq.candidates.map((c) => ist(c.start)) });
    const noRhythm = await runConstrainedTimingSearch(NO_WORK, req, new Date(T1000), constraintDeps());
    const noRhythmReq = await runConstrainedTimingSearch(NO_WORK, req, new Date(T1000), constraintDeps(), { workHours: 'REQUIRE' });
    check('No work hours configured: REQUIRE is byte-identical to PREFER', JSON.stringify(noRhythm) === JSON.stringify(noRhythmReq));
  }

  // =========================================================================
  // 5. No suitable opportunity -> stated honestly
  // =========================================================================
  {
    // (a) One activity: work hours + an existing plan 18:00-24:00 leave a
    // workout no suitable time today (only a CAUTION morning slot remains).
    const evening = [{ start: '2026-12-09T12:30:00Z', end: '2026-12-09T18:30:00Z' }];
    const r = await runConstrainedTimingSearch(OFFICE, { mode: 'FIND', activityId: 'workout', durationMinutes: 45, horizon: 'TODAY', context: at(T0517), limit: 3 }, new Date(T0517), constraintDeps(evening));
    check('Workout, work hours + evening booked: Find a Time has no suitable candidate', !r.candidates.some(isSuitableOpportunity), r.candidates.map((c) => `${ist(c.start)} ${c.label}`));
    const ask = await orchestrateAskAura(
      parseAskAuraRequest('find a time for a workout today', { now: new Date(T0517), timezone: TZ } as any),
      { userId: 'u', user: { id: 'u' } as any, context: at(T0517), activeWindow: 'BRAHMA', constrainedTimingSearch: (req) => runConstrainedTimingSearch(OFFICE, req, new Date(T0517), constraintDeps(evening)) }
    );
    check('Ask Aura (same inputs): says no suitable time, offers no Plan this', /couldn't find a genuinely suitable time|couldn't find a strong time/i.test(ask.message) && (ask.actions ?? []).length === 0, { message: ask.message, actions: ask.actions });
    // (b) Whole day: an existing plan covers the rest of today -> nothing is suggested.
    const restOfDay = [{ start: '2026-12-08T23:40:00Z', end: '2026-12-09T18:30:00Z' }];
    const g = await selectDailyGreenLight({ briefing: briefingAt(T0517), context: at(T0517) }, greenLightDeps({ goals: ['workout'], plans: restOfDay, now: T0517 }));
    check('Rest of day booked: green light is NONE_SUITABLE (not a fabricated suggestion)', g.status === 'NONE_SUITABLE', g);
    if (g.status === 'NONE_SUITABLE') check('NONE_SUITABLE names the activities evaluated, goal first', g.evaluatedTitles.length > 0 && /workout|training/i.test(g.evaluatedTitles[0]), g.evaluatedTitles);
  }

  // =========================================================================
  // 6. Missing preferences, missing location, genuine solar failure, missing data
  // =========================================================================
  {
    const deps = greenLightDeps({ goals: ['workout'], preferred: {}, now: T1000 });
    const g = await selectDailyGreenLight({ briefing: briefingAt(T1000), context: at(T1000) }, deps);
    const catalogDefault = FULL_ACTIVITY_CATALOG.find((a) => a.id === 'workout')?.defaultDurationMinutes ?? 30;
    check(`Missing duration preference -> catalog default duration (workout ${catalogDefault}, same default as Ask Aura/Plan)`, g.status === 'SUGGESTED' && g.durationMinutes === catalogDefault && deps.searches[0]?.durationMinutes === catalogDefault, g);
    const pref = greenLightDeps({ goals: ['workout'], preferred: { workout: 60 }, now: T1000 });
    const g2 = await selectDailyGreenLight({ briefing: briefingAt(T1000), context: at(T1000) }, pref);
    check('Saved duration preference is used (60)', g2.status === 'SUGGESTED' && g2.durationMinutes === 60 && pref.searches[0]?.durationMinutes === 60);
    const noGoals = await selectDailyGreenLight({ briefing: briefingAt(T1000), context: at(T1000) }, greenLightDeps({ now: T1000 }));
    check('No goals/preferences at all: still a ranked, evaluated suggestion (source RECOMMENDED)', noGoals.status === 'SUGGESTED' && noGoals.source === 'RECOMMENDED', noGoals);
    const fail = await selectDailyGreenLight({ briefing: briefingAt(T1000), context: at(T1000) }, greenLightDeps({ fail: true, now: T1000 }));
    check('Unreadable user data -> UNAVAILABLE, never "nothing suitable"', fail.status === 'UNAVAILABLE');
    // Review H1: a failing evaluation (e.g. the DB during a search) must not
    // escape and fail the briefing route -- it degrades to UNAVAILABLE.
    const throwing = await selectDailyGreenLight(
      { briefing: briefingAt(T1000), context: at(T1000) },
      { ...greenLightDeps({ goals: ['workout'], now: T1000 }), constrainedTimingSearch: async () => { throw new Error('pg: connection terminated'); } }
    ).then((v) => v, (e) => ({ rejected: String(e) }));
    check('A search that throws -> UNAVAILABLE (never rejects, never 500s the briefing)', (throwing as any).status === 'UNAVAILABLE', throwing);
    // Review M2: availability + plans are read once per briefing.
    let reads = 0;
    const loader = memoizeConstraintLoader((async () => { reads++; return { availability: { configured: false, periods: [] }, plans: [] }; }) as any);
    const memoDeps = { loadConstraintInputs: loader };
    const memoGreen = await selectDailyGreenLight(
      { briefing: briefingAt(T0517), context: at(T0517) },
      { ...greenLightDeps({ goals: ['workout'], now: T0517 }), loadPlannedActivityIdsToday: async () => [], constrainedTimingSearch: (req) => runConstrainedTimingSearch(NO_WORK, req, new Date(T0517), memoDeps) }
    );
    check('Constraint inputs are loaded once per briefing, however many candidates are searched', reads === 1 && memoGreen.status !== 'UNAVAILABLE', { reads, status: memoGreen.status });
    // Review M3: Home's own opportunities (timeline rows + spotlight) use the same overlap wording.
    const homeDayWindows = [
      { name: 'GULIKA', startMinute: 636, endMinute: 722 },
      { name: 'ABHIJIT', startMinute: 698, endMinute: 744 },
      { name: 'RAHU KALAM', startMinute: 722, endMinute: 807 },
      { name: 'BRAHMA', startMinute: 283, endMinute: 331 },
    ];
    check('Home opportunity overlap note (11:38-12:24 IST) == briefing wording', describeIntervalCautionOverlaps('2026-12-09T06:08:00Z', '2026-12-09T06:54:00Z', TZ, homeDayWindows) === 'Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)');
    check('Home opportunity overlap note: none for a Brahma meditation', describeIntervalCautionOverlaps('2026-12-08T23:15:00Z', '2026-12-08T23:35:00Z', TZ, homeDayWindows) === '');
    const noLocation = buildDailyBriefingResult({ now: new Date(T0517), latitude: Number.NaN, longitude: Number.NaN, timezone: TZ, tzOffsetMinutes: 330 });
    check('Missing location -> CALCULATION_UNAVAILABLE (no briefing, no green light)', noLocation.status === 'CALCULATION_UNAVAILABLE', noLocation.status);
    const polarCtx: DailyAssistantContext = { now: new Date('2026-12-21T10:00:00Z'), latitude: 78.2232, longitude: 15.6267, timezone: 'Arctic/Longyearbyen', tzOffsetMinutes: 60 };
    const polar = buildDailyBriefingResult(polarCtx);
    check('Genuine solar failure (Svalbard polar night) -> UNAVAILABLE briefing', polar.status === 'UNAVAILABLE');
    const polarGreen = await selectDailyGreenLight(
      { briefing: { activeWindow: 'UNAVAILABLE', peakWindow: { name: 'x', startTime: '', endTime: '' } } as any, context: polarCtx },
      { loadGoalActivityIds: async () => ['workout'], loadPreferredDurations: async () => ({}), loadPlannedActivityIdsToday: async () => [], constrainedTimingSearch: async (req) => runTimingSearch(req) }
    );
    check('Solar failure inside the evaluation -> UNAVAILABLE, never NONE_SUITABLE', polarGreen.status === 'UNAVAILABLE', polarGreen);
    const empty = computeDailyEnergyInsight([], 'NEUTRAL', 600);
    check('No windows: nextShift has no fabricated time or score', empty.nextShift.startTime === null && empty.nextShift.startsIn === null && empty.nextShift.score === null);
    const pageSrc = fs.readFileSync(path.join(__dirname, '..', 'apps', 'web', 'app', 'page.tsx'), 'utf8');
    check('page.tsx no longer contains the hard-coded next-shift fallbacks', !/'04:30 AM'|'11:40 AM'|'In 1h 20m'|'In 45m'/.test(pageSrc));
  }

  // =========================================================================
  // 7. Consistency: Home suggestion == Find a Time == Ask Aura (equivalent inputs)
  // =========================================================================
  {
    const ctx = at(T1000);
    const home = await selectDailyGreenLight({ briefing: briefingAt(T1000), context: ctx }, greenLightDeps({ user: OFFICE, goals: ['workout'], now: T1000 }));
    const duration = home.status === 'SUGGESTED' ? home.durationMinutes : 30;
    const findATime = await runConstrainedTimingSearch(OFFICE, { mode: 'FIND', activityId: 'workout', durationMinutes: duration, horizon: 'TODAY', context: ctx, limit: 3 }, new Date(T1000), constraintDeps());
    const firstSuitable = findATime.candidates.find(isSuitableOpportunity);
    const askParsed = parseAskAuraRequest('find a time for a workout today', { now: new Date(T1000), timezone: TZ } as any);
    const ask = await orchestrateAskAura(askParsed, { userId: 'u', user: { id: 'u' } as any, context: ctx, activeWindow: 'GULIKA', constrainedTimingSearch: (req) => runConstrainedTimingSearch(OFFICE, req, new Date(T1000), constraintDeps()) });
    const askBest = (ask.cards?.[0] as any)?.best;
    check('Ask Aura parsed the equivalent request (FIND workout today)', askParsed.intent === 'TIMING_FIND' && askParsed.activityId === 'workout', { intent: askParsed.intent, a: askParsed.activityId });
    check('All three surfaces evaluate the same duration', !!askBest && Date.parse(askBest.end) - Date.parse(askBest.start) === duration * 60000, { duration, askBest });
    check('Home suggestion == Find a Time first suitable (same instant, label, score)', home.status === 'SUGGESTED' && !!firstSuitable && home.opportunity.start === firstSuitable.start && home.opportunity.label === firstSuitable.label && home.opportunity.score === firstSuitable.score, { home: home.status === 'SUGGESTED' ? home.opportunity : home, fat: firstSuitable });
    check('Ask Aura best == Find a Time first suitable (same instant and label)', !!askBest && !!firstSuitable && askBest.start === firstSuitable.start && askBest.label === firstSuitable.label, { askBest, fat: firstSuitable?.start });
    check('Overlap facts agree: Home suggestion overlaps == Find a Time candidate overlaps', home.status === 'SUGGESTED' && JSON.stringify(home.opportunity.cautionOverlaps) === JSON.stringify(firstSuitable?.cautionOverlaps ?? []));
    if (home.status === 'SUGGESTED') {
      const recheck = runTimingSearch({ mode: 'CHECK', activityId: home.activityId, durationMinutes: home.durationMinutes, candidateStart: home.opportunity.start, context: ctx }).requestedCandidate!;
      check('Plan this re-check at the evaluated instant reproduces the same suitable label', recheck.start === home.opportunity.start && isSuitableOpportunity(recheck) && recheck.label === home.opportunity.label, { recheck: recheck.label, home: home.opportunity.label });
    }
  }

  console.log(failures === 0 ? '\nALL HOME-FIX-02 GUIDANCE CONSISTENCY CHECKS PASSED' : `\n${failures} HOME-FIX-02 CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
