/**
 * Ask Aura Orchestration V1 -- the canonical intent contract + deterministic
 * parser. This module is PURE (no I/O, no Date.now(), no DB) so it can be
 * unit-tested with fixed inputs; the caller supplies `now` explicitly.
 *
 * Architecture rule (brief section 6): this file only classifies text into
 * structured fields. It never scores timing, never touches Panchang/Muhurta
 * math, and never resolves a SavedPerson (that needs a DB lookup + ownership
 * check, which belongs in apps/web/lib/askAuraOrchestrator.ts). Activity
 * resolution reuses findActivityIntent() from personalizedTasks.ts -- the
 * exact same catalog-alias lookup Timing Search's own classifyTask() uses --
 * so this can never diverge from what "workout" or "coding" already resolve
 * to everywhere else in the app.
 */

import { findActivityIntent } from './personalizedTasks';
import { isSupportedMuhurthamActivity } from './muhurthamFinder';
import { getDatePartsInTimezone } from '../../panchang/src/localDate';

export type AskAuraIntent =
  | 'GOOD_RIGHT_NOW'
  | 'TIMING_FIND'
  | 'TIMING_CHECK'
  | 'TIMING_COMPARE'
  | 'PANCHANG_QUERY'
  | 'PANCHANG_EXPLAIN'
  | 'MUHURTHAM_SEARCH'
  | 'PLAN_OPEN'
  /** Ask Aura V1 (#109) -- "what should I focus on today?" style general
   * personal-guidance questions, routed to the existing #104/#105
   * buildPersonalDailyGuidance(user, now) verbatim -- never a second
   * ranking. Carries no activity/date/time fields of its own (see
   * TODAY_GUIDANCE_RE below): this is a parameterless request for the
   * day's own already-computed guidance, not a search. */
  | 'TODAY_GUIDANCE'
  /** Ask Aura V1 (#109) -- a FIND-shaped question whose resolved horizon is
   * genuinely in the future (TOMORROW/THIS_WEEKEND/NEXT_WEEKEND/NEXT_7_DAYS/
   * a future CUSTOM_DATE), routed to the existing #108
   * buildForwardPlannerResult(...) instead of the existing, non-personalized
   * TIMING_FIND path -- see isFutureHorizonForPlanning below. Reuses the
   * exact same field shape (activityId/taskTitle/durationMinutes/
   * horizonPhrase/customDate) a TIMING_FIND result already carries; the
   * orchestrator is what actually decides which engine to call, this
   * parser only tags which one is more appropriate. */
  | 'FORWARD_PLAN'
  // UX-01 F1 -- questions that are NOT timing questions and must never get a
  // timing answer: clothing/colour-for-me questions (STYLE_QUESTION) and
  // product/colour/purchase choices or "lucky" questions (OUT_OF_SCOPE).
  | 'STYLE_QUESTION'
  | 'OUT_OF_SCOPE'
  | 'UNKNOWN';

export type AskAuraScope = 'GENERAL' | 'PERSONAL' | 'SHARED';

/** Phrase-level date bucket -- NOT a calendar computation. Turning this into
 * an actual {start,end} range happens in the orchestrator, which has a real
 * DailyAssistantContext (timezone-aware "today") to compute from -- this
 * parser never does its own date math. */
export type AskHorizonPhrase =
  | 'NOW'
  | 'TODAY'
  | 'TOMORROW'
  | 'THIS_WEEKEND'
  | 'NEXT_WEEKEND'
  | 'THIS_WEEK'
  | 'NEXT_7_DAYS'
  | 'NEXT_MONTH'
  | 'CUSTOM_DATE'
  | 'UNSPECIFIED';

export type AskTimePreference = 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING' | 'NIGHT';

/** What a PANCHANG_QUERY is actually asking for -- "only answer the
 * requested detail" (brief section 11), never a full Panchang dump. */
// AURA-ASK-FIX-02 (F2) -- SUPPORTIVE_WINDOWS ("What's my best window
// today?") and CAUTION_WINDOWS ("Should I avoid anything right now?")
// answer from the same day's windows as the single-window fields.
export type AskPanchangField = 'FULL' | 'RAHU_KALAM' | 'YAMA' | 'GULIKA' | 'ABHIJIT' | 'BRAHMA' | 'NAKSHATRA' | 'TITHI' | 'YOGA' | 'KARANA' | 'VARA' | 'SUPPORTIVE_WINDOWS' | 'CAUTION_WINDOWS';

export type AskFollowUpKind = 'WHY' | 'OTHER_TIMES' | 'PLAN_IT' | 'REPEAT_WITH_CHANGES';

export interface ParsedAskAuraRequest {
  intent: AskAuraIntent;
  /** LOW means "do not act on this" -- the orchestrator returns a
   * CLARIFICATION response instead of guessing (brief section 19). */
  confidence: 'HIGH' | 'LOW';
  /** UX-01 F1 -- set only for STYLE_QUESTION / OUT_OF_SCOPE. */
  nonTimingTopic?: NonTimingTopic;
  /** Personal Style Guidance -- set only for STYLE_QUESTION. */
  styleOccasion?: StyleOccasionHint;
  styleStatedPreference?: boolean;
  styleDay?: StyleDayHint;

  activityId?: string;
  /** Free text, only set when no catalog activity resolved (brief section
   * 4: never invent a second activity catalog -- this is handed to the
   * SAME classifyTask() fallback Timing Search itself uses when it can't
   * resolve an activityId either). */
  taskTitle?: string;

  durationMinutes?: number;

  horizonPhrase?: AskHorizonPhrase;
  /** Only set when horizonPhrase === 'CUSTOM_DATE'. */
  customDate?: string;

  timePreference?: AskTimePreference;

  /** Ask Aura Exact Clock-Time CHECK V1 -- an explicit clock time from the
   * user's own words (e.g. "10 AM" -> "10:00", "6:45 PM" -> "18:45"),
   * normalized 24-hour "HH:mm". Only ever set when the parser found a
   * genuine, VALID explicit time; a malformed one (e.g. "13 PM") never
   * reaches here at all -- see parseExactClockTime()'s own doc comment for
   * why an invalid clock returns UNKNOWN rather than silently omitting
   * this field and falling through to a date-only search. */
  exactTime?: string;

  scope?: AskAuraScope;
  /** Raw name text extracted from the prompt (e.g. "Anna") -- resolved
   * against the owner's own SavedPeople list server-side; this parser
   * never sees or touches SavedPerson data. */
  personNameQuery?: string;
  /** AURA-ASK-FIX-03 -- the person just declined with "Try General
   * instead", kept only while that request awaits its activity, so the
   * declined name is never taken as the activity's title. */
  declinedPersonName?: string;

  /** Ask Aura Event Location V1 -- raw "in <location>" text extracted from
   * the prompt (e.g. "Chennai"), never resolved here (this file stays
   * I/O-free, brief section 5) -- resolved against the existing
   * CITY_OPTIONS list server-side in apps/web/lib/askAuraOrchestrator.ts.
   * V1 is ceremonial-only (brief section 1/2): this field is populated for
   * ANY "in X" phrase regardless of activity, but the orchestrator only
   * ever applies it as an Event Location override for a Muhurtham-eligible
   * activity -- an everyday activity's "in X" phrase reaches this same
   * field and is simply never consulted. */
  locationQuery?: string;

  panchangField?: AskPanchangField;
  /** For PANCHANG_EXPLAIN -- the raw term text (e.g. "Rohini"), looked up
   * against a small presentation-layer glossary in the orchestrator. */
  explainTerm?: string;

  followUp?: AskFollowUpKind;

  /** AURA-ASK-FIX-01 -- a guided workflow ("Find a time" / "Check a time")
   * or a person clarification is waiting for this one detail. The client
   * echoes this context back, so the user's next reply ("Workout",
   * "Tomorrow 9 AM", a person's name) fills it rather than being parsed
   * as a new, context-free question. */
  awaiting?: AskAwaitingSlot;
  /** AURA-ASK-FIX-01 -- the previous reply did not fill the awaited slot.
   * A second miss ends the workflow, so a user is never stuck in it. */
  slotMiss?: boolean;
  /** AURA-ASK-FIX-01 -- the saved-person names a "Who did you mean?"
   * question offered. A reply equal to one of them is that choice exactly,
   * whatever characters the saved name contains. Resolution stays
   * ownership-scoped server-side (resolvePersonByName), so a forged list
   * can only name the caller's own people. */
  personChoices?: string[];
}

export type AskAwaitingSlot = 'ACTIVITY' | 'WHEN' | 'PERSON';

/** AURA-ASK-FIX-01 -- the guided starting points Ask Aura offers as
 * suggested actions. Each label is recognised by parseAskAuraRequest
 * below, so selecting one always starts its own workflow. */
export const ASK_AURA_STARTERS = {
  FIND: 'Find a time',
  CHECK: 'Check a time',
  PANCHANG: 'Ask about Panchang',
} as const;

/** AURA-ASK-FIX-01 -- person-clarification suggested actions. */
export const ASK_AURA_TRY_GENERAL = 'Try General instead';

// ============================================================
// Activity resolution (brief section 4) -- reuses findActivityIntent()
// verbatim, never a second alias table.
// ============================================================

function resolveActivity(text: string): { activityId?: string; taskTitle?: string } {
  const activity = findActivityIntent(text);
  if (activity) return { activityId: activity.id };
  return { taskTitle: extractTaskTitle(text) };
}

// AURA-ASK-FIX-02 (F2) -- an uncataloged request keeps its OWN activity
// phrase as the task title ("When should I do my taxes tomorrow?" ->
// "Taxes"), never the whole sentence, and a request that names no
// activity at all ("Find a time today", "Is now a good time?") yields no
// title, so the caller asks which activity instead of searching for, and
// later saving, the sentence itself. Only the question/verb scaffolding,
// timing words and leading articles are removed; nothing is guessed.
const TASK_TITLE_LEAD_RE =
  /^(?:(?:hey|hi|ok|okay|so|aura)\s+)*(?:(?:when|what time) (?:should|can|could) i|can i|should i|could i|may i|is it (?:ok|okay|good|fine|wise|a good idea) to|is(?: [a-z0-9:]+){0,4}? (?:a |the )?(?:good|great|right|best|ok|okay|fine)(?: time| moment| idea)?(?: to| for)?|which is better(?: to| for)?|(?:please )?(?:find|check|suggest|pick)(?: me)? (?:a|the|the best|a good|a better) (?:time|slot|window)(?: to| for)?|(?:when(?:'s| is)|what(?:'s| is)) (?:a |the )?(?:good|great|best|right) time(?: to| for)?|(?:the )?(?:best|good|right) time (?:to|for)|time (?:to|for))(?=\s|$)\s*/;
// Timing words are removed only from the ENDS of the phrase ("... tomorrow
// morning", "6 PM today ..."), so an activity that contains one keeps it
// ("morning pages", "evening prayers").
const TASK_TITLE_TIMING_TOKEN =
  '(?:right now|now|today|tonight|tomorrow|later|soon|this (?:morning|afternoon|evening|weekend|week|month)|next (?:week|weekend|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|(?:on |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in the (?:morning|afternoon|evening)|morning|afternoon|evening|(?:at |by |around |after |before )?\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|at \\d{1,2}(?::\\d{2})?|for (?:an? |\\d+\\s*)(?:min(?:ute)?s?|hours?|hrs?)|or|and)';
const TASK_TITLE_TRAILING_TIMING_RE = new RegExp(`(?:^|\\s+)${TASK_TITLE_TIMING_TOKEN}$`);
// A bare morning/afternoon/evening at the START is part of the activity ("evening prayers").
const TASK_TITLE_LEADING_TIMING_RE = new RegExp(`^(?!(?:morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\\b)${TASK_TITLE_TIMING_TOKEN}(?:\\s+|$)`);
const TASK_TITLE_NON_ACTIVITY = new Set([
  '', 'it', 'this', 'that', 'anything', 'something', 'stuff', 'things', 'a thing', 'time', 'a time', 'good time', 'a good time',
  'window', 'my window', 'best window', 'my best window', 'next window', 'do', 'go', 'start', 'begin',
  'yes', 'no', 'ok', 'okay', 'sure', 'thanks', 'thank you', 'nothing', 'none', 'never mind', 'cancel', 'help', 'why', 'what',
]);

/** AURA-ASK-FIX-02 (F2) -- a window question that names no activity, no
 * exact clock time and no person is answered from the day's windows; with
 * any of those it stays on its ordinary path (review N4). */
function windowQuestionField(text: string, hasExactClock: boolean, personNameQuery: string | undefined): AskPanchangField | undefined {
  if (hasExactClock || personNameQuery || !WINDOW_QUESTION_RE.test(text) || findActivityIntent(text)) return undefined;
  return AVOID_QUESTION_RE.test(text) ? 'CAUTION_WINDOWS' : 'SUPPORTIVE_WINDOWS';
}

export function extractTaskTitle(text: string): string | undefined {
  let t = text.trim().toLowerCase().replace(/[?!.,;]+/g, ' ').replace(/:(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(TASK_TITLE_LEAD_RE, '');
  for (let guard = 0; guard < 8; guard++) {
    const next = t.replace(TASK_TITLE_TRAILING_TIMING_RE, '').replace(TASK_TITLE_LEADING_TIMING_RE, '').trim();
    if (next === t) break;
    t = next;
  }
  t = t.replace(/^(?:to|for)\s+/, '');
  t = t.replace(/^(?:do|start|begin|have|get|go for)\s+/, '');
  t = t.replace(/^(?:a|an|the|my|some)(?:\s+|$)/, '');
  t = t.replace(/\s+(?:to|for|at|on|by|in)$/, '').trim();
  if (TASK_TITLE_NON_ACTIVITY.has(t) || /^avoid (?:anything|something)\b/.test(t)) return undefined;
  // AURA-ASK-FIX-03 -- "with Rohini" names a person, not an activity.
  if (/^with\s+\S+(?:\s+\S+)?$/.test(t)) return undefined;
  if (t.length > 48 || t.split(' ').length > 6) return undefined;
  return t.charAt(0).toUpperCase() + t.slice(1);
}

// ============================================================
// Duration (brief section 21) -- extraction only; the actual default (when
// none is stated) comes from the catalog activity's own
// defaultDurationMinutes, resolved by the orchestrator, never invented here.
// ============================================================

function parseDurationMinutes(text: string): number | undefined {
  // "an hour" / "a hour" -- no leading digit, so checked before the
  // digit-anchored patterns below.
  if (/\b(an?)\s+hour\b/i.test(text) && !/\d\s*hours?/i.test(text)) return 60;

  const hourMinuteMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?)\s*(?:(\d+)\s*(?:minutes?|mins?))?/i);
  if (hourMinuteMatch) {
    const hours = Number(hourMinuteMatch[1]);
    const extraMinutes = hourMinuteMatch[2] ? Number(hourMinuteMatch[2]) : 0;
    return Math.round(hours * 60 + extraMinutes);
  }
  const minuteMatch = text.match(/(\d+)\s*(?:minutes?|mins?)/i);
  if (minuteMatch) return Number(minuteMatch[1]);
  return undefined;
}

// ============================================================
// Time preference (brief section 23) -- the exact same closed vocabulary
// TimingTimePreference already defines (ANY/MORNING/AFTERNOON/EVENING/
// NIGHT); no second range invented here, this only produces the enum tag.
// ============================================================

function parseTimePreference(text: string): AskTimePreference | undefined {
  if (/\bmorning\b/.test(text)) return 'MORNING';
  if (/\bafternoon\b/.test(text)) return 'AFTERNOON';
  if (/\b(evening)\b/.test(text)) return 'EVENING';
  if (/\bnight\b/.test(text)) return 'NIGHT';
  return undefined;
}

// ============================================================
// Exact clock time (Ask Aura Exact Clock-Time CHECK V1). ONLY 12-hour
// AM/PM forms are recognized -- "10 AM", "10:30am", "6 PM", "6:45pm" -- no
// 24-hour ("18:30") or fuzzy ("around 10", "noon") forms; this is
// deliberately the narrowest reliable slice, not a general clock parser.
//
// Distinguishes three outcomes, not just string | undefined, because a
// malformed explicit time ("13 PM", "10:60 AM") must never be treated the
// same as no time being supplied at all (brief section 11/59) -- ABSENT
// silently falls through to existing date-only/FIND behavior unchanged;
// INVALID must be caught by the caller and turned into a clarification,
// never a silent date-only search.
// ============================================================

export type AskExactClockParseResult =
  | { status: 'ABSENT' }
  | { status: 'INVALID' }
  | { status: 'VALID'; exactTime: string };

// Deliberately loose on hour/minute digit count (not `[01]\d` etc.) so a
// malformed value like "13" or "60" is CAPTURED, not silently unmatched --
// validity is checked in code below, not enforced by the regex itself.
const EXACT_CLOCK_RE = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i;

function parseExactClockTime(text: string): AskExactClockParseResult {
  const match = text.match(EXACT_CLOCK_RE);
  if (!match) return { status: 'ABSENT' };

  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  const meridiem = match[3].toLowerCase();
  // 12-hour clock: 1-12 for the hour (never 0, never 13+); 0-59 for the
  // minute. "0 AM"/"13 PM"/"10:60 AM" are all rejected here.
  if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return { status: 'INVALID' };

  const hour24 = meridiem === 'am' ? (hour === 12 ? 0 : hour) : hour === 12 ? 12 : hour + 12;
  return { status: 'VALID', exactTime: `${String(hour24).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

// The only AskHorizonPhrase values that name a single concrete local
// calendar date (never a multi-day RANGE like THIS_WEEKEND/NEXT_MONTH) --
// combining an exact clock with a range horizon is ambiguous ("10 AM" on
// WHICH day of the weekend?) and out of scope for V1 (brief section 21:
// "exact clock CHECK should only work with temporal forms already
// supported by parseHorizonPhrase/customDate... today/tomorrow/tonight/ISO
// custom date"). NOW is included since parseHorizonPhrase's "tonight"/
// "today"/(absent) branches already resolve to a single local date.
const EXACT_CLOCK_USABLE_HORIZONS: ReadonlySet<AskHorizonPhrase> = new Set(['NOW', 'TODAY', 'TOMORROW', 'CUSTOM_DATE']);

// ============================================================
// Natural calendar dates -- month-name ("September 20", "Sep 20th 2026")
// and weekday ("Friday", "next Friday") text (Ask Aura Absolute Date +
// Weekday Parsing V1), normalized into the SAME {horizonPhrase:
// 'CUSTOM_DATE', customDate: "YYYY-MM-DD"} representation ISO dates and
// parseHorizonPhrase already produce -- so every existing consumer
// (resolveHorizonToDateRange, the exact-clock machinery from PR #66,
// PANCHANG_QUERY's own customDate threading) picks these up for free with
// no changes of its own.
//
// Deliberately NOT folded into parseHorizonPhrase itself: parseFollowUpChange
// (below) also calls parseHorizonPhrase on a follow-up delta, and its
// existing "What about October?" / "What about Chennai?" mis-parses (falls
// through to the with-a-name fallback) must stay exactly as broken as
// before -- these new functions are only ever invoked from
// parseAskAuraRequest's own top-level field extraction, never from the
// follow-up path, so there is no way for this change to alter that
// behavior.
//
// Pure text + (now, timezone) -> date, no external date library: "today"
// is resolved in the Timing Location's own local calendar (never the
// server's UTC date) via getDatePartsInTimezone(), the same DST-aware
// helper PR #66 already established as the one acceptable way to do
// timezone-aware date/time conversion anywhere in this codebase.
// ============================================================

export type AskNaturalDateParseResult =
  | { status: 'ABSENT' }
  | { status: 'INVALID' }
  | { status: 'VALID'; customDate: string };

const MONTH_NAME_TO_NUMBER: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7,
  august: 8, september: 9, sept: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
// Longest-first: regex alternation takes the first branch that matches, not
// the longest, so "september" must be tried before its own prefix "sep".
const MONTH_NAME_PATTERN = Object.keys(MONTH_NAME_TO_NUMBER)
  .sort((a, b) => b.length - a.length)
  .join('|');
const MONTH_FIRST_DATE_RE = new RegExp(`\\b(${MONTH_NAME_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:\\s*,?\\s*(\\d{4})\\b)?`, 'i');
const DAY_FIRST_DATE_RE = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_NAME_PATTERN})\\b(?:\\s+(\\d{4})\\b)?`, 'i');

const WEEKDAY_NAME_TO_INDEX: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};
const WEEKDAY_NAME_PATTERN = Object.keys(WEEKDAY_NAME_TO_INDEX).join('|');
const WEEKDAY_DATE_RE = new RegExp(`\\b(?:(next|this)\\s+)?(${WEEKDAY_NAME_PATTERN})\\b`, 'i');

// A hyphen/"to"/"through"/"until" immediately following an otherwise-valid
// date match means the user actually asked for a RANGE ("September 20-25",
// "September 20 to September 25", "next Monday through Friday") --
// explicitly out of scope for V1 (brief section 30/55): never silently keep
// just the first date and drop the rest. The continuation can be a bare day
// number ("-25"), a weekday name ("through Friday"), or a full second
// month-name date ("to September 25"), so all three are checked.
const RANGE_CONTINUATION_RE = new RegExp(`^\\s*(-|to|through|until)\\s*(\\d|${WEEKDAY_NAME_PATTERN}|${MONTH_NAME_PATTERN})`, 'i');

// `month` is 1-12. Date.UTC's own "month" arg is 0-indexed, so passing
// `month` (not `month - 1`) directly represents the FOLLOWING month; day 0
// of that month rolls back to the last real day of the intended 1-12
// month. Correctly leap-year-aware for February via JS's own Gregorian
// calendar math -- no manual leap-year table needed.
function isValidCalendarDayForMonth(year: number, month: number, day: number): boolean {
  if (day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// The most days `month` (1-12) can ever have in ANY year -- 2000 is a
// leap year, so this correctly reports 29 for February. Used to reject a
// day that's invalid for every possible year (e.g. "April 31",
// "February 30") independent of which year ends up chosen.
function maxDaysInMonth(month: number): number {
  return new Date(Date.UTC(2000, month, 0)).getUTCDate();
}

function formatDateStr(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Smallest year >= localYear such that (year, month, day) is both a real
 * calendar date and on-or-after the Timing Location's local "today" (brief
 * section 12/13/35): a month/day that already passed this year rolls to
 * next year; an implicit February 29 in a non-leap year skips forward to
 * the next valid future leap day -- both handled by this same loop, no
 * separate leap-day special case. Today's own exact month/day resolves to
 * THIS year (same-day policy), never rolled forward. */
function resolveImplicitYear(localYear: number, localMonth: number, localDay: number, month: number, day: number): number {
  for (let year = localYear; year < localYear + 8; year++) {
    if (!isValidCalendarDayForMonth(year, month, day)) continue;
    const onOrAfterToday = year > localYear || month > localMonth || (month === localMonth && day >= localDay);
    if (onOrAfterToday) return year;
  }
  // Unreachable for any genuinely valid (month, day): every ordinary date
  // recurs every year, and Feb 29 recurs at least once every 8 years.
  return localYear + 8;
}

function parseMonthNameDate(text: string, now: Date, timezone: string | undefined): AskNaturalDateParseResult {
  if (!timezone) return { status: 'ABSENT' };

  const monthFirst = text.match(MONTH_FIRST_DATE_RE);
  const dayFirst = text.match(DAY_FIRST_DATE_RE);

  let monthToken: string;
  let dayToken: string;
  let yearToken: string | undefined;
  let matchEnd: number;
  if (monthFirst && (!dayFirst || (monthFirst.index ?? Infinity) <= (dayFirst.index ?? Infinity))) {
    monthToken = monthFirst[1];
    dayToken = monthFirst[2];
    yearToken = monthFirst[3];
    matchEnd = (monthFirst.index ?? 0) + monthFirst[0].length;
  } else if (dayFirst) {
    dayToken = dayFirst[1];
    monthToken = dayFirst[2];
    yearToken = dayFirst[3];
    matchEnd = (dayFirst.index ?? 0) + dayFirst[0].length;
  } else {
    return { status: 'ABSENT' };
  }

  if (RANGE_CONTINUATION_RE.test(text.slice(matchEnd))) return { status: 'INVALID' };

  const month = MONTH_NAME_TO_NUMBER[monthToken.toLowerCase()];
  const day = Number(dayToken);
  if (day > maxDaysInMonth(month)) return { status: 'INVALID' };

  if (yearToken) {
    // Explicit year always wins, even a past one -- preserved exactly,
    // never silently rolled forward (brief section 11/31); only rejected
    // if the resulting calendar date isn't real (e.g. "February 29 2027").
    const year = Number(yearToken);
    if (!isValidCalendarDayForMonth(year, month, day)) return { status: 'INVALID' };
    return { status: 'VALID', customDate: formatDateStr(year, month, day) };
  }

  const local = getDatePartsInTimezone(timezone, now);
  const year = resolveImplicitYear(local.year, local.month, local.day, month, day);
  return { status: 'VALID', customDate: formatDateStr(year, month, day) };
}

function parseWeekdayDate(text: string, now: Date, timezone: string | undefined): AskNaturalDateParseResult {
  if (!timezone) return { status: 'ABSENT' };

  const match = text.match(WEEKDAY_DATE_RE);
  if (!match) return { status: 'ABSENT' };

  const matchEnd = (match.index ?? 0) + match[0].length;
  if (RANGE_CONTINUATION_RE.test(text.slice(matchEnd))) return { status: 'INVALID' };

  const modifier = match[1]?.toLowerCase();
  const targetWeekday = WEEKDAY_NAME_TO_INDEX[match[2].toLowerCase()];
  const local = getDatePartsInTimezone(timezone, now);

  // "next Friday" = the Friday of the FOLLOWING calendar week (Sunday..
  // Saturday, matching getDatePartsInTimezone's own weekday convention and
  // resolveHorizonDayOffsets' existing weekend-boundary calculation in
  // dailyAssistant.ts) -- NOT merely the next chronological Friday: if
  // today is Friday, "next Friday" is 7 days away, not today. Bare/"this"
  // Friday = the upcoming occurrence INCLUDING today (brief section
  // 17/18/19) -- if today IS Friday, bare "Friday" means today.
  const offset = modifier === 'next'
    ? (7 - local.weekday) + targetWeekday
    : (targetWeekday - local.weekday + 7) % 7;

  const resultUtc = new Date(Date.UTC(local.year, local.month - 1, local.day + offset));
  return {
    status: 'VALID',
    customDate: formatDateStr(resultUtc.getUTCFullYear(), resultUtc.getUTCMonth() + 1, resultUtc.getUTCDate()),
  };
}

/** Tries month-name-date first, then weekday -- a sentence containing both
 * ("Friday, September 20") treats the more specific explicit date as the
 * intended one. Only ever called when parseHorizonPhrase itself found no
 * relative-phrase match, so this never competes with today/tomorrow/next
 * weekend/next month/etc. */
function parseNaturalCalendarDate(text: string, now: Date, timezone: string | undefined): AskNaturalDateParseResult {
  const monthResult = parseMonthNameDate(text, now, timezone);
  if (monthResult.status !== 'ABSENT') return monthResult;
  return parseWeekdayDate(text, now, timezone);
}

/** True when `dateStr` ("YYYY-MM-DD") names a Timing-Location-local date
 * strictly before today. Lexical comparison is safe/correct for two
 * zero-padded ISO date strings. Used to reject an explicit past date (Ask
 * Aura Absolute Date + Weekday Parsing V1 follow-up: neither the generic
 * Timing Search engine nor the Muhurtham engine has any "must be in the
 * future" guard of their own -- both will happily compute a real Panchang-
 * based score for a historical date and even offer a "Plan this" action for
 * it, since historical timing evaluation was never an intentional Ask Aura
 * capability, just an unguarded date passthrough). Deliberately NEVER
 * mutates the date -- callers that detect a past date must reject/clarify,
 * never silently roll it forward to a future year. */
function isPastLocalDate(dateStr: string, now: Date, timezone: string): boolean {
  return dateStr < getDatePartsInTimezone(timezone, now).dateStr;
}

// ============================================================
// Horizon phrase (brief section 22).
// ============================================================

function parseHorizonPhrase(text: string): { horizonPhrase?: AskHorizonPhrase; customDate?: string } {
  const isoDateMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoDateMatch) return { horizonPhrase: 'CUSTOM_DATE', customDate: isoDateMatch[1] };

  if (/\bnext weekend\b/.test(text)) return { horizonPhrase: 'NEXT_WEEKEND' };
  if (/\bthis weekend\b|\bweekend\b/.test(text)) return { horizonPhrase: 'THIS_WEEKEND' };
  if (/\bnext (7|seven) days\b/.test(text)) return { horizonPhrase: 'NEXT_7_DAYS' };
  if (/\bnext month\b/.test(text)) return { horizonPhrase: 'NEXT_MONTH' };
  if (/\bnext week\b/.test(text)) return { horizonPhrase: 'NEXT_7_DAYS' }; // see completion report: no separate ISO-week boundary implementation in V1
  if (/\bthis week\b/.test(text)) return { horizonPhrase: 'THIS_WEEK' };
  if (/\btomorrow\b/.test(text)) return { horizonPhrase: 'TOMORROW' };
  if (/\b(right now|now)\b/.test(text)) return { horizonPhrase: 'NOW' };
  if (/\btoday\b|\btonight\b/.test(text)) return { horizonPhrase: 'TODAY' };

  return { horizonPhrase: undefined };
}

// ============================================================
// Ask Aura V1 (#109) -- future-horizon routing boundary. TODAY/NOW/THIS_WEEK
// stay on the existing, unchanged TIMING_FIND path (Forward Planner is
// explicitly future-only -- #108's own boundary); TOMORROW/THIS_WEEKEND/
// NEXT_WEEKEND/NEXT_7_DAYS and a genuinely future CUSTOM_DATE route to
// FORWARD_PLAN instead. THIS_WEEK is deliberately excluded -- Forward
// Planner has no equivalent horizon and the brief does not ask for one; a
// "this week" request stays on the existing, unmodified TIMING_FIND
// behavior it already has today. A CUSTOM_DATE is only "future" when a
// timezone is available to compare against local "today" -- with no
// timezone, this conservatively stays on the existing TIMING_FIND path
// (never guesses), the same "no timezone -> leave existing behavior
// unchanged" convention this file already uses for past-date rejection.
// ============================================================

const FORWARD_PLAN_HORIZONS: ReadonlySet<AskHorizonPhrase> = new Set(['TOMORROW', 'THIS_WEEKEND', 'NEXT_WEEKEND', 'NEXT_7_DAYS']);

function isFutureHorizonForPlanning(horizonPhrase: AskHorizonPhrase | undefined, customDate: string | undefined, now: Date, timezone: string | undefined): boolean {
  if (horizonPhrase && FORWARD_PLAN_HORIZONS.has(horizonPhrase)) return true;
  if (horizonPhrase === 'CUSTOM_DATE' && customDate && timezone) {
    return customDate > getDatePartsInTimezone(timezone, now).dateStr;
  }
  return false;
}

// ============================================================
// Scope (brief section 14; owner+person pair grammar added by Ask Aura
// Richer SHARED Grammar V1).
// ============================================================

// Owner+other-person pair grammar -- "Priya and I" / "I and Priya" /
// "Priya and me" / "me and Priya" -- extracts ONLY the other person's name,
// never the pronoun. Deliberately a SINGLE word after/before "and", same
// bound as the existing "with X" pattern below (and for the identical
// reason: a greedy multi-word capture risks swallowing trailing activity/
// date words -- brief section 29's own required boundary test, "...for
// Priya and me to get married?" must extract "priya", never "priya and me
// to get married"). This single-word bound also naturally rejects a
// three-person list ("Priya, Alex and I") rather than silently picking one
// name (brief section 28): the comma right after "Priya" breaks the
// single-word match, so the whole pattern fails to match at that position
// and the text falls through to whatever it would otherwise resolve as
// (typically UNKNOWN), never a fabricated two-person guess.
const PAIR_GRAMMAR_RE = /\b([a-z][a-z'\-]*)\s+and\s+(?:i|me)\b|\b(?:i|me)\s+and\s+([a-z][a-z'\-]*)\b/i;

function parseScope(text: string): { scope?: AskAuraScope; personNameQuery?: string } {
  // Checked FIRST, before "for me"/"for us" below (brief section 17/18):
  // "for me and Priya" contains the literal substring "for me", and
  // without this precedence it would wrongly resolve PERSONAL instead of
  // SHARED -- explicit owner+other-person grammar must always win over the
  // standalone PERSONAL/SHARED-no-name checks, never rely on accidental
  // substring order.
  const pairMatch = text.match(PAIR_GRAMMAR_RE);
  if (pairMatch) {
    const name = (pairMatch[1] ?? pairMatch[2])?.trim();
    if (name) return { scope: 'SHARED', personNameQuery: name };
  }

  // "with Anna" / "with Anna and me" -- capture the name only; resolving it
  // against the owner's own SavedPeople list happens server-side.
  // Deliberately a SINGLE word -- most real names in this app's own examples
  // are one first name ("Anna"), and a greedy two-word capture risks
  // swallowing a following stopword ("with Anna this weekend" -> "anna
  // this"). A two-word name is out of scope for V1's deterministic parser.
  //
  // Checked BEFORE the no-name SHARED markers below ("for us"/"together"/
  // "our wedding") so a request that combines both -- "our wedding with
  // Priya" -- resolves the explicitly given name, rather than the earlier
  // no-name clause returning first and discarding it (Ask Aura Richer
  // SHARED Grammar V1's fail-closed follow-up: this composition is exactly
  // what distinguishes "a name IS available, proceed normally" from "no
  // name at all, fail closed" below).
  const withMatch = text.match(/\bwith ([a-z][a-z'\-]*)\b/i);
  if (withMatch) {
    const name = withMatch[1].trim();
    // "with someone" / "with anyone" / "with a friend" are NOT names -- treat
    // as an unresolved SHARED request (the orchestrator asks who, rather
    // than trying to look up the literal word "someone").
    if (/^(someone|anyone|a friend|my partner|my wife|my husband|them|him|her)$/i.test(name)) {
      return { scope: 'SHARED' };
    }
    return { scope: 'SHARED', personNameQuery: name };
  }

  // "for us" / "together" / "our wedding" / "our marriage" -- all three
  // collapse to the SAME no-name SHARED shape (Ask Aura Richer SHARED
  // Grammar V1): there is no deterministic mechanism anywhere in this
  // codebase to know WHICH SavedPerson the request refers to, so this can
  // never resolve a personNameQuery on its own. "our wedding"/"our
  // marriage" is deliberately narrow (only these two nouns, not a
  // generalized "our <activity>" pattern). See the fail-closed guard in
  // parseAskAuraRequest below (scope === 'SHARED' && !personNameQuery for
  // an executable timing request -> clarification) -- a single shared
  // invariant covering all three phrasings, rather than three separate
  // phrase-specific guards.
  if (/\bfor us\b|\btogether\b|\bour\s+(wedding|marriage)\b/.test(text)) return { scope: 'SHARED' };
  if (/\bfor me\b/.test(text)) return { scope: 'PERSONAL' };

  return {};
}

// ============================================================
// Explicit Event Location (Ask Aura Event Location V1) -- text EXTRACTION
// ONLY (brief section 5): this function never imports apps/web/lib/cities,
// never resolves coordinates/timezone, never knows CITY_OPTIONS -- pure
// regex over the prompt text, matching this file's own I/O-free
// architecture rule (see the file-level doc comment). Resolution against
// the actual supported-city list is an I/O-adjacent lookup that belongs
// entirely in apps/web (askAuraOrchestrator.ts's resolveEventLocationQuery).
//
// V1 grammar is deliberately just "in <location>" (brief section 6) -- "at
// <location>" is intentionally NOT supported, since "at" is already
// meaningful for an exact clock time ("at 10 AM") and overloading it would
// create a real grammar collision with EXACT_CLOCK_RE above.
//
// Bounded, non-greedy multi-word capture (brief section 7/8): the lazy
// `[a-z\s'-]*?` only grows as far as the lookahead forces it to, so it
// stops at the FIRST existing temporal/scope keyword this parser already
// assigns meaning to (next/this/tomorrow/today/tonight/on/at/for/with/
// and), at punctuation, or at end of input -- "in Chennai next Friday"
// extracts "chennai", never "chennai next friday"; "in New Delhi tomorrow"
// extracts "new delhi", preserving the multi-word city name.
// ============================================================

const LOCATION_QUERY_RE = /\bin\s+([a-z][a-z\s'-]*?)(?=\s+(?:next|this|tomorrow|today|tonight|on|at|for|with|and)\b|[.,!?;:]|$)/i;

export function extractLocationQuery(rawText: string): string | undefined {
  const match = rawText.toLowerCase().match(LOCATION_QUERY_RE);
  if (!match) return undefined;
  const candidate = match[1].trim();
  return candidate || undefined;
}

// ============================================================
// Panchang term glossary keys (brief section 12) -- just enough to detect
// "what is <term>" as an EXPLAIN intent vs a QUERY; the actual explanation
// text lives in the orchestrator's small presentation-layer knowledge map.
// ============================================================

const PANCHANG_EXPLAIN_TERMS = [
  'rohini', 'ashwini', 'bharani', 'krittika', 'mrigashira', 'ardra', 'punarvasu', 'pushya', 'ashlesha',
  'magha', 'purva phalguni', 'uttara phalguni', 'hasta', 'chitra', 'swati', 'vishakha', 'anuradha', 'jyeshtha',
  'mula', 'purva ashadha', 'uttara ashadha', 'shravana', 'dhanishta', 'shatabhisha', 'purva bhadrapada',
  'uttara bhadrapada', 'revati',
  'rahu kalam', 'yamagandam', 'yama gandam', 'gulika kalam', 'gulika', 'abhijit muhurta', 'abhijit',
  'brahma muhurta', 'brahma',
  'tithi', 'nakshatra', 'yoga', 'karana', 'vara', 'muhurta', 'muhurtham', 'panchang', 'panchanga',
];

function matchPanchangField(text: string): AskPanchangField | undefined {
  if (/rahu\s*kalam/.test(text)) return 'RAHU_KALAM';
  if (/yama\s*gandam|\byama\b/.test(text)) return 'YAMA';
  if (/gulika/.test(text)) return 'GULIKA';
  if (/abhijit/.test(text)) return 'ABHIJIT';
  if (/brahma/.test(text)) return 'BRAHMA';
  if (/nakshatra/.test(text)) return 'NAKSHATRA';
  if (/\btithi\b/.test(text)) return 'TITHI';
  if (/\byoga\b/.test(text)) return 'YOGA';
  if (/\bkarana\b/.test(text)) return 'KARANA';
  if (/\bvara\b|\bweekday\b/.test(text)) return 'VARA';
  return undefined;
}

// ============================================================
// Follow-up detection (brief section 15/16) -- deterministic short-phrase
// matching only, never free conversation.
// ============================================================

function detectFollowUp(text: string): AskFollowUpKind | undefined {
  if (/^why\??$/.test(text) || /^why (is that|not)\??$/.test(text)) return 'WHY';
  if (/\bother times?\b|\bother options?\b|\balternatives?\b|\bwhat else\b/.test(text)) return 'OTHER_TIMES';
  if (/^plan it\.?$/.test(text) || /^plan this\.?$/.test(text)) return 'PLAN_IT';
  return undefined;
}

// ============================================================
// Intent classification (brief section 5) -- precedence, documented in
// order. A LOW-confidence UNKNOWN never fabricates an activity/intent.
// ============================================================

const GOOD_RIGHT_NOW_RE = /\b(what should i do|what can i do)\b.*\b(now|right now)?\b|^what should i do\??$|^what can i do( right now)?\??$|\bwhat's good (to do )?right now\b/;
const CHECK_VERB_RE = /\b(can i|should i|is it (ok|okay|good|fine) to|is now (a )?good time|is this a good time)\b/;
// "when should i" only matches when "i" is the word literally adjacent to
// "should" -- true for "when should I and Priya..." (a genuine substring
// hit) but NOT for "when should Priya and I...", "when should me and
// Priya...", "when should Priya and me..." (Ask Aura Richer SHARED
// Grammar V1's own required matrix, brief section 6/35). The two extra
// alternatives below cover exactly those three remaining pair orderings,
// bounded to a single word for the other person's name (same convention
// PAIR_GRAMMAR_RE uses) so this never spans an unrelated, much longer
// sentence or silently picks a name out of a longer list.
// Ask Aura V1 (#109) -- widened from `(the )?best time` to also accept "a
// good time"/"a great time"/"the best time" (the phrasing brief item 18/44's
// own "When is a good time tomorrow for workout?" example actually uses,
// which the original pattern's literal "best time" requirement missed
// entirely). Narrow, targeted addition -- every previously-matching phrase
// still matches unchanged.
const FIND_VERB_RE = /\bwhen should i\b|\bwhen should [a-z][a-z'\-]*\s+and\s+(?:i|me)\b|\bwhen should me\s+and\s+[a-z][a-z'\-]*\b|\bwhen('s| is) (a |the )?(good|great|best) time\b|\bbest time (for|to)\b|\bwhen can i\b|\bfind (a|the best) time\b/;
const COMPARE_VERB_RE = /\bwhich is better\b|\bcompare\b.*\btimes?\b|\b(this|that) time or\b/;
// Ask Aura V1 (#109) -- "what should I focus on today?" / "what's best for
// me today?" / "what should I prioritize today?" / "what are my best
// activities today?" -- general personal-guidance questions, distinguished
// from GOOD_RIGHT_NOW_RE's own "what should i do" (no explicit "today")
// by requiring the literal word "today" to be present. Checked BEFORE
// GOOD_RIGHT_NOW_RE (step 4) so "What should I do today?" -- which would
// otherwise also match GOOD_RIGHT_NOW_RE's own overly permissive first
// alternative -- resolves to the more specific TODAY_GUIDANCE instead.
// AURA-ASK-FIX-02 (F2) -- see step 3.6.
const AVOID_QUESTION_RE = /\bavoid\b/;
// "...(window|time)" must not continue with "to/for <something>": "What is
// the best time to plant tomatoes" is a FIND for that activity (review B1).
const WINDOW_QUESTION_RE = /\bwhat(?:'s| is) (?:my|the|today's|today'?s) (?:best|next good|good|next) (?:window|time)\b(?!(?:\s+(?:today|tomorrow|tonight|now))?\s+(?:to|for)\b)|\bwhen(?:'s| is) (?:my |the )?next (?:good )?window\b|\b(?:should|do) i (?:need to )?avoid (?:anything|something)\b|\bwhat should i avoid\b|\banything (?:i should|to) avoid\b/;
const TODAY_GUIDANCE_RE = /\b(what should i (focus on|prioritize|do)|what'?s best for me|what are my best activities)\b.*\btoday\b/;
// "auspicious" allows up to ~3 intervening words before date/time/day (Ask
// Aura Marriage Muhurtham Routing V1) so a named activity between the two
// -- "an auspicious WEDDING date" -- still matches; the original pattern
// only matched them directly adjacent ("an auspicious date"). Bounded
// (not `.*`) so this never spans an unrelated, much longer sentence.
const MUHURTHAM_SEARCH_RE = /\bgood dates?\b|\bauspicious\b(?:\s+\w+){0,3}\s+(date|time|day)s?\b|\bfavorable dates?\b|\bmuhurtham\b|\bmuhurta\b(?!\s*bala)/;
// Ask Aura V1 (#109) -- fix for a pre-existing bug: the bare `when is`
// alternative used to fire unconditionally, so "When is a good time
// tomorrow for workout?" (a timing question, no Panchang vocabulary at
// all) was misrouted to a full Panchang dump before FIND_VERB_RE ever got
// a chance to run. The negative lookahead excludes exactly the "good/
// great/best time" phrasing FIND_VERB_RE now owns (see above) -- every
// genuine Panchang "when is" question (Rahu Kalam, a nakshatra/tithi/
// yoga/karana/vara, a named term) is completely unaffected, since none of
// them are immediately followed by "(a/the) good/great/best time".
const PANCHANG_QUERY_RE =
  /\bwhen is\b(?!\s+(?:a|the)?\s*(?:good|great|best|supportive|workable)\s+(?:time|day|date)\b)|\bwhat('s| is) (today|tomorrow)'?s? panchang\b|\bwhat('s| is) (today|tomorrow)'?s? (nakshatra|tithi|yoga|karana|vara)\b|\brahu kalam\b|\byamagandam\b|\bgulika kalam\b/;
// Ask Aura Bare Ceremonial "Best Date" Routing follow-up: a bare
// short phrase asking for a "best/good/auspicious/favorable
// date/time/day" -- e.g. "Best marriage date." -- with no find/check
// verb and no adjacency to MUHURTHAM_SEARCH_RE's own direct patterns
// above. Bounded (not `.*`), same style as MUHURTHAM_SEARCH_RE's own
// "auspicious ... date" widening, so this never spans an unrelated,
// much longer sentence. Used ONLY as a narrow, capability-gated guard
// immediately before the generic bare-activity PLAN_OPEN fallback (see
// step 8b below) -- never checked this early in the precedence chain.
const CEREMONIAL_BEST_DATE_RE = /\b(best|good|auspicious|favorable)\b(?:\s+\w+){0,3}\s+(dates?|times?|days?)\b/;
// Ask Aura V1 (#109) -- out-of-domain fortune-telling phrasing ("Who will I
// marry?", "Will I get promoted?"), used ONLY to guard step 9's bare-
// activity PLAN_OPEN fallback (see its own doc comment) -- never checked
// anywhere earlier, so it can never suppress a genuinely more specific,
// higher-precedence match.
const FORTUNE_TELLING_RE = /\b(will i|who will i|when will i|am i going to)\b/;

export interface AskAuraParseContext {
  now: Date;
  /** IANA timezone (e.g. "Asia/Kolkata") for the Timing Location this
   * request should be interpreted against (Ask Aura Absolute Date +
   * Weekday Parsing V1) -- required to resolve a bare weekday ("Friday")
   * or an implicit-year month/day ("September 20") to a concrete date,
   * since "today" depends on where the user's Timing Location actually is,
   * never the server's own clock/zone. Optional only so callers that never
   * exercise natural-date parsing don't need to supply it; when absent,
   * month-name/weekday text is simply left unparsed (the same
   * no-match/ABSENT behavior as before this field existed) rather than
   * guessing a timezone. */
  timezone?: string;
  /** The prior turn's parsed request, if this looks like a follow-up
   * (brief section 15) -- used to fill in unstated fields (activity,
   * date, scope) rather than re-asking. */
  previous?: ParsedAskAuraRequest;
}

// ---------------------------------------------------------------------------
// UX-01 F1 -- non-timing topics.
//
// The timing parser below treats any "should I ..." as a timing CHECK, so
// "What colour car should I buy?" used to get "You can." plus a timing
// window. These questions ask WHAT to choose, not WHEN, so they are
// classified first. A genuine timing signal ("when", "best time", "which
// day", "is today good ...", Muhurtham) always wins and leaves the request
// to the timing parser unchanged, so mixed questions like "When should I
// buy a car?" or "Best time to wear new clothes?" keep their timing route.
// Pure and deterministic; no catalog activity is about clothing or colour.
// ---------------------------------------------------------------------------

export type NonTimingTopic = 'CLOTHING' | 'COLOUR_FOR_ME' | 'GEMSTONE' | 'COLOUR_OF_OBJECT' | 'PURCHASE_CHOICE' | 'LUCKY';

/** Personal Style Guidance -- request facts carried on STYLE_QUESTION (enums only, never the prompt text). */
export type StyleOccasionHint = 'INTERVIEW' | 'BUSINESS_MEETING' | 'WEDDING_GUEST' | 'TRAVEL' | 'EVERYDAY';
export type StyleDayHint =
  | { kind: 'TODAY' }
  | { kind: 'TOMORROW' }
  | { kind: 'DATE'; date: string }
  | { kind: 'WEEKDAY'; weekday: number }
  | { kind: 'RANGE' }
  | { kind: 'UNSPECIFIED' };

const GEM_RE = /\b(gem|gems|gemstone|gemstones|ratna|ratnas|navaratna|birthstone|birthstones)\b|\bwhich stone\b|\bwhat stone\b/;
const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function detectStyleOccasion(text: string): StyleOccasionHint {
  const t = text.toLowerCase();
  if (/\binterview(s)?\b/.test(t)) return 'INTERVIEW';
  if (/\b(business meeting|client meeting|work meeting|meeting|presentation|conference)\b/.test(t)) return 'BUSINESS_MEETING';
  if (/\b(wedding|marriage|reception|sangeet|mehendi|engagement)\b/.test(t)) return 'WEDDING_GUEST';
  if (/\b(travel|travelling|traveling|trip|journey|flight|vacation|holiday)\b/.test(t)) return 'TRAVEL';
  return 'EVERYDAY';
}

export function detectStatedPreference(text: string): boolean {
  return /\b(i('ll| will) be wearing|i('m| am) wearing|i don'?t wear|i do not wear|i prefer|dress code)\b/.test(text.toLowerCase());
}

export function detectStyleDay(text: string): StyleDayHint {
  const t = text.toLowerCase();
  const { horizonPhrase, customDate } = parseHorizonPhrase(t);
  if (horizonPhrase === 'CUSTOM_DATE' && customDate) return { kind: 'DATE', date: customDate };
  if (horizonPhrase === 'TOMORROW') return { kind: 'TOMORROW' };
  if (horizonPhrase === 'TODAY' || horizonPhrase === 'NOW') return { kind: 'TODAY' };
  if (horizonPhrase) return { kind: 'RANGE' };
  const wd = WEEKDAY_NAMES.findIndex((n) => new RegExp(`\\b${n}\\b`).test(t));
  if (wd >= 0) return { kind: 'WEEKDAY', weekday: wd };
  return { kind: 'UNSPECIFIED' };
}

// "when" counts only when it asks for a time: at the start, before an
// auxiliary ("when should/can/is ..."), or as "and when" / a trailing
// "when?". A subordinate clause ("what should I wear when I meet my boss")
// is not a timing question (verification D2).
const TIMING_SIGNAL_RE =
  /^when\b|\bwhen (should|shall|can|could|is|are|will|would|do|does|to|would be)\b|\bwhen (i|we|you) (should|shall|can|could|will|would|need|might|ought)\b|\b(tell me|know|knowing|wondering|wonder|let me know|ask|asking|find out)\s+when\b|\band when\b|\bwhen( exactly| then| please)?\s*\??\s*$|\b(good|best|right|auspicious|favou?rable|suitable)\s+(time|times|day|days|date|dates|moment|hour|window)\b|\bmuhurt\w*\b|\b(what|which) (time|day|date|week|month|year|hour)s?\b|\b(at|on|in) what (time|hour|day|date|week|month|year)\b|\b(is|would|will) (it|now|today|tomorrow|tonight|this (morning|afternoon|evening|week|weekend|month)|(mon|tues|wednes|thurs|fri|satur|sun)day) (be )?(a )?(good|ok|okay|fine|right|auspicious)\b|\bis (now|this) a good time\b/;
// Text removed before looking for a timing signal (verification D3/D4):
// quoted phrases, negated timing cues, and -- only in clothing / colour /
// choice questions -- an incidental timing noun after a preposition
// ("wear on the auspicious day", "for my wedding muhurtham").
// Double quotes only (single quotes are usually apostrophes: "what's",
// "sister's"), and only SHORT fragments with no question mark -- a whole
// question typed inside quotes is still the request (verification N1).
const QUOTED_RE = /"[^"?]{1,20}"|“[^”?]{1,20}”/g;
const NEGATED_TIMING_RE =
  /\b(not asking|not looking for|i'?m not asking|don'?t (tell me|want|need)|do not (tell me|want|need)|no need for|without)\s+(a |the |any |about )?(best |good |right )?(when|time|timing|date|day|muhurt\w*)\b/g;
// "for/on <...> <auspicious|good|...> <day|...>" or "... muhurtham" -- the
// occasion the clothing/purchase is for. Stripped only when it comes AFTER
// the wear/buy/colour word and is not itself the thing being sought (not
// followed by "to <verb>" or a horizon word) -- verification N2.
const INCIDENTAL_TIMING_NOUN_RE =
  /\b(for|on)\s+(the |a |an |my |our |this |that |your |their )?([a-z]+ ){0,2}(muhurt\w*|(auspicious|good|best|right|favou?rable|suitable) (time|day|date|moment|hour|occasion))\b(?!\s+(to|next|this|tomorrow|today|tonight|in|later|soon)\b)/g;
const CHOICE_VERB_RE = /\b(wear|wearing|put on|outfit|attire|dressed|clothes|clothing|colou?rs?|buy|get|choose|pick|purchase|order|gift)\b/;

// UX-P1-A (F1 limitations M1/M2) -- a timing word inside a STATED occasion is not a timing request.
// M1: "I know when the wedding is, what should I wear?" -- a declarative "I/we (already) know when ..." clause
//     (never "do we know when", "want to know when"), and a "when we/you can ..." clause that comes AFTER the
//     clothing / choice word ("What should I wear when we can finally meet?").
// M2: "On my wedding muhurtham, what should I wear?" -- a FRONTED "on/for <occasion> muhurtham / auspicious day"
//     phrase (stripIncidentalTimingNouns only strips it after the choice word).
// Genuine timing requests keep their route: "I want to know when I should wear red", "Tell me when I can wear
// my new saree", "When can we meet, and what should I wear?" (asserted in askAuraF1NonTimingIntent.test.ts).
// Review B2 (#443): a stated clause ends at punctuation OR at a conjunction / new question word, so a genuine
// timing question later in the sentence ("I know when the wedding is but when should I wear red?") survives.
// Review R3 (#443): a STATED clause is a declarative "I/we (already) know when ..." -- never one introduced by a
// question or request word: an auxiliary or modal ("Do we", "Can I", "May I", "Could I", "Would I") or an
// infinitive "to" ("I want to know when", "I'd like to know when"). Any other opener ("Now that", "Actually",
// "Since", a dash, a quote) leaves it a stated occasion.
const STATED_KNOW_WHEN_RE = /(?<!\b(do|does|did|don'?t|doesn'?t|didn'?t|to|can|can'?t|could|couldn'?t|may|might|would|wouldn'?t|will|won'?t|shall|should|shouldn'?t|must)\s)\b(i|we) (already )?know when\b(?:(?!\s(?:but|so|and|yet|then|when|which|what|where|whether|how)\b)[^,.;?!])*/g;
const FRONTED_OCCASION_RE =
  /^\s*(for|on)\s+(the |a |an |my |our |this |that |your |their )?([a-z]+ ){0,2}(muhurt\w*|(auspicious|good|best|right|favou?rable|suitable) (time|day|date|moment|hour|occasion))\b(?!\s+(to|next|this|tomorrow|today|tonight|in|later|soon)\b)\s*,?/;
const TRAILING_WHEN_CLAUSE_RE = /\bwhen (i|we|you|they) (can|could|will|would|finally|get to|are able to)\b(?:(?!\s(?:but|so|and|yet|then|when|which|what|where|whether|how)\b)[^,.;?!])*/g;

// Review R3 (#443): intent precedence -- an EXPLICIT request to be told a time, anywhere outside a stated clause,
// keeps the timing route; occasion / "when we can" stripping never removes it. Three shapes:
//   a knowledge / request verb governing "when" ("know when", "tell me when", "let us know when", "find out when"),
//   or a direct, inverted when-question ("when is a good time", "when should I", "when can we").
// R3 delta review F1: every shape is deliberately a subset of TIMING_SIGNAL_RE's own signals, so precedence can only
// ever restore main's timing route -- never add one ("Remind me when the wedding is" stays a style question).
// ("let us know when" is covered by "know when".)
const EXPLICIT_TIMING_REQUEST_RE =
  /\b(know|knowing|find out|wondering|wonder|ask|asking)\s+when\b|\b(tell me|let me know)\s+when\b|\bwhen (should|shall|can|could|is|are|will|would|do|does)\b/;

/** M1/M2: removes stated-occasion clauses. Returns null when an explicit timing request must keep its timing route. */
function stripStatedOccasionClauses(text: string): string | null {
  let t = text.replace(STATED_KNOW_WHEN_RE, ' ');
  if (EXPLICIT_TIMING_REQUEST_RE.test(t)) return null;
  t = t.replace(FRONTED_OCCASION_RE, ' ');
  const verb = CHOICE_VERB_RE.exec(t);
  if (verb) {
    const cut = verb.index + verb[0].length;
    t = t.slice(0, cut) + t.slice(cut).replace(TRAILING_WHEN_CLAUSE_RE, ' ');
  }
  return t;
}

function stripIncidentalTimingNouns(text: string): string {
  const verb = CHOICE_VERB_RE.exec(text);
  if (!verb) return text;
  const cut = verb.index + verb[0].length;
  return text.slice(0, cut) + text.slice(cut).replace(INCIDENTAL_TIMING_NOUN_RE, ' ');
}
const WEAR_RE = /\bwear(ing)?\b|\bput on\b|\b(outfit|outfits|attire|dress code|dress up|dressed|clothes|clothing)\b/;
const COLOUR_RE = /\bcolou?rs?\b/;
const COLOUR_SELECTION_RE = /^(what|which)\b|\b(what|which|best|right|good|favou?rable) colou?rs?\b/;
const COLOURED_OBJECT_RE = /\b(car|cars|bike|scooter|vehicle|room|rooms|house|home|wall|walls|door|kitchen|office|phone|paint|painting|furniture|sofa|curtains?)\b/;
const PURCHASE_CHOICE_RE =
  /\b(what|which)\b[^?.!]*\b(should|could|shall) (i|we) (buy|get|choose|pick|purchase|order|gift)\b|\b(what|which)\b[^?.!]*\bto (buy|get|choose|pick|purchase|order|gift)\b|\bwhat (car|phone|brand|model|stock|stocks|shares|gold|jewell?ery|saree|sari) should\b/;
const LUCKY_RE = /\b(lucky|unlucky|luckiest)\b/;

/** Returns the non-timing topic of a request, or null when it is (or may be) a timing question. */
export function classifyNonTimingTopic(text: string): { intent: 'STYLE_QUESTION' | 'OUT_OF_SCOPE'; topic: NonTimingTopic } | null {
  // Review N1 (#443): typographic apostrophes behave like straight ones ("Don’t we know when…").
  const t = text.trim().toLowerCase().replace(/[\u2018\u2019]/g, "'");
  if (!t) return null;
  // Personal Style Guidance adds gemstone questions to the choice-shaped set
  // (education reply only); everything else is the verified F1 classifier.
  const choiceShaped = WEAR_RE.test(t) || COLOUR_RE.test(t) || PURCHASE_CHOICE_RE.test(t) || LUCKY_RE.test(t) || GEM_RE.test(t);
  // Only choice-shaped requests are ever intercepted, so every other prompt
  // reaches the timing parser exactly as before (timing parity).
  if (!choiceShaped) return null;
  let forTiming = t.replace(QUOTED_RE, ' ').replace(NEGATED_TIMING_RE, ' ');
  const withoutStated = stripStatedOccasionClauses(forTiming);
  if (withoutStated === null) return null;
  forTiming = stripIncidentalTimingNouns(withoutStated).replace(/\s+/g, ' ').trim();
  if (TIMING_SIGNAL_RE.test(forTiming)) return null;
  if (GEM_RE.test(t) && !PURCHASE_CHOICE_RE.test(t)) return { intent: 'STYLE_QUESTION', topic: 'GEMSTONE' };
  if (WEAR_RE.test(t)) return { intent: 'STYLE_QUESTION', topic: 'CLOTHING' };
  if (COLOUR_RE.test(t) && (COLOUR_SELECTION_RE.test(t) || LUCKY_RE.test(t))) {
    return COLOURED_OBJECT_RE.test(t) || PURCHASE_CHOICE_RE.test(t)
      ? { intent: 'OUT_OF_SCOPE', topic: 'COLOUR_OF_OBJECT' }
      : { intent: 'STYLE_QUESTION', topic: 'COLOUR_FOR_ME' };
  }
  if (LUCKY_RE.test(t)) return { intent: 'OUT_OF_SCOPE', topic: 'LUCKY' };
  if (PURCHASE_CHOICE_RE.test(t)) return { intent: 'OUT_OF_SCOPE', topic: 'PURCHASE_CHOICE' };
  return null;
}

// ============================================================
// AURA-ASK-FIX-01 -- guided workflows and slot filling.
//
// Root cause of the Production fallback loop: Ask Aura's own CLARIFICATION
// options ("Find a time", "Check a time", "Ask about Panchang", "Try
// General instead", a person's name) are sent back verbatim as the next
// prompt, and none of them parsed to anything actionable -- "Check a time"
// and "Ask about Panchang" were UNKNOWN (the same fallback again) and
// "Find a time" became a free-text task called "find a time". The
// starters below are recognised explicitly, and a reply to a pending
// workflow question fills that workflow's missing detail.
// ============================================================

function normalizeShortReply(text: string): string {
  return text.replace(/[.!?]+$/, '').replace(/\s+/g, ' ').trim();
}

function parseStarter(text: string): ParsedAskAuraRequest | null {
  const t = normalizeShortReply(text);
  if (/^find (a|the best) time$/.test(t)) return { intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'ACTIVITY', scope: 'GENERAL' };
  if (/^check (a|the) time$/.test(t)) return { intent: 'TIMING_CHECK', confidence: 'HIGH', awaiting: 'ACTIVITY', scope: 'GENERAL' };
  if (/^ask about (the |today'?s )?panchang(am|a)?$/.test(t)) {
    return { intent: 'PANCHANG_QUERY', confidence: 'HIGH', panchangField: 'FULL', horizonPhrase: 'TODAY' };
  }
  return null;
}

/** Replies that are never a person's name in the PERSON slot. */
const PERSON_REPLY_NON_NAME_RE = /^(yes|yeah|yep|no|nope|ok|okay|sure|hmm+|thanks|thank you|cancel|stop|never mind|nevermind|start over|what|why|when|how|who|where|other|plan|and)\b/;

const ACTIVITY_INTENTS: ReadonlySet<AskAuraIntent> = new Set(['TIMING_FIND', 'TIMING_CHECK', 'FORWARD_PLAN', 'TIMING_COMPARE', 'PLAN_OPEN']);
const AFFIRMATIVE_RE = /^(yes|yeah|yep|sure|ok|okay|please|go ahead)\b/;

/** A reply that is itself a complete, actionable request wins over the
 * pending workflow (the user changed their mind or asked in full). A
 * timing intent only counts when it resolved a real catalog activity --
 * never a free-text title made of the reply's date/time words. */
// AURA-ASK-FIX-02 (F2) -- replies to "which activity?" that are not an
// activity: acknowledgements, refusals, greetings, requests to choose, and
// questions (review B1). A person reference is not an activity either.
// Two lists (review B7/N6): words that never start an activity reject the
// reply by PREFIX ("yes please", "no idea", "something fun"); words that can
// start one ("stop smoking", "fine dining", "help mom move", "any errands",
// "later shift") reject only as the WHOLE reply. do/is/can/... are question
// words only before a pronoun ("do laundry" is an activity).
const NON_ACTIVITY_REPLY_RE = new RegExp(
  [
    "^(?:yes|yeah|yep|yup|no|nope|nah|ok|okay|sure|thanks|thank you|idk|dunno|i don'?t know|don'?t know|doesn'?t matter|not|never|none|nothing|anything|something|whatever|hello|hi|hey|never mind|nevermind|surprise me|you choose|you pick|you decide|your choice|your call|up to you|let me think|the usual|same|maybe|please|go ahead|tell me|show me|i need|help me|start over|cancel|good morning|good night|good evening|good afternoon|how are you)(?=\\s|$)",
    "^(?:fine|stop|help|any|later|usual|hmm+|um+|uh+|lol|good|great|cool|nice|anytime|whenever|other|any (?:activity|time|thing|one|of them|idea)|fine thanks|fine thank you|stop it|later then|sounds good|got it|alright|all right|perfect|awesome|all good|that works|k+|thx|ty|np|great thanks|perfect thanks|wait|hold on|one sec|forget it|skip|next|back|again|repeat|huh|done|finished|exit|quit|menu|options|show options|list|others|other one|you tell me|(?:i )?don'?t care|beats me|i guess|guess so|let'?s go)$",
    '^(?:what|why|when|how|who|where|which)\\b',
    '^(?:is|are|am|do|does|did|can|could|should|would|will)\\s+(?:i|you|we|it|this|that|there|they)\\b',
    '\\b(?:what|how) about\\b',
    '^with\\b',
  ].join('|')
);
// Words parseScope can read as a "person" that are not one (review N4).
const NOT_A_PERSON_NAME = new Set(['a', 'an', 'the', 'my', 'our', 'your', 'his', 'her', 'their', 'friends', 'family', 'team', 'the team', 'colleagues', 'kids', 'client', 'clients', 'a client', 'someone', 'somebody', 'everyone']);

/** The Forward Planner plans catalog activities for the user alone. */
function forwardPlanEligible(request: ParsedAskAuraRequest): boolean {
  return Boolean(request.activityId) && !request.personNameQuery && request.scope !== 'SHARED';
}
const PERSON_ONLY_REPLY_RE = /^(?:my )?(?:mom|mum|mother|dad|father|parents|wife|husband|partner|spouse|son|daughter|kids|children|brother|sister|friend|friends|boss|family|grandma|grandpa)$/;

/** The free-text activity a reply to "which activity?" names, or undefined.
 * A full request the parser itself read as one ("Can I do my taxes?") gives
 * its own extracted title; otherwise only a short phrase that is not a
 * question, an acknowledgement, a choice handed back, or a person counts
 * ("taxes", "pottery"). */
function freeTextActivityAnswer(text: string, fresh: ParsedAskAuraRequest, personNameQuery: string | undefined): string | undefined {
  // "pottery with Rohini": the person is carried separately, never part of the title.
  const withoutPerson = personNameQuery ? text.replace(/\s+with\s+.*$/, '') : text;
  if (fresh.confidence === 'HIGH' && fresh.taskTitle && !fresh.awaiting && (fresh.intent === 'TIMING_FIND' || fresh.intent === 'TIMING_CHECK' || fresh.intent === 'FORWARD_PLAN')) {
    return extractTaskTitle(withoutPerson);
  }
  const reply = normalizeShortReply(withoutPerson);
  if (/\?/.test(text) || detectFollowUp(reply) || reply.split(/\s+/).length > 6) return undefined;
  if (NON_ACTIVITY_REPLY_RE.test(reply) || PERSON_ONLY_REPLY_RE.test(reply)) return undefined;
  return extractTaskTitle(reply);
}

/** AURA-ASK-FIX-03 -- a free-text answer to "which activity?" that is only
 * a person already in this conversation is not an activity:
 *  - the person just declined with "Try General instead": "Rohini" or
 *    "with Rohini" is no activity, and a leading name is taken out
 *    ("Rohini pottery" -> "Pottery"). A name later in the phrase is part of
 *    the activity and is kept ("call Rohini" stays "Call rohini").
 *  - the person the request is already shared with: only the bare name is
 *    rejected.
 * Names are matched literally (never as a pattern). */
function withoutNamedPerson(title: string | undefined, declined: string | undefined, sharedWith: string | undefined): string | undefined {
  if (!title) return title;
  const t = title.toLowerCase();
  const isOnly = (name: string | undefined) => Boolean(name) && (t === name!.trim().toLowerCase() || t === `with ${name!.trim().toLowerCase()}`);
  if (isOnly(declined) || isOnly(sharedWith)) return undefined;
  if (declined) {
    const name = declined.trim().toLowerCase();
    for (const lead of [`with ${name} `, `${name} `]) {
      if (name && t.startsWith(lead)) return extractTaskTitle(t.slice(lead.length));
    }
  }
  return title;
}

/** Whether a reply names its own day (relative or calendar). */
function replyStatesDay(text: string, context: AskAuraParseContext): boolean {
  if (parseHorizonPhrase(text).horizonPhrase) return true;
  return parseNaturalCalendarDate(text, context.now, context.timezone).status === 'VALID';
}

function isCompleteFreshRequest(fresh: ParsedAskAuraRequest): boolean {
  if (fresh.confidence !== 'HIGH' || fresh.intent === 'UNKNOWN' || fresh.intent === 'PLAN_OPEN') return false;
  if (ACTIVITY_INTENTS.has(fresh.intent)) return Boolean(fresh.activityId);
  return true;
}

function withoutTransientFields(previous: ParsedAskAuraRequest): ParsedAskAuraRequest {
  const { awaiting: _awaiting, slotMiss: _slotMiss, followUp: _followUp, personChoices: _personChoices, declinedPersonName: _declined, ...rest } = previous;
  return rest;
}

function continueAwaitedWorkflow(rawText: string, text: string, previous: ParsedAskAuraRequest, context: AskAuraParseContext): ParsedAskAuraRequest {
  // An offered saved name is that choice exactly, checked before anything
  // else: a saved name may contain anything ("Mary Anne de la Cruz",
  // "Priya/Work", "Plan B") and must never be read as a new request.
  if (previous.awaiting === 'PERSON' && previous.personChoices?.length) {
    const exact = previous.personChoices.find((choice) => choice.trim().toLowerCase() === text.trim() || normalizeShortReply(choice.trim().toLowerCase()) === normalizeShortReply(text));
    if (exact) return { ...withoutTransientFields(previous), scope: 'SHARED', personNameQuery: exact.trim() };
  }
  const fresh = parseFreshAskAuraRequest(rawText, { ...context, previous: undefined });
  // Inside "Check a time", an activity + day reply ("Meditation now") is
  // the answer to the CHECK, not a new FIND -- unless the user explicitly
  // asked a find question ("When should I meditate?").
  const freshFindReplacesCheck =
    previous.intent === 'TIMING_CHECK' && (fresh.intent === 'TIMING_FIND' || fresh.intent === 'FORWARD_PLAN') && !FIND_VERB_RE.test(text);
  if (previous.awaiting === 'ACTIVITY') {
    // AURA-ASK-FIX-02 (F2, PM correction) -- the answer to "which activity?"
    // COMPLETES the pending request: its day, time, duration and search
    // intent are kept and only what this reply states explicitly overrides
    // them (merged below), the same for catalog and free-text activities
    // and for a short answer or a full sentence. Two exceptions: a complete
    // question of another kind ("What's today's panchang?") is answered
    // directly, and an explicit find question on a pending CHECK ("When
    // should I do my taxes tomorrow?") starts that find, as before.
    if (isCompleteFreshRequest(fresh) && !ACTIVITY_INTENTS.has(fresh.intent)) return fresh;
    const freshNamesActivity = fresh.confidence === 'HIGH' && Boolean(fresh.activityId || fresh.taskTitle) && !fresh.awaiting;
    // A comparison is a different question (review B4).
    if (fresh.intent === 'TIMING_COMPARE' && freshNamesActivity) return fresh;
    // An explicit find question on a pending CHECK starts that find, keeping
    // the pending day when the reply names none (review N2) and the duration.
    if (previous.intent === 'TIMING_CHECK' && (fresh.intent === 'TIMING_FIND' || fresh.intent === 'FORWARD_PLAN') && FIND_VERB_RE.test(text) && freshNamesActivity) {
      const keepDay = !replyStatesDay(text, context) && previous.horizonPhrase && previous.horizonPhrase !== 'NOW';
      const horizonPhrase = keepDay ? previous.horizonPhrase : fresh.horizonPhrase;
      const customDate = keepDay ? previous.customDate : fresh.customDate;
      const intent: AskAuraIntent = forwardPlanEligible(fresh) && isFutureHorizonForPlanning(horizonPhrase, customDate, context.now, context.timezone) ? 'FORWARD_PLAN' : 'TIMING_FIND';
      return { ...fresh, intent, horizonPhrase, customDate, exactTime: undefined, durationMinutes: fresh.durationMinutes ?? previous.durationMinutes };
    }
    // ...and an explicit check of a stated clock time on a pending FIND
    // checks that time (review N1: explicit details override).
    if (previous.intent !== 'TIMING_CHECK' && fresh.intent === 'TIMING_CHECK' && fresh.exactTime && freshNamesActivity) {
      return { ...fresh, durationMinutes: fresh.durationMinutes ?? previous.durationMinutes };
    }
  } else if (isCompleteFreshRequest(fresh) && !freshFindReplacesCheck) {
    return fresh;
  }
  const base = withoutTransientFields(previous);
  const reply = normalizeShortReply(text);

  // A second reply that does not answer the pending question ends the
  // workflow (UNKNOWN -> the recoverable fallback), so no question repeats forever.
  // AURA-ASK-FIX-03 -- the declined name stays only while the activity is still awaited.
  const keepDeclined = (awaiting: AskAwaitingSlot | undefined) => (awaiting === 'ACTIVITY' && previous.declinedPersonName ? { declinedPersonName: previous.declinedPersonName } : {});
  const endIfRepeatedMiss = (partial: ParsedAskAuraRequest, awaiting: AskAwaitingSlot | undefined = previous.awaiting): ParsedAskAuraRequest =>
    previous.slotMiss && previous.awaiting === awaiting ? { intent: 'UNKNOWN', confidence: 'LOW' } : { ...partial, awaiting, slotMiss: true, ...keepDeclined(awaiting) };

  if (previous.awaiting === 'PERSON') {
    if (reply === ASK_AURA_TRY_GENERAL.toLowerCase() || reply === 'general') {
      const general: ParsedAskAuraRequest = { ...base, scope: 'GENERAL', personNameQuery: undefined };
      // A free-text shared request ("pottery with Rohini") has the whole
      // sentence as its task title: a GENERAL search (and any Plan saved
      // from it) would be titled with that sentence. Ask for the activity
      // instead, keeping the day/time already given.
      if (!base.activityId) {
        return {
          ...general,
          taskTitle: undefined,
          intent: base.intent === 'TIMING_CHECK' ? 'TIMING_CHECK' : 'TIMING_FIND',
          confidence: 'HIGH',
          awaiting: 'ACTIVITY',
          ...(base.personNameQuery ? { declinedPersonName: base.personNameQuery } : {}),
        };
      }
      return general;
    }
    // Only a name-shaped reply is a person: never a question, a follow-up
    // ("Why?", "What about tomorrow?", "Other times") or an acknowledgement.
    // Saved names may carry digits, brackets or non-Latin letters ("Priya (work)").
    const name = reply.replace(/^with\s+/, '').trim();
    const nameShaped =
      /^[\p{L}\p{M}\p{N}'.\-()&, ]+$/u.test(name) &&
      /\p{L}/u.test(name) &&
      name.split(' ').length <= 4 &&
      !/\?/.test(text) &&
      !PERSON_REPLY_NON_NAME_RE.test(name) &&
      !detectFollowUp(name);
    if (nameShaped) return { ...base, scope: 'SHARED', personNameQuery: name };
    return endIfRepeatedMiss(base);
  }

  // ACTIVITY / WHEN -- the Find a time / Check a time workflows.
  const activity = findActivityIntent(text);
  // AURA-ASK-FIX-02 (F2) -- an uncataloged activity answers "which
  // activity?" with its own phrase as the title ("taxes", "Can I do my
  // taxes?" -> "Taxes"); a generic or non-activity reply ("anything",
  // "ok", "Why?") has no title and stays a miss.
  // A person stated in the reply ("... with Priya") is explicit new
  // information too (review B2): it is carried, never silently dropped.
  const replyScope = previous.awaiting === 'ACTIVITY' ? parseScope(text) : {};
  const freshPerson = replyScope.scope === 'SHARED' && replyScope.personNameQuery && !NOT_A_PERSON_NAME.has(replyScope.personNameQuery) ? replyScope.personNameQuery : undefined;
  const freeTextActivity =
    previous.awaiting === 'ACTIVITY' && !activity ? withoutNamedPerson(freeTextActivityAnswer(text, fresh, freshPerson), previous.declinedPersonName, previous.personNameQuery) : undefined;

  // AURA-ASK-FIX-01 review -- a location stated in a slot reply ("tomorrow
  // 9 AM in Chennai") is carried, so the orchestrator's event-location gate
  // still applies (an unresolvable location fails closed, never silently
  // replaced by the user's own Timing Location).
  const locationQuery = extractLocationQuery(text);
  const { horizonPhrase: relativeHorizon, customDate: relativeCustomDate } = parseHorizonPhrase(text);
  const naturalDate = relativeHorizon ? { status: 'ABSENT' as const } : parseNaturalCalendarDate(text, context.now, context.timezone);
  if (naturalDate.status === 'INVALID') return endIfRepeatedMiss(base);
  const horizonPhrase = relativeHorizon ?? (naturalDate.status === 'VALID' ? 'CUSTOM_DATE' : undefined);
  const customDate = relativeCustomDate ?? (naturalDate.status === 'VALID' ? naturalDate.customDate : undefined);
  if (customDate && context.timezone && isPastLocalDate(customDate, context.now, context.timezone)) return endIfRepeatedMiss(base);
  const clock = parseExactClockTime(text);
  if (clock.status === 'INVALID') return endIfRepeatedMiss(base);
  const timePreference = parseTimePreference(text);
  const durationMinutes = parseDurationMinutes(text);

  const merged: ParsedAskAuraRequest = {
    ...base,
    activityId: activity?.id ?? base.activityId,
    taskTitle: activity ? undefined : freeTextActivity ?? base.taskTitle,
    horizonPhrase: horizonPhrase ?? base.horizonPhrase,
    customDate: horizonPhrase ? customDate : base.customDate,
    exactTime: clock.status === 'VALID' ? clock.exactTime : base.exactTime,
    timePreference: timePreference ?? base.timePreference,
    durationMinutes: durationMinutes ?? base.durationMinutes,
    locationQuery: locationQuery ?? base.locationQuery,
    scope: freshPerson ? 'SHARED' : base.scope ?? 'GENERAL',
    ...(freshPerson ? { personNameQuery: freshPerson } : {}),
  };

  // Progress means the awaited detail itself was supplied: an activity for
  // ACTIVITY, a day or clock time for WHEN. Anything else ("morning", "this
  // weekend" for a single-instant check) is a miss, keeping what it added.
  const isCheck = previous.intent === 'TIMING_CHECK';
  const usableWhen = Boolean(horizonPhrase && (horizonPhrase === 'NOW' || EXACT_CLOCK_USABLE_HORIZONS.has(horizonPhrase))) || clock.status === 'VALID';
  // Repeating a day or time already given ("tomorrow" again) is not progress.
  const newWhen =
    (clock.status === 'VALID' && clock.exactTime !== base.exactTime) ||
    Boolean(horizonPhrase && (horizonPhrase !== base.horizonPhrase || customDate !== base.customDate));
  const progressed = previous.awaiting === 'ACTIVITY' ? Boolean(activity || freeTextActivity) : isCheck ? usableWhen && newWhen : newWhen;
  if (!progressed) {
    // A range cannot be checked at one instant: never keep it on a CHECK.
    const partial = isCheck && horizonPhrase && !usableWhen ? { ...merged, horizonPhrase: base.horizonPhrase, customDate: base.customDate } : merged;
    return endIfRepeatedMiss(partial);
  }

  if (!merged.activityId && !merged.taskTitle) return { ...merged, awaiting: 'ACTIVITY', ...keepDeclined('ACTIVITY') };

  if (isCheck) {
    if (merged.horizonPhrase === 'NOW') return { ...merged, intent: 'TIMING_CHECK', confidence: 'HIGH', exactTime: undefined };
    const hasUsableDay = Boolean(merged.horizonPhrase && EXACT_CLOCK_USABLE_HORIZONS.has(merged.horizonPhrase));
    if (merged.horizonPhrase && !hasUsableDay) {
      // A range ("this weekend") stated with the activity: ask for a single day.
      return endIfRepeatedMiss({ ...merged, horizonPhrase: undefined, customDate: undefined }, 'WHEN');
    }
    if (!hasUsableDay || !merged.exactTime) return { ...merged, awaiting: 'WHEN' };
    return { ...merged, intent: 'TIMING_CHECK', confidence: 'HIGH' };
  }

  // Find a time: the activity is the only required detail (today by default).
  const findHorizon = merged.horizonPhrase ?? 'TODAY';
  // The Forward Planner takes catalog activities for the user alone: a
  // free-text or shared request for a future day is an ordinary find on
  // that day (AURA-ASK-FIX-02 review B5/B6).
  const intent: AskAuraIntent = forwardPlanEligible(merged) && isFutureHorizonForPlanning(findHorizon, merged.customDate, context.now, context.timezone) ? 'FORWARD_PLAN' : 'TIMING_FIND';
  return { ...merged, intent, confidence: 'HIGH', horizonPhrase: findHorizon, exactTime: undefined };
}

export function parseAskAuraRequest(rawText: string, context: AskAuraParseContext): ParsedAskAuraRequest {
  const text = rawText.trim().toLowerCase();
  if (!text) return { intent: 'UNKNOWN', confidence: 'LOW' };

  const starter = parseStarter(text);
  if (starter) return starter;

  const previous = context.previous;
  if (previous?.awaiting) return continueAwaitedWorkflow(rawText, text, previous, context);

  // "Want me to find a time for X?" (PLAN_OPEN) answered with "Yes".
  if (previous?.intent === 'PLAN_OPEN' && previous.activityId && AFFIRMATIVE_RE.test(normalizeShortReply(text))) {
    return { intent: 'TIMING_FIND', confidence: 'HIGH', activityId: previous.activityId, horizonPhrase: 'TODAY', scope: 'GENERAL' };
  }

  return parseFreshAskAuraRequest(rawText, context);
}

function parseFreshAskAuraRequest(rawText: string, context: AskAuraParseContext): ParsedAskAuraRequest {
  const text = rawText.trim().toLowerCase();
  if (!text) return { intent: 'UNKNOWN', confidence: 'LOW' };

  const followUp = detectFollowUp(text);
  if (followUp && context.previous) {
    return applyFollowUp(followUp, text, context.previous);
  }

  // UX-01 F1: non-timing questions never reach the timing steps below.
  const nonTiming = classifyNonTimingTopic(text);
  if (nonTiming) {
    if (nonTiming.intent === 'STYLE_QUESTION') {
      return {
        intent: 'STYLE_QUESTION',
        confidence: 'HIGH',
        nonTimingTopic: nonTiming.topic,
        styleOccasion: detectStyleOccasion(text),
        styleStatedPreference: detectStatedPreference(text),
        styleDay: detectStyleDay(text),
      };
    }
    return { intent: nonTiming.intent, confidence: 'HIGH', nonTimingTopic: nonTiming.topic };
  }

  const { horizonPhrase: relativeHorizonPhrase, customDate: relativeCustomDate } = parseHorizonPhrase(text);
  // Only attempted when no relative phrase (today/tomorrow/next month/ISO
  // date/etc.) already matched, so this never competes with that existing,
  // higher-precedence vocabulary (brief section 39: "next month" must stay
  // NEXT_MONTH, never be reinterpreted as a named-month date).
  const naturalDate = relativeHorizonPhrase ? { status: 'ABSENT' as const } : parseNaturalCalendarDate(text, context.now, context.timezone);
  if (naturalDate.status === 'INVALID') {
    // An unsupported date RANGE, or a calendrically impossible date
    // ("February 30", "April 31", "February 29" in a non-leap year with an
    // explicit year) -- never silently normalized or dropped, never falls
    // through to a generic activity search (brief section 27/30).
    return { intent: 'UNKNOWN', confidence: 'LOW' };
  }
  const horizonPhrase = relativeHorizonPhrase ?? (naturalDate.status === 'VALID' ? 'CUSTOM_DATE' : undefined);
  const customDate = relativeCustomDate ?? (naturalDate.status === 'VALID' ? naturalDate.customDate : undefined);
  // An explicit PAST date (from either the ISO regex above or the new
  // month-name/weekday parsing) must never silently proceed as a normal
  // future-planning result -- neither Timing Search nor the Muhurtham
  // engine has any "must be in the future" guard of their own, so an
  // unguarded past customDate would compute a real-looking score and even
  // offer a "Plan this" action for a historical instant. Never mutates the
  // date (an explicit past year is preserved exactly, never rolled forward
  // -- only implicit-year resolution ever looks forward); only rejected
  // when a timezone is available to know what "today" actually is
  // locally -- without one, this is left exactly as it always was
  // (unchecked), same as every other natural-date behavior that needs a
  // timezone to resolve safely.
  if (customDate && context.timezone && isPastLocalDate(customDate, context.now, context.timezone)) {
    return { intent: 'UNKNOWN', confidence: 'LOW' };
  }
  const timePreference = parseTimePreference(text);
  const durationMinutes = parseDurationMinutes(text);
  const { scope, personNameQuery } = parseScope(text);
  const clockResult = parseExactClockTime(text);
  const locationQuery = extractLocationQuery(text);

  // Ask Aura Richer SHARED Grammar V1 fail-closed follow-up: the CORE
  // invariant is `scope === 'SHARED' && !personNameQuery` for an
  // executable timing request -- never a phrase-specific check for "for
  // us"/"together"/"our wedding" individually (all three already collapse
  // to this exact same shape via parseScope above). "for us"/"together"/
  // "our wedding"/"our marriage" clearly express couple intent, but there
  // is no deterministic way anywhere in this codebase to know WHICH
  // SavedPerson the request refers to, and guessing (first/most-recent/
  // alphabetical SavedPerson) is explicitly forbidden -- so this must
  // never silently execute as if GENERAL. Only short-circuits when the
  // request ALSO carries a genuine timing signal -- an exact clock, a
  // resolved horizon/date, an explicit time preference, or
  // FIND/CHECK/muhurtham-search/ceremonial-best-date language -- so a
  // non-timing phrase like "Plan our wedding" is completely unaffected and
  // still reaches step 9's ordinary PLAN_OPEN fallback below (brief
  // section 33 of the original brief / section 8 of this follow-up).
  // Deliberately does NOT fire for scope === 'SHARED' WITH a
  // personNameQuery ("with Priya", pair grammar) -- those must continue
  // into the existing SavedPerson RESOLVED/AMBIGUOUS/NOT_FOUND resolution
  // in the orchestrator, never be rejected here at the parser.
  if (scope === 'SHARED' && !personNameQuery) {
    const hasTimingSignal =
      clockResult.status === 'VALID' ||
      Boolean(horizonPhrase) ||
      Boolean(timePreference) ||
      FIND_VERB_RE.test(text) ||
      CHECK_VERB_RE.test(text) ||
      MUHURTHAM_SEARCH_RE.test(text) ||
      CEREMONIAL_BEST_DATE_RE.test(text);
    if (hasTimingSignal) {
      return { intent: 'UNKNOWN', confidence: 'LOW' };
    }
  }

  // 1. Panchang explanation -- "what is X" / "what does X mean" where X is
  // a recognized term. Checked BEFORE Panchang query so "What is Rohini?"
  // never falls into the "when is..." query bucket.
  const explainMatch = text.match(/^what (?:is|does)\s+([a-z\s]+?)\s*(?:mean)?\??$/);
  if (explainMatch) {
    const candidate = explainMatch[1].trim();
    const knownTerm = PANCHANG_EXPLAIN_TERMS.find((term) => candidate === term || candidate.includes(term));
    if (knownTerm) {
      return { intent: 'PANCHANG_EXPLAIN', confidence: 'HIGH', explainTerm: knownTerm };
    }
  }

  // Shared by the precedence guard below and by step 3 proper: only builds
  // a MUHURTHAM_SEARCH result when the resolved activity is actually
  // Muhurtham-eligible (brief section 13: "Do not route casual activities
  // through Muhurtham Finder" -- this is the section 37 regression test).
  // Carries `durationMinutes` through (Ask Aura Marriage Muhurtham Routing
  // V1): duration was already parsed above but was previously dropped for
  // this intent, so an explicit "90 minute marriage muhurtham" request
  // silently lost its duration -- the canonical Muhurtham path already
  // accepts and preserves an explicit duration when supplied, same as any
  // other Muhurtham-eligible activity.
  const buildMuhurthamSearchIfEligible = (): ParsedAskAuraRequest | undefined => {
    const resolved = resolveActivity(text);
    if (!resolved.activityId || !isSupportedMuhurthamActivity(resolved.activityId)) return undefined;
    return {
      intent: 'MUHURTHAM_SEARCH',
      confidence: 'HIGH',
      activityId: resolved.activityId,
      scope: scope ?? 'GENERAL',
      personNameQuery,
      locationQuery,
      durationMinutes,
      horizonPhrase: horizonPhrase ?? 'NEXT_MONTH',
      customDate,
    };
  };

  // 2. Panchang query -- "when is Rahu Kalam tomorrow", "what's today's
  // nakshatra". Checked before activity-based intents so a Panchang-window
  // NAME (Rahu Kalam, Gulika) is never misread as an activity.
  //
  // EXCEPTION (Ask Aura Marriage Muhurtham Routing V1): when the text ALSO
  // matches MUHURTHAM_SEARCH_RE (genuine muhurtham/auspicious-date search
  // language -- not merely a Panchang-window name) AND resolves to a
  // Muhurtham-eligible activity, the specific ceremonial timing request
  // wins over the generic Panchang query -- e.g. "When is a good muhurtham
  // for my wedding?" must become MUHURTHAM_SEARCH(activityId=marriage), not
  // PANCHANG_QUERY. Deliberately narrow: it requires BOTH a genuine
  // search-language match AND a resolved, capability-checked activity, so
  // a plain "When is Rahu Kalam?" (no eligible activity, no muhurtham/
  // auspicious-date language beyond the window's own name) is completely
  // unaffected and still returns PANCHANG_QUERY below.
  if (PANCHANG_QUERY_RE.test(text) && MUHURTHAM_SEARCH_RE.test(text)) {
    const muhurthamSearch = buildMuhurthamSearchIfEligible();
    if (muhurthamSearch) return muhurthamSearch;
  }
  if (PANCHANG_QUERY_RE.test(text)) {
    return {
      intent: 'PANCHANG_QUERY',
      confidence: 'HIGH',
      // AURA-ASK-FIX-02 (F2) -- "When is my next good window?" names no
      // specific window: answer with the supportive windows (step 3.6).
      panchangField: matchPanchangField(text) ?? windowQuestionField(text, clockResult.status === 'VALID', personNameQuery) ?? 'FULL',
      horizonPhrase: horizonPhrase ?? 'TODAY',
      customDate,
    };
  }

  // 3. Muhurtham search -- only when the resolved activity is actually
  // Muhurtham-eligible (see buildMuhurthamSearchIfEligible above).
  if (MUHURTHAM_SEARCH_RE.test(text)) {
    const muhurthamSearch = buildMuhurthamSearchIfEligible();
    if (muhurthamSearch) return muhurthamSearch;
    // "Good dates for coffee" -- the search-y phrasing matched, but coffee
    // isn't Muhurtham-eligible. Fall through to ordinary timing intents
    // below (brief section 37's explicit regression case) rather than
    // returning MUHURTHAM_SEARCH for a casual activity.
  }

  // 3.5. Ask Aura V1 (#109) -- Today Guidance. Checked BEFORE Good Right Now
  // so "What should I do today?" (which also matches GOOD_RIGHT_NOW_RE's
  // own overly permissive "what should i do" + anything alternative)
  // resolves to the more specific TODAY_GUIDANCE instead -- the presence of
  // the literal word "today" is what distinguishes the two; a bare "What
  // should I do (right now)?" with no "today" still falls through to step 4
  // below, unchanged. Parameterless by design -- see the intent's own doc
  // comment on the AskAuraIntent union.
  if (TODAY_GUIDANCE_RE.test(text)) {
    return { intent: 'TODAY_GUIDANCE', confidence: 'HIGH' };
  }

  // 3.6. AURA-ASK-FIX-02 (F2) -- window questions that name no activity
  // ("What's my best window today?", "Should I avoid anything right
  // now?") are answered with the day's Panchang windows (the same answer
  // "When is my next good window?" already gets), never treated as a task
  // called "avoid anything" or left UNKNOWN.
  const windowField = windowQuestionField(text, clockResult.status === 'VALID', personNameQuery);
  if (windowField) {
    return { intent: 'PANCHANG_QUERY', confidence: 'HIGH', panchangField: windowField, horizonPhrase: horizonPhrase ?? 'TODAY', customDate };
  }

  // 4. Good Right Now -- no activity mentioned, asking what to do now.
  if (GOOD_RIGHT_NOW_RE.test(text) && !FIND_VERB_RE.test(text)) {
    return { intent: 'GOOD_RIGHT_NOW', confidence: 'HIGH' };
  }

  // 5. Timing Compare.
  if (COMPARE_VERB_RE.test(text)) {
    const resolved = resolveActivity(text);
    return {
      intent: 'TIMING_COMPARE',
      confidence: resolved.activityId || resolved.taskTitle ? 'HIGH' : 'LOW',
      ...resolved,
      durationMinutes,
      timePreference,
      scope: scope ?? 'GENERAL',
      personNameQuery,
      locationQuery,
    };
  }

  // 5b. Exact clock-time CHECK inference (Ask Aura Exact Clock-Time CHECK
  // V1) -- the semantic discriminator between a CHECK-shaped and a
  // FIND-shaped "is X good for Y" question is whether an EXACT clock time
  // was actually stated, never a broadened CHECK_VERB_RE. Deliberately NOT
  // built as a bigger regex covering every English CHECK-like sentence
  // shape ("would X be good", "how is X for Y", etc.) -- the presence of a
  // resolved activity + a valid exact clock + a usable single-date horizon
  // is what matters, independent of which verb phrasing surrounds it.
  //
  // Checked AFTER explicit FIND_VERB_RE (guarded by the SAME
  // `!FIND_VERB_RE.test(text)` condition step 6 below already effectively
  // uses) so "Find the best time tomorrow after 10 AM for deep work."
  // keeps FIND precedence -- there the clock is a search CONSTRAINT/
  // reference point, not the candidate instant (brief section 16/49).
  //
  // Checked BEFORE step 6's own generic OR-condition (not merely after
  // FIND_VERB_RE) because that condition's second branch --
  // `(horizonPhrase || timePreference) && (personNameQuery || scope)` --
  // does not itself require FIND_VERB_RE and would otherwise steal any
  // SHARED/PERSONAL-scoped clock-bearing phrase ("...good for marriage
  // with Priya?") into TIMING_FIND before exactTime is ever considered.
  if (!FIND_VERB_RE.test(text)) {
    if (clockResult.status === 'VALID') {
      if (!horizonPhrase || !EXACT_CLOCK_USABLE_HORIZONS.has(horizonPhrase)) {
        // An exact time with no resolvable single calendar date (absent
        // entirely, or only a multi-day RANGE horizon like "this weekend")
        // must not silently default to today/tomorrow, and must not fall
        // through to a date-only FIND/PLAN_OPEN default either -- this
        // covers the month-name/weekday negative controls ("Is 10 AM on
        // September 20 good for marriage?", "Is 10 AM next Friday good for
        // marriage?": the clock parses fine, but no recognized date exists)
        // as well as the bare "Is 10 AM good for marriage?" no-date case
        // (brief section 24/54/55/56) -- all three get the same
        // conservative clarification, never an invented date.
        return { intent: 'UNKNOWN', confidence: 'LOW' };
      }
      const resolved = resolveActivity(text);
      if (resolved.activityId || resolved.taskTitle) {
        return {
          intent: 'TIMING_CHECK',
          confidence: 'HIGH',
          ...resolved,
          durationMinutes,
          horizonPhrase,
          customDate,
          exactTime: clockResult.exactTime,
          timePreference,
          scope: scope ?? 'GENERAL',
          personNameQuery,
          locationQuery,
        };
      }
      // AURA-ASK-FIX-02 (F2) -- "Is 6 PM today a good time?" names no
      // activity: ask which one, keeping the exact instant to check.
      if (CHECK_VERB_RE.test(text) || /^is\b/.test(text)) {
        return { intent: 'TIMING_CHECK', confidence: 'HIGH', awaiting: 'ACTIVITY', durationMinutes, horizonPhrase, customDate, exactTime: clockResult.exactTime, timePreference, scope: scope ?? 'GENERAL', personNameQuery, locationQuery };
      }
    } else if (clockResult.status === 'INVALID') {
      // A malformed explicit time ("13 PM", "10:60 AM") must never be
      // treated the same as no time supplied at all -- it must not
      // silently disappear into a date-only FIND/PLAN_OPEN default (brief
      // section 11/47/59).
      return { intent: 'UNKNOWN', confidence: 'LOW' };
    }
  }

  // 6. Timing Find -- "When should I work out tomorrow?" / "Best time for
  // a date this weekend" (activity + find-phrasing, or activity + an
  // explicit horizon/time-preference even without a "when should I" verb).
  // Checked BEFORE Check: FIND_VERB_RE's "when should i" would otherwise
  // never be reached, since CHECK_VERB_RE's bare "should i" is a substring
  // of it -- "when" is what disambiguates the two, so the more specific
  // (FIND) match must win first.
  if (FIND_VERB_RE.test(text) || ((horizonPhrase || timePreference) && (personNameQuery || scope))) {
    const resolved = resolveActivity(text);
    if (!resolved.activityId && !resolved.taskTitle) {
      // AURA-ASK-FIX-02 (F2) -- "Find a time today" names no activity: ask
      // which one (keeping the stated day/preference) instead of searching.
      return { intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'ACTIVITY', durationMinutes, horizonPhrase: horizonPhrase ?? 'TODAY', customDate, timePreference, scope: scope ?? 'GENERAL', personNameQuery, locationQuery };
    }
    // Ask Aura V1 (#109) -- a genuinely future horizon routes to
    // FORWARD_PLAN instead, UNLESS this is a SHARED (with-a-person)
    // request: Forward Planner has no shared/person concept at all, so a
    // resolved personNameQuery always stays on the existing, unmodified
    // TIMING_FIND (shared-timing) path regardless of horizon.
    // AURA-ASK-FIX-03 -- and only for a catalog activity: a free-text one
    // ("my taxes tomorrow") is an ordinary find on that day, as it already
    // is when it answers "which activity?" (ASK-FIX-02 review B5).
    const intent: AskAuraIntent =
      resolved.activityId && !personNameQuery && scope !== 'SHARED' && isFutureHorizonForPlanning(horizonPhrase, customDate, context.now, context.timezone) ? 'FORWARD_PLAN' : 'TIMING_FIND';
    return {
      intent,
      confidence: 'HIGH',
      ...resolved,
      durationMinutes,
      horizonPhrase: horizonPhrase ?? 'TODAY',
      customDate,
      timePreference,
      scope: scope ?? 'GENERAL',
      personNameQuery,
      locationQuery,
    };
  }

  // 7. Timing Check -- "Can I work out now?" (activity + check-phrasing) --
  // ONLY when the request represents a genuine single instant: NOW itself,
  // or no date signal at all (defaults to NOW below, unchanged from
  // before). A valid exact clock always already returned at step 5b above
  // (with `exactTime` set), so by construction `clockResult.status` is
  // never VALID by the time execution reaches here -- this branch never
  // needs to check for one itself.
  //
  // Ask Aura Date-Only CHECK Semantics V1: a CHECK-verb phrase combined
  // with a real date/day/range but NO exact clock ("Should I meditate
  // tomorrow?", "Can I meditate this weekend?", "Should I meditate next
  // month?") does not supply the precision CHECK requires -- Ask Aura must
  // never invent an instant the user didn't provide. This used to
  // fabricate one anyway, downstream in resolveTimingCheckCandidateStart
  // (askAuraOrchestrator.ts): the resolved date + a literal
  // 'T12:00:00.000Z' suffix -- NOT local noon, just UTC noon, confirmed to
  // display as 5:30 PM in Asia/Kolkata and 8:00 AM in America/New_York for
  // the identical "tomorrow" request, and to silently collapse a multi-day
  // range (e.g. "this weekend") down to only its first day.
  //
  // The fix: fall through to the SAME TIMING_FIND shape step 8 below
  // already returns for a bare activity + horizon/timePreference/duration
  // signal -- reusing resolveActivity() here (activityId-or-taskTitle
  // fallback), not step 8's own catalog-only findActivityIntent(), so an
  // uncataloged free-text activity doesn't regress from "wrong CHECK" to
  // UNKNOWN merely because this branch now sometimes returns FIND instead
  // of CHECK.
  if (CHECK_VERB_RE.test(text)) {
    const resolved = resolveActivity(text);
    if (!resolved.activityId && !resolved.taskTitle) {
      // AURA-ASK-FIX-02 (F2) -- "Is now a good time?" names no activity:
      // ask which one to check rather than checking the sentence itself.
      if (!horizonPhrase || horizonPhrase === 'NOW') {
        return { intent: 'TIMING_CHECK', confidence: 'HIGH', awaiting: 'ACTIVITY', durationMinutes, horizonPhrase: horizonPhrase ?? 'NOW', customDate, timePreference, scope: scope ?? 'GENERAL', personNameQuery, locationQuery };
      }
      return { intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'ACTIVITY', durationMinutes, horizonPhrase, customDate, timePreference, scope: scope ?? 'GENERAL', personNameQuery, locationQuery };
    }
    if (!horizonPhrase || horizonPhrase === 'NOW') {
      return {
        intent: 'TIMING_CHECK',
        confidence: 'HIGH',
        ...resolved,
        durationMinutes,
        horizonPhrase: horizonPhrase ?? 'NOW',
        customDate,
        timePreference,
        scope: scope ?? 'GENERAL',
        personNameQuery,
        locationQuery,
      };
    }
    // Ask Aura V1 (#109) -- same future-horizon redirect as steps 6/8 above
    // (a genuinely future date/day, no SHARED person involved), applied
    // here too for consistency: "Should I meditate this weekend?" and "Is
    // this weekend good for meditation?" must resolve to the SAME intent,
    // never diverge based on verb phrasing alone.
    const dateOnlyIntent: AskAuraIntent =
      resolved.activityId && !personNameQuery && scope !== 'SHARED' && isFutureHorizonForPlanning(horizonPhrase, customDate, context.now, context.timezone) ? 'FORWARD_PLAN' : 'TIMING_FIND';
    return {
      intent: dateOnlyIntent,
      confidence: 'HIGH',
      ...resolved,
      durationMinutes,
      horizonPhrase,
      customDate,
      timePreference,
      scope: scope ?? 'GENERAL',
      personNameQuery,
      locationQuery,
    };
  }

  // 8. An activity + an explicit horizon/duration/timePreference signal
  // (no recognizable find/check verb at all) -- e.g. "Workout tomorrow
  // morning" or "deep work tomorrow morning for 60 minutes". Checked
  // BEFORE the bare-short-phrase PLAN_OPEN fallback below, so a real
  // timing signal always wins over the "just an activity name" default.
  const bareActivity = findActivityIntent(text);
  if (bareActivity && (horizonPhrase || timePreference || durationMinutes)) {
    // Ask Aura V1 (#109) -- same future-horizon redirect as step 6 above,
    // same SHARED exclusion (Forward Planner has no person concept).
    const intent: AskAuraIntent =
      !personNameQuery && scope !== 'SHARED' && isFutureHorizonForPlanning(horizonPhrase, customDate, context.now, context.timezone) ? 'FORWARD_PLAN' : 'TIMING_FIND';
    return {
      intent,
      confidence: 'HIGH',
      activityId: bareActivity.id,
      durationMinutes,
      horizonPhrase: horizonPhrase ?? 'TODAY',
      customDate,
      timePreference,
      scope: scope ?? 'GENERAL',
      personNameQuery,
      locationQuery,
    };
  }

  // 8b. A bare recognized, Muhurtham-eligible activity phrased as a
  // "best/good/auspicious/favorable date/time/day" request, with no other
  // find/check verb or timing signal at all (Ask Aura Bare Ceremonial
  // "Best Date" Routing follow-up) -- e.g. "Best marriage date." Without
  // this, such a phrase would otherwise fall all the way to step 9's
  // generic PLAN_OPEN default below, even though the wording is clearly
  // asking for a timing search, not just "open Plan with this activity."
  // Checked AFTER step 8's own explicit-signal TIMING_FIND branch (so it
  // never overrides an already-more-specific match) and capability-gated
  // via isSupportedMuhurthamActivity -- e.g. "Best time for a date."
  // (dating, not eligible) never reaches this branch, so dating's own
  // PLAN_OPEN/TIMING_FIND behavior is completely unaffected. Reuses the
  // SAME buildMuhurthamSearchIfEligible() helper step 3 already uses,
  // not a second construction path.
  if (bareActivity && isSupportedMuhurthamActivity(bareActivity.id) && CEREMONIAL_BEST_DATE_RE.test(text)) {
    const muhurthamSearch = buildMuhurthamSearchIfEligible();
    if (muhurthamSearch) return muhurthamSearch;
  }

  // 9. A bare recognized activity with no intent verb or timing signal at
  // all -- "Workout" -- defaults to opening Plan with the activity
  // pre-filled (brief section 5: "default to activity selection / planning
  // assistance, not an arbitrary Panchang explanation"), never a guessed
  // timing search.
  //
  // Ask Aura V1 (#109) -- fix for a pre-existing bug: "marry" is a literal
  // alias of the catalog's own `marriage` activity (personalizedTasks.ts),
  // so a fortune-telling question like "Who will I marry?" (4 words) used
  // to resolve as PLAN_OPEN(marriage) at HIGH confidence -- an unsupported
  // out-of-domain question given a confident, actionable answer. This
  // guard is scoped ONLY to this bare-activity fallback (never applied to
  // any earlier, more specific match above -- MUHURTHAM_SEARCH/FIND/CHECK
  // all require much more specific triggering language that would never
  // co-occur with "who will I marry" phrasing anyway), so genuine planning
  // requests ("Find a good time for marriage", "Best marriage date.") are
  // completely unaffected -- they already resolve via their own,
  // higher-precedence steps before this fallback is ever reached.
  if (bareActivity && text.split(/\s+/).length <= 4 && !FORTUNE_TELLING_RE.test(text)) {
    return { intent: 'PLAN_OPEN', confidence: 'HIGH', activityId: bareActivity.id };
  }

  return { intent: 'UNKNOWN', confidence: 'LOW' };
}

/** Follow-up turns (brief section 15/16) -- reuse the previous turn's
 * activity/date/scope, only changing what this turn actually stated. "Why?"
 * and "Other times?" carry NO new fields at all (the orchestrator re-uses
 * its own last computed result); "What about morning?" changes just
 * timePreference; "What about tomorrow?" changes just the horizon. */
function applyFollowUp(kind: AskFollowUpKind, text: string, previous: ParsedAskAuraRequest): ParsedAskAuraRequest {
  if (kind === 'WHY' || kind === 'OTHER_TIMES' || kind === 'PLAN_IT') {
    return { ...previous, followUp: kind };
  }

  // REPEAT_WITH_CHANGES is never returned by detectFollowUp() directly;
  // reaching here only happens if a caller wants generic "same activity,
  // new date/preference" reuse -- kept for parseFollowUpChange() below.
  return { ...previous, followUp: kind };
}

/** "What about morning?" / "What about tomorrow?" / "What about Anna?" --
 * short phrases that change exactly one field of the previous request
 * (brief section 16). Not auto-detected inside parseAskAuraRequest's own
 * followUp branch above (those are content-free acknowledgements); this is
 * called by the orchestrator when detectFollowUp() found nothing but the
 * text still looks like a minimal delta on the previous turn. */
export function parseFollowUpChange(rawText: string, previous: ParsedAskAuraRequest): ParsedAskAuraRequest | null {
  // AURA-ASK-FIX-01 -- a pending workflow question is answered by
  // parseAskAuraRequest's own slot filling, and a non-request (UNKNOWN)
  // has nothing to repeat with changes.
  if (previous.awaiting || previous.intent === 'UNKNOWN') return null;
  const text = rawText.trim().toLowerCase();
  const whatAboutMatch = text.match(/^what about (.+?)\??$/) || text.match(/^and (.+?)\??$/);
  if (!whatAboutMatch) return null;

  const delta = whatAboutMatch[1].trim();
  const timePreference = parseTimePreference(delta);
  if (timePreference) return { ...previous, timePreference, followUp: 'REPEAT_WITH_CHANGES' };

  const { horizonPhrase, customDate } = parseHorizonPhrase(delta);
  if (horizonPhrase) return { ...previous, horizonPhrase, customDate, followUp: 'REPEAT_WITH_CHANGES' };

  const { scope, personNameQuery } = parseScope(`with ${delta}`);
  if (personNameQuery) return { ...previous, scope, personNameQuery, followUp: 'REPEAT_WITH_CHANGES' };

  return null;
}
