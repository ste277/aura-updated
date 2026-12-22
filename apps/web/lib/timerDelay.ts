/**
 * Browsers and Node run a setTimeout delay above 2^31 - 1 ms (about 24.86 days) at once. A refresh timed to a
 * server instant minus the device clock can exceed that when the device clock is far behind, and a timer that
 * fires at once and reschedules itself becomes a request loop. Returns the delay to use, or null for "do not set
 * a timer" (already due, unknown, or beyond what a timer can wait for).
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

export function boundedTimerDelay(targetMs: number, nowMs: number): number | null {
  const delay = targetMs - nowMs;
  return Number.isFinite(delay) && delay > 0 && delay <= MAX_TIMER_DELAY_MS ? delay : null;
}
