/**
 * AURA-ANDROID-REL-04 IR-01 / IR-03 -- account-bound requests.
 *
 * AUTH + Android convergence (39309): there is ONE request layer, AUTH's transport (lib/apiTransport.ts), over ONE
 * session authority (lib/sessionStore.ts). The R3 global `window.fetch` wrapper is retired: its jobs now live in the
 * transport -- every same-origin /api request states the verified account of the generation it is dispatched in
 * (X-Aura-Expected-Account), Android's cross-tab auth lock is consulted before the final synchronous dispatch step,
 * an attested account_mismatch triggers the designated session check and client_upgrade_required the reload prompt
 * (hooks configured by lib/accountSession.ts).
 *
 * boundFetch(binding, url, init): a request bound to the account the user acted under (captureAccountBinding). It
 * runs as an account-bound operation (runActivityOperation: binding check, Web Locks, tracking for sign-out, abort on
 * account change) and is dispatched through the transport bound to the binding's GENERATION, with the binding and the
 * operation's own eligibility (`options.eligible`) re-checked synchronously at the actual dispatch point, after every
 * wait. Outcomes:
 *   DispatchCanceledError       -- never sent: the operation (view, interaction) ended first;
 *   AccountUnavailableError     -- never sent: the account or session changed / a transition is running;
 *   StaleAccountCompletionError -- SENT, but the account changed before its result could be delivered (the server may
 *                                  have applied it: never "nothing changed");
 *   a Response                  -- a definitive answer in the originating session.
 */
import { AccountUnavailableError, EXPECTED_ACCOUNT_HEADER, captureAccountBinding, runActivityOperation, type AccountBinding } from './accountSession';
import { classifyApiRoute } from './accountRoutePolicy';
import { isNotDispatchedError, isUnconfirmedError, sharedTransport } from './apiTransport';

export class StaleAccountCompletionError extends Error {
  constructor() {
    super('Your account changed while this was saving. Check the original account for the result.');
    this.name = 'StaleAccountCompletionError';
  }
}

/**
 * AURA-ANDROID-REL-04 R26 (39304 F1): the request was CANCELED BEFORE DISPATCH -- the operation it belonged to (its
 * view, its interaction) ended while the request was still being prepared. Nothing was sent. Distinct from a
 * dispatched request whose outcome is unknown (never "nothing changed" for those).
 */
export class DispatchCanceledError extends Error {
  constructor() {
    super('Not sent: the screen it belonged to was closed.');
    this.name = 'DispatchCanceledError';
  }
}

/** R26: options for boundFetch. */
export interface BoundFetchOptions {
  /** The operation's eligibility, re-checked synchronously at the actual dispatch point. false -> DispatchCanceledError. */
  eligible?: () => boolean;
}

export { captureAccountBinding };
export type { AccountBinding };

function combine(a: AbortSignal, b?: AbortSignal | null): AbortSignal {
  if (!b) return a;
  const c = new AbortController();
  const abort = () => c.abort();
  if (a.aborted || b.aborted) c.abort();
  a.addEventListener('abort', abort, { once: true });
  b.addEventListener('abort', abort, { once: true });
  return c.signal;
}

/**
 * A request bound to `binding`. `fetchImpl` (tests, probes) replaces the transport: the R26 synchronous guard then
 * runs immediately before it. Without it, the shared transport is used (the converged path).
 */
export async function boundFetch(binding: AccountBinding, input: string, init: RequestInit = {}, fetchImpl?: typeof fetch, options: BoundFetchOptions = {}): Promise<Response> {
  return runActivityOperation(async (lease) => {
    const headers = new Headers(init.headers ?? {});
    headers.set(EXPECTED_ACCOUNT_HEADER, lease.account);
    const sendInit: RequestInit = { ...init, headers, credentials: 'same-origin', signal: combine(lease.signal, init.signal) };
    if (fetchImpl) {
      // runActivityOperation re-checked the binding after its last await and invoked this synchronously.
      if (options.eligible && !options.eligible()) throw new DispatchCanceledError();
      const res = await fetchImpl(input, sendInit);
      if (!lease.isCurrent()) throw new StaleAccountCompletionError();
      return res;
    }
    let res: Response;
    try {
      res = await sharedTransport.forGeneration(lease.epoch, () => lease.isCurrent() && (!options.eligible || options.eligible())).fetch(input, sendInit);
    } catch (e) {
      if (isNotDispatchedError(e)) {
        const reason = (e as { reason?: string }).reason;
        if (reason === 'transition') throw new AccountUnavailableError('transition');
        if (reason === 'view_ended' && lease.isCurrent()) throw new DispatchCanceledError();
        throw new AccountUnavailableError('stale');
      }
      if (isUnconfirmedError(e)) throw new StaleAccountCompletionError();
      // Aborted because the account changed or a transition started after dispatch: sent, outcome unknown (39310).
      if (e && typeof e === 'object' && (e as { name?: string }).name === 'AbortError' && !lease.isCurrent()) throw new StaleAccountCompletionError();
      throw e;
    }
    if (!lease.isCurrent()) throw new StaleAccountCompletionError();
    return res;
  }, binding);
}

/** Same policy as the server (lib/accountRoutePolicy.ts): true for account-scoped or optional routes. */
export function isAccountScopedApiPath(pathname: string, method = 'GET'): boolean {
  return classifyApiRoute(pathname, method) !== 'exempt';
}

/**
 * 39309: no longer wraps `window.fetch` (one request layer: lib/apiTransport.ts). Kept as the root's one-time
 * initialisation point: importing it wires lib/accountSession.ts onto the store and transport.
 */
export function installAccountBoundFetch(): void {
  /* wiring happens at import (lib/accountSession.ts) */
}

/** Test-only. */
export function __resetAccountBoundFetchForTests() {
  /* nothing to reset: there is no wrapper */
}
