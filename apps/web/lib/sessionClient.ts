/**
 * AURA-AUTH-SESSION-01-I2 -- client-side session outcomes (design §3 B6, §7 D8, §9).
 *
 * - A 503 (or any non-2xx, or no network) from GET /api/auth/session is
 *   "unknown": the client keeps what it has and retries. It is NEVER read as
 *   signed out, and no local state is dropped (N7).
 * - Sign-out succeeds ONLY on a 200 from POST /api/auth/logout, which the
 *   server sends only after the revocation is durably committed. Otherwise it
 *   retries once automatically, then reports failure ("Couldn't sign out. Try
 *   again.") and the user stays signed in. There is no local-only logout.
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
export const SIGN_OUT_RETRY_DELAY_MS = 1000;

/** 'signed_out' only after a 200 (revocation durably committed); 'failed' after one automatic retry. */
export async function signOutDurably(
  fetchImpl: FetchLike,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<'signed_out' | 'failed'> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl('/api/auth/logout', { method: 'POST' });
      if (res.status === 200) return 'signed_out';
    } catch {
      // network failure: the outcome is unknown, so it is not a sign-out
    }
    if (attempt === 1) await wait(SIGN_OUT_RETRY_DELAY_MS);
  }
  return 'failed';
}

/**
 * AURA-AUTH-SESSION-01-I2-R1 (39246-05) -- fences authenticated client work
 * around sign-out. Every refresh takes a ticket with `begin()` and applies its
 * results only while `isCurrent(ticket)` holds:
 *
 * - while a sign-out is in flight, `begin()` returns null: no new
 *   authenticated work starts (paused);
 * - starting AND ending a sign-out each advance the epoch, so a refresh that
 *   was in flight before or during the sign-out can never apply its result
 *   afterwards -- it cannot restore the signed-in state after a confirmed
 *   logout, nor overwrite state after a failed one;
 * - after a sign-out ends (success, or failure with one retry already spent),
 *   work resumes: a re-authentication or a re-check takes a fresh ticket.
 *
 * Framework-free; the Home page keeps one instance per mount.
 */
export interface AuthFence {
  begin(): number | null;
  isCurrent(ticket: number | null): boolean;
  startSignOut(): void;
  /**
   * I2-R5 (39248 F5): `outcome` says how the sign-out ended. 'signed_out' (the
   * server confirmed the revocation) starts a new session generation; anything
   * else ('failed', the default) leaves the session UNVERIFIED until a
   * definitive session check (`confirmSignedIn` / `confirmSignedOut`).
   */
  endSignOut(outcome?: 'signed_out' | 'failed'): void;
  readonly signingOut: boolean;
  /** I2-R5: where the session lifecycle stands (see `createFencedFetch`). */
  readonly lifecycle: AuthLifecycle;
  /** I2-R5: advances exactly when the client learns the session ended (a confirmed sign-out or a definitive "signed out"). */
  readonly generation: number;
  /** I2-R5: a definitive session check said "signed in". */
  confirmSignedIn(): void;
  /** I2-R5: a definitive session check said "signed out". */
  confirmSignedOut(): void;
  /** I2-R5: resolves once authenticated work may start (not while signing out or unverified). */
  whenUsable(): Promise<void>;
}

/**
 * I2-R5 (39248 F5): 'active' -- signed in, or not yet contradicted (initial);
 * 'signing_out' -- a sign-out is in flight; 'unverified' -- a sign-out failed
 * and no definitive session check has happened since; 'signed_out'.
 */
export type AuthLifecycle = 'active' | 'signing_out' | 'unverified' | 'signed_out';

export function createAuthFence(): AuthFence {
  let epoch = 0;
  let signingOut = false;
  let generation = 0;
  let lifecycle: AuthLifecycle = 'active';
  const waiters = new Set<() => void>();
  const usable = () => lifecycle === 'active' || lifecycle === 'signed_out';
  const wake = () => {
    if (!usable()) return;
    for (const w of [...waiters]) w();
    waiters.clear();
  };
  const endSession = () => {
    if (lifecycle !== 'signed_out') generation++;
    lifecycle = 'signed_out';
  };
  return {
    begin: () => (signingOut ? null : epoch),
    isCurrent: (ticket) => ticket !== null && ticket === epoch && !signingOut,
    startSignOut: () => {
      signingOut = true;
      epoch++;
      lifecycle = 'signing_out';
    },
    endSignOut: (outcome = 'failed') => {
      signingOut = false;
      epoch++;
      if (outcome === 'signed_out') endSession();
      else lifecycle = 'unverified';
      wake();
    },
    get signingOut() {
      return signingOut;
    },
    get lifecycle() {
      return lifecycle;
    },
    get generation() {
      return generation;
    },
    confirmSignedIn: () => {
      if (signingOut) return;
      lifecycle = 'active';
      wake();
    },
    confirmSignedOut: () => {
      if (signingOut) return;
      endSession();
      wake();
    },
    whenUsable: () => (usable() ? Promise.resolve() : new Promise<void>((resolve) => waiters.add(resolve))),
  };
}

/** I2-R5: an authenticated request or its result was dropped because the session changed (or ended) around it. */
export class SessionFencedError extends Error {
  constructor() {
    super('The session changed; this request was not started or its result was discarded.');
    this.name = 'SessionFencedError';
  }
}
export function isSessionFencedError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'SessionFencedError';
}

/**
 * AURA-AUTH-SESSION-01-I2-R5 (39248 F5) -- the ONE session boundary for the
 * Home page's authenticated reads, writes, refreshes and delayed callbacks.
 * A request is bound to the session generation current when it is CALLED:
 *
 * - it does not START while a sign-out is pending or after a failed sign-out
 *   until a definitive session check (it waits; nothing is sent);
 * - if the session ended in the meantime (confirmed sign-out, or a definitive
 *   "signed out"), it is never sent: SessionFencedError;
 * - a request already sent whose response (or body) arrives after the
 *   session ended yields SessionFencedError instead of its result, so a
 *   stale response can never repopulate the signed-out UI. The server-side
 *   operation itself may still have completed: dispatched work is not
 *   cancelled, only its result is discarded.
 */
export function createFencedFetch(fence: AuthFence, fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const generation = fence.generation;
    await fence.whenUsable();
    if (fence.generation !== generation) throw new SessionFencedError();
    const res = await fetchImpl(input, init);
    if (fence.generation !== generation) throw new SessionFencedError();
    const guard = <T>(read: () => Promise<T>) => async () => {
      const value = await read();
      if (fence.generation !== generation) throw new SessionFencedError();
      return value;
    };
    return new Proxy(res, {
      get(target, prop) {
        if (prop === 'json' || prop === 'text' || prop === 'blob' || prop === 'arrayBuffer' || prop === 'formData') {
          return guard(() => (target[prop] as () => Promise<unknown>).call(target));
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }) as typeof fetch;
}
