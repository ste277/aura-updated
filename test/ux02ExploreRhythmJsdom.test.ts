/**
 * AURA-UX-02 Explore -- the mounted Explore landing screen and Today's Rhythm
 * (React 18 + jsdom, shared harness):
 *   R  the Panchang dial is the primary control: every named period, its real
 *      times, pointer and keyboard selection, overlapping periods both drawn;
 *   L  the list is closed by default and carries the same periods (accessible
 *      alternative), and picks the same window;
 *   A  Plan / Log keep their contracts; a failed log says so;
 *   U  a day without solar times invents nothing;
 *   E  the landing screen: entry order, live rhythm preview, gates.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/ux02ExploreRhythmJsdom.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, pressKey, flush } from './jsdomReactHarness';
import { computeSolarEphemeris } from '../packages/astronomy/src/ephemeris';
import { computePanchangWindows } from '../packages/panchang/src/windows';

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
const NOW = 8 * 60;

(async () => {
  const planned: unknown[][] = [];
  const logged: unknown[][] = [];
  let failNext = false;
  let opened = '';
  const props = {
    windows,
    currentMinuteOfDay: NOW,
    currentWindow: { name: 'NEUTRAL', endTime: '10:00 AM', timeRemaining: '2h 0m' },
    onPlanActivity: (...a: unknown[]) => planned.push(a),
    onLogActivity: async (...a: unknown[]) => { logged.push(a); if (failNext) throw new Error('server said no'); return 'confirmed'; },
    onAskAuraClick: () => { opened = 'ask'; },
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
  check('R6b an upcoming period never claims its activities fit "right now"', !/right now/i.test(text(root)));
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

  await click(arc('ABHIJIT'));
  const cards = () => root.querySelectorAll('li button[aria-label^="Plan "]').length;
  check('A1 three activities first, the rest on request', cards() === 3 && Boolean(button(root, /^Show \d+ more$/)), cards());
  await click(button(root, /^Show \d+ more$/)!);
  check('A2 Show more reveals the rest', cards() > 3);
  await click(button(root, /^Plan /)!);
  check('A3 Plan hands over the title and catalog id', planned.length === 1 && typeof planned[0][0] === 'string' && planned[0].length === 2);
  await click(button(root, /^Log /)!);
  await flush();
  check('A4 Log records against the picked window, then reads Logged', logged.length === 1 && logged[0][3] === 'ABHIJIT' && /✓ Logged/.test(text(root)));
  failNext = true;
  const error = console.error; console.error = () => {};
  await click(button(root, /^Log /)!);
  await flush();
  console.error = error;
  check('A5 a refused log is announced and can be retried', /Could not log/.test(text(root.querySelector('[role="alert"]'))) && Boolean(button(root, /^Log /)));
  await click(button(root, /^Today’s full Panchang/)!);
  check('A6 the full Panchang is one tap away', opened === 'panchang');
  await click(button(root, /Ask Aura/)!);
  check('A7 Ask Aura is still offered', opened === 'ask');
  await click(root.querySelector('[aria-label="Back to Explore"]') as HTMLElement);
  check('A8 back goes to Explore', opened === 'explore');
  await h.unmount();

  const u = await mount(React.createElement(TimelineView, { ...props, windows: [{ name: 'Neutral Flow', startMinute: 0, endMinute: 1440 }], currentWindow: { name: 'UNAVAILABLE', endTime: '', timeRemaining: '' } }));
  check('U1 no solar times: says so, draws no dial, claims no Neutral Flow', /Solar Timing Unavailable/.test(text(u.container)) && !u.container.querySelector('[data-panchang-dial]') && !/Neutral Flow/.test(text(u.container)));
  check('U2 the full Panchang is still reachable', Boolean(button(u.container, /^Today’s full Panchang/)));
  await u.unmount();

  const went: string[] = [];
  const go = (name: string) => () => went.push(name);
  const explore = {
    timezone: 'Asia/Kolkata', rhythm: { segments: toDialSegments(windows, NOW), nowMinute: NOW, title: 'Neutral Flow', detail: '2h 0m remaining' },
    onOpenRhythm: go('rhythm'), onOpenPanchang: go('panchang'), onOpenMuhurtham: go('muhurtham'), onOpenMuhurthamWithActivity: (id: string) => went.push(`occasion:${id}`), onOpenForwardPlanner: go('planner'), onOpenBirthChart: go('chart'),
  };
  const e = await mount(React.createElement(ExploreView, explore));
  const er: HTMLElement = e.container;
  const first = er.querySelector('button')!;
  check('E1 Today’s Rhythm comes first, with the live dial and what is on now', first.hasAttribute('data-explore-rhythm') && /Today’s Rhythm: Neutral Flow, 2h 0m remaining/.test(first.getAttribute('aria-label')!) && Boolean(first.querySelector('[data-panchang-dial] svg[aria-hidden="true"]')));
  check('E2 the preview dial adds no controls of its own', !first.querySelector('[role="button"],[tabindex]'));
  check('E3 Birth Chart sits under Know yourself; closed gates leave no trace', /Know yourself/.test(text(er)) && Boolean(button(er, /^Birth Chart — /)) && !/Palmistry|Numerology|Wisdom|Kabala|coming soon/i.test(text(er)));
  await click(first);
  for (const l of [/^Panchang Calendar — /, /^Muhurtham Finder — /, /^Plan Ahead — /, /^Birth Chart — /]) await click(button(er, l)!);
  check('E4 each entry opens its own screen', went.join() === 'rhythm,panchang,muhurtham,planner,chart', went);
  const occasionButtons = () => er.querySelectorAll('#explore-occasions button').length;
  const before = occasionButtons();
  await click(button(er, /^Show all \d+ occasions$/)!);
  check('E5 four occasions first, all of them on request', before === 4 && occasionButtons() > 4);
  await click(er.querySelector('#explore-occasions button') as HTMLElement);
  check('E6 an occasion opens Muhurtham Finder with it selected', /^occasion:.+/.test(went[went.length - 1]));
  await e.unmount();

  const web = path.join(__dirname, '../apps/web/');
  const legacy = ['Dial', 'Timeline', 'ExploreView', 'PanchangCalendarView', 'MuhurthamFinderView', 'ForwardPlannerView', 'NumerologyView', 'NumerologyReading', 'PalmistryView'].flatMap((name) => {
    const src = fs.readFileSync(`${web}components/${name}.tsx`, 'utf8').replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, '');
    return [...src.matchAll(/'#[0-9a-fA-F]{3,8}'|rgba\([^)]*\)|theme\.colors\./g)].map((m) => `${name}: ${m[0]}`);
  });
  check('T1 the Explore screens hold no hard-coded legacy colours', legacy.length === 0, legacy);

  console.log(`\n${count} checks`);
  console.log(passed ? 'ALL UX-02 EXPLORE CHECKS PASSED' : 'SOME UX-02 EXPLORE CHECKS FAILED');
  process.exit(passed ? 0 : 1);
})().catch((err) => { console.error(err); process.exit(1); });
