/**
 * AURA-UX-02-I2 -- the REAL HomeDashboard, mounted in jsdom at pinned instants (Asia/Kolkata).
 * Behavioural companion to ux02I2ContextualHome.test.ts (structure/tokens):
 *  L. every daypart x briefing state shows a lead, and general guidance keeps its action;
 *  S. the personal suggestion before, after its start, and with a caution overlap;
 *  M. missed plans: collapsed, reviewed, and never collapsed while one is being used;
 *  R. the reflection row; W. work hours decide the evening; Y. My Rhythm's loading/error/dismissed states.
 *
 * Run with: npx ts-node --project tsconfig.jsdom-tests.json test/ux02I2HomeRendered.test.ts
 */
import { React, mount, click } from './jsdomReactHarness';
import { pinClock } from './rel04PinnedClock';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

(global as any).HTMLElement = (window as any).HTMLElement;
(global as any).fetch = () => new Promise(() => undefined);
const { HomeDashboard, selectGoodRightNowCards } = require('../apps/web/components/HomeDashboard');
const { MyRhythmView } = require('../apps/web/components/MyRhythmView');
const { buildDailyAgenda } = require('../apps/web/lib/dailyAgenda');

verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) passed += 1; else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}
const TZ = 'Asia/Kolkata';
const DAY = '2026-11-27'; // a Friday
const ist = (hm: string) => new Date(`${DAY}T${hm}:00+05:30`);
const minute = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
const briefing = (start: string, end: string, cautionOverlaps: unknown[] = []) => ({
  dateLabel: 'x', briefingState: 'COMPLETED', peakWindow: { name: 'Abhijit Muhurtham', startTime: '11:30 AM', endTime: '12:16 PM', endTimestamp: ist('12:16').toISOString() },
  nextWindow: null, otherFavorableWindows: [], nextAction: 'NA', notificationText: '', widgetText: '', activeWindow: 'ABHIJIT',
  greenLight: { status: 'SUGGESTED', activityId: 'deep-work', title: 'Deep Work', source: 'RECOMMENDED', durationMinutes: 30, opportunity: { start: ist(start).toISOString(), end: ist(end).toISOString(), label: 'GOOD', score: 7, windowType: 'ABHIJIT', windowLabel: 'A', cautionOverlaps } },
});
const plan = (id: string, start: string, end: string) => ({ id, userId: 'u', title: `Plan ${id}`, activityType: 'x', icon: null, status: 'UPCOMING', plannedStartAt: ist(start), plannedEndAt: ist(end), durationMinutes: 30, windowType: 'NEUTRAL', windowLabel: null, matchLabel: null, score: null, recommendation: null, calendarUrl: null, loggedAt: null, habitLogId: null, eventTimezone: null, eventLocationName: null, createdAt: ist(start), updatedAt: ist(start) });
const agenda = (now: string, plans: unknown[]) => buildDailyAgenda({ now: ist(now), localDate: DAY, timezone: TZ, plans, moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] });
const props = (now: string, over: Record<string, unknown>) => ({
  userName: 'Meera Krishnan', energyScore: 70, themeText: 'N', timezone: TZ, activeWindowName: 'ABHIJIT', currentMinuteOfDay: minute(now),
  nextShift: { windowName: 'N', startsIn: 'Soon', startTime: '--', score: 70, themeText: 'N' }, dailyBriefingStatus: 'available',
  onPlanClick() {}, onPlanTomorrow() {}, onPlanDay() {}, onLogActivity: async () => ({}), onTimingSearch: async () => ({ mode: 'CHECK', candidates: [] }), ...over,
});
type H = Awaited<ReturnType<typeof mount>>;
const q = (h: H, s: string) => h.container.querySelector(s) as HTMLElement | null;
const txt = (e: Element | null) => (e?.textContent ?? '').trim();
const buttons = (h: H) => [...h.container.querySelectorAll('button')] as HTMLButtonElement[];
const action = (h: H) => buttons(h).some((b) => /^(Start now|Log now|Do now|Plan)$/.test(txt(b)) && !!b.closest('[data-home-right-now-general-lead], [data-home-right-now-general-option]'));
const pause = () => new Promise((r) => setTimeout(r, 20));
async function at<T>(now: string, over: Record<string, unknown>, run: (h: H) => Promise<T> | T): Promise<T> {
  const clock = pinClock(ist(now).getTime());
  const h = await mount(React.createElement(HomeDashboard, props(now, over)));
  try { return await run(h); } finally { await h.unmount(); clock.restore(); }
}

async function main() {
  // ---------- L. A lead and a reachable general action in every daypart and briefing state ----------
  const day = { myDayAgenda: agenda('08:00', [plan('p', '10:00', '10:30')]) };
  for (const [part, now, lead, extra] of [
    ['morning with plans', '08:00', '[data-timeline-item-id]:not([hidden])', day],
    ['afternoon', '13:00', null, {}],
    ['evening', '18:00', '[data-home-plan-tomorrow]', {}],
  ] as const) for (const status of ['available', 'loading', 'error', 'unavailable'] as const) {
    await at(now, { ...extra, dailyBriefingStatus: status, dailyBriefing: status === 'available' ? briefing('19:00', '19:30') : null }, (h) => {
      const expected = lead ?? (status === 'available' ? '[data-home-right-now-personal-lead]' : '[data-home-right-now-general]');
      check(`L ${part}, briefing ${status}: the lead is shown, with content`, txt(q(h, expected)).length > 10, { expected });
      check(`L ${part}, briefing ${status}: general guidance and its action stay available`, !!q(h, '[data-home-right-now-general]') && action(h));
      check(`L ${part}, briefing ${status}: View full day timeline is available once`, buttons(h).filter((b) => /^View full day timeline/.test(txt(b))).length === 1);
    });
  }

  // ---------- S. The personal suggestion ----------
  await at('13:00', { dailyBriefing: briefing('14:00', '14:30') }, (h) => {
    const lead = q(h, '[data-home-right-now-personal-lead]');
    check('S1 ahead of its start it leads, labelled once, with one primary "Plan this"', /^Suggested for you: Deep Work/.test(txt(lead)) && (txt(h.container).match(/Suggested for you/g) ?? []).length === 1 && [...lead!.querySelectorAll('button')].map(txt).join() === 'Plan this');
    check('S2b the explanation of an ordinary window is one tap away, once', !!q(h, '[data-home-right-now-more] [data-home-right-now-description]') && h.container.querySelectorAll('[data-home-right-now-description]').length === 1);
    const timing = q(h, '[data-home-right-now-timing]');
    check('S2c the Timing group shows only with a line of its own', !timing || txt(timing).replace(/^Timing/, '').length > 0, txt(timing));
    check('S1b its label is a heading', q(h, '[data-home-right-now-personal-lead] [role="heading"]')?.textContent?.startsWith('Suggested for you') === true);
    check('S2 its provenance and the general alternative are in the disclosure, labelled as general', !!q(h, '[data-home-right-now-more] [data-home-right-now-provenance]') && /not checked against your schedule/.test(txt(q(h, '[data-home-right-now-more] [data-home-right-now-general]'))));
  });
  await at('14:10', { dailyBriefing: briefing('14:00', '14:30') }, (h) => {
    check('S3 (B1) once its start has passed Right Now falls back to general guidance in the open, never an empty lead', !q(h, '[data-home-right-now-personal-lead]') && !q(h, '[data-home-right-now-provenance]') && !!q(h, '[data-home-right-now-general]') && !q(h, '[data-home-right-now-general]')!.closest('details') && !/Suggested for you/.test(txt(h.container)));
  });
  await at('13:00', { dailyBriefing: briefing('14:00', '14:30', [{ label: 'Gulika Kalam', coverage: 'FULL', overlapMinutes: 30, windowType: 'GULIKA' }]) }, (h) => {
    check('S4 a suggestion that overlaps a caution period always says so beside its action', /Overlaps Gulika Kalam/.test(txt(q(h, '[data-home-right-now-personal-lead]'))), txt(q(h, '[data-home-right-now-personal-lead]')));
  });
  await at('13:00', { liveCommencementCaution: { activeNow: true, activeCautionWindows: [{ name: 'Rahu Kalam', windowType: 'RAHU_KALAM' }] } }, (h) => {
    const t = txt(h.container);
    check('S5b the caution guidance is in the open, not behind the disclosure', !q(h, '[data-home-right-now-description]')!.closest('details') && h.container.querySelectorAll('[data-home-right-now-description]').length === 1);
    check('S5 during a caution period Right Now says so and the activity carries its own caution line', /Caution: Rahu Kalam/.test(t) && /Rahu Kalam also overlaps right now\. Fine for routine, low-stakes tasks; hold off starting anything important\./.test(t) && /Rahu Kalam also active — hold off starting anything important/.test(t));
  });
  await at('13:00', { activeWindowName: 'RAHU_KALAM', liveCommencementCaution: { activeNow: true, activeCautionWindows: [{ name: 'Rahu Kalam', windowType: 'RAHU_KALAM' }] } }, (h) => {
    const t = txt(h.container);
    check('S6 when the caution period is itself the current window nothing says "also"', /Caution: Rahu Kalam/.test(t) && /Fine for routine, low-stakes tasks; hold off starting anything important\./.test(t) && /Rahu Kalam active — hold off/.test(t) && !/also active|also overlap/.test(t));
  });

  {
    const clock = pinClock(ist('13:00').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('13:00', { dailyBriefing: null, dailyBriefingStatus: 'loading' })));
    const start = () => buttons(h).find((b) => /^(Start now|Log now|Do now|Plan)$/.test(txt(b)) && !!b.closest('[data-home-right-now-general-lead]'));
    await click(start()!);
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { dailyBriefing: briefing('14:00', '14:30') })));
    const inLead = () => !!q(h, '[data-home-right-now-general-lead]') && !q(h, '[data-home-right-now-personal-lead]');
    check('S7 a suggestion arriving while the general activity is in use waits under Other options (picker kept)', inLead() && buttons(h).some((b) => /^Cancel$/.test(txt(b))) && /Suggested for you: Deep Work/.test(txt(q(h, '[data-home-right-now-more]'))));
    await click(buttons(h).find((b) => /^Cancel$/.test(txt(b)))!);
    check('S8 ...and leads as soon as the picker is closed', !!q(h, '[data-home-right-now-personal-lead]') && !q(h, '[data-home-right-now-general-lead]'));
    await h.unmount();
    clock.restore();
  }

  {
    let clock = pinClock(ist('16:50').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('16:50', { dailyBriefing: null, dailyBriefingStatus: 'error' })));
    await click(buttons(h).find((b) => /^(Start now|Log now|Do now)$/.test(txt(b)) && !!b.closest('[data-home-right-now-general-lead]'))!);
    clock.restore();
    clock = pinClock(ist('17:01').getTime());
    await h.rerender(React.createElement(HomeDashboard, props('17:01', { dailyBriefing: null, dailyBriefingStatus: 'error' })));
    const held = !!q(h, '[data-home-right-now-general-lead]') && buttons(h).some((b) => /^Cancel$/.test(txt(b)));
    await click(buttons(h).find((b) => /^Cancel$/.test(txt(b)))!);
    check('S9 the evening starting does not close an open picker; the evening layout follows once it is closed', held && !q(h, '[data-home-right-now-general-lead]') && !!q(h, '[data-home-plan-tomorrow]'));
    await h.unmount();
    clock.restore();
  }

  await at('13:00', { dailyBriefing: briefing('14:00', '14:30'), liveCommencementCaution: { activeNow: true, activeCautionWindows: [{ name: 'Rahu Kalam', windowType: 'RAHU_KALAM' }] } }, (h) => {
    check('S2d with nothing to add (caution active, peak over, suggestion leading) there is no Timing heading', !!q(h, '[data-home-right-now-personal-lead]') && !q(h, '[data-home-right-now-timing]'));
  });
  for (const outcome of ['confirmed', 'pending', 'unresolved'] as const) {
    const clock = pinClock(ist('13:00').getTime());
    let settle!: (v: string) => void;
    const onLogActivity = () => new Promise((r) => { settle = r as never; });
    const h = await mount(React.createElement(HomeDashboard, props('13:00', { onLogActivity, dailyBriefing: null, dailyBriefingStatus: 'loading' })));
    await click(buttons(h).find((b) => /^Start now$/.test(txt(b)))!);
    await click(buttons(h).find((b) => /^30/.test(txt(b)))!);
    const loaded = React.createElement(HomeDashboard, props('13:00', { onLogActivity, dailyBriefing: briefing('14:00', '14:30') }));
    await h.rerender(loaded);
    settle(outcome);
    await pause();
    await h.rerender(loaded);
    const said = outcome === 'confirmed' ? /Logged at/ : outcome === 'pending' ? /Not confirmed yet/ : /Check again/;
    const noRepeat = () => !buttons(h).some((b) => /^Start now$/.test(txt(b)));
    check(`S10 a log that settles as ${outcome} says so in the open while a suggestion waits`, said.test(txt(q(h, '[data-home-right-now-general-lead]'))) && noRepeat());
    if (outcome === 'confirmed') {
      for (let i = 0; i < 100 && !q(h, '[data-home-right-now-personal-lead]'); i++) { await new Promise((r) => setTimeout(r, 100)); await h.rerender(loaded); }
      check('S11 once read, the suggestion leads and the logged activity still reads Logged, never Start now', !!q(h, '[data-home-right-now-personal-lead]') && /Logged at/.test(txt(q(h, '[data-home-right-now-more]'))) && noRepeat());
    }
    await h.unmount();
    clock.restore();
  }
  {
    // A confirmation belongs to the day, activity and window it was logged under.
    let clock = pinClock(ist('13:00').getTime());
    const off = { dailyBriefing: null, dailyBriefingStatus: 'error' };
    let settle!: (v: string) => void;
    const onLogActivity = () => new Promise((r) => { settle = r as never; });
    const h = await mount(React.createElement(HomeDashboard, props('13:00', { ...off, onLogActivity })));
    const begin = async () => { await click(buttons(h).find((b) => /^Start now$/.test(txt(b)))!); await click(buttons(h).find((b) => /^30/.test(txt(b)))!); };
    const general = () => txt(q(h, '[data-home-right-now-general-lead]'));
    await begin();
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...off, onLogActivity, activeWindowName: 'NEUTRAL' })));
    settle('confirmed');
    await pause();
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...off, onLogActivity, activeWindowName: 'NEUTRAL' })));
    check('S13 a window change during a save never marks the next window\'s activity as logged', !/Logged at/.test(general()) && action(h), general());
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...off, onLogActivity })));
    await begin();
    settle('confirmed');
    await pause();
    const today = /Logged at/.test(general());
    clock.restore();
    clock = pinClock(ist('13:00').getTime() + 24 * 3600_000);
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...off, onLogActivity })));
    check('S14 the next day the same activity can be started again', today && !/Logged at/.test(general()) && buttons(h).some((b) => /^Start now$/.test(txt(b))), general());
    await h.unmount();
    clock.restore();
  }
  for (const first of ['ABHIJIT', 'NEUTRAL']) {
    // A log that was still open (e.g. before a restart) reattaches, then confirms.
    const clock = pinClock(ist('13:00').getTime());
    const card = selectGoodRightNowCards('ABHIJIT', [])[0];
    const operations = (status: string) => ({ r1: { clientRequestId: 'r1', status, activityTitle: card.title, activityId: card.activityId, logSource: 'AURA_DO_NOW', at: Date.now() - 1000, retryable: true } });
    const home = (windowName: string, ops?: unknown) => React.createElement(HomeDashboard, props('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', activeWindowName: windowName, operations: ops }));
    const h = await mount(home(first));
    const general = () => txt(q(h, '[data-home-right-now-general-lead]'));
    for (let i = 0; i < 2; i++) { await h.rerender(home('ABHIJIT', operations('pending'))); await pause(); }
    const pending = /Not confirmed yet/.test(general());
    for (let i = 0; i < 3; i++) { await h.rerender(home('ABHIJIT', operations('confirmed'))); await pause(); }
    check(`S15 a reattached log that confirms reads "Logged at", never Start now (card first shown in ${first})`, pending && /Logged at/.test(general()) && !/Start now/.test(general()), general());
    await h.unmount();
    clock.restore();
  }
  for (const [name, over] of [['missing solar timing', { activeWindowName: 'UNAVAILABLE', energyScore: null }], ['a caution-rated window', { activeWindowName: 'RAHU_KALAM', energyScore: 20 }]] as const) {
    await at('13:00', { ...over, dailyBriefing: briefing('14:00', '14:30') }, (h) => {
      check(`S12 ${name} is explained in the open, once`, !q(h, '[data-home-right-now-description]')!.closest('details') && h.container.querySelectorAll('[data-home-right-now-description]').length === 1);
    });
  }

  // ---------- M. Missed plans ----------
  const two = [plan('a', '09:00', '09:30'), plan('b', '10:00', '10:30'), plan('c', '20:00', '20:30')];
  const row = (h: H, id: string) => q(h, `[data-timeline-item-id="plan:${id}"]`);
  const byText = (h: H, re: RegExp) => buttons(h).find((b) => re.test(txt(b)));
  await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('13:00', two) }, async (h) => {
    check('M1 two missed plans collapse (hidden, still in the page); the upcoming plan stays', row(h, 'a')!.hidden && row(h, 'b')!.hidden && !row(h, 'c')!.hidden);
    const review = byText(h, /^Review 2 missed$/)!;
    const skipAllAtFirst = !!byText(h, /^Skip all missed$/);
    await click(review);
    check('M2 one tap on Review offers Skip all (a bulk action is never offered before its plans are shown)', !skipAllAtFirst && byText(h, /^Hide missed$/)?.getAttribute('aria-expanded') === 'true' && !!byText(h, /^Skip all missed$/));
    const names = ['a', 'b'].flatMap((id) => [...row(h, id)!.querySelectorAll('[data-missed-recovery] button')].map(txt));
    check('M3 Review shows every missed plan with Done, Skip and Move', !row(h, 'a')!.hidden && !row(h, 'b')!.hidden && names.join() === 'Done,Skip,Move,Done,Skip,Move', names);
    await click(byText(h, /^Hide missed$/)!);
    check('M4 Hide missed collapses them again', row(h, 'a')!.hidden && row(h, 'b')!.hidden);
  });
  for (const [day, plans] of [['nothing missed', [plan('c', '20:00', '20:30')]], ['one missed plan', [plan('a', '09:00', '09:30'), plan('c', '20:00', '20:30')]], ['two missed plans, review closed', two]] as const) {
    await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('13:00', plans as unknown[]) }, (h) => {
      const actions = q(h, '[data-home-day-actions]');
      check(`M10 Reorganize is offered with ${day}, and the action row is never empty`, !!q(h, '#home-recomposition-entry') && /Reorganize the rest of my day/.test(txt(actions)));
    });
  }
  await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('13:00', two.slice(0, 2)) }, (h) => {
    check('M5 when every row is a collapsed missed plan no empty card is left behind', !!row(h, 'a')!.parentElement!.closest('[hidden]') && !!byText(h, /^Review 2 missed$/));
  });
  {
    const over = { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('13:00', [plan('a', '09:00', '09:30'), plan('b', '12:40', '13:10')]) };
    let clock = pinClock(ist('13:00').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('13:00', over)));
    await click(q(h, '#home-move-trigger-a')!);
    await pause();
    const before = { open: !!row(h, 'a')!.querySelector('form'), focus: row(h, 'a')!.contains(document.activeElement) };
    clock.restore();
    clock = pinClock(ist('13:11').getTime());
    await h.rerender(React.createElement(HomeDashboard, props('13:11', over)));
    check('M6 (B3) a second plan becoming missed does not hide the row whose Move picker is in use (picker and focus kept)', before.open && before.focus && !row(h, 'a')!.hidden && !!row(h, 'a')!.querySelector('form') && row(h, 'a')!.contains(document.activeElement), before);
    check('M7 ...and the newly missed plan is there to act on', !row(h, 'b')!.hidden && !!row(h, 'b')!.querySelector('[data-missed-recovery]'));
    await h.unmount();
    clock.restore();
  }

  await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('13:00', [plan('a', '09:00', '09:30'), plan('c', '20:00', '20:30')]) }, async (h) => {
    const planMyDay = () => q(h, '[data-home-plan-day-row]');
    const before = !!planMyDay();
    const order = [...h.container.querySelectorAll('button')].map(txt).join('|');
    await click(byText(h, /^Skip$/)!);
    await pause();
    check('M8 on a planned day Reorganize and Plan my day share one Adjust my day disclosure, which stays put while a Skip is being saved', before && !!planMyDay()?.closest('[data-home-adjust-day]') && /Adjust my day\|Reorganize the rest of my day\|Plan my day/.test(order));
    check('M9a with a day to show, quick entry is just the field', !byText(h, /^Quick starts$/));
    await React.act(async () => { (q(h, '#home-ask-aura-input') as HTMLInputElement).focus(); });
    const ideas = byText(h, /^Hide quick starts$/)!;
    check('M9 focusing the field brings the quick starts, with a way to hide them', ideas?.getAttribute('aria-expanded') === 'true' && !!byText(h, /^Workout$/));
  });

  {
    const yama = [{ name: 'YAMA', type: 'YAMA', startMinute: 15 * 60, endMinute: 16 * 60 + 30 }];
    const done = { ...plan('d', '09:00', '09:30'), status: 'LOGGED', loggedAt: ist('09:30') };
    await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', dayWindows: yama, myDayAgenda: agenda('13:00', [done, plan('x', '14:30', '15:30'), plan('y', '18:00', '18:30'), { ...plan('z', '15:30', '16:00'), eventTimezone: 'Europe/London', eventLocationName: 'London' }]) }, (h) => {
      const note = (id: string) => txt(row(h, id)!.querySelector('[data-home-plan-overlap]'));
      check('T1 a planned row that crosses a caution period says so; one that does not stays plain', /^Overlaps Yama Gandam/.test(note('x')) && note('y') === '', { x: note('x'), y: note('y') });
      check('T3 a plan saved for its own event location gets no note from the profile location\'s windows', note('z') === '');
      check('T2 a completed row says done in words for screen readers', /\(done\)/.test(txt(row(h, 'd'))), txt(row(h, 'd')));
    });
  }

  for (const [now, dayWindows, expected] of [
    ['12:00', [{ name: 'ABHIJIT', type: 'ABHIJIT', startMinute: 690, endMinute: 750 }], 50],
    ['12:30', [{ name: 'ABHIJIT', type: 'ABHIJIT', startMinute: 690, endMinute: 750 }], 0],
    ['12:00', undefined, 0],
  ] as const) {
    await at(now, { dailyBriefing: null, dailyBriefingStatus: 'error', dayWindows, currentWindow: { name: 'ABHIJIT', startTime: '11:30 AM', endTime: '12:30 PM', timeRemaining: '30m' } }, (h) => {
      const line = q(h, '[data-home-time-left]');
      check(`T4 the time-left line shows ${expected}% at ${now}${dayWindows ? '' : ' without day windows'}; with nothing to show there is no line`, expected > 0 ? line?.getAttribute('data-home-time-left') === String(expected) : !line, line?.getAttribute('data-home-time-left'));
    });
  }

  await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'loading', myDayLoading: true }, (h) => {
    const day = txt(q(h, '[data-home-timeline-region]'));
    check('D1 while My Day is loading Home says so and never claims the day is open', /Loading your day/.test(day) && !/Your day is open/.test(txt(h.container)) && /\+ Add something/.test(day), day);
  });
  await at('13:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayUnavailable: true }, (h) => {
    check('D2 a failed My Day says so once, directly under Right Now and before quick entry, and never claims the day is open', h.container.querySelectorAll('[data-home-my-day-unavailable]').length === 1 && !!(q(h, '[data-home-my-day-unavailable]')!.compareDocumentPosition(q(h, '#home-ask-aura-input')!) & 4) && /Couldn’t load your plans for today/.test(txt(h.container)) && !/Your day is open|Loading your day/.test(txt(h.container)));
  });
  await at('13:00', { myDayAgenda: agenda('13:00', []) }, (h) => {
    check('D3 only a loaded, empty day is called open', /Your day is open/.test(txt(h.container)));
  });

  // ---------- R / W. Reflection row and the evening boundary ----------
  await at('13:00', {}, (h) => {
    const d = q(h, 'details[data-home-reflection-compact]') as HTMLDetailsElement | null;
    check('R1 before the evening the reflection is one closed row that keeps the check-in inside', !!d && !d.open && /Check in this evening/.test(txt(d.querySelector('summary'))) && /How did today feel\?/.test(txt(d)));
  });
  await at('13:00', { todayReflection: { outputLevel: 'MODERATE', followedGuidance: true } }, (h) => {
    check('R2 after a check-in the row says so', /Checked in today/.test(txt(q(h, 'details[data-home-reflection-compact] summary'))));
  });
  await at('18:00', { workHours: null, myDayAgenda: agenda('18:00', []) }, (h) => {
    check('W4 an open evening is called an evening', /Your evening is open/.test(txt(h.container)) && !/Your day is open/.test(txt(h.container)));
    const order = ['[data-home-right-now-label]', '[data-home-reflection]', '[data-home-timeline-region]', '[data-home-plan-tomorrow]', '#home-ask-aura-input'].map((x) => q(h, x)!);
    check('W5 an evening with nothing left: Right Now, reflection, Your Day with Plan tomorrow, quick entry', order.every((e, i) => i === 0 || !!(order[i - 1].compareDocumentPosition(e) & 4)));
  });
  await at('08:00', { dailyBriefing: null, dailyBriefingStatus: 'error', myDayAgenda: agenda('08:00', [plan('a', '07:00', '07:30'), plan('b', '10:00', '10:30')]) }, (h) => {
    check('W6 Right Now says nothing about plans; Your Day marks the next one and has the one missed review', !/Plan b|missed/i.test(txt(q(h, '[data-home-right-now-label]')!.closest('[data-home-section]'))) && /NEXT/.test(txt(row(h, 'b'))) && row(h, 'a')!.hidden && buttons(h).filter((b) => /missed/.test(txt(b))).length === 1 && !!byText(h, /^Review 1 missed$/));
    check('W7 no plan has a filled button competing with it, and Plan my day is offered once', [...h.container.querySelectorAll('[data-home-plan-day-row]')].length === 1 && !q(h, '[data-home-right-now-personal-lead]'));
  });
  // ---------- V. No volunteered work in the evening (lib/volunteeredWork.ts; the rule itself: volunteeredWork.test.ts) ----------
  const general = (h: H) => txt(q(h, '[data-home-right-now-general-option], [data-home-right-now-general-lead]'));
  const off = { dailyBriefing: null, dailyBriefingStatus: 'error', activeWindowName: 'NEUTRAL' };
  await at('13:00', off, (h) => { check('V1 in the afternoon the general activity is unchanged', /Regular work block/.test(general(h)), general(h)); });
  await at('19:30', { ...off, workHours: null }, (h) => { check('V2 in the evening, with no work hours, it is not work and can still be started', !/Regular work block/.test(general(h)) && general(h).length > 60 && action(h), general(h)); });
  await at('19:30', { ...off, workHours: { start: '14:00', end: '23:00', days: [0, 1, 2, 3, 4, 5, 6] } }, (h) => { check('V3 a configured evening schedule keeps it', /Regular work block/.test(general(h)), general(h)); });
  {
    let clock = pinClock(ist('16:58').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('16:58', off)));
    await click(buttons(h).find((b) => /^Start now$/.test(txt(b)))!);
    clock.restore();
    clock = pinClock(ist('17:01').getTime());
    await h.rerender(React.createElement(HomeDashboard, props('17:01', off)));
    const held = /Regular work block/.test(general(h)) && !!byText(h, /^Cancel$/);
    await click(byText(h, /^Cancel$/)!);
    await h.rerender(React.createElement(HomeDashboard, props('17:01', off)));
    check('V4 the activity never changes under an open duration picker; it changes once the picker closes', held && !/Regular work block/.test(general(h)), general(h));
    await h.unmount();
    clock.restore();
  }

  await at('19:30', { ...off, workHours: null }, async (h) => {
    await click(byText(h, /^Quick starts$/)!);
    check('V5 evening quick starts offer no work either; the rest stay', !byText(h, /^Deep work$/) && !!byText(h, /^Workout$/) && !!byText(h, /^Date night$/));
  });
  await at('13:00', off, async (h) => { await click(byText(h, /^Quick starts$/)!); check('V6 by day every quick start is there', ['Workout', 'Deep work', 'Study', 'Date night'].every((t) => !!byText(h, new RegExp(`^${t}$`)))); });
  await at('19:30', { ...off, workHours: null, myDayAgenda: agenda('19:30', [plan('a', '09:00', '09:30'), plan('b', '10:00', '10:30'), plan('c', '21:00', '21:30')]) }, async (h) => {
    const closed = row(h, 'a')!.hidden;
    await click(byText(h, /^Review 2 missed$/)!);
    check('V7 the one missed review opens every missed plan', closed && !row(h, 'a')!.hidden && !row(h, 'b')!.hidden && buttons(h).filter((b) => /^(Review|See) /.test(txt(b))).length === 0);
  });
  {
    // A planned day arriving while the general activity is in use (its picker open).
    const clock = pinClock(ist('08:00').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('08:00', { ...off, myDayLoading: true })));
    await click(buttons(h).find((b) => /^(Start now|Do now)$/.test(txt(b)))!);
    await h.rerender(React.createElement(HomeDashboard, props('08:00', { ...off, myDayAgenda: agenda('08:00', [plan('c', '20:00', '20:30')]) })));
    const count = () => buttons(h).filter((b) => /^Plan my day$/.test(txt(b))).length;
    const whileBusy = count();
    const cancel = byText(h, /^Cancel$/);
    if (cancel) await click(cancel);
    check('V8 Plan my day is offered exactly once, also while the general activity keeps the lead', whileBusy === 1 && count() === 1, { whileBusy, after: count() });
    await h.unmount();
    clock.restore();
  }
  await at('13:00', { ...off, myDayUnavailable: true, onRetryMyDay() {} }, (h) => { check('V9 while the day could not be loaded, planning it is not offered; one notice with one retry', !byText(h, /^Plan my day$/) && buttons(h).filter((b) => /^Try again$/.test(txt(b))).length === 1); });
  await at('13:00', { ...off, dailyBriefingStatus: 'available', dailyBriefing: { ...briefing('14:00', '14:30'), briefingState: 'ACTIVE', peakWindow: { name: 'Abhijit Muhurtham', startTime: '11:39 AM', endTime: '12:19 PM', endTimestamp: ist('14:19').toISOString() } }, activeWindowName: 'RAHU_KALAM', liveCommencementCaution: { activeNow: true, activeCautionWindows: [{ name: 'Rahu Kalam', windowType: 'RAHU_KALAM' }] } }, (h) => {
    const t = txt(h.container);
    check('V10 a time under a caution headline is never shown unnamed when it belongs to another period', /Caution: Rahu Kalam/.test(t) && /Abhijit Muhurtham11:39 AM – 12:19 PM/.test(t));
  });

  // ---------- N. Plans live in Your Day, timing in Right Now ----------
  const rightNow = (h: H) => q(h, '[data-home-right-now-label]')!.closest('[data-home-section]') as HTMLElement;
  const planNowCard = (h: H) => q(h, '[data-home-plan-now]');
  const opened: string[] = [];
  await at('13:00', { ...off, onOpenAgendaItem: (item: { id: string }) => { opened.push(item.id); }, myDayAgenda: agenda('13:00', [plan('a', '12:45', '13:30'), plan('b', '18:00', '18:30')]) }, async (h) => {
    const card = planNowCard(h);
    check('N1 a plan that is happening is in Your Day, once, with Done, Skip and Move; Right Now does not mention it', /Happening now/.test(txt(card)) && /Plan a is happening now\./.test(txt(card)) && ['Done', 'Skip', 'Move'].every((t) => [...card!.querySelectorAll('button')].some((b) => txt(b) === t)) && !!card!.closest('[data-home-timeline-region]') && row(h, 'a')!.hidden && !/Plan a/.test(txt(rightNow(h))));
    check('N1b the card shows its time and length', /12:45 PM – 1:30 PM · 30 min/.test(txt(card)), txt(card));
    await click([...card!.querySelectorAll('button')].find((b) => /is happening now/.test(txt(b)))!);
    check('N1c tapping it opens the plan', opened.join() === 'plan:a', opened);
    check('N2 nothing else is suggested for now while a plan is happening', !q(h, '[data-home-right-now-general]') && !q(h, '[data-home-right-now-general-lead]'));
  });
  await at('13:00', { ...off, dayWindows: [{ name: 'YAMA', type: 'friction', startMinute: 780, endMinute: 840 }], myDayAgenda: agenda('13:00', [plan('a', '13:10', '13:40')]) }, (h) => {
    check('N3 a plan about to start is there too, with its own caution overlap', /Coming up/.test(txt(planNowCard(h))) && /Overlaps Yama Gandam/.test(txt(planNowCard(h))), txt(planNowCard(h)));
  });
  await at('13:00', { dailyBriefing: briefing('14:00', '14:30'), myDayAgenda: agenda('13:00', [plan('b', '18:00', '18:30')]) }, (h) => {
    const suggestion = q(h, '[data-home-green-light]');
    check('N4 with a commitment ahead the suggestion waits in the disclosure, whole: label, time, rating, action and what it was checked against', !!suggestion?.closest('details[data-home-right-now-more]') && /^Suggested for you: Deep Work/.test(txt(suggestion)) && /Plan this/.test(txt(suggestion)) && !!q(h, '[data-home-right-now-provenance]') && !q(h, '[data-home-right-now-personal-lead]'));
  });
  await at('13:00', { ...off, myDayLoading: true }, (h) => { check('N5 while the day loads Right Now does not lead with an idea it may have to take back', !q(h, '[data-home-right-now-personal-lead]') && !q(h, '[data-home-right-now-general-lead]') && !!q(h, '[data-home-right-now-more] [data-home-right-now-general]')); });
  await at('19:30', { ...off, myDayAgenda: agenda('19:30', [plan('b', '21:00', '21:30')]) }, (h) => {
    const list = ['[data-home-right-now-label]', '[data-home-timeline-region]', '[data-home-plan-tomorrow]', '[data-home-reflection]', '#home-ask-aura-input'].map((x) => q(h, x)!);
    check('N6 an evening with a commitment left: Your Day first, then reflection', list.every((e, i) => i === 0 || !!(list[i - 1].compareDocumentPosition(e) & 4)));
  });
  for (const inUse of ['picker', 'save'] as const) {
    // A plan becomes imminent while the general activity in the disclosure is in use.
    let clock = pinClock(ist('13:00').getTime());
    let settle!: (v: string) => void;
    const onLogActivity = () => new Promise((r) => { settle = r as never; });
    const over = { ...off, onLogActivity, myDayAgenda: agenda('13:00', [plan('a', '13:40', '14:10')]) };
    const h = await mount(React.createElement(HomeDashboard, props('13:00', over)));
    const general = () => txt(q(h, '[data-home-right-now-general-option]'));
    await click(buttons(h).find((b) => /^Start now$/.test(txt(b)))!);
    if (inUse === 'save') await click(buttons(h).find((b) => /^30/.test(txt(b)))!);
    clock.restore();
    clock = pinClock(ist('13:12').getTime());
    const later = React.createElement(HomeDashboard, props('13:12', { ...over, myDayAgenda: agenda('13:12', [plan('a', '13:40', '14:10')]) }));
    await h.rerender(later);
    const planShown = !!planNowCard(h), kept = general().length > 0;
    if (inUse === 'save') { settle('confirmed'); await pause(); await h.rerender(later); }
    check(`N8 a plan about to start does not take away an activity in use (${inUse})`, planShown && kept && (inUse === 'picker' || /Logged at/.test(general())), { planShown, kept, general: general() });
    await h.unmount();
    clock.restore();
  }
  {
    // The last plan of the day ends while the activity in the disclosure is being saved.
    let clock = pinClock(ist('13:00').getTime());
    let settle!: (v: string) => void;
    const onLogActivity = () => new Promise((r) => { settle = r as never; });
    const planned = { ...off, onLogActivity, myDayAgenda: agenda('13:00', [plan('a', '13:40', '14:10')]) };
    const h = await mount(React.createElement(HomeDashboard, props('13:00', planned)));
    await click(buttons(h).find((b) => /^Start now$/.test(txt(b)))!);
    await click(buttons(h).find((b) => /^30/.test(txt(b)))!);
    const open = React.createElement(HomeDashboard, props('13:01', { ...off, onLogActivity, myDayAgenda: agenda('13:01', []) }));
    clock.restore();
    clock = pinClock(ist('13:01').getTime());
    await h.rerender(open);
    const stays = !!q(h, '[data-home-right-now-general-option]') && !q(h, '[data-home-right-now-general-lead]');
    settle('confirmed');
    await pause();
    await h.rerender(open);
    check('N8b nor does the day becoming open move it; its confirmation is kept', stays && /Logged at/.test(txt(q(h, '[data-home-right-now-general-option]'))) && !buttons(h).some((b) => /^Start now$/.test(txt(b))), { stays });
    await h.unmount();
    clock.restore();
  }
  // A plan under way keeps its caution line while a caution period touches what is left of it, and not after.
  for (const [now, shown] of [['13:00', true], ['13:20', false]] as const) {
    await at(now, { ...off, dayWindows: [{ name: 'YAMA', type: 'friction', startMinute: 750, endMinute: 790 }], myDayAgenda: agenda(now, [plan('a', '12:45', '13:30')]) }, (h) => {
      const note = txt(planNowCard(h)!.querySelector('[data-home-plan-overlap]'));
      check(`N13 at ${now} the plan happening now ${shown ? 'still says which caution period it overlaps' : 'no longer warns of a period that is over'}`, shown ? /^Overlaps Yama Gandam \(25 min, partial\)$/.test(note) : note === '', note);
    });
  }
  {
    // On an open day the suggestion leads; planning it makes it a commitment, so it steps aside with the focused "Planned".
    const clock = pinClock(ist('13:00').getTime());
    const realFetch = (global as any).fetch;
    const saved: string[] = [];
    (global as any).fetch = async (url: string, init?: { method?: string; body?: string }) => {
      if (url === '/api/plans' && init?.method === 'POST') { const b = JSON.parse(init.body!); saved.push(b.plannedStartAt); return { ok: true, status: 201, json: async () => ({ ...b, id: 'new', userId: 'u', icon: null, status: 'UPCOMING', createdAt: b.plannedStartAt, updatedAt: b.plannedStartAt }) }; }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const start = ist('18:00').toISOString();
    const over = { dailyBriefing: briefing('18:00', '18:30'), onTimingSearch: async () => ({ mode: 'CHECK', candidates: [{ metadata: { activityId: 'deep-work', activityType: 'Deep Work', durationMinutes: 30 }, start, end: ist('18:30').toISOString(), label: 'GOOD', score: 7, windowType: 'ABHIJIT', windowLabel: 'A', cautionOverlaps: [], reasons: [] }] }) };
    const h = await mount(React.createElement(HomeDashboard, props('13:00', { ...over, myDayAgenda: agenda('13:00', []) })));
    const planThis = q(h, '[data-home-right-now-personal-lead] button')!;
    await React.act(async () => { planThis.focus(); });
    await click(planThis);
    for (let i = 0; i < 5; i++) await pause();
    const onResult = document.activeElement === q(h, '[data-home-green-light-planned]');
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...over, myDayAgenda: agenda('13:00', [plan('new', '18:00', '18:30')]) })));
    for (let i = 0; i < 5; i++) await pause();
    const focusedRow = document.activeElement?.closest('[data-timeline-item-id]');
    check('N14 after Plan this focus is on the result, then on the new plan in Your Day once the suggestion has stepped aside', saved[0] === start && onResult && /new/.test(focusedRow?.getAttribute('data-timeline-item-id') ?? ''), { saved, onResult, active: document.activeElement?.outerHTML.slice(0, 160) });
    await h.unmount();
    (global as any).fetch = realFetch;
    clock.restore();
  }
  await at('19:30', { ...off, onSubmitReflection: async () => undefined, myDayAgenda: agenda('19:30', []) }, async (h) => {
    const answer = byText(h, /^Balanced$/)!;
    await React.act(async () => { answer.focus(); });
    await click(answer);
    await pause();
    check('N12 after answering the reflection focus is on the result, not lost', document.activeElement === q(h, '[data-home-reflection-result]') && /Today feels Balanced/.test(txt(document.activeElement)), txt(document.activeElement).slice(0, 80));
  });
  {
    const start = ist('13:10').toISOString();
    const reminder = { id: 'PLAN:a', type: 'STARTING_SOON', scheduledItemType: 'PLANNED_ACTIVITY', scheduledItemId: 'a', activityTitle: 'Plan a', activityIcon: null, startAt: start, endAt: ist('13:40').toISOString(), timezone: TZ, reminderAt: ist('13:00').toISOString(), minutesUntilStart: 10, target: { type: 'PLAN', id: 'a' } };
    await at('13:00', { ...off, startingSoonReminders: [reminder], myDayAgenda: agenda('13:00', [plan('a', '13:10', '13:40')]) }, (h) => { check('N9 a starting-soon reminder is not repeated in Right Now when Your Day shows that plan', !!planNowCard(h) && !/Plan a/.test(txt(rightNow(h))), txt(rightNow(h))); });
    await at('13:00', { ...off, startingSoonReminders: [reminder], myDayLoading: true }, (h) => { check('N15 while the day loads the reminder waits for Your Day instead of appearing for a moment', !/Plan a/.test(txt(h.container)), txt(rightNow(h))); });
    await at('13:00', { ...off, startingSoonReminders: [reminder], myDayUnavailable: true }, (h) => { check('N16 if the day cannot be loaded the reminder is shown', /Plan a/.test(txt(rightNow(h))), txt(rightNow(h))); });
    await at('13:00', { ...off, startingSoonReminders: [{ ...reminder, scheduledItemId: 'other', activityTitle: 'Shared tea' }], myDayAgenda: agenda('13:00', []) }, (h) => { check('N10 a reminder for something Your Day does not show is still there', /Shared tea/.test(txt(rightNow(h))), txt(rightNow(h))); });
  }
  await at('13:00', { ...off, myDayAgenda: agenda('13:00', [plan('b', '18:00', '18:30')]) }, async (h) => {
    await React.act(async () => { (q(h, '#home-ask-aura-input') as HTMLInputElement).focus(); });
    await click(byText(h, /^Hide quick starts$/)!);
    check('N11 hiding the quick starts keeps focus in quick entry', q(h, '[data-home-quick-entry]')!.contains(document.activeElement), document.activeElement?.tagName);
  });
  {
    // A plan whose Move picker is open becomes missed.
    const over = { ...off, myDayAgenda: agenda('13:00', [plan('a', '12:45', '13:05')]) };
    let clock = pinClock(ist('13:00').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('13:00', over)));
    await click(buttons(h).find((b) => txt(b) === 'Move')!);
    await pause();
    const openBefore = !!h.container.querySelector('form');
    clock.restore();
    clock = pinClock(ist('13:06').getTime());
    await h.rerender(React.createElement(HomeDashboard, props('13:06', over)));
    check('N7 a plan that becomes missed while its Move picker is open is not hidden', openBefore && !row(h, 'a')!.hidden && !!row(h, 'a')!.querySelector('form'));
    await h.unmount();
    clock.restore();
  }

  // ---------- O. Your Day and quick entry; caution periods in Your Day ----------
  const before = (h: H, a: string, b: string) => !!(q(h, a)!.compareDocumentPosition(q(h, b)!) & 4);
  const DAY_REGION = '[data-home-timeline-region]', ASK = '#home-ask-aura-input';
  await at('13:00', { ...off, myDayAgenda: agenda('13:00', [plan('c', '20:00', '20:30')]) }, (h) => { check('O1 with a plan, Your Day comes before quick entry', before(h, DAY_REGION, ASK)); });
  await at('13:00', { ...off, myDayAgenda: agenda('13:00', []) }, (h) => { check('O2 an open day starts with quick entry', before(h, ASK, DAY_REGION)); });
  {
    const clock = pinClock(ist('13:00').getTime());
    const h = await mount(React.createElement(HomeDashboard, props('13:00', { ...off, myDayAgenda: agenda('13:00', []) })));
    await click(byText(h, /^Quick starts$/)!);
    const input = q(h, ASK);
    await h.rerender(React.createElement(HomeDashboard, props('13:00', { ...off, myDayAgenda: agenda('13:00', [plan('c', '20:00', '20:30')]) })));
    check('O3 the order does not change while quick entry is in use, and the field is never rebuilt', before(h, ASK, DAY_REGION) && q(h, ASK) === input);
    await h.unmount();
    clock.restore();
  }
  await at('08:00', { ...off, dayWindows: [
    { name: 'RAHU KALAM', type: 'friction', startMinute: 450, endMinute: 540 }, { name: 'YAMA', type: 'friction', startMinute: 640, endMinute: 730 }, { name: 'GULIKA', type: 'neutral', startMinute: 813, endMinute: 898 }, { name: 'Neutral Flow', type: 'neutral', startMinute: 898, endMinute: 1440 },
  ], myDayAgenda: agenda('08:00', [plan('c', '20:00', '20:30')]) }, (h) => {
    const day = txt(q(h, DAY_REGION));
    check('O4 Your Day lists every caution period still ahead, Gulika Kalam included, each named as caution', /Rahu Kalam · Caution/.test(day) && /Yama Gandam · Caution/.test(day) && /Gulika Kalam · Caution1:33 PM – 2:58 PM/.test(day) && !/Neutral Flow/.test(day), day);
  });
  await at('15:30', { ...off, dayWindows: [{ name: 'GULIKA', type: 'neutral', startMinute: 813, endMinute: 898 }], myDayAgenda: agenda('15:30', [plan('c', '20:00', '20:30')]) }, (h) => { check('O5 a caution period that is over is not listed', !/Gulika/.test(txt(q(h, DAY_REGION)))); });

  const hours = { start: '09:00', end: '19:00', days: [1, 2, 3, 4, 5] };
  await at('18:00', { workHours: hours }, (h) => {
    check('W1 18:00 on a workday ending 19:00 is still the afternoon (greeting, lead and reflection agree)', /Good Afternoon, Meera/.test(txt(q(h, 'h1'))) && !q(h, '[data-home-plan-tomorrow]') && !!q(h, 'details[data-home-reflection-compact]'));
  });
  await at('18:00', { workHours: null }, (h) => {
    check('W2 with no work hours 18:00 is the evening (greeting, Plan tomorrow and an open reflection agree)', /Good Evening, Meera/.test(txt(q(h, 'h1'))) && !!q(h, '[data-home-plan-tomorrow]') && !q(h, 'details[data-home-reflection-compact]') && /How did today feel\?/.test(txt(q(h, '[data-home-reflection]'))));
    check('W3 the evening keeps today\'s planning reachable', buttons(h).some((b) => /^Plan my evening/.test(txt(b))));
  });

  // ---------- Y. My Rhythm never calls a loading or failed read "no rhythms" ----------
  const rhythm = async (over: Record<string, unknown>) => {
    const h = await mount(React.createElement(MyRhythmView, { suggestions: [], pausedRhythms: [], timezone: TZ, onBack() {}, ...over }));
    const t = txt(h.container);
    return { h, t };
  };
  let retried = 0;
  const loading = await rhythm({ status: 'loading' });
  check('Y1 loading is announced as loading', /Loading your rhythms/.test(loading.t) && !/No weekly rhythms yet/.test(loading.t));
  await loading.h.unmount();
  const error = await rhythm({ status: 'error', onRetry: () => { retried += 1; } });
  await click(buttons(error.h).find((b) => txt(b) === 'Try again')!);
  check('Y2 a failed read offers Try again', /Couldn't load your rhythms/.test(error.t) && !/No weekly rhythms yet/.test(error.t) && retried === 1);
  await error.h.unmount();
  const s = { goalActivityId: 'ga', goalId: 'g', title: 'Walk', progressLabel: '1 of 3', remainingThisWeek: 1, planHandoff: { fromGoal: 'g', activities: 'ga' }, nextOccurrence: null };
  const one = await rhythm({ status: 'loaded', suggestions: [s] });
  await click(buttons(one.h).find((b) => txt(b) === 'Not now')!);
  const gone = txt(one.h.container);
  await click(buttons(one.h).find((b) => txt(b) === 'Show them again')!);
  check('Y3 "Not now" on everything explains itself and can be undone', /All set for now/.test(gone) && /Walk/.test(txt(one.h.container)), gone.slice(0, 120));
  await one.h.unmount();
}

main().then(() => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0); }, (e) => { console.error(e); process.exit(1); });
