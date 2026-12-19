/**
 * AURA-UX-02-I2 (PM decision 2026-12-19) -- Home does not volunteer generic
 * work in the evening; configured hours (evening and overnight included) and
 * the user's own goals are respected. Selection only: timing search results,
 * scores and the order of what remains are untouched. Every clock is fixed.
 */
import { mayVolunteerWorkAt, mayVolunteerWorkLaterToday, isWorkActivity } from '../apps/web/lib/volunteeredWork';
import { selectDailyGreenLight, type DailyGreenLightDeps } from '../apps/web/lib/dailyGreenLight';
import { createRealDailyGreenLightDeps } from '../apps/web/lib/dailyGreenLightDeps';
import { buildDailyBriefingResult } from '../packages/recommendation/src/dailyAssistant';
import { runTimingSearch, type TimingSearchRequest } from '../packages/recommendation/src/timingSearch';
import { FULL_ACTIVITY_CATALOG } from '../packages/recommendation/src/personalizedTasks';
import { getActionCards, getActivityDiscoveryCards } from '../packages/recommendation/src/actionCards';
import { selectGoodRightNowCards } from '../apps/web/components/HomeDashboard';
import { buildIntentionalDaySuggestions } from '../apps/web/lib/dayBuilderOrchestrator';
import { buildDailyAgenda } from '../apps/web/lib/dailyAgenda';
import * as fs from 'fs';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 500) : ''}`);
  if (!ok) failures++;
}
const TZ = 'Asia/Kolkata';
const ist = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00+05:30`);
const MON = '2026-12-21', TUE = '2026-12-22', SUN = '2026-12-20', SAT = '2026-12-19';
const hours = (start: string, end: string, days = [1, 2, 3, 4, 5]) => ({ start, end, days });
const may = (day: string, time: string, wh: ReturnType<typeof hours> | null) => mayVolunteerWorkAt(ist(day, time), TZ, wh);

async function main() {
  // ---------- The rule ----------
  check('R1 no work hours: daytime yes, 16:59 yes, 17:00 / 19:30 / 21:00 / 00:30 no', may(MON, '10:00', null) && may(MON, '16:59', null) && !['17:00', '19:30', '21:00', '00:30'].some((t) => may(MON, t, null)));
  const office = hours('09:00', '18:00');
  check('R2 configured workday: only inside the hours (17:30 yes, 18:00 and 08:59 no)', may(MON, '17:30', office) && may(MON, '09:00', office) && !may(MON, '18:00', office) && !may(MON, '08:59', office));
  check('R3 on a day off from configured hours no work is volunteered, day or evening', !may(SUN, '10:00', office) && !may(SUN, '17:30', office));
  const evening = hours('14:00', '23:00');
  check('R4 a configured evening schedule is preserved (21:00 yes, 10:00 no)', may(MON, '21:00', evening) && !may(MON, '10:00', evening));
  const night = hours('22:00', '06:00');
  check('R5 overnight hours are preserved on both sides of midnight, for the shift that started on a workday', may(MON, '23:30', night) && may(TUE, '05:30', night) && !may(MON, '18:00', night) && !may(MON, '05:30', night));
  check('R5b the end of Friday night counts on Saturday; Saturday evening does not', may(SAT, '05:30', night) && !may(SAT, '23:30', night));
  check('R6 "later today" is true at 16:00, false at 17:00; true at 19:00 for an evening schedule', mayVolunteerWorkLaterToday(ist(MON, '16:00'), TZ, null) && !mayVolunteerWorkLaterToday(ist(MON, '17:00'), TZ, null) && mayVolunteerWorkLaterToday(ist(MON, '19:00'), TZ, evening));
  check('R7 the user\'s timezone decides, not the device (same instant: Kolkata evening, New York morning)', !mayVolunteerWorkAt(ist(MON, '19:30'), TZ, null) && mayVolunteerWorkAt(ist(MON, '19:30'), 'America/New_York', null));
  const prio = (day: string, time: string, wh: ReturnType<typeof hours> | null) => mayVolunteerWorkAt(ist(day, time), TZ, wh, true);
  check('R9 Work as a Day Builder priority allows evening work only where no work hours are configured (still not after midnight)', prio(MON, '19:30', null) && prio(MON, '23:30', null) && !prio(MON, '00:30', null));
  check('R10 the priority never overrides configured hours: not after work, not on a day off; an evening schedule is unchanged', !prio(MON, '19:30', office) && !prio(SUN, '19:30', office) && prio(MON, '21:00', evening) && !prio(MON, '10:00', evening));
  check('R8 work is Daily Rhythm\'s own classification; a card with no activity uses its category', isWorkActivity('deep-work') && isWorkActivity('task-5') && !isWorkActivity('workout') && isWorkActivity(undefined, 'FOCUS') && !isWorkActivity(undefined, 'MEAL'));

  // ---------- Good Right Now ----------
  const neutral = getActionCards('NEUTRAL');
  const day = selectGoodRightNowCards('NEUTRAL', []);
  check('G1 in working time the cards are exactly the existing ones, in the same order', JSON.stringify(day) === JSON.stringify(neutral.slice(0, 3)));
  for (const window of ['NEUTRAL', 'ABHIJIT', 'GULIKA', 'RAHU_KALAM', 'YAMA', 'BRAHMA']) {
    const cards = selectGoodRightNowCards(window, [], new Set(), undefined, false);
    const keptBase = getActionCards(window).filter((c) => !isWorkActivity(c.activityId, c.category)).map((c) => c.id);
    check(`G2 ${window}, no work volunteered: three cards, none of them work, the remaining cards keep their order`, cards.length === 3 && cards.every((c) => !isWorkActivity(c.activityId, c.category)) && JSON.stringify(cards.map((c) => c.id).slice(0, keptBase.length)) === JSON.stringify(keptBase.slice(0, 3)), cards.map((c) => c.title));
  }
  const order = getActivityDiscoveryCards('NEUTRAL', FULL_ACTIVITY_CATALOG.length).map((c) => c.id);
  const filled = selectGoodRightNowCards('NEUTRAL', [], new Set(), undefined, false).filter((c) => c.id.startsWith('activity-')).map((c) => order.indexOf(c.id));
  check('G3 replacements come from the existing ranking, in its order', filled.length > 0 && filled.every((n, i) => n >= 0 && (i === 0 || n > filled[i - 1])), filled);
  const focus = FULL_ACTIVITY_CATALOG.find((a) => a.id === 'deep-work')!.title.toLowerCase();
  check('G4 work just started here stays shown (its confirmation is never swapped away)', selectGoodRightNowCards('NEUTRAL', [focus], new Set([focus]), undefined, false).some((c) => c.activityId === 'deep-work'));

  // ---------- Suggested for you, through the production deps' own rule ----------
  const deps = (at: Date, workHours: Record<string, unknown>, goals: string[] = []): DailyGreenLightDeps & { searched: string[]; results: Array<{ id: string; candidates: string }> } => {
    const user = { id: 'u', timezone: TZ, availabilityConfigured: false, dailyRhythmWorkStart: null, dailyRhythmWorkEnd: null, dailyRhythmWorkDays: [], ...workHours } as never;
    const context = { now: at, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
    const searched: string[] = [], results: Array<{ id: string; candidates: string }> = [];
    return {
      searched, results,
      loadGoalActivityIds: async () => goals,
      loadPreferredDurations: async () => ({}),
      loadPlannedActivityIdsToday: async () => [],
      constrainedTimingSearch: async (request: TimingSearchRequest) => {
        searched.push(request.activityId!);
        const result = runTimingSearch(request);
        results.push({ id: request.activityId!, candidates: JSON.stringify(result.candidates) });
        return result;
      },
      mayVolunteer: createRealDailyGreenLightDeps(user, at, context).mayVolunteer,
    };
  };
  const run = async (time: string, workHours: Record<string, unknown> = {}, goals: string[] = []) => {
    const at = ist(MON, time);
    const context = { now: at, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
    const briefing = buildDailyBriefingResult(context);
    if (briefing.status !== 'OK') throw new Error('briefing');
    const d = deps(at, workHours, goals);
    return { result: await selectDailyGreenLight({ briefing: briefing.briefing, context }, d), deps: d, without: await selectDailyGreenLight({ briefing: briefing.briefing, context }, { ...deps(at, workHours, goals), mayVolunteer: undefined }) };
  };
  for (const time of ['17:30', '19:30', '20:45']) {
    const { result, deps: d } = await run(time);
    check(`S1 ${time}, no work hours: no work activity is suggested or even searched`, d.searched.length > 0 && d.searched.every((id) => !isWorkActivity(id)) && !(result.status === 'SUGGESTED' && isWorkActivity(result.activityId)), { searched: d.searched, result });
  }
  const before = await run('19:30');
  check('S2 the rule is what changes it: without it the same evening searches work', before.without.status !== 'UNAVAILABLE' && JSON.stringify(before.result) !== JSON.stringify(before.without), before.without);
  const morning = await run('08:30');
  check('S3 a daytime suggestion never starts work in the evening', morning.result.status !== 'SUGGESTED' || !isWorkActivity(morning.result.activityId) || mayVolunteerWorkAt(new Date(morning.result.opportunity.start), TZ, null), morning.result);
  const goal = await run('18:30', {}, ['deep-work']);
  check('S4 the user\'s own work goal is still suggested in the evening', goal.deps.searched[0] === 'deep-work' && JSON.stringify(goal.result) === JSON.stringify(goal.without) && goal.result.status === 'SUGGESTED' && goal.result.source === 'GOAL', goal.result);
  const shift = await run('18:30', { dailyRhythmWorkStart: '14:00', dailyRhythmWorkEnd: '23:00', dailyRhythmWorkDays: [1, 2, 3, 4, 5] });
  check('S5 a configured evening schedule still gets work suggestions', shift.deps.searched.some((id) => isWorkActivity(id)), shift.deps.searched);
  const direct = runTimingSearch({ mode: 'FIND', activityId: 'deep-work', durationMinutes: 30, horizon: 'TODAY', context: { now: ist(MON, '18:30'), latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 }, limit: 3 });
  check('S6 a search the user makes still finds evening work times (the engine is untouched)', direct.candidates.length > 0);

  // ---------- Day Builder ideas: Home only; Ask Aura and every other caller are unchanged ----------
  const ideas = async (time: string, volunteeredOnHome: boolean | undefined, over: Record<string, unknown> = {}) => {
    const now = ist(MON, time);
    const user = { id: 'u', timezone: TZ, latitude: 13.0827, longitude: 80.2707, availabilityConfigured: false, dailyRhythmWorkStart: null, dailyRhythmWorkEnd: null, dailyRhythmWorkDays: [], dayBuilderEnabled: true, dayBuilderMutedGroups: ['RELATIONSHIPS', 'FAMILY', 'SOCIAL', 'ENJOYMENT'], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], ...over } as never;
    const agenda = buildDailyAgenda({ now, localDate: MON, timezone: TZ, plans: [], moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] } as never);
    const searched: string[] = [];
    const [h, m] = time.split(':').map(Number);
    const result = await buildIntentionalDaySuggestions({ user, agenda, minuteOfDay: h * 60 + m, now, volunteeredOnHome, deps: {
      listSavedPeople: async () => [], listDayBuilderDismissals: async () => [],
      constrainedTimingSearch: async (request: TimingSearchRequest) => { searched.push(request.activityId!); return runTimingSearch(request) as never; },
    } });
    return { result, searched };
  };
  let workIdeasElsewhere = 0, workIdeasOnHome = 0, others = 0;
  for (const time of ['17:15', '18:00', '19:00', '20:00']) {
    const elsewhere = await ideas(time, undefined), home = await ideas(time, true);
    const work = (r: typeof home) => r.result.filter((s) => isWorkActivity(s.activityId)).length;
    workIdeasElsewhere += work(elsewhere); workIdeasOnHome += work(home);
    others += Number(JSON.stringify(home.result.filter((s) => !isWorkActivity(s.activityId)).map((s) => s.activityId)) === JSON.stringify(elsewhere.result.filter((s) => !isWorkActivity(s.activityId)).map((s) => s.activityId)));
  }
  check('D1 Home offers no evening work idea; other callers (Ask Aura) still get exactly what they got', workIdeasOnHome === 0 && workIdeasElsewhere > 0, { workIdeasOnHome, workIdeasElsewhere });
  const workCount = async (time: string, over: Record<string, unknown>) => (await ideas(time, true, over)).result.filter((s) => isWorkActivity(s.activityId)).length;
  const OFFICE_FIELDS = { dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: '18:00', dailyRhythmWorkDays: [1, 2, 3, 4, 5] };
  check('D4 with Work chosen as a priority and no work hours, Home may offer an evening work idea; with configured hours it may not', await workCount('19:00', { dayBuilderPriorities: ['WORK'] }) > 0 && await workCount('19:00', { dayBuilderPriorities: ['WORK'], ...OFFICE_FIELDS }) === 0);
  check('D2 the remaining ideas are the same', others === 4, others);
  const read = (p: string) => fs.readFileSync(p, 'utf8');
  check('D3 only Home\'s two routes turn the rule on; Ask Aura never does', /volunteeredOnHome: true/.test(read('apps/web/app/api/daily-assistant/guidance/route.ts')) && /volunteeredOnHome: true/.test(read('apps/web/app/api/my-day/suggestions/route.ts')) && !/volunteeredOnHome|volunteeredWork/.test(read('apps/web/lib/askAuraOrchestrator.ts') + read('apps/web/lib/constrainedTimingSearch.ts')));
  let lost = 0, compared = 0;
  for (let n = 0; n < 60; n++) {
    const now = new Date(ist('2026-12-01', '07:30').getTime() + n * 86_400_000);
    const context = { now, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
    const search = (limit: number) => runTimingSearch({ mode: 'FIND', activityId: 'deep-work', durationMinutes: 60, horizon: 'TODAY', context, limit }).candidates.filter((c) => c.label !== 'CAUTION' && mayVolunteerWorkAt(new Date(c.start), TZ, null));
    if (search(200).length === 0) continue;
    compared++; if (search(24).length === 0) lost++;
  }
  check('S7 looking at 24 times never loses a suitable daytime work time (60 days)', compared > 30 && lost === 0, { compared, lost });

  console.log(failures ? `\n${failures} FAILED` : '\nALL VOLUNTEERED WORK CHECKS PASSED');
  process.exit(failures ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
