/**
 * AURA-NUM-05-I1: Sepharial Kabala calculation methods -- regression suite.
 *
 * Source fixtures are from Sepharial, "The Kabala of Numbers" (Rider, 1911);
 * page numbers refer to that edition and to AURA_NUM_05_KABALA_RESEARCH.md
 * section 7. Every expected value is derived by hand in the comments from
 * the p. 30 unit table:
 *   1 A I J Q Y · 2 B C K R · 3 G L S · 4 D M T · 5 E N · 6 U V W X · 7 O Z · 8 F H P
 * Known source discrepancies (Hickman p. 131, Milton 1712 p. 40) are asserted
 * as the RULE's values, never special-cased to match the book.
 */
import {
  NumerologyInputError,
  METHOD_IDS,
  NUMEROLOGY_METHOD_VERSION,
  tarotRange,
  SEPHARIAL_HEBRAIC_UNIT_VALUES,
  calculateSepharialAgeYearTarotRange,
  calculateSepharialHebraicNameSum,
  calculateSepharialHebraicReverseWeighted,
  calculateSepharialAgeYear,
  calculateDigitStringSum,
  METHOD_DESCRIPTIONS,
  buildNumerologyProfile,
} from '../packages/numerology/src';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function throwsCode(fn: () => unknown, code: string): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof NumerologyInputError && e.code === code;
  }
}
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
console.log('\n== Letter table (p. 30) ==');
const TABLE_EXPECTED = 'A1 B2 C2 D4 E5 F8 G3 H8 I1 J1 K2 L3 M4 N5 O7 P8 Q1 R2 S3 T4 U6 V6 W6 X6 Y1 Z7';
check('26 letters, written out independently', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}${SEPHARIAL_HEBRAIC_UNIT_VALUES[l]}`).join(' ') === TABLE_EXPECTED);
check('no letter has value 9', !Object.values(SEPHARIAL_HEBRAIC_UNIT_VALUES).includes(9));

// ---------------------------------------------------------------------------
console.log('\n== Tarot-range reduction (D1, reconstructed) ==');
check('n <= 22 is kept (1, 9, 22)', [1, 9, 22].every((n) => tarotRange(n).reducedValue === n && tarotRange(n).reductionChain.length === 1));
// 23 is above 22, so the digit sum applies: 2+3 = 5. ("23 = 1" in the source refers to a digit sum of 23, e.g. 1868 -> 23 -> 1.)
check('raw 23 -> digit sum 5 (boundary)', eq(tarotRange(23).reductionChain, [23, 5]) && !tarotRange(23).subtractionApplied);
check('38 -> 11 (spec example)', eq(tarotRange(38).reductionChain, [38, 11]));
check('1868 -> 23 -> 1 (subtract applied)', eq(tarotRange(1868).reductionChain, [1868, 23, 1]) && tarotRange(1868).subtractionApplied);
check('1888 -> 25 -> 3 (source maximum 25)', eq(tarotRange(1888).reductionChain, [1888, 25, 3]));
// Extrapolation beyond 25: 99999 -> 45 -> 23 -> 1 (subtract twice). No source example; documented as extrapolated.
check('extrapolation: 99999 -> 45 -> 23 -> 1', eq(tarotRange(99999).reductionChain, [99999, 45, 23, 1]));
check('0, negative, fractional rejected', throwsCode(() => tarotRange(0), 'INVALID_NUMBER') && throwsCode(() => tarotRange(-5), 'INVALID_NUMBER') && throwsCode(() => tarotRange(2.5), 'INVALID_NUMBER'));
{
  let ok = true;
  for (let n = 1; n <= 200000; n += 7) {
    const r = tarotRange(n);
    // Independent oracle: n <= 22 -> n; else digit sum, then repeated -22.
    let s = n <= 22 ? n : String(n).split('').reduce((a, c) => a + Number(c), 0);
    while (s > 22) s -= 22;
    if (r.reducedValue !== s || r.reducedValue < 1 || r.reducedValue > 22) ok = false;
  }
  check('property: result always 1-22 and matches oracle (28,572 values)', ok);
}

// ---------------------------------------------------------------------------
console.log('\n== 7.1 Age-year with Tarot range ==');
const AGE_FIXTURES: [string, number, number, number, number, number][] = [
  // id, birth, selected, age, total, tarot-range
  ['A1 p.40', 1769, 1801, 32, 1833, 15], // 1+8+3+3
  ['A2 p.40', 1769, 1804, 35, 1839, 21],
  ['A3 p.40', 1769, 1809, 40, 1849, 22],
  ['A4 p.40/130', 1769, 1815, 46, 1861, 16],
  ['A5 Rhodes p.130-131', 1853, 1902, 49, 1951, 16],
  ['A6 Carnot p.131', 1837, 1894, 57, 1951, 16],
  ['A7 Shelley p.131', 1792, 1822, 30, 1852, 16],
];
for (const [id, b, s, age, total, tr] of AGE_FIXTURES) {
  const r = calculateSepharialAgeYearTarotRange(b, s);
  check(`${id}: ${b} -> ${s}: age ${age}, ${total} -> ${tr}`, r.intermediate.ageAttained === age && r.intermediate.combinedTotal === total && r.reducedValue === tr && r.intermediate.tarotRangeValue === tr);
}
// A8-A24 (p. 133): born 1864, selected 1864..1880; total = 2Y - 1864.
const SERIES: [number, number][] = [
  [1864, 19], [1865, 21], [1866, 1], [1867, 16], [1868, 18], [1869, 20], [1870, 22], [1871, 2], [1872, 17],
  [1873, 19], [1874, 21], [1875, 1], [1876, 3], [1877, 18], [1878, 20], [1879, 22], [1880, 2],
];
{
  const got = SERIES.map(([y]) => calculateSepharialAgeYearTarotRange(1864, y).reducedValue);
  check('A8-A24: 1864 series (17 rows, 5 use subtract-22)', eq(got, SERIES.map(([, v]) => v)));
  const subtractRows = SERIES.filter(([y]) => calculateSepharialAgeYearTarotRange(1864, y).intermediate.subtractionApplied).map(([y]) => y);
  check('A8-A24: subtract-22 rows are 1866, 1871, 1875, 1876, 1880 (totals 1868, 1878, 1886, 1888, 1896)', eq(subtractRows, [1866, 1871, 1875, 1876, 1880]));
}
// X1 Hickman (p. 131): rule gives Y-B = 29 -> 1932 -> 15; the source adds 30 and prints 16. Expected discrepancy.
check('X1 Hickman: rule value 15 (source prints 16; not special-cased)', calculateSepharialAgeYearTarotRange(1874, 1903).reducedValue === 15);
check('age 0 allowed: 1864 -> 1864 -> 19', calculateSepharialAgeYearTarotRange(1864, 1864).reducedValue === 19);
check('selected before birth rejected', throwsCode(() => calculateSepharialAgeYearTarotRange(1900, 1899), 'INVALID_AGE_YEAR'));
check('years outside 1583-9999 rejected', throwsCode(() => calculateSepharialAgeYearTarotRange(1582, 1600), 'YEAR_OUT_OF_RANGE') && throwsCode(() => calculateSepharialAgeYearTarotRange(1600, 10000), 'YEAR_OUT_OF_RANGE'));
check('non-integer year rejected', throwsCode(() => calculateSepharialAgeYearTarotRange(1769.5, 1801), 'INVALID_DATE'));
// Maximum total: 1583 -> 9999: 2*9999 - 1583 = 18415 -> 1+8+4+1+5 = 19.
check('maximum range 1583 -> 9999: 18415 -> 19', calculateSepharialAgeYearTarotRange(1583, 9999).reducedValue === 19);
{
  const r = calculateSepharialAgeYearTarotRange(1769, 1801);
  check('method id / version / tradition / source pages', r.methodId === METHOD_IDS.SEPHARIAL_AGE_YEAR_TAROT_RANGE && r.methodVersion === NUMEROLOGY_METHOD_VERSION && r.tradition === 'SEPHARIAL' && r.intermediate.source.pages === '40, 130-133');
  check('trace: age, total, digit sum', eq(r.steps.map((s) => s.expression), ['1801 - 1769 = 32', '1801 + 32 = 1833', '1 + 8 + 3 + 3 = 15']));
  check('reconstructed-rule warning present', r.warnings.some((w) => w.code === 'SEPHARIAL_RECONSTRUCTED_RULE'));
  const s = calculateSepharialAgeYearTarotRange(1864, 1866);
  check('trace shows "23 - 22 = 1"', s.steps.some((st) => st.expression === '23 - 22 = 1'));
}
{
  // Existing NUM-02 method unchanged and still separate.
  const old = calculateSepharialAgeYear(1769, 1801);
  check('NUM-02 age-year unchanged: 1833 -> first digit sum 15, own method id, no reducedValue', old.methodId === 'NUM_SEPHARIAL_AGE_YEAR_ARITHMETIC_V1' && old.intermediate.firstDigitSum === 15 && !('reducedValue' in old));
  const old2 = calculateSepharialAgeYear(1864, 1866);
  check('NUM-02 age-year keeps 23 for 1868 (no Tarot reduction there)', old2.intermediate.firstDigitSum === 23);
}
// X2 Milton (p. 40): key 38 + 1674 = 1712 -> 11; the source prints 13. Not specified as a method here; record the arithmetic only.
check('X2 Milton 1712: digit sum 11 (source prints 13; not special-cased)', calculateDigitStringSum('1712').compoundTotal === 11 && tarotRange(1712).reducedValue === 11);
{
  const rnd = mulberry32(1911);
  let ok = true;
  for (let i = 0; i < 2000; i++) {
    const b = 1583 + Math.floor(rnd() * 8000);
    const s = b + Math.floor(rnd() * (9999 - b + 1));
    const r = calculateSepharialAgeYearTarotRange(b, s);
    const total = 2 * s - b;
    let v = total <= 22 ? total : String(total).split('').reduce((a, c) => a + Number(c), 0);
    while (v > 22) v -= 22;
    if (r.intermediate.combinedTotal !== total || r.reducedValue !== v || r.intermediate.firstDigitSum !== calculateSepharialAgeYear(b, s).intermediate.firstDigitSum) ok = false;
  }
  check('property: 2000 random pairs match oracle and agree with NUM-02 digit sum', ok);
}

// ---------------------------------------------------------------------------
console.log('\n== 7.2 Hebraic plain name sum ==');
const SUM_FIXTURES: [string, string, number, number][] = [
  ['H1 p.67', 'MAINE', 16, 16], // 4+1+1+5+5
  ['H2 p.67', 'SERPENT', 32, 5], // 3+5+2+8+5+5+4; source "=32=5"
  ['H3 p.67', 'VIPER', 22, 22], // 6+1+8+5+2
  ['H4 p.67', 'COBRA', 14, 14], // 2+7+2+2+1
  ['H5 p.67', 'BIRKENHEAD', 35, 8], // 2+1+2+2+5+5+8+5+1+4; source "=35=8"
  ['H6 p.67', 'ROYAL GEORGE', 39, 12], // 14 + 25
  ['H7 p.63', 'FRANCIS BACON', 39, 12], // 22 + 17
];
for (const [id, name, total, tr] of SUM_FIXTURES) {
  const r = calculateSepharialHebraicNameSum(name);
  check(`${id}: ${name} = ${total} -> ${tr}`, r.intermediate.letterTotal === total && r.compoundTotal === total && r.reducedValue === tr);
}
{
  const r = calculateSepharialHebraicNameSum('Francis Bacon');
  check('H7 components FRANCIS 22 + BACON 17 (case-insensitive)', eq(r.intermediate.components.map((c) => [c.text, c.total]), [['FRANCIS', 22], ['BACON', 17]]));
  check('digital root recorded separately (39 -> 3)', r.intermediate.digitalRoot === 3);
  check('method id / source pages', r.methodId === METHOD_IDS.SEPHARIAL_HEBRAIC_NAME_SUM && r.intermediate.source.pages === '30, 63, 67');
  check('trace steps', eq(r.steps.map((s) => s.expression), ['8 + 2 + 1 + 5 + 2 + 1 + 3 = 22', '2 + 1 + 2 + 7 + 5 = 17', '22 + 17 = 39', '3 + 9 = 12']));
  // Differs from Chaldean (C=3, H=5 there): method separation.
  check('not the Chaldean table (C=2, H=8, X=6 here)', SEPHARIAL_HEBRAIC_UNIT_VALUES.C === 2 && SEPHARIAL_HEBRAIC_UNIT_VALUES.H === 8 && SEPHARIAL_HEBRAIC_UNIT_VALUES.X === 6);
}
{
  const r = calculateSepharialHebraicNameSum('Thomas Philpot Ritz');
  check('D3: TH, PH, TZ counted letter by letter with a digraph warning listing each', r.warnings.some((w) => w.code === 'SEPHARIAL_DIGRAPH_NOT_MERGED') && eq(r.intermediate.digraphsNotMerged, ['TH in THOMAS', 'PH in PHILPOT', 'TZ in RITZ']));
  // THOMAS: 4+8+7+4+1+3 = 27 (T and H separate, not merged)
  check('D3: THOMAS = 27 (T4 + H8 separately)', r.intermediate.components[0].total === 27);
  check('no digraph warning when none present', !calculateSepharialHebraicNameSum('Maine').warnings.some((w) => w.code === 'SEPHARIAL_DIGRAPH_NOT_MERGED'));
  check('a digraph across a hyphen is still found within the component (SMIT-HAM)', calculateSepharialHebraicNameSum('Smit-Ham').intermediate.digraphsNotMerged.length === 1);
  check('no digraph across components (SMIT HAM)', calculateSepharialHebraicNameSum('Smit Ham').intermediate.digraphsNotMerged.length === 0);
}
check('normalization: whitespace and case', calculateSepharialHebraicNameSum('  francis   BACON ').normalizedInput === 'FRANCIS BACON');
check('unsupported script rejected', throwsCode(() => calculateSepharialHebraicNameSum('יוחנן'), 'UNSUPPORTED_CHARACTER'));
check('accented letter rejected', throwsCode(() => calculateSepharialHebraicNameSum('José'), 'UNSUPPORTED_CHARACTER'));
check('empty / non-string rejected', throwsCode(() => calculateSepharialHebraicNameSum(''), 'EMPTY_INPUT') && throwsCode(() => calculateSepharialHebraicNameSum(5 as never), 'INVALID_TYPE'));
check('over-long rejected', throwsCode(() => calculateSepharialHebraicNameSum('A'.repeat(201)), 'INPUT_TOO_LONG'));
// Maximum: 200 x F (8) = 1600 -> 1+6+0+0 = 7.
check('200 letters accepted: 200 x F = 1600 -> 7', calculateSepharialHebraicNameSum('F'.repeat(200)).reducedValue === 7);

// ---------------------------------------------------------------------------
console.log('\n== 7.3 Reverse positional weighting (names only) ==');
// W1 JOHN: J1x4 + O7x3 + H8x2 + N5x1 = 4 + 21 + 16 + 5 = 46 -> 4+6 = 10
// W2 MILTON: M4x6 + I1x5 + L3x4 + T4x3 + O7x2 + N5x1 = 24+5+12+12+14+5 = 72 -> 9
// W3 FRANCIS: 8x7+2x6+1x5+5x4+2x3+1x2+3x1 = 56+12+5+20+6+2+3 = 104 -> 5
// W4 BACON: 2x5+1x4+2x3+7x2+5x1 = 10+4+6+14+5 = 39 -> 12
{
  const fb = calculateSepharialHebraicReverseWeighted('FRANCIS BACON');
  check('W3 FRANCIS 104 -> 5', fb.intermediate.components[0].weightedTotal === 104 && fb.intermediate.components[0].componentValue === 5);
  check('W4 BACON 39 -> 12', fb.intermediate.components[1].weightedTotal === 39 && fb.intermediate.components[1].componentValue === 12);
  check('W5 FRANCIS BACON signature 5 + 12 = 17', fb.intermediate.signatureTotal === 17 && fb.reducedValue === 17);
  const jm = calculateSepharialHebraicReverseWeighted('John Milton');
  check('W1 JOHN 46 -> 10', jm.intermediate.components[0].weightedTotal === 46 && jm.intermediate.components[0].componentValue === 10);
  check('W2 MILTON 72 -> 9', jm.intermediate.components[1].weightedTotal === 72 && jm.intermediate.components[1].componentValue === 9);
  check('W6 JOHN MILTON signature 10 + 9 = 19 (derived; name digits 4+6+7+2 = 19, p. 39)', jm.reducedValue === 19);
  check('weights run from the end (JOHN: 4,3,2,1)', eq(jm.intermediate.components[0].letters.map((l) => l.weight), [4, 3, 2, 1]));
  check('trace: products, reductions, signature', jm.steps[0].expression === '1×4 + 7×3 + 8×2 + 5×1 = 46' && jm.steps.some((s) => s.expression === '4 + 6 = 10') && jm.steps.some((s) => s.expression === '10 + 9 = 19'));
  check('method id / source pages', jm.methodId === METHOD_IDS.SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED && jm.intermediate.source.pages === '30, 38-39, 62-64');
}
{
  // D4b: hyphenated component is one word; hyphens/apostrophes take no position.
  // MARY-ANN letters MARYANN (7): M4x7 + A1x6 + R2x5 + Y1x4 + A1x3 + N5x2 + N5x1 = 28+6+10+4+3+10+5 = 66 -> 12
  const h = calculateSepharialHebraicReverseWeighted('Mary-Ann');
  check('D4b: MARY-ANN is one component of 7 letters, 66 -> 12', h.intermediate.components.length === 1 && h.intermediate.components[0].letters.length === 7 && h.intermediate.components[0].weightedTotal === 66 && h.reducedValue === 12);
  // O'NEIL letters ONEIL (5): O7x5 + N5x4 + E5x3 + I1x2 + L3x1 = 35+20+15+2+3 = 75 -> 12
  check("D4b: O'NEIL apostrophe takes no position, 75 -> 12", calculateSepharialHebraicReverseWeighted("O'Neil").intermediate.components[0].weightedTotal === 75);
  check('names only: no Sun/astronomy inputs in the result', !/sun|degree|zodiac|planet/i.test(JSON.stringify(calculateSepharialHebraicReverseWeighted('John Milton'))));
}
{
  // Max: 200 x F, weights 200..1: 8 x (200x201/2) = 160800 -> 1+6+0+8+0+0 = 15.
  check('200-letter component: 160800 -> 15', calculateSepharialHebraicReverseWeighted('F'.repeat(200)).reducedValue === 15);
}

// ---------------------------------------------------------------------------
console.log('\n== Exclusions, separation, determinism ==');
const all = [
  calculateSepharialAgeYearTarotRange(1769, 1801),
  calculateSepharialHebraicNameSum('Francis Bacon'),
  calculateSepharialHebraicReverseWeighted('John Milton'),
];
const TAROT_TITLES = /\b(fool|magician|priestess|empress|emperor|hierophant|lovers|chariot|strength|hermit|wheel|justice|hanged|death|temperance|devil|tower|star|moon|sun|judgement|world|fortune|misfortune|ruin|fatal|lucky|unlucky)\b/i;
check('no Tarot titles, planets or fatalistic wording in any result (D2, D7)', all.every((r) => !TAROT_TITLES.test(JSON.stringify(r))));
check('all reduced values 1-22', all.every((r) => r.reducedValue >= 1 && r.reducedValue <= 22));
check('three distinct new method ids, none equal to an existing one', new Set(Object.values(METHOD_IDS)).size === Object.values(METHOD_IDS).length && ['NUM_SEPHARIAL_AGE_YEAR_TAROT_RANGE_V1', 'NUM_SEPHARIAL_HEBRAIC_NAME_SUM_V1', 'NUM_SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED_V1'].every((id) => (Object.values(METHOD_IDS) as string[]).includes(id)));
check('deterministic and JSON round-trip', all.every((r, i) => JSON.stringify(r) === JSON.stringify([calculateSepharialAgeYearTarotRange(1769, 1801), calculateSepharialHebraicNameSum('Francis Bacon'), calculateSepharialHebraicReverseWeighted('John Milton')][i]) && JSON.stringify(JSON.parse(JSON.stringify(r))) === JSON.stringify(r)));
{
  const rnd = mulberry32(30);
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let ok = true;
  for (let i = 0; i < 1000; i++) {
    const name = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alpha[Math.floor(rnd() * 26)]).join('')).join(' ');
    const sum = calculateSepharialHebraicNameSum(name);
    const oracle = name.replace(/ /g, '').split('').reduce((a, l) => a + Number(TABLE_EXPECTED.split(' ').find((p) => p[0] === l)!.slice(1)), 0);
    const w = calculateSepharialHebraicReverseWeighted(name);
    const wOracle = name.split(' ').map((part) => {
      const t = part.split('').reduce((a, l, idx) => a + Number(TABLE_EXPECTED.split(' ').find((p) => p[0] === l)!.slice(1)) * (part.length - idx), 0);
      let v = t <= 22 ? t : String(t).split('').reduce((a, c) => a + Number(c), 0);
      while (v > 22) v -= 22;
      return v;
    });
    let sig = wOracle.reduce((a, b) => a + b, 0);
    sig = sig <= 22 ? sig : String(sig).split('').reduce((a, c) => a + Number(c), 0);
    while (sig > 22) sig -= 22;
    if (sum.intermediate.letterTotal !== oracle || !eq(w.intermediate.components.map((c) => c.componentValue), wOracle) || w.reducedValue !== sig) ok = false;
  }
  check('property: 1000 random names match independent table/weighting oracles', ok);
}

// ---------------------------------------------------------------------------
console.log('\n== Compatibility with merged NUM-03-I1 ==');
check('every new method id has a neutral description (exhaustive typing)', ['SEPHARIAL_AGE_YEAR_TAROT_RANGE', 'SEPHARIAL_HEBRAIC_NAME_SUM', 'SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED'].every((k) => typeof METHOD_DESCRIPTIONS[(METHOD_IDS as Record<string, string>)[k] as keyof typeof METHOD_DESCRIPTIONS] === 'string'));
check('descriptions carry no titles, meanings or fatalistic wording', !TAROT_TITLES.test([METHOD_IDS.SEPHARIAL_AGE_YEAR_TAROT_RANGE, METHOD_IDS.SEPHARIAL_HEBRAIC_NAME_SUM, METHOD_IDS.SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED].map((id) => METHOD_DESCRIPTIONS[id]).join(' ')));
{
  const prof = buildNumerologyProfile({ birthDate: '1988-05-24', names: [{ label: 'BIRTH_NAME', name: 'John Smith' }], today: { year: 2026, month: 9, day: 14 } });
  check('Kabala results are NOT exposed in the Numerology profile', !/SEPHARIAL/.test(JSON.stringify(prof)));
}

console.log(`\n${count} checks`);
if (!allPassed) {
  console.log('NUM-05-I1 Sepharial Kabala: FAILURES');
  process.exit(1);
}
console.log('NUM-05-I1 Sepharial Kabala: ALL PASSED');
