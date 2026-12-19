import { getDatePartsInTimezone, getMinuteOfDayInTimezone } from './timezone';
import { getWeekdayForDateStr } from './availabilityContext';

/**
 * AURA-UX-02-I2 -- the part of the day Home is arranged for, in the user's
 * timezone, on the same boundaries as Home's greeting (Good Morning before
 * 12:00, Good Afternoon until 17:00, Good Evening after), so the layout and
 * the greeting never disagree.
 */
export type HomeDaypart = 'morning' | 'afternoon' | 'evening';

/** The user's own configured work hours (You > Work hours), as /api/my-day returns them. */
export interface HomeWorkHours {
  start: string; // "HH:MM"
  end: string; // "HH:MM"
  days: readonly number[]; // 0 = Sunday .. 6 = Saturday (Daily Rhythm's own workday rule)
}

/** The work-hour fields the session user already carries. */
export interface UserWorkHoursFields {
  dailyRhythmWorkStart?: string | null;
  dailyRhythmWorkEnd?: string | null;
  dailyRhythmWorkDays?: number[] | null;
}

/** Work hours from the user's own record (session user or My Day); null when not configured. */
export function workHoursFromUser(user: UserWorkHoursFields): HomeWorkHours | null {
  return user.dailyRhythmWorkStart && user.dailyRhythmWorkEnd
    ? { start: user.dailyRhythmWorkStart, end: user.dailyRhythmWorkEnd, days: user.dailyRhythmWorkDays ?? [] }
    : null;
}

export const DEFAULT_EVENING_START_MINUTE = 17 * 60;
const AFTERNOON_START_MINUTE = 12 * 60;

/**
 * When Home's evening begins: 17:00 by default; on a configured workday (the
 * same rule Daily Rhythm uses: today's weekday is in workDays) whose
 * work ends between 15:00 and 22:00, when work ends (so a 19:00 finish keeps
 * the afternoon layout until 19:00, and a 16:00 finish starts the evening at
 * 16:00). Outside that range the default applies.
 */
export function eveningStartMinute(now: Date, timezone: string, workHours?: HomeWorkHours | null): number {
  if (!workHours) return DEFAULT_EVENING_START_MINUTE;
  const match = /^(\d{2}):(\d{2})$/.exec(workHours.end);
  if (!match) return DEFAULT_EVENING_START_MINUTE;
  const endMinute = Number(match[1]) * 60 + Number(match[2]);
  const isWorkday = workHours.days.includes(getWeekdayForDateStr(getDatePartsInTimezone(timezone, now).dateStr));
  if (!isWorkday || endMinute < 15 * 60 || endMinute > 22 * 60) return DEFAULT_EVENING_START_MINUTE;
  return endMinute;
}

export function homeDaypart(now: Date, timezone: string, workHours?: HomeWorkHours | null): HomeDaypart {
  const minute = getMinuteOfDayInTimezone(timezone, now);
  if (minute >= eveningStartMinute(now, timezone, workHours)) return 'evening';
  if (minute >= AFTERNOON_START_MINUTE) return 'afternoon';
  return 'morning';
}

export type HomeSection = 'rightNow' | 'yourDay' | 'ask' | 'people' | 'briefing' | 'reflection';

/**
 * The order HomeDashboard renders its sections in. Right Now (timing) always
 * leads. `dayFirst`: the user's own day is the main content (it has
 * commitments, or is still loading or failed to load). Otherwise an open day
 * starts with quick entry, and an evening with nothing left starts with the
 * reflection.
 */
export function homeSectionOrder(daypart: HomeDaypart, dayFirst: boolean): readonly HomeSection[] {
  if (daypart === 'evening') {
    return dayFirst
      ? ['rightNow', 'yourDay', 'reflection', 'ask', 'people', 'briefing']
      : ['rightNow', 'reflection', 'yourDay', 'ask', 'people', 'briefing'];
  }
  return dayFirst
    ? ['rightNow', 'yourDay', 'ask', 'people', 'briefing', 'reflection']
    : ['rightNow', 'ask', 'yourDay', 'people', 'briefing', 'reflection'];
}
