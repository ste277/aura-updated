/**
 * AURA-AUTH-SESSION-01-I2 -- client-side session outcomes (design §3 B6, §7 D8, §9).
 *
 * - A 503 (or any non-2xx, or no network) from GET /api/auth/session is
 *   "unknown": the client keeps what it has and retries. It is NEVER read as
 *   signed out, and no local state is dropped (N7).
 * - Sign-out succeeds ONLY on a 200 from POST /api/auth/logout, which the
 *   server sends only after the revocation is durably committed. There is no
 *   local-only logout. SIGN_OUT_FAILED_MESSAGE below is the ONE failed-sign-out
 *   message (AUTH D8; lib/signOut.ts re-exports it).
 * - 39310/39311 (AUTH + Android convergence): the app signs out ONLY through
 *   lib/signOut.ts performSignOut -- ONE account-bound attempt, then a bounded
 *   read-only reconciliation, never an automatic retry. (39312: AUTH's earlier
 *   one-automatic-retry helper signOutDurably had no caller and was removed.)
 *
 * Framework-free so it is directly testable.
 */

export type SessionBootstrap<T = unknown> =
  | { readonly kind: 'signed_in'; readonly data: T }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'unknown' };

type FetchLike = (input: string, init?: { method?: string; cache?: 'no-store' }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export async function fetchSessionBootstrap<T extends { user?: unknown }>(fetchImpl: FetchLike): Promise<SessionBootstrap<T>> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl('/api/auth/session', { cache: 'no-store' });
  } catch {
    return { kind: 'unknown' };
  }
  if (!res.ok) return { kind: 'unknown' };
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    return { kind: 'unknown' };
  }
  if (!data || typeof data !== 'object') return { kind: 'unknown' };
  return data.user ? { kind: 'signed_in', data } : { kind: 'signed_out' };
}

export const SIGN_OUT_FAILED_MESSAGE = "Couldn't sign out. Try again.";

/**
 * AURA-AUTH-SESSION-01-I2-R1..R8 -- the session fence is now THE per-tab
 * session store (lib/sessionStore.ts) and the authenticated transport
 * (lib/apiTransport.ts). These exports keep the earlier names for existing
 * callers and tests:
 *
 * - `createAuthFence()` -- an independent SessionStore (tests / probes); the
 *   app uses the shared `sessionStore`;
 * - `createFencedFetch(store, fetchImpl)` -- the R8 transport over that store
 *   (synchronous dispatch gate, session-bound outcomes), fetch-shaped.
 *
 * The R1 refresh tickets (`begin()` / `isCurrent(ticket)`) are unchanged.
 */
import { SessionStore, type AuthLifecycle, type SignOutOutcome } from './sessionStore';
import { createTransport, isSessionFencedError, SessionNotDispatchedError, SessionOutcomeUnconfirmedError } from './apiTransport';

export type { AuthLifecycle, SignOutOutcome };
export type AuthFence = SessionStore;
export { isSessionFencedError, SessionNotDispatchedError, SessionOutcomeUnconfirmedError };
/** @deprecated name kept for callers; both boundary errors satisfy `isSessionFencedError`. */
export const SessionFencedError = SessionOutcomeUnconfirmedError;

export function createAuthFence(): AuthFence {
  return new SessionStore();
}

export function createFencedFetch(fence: AuthFence, fetchImpl: typeof fetch): typeof fetch {
  return createTransport(fence, fetchImpl).fetch;
}
