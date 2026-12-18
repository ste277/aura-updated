import { getMinuteOfDayInTimezone } from './timezone';

/**
 * AURA-UX-02-I2 -- the part of the day Home is arranged for, in the user's
 * timezone, on the same boundaries as Home's greeting (Good Morning before
 * 12:00, Good Afternoon until 17:00, Good Evening after), so the layout and
 * the greeting never disagree.
 */
export type HomeDaypart = 'morning' | 'afternoon' | 'evening';

export function homeDaypart(now: Date, timezone: string): HomeDaypart {
  const hour = Math.floor(getMinuteOfDayInTimezone(timezone, now) / 60);
  if (hour >= 17) return 'evening';
  if (hour >= 12) return 'afternoon';
  return 'morning';
}

/** Section order per daypart (documentation and tests; HomeDashboard renders this order). */
export const HOME_SECTION_ORDER: Record<HomeDaypart, readonly string[]> = {
  morning: ['rightNow', 'planDay', 'yourDay', 'ask', 'people', 'briefing', 'reflection'],
  // After the morning, Plan my day is a row inside the Ask card (not its own section).
  // Afternoon leads with quick entry (deciding what to do next), then the rest of the day.
  afternoon: ['rightNow', 'ask', 'yourDay', 'people', 'briefing', 'reflection'],
  evening: ['rightNow', 'reflection', 'yourDay', 'ask', 'people', 'briefing'],
};
