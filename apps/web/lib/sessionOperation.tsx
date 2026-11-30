'use client';
/**
 * AURA-AUTH-SESSION-01-I2-R9 (39280) -- session-bound OPERATION context, over
 * the one R8 session authority (lib/sessionStore.ts) and transport
 * (lib/apiTransport.ts). It is not a second authority: it only remembers the
 * generation an operation ORIGINATED in and checks the store synchronously.
 *
 * An operation captures its generation once, when it begins (Home: one per
 * session-keyed tree, provided through React context). Everything it does
 * later -- after awaits, Promise continuations, timers, callbacks, and
 * multi-step requests -- is validated against THAT generation at the actual
 * point of effect, never re-acquired from the current session:
 *
 *   fetch / request  -- a later request dispatches only while its originating
 *                       session is active (an operation from A never runs under B);
 *   setState         -- `useSessionState`: a setter applies only while the
 *                       originating generation is live;
 *   run              -- storage / queue mutation: only while active;
 *   navigate / openWindow -- only while active;
 *   track            -- authenticated telemetry: only while active;
 *   deliver          -- user-facing outcome delivery: only while live.
 *
 * Each check is synchronous at the effect itself, so a Promise consumer that
 * resumes after a logout is refused where it acts -- not by an earlier check
 * before the Promise resolved.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { sessionStore, type SessionStore } from './sessionStore';
import { isNotDispatchedError, sharedTransport, type ApiOutcome, type Transport } from './apiTransport';
import { trackEvent } from './trackEvent';
import { isAttestedRejection } from './writeOutcomeContract';

export interface SessionOperation {
  /** The generation this operation originated in (never changes). */
  readonly generation: number;
  /** The originating generation has not been superseded (state / outcome delivery). */
  isLive(): boolean;
  /** The originating session is active right now (requests, storage, navigation, telemetry). */
  isCurrent(): boolean;
  /** fetch-shaped request bound to the originating generation. */
  readonly fetch: typeof fetch;
  /** Classified request bound to the originating generation. */
  request(input: RequestInfo | URL, init?: RequestInit): Promise<ApiOutcome>;
  /**
   * 40725: fetch bound to the originating generation AND to `eligible` (the issuing view / interaction is
   * still current), both re-checked at the actual dispatch point after any session wait.
   */
  fetchWhile(eligible: () => boolean): typeof fetch;
  /** Storage / queue mutation and other effects outside React: runs only while current. */
  run(effect: () => void): boolean;
  /** User-facing outcome delivery: runs only while live. */
  deliver(effect: () => void): boolean;
  navigate(url: string): boolean;
  openWindow(url: string, target?: string, features?: string): boolean;
  /** Authenticated telemetry: sent only while current. */
  track(...args: Parameters<typeof trackEvent>): boolean;
}

export function createSessionOperation(store: SessionStore = sessionStore, transport: Transport = sharedTransport, generation: number = store.generation): SessionOperation {
  const bound = transport.forGeneration(generation);
  const isLive = () => store.generation === generation;
  const isCurrent = () => store.isUsableIn(generation);
  return {
    generation,
    isLive,
    isCurrent,
    fetch: bound.fetch,
    request: bound.request,
    fetchWhile: (eligible) => transport.forGeneration(generation, eligible).fetch,
    run: (effect) => (isCurrent() ? (effect(), true) : false),
    deliver: (effect) => (isLive() ? (effect(), true) : false),
    navigate: (url) => (isCurrent() ? ((window.location.href = url), true) : false),
    openWindow: (url, target, features) => (isCurrent() ? (window.open(url, target, features), true) : false),
    track: (...args) => (isCurrent() ? (trackEvent(...args), true) : false),
  };
}

const SessionOperationContext = createContext<SessionOperation | null>(null);

export function SessionOperationProvider({ operation, children }: { operation: SessionOperation; children?: React.ReactNode }) {
  return <SessionOperationContext.Provider value={operation}>{children}</SessionOperationContext.Provider>;
}

/**
 * The operation of the enclosing session-keyed tree (Home). Outside one
 * (standalone pages, isolated tests) the component's own operation, begun at
 * its first render.
 */
export function useSessionOperation(): SessionOperation {
  const provided = useContext(SessionOperationContext);
  const own = useRef<SessionOperation | null>(null);
  if (provided) return provided;
  if (own.current === null) own.current = createSessionOperation();
  return own.current;
}

/** The originating operation's fetch (bound; never re-acquires the current session). */
export function useSessionFetch(): typeof fetch {
  return useSessionOperation().fetch;
}

/**
 * AURA-AUTH-SESSION-01-I2: delivery for outcomes that belong to THIS VIEW -- navigation and
 * view-only effects. Runs only while the originating session is live AND the calling component
 * is still mounted, so a write that completes after Back (or any unmount) never navigates or
 * opens anything. Collection reconciliation (data changed) stays on `operation.deliver`.
 * StrictMode-safe: the mounted flag is set in the effect body and cleared in its cleanup.
 */
export function useViewDelivery(): (effect: () => void) => boolean {
  const operation = useSessionOperation();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useCallback((effect: () => void) => (mounted.current ? operation.deliver(effect) : false), [operation]);
}

/**
 * AURA-AUTH-SESSION-01-I2 (40725): requests scoped to THIS VIEW. `fetch` dispatches only while the
 * originating session is active AND the calling component is still mounted; `scoped(eligible)` also
 * requires `eligible()` (e.g. an effect run that has not been cleaned up). Both are re-checked at the
 * actual dispatch point, after any session wait (sign-out in flight, re-verification): a request whose
 * view or interaction has ended is never sent (SessionNotDispatchedError, reason 'view_ended'). A request
 * already sent is unaffected (its outcome is classified as before). StrictMode-safe (set in the effect
 * body, cleared in its cleanup); call it before the effects that issue requests.
 */
export function useViewFetch(): { fetch: typeof fetch; scoped: (eligible: () => boolean) => typeof fetch } {
  const operation = useSessionOperation();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useMemo(
    () => ({
      fetch: operation.fetchWhile(() => mounted.current),
      scoped: (eligible: () => boolean) => operation.fetchWhile(() => mounted.current && eligible()),
    }),
    [operation]
  );
}

/** `useState` whose setter applies only while the originating session generation is live. */
export function useSessionState<S>(initial: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
export function useSessionState<S = undefined>(): [S | undefined, Dispatch<SetStateAction<S | undefined>>];
export function useSessionState<S>(initial?: S | (() => S)) {
  const operation = useSessionOperation();
  const [state, setState] = useState(initial as S);
  const guarded = useCallback<Dispatch<SetStateAction<S>>>(
    (next) => {
      if (operation.isLive()) setState(next);
    },
    [operation]
  );
  return [state, guarded];
}

/** Classified write outcome for callers (I2-R9 section 5). */
export type WriteOutcome =
  | { readonly kind: 'not_dispatched' }
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'confirmed_success'; readonly response: Response }
  | { readonly kind: 'confirmed_failure'; readonly response: Response };

/**
 * The same classification for a fetch-shaped call (an operation's `fetch`): never sent, sent but
 * unconfirmed (session ended, aborted, or no answer from the network), or a definitive answer.
 */
export async function classifyFetchWrite(fetchImpl: typeof fetch, input: RequestInfo | URL, init?: RequestInit): Promise<WriteOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(input, init);
  } catch (err) {
    if (isNotDispatchedError(err)) return { kind: 'not_dispatched' };
    return { kind: 'unconfirmed' };
  }
  return definitiveOutcome(response);
}

/**
 * AURA-PLAN-WRITE-01 -- a non-2xx is a confirmed failure ONLY when the route attested it (lib/writeOutcomeContract.ts);
 * any other non-2xx (500, a gateway 502/503/504, an unattested 4xx) is UNCONFIRMED. Status alone proves nothing.
 */
function definitiveOutcome(response: Response): WriteOutcome {
  if (response.ok) return { kind: 'confirmed_success', response };
  return isAttestedRejection(response) ? { kind: 'confirmed_failure', response } : { kind: 'unconfirmed' };
}

/** AURA-AUTH-SESSION-01-I2: the shared write-outcome wording (Plan, Moments, Groups). */
export const NOT_SENT_MESSAGE = 'Not sent: you were signed out. Nothing was changed.';
export const UNCONFIRMED_WRITE_MESSAGE = "Aura couldn't confirm whether this was saved. Check before trying again.";
export const CONFIRMED_NOT_SHOWN_MESSAGE = 'Done, but you were signed out before Aura could show it.';
/** A reconciliation read failed: the current view (and any open picker) stays; it may be out of date. */
export const REFRESH_FAILED_MESSAGE = "Aura couldn't refresh this, so what you see may be out of date.";

/**
 * A write that is not a confirmed success, with its class. `stale` = the originating session ended or was
 * replaced: callers deliver nothing for it (the message is only for a still-live view, which it never is).
 */
export class SessionWriteOutcomeError extends Error {
  constructor(readonly outcome: 'not_dispatched' | 'unconfirmed' | 'confirmed_failure' | 'stale', message: string) {
    super(message);
    this.name = 'SessionWriteOutcomeError';
  }
}
export function isStaleOutcome(err: unknown): boolean {
  return err instanceof SessionWriteOutcomeError && err.outcome === 'stale';
}
export function isUnconfirmedOutcome(err: unknown): boolean {
  return err instanceof SessionWriteOutcomeError && (err.outcome === 'unconfirmed' || err.outcome === 'stale');
}

/** User-facing copy for a write that is not a confirmed success; never claims an unconfirmed write failed. */
export function writeOutcomeMessage(kind: WriteOutcome['kind'], action: string, confirmedFailure: string): string {
  if (kind === 'not_dispatched') return `Not sent: you were signed out, so nothing was ${action}.`;
  if (kind === 'unconfirmed') return `Aura couldn't confirm whether this was ${action}. Check before trying again.`;
  return confirmedFailure;
}

export function classifyWrite(outcome: ApiOutcome): WriteOutcome {
  if (outcome.kind === 'not_dispatched') return { kind: 'not_dispatched' };
  if (outcome.kind === 'unconfirmed') return { kind: 'unconfirmed' };
  return definitiveOutcome(outcome.response);
}
