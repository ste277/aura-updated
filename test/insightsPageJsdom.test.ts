/**
 * AURA-UX-02 Insights -- the one-page screen (jsdom): what is shown and when, its wording, its actions and its states.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/insightsPageJsdom.test.ts
 */
import { React, mount, act, click } from './jsdomReactHarness';
import { pinClock } from './rel04PinnedClock';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
(global as any).HTMLElement = (window as any).HTMLElement;
const { InsightsView } = require('../apps/web/components/InsightsView');
verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 500)}` : ''}`);
}
const text = (s = 'body') => (document.querySelector(s)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const section = (name: string) => document.querySelector(`[data-insights="${name}"]`) as HTMLElement | null;
const shown = () => [...document.querySelectorAll<HTMLElement>('[data-insights]')].map((e) => e.dataset.insights).join();
const button = (label: string | RegExp, root: ParentNode = document) => [...root.querySelectorAll('button')].find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? ''))) as HTMLButtonElement;
const settle = async (what: () => unknown) => { const end = performance.now() + 4000; while (!what() && performance.now() < end) await act(async () => { await new Promise((r) => setImmediate(r)); }); return Boolean(what()); };

const rhythm = (done: number, planned: number) => ({ kind: 'N_PER_WEEK', targetPerWeek: 3, completedThisWeek: done, committedThisWeek: planned, remainingThisWeek: 0, eligibleForAnotherOccurrence: false });
const goal = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, title, kind: 'FINITE', activities: [item('COMPLETED'), item('COMPLETED'), item(), item(), item(), item('DISMISSED')], ...over });
const item = (derivedState = 'SUGGESTED', rhythmView: unknown = { kind: 'NONE' }, paused = false) => ({ id: `a${n++}`, title: 'x', derivedState, paused, rhythm: rhythmView });
const suggestion = (signal: string, cta: Record<string, unknown>, message = 'Server wording.') => ({ id: signal, signal, message, evidence: 'x', subjectId: signal, cta: { label: 'Open', action: 'OPEN_PLAN_REVIEW', ...cta } });
const report = (over: Record<string, unknown> = {}) => ({ week: { startDate: '2026-12-21', endDate: '2026-12-27', plans: { ahead: 0, skipped: 0, moved: 0 } }, goals: [], awaitingConfirmation: { count: 0, items: [], truncated: false }, planningStatus: {}, suggestions: { primary: null, secondary: [] }, ...over });
let n = 0;
const log = (local: string, over: Record<string, unknown> = {}) => ({ id: `l${n++}`, activityTitle: 'Secret title', activeWindow: 'NEUTRAL', loggedAt: new Date(`${local}:00+05:30`), logSource: 'MANUAL', ...over });

let answers: Record<string, () => Response | Promise<Response>> = {};
const asked: string[] = [];
(global as any).fetch = async (url: string) => { asked.push(String(url)); const answer = answers[String(url)]; if (!answer) throw new TypeError('Failed to fetch'); return answer(); };
const REPORT = '/api/insights/reporting';
const MOODS = '/api/daily-assistant/reflection/moods';
const serve = (r: unknown, moods: unknown = []) => { answers = { [REPORT]: () => Response.json(r), [MOODS]: () => Response.json({ moods }) }; };
const opened: string[] = [];
const props = (logEntries: unknown[], over: Record<string, unknown> = {}) => ({
  logsStatus: 'loaded', onReloadLogs: async () => { opened.push('reload logs'); },
  timezone: 'Asia/Kolkata', logEntries, backLabel: 'You', onBack: () => opened.push('back'), onOpenPlan: () => opened.push('plan'), onOpenPlanReview: (t: unknown) => opened.push(`review ${JSON.stringify(t)}`),
  onOpenActivityLog: () => opened.push('activity'), onOpenMyRhythm: () => opened.push('rhythm'), onOpenReflections: () => opened.push('reflections'), ...over,
});
async function open(logEntries: unknown[] = [], over: Record<string, unknown> = {}) {
  const h = await mount(React.createElement(InsightsView, props(logEntries, over)));
  await settle(() => !/Gathering your week/.test(text()));
  return h;
}

(async () => {
  const clock = pinClock(new Date('2026-12-23T09:00:00+05:30').getTime());
  const full = report({
    week: { startDate: '2026-12-21', endDate: '2026-12-27', plans: { ahead: 3, skipped: 2, moved: 1 } },
    goals: [goal('g1', 'Read ten books'), goal('g2', 'Get fitter', { kind: 'RHYTHM', activities: [item('SUGGESTED', rhythm(2, 1)), item('SUGGESTED', rhythm(1, 0))] }), goal('g3', 'Empty', { kind: 'EMPTY', activities: [] })],
    awaitingConfirmation: { count: 3, items: [], truncated: false },
    suggestions: { primary: suggestion('AWAITING_CONFIRMATION', { label: 'Review plans', planFilter: 'AWAITING_CONFIRMATION' }), secondary: [suggestion('WEEKLY_GOAL_OPPORTUNITY', { label: 'Open Goal', action: 'OPEN_GOAL', goalId: 'g2' }), suggestion('PLANNING_OVERLOAD', { label: 'Review today’s plan' })] },
  });
  const moods = [{ date: '2026-12-18', mood: 'HEAVY' }, { date: '2026-12-22', mood: 'BRIGHT' }];
  const logs = [log('2026-12-21T08:00', { logSource: 'AURA_PLANNED' }), log('2026-12-22T08:00'), log('2026-12-22T09:00'), log('2026-12-22T10:00', { activeWindow: 'RAHU_KALAM' }), log('2026-12-10T08:00')];

  serve(full, moods);
  let h = await open(logs);
  check('1. one page, in order, without tabs', shown() === 'week,noticing,goals,activities,moods,timing' && !document.querySelector('[role="tab"], [role="tablist"], [role="radiogroup"]'), shown());
  check('2. the headings are the sections, once each', [...document.querySelectorAll('h1,h2')].map((x) => x.textContent).join('|') === 'Insights|Your week at a glance|Worth noticing|Making time for what matters|Your activities|How your days felt|Timing details', [...document.querySelectorAll('h1,h2')].map((x) => x.textContent));
  check('3. the week: what was logged, then plans ahead, moved and skipped, each named, with its dates', /4 activities this week, 1 from your plans\./.test(text('[data-insights="week"]')) && /3 plans still ahead · 1 plan moved · 2 plans skipped/.test(text('[data-insights="week"]')) && /Mon, Dec 21 to Sun, Dec 27/.test(text('[data-insights="week"]')), text('[data-insights="week"]'));
  check('4. at most two things worth noticing, the most useful first', document.querySelectorAll('[data-suggestion]').length === 2 && document.querySelector('[data-suggestion]')!.getAttribute('data-suggestion') === 'AWAITING_CONFIRMATION');
  check('5. each says its number or name, and its period', /3 plans from the last 30 days are still open\. Did they happen\?/.test(text('[data-insights="noticing"]')) && /There’s room this week for more of “Get fitter”\./.test(text('[data-insights="noticing"]')), text('[data-insights="noticing"]'));
  await click(button('Review plans'));
  check('6. its action opens those very plans', opened.join() === 'review {"planFilter":"AWAITING_CONFIRMATION"}', opened);
  await click(button('Not now'));
  await settle(() => document.querySelector('[data-suggestion="AWAITING_CONFIRMATION"]') === null);
  check('7. Not now puts it aside and the next one takes its place', document.querySelectorAll('[data-suggestion]').length === 2 && /Server wording/.test(text('[data-insights="noticing"]')));
  await settle(() => section('noticing')!.contains(document.activeElement));
  check('8. focus stays in the section', section('noticing')!.contains(document.activeElement));
  await click(button('Not now'));
  await settle(() => document.querySelectorAll('[data-suggestion]').length === 1);
  await click(button('Not now'));
  await settle(() => !section('noticing'));
  await settle(() => document.activeElement?.tagName === 'H1');
  check('9. with nothing left the section goes, and focus is on the title', !section('noticing') && document.activeElement?.tagName === 'H1');
  check('10. goals: weekly routines first, one line each, in the words My Rhythm uses; an empty goal says nothing', /^Making time for what mattersGet fitter3 done this week · 1 plannedRead ten books2 of 5 completed/.test(text('[data-insights="goals"]')) && !/Empty/.test(text('[data-insights="goals"]')), text('[data-insights="goals"]'));
  check('11. activities: a count and its period; no time of day from five', /5 activities in the last 30 days\./.test(text('[data-insights="activities"]')) && !/most/.test(text('[data-insights="activities"]')));
  const calendar = document.querySelector('[data-activity-calendar]')!;
  check('12. the calendar shows each day once and is put into words', calendar.querySelectorAll('[data-date]').length === 30 && calendar.querySelector('[data-date="2026-12-22"]')!.getAttribute('data-count') === '3' && calendar.getAttribute('role') === 'img' && /December 10: 1, December 21: 1, December 22: 3\./.test(calendar.getAttribute('aria-label')!), calendar.getAttribute('aria-label'));
  check('13. moods as they were noted, in words, oldest first', [...document.querySelectorAll('[data-mood-day]')].map((x) => x.textContent).join() === 'HeavyDec 18,BrightDec 22');
  const timing = section('timing') as HTMLDetailsElement;
  check('14. timing details are closed, count each activity once, and claim nothing about how it went', timing.tagName === 'DETAILS' && !timing.open && /No named period4Rahu Kalam1$/.test(text('[data-insights="timing"]')) && /Each is counted once/.test(text('[data-insights="timing"]')) && /not how it went/.test(text('[data-insights="timing"]')), text('[data-insights="timing"]'));
  check('15. no percentages, scores, streaks or verdicts anywhere', !/%|score|streak|average|aligned|better|worse|caution|supportive|favou?rable|energy|should/i.test(text()), text().match(/%|score|streak|average|aligned|better|worse|caution|supportive|favou?rable|energy|should/i)?.[0]);
  opened.length = 0;
  for (const label of ['My Rhythm →', 'Activity Log →', 'My Reflections →']) await click(button(label));
  await click(document.querySelector('[data-back-link]')!);
  check('16. each section leads to its own screen, and back goes back', opened.join() === 'rhythm,activity,reflections,back', opened);
  check('17. only the report and the moods are asked for: not the journal, the briefing or the old scores', JSON.stringify([...asked].sort()) === JSON.stringify([MOODS, REPORT]), asked);
  await h.unmount();

  serve(report());
  h = await open([]);
  check('18. someone new sees an invitation, not empty sections', shown() === '' && /Your week will show here/.test(text()));
  opened.length = 0;
  await click(button('Plan something'));
  check('19. and a way to begin', opened.join() === 'plan');
  await h.unmount();

  serve(report(), [{ date: '2026-12-22', mood: 'OKAY' }]);
  h = await open([]);
  check('20. only moods: no goals, activities or timing sections without anything to say', shown() === 'week,moods' && /No activities yet this week\./.test(text('[data-insights="week"]')), shown());
  await h.unmount();

  serve(report());
  h = await open([log('2026-10-01T08:00')]);
  check('21. only older logs: said plainly, with the way to them, and no calendar of nothing', shown() === 'week,activities' && /No activities in the last 30 days\./.test(text()) && !document.querySelector('[data-activity-calendar]') && Boolean(button('Activity Log →')), shown());
  await h.unmount();

  serve(report(), []);
  h = await open(Array.from({ length: 10 }, (_, i) => log(`2026-12-${10 + i}T18:00`, { logSource: 'AURA_PLANNED' })));
  check('22. from ten activities a clear majority is named, as the recorded time', /10 activities in the last 30 days, most with a time in the evening\./.test(text('[data-insights="activities"]')), text('[data-insights="activities"]'));
  await h.unmount();

  for (const [logged, words] of [[[log('2026-12-21T08:00', { logSource: 'AURA_PLANNED' })], '1 activity this week, from your plans.'], [[log('2026-12-21T08:00')], '1 activity this week.'], [[log('2026-12-21T08:00', { logSource: 'AURA_PLANNED' }), log('2026-12-22T08:00', { logSource: 'AURA_PLANNED' })], '2 activities this week, all from your plans.']] as const) {
    serve(report());
    h = await open([...logged]);
    check(`23. reads well: "${words}"`, text('[data-insights="week"]').includes(words), text('[data-insights="week"]'));
    await h.unmount();
  }

  const weekly = (id: string, done: number, planned: number) => goal(id, `Goal ${id}`, { kind: 'RHYTHM', activities: [item('SUGGESTED', rhythm(done, planned))] });
  serve(report({ goals: [weekly('a', 0, 0), weekly('b', 0, 2), weekly('c', 0, 0), weekly('d', 0, 0)] }));
  h = await open([]);
  check('23b. goals with nothing yet are told once, together, not one by one', text('[data-insights="goals"]') === 'Making time for what mattersGoal b2 planned this week3 other goals have nothing done or planned yet this week.My Rhythm →Goals →', text('[data-insights="goals"]'));
  await h.unmount();
  serve(report({ goals: [weekly('a', 0, 0)] }));
  h = await open([]);
  check('23c. a single one is named', /Goal aNothing done or planned yet this week/.test(text('[data-insights="goals"]')));
  await h.unmount();

  answers = { [MOODS]: () => Response.json({ moods }) };
  h = await open(logs);
  check('24. plans and goals could not be loaded: said so, nothing guessed, the rest is there', /Couldn't load your plans and goals/.test(text('[role="alert"]')) && shown() === 'activities,moods,timing', shown());
  serve(full, moods);
  await click(button('Try again'));
  await settle(() => section('goals'));
  check('25. trying again brings them', shown() === 'week,noticing,goals,activities,moods,timing');
  await h.unmount();

  answers = { [REPORT]: () => Response.json(full), [MOODS]: () => Response.json({ error: 'x' }, { status: 500 }) };
  h = await open(logs);
  check('26. moods could not be loaded: said so, not shown as none', /Couldn't load your moods\. Nothing has changed\./.test(text('[role="alert"]')) && shown() === 'week,noticing,goals,activities,timing');
  await click(button('Not now'));
  // "Not now" hands focus on a moment later; wait for that, so it cannot take it back below.
  await settle(() => !document.querySelector('[data-suggestion="AWAITING_CONFIRMATION"]') && section('noticing')!.contains(document.activeElement));
  asked.length = 0;
  button('Try again').focus();
  await click(button('Try again'));
  await settle(() => button('Try again'));
  check('26b. trying again reads only what is missing and keeps the rest of the page, and the keyboard, where it was', asked.join() === MOODS && document.activeElement === button('Try again') && !document.querySelector('[data-suggestion="AWAITING_CONFIRMATION"]') && shown() === 'week,noticing,goals,activities,timing', { asked, active: document.activeElement?.tagName });
  serve(full, moods);
  await click(button('Try again'));
  await settle(() => section('moods') && document.activeElement?.tagName === 'H1');
  check('26c. when it works the message goes and focus is on the title, not lost', !document.querySelector('[role="alert"]') && document.activeElement?.tagName === 'H1' && !document.querySelector('[data-suggestion="AWAITING_CONFIRMATION"]'));
  await h.unmount();
  answers = { [REPORT]: () => Response.json({ goals: 'nonsense' }), [MOODS]: () => Response.json({ moods: [{ date: '2026-12-22', mood: 'SAD' }] }) };
  h = await open([]);
  check('27. an answer that makes no sense is a failure, not a fact', /Couldn't load your moods and your plans and goals/.test(text()) && document.querySelectorAll('[role="alert"]').length === 1 && !/SAD/.test(text()));
  await h.unmount();

  // Loading: one calm placeholder, then everything at once; a page left early changes nothing.
  let release!: (r: Response) => void;
  answers = { [REPORT]: () => new Promise((r) => { release = r; }), [MOODS]: () => Response.json({ moods }) };
  h = await mount(React.createElement(InsightsView, props(logs)));
  await settle(() => release);
  check('28. while loading nothing half-ready is shown', shown() === '' && /Gathering your week/.test(text()));
  release(Response.json(full));
  await settle(() => section('week'));
  check('29. then the page is there as a whole', shown() === 'week,noticing,goals,activities,moods,timing');
  await h.unmount();

  // Activities come from the app, which may not have them: never read as "none".
  serve(report());
  h = await open([], { logsStatus: 'loading' });
  check('30. activities still loading: the page waits, it does not say there are none', shown() === '' && /Gathering your week/.test(text()));
  await h.unmount();
  h = await open([], { logsStatus: 'error' });
  check('31. activities not loaded, nothing else known: an error, not an invitation', /Couldn't load your activities\./.test(text('[role="alert"]')) && !/Your week will show here|No activities/.test(text()) && shown() === '', text());
  opened.length = 0;
  await click(button('Try again'));
  check('32. trying again asks the app for them', opened.join() === 'reload logs');
  await h.unmount();
  serve(full, moods);
  h = await open([], { logsStatus: 'error' });
  check('33. the week then shows its plans and says nothing about activities', shown() === 'week,noticing,goals,moods' && /3 plans still ahead/.test(text('[data-insights="week"]')) && !/activit/.test(text('[data-insights="week"]')), text('[data-insights="week"]'));
  await h.unmount();

  // Goals: what was set aside is not "not done".
  const goals = async (...list: unknown[]) => { serve(report({ goals: list })); h = await open([log('2026-12-22T08:00')]); const t = text('[data-insights="goals"]'); await h.unmount(); return t; };
  const weeklyAct = (done: number, planned: number, state = 'SUGGESTED', paused = false) => item(state, rhythm(done, planned), paused);
  check('34. a dismissed or paused routine is not mentioned as undone', (await goals(goal('d', 'Dismissed', { activities: [weeklyAct(0, 0, 'DISMISSED')] }), goal('p', 'Paused', { activities: [weeklyAct(0, 0, 'SUGGESTED', true)] }))) === '');
  const setAside = await goals(goal('f', 'Fit', { activities: [weeklyAct(0, 0), weeklyAct(2, 0, 'SUGGESTED', true)] }), goal('g', 'Calm', { activities: [weeklyAct(0, 0), weeklyAct(1, 0, 'DISMISSED')] }));
  check('35. what was done of a routine before it was paused or dismissed was done: never "nothing"', /Fit2 done this week/.test(setAside) && /Calm1 done this week/.test(setAside) && !/nothing/i.test(setAside), setAside);
  const mixed = await goals(goal('m', 'Mixed', { kind: 'MIXED', activities: [weeklyAct(0, 0), item('COMPLETED'), item()] }));
  check('36. a goal whose one-time activity was done is never "nothing done"', /Mixed1 of 2 one-time activities completedMy Rhythm/.test(mixed) && !/nothing/i.test(mixed), mixed);
  const both = await goals(goal('m', 'Mixed', { kind: 'MIXED', activities: [weeklyAct(2, 1), item('COMPLETED')] }));
  check('37. with both, both are told', /Mixed2 done this week · 1 planned · 1 of 1 one-time activity completed/.test(both), both);

  serve(report(), Array.from({ length: 20 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, mood: 'GOOD' })));
  h = await open([]);
  check('38. more moods than fit: the latest, and it says so', document.querySelectorAll('[data-mood-day]').length === 14 && /Your latest 14/.test(text('[data-insights="moods"]')));
  await h.unmount();

  clock.restore();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL crashed', e); process.exit(1); });
