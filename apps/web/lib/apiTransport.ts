/**
 * AURA-AUTH-SESSION-01-I2-R8 (39276) -- THE authenticated client transport.
 * Imported explicitly (`apiFetch`, `apiRequest`); never installed over
 * `window.fetch`.
 *
 * Dispatch: a request is bound to the session generation current when it is
 * CALLED. It is sent only while the store is `active` in that generation, and
 * that check runs in the SAME synchronous turn as the `fetch` call -- either
 * immediately, or inside the store's own synchronous transition listener when
 * a held request becomes usable. There is no await between the final check
 * and the fetch invocation.
 *
 * Outcome (response, every body read, and rejection): classified in the
 * settle callback with the same synchronous check, and handed to the caller
 * in that turn:
 *   not_dispatched -- never sent (the session ended, or was never verified);
 *   unconfirmed    -- sent, but its outcome is withheld or unknown (the
 *                     session ended before it could be delivered, it was
 *                     aborted, or the network failed): the server MAY have
 *                     committed it;
 *   response       -- a definitive HTTP answer in the originating session
 *                     (2xx = confirmed success, otherwise confirmed failure).
 * While a sign-out is pending or unverified, the outcome is held; delivered
 * if the same session is re-verified, `unconfirmed` once it has ended.
 * Already-dispatched server work is never claimed cancelled.
 *
 * State-changing effects after delivery must still be bound to the
 * generation: Home's authenticated tree is keyed by it (unmounted when it
 * ends), and effects outside React use `sessionStore.runIfCurrent`.
 */
import { sessionStore, type SessionStore } from './sessionStore';
// AURA-AUTH-DEV-01: from the import-free leaf, never from lib/sessionClient.ts (which imports this module).
import { fetchSessionBootstrap } from './sessionBootstrap';

export type ApiOutcome =
  | { readonly kind: 'not_dispatched'; readonly generation: number; readonly reason: NotDispatchedReason }
  | { readonly kind: 'unconfirmed'; readonly generation: number; readonly reason: 'session_ended' | 'aborted' | 'network'; readonly error?: unknown }
  | { readonly kind: 'response'; readonly generation: number; readonly response: Response };

/**
 * Why a request was never sent. AURA-AUTH-SESSION-01-I2 (40725): `view_ended` -- the view or interaction
 * that issued it ended (unmount, Back, an abandoned effect) before it could be dispatched.
 */
export type NotDispatchedReason = 'session_ended' | 'unverified' | 'view_ended' | 'transition';

/** The request was never sent: its session ended (or was never verified), or its view ended, first. */
export class SessionNotDispatchedError extends Error {
  constructor(readonly reason: NotDispatchedReason = 'session_ended') {
    super(
      reason === 'view_ended'
        ? 'Not sent: the view that issued it ended first.'
        : reason === 'transition'
          ? 'Not sent: signing in or out is in progress on this device. Try again in a moment.'
          : 'Not sent: the session ended or could not be verified first.'
    );
    this.name = 'SessionNotDispatchedError';
  }
}
/** The request (or its body) was sent, but its outcome is not confirmed: the server may have committed it. */
export class SessionOutcomeUnconfirmedError extends Error {
  constructor() {
    super('Sent, but the session ended before the result could be confirmed.');
    this.name = 'SessionOutcomeUnconfirmedError';
  }
}
const FENCED = new Set(['SessionNotDispatchedError', 'SessionOutcomeUnconfirmedError', 'SessionFencedError']);
/** Either session-boundary error. */
export function isSessionFencedError(err: unknown): boolean {
  return !!err && typeof err === 'object' && FENCED.has(String((err as { name?: unknown }).name));
}
export function isNotDispatchedError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'SessionNotDispatchedError';
}
/** Never sent because the issuing view or interaction ended first (40725). */
export function isViewEndedError(err: unknown): boolean {
  return isNotDispatchedError(err) && (err as { reason?: unknown }).reason === 'view_ended';
}
export function isUnconfirmedError(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'SessionOutcomeUnconfirmedError';
}

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function combine(a: AbortSignal, b?: AbortSignal | null): AbortSignal {
  if (!b) return a;
  const c = new AbortController();
  const abort = () => c.abort();
  if (a.aborted || b.aborted) c.abort();
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return c.signal;
}
const isAbort = (err: unknown) => !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError';

/**
 * Runs `step` now and then on every synchronous store transition until it
 * returns true. `step` decides and acts in the same turn it is called.
 */
function whenSettled(store: SessionStore, step: () => boolean): void {
  if (step()) return;
  const off = store.subscribe(() => {
    if (step()) off();
  });
}

export interface Transport {
  /**
   * Callback form: `onOutcome` is invoked synchronously in the turn the outcome is decided.
   * I2-R9: `generation` is the ORIGINATING operation's generation; omitted, the current one (ambient).
   */
  dispatch(input: RequestInfo | URL, init: RequestInit | undefined, onOutcome: (o: ApiOutcome) => void, generation?: number, eligible?: () => boolean): void;
  request(input: RequestInfo | URL, init?: RequestInit): Promise<ApiOutcome>;
  /** fetch-shaped: a Response for a definitive answer; SessionNotDispatchedError / SessionOutcomeUnconfirmedError; the original network error while still current. */
  fetch: typeof fetch;
  /**
   * I2-R9: request and fetch bound to `generation` -- later requests never acquire a newer session.
   * 40725: `eligible` (the issuing view / interaction is still current) is re-evaluated at the actual
   * dispatch point, after any wait; false -> never sent (`view_ended`).
   */
  forGeneration(generation: number, eligible?: () => boolean): { request(input: RequestInfo | URL, init?: RequestInit): Promise<ApiOutcome>; fetch: typeof fetch };
}

/**
 * AUTH + Android convergence (39309). Optional transport hooks:
 *   preflight -- an asynchronous check run BEFORE the final synchronous dispatch step (Android's cross-tab auth
 *                Web Lock query): false = another tab holds the auth transition -> never sent ('transition'). The
 *                session, the view eligibility and the account are all re-checked synchronously AFTER it, with no
 *                await before the fetch call.
 *   observe   -- sees every definitive response (attested account_mismatch -> designated session check;
 *                client_upgrade_required -> reload prompt). It never changes the outcome.
 * The expected-account statement (X-Aura-Expected-Account) is added to every same-origin /api request from the
 * verified account of the generation it is dispatched in, unless the caller stated one; with no verified account
 * nothing is stated (the server then refuses account-scoped requests -- never a guess).
 */
export interface TransportHooks {
  preflight?: () => Promise<boolean> | null;
  observe?: (response: Response) => void;
}
export const EXPECTED_ACCOUNT_HEADER_NAME = 'X-Aura-Expected-Account';
/**
 * 39312 (A4): marks a READ that was issued while this tab's account was unknown and is sent after the session check
 * verified a DIFFERENT account than the tab last knew. The read itself is legitimate (it returns the verified account's
 * data), but it was not a deliberate view by that account, so routes record no "viewed" telemetry for it.
 */
export const ACCOUNT_TRANSITION_HEADER_NAME = 'X-Aura-Account-Transition';
function isSameOriginApi(input: RequestInfo | URL): boolean {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const base = typeof window !== 'undefined' && window.location ? window.location.href : 'http://localhost/';
    const u = new URL(raw, base);
    if (typeof window !== 'undefined' && window.location && u.origin !== window.location.origin) return false;
    return u.pathname === '/api' || u.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}
function stampAccount(store: SessionStore, input: RequestInfo | URL, init: RequestInit | undefined, acrossTransition = false): RequestInit {
  const next: RequestInit = { ...(init ?? {}) };
  const account = store.account;
  if (typeof account !== 'string' || !isSameOriginApi(input)) return next;
  const headers = new Headers(init?.headers ?? (typeof input === 'object' && 'headers' in (input as Request) ? (input as Request).headers : undefined));
  if (!headers.has(EXPECTED_ACCOUNT_HEADER_NAME)) headers.set(EXPECTED_ACCOUNT_HEADER_NAME, account);
  if (acrossTransition) headers.set(ACCOUNT_TRANSITION_HEADER_NAME, '1');
  next.headers = headers;
  return next;
}

/**
 * A request that can change server state. 39312: resolved exactly as fetch resolves the method -- an init method that
 * is present and not undefined wins, even null (fetch sends it as the custom method "null"); otherwise a Request
 * input's own method; otherwise GET -- and FAIL CLOSED: anything that is not plainly a GET, HEAD or OPTIONS string
 * (null, a number, an object) is a write.
 */
export function isWriteRequest(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  let raw: unknown = 'GET';
  if (init && init.method !== undefined) raw = init.method;
  else if (typeof input === 'object' && input !== null && !(input instanceof URL) && 'method' in input) raw = (input as { method?: unknown }).method;
  if (typeof raw !== 'string') return true;
  const m = raw.toUpperCase();
  return m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
}

export function createTransport(store: SessionStore, fetchImpl: FetchImpl, hooks: TransportHooks = {}): Transport {
  const dispatch: Transport['dispatch'] = (input, init, onOutcome, originGeneration, eligible) => {
    const generation = originGeneration ?? store.generation;
    // 39311 (independent finding, MyGroupsBinding D): a WRITE dispatched while this tab's account is UNKNOWN (after an
    // invalidation) may wait for the designated session check -- but it is sent only if that check verifies the SAME
    // account the tab last knew. A different account (A -> unknown -> B) is a transition: never sent under B.
    // Reads keep the B3 contract (verify first, then state the verified account): a view remounted for the new account
    // must load that account's data (R3 B5). 39312: such a read is marked (ACCOUNT_TRANSITION_HEADER_NAME) so no
    // "viewed" telemetry is attributed to the new account for it.
    const knownAtDispatch = typeof store.account === 'string' ? store.account : null;
    const priorAtDispatch = store.lastKnownAccount;
    const write = isWriteRequest(input, init);
    let done = false;
    const finish = (o: ApiOutcome) => {
      if (done) return;
      done = true;
      onOutcome(o);
    };
    // Delivery: decided synchronously, held while signing out / unverified.
    const deliver = (settled: { response: Response } | { error: unknown }) => {
      // 39310: a request its OWN caller aborted (an account-bound operation aborted because a sign-out / transition
      // started) is unconfirmed at once -- it carries no response, so nothing can reach a session that is ending, and
      // holding it would deadlock a sign-out that waits for in-flight account-bound work to settle.
      if ('error' in settled && init?.signal?.aborted) {
        finish({ kind: 'unconfirmed', generation, reason: 'aborted', error: settled.error });
        return;
      }
      whenSettled(store, () => {
        if (store.hasEnded(generation)) {
          finish({ kind: 'unconfirmed', generation, reason: 'session_ended' });
          return true;
        }
        if (!store.isUsableIn(generation)) return false;
        if ('response' in settled) {
          try { hooks.observe?.(settled.response); } catch { /* an observer never changes the outcome */ }
          finish({ kind: 'response', generation, response: guardBody(store, generation, settled.response) });
        }
        else finish({ kind: 'unconfirmed', generation, reason: isAbort(settled.error) ? 'aborted' : 'network', error: settled.error });
        return true;
      });
    };
    // Dispatch: the final authorization and the fetch call are one synchronous step.
    let waiting = false;
    const finalStep = () => whenSettled(store, () => {
      if (store.hasEnded(generation)) {
        finish({ kind: 'not_dispatched', generation, reason: 'session_ended' });
        return true;
      }
      // 40725: the issuing view / interaction must still be current at the dispatch point itself --
      // checked on the first attempt and again whenever a session wait ends, before fetch is called.
      if (eligible && !eligible()) {
        finish({ kind: 'not_dispatched', generation, reason: 'view_ended' });
        return true;
      }
      if (!store.isUsableIn(generation)) {
        if (!store.hasOwner) {
          // Ownerless (a standalone page): refuse only on an "unknown" answer that arrived while waiting.
          if (waiting && store.lastVerificationUnknown) {
            finish({ kind: 'not_dispatched', generation, reason: 'unverified' });
            return true;
          }
          store.ensureVerified();
        }
        waiting = true;
        return false;
      }
      const acrossTransition = knownAtDispatch === null && priorAtDispatch !== null && store.account !== priorAtDispatch;
      if (acrossTransition && write) {
        finish({ kind: 'not_dispatched', generation, reason: 'transition' });
        return true;
      }
      let pending: Promise<Response>;
      try {
        pending = fetchImpl(input, { ...stampAccount(store, input, init, acrossTransition), signal: combine(store.signal, init?.signal) });
      } catch (error) {
        pending = Promise.reject(error);
      }
      pending.then(
        (response) => deliver({ response }),
        (error) => deliver({ error })
      );
      return true;
    });
    // 39309: Android's cross-tab auth lock is consulted BEFORE the final step (never between it and the fetch).
    let pre: Promise<boolean> | null = null;
    try { pre = hooks.preflight?.() ?? null; } catch { pre = Promise.resolve(false); }
    if (!pre) { finalStep(); return; }
    pre.then(
      (clear) => { if (clear) finalStep(); else finish({ kind: 'not_dispatched', generation, reason: 'transition' }); },
      () => finish({ kind: 'not_dispatched', generation, reason: 'transition' })
    );
  };
  const requestIn = (generation: number | undefined, eligible?: () => boolean) => (input: RequestInfo | URL, init?: RequestInit) => new Promise<ApiOutcome>((resolve) => dispatch(input, init, resolve, generation, eligible));
  const fetchIn = (generation: number | undefined, eligible?: () => boolean) =>
    ((input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) =>
        dispatch(
          input,
          init,
          (o) => {
            if (o.kind === 'response') resolve(o.response);
            else if (o.kind === 'not_dispatched') reject(new SessionNotDispatchedError(o.reason));
            else if (o.reason === 'session_ended') reject(new SessionOutcomeUnconfirmedError());
            else reject(o.error ?? new TypeError('Network request failed'));
          },
          generation,
          eligible
        )
      )) as typeof fetch;
  return { dispatch, request: requestIn(undefined), fetch: fetchIn(undefined), forGeneration: (g, eligible) => ({ request: requestIn(g, eligible), fetch: fetchIn(g, eligible) }) };
}

/** Every body read is delivered under the same synchronous rule as the response itself. */
function guardBody(store: SessionStore, generation: number, res: Response): Response {
  const read = (prop: 'json' | 'text' | 'blob' | 'arrayBuffer' | 'formData') => () =>
    new Promise<unknown>((resolve, reject) => {
      let raw: Promise<unknown>;
      try {
        raw = (res[prop] as () => Promise<unknown>).call(res);
      } catch (error) {
        raw = Promise.reject(error);
      }
      const settle = (s: { value: unknown } | { error: unknown }) =>
        whenSettled(store, () => {
          if (store.hasEnded(generation)) {
            reject(new SessionOutcomeUnconfirmedError());
            return true;
          }
          if (!store.isUsableIn(generation)) return false;
          if ('value' in s) resolve(s.value);
          else reject(s.error);
          return true;
        });
      raw.then(
        (value) => settle({ value }),
        (error) => settle({ error })
      );
    });
  return new Proxy(res, {
    get(target, prop) {
      if (prop === 'json' || prop === 'text' || prop === 'blob' || prop === 'arrayBuffer' || prop === 'formData') return read(prop);
      if (prop === 'clone') return () => guardBody(store, generation, target.clone());
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

// ---- the shared transport over the per-tab store ---------------------------------------------------
// The platform fetch is looked up at CALL time (never captured or replaced), so tests and the
// browser supply it the normal way.
const sharedHooks: TransportHooks = {};
const shared = createTransport(sessionStore, (input, init) => globalThis.fetch(input, init), {
  preflight: () => sharedHooks.preflight?.() ?? null,
  observe: (res) => sharedHooks.observe?.(res),
});
/** 39309: installed once by lib/accountSession.ts (cross-tab lock preflight, response observer). */
export function configureSharedTransport(hooks: TransportHooks): void {
  sharedHooks.preflight = hooks.preflight;
  sharedHooks.observe = hooks.observe;
}
// Ownerless verification goes through the ONE designated session check (lib/sessionBootstrap.ts,
// re-exported by lib/sessionClient.ts).
// 39309: the ownerless check also supplies the verified identity (account + session reference).
sessionStore.setVerifier(async () => {
  const boot = await fetchSessionBootstrap<{ user?: { id?: unknown }; session?: { ref?: unknown } }>((input, init) => globalThis.fetch(input, init));
  if (boot.kind !== 'signed_in') return boot.kind;
  const account = typeof boot.data.user?.id === 'string' ? boot.data.user.id : null;
  if (!account) return 'unknown';
  return { signedIn: { account, ref: typeof boot.data.session?.ref === 'string' ? boot.data.session.ref : null } };
});

/** The shared transport over the per-tab store (session operations bind it to their generation). */
export const sharedTransport = shared;
/**
 * AMBIENT authenticated request: bound to the generation current when it is CALLED. I2-R9: only for
 * standalone pages (no in-page session change) and as a helper default -- inside Home every request
 * goes through the originating session operation (lib/sessionOperation.tsx), which never re-acquires.
 */
export const ambientApiFetch: typeof fetch = shared.fetch;
/** @deprecated name kept for tests and standalone callers; identical to `ambientApiFetch`. */
export const apiFetch: typeof fetch = ambientApiFetch;
/** Ambient classified request (never throws). */
export const apiRequest = shared.request;
