/**
 * AURA-UX-02 Explore -- the mounted Explore landing screen and Today's Rhythm
 * (React 18 + jsdom, shared harness):
 *   R  the Panchang dial is the primary control: every named period, its real
 *      times, pointer and keyboard selection, overlapping periods both drawn;
 *   L  the list is closed by default and carries the same periods (accessible
 *      alternative), and picks the same window;
 *   K  knowledge only: significance and suitability from the shared text, no plan/log/suggestion control;
 *   T  name, times and status always describe the same window, to the minute;
 *   U  a day without solar times invents nothing;
 *   E  the landing screen: entry order, live rhythm preview, gates.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/ux02ExploreRhythmJsdom.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, pressKey, flush, act } from './jsdomReactHarness';
import { computeSolarEphemeris } from '../packages/astronomy/src/ephemeris';
import { computePanchangWindows, getActiveWindow } from '../packages/panchang/src/windows';
import { PANCHANG_EXPLANATIONS, PERIOD_SUITABILITY } from '../apps/web/lib/panchangCalendarExplanations';
import { computeCurrentWindowStatus } from '../apps/web/lib/currentWindowStatus';

const { TimelineView, toDialSegments } = require('../apps/web/components/Timeline');
const { dialArcPath } = require('../apps/web/components/Dial');
const { ExploreView } = require('../apps/web/components/ExploreView');

let passed = true;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` :: ${JSON.stringify(detail)}` : ''}`);
  if (!ok) passed = false;
}
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (root: Element, label: RegExp) => Array.from(root.querySelectorAll('button')).find((b) => label.test(b.getAttribute('aria-label') ?? text(b))) as HTMLButtonElement | undefined;

// 2026-12-09, Chennai: Abhijit overlaps Gulika and Rahu (the same fixture as homeFix02OverlapSurfaces).
const solar = computeSolarEphemeris({ year: 2026, month: 12, day: 9, latitude: 13.0827, longitude: 80.2707, tzOffsetMinutes: 330 });
const engine = computePanchangWindows(solar, 3);
const fmt = (m: number) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m >= 720 ? 'PM' : 'AM'}`;
const named = engine.map((w) => ({ name: w.type.replace('_', ' '), startMinute: w.startMinutes, endMinute: w.endMinutes, startTime: fmt(w.startMinutes), endTime: fmt(w.endMinutes) }));
// page.tsx fills the gaps the same way.
const windows: typeof named = [];
let cursor = 0;
for (const w of [...named].sort((a, b) => a.startMinute - b.startMinute)) {
  if (w.startMinute > cursor) windows.push({ name: 'Neutral Flow', startMinute: cursor, endMinute: w.startMinute, startTime: fmt(cursor), endTime: fmt(w.startMinute) });
  windows.push(w);
  cursor = Math.max(cursor, w.endMinute);
}
windows.push({ name: 'Neutral Flow', startMinute: cursor, endMinute: 1440, startTime: fmt(cursor), endTime: '12:00 AM' });
const NOW = 9 * 60 + 45; // a steady stretch between Yama Gandam and Gulika Kalam

(async () => {
  let opened = '';
  const props = {
    windows,
    currentMinuteOfDay: NOW,
    currentWindow: { name: 'NEUTRAL', endTime: '10:00 AM', timeRemaining: '2h 0m' },
    onOpenPanchang: () => { opened = 'panchang'; },
    onBack: () => { opened = 'explore'; },
  };
  const h = await mount(React.createElement(TimelineView, props));
  const root: HTMLElement = h.container;
  const panel = () => root.querySelector('[data-rhythm-panel]');
  const arc = (type: string) => root.querySelector(`[data-dial-window="${type}"]`) as unknown as HTMLElement;

  check('R1 the screen is Today’s Rhythm, not Today\'s Timeline', text(root.querySelector('h1')) === 'Today’s Rhythm' && !/Today.s Timeline/.test(text(root)));
  check('R2 every named period of the day is a focusable button on the dial', engine.every((w) => arc(w.type)?.getAttribute('role') === 'button' && arc(w.type)?.getAttribute('tabindex') === '0'));
  check('R3 each has its traditional name, real times and status', named.every((w) => {
    const label = arc(w.name.replace(' ', '_')).getAttribute('aria-label') ?? '';
    return label.includes(`${w.startTime} – ${w.endTime}`) && /, (now|passed|upcoming)$/.test(label);
  }) && /^Rahu Kalam, /.test(arc('RAHU_KALAM').getAttribute('aria-label')!) && /^Yama Gandam, /.test(arc('YAMA').getAttribute('aria-label')!));
  const radiusOf = (type: string) => arc(type).querySelector('path:nth-of-type(2)')?.getAttribute('d')?.match(/ A ([\d.]+) /)?.[1];
  check('R4 supportive and caution periods are on different rings, so overlapping periods are both visible', radiusOf('ABHIJIT') === radiusOf('BRAHMA') && radiusOf('RAHU_KALAM') === radiusOf('GULIKA') && radiusOf('YAMA') === radiusOf('GULIKA') && radiusOf('ABHIJIT') !== radiusOf('GULIKA'), [radiusOf('ABHIJIT'), radiusOf('GULIKA')]);
  check('R5 nothing picked: the panel describes the current stretch', /Neutral Flow/.test(text(panel())) && /Now/.test(text(panel())) && /2h 0m remaining/.test(text(root)));
  await click(arc('ABHIJIT'));
  const abhijit = named.find((w) => w.name === 'ABHIJIT')!;
  check('R6 tapping a period shows its name, times, status and every overlap', /Peak Productivity/.test(text(panel())) && text(panel()).includes(`Abhijit Muhurtham · ${abhijit.startTime} – ${abhijit.endTime}`) && /Upcoming/.test(text(panel())) && /Overlaps Gulika Kalam \(24 min, partial\) and Rahu Kalam \(22 min, partial\)/.test(text(panel())), text(panel()));
  check('R7 the picked period is marked pressed', arc('ABHIJIT').getAttribute('aria-pressed') === 'true' && arc('RAHU_KALAM').getAttribute('aria-pressed') === 'false');
  check('R8 the dial stays on screen while a period is open', Boolean(root.querySelector('[data-panchang-dial]')));
  await pressKey(arc('RAHU_KALAM'), 'Enter');
  check('R9 Enter picks a period', /Rahu Kalam/.test(text(panel())));
  await pressKey(arc('GULIKA'), ' ');
  check('R10 Space picks a period', /Gulika Kalam/.test(text(panel())));
  await click(button(root, /^Back to now$/)!);
  check('R11 Back to now returns to the current stretch', /Neutral Flow/.test(text(panel())) && arc('GULIKA').getAttribute('aria-pressed') === 'false');
  const steady = root.querySelector('[data-dial-steady]') as unknown as HTMLElement;
  await click(steady);
  check('R12 an unnamed stretch can be picked on the dial too', Boolean(button(root, /^Back to now$/)));
  await click(button(root, /^Back to now$/)!);
  check('R13 a period past midnight is drawn forward, never backwards or empty', /^M /.test(dialArcPath(100, 1430, 20)) && / 0 0 1 /.test(dialArcPath(100, 1430, 20)) && / 0 1 1 /.test(dialArcPath(100, 0, 900)));

  const list = root.querySelector('details[data-rhythm-list]') as HTMLDetailsElement;
  const rows = Array.from(list.querySelectorAll('li button')) as HTMLButtonElement[];
  check('L1 the list is there and closed by default', Boolean(list) && !list.open);
  check('L2 the list holds every period in time order with its times', rows.length === windows.length && rows.every((r, i) => text(r).includes(`${windows[i].startTime} – ${windows[i].endTime}`)));
  await click(rows.find((r) => /Yama Gandam/.test(text(r)))!);
  check('L3 picking a row opens the same window as the dial', /Yama Gandam/.test(text(panel())) && arc('YAMA').getAttribute('aria-pressed') === 'true');

  check('L4 picking in the list moves focus to the panel that shows the result', document.activeElement === panel()!.querySelector('h2'));
  await click(button(root, /^Back to now$/)!);
  check('L5 Back to now keeps focus on the panel (the button itself goes away)', document.activeElement === panel()!.querySelector('h2'));

  for (const type of ['BRAHMA', 'ABHIJIT', 'RAHU_KALAM', 'YAMA', 'GULIKA'] as const) {
    await click(arc(type));
    check(`K1 ${type}: traditional suitability and significance, from the shared Panchang text`, text(panel()).includes(PERIOD_SUITABILITY[type]) && text(panel()).includes(PANCHANG_EXPLANATIONS[type].replace(/\s+/g, ' ')), text(panel()));
    await click(arc(type));
  }
  check('K2 no plan, log, suggestion, next-opportunity or Ask Aura control, and no activity cards', !Array.from(root.querySelectorAll('button')).some((b) => /\b(plan|log|logged|ask aura)\b|opportunity|good for now/i.test(`${b.getAttribute('aria-label') ?? ''} ${text(b)}`)) && !/Good for now|Good choices|opportunity|logged/i.test(text(root)));
  await click(button(root, /^Today’s full Panchang/)!);
  check('K3 the full Panchang is one tap away', opened === 'panchang');
  await click(root.querySelector('[aria-label="Back to Explore"]') as HTMLElement);
  check('K4 back goes to Explore', opened === 'explore');
  await h.unmount();

  // The engine counts a window's last minute as inside it; the panel must not pair its name with the next one's times.
  const rahu = named.find((w) => w.name === 'RAHU KALAM')!;
  for (const minute of [rahu.endMinute - 1, rahu.endMinute, rahu.endMinute + 1]) {
    const active = getActiveWindow(engine, minute);
    const m = await mount(React.createElement(TimelineView, { ...props, currentMinuteOfDay: minute, currentWindow: computeCurrentWindowStatus(active, engine as any, minute) }));
    const p = text(m.container.querySelector('[data-rhythm-panel]'));
    const nows = Array.from(m.container.querySelectorAll('[data-rhythm-list] li')).filter((r) => /Now$/.test(text(r))).length;
    const rahuLabel = m.container.querySelector('[data-dial-window="RAHU_KALAM"]')!.getAttribute('aria-label')!;
    check(`T1b minute ${minute}: the dial says the same as the panel`, /, now$/.test(rahuLabel) === (active === 'RAHU_KALAM'), rahuLabel);
    check(`T1 minute ${minute} (${active}): name, times and status agree`, (active === 'RAHU_KALAM' ? p.includes(`Rahu Kalam · ${rahu.startTime} – ${rahu.endTime}`) : !p.includes('Rahu Kalam')) && /Now/.test(p) && nows === 1, p);
    await m.unmount();
  }
  // Brahma across midnight (high latitude): the gap rows share a start minute but stay separate.
  const split = [{ name: 'Neutral Flow', startMinute: 1378, endMinute: 1400 }, { name: 'Neutral Flow', startMinute: 1378, endMinute: 1440 }, { name: 'BRAHMA', startMinute: 1400, endMinute: 8 }];
  const n = await mount(React.createElement(TimelineView, { ...props, windows: split, currentWindow: { name: 'BRAHMA', endTime: '', timeRemaining: '4m' }, currentMinuteOfDay: 4 }));
  check('T2 past midnight a period that began yesterday is the current one', /Brahma Muhurtham/.test(text(n.container.querySelector('[data-rhythm-panel]'))) && /Now/.test(text(n.container.querySelector('[data-rhythm-panel]'))));
  await click(n.container.querySelectorAll('[data-rhythm-list] li button')[1] as HTMLElement);
  check('T3 rows with the same name and start are picked separately', n.container.querySelectorAll('[data-rhythm-list] li button[aria-pressed="true"]').length === 1);
  await n.unmount();

  const u = await mount(React.createElement(TimelineView, { ...props, windows: [{ name: 'Neutral Flow', startMinute: 0, endMinute: 1440 }], currentWindow: { name: 'UNAVAILABLE', endTime: '', timeRemaining: '' } }));
  check('U1 no solar times: says so, draws no dial, claims no Neutral Flow', /Solar Timing Unavailable/.test(text(u.container)) && !u.container.querySelector('[data-panchang-dial]') && !/Neutral Flow/.test(text(u.container)));
  check('U2 the full Panchang is still reachable', Boolean(button(u.container, /^Today’s full Panchang/)));
  await u.unmount();

  // Another date, from Panchang Calendar: the same dial from that day's own windows, with nothing "now".
  const { getPanchangForDate } = require('../packages/panchang/src/panchangDay');
  const { timelineFromPanchangDay } = require('../apps/web/lib/panchangDayTimeline');
  const TZ = 'Asia/Kolkata';
  const thatDay = getPanchangForDate({ localDate: '2026-12-09', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  const dated = timelineFromPanchangDay(thatDay.windows, TZ);
  check('D1 a calendar date gives the dial the same minutes as the live calculation', JSON.stringify(dated.map((w: any) => [w.name, w.startMinute, w.endMinute])) === JSON.stringify(windows.map((w) => [w.name, w.startMinute, w.endMinute])), dated.map((w: any) => [w.name, w.startMinute, w.endMinute]));
  const dd = await mount(React.createElement(TimelineView, { ...props, windows: dated, day: { date: '2026-12-09', cityName: 'Chennai', timezone: TZ }, backLabel: 'Panchang Calendar' }));
  const dr: HTMLElement = dd.container;
  check('D2 the date and place are stated, and the way back is the calendar', /The Day’s Rhythm/.test(text(dr)) && /Wed, Dec 9, 2026 · Chennai/.test(text(dr)) && Boolean(dr.querySelector('[aria-label="Back to Panchang Calendar"]')));
  check('D2b the dial is announced as that day, not today', /Wed, Dec 9, 2026/.test(dr.querySelector('[data-panchang-dial] svg')!.getAttribute('aria-label')!) && !/today/i.test(dr.querySelector('[data-panchang-dial] svg')!.getAttribute('aria-label')!));
  check('D3 another date claims no current time', !dr.querySelector('[data-dial-now]') && !/\b(Now|Passed|Upcoming|remaining)\b/.test(text(dr)) && !/now|passed|upcoming/.test(dr.querySelector('[data-dial-window]')!.getAttribute('aria-label')!));
  await click(dr.querySelector('[data-dial-window="RAHU_KALAM"]') as unknown as HTMLElement);
  check('D4 its periods explain themselves the same way', /Rahu Kalam/.test(text(dr.querySelector('[data-rhythm-panel]'))) && text(dr.querySelector('[data-rhythm-panel]')).includes(PERIOD_SUITABILITY.RAHU_KALAM) && /Overlaps Abhijit/.test(text(dr.querySelector('[data-rhythm-panel]'))));
  await click(button(dr, /^Clear$/)!);
  check('D5 Clear keeps focus on the panel', document.activeElement === dr.querySelector('[data-rhythm-panel] h2'));
  await click(dr.querySelectorAll('[data-rhythm-list] li button')[1] as HTMLElement);
  check('D6 the first pick from the list moves focus to the panel', document.activeElement === dr.querySelector('[data-rhythm-panel] h2') && !/Choose a period/.test(text(document.activeElement)));
  await dd.unmount();

  // Muhurtham: discovery and tradition, no saving.
  const requests: any[] = [];
  const { handleMuhurthamSearchBody } = require('../apps/web/lib/muhurthamSearchRequest');
  (global as any).fetch = async (url: string, init: any) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url !== '/api/muhurtham-search') return { ok: true, status: 200, json: async () => ({}) };
    requests.push({ url, body });
    // The route's own handler, on a month with known marriage dates.
    const found = handleMuhurthamSearchBody({ ...body, dateRange: { start: '2027-02-01', end: '2027-02-28' } }, { latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330, now: new Date('2027-01-15T06:00:00Z') });
    return { ok: found.ok, status: found.ok ? 200 : found.status, json: async () => JSON.parse(JSON.stringify(found.ok ? found.result : { error: found.error })) };
  };
  require('./clientSessionTestSupport').verifyClientSessionForTests();
  const { MuhurthamFinderView } = require('../apps/web/components/MuhurthamFinderView');
  const { tithiName } = require('../apps/web/components/MuhurthamTradition');
  const mu = await mount(React.createElement(MuhurthamFinderView, { timingLocation: { cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ }, onBack() {}, onOpenPanchangCalendar() {}, onViewFullPanchang() {}, onOpenBirthProfile() {}, onOpenPeople() {}, initialActivityId: 'marriage', initialActivityIdKey: 1 }));
  const mr: HTMLElement = mu.container;
  const tradition = () => mr.querySelector('[data-muhurtham-tradition]');
  check('M1 the occasion opens with what tradition considers, from the engine’s own rules', tradition()?.getAttribute('data-muhurtham-tradition') === 'marriage' && ['Rohini', 'Uttara Phalguni', 'Vishti', 'Chaturthi', 'Kharmas', 'Chaturmas', 'Adhika Masa', 'Jupiter (Guru)', 'Venus (Shukra)', 'Rahu Kalam', 'Yama Gandam', 'Gulika Kalam'].every((v) => text(tradition()).includes(v)), text(tradition()));
  check('M2 it carries the coverage statement, not a claim of completeness', /occasion-specific traditional Muhurtham rules\. Additional traditional factors may not be included/.test(text(tradition())) && tithiName(/^Amavasya$/) === 'Amavasya');
  check('M3 the filters are folded under Refine', mr.querySelector('[data-muhurtham-refine]') !== null && !(mr.querySelector('[data-muhurtham-refine]') as HTMLDetailsElement).open);
  await click(button(mr, /^Show auspicious dates$/)!);
  for (let i = 0; i < 8; i++) await flush();
  check('M4 the same search runs (occasion, period, defaults)', requests.length === 1 && requests[0].url === '/api/muhurtham-search' && requests[0].body.activityId === 'marriage' && requests[0].body.durationMinutes === 60 && requests[0].body.scope === 'GENERAL', requests);
  const why = button(mr, /^Why this date$/);
  check('M5 dates come with their reasons', Boolean(why), text(mr).slice(-300));
  if (why) { await click(why); check('M6 details: Panchang, reasons and the full day', /Why Aura selected it/.test(text(mr)) && Boolean(button(mr, /View full Panchang/))); }
  check('M7 nothing here saves to Plan; it says where planning is done', !Array.from(mr.querySelectorAll('button')).some((b) => /use this time|added to plan|find a time|\bplan\b/i.test(text(b))) && !requests.some((r) => /\/api\/plans/.test(r.url)) && (!why || /ask Aura to check it or choose your own time in Plan/.test(text(mr))));
  check('M8 marriage: its listed factors are exclusions, so nothing is called merely less favored', !/Less favored|lower a date/.test(text(tradition())));
  const occasion = mr.querySelector('#muhurtham-occasion') as HTMLSelectElement;
  await act(async () => { occasion.value = 'start-journey'; occasion.dispatchEvent(new window.Event('change', { bubbles: true })); });
  check('M9 changing the occasion clears the dates found for the previous one', !button(mr, /^Why this date$/) && tradition()?.getAttribute('data-muhurtham-tradition') === 'start-journey');
  // A Marriage search still running when the occasion changes: its late answer must not land under the new one.
  const choose = async (id: string) => act(async () => { occasion.value = id; occasion.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await choose('marriage');
  let release = () => {};
  const answer = (global as any).fetch;
  (global as any).fetch = (url: string, init: any) => (url === '/api/muhurtham-search' ? new Promise((r) => { release = () => r(answer(url, init)); }) : answer(url, init));
  await click(button(mr, /^Show auspicious dates$/)!);
  check('M9b the search is running', Boolean(button(mr, /^Searching…$/)));
  await choose('start-journey');
  release();
  for (let i = 0; i < 8; i++) await flush();
  check('M9c a late answer for the previous occasion is ignored, and a new search can start', !button(mr, /^Why this date$/) && !button(mr, /^Share this moment$/) && button(mr, /^Show auspicious dates$/)?.disabled === false);
  (global as any).fetch = answer;
  await click(button(mr, /^Show auspicious dates$/)!);
  for (let i = 0; i < 8; i++) await flush();
  check('M9d the new occasion is searched for itself', requests[requests.length - 1].body.activityId === 'start-journey' && Boolean(button(mr, /^Why this date$/)));
  check('M10 a general occasion: the engine only lowers the rating for its Tithi and Nakshatra list, and the card says so', /Less favored \(lowers a date’s rating\)\s*Tithi\s*Amavasya/.test(text(tradition())) && /Avoided\s*Time of day\s*Rahu Kalam, Yama Gandam, Gulika Kalam\s*Less favored/.test(text(tradition())), text(tradition()));
  await mu.unmount();

  const went: string[] = [];
  const go = (name: string) => () => went.push(name);
  const explore = {
    timezone: 'Asia/Kolkata', rhythm: { segments: toDialSegments(windows, NOW), nowMinute: NOW, title: 'Neutral Flow', detail: '2h 0m remaining' },
    onOpenRhythm: go('rhythm'), onOpenPanchang: go('panchang'), onOpenMuhurtham: go('muhurtham'), onOpenMuhurthamWithActivity: (id: string) => went.push(`occasion:${id}`), onOpenBirthChart: go('chart'),
  };
  const e = await mount(React.createElement(ExploreView, explore));
  const er: HTMLElement = e.container;
  const first = er.querySelector('button')!;
  check('E1 Today’s Rhythm comes first, with the live dial and what is on now', first.hasAttribute('data-explore-rhythm') && /Today’s Rhythm: Neutral Flow, 2h 0m remaining/.test(first.getAttribute('aria-label')!) && Boolean(first.querySelector('[data-panchang-dial] svg[aria-hidden="true"]')));
  check('E2 the preview dial adds no controls of its own', !first.querySelector('[role="button"],[tabindex]'));
  check('E3 Birth Chart sits under Know yourself; closed gates leave no trace', /Know yourself/.test(text(er)) && Boolean(button(er, /^Birth Chart — /)) && !/Palmistry|Numerology|Wisdom|Kabala|coming soon/i.test(text(er)));
  check('E3b Explore opens no planning screen', !button(er, /plan|log\b/i));
  await click(first);
  for (const l of [/^Panchang Calendar — /, /^Muhurtham Finder — /, /^Birth Chart — /]) await click(button(er, l)!);
  check('E4 each entry opens its own screen', went.join() === 'rhythm,panchang,muhurtham,chart', went);
  const occasionButtons = () => er.querySelectorAll('#explore-occasions button').length;
  const before = occasionButtons();
  await click(button(er, /^Show all \d+ occasions$/)!);
  check('E5 four occasions first, all of them on request', before === 4 && occasionButtons() > 4);
  await click(er.querySelector('#explore-occasions button') as HTMLElement);
  check('E6 an occasion opens Muhurtham Finder with it selected', /^occasion:.+/.test(went[went.length - 1]));
  await e.unmount();

  const web = path.join(__dirname, '../apps/web/');
  const legacy = ['Dial', 'Timeline', 'ExploreView', 'PanchangCalendarView', 'MuhurthamFinderView', 'ForwardPlannerView', 'NumerologyView', 'NumerologyReading', 'PalmistryView', 'LocationTrustBanner', 'MuhurthamTradition'].flatMap((name) => {
    const src = fs.readFileSync(`${web}components/${name}.tsx`, 'utf8').replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, '');
    return [...src.matchAll(/'#[0-9a-fA-F]{3,8}'|rgba\([^)]*\)|theme\.colors\./g)].map((m) => `${name}: ${m[0]}`);
  });
  check('C1 the Explore screens hold no hard-coded legacy colours', legacy.length === 0, legacy);

  console.log(`\n${count} checks`);
  console.log(passed ? 'ALL UX-02 EXPLORE CHECKS PASSED' : 'SOME UX-02 EXPLORE CHECKS FAILED');
  process.exit(passed ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
