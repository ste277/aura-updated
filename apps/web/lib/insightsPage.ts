/**
 * AURA-UX-02 Insights -- the facts behind the one-page Insights screen. Pure: counts of what the user did and noted,
 * over two stated periods (this Monday-to-Sunday week, the last 30 days). No scores, averages or comparisons, and
 * nothing here connects moods, activities and timing with one another.
 *
 * What is counted:
 *   activity  one confirmed log, dated by its recorded time: the time the user gave for something past, otherwise the
 *             moment of logging. For a plan that is when it was marked done, which can be later than its planned time.
 *             A plan marked done is one activity, not a second one.
 *   plan      see summarizeWeekPlans (lib/insightsReporting.ts).
 */
import { lastNCalendarDateKeys, toInsightsObservation, type InsightsDayPart } from './insightsTimezone';
import { panchangDisplayName, panchangKey } from './panchangDisplayName';
import { getWeekdayForDateStr } from './availabilityContext';

export const RECENT_DAYS = 30;

/** What is needed of one activity log. */
export interface ActivityLog {
  loggedAt: Date;
  activeWindow: string;
  logSource?: string;
  syncStatus?: 'pending';
}
/** Below this many activities a time of day is a coincidence, not a habit. */
const MIN_FOR_TIME_OF_DAY = 10;

export interface RecentActivities {
  total: number;
  /** The last 30 local days, oldest first. */
  days: { date: string; count: number }[];
  /** Only with enough activities, and only when more than half fall in that part of the day. */
  mostly: InsightsDayPart | null;
  /** Panchang period each activity was recorded in: one per activity, so the counts add up to `total`. */
  periods: { name: string; count: number }[];
}

export function confirmedLogs<T extends ActivityLog>(logs: readonly T[]): T[] {
  return logs.filter((entry) => entry.syncStatus !== 'pending');
}

/** Activities logged in the local days from `startDate` to `endDate`, and how many of them were plans marked done. */
export function countWeekActivities(logs: readonly ActivityLog[], week: { startDate: string; endDate: string }, timezone: string): { total: number; planned: number } {
  const inWeek = confirmedLogs(logs).filter((entry) => {
    const { dateKey } = toInsightsObservation(new Date(entry.loggedAt), timezone);
    return dateKey >= week.startDate && dateKey <= week.endDate;
  });
  return { total: inWeek.length, planned: inWeek.filter((entry) => entry.logSource === 'AURA_PLANNED').length };
}

export function summarizeRecentActivities(logs: readonly ActivityLog[], timezone: string, now: Date): RecentActivities {
  const counts = new Map(lastNCalendarDateKeys(timezone, now, RECENT_DAYS).map((date) => [date, 0]));
  const parts = new Map<InsightsDayPart, number>();
  const periods = new Map<string, number>();
  let total = 0;
  for (const entry of confirmedLogs(logs)) {
    const { dateKey, dayPart } = toInsightsObservation(new Date(entry.loggedAt), timezone);
    const sofar = counts.get(dateKey);
    if (sofar === undefined) continue;
    counts.set(dateKey, sofar + 1);
    total += 1;
    parts.set(dayPart, (parts.get(dayPart) ?? 0) + 1);
    const period = periodName(entry.activeWindow);
    periods.set(period, (periods.get(period) ?? 0) + 1);
  }
  const [top] = [...parts].sort((a, b) => b[1] - a[1]);
  return {
    total,
    days: [...counts].map(([date, count]) => ({ date, count })),
    mostly: top && total >= MIN_FOR_TIME_OF_DAY && top[1] * 2 > total ? top[0] : null,
    periods: [...periods].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

function periodName(activeWindow: string | null | undefined): string {
  const key = panchangKey(activeWindow) || 'NEUTRAL';
  if (key === 'NEUTRAL') return 'No named period';
  if (key === 'UNAVAILABLE') return 'Period not known';
  return panchangDisplayName(activeWindow);
}

/** Monday-first weeks for the calendar; null pads the days outside the period. */
export function calendarWeeks<T extends { date: string }>(days: readonly T[]): (T | null)[][] {
  if (days.length === 0) return [];
  const mondayFirst = (date: string) => (getWeekdayForDateStr(date) + 6) % 7;
  const cells: (T | null)[] = [...Array(mondayFirst(days[0].date)).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

export const DAY_PART_WORDS: Record<InsightsDayPart, string> = { MORNING: 'in the morning', AFTERNOON: 'in the afternoon', EVENING: 'in the evening', NIGHT: 'at night' };
export const countOf = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
