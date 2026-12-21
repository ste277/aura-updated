import { getDatePartsInTimezone } from './timezone';

/**
 * AURA-UX-02 Plan -- My plans, one group per calendar day in the plan's own
 * zone (its event location's, else the user's). planFormatting's `when`
 * compares UTC dates, so a 5:00 AM plan in Chennai read "Today" the evening
 * before; the headings here use the local date.
 */
interface DayPlan {
  plannedStartAt: string;
  eventTimezone?: string;
}

const shiftDate = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
};

export function planLocalDate(plan: DayPlan, timezone: string): string {
  return getDatePartsInTimezone(plan.eventTimezone ?? timezone, new Date(plan.plannedStartAt)).dateStr;
}

/** "Today", "Yesterday", "Tomorrow", else "Wed, Dec 23" (with the year when it is another one). */
export function planDayLabel(date: string, today: string): string {
  if (date === today) return 'Today';
  if (date === shiftDate(today, 1)) return 'Tomorrow';
  if (date === shiftDate(today, -1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 12)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(date.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' as const } : {}) });
}

export function planDayOf(plan: DayPlan, timezone: string, now: Date): string {
  return planDayLabel(planLocalDate(plan, timezone), getDatePartsInTimezone(timezone, now).dateStr);
}

/** Days in order; plans keep the given order within a day, and plans on the same day share one group. */
export function groupPlansByDay<T extends DayPlan>(plans: readonly T[], timezone: string, now: Date): Array<{ date: string; label: string; plans: T[] }> {
  const today = getDatePartsInTimezone(timezone, now).dateStr;
  const groups: Array<{ date: string; label: string; plans: T[] }> = [];
  for (const plan of plans) {
    const date = planLocalDate(plan, timezone);
    const group = groups.find((g) => g.date === date);
    if (group) group.plans.push(plan);
    else groups.push({ date, label: planDayLabel(date, today), plans: [plan] });
  }
  // Two places can be on different days at one moment, so start order alone does not give day order.
  return groups.sort((a, b) => a.date.localeCompare(b.date));
}

export function planStartTime(plan: DayPlan, timezone: string): string {
  return new Date(plan.plannedStartAt).toLocaleTimeString('en-US', { timeZone: plan.eventTimezone ?? timezone, hour: 'numeric', minute: '2-digit' });
}
