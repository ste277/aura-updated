/**
 * AURA-NUM-03-I1 -- personal numerology profile (calculation only).
 *
 * Assembles existing NUM-02 method results into one serializable profile.
 * It never re-implements arithmetic and never adds interpretation text.
 * Traditions stay in separate groups (G1): Indian/Chaldean leads,
 * Pythagorean is a separate labelled group, and personal cycles and the
 * Lo Shu grid are separate modern conventions.
 *
 * Every section is independent. An invalid name does not hide date-based
 * numbers and vice versa. Each section is OK (with the NUM-02 result),
 * INVALID (with the typed error) or NOT_PROVIDED.
 *
 * The output is plain JSON (no functions, no Dates), so the same object
 * can later be consumed by Ask Aura, Life Decisions or an MCP tool
 * without a second calculation path.
 */
import { calculateIndianDestinyNumber, calculateIndianNameNumber, calculateIndianPsychicNumber, type IndianNameMethod, type IndianNameResult } from './indian';
import { calculatePythagoreanConsonantNumber, calculatePythagoreanExpression, calculatePythagoreanLifePath, calculatePythagoreanVowelNumber } from './pythagorean';
import { calculatePersonalDay, calculatePersonalMonth, calculatePersonalYear, generateNineYearCycle } from './cycles';
import { calculateLoShuGrid } from './loShu';
import { parseIsoDate, validateGregorianDate } from './core';
import { NumerologyInputError, type NumerologyErrorCode } from './errors';
import { METHOD_IDS, NUMEROLOGY_CORE_VERSION, type MethodId } from './provenance';
import type { GregorianDate } from './types';

export const NUMEROLOGY_PROFILE_VERSION = 'NUM_PROFILE_V1' as const;

/** At most two names per profile: enough to compare a birth name with an everyday name (G2). */
export const MAX_PROFILE_NAMES = 2;

/** Labels describe which name was used. They carry no ranking: neither name is treated as more correct. */
export type ProfileNameLabel = 'BIRTH_NAME' | 'EVERYDAY_NAME' | 'OTHER_NAME';

export interface ProfileNameInput {
  label: ProfileNameLabel;
  name: string;
}

export interface NumerologyProfileInput {
  /** Strict `YYYY-MM-DD`, or a {year, month, day} object. Empty string / undefined = not provided. */
  birthDate?: string | GregorianDate;
  names?: ProfileNameInput[];
  /** The calendar date used for personal cycles, already resolved in the user's timezone (see calendarDateInTimeZone). */
  today: GregorianDate;
  /** G3: Chaldean DIRECT is the default; COMPONENT is always computed too and kept for the trace. */
  nameMethod?: IndianNameMethod;
}

export interface SectionError {
  code: NumerologyErrorCode | 'INVALID_TIMEZONE';
  message: string;
  details?: Record<string, unknown>;
}

export type ProfileSection<T> =
  | { status: 'OK'; result: T }
  | { status: 'INVALID'; error: SectionError }
  | { status: 'NOT_PROVIDED' };

export interface ProfileNameSections {
  label: ProfileNameLabel;
  /** The name exactly as entered. */
  input: string;
  indianName: ProfileSection<{
    /** Shown value, using the selected (default DIRECT) aggregation. */
    selected: IndianNameResult;
    /** The other Chaldean aggregation, kept for the trace (G3). Same final digit, different compound. */
    alternative: IndianNameResult;
    nameMethodSource: 'DEFAULT_G3' | 'EXPLICIT';
  }>;
  pythagoreanExpression: ProfileSection<ReturnType<typeof calculatePythagoreanExpression>>;
  pythagoreanVowel: ProfileSection<ReturnType<typeof calculatePythagoreanVowelNumber>>;
  pythagoreanConsonant: ProfileSection<ReturnType<typeof calculatePythagoreanConsonantNumber>>;
}

export interface NumerologyProfile {
  profileVersion: typeof NUMEROLOGY_PROFILE_VERSION;
  engineVersion: typeof NUMEROLOGY_CORE_VERSION;
  today: GregorianDate;
  birthDate: ProfileSection<GregorianDate>;
  indian: {
    psychic: ProfileSection<ReturnType<typeof calculateIndianPsychicNumber>>;
    destiny: ProfileSection<ReturnType<typeof calculateIndianDestinyNumber>>;
  };
  pythagorean: {
    lifePath: ProfileSection<ReturnType<typeof calculatePythagoreanLifePath>>;
  };
  names: ProfileNameSections[];
  cycles: {
    personalYear: ProfileSection<ReturnType<typeof calculatePersonalYear>>;
    personalMonth: ProfileSection<ReturnType<typeof calculatePersonalMonth>>;
    personalDay: ProfileSection<ReturnType<typeof calculatePersonalDay>>;
    /**
     * The nine calendar years starting with the most recent year (on or
     * before `today`) whose personal year is 1. Modern convention.
     */
    nineYearCycle: ProfileSection<{ startYear: number; years: ReturnType<typeof calculatePersonalYear>[] }>;
  };
  loShu: ProfileSection<ReturnType<typeof calculateLoShuGrid>>;
}

function toSectionError(e: unknown): SectionError {
  if (e instanceof NumerologyInputError) return { code: e.code, message: e.message, details: e.details };
  throw e;
}

function section<T>(fn: () => T): ProfileSection<T> {
  try {
    return { status: 'OK', result: fn() };
  } catch (e) {
    return { status: 'INVALID', error: toSectionError(e) };
  }
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

function buildNameSections(entry: ProfileNameInput, nameMethod: IndianNameMethod | undefined): ProfileNameSections {
  const notProvided = { status: 'NOT_PROVIDED' } as const;
  if (isBlank(entry.name)) {
    return {
      label: entry.label,
      input: entry.name ?? '',
      indianName: notProvided,
      pythagoreanExpression: notProvided,
      pythagoreanVowel: notProvided,
      pythagoreanConsonant: notProvided,
    };
  }
  const selectedMethod: IndianNameMethod = nameMethod ?? 'CHALDEAN_DIRECT';
  const otherMethod: IndianNameMethod = selectedMethod === 'CHALDEAN_DIRECT' ? 'CHALDEAN_COMPONENT' : 'CHALDEAN_DIRECT';
  return {
    label: entry.label,
    input: entry.name,
    indianName: section(() => ({
      selected: calculateIndianNameNumber(entry.name, selectedMethod),
      alternative: calculateIndianNameNumber(entry.name, otherMethod),
      nameMethodSource: nameMethod ? ('EXPLICIT' as const) : ('DEFAULT_G3' as const),
    })),
    pythagoreanExpression: section(() => calculatePythagoreanExpression(entry.name)),
    pythagoreanVowel: section(() => calculatePythagoreanVowelNumber(entry.name)),
    pythagoreanConsonant: section(() => calculatePythagoreanConsonantNumber(entry.name)),
  };
}

export function buildNumerologyProfile(input: NumerologyProfileInput): NumerologyProfile {
  const today = validateGregorianDate(input.today);
  const names = input.names ?? [];
  if (names.length > MAX_PROFILE_NAMES) {
    throw new NumerologyInputError('INPUT_TOO_LONG', `at most ${MAX_PROFILE_NAMES} names per profile`, { count: names.length });
  }

  const birthDate: ProfileSection<GregorianDate> = isBlank(input.birthDate)
    ? { status: 'NOT_PROVIDED' }
    : section(() => (typeof input.birthDate === 'string' ? parseIsoDate(input.birthDate) : validateGregorianDate(input.birthDate)));

  const fromBirth = <T>(fn: (birth: GregorianDate) => T): ProfileSection<T> =>
    birthDate.status === 'OK' ? section(() => fn(birthDate.result)) : birthDate.status === 'INVALID' ? birthDate : { status: 'NOT_PROVIDED' };

  const personalYear = fromBirth((b) => calculatePersonalYear(b, today.year));

  return {
    profileVersion: NUMEROLOGY_PROFILE_VERSION,
    engineVersion: NUMEROLOGY_CORE_VERSION,
    today,
    birthDate,
    indian: {
      psychic: fromBirth(calculateIndianPsychicNumber),
      destiny: fromBirth(calculateIndianDestinyNumber),
    },
    pythagorean: {
      lifePath: fromBirth(calculatePythagoreanLifePath),
    },
    names: names.map((n) => buildNameSections(n, input.nameMethod)),
    cycles: {
      personalYear,
      personalMonth: fromBirth((b) => calculatePersonalMonth(b, today.year, today.month)),
      personalDay: fromBirth((b) => calculatePersonalDay(b, today)),
      nineYearCycle: fromBirth((b) => {
        const py = calculatePersonalYear(b, today.year).reducedValue;
        const startYear = today.year - (py - 1);
        return { startYear, years: generateNineYearCycle(b, startYear) };
      }),
    },
    loShu: fromBirth(calculateLoShuGrid),
  };
}

/**
 * The calendar date of `now` in an IANA time zone, e.g. the user's
 * `timezone`. Uses only the built-in Intl API (no network).
 */
export function calendarDateInTimeZone(now: Date, timeZone: string): GregorianDate {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now);
  } catch {
    throw new NumerologyInputError('INVALID_DATE', `unsupported time zone: ${timeZone}`, { timeZone });
  }
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return validateGregorianDate({ year: get('year'), month: get('month'), day: get('day') });
}

/**
 * Neutral, method-only descriptions (how a number is calculated). These are
 * not interpretations and say nothing about what a number means.
 */
export const METHOD_DESCRIPTIONS: Readonly<Record<MethodId, string>> = Object.freeze({
  [METHOD_IDS.INDIAN_PSYCHIC]: 'Your birth day, reduced to one digit by adding its digits.',
  [METHOD_IDS.INDIAN_DESTINY]: 'All digits of your birth date added together, then reduced to one digit.',
  [METHOD_IDS.INDIAN_NAME_CHALDEAN_DIRECT]: 'Every letter of the name given its Chaldean value, added together, then reduced to one digit.',
  [METHOD_IDS.INDIAN_NAME_CHALDEAN_COMPONENT]: 'Each part of the name totalled and reduced separately, then the parts added and reduced again.',
  [METHOD_IDS.CHALDEAN_DIRECT]: 'Every letter given its Chaldean value, added together, then reduced to one digit.',
  [METHOD_IDS.CHALDEAN_COMPONENT]: 'Each part of the name totalled and reduced separately, then the parts added and reduced again.',
  [METHOD_IDS.PYTHAGOREAN_LIFE_PATH]: 'All digits of your birth date added together, then reduced to one digit (Pythagorean method).',
  [METHOD_IDS.PYTHAGOREAN_EXPRESSION]: 'Every letter given its Pythagorean value (A=1 … I=9, repeating), added together, then reduced.',
  [METHOD_IDS.PYTHAGOREAN_VOWEL]: 'Only the vowels A, E, I, O and U, using Pythagorean values. Y counts as a consonant.',
  [METHOD_IDS.PYTHAGOREAN_CONSONANT]: 'Only the consonants (including Y), using Pythagorean values.',
  [METHOD_IDS.PERSONAL_YEAR]: 'Birth day + birth month + the calendar year, reduced to one digit.',
  [METHOD_IDS.PERSONAL_MONTH]: 'Personal year + the calendar month, reduced to one digit.',
  [METHOD_IDS.PERSONAL_DAY]: 'Personal month + the day of the month, reduced to one digit.',
  [METHOD_IDS.LO_SHU_BIRTH_GRID]: 'The digits of your birth date placed on the 3 × 3 Lo Shu square. Zeros have no cell.',
  [METHOD_IDS.PRACTICAL_DIGIT_SUM]: 'All digits added together, then reduced to one digit.',
  [METHOD_IDS.PRACTICAL_ALPHANUMERIC_CHALDEAN]: 'Letters given Chaldean values and digits their face value, added and reduced.',
  [METHOD_IDS.PRACTICAL_ALPHANUMERIC_PYTHAGOREAN]: 'Letters given Pythagorean values and digits their face value, added and reduced.',
  [METHOD_IDS.SEPHARIAL_AGE_YEAR]: 'The selected year plus the age reached in it, with its digits added once.',
  // NUM-05-I1: descriptions only (exhaustive typing). Not part of the profile or any UI.
  [METHOD_IDS.SEPHARIAL_AGE_YEAR_TAROT_RANGE]: 'The selected year plus the age reached in it, reduced to 1-22 with a rule reconstructed from Sepharial (1911).',
  [METHOD_IDS.SEPHARIAL_HEBRAIC_NAME_SUM]: 'Each letter given Sepharial’s unit value (1911, p. 30), added together, then reduced to 1-22.',
  [METHOD_IDS.SEPHARIAL_HEBRAIC_REVERSE_WEIGHTED]: 'Each letter’s Sepharial value multiplied by its position from the end of its word; each word reduced, then combined.',
});
