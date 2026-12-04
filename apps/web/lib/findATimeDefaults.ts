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
 * - A catalog activity with its own time of day (activityDefinitions.ts
 *   `timeOfDayPreference`, e.g. family-dinner -> EVENING) is shown as that
 *   window: the engine applies it whenever the request says ANY, so showing
 *   Anytime would misstate what Aura searches. If that window has passed
 *   today, the empty result says so (describeTodayOnlySearch) instead of
 *   falling back silently.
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
  /** The resolved catalog activity's own time of day, if it has one. */
  activityDefault?: TimePreference;
  todayOnly: boolean;
  minuteOfDay: number;
  durationMinutes: number;
}): TimePreference {
  const { suggestion, activityDefault, todayOnly, minuteOfDay, durationMinutes } = input;
  if (activityDefault) return activityDefault;
  if (!todayOnly || suggestion === 'ANYTIME') return suggestion;
  return preferenceHasTimeLeftToday(suggestion, minuteOfDay, durationMinutes) ? suggestion : 'ANYTIME';
}

/** What a finished today-only search can say about the clock, for the empty-result message. */
export interface TodayOnlySearchDescription {
  noTimeLeftToday: boolean;
  preferenceWindowPassedToday: boolean;
  /** Set when the passed window is the activity's own time of day (the
   * engine applies it even for an Anytime request). */
  activityWindowPassed?: Exclude<TimePreference, 'ANYTIME' | 'WORK_HOURS'>;
  /** For a passed explicit pick: whether switching to Anytime would still
   * find time today. With an activity window, Anytime searches that window
   * (engine rule), so it only helps if that window is still open. */
  anytimeCanHelpToday?: boolean;
}

export function describeTodayOnlySearch(input: {
  preference: TimePreference;
  /** The resolved catalog activity's own time of day, if it has one. */
  activityDefault?: TimePreference;
  /** True when the user picked `preference` on a tile. */
  explicit?: boolean;
  todayOnly: boolean;
  minuteOfDay: number;
  durationMinutes: number;
}): TodayOnlySearchDescription {
  const { preference, activityDefault, explicit, todayOnly, minuteOfDay, durationMinutes } = input;
  if (!todayOnly) return { noTimeLeftToday: false, preferenceWindowPassedToday: false };
  const noTimeLeftToday = !preferenceHasTimeLeftToday('ANYTIME', minuteOfDay, durationMinutes);
  // Mirrors timingSearch.ts runFind: an ANY request takes the activity's own
  // window, and an automatic (non-explicit) preference IS that window.
  const setByActivity = Boolean(activityDefault) && (!explicit || preference === 'ANYTIME');
  const effective = setByActivity ? (activityDefault as TimePreference) : preference;
  const passed = !noTimeLeftToday && effective !== 'ANYTIME' && !preferenceHasTimeLeftToday(effective, minuteOfDay, durationMinutes);
  const anytimeWindow = activityDefault ?? 'ANYTIME';
  return {
    noTimeLeftToday,
    preferenceWindowPassedToday: passed,
    ...(passed && setByActivity && effective !== 'WORK_HOURS' ? { activityWindowPassed: effective as Exclude<TimePreference, 'ANYTIME' | 'WORK_HOURS'> } : {}),
    ...(passed && !setByActivity ? { anytimeCanHelpToday: preferenceHasTimeLeftToday(anytimeWindow, minuteOfDay, durationMinutes) } : {}),
  };
}

/** The catalog activity's own time of day (what the engine applies to an ANY request). */
export function activityDefaultTimePreference(definition: { experience?: { timeOfDayPreference?: string } } | undefined): TimePreference | undefined {
  const value = definition?.experience?.timeOfDayPreference;
  return value === 'MORNING' || value === 'AFTERNOON' || value === 'EVENING' || value === 'NIGHT' ? value : undefined;
}
