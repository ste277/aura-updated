/**
 * AURA-ANDROID-REL-04 R25 (39301) / R26 (39304 F2) -- session-bound READS for My People, Groups and Moments.
 *
 * A read is bound to the session its view belongs to:
 *   - a read that RECONCILES a write goes through that write's OperationScope (lib/operationScope.ts);
 *   - an ORDINARY read (initial load, retry, detail, section) binds to the session current when it starts -- or,
 *     before the view's first verification, to the account first verified in the SAME account epoch.
 * It is sent with boundFetch, never resolved to another account through the global wrapper. Its eligibility (the
 * view still mounted, the effect run still current, the load still the latest) is checked again immediately before
 * the transport call (R26 F1, BoundFetchOptions.eligible), and its answer is dropped once the scope ended.
 *
 * The dashboard rebuild on every account change (apps/web/app/page.tsx, keyed on the account epoch) remains a
 * safeguard, but it is no longer the only protection against a read crossing into another session.
 *
 * With no verifiable account at all (signed out, an auth transition, the session check failing) the read is sent as
 * before through the global wrapper, which itself refuses it while no account can be verified.
 */
import { boundFetch, DispatchCanceledError, StaleAccountCompletionError } from './accountBoundFetch';
import { AccountUnavailableError, captureAccountBinding, ensureVerifiedAccount, getAccountEpoch, type AccountBinding } from './accountSession';
import { scopeFromBinding, type Liveness, type OperationScope } from './operationScope';

/**
 * The scope for an ORDINARY read: the session current now (or the first one verified in this account epoch), bound to
 * `checks`. 'moved' = the account epoch moved on while verifying (the requesting view belongs to an ended session:
 * send nothing); null = no verifiable account.
 */
export async function ordinaryReadScope(...checks: Liveness[]): Promise<OperationScope | 'moved' | null> {
  const epoch = getAccountEpoch();
  let binding: AccountBinding | null = null;
  try { binding = captureAccountBinding(); } catch (e) {
    if (e instanceof AccountUnavailableError && e.reason === 'unverified') {
      await ensureVerifiedAccount();
      if (getAccountEpoch() !== epoch) return 'moved';
      try { binding = captureAccountBinding(); } catch { binding = null; }
    }
  }
  return binding ? scopeFromBinding(binding).with(...checks) : null;
}

/**
 * GET `url` bound to `scope` (a reconciliation) or, without one, to this view's session (an ordinary read), and to
 * `checks`. null = not sent or not applicable (the scope ended before dispatch, during the request, or the session
 * changed); a dispatched request's failure rejects as usual.
 */
export async function readFor(url: string, scope?: OperationScope, ...checks: Liveness[]): Promise<Response | null> {
  let s: OperationScope;
  if (scope) s = checks.length ? scope.with(...checks) : scope;
  else {
    const o = await ordinaryReadScope(...checks);
    if (o === 'moved') return null;
    if (!o) return checks.every((c) => c()) ? fetch(url) : null;
    s = o;
  }
  if (!s.isLive()) return null;
  try {
    const res = await boundFetch(s.binding, url, {}, undefined, { eligible: () => s.isLive() });
    return s.isLive() ? res : null;
  } catch (e) {
    if (e instanceof DispatchCanceledError || e instanceof StaleAccountCompletionError || e instanceof AccountUnavailableError || !s.isLive()) return null;
    throw e;
  }
}
