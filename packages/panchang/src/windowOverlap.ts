/**
 * Pure presentation helper: detects overlaps between already-calculated
 * PanchangWindowSpans. This does NOT compute Muhurta scoring or decide
 * whether an overlap is "good" or "bad" -- it only reports which windows
 * share time with which other windows, so the UI can render that fact
 * honestly (e.g. "Abhijit overlaps Rahu Kalam") instead of silently
 * presenting a window as if it were the only thing happening then.
 */

import type { PanchangWindowSpan } from './panchangDay';
import { isInauspiciousCommencementWindow, type SolarWindowType } from './windows';

export interface WindowOverlap {
  window: PanchangWindowSpan;
  /** Every other window whose [start, end) shares time with `window`. */
  overlaps: PanchangWindowSpan[];
}

/**
 * For each window, finds every OTHER window in the same list whose span
 * overlaps it. Two windows overlap when `aStart < bEnd && bStart < aEnd`
 * (standard half-open interval overlap -- windows that merely touch at a
 * shared boundary instant do not count as overlapping).
 *
 * Returns one entry per input window, in the same order, each listing its
 * own overlaps (empty array if none). Never mutates or reorders the input.
 */
export function findWindowOverlaps(windows: PanchangWindowSpan[]): WindowOverlap[] {
  const parsed = windows.map((w) => ({ window: w, startMs: Date.parse(w.start), endMs: Date.parse(w.end) }));

  return parsed.map((a, indexA) => ({
    window: a.window,
    overlaps: parsed
      .filter((b, indexB) => indexB !== indexA && a.startMs < b.endMs && b.startMs < a.endMs)
      .map((b) => b.window),
  }));
}

// ============================================================
// AURA-HOME-FIX-02 (D3) -- the ONE shared description of how an interval
// overlaps commencement-caution windows (Rahu Kalam, Yamaganda, Gulika:
// isInauspiciousCommencementWindow), used by Home, Daily Guidance, the
// full-day timeline, Explore, Find a Time and Ask Aura so they can never
// name different cautions for the same span. Pure and unit-agnostic: the
// caller supplies `start`/`end` on any single linear axis (minute-of-day or
// epoch milliseconds) and the result is reported on that same axis. Purely
// descriptive -- it never scores, ranks or blocks anything.
// ============================================================


export type CautionOverlapCoverage = 'FULL' | 'PARTIAL';

export interface CautionOverlapInput {
  type: SolarWindowType;
  label: string;
  start: number;
  end: number;
}

export interface CautionOverlap {
  type: SolarWindowType;
  label: string;
  /** The caution window's own full span. */
  windowStart: number;
  windowEnd: number;
  /** The shared part of the subject interval and the caution window. */
  overlapStart: number;
  overlapEnd: number;
  /** Length of the shared part, in the axis unit (minutes on a minute axis). */
  overlapLength: number;
  /** FULL: the WHOLE subject interval lies inside this caution window;
   * PARTIAL: only part of it does. Always relative to the subject. */
  coverage: CautionOverlapCoverage;
}

/**
 * Every caution window that shares time with `[start, end)` (half-open, the
 * same `aStart < bEnd && bStart < aEnd` rule as findWindowOverlaps and
 * windows.ts's intervalsOverlap -- touching boundaries do not overlap),
 * ordered by overlap start then type. Non-caution windows in `windows` are
 * ignored. A zero-length or inverted subject interval has no overlaps.
 */
export function describeCautionOverlaps(
  start: number,
  end: number,
  windows: readonly CautionOverlapInput[],
  /** Which windows to report. Default: the commencement cautions. A caution
   * row (e.g. the full-day timeline's Gulika row) passes the complement to
   * report the favourable windows it overlaps, with the same arithmetic. */
  include: (type: SolarWindowType) => boolean = isInauspiciousCommencementWindow
): CautionOverlap[] {
  if (!(end > start)) return [];
  return windows
    .filter((w) => include(w.type) && w.end > w.start && start < w.end && w.start < end)
    .map((w) => {
      const overlapStart = Math.max(start, w.start);
      const overlapEnd = Math.min(end, w.end);
      return {
        type: w.type,
        label: w.label,
        windowStart: w.start,
        windowEnd: w.end,
        overlapStart,
        overlapEnd,
        overlapLength: overlapEnd - overlapStart,
        coverage: (w.start <= start && end <= w.end ? 'FULL' : 'PARTIAL') as CautionOverlapCoverage,
      };
    })
    .sort((a, b) => a.overlapStart - b.overlapStart || a.type.localeCompare(b.type));
}

/** Consistent user-facing phrase for a list of caution overlaps, e.g.
 * "Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)" or
 * "Rahu Kalam (throughout)". Every surface uses this one wording. */
export function formatCautionOverlapList(overlaps: readonly { label: string; coverage: CautionOverlapCoverage; minutes: number }[]): string {
  const parts = overlaps.map((o) => (o.coverage === 'FULL' ? `${o.label} (throughout)` : `${o.label} (${Math.round(o.minutes)} min, partial)`));
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
