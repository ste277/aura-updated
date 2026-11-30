/**
 * AURA-NUM-02 -- English-alphabet name normalization and letter enumeration.
 *
 * Conservative by design:
 * - Only A-Z / a-z letters, spaces, hyphen-minus (-), ASCII apostrophe (')
 *   and the typographic apostrophe U+2019 are accepted. Anything else --
 *   accented Latin, Malayalam, Tamil, Devanagari, digits, other punctuation
 *   -- is rejected, never transliterated or dropped.
 * - Spaces separate name components. A hyphen joins sub-parts inside ONE
 *   component ("MARY-JANE" is one component). Hyphens and apostrophes carry
 *   no value; the warnings record that they were skipped.
 */
import { NumerologyInputError } from './errors';
import type { ValidationWarning } from './types';

export type AlphabetId = 'CHALDEAN' | 'PYTHAGOREAN';

function buildAlphabet(groups: Record<number, string>): Readonly<Record<string, number>> {
  const map: Record<string, number> = {};
  for (const [value, letters] of Object.entries(groups)) {
    for (const letter of letters) map[letter] = Number(value);
  }
  return Object.freeze(map);
}

/** Chaldean mapping. 9 is deliberately unassigned to any letter. */
export const CHALDEAN_ALPHABET = buildAlphabet({
  1: 'AIJQY',
  2: 'BKR',
  3: 'CGLS',
  4: 'DMT',
  5: 'EHNX',
  6: 'UVW',
  7: 'OZ',
  8: 'FP',
});

/** Modern Pythagorean mapping (A=1 ... I=9, J=1 ... cycling). */
export const PYTHAGOREAN_ALPHABET = buildAlphabet({
  1: 'AJS',
  2: 'BKT',
  3: 'CLU',
  4: 'DMV',
  5: 'ENW',
  6: 'FOX',
  7: 'GPY',
  8: 'HQZ',
  9: 'IR',
});

export function alphabetFor(id: AlphabetId): Readonly<Record<string, number>> {
  if (id === 'CHALDEAN') return CHALDEAN_ALPHABET;
  if (id === 'PYTHAGOREAN') return PYTHAGOREAN_ALPHABET;
  throw new NumerologyInputError('INVALID_METHOD', 'alphabet must be CHALDEAN or PYTHAGOREAN', { id });
}

/** V1 vowel convention: A, E, I, O, U. Y is always treated as a consonant. */
export const VOWELS_V1: readonly string[] = ['A', 'E', 'I', 'O', 'U'];

export const MAX_NAME_LENGTH = 200;

export interface NormalizedNameComponent {
  /** The component exactly as written (after whitespace trimming/collapsing). */
  original: string;
  /** Uppercased, with U+2019 converted to ASCII apostrophe. */
  normalized: string;
  /** Only the A-Z letters that receive values. */
  letters: string;
}

export interface NormalizedName {
  original: string;
  /** Uppercased components joined by single spaces. */
  normalized: string;
  components: NormalizedNameComponent[];
  warnings: ValidationWarning[];
}

/** Trims ASCII space, tab, CR and LF only (unlike String.prototype.trim, which strips all Unicode whitespace). */
export function trimAsciiWhitespace(value: string): string {
  return value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
}

export function normalizeName(input: unknown): NormalizedName {
  if (typeof input !== 'string') {
    throw new NumerologyInputError('INVALID_TYPE', 'name must be a string');
  }
  const original = input;
  // The limit applies to the raw input, so untrimmed padding cannot bypass it.
  if (input.length > MAX_NAME_LENGTH) {
    throw new NumerologyInputError('INPUT_TOO_LONG', `name must be at most ${MAX_NAME_LENGTH} characters`, {
      length: input.length,
    });
  }
  // Only ASCII space, tab, CR and LF are trimmed at the edges. Any other
  // whitespace-like code point (BOM, NBSP, U+3000, U+2028 ...) reaches the
  // per-character check below and is rejected.
  const trimmed = trimAsciiWhitespace(input);
  if (trimmed.length === 0) {
    throw new NumerologyInputError('EMPTY_INPUT', 'name must not be empty');
  }
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (!/[A-Za-z \-'’]/.test(ch)) {
      const codePoint = trimmed.codePointAt(i) ?? 0;
      throw new NumerologyInputError(
        'UNSUPPORTED_CHARACTER',
        `unsupported character U+${codePoint.toString(16).toUpperCase().padStart(4, '0')} at position ${i}; ` +
          'only English letters, spaces, hyphens and apostrophes are supported (no automatic transliteration)',
        { index: i, codePoint },
      );
    }
  }

  const warnings: ValidationWarning[] = [];
  if (trimmed !== original) {
    warnings.push({ code: 'WHITESPACE_TRIMMED', message: 'leading/trailing whitespace was removed' });
  }
  if (/ {2,}/.test(trimmed)) {
    warnings.push({ code: 'WHITESPACE_COLLAPSED', message: 'repeated spaces between components were collapsed' });
  }
  if (trimmed.includes('’')) {
    warnings.push({ code: 'TYPOGRAPHIC_APOSTROPHE_NORMALIZED', message: "U+2019 was treated as an apostrophe (')" });
  }

  const components = trimmed.split(/ +/).map((part): NormalizedNameComponent => {
    // Hyphens: never leading, trailing or repeated. Apostrophes: never
    // repeated and never adjacent to a hyphen. A single leading or trailing
    // apostrophe is allowed ("'T HOOFT", "JONES'").
    if (/^-|-$|[-'’]{2,}/.test(part)) {
      throw new NumerologyInputError(
        'INVALID_NAME_STRUCTURE',
        `component "${part}" has a leading/trailing hyphen, or repeated or adjacent hyphens/apostrophes`,
        { component: part },
      );
    }
    const normalized = part.toUpperCase().replace(/’/g, "'");
    const letters = normalized.replace(/[^A-Z]/g, '');
    if (letters.length === 0) {
      throw new NumerologyInputError('INVALID_NAME_STRUCTURE', `component "${part}" contains no letters`, {
        component: part,
      });
    }
    return { original: part, normalized, letters };
  });

  if (components.some((c) => c.normalized.includes('-'))) {
    warnings.push({ code: 'HYPHEN_SKIPPED', message: 'hyphens join sub-parts of one component and carry no value' });
  }
  if (components.some((c) => c.normalized.includes("'"))) {
    warnings.push({ code: 'APOSTROPHE_SKIPPED', message: 'apostrophes carry no value' });
  }

  return {
    original,
    normalized: components.map((c) => c.normalized).join(' '),
    components,
    warnings,
  };
}

export interface LetterValue {
  letter: string;
  value: number;
}

export interface EnumeratedComponent {
  component: string;
  letterValues: LetterValue[];
  total: number;
}

export function enumerateLetters(letters: string, alphabet: Readonly<Record<string, number>>): LetterValue[] {
  return letters.split('').map((letter) => {
    const value = alphabet[letter];
    if (value === undefined) {
      throw new NumerologyInputError('UNSUPPORTED_CHARACTER', `letter "${letter}" is not in the selected alphabet`);
    }
    return { letter, value };
  });
}

export function enumerateComponents(name: NormalizedName, alphabetId: AlphabetId): EnumeratedComponent[] {
  const alphabet = alphabetFor(alphabetId);
  return name.components.map((c) => {
    const letterValues = enumerateLetters(c.letters, alphabet);
    return { component: c.normalized, letterValues, total: letterValues.reduce((a, b) => a + b.value, 0) };
  });
}

export function letterExpression(values: readonly LetterValue[]): string {
  return values.map((v) => `${v.letter}${v.value}`).join(' ');
}
