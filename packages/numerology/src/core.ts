/**
 * AURA-NUM-02 -- common arithmetic and validation.
 *
 * Pure, deterministic and side-effect-free. No network, no clock, no AI.
 */
import { NumerologyInputError } from './errors';
import type { CalculationStep, GregorianDate, Reduction } from './types';

/**
 * Supported calendar years for every date-based method. 1583 is the first
 * full year of the Gregorian calendar; earlier dates would need a
 * Julian/Gregorian conversion policy this ticket does not define.
 */
export const MIN_SUPPORTED_YEAR = 1583;
export const MAX_SUPPORTED_YEAR = 9999;

/** Master-number values that are surfaced (never interpreted) when met during a reduction. */
export const MASTER_NUMBER_VALUES: readonly number[] = [11, 22, 33];

export function assertNonNegativeSafeInteger(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new NumerologyInputError('INVALID_NUMBER', `${label} must be a non-negative safe integer`, { value });
  }
}

/** Decimal digits of a non-negative integer, most significant first. */
export function extractDigits(value: number): number[] {
  assertNonNegativeSafeInteger(value, 'value');
  return String(value).split('').map(Number);
}

/** Digits of a string that must contain only ASCII 0-9. Leading zeros are kept. */
export function extractDigitsFromString(digits: string): number[] {
  if (typeof digits !== 'string' || digits.length === 0) {
    throw new NumerologyInputError('EMPTY_INPUT', 'digit string must not be empty');
  }
  if (!/^[0-9]+$/.test(digits)) {
    throw new NumerologyInputError('UNSUPPORTED_CHARACTER', 'digit string may contain only 0-9', { digits });
  }
  return digits.split('').map(Number);
}

export function sumDigits(value: number): number {
  return extractDigits(value).reduce((a, b) => a + b, 0);
}

/**
 * Full digital-root reduction by repeated digit summation. The compound
 * total is preserved as the first element of the chain; 11/22/33 appear in
 * the chain when met but are reduced like any other number.
 */
export function reduceToDigitalRoot(compoundTotal: number): Reduction {
  assertNonNegativeSafeInteger(compoundTotal, 'compound total');
  compoundTotal = compoundTotal + 0; // normalizes -0 to 0
  const chain = [compoundTotal];
  let current = compoundTotal;
  while (current > 9) {
    current = sumDigits(current);
    chain.push(current);
  }
  return { compoundTotal, reducedValue: current, reductionChain: chain };
}

/** Master-number values met anywhere in a reduction chain (reported, not preserved as the result). */
export function masterNumbersInChain(chain: readonly number[]): number[] {
  return chain.filter((n) => MASTER_NUMBER_VALUES.includes(n));
}

export function reductionSteps(reduction: Reduction, label = 'Reduce'): CalculationStep[] {
  const steps: CalculationStep[] = [];
  const chain = reduction.reductionChain;
  for (let i = 1; i < chain.length; i++) {
    const digits = extractDigits(chain[i - 1]);
    steps.push({ label, expression: `${digits.join(' + ')} = ${chain[i]}`, result: chain[i] });
  }
  return steps;
}

export function sumSteps(label: string, terms: readonly number[], total: number): CalculationStep {
  return { label, expression: `${terms.length ? terms.join(' + ') : '0'} = ${total}`, result: total };
}

export function isGregorianLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return isGregorianLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function assertSupportedYear(year: unknown, label = 'year'): asserts year is number {
  if (typeof year !== 'number' || !Number.isInteger(year)) {
    throw new NumerologyInputError('INVALID_DATE', `${label} must be an integer`, { year });
  }
  if (year < MIN_SUPPORTED_YEAR || year > MAX_SUPPORTED_YEAR) {
    throw new NumerologyInputError(
      'YEAR_OUT_OF_RANGE',
      `${label} must be between ${MIN_SUPPORTED_YEAR} and ${MAX_SUPPORTED_YEAR}`,
      { year },
    );
  }
}

export function assertMonth(month: unknown): asserts month is number {
  if (typeof month !== 'number' || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new NumerologyInputError('INVALID_DATE', 'month must be an integer 1-12', { month });
  }
}

/** Validates a Gregorian calendar date and returns a fresh normalized copy. */
export function validateGregorianDate(date: unknown): GregorianDate {
  if (typeof date !== 'object' || date === null) {
    throw new NumerologyInputError('INVALID_DATE', 'date must be an object { year, month, day }');
  }
  const { year, month, day } = date as Record<string, unknown>;
  assertSupportedYear(year);
  assertMonth(month);
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > daysInMonth(year, month)) {
    throw new NumerologyInputError('INVALID_DATE', `day is not valid for ${year}-${month}`, { year, month, day });
  }
  return { year, month, day };
}

/** Strict ISO `YYYY-MM-DD` parser (no time, no offset). */
export function parseIsoDate(iso: string): GregorianDate {
  const match = typeof iso === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  if (!match) {
    throw new NumerologyInputError('INVALID_DATE', 'date must be formatted YYYY-MM-DD', { iso });
  }
  return validateGregorianDate({ year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) });
}

/** Zero-padded `YYYYMMDD` digit string for a validated date. */
export function dateDigitString(date: GregorianDate): string {
  return `${String(date.year).padStart(4, '0')}${String(date.month).padStart(2, '0')}${String(date.day).padStart(2, '0')}`;
}

export function formatIsoDate(date: GregorianDate): string {
  const s = dateDigitString(date);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}
