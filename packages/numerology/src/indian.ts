/**
 * AURA-NUM-02 -- Indian numerical profile (arithmetic only).
 *
 * Psychic number: digital root of the birth day.
 * Destiny number: digital root of the sum of every Gregorian birth-date digit.
 * Name number:    Chaldean letter values with an explicitly selected
 *                 aggregation (DIRECT or COMPONENT) -- see chaldean.ts.
 *
 * Planetary associations are metadata only. They belong to this Indian
 * profile and are not attached to Chaldean, Cheiro or Sepharial results.
 * No personality descriptions, remedies or predictions.
 */
import { NumerologyInputError } from './errors';
import { dateDigitString, formatIsoDate, reduceToDigitalRoot, reductionSteps, sumSteps, validateGregorianDate } from './core';
import { calculateChaldeanName, type ChaldeanAggregation, type ChaldeanNameIntermediate } from './chaldean';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { GregorianDate, ReducedNumerologyResult } from './types';

export type IndianPlanet = 'Sun' | 'Moon' | 'Jupiter' | 'Rahu' | 'Mercury' | 'Venus' | 'Ketu' | 'Saturn' | 'Mars';

export const INDIAN_PLANETARY_ASSOCIATIONS: Readonly<Record<number, IndianPlanet>> = Object.freeze({
  1: 'Sun',
  2: 'Moon',
  3: 'Jupiter',
  4: 'Rahu',
  5: 'Mercury',
  6: 'Venus',
  7: 'Ketu',
  8: 'Saturn',
  9: 'Mars',
});

export function indianPlanetFor(value: number): IndianPlanet {
  const planet = INDIAN_PLANETARY_ASSOCIATIONS[value];
  if (!planet) throw new NumerologyInputError('INVALID_NUMBER', 'planetary association exists only for 1-9', { value });
  return planet;
}

export interface IndianAssociation {
  planetaryAssociation: IndianPlanet;
}

export type IndianPsychicResult = ReducedNumerologyResult<GregorianDate, string, IndianAssociation & { birthDay: number }>;
export type IndianDestinyResult = ReducedNumerologyResult<GregorianDate, string, IndianAssociation & { digits: number[] }>;

export function calculateIndianPsychicNumber(birthDate: GregorianDate): IndianPsychicResult {
  const date = validateGregorianDate(birthDate);
  const reduction = reduceToDigitalRoot(date.day);
  return {
    methodId: METHOD_IDS.INDIAN_PSYCHIC,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'INDIAN',
    input: { ...date },
    normalizedInput: formatIsoDate(date),
    intermediate: { birthDay: date.day, planetaryAssociation: indianPlanetFor(reduction.reducedValue) },
    ...reduction,
    steps: [{ label: 'Birth day', expression: `day = ${date.day}`, result: date.day }, ...reductionSteps(reduction)],
    warnings: [],
  };
}

export function calculateIndianDestinyNumber(birthDate: GregorianDate): IndianDestinyResult {
  const date = validateGregorianDate(birthDate);
  const digitString = dateDigitString(date);
  const digits = digitString.split('').map(Number);
  const total = digits.reduce((a, b) => a + b, 0);
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.INDIAN_DESTINY,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'INDIAN',
    input: { ...date },
    normalizedInput: formatIsoDate(date),
    intermediate: { digits, planetaryAssociation: indianPlanetFor(reduction.reducedValue) },
    ...reduction,
    steps: [sumSteps(`Digits of ${digitString}`, digits, total), ...reductionSteps(reduction)],
    warnings: [],
  };
}

export type IndianNameMethod = 'CHALDEAN_DIRECT' | 'CHALDEAN_COMPONENT';

export type IndianNameResult = ReducedNumerologyResult<
  string,
  string,
  IndianAssociation & { nameMethod: IndianNameMethod; chaldeanMethodId: string; chaldean: ChaldeanNameIntermediate }
>;

export function calculateIndianNameNumber(name: string, nameMethod: IndianNameMethod): IndianNameResult {
  const aggregation: ChaldeanAggregation | undefined =
    nameMethod === 'CHALDEAN_DIRECT' ? 'DIRECT' : nameMethod === 'CHALDEAN_COMPONENT' ? 'COMPONENT' : undefined;
  if (!aggregation) {
    throw new NumerologyInputError('INVALID_METHOD', 'nameMethod must be CHALDEAN_DIRECT or CHALDEAN_COMPONENT', {
      nameMethod,
    });
  }
  const chaldean = calculateChaldeanName(name, aggregation);
  return {
    methodId:
      nameMethod === 'CHALDEAN_DIRECT' ? METHOD_IDS.INDIAN_NAME_CHALDEAN_DIRECT : METHOD_IDS.INDIAN_NAME_CHALDEAN_COMPONENT,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'INDIAN',
    input: chaldean.input,
    normalizedInput: chaldean.normalizedInput,
    intermediate: {
      nameMethod,
      chaldeanMethodId: chaldean.methodId,
      chaldean: chaldean.intermediate,
      planetaryAssociation: indianPlanetFor(chaldean.reducedValue),
    },
    compoundTotal: chaldean.compoundTotal,
    reducedValue: chaldean.reducedValue,
    reductionChain: chaldean.reductionChain,
    steps: chaldean.steps,
    warnings: chaldean.warnings,
  };
}
