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
 * AURA-AUTH-SESSION-01-I2-R6 (39271) -- THE client session lifecycle contract.
 *
 *   unverified  -- initially, and after a sign-out the server did not confirm,
 *                  until a definitive session check;
 *   active      -- a definitive session check said "signed in";
 *   signing_out -- a sign-out is in flight;
 *   signed_out  -- the server confirmed the sign-out, or a definitive check
 *                  said "signed out".
 *
 * Authenticated work (requests, navigation into authenticated views, their
 * interactive controls) is USABLE only while `active`. `unverified` and
 * `signing_out` hold it; `signed_out` is never usable. The generation
 * advances whenever a session ends or a new one is confirmed after it, so
 * work called in one session can never dispatch or deliver in another. Only
 * the session check (`fetchSessionBootstrap`) and logout (`signOutDurably`)
 * bypass the lifecycle -- they are what resolve it.
 *
 * Framework-free; the Home page keeps one instance per mount.
 */
export type AuthLifecycle = 'unverified' | 'active' | 'signing_out' | 'signed_out';
export type SignOutOutcome = 'signed_out' | 'failed';

export interface AuthFence {
  begin(): number | null;
  isCurrent(ticket: number | null): boolean;
  startSignOut(): void;
  /**
   * `outcome` is REQUIRED: only 'signed_out' (the server confirmed the
   * revocation) ends the session. Anything else -- including a missing
   * outcome -- leaves the session `unverified`, never signed out or verified.
   */
  endSignOut(outcome: SignOutOutcome): void;
  readonly signingOut: boolean;
  readonly lifecycle: AuthLifecycle;
  readonly generation: number;
  /** `lifecycle === 'active'`: authenticated work may dispatch / be delivered / be navigated to. */
  readonly usable: boolean;
  /** A definitive session check said "signed in" (ignored while a sign-out is in flight). */
  confirmSignedIn(): void;
  /** A definitive session check said "signed out" (ignored while a sign-out is in flight). */
  confirmSignedOut(): void;
  /** Resolves at the next lifecycle or generation transition. */
  nextChange(): Promise<void>;
  /** Called after every transition; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

export function createAuthFence(): AuthFence {
  let epoch = 0;
  let signingOut = false;
  let generation = 0;
  let lifecycle: AuthLifecycle = 'unverified';
  let waiters: Array<() => void> = [];
  const listeners = new Set<() => void>();
  const transition = (next: AuthLifecycle, newGeneration: boolean) => {
    if (next === lifecycle && !newGeneration) return;
    lifecycle = next;
    if (newGeneration) generation++;
    const wake = waiters;
    waiters = [];
    for (const w of wake) w();
    for (const l of [...listeners]) l();
  };
  return {
    begin: () => (signingOut ? null : epoch),
    isCurrent: (ticket) => ticket !== null && ticket === epoch && !signingOut,
    startSignOut: () => {
      signingOut = true;
      epoch++;
      transition('signing_out', false);
    },
    endSignOut: (outcome: SignOutOutcome) => {
      signingOut = false;
      epoch++;
      if (outcome === 'signed_out') transition('signed_out', lifecycle !== 'signed_out');
      else transition('unverified', false);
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
    get usable() {
      return lifecycle === 'active';
    },
    confirmSignedIn: () => {
      if (signingOut) return;
      transition('active', lifecycle === 'signed_out');
    },
    confirmSignedOut: () => {
      if (signingOut) return;
      transition('signed_out', lifecycle !== 'signed_out');
    },
    nextChange: () => new Promise<void>((resolve) => waiters.push(resolve)),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** An authenticated request was not dispatched, or its outcome was discarded, because its session ended. */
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
 * Waits until authenticated work called in `generation` may proceed: returns
 * once the lifecycle is `active` in that generation; throws
 * SessionFencedError once it is `signed_out` or a newer generation. Rechecked
 * after EVERY wait, and the caller acts in the same synchronous step as the
 * return -- nothing can change in between.
 */
async function awaitUsable(fence: AuthFence, generation: number): Promise<void> {
  for (;;) {
    if (fence.generation !== generation || fence.lifecycle === 'signed_out') throw new SessionFencedError();
    if (fence.lifecycle === 'active') return;
    await fence.nextChange();
  }
}

/**
 * AURA-AUTH-SESSION-01-I2-R5/R6 -- the ONE session boundary for the Home
 * page's authenticated reads, writes, refreshes and delayed callbacks. A
 * request is bound to the generation current when it is CALLED:
 *
 * - DISPATCH happens only while `active` in that generation, checked
 *   immediately before the request is sent (after any wait); a request called
 *   while signed out, or whose session ended while it waited, is never sent;
 * - its OUTCOME -- the response, a body read, or a REJECTION (network
 *   failure) -- is delivered only under the same rule: while a sign-out is
 *   pending or unverified it is held; if the session ended it becomes
 *   SessionFencedError, so a late failure can never look like "offline" and
 *   trigger a queue write, and a late success can never repopulate state;
 * - already-dispatched server work is NOT cancelled; only its outcome is
 *   withheld.
 */
export function createFencedFetch(fence: AuthFence, fetchImpl: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const generation = fence.generation;
    await awaitUsable(fence, generation);
    let res: Response;
    try {
      res = await fetchImpl(input, init);
    } catch (err) {
      await awaitUsable(fence, generation);
      throw err;
    }
    await awaitUsable(fence, generation);
    const guard = <T>(read: () => Promise<T>) => async () => {
      let value: T;
      try {
        value = await read();
      } catch (err) {
        await awaitUsable(fence, generation);
        throw err;
      }
      await awaitUsable(fence, generation);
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
