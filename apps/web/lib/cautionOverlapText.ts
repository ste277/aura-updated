/**
 * AURA-HOME-FIX-02 (D3) -- the caution-overlap wording for an absolute time
 * interval on Home (timeline opportunities, the Right Now spotlight), from
 * the shared describeCautionOverlaps/formatCautionOverlapList helpers and the
 * SAME day windows Home already received (page.tsx mappedTimelineWindows,
 * whose names are `type.replace('_', ' ')`). Pure; no clock.
 */
import { describeCautionOverlaps, formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import { isSolarWindowType, type SolarWindowType } from '../../../packages/panchang/src/windows';
import { getMinuteOfDayInTimezone } from './timezone';

/** Canonical window names (windows.ts labels) -- the names every surface's
 * overlap text uses. */
export const CANONICAL_WINDOW_LABEL: Partial<Record<SolarWindowType, string>> = {
  BRAHMA: 'Brahma Muhurtham',
  ABHIJIT: 'Abhijit Muhurtham',
  RAHU_KALAM: 'Rahu Kalam',
  GULIKA: 'Gulika Kalam',
  YAMA: 'Yama Gandam',
};

/** Home/timeline window names ("RAHU KALAM", "Gulika") -> canonical type. */
export function toSolarWindowType(name: string): SolarWindowType | null {
  const candidate = name.trim().toUpperCase().replace(/\s+/g, '_');
  return isSolarWindowType(candidate) ? candidate : null;
}

export function describeIntervalCautionOverlaps(
  startIso: string,
  endIso: string,
  timezone: string,
  dayWindows: readonly { name: string; startMinute: number; endMinute: number }[]
): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (!(end.getTime() > start.getTime())) return '';
  const startMinute = getMinuteOfDayInTimezone(timezone, start);
  // Same-day interval; an interval past midnight is clamped to the day end.
  const lengthMinutes = Math.round((end.getTime() - start.getTime()) / 60000);
  const endMinute = Math.min(1440, startMinute + lengthMinutes);
  const windows = dayWindows
    .map((w) => ({ type: toSolarWindowType(w.name), label: '', start: w.startMinute, end: w.endMinute }))
    .filter((w): w is { type: SolarWindowType; label: string; start: number; end: number } => w.type !== null)
    .map((w) => ({ ...w, label: CANONICAL_WINDOW_LABEL[w.type] ?? w.type }));
  const overlaps = describeCautionOverlaps(startMinute, endMinute, windows);
  return formatCautionOverlapList(overlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapLength })));
}
