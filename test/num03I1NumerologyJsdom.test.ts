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
const byId = (c: HTMLElement, id: string) => c.querySelector(`#${id}`) as HTMLInputElement & HTMLSelectElement;

// 2026-09-13T20:00Z: 14 Sep in Asia/Kolkata, 13 Sep in UTC.
const NOW = () => new Date(Date.UTC(2026, 8, 13, 20, 0));

async function fill(c: HTMLElement, day: string, month: string, year: string, name?: string) {
  await typeInto(byId(c, 'num-birth-day'), day);
  await selectValue(byId(c, 'num-birth-month'), month);
  await typeInto(byId(c, 'num-birth-year'), year);
  if (name !== undefined) await typeInto(byId(c, 'num-name-1'), name);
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
  const valueOf = (title: string) => c.querySelector(`[aria-label^="${title}: "]`)?.getAttribute('aria-label')?.slice(title.length + 2);
  check('A1. Birth number 6', valueOf('Birth number') === '6');
  check('A2. Destiny number 1 with chain 37 → 10 → 1', valueOf('Destiny number') === '1' && /37 → 10 → 1/.test(text(c)));
  check('A3. Chaldean name number 8 (35 direct shown)', valueOf('Name number · Birth name') === '8' && /35 → 8/.test(text(c)));
  check('A4. Pythagorean life path 1 and expression 8 (44)', valueOf('Life path number') === '1' && valueOf('Expression · Birth name') === '8' && /44 → 8/.test(text(c)));
  check('A5. Personal year 3, month 3, day 8', valueOf('Personal year') === '3' && valueOf('Personal month') === '3' && valueOf('Personal day') === '8');
  check('A6. today shown in the user time zone (14 September 2026, Asia/Kolkata)', /Today is 14 September 2026 \(Asia\/Kolkata\)/.test(text(c)));
  const loShuCells = Array.from(c.querySelectorAll('[aria-label="Lo Shu grid"] td, [aria-label="Lo Shu grid"] [role="cell"]')).map((e) => e.getAttribute('aria-label'));
  check('A7. Lo Shu cells follow 4-9-2 / 3-5-7 / 8-1-6 with counts', loShuCells.join('|') === '4: appears 1 time|9: appears 1 time|2: appears 1 time|3: not in birth date|5: appears 1 time|7: not in birth date|8: appears 2 times|1: appears 1 time|6: not in birth date');
  check('A8. Lo Shu complete lines', /Complete lines: Row 4-9-2, Column 9-5-1, Diagonal 2-5-8/.test(text(c)));
  const indian = c.querySelector('section[aria-labelledby="num-indian"]')!;
  const pyth = c.querySelector('section[aria-labelledby="num-pythagorean"]')!;
  const methodsIn = (s: Element) => Array.from(s.querySelectorAll('[data-method-id]')).map((e) => e.getAttribute('data-method-id')!);
  check('A9. Indian section holds only Indian methods', methodsIn(indian).length === 3 && methodsIn(indian).every((m) => m.startsWith('NUM_INDIAN_')));
  check('A10. Pythagorean section holds only Pythagorean methods', methodsIn(pyth).length === 4 && methodsIn(pyth).every((m) => m.startsWith('NUM_PYTHAGOREAN_')));
  check('A11. Indian/Chaldean group is shown first (G1)', indian.compareDocumentPosition(pyth) === 4);
  // I2: the reading adds its own disclosures (strengths, planets, sources), so traces are counted per calculation card.
  // 53018: scoped to the calculations section; there, every <details> is a trace and the counts still match one-to-one.
  const calc = c.querySelector('[data-testid="num-calculations"]')!;
  const methodCards = Array.from(calc.querySelectorAll('[data-method-id]'));
  const traces = Array.from(calc.querySelectorAll('[data-testid="num-results"] details'));
  check('A12. every number card has a "How this was calculated" trace', methodCards.length > 0 && traces.length === methodCards.length && traces.every((t) => /How this was calculated/.test(t.textContent ?? '')) && c.querySelectorAll('[data-method-id]').length === methodCards.length);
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
  const nameInput = byId(c, 'num-name-1');
  check('B5. name field: spellcheck and autocomplete off', nameInput.getAttribute('spellcheck') === 'false' && nameInput.getAttribute('autocomplete') === 'off');

  // ============================================================
  // C. AC7 copy scan: no interpretation/prediction/score/lucky/remedy text
  // ============================================================
  // I2: the approved position labels (R5 owner decision) contain "Personality"; they name a number, they don't describe anyone.
  const scanned = text(c).replace(/Consonant Number \(Personality\)/g, 'Consonant Number');
  check('C1. rendered profile contains no banned interpretive wording or percentages', !BANNED.test(scanned) && !PERCENT.test(scanned));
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
    await typeInto(byId(m.container, 'num-name-1'), 'Dileep');
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    await typeInto(byId(m.container, 'num-name-2'), 'Dileepp');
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
  // 53027: numerology is activated with the Product Owner record (not scholarly review, not legal clearance).
  check('F4. shipped review status is APPROVED by the Product Owner with explicit non-claims', status.status === 'APPROVED' && isNumerologyAvailable(status.status, 'production') === true && status.approvedBy?.reviewer === 'Product Owner' && status.approvedBy?.role === 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW' && status.approvedBy?.licensingRole === 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE' && status.approvedBy?.independentScholarlyReview === false && status.approvedBy?.professionalLegalClearance === false && status.approvedBy?.contentVersion === 'NUM_CONTENT_R11_PUBLISHED_64' && status.approvedBy?.readingContentDigest === '646f51105c7fcf881b293fc3126e1fa13f0d5425d26aa17c80bf4bffdd587c87');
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

  // ============================================================
  // R1. Independent-review findings F1-F8 and copy fixes
  // ============================================================
  async function mountView(timezone = 'Asia/Kolkata') {
    return mount(React.createElement(NumerologyView, { onBack: () => {}, timezone, now: NOW }));
  }
  async function attempt(day: string, month: string, year: string, name?: string, timezone?: string) {
    const m = await mountView(timezone);
    await fill(m.container, day, month, year, name);
    await submit(m.container);
    const alerts = Array.from(m.container.querySelectorAll('[role="alert"]')).map((e) => e.textContent ?? '').join(' | ');
    const hasResults = !!m.container.querySelector('section[aria-labelledby="num-indian"]');
    const t = text(m.container);
    await m.unmount();
    return { alerts, hasResults, t };
  }
  // F1: strict numeric input, no coercion or truncation.
  for (const [d, y, re] of [
    ['1e1', '1988', /day as a number from 1 to 31/],
    ['1.', '1988', /day as a number from 1 to 31/],
    ['+5', '1988', /day as a number from 1 to 31/],
    ['24', '2e3', /year as four digits/],
    ['24', '9e3', /year as four digits/],
    ['24', '19880', /year as four digits/],
    ['24', 'abcd', /year as four digits/],
    ['24', '-198', /year as four digits/],
  ] as const) {
    const r = await attempt(d, '5', y);
    check(`R1-F1. day "${d}" / year "${y}" rejected with a specific message and no results`, re.test(r.alerts) && !r.hasResults);
  }
  check('R1-F1. no maxLength truncation on date inputs', await (async () => {
    const m = await mountView();
    const ok = !byId(m.container, 'num-birth-day').hasAttribute('maxlength') && !byId(m.container, 'num-birth-year').hasAttribute('maxlength');
    await m.unmount();
    return ok;
  })());
  check('R1-F1. "08" and " 24 " are still accepted exactly', (await attempt('08', '5', '1988')).hasResults && (await attempt(' 24 ', '5', ' 1988 ')).hasResults);
  // F2: results are removed whenever an input changes.
  {
    const m = await mountView();
    await fill(m.container, '24', '5', '1988', 'John Smith');
    await submit(m.container);
    const before = !!m.container.querySelector('section[aria-labelledby="num-indian"]');
    await typeInto(byId(m.container, 'num-birth-day'), '25');
    const afterDay = !m.container.querySelector('section[aria-labelledby="num-indian"]');
    const statusText = m.container.querySelector('[role="status"]')?.textContent ?? '';
    check('R1-F2. editing the day removes the old results and says why', before && afterDay && /details changed/.test(statusText));
    await submit(m.container);
    await typeInto(byId(m.container, 'num-name-1'), 'Jane Smith');
    check('R1-F2. editing the name removes the old results', !m.container.querySelector('section[aria-labelledby="num-indian"]'));
    await submit(m.container);
    await selectValue(byId(m.container, 'num-birth-month'), '6');
    check('R1-F2. changing the month removes the old results', !m.container.querySelector('section[aria-labelledby="num-indian"]'));
    await submit(m.container);
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    check('R1-F2. adding a name removes the old results', !m.container.querySelector('section[aria-labelledby="num-indian"]'));
    await typeInto(byId(m.container, 'num-name-2'), 'Jay Smith');
    await submit(m.container);
    const remove = Array.from(m.container.querySelectorAll('button')).find((b) => /Remove the second name/.test(b.textContent ?? ''))!;
    await click(remove);
    check('R1-F2. removing the second name removes the old results (no stale "Jay Smith")', !m.container.querySelector('section[aria-labelledby="num-indian"]') && !/JAY SMITH/.test(text(m.container)));
    await m.unmount();
  }
  // F3: future birth dates rejected against the user's local date.
  {
    const r = await attempt('24', '5', '2030');
    check('R1-F3. 24 May 2030 (today 14 Sep 2026) is rejected as after today', /after today \(14 September 2026\)/.test(r.alerts) && !r.hasResults);
    check('R1-F3. a birth date equal to today is accepted', (await attempt('14', '9', '2026')).hasResults);
    // At 2026-09-13T20:00Z it is the 14th in Kolkata but the 13th in UTC.
    check('R1-F3. 14 Sep 2026 accepted in Asia/Kolkata (already the 14th)', (await attempt('14', '9', '2026', undefined, 'Asia/Kolkata')).hasResults);
    check('R1-F3. 14 Sep 2026 rejected in UTC (still the 13th)', /after today \(13 September 2026\)/.test((await attempt('14', '9', '2026', undefined, 'UTC')).alerts));
    check('R1-F3. an impossible future date still gets the calendar message', /doesn't exist on the calendar/.test((await attempt('31', '2', '2030')).alerts));
  }
  // F4: visible labels are the accessible names (no overriding aria-label on form controls).
  {
    const m = await mountView();
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    const controls = Array.from(m.container.querySelectorAll('form input, form select')) as HTMLElement[];
    const noOverride = controls.every((el) => !el.hasAttribute('aria-label') && !el.hasAttribute('aria-labelledby'));
    const labelText = (id: string) => (byId(m.container, id).closest('label')?.firstChild?.textContent ?? '').trim();
    check('R1-F4. no form control overrides its visible label with aria-label', controls.length === 7 && noOverride);
    check('R1-F4. accessible names match visible labels', labelText('num-birth-day') === 'Day' && labelText('num-birth-month') === 'Month' && labelText('num-birth-year') === 'Year' && labelText('num-name-1-type') === 'Which name' && labelText('num-name-1') === 'Birth name' && labelText('num-name-2') === 'Everyday name');
    const legends = Array.from(m.container.querySelectorAll('fieldset > legend')).map((l) => l.textContent);
    check('R1-F4. each name group has its own legend (Name 1 / Name 2)', legends.join('|') === 'Birth date|Name 1|Name 2');
    await m.unmount();
  }
  // F5: one always-mounted status region; results container is not itself a live region.
  {
    const m = await mountView();
    const status = m.container.querySelector('[role="status"]');
    const mountedEarly = !!status && status.getAttribute('role') === 'status' && status.getAttribute('aria-live') === 'polite' && (status.textContent ?? '') === '';
    await fill(m.container, '24', '5', '1988', 'John Smith');
    await submit(m.container);
    check('R1-F5. status region is mounted before results and announces the count', mountedEarly && m.container.querySelector('[role="status"]')?.textContent === '10 numbers calculated.');
    check('R1-F5. results are not wrapped in a mount-time aria-live region', !m.container.querySelector('section[aria-labelledby="num-indian"]')?.closest('[aria-live]'));
    check('R1-F5. number cards are named groups (no aria-label on <p>)', !m.container.querySelector('p[aria-label]') && !!m.container.querySelector('[role="group"][aria-label="Birth number: 6"]'));
    await m.unmount();
  }
  // F6: responsive date row (layout verified in a real browser at 320/350/375px; here the CSS contract).
  {
    const m = await mountView();
    const row = m.container.querySelector('form fieldset div[style*="grid"]') as HTMLElement | null;
    const tracks = row?.style.gridTemplateColumns ?? '';
    const inputs = Array.from(row?.querySelectorAll('input, select') ?? []) as HTMLElement[];
    check('R1-F6. every date-row track can shrink (minmax(0, …)) and controls allow min-width 0', /^(minmax\(0(px)?, [\d.]+fr\)\s*){3}$/.test(tracks.trim()) && inputs.length === 3 && inputs.every((i) => i.style.minWidth === '0px' || i.style.minWidth === '0'));
    await m.unmount();
  }
  // F7: nine-year and Lo Shu traces come from engine steps.
  {
    const m = await mountView();
    await fill(m.container, '24', '5', '1988');
    await submit(m.container);
    const nine = m.container.querySelector('ol[aria-label="Nine-year cycle"]')?.closest('[data-method-id]')?.querySelector('details');
    const nineText = nine?.textContent ?? '';
    // 2024: 24 + 5 + 2024 = 2053; 2 + 0 + 5 + 3 = 10; 1 + 0 = 1.
    check('R1-F7. nine-year cycle has a trace with each year\'s engine steps and method id', /2024: 24 \+ 5 \+ 2024 = 2053; 2 \+ 0 \+ 5 \+ 3 = 10; 1 \+ 0 = 1/.test(nineText) && /Method: NUM_MODERN_PERSONAL_YEAR_V1/.test(nineText) && (nineText.match(/\d{4}: /g) ?? []).length === 9);
    const lo = m.container.querySelector('[data-method-id="NUM_LOSHU_BIRTH_DATE_GRID_V1"] details');
    const loText = lo?.textContent ?? '';
    check('R1-F7. Lo Shu grid has a trace with the engine steps and method id', /Birth-date digits: 19880524/.test(loText) && /Zeros excluded: 1 zero digit/.test(loText) && /Method: NUM_LOSHU_BIRTH_DATE_GRID_V1/.test(loText));
    const traced = Array.from(m.container.querySelectorAll('[data-method-id]'));
    check('R1-F7. every displayed calculation (cards, nine-year, Lo Shu) has a trace', traced.length > 0 && traced.every((e) => !!e.querySelector('details')));
    await m.unmount();
  }
  // F8: Aura typography (sans-serif root like Explore/Palmistry/Panchang).
  {
    const m = await mountView();
    check('R1-F8. view root uses the shared sans-serif family', ((m.container.firstElementChild as HTMLElement).style.fontFamily || '').includes('sans-serif'));
    await m.unmount();
  }
  // Copy fixes.
  check('R1-copy. decomposed "José" (e + U+0301) -> "accent mark", no bare combining mark', await (async () => {
    const r = await attempt('24', '5', '1988', 'José');
    return /accent mark/.test(r.alerts) && !/“́”/.test(r.alerts);
  })());
  check('R1-copy. non-breaking space -> "special space character"', /special space character/.test((await attempt('24', '5', '1988', 'John Smith')).alerts));
  {
    const m = await mountView();
    await typeInto(byId(m.container, 'num-name-1'), 'Lynn');
    await submit(m.container);
    const t = text(m.container);
    check('R1-copy. engine notes shown in plain language (no "V1" / "U+" jargon)', /no A, E, I, O or U, so the vowel total is 0/.test(t) && !/\bV1\b|U\+[0-9A-F]{4}/.test(t.replace(/Method: [A-Z0-9_]+/g, '')));
    await m.unmount();
  }
  {
    const r = await attempt('24', '5', '1988', 'John Smith');
    check('R1-copy. component note no longer claims the totals always differ', /the total before reducing may differ/.test(r.t) && !/only the total before reducing differs/.test(r.t));
    check('R1-copy. footer makes no promise of interpretations', /They do not describe what any number means/.test(r.t) && !/being prepared/.test(r.t));
  }
  {
    const m = await mountView();
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    await selectValue(byId(m.container, 'num-name-2-type'), 'BIRTH_NAME');
    await typeInto(byId(m.container, 'num-name-1'), 'Dileep');
    await typeInto(byId(m.container, 'num-name-2'), 'Dilip');
    await submit(m.container);
    check('R1-copy. duplicate name labels get distinct card titles', !!m.container.querySelector('[aria-label^="Name number · Birth name 1: "]') && !!m.container.querySelector('[aria-label^="Name number · Birth name 2: "]'));
    await m.unmount();
  }

  // ============================================================
  // R1 verification residuals N1-N5
  // ============================================================
  {
    const r = await attempt('24', '5', '1988', 'Wolfeschlegelsteinhausenbergerdorffvoralternwaren');
    check('R1-N1. long unbroken name renders', r.hasResults);
    const m = await mountView();
    await typeInto(byId(m.container, 'num-name-1'), 'Wolfeschlegelsteinhausenbergerdorffvoralternwaren');
    await submit(m.container);
    const sub = Array.from(m.container.querySelectorAll('p')).find((p) => p.textContent === 'WOLFESCHLEGELSTEINHAUSENBERGERDORFFVORALTERNWAREN') as HTMLElement | undefined;
    check('R1-N1. normalized-name subtitle can wrap (overflow-wrap: anywhere)', !!sub && sub.style.overflowWrap === 'anywhere');
    await m.unmount();
  }
  for (const [label, ch] of [['soft hyphen', '­'], ['bidi override', '‮'], ['control char', '\u0007'], ['LRM', '‎']] as const) {
    const r = await attempt('24', '5', '1988', `Asha${ch}K`);
    check(`R1-N2. ${label} described as an invisible character with its code`, /invisible character \(U\+[0-9A-F]{4}\)/.test(r.alerts) && !r.alerts.includes(ch));
  }
  {
    const m = await mountView();
    await fill(m.container, '24', '5', '1988');
    await submit(m.container);
    const first = m.container.querySelector('[role="status"]')?.textContent;
    await submit(m.container);
    const second = m.container.querySelector('[role="status"]')?.textContent;
    await submit(m.container);
    const third = m.container.querySelector('[role="status"]')?.textContent;
    check('R1-N3. identical recalculation changes the status text so it is re-announced', first === '6 numbers calculated.' && second === 'Calculated again. 6 numbers calculated.' && third === first);
    await m.unmount();
  }
  {
    const m = await mountView();
    await typeInto(byId(m.container, 'num-birth-day'), '1e1');
    await submit(m.container);
    const a1 = m.container.querySelector('[role="alert"]');
    await submit(m.container);
    const a2 = m.container.querySelector('[role="alert"]');
    check('R1-N3. a repeated identical error re-mounts the alert (re-announced)', !!a1 && !!a2 && a1 !== a2 && a1.textContent === a2.textContent);
    await m.unmount();
  }
  {
    const m = await mountView();
    const add = Array.from(m.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!;
    await click(add);
    await selectValue(byId(m.container, 'num-name-2-type'), 'BIRTH_NAME');
    const name = (id: string) => (byId(m.container, id).closest('label')?.textContent ?? '').trim();
    const names = ['num-name-1-type', 'num-name-1', 'num-name-2-type', 'num-name-2'].map(name);
    check('R1-N4. two-name controls have distinct accessible names that start with the visible label', new Set(names).size === 4 && names[0].startsWith('Which name') && names[1].startsWith('Birth name') && names[3].startsWith('Birth name') && /\(name 2\)/.test(names[3]));
    await m.unmount();
    const one = await mountView();
    check('R1-N4. single name: no extra hidden text', (byId(one.container, 'num-name-1').closest('label')?.textContent ?? '').trim() === 'Birth name');
    await one.unmount();
  }
  {
    // Born 15 Jun 2025, today 14 Sep 2026 (Kolkata): PY 2026 = 15+6+2026 = 2047 -> 13 -> 4, cycle starts 2023 (before birth).
    const m = await mountView();
    await fill(m.container, '15', '6', '2025');
    await submit(m.container);
    const nine = m.container.querySelector('ol[aria-label="Nine-year cycle"]')?.closest('[data-method-id]')?.querySelector('details')?.textContent ?? '';
    check('R1-N5. nine-year trace shows a plain-language before-birth note once', /Some years shown are before the birth year/.test(nine) && (nine.match(/before the birth year/g) ?? []).length === 1 && !/arithmetic is still applied$/.test(nine.replace(/\s+$/, '')) && !/selected year precedes/.test(nine));
    await m.unmount();
  }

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
