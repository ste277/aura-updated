/**
 * AURA-NUM-02 -- modern personal cycles (calendar-year convention).
 *
 * Personal year  = digital root(birth day + birth month + calendar year)
 * Personal month = digital root(personal year + calendar month)
 * Personal day   = digital root(personal month + calendar day)
 *
 * Arithmetic only; no symbolic meaning is attached to any value.
 */
import { NumerologyInputError } from './errors';
import { MAX_SUPPORTED_YEAR, assertMonth, assertSupportedYear, formatIsoDate, reduceToDigitalRoot, reductionSteps, validateGregorianDate } from './core';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { GregorianDate, ReducedNumerologyResult, ValidationWarning } from './types';

/** Upper bound on years returned by one exploration call. */
export const MAX_PERSONAL_YEAR_RANGE = 200;

export interface PersonalCycleInput {
  birthDate: GregorianDate;
  year: number;
  month?: number;
  day?: number;
}

export type PersonalYearResult = ReducedNumerologyResult<PersonalCycleInput, string, { birthDay: number; birthMonth: number; year: number }>;
export type PersonalMonthResult = ReducedNumerologyResult<PersonalCycleInput, string, { personalYear: PersonalYearResult; month: number }>;
export type PersonalDayResult = ReducedNumerologyResult<PersonalCycleInput, string, { personalMonth: PersonalMonthResult; day: number }>;

function yearWarnings(birth: GregorianDate, year: number): ValidationWarning[] {
  return year < birth.year
    ? [{ code: 'YEAR_BEFORE_BIRTH', message: 'selected year precedes the birth year; arithmetic is still applied' }]
    : [];
}

function dateKey(d: GregorianDate): number {
  return d.year * 10000 + d.month * 100 + d.day;
}

export function calculatePersonalYear(birthDate: GregorianDate, year: number): PersonalYearResult {
  const birth = validateGregorianDate(birthDate);
  assertSupportedYear(year, 'selected year');
  const total = birth.day + birth.month + year;
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.PERSONAL_YEAR,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_PERSONAL_CYCLE',
    input: { birthDate: { ...birth }, year },
    normalizedInput: `birth ${formatIsoDate(birth)}; year ${year}`,
    intermediate: { birthDay: birth.day, birthMonth: birth.month, year },
    ...reduction,
    steps: [
      { label: 'Birth day + birth month + year', expression: `${birth.day} + ${birth.month} + ${year} = ${total}`, result: total },
      ...reductionSteps(reduction),
    ],
    warnings: yearWarnings(birth, year),
  };
}

export function calculatePersonalMonth(birthDate: GregorianDate, year: number, month: number): PersonalMonthResult {
  assertMonth(month);
  const personalYear = calculatePersonalYear(birthDate, year);
  const total = personalYear.reducedValue + month;
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.PERSONAL_MONTH,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_PERSONAL_CYCLE',
    input: { birthDate: { ...personalYear.input.birthDate }, year, month },
    normalizedInput: `${personalYear.normalizedInput}; month ${month}`,
    intermediate: { personalYear, month },
    ...reduction,
    steps: [
      ...personalYear.steps,
      { label: 'Personal year + month', expression: `${personalYear.reducedValue} + ${month} = ${total}`, result: total },
      ...reductionSteps(reduction),
    ],
    warnings: personalYear.warnings,
  };
}

export function calculatePersonalDay(birthDate: GregorianDate, date: GregorianDate): PersonalDayResult {
  const selected = validateGregorianDate(date);
  const birth = validateGregorianDate(birthDate);
  const personalMonth = calculatePersonalMonth(birthDate, selected.year, selected.month);
  const total = personalMonth.reducedValue + selected.day;
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.PERSONAL_DAY,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_PERSONAL_CYCLE',
    input: { birthDate: { ...birth }, year: selected.year, month: selected.month, day: selected.day },
    normalizedInput: `birth ${formatIsoDate(birth)}; date ${formatIsoDate(selected)}`,
    intermediate: { personalMonth, day: selected.day },
    ...reduction,
    steps: [
      ...personalMonth.steps,
      { label: 'Personal month + day', expression: `${personalMonth.reducedValue} + ${selected.day} = ${total}`, result: total },
      ...reductionSteps(reduction),
    ],
    warnings:
      dateKey(selected) < dateKey(birth) && !personalMonth.warnings.length
        ? [{ code: 'DATE_BEFORE_BIRTH', message: 'selected date precedes the birth date; arithmetic is still applied' }]
        : personalMonth.warnings,
  };
}

/** Personal years for every calendar year in [fromYear, toYear] (historical or future). */
export function explorePersonalYears(birthDate: GregorianDate, fromYear: number, toYear: number): PersonalYearResult[] {
  assertSupportedYear(fromYear, 'fromYear');
  assertSupportedYear(toYear, 'toYear');
  if (toYear < fromYear) {
    throw new NumerologyInputError('INVALID_RANGE', 'toYear must not precede fromYear', { fromYear, toYear });
  }
  if (toYear - fromYear + 1 > MAX_PERSONAL_YEAR_RANGE) {
    throw new NumerologyInputError('RANGE_TOO_LARGE', `at most ${MAX_PERSONAL_YEAR_RANGE} years per call`, { fromYear, toYear });
  }
  const results: PersonalYearResult[] = [];
  for (let y = fromYear; y <= toYear; y++) results.push(calculatePersonalYear(birthDate, y));
  return results;
}

/** Nine consecutive personal years starting at `startYear`. */
export function generateNineYearCycle(birthDate: GregorianDate, startYear: number): PersonalYearResult[] {
  assertSupportedYear(startYear, 'startYear');
  if (startYear + 8 > MAX_SUPPORTED_YEAR) {
    throw new NumerologyInputError(
      'YEAR_OUT_OF_RANGE',
      `startYear must be at most ${MAX_SUPPORTED_YEAR - 8} so the nine-year cycle ends by ${MAX_SUPPORTED_YEAR}`,
      { startYear },
    );
  }
  return explorePersonalYears(birthDate, startYear, startYear + 8);
}
