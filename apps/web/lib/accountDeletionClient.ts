/**
 * AURA-ACCOUNT-01-I1 (3.5, 3.6 / R1, R4) -- the account-deletion transition,
 * the second terminal action next to sign-out (lib/signOut.ts). It reuses R19's
 * parts in the same order and builds no parallel machinery:
 *
 *  1. withAuthLock: one auth transition per browser.
 *  2. beginTransition: bound writes and replays are refused here and in other
 *     tabs; running ones are aborted.
 *  3. settleActivityOperations: wait (bounded) until nothing is in flight.
 *  4. Disclose this account's unsynced activity (owned queue snapshot); the
 *     user may cancel -> nothing was sent.
 *  5. POST /api/users/delete-account, account-bound, with a fresh 256-bit
 *     requestId kept in sessionStorage until the outcome is known.
 *
 * Outcome (R1: session absence is NEVER proof of deletion):
 *   - 200 { deleted: true }, or the receipt probe answers `deleted`
 *       -> confirmed: discard ALL of the account's owned records, remove its
 *          per-account localStorage keys, cancel native local notifications,
 *          unsubscribe web push; transition 'signed-out'.
 *   - 403 reauth_required / 409 request_reused / 503 deletion_unavailable
 *       -> definitive "not deleted": nothing local is touched.
 *   - anything else (503 deletion_status_unknown, a network error, a timeout,
 *     any unexpected answer) -> ask POST /api/account-deletion/status:
 *       deleted -> confirmed (above); not_deleted -> reconciled with a fresh
 *       session read exactly like sign-out; unknown -> the requestId is KEPT,
 *       local data is KEPT, the account becomes UNVERIFIED, and the UI offers
 *       "check again" (checkPendingDeletion).
 * No local discard ever happens on an unconfirmed outcome. Legacy (unowned,
 * pre-R19) entries are never discarded (R19 rule R4).
 */
import {
  DEADLINE,
  EXPECTED_ACCOUNT_HEADER,
  beginTransition,
  boundedExchange,
  getTabId,
  getVerifiedAccount,
  isJsonMediaType,
  readSessionAnswer,
  settleActivityOperations,
  withAuthLock,
  type TransitionHandle,
} from './accountSession';
import { discardOwned, readLegacySnapshot, readOwnedQueue } from './offlineHabitQueue';

export type DeletionOutcome =
  | 'deleted'
  | 'cancelled'
  | 'busy'
  | 'reauth_required'
  | 'not_deleted'
  | 'unknown'
  | 'failed';

export interface DeletionResult {
  outcome: DeletionOutcome;
  /** 'deleted' only: whether every local cleanup step reported success. */
  localCleanup?: 'complete' | 'incomplete';
  /** 'deleted' only: legacy (unowned) entries kept on this device (null = unreadable). */
  legacyKept?: number | null;
}

export interface DeletionDeps {
  fetch: typeof fetch;
  confirm: (message: string) => boolean;
  /** Per-account device state beyond the activity queue. Default: lib/accountDeletionLocalCleanup.ts. */
  cleanupLocal?: (owner: string) => Promise<boolean>;
  /** Where the pending requestId is kept. Default: sessionStorage. */
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  newRequestId?: () => string;
  settleTimeoutMs?: number;
  requestTimeoutMs?: number;
  probeTimeoutMs?: number;
}

export const DELETE_TIMEOUT_MS = 15_000;
export const PROBE_TIMEOUT_MS = 10_000;
export const PROBE_ATTEMPTS = 3;
export const PENDING_DELETION_KEY = 'aura_account_deletion_pending_v1';

export const DELETION_DONE_MESSAGE = "Your Aura account and its data have been deleted. You've been signed out.";
export const DELETION_NOT_DELETED_MESSAGE = 'Your account was not deleted. You can try again.';
export const DELETION_UNKNOWN_MESSAGE = "We couldn't confirm yet whether your account was deleted. Your data on this device is kept. Check your connection and tap Check again.";
export const DELETION_BUSY_MESSAGE = 'Something is still being saved, or another window is signing in or out. Try again in a moment.';

/** The question about this account's unsynced activity (null = nothing to ask). */
export function describeDeletionPendingWork(owned: number | null): string | null {
  if (owned === null) {
    return "Aura couldn't read this device's unsynced activity for this account. If your account is deleted, anything stored for it on this device is removed where possible. Continue?";
  }
  if (owned === 0) return null;
  const what = owned === 1 ? '1 activity log that has not synced yet' : `${owned} activity logs that have not synced yet`;
  return `You have ${what}. Deleting your account loses ${owned === 1 ? 'it' : 'them'}. Continue?`;
}

function defaultStorage(): DeletionDeps['storage'] {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

function defaultRequestId(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface Pending {
  owner: string;
  requestId: string;
}

/*
 * B10 -- the kept requestIds are bound to their account. One tab may hold an unknown outcome for account A while
 * account B signs in: B sees only its own state (its form), and A's record is neither shown to B nor changed by
 * anything B does, so A can still recover its outcome later. Stored as a list, oldest first; a record in the
 * pre-B10 single-object format reads as a one-entry list.
 */
function parsePending(v: unknown): Pending | null {
  const p = v as Partial<Pending> | null;
  return p && typeof p.owner === 'string' && p.owner && typeof p.requestId === 'string' && p.requestId ? { owner: p.owner, requestId: p.requestId } : null;
}

function readPendingList(storage: DeletionDeps['storage']): Pending[] {
  try {
    const raw = storage?.getItem(PENDING_DELETION_KEY);
    if (!raw) return [];
    const v = JSON.parse(raw) as unknown;
    const list = Array.isArray(v) ? v.map(parsePending) : [parsePending(v)];
    return list.filter((p): p is Pending => p !== null);
  } catch {
    return [];
  }
}

/**
 * The record this account may see: a signed-in account sees only its own; signed out (or not yet verified) the tab
 * may recover the most recent one (16U: the deletion usually ended the session).
 */
function readPending(storage: DeletionDeps['storage'], account: string | null | undefined): Pending | null {
  const list = readPendingList(storage);
  if (typeof account === 'string') return list.find((p) => p.owner === account) ?? null;
  return list.length ? list[list.length - 1] : null;
}

function writePendingList(storage: DeletionDeps['storage'], list: Pending[]): boolean {
  try {
    if (!storage) return false;
    if (list.length) storage.setItem(PENDING_DELETION_KEY, JSON.stringify(list));
    else storage.removeItem(PENDING_DELETION_KEY);
    return true;
  } catch {
    return false;
  }
}

function writePending(storage: DeletionDeps['storage'], p: Pending): boolean {
  return writePendingList(storage, [...readPendingList(storage).filter((q) => q.owner !== p.owner), p]);
}

/**
 * The confirmed outcome, kept for the page that renders after the transition ends. Ending the transition signed out
 * makes AccountScoped remount the deletion screen for the signed-out account; the new mount must find the outcome
 * already recorded, so it is written BEFORE `transition.end(...)`. Bound to the deleted account: a tab that is signed in
 * to any account never shows it (and drops it). Kept in memory too, so storage that refuses writes still carries it
 * across the remount. It is shown only for a short time (DELETION_DONE_TTL_MS): a later visit to the page in this tab
 * gets the ordinary signed-out screen again.
 */
export const DELETION_DONE_KEY = 'aura_account_deletion_done_v1';
export const DELETION_DONE_TTL_MS = 15 * 60_000;
export interface DeletionDone { owner: string; incomplete: boolean; at: number }
let doneInMemory: DeletionDone | null = null;

function recordDone(storage: DeletionDeps['storage'], done: Omit<DeletionDone, 'at'>): void {
  const d: DeletionDone = { ...done, at: Date.now() };
  doneInMemory = d;
  try {
    storage?.setItem(DELETION_DONE_KEY, JSON.stringify(d));
  } catch {
    /* the in-memory copy still carries it across the remount */
  }
}

function parseDone(raw: string | null | undefined): DeletionDone | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<DeletionDone>;
    return typeof v?.owner === 'string' && v.owner && typeof v.incomplete === 'boolean' && typeof v.at === 'number' && Number.isFinite(v.at)
      ? { owner: v.owner, incomplete: v.incomplete, at: v.at }
      : null;
  } catch {
    return null;
  }
}

/** Forget the recorded outcome (the user left the done screen, or another account is signed in). */
export function clearDeletionDone(storage: DeletionDeps['storage'] = defaultStorage()): void {
  doneInMemory = null;
  try {
    storage?.removeItem(DELETION_DONE_KEY);
  } catch {
    // Storage that refuses removals (scenario 17): overwrite it with nothing, which reads as absent.
    try {
      storage?.setItem(DELETION_DONE_KEY, '');
    } catch {
      /* ignore: deletionDone() still refuses it to any signed-in account, and it expires */
    }
  }
}

/**
 * The confirmed deletion this tab recorded, for the screen of `account`: only while signed out (null) or still the
 * deleted account itself -- never for another signed-in account, whose screen drops it -- and only within
 * DELETION_DONE_TTL_MS of the deletion. Undefined (not verified yet) shows nothing.
 */
export function deletionDone(account: string | null | undefined, storage: DeletionDeps['storage'] = defaultStorage()): DeletionDone | null {
  let d = doneInMemory;
  if (!d) {
    try {
      d = parseDone(storage?.getItem(DELETION_DONE_KEY));
    } catch {
      d = null;
    }
  }
  if (!d || account === undefined) return null;
  const age = Date.now() - d.at;
  if ((account !== null && account !== d.owner) || !(age >= -60_000 && age <= DELETION_DONE_TTL_MS)) {
    clearDeletionDone(storage);
    return null;
  }
  return d;
}

/** Forgets `owner`'s kept requestId only; other accounts' records stay as they are. */
function clearPending(storage: DeletionDeps['storage'], owner: string): void {
  const list = readPendingList(storage);
  if (list.some((p) => p.owner === owner)) writePendingList(storage, list.filter((p) => p.owner !== owner));
}

type DeleteAnswer = 'deleted' | 'reauth_required' | 'not_deleted' | 'ask';

async function readDeleteAnswer(res: Response): Promise<DeleteAnswer> {
  if (res.redirected || res.type === 'opaqueredirect' || !isJsonMediaType(res.headers?.get?.('content-type'))) return 'ask';
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return 'ask';
  }
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  if (res.status === 200) return b.deleted === true ? 'deleted' : 'ask';
  if (res.status === 403 && b.code === 'reauth_required') return 'reauth_required';
  // Definitive refusals from the route: nothing was deleted by THIS requestId.
  if ((res.status === 409 && b.code === 'request_reused') || (res.status === 503 && b.code === 'deletion_unavailable') || (res.status === 400 && b.code === 'confirmation_required')) {
    return 'not_deleted';
  }
  return 'ask';
}

/** POST /api/account-deletion/status, a few bounded attempts. */
export async function probeDeletionStatus(fetchImpl: typeof fetch, requestId: string, ms: number = PROBE_TIMEOUT_MS): Promise<'deleted' | 'not_deleted' | 'unknown'> {
  for (let i = 0; i < PROBE_ATTEMPTS; i++) {
    try {
      const r = await boundedExchange(
        fetchImpl,
        '/api/account-deletion/status',
        { method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ requestId }) },
        ms,
        async (res) => {
          if (res.status !== 200 || !isJsonMediaType(res.headers?.get?.('content-type'))) return 'unknown' as const;
          const b = (await res.json().catch(() => null)) as { status?: unknown } | null;
          return b?.status === 'deleted' ? ('deleted' as const) : b?.status === 'not_deleted' ? ('not_deleted' as const) : ('unknown' as const);
        }
      );
      if (r === 'deleted' || r === 'not_deleted') return r;
    } catch {
      /* try again */
    }
  }
  return 'unknown';
}

/** Like sign-out's reconciliation: a fresh, strictly parsed session read. */
async function reconcile(fetchImpl: typeof fetch, owner: string, ms: number): Promise<'same' | 'signed-out' | { other: string } | 'unknown'> {
  try {
    const r = await boundedExchange(fetchImpl, '/api/auth/session', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }, ms, readSessionAnswer);
    if (r === DEADLINE || r === null) return 'unknown';
    if (r.kind === 'none') return 'signed-out';
    return r.id === owner ? 'same' : { other: r.id };
  } catch {
    return 'unknown';
  }
}

async function endUnconfirmed(transition: TransitionHandle, fetchImpl: typeof fetch, owner: string, ms: number): Promise<void> {
  const r = await reconcile(fetchImpl, owner, ms);
  if (r === 'same') transition.end('resumed-verified');
  else if (r === 'signed-out') transition.end('signed-out');
  else if (r === 'unknown') transition.end('unknown');
  else transition.end({ switchedTo: r.other });
}

/** Confirmed deletion: every owned record of `owner`, its localStorage keys, notifications and push. */
async function cleanupConfirmed(owner: string, deps: DeletionDeps): Promise<{ complete: boolean; legacyKept: number | null }> {
  let complete = true;
  try {
    const snap = await readOwnedQueue(owner);
    if (snap.ok) {
      const d = await discardOwned(owner, snap, { tab: getTabId() });
      if (d.failed > 0 || d.keptInFlight > 0 || d.uncertain > 0 || d.unidentified > 0) complete = false;
    } else {
      complete = false;
    }
  } catch {
    complete = false;
  }
  try {
    const cleanup = deps.cleanupLocal ?? (await import('./accountDeletionLocalCleanup')).cleanupAccountLocalState;
    if (!(await cleanup(owner))) complete = false;
  } catch {
    complete = false;
  }
  const legacy = readLegacySnapshot();
  return { complete, legacyKept: legacy.ok ? legacy.count : null };
}

let inFlight: Promise<DeletionResult> | null = null;

export function performAccountDeletion(deps: DeletionDeps): Promise<DeletionResult> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const r = await withAuthLock(() => run(deps));
    return r ?? { outcome: 'busy' as const };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(deps: DeletionDeps): Promise<DeletionResult> {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  const owner = getVerifiedAccount();
  if (typeof owner !== 'string') return { outcome: 'failed' };
  const transition = beginTransition('signing-out');
  if (!transition) return { outcome: 'busy' };
  if (!(await settleActivityOperations(deps.settleTimeoutMs ?? 8000))) {
    transition.end('resumed');
    return { outcome: 'busy' };
  }
  const snapshot = await readOwnedQueue(owner);
  const question = describeDeletionPendingWork(snapshot.ok ? snapshot.total : null);
  if (question && !deps.confirm(question)) {
    transition.end('resumed');
    return { outcome: 'cancelled' };
  }

  const requestId = (deps.newRequestId ?? defaultRequestId)();
  // The receipt is the only proof of the outcome: without a place to keep the requestId, do not start.
  if (!writePending(storage, { owner, requestId })) {
    transition.end('resumed');
    return { outcome: 'failed' };
  }
  let answer: DeleteAnswer;
  try {
    const r = await boundedExchange(
      deps.fetch,
      '/api/users/delete-account',
      {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', [EXPECTED_ACCOUNT_HEADER]: owner },
        body: JSON.stringify({ confirm: 'DELETE', requestId }),
      },
      deps.requestTimeoutMs ?? DELETE_TIMEOUT_MS,
      readDeleteAnswer
    );
    answer = r === DEADLINE ? 'ask' : r;
  } catch {
    answer = 'ask';
  }
  if (answer === 'ask') {
    const probe = await probeDeletionStatus(deps.fetch, requestId, deps.probeTimeoutMs);
    answer = probe === 'deleted' ? 'deleted' : probe === 'not_deleted' ? 'not_deleted' : 'ask';
  }
  if (answer === 'deleted') {
    const c = await cleanupConfirmed(owner, deps);
    recordDone(storage, { owner, incomplete: !c.complete });
    clearPending(storage, owner);
    transition.end('signed-out');
    return { outcome: 'deleted', localCleanup: c.complete ? 'complete' : 'incomplete', legacyKept: c.legacyKept };
  }
  if (answer === 'reauth_required') {
    clearPending(storage, owner);
    transition.end('resumed');
    return { outcome: 'reauth_required' };
  }
  if (answer === 'not_deleted') {
    clearPending(storage, owner);
    await endUnconfirmed(transition, deps.fetch, owner, deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS);
    return { outcome: 'not_deleted' };
  }
  // Unknown: keep the requestId and every local record; the account is UNVERIFIED until a check.
  transition.end('unknown');
  return { outcome: 'unknown' };
}

/**
 * The requestId of a deletion whose outcome is still unknown (this tab) that `account` may see, or null: a signed-in
 * account sees only its own (B10); signed out, the most recent one.
 */
export function pendingDeletion(account: string | null | undefined, storage: DeletionDeps['storage'] = defaultStorage()): Pending | null {
  return readPending(storage, account);
}

/**
 * "Check again" after an unknown outcome: asks the receipt probe for the kept
 * requestId. Only a `deleted` answer cleans up local data. With no kept
 * requestId the caller routes the user to /delete-account (R1 lost requestId).
 */
export async function checkPendingDeletion(deps: DeletionDeps): Promise<DeletionResult | { outcome: 'no_pending' }> {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  // B10: bound to the account verified now, never another account's record. Signed out -- or unverified, which the
  // screen never is (AccountScoped mounts it only for a verified account) -- the tab recovers its most recent record.
  const pending = readPending(storage, getVerifiedAccount());
  if (!pending) return { outcome: 'no_pending' };
  const probe = await probeDeletionStatus(deps.fetch, pending.requestId, deps.probeTimeoutMs);
  if (probe === 'unknown') return { outcome: 'unknown' };
  if (probe === 'not_deleted') {
    clearPending(storage, pending.owner);
    return { outcome: 'not_deleted' };
  }
  const r = await withAuthLock(async () => {
    const transition = beginTransition('signing-out');
    const c = await cleanupConfirmed(pending.owner, deps);
    recordDone(storage, { owner: pending.owner, incomplete: !c.complete });
    clearPending(storage, pending.owner);
    // Final review F5: this tab may have verified another account meanwhile -- reconcile, never assume.
    if (transition) await endUnconfirmed(transition, deps.fetch, pending.owner, deps.probeTimeoutMs ?? PROBE_TIMEOUT_MS);
    return { outcome: 'deleted' as const, localCleanup: c.complete ? ('complete' as const) : ('incomplete' as const), legacyKept: c.legacyKept };
  });
  return r ?? { outcome: 'busy' };
}

/** Test-only. */
export function __resetAccountDeletionForTests() {
  inFlight = null;
  doneInMemory = null;
}
