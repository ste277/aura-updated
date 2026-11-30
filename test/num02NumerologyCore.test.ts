/**
 * AURA-NUM-02: deterministic numerology core -- regression suite for
 * packages/numerology/src.
 *
 * Every expected value below is derived by hand in the comments with plain
 * arithmetic and the letter tables in packages/numerology/README.md --
 * never by calling the production code to generate it. The repository has
 * no property-testing library, so the "Properties" section uses a seeded
 * PRNG (mulberry32) with fixed seeds: deterministic, reproducible, and
 * independent oracles (modular arithmetic, JavaScript's own Date).
 */
import {
  NumerologyInputError,
  METHOD_IDS,
  NUMEROLOGY_METHOD_VERSION,
  reduceToDigitalRoot,
  validateGregorianDate,
  parseIsoDate,
  normalizeName,
  CHALDEAN_ALPHABET,
  PYTHAGOREAN_ALPHABET,
  calculateChaldeanName,
  calculateIndianPsychicNumber,
  calculateIndianDestinyNumber,
  calculateIndianNameNumber,
  INDIAN_PLANETARY_ASSOCIATIONS,
  calculatePythagoreanLifePath,
  calculatePythagoreanExpression,
  calculatePythagoreanVowelNumber,
  calculatePythagoreanConsonantNumber,
  calculatePersonalYear,
  calculatePersonalMonth,
  calculatePersonalDay,
  generateNineYearCycle,
  explorePersonalYears,
  calculateLoShuGrid,
  calculateDigitStringSum,
  calculateAlphanumericValue,
  calculateSepharialAgeYear,
} from '../packages/numerology/src';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  if (!condition) {
    console.log(`FAIL ${label}`);
    allPassed = false;
  } else {
    console.log(`OK   ${label}`);
  }
}
function eq(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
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
const d = (year: number, month: number, day: number) => ({ year, month, day });

// ---------------------------------------------------------------------------
console.log('\n== Baseline fixtures (section 5) ==');

// Psychic 24: 2+4 = 6.
const psy24 = calculateIndianPsychicNumber(d(1988, 5, 24));
check('Psychic 24 -> 6', psy24.compoundTotal === 24 && psy24.reducedValue === 6 && eq(psy24.reductionChain, [24, 6]));
// Psychic 29: 2+9 = 11, 1+1 = 2.
const psy29 = calculateIndianPsychicNumber(d(1990, 3, 29));
check('Psychic 29 -> 11 -> 2', eq(psy29.reductionChain, [29, 11, 2]) && psy29.reducedValue === 2);

// Destiny 1988-05-24: 1+9+8+8+0+5+2+4 = 37; 3+7 = 10; 1+0 = 1.
const destiny = calculateIndianDestinyNumber(d(1988, 5, 24));
check('Destiny 1988-05-24 -> 37 -> 10 -> 1', eq(destiny.reductionChain, [37, 10, 1]));
check('Destiny planetary association 1 = Sun (metadata only)', destiny.intermediate.planetaryAssociation === 'Sun');

// Chaldean RAM: R2 A1 M4 = 7.
const chRam = calculateChaldeanName('RAM', 'DIRECT');
check('Chaldean RAM -> 7', eq(chRam.reductionChain, [7]));
// Pythagorean RAM: R9 A1 M4 = 14; 1+4 = 5.
const pyRam = calculatePythagoreanExpression('RAM');
check('Pythagorean RAM -> 14 -> 5', eq(pyRam.reductionChain, [14, 5]));
// Chaldean DILEEP: D4 I1 L3 E5 E5 P8 = 26; 2+6 = 8.
check('Chaldean DILEEP -> 26 -> 8', eq(calculateChaldeanName('DILEEP', 'DIRECT').reductionChain, [26, 8]));
// Chaldean DILEEPP: 26 + P8 = 34; 3+4 = 7.
check('Chaldean DILEEPP -> 34 -> 7', eq(calculateChaldeanName('DILEEPP', 'DIRECT').reductionChain, [34, 7]));
// JOHN: J1 O7 H5 N5 = 18. SMITH: S3 M4 I1 T4 H5 = 17.
// Direct: 18 + 17 = 35; 3+5 = 8.
const jsDirect = calculateChaldeanName('JOHN SMITH', 'DIRECT');
check('Chaldean JOHN SMITH direct -> 35 -> 8', eq(jsDirect.reductionChain, [35, 8]));
check('JOHN SMITH direct method id', jsDirect.methodId === METHOD_IDS.CHALDEAN_DIRECT);
// Component: 18 -> 9, 17 -> 8; 9 + 8 = 17; 1+7 = 8.
const jsComp = calculateChaldeanName('JOHN SMITH', 'COMPONENT');
check('Chaldean JOHN SMITH component -> 17 -> 8', eq(jsComp.reductionChain, [17, 8]));
check(
  'JOHN SMITH component traces',
  eq(jsComp.intermediate.components.map((c) => [c.component, c.total, c.reduction.reducedValue]), [
    ['JOHN', 18, 9],
    ['SMITH', 17, 8],
  ]) && jsComp.intermediate.letterTotal === 35,
);
check('JOHN SMITH component method id', jsComp.methodId === METHOD_IDS.CHALDEAN_COMPONENT);

// Personal year, born 24 May, year 2026: 24 + 5 + 2026 = 2055; 2+0+5+5 = 12; 1+2 = 3.
const py = calculatePersonalYear(d(1988, 5, 24), 2026);
check('Personal year 24 May / 2026 -> 3', py.compoundTotal === 2055 && eq(py.reductionChain, [2055, 12, 3]));
// Personal month: 3 + 9 = 12; 1+2 = 3.
const pm = calculatePersonalMonth(d(1988, 5, 24), 2026, 9);
check('Personal month September, PY 3 -> 3', pm.compoundTotal === 12 && pm.reducedValue === 3);
// Personal day: 3 + 14 = 17; 1+7 = 8.
const pd = calculatePersonalDay(d(1988, 5, 24), d(2026, 9, 14));
check('Personal day 14th, PM 3 -> 8', pd.compoundTotal === 17 && pd.reducedValue === 8);

// Kabala age-year (birth 1769):
//  1801: age 32, 1801+32 = 1833, 1+8+3+3 = 15
//  1804: age 35, 1839, 1+8+3+9 = 21
//  1809: age 40, 1849, 1+8+4+9 = 22
//  1815: age 46, 1861, 1+8+6+1 = 16
for (const [sel, age, total, sum] of [
  [1801, 32, 1833, 15],
  [1804, 35, 1839, 21],
  [1809, 40, 1849, 22],
  [1815, 46, 1861, 16],
]) {
  const r = calculateSepharialAgeYear(1769, sel);
  check(
    `Kabala age-year 1769/${sel} -> ${total} -> ${sum}`,
    eq(r.intermediate, { birthYear: 1769, selectedYear: sel, ageAttained: age, combinedTotal: total, firstDigitSum: sum }),
  );
}

// ---------------------------------------------------------------------------
console.log('\n== Alphabets: all 26 letters ==');
// Chaldean, written out from the ticket table letter by letter.
const CHALDEAN_EXPECTED = 'A1 B2 C3 D4 E5 F8 G3 H5 I1 J1 K2 L3 M4 N5 O7 P8 Q1 R2 S3 T4 U6 V6 W6 X5 Y1 Z7';
const PYTHAGOREAN_EXPECTED = 'A1 B2 C3 D4 E5 F6 G7 H8 I9 J1 K2 L3 M4 N5 O6 P7 Q8 R9 S1 T2 U3 V4 W5 X6 Y7 Z8';
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
check('Chaldean table has exactly 26 letters', Object.keys(CHALDEAN_ALPHABET).length === 26);
check('Pythagorean table has exactly 26 letters', Object.keys(PYTHAGOREAN_ALPHABET).length === 26);
check('Chaldean values A-Z', letters.map((l) => `${l}${CHALDEAN_ALPHABET[l]}`).join(' ') === CHALDEAN_EXPECTED);
check('Pythagorean values A-Z', letters.map((l) => `${l}${PYTHAGOREAN_ALPHABET[l]}`).join(' ') === PYTHAGOREAN_EXPECTED);
check('Chaldean assigns no letter to 9', !Object.values(CHALDEAN_ALPHABET).includes(9));
for (const l of letters) {
  const ch = calculateChaldeanName(l, 'DIRECT');
  const pyth = calculatePythagoreanExpression(l.toLowerCase());
  check(`letter ${l}: single-letter totals`, ch.compoundTotal === CHALDEAN_ALPHABET[l] && pyth.compoundTotal === PYTHAGOREAN_ALPHABET[l]);
}

// ---------------------------------------------------------------------------
console.log('\n== Name normalization ==');
check('case-insensitive (Chaldean)', eq(calculateChaldeanName('john smith', 'DIRECT').reductionChain, jsDirect.reductionChain));
check('mixed case normalizes to upper', calculateChaldeanName('JoHn SmItH', 'DIRECT').normalizedInput === 'JOHN SMITH');
const spaced = calculateChaldeanName('  John   Smith ', 'COMPONENT');
check('whitespace trimmed and collapsed', spaced.normalizedInput === 'JOHN SMITH' && spaced.input === '  John   Smith ');
check(
  'whitespace warnings recorded',
  spaced.warnings.some((w) => w.code === 'WHITESPACE_TRIMMED') && spaced.warnings.some((w) => w.code === 'WHITESPACE_COLLAPSED'),
);
// MARY-JANE: M4 A1 R2 Y1 J1 A1 N5 E5 = 20. O'BRIEN: O7 B2 R2 I1 E5 N5 = 22.
// Direct: 42 -> 6. Component: 20->2, 22->4, 2+4 = 6.
const hyph = calculateChaldeanName("Mary-Jane O'Brien", 'COMPONENT');
check('hyphen joins one component; 2 components', hyph.intermediate.components.length === 2);
check('hyphen/apostrophe component totals', eq(hyph.intermediate.components.map((c) => c.total), [20, 22]));
check('hyphen/apostrophe component result 6 -> 6', eq(hyph.reductionChain, [6]));
check("normalized keeps punctuation: MARY-JANE O'BRIEN", hyph.normalizedInput === "MARY-JANE O'BRIEN");
check('hyphen/apostrophe warnings', ['HYPHEN_SKIPPED', 'APOSTROPHE_SKIPPED'].every((c) => hyph.warnings.some((w) => w.code === c)));
check('direct Mary-Jane O\'Brien -> 42 -> 6', eq(calculateChaldeanName("Mary-Jane O'Brien", 'DIRECT').reductionChain, [42, 6]));
const typo = normalizeName('O’Brien');
check('U+2019 apostrophe accepted and normalized', typo.normalized === "O'BRIEN" && typo.warnings.some((w) => w.code === 'TYPOGRAPHIC_APOSTROPHE_NORMALIZED'));
check('three components preserved', normalizeName('Anna Maria Lopez').components.length === 3);

check('empty name rejected', throwsCode(() => normalizeName(''), 'EMPTY_INPUT'));
check('whitespace-only name rejected', throwsCode(() => normalizeName('   '), 'EMPTY_INPUT'));
check('non-string name rejected', throwsCode(() => normalizeName(42 as unknown as string), 'INVALID_TYPE'));
check('over-long name rejected', throwsCode(() => normalizeName('A'.repeat(201)), 'INPUT_TOO_LONG'));
for (const bad of ['José', 'Dilīp', 'Ünal', 'ദിലീപ്', 'तमिल', 'தமிழ்', 'R2D2', 'Smith.', 'A\tB', 'Jo\u{1F600}', 'Ａnna', 'Ann,Lee']) {
  check(`unsupported characters rejected: ${JSON.stringify(bad)}`, throwsCode(() => normalizeName(bad), 'UNSUPPORTED_CHARACTER'));
}
for (const bad of ['-Ann', 'Ann-', 'Mary--Jane', "'", '- -']) {
  check(`malformed structure rejected: ${JSON.stringify(bad)}`, throwsCode(() => normalizeName(bad), 'INVALID_NAME_STRUCTURE'));
}
check('aggregation must be explicit', throwsCode(() => calculateChaldeanName('RAM', 'BOTH' as never), 'INVALID_METHOD'));

// ---------------------------------------------------------------------------
console.log('\n== Indian profile ==');
// Indian name number: Chaldean JOHN SMITH -> 8 -> Saturn under either explicit method.
const inDirect = calculateIndianNameNumber('John Smith', 'CHALDEAN_DIRECT');
const inComp = calculateIndianNameNumber('John Smith', 'CHALDEAN_COMPONENT');
check('Indian name direct 35 -> 8 (Saturn)', eq(inDirect.reductionChain, [35, 8]) && inDirect.intermediate.planetaryAssociation === 'Saturn');
check('Indian name component 17 -> 8', eq(inComp.reductionChain, [17, 8]) && inComp.intermediate.chaldeanMethodId === METHOD_IDS.CHALDEAN_COMPONENT);
check('Indian name ids distinguish the aggregation', inDirect.methodId === METHOD_IDS.INDIAN_NAME_CHALDEAN_DIRECT && inComp.methodId === METHOD_IDS.INDIAN_NAME_CHALDEAN_COMPONENT && inDirect.tradition === 'INDIAN');
check('Indian name method must be explicit', throwsCode(() => calculateIndianNameNumber('Ram', undefined as never), 'INVALID_METHOD'));
check(
  'planetary table 1-9',
  eq(INDIAN_PLANETARY_ASSOCIATIONS, { 1: 'Sun', 2: 'Moon', 3: 'Jupiter', 4: 'Rahu', 5: 'Mercury', 6: 'Venus', 7: 'Ketu', 8: 'Saturn', 9: 'Mars' }),
);
check('Chaldean results carry no planetary metadata', !JSON.stringify(jsDirect).includes('planetary'));
check('psychic 29 -> Moon', psy29.intermediate.planetaryAssociation === 'Moon');
// Psychic 9 -> 9 (Mars); day 1 -> 1.
check('psychic 9 -> Mars', calculateIndianPsychicNumber(d(2001, 1, 9)).intermediate.planetaryAssociation === 'Mars');

// ---------------------------------------------------------------------------
console.log('\n== Modern Pythagorean ==');
// Life path 1988-05-24 = 37 -> 10 -> 1 (same arithmetic as destiny, separate method id).
const lp = calculatePythagoreanLifePath(d(1988, 5, 24));
check('life path 1988-05-24 -> 1', eq(lp.reductionChain, [37, 10, 1]) && lp.methodId === METHOD_IDS.PYTHAGOREAN_LIFE_PATH);
// 1990-03-29: 1+9+9+0+0+3+2+9 = 33 -> 6. 33 reported, not kept.
const lp33 = calculatePythagoreanLifePath(d(1990, 3, 29));
check('life path 33 -> 6, 33 reported', eq(lp33.reductionChain, [33, 6]) && eq(lp33.intermediate.masterNumbersEncountered, [33]));
// 2000-01-08: 2+0+0+0+0+1+0+8 = 11 -> 2.
const lp11 = calculatePythagoreanLifePath(d(2000, 1, 8));
check('life path 11 -> 2, 11 reported', lp11.reducedValue === 2 && eq(lp11.intermediate.masterNumbersEncountered, [11]));
// JOHN = J1 O6 H8 N5 = 20; SMITH = S1 M4 I9 T2 H8 = 24; 44 -> 8.
check('expression JOHN SMITH 44 -> 8', eq(calculatePythagoreanExpression('John Smith').reductionChain, [44, 8]));
// Vowels O6 + I9 = 15 -> 6.
check('vowel JOHN SMITH 15 -> 6', eq(calculatePythagoreanVowelNumber('John Smith').reductionChain, [15, 6]));
// Consonants J1 H8 N5 S1 M4 T2 H8 = 29 -> 11 -> 2.
const cons = calculatePythagoreanConsonantNumber('John Smith');
check('consonant JOHN SMITH 29 -> 11 -> 2', eq(cons.reductionChain, [29, 11, 2]) && eq(cons.intermediate.masterNumbersEncountered, [11]));
// YVES: vowels E5 only (Y is a consonant): 5. Consonants Y7 V4 S1 = 12 -> 3.
check('Y treated as consonant (vowel YVES = 5)', calculatePythagoreanVowelNumber('Yves').compoundTotal === 5);
check('Y treated as consonant (consonant YVES = 12 -> 3)', eq(calculatePythagoreanConsonantNumber('Yves').reductionChain, [12, 3]));
const lynn = calculatePythagoreanVowelNumber('Lynn');
check('no-vowel name: total 0 with NO_VOWELS warning', lynn.compoundTotal === 0 && lynn.reducedValue === 0 && lynn.warnings.some((w) => w.code === 'NO_VOWELS'));
check('vowel + consonant totals = expression total', ['Alexandra Fernandes', 'Ravi Kumar', 'Lynn'].every((n) =>
  calculatePythagoreanVowelNumber(n).compoundTotal + calculatePythagoreanConsonantNumber(n).compoundTotal === calculatePythagoreanExpression(n).compoundTotal));

// ---------------------------------------------------------------------------
console.log('\n== Dates ==');
check('leap day 2024-02-29 valid', eq(validateGregorianDate(d(2024, 2, 29)), d(2024, 2, 29)));
check('leap day 2000-02-29 valid (400 rule)', eq(validateGregorianDate(d(2000, 2, 29)), d(2000, 2, 29)));
check('2023-02-29 invalid', throwsCode(() => validateGregorianDate(d(2023, 2, 29)), 'INVALID_DATE'));
check('1900-02-29 invalid (100 rule)', throwsCode(() => validateGregorianDate(d(1900, 2, 29)), 'INVALID_DATE'));
check('2026-04-31 invalid', throwsCode(() => validateGregorianDate(d(2026, 4, 31)), 'INVALID_DATE'));
check('month 13 invalid', throwsCode(() => validateGregorianDate(d(2026, 13, 1)), 'INVALID_DATE'));
check('day 0 invalid', throwsCode(() => validateGregorianDate(d(2026, 1, 0)), 'INVALID_DATE'));
check('fractional day invalid', throwsCode(() => validateGregorianDate(d(2026, 1, 1.5)), 'INVALID_DATE'));
check('year 1582 out of range', throwsCode(() => validateGregorianDate(d(1582, 12, 31)), 'YEAR_OUT_OF_RANGE'));
check('year 10000 out of range', throwsCode(() => validateGregorianDate(d(10000, 1, 1)), 'YEAR_OUT_OF_RANGE'));
check('null date rejected', throwsCode(() => validateGregorianDate(null), 'INVALID_DATE'));
check('ISO parse 1988-05-24', eq(parseIsoDate('1988-05-24'), d(1988, 5, 24)));
check('ISO parse rejects 1988-5-24', throwsCode(() => parseIsoDate('1988-5-24'), 'INVALID_DATE'));
check('ISO parse rejects time suffix', throwsCode(() => parseIsoDate('1988-05-24T00:00Z'), 'INVALID_DATE'));
check('destiny rejects invalid date', throwsCode(() => calculateIndianDestinyNumber(d(2023, 2, 29)), 'INVALID_DATE'));

// ---------------------------------------------------------------------------
console.log('\n== Personal cycles ==');
const birth = d(1988, 5, 24);
const cycle = generateNineYearCycle(birth, 2026);
check('nine-year cycle has 9 entries 2026-2034', cycle.length === 9 && cycle[0].intermediate.year === 2026 && cycle[8].intermediate.year === 2034);
check('nine-year cycle values are 1-9 once each', eq([...cycle.map((c) => c.reducedValue)].sort(), [1, 2, 3, 4, 5, 6, 7, 8, 9]));
// 2026 -> 3, so 2027 -> 4 ... 2032 -> 9, 2033 -> 1, 2034 -> 2.
check('nine-year cycle sequence', eq(cycle.map((c) => c.reducedValue), [3, 4, 5, 6, 7, 8, 9, 1, 2]));
const history = explorePersonalYears(birth, 1900, 2099);
check('historical/future exploration 1900-2099 (200 years)', history.length === 200);
check('year continuity across 200 years', history.every((r, i) => i === 0 || r.reducedValue === (history[i - 1].reducedValue % 9) + 1));
check('exploration range limit', throwsCode(() => explorePersonalYears(birth, 1900, 2100), 'RANGE_TOO_LARGE'));
check('exploration reversed range rejected', throwsCode(() => explorePersonalYears(birth, 2030, 2020), 'INVALID_RANGE'));
check('personal year rejects year 1500', throwsCode(() => calculatePersonalYear(birth, 1500), 'YEAR_OUT_OF_RANGE'));
check('personal month rejects month 0', throwsCode(() => calculatePersonalMonth(birth, 2026, 0), 'INVALID_DATE'));
check('personal day rejects 2026-02-30', throwsCode(() => calculatePersonalDay(birth, d(2026, 2, 30)), 'INVALID_DATE'));
check('personal year rejects invalid birth date', throwsCode(() => calculatePersonalYear(d(1987, 2, 29), 2026), 'INVALID_DATE'));
const months = Array.from({ length: 12 }, (_, i) => calculatePersonalMonth(birth, 2026, i + 1).reducedValue);
check('month continuity within a year', months.every((v, i) => i === 0 || v === (months[i - 1] % 9) + 1));
const days = Array.from({ length: 30 }, (_, i) => calculatePersonalDay(birth, d(2026, 9, i + 1)).reducedValue);
check('day continuity within September', days.every((v, i) => i === 0 || v === (days[i - 1] % 9) + 1));
check('year before birth warns but computes', calculatePersonalYear(birth, 1980).warnings.some((w) => w.code === 'YEAR_BEFORE_BIRTH'));
check('personal day trace includes full chain', pd.steps.length >= 5 && pd.intermediate.personalMonth.intermediate.personalYear.reducedValue === 3);
// Leap-day birth: 29 + 2 + 2027 = 2058 -> 15 -> 6.
check('leap-day birth in non-leap year 29+2+2027 = 2058 -> 6', eq(calculatePersonalYear(d(2000, 2, 29), 2027).reductionChain, [2058, 15, 6]));

// ---------------------------------------------------------------------------
console.log('\n== Lo Shu birth-date grid ==');
// 1988-05-24 -> 19880524: 1x1, 9x1, 8x2, 0 (excluded), 5x1, 2x1, 4x1.
const lo = calculateLoShuGrid(d(1988, 5, 24));
check('Lo Shu digit source', lo.intermediate.digitSource === '19880524' && lo.intermediate.zerosExcluded === 1);
check('Lo Shu counts', eq(lo.intermediate.counts, { 1: 1, 2: 1, 3: 0, 4: 1, 5: 1, 6: 0, 7: 0, 8: 2, 9: 1 }));
check('Lo Shu present / absent', eq(lo.intermediate.present, [1, 2, 4, 5, 8, 9]) && eq(lo.intermediate.absent, [3, 6, 7]));
check('Lo Shu repeated', eq(lo.intermediate.repeated, [{ digit: 8, count: 2 }]));
// Complete lines: row 4-9-2, column 9-5-1, diagonal 2-5-8.
check(
  'Lo Shu complete lines',
  eq(lo.intermediate.completeLines, [
    { type: 'ROW', digits: [4, 9, 2] },
    { type: 'COLUMN', digits: [9, 5, 1] },
    { type: 'DIAGONAL', digits: [2, 5, 8] },
  ]),
);
check('Lo Shu fixed layout', eq(lo.intermediate.grid.map((r) => r.map((c) => c.digit)), [[4, 9, 2], [3, 5, 7], [8, 1, 6]]));
// 2000-02-02 -> 20000202: 2 at positions 1, 6, 8 (x3), five zeros; everything else absent.
const lo2 = calculateLoShuGrid(d(2000, 2, 2));
check('Lo Shu heavy repetition and zeros', eq(lo2.intermediate.repeated, [{ digit: 2, count: 3 }]) && lo2.intermediate.zerosExcluded === 5 && lo2.intermediate.absent.length === 8);
check('Lo Shu adds no derived numbers', !('psychic' in lo.intermediate) && lo.intermediate.present.length + lo.intermediate.absent.length === 9);
check('Lo Shu result has no reduced value', !('reducedValue' in lo));

// ---------------------------------------------------------------------------
console.log('\n== Practical calculations ==');
const z = calculateDigitStringSum('007');
check('leading zeros preserved', z.normalizedInput === '007' && eq(z.intermediate.digits, [0, 0, 7]) && z.compoundTotal === 7);
check('all zeros -> 0', calculateDigitStringSum('0000').reducedValue === 0);
// 9+8+4+7+0+1+2+3+4+5 = 43 -> 7.
const mobile = calculateDigitStringSum('98470 12345');
check('mobile with separator 43 -> 7', eq(mobile.reductionChain, [43, 7]) && mobile.input === '98470 12345' && mobile.normalizedInput === '9847012345');
const big = calculateDigitStringSum('9'.repeat(10000));
check('large digit string 10000 x 9 = 90000 -> 9', big.compoundTotal === 90000 && big.reducedValue === 9);
check('digit string too long', throwsCode(() => calculateDigitStringSum('1'.repeat(10001)), 'INPUT_TOO_LONG'));
check('digit string rejects letters', throwsCode(() => calculateDigitStringSum('12a'), 'UNSUPPORTED_CHARACTER'));
check('digit string rejects +', throwsCode(() => calculateDigitStringSum('+91 98470'), 'UNSUPPORTED_CHARACTER'));
check('digit string rejects Devanagari digits', throwsCode(() => calculateDigitStringSum('१२'), 'UNSUPPORTED_CHARACTER'));
check('digit string rejects empty', throwsCode(() => calculateDigitStringSum(''), 'EMPTY_INPUT'));
check('digit string rejects separators only', throwsCode(() => calculateDigitStringSum(' - '), 'EMPTY_INPUT'));
// KL07AZ Chaldean: K2 L3 0 7 A1 Z7 = 20 -> 2. Pythagorean: K2 L3 0 7 A1 Z8 = 21 -> 3.
const regC = calculateAlphanumericValue('kl-07-az', 'CHALDEAN');
const regP = calculateAlphanumericValue('KL 07 AZ', 'PYTHAGOREAN');
check('alphanumeric Chaldean KL07AZ 20 -> 2', eq(regC.reductionChain, [20, 2]) && regC.normalizedInput === 'KL07AZ' && regC.methodId === METHOD_IDS.PRACTICAL_ALPHANUMERIC_CHALDEAN);
check('alphanumeric Pythagorean KL07AZ 21 -> 3', eq(regP.reductionChain, [21, 3]) && regP.methodId === METHOD_IDS.PRACTICAL_ALPHANUMERIC_PYTHAGOREAN);
check('alphanumeric keeps leading zero', calculateAlphanumericValue('0A', 'CHALDEAN').normalizedInput === '0A');
check('alphanumeric alphabet must be explicit', throwsCode(() => calculateAlphanumericValue('AB', 'LATIN' as never), 'INVALID_METHOD'));
check('alphanumeric rejects accents', throwsCode(() => calculateAlphanumericValue('Café 9', 'CHALDEAN'), 'UNSUPPORTED_CHARACTER'));
check('practical results carry no rankings', !/lucky|favou?rable|rank/i.test(JSON.stringify([mobile, regC])));

// ---------------------------------------------------------------------------
console.log('\n== Sepharial age-year arithmetic ==');
check('selected year before birth rejected', throwsCode(() => calculateSepharialAgeYear(1769, 1768), 'INVALID_AGE_YEAR'));
check('birth year out of range rejected', throwsCode(() => calculateSepharialAgeYear(1500, 1600), 'YEAR_OUT_OF_RANGE'));
check('non-integer year rejected', throwsCode(() => calculateSepharialAgeYear(1769.5, 1801), 'INVALID_DATE'));
check('string year rejected', throwsCode(() => calculateSepharialAgeYear('1769' as never, 1801), 'INVALID_DATE'));
// Age 0: 1769 + 0 = 1769; 1+7+6+9 = 23 (single digit-sum pass, not reduced further).
const age0 = calculateSepharialAgeYear(1769, 1769);
check('age 0 -> 1769 -> 23 (no further reduction)', age0.intermediate.combinedTotal === 1769 && age0.intermediate.firstDigitSum === 23);
check('Sepharial result has no reduced value / Tarot field', !('reducedValue' in age0) && !/tarot/i.test(JSON.stringify(age0)));
// Known historical discrepancy: 1712 is reportedly associated with 13 in
// Sepharial's Milton example; its digit sum is 1+7+1+2 = 11. No special case.
check('Milton discrepancy: digit sum of 1712 is 11 (not 13)', calculateDigitStringSum('1712').compoundTotal === 11);

// ---------------------------------------------------------------------------
console.log('\n== Trace / provenance shape ==');
const samples = [psy24, destiny, jsDirect, jsComp, inDirect, lp, cons, py, pm, pd, lo, mobile, regC, age0];
check('every result has a method id, version and steps', samples.every((r) => typeof r.methodId === 'string' && r.methodVersion === NUMEROLOGY_METHOD_VERSION && r.steps.length > 0 && Array.isArray(r.warnings)));
check('method ids are unique across the registry', new Set(Object.values(METHOD_IDS)).size === Object.values(METHOD_IDS).length);
check('traditions are distinct per family', eq([...new Set(samples.map((r) => r.tradition))].sort(), ['CHALDEAN', 'INDIAN', 'MODERN_LO_SHU_BIRTH_GRID', 'MODERN_PERSONAL_CYCLE', 'MODERN_PYTHAGOREAN', 'PRACTICAL', 'SEPHARIAL']));
check('original input preserved alongside normalized', jsDirect.input === 'JOHN SMITH' && calculateChaldeanName('john smith', 'DIRECT').input === 'john smith');
const inputDate = d(1988, 5, 24);
const frozen = JSON.stringify(inputDate);
calculatePersonalDay(inputDate, d(2026, 9, 14));
calculateLoShuGrid(inputDate);
check('inputs are not mutated', JSON.stringify(inputDate) === frozen);

// ---------------------------------------------------------------------------
console.log('\n== Properties (seeded) ==');
{
  const rnd = mulberry32(20261130);
  let ok = true;
  for (let i = 0; i < 5000; i++) {
    const n = Math.floor(rnd() * 1e12);
    const r = reduceToDigitalRoot(n);
    const oracle = n === 0 ? 0 : 1 + ((n - 1) % 9);
    if (r.reducedValue !== oracle || r.reductionChain[0] !== n || r.reductionChain[r.reductionChain.length - 1] > 9) ok = false;
  }
  check('digital root matches 1 + (n-1) mod 9 for 5000 random n', ok);
  check('digital root rejects negative / non-integer', throwsCode(() => reduceToDigitalRoot(-1), 'INVALID_NUMBER') && throwsCode(() => reduceToDigitalRoot(1.5), 'INVALID_NUMBER'));
}
{
  const rnd = mulberry32(42);
  const alpha = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let ok = true;
  let caseOk = true;
  let detOk = true;
  for (let i = 0; i < 1000; i++) {
    const parts = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () =>
      Array.from({ length: 1 + Math.floor(rnd() * 10) }, () => alpha[Math.floor(rnd() * alpha.length)]).join(''),
    );
    const name = parts.join(' ');
    const direct = calculateChaldeanName(name, 'DIRECT');
    const comp = calculateChaldeanName(name, 'COMPONENT');
    // Oracle: plain table lookup, independent of the enumeration code path.
    const expected = name.toUpperCase().replace(/ /g, '').split('').reduce((a, l) => a + Number(CHALDEAN_EXPECTED.split(' ').find((p) => p[0] === l)!.slice(1)), 0);
    if (direct.compoundTotal !== expected || comp.intermediate.letterTotal !== expected) ok = false;
    // Digital roots are additive mod 9, so both conventions always reach the same final root;
    // they differ in the compound total they preserve.
    if (direct.reducedValue !== comp.reducedValue) ok = false;
    if (!eq(calculateChaldeanName(name.toLowerCase(), 'DIRECT').reductionChain, calculateChaldeanName(name.toUpperCase(), 'DIRECT').reductionChain)) caseOk = false;
    if (JSON.stringify(direct) !== JSON.stringify(calculateChaldeanName(name, 'DIRECT'))) detOk = false;
  }
  check('Chaldean direct total = table oracle; both conventions share final root (1000 names)', ok);
  check('case invariance (1000 names)', caseOk);
  check('deterministic repeatability (1000 names)', detOk);
}
{
  const rnd = mulberry32(7);
  let validityOk = true;
  let gridOk = true;
  let lifeOk = true;
  for (let i = 0; i < 3000; i++) {
    const y = 1583 + Math.floor(rnd() * (9999 - 1583 + 1));
    const m = 1 + Math.floor(rnd() * 12);
    const dd = 1 + Math.floor(rnd() * 31);
    // Oracle: JavaScript's own proleptic-Gregorian Date.
    const jsValid = new Date(Date.UTC(y, m - 1, dd)).getUTCDate() === dd;
    let ours = true;
    try {
      validateGregorianDate(d(y, m, dd));
    } catch {
      ours = false;
    }
    if (ours !== jsValid) validityOk = false;
    if (!ours) continue;
    const g = calculateLoShuGrid(d(y, m, dd));
    const total = Object.values(g.intermediate.counts).reduce((a, b) => a + b, 0);
    if (total + g.intermediate.zerosExcluded !== 8) gridOk = false;
    const digitSum = `${y}${String(m).padStart(2, '0')}${String(dd).padStart(2, '0')}`.split('').reduce((a, c) => a + Number(c), 0);
    if (calculatePythagoreanLifePath(d(y, m, dd)).compoundTotal !== digitSum) lifeOk = false;
  }
  check('date validity agrees with JavaScript Date for 3000 random dates', validityOk);
  check('Lo Shu counts + zeros = 8 digits (random dates)', gridOk);
  check('life path compound = digit sum (random dates)', lifeOk);
}
{
  const rnd = mulberry32(1911);
  let ok = true;
  for (let i = 0; i < 2000; i++) {
    const b = 1583 + Math.floor(rnd() * 8000);
    const s = b + Math.floor(rnd() * (9999 - b + 1));
    const r = calculateSepharialAgeYear(b, s).intermediate;
    const digitSum = String(2 * s - b).split('').reduce((a, c) => a + Number(c), 0);
    if (r.combinedTotal !== 2 * s - b || r.ageAttained !== s - b || r.firstDigitSum !== digitSum) ok = false;
  }
  check('Sepharial combined = 2*selected - birth; digit sum (2000 random pairs)', ok);
}
{
  const rnd = mulberry32(99);
  let ok = true;
  for (let i = 0; i < 500; i++) {
    const s = Array.from({ length: 1 + Math.floor(rnd() * 40) }, () => String(Math.floor(rnd() * 10))).join('');
    const r = calculateDigitStringSum(s);
    if (r.normalizedInput !== s || r.intermediate.digitCount !== s.length) ok = false;
  }
  check('digit strings preserved verbatim incl. leading zeros (500 random)', ok);
}

// ---------------------------------------------------------------------------
console.log('\n== R1: independent-review fixes and coverage gaps ==');
// Edge whitespace: only ASCII space/tab/CR/LF are trimmed; other code points are rejected, not dropped.
check('ASCII edge whitespace trimmed', normalizeName('\tRAM \r\n').normalized === 'RAM');
for (const bad of ['﻿RAM', 'RAM　', ' RAM', ' RAM', 'RAM\u0085', '\uD800RAM', 'RA\uDC00M']) {
  check(`edge/odd code point rejected: ${JSON.stringify(bad)}`, throwsCode(() => normalizeName(bad), 'UNSUPPORTED_CHARACTER'));
}
check('practical rejects edge U+3000', throwsCode(() => calculateAlphanumericValue('　AB', 'CHALDEAN'), 'UNSUPPORTED_CHARACTER'));
check('practical rejects edge BOM', throwsCode(() => calculateDigitStringSum('﻿123'), 'UNSUPPORTED_CHARACTER'));
check('practical non-string -> INVALID_TYPE', throwsCode(() => calculateDigitStringSum(null as never), 'INVALID_TYPE'));
// Raw length limit cannot be bypassed with padding.
check('padded name over raw limit rejected', throwsCode(() => normalizeName(' '.repeat(1000) + 'RAM'), 'INPUT_TOO_LONG'));
check('padded digit string over raw limit rejected', throwsCode(() => calculateDigitStringSum(' '.repeat(10000) + '1'), 'INPUT_TOO_LONG'));
check('name of exactly 200 letters accepted', normalizeName('A'.repeat(200)).components[0].letters.length === 200);
// Apostrophe structure.
for (const bad of ["A''B", "A'-B", "A-'B", "A-'-B", "'-A", "A’'B"]) {
  check(`apostrophe structure rejected: ${JSON.stringify(bad)}`, throwsCode(() => normalizeName(bad), 'INVALID_NAME_STRUCTURE'));
}
// 'T: T4 -> 4; HOOFT: H5 O7 O7 F8 T4 = 31. JONES': J1 O7 N5 E5 S3 = 21.
check("single leading apostrophe allowed ('t Hooft direct 35 -> 8)", eq(calculateChaldeanName("'t Hooft", 'DIRECT').reductionChain, [35, 8]));
check("single trailing apostrophe allowed (Jones' = 21 -> 3)", eq(calculateChaldeanName("Jones'", 'DIRECT').reductionChain, [21, 3]));
// COMPONENT on a one-word name: DILEEP 26 -> 8; the compound kept is the reduced component (8), letters total in intermediate.
const oneWord = calculateChaldeanName('DILEEP', 'COMPONENT');
check('COMPONENT one-word: compound 8, letterTotal 26', eq(oneWord.reductionChain, [8]) && oneWord.intermediate.letterTotal === 26 && oneWord.intermediate.components[0].reduction.compoundTotal === 26);
// NO_CONSONANTS: AEIOU consonant total 0.
const noCons = calculatePythagoreanConsonantNumber('Aeiou');
check('NO_CONSONANTS warning', noCons.compoundTotal === 0 && noCons.warnings.some((w) => w.code === 'NO_CONSONANTS'));
// Calendar boundaries.
check('1583-01-01 accepted', eq(validateGregorianDate(d(1583, 1, 1)), d(1583, 1, 1)));
check('9999-12-31 accepted', eq(validateGregorianDate(d(9999, 12, 31)), d(9999, 12, 31)));
// 1583-01-01 digits 1+5+8+3+0+1+0+1 = 19 -> 10 -> 1; 9999-12-31: 9*4+1+2+3+1 = 43 -> 7.
check('destiny 1583-01-01 -> 19 -> 10 -> 1', eq(calculateIndianDestinyNumber(d(1583, 1, 1)).reductionChain, [19, 10, 1]));
check('destiny 9999-12-31 -> 43 -> 7', eq(calculateIndianDestinyNumber(d(9999, 12, 31)).reductionChain, [43, 7]));
check('nine-year cycle at 9991 ends 9999', generateNineYearCycle(birth, 9991)[8].intermediate.year === 9999);
check('nine-year cycle at 9992 rejected naming startYear', (() => {
  try { generateNineYearCycle(birth, 9992); return false; } catch (e) { return e instanceof NumerologyInputError && e.code === 'YEAR_OUT_OF_RANGE' && /startYear/.test(e.message); }
})());
// Personal month for months 10-12, PY 3 (2026): 3+10 = 13 -> 4; 3+11 = 14 -> 5; 3+12 = 15 -> 6.
check('personal months 10-12', eq([10, 11, 12].map((m) => calculatePersonalMonth(birth, 2026, m).reductionChain), [[13, 4], [14, 5], [15, 6]]));
// Date before birth within the birth year.
check('DATE_BEFORE_BIRTH within same year', calculatePersonalDay(d(2026, 12, 1), d(2026, 1, 1)).warnings.some((w) => w.code === 'DATE_BEFORE_BIRTH'));
check('no before-birth warning on/after birth date', calculatePersonalDay(d(2026, 12, 1), d(2026, 12, 1)).warnings.length === 0);
// -0 normalized.
check('-0 normalized to 0', Object.is(reduceToDigitalRoot(-0).compoundTotal, 0) && Object.is(reduceToDigitalRoot(-0).reducedValue, 0));
// Results do not alias caller-owned date objects.
{
  const b = d(1988, 5, 24);
  const r1 = calculateIndianPsychicNumber(b);
  const r2 = calculatePersonalDay(b, d(2026, 9, 14));
  const r3 = calculateLoShuGrid(b);
  b.day = 1;
  check('result input does not alias caller object', r1.input.day === 24 && r2.input.birthDate.day === 24 && r3.input.day === 24);
}

// Trace accuracy: every "a + b ... = c" / "a - b = c" step re-evaluates to its result, and the last step equals reducedValue.
function evalStep(expr: string): number | null {
  const m = /^([0-9 +\-]+) = (\d+)$/.exec(expr);
  if (!m) return null;
  const tokens = m[1].trim().split(' ');
  let acc = Number(tokens[0]);
  for (let i = 1; i < tokens.length; i += 2) acc = tokens[i] === '+' ? acc + Number(tokens[i + 1]) : acc - Number(tokens[i + 1]);
  return acc === Number(m[2]) ? acc : NaN;
}
function stepsConsistent(r: { steps: { expression: string; result: number | string }[]; reducedValue?: number }): boolean {
  for (const s of r.steps) {
    const v = evalStep(s.expression);
    if (v === null) continue;
    if (Number.isNaN(v) || v !== s.result) return false;
  }
  const last = r.steps[r.steps.length - 1];
  // A single-digit birth day has only the non-arithmetic 'day = n' step; the final-step check still applies.
  return r.reducedValue === undefined || last.result === r.reducedValue;
}
{
  const rnd = mulberry32(31337);
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let ok = true;
  for (let i = 0; i < 500; i++) {
    const name = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => Array.from({ length: 1 + Math.floor(rnd() * 9) }, () => alpha[Math.floor(rnd() * 26)]).join('')).join(' ');
    const y = 1583 + Math.floor(rnd() * 8400);
    const bd = d(y, 1 + Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 28));
    const sel = d(Math.min(9999, y + Math.floor(rnd() * 100)), 1 + Math.floor(rnd() * 12), 1 + Math.floor(rnd() * 28));
    const all = [
      calculateChaldeanName(name, 'DIRECT'), calculateChaldeanName(name, 'COMPONENT'),
      calculateIndianNameNumber(name, 'CHALDEAN_COMPONENT'), calculatePythagoreanExpression(name),
      calculateIndianPsychicNumber(bd), calculateIndianDestinyNumber(bd), calculatePythagoreanLifePath(bd),
      calculatePersonalYear(bd, sel.year), calculatePersonalMonth(bd, sel.year, sel.month), calculatePersonalDay(bd, sel),
      calculateSepharialAgeYear(bd.year, sel.year), calculateDigitStringSum(String(Math.floor(rnd() * 1e9))),
    ];
    if (!all.every((r) => stepsConsistent(r as never))) ok = false;
    const v = calculatePythagoreanVowelNumber(name);
    if (v.compoundTotal > 0 && !stepsConsistent(v)) ok = false;
    // Lo Shu complete lines vs an independent oracle on the YYYYMMDD string.
    const src = `${bd.year}${String(bd.month).padStart(2, '0')}${String(bd.day).padStart(2, '0')}`;
    const has = (n: number) => src.includes(String(n));
    const oracle = [[4, 9, 2], [3, 5, 7], [8, 1, 6], [4, 3, 8], [9, 5, 1], [2, 7, 6], [4, 5, 6], [2, 5, 8]].filter((l) => l.every(has));
    if (!eq(calculateLoShuGrid(bd).intermediate.completeLines.map((l) => l.digits), oracle)) ok = false;
  }
  check('trace steps re-evaluate exactly; Lo Shu lines match oracle (500 random cases x 13 methods)', ok);
}
// Sepharial trace: last step is the first digit sum.
check('Sepharial trace ends at first digit sum', calculateSepharialAgeYear(1769, 1801).steps[2].result === 15 && calculateSepharialAgeYear(1769, 1801).steps[2].expression === '1 + 8 + 3 + 3 = 15');

console.log(`\n${count} checks`);
if (!allPassed) {
  console.log('NUM-02 numerology core: FAILURES');
  process.exit(1);
}
console.log('NUM-02 numerology core: ALL PASSED');
