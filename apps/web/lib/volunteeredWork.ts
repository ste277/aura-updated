import { classifyActivityForDailyRhythm } from './dailyRhythmScheduling';
import { getWeekdayForDateStr } from './availabilityContext';
import { DEFAULT_EVENING_START_MINUTE, type HomeWorkHours } from './homeLayout';
import { getDatePartsInTimezone, getMinuteOfDayInTimezone } from './timezone';

/**
 * AURA-UX-02-I2 (PM decision, 2026-12-19) -- when Home may VOLUNTEER a work
 * activity nobody asked for ("Suggested for you", "Good Right Now", Day
 * Builder ideas).
 *
 * - On a configured workday: only inside the user's own work hours, evening
 *   and overnight hours included.
 * - Otherwise (no work hours, or a day off): not in the evening or at night.
 *
 * This is selection on Home only. It never scores, ranks or rates timing,
 * and it never touches what the user asked for: plans, goals, Ask Aura, Find
 * a Time and searches do not use it. What counts as work is Daily Rhythm's
 * existing classification.
 */
const DEFAULT_DAY_START_MINUTE = 4 * 60;

/** Daily Rhythm's WORK behaviour; a card with no catalogue activity falls back to its category. */
export function isWorkActivity(activityId: string | undefined, category?: string): boolean {
  if (activityId) return classifyActivityForDailyRhythm(activityId) === 'WORK';
  return category === 'WORK' || category === 'FOCUS' || category === 'ROUTINE';
}

const toMinute = (hhmm: string): number | null => {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

function previousDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/** Whether a work activity starting at `at` may be volunteered. */
export function mayVolunteerWorkAt(at: Date, timezone: string, workHours: HomeWorkHours | null | undefined): boolean {
  const minute = getMinuteOfDayInTimezone(timezone, at);
  const start = workHours ? toMinute(workHours.start) : null;
  const end = workHours ? toMinute(workHours.end) : null;
  if (workHours && start !== null && end !== null) {
    const today = getDatePartsInTimezone(timezone, at).dateStr;
    const worksToday = workHours.days.includes(getWeekdayForDateStr(today));
    if (start < end) {
      if (worksToday) return minute >= start && minute < end;
    } else {
      // Overnight hours: this evening's shift, or the end of last night's.
      if (worksToday && minute >= start) return true;
      if (minute < end && workHours.days.includes(getWeekdayForDateStr(previousDateStr(today)))) return true;
      if (worksToday) return false;
    }
  }
  return minute >= DEFAULT_DAY_START_MINUTE && minute < DEFAULT_EVENING_START_MINUTE;
}

/** Whether any part of the rest of the local day still allows volunteered work (so Home does not search in vain). */
export function mayVolunteerWorkLaterToday(now: Date, timezone: string, workHours: HomeWorkHours | null | undefined): boolean {
  const today = getDatePartsInTimezone(timezone, now).dateStr;
  for (let at = now.getTime(); getDatePartsInTimezone(timezone, new Date(at)).dateStr === today; at += 15 * 60_000) {
    if (mayVolunteerWorkAt(new Date(at), timezone, workHours)) return true;
  }
  return false;
}
