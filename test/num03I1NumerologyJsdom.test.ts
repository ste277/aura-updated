/**
 * AURA-NUM-03-I1 -- mounted-component tests (jsdom + React 18 via
 * test/jsdomReactHarness.ts) for NumerologyView and its Explore card.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/num03I1NumerologyJsdom.test.ts
 *
 * Covers readiness-report acceptance criteria 1-7 at the UI level. page.tsx
 * tab wiring is checked via its real source text (same technique as
 * palm01I1ExploreJsdom). jsdom has no layout, so responsive layout is
 * verified separately in a real browser.
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, typeInto, act } from './jsdomReactHarness';

const { ExploreView } = require('../apps/web/components/ExploreView');
const { NumerologyView, isNumerologyAvailable, NUMEROLOGY_EXPLORE_CARD, numerologyErrorMessage } = require('../apps/web/components/NumerologyView');
const { PALMISTRY_EXPLORE_CARD } = require('../apps/web/components/PalmistryView');

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean): void {
  if (condition) {
    passed++;
    console.log(`OK   ${label}`);
  } else {
    failed++;
    console.log(`FAIL ${label}`);
  }
}

// ---- Privacy spies: any network, storage or console use is recorded. ----
const fetchCalls: unknown[][] = [];
(global as any).fetch = (...args: unknown[]) => {
  fetchCalls.push(args);
  return new Promise(() => {});
};
const xhrOpens: unknown[][] = [];
(global as any).XMLHttpRequest = class {
  open(...args: unknown[]) {
    xhrOpens.push(args);
  }
  send() {}
};
(window as any).navigator.sendBeacon = (...args: unknown[]) => {
  fetchCalls.push(['beacon', ...args]);
  return true;
};
const storageWrites: string[] = [];
for (const store of [window.localStorage, window.sessionStorage]) {
  const orig = store.setItem.bind(store);
  store.setItem = (k: string, v: string) => {
    storageWrites.push(`${k}=${v}`);
    orig(k, v);
  };
}
const consoleCalls: string[] = [];
const realLog = console.log;
for (const m of ['info', 'warn', 'error', 'debug'] as const) {
  (console as any)[m] = (...args: unknown[]) => consoleCalls.push(`${m}:${args.join(' ')}`);
}
// console.log is used by this test's own reporter; component calls are detected by wrapping during interactions only.
let captureLog = false;
console.log = (...args: unknown[]) => {
  if (captureLog) consoleCalls.push(`log:${args.join(' ')}`);
  else realLog(...args);
};

async function selectValue(el: HTMLSelectElement, value: string) {
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function submit(container: HTMLElement) {
  const form = container.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}
const q = (c: HTMLElement, label: string) => c.querySelector(`[aria-label="${label}"]`) as HTMLInputElement & HTMLSelectElement;
const text = (c: HTMLElement) => c.textContent ?? '';

// 2026-09-13T20:00Z: 14 Sep in Asia/Kolkata, 13 Sep in UTC.
const NOW = () => new Date(Date.UTC(2026, 8, 13, 20, 0));

async function fill(c: HTMLElement, day: string, month: string, year: string, name?: string) {
  await typeInto(q(c, 'Birth day'), day);
  await selectValue(q(c, 'Birth month'), month);
  await typeInto(q(c, 'Birth year'), year);
  if (name !== undefined) await typeInto(q(c, 'Name 1'), name);
}

const BANNED = /\b(lucky|unlucky|fortunate|misfortune|guarantee[sd]?|predict(s|ion|ed)?|will (be|bring|happen|face|find|achieve)|compatib\w*|score|percent|remed(y|ies)|auspicious|inauspicious|personality|you are (a|an|the)|destined|fate|karma|blessed|cursed|danger(ous)?)\b/i;
// Percentages only matter in rendered copy (CSS widths like 100% are not copy).
const PERCENT = /\d\s*%|\bpercent/i;

async function run() {
  // ============================================================
  // A. Fixture values (AC1) and tradition separation (AC2)
  // ============================================================
  captureLog = true;
  const h = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
  await fill(h.container, '24', '5', '1988', 'John Smith');
  await submit(h.container);
  captureLog = false;
  const c = h.container;
  const valueOf = (title: string) => q(c, `${title}: ` + (c.querySelector(`[aria-label^="${title}: "]`)?.getAttribute('aria-label')?.split(': ')[1] ?? ''))?.textContent;
  check('A1. Birth number 6', valueOf('Birth number') === '6');
  check('A2. Destiny number 1 with chain 37 → 10 → 1', valueOf('Destiny number') === '1' && /37 → 10 → 1/.test(text(c)));
  check('A3. Chaldean name number 8 (35 direct shown)', valueOf('Name number · Birth name') === '8' && /35 → 8/.test(text(c)));
  check('A4. Pythagorean life path 1 and expression 8 (44)', valueOf('Life path number') === '1' && valueOf('Expression · Birth name') === '8' && /44 → 8/.test(text(c)));
  check('A5. Personal year 3, month 3, day 8', valueOf('Personal year') === '3' && valueOf('Personal month') === '3' && valueOf('Personal day') === '8');
  check('A6. today shown in the user time zone (14 September 2026, Asia/Kolkata)', /Today is 14 September 2026 \(Asia\/Kolkata\)/.test(text(c)));
  const loShuCells = Array.from(c.querySelectorAll('[aria-label="Lo Shu grid"] [role="cell"]')).map((e) => e.getAttribute('aria-label'));
  check('A7. Lo Shu cells follow 4-9-2 / 3-5-7 / 8-1-6 with counts', loShuCells.join('|') === '4: appears 1 time|9: appears 1 time|2: appears 1 time|3: not in birth date|5: appears 1 time|7: not in birth date|8: appears 2 times|1: appears 1 time|6: not in birth date');
  check('A8. Lo Shu complete lines', /Complete lines: Row 4-9-2, Column 9-5-1, Diagonal 2-5-8/.test(text(c)));
  const indian = c.querySelector('section[aria-labelledby="num-indian"]')!;
  const pyth = c.querySelector('section[aria-labelledby="num-pythagorean"]')!;
  const methodsIn = (s: Element) => Array.from(s.querySelectorAll('[data-method-id]')).map((e) => e.getAttribute('data-method-id')!);
  check('A9. Indian section holds only Indian methods', methodsIn(indian).length === 3 && methodsIn(indian).every((m) => m.startsWith('NUM_INDIAN_')));
  check('A10. Pythagorean section holds only Pythagorean methods', methodsIn(pyth).length === 4 && methodsIn(pyth).every((m) => m.startsWith('NUM_PYTHAGOREAN_')));
  check('A11. Indian/Chaldean group is shown first (G1)', indian.compareDocumentPosition(pyth) === 4);
  const traces = Array.from(c.querySelectorAll('details'));
  check('A12. every number card has a "How this was calculated" trace', traces.length === c.querySelectorAll('[data-method-id]').length && traces.every((t) => /How this was calculated/.test(t.textContent ?? '')));
  const destinyTrace = c.querySelector('[data-method-id="NUM_INDIAN_DESTINY_V1"] details')!.textContent ?? '';
  check('A13. trace shows the actual NUM-02 steps and method id', /1 \+ 9 \+ 8 \+ 8 \+ 0 \+ 5 \+ 2 \+ 4 = 37/.test(destinyTrace) && /3 \+ 7 = 10/.test(destinyTrace) && /Method: NUM_INDIAN_DESTINY_V1/.test(destinyTrace));
  const nameTrace = c.querySelector('[data-method-id="NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1"] details')!.textContent ?? '';
  check('A14. component calculation available in the name trace (G3)', /component\) calculation: 17 → 8/.test(nameTrace));
  const consTrace = c.querySelector('[data-method-id="NUM_PYTHAGOREAN_CONSONANT_V1"] details')!.textContent ?? '';
  check('A15. master number 11 preserved in the trace, not interpreted (G4)', /11 appeared during the reduction/.test(consTrace));
  check('A16. nine-year cycle 2024-2032 with 2026 current', (() => {
    const items = Array.from(c.querySelectorAll('[aria-label="Nine-year cycle"] li'));
    return items.length === 9 && items[2].getAttribute('aria-current') === 'true' && /2026/.test(items[2].textContent ?? '');
  })());

  // ============================================================
  // B. AC5 privacy: nothing sent, stored or logged
  // ============================================================
  check('B1. no fetch / beacon calls', fetchCalls.length === 0);
  check('B2. no XMLHttpRequest', xhrOpens.length === 0);
  check('B3. no localStorage / sessionStorage writes', storageWrites.length === 0);
  check('B4. no console output from the component', consoleCalls.length === 0);
  const nameInput = q(c, 'Name 1');
  check('B5. name field: spellcheck and autocomplete off', nameInput.getAttribute('spellcheck') === 'false' && nameInput.getAttribute('autocomplete') === 'off');

  // ============================================================
  // C. AC7 copy scan: no interpretation/prediction/score/lucky/remedy text
  // ============================================================
  check('C1. rendered profile contains no banned interpretive wording or percentages', !BANNED.test(text(c)) && !PERCENT.test(text(c)));
  check('C2. Explore card copy has no banned wording', !BANNED.test(Object.values(NUMEROLOGY_EXPLORE_CARD).join(' ')) && !PERCENT.test(Object.values(NUMEROLOGY_EXPLORE_CARD).join(' ')));
  const viewSource = fs.readFileSync(path.join(__dirname, '../apps/web/components/NumerologyView.tsx'), 'utf8');
  const literals = (viewSource.match(/(['"`])(?:(?!\1).)*\1|>[^<>{}]+</g) ?? []).join(' ');
  check('C3. no banned wording in any NumerologyView string literal', !BANNED.test(literals));
  check('C4. component has no fetch / storage / console use in source', !/\bfetch\(|localStorage|sessionStorage|console\.|trackEvent|sendBeacon/.test(viewSource));
  await h.unmount();

  // ============================================================
  // D. AC3 invalid inputs and unsupported scripts
  // ============================================================
  async function errorFor(day: string, month: string, year: string, name?: string): Promise<string> {
    const m = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
    await fill(m.container, day, month, year, name);
    await submit(m.container);
    const msg = Array.from(m.container.querySelectorAll('[role="alert"]')).map((e) => e.textContent).join(' | ');
    await m.unmount();
    return msg;
  }
  check('D1. 29 Feb 2023 -> clear calendar message', /doesn't exist on the calendar/.test(await errorFor('29', '2', '2023')));
  check('D2. year 1582 -> year range message', /between 1583 and 9999/.test(await errorFor('1', '6', '1582')));
  check('D3. Malayalam script -> Roman-letter guidance', /typed in English \(Roman\) letters/.test(await errorFor('24', '5', '1988', 'ദിലീപ്')));
  check('D4. José -> shows the character and an example', /“é” can't be used.*José as Jose/.test(await errorFor('24', '5', '1988', 'José')));
  check('D5. partial date -> asks for day, month and year', /day, month and year/.test(await errorFor('24', '', '')));
  check('D6. hyphen structure -> clear message', /hyphens and apostrophes/.test(await errorFor('24', '5', '1988', 'Mary--Jane')));
  check('D7. invalid name keeps date numbers visible', await (async () => {
    const m = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
    await fill(m.container, '24', '5', '1988', 'José');
    await submit(m.container);
    const okDate = !!m.container.querySelector('[aria-label="Birth number: 6"]');
    await m.unmount();
    return okDate;
  })());
  check('D8. nothing entered -> prompt', /Enter a birth date, a name, or both/.test(await errorFor('', '', '')));
  check('D9. every NUM-02 error code maps to user copy (no raw codes)', ['EMPTY_INPUT', 'INPUT_TOO_LONG', 'YEAR_OUT_OF_RANGE', 'INVALID_DATE', 'INVALID_NAME_STRUCTURE', 'UNSUPPORTED_CHARACTER', 'INVALID_TYPE', 'INVALID_RANGE'].every((code) => {
    const msg = numerologyErrorMessage({ code, message: 'x' }, 'name');
    return msg.length > 10 && !/[A-Z]{3,}_[A-Z]/.test(msg);
  }));

  // ============================================================
  // E. G2 name comparison; AC4 time zone
  // ============================================================
  {
    const m = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
    await typeInto(q(m.container, 'Name 1'), 'Dileep');
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    await typeInto(q(m.container, 'Name 2'), 'Dileepp');
    await submit(m.container);
    check('E1. two names compared side by side (26 -> 8, 34 -> 7)', !!m.container.querySelector('[aria-label="Name number · Birth name: 8"]') && !!m.container.querySelector('[aria-label="Name number · Everyday name: 7"]'));
    check('E2. neutral comparison note, no ranking', /Neither name is treated as more correct/.test(text(m.container)) && !/better|stronger|recommended|preferred/i.test(text(m.container)));
    await m.unmount();
  }
  {
    const m = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'UTC', now: NOW }));
    await fill(m.container, '24', '5', '1988');
    await submit(m.container);
    check('E3. same instant in UTC -> 13 September, personal day 7', /Today is 13 September 2026 \(UTC\)/.test(text(m.container)) && !!m.container.querySelector('[aria-label="Personal day: 7"]'));
    await m.unmount();
  }

  // ============================================================
  // F. AC6 launch gate + Explore card
  // ============================================================
  check('F1. PENDING + production -> unavailable', isNumerologyAvailable('PENDING', 'production') === false);
  check('F2. PENDING + development -> available (internal review)', isNumerologyAvailable('PENDING', 'development') === true);
  check('F3. APPROVED + production -> available', isNumerologyAvailable('APPROVED', 'production') === true);
  const status = JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/numerology/src/review-status.json'), 'utf8'));
  check('F4. shipped review status is PENDING', status.status === 'PENDING' && isNumerologyAvailable(status.status, 'production') === false);
  const exploreProps = { timezone: 'Asia/Kolkata', onOpenPanchang() {}, onOpenMuhurtham() {}, onOpenMuhurthamWithActivity() {}, onOpenForwardPlanner() {}, onOpenPalmistry() {}, palmistryCard: PALMISTRY_EXPLORE_CARD };
  {
    let opened = 0;
    const m = await mount(React.createElement(ExploreView, { ...exploreProps, onOpenNumerology: () => opened++, numerologyCard: NUMEROLOGY_EXPLORE_CARD }));
    const cards = Array.from(m.container.querySelectorAll('button[aria-label]')).filter((b) => / — /.test(b.getAttribute('aria-label') ?? ''));
    check('F5. gate open: Numerology is the fifth card after the existing four', cards.length === 5 && cards[4].getAttribute('aria-label') === 'Numerology — Calculate your numbers' && cards[3].getAttribute('aria-label') === 'Palmistry — Learn the lines of the hand');
    await click(cards[4]);
    check('F6. card opens numerology once', opened === 1);
    await m.unmount();
  }
  {
    const m = await mount(React.createElement(ExploreView, { ...exploreProps, onOpenNumerology: undefined, numerologyCard: NUMEROLOGY_EXPLORE_CARD }));
    check('F7. gate closed (no handler): no Numerology card', !/Numerology/.test(text(m.container)));
    await m.unmount();
  }
  const page = fs.readFileSync(path.join(__dirname, '../apps/web/app/page.tsx'), 'utf8');
  check('F8. page.tsx refuses the numerology tab when the gate is closed', /\.concat\(numerologyAvailable \? \(\['numerology'\] as AppTab\[\]\) : \[\]\);/.test(page) && !/'palmistry', 'numerology'\]/.test(page));
  check('F9. page.tsx renders the view only behind the gate, with the user time zone', /activeTab === 'numerology' && numerologyAvailable && <NumerologyView timezone=\{user\.timezone\}/.test(page));
  check('F10. page.tsx passes the card handler only when available', /onOpenNumerology=\{numerologyAvailable \? \(\) => setActiveTab\('numerology'\) : undefined\}/.test(page));
  check('F11. page.tsx adds no numerology analytics event', !/NUMEROLOGY_[A-Z_]*'\)/.test(page) && !/trackEvent\('NUMEROLOGY/.test(page));
  check('F12. Back returns to Explore', await (async () => {
    let back = 0;
    const m = await mount(React.createElement(NumerologyView, { onBack: () => back++, timezone: 'Asia/Kolkata', now: NOW }));
    await click(q(m.container, 'Back to Explore'));
    await m.unmount();
    return back === 1;
  })());

  check('Z. privacy spies still clean after all interactions', fetchCalls.length === 0 && xhrOpens.length === 0 && storageWrites.length === 0 && consoleCalls.length === 0);

  realLog(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    realLog('NUM-03-I1 NUMEROLOGY JSDOM: FAILURES');
    process.exit(1);
  }
  realLog('ALL NUM-03-I1 NUMEROLOGY JSDOM CHECKS PASSED');
}

run().catch((e) => {
  realLog(e);
  process.exit(1);
});
