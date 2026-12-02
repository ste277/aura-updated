/**
 * AURA-ANDROID-REL-04 R25 (39297) -- ONE lifecycle mechanism for operation-driven work in My Groups / Moments.
 *
 * An OperationScope is captured when the user starts a write (before any await). It is LIVE only while ALL of:
 *   - the account binding is current (same account and session epoch, no auth transition) -- lib/accountSession;
 *   - the hosting screen (PeopleView) is still mounted;
 *   - the user has not navigated since the interaction (Back, another tab, opening something else);
 *   - the originating view (form / detail) is still mounted -- for the parts that belong to that view.
 *
 * Every consequence of the write consults it: the write funnels' outcome reporting, the reconciliation reads
 * (detail reload, collection refresh, the detail opened after a save), callbacks, state updates and navigation.
 * A scope that is no longer live suppresses them: nothing is dispatched, applied, shown or navigated.
 *
 * Invalidating a scope NEVER cancels or reverses a write that was already dispatched: the request keeps going (only an
 * account change aborts it, through the account binding's own lease); the server may have applied it. Only the
 * client-side consequences are suppressed.
 *
 * The write's OWN navigation (to the new detail after a save, to the list after a delete) moves the scope with it
 * (`followNavigation`); a user's navigation does not. `root` is the scope without any view's liveness, handed to the
 * next view or to the host's collection refresh.
 *
 * 40717 (39298; matches AUTH #407 39f74afb): a CONFIRMED write is reported to the host (`persisted`) while its
 * account and session are still valid -- even when its view is gone. The host refreshes the affected list right away
 * only while it is mounted and that list is the active view (bound to the originating session); otherwise it marks
 * the list stale and loads it once when the user returns to it; when the host is unmounted, nothing. This never
 * navigates, reopens an editor or changes the chosen tab, and never retries a write.
 *
 * This composes the existing account binding; it is not a second session authority.
 */
import { createContext, useCallback, useContext, useEffect, useRef } from 'react';
import { captureAccountBinding, isBindingCurrent, type AccountBinding } from './accountSession';

export type Liveness = () => boolean;

/** The host's navigation position an operation belongs to (opaque); the write's own navigation updates it. */
export interface NavigationToken { at: unknown }

/** The collection a confirmed write changed. */
export type AffectedList = 'GROUPS' | 'MOMENTS';

export interface OperationScope {
  readonly binding: AccountBinding;
  /** 40717: reports a CONFIRMED write to the host (the write funnels call it; a no-op outside a host). */
  persisted(list: AffectedList): void;
  /** The scope without any view's liveness (binding + host + navigation). */
  readonly root: OperationScope;
  /** The navigation token shared by this scope and its root (absent outside a host). */
  readonly nav?: NavigationToken;
  isLive(): boolean;
  /** The same operation, additionally bound to `checks` (e.g. a view's liveness). */
  with(...checks: Liveness[]): OperationScope;
}

type PersistedHook = (scope: OperationScope, list: AffectedList) => void;

function make(binding: AccountBinding, checks: Liveness[], nav: NavigationToken | undefined, onPersisted?: PersistedHook, root?: OperationScope): OperationScope {
  const scope: OperationScope = {
    binding,
    nav,
    get root() { return root ?? scope; },
    persisted: (list) => { if (isBindingCurrent(binding)) onPersisted?.(scope, list); },
    isLive: () => isBindingCurrent(binding) && checks.every((c) => c()),
    with: (...more: Liveness[]) => make(binding, [...checks, ...more], nav, onPersisted, root ?? scope),
  };
  return scope;
}

/** A scope for an existing binding only (no host, no view): e.g. a caller that passes just an account binding. */
export function scopeFromBinding(binding: AccountBinding): OperationScope {
  return make(binding, [], undefined);
}

/** A host provides the screen-level part of every operation started inside it. */
export interface OperationHost {
  /** Starts an operation bound to the current account, the host and the current navigation position; null when no
   * account is verified or an auth transition is running (nothing must be sent). */
  begin(...viewChecks: Liveness[]): OperationScope | null;
  /** The write's own navigation: moves the scope to `at` (the new navigation position). */
  followNavigation(scope: OperationScope, at: unknown): void;
}

/** The host's side of 40717: what to do with a confirmed write's affected list (see the module comment). */
export type PersistedHandler = (binding: AccountBinding, list: AffectedList) => void;

const standalone: OperationHost = {
  begin: (...viewChecks) => {
    let binding: AccountBinding;
    try { binding = captureAccountBinding(); } catch { return null; }
    return make(binding, [], undefined).with(...viewChecks);
  },
  followNavigation: () => {},
};

export const OperationHostContext = createContext<OperationHost>(standalone);
export const useOperationHost = (): OperationHost => useContext(OperationHostContext);

/**
 * A component's own liveness: true from mount (effect) to unmount (cleanup). React StrictMode replays effects
 * (mount -> cleanup -> mount): the replay sets it again, so a replayed view is live, and a cleanup never leaves it
 * stuck "unmounted".
 */
export function useLiveness(): Liveness {
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  return useCallback(() => alive.current, []);
}

/**
 * The host side (PeopleView): `position()` is the current navigation position (identity changes on every navigation).
 * Operations begin at the current position and stay live only while the host is mounted and the position is the one
 * they started at -- or the one their own navigation moved them to.
 */
export function useOperationHostFor(hostAlive: Liveness, position: () => unknown, onPersisted: PersistedHandler): OperationHost {
  const persistedRef = useRef(onPersisted);
  persistedRef.current = onPersisted;
  const ref = useRef<OperationHost | null>(null);
  if (!ref.current) {
    ref.current = {
      begin: (...viewChecks) => {
        let binding: AccountBinding;
        try { binding = captureAccountBinding(); } catch { return null; }
        const nav: NavigationToken = { at: position() };
        // A confirmed write reaches the host only while the host is mounted (40717: unmounted -> nothing).
        const hook: PersistedHook = (_s, list) => { if (hostAlive()) persistedRef.current(binding, list); };
        return make(binding, [hostAlive, () => position() === nav.at], nav, hook).with(...viewChecks);
      },
      followNavigation: (scope, at) => { if (scope.nav) scope.nav.at = at; },
    };
  }
  return ref.current;
}

/** A host collection refresh's result (PeopleView's loadGroups / loadMoments): it never rejects. */
/** R26 (39304 F3): 'unavailable' = the server's feature-disabled answer (a refresh that could not complete). */
export type CollectionRefresh = 'ok' | 'failed' | 'unavailable' | 'suppressed';

/**
 * Asks the host to refresh its collection for an operation (with the operation's root scope) and reports a failed,
 * malformed, unavailable (feature-disabled) or unreachable refresh through `onFailed` -- only while `scope` (the originating view's) is still live.
 * Never rejects (a throwing or rejecting callback counts as failed); never retries anything.
 */
export function reconcileCollection(refresh: ((scope: OperationScope) => unknown) | undefined, scope: OperationScope, onFailed: () => void): void {
  let result: unknown;
  try { result = refresh?.(scope.root); } catch { result = 'failed'; }
  void Promise.resolve(result)
    .then((r) => r === 'failed' || r === 'unavailable', () => true)
    .then((failed) => { if (failed && scope.isLive()) onFailed(); });
}
