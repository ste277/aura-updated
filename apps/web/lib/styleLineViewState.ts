/**
 * Personal Style Guidance -- Home line visibility, per user, on this device.
 *
 * Reuses the established try/catch-guarded, per-user localStorage pattern of
 * lib/dailyBriefingViewState.ts (no new server persistence or migration):
 * - "dismiss for today": a "YYYY-MM-DD" local date; the line returns the next
 *   local day (string equality against the briefing's own localDate).
 * - "hide": a persistent flag until the user turns it back on.
 * Limitation: both preferences are per device, not synced across devices.
 * Storage failures (private mode, quota) degrade to "show", never crash.
 */

const DISMISSED_PREFIX = 'aura_style_line_dismissed_date_';
const HIDDEN_PREFIX = 'aura_style_line_hidden_';

export function isStyleLineDismissedFor(userId: string, localDate: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(DISMISSED_PREFIX + userId) === localDate;
  } catch {
    return false;
  }
}

export function dismissStyleLineFor(userId: string, localDate: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(DISMISSED_PREFIX + userId, localDate);
  } catch {
    // Storage unavailable: the line is hidden for this render only.
  }
}

export function isStyleLineHidden(userId: string): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(HIDDEN_PREFIX + userId) === '1';
  } catch {
    return false;
  }
}

export function setStyleLineHidden(userId: string, hidden: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (hidden) localStorage.setItem(HIDDEN_PREFIX + userId, '1');
    else localStorage.removeItem(HIDDEN_PREFIX + userId);
  } catch {
    // Storage unavailable.
  }
}
