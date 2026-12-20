import type { PanchangWindowSpan } from '../../../packages/panchang/src/panchangDay';
import { getMinuteOfDayInTimezone } from './timezone';

/**
 * A day's Panchang windows in time order with the stretches between them
 * filled in as "Neutral Flow" -- the shape Home, Today's Rhythm and the
 * Panchang Dial read. Moved unchanged out of app/page.tsx (AURA-UX-02
 * Explore) so the dial can show any calendar date the same way. Presentation
 * only: it calculates no window.
 */
export interface DayTimelineWindow {
  name: string;
  startMinute: number;
  endMinute: number;
  startTime: string;
  endTime: string;
  type: string;
  color: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapDayTimeline(windows: readonly any[]): DayTimelineWindow[] {
  const parseMinute = (val: any) => {
    if (typeof val === 'number' && !isNaN(val)) return val;
    if (typeof val === 'string' && val.includes(':')) {
      const [h, m] = val.split(':').map(Number);
      if (!isNaN(h) && !isNaN(m)) return h * 60 + m;
    }
    return 0;
  };

  const formatTime = (m: number) => {
    const totalMins = Math.floor(m) % 1440;
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const period = hrs >= 12 ? 'PM' : 'AM';
    const displayHr = hrs % 12 === 0 ? 12 : hrs % 12;
    return `${displayHr}:${String(mins).padStart(2, '0')} ${period}`;
  };

  const rawWindows = windows
    .map((w: any) => {
      const windowType = w.type || w.windowType || w.name || 'NEUTRAL';
      const cleanName = String(windowType).replace('_', ' ');

      const sMin = parseMinute(w.startMinutes ?? w.startMinute ?? w.start);
      const eMin = parseMinute(w.endMinutes ?? w.endMinute ?? w.end);

      const isFriction = cleanName.includes('RAHU') || cleanName.includes('YAMA');
      const isAuspicious = cleanName.includes('ABHIJIT') || cleanName.includes('VIJAYA');

      return {
        name: cleanName,
        startMinute: sMin,
        endMinute: eMin,
        startTime: formatTime(sMin),
        endTime: formatTime(eMin),
        type: isFriction ? 'friction' : isAuspicious ? 'auspicious' : 'neutral',
        color: isFriction ? '#fb6b6b' : isAuspicious ? '#4ade80' : '#facc15',
      };
    })
    .sort((a, b) => a.startMinute - b.startMinute);

  const completeTimeline: typeof rawWindows = [];
  let currentCursor = 0;

  rawWindows.forEach((win) => {
    if (win.startMinute > currentCursor) {
      completeTimeline.push({
        name: 'Neutral Flow',
        startMinute: currentCursor,
        endMinute: win.startMinute,
        startTime: formatTime(currentCursor),
        endTime: formatTime(win.startMinute),
        type: 'neutral',
        color: '#64748b',
      });
    }
    completeTimeline.push(win);
    currentCursor = Math.max(currentCursor, win.endMinute);
  });

  if (currentCursor < 1440) {
    completeTimeline.push({
      name: 'Neutral Flow',
      startMinute: currentCursor,
      endMinute: 1440,
      startTime: formatTime(currentCursor),
      endTime: '12:00 AM',
      type: 'neutral',
      color: '#64748b',
    });
  }

  return completeTimeline;
}

/** The same timeline for a PanchangDay (any date): its ISO instants read as local minutes of that day. */
export function timelineFromPanchangDay(windows: readonly PanchangWindowSpan[], timezone: string): DayTimelineWindow[] {
  return mapDayTimeline(
    windows.map((w) => ({
      type: w.type,
      startMinutes: getMinuteOfDayInTimezone(timezone, new Date(w.start)),
      endMinutes: getMinuteOfDayInTimezone(timezone, new Date(w.end)),
    }))
  );
}
