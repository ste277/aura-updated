/**
 * AURA-UX-P0 -- Find a Time's time-of-day default (audit finding F4).
 *
 * Plan used to start every search with a hard-coded "Afternoon" preference,
 * so an evening search for "today" silently looked only at a window that
 * had already passed. The rules here:
 *
 * - A preference the user explicitly picked is never changed by this module
 *   (callers only pass automatic suggestions through it).
 * - With no activity-based suggestion the default is ANYTIME, which for a
 *   today-only search means "the rest of today" (the engine never offers a
 *   start in the past) and for future dates imposes no time-of-day limit.
 * - An activity-based suggestion (e.g. Dinner -> Evening) is kept, except
 *   for a today-only search whose window has no start time left today; then
 *   the remaining day (ANYTIME) is used instead. The requested date itself
 *   is never changed.
 *
 * Pure and clock-injected so every time of day is directly testable.
 */
import { matchesTimePreference, type PlanningHorizon, type TimePreference } from '../../../packages/recommendation/src/dailyAssistant';
import { getDatePartsInTimezone, getMinuteOfDayInTimezone } from './timezone';

export const DEFAULT_FIND_TIME_PREFERENCE: TimePreference = 'ANYTIME';

const MINUTES_PER_DAY = 24 * 60;

export interface FindATimeClock {
  /** 'YYYY-MM-DD' in the user's timezone. */
  today: string;
  /** Minutes since local midnight in the user's timezone. */
  minuteOfDay: number;
}

/** "Today" and the minute of day for `now` in the user's timezone (the same
 * helpers every other Panchang/timing screen uses). */
export function findATimeClock(now: Date, timezone: string): FindATimeClock {
  return { today: getDatePartsInTimezone(timezone, now).dateStr, minuteOfDay: getMinuteOfDayInTimezone(timezone, now) };
}

/** True when the requested range is today and only today. */
export function searchIsTodayOnly(horizon: PlanningHorizon, today: string, customStartDate?: string, customEndDate?: string): boolean {
  if (horizon === 'TODAY') return true;
  if (horizon === 'CUSTOM') return Boolean(customStartDate) && customStartDate === today && (customEndDate || customStartDate) === today;
  return false;
}

/** Whether any start time matching `preference` (same hour rules the engine
 * uses) is still ahead today with room for `durationMinutes` before midnight. */
export function preferenceHasTimeLeftToday(preference: TimePreference, minuteOfDay: number, durationMinutes: number): boolean {
  const duration = Math.max(1, Math.round(durationMinutes));
  for (let start = Math.max(0, Math.ceil(minuteOfDay)); start + duration <= MINUTES_PER_DAY; start += 1) {
    if (preference === 'ANYTIME' || matchesTimePreference(start, preference)) return true;
  }
  return false;
}

/**
 * The preference to apply when the user has NOT picked one. `suggestion` is
 * the activity-based suggestion, or DEFAULT_FIND_TIME_PREFERENCE.
 */
export function resolveAutomaticTimePreference(input: {
  suggestion: TimePreference;
  todayOnly: boolean;
  minuteOfDay: number;
  durationMinutes: number;
}): TimePreference {
  const { suggestion, todayOnly, minuteOfDay, durationMinutes } = input;
  if (!todayOnly || suggestion === 'ANYTIME') return suggestion;
  return preferenceHasTimeLeftToday(suggestion, minuteOfDay, durationMinutes) ? suggestion : 'ANYTIME';
}

/** What a finished today-only search can say about the clock, for the empty-result message. */
export function describeTodayOnlySearch(input: {
  preference: TimePreference;
  todayOnly: boolean;
  minuteOfDay: number;
  durationMinutes: number;
}): { noTimeLeftToday: boolean; preferenceWindowPassedToday: boolean } {
  const { preference, todayOnly, minuteOfDay, durationMinutes } = input;
  if (!todayOnly) return { noTimeLeftToday: false, preferenceWindowPassedToday: false };
  const noTimeLeftToday = !preferenceHasTimeLeftToday('ANYTIME', minuteOfDay, durationMinutes);
  return {
    noTimeLeftToday,
    preferenceWindowPassedToday: !noTimeLeftToday && preference !== 'ANYTIME' && !preferenceHasTimeLeftToday(preference, minuteOfDay, durationMinutes),
  };
}
