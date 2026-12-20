/**
 * AURA-UX-02-I3 -- saving and reading the private check-in from the screens (rules: lib/reflectionRules.ts).
 *
 * Every save names its day and only the fields the user changed. The journal text is handed straight to the request:
 * it is never logged, tracked or stored on the device.
 */
import { MOODS, OUTPUT_LEVELS, type Mood, type OutputLevel, type ReflectionRecord } from './reflectionRules';
import { NOT_SENT_MESSAGE } from './writeOutcomeMessages';
import { sendPlanWrite } from './planWriteOutcome';

const REFLECTION_URL = '/api/daily-assistant/reflection';
export const REFLECTION_HISTORY_URL = '/api/daily-assistant/reflection/history';

export interface ReflectionChange {
  mood?: Mood | null;
  outputLevel?: OutputLevel | null;
  followedGuidance?: boolean;
  /** `null` clears the entry. `notesRevision`: the version the text was edited from. */
  notes?: string | null;
  notesRevision?: number;
}

export type ReflectionSaveResult =
  | { kind: 'saved'; record: ReflectionRecord | null }
  /** The journal entry was changed somewhere else; nothing was saved. `current`: the stored day. */
  | { kind: 'conflict'; current: ReflectionRecord | null }
  | { kind: 'failed'; message: string }
  /** The session ended: there is no view left to tell. */
  | { kind: 'ended' };

export function isReflectionRecord(v: unknown): v is ReflectionRecord {
  const r = v as ReflectionRecord | null;
  return typeof r === 'object' && r !== null && typeof r.date === 'string'
    && (r.mood === null || MOODS.includes(r.mood))
    && (r.outputLevel === null || OUTPUT_LEVELS.includes(r.outputLevel))
    && (r.notes === null || typeof r.notes === 'string')
    && Number.isInteger(r.notesRevision);
}
const isRecordOrNone = (v: unknown): v is ReflectionRecord | null => v === null || isReflectionRecord(v);

export async function saveReflection(fetchImpl: typeof fetch, date: string, change: ReflectionChange): Promise<ReflectionSaveResult> {
  const result = await sendPlanWrite(fetchImpl, REFLECTION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date, ...change }),
  }, (body) => (isRecordOrNone(body) && (body === null || body.date === date) ? { record: body } : null));
  switch (result.kind) {
    case 'success':
      return { kind: 'saved', record: result.value.record };
    case 'stale':
    case 'confirmed_not_shown':
      return { kind: 'ended' };
    case 'not_dispatched':
      return { kind: 'failed', message: NOT_SENT_MESSAGE };
    case 'unconfirmed':
      // Repeating the same save is always safe (saveDailyReflection).
      return { kind: 'failed', message: "Aura couldn't confirm this was saved. It's safe to try again." };
    case 'rejected': {
      const current = (result.body as { current?: unknown } | null)?.current;
      if (result.code === 'NOTES_CHANGED' && isRecordOrNone(current)) return { kind: 'conflict', current };
      return { kind: 'failed', message: result.error ?? 'This could not be saved. Try again.' };
    }
  }
}

/** Throws when the day could not be read. */
export async function loadReflection(fetchImpl: typeof fetch, date: string): Promise<ReflectionRecord | null> {
  const res = await fetchImpl(`${REFLECTION_URL}?date=${date}`);
  const body: unknown = res.ok ? await res.json() : undefined;
  if (!isRecordOrNone(body)) throw new Error('reflection not loaded');
  return body;
}

export interface ReflectionPage {
  reflections: ReflectionRecord[];
  /** Ask for the days before this one next; null when there are none. */
  nextBefore: string | null;
}

/** Throws when the history could not be read. */
export async function loadReflectionHistory(fetchImpl: typeof fetch, before: string | null): Promise<ReflectionPage> {
  const res = await fetchImpl(before ? `${REFLECTION_HISTORY_URL}?before=${before}` : REFLECTION_HISTORY_URL);
  const body = (res.ok ? await res.json() : null) as ReflectionPage | null;
  if (!body || !Array.isArray(body.reflections) || !body.reflections.every(isReflectionRecord)) throw new Error('history not loaded');
  return body;
}

/** A day with every answer cleared has nothing to show. */
export function hasContent(record: ReflectionRecord | null): record is ReflectionRecord {
  return record !== null && (record.mood !== null || record.outputLevel !== null || record.notes !== null);
}

/** A calendar day in words; it belongs to no timezone. */
export function formatDay(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${date}T00:00:00.000Z`));
}
/** "Friday, December 18"; with the year when it is not `today`'s. */
export function reflectionDayName(date: string, today: string): string {
  return formatDay(date, { weekday: 'long', month: 'long', day: 'numeric', ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}
