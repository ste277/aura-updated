/**
 * AURA-UX-02-I3 -- the rules of a daily check-in, shared by the API route and the screens. Framework-free.
 *
 * Mood is the primary check-in; energy (`outputLevel`) and the private journal text (`notes`) are separate and
 * optional. No field is ever derived from another: a mood says nothing about energy.
 *
 * A save is a PATCH of one day. An OMITTED field is left exactly as stored; an explicit `null` clears it.
 */
import { getDatePartsInTimezone } from './timezone';

export const MOODS = ['HEAVY', 'LOW', 'OKAY', 'GOOD', 'BRIGHT'] as const;
export type Mood = (typeof MOODS)[number];
export const MOOD_LABEL: Record<Mood, string> = { HEAVY: 'Heavy', LOW: 'Low', OKAY: 'Okay', GOOD: 'Good', BRIGHT: 'Bright' };

export const OUTPUT_LEVELS = ['LOW', 'MODERATE', 'PEAK_FLOW'] as const;
export type OutputLevel = (typeof OUTPUT_LEVELS)[number];

export const JOURNAL_MAX_CHARACTERS = 2000;
const EARLIEST_REFLECTION_DATE = '1900-01-01';

/** One day's check-in as the API answers it. `notesRevision` counts changes of the journal text only. */
export interface ReflectionRecord {
  date: string;
  mood: Mood | null;
  outputLevel: OutputLevel | null;
  followedGuidance: boolean;
  notes: string | null;
  notesRevision: number;
  updatedAt: string;
}

export interface ReflectionPatch {
  mood?: Mood | null;
  outputLevel?: OutputLevel | null;
  followedGuidance?: boolean;
  /** `expectedRevision` is the notesRevision the text was edited from (0 for a day without a record). */
  notes?: { text: string | null; expectedRevision: number };
}

export type ReflectionRuleCode = 'INVALID_DATE' | 'FUTURE_DATE' | 'INVALID_MOOD' | 'INVALID_ENERGY' | 'INVALID_FOLLOWED_GUIDANCE' | 'INVALID_NOTES' | 'NOTES_TOO_LONG' | 'NOTES_REVISION_REQUIRED' | 'DATE_REQUIRED' | 'NOTHING_TO_SAVE';
export type Checked<T> = { ok: true; value: T } | { ok: false; code: ReflectionRuleCode; error: string };
const refuse = (code: ReflectionRuleCode, error: string): { ok: false; code: ReflectionRuleCode; error: string } => ({ ok: false, code, error });

/** Characters as a person counts them (code points), so an emoji is not two. */
export function journalLength(text: string): number {
  return Array.from(text).length;
}

/** Stored form: one line-ending style, no surrounding blank space. Nothing left means no entry. */
export function normalizeJournal(text: string): string | null {
  return text.replace(/\r\n?/g, '\n').trim() || null;
}

/**
 * The calendar day ("YYYY-MM-DD") a request is about. Omitted: the user's own today. A supplied day must be a real
 * one; it never falls back to today, which would write to the wrong day.
 */
export function checkReflectionDate(raw: unknown, timezone: string, now: Date = new Date()): Checked<string> {
  if (raw === undefined) return { ok: true, value: getDatePartsInTimezone(timezone, now).dateStr };
  if (typeof raw !== 'string' || !isCalendarDate(raw) || raw < EARLIEST_REFLECTION_DATE) return refuse('INVALID_DATE', 'That date is not valid.');
  return { ok: true, value: raw };
}

/** After the user's own today. Such a day cannot be started; one already recorded (then they travelled west) stays theirs. */
export function isFutureReflectionDate(date: string, timezone: string, now: Date = new Date()): boolean {
  return date > getDatePartsInTimezone(timezone, now).dateStr;
}

function isCalendarDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === raw;
}

/** Reads a save request. Refusals never repeat the journal text. */
export function checkReflectionPatch(body: Record<string, unknown>): Checked<ReflectionPatch> {
  const patch: ReflectionPatch = {};

  if (body.mood !== undefined) {
    if (body.mood !== null && !(MOODS as readonly unknown[]).includes(body.mood)) return refuse('INVALID_MOOD', 'Choose one of the five moods.');
    patch.mood = body.mood as Mood | null;
  }

  if (body.outputLevel !== undefined) {
    const level = typeof body.outputLevel === 'string' ? body.outputLevel.toUpperCase() : body.outputLevel;
    if (level !== null && !(OUTPUT_LEVELS as readonly unknown[]).includes(level)) return refuse('INVALID_ENERGY', 'Choose one of the three energy levels.');
    patch.outputLevel = level as OutputLevel | null;
  }

  if (body.followedGuidance !== undefined) {
    if (typeof body.followedGuidance !== 'boolean') return refuse('INVALID_FOLLOWED_GUIDANCE', 'followedGuidance must be true or false.');
    patch.followedGuidance = body.followedGuidance;
  }

  if (body.notes !== undefined) {
    if (body.notes !== null && typeof body.notes !== 'string') return refuse('INVALID_NOTES', 'The journal entry must be text.');
    // The text must name its day: an entry opened before midnight and saved after it belongs to the day it was opened for.
    if (body.date === undefined) return refuse('DATE_REQUIRED', 'A journal entry must say which day it is for.');
    // NUL cannot be stored, and half an emoji would be stored as a different character.
    if (typeof body.notes === 'string' && /\u0000|\p{Surrogate}/u.test(body.notes)) return refuse('INVALID_NOTES', 'The journal entry contains a character that cannot be saved.');
    const text = body.notes === null ? null : normalizeJournal(body.notes as string);
    if (text !== null && journalLength(text) > JOURNAL_MAX_CHARACTERS) return refuse('NOTES_TOO_LONG', `A journal entry can have up to ${JOURNAL_MAX_CHARACTERS.toLocaleString('en-US')} characters.`);
    const expectedRevision = body.notesRevision;
    if (!Number.isInteger(expectedRevision) || (expectedRevision as number) < 0 || (expectedRevision as number) > 2147483647) {
      return refuse('NOTES_REVISION_REQUIRED', 'notesRevision must say which version of the journal entry was edited.');
    }
    patch.notes = { text, expectedRevision: expectedRevision as number };
  }

  if (patch.mood === undefined && patch.outputLevel === undefined && patch.notes === undefined) return refuse('NOTHING_TO_SAVE', 'Nothing to save.');
  return { ok: true, value: patch };
}
