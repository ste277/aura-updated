/**
 * AURA-NUM-03-I1: buildNumerologyProfile (pure) -- regression suite.
 *
 * Expected values are derived by hand in comments (same fixtures as the
 * NUM-02 suite, which verified them independently). The profile must only
 * assemble NUM-02 results, so several checks compare its sections with a
 * direct NUM-02 call -- that is the point: no second calculation path.
 */
import {
  buildNumerologyProfile,
  calendarDateInTimeZone,
  METHOD_DESCRIPTIONS,
  METHOD_IDS,
  NUMEROLOGY_PROFILE_VERSION,
  calculateIndianNameNumber,
  calculatePythagoreanLifePath,
} from '../packages/numerology/src';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const d = (year: number, month: number, day: number) => ({ year, month, day });

// ---------------------------------------------------------------------------
console.log('\n== AC1 fixture: JOHN SMITH, 1988-05-24, today 2026-09-14 ==');
const p = buildNumerologyProfile({ birthDate: '1988-05-24', names: [{ label: 'BIRTH_NAME', name: 'John Smith' }], today: d(2026, 9, 14) });
const ok = <T>(s: { status: string; result?: T }) => (s.status === 'OK' ? (s as { result: T }).result : undefined) as T;
check('profile version', p.profileVersion === NUMEROLOGY_PROFILE_VERSION);
// Psychic: day 24 -> 6. Destiny: 37 -> 10 -> 1.
check('psychic 6', ok<any>(p.indian.psychic).reducedValue === 6);
check('destiny 37 -> 10 -> 1', eq(ok<any>(p.indian.destiny).reductionChain, [37, 10, 1]));
check('life path 1 (Pythagorean group)', eq(ok<any>(p.pythagorean.lifePath).reductionChain, [37, 10, 1]));
const nm = ok<any>(p.names[0].indianName);
// G3: DIRECT default 35 -> 8, COMPONENT 17 -> 8 kept as alternative.
check('Chaldean name direct 35 -> 8 is the selected (G3 default)', eq(nm.selected.reductionChain, [35, 8]) && nm.selected.methodId === METHOD_IDS.INDIAN_NAME_CHALDEAN_DIRECT && nm.nameMethodSource === 'DEFAULT_G3');
check('component 17 -> 8 kept for the trace', eq(nm.alternative.reductionChain, [17, 8]) && nm.alternative.methodId === METHOD_IDS.INDIAN_NAME_CHALDEAN_COMPONENT);
// Pythagorean expression 44 -> 8, vowels 15 -> 6, consonants 29 -> 11 -> 2.
check('Pythagorean expression 44 -> 8', eq(ok<any>(p.names[0].pythagoreanExpression).reductionChain, [44, 8]));
check('Pythagorean vowel 15 -> 6', eq(ok<any>(p.names[0].pythagoreanVowel).reductionChain, [15, 6]));
check('Pythagorean consonant 29 -> 11 -> 2, 11 preserved as reported master number (G4)', eq(ok<any>(p.names[0].pythagoreanConsonant).reductionChain, [29, 11, 2]) && eq(ok<any>(p.names[0].pythagoreanConsonant).intermediate.masterNumbersEncountered, [11]));
// Personal year 2026: 24+5+2026 = 2055 -> 3; month 3+9 = 12 -> 3; day 3+14 = 17 -> 8.
check('personal year 3', ok<any>(p.cycles.personalYear).reducedValue === 3);
check('personal month 3', ok<any>(p.cycles.personalMonth).reducedValue === 3);
check('personal day 8', ok<any>(p.cycles.personalDay).reducedValue === 8);
// Nine-year cycle: PY 2026 = 3 -> cycle starts 2024 (PY 1): 1..9 for 2024..2032.
const nine = ok<any>(p.cycles.nineYearCycle);
check('nine-year cycle starts at most recent personal year 1 (2024)', nine.startYear === 2024 && eq(nine.years.map((y: any) => y.reducedValue), [1, 2, 3, 4, 5, 6, 7, 8, 9]));
// Lo Shu 19880524: present 1,2,4,5,8,9; lines 4-9-2, 9-5-1, 2-5-8.
const lo = ok<any>(p.loShu);
check('Lo Shu present', eq(lo.intermediate.present, [1, 2, 4, 5, 8, 9]));
check('Lo Shu lines', eq(lo.intermediate.completeLines.map((l: any) => l.digits), [[4, 9, 2], [9, 5, 1], [2, 5, 8]]));

// ---------------------------------------------------------------------------
console.log('\n== No second calculation path; traditions separate ==');
check('Indian name section equals a direct NUM-02 call', eq(nm.selected, calculateIndianNameNumber('John Smith', 'CHALDEAN_DIRECT')));
check('life path equals a direct NUM-02 call', eq(ok<any>(p.pythagorean.lifePath), calculatePythagoreanLifePath(d(1988, 5, 24))));
check('Indian group holds only INDIAN results', [p.indian.psychic, p.indian.destiny].every((s) => ok<any>(s).tradition === 'INDIAN') && nm.selected.tradition === 'INDIAN');
check('Pythagorean results carry MODERN_PYTHAGOREAN only', [p.pythagorean.lifePath, p.names[0].pythagoreanExpression, p.names[0].pythagoreanVowel, p.names[0].pythagoreanConsonant].every((s) => ok<any>(s).tradition === 'MODERN_PYTHAGOREAN'));
check('profile is plain JSON (round-trips unchanged)', eq(JSON.parse(JSON.stringify(p)), p));
check('deterministic', eq(buildNumerologyProfile({ birthDate: '1988-05-24', names: [{ label: 'BIRTH_NAME', name: 'John Smith' }], today: d(2026, 9, 14) }), p));
check('every method id has a neutral description', Object.values(METHOD_IDS).every((id) => typeof METHOD_DESCRIPTIONS[id] === 'string' && METHOD_DESCRIPTIONS[id].length > 10));
check('explicit COMPONENT selection is honoured and labelled', (() => {
  const x = buildNumerologyProfile({ names: [{ label: 'EVERYDAY_NAME', name: 'John Smith' }], today: d(2026, 9, 14), nameMethod: 'CHALDEAN_COMPONENT' });
  const r = ok<any>(x.names[0].indianName);
  return r.selected.compoundTotal === 17 && r.alternative.compoundTotal === 35 && r.nameMethodSource === 'EXPLICIT';
})());

// ---------------------------------------------------------------------------
console.log('\n== Independent sections and invalid inputs ==');
const badName = buildNumerologyProfile({ birthDate: '1988-05-24', names: [{ label: 'BIRTH_NAME', name: 'ദിലീപ്' }], today: d(2026, 9, 14) });
check('unsupported script: name INVALID with code + code point', badName.names[0].indianName.status === 'INVALID' && (badName.names[0].indianName as any).error.code === 'UNSUPPORTED_CHARACTER' && (badName.names[0].indianName as any).error.details.codePoint === 0x0d26);
check('invalid name does not hide date numbers', badName.indian.psychic.status === 'OK' && badName.loShu.status === 'OK');
const badDate = buildNumerologyProfile({ birthDate: d(2023, 2, 29), names: [{ label: 'BIRTH_NAME', name: 'Ram' }], today: d(2026, 9, 14) });
check('2023-02-29: birth date INVALID_DATE', badDate.birthDate.status === 'INVALID' && (badDate.birthDate as any).error.code === 'INVALID_DATE');
check('invalid date propagates to every date section, name still OK', badDate.indian.destiny.status === 'INVALID' && badDate.cycles.personalDay.status === 'INVALID' && badDate.loShu.status === 'INVALID' && badDate.names[0].indianName.status === 'OK');
check('year 1582 -> YEAR_OUT_OF_RANGE', (buildNumerologyProfile({ birthDate: d(1582, 6, 1), today: d(2026, 9, 14) }).birthDate as any).error.code === 'YEAR_OUT_OF_RANGE');
check('José -> UNSUPPORTED_CHARACTER (é)', (buildNumerologyProfile({ names: [{ label: 'BIRTH_NAME', name: 'José' }], today: d(2026, 9, 14) }).names[0].indianName as any).error.details.codePoint === 0xe9);
const nothing = buildNumerologyProfile({ today: d(2026, 9, 14) });
check('nothing provided -> NOT_PROVIDED sections, no names', nothing.birthDate.status === 'NOT_PROVIDED' && nothing.indian.psychic.status === 'NOT_PROVIDED' && nothing.names.length === 0);
check('blank name -> NOT_PROVIDED', buildNumerologyProfile({ names: [{ label: 'BIRTH_NAME', name: '  ' }], today: d(2026, 9, 14) }).names[0].indianName.status === 'NOT_PROVIDED');
check('more than two names rejected', (() => {
  try {
    buildNumerologyProfile({ names: [1, 2, 3].map(() => ({ label: 'OTHER_NAME' as const, name: 'A' })), today: d(2026, 9, 14) });
    return false;
  } catch (e: any) {
    return e.code === 'INPUT_TOO_LONG';
  }
})());
// G2 comparison: two names, independent results, same order, no ranking field.
const two = buildNumerologyProfile({ names: [{ label: 'BIRTH_NAME', name: 'Dileep' }, { label: 'EVERYDAY_NAME', name: 'Dileepp' }], today: d(2026, 9, 14) });
check('two names compared: 26 -> 8 and 34 -> 7, order kept', eq(two.names.map((n) => ok<any>(n.indianName).selected.reductionChain), [[26, 8], [34, 7]]) && eq(two.names.map((n) => n.label), ['BIRTH_NAME', 'EVERYDAY_NAME']));
check('no ranking/preferred field anywhere in the profile', !/preferred|recommended|best|rank|score|lucky/i.test(JSON.stringify(two)));
// Nine-year cycle near the range end: PY for 9999 with birth 24 May: 24+5+9999 = 10028 -> 11 -> 2 -> start 9998 -> ends 10006 -> INVALID.
const late = buildNumerologyProfile({ birthDate: '1988-05-24', today: d(9999, 1, 1) });
check('nine-year cycle past 9999 is INVALID (other cycles still OK)', late.cycles.nineYearCycle.status === 'INVALID' && late.cycles.personalYear.status === 'OK');

// ---------------------------------------------------------------------------
console.log('\n== Today in the user time zone ==');
// 2026-09-13T20:00Z is 14 Sep 01:30 in Asia/Kolkata (UTC+5:30) but still 13 Sep in UTC.
const instant = new Date(Date.UTC(2026, 8, 13, 20, 0));
check('Asia/Kolkata -> 2026-09-14', eq(calendarDateInTimeZone(instant, 'Asia/Kolkata'), d(2026, 9, 14)));
check('UTC -> 2026-09-13', eq(calendarDateInTimeZone(instant, 'UTC'), d(2026, 9, 13)));
check('America/Los_Angeles -> 2026-09-13', eq(calendarDateInTimeZone(instant, 'America/Los_Angeles'), d(2026, 9, 13)));
// Personal day differs: 14th -> 3+14 = 17 -> 8; 13th -> 3+13 = 16 -> 7.
const pdK = ok<any>(buildNumerologyProfile({ birthDate: '1988-05-24', today: calendarDateInTimeZone(instant, 'Asia/Kolkata') }).cycles.personalDay).reducedValue;
const pdU = ok<any>(buildNumerologyProfile({ birthDate: '1988-05-24', today: calendarDateInTimeZone(instant, 'UTC') }).cycles.personalDay).reducedValue;
check('personal day follows the time zone (Kolkata 8, UTC 7)', pdK === 8 && pdU === 7);
check('invalid time zone -> typed error', (() => {
  try {
    calendarDateInTimeZone(instant, 'Not/AZone');
    return false;
  } catch (e: any) {
    return e.code === 'INVALID_DATE';
  }
})());

console.log(`\n${count} checks`);
if (!allPassed) {
  console.log('NUM-03-I1 profile: FAILURES');
  process.exit(1);
}
console.log('NUM-03-I1 profile: ALL PASSED');
