/**
 * AURA-UX-02 -- how a day and its mood are put on screen, shared by Daily Reflection, My Reflections and Insights.
 * Holds no request and no journal text, so a screen can use it without any path to the private words.
 */
import type { IconName } from '../components/Icon';
import type { Mood } from './reflectionRules';

export const MOOD_ICON: Record<Mood, IconName> = { HEAVY: 'moodHeavy', LOW: 'moodLow', OKAY: 'moodOkay', GOOD: 'moodGood', BRIGHT: 'moodBright' };

/** A calendar day in words; it belongs to no timezone. */
export function formatDay(date: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${date}T00:00:00.000Z`));
}
/** "Friday, December 18"; with the year when it is not `today`'s. */
export function reflectionDayName(date: string, today: string): string {
  return formatDay(date, { weekday: 'long', month: 'long', day: 'numeric', ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}
