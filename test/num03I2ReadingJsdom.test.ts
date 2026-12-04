/**
 * AURA-NUM-03-I2 -- the personal reading: model (pure) and mounted view
 * (jsdom + React 18 via test/jsdomReactHarness.ts).
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/num03I2ReadingJsdom.test.ts
 *
 * Uses SYNTHETIC fixtures only ("Sample … for layout testing"); no real entry
 * is marked approved. Layout at 320px is checked separately in a browser.
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, typeInto, act } from './jsdomReactHarness';
import {
  buildNumerologyProfile,
  createInterpretationCatalog,
  type InterpretationEntry,
} from '../packages/numerology/src';
import { SYNTHETIC_INTERPRETATIONS, SYNTHETIC_CONTENT_VERSION } from '../packages/numerology/src/interpretations/syntheticFixtures';

const { NumerologyView, isNumerologyAvailable, PUBLISHED_NUMEROLOGY_CATALOG } = require('../apps/web/components/NumerologyView');
const { UNAVAILABLE_TEXT } = require('../apps/web/components/NumerologyReading');
const { buildReadingModel } = require('../apps/web/lib/numerologyReading');
const { getInterpretation } = require('../packages/numerology/src');
const { NUMEROLOGY_FIXED_COPY: COPY, fixedCopyStrings } = require('../apps/web/lib/numerologyProductCopy');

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

// ---- Privacy spies ----
const netCalls: unknown[] = [];
(global as any).fetch = (...a: unknown[]) => {
  netCalls.push(a);
  return new Promise(() => {});
};
(global as any).XMLHttpRequest = class {
  open(...a: unknown[]) {
    netCalls.push(a);
  }
  send() {}
};
const storageWrites: string[] = [];
for (const store of [window.localStorage, window.sessionStorage]) {
  const orig = store.setItem.bind(store);
  store.setItem = (k: string, v: string) => {
    storageWrites.push(k);
    orig(k, v);
  };
}

const preview = createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: SYNTHETIC_CONTENT_VERSION, mode: 'PREVIEW', nodeEnv: 'test' });
// 53025: the shipped catalog now holds the 64 approved entries; empty states are tested with an explicit empty catalog.
const empty = createInterpretationCatalog([], { version: 'NUM_CONTENT_EMPTY_TEST', mode: 'PUBLISHED' });
const partial = createInterpretationCatalog(
  SYNTHETIC_INTERPRETATIONS.filter((e: InterpretationEntry) => e.methodId === 'NUM_INDIAN_PSYCHIC_V1'),
  { version: 'PARTIAL', mode: 'PREVIEW', nodeEnv: 'test' }
);
const TODAY = { year: 2026, month: 9, day: 14 };
const NOW = () => new Date(Date.UTC(2026, 8, 13, 20, 0));
const prof = (d: string, ...names: string[]) => buildNumerologyProfile({ birthDate: d, names: names.map((n, i) => ({ label: i === 0 ? 'BIRTH_NAME' : 'EVERYDAY_NAME', name: n })), today: TODAY });

// ================================================================ M. model (pure)
// 16 Jul 1985 + "Maya Iyer": Birth 7, Destiny 1, Name 7, Life Path 1, Expression 7, Vowel 7, Consonant 9.
const maya = buildReadingModel(prof('1985-07-16', 'Maya Iyer'), preview, null);
const val = (k: string) => [...maya.indian, ...maya.pythagorean].find((p: any) => p.key === k)?.value;
check('M1. values come straight from the engine (B7 D1 N7 LP1 E7 V7 C9)', [val('BIRTH'), val('DESTINY'), val('NAME'), val('LIFE_PATH'), val('EXPRESSION'), val('VOWEL'), val('CONSONANT')].join(' ') === '7 1 7 1 7 7 9');
check('M2. every position looks up its own method and value', [...maya.indian, ...maya.pythagorean].every((p: any) => p.entry && p.entry.value === p.value && p.entry.id.includes(p.key === 'BIRTH' ? 'PSYCHIC' : p.key === 'NAME' ? 'NAME_CHALDEAN_DIRECT' : p.key === 'LIFE_PATH' ? 'LIFE_PATH' : p.key)));
check('M3. Expression 7 and Vowel 7 share one meaning group; Life Path and Consonant stand alone', maya.pythagoreanGroups.length === 3 && maya.pythagoreanGroups.some((g: any) => g.positions.map((p: any) => p.key).join() === 'EXPRESSION,VOWEL'));
check('M4. Name 7 shares the Birth 7 description (Indian single-number meaning)', maya.nameSharesBirthMeaning === true);
check('M5. overview = Birth, Destiny, Name, Life Path, Expression (no combined number)', maya.overview.map((p: any) => p.key).join() === 'BIRTH,DESTINY,NAME,LIFE_PATH,EXPRESSION');
check('M6. three reflection prompts from Birth, Destiny and Life Path, all distinct', maya.reflections.length === 3 && maya.reflections.map((r: any) => r.from).join() === 'BIRTH,DESTINY,LIFE_PATH' && new Set(maya.reflections.map((r: any) => r.text)).size === 3);
check('M7. availability FULL with complete fixtures, NONE with an empty catalog, PARTIAL otherwise', maya.availability === 'FULL' && buildReadingModel(prof('1985-07-16', 'Maya Iyer'), empty, null).availability === 'NONE' && buildReadingModel(prof('1985-07-16', 'Maya Iyer'), partial, null).availability === 'PARTIAL');
const none = buildReadingModel(prof('1985-07-16', 'Maya Iyer'), empty, null);
check('M8. with no content: every position has no entry, no reflections, no sources', [...none.indian, ...none.pythagorean].every((p: any) => p.entry === null) && none.reflections.length === 0 && none.sourceIds.length === 0);
check('M9. unsupported (no entry) positions never borrow another position’s text', buildReadingModel(prof('1985-07-16', 'Maya Iyer'), partial, null).indian.find((p: any) => p.key === 'DESTINY').entry === null);
const two = prof('1985-07-16', 'Maya Iyer', 'Priya Nair');
const m0 = buildReadingModel(two, preview, 0);
const m1 = buildReadingModel(two, preview, 1);
check('M10. switching names changes only name-based positions', m0.indian[0].value === m1.indian[0].value && m0.indian[1].value === m1.indian[1].value && m0.pythagorean[0].value === m1.pythagorean[0].value && (m0.indian[2].value !== m1.indian[2].value || m0.pythagorean[1].value !== m1.pythagorean[1].value));
check('M11. an invalid requested name index falls back to the first usable name', buildReadingModel(two, preview, 7).nameIndex === 0);
const dateOnly = buildReadingModel(prof('1985-07-16'), preview, null);
check('M12. date only: Birth, Destiny, Life Path; no name positions', dateOnly.indian.map((p: any) => p.key).join() === 'BIRTH,DESTINY' && dateOnly.pythagorean.map((p: any) => p.key).join() === 'LIFE_PATH' && dateOnly.nameIndex === null);
check('M13. planet labels only on Indian positions; 7 is Ketu, 4 is Rahu', maya.pythagorean.every((p: any) => !p.entry.planetLabel) && /^Ketu/.test(maya.indian[0].entry.planetLabel) && /^Rahu/.test(buildReadingModel(prof('1994-02-22', 'Priya Nair'), preview, null).indian[0].entry.planetLabel));
const vowelsOnly = buildReadingModel(prof('1985-07-16', 'Aia'), preview, null);
const cons0 = vowelsOnly.pythagorean.find((p: any) => p.key === 'CONSONANT');
check('M15. Consonant total 0 (all-vowel name) is "not described", not "still being reviewed", and does not block FULL', !!cons0 && cons0.value === 0 && cons0.describable === false && cons0.entry === null && vowelsOnly.availability === 'FULL');
check('M14. model is deterministic', JSON.stringify(buildReadingModel(prof('1985-07-16', 'Maya Iyer'), preview, null)) === JSON.stringify(maya));

// ================================================================ V. mounted view
async function selectValue(el: HTMLSelectElement, value: string) {
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function submit(c: HTMLElement) {
  const form = c.querySelector('form')!;
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}
const byId = (c: HTMLElement, id: string) => c.querySelector(`#${id}`) as HTMLInputElement & HTMLSelectElement;
const text = (c: Element | null) => c?.textContent ?? '';
async function fill(c: HTMLElement, day: string, month: string, year: string, name?: string) {
  await typeInto(byId(c, 'num-birth-day'), day);
  await selectValue(byId(c, 'num-birth-month'), month);
  await typeInto(byId(c, 'num-birth-year'), year);
  if (name !== undefined) await typeInto(byId(c, 'num-name-1'), name);
}
const BANNED = /\b(lucky|unlucky|fortunate|guarantee[sd]?|predict(s|ion|ed)?|will (be|bring|happen|face|find|achieve)|compatib\w*|score|remed(y|ies)|destined|fate|karma|gemstone|wear)\b|\d\s*%|\bpercent|\bconfidence\b/i;
const AUTHORS = /Cheiro|Johari|Taylor|Balliett|Ojha|Walton|Cheasley|Householder/;

async function run() {
  const h = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, catalog: preview }));
  const c = h.container;
  await fill(c, '16', '7', '1985', 'Maya Iyer');
  await submit(c);
  const reading = c.querySelector('[data-testid="num-reading"]')!;
  check('V1. reading renders after calculation with the catalog version', !!reading && reading.getAttribute('data-content-version') === SYNTHETIC_CONTENT_VERSION && reading.getAttribute('data-availability') === 'FULL');
  const sections = Array.from(reading.querySelectorAll('section h2')).map((e) => e.textContent);
  check('V2. sections in order: overview, Indian, Pythagorean, side by side, reflections, sources', sections.join('|') === 'Your numbers at a glance|Indian tradition|Pythagorean tradition|Traditions side by side|Things to reflect on|Sources and limits');
  check('V3. overview chips link to their cards (5 chips)', reading.querySelectorAll('[data-overview]').length === 5 && Array.from(reading.querySelectorAll('[data-overview]')).every((a) => !!c.querySelector((a as HTMLAnchorElement).getAttribute('href')!)));
  const chips = Array.from(reading.querySelectorAll('[data-overview]'));
  check('V3b. overview chips name the number and its basis, without repeating card descriptions (53018)', chips.every((a) => !/Sample/.test(a.textContent ?? '')) && /Birth Number 7Indian · Day of birth/.test(chips[0].textContent ?? '') && /Pythagorean · Full name, Pythagorean letter values/.test(chips[4].textContent ?? ''));
  const indianSec = reading.querySelector('section[aria-labelledby="num-reading-indian"]')!;
  const pythSec = reading.querySelector('section[aria-labelledby="num-reading-pythagorean"]')!;
  check('V4. Indian section: Birth, Destiny, Name cards in order', Array.from(indianSec.querySelectorAll('[data-reading-position]')).map((e) => e.getAttribute('data-reading-position')).join() === 'BIRTH,DESTINY,NAME');
  check('V5. Name card does not repeat the Birth description and says why', !!indianSec.querySelector('[data-reading-position="NAME"][data-shared-with="BIRTH"]') && /same description as your Birth Number 7/.test(text(indianSec.querySelector('[data-reading-position="NAME"]'))) && !/Sample Indian single-number theme A for 7/.test(text(indianSec.querySelector('[data-reading-position="NAME"]'))));
  const themeA7 = (text(reading).match(/Sample Pythagorean theme A for 7/g) ?? []).length;
  check('V6. shared Pythagorean meaning (Expression 7 + Vowel 7) is shown once in the whole reading', themeA7 === 1 && !!pythSec.querySelector('[data-reading-group="EXPRESSION VOWEL"]'));
  check('V7. Pythagorean shows 3 cards for 4 positions', pythSec.querySelectorAll('[data-reading-group]').length === 3);
  check('V8. planet labels appear only in Indian cards; Ketu on Birth 7', pythSec.querySelectorAll('[data-planet-label]').length === 0 && /^Ketu/.test(text(indianSec.querySelector('[data-reading-position="BIRTH"] [data-planet-label]'))));
  const mainText = text(reading).replace(text(reading.querySelector('section[aria-labelledby="num-reading-sources"]')), '');
  check('V9. Western planets are named only inside the methodology explainer', !/Uranus|Neptune/.test(mainText.replace(text(reading.querySelector('section[aria-labelledby="num-reading-compare"] details')), '')) && /Uranus and Neptune/.test(text(reading.querySelector('section[aria-labelledby="num-reading-compare"] details'))));
  check('V10. no scores, ratings, percentages, predictions or gemstone advice anywhere', !BANNED.test(text(reading)));
  check('V11. author names only in Sources (R4)', !AUTHORS.test(mainText));
  check('V12. side-by-side table lists each tradition’s numbers separately (7 rows, no combined row)', reading.querySelectorAll('section[aria-labelledby="num-reading-compare"] tbody tr').length === 7 && !/combined|total of/i.test(text(reading.querySelector('section[aria-labelledby="num-reading-compare"] tbody'))));
  check('V13. three reflection prompts, each attributed', reading.querySelectorAll('section[aria-labelledby="num-reading-reflect"] li').length === 3 && /From your Birth Number/.test(text(reading)));
  check('V14. limitations disclosure present (fixed product copy)', text(reading).includes(COPY.limits) && text(reading).includes(COPY.names));
  check('V15. calculation traces kept under "How each number was calculated"', /How each number was calculated/.test(text(c.querySelector('[data-testid="num-calculations"] summary'))) && c.querySelectorAll('[data-testid="num-calculations"] [data-method-id]').length > 0);

  // Input summary and recalculation
  const summary = c.querySelector('[data-testid="num-input-summary"]');
  check('V16. inputs collapse to a summary after calculating', !!summary && /Born 16 July 1985 · Maya Iyer/.test(text(summary)) && (byId(c, 'num-details-form').closest('[hidden]') !== null));
  await click(Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Edit details')!);
  check('V17. "Edit details" reopens the form without discarding the reading until something changes', byId(c, 'num-details-form').closest('[hidden]') === null && !!c.querySelector('[data-testid="num-reading"]'));
  await typeInto(byId(c, 'num-birth-day'), '22');
  check('V18. changing an input hides the reading immediately', !c.querySelector('[data-testid="num-reading"]') && !c.querySelector('[data-testid="num-calculations"]'));
  check('V19. recalculation is required (status asks for it)', /calculate again/.test(text(c.querySelector('[data-testid="num-status"]'))));
  await selectValue(byId(c, 'num-birth-month'), '2');
  await typeInto(byId(c, 'num-birth-year'), '1994');
  await typeInto(byId(c, 'num-name-1'), 'Priya Nair');
  await submit(c);
  check('V20. after recalculation the reading reflects the new inputs (Birth 4 with Rahu)', /^Rahu/.test(text(c.querySelector('[data-reading-position="BIRTH"] [data-planet-label]'))) && c.querySelector('[data-reading-position="BIRTH"]')!.getAttribute('data-value') === '4');
  await h.unmount();

  // Name switching
  const h2 = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, catalog: preview }));
  await fill(h2.container, '16', '7', '1985', 'Maya Iyer');
  await click(Array.from(h2.container.querySelectorAll('button')).find((b) => /Compare another name/.test(b.textContent ?? ''))!);
  await typeInto(byId(h2.container, 'num-name-2'), 'Priya Nair');
  await submit(h2.container);
  const pressed = () => Array.from(h2.container.querySelectorAll('[aria-label="Name used for name-based numbers"] button')).map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`).join();
  const birthBefore = h2.container.querySelector('[data-reading-position="BIRTH"]')!.getAttribute('data-value');
  const nameBefore = h2.container.querySelector('[data-reading-position="NAME"]')!.getAttribute('data-value');
  check('V21. two names: a name switch is shown, first name selected', pressed() === 'Maya Iyer:true,Priya Nair:false');
  await click(Array.from(h2.container.querySelectorAll('[aria-label="Name used for name-based numbers"] button'))[1]);
  check('V22. switching updates name-based cards only', pressed() === 'Maya Iyer:false,Priya Nair:true' && h2.container.querySelector('[data-reading-position="BIRTH"]')!.getAttribute('data-value') === birthBefore && h2.container.querySelector('[data-reading-position="NAME"]')!.getAttribute('data-value') !== nameBefore);
  await h2.unmount();

  // No content (the shipped published catalog)
  const h3 = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, catalog: empty }));
  await fill(h3.container, '16', '7', '1985', 'Maya Iyer');
  await submit(h3.container);
  const r3 = h3.container.querySelector('[data-testid="num-reading"]')!;
  check('V23. with an empty catalog: availability NONE', r3.getAttribute('data-availability') === 'NONE' && r3.getAttribute('data-content-version') === 'NUM_CONTENT_EMPTY_TEST');
  check('V24. empty reading is not presented as complete: pending notice, no reflections, no sources list', !!r3.querySelector('[data-testid="num-reading-pending"]') && /isn’t a full reading yet/.test(text(r3)) && !r3.querySelector('section[aria-labelledby="num-reading-reflect"]') && !/Sources for these descriptions/.test(text(r3)));
  check('V25. every card (3 Indian + 4 Pythagorean, none merged without content) shows the neutral unavailable message, numbers still shown', r3.querySelectorAll('[data-unavailable]').length === 7 && text(r3).includes(UNAVAILABLE_TEXT) && r3.querySelector('[data-reading-position="BIRTH"]')!.getAttribute('data-value') === '7');
  check('V26. no synthetic or draft text reaches the empty-catalog view', !/Sample|SYNTHETIC|DRAFT/.test(text(h3.container)));
  await h3.unmount();

  // Partial content
  const h4 = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, catalog: partial }));
  await fill(h4.container, '16', '7', '1985', 'Maya Iyer');
  await submit(h4.container);
  check('V27. partial content: partial notice, Birth described, Destiny unavailable', !!h4.container.querySelector('[data-testid="num-reading-partial"]') && !h4.container.querySelector('[data-reading-position="BIRTH"] [data-unavailable]') && !!h4.container.querySelector('[data-reading-position="DESTINY"] [data-unavailable]'));
  // Accessibility: interactive targets
  const interactive = Array.from(h4.container.querySelectorAll('[data-testid="num-reading"] button, [data-testid="num-reading"] summary, [data-testid="num-reading"] a, [data-testid="num-input-summary"] button')) as HTMLElement[];
  check('V28. reading tap targets declare min-height 44px', interactive.length > 0 && interactive.every((e) => parseInt(e.style.minHeight || '0', 10) >= 44));
  check('V29. headings are h2 per section and h3 per card', h4.container.querySelectorAll('[data-testid="num-reading"] section > h2, [data-testid="num-reading"] section > div > h2').length === 6 && h4.container.querySelectorAll('[data-testid="num-reading"] h3').length >= 5);
  check('V30. sizes in the reading scale with text (em/inherit, no fixed px heights)', !/height: \d+px/.test(h4.container.querySelector('[data-testid="num-reading"]')!.innerHTML.replace(/min-height: \d+px/g, '')));
  await h4.unmount();

  // ================================================================ D. Fixed product disclosures (53019)
  const fixed: string[] = fixedCopyStrings();
  const I1_BANNED = /\b(lucky|unlucky|fortunate|misfortune|guarantee[sd]?|predict(s|ion|ed)?|will (be|bring|happen|face|find|achieve)|compatib\w*|score|percent|remed(y|ies)|auspicious|inauspicious|personality|you are (a|an|the)|destined|fate|karma|blessed|cursed|danger(ous)?)\b/i;
  check('D1. zero-total text is exactly the owner wording', COPY.zeroTotal === 'A total of 0 has no interpretation in the numerology methods currently supported by Aura.');
  check('D2. fixed copy is neutral and non-deterministic (I1 banned list + no scores/percent)', fixed.every((t) => !I1_BANNED.test(t) && !/\d\s*%|\bpercent|\bconfidence\b/i.test(t)));
  check('D3. fixed copy has no author names (R4)', fixed.every((t) => !AUTHORS.test(t)));
  check('D4. fixed copy never describes a particular number (only calculation facts: 0, and 4/7 planet assignments)', fixed.every((t) => {
    const digits = t.match(/\b\d+\b/g) ?? [];
    return t === COPY.planetsNote ? digits.every((d) => d === '4' || d === '7') : digits.every((d) => d === '0');
  }));
  check('D5. fixed copy carries no interpretation vocabulary (themes, strengths, traits)', fixed.every((t) => !/\b(strength|weakness|trait|character|temperament|tend(s)? to be|associated with|linked with (?!Rahu|Ketu|Uranus))/i.test(t)));
  const viewText = fs.readFileSync(path.join(__dirname, '../apps/web/components/NumerologyReading.tsx'), 'utf8');
  const jsxText = (viewText.match(/>([^<>{}]*[A-Za-z][^<>{}]*)</g) ?? []).map((m) => m.slice(1, -1).trim()).filter(Boolean);
  const ALLOWED_LABELS = ['Your numbers at a glance', 'Indian tradition', 'Pythagorean tradition', 'Traditions side by side', 'Things to reflect on', 'Sources and limits', 'Strengths', 'Strengths and things to reflect on', 'About planets in each tradition', 'Number', 'Based on', 'Yours', 'From your', '· your', 'Pythagorean tradition · '];
  // JSX text nodes that are prose (not code fragments between braces/operators).
  const stray = jsxText.filter((t) => !/[=&?'(){}]/.test(t) && t.split(/\s+/).length > 2 && !ALLOWED_LABELS.some((a) => t.startsWith(a) || a.startsWith(t)));
  check('D6. the reading component renders no prose of its own: every sentence comes from the fixed-copy module or a gated entry', stray.length === 0);
  // Single-quoted literals that read like sentences (words and spaces only, 5+ words); style values and code are excluded.
  const literalSentences = (viewText.match(/'[A-Za-z][A-Za-z ,.’]{20,}'/g) ?? []).filter((l) => l.split(/\s+/).length >= 5);
  check('D7. no long string literals in the component (fixed copy is centralised)', literalSentences.length === 0);
  const h5 = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, catalog: empty }));
  await fill(h5.container, '16', '7', '1985', 'Aia');
  await submit(h5.container);
  const r5 = h5.container.querySelector('[data-testid="num-reading"]')!;
  check('D8. with no approved content, limits, names note and calculation methods are all shown', text(r5).includes(COPY.limits) && text(r5).includes(COPY.names) && COPY.methods.every((m: string) => text(r5).includes(m)));
  check('D9. with no approved content, no interpretation lists render (no themes, strengths or reflections)', r5.querySelectorAll('ul[aria-label="Themes"]').length === 0 && !/Strengths and things to reflect on/.test(text(r5)) && !r5.querySelector('section[aria-labelledby="num-reading-reflect"]'));
  check('D10. a zero total shows the owner wording, and is not counted as pending', text(r5).includes(COPY.zeroTotal) && r5.querySelectorAll('[data-not-described]').length === 1);
  const rendered5 = text(r5);
  const residue = fixed.concat(Object.values(require('../apps/web/lib/numerologyReading').POSITION_LABELS), Object.values(require('../apps/web/lib/numerologyReading').POSITION_BASIS)).reduce((acc: string, t: string) => acc.split(t).join(' '), rendered5);
  const leftover = residue.replace(/Your numbers at a glance|Indian tradition|Pythagorean tradition|Traditions side by side|Sources and limits|About planets in each tradition|Indian|Pythagorean|Number|Based on|Yours|Content version: NUM_CONTENT_EMPTY_TEST|·|your|and|\d+|\s+/g, ' ').trim();
  check('D11. with no approved content, every rendered word is fixed copy, a label or a number (no other path for interpretation text)', leftover === '');
  await h5.unmount();
  const r9p = process.env.AURA_C2_R9_PATH;
  if (r9p && fs.existsSync(r9p)) {
    const r9 = JSON.parse(fs.readFileSync(r9p, 'utf8'));
    const shingles = (t: string) => { const w = t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean); const out: string[] = []; for (let i = 0; i + 6 <= w.length; i++) out.push(w.slice(i, i + 6).join(' ')); return out; };
    const r9set = new Set<string>();
    for (const e of r9.entries) for (const t of [e.title, e.summary, ...(e.themes ?? []), ...(e.strengths ?? []), ...(e.challenges ?? [])]) if (typeof t === 'string') shingles(t).forEach((x) => r9set.add(x));
    const shared = fixed.flatMap(shingles).filter((x) => r9set.has(x));
    check('D12. fixed copy shares no 6-word sequence with any R9 library text (independently authored)', shared.length === 0);
  }

  // ================================================================ P. Shipped (approved R11) content, default catalog (53025)
  const P = PUBLISHED_NUMEROLOGY_CATALOG;
  check('P1. default catalog is the approved R11 module: 64 entries, version NUM_CONTENT_R11_PUBLISHED_64', P.entries.size === 64 && P.version === 'NUM_CONTENT_R11_PUBLISHED_64' && P.rejected.length === 0);
  const hp = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
  await fill(hp.container, '22', '2', '1994', 'Priya Nair');
  await submit(hp.container);
  const rp = hp.container.querySelector('[data-testid="num-reading"]')!;
  check('P2. a real profile gets a FULL reading from approved content (no pending notice)', rp.getAttribute('data-availability') === 'FULL' && !rp.querySelector('[data-testid="num-reading-pending"]') && !rp.querySelector('[data-unavailable]'));
  check('P2b. no synthetic, sample or draft text in the shipped (default-catalog) reading (53025 R1)', !/Sample|SYNTHETIC|DRAFT/.test(text(hp.container)));
  check('P3. Birth 4 shows Rahu (Indian table); no planet on Pythagorean cards', /^Rahu \(in the Indian numerology planet table\)/.test(text(rp.querySelector('[data-reading-position="BIRTH"] [data-planet-label]'))) && rp.querySelectorAll('section[aria-labelledby="num-reading-pythagorean"] [data-planet-label]').length === 0);
  const birthEntry = getInterpretation(P, 'NUM_INDIAN_PSYCHIC_V1', 4)!;
  check('P4. rendered Birth text is exactly the approved entry text', text(rp.querySelector('[data-reading-position="BIRTH"]')).includes(birthEntry.summary) && birthEntry.themes.every((t: string) => text(rp.querySelector('[data-reading-position="BIRTH"]')).includes(t)));
  check('P5. Name 4 (same body as Birth 4) is shown once, with the shared-description note', !!rp.querySelector('[data-reading-position="NAME"][data-shared-with="BIRTH"]'));
  check('P6. Pythagorean Life Path 2 and Vowel 2 share one card', !!rp.querySelector('[data-reading-group="LIFE_PATH VOWEL"]'));
  check('P7. reflection prompts come from approved challenges (Birth, Destiny, Life Path)', rp.querySelectorAll('section[aria-labelledby="num-reading-reflect"] li').length === 3 && text(rp.querySelector('section[aria-labelledby="num-reading-reflect"]')).includes(birthEntry.challenges[0]));
  check('P8. sources list attributes the approved sources (authors only in Sources)', /Cheiro/.test(text(rp.querySelector('section[aria-labelledby="num-reading-sources"]'))) && !AUTHORS.test(text(rp).replace(text(rp.querySelector('section[aria-labelledby="num-reading-sources"]')), '')));
  check('P9. no banned predictive or scoring language in the approved reading (I1 list)', !/\b(lucky|unlucky|fortunate|misfortune|guarantee[sd]?|predict(s|ion|ed)?|will (be|bring|happen|face|find|achieve)|compatib\w*|score|remed(y|ies)|auspicious|inauspicious|you are (a|an|the)|destined|fate|karma|blessed|cursed|danger(ous)?)\b/i.test(text(rp).replace(/Consonant Number \(Personality\)/g, '')) && !/\d\s*%/.test(text(rp)));
  check('P10. "discrimination" never appears; the revised "discernment" wording is the shipped one', !JSON.stringify([...P.entries.values()]).includes('discrimination') && getInterpretation(P, 'NUM_PYTHAGOREAN_LIFE_PATH_V1', 8)!.themes.includes('Tact, discernment and a sense of fairness'));
  await hp.unmount();
  const hz = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
  await fill(hz.container, '16', '7', '1985', 'Bryn Lynch');
  await submit(hz.container);
  const rz = hz.container.querySelector('[data-testid="num-reading"]')!;
  check('P11. a name with no vowels shows the approved no-vowels notice and stays FULL', rz.getAttribute('data-availability') === 'FULL' && text(rz).includes(getInterpretation(P, 'NUM_PYTHAGOREAN_VOWEL_V1', 0)!.summary));
  await hz.unmount();
  const ha = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW }));
  await fill(ha.container, '16', '7', '1985', 'Aia');
  await submit(ha.container);
  const ra = ha.container.querySelector('[data-testid="num-reading"]')!;
  check('P12. an all-vowel name: Consonant 0 uses the fixed zero-total line and the reading stays FULL', ra.getAttribute('data-availability') === 'FULL' && text(ra).includes(COPY.zeroTotal));
  await ha.unmount();

  // Gate and privacy
  check('G1. gate: PENDING + production -> unavailable; development -> available', isNumerologyAvailable('PENDING', 'production') === false && isNumerologyAvailable('PENDING', 'development') === true);
  const status = JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/numerology/src/review-status.json'), 'utf8'));
  check('G2. shipped numerology review status is APPROVED (53027) and Personal Style is APPROVED (AURA-STYLE-ACTIVATION-01)', status.status === 'APPROVED' && JSON.parse(fs.readFileSync(path.join(__dirname, '../packages/numerology/src/style-review-status.json'), 'utf8')).status === 'APPROVED');
  check('G3. preview catalog cannot be built in production', (() => {
    try {
      createInterpretationCatalog(SYNTHETIC_INTERPRETATIONS, { version: 'x', mode: 'PREVIEW', nodeEnv: 'production' });
      return false;
    } catch {
      return true;
    }
  })());
  check('P1. no network calls during any reading interaction', netCalls.length === 0);
  check('P2. no storage writes (inputs not persisted)', storageWrites.length === 0);

  console.log(`${passed + failed} checks`);
  if (failed) {
    console.log('NUM-03-I2 READING JSDOM: FAILURES');
    process.exit(1);
  }
  console.log('ALL NUM-03-I2 READING CHECKS PASSED');
}

run().catch((e) => {
  console.log('FAIL unexpected error', e);
  process.exit(1);
});
