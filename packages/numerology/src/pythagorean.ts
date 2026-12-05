/**
 * AURA-NUM-02 -- modern Pythagorean numbers (arithmetic only).
 *
 * V1 convention: full digital-root reduction for every number. 11, 22 and 33
 * are reported in `masterNumbersEncountered` when they appear in a reduction
 * chain but are NOT kept as final values and carry no interpretation.
 *
 * Life path:  digital root of the sum of every Gregorian birth-date digit.
 * Expression: digital root of the sum of every letter value.
 * Vowel:      letters A, E, I, O, U only (Y is always a consonant in V1).
 * Consonant:  every other letter, including Y.
 */
import { dateDigitString, formatIsoDate, masterNumbersInChain, reduceToDigitalRoot, reductionSteps, sumSteps, validateGregorianDate } from './core';
import { enumerateComponents, letterExpression, normalizeName, VOWELS_V1, type LetterValue } from './names';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION, type MethodId } from './provenance';
import type { GregorianDate, ReducedNumerologyResult, ValidationWarning } from './types';

export interface MasterNumberReport {
  masterNumbersEncountered: number[];
}

export type PythagoreanLifePathResult = ReducedNumerologyResult<GregorianDate, string, MasterNumberReport & { digits: number[] }>;

export function calculatePythagoreanLifePath(birthDate: GregorianDate): PythagoreanLifePathResult {
  const date = validateGregorianDate(birthDate);
  const digitString = dateDigitString(date);
  const digits = digitString.split('').map(Number);
  const total = digits.reduce((a, b) => a + b, 0);
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.PYTHAGOREAN_LIFE_PATH,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_PYTHAGOREAN',
    input: { ...date },
    normalizedInput: formatIsoDate(date),
    intermediate: { digits, masterNumbersEncountered: masterNumbersInChain(reduction.reductionChain) },
    ...reduction,
    steps: [sumSteps(`Digits of ${digitString}`, digits, total), ...reductionSteps(reduction)],
    warnings: [],
  };
}

export type PythagoreanLetterSelection = 'ALL' | 'VOWELS' | 'CONSONANTS';

export type PythagoreanNameResult = ReducedNumerologyResult<
  string,
  string,
  MasterNumberReport & { letterSelection: PythagoreanLetterSelection; letterValues: LetterValue[] }
>;

const NAME_METHOD: Record<PythagoreanLetterSelection, MethodId> = {
  ALL: METHOD_IDS.PYTHAGOREAN_EXPRESSION,
  VOWELS: METHOD_IDS.PYTHAGOREAN_VOWEL,
  CONSONANTS: METHOD_IDS.PYTHAGOREAN_CONSONANT,
};

function calculatePythagoreanName(name: string, selection: PythagoreanLetterSelection): PythagoreanNameResult {
  const normalized = normalizeName(name);
  const all = enumerateComponents(normalized, 'PYTHAGOREAN').flatMap((c) => c.letterValues);
  const letterValues = all.filter((v) =>
    selection === 'ALL' ? true : selection === 'VOWELS' ? VOWELS_V1.includes(v.letter) : !VOWELS_V1.includes(v.letter),
  );
  const total = letterValues.reduce((a, b) => a + b.value, 0);
  const reduction = reduceToDigitalRoot(total);
  const warnings: ValidationWarning[] = [...normalized.warnings];
  if (letterValues.length === 0) {
    warnings.push({
      code: selection === 'VOWELS' ? 'NO_VOWELS' : 'NO_CONSONANTS',
      message: 'no letters matched the selection; total is 0 (Y is a consonant in V1)',
    });
  }
  return {
    methodId: NAME_METHOD[selection],
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'MODERN_PYTHAGOREAN',
    input: normalized.original,
    normalizedInput: normalized.normalized,
    intermediate: {
      letterSelection: selection,
      letterValues,
      masterNumbersEncountered: masterNumbersInChain(reduction.reductionChain),
    },
    ...reduction,
    steps: [
      sumSteps(`Letters (${letterExpression(letterValues) || 'none'})`, letterValues.map((v) => v.value), total),
      ...reductionSteps(reduction),
    ],
    warnings,
  };
}

export const calculatePythagoreanExpression = (name: string) => calculatePythagoreanName(name, 'ALL');
export const calculatePythagoreanVowelNumber = (name: string) => calculatePythagoreanName(name, 'VOWELS');
export const calculatePythagoreanConsonantNumber = (name: string) => calculatePythagoreanName(name, 'CONSONANTS');
