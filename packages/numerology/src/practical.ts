/**
 * AURA-NUM-02 -- generic practical calculations (house numbers, vehicle
 * registrations, mobile numbers, business names).
 *
 * Arithmetic only: no lucky-number rankings, recommendations or
 * favourable/unfavourable classifications. The digit/character sequence of
 * the input is preserved exactly, including leading zeros.
 */
import { NumerologyInputError } from './errors';
import { extractDigitsFromString, reduceToDigitalRoot, reductionSteps, sumSteps } from './core';
import { alphabetFor, trimAsciiWhitespace, type AlphabetId } from './names';
import { METHOD_IDS, NUMEROLOGY_METHOD_VERSION } from './provenance';
import type { ReducedNumerologyResult, ValidationWarning } from './types';

/** Upper bound on characters per practical input. */
export const MAX_PRACTICAL_INPUT_LENGTH = 10000;

function prepare(input: unknown, allowed: RegExp, description: string): { trimmed: string; compact: string; warnings: ValidationWarning[] } {
  if (typeof input !== 'string') {
    throw new NumerologyInputError('INVALID_TYPE', 'input must be a string');
  }
  if (input.length > MAX_PRACTICAL_INPUT_LENGTH) {
    throw new NumerologyInputError('INPUT_TOO_LONG', `input must be at most ${MAX_PRACTICAL_INPUT_LENGTH} characters`);
  }
  const trimmed = trimAsciiWhitespace(input);
  if (trimmed.length === 0) {
    throw new NumerologyInputError('EMPTY_INPUT', 'input must be a non-empty string');
  }
  for (let i = 0; i < trimmed.length; i++) {
    if (!allowed.test(trimmed[i])) {
      const codePoint = trimmed.codePointAt(i) ?? 0;
      throw new NumerologyInputError(
        'UNSUPPORTED_CHARACTER',
        `unsupported character U+${codePoint.toString(16).toUpperCase().padStart(4, '0')} at position ${i}; ${description}`,
        { index: i, codePoint },
      );
    }
  }
  const compact = trimmed.replace(/[ -]/g, '');
  if (compact.length === 0) throw new NumerologyInputError('EMPTY_INPUT', 'input contains only separators');
  const warnings: ValidationWarning[] = [];
  if (trimmed !== input) warnings.push({ code: 'WHITESPACE_TRIMMED', message: 'leading/trailing whitespace was removed' });
  if (compact !== trimmed) warnings.push({ code: 'SEPARATORS_SKIPPED', message: 'spaces and hyphens carry no value' });
  return { trimmed, compact, warnings };
}

export type DigitSumResult = ReducedNumerologyResult<string, string, { digits: number[]; digitCount: number }>;

/** Sum of every digit in a digit string (spaces/hyphens allowed as separators), then its digital root. */
export function calculateDigitStringSum(input: string): DigitSumResult {
  const { compact, warnings } = prepare(input, /[0-9 -]/, 'only digits, spaces and hyphens are supported');
  const digits = extractDigitsFromString(compact);
  const total = digits.reduce((a, b) => a + b, 0);
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId: METHOD_IDS.PRACTICAL_DIGIT_SUM,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'PRACTICAL',
    input,
    normalizedInput: compact,
    intermediate: { digits, digitCount: digits.length },
    ...reduction,
    steps: [sumSteps('Digits', digits, total), ...reductionSteps(reduction)],
    warnings,
  };
}

export interface AlphanumericCharacterValue {
  character: string;
  kind: 'LETTER' | 'DIGIT';
  value: number;
}

export type AlphanumericResult = ReducedNumerologyResult<
  string,
  string,
  { alphabet: AlphabetId; characters: AlphanumericCharacterValue[] }
>;

/**
 * Letters take their value from the explicitly selected alphabet; digits keep
 * their face value (0-9). Spaces and hyphens are separators with no value.
 */
export function calculateAlphanumericValue(input: string, alphabetId: AlphabetId): AlphanumericResult {
  const alphabet = alphabetFor(alphabetId);
  const { compact, warnings } = prepare(
    input,
    /[A-Za-z0-9 -]/,
    'only English letters, digits, spaces and hyphens are supported (no automatic transliteration)',
  );
  const normalized = compact.toUpperCase();
  const characters: AlphanumericCharacterValue[] = normalized.split('').map((character) =>
    /[0-9]/.test(character)
      ? { character, kind: 'DIGIT', value: Number(character) }
      : { character, kind: 'LETTER', value: alphabet[character] },
  );
  const total = characters.reduce((a, c) => a + c.value, 0);
  const reduction = reduceToDigitalRoot(total);
  return {
    methodId:
      alphabetId === 'CHALDEAN' ? METHOD_IDS.PRACTICAL_ALPHANUMERIC_CHALDEAN : METHOD_IDS.PRACTICAL_ALPHANUMERIC_PYTHAGOREAN,
    methodVersion: NUMEROLOGY_METHOD_VERSION,
    tradition: 'PRACTICAL',
    input,
    normalizedInput: normalized,
    intermediate: { alphabet: alphabetId, characters },
    ...reduction,
    steps: [
      sumSteps(`Characters (${characters.map((c) => `${c.character}${c.value}`).join(' ')})`, characters.map((c) => c.value), total),
      ...reductionSteps(reduction),
    ],
    warnings,
  };
}
