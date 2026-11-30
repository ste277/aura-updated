/**
 * AURA-NUM-02 -- Sepharial Kabala, restricted arithmetic foundation.
 *
 * Only the independently reproducible age-year arithmetic is implemented:
 *
 *   age attained    = selected year - birth year
 *   age-year total  = selected year + age attained
 *   first digit sum = sum of the digits of the age-year total (one pass)
 *
 * No further reduction is applied and no Tarot correspondence is assumed.
 * Hebraic name enumeration, phonetic/digraph processing, positional
 * weighting, personal Kabala keys, natal/annual signatures and every
 * interpretation are deferred to NUM-05 (see ../README.md).
 */
import { NumerologyInputError } from './errors';
import { assertSupportedYear, extractDigits } from './core';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { NumerologyResult } from './types';

export interface SepharialAgeYearIntermediate {
  birthYear: number;
  selectedYear: number;
  ageAttained: number;
  combinedTotal: number;
  firstDigitSum: number;
}

export type SepharialAgeYearResult = NumerologyResult<
  { birthYear: number; selectedYear: number },
  string,
  SepharialAgeYearIntermediate
>;

export function calculateSepharialAgeYear(birthYear: number, selectedYear: number): SepharialAgeYearResult {
  assertSupportedYear(birthYear, 'birth year');
  assertSupportedYear(selectedYear, 'selected year');
  if (selectedYear < birthYear) {
    throw new NumerologyInputError('INVALID_AGE_YEAR', 'selected year must not precede the birth year', {
      birthYear,
      selectedYear,
    });
  }
  const ageAttained = selectedYear - birthYear;
  const combinedTotal = selectedYear + ageAttained;
  const digits = extractDigits(combinedTotal);
  const firstDigitSum = digits.reduce((a, b) => a + b, 0);
  return {
    methodId: METHOD_IDS.SEPHARIAL_AGE_YEAR,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'SEPHARIAL',
    input: { birthYear, selectedYear },
    normalizedInput: `birth ${birthYear}; selected ${selectedYear}`,
    intermediate: { birthYear, selectedYear, ageAttained, combinedTotal, firstDigitSum },
    steps: [
      { label: 'Age attained', expression: `${selectedYear} - ${birthYear} = ${ageAttained}`, result: ageAttained },
      { label: 'Age-year total', expression: `${selectedYear} + ${ageAttained} = ${combinedTotal}`, result: combinedTotal },
      { label: 'First digit sum', expression: `${digits.join(' + ')} = ${firstDigitSum}`, result: firstDigitSum },
    ],
    warnings: [],
  };
}
