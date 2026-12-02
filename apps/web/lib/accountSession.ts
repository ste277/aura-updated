/**
 * AURA-ANDROID-REL-04 IR-01 / IR-03 -- the client-side ACCOUNT boundary, shared by every surface (web, Android and
 * iOS shells load this bundle).
 *
 * AUTH + Android convergence (39309): this module is a FACADE over THE client session authority,
 * lib/sessionStore.ts (AUTH I2). It holds no account and no epoch of its own:
 *   - the verified account is `sessionStore.account` (of the active generation);
 *   - Android's account EPOCH is the store's GENERATION -- a new generation starts on sign-out, sign-in, a switch to
 *     another account, a same-account re-login (session reference), and cross-tab news (`invalidate`);
 *   - this tab's sign-in / sign-out transition is the store's `signing_out` phase;
 *   - every session check applies to the store through its verification tickets.
 * What stays here is Android's part of the boundary: the account BINDING captured when the user acts
 * (captureAccountBinding / isBindingCurrent), account-bound operations (runActivityOperation: Web Locks check,
 * tracking for sign-out, abort on account change or transition), and cross-tab coordination (the auth Web Lock,
 * versioned transition markers and account announcements). Requests go through AUTH's transport
 * (lib/apiTransport.ts), which states the account (X-Aura-Expected-Account) and consults the cross-tab lock before
 * its final synchronous dispatch step; this module configures those hooks once.
 *
 * Invariants (R2, unchanged in meaning):
 *  I1  The verified account is only ever set from a session answer whose verification ticket is still current.
 *  I2  The generation changes whenever the session's identity changes or is invalidated; Home is keyed on it.
 *  I3  Account-bound work runs only with a verified account, outside any auth transition (this tab or another), and
 *      is aborted when the account changes or a transition starts; it is bound to the account current when the
 *      USER ACTED and refused if that is no longer current.
 *  I4  The server is the guarantee (middleware.ts, lib/session.ts, lib/expectedAccount.ts). Nothing here authorizes.
 *  I5  Sign-in and sign-out run under ONE auth lock across tabs (Web Locks; marker fallback).
 *  I6  When verification is unavailable the account stays UNVERIFIED: bound writes are refused, work is kept.
 */
import { sessionStore, __resetSessionStoreForTests } from './sessionStore';
import { configureSharedTransport } from './apiTransport';
import { isAttestedRejection } from './writeOutcomeContract';

export const EXPECTED_ACCOUNT_HEADER = 'X-Aura-Expected-Account';
export const TRANSITION_STORAGE_KEY = 'aura_auth_transition_v2';
export const ANNOUNCE_STORAGE_KEY = 'aura_account_announce_v2';
/** A cross-tab transition marker older than this is ignored (its tab died); live owners refresh it. */
export const TRANSITION_MARKER_TTL_MS = 15_000;
export const TRANSITION_HEARTBEAT_MS = 4_000;
export const SESSION_CHECK_TIMEOUT_MS = 10_000;
export const AUTH_LOCK_NAME = 'aura-auth-transition';

type VerifiedAccount = string | null | undefined;

const inFlight = new Set<Promise<unknown>>();
const controllers = new Set<AbortController>();
let tabId = Math.random().toString(36).slice(2);
let storageListenerInstalled = false;
let ownTransition: { id: string; kind: 'signing-out' | 'signing-in' } | null = null;
let foreignWake: ReturnType<typeof setTimeout> | null = null;

export class AccountUnavailableError extends Error {
  constructor(public readonly reason: 'unverified' | 'signed-out' | 'transition' | 'stale') {
    super(
      reason === 'transition'
        ? 'Signing in or out. Try again in a moment.'
        : reason === 'stale'
          ? 'Your account changed. Nothing was saved for the new account.'
          : reason === 'unverified'
            ? "Aura couldn't confirm which account is signed in. Check your connection and try again."
            : 'You are not signed in.'
    );
    this.name = 'AccountUnavailableError';
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
/** Writes (or removes) a coordination key and reads it back; false when storage failed. */
function writeKey(key: string, value: object | null): boolean {
  const s = safeStorage();
  if (!s) return false;
  try {
    if (value) {
      const v = JSON.stringify(value);
      s.setItem(key, v);
      return s.getItem(key) === v;
    }
    s.removeItem(key);
    return s.getItem(key) === null;
  } catch {
    return false;
  }
}
function readKey<T>(key: string): T | null {
  const s = safeStorage();
  if (!s) return null;
  try {
    const raw = s.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function abortAll() {
  for (const c of [...controllers]) c.abort();
}

/** Forget the verified session (it must be re-verified): ends the current generation. Cross-tab news only. */
export function invalidateAccount() {
  abortAll(); // includes in-flight session reads: none of them can be applied any more
  sessionStore.invalidate();
}

type TransitionMarker = { kind: 'signing-out' | 'signing-in' | 'ended'; tx: string; tab: string; at: number; outcome?: string };
type Announce = { account: string | null; tab: string; at: number };

function foreignMarkerActive(now = Date.now()): boolean {
  const m = readKey<TransitionMarker>(TRANSITION_STORAGE_KEY);
  return Boolean(m && (m.kind === 'signing-out' || m.kind === 'signing-in') && m.tab !== tabId && typeof m.at === 'number' && now - m.at < TRANSITION_MARKER_TTL_MS);
}

/** A held request waits for the other tab's transition; if that tab dies, its marker expires and the wait ends. */
function armForeignWake() {
  if (foreignWake) clearTimeout(foreignWake);
  foreignWake = setTimeout(() => { foreignWake = null; sessionStore.poke(); }, TRANSITION_MARKER_TTL_MS + 50);
}

function onStorage(e: { key: string | null; newValue: string | null }) {
  if (e.key === TRANSITION_STORAGE_KEY) {
    let m: TransitionMarker | null = null;
    try { m = e.newValue ? JSON.parse(e.newValue) : null; } catch { m = null; }
    if (m && m.tab === tabId) return;
    if (m && (m.kind === 'signing-out' || m.kind === 'signing-in')) {
      // Another tab owns the auth transition: this tab's account-bound operations are aborted and the transport holds
      // dispatch and delivery (store external hold) until it ends.
      abortAll();
      armForeignWake();
      sessionStore.poke();
      return;
    }
    if (m && m.kind === 'ended' && (m.outcome === 'resumed' || m.outcome === 'resumed-verified')) {
      sessionStore.poke(); // the other tab's transition changed nothing: held work continues in the same session
      return;
    }
    // Ended with any other outcome, or removed: the session may have changed -- end it and re-verify.
    invalidateAccount();
    return;
  }
  if (e.key === ANNOUNCE_STORAGE_KEY) {
    let a: Announce | null = null;
    try { a = e.newValue ? JSON.parse(e.newValue) : null; } catch { a = null; }
    if (!a || a.tab === tabId) return;
    if (a.account === getVerifiedAccount()) return;
    invalidateAccount();
  }
}

function ensureStorageListener() {
  if (storageListenerInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('storage', (e) => onStorage(e));
  storageListenerInstalled = true;
}

export function subscribeAccount(listener: () => void): () => void {
  ensureStorageListener();
  return sessionStore.subscribe(listener);
}

/** Android's account epoch: the session store's generation. */
export function getAccountEpoch(): number { return sessionStore.generation; }
/** This browsing context's id (claims on queued work are held per context). */
export function getTabId(): string { return tabId; }
/** string = verified account; null = signed out (confirmed); undefined = not (yet) verified. */
export function getVerifiedAccount(): VerifiedAccount {
  const lc = sessionStore.lifecycle;
  if (lc === 'signed_out') return null;
  if (lc === 'active' || lc === 'signing_out') return typeof sessionStore.account === 'string' ? sessionStore.account : sessionStore.account === null ? null : undefined;
  return undefined;
}

/**
 * 39310 (sign-out contract): the account this tab's session last belonged to, even while it is UNVERIFIED after an
 * inconclusive sign-out reconciliation. Used ONLY to bind a manual sign-out retry: the logout states it, so the server
 * refuses (409) if the cookie now belongs to anyone else -- a replacement session is never cleared or revoked.
 */
export function getLastKnownAccount(): string | null {
  return typeof sessionStore.account === 'string' ? sessionStore.account : null;
}

/** True while this tab (its own transition) or, with a fresh marker, another tab is signing in or out. Synchronous. */
export function isTransitionActive(now = Date.now()): boolean {
  return sessionStore.signingOut || ownTransition !== null || foreignMarkerActive(now);
}

/**
 * The authoritative cross-tab check used before any account-bound request is sent. With Web Locks the held auth lock
 * itself is consulted (independent of the storage marker); without them, the heart-beaten marker is the signal.
 */
export async function isTransitionActiveNow(): Promise<boolean> {
  if (isTransitionActive()) return true;
  const locks = lockManager() as (LockManagerLike & { query?: () => Promise<{ held?: Array<{ name?: string }> }> }) | null;
  if (locks && typeof locks.query === 'function') {
    try {
      const snapshot = await locks.query();
      if ((snapshot.held ?? []).some((l) => l.name === AUTH_LOCK_NAME)) return true;
    } catch {
      // Query unavailable: fall back to the marker (already checked).
    }
  }
  return false;
}

// ------------------------------------------------------------------ upgrade signal
let upgradeRequired = false;
/** A request was refused with client_upgrade_required: the UI should offer a reload. */
export function reportUpgradeRequired() {
  if (upgradeRequired) return;
  upgradeRequired = true;
  sessionStore.poke();
}
export function isUpgradeRequired(): boolean { return upgradeRequired; }

/**
 * Records a session answer obtained OUTSIDE a session check (sign-in responses). A different account than the one
 * this tab's session had -- or any sign-in after a sign-out -- starts a new generation (store). Other tabs are told.
 */
export function setVerifiedAccount(account: string | null, { broadcast = true } = {}) {
  // Through a verification ticket like every session answer (AUTH G7): refused while a sign-out is in flight.
  applyAnswer(account);
  if (broadcast) writeKey(ANNOUNCE_STORAGE_KEY, { account, tab: tabId, at: Date.now() });
}
/** Applies a definitive answer through the store's verification tickets (the only way an answer changes the session). */
function applyAnswer(account: string | null): boolean {
  const ticket = sessionStore.beginVerification();
  return account === null ? sessionStore.completeVerification(ticket, 'signed_out') : sessionStore.completeVerification(ticket, 'signed_in', { account });
}

export type SessionCheck =
  | { status: 'current'; user: { id: string } & Record<string, unknown>; payload: Record<string, unknown> }
  | { status: 'signed-out'; payload: Record<string, unknown> }
  | { status: 'stale' }
  | { status: 'error' };

/** `application/json` as the actual media type (parameters allowed), not a substring. */
export function isJsonMediaType(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

export type SessionAnswer = { kind: 'user'; id: string; ref: string | null; payload: Record<string, unknown> } | { kind: 'none'; payload: Record<string, unknown> };

/** Strict reading of GET /api/auth/session: 200, application/json, `{ user: null | { id: non-empty string } }`. */
export async function readSessionAnswer(res: Response): Promise<SessionAnswer | null> {
  if (res.status !== 200 || res.redirected || res.type === 'opaqueredirect') return null;
  if (!isJsonMediaType(res.headers?.get?.('content-type'))) return null;
  let body: unknown;
  try { body = await res.json(); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('user' in body)) return null;
  const user = (body as { user: unknown }).user;
  if (user === null) return { kind: 'none', payload: body as Record<string, unknown> };
  if (user && typeof user === 'object' && typeof (user as { id?: unknown }).id === 'string' && (user as { id: string }).id) {
    const ref = (body as { session?: { ref?: unknown } }).session?.ref;
    return { kind: 'user', id: (user as { id: string }).id, ref: typeof ref === 'string' ? ref : null, payload: body as Record<string, unknown> };
  }
  return null;
}

export const DEADLINE = Symbol('deadline');

/** Races a promise against a deadline; the result always settles. */
export async function withDeadline<T>(p: Promise<T>, ms: number, onTimeout?: () => void): Promise<T | typeof DEADLINE> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<typeof DEADLINE>((r) => { timer = setTimeout(() => { onTimeout?.(); r(DEADLINE); }, ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** One bounded request + body read: fetch with an abort on the deadline, then `read(res)` within what is left. */
export async function boundedExchange<T>(fetchImpl: typeof fetch, input: string, init: RequestInit, ms: number, read: (res: Response) => Promise<T>, extraSignal?: AbortSignal): Promise<T | typeof DEADLINE> {
  const controller = new AbortController();
  const onExtra = () => controller.abort();
  extraSignal?.addEventListener('abort', onExtra, { once: true });
  try {
    return await withDeadline((async () => read(await fetchImpl(input, { ...init, signal: controller.signal })))(), ms, () => controller.abort());
  } finally {
    extraSignal?.removeEventListener('abort', onExtra);
  }
}

/**
 * GET /api/auth/session through the designated check (I1): bound to a store verification ticket, so an answer that
 * arrives after a sign-out started or ended, a generation change, or a newer applied check is never applied. A caller
 * whose own answer went stale is not left without one: it follows the NEWEST check's answer, or re-checks, at most
 * three times; 'stale' only when it still can't get a current answer (e.g. a transition is running). Each read is
 * bounded and is ABORTED when a transition starts or the session is invalidated (it can never be applied after).
 * With `duringOwnTransition` (this tab's sign-out / sign-in decides its own outcome) the answer is only returned --
 * the transition's `end(...)` applies it.
 */
let checkSeq = 0;
let latestCheck: { seq: number; promise: Promise<SessionCheck> } | null = null;

function oneCheck(fetchImpl: typeof fetch, duringOwnTransition: boolean): { seq: number; promise: Promise<SessionCheck> } {
  const seq = ++checkSeq;
  const promise = (async (): Promise<SessionCheck> => {
    const ticket = duringOwnTransition ? null : sessionStore.beginVerification();
    if (!duringOwnTransition && !ticket) return { status: 'stale' };
    const controller = new AbortController();
    controllers.add(controller);
    let answer: SessionAnswer | null = null;
    try {
      const r = await boundedExchange(fetchImpl, '/api/auth/session', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }, SESSION_CHECK_TIMEOUT_MS, readSessionAnswer, controller.signal);
      answer = r === DEADLINE ? null : r;
    } catch {
      answer = null;
    } finally {
      controllers.delete(controller);
    }
    if (controller.signal.aborted) return { status: 'stale' };
    if (ticket && !sessionStore.isVerificationCurrent(ticket)) return { status: 'stale' };
    if (!answer) return { status: 'error' };
    if (answer.kind === 'user') {
      if (ticket && !sessionStore.completeVerification(ticket, 'signed_in', { account: answer.id, ref: answer.ref })) return { status: 'stale' };
      const user = (answer.payload as { user: { id: string } & Record<string, unknown> }).user;
      return { status: 'current', user, payload: answer.payload };
    }
    if (ticket && !sessionStore.completeVerification(ticket, 'signed_out')) return { status: 'stale' };
    return { status: 'signed-out', payload: answer.payload };
  })();
  const mine = { seq, promise };
  if (!duringOwnTransition) latestCheck = mine;
  return mine;
}

export async function fetchVerifiedSession(fetchImpl: typeof fetch = (i, n) => fetch(i, n), { duringOwnTransition = false } = {}): Promise<SessionCheck> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!duringOwnTransition && isTransitionActive()) return { status: 'stale' };
    const mine = oneCheck(fetchImpl, duringOwnTransition);
    const r = await mine.promise;
    if (r.status !== 'stale' || duringOwnTransition) return r;
    // Superseded: follow a newer check if one was started after this one.
    if (latestCheck && latestCheck.seq > mine.seq) {
      const newer = await latestCheck.promise;
      if (newer.status !== 'stale') return newer;
    }
  }
  return { status: 'stale' };
}

let ensureInFlight: Promise<VerifiedAccount> | null = null;
/**
 * For a request that needs the verified account while it is unknown: one shared verification (deduplicated), then
 * the account (string, null = signed out) or undefined when it still can't be verified. Never forwards on a guess.
 */
export async function ensureVerifiedAccount(fetchImpl?: typeof fetch): Promise<VerifiedAccount> {
  const known = getVerifiedAccount();
  if (known !== undefined) return known;
  if (!ensureInFlight) {
    ensureInFlight = fetchVerifiedSession(fetchImpl).then(() => getVerifiedAccount()).finally(() => { ensureInFlight = null; });
  }
  return ensureInFlight;
}

/** Re-verifies when the page returns to the foreground (Capacitor's resume fires visibilitychange). */
export function startForegroundReverification(fetchImpl?: typeof fetch): () => void {
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return () => {};
  const handler = () => {
    if (document.visibilityState !== 'visible') return;
    void fetchVerifiedSession(fetchImpl);
  };
  document.addEventListener('visibilitychange', handler);
  return () => document.removeEventListener('visibilitychange', handler);
}

// ------------------------------------------------------------------ bound work

/** The account (and generation) the user acted under, captured at the moment of the action. */
export interface AccountBinding {
  readonly account: string;
  /** The session generation (lib/sessionStore.ts) the account was verified in. */
  readonly epoch: number;
}

/** Captures the binding for a user action. Throws AccountUnavailableError if there is no verified account or a transition is running. */
export function captureAccountBinding(): AccountBinding {
  if (isTransitionActive()) throw new AccountUnavailableError('transition');
  const account = getVerifiedAccount();
  if (account === undefined || sessionStore.lifecycle !== 'active') {
    if (account === null) throw new AccountUnavailableError('signed-out');
    throw new AccountUnavailableError('unverified');
  }
  if (account === null) throw new AccountUnavailableError('signed-out');
  return { account, epoch: sessionStore.generation };
}

export function isBindingCurrent(b: AccountBinding): boolean {
  return sessionStore.lifecycle === 'active' && sessionStore.generation === b.epoch && sessionStore.account === b.account && !isTransitionActive();
}

export interface AccountLease extends AccountBinding {
  signal: AbortSignal;
  /** Still the bound account and generation, no transition, not aborted. */
  isCurrent(): boolean;
  headers(extra?: Record<string, string>): Record<string, string>;
}

/**
 * Runs one account-bound operation (I3). Refused when the binding (default: captured now) is no longer current. The
 * cross-tab auth lock is consulted, then the binding re-checked, then `op` is invoked SYNCHRONOUSLY. Tracked so a
 * sign-out can wait for it; aborted when the session generation ends or a transition starts. Aborting a request
 * never proves the server did not commit it.
 */
export async function runActivityOperation<T>(op: (lease: AccountLease) => Promise<T>, binding?: AccountBinding): Promise<T> {
  const b = binding ?? captureAccountBinding();
  if (!isBindingCurrent(b)) {
    if (isTransitionActive()) throw new AccountUnavailableError('transition');
    throw new AccountUnavailableError('stale');
  }
  if (await isTransitionActiveNow()) throw new AccountUnavailableError('transition');
  if (!isBindingCurrent(b)) throw new AccountUnavailableError('stale');
  const controller = new AbortController();
  controllers.add(controller);
  const generationSignal = sessionStore.signal;
  const onEnd = () => controller.abort();
  generationSignal.addEventListener('abort', onEnd, { once: true });
  const lease: AccountLease = {
    account: b.account,
    epoch: b.epoch,
    signal: controller.signal,
    isCurrent: () => isBindingCurrent(b) && !controller.signal.aborted,
    headers: (extra = {}) => ({ ...extra, [EXPECTED_ACCOUNT_HEADER]: b.account }),
  };
  const p = (async () => op(lease))();
  inFlight.add(p);
  try {
    return await p;
  } finally {
    inFlight.delete(p);
    controllers.delete(controller);
    generationSignal.removeEventListener('abort', onEnd);
  }
}

/** Resolves true once no bound operation is in flight, false on timeout. */
export async function settleActivityOperations(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (inFlight.size > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    const r = await withDeadline(Promise.allSettled([...inFlight]), remaining);
    if (r === DEADLINE && inFlight.size > 0) return false;
  }
  return true;
}

// ------------------------------------------------------------------ auth transitions

type LockManagerLike = { request: <T>(name: string, opts: { mode?: 'exclusive'; ifAvailable?: boolean }, cb: (lock: unknown) => Promise<T>) => Promise<T> };
export function lockManager(): LockManagerLike | null {
  try {
    const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
    return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : null;
  } catch {
    return null;
  }
}

/**
 * Runs `fn` as THE auth transition of this browser (I5): exclusive across tabs via Web Locks; without them, refused
 * while another tab's fresh marker exists. Returns null if refused (another transition owns the lock).
 */
export async function withAuthLock<T>(fn: () => Promise<T>): Promise<T | null> {
  const locks = lockManager();
  if (locks) {
    return locks.request(AUTH_LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, async (lock) => (lock ? fn() : null));
  }
  if (foreignMarkerActive()) return null;
  return fn();
}

let coordination: { markerWritten: boolean; webLocks: boolean } = { markerWritten: true, webLocks: false };
/** How the current/last transition could coordinate with other tabs. */
export function getTransitionCoordination() { return coordination; }

export type TransitionOutcome = 'signed-out' | 'resumed' | 'resumed-verified' | 'unknown' | { switchedTo: string };

export interface TransitionHandle {
  readonly id: string;
  /**
   * Ends the transition.
   *  - 'resumed': nothing reached the server (cancel / never sent): the session is exactly as it was.
   *  - 'resumed-verified': a fresh session answer during the transition said the same account.
   *  - 'signed-out' / { switchedTo }: the session ended / another account's began (new generation).
   *  - 'unknown': verification unavailable -> the session is UNVERIFIED (I6) until a check.
   */
  end(outcome: TransitionOutcome): void;
}

/** Starts this tab's auth transition (call inside withAuthLock), or null if one is already running here. */
export function beginTransition(kind: 'signing-out' | 'signing-in' = 'signing-out'): TransitionHandle | null {
  if (ownTransition || sessionStore.signingOut) return null;
  const id = `${tabId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  ownTransition = { id, kind };
  abortAll();
  sessionStore.startSignOut();
  const mark = () => writeKey(TRANSITION_STORAGE_KEY, { kind, tx: id, tab: tabId, at: Date.now() } satisfies TransitionMarker);
  coordination = { markerWritten: mark(), webLocks: Boolean(lockManager()) };
  const heartbeat = setInterval(mark, TRANSITION_HEARTBEAT_MS);
  let ended = false;
  return {
    id,
    end(outcome) {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      ownTransition = null;
      const label = typeof outcome === 'string' ? outcome : 'switched';
      writeKey(TRANSITION_STORAGE_KEY, { kind: 'ended', tx: id, tab: tabId, at: Date.now(), outcome: label } satisfies TransitionMarker);
      if (outcome === 'resumed' || outcome === 'resumed-verified') {
        sessionStore.endSignOut('resumed');
      } else if (outcome === 'signed-out') {
        sessionStore.endSignOut('signed_out');
        writeKey(ANNOUNCE_STORAGE_KEY, { account: null, tab: tabId, at: Date.now() });
      } else if (outcome === 'unknown') {
        sessionStore.endSignOut('failed');
      } else {
        sessionStore.endSignOut('failed');
        applyAnswer(outcome.switchedTo); // the fresh answer this transition obtained: another account (new generation)
        writeKey(ANNOUNCE_STORAGE_KEY, { account: outcome.switchedTo, tab: tabId, at: Date.now() });
      }
    },
  };
}

// ------------------------------------------------------------------ one-time wiring onto the store and transport

sessionStore.setExternalHold(() => foreignMarkerActive());
configureSharedTransport({
  // Android's account lock: consulted before the transport's final synchronous dispatch step (only where Web Locks
  // can be queried; without them the synchronous marker check in the store's hold already applies).
  preflight: () => {
    const locks = lockManager() as (LockManagerLike & { query?: unknown }) | null;
    if (!locks || typeof locks.query !== 'function') return null;
    return isTransitionActiveNow().then((active) => !active, () => false);
  },
  // R24 (F3; rule agreed with AUTH): a response never changes the session by itself. An ATTESTED account_mismatch
  // at most TRIGGERS the designated session check; an attested client_upgrade_required raises the reload prompt.
  observe: (res) => {
    if ((res.status === 409 || res.status === 503) && isAttestedRejection(res)) {
      void res.clone().json().then((body: { code?: unknown } | null) => {
        if (body?.code === 'account_mismatch') void fetchVerifiedSession();
        if (body?.code === 'client_upgrade_required') reportUpgradeRequired();
      }, () => undefined);
    }
  },
});

/** Test-only: reset module state between scenarios (simulates a fresh tab). Also resets the session store. */
export function __resetAccountSessionForTests(newTabId?: string) {
  __resetSessionStoreForTests();
  ownTransition = null;
  inFlight.clear();
  controllers.clear();
  storageListenerInstalled = false;
  ensureInFlight = null;
  latestCheck = null;
  checkSeq = 0;
  upgradeRequired = false;
  if (foreignWake) { clearTimeout(foreignWake); foreignWake = null; }
  if (newTabId) tabId = newTabId;
}
/** Test-only: deliver a cross-tab storage event. */
export function __deliverStorageEventForTests(e: { key: string | null; newValue: string | null }) {
  onStorage(e);
}
