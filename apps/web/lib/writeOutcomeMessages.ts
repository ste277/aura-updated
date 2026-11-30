/**
 * AURA-ANDROID-REL-04 (#392; agreed with AUTH #407, 2026-11-30) -- the user-facing wording of the write-outcome
 * classes used by the My Groups and Moments write funnels (groupsRequest, momentsRequest). The names and texts are
 * identical to AUTH I2-R9's lib/sessionOperation.tsx exports, so convergence only changes the import path.
 * Strings only: the classification lives inside each funnel, and the transport is the existing account binding.
 */
/** NOT-SENT: refused before dispatch while the operation's account is still current. */
export const NOT_SENT_MESSAGE = 'Not sent: you were signed out. Nothing was changed.';
/** UNCONFIRMED: dispatched, but no valid answer (lost response, unreadable or invalid body, unreadable error page). */
export const UNCONFIRMED_WRITE_MESSAGE = "Aura couldn't confirm whether this was saved. Check before trying again.";
/** R24 (F2): a reconciliation read after a write failed; the view, any open picker and the write's outcome stay. */
export const REFRESH_FAILED_MESSAGE = "Aura couldn't refresh this, so what you see may be out of date.";
