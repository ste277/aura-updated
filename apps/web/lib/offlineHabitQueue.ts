import type { LoggedEntryItem } from '../components/CalendarViewSection';
import { bindServerRow, definitiveRefusal, DEFINITIVE_REFUSALS, type BoundServerRow, type DefinitiveRefusal } from './habitLogSyncPolicy';
import { matchesActivityIntent, type RecoveryIntent } from './pendingReplayReconciliation';

/**
 * Pending Activity Reload Visibility V1 -- the shape page.tsx's own
 * handleLogActivity has always queued
 * (its own POST /api/habit-logs payload, plus tempId): unchanged here, this
 * module only reads it. logSource/activitySignificance are re-validated
 * against their known literal sets (never trusted blindly from storage,
 * matching the same defensiveness POST /api/habit-logs itself already
 * applies to the same fields) so a corrupted/hand-edited localStorage
 * value degrades to a safe default instead of producing a malformed
 * LoggedEntryItem.
 */
export interface QueuedHabitLog {
  activityTitle: string;
  activeWindow: string;
  logMinuteOfDay?: number;
  logTimestamp: string;
  notes?: string;
  durationMinutes?: number;
  logSource?: 'AURA_PLANNED' | 'AURA_DO_NOW' | 'MANUAL' | 'OVERRIDE_CAUTION';
  activitySignificance?: 'LOW' | 'MEDIUM' | 'HIGH';
  clientRequestId: string;
  tempId: string;
}

function isValidLogSource(value: unknown): value is NonNullable<QueuedHabitLog['logSource']> {
  return value === 'AURA_PLANNED' || value === 'AURA_DO_NOW' || value === 'MANUAL' || value === 'OVERRIDE_CAUTION';
}
function isValidActivitySignificance(value: unknown): value is NonNullable<QueuedHabitLog['activitySignificance']> {
  return value === 'LOW' || value === 'MEDIUM' || value === 'HIGH';
}
function isQueuedHabitLog(value: unknown): value is QueuedHabitLog {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.activityTitle === 'string' &&
    item.activityTitle.trim().length > 0 &&
    typeof item.clientRequestId === 'string' &&
    item.clientRequestId.trim().length > 0 &&
    typeof item.logTimestamp === 'string' &&
    !isNaN(new Date(item.logTimestamp).getTime())
  );
}

/**
 * AURA-ANDROID-REL-04 IR-01 / IR-03 (R4, R5, R8) -- durable offline activity
 * queue on IndexedDB.
 *
 * WHY IndexedDB (decision R4, accepted by the R4 independent disposition): the
 * queue's lifecycle steps are check-then-act operations between browsing
 * contexts. localStorage has no atomic compare-and-set across tabs. An
 * IndexedDB readwrite transaction is atomic and serialized against every
 * other overlapping readwrite transaction of the origin (all tabs and
 * contexts), with or without Web Locks. Every lifecycle step below is ONE
 * such transaction.
 *
 * R8 -- ONE active record format, ONE decision-marker format, no migration.
 * Release history (report §R8-1): the only queue format ever shipped to
 * Production or to a distributed client is the unscoped localStorage
 * `offline_habit_queue` (quarantined read-only, below). Every interim format of
 * REL-04 R1-R7 existed only on the unmerged PR branch. By owner decision (ticket
 * 39224) they are no longer migrated: any such data is PRESERVED IN PLACE,
 * never replayed, counted for its account, shown as "sync paused", and removed
 * only by that account's explicit discard (sign-out).
 *
 * Stores (database `aura-offline`, version 2 -- no schema change in R8):
 *   records     recordId -> { recordId, ownerUserId, clientRequestId, item, queuedAt, fmt }
 *               ACTIVE only when fmt === ACTIVE_RECORD_FORMAT (written by R8 enqueue). A record
 *               without it was written by a pre-R8 development build: QUARANTINED (paused).
 *   claims      requestKey(owner, crid) -> { key, ownerUserId, clientRequestId, tab, attempt, at }
 *   dispatches  requestKey(owner, crid) -> { key, attempts, lastAt }
 *   tombstones  decisionKey(owner, crid) -> { recordId: key, ownerUserId, clientRequestId, payload, decision, at, fmt }
 *               the account's FINAL decision (settled / discarded) about one LOGICAL request. Never
 *               expires, never pruned (no source can re-create the request, but a stale tab could
 *               re-enqueue its clientRequestId). Pre-R8 markers stay in the store, inert and untouched.
 *
 * Logical identity: an activity is (account, clientRequestId); its payload
 * (canonicalPayload) separates an EQUIVALENT copy (same payload) from a
 * CONFLICTING request (different payload). The physical recordId identifies a
 * stored copy only; no lifecycle decision is ever keyed by it.
 *
 * Lifecycle guarantees:
 *   create     enqueue (one transaction) consults the request's decision first: already settled/discarded
 *              -> 'settled' (nothing stored, nothing sent); a quarantined copy of the request exists ->
 *              'paused' (never adopted, never sent); a different payload -> 'conflict'. Otherwise the
 *              record (+ the caller's claim) is written, or the identical active copy reused.
 *   dispatch   only an ACTIVE record; claimForDispatch() atomically confirms it still exists and no attempt
 *              holds a fresh claim on the request, records the dispatch and issues this attempt's token.
 *   release    an unresolved attempt releases ONLY its own claim (token).
 *   settle     a definitive server answer removes EVERY active equivalent copy of the request and writes the
 *              account's decision, in one transaction; the claim is cleared only if still this attempt's.
 *   discard    (R9) the account's confirmed discard (discardOwned) is by LOGICAL activity: ONE transaction records
 *              the 'discarded' decision of every activity it was shown -- including one that exists only in a
 *              retired localStorage entry -- and removes every IndexedDB copy, EXCEPT a request another context
 *              is sending right now (kept, reported). Only after that transaction committed are the retired
 *              localStorage entries removed (each only if unchanged). A failed or unknown transaction removes
 *              nothing; a failed removal after the commit leaves an entry that is permanently ineligible.
 *   identity   (R10) lifecycle identity (account + clientRequestId) is established by activityIdentity from the
 *              identity fields ALONE: malformed other fields never bypass a durable discard; missing, malformed or
 *              conflicting identity (incl. a value naming another account) is preserved in quarantine, never
 *              discarded, never eligible, and reported as such.
 *   boundary   (R9) the ONLY way to transmit is a claim on an eligible active record (enqueueOwned with claimFor,
 *              or claimForDispatch). Eligible = readable IndexedDB and retired sources, no decision, no
 *              quarantined copy (a retired entry's request id is read from its key), no unidentifiable retired
 *              entry of the account. Otherwise the write reports 'unavailable'/'failed' and nothing is sent.
 *   ownership  every read, settle and discard is bound to one account; another account's record is never
 *              touched; a decision applies only to its own account.
 *   failures   any IndexedDB or localStorage inspection failure => reads report `ok:false` (unreadable, never
 *              "empty"), writes report 'failed'. There is NO fallback to localStorage or memory.
 */
export const LEGACY_QUEUE_KEY = 'offline_habit_queue';
/** Retired REL-04 development formats (never released): quarantined in place, never migrated. */
export const QUEUE_V2_PREFIX = 'offline_habit_queue_v2:';
export const QUEUE_V3_PREFIX = 'aura_q3:';
export const QUEUE_V4_PREFIX = 'aura_q4:';
export const QUARANTINED_PREFIXES = [QUEUE_V2_PREFIX, QUEUE_V3_PREFIX, QUEUE_V4_PREFIX] as const;
export const QUEUE_DB_NAME = 'aura-offline';
export const QUEUE_DB_VERSION = 2;
export const CLAIM_TTL_MS = 60_000;
/** R8: the one active record (and decision) format. */
export const ACTIVE_RECORD_FORMAT = 'r8';

export interface OwnedQueuedHabitLog extends QueuedHabitLog {
  ownerUserId: string;
  recordId?: string;
  queuedAt?: number;
}

export interface QueueRecord {
  recordId: string;
  item: OwnedQueuedHabitLog;
  /** Some context is sending this request now. */
  inFlight: boolean;
  /** This request was handed to the network at least once (it may have been sent and saved). */
  dispatched: boolean;
  /** R8: written by a retired pre-R8 build -- quarantined: kept, counted, discardable; never shown as pending, never sent. */
  paused: boolean;
}

/**
 * R8: one account's retired-format localStorage entry, exactly as read (discard removes it only if unchanged).
 * R10: classified by IDENTITY ONLY (activityIdentity), never by the validity of its other fields:
 *   `crids`        the logical requests it IDENTIFIES (account + clientRequestId established);
 *   `unidentified` entries whose identity cannot be established safely (missing, malformed or conflicting
 *                  identity fields; an unparseable v2 array) -- preserved, never discarded;
 *   `blocked`      every request id it may stand for, incl. conflicting candidates: never eligible;
 *   `payloads`     crid -> canonical payload, only for a COMPLETE valid entry.
 */
export interface QuarantinedSource { key: string; raw: string; entries: number; crids: string[]; unidentified: number; blocked: string[]; payloads?: Record<string, string>; /** R14: entries that name NO request id (unparseable / id-less): they may hold any request -- physical absence can never be concluded while they exist. */ unattributable?: number; /** R18/R19: EVERY entry of the source as evidence (one item per entry, never collapsed): its request id when it resolves (null: unattributable), its candidate ids, its activity intent (null: none readable), its canonical payload when complete, and a content fingerprint (order-independent identity). */ intents?: Array<RetiredEvidence> }
/** R19 (39266 G12): one retired entry as decision evidence. */
export interface RetiredEvidence { crid: string | null; candidates: string[]; intent: RecoveryIntent | null; payload: string | null; /** R20/R21: the entry's canonical content -- its IDENTITY; null when it could not be established within the limits (UNCOMPARABLE: never equal to anything, never deduplicated) */ canon: string | null; /** R20: an index into the evidence (FNV-1a of `canon`); it never establishes equality */ fp: string }
/**
 * R21 (39274) / R22 (39278) -- bounded canonical content of one stored entry, with an explicit outcome. Object keys
 * are sorted at every depth and arrays keep their order; the walk is ITERATIVE (an explicit stack, never recursion).
 * CANONICAL_LIMITS are enforced as WORK limits, before the work is done:
 *   depth  64 levels;
 *   nodes  20,000 values -- a container's children are counted against the budget BEFORE any child is read or
 *          scheduled (an array by its length; an object by an own-key count that stops at the remaining budget);
 *   bytes  1 MiB of canonical output in actual UTF-8 bytes -- a string is rejected by its length (every UTF-16 code
 *          unit is at least one output byte) before it is serialized, and every piece is counted in UTF-8 bytes.
 * An unparseable value is represented by its own raw text when that text is known and within the byte limit.
 * Anything else is a FAILURE: the entry is uncomparable and is never treated as equal to anything.
 */
export const CANONICAL_LIMITS = { depth: 64, nodes: 20_000, bytes: 1 << 20 } as const;
export type CanonicalOutcome = { ok: true; canon: string } | { ok: false; reason: 'depth' | 'nodes' | 'size' | 'type' | 'unknown-raw' };
/** UTF-8 byte length of a well-formed string (a surrogate pair is 4 bytes; a lone surrogate counts as 3, its replacement). */
function utf8Bytes(str: string): number {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
function canonicalContent(v: unknown, raw?: string): CanonicalOutcome {
  const B = CANONICAL_LIMITS.bytes;
  if (v === undefined) {
    if (typeof raw !== 'string') return { ok: false, reason: 'unknown-raw' };
    if (raw.length + 4 > B || utf8Bytes(raw) + 4 > B) return { ok: false, reason: 'size' };
    return { ok: true, canon: 'raw:' + raw };
  }
  const out: string[] = ['json:'];
  let bytes = 5, nodes = 1; // the root value is counted when scheduled
  const fits = (s: string) => s.length + bytes <= B; // cheap pre-check: UTF-8 bytes >= UTF-16 length
  const stack: Array<{ lit: string } | { val: unknown; depth: number }> = [{ val: v, depth: 0 }];
  while (stack.length) {
    const w = stack.pop()!;
    let piece: string;
    if ('lit' in w) piece = w.lit;
    else {
      const x = w.val;
      if (typeof x === 'string') { if (!fits(x)) return { ok: false, reason: 'size' }; piece = JSON.stringify(x); }
      else if (x === null || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))) piece = JSON.stringify(x);
      else if (typeof x === 'object') {
        if (w.depth >= CANONICAL_LIMITS.depth) return { ok: false, reason: 'depth' };
        const d = w.depth + 1, left = CANONICAL_LIMITS.nodes - nodes;
        if (Array.isArray(x)) {
          if (x.length > left) return { ok: false, reason: 'nodes' }; // before any child is read
          nodes += x.length;
          piece = '[';
          stack.push({ lit: ']' });
          for (let i = x.length - 1; i >= 0; i--) { stack.push({ val: x[i], depth: d }); if (i > 0) stack.push({ lit: ',' }); }
        } else {
          const keys: string[] = [];
          for (const k in x as object) { if (!Object.prototype.hasOwnProperty.call(x, k)) continue; if (keys.length >= left) return { ok: false, reason: 'nodes' }; keys.push(k); } // stops at the budget
          nodes += keys.length;
          keys.sort();
          piece = '{';
          stack.push({ lit: '}' });
          for (let i = keys.length - 1; i >= 0; i--) { if (!fits(keys[i])) return { ok: false, reason: 'size' }; stack.push({ val: (x as Record<string, unknown>)[keys[i]], depth: d }); stack.push({ lit: JSON.stringify(keys[i]) + ':' }); if (i > 0) stack.push({ lit: ',' }); }
        }
      } else return { ok: false, reason: 'type' };
    }
    bytes += utf8Bytes(piece);
    if (bytes > B) return { ok: false, reason: 'size' };
    out.push(piece);
  }
  return { ok: true, canon: out.join('') };
}
/** R21: a stored entry's request payload, only when its canonical content is established within the limits (else null: incomplete). */
function boundedPayload(v: QueuedHabitLog): string | null { return canonicalContent(v).ok ? canonicalPayload(v) : null; }
/** R19/R20: a 32-bit index over canonical content (FNV-1a + length). Collisions are expected; identity is `canon`. */
function fingerprint(canon: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < canon.length; i++) { h ^= canon.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0') + canon.length.toString(16);
}
/** R20: test seam -- the same two functions the decision uses (tests build deliberate fingerprint collisions with them). */
export const __retiredEvidenceIdentityForTests = { canonicalContent: (v: unknown, raw?: string) => canonicalContent(v, raw), fingerprint: (canon: string) => fingerprint(canon) };
const evidenceOfEntry = (e: Omit<RetiredEvidence, 'canon' | 'fp'>, v: unknown, raw?: string): RetiredEvidence => { const c = canonicalContent(v, raw); return c.ok ? { ...e, canon: c.canon, fp: fingerprint(c.canon) } : { ...e, canon: null, fp: 'uncomparable' }; };

export type QueueRead =
  | {
      ok: true;
      /** Presentation: activity PENDING AUTOMATIC SYNC -- one entry per active request, excluding conflicts. */
      items: OwnedQueuedHabitLog[];
      /** Every readable IndexedDB record of the account, active and paused (the discard snapshot). */
      records: QueueRecord[];
      /** Replay groups: identical-payload ACTIVE records per clientRequestId. */
      groups: QueueRecord[][];
      /** Active clientRequestIds with conflicting payloads (never sent). */
      conflicts: string[];
      /** recordIds whose value is not a valid entry (kept, counted, discardable). */
      corruptIds: string[];
      /** R10: each such record's trustworthy request id (activityIdentity), or null when it cannot be established. */
      corrupt: Array<{ recordId: string; clientRequestId: string | null }>;
      /** R8: the account's retired-format localStorage entries (kept in place, never migrated). */
      quarantined: QuarantinedSource[];
      /** R8: activity kept on this device that will NOT sync automatically ("sync paused"), per LOGICAL activity. */
      paused: number;
      /** R9: logical activities pending automatic sync (= items.length). */
      pending: number;
      /** R9: every logical activity of the account on this device (pending + paused): Home and sign-out count this. */
      total: number;
      /** R9: of `total`: logical activities already handed to the network at least once. */
      dispatched: number;
    }
  | { ok: false };

/** The payload that defines a request identity (no bookkeeping fields). */
export function canonicalPayload(v: QueuedHabitLog): string {
  const { tempId: _t, ...rest } = v as QueuedHabitLog & Record<string, unknown>;
  const r = rest as Record<string, unknown>;
  delete r.ownerUserId; delete r.recordId; delete r.queuedAt;
  return JSON.stringify(Object.keys(r).sort().reduce<Record<string, unknown>>((o, k) => { if (r[k] !== undefined) o[k] = r[k]; return o; }, {}));
}

function randomId(): string {
  try {
    const a = new Uint32Array(2);
    (globalThis.crypto as Crypto).getRandomValues(a);
    return a[0].toString(16).padStart(8, '0') + a[1].toString(16).padStart(8, '0');
  } catch {
    return Math.random().toString(16).slice(2, 10) + Date.now().toString(16);
  }
}

/** The logical request (claims and dispatch marks are per request). */
export function requestKey(ownerUserId: string, clientRequestId: string): string {
  return `${ownerUserId}\u0000${clientRequestId}`;
}

/** R8: the key of the account's settle/discard DECISION about one logical request (the only marker format). */
export function decisionKey(ownerUserId: string, clientRequestId: string): string {
  return `d\u0000${ownerUserId}\u0000${clientRequestId}`;
}

/** Proof of one send attempt: only its holder may release or (claim-wise) settle it. */
/**
 * Proof of one send attempt: only its holder may release or (claim-wise) settle it.
 * R12: an IMMUTABLE representation of exactly what was claimed -- account, request id, canonical payload, the
 * record it was claimed from and that record's item. The sender transmits `item` (never an earlier cached copy)
 * and settlement acts only on copies that still carry this identity and payload.
 */
export interface ClaimToken {
  readonly key: string;
  readonly attempt: string;
  readonly owner?: string;
  readonly crid?: string;
  readonly payload?: string;
  readonly recordId?: string;
  readonly item?: Readonly<OwnedQueuedHabitLog>;
  /** R15: dispatches of this request recorded BEFORE this attempt (a later refusal cannot disprove an earlier send). */
  readonly priorAttempts?: number;
}

// ------------------------------------------------------------------ IndexedDB plumbing

type Stored = { recordId: string; ownerUserId: string; clientRequestId: string; item: OwnedQueuedHabitLog; queuedAt: number; fmt?: string };
type Claim = { key: string; ownerUserId: string; clientRequestId: string; tab: string; attempt: string; at: number; payload?: string; recordId?: string };
type Dispatch = { key: string; attempts: number; lastAt: number };
/** `payload` null: the request was discarded from a retired entry whose payload could not be read (any payload is refused). */
/**
 * `payload` null: discarded from a copy whose payload could not be read (any payload is refused).
 * `possiblySent` (R11): the request had been handed to the network before this decision -- kept with the decision
 * so the fact survives the removal of its dispatch mark and later cleanup retries.
 */
type Decision = { recordId: string; ownerUserId: string; clientRequestId: string; payload: string | null; decision: 'settled' | 'discarded'; at: number; fmt: typeof ACTIVE_RECORD_FORMAT; possiblySent?: boolean; /** R14: a settlement records the server's definitive answer. */ serverOutcome?: 'accepted' | 'rejected'; /** R15: the versioned settlement receipt (the only success / failure authority). */ receipt?: SettlementReceipt };

/**
 * R15 -- the versioned SETTLEMENT RECEIPT, written in the same transaction that removes the matching copies.
 * It binds the account, the request id and the canonical payload to the validated server answer:
 *   accepted  the server row the shared decoder validated (its record id, account, request id and persisted intent)
 *   rejected  the route's own refusal; `afterPossibleSend` when an earlier dispatch may have committed (then it is
 *             NOT a definitive failure: the operation stays unresolved)
 */
/**
 * R16 (39258 G4/G5): version 2. A v2 accepted receipt carries the COMPLETE validated server row (identity + persisted
 * intent) and is re-validated with THE row binder (bindServerRow) against the operation's own canonical payload on
 * every read, recovery and consumption. A v2 rejected receipt names its definitive reason, re-checked against the
 * payload (definitiveRefusal). Version-1 receipts (R15 development builds) carried no complete intent: unverified.
 */
export const RECEIPT_VERSION = 2;
export interface AcceptedReceipt { v: typeof RECEIPT_VERSION; kind: 'accepted'; owner: string; crid: string; payload: string; serverRecordId: string; row: BoundServerRow; at: number }
export interface RejectedReceipt { v: typeof RECEIPT_VERSION; kind: 'rejected'; owner: string; crid: string; payload: string; status: number; reason: DefinitiveRefusal; afterPossibleSend: boolean; at: number }
export type SettlementReceipt = AcceptedReceipt | RejectedReceipt;

export function acceptedReceipt(owner: string, crid: string, payload: string, row: BoundServerRow): AcceptedReceipt {
  return { v: RECEIPT_VERSION, kind: 'accepted', owner, crid, payload, serverRecordId: row.id, row: { ...row }, at: Date.now() };
}
export function rejectedReceipt(owner: string, crid: string, payload: string, status: number, reason: DefinitiveRefusal, afterPossibleSend = false): RejectedReceipt {
  return { v: RECEIPT_VERSION, kind: 'rejected', owner, crid, payload, status, reason, afterPossibleSend, at: Date.now() };
}

/**
 * R15 -- what a stored decision marker PROVES about one operation. The marker key, the marker value, the operation
 * (account + request id + payload) and the receipt are validated together:
 *   success     a settled marker with a valid ACCEPTED receipt for exactly this operation
 *   failed      a settled marker with a valid REJECTED receipt and no possible earlier send
 *   discarded   a correctly bound discard (a null payload fences every payload: a damaged discarded copy)
 *   conflict    a correctly bound marker for a DIFFERENT payload under this request id
 *   unverified  anything else (contradictory key/value, missing payload, bare pre-R15 "accepted" marker, a refusal
 *               after a possible send): NO success authority and NO destructive cleanup authority. It still fences
 *               automatic sends; only positive authoritative evidence upgrades it.
 */
export type DecisionAuthority =
  | { kind: 'none' }
  | { kind: 'success'; receipt: AcceptedReceipt; possiblySent: boolean }
  | { kind: 'failed'; status: number }
  | { kind: 'discarded'; possiblySent: boolean }
  | { kind: 'conflict' }
  | { kind: 'unverified'; possiblySent: boolean; payload: string | null };
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export function validReceipt(r: unknown, owner: string, crid: string, payload: string): SettlementReceipt | null {
  if (!r || typeof r !== 'object') return null;
  const x = r as Record<string, unknown>;
  if (x.v !== RECEIPT_VERSION || x.owner !== owner || x.crid !== crid || x.payload !== payload) return null;
  let body: Record<string, unknown>;
  try { const v = JSON.parse(payload); if (!v || typeof v !== 'object' || Array.isArray(v)) return null; body = v; } catch { return null; }
  if (body.clientRequestId !== crid) return null; // the canonical payload names its own request
  if (x.kind === 'accepted') {
    if (!nonEmpty(x.serverRecordId)) return null;
    // THE same binding rule as a POST answer or GET evidence: account, request, record id AND persisted intent.
    const bound = bindServerRow(x.row, { account: owner, clientRequestId: crid, body });
    if (!bound.ok || bound.row.id !== x.serverRecordId) return null;
    return x as unknown as AcceptedReceipt;
  }
  if (x.kind === 'rejected' && typeof x.status === 'number' && x.afterPossibleSend === false && typeof x.reason === 'string' && x.reason in DEFINITIVE_REFUSALS) {
    const reason = x.reason as DefinitiveRefusal;
    if (DEFINITIVE_REFUSALS[reason].status !== x.status || definitiveRefusal(body, x.status, DEFINITIVE_REFUSALS[reason].error) !== reason) return null;
    return x as unknown as RejectedReceipt;
  }
  return null;
}
export function decisionAuthority(value: unknown, owner: string, crid: string, payload?: string): DecisionAuthority {
  if (value === undefined || value === null) return { kind: 'none' };
  const d = value as Partial<Decision>;
  const bound = typeof value === 'object' && d.recordId === decisionKey(owner, crid) && d.ownerUserId === owner && d.clientRequestId === crid
    && d.fmt === ACTIVE_RECORD_FORMAT && (d.decision === 'settled' || d.decision === 'discarded') && (d.payload === null || typeof d.payload === 'string');
  if (!bound) return { kind: 'unverified', possiblySent: true, payload: null }; // contradictory / incomplete marker
  const sent = Boolean(d.possiblySent);
  if (d.decision === 'discarded') {
    if (payload !== undefined && d.payload !== null && d.payload !== payload) return { kind: 'conflict' };
    return { kind: 'discarded', possiblySent: sent };
  }
  if (d.payload === null || d.payload === undefined) return { kind: 'unverified', possiblySent: true, payload: null };
  if (payload !== undefined && d.payload !== payload) return { kind: 'conflict' };
  const receipt = validReceipt(d.receipt, owner, crid, d.payload);
  if (receipt?.kind === 'accepted') return { kind: 'success', receipt, possiblySent: true };
  if (receipt?.kind === 'rejected' && !receipt.afterPossibleSend) return { kind: 'failed', status: receipt.status };
  return { kind: 'unverified', possiblySent: true, payload: d.payload }; // proofless (pre-R15) or refusal after a possible send
}
type Stores = Record<'records' | 'claims' | 'dispatches' | 'tombstones', IDBObjectStore>;
const STORES = ['records', 'claims', 'dispatches', 'tombstones'] as const;

const isActive = (r: Stored) => r.fmt === ACTIVE_RECORD_FORMAT;

let dbPromise: Promise<IDBDatabase> | null = null;

function idb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null;
  }
}

/** Version-1 -> 2: claims/dispatch marks were per record; re-key them per request (inside the upgrade transaction). */
function upgradeToV2(db: IDBDatabase, t: IDBTransaction) {
  const oldDispatches: Array<{ recordId: string; attempts: number; lastAt: number }> = [];
  const finish = () => {
    if (db.objectStoreNames.contains('dispatches')) db.deleteObjectStore('dispatches');
    if (db.objectStoreNames.contains('claims')) db.deleteObjectStore('claims'); // transient; an old attempt's claim is dropped (its send settles by record)
    db.createObjectStore('claims', { keyPath: 'key' });
    const d = db.createObjectStore('dispatches', { keyPath: 'key' });
    if (!db.objectStoreNames.contains('records')) return;
    const records = t.objectStore('records');
    for (const od of oldDispatches) {
      const g = records.get(od.recordId);
      g.onsuccess = () => {
        const r = g.result as Stored | undefined;
        if (r) d.put({ key: requestKey(r.ownerUserId, r.clientRequestId), attempts: od.attempts, lastAt: od.lastAt } satisfies Dispatch);
      };
    }
  };
  if (db.objectStoreNames.contains('dispatches')) {
    const cur = t.objectStore('dispatches').openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (c) { oldDispatches.push(c.value); c.continue(); } else finish();
    };
  } else finish();
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const factory = idb();
  if (!factory) return Promise.reject(new Error('IndexedDB unavailable'));
  const p = new Promise<IDBDatabase>((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try { req = factory.open(QUEUE_DB_NAME, QUEUE_DB_VERSION); } catch (e) { reject(e); return; }
    req.onupgradeneeded = (ev) => {
      const db = req.result;
      const t = req.transaction!;
      if (!db.objectStoreNames.contains('records')) {
        const r = db.createObjectStore('records', { keyPath: 'recordId' });
        r.createIndex('owner', 'ownerUserId');
        r.createIndex('ownerCrid', ['ownerUserId', 'clientRequestId']);
      }
      if (!db.objectStoreNames.contains('tombstones')) db.createObjectStore('tombstones', { keyPath: 'recordId' }).createIndex('owner', 'ownerUserId');
      if ((ev.oldVersion ?? 0) < 2) upgradeToV2(db, t);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('open failed'));
    req.onblocked = () => reject(new Error('open blocked'));
  });
  dbPromise = p;
  p.catch(() => { if (dbPromise === p) dbPromise = null; });
  return p;
}

const asPromise = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

/**
 * Runs `body` inside ONE transaction over all queue stores and resolves with
 * its value only after the transaction COMMITTED (oncomplete). Any failure
 * (open, request, abort, quota) rejects.
 */
async function tx<T>(mode: IDBTransactionMode, body: (s: Stores) => Promise<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    let t: IDBTransaction;
    try { t = db.transaction(STORES as unknown as string[], mode); } catch (e) { reject(e); return; }
    const stores = Object.fromEntries(STORES.map((n) => [n, t.objectStore(n)])) as Stores;
    let value: T;
    let failed: unknown = null;
    t.oncomplete = () => (failed ? reject(failed) : resolve(value));
    t.onerror = () => reject(t.error ?? failed ?? new Error('transaction error'));
    t.onabort = () => reject(t.error ?? failed ?? new Error('transaction aborted'));
    body(stores).then((v) => { value = v; }, (e) => { failed = e; try { t.abort(); } catch { /* already finished */ } });
  });
}

function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function keysWithPrefix(s: Storage, prefix: string): string[] {
  const out: string[] = [];
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const k = s.key(i);
    if (k && k.startsWith(prefix)) out.push(k);
  }
  return out;
}

const fresh = (c: Claim | undefined, now: number) => Boolean(c && now - c.at < CLAIM_TTL_MS && c.at <= now + 5_000);

/** All of `owner`'s ACTIVE copies of the logical request with this payload (the equivalent representations). */
/**
 * R12: every record that may concern `owner`: the owner index misses records without (or with another) outer
 * owner, so the whole store is scanned for records whose outer OR nested account is `owner`.
 */
async function relevantRecords(st: Stores, owner: string): Promise<Stored[]> {
  const all = (await asPromise(st.records.getAll())) as Stored[];
  return all.filter((r) => r.ownerUserId === owner || ((r.item as { ownerUserId?: unknown } | undefined)?.ownerUserId === owner));
}
/** `owner`'s ACTIVE copies of the request with exactly this identity and payload (re-resolved, never by index alone). */
async function activeCopies(st: Stores, owner: string, crid: string, payload: string): Promise<Stored[]> {
  return (await relevantRecords(st, owner)).filter((r) => { const id = recordIdentity(owner, r); return isActive(r) && id.kind === 'valid' && id.crid === crid && canonicalPayload(r.item) === payload; });
}

/**
 * Records `owner`'s final decision about the logical request. The first decision wins (never replaced); R11: a
 * later write only adds `possiblySent` -- the prior-send fact is never lost.
 */
async function writeDecision(st: Stores, owner: string, crid: string, payload: string | null, decision: Decision['decision'], at: number, possiblySent = false, serverOutcome?: Decision['serverOutcome'], receipt?: SettlementReceipt): Promise<Decision> {
  const key = decisionKey(owner, crid);
  const prior = (await asPromise(st.tombstones.get(key))) as Decision | undefined;
  if (prior) {
    // R15: a marker that proves nothing is upgraded ONLY by positive authoritative evidence (a validated accepted
    // receipt) or replaced by the user's own durable discard; every valid decision stays first-write-wins.
    const validAccepted = receipt?.kind === 'accepted' && payload !== null && validReceipt(receipt, owner, crid, payload) !== null;
    const upgrade = decisionAuthority(prior, owner, crid).kind === 'unverified' && (validAccepted || decision === 'discarded');
    if (!upgrade) {
      if (possiblySent && !prior.possiblySent) { const merged = { ...prior, possiblySent: true }; await asPromise(st.tombstones.put(merged)); return merged; }
      return prior;
    }
    possiblySent = true; // the replaced marker said the request may have been sent
  }
  const d: Decision = { recordId: key, ownerUserId: owner, clientRequestId: crid, payload, decision, at, fmt: ACTIVE_RECORD_FORMAT, possiblySent, ...(serverOutcome ? { serverOutcome } : {}), ...(receipt ? { receipt } : {}) };
  await asPromise(st.tombstones.put(d));
  return d;
}

// ------------------------------------------------------------------ R11: ONE identity-resolution contract

/**
 * R11 -- the ONLY way any stored copy (IndexedDB record, v2 entry, aura_q3/aura_q4 entry) is given a lifecycle
 * identity. Inputs are the storage CONTEXT, never the signed-in account:
 *   owner         the account whose storage is being read (the queue being read or discarded)
 *   contextOwner  the account the storage location names (IndexedDB record field; the account in a key)
 *   outer         the request id the location carries: a string; null = the format carries one but it is missing
 *                 or malformed (a damaged index field, an incomplete aura_q4 key); undefined = the format has none (v2)
 *   partial       an incomplete outer fragment (an aura_q4 key without its record-id part): never trusted, only blocked
 *   value         the stored value (nested ownerUserId / clientRequestId, payload)
 *
 *   valid          one unambiguous request id from every present identity field, the nested account equals the
 *                  context account, the outer id present, and the payload complete
 *   damaged        the same unambiguous identity, but a non-identity field (or the outer index) is missing/damaged
 *   incomplete     no request id can be established
 *   contradictory  identity fields disagree (two ids, another account named, a malformed id field beside a known one)
 *
 * Only valid copies may be sent. valid and damaged copies are discarded durably by their identity. incomplete and
 * contradictory copies are preserved: never sent, never deleted; every candidate id they name is blocked.
 */
export type IdentityKind = 'valid' | 'damaged' | 'incomplete' | 'contradictory';
export interface ResolvedIdentity { kind: IdentityKind; crid: string | null; candidates: string[] }
const nonEmptyId = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
export function resolveIdentity(owner: string, contextOwner: unknown, outer: string | null | undefined, value: unknown, partial?: string): ResolvedIdentity {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  const ids = new Set<string>();
  if (nonEmptyId(outer)) ids.add(outer);
  if (v && nonEmptyId(v.clientRequestId)) ids.add(v.clientRequestId);
  const candidates = [...new Set([...ids, ...(nonEmptyId(partial) ? [partial] : [])])];
  const contradictory = { kind: 'contradictory' as const, crid: null, candidates };
  if (contextOwner !== owner) return contradictory; // never this account's to decide
  if (v && v.ownerUserId !== undefined && v.ownerUserId !== contextOwner) return contradictory; // another account named
  if (v && v.clientRequestId !== undefined && !nonEmptyId(v.clientRequestId)) return ids.size ? contradictory : { kind: 'incomplete', crid: null, candidates };
  if (ids.size > 1) return contradictory;
  if (ids.size === 0) return { kind: 'incomplete', crid: null, candidates };
  const crid = [...ids][0];
  const complete = outer !== null && isQueuedHabitLog(v) && v.clientRequestId === crid && v.ownerUserId === contextOwner;
  return { kind: complete ? 'valid' : 'damaged', crid, candidates };
}
/** The identity of an IndexedDB record (the indexed fields are its storage context). */
const recordIdentity = (owner: string, r: Stored) => resolveIdentity(owner, r.ownerUserId, nonEmptyId(r.clientRequestId) ? r.clientRequestId : null, r.item);
/** Compatibility wrapper (R10 callers/tests): identified = valid or damaged. */
export type ActivityIdentity = { kind: 'identified'; crid: string } | { kind: 'conflict'; candidates: string[] } | { kind: 'unknown' };
export function activityIdentity(value: unknown, owner: string, expectedCrid?: string): ActivityIdentity {
  const id = resolveIdentity(owner, owner, expectedCrid === undefined ? undefined : expectedCrid, value);
  if (id.kind === 'valid' || id.kind === 'damaged') return { kind: 'identified', crid: id.crid! };
  return id.kind === 'contradictory' ? { kind: 'conflict', candidates: id.candidates } : { kind: 'unknown' };
}

// ------------------------------------------------------------------ quarantine of retired development formats (read-only)

/**
 * The account's retired-format localStorage entries (R1 v2 array, R2 aura_q3, R3 aura_q4): read, never migrated,
 * classified by resolveIdentity. The account is the one named in the key; a value naming another account is a
 * CONTRADICTION (R11), never skipped. R3 localStorage markers (aura_q4t) are not activity: left in place.
 * `opaque` (R9): an unparseable v2 array may hide any request id: nothing of the account is eligible.
 */
type Quarantine = { state: 'unavailable' } | { state: 'ok'; sources: QuarantinedSource[]; /** every blocked request id (eligibility) */ crids: Set<string>; /** identified request ids (counting) */ identified: Set<string>; opaque: boolean };
function inspectQuarantine(owner: string): Quarantine {
  let s: Storage;
  try {
    if (typeof localStorage === 'undefined' || localStorage === null) return { state: 'unavailable' };
    s = localStorage;
  } catch {
    return { state: 'unavailable' };
  }
  try {
    const sources: QuarantinedSource[] = [];
    const parse = (raw: string): unknown => { try { return JSON.parse(raw); } catch { return undefined; } };
    let opaque = false;
    const classify = (key: string, raw: string, values: unknown[], outer: string | null | undefined, partial?: string): QuarantinedSource => {
      const crids = new Set<string>(), blocked = new Set<string>(), payloads: Record<string, string> = {};
      const intents: RetiredEvidence[] = [];
      let unidentified = 0, unattributable = 0;
      for (const v of values) {
        const id = resolveIdentity(owner, owner, outer, v, partial);
        const identified = id.kind === 'valid' || id.kind === 'damaged';
        intents.push(evidenceOfEntry({ crid: identified ? id.crid : null, candidates: id.candidates, intent: intentOf(v), payload: identified && isQueuedHabitLog(v) && v.clientRequestId === id.crid ? boundedPayload(v) : null }, v, values.length === 1 ? raw : undefined));
        for (const c of id.candidates) blocked.add(c);
        if (id.kind === 'valid' || id.kind === 'damaged') { crids.add(id.crid!); if (isQueuedHabitLog(v) && v.clientRequestId === id.crid) { const pl = boundedPayload(v); if (pl !== null) payloads[id.crid!] = pl; } }
        else { unidentified++; if (id.candidates.length === 0) unattributable++; }
      }
      return { key, raw, entries: values.length, crids: [...crids], unidentified, blocked: [...blocked], payloads, unattributable, intents };
    };
    const v2 = s.getItem(QUEUE_V2_PREFIX + owner);
    if (v2 !== null) {
      const a = parse(v2);
      if (!Array.isArray(a)) { opaque = true; sources.push({ key: QUEUE_V2_PREFIX + owner, raw: v2, entries: 1, crids: [], unidentified: 1, blocked: [], payloads: {}, unattributable: 1 }); }
      else if (a.length > 0) sources.push(classify(QUEUE_V2_PREFIX + owner, v2, a, undefined));
    }
    // aura_q3:<owner>:<crid>     the key's request id is complete when non-empty
    // aura_q4:<owner>:<crid>:<recordId>   the historical writer always emits BOTH parts; anything else is incomplete
    for (const prefix of [QUEUE_V3_PREFIX, QUEUE_V4_PREFIX]) {
      const head = `${prefix}${owner}:`;
      for (const key of keysWithPrefix(s, head)) {
        const raw = s.getItem(key);
        if (raw === null) continue;
        const rest = key.slice(head.length);
        let outer: string | null = null;
        if (prefix === QUEUE_V3_PREFIX) outer = rest.length > 0 && !rest.endsWith(':') ? rest : null;
        else { const i = rest.lastIndexOf(':'); if (i > 0 && i < rest.length - 1) outer = rest.slice(0, i); }
        if (outer !== null) { sources.push(classify(key, raw, [parse(raw)], outer)); continue; }
        // R12: an INCOMPLETE key is never trusted -- not even with a readable value: incomplete identity (preserved,
        // never deleted or decided), blocking every plausible request id it may stand for.
        const v = parse(raw);
        const nested = v && typeof v === 'object' && nonEmptyId((v as { clientRequestId?: unknown }).clientRequestId) ? [(v as { clientRequestId: string }).clientRequestId] : [];
        const i = rest.lastIndexOf(':');
        const variants = [rest, rest.replace(/:+$/, ''), i > 0 ? rest.slice(0, i) : ''].filter(nonEmptyId);
        const blockedIds = [...new Set([...variants, ...nested])];
        sources.push({ key, raw, entries: 1, crids: [], unidentified: 1, blocked: blockedIds, payloads: {}, intents: [evidenceOfEntry({ crid: null, candidates: blockedIds, intent: intentOf(v), payload: null }, v, raw)] });
      }
    }
    return { state: 'ok', sources, crids: new Set(sources.flatMap((x) => x.blocked)), identified: new Set(sources.flatMap((x) => x.crids)), opaque };
  } catch {
    return { state: 'unavailable' };
  }
}

// ------------------------------------------------------------------ reads

/** The owner's queue. `ok:false` when IndexedDB or the quarantined (localStorage) sources cannot be read, or ANY step fails. */
export async function readOwnedQueue(ownerUserId: string): Promise<QueueRead> {
  try {
    const q = inspectQuarantine(ownerUserId);
    if (q.state === 'unavailable') return { ok: false }; // unknown, never "nothing paused"
    const now = Date.now();
    const { stored, claims, dispatches, priorSent } = await tx('readonly', async (st) => {
      const stored = await relevantRecords(st, ownerUserId); // R12: incl. records naming the account without (its) outer owner
      // Every request id any copy may stand for (resolved, candidates, retired entries).
      const ids = new Set<string>([...q.crids]);
      for (const r of stored) for (const c of recordIdentity(ownerUserId, r).candidates) ids.add(c);
      const claims = new Map<string, Claim>();
      const dispatches = new Set<string>();
      const priorSent = new Set<string>();
      for (const crid of ids) {
        const key = requestKey(ownerUserId, crid);
        const c = (await asPromise(st.claims.get(key))) as Claim | undefined;
        if (c) claims.set(crid, c);
        if (await asPromise(st.dispatches.get(key))) dispatches.add(crid);
        const d = (await asPromise(st.tombstones.get(decisionKey(ownerUserId, crid)))) as Decision | undefined;
        if (d?.possiblySent) priorSent.add(crid); // R11: kept across cleanup retries
      }
      return { stored, claims, dispatches, priorSent };
    });
    const records: QueueRecord[] = [];
    const corruptIds: string[] = [];
    const corrupt: Array<{ recordId: string; clientRequestId: string | null }> = [];
    const damaged = new Set<string>(); // identified requests with a damaged copy (paused, discardable by identity)
    const blockedByRecords = new Set<string>(); // candidates of incomplete/contradictory copies (never eligible)
    const unidentifiedUnits: string[][] = []; // the candidate ids of each copy whose identity cannot be established
    for (const r of stored) {
      const id = recordIdentity(ownerUserId, r);
      if (id.kind !== 'valid') {
        corruptIds.push(r.recordId);
        corrupt.push({ recordId: r.recordId, clientRequestId: id.kind === 'damaged' ? id.crid : null });
        if (id.kind === 'damaged') damaged.add(id.crid!);
        else { unidentifiedUnits.push(id.candidates); for (const c of id.candidates) blockedByRecords.add(c); }
        continue;
      }
      records.push({ recordId: r.recordId, item: { ...r.item, recordId: r.recordId, queuedAt: r.queuedAt }, inFlight: fresh(claims.get(id.crid!), now), dispatched: dispatches.has(id.crid!), paused: !isActive(r) });
    }
    // Deterministic order: queued time, then log time, then identity (entries queued in the same millisecond).
    records.sort((a, b) => (a.item.queuedAt ?? 0) - (b.item.queuedAt ?? 0) || a.item.logTimestamp.localeCompare(b.item.logTimestamp) || a.item.clientRequestId.localeCompare(b.item.clientRequestId) || a.recordId.localeCompare(b.recordId));
    // Per LOGICAL request: any quarantined, damaged or identity-blocked copy pauses the whole request (an active
    // copy of it is never sent either); otherwise conflicting payloads are never sent; otherwise one replay group.
    const byCrid = new Map<string, QueueRecord[]>();
    for (const r of records) byCrid.set(r.item.clientRequestId, [...(byCrid.get(r.item.clientRequestId) ?? []), r]);
    const groups: QueueRecord[][] = [];
    const conflicts: string[] = [];
    const pausedRequests = new Set<string>([...q.identified, ...damaged]);
    for (const [crid, rs] of byCrid) {
      if (rs.some((r) => r.paused) || q.crids.has(crid) || q.opaque || damaged.has(crid) || blockedByRecords.has(crid)) { pausedRequests.add(crid); for (const r of rs) r.paused = true; }
      else if (new Set(rs.map((r) => canonicalPayload(r.item))).size > 1) conflicts.push(crid);
      else groups.push(rs);
    }
    // Counted per LOGICAL request; a copy whose identity cannot be established counts on its own.
    const lsUnidentified = q.sources.reduce((n, x) => n + x.unidentified, 0);
    const paused = pausedRequests.size + conflicts.length + unidentifiedUnits.length + lsUnidentified;
    // R11: a logical unit "may already have been sent" if its dispatch mark exists or its decision kept the fact.
    const sent = (crid: string) => dispatches.has(crid) || priorSent.has(crid);
    // Each send is attributed ONCE: an unidentifiable copy adds to the count only for a send no counted unit carries.
    const sentCrids = new Set([...groups.map((g) => g[0].item.clientRequestId), ...pausedRequests, ...conflicts].filter(sent));
    let dispatched = sentCrids.size;
    for (const cands of unidentifiedUnits) { const own = cands.filter(sent); if (own.length && own.every((c) => !sentCrids.has(c))) { dispatched++; for (const c of own) sentCrids.add(c); } }
    return { ok: true, items: groups.map((g) => g[0].item), records, groups, conflicts, corruptIds, corrupt, quarantined: q.sources, paused, pending: groups.length, total: groups.length + paused, dispatched };
  } catch {
    return { ok: false };
  }
}

/**
 * Presentation read. R5: `null` when the queue could not be read -- callers
 * must present that as UNKNOWN, never as "no pending activity". Only activity
 * pending automatic sync (R8: never quarantined activity).
 */
export async function readOfflineHabitQueue(ownerUserId: string | null | undefined): Promise<OwnedQueuedHabitLog[] | null> {
  if (!ownerUserId) return [];
  const r = await readOwnedQueue(ownerUserId);
  return r.ok ? r.items : null;
}

/** R8: presentation read with the paused count ("sync paused" status); null = unreadable. */
export async function readOfflineQueueView(ownerUserId: string | null | undefined): Promise<{ items: OwnedQueuedHabitLog[]; paused: number } | null> {
  if (!ownerUserId) return { items: [], paused: 0 };
  const r = await readOwnedQueue(ownerUserId);
  return r.ok ? { items: r.items, paused: r.paused } : null;
}

// ------------------------------------------------------------------ writes

export type EnqueueResult =
  | { status: 'stored'; recordId: string; claim: ClaimToken | null }
  /**
   * R8: this account already settled or discarded this request: nothing stored, nothing to send. R15: what the
   * VALIDATED decision proves -- success (with its receipt), a definitive failure, or a durable discard.
   */
  | { status: 'settled'; decision: 'settled' | 'discarded'; outcome: 'success' | 'failed' | 'discarded'; receipt?: AcceptedReceipt; httpStatus?: number; serverOutcome?: 'accepted' | 'rejected' }
  /** R15: a durable marker exists that proves nothing (contradictory, incomplete, proofless): unresolved, never sent automatically. */
  | { status: 'unverified' }
  /** R8: a quarantined (retired-format) copy of this request exists: never adopted, never sent. */
  | { status: 'paused' }
  /** R9: eligibility cannot be established (localStorage unreadable, or an unidentifiable retired entry): not stored, NOT to be sent. */
  | { status: 'unavailable' }
  /**
   * R13: the transaction's commit could not be confirmed AND a reconciliation read could not establish whether the
   * request is queued. It may be queued (and would then replay under this same request id); never resubmit it as new.
   */
  | { status: 'unknown' }
  | { status: 'conflict' }
  /**
   * R17 (39260 G8): a NEW operation was refused inside the claiming transaction because THE recovery decision holds
   * an open operation for the same activity (nothing written). The caller offers that operation's recovery.
   */
  | { status: 'recovery-required'; operation: RecoveryOperation }
  | { status: 'failed' };

/**
 * R12 -- the claim's linearization point. IndexedDB and localStorage share no transaction, so the retired
 * localStorage state is inspected SYNCHRONOUSLY immediately before the claim write is issued (no await between),
 * and again by the sender immediately before the network call (transmissionCheck). Returns null when another
 * attempt holds a fresh claim, 'blocked' / 'unavailable' when the retired state forbids the claim.
 */
async function takeClaim(st: Stores, owner: string, crid: string, tab: string, now: number, claimed?: { payload: string; recordId: string; item: OwnedQueuedHabitLog }): Promise<ClaimToken | null | 'blocked' | 'unavailable'> {
  const key = requestKey(owner, crid);
  if (fresh((await asPromise(st.claims.get(key))) as Claim | undefined, now)) return null;
  const q = inspectQuarantine(owner);
  if (q.state !== 'ok') return 'unavailable';
  if (q.opaque || q.crids.has(crid)) return 'blocked';
  const attempt = randomId() + randomId();
  const claimPut = asPromise(st.claims.put({ key, ownerUserId: owner, clientRequestId: crid, tab, attempt, at: now, payload: claimed?.payload, recordId: claimed?.recordId } satisfies Claim));
  await claimPut;
  const d = (await asPromise(st.dispatches.get(key))) as Dispatch | undefined;
  await asPromise(st.dispatches.put({ key, attempts: (d?.attempts ?? 0) + 1, lastAt: now } satisfies Dispatch));
  const prior = (await asPromise(st.tombstones.get(decisionKey(owner, crid)))) as Decision | undefined;
  const priorAttempts = (d?.attempts ?? 0) + (prior?.possiblySent ? 1 : 0);
  return Object.freeze({ key, attempt, owner, crid, payload: claimed?.payload, recordId: claimed?.recordId, item: claimed ? Object.freeze({ ...claimed.item }) : undefined, priorAttempts });
}

/**
 * R12 -- the sender's final check, called SYNCHRONOUSLY immediately before the network call (no await between):
 * the retired localStorage state as visible to this context when transmission begins.
 */
export function transmissionCheck(token: ClaimToken): 'clear' | 'blocked' | 'unavailable' {
  if (!token.owner || !token.crid) return 'blocked';
  const q = inspectQuarantine(token.owner);
  if (q.state !== 'ok') return 'unavailable';
  return q.opaque || q.crids.has(token.crid) ? 'blocked' : 'clear';
}

/**
 * Stores one ACTIVE record for its owner, atomically with the decision and
 * identity checks and (claimFor) the sender's claim on the request.
 */
/**
 * R11 -- THE transmission eligibility gate, evaluated inside the read-write transaction that claims the request
 * (both direct submission and replay call it; nothing else may claim). It resolves EVERY copy of the account
 * through resolveIdentity (never only the compound index, which a damaged copy may lack), so a contradiction that
 * appears before the claim is seen by it.
 */
/**
 * R14 -- THE durable-state reconciliation of one logical request (account + request id), used by the transmission
 * gate (enqueue and claim) and by recovery after an unconfirmed commit. Evidence is read in one transaction, in
 * this order of authority:
 *   1. the durable DECISION for the exact account + request id: settled (with the server's answer) or discarded;
 *      a decision whose payload differs from the caller's is a conflict
 *   2. a quarantined / blocked retired copy (paused)
 *   3. the IndexedDB copies that name the request: valid active copies with the same payload are the request's
 *      live copies; any damaged, contradictory, incomplete or retired copy pauses it; a different payload conflicts
 *   4. otherwise absent
 * INVARIANT (all removal paths): an active copy is only ever deleted in the same transaction that writes the
 * request's durable decision. So "absent" (no copy AND no decision) proves the request was never committed --
 * active-copy absence alone never does.
 */
export type RequestState =
  /** R15: decided, with VALIDATED authority (decisionAuthority). */
  | { kind: 'success'; receipt: AcceptedReceipt; possiblySent: boolean }
  | { kind: 'failed'; status: number }
  | { kind: 'discarded'; possiblySent: boolean }
  /** R15: a marker that proves nothing: unresolved (its live copies, if any, are kept). */
  | { kind: 'unverified'; possiblySent: boolean; copies: Stored[]; /** R18: this payload is the decision's dispatch payload */ dispatchable?: boolean }
  | { kind: 'conflict' }
  | { kind: 'paused' }
  | { kind: 'live'; copies: Stored[]; /** a blocking (damaged / contradictory / retired) copy also exists */ paused: boolean }
  | { kind: 'absent' };
/**
 * R18 (39262 G11) -- requestState is NO LONGER an independent authority: it is THE recovery decision's view of one
 * proposed payload (stateForPayload). A validated receipt for a payload is a FACT about that payload; it never hides a
 * surviving copy with another body (the operation is then a conflict, whatever the receipt says).
 */
async function requestState(st: Stores, owner: string, crid: string, payload: string, q: Extract<Quarantine, { state: 'ok' }>): Promise<RequestState> {
  return stateForPayload((await decideOperations(st, owner, q, crid)).get(crid), payload);
}

// ------------------------------------------------------------------ R17 (39260): THE recovery decision
/**
 * R17 -- the ONE account-scoped recovery decision. Every consumer reads it instead of interpreting markers,
 * receipts or copies itself: the UI projection (readActivityOperations), a NEW submission (enqueueOwned
 * `newOperation`, inside the claiming transaction), the user's explicit Retry (eligibilityGate, inside the claiming
 * transaction) and automatic replay (eligibilityGate for a live copy).
 *
 * For each request id of the account, the durable DECISION MARKER (validated by decisionAuthority, incl. its
 * receipt), the surviving COPIES (resolved by resolveIdentity) and the retired localStorage state are evaluated
 * TOGETHER:
 *   confirmed / failed / discarded   a validated decision, and no surviving copy carries a different payload
 *   conflict      the evidence names more than one payload under this id (marker vs copy, copy vs copy, a decision
 *                 vs a later copy): open and unresolved; NO payload may be sent under the id (39260 G7)
 *   unresolved    a marker that proves no outcome (incomplete, proofless, malformed receipt) -- it never hides a
 *                 live copy: the one payload the evidence names is the operation's intent (39260 G9)
 *   pending       a queued copy without a decision
 * `dispatchPayload` is the ONE canonical payload that may be sent under the id: a pending copy's payload
 * (automatically), or an unresolved operation's single payload when it comes from a live copy or a correctly bound
 * marker (explicit Retry only). Anything else -- conflicting bodies, a paused / damaged / contradictory / retired
 * copy, an unbound marker's payload, no payload at all -- yields null: never sent, every copy preserved.
 */
export type RecoveryStatus = 'pending' | 'unresolved' | 'conflict' | 'confirmed' | 'failed' | 'discarded';
/** R18: a validated fact about ONE payload under the id (the server's answer it proves), separate from the overall status. */
export interface PayloadFact { payload: string | null; outcome: 'accepted' | 'rejected' | 'discarded'; receipt?: AcceptedReceipt; httpStatus?: number; possiblySent: boolean }
export interface RecoveryOperation {
  /** The request id; for evidence whose request identity cannot be attributed, `unattributed:<source>` (never sent, never decided). */
  clientRequestId: string;
  /** R18 (39262 G10): false = account evidence (an activity intent) whose request identity is contradictory or unknown. */
  attributable: boolean;
  /** R18: for unattributed evidence, every request id it may stand for (each is fenced: nothing is sent under it). */
  candidates?: string[];
  status: RecoveryStatus;
  /** R18: what the validated decision marker proves about its own payload (absent: nothing proven). */
  fact?: PayloadFact;
  dispatchPayload: string | null;
  /** The operation's own intent for display: the dispatch payload, else the single payload the evidence names (a live copy first). */
  body: Record<string, unknown> | null;
  /** Every activity intent the evidence names under this id (incl. paused copies): a NEW submission matching any is withheld. */
  intents: RecoveryIntent[];
  receipt?: AcceptedReceipt;
  at: number;
}
export const isOpenRecovery = (op: RecoveryOperation) => op.status === 'pending' || op.status === 'unresolved' || op.status === 'conflict';
const parseObject = (p: unknown): Record<string, unknown> | null => { if (typeof p !== 'string') return null; try { const v = JSON.parse(p); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };
function intentOf(v: unknown): RecoveryIntent | null {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.activityTitle !== 'string' || !o.activityTitle.trim()) return null;
  return typeof o.activityId === 'string' && o.activityId ? { activityTitle: o.activityTitle, activityId: o.activityId } : { activityTitle: o.activityTitle };
}
async function decideOperations(st: Stores, owner: string, q: Extract<Quarantine, { state: 'ok' }>, only?: string): Promise<Map<string, RecoveryOperation>> {
  // R18 (39262 G10): ONE discovery. An exact-id lookup is the account-wide decision's answer for that id (incl. the
  // unattributed evidence naming it as a candidate) -- never a separate, narrower evidence scan.
  if (only !== undefined) {
    const all = await decideOperations(st, owner, q);
    const hit = all.get(only) ?? [...all.values()].find((o) => !o.attributable && (o.candidates ?? []).includes(only));
    return new Map(hit ? [[only, hit]] : []);
  }
  const records = await relevantRecords(st, owner);
  const markers = new Map<string, Partial<Decision>>();
  if (only !== undefined) {
    const d = (await asPromise(st.tombstones.get(decisionKey(owner, only)))) as Partial<Decision> | undefined;
    if (d !== undefined && d !== null) markers.set(only, d);
  } else {
    const prefix = decisionKey(owner, '');
    for (const d of (await asPromise(st.tombstones.getAll())) as Array<Partial<Decision>>) {
      if (typeof d?.recordId === 'string' && d.recordId.startsWith(prefix)) markers.set(d.recordId.slice(prefix.length), d);
    }
  }
  // R18 (39262 G10) -- COMPLETE discovery: every id a marker, a resolved copy or a retired entry names; then every copy
  // and retired entry whose identity names none of those (contradictory / incomplete) becomes UNATTRIBUTED account
  // evidence carrying its activity intent -- it can withhold a new submission, never authorize a send or cleanup.
  const crids = new Set<string>(only !== undefined ? [only] : markers.keys());
  if (only === undefined) {
    for (const r of records) { const id = recordIdentity(owner, r); if (id.crid) crids.add(id.crid); }
    for (const c of q.identified) crids.add(c);
  }
  // R19 (39266 G12/G13): every retired entry is evidence for each id it names (its resolved id or, unattributable,
  // its own candidates) -- never collapsed per storage key, never overwritten, never dependent on array order.
  const retiredFor = (crid: string) => q.sources.flatMap((src) => (src.intents ?? []).filter((x) => x.crid === crid || (x.crid === null && x.candidates.includes(crid))));
  const out = new Map<string, RecoveryOperation>();
  for (const crid of crids) {
    const marker = markers.get(crid);
    const a = decisionAuthority(marker, owner, crid);
    const live: Stored[] = [];
    let blocked = q.opaque || q.crids.has(crid); // a quarantined / blocked retired copy
    const retired = retiredFor(crid);
    const intents: RecoveryIntent[] = retired.flatMap((x) => (x.intent ? [x.intent] : []));
    if (retired.length) blocked = true;
    const blockedRecords: Stored[] = [];
    let at = typeof marker?.at === 'number' ? marker.at : 0;
    for (const r of records) {
      const id = recordIdentity(owner, r);
      if (id.crid !== crid && !id.candidates.includes(crid)) continue;
      if (id.kind === 'valid' && id.crid === crid && isActive(r)) live.push(r);
      else { blocked = true; blockedRecords.push(r); const i = intentOf(r.item); if (i) intents.push(i); } // damaged, contradictory, incomplete or retired copy
      if (!at && typeof r.queuedAt === 'number') at = r.queuedAt;
    }
    if (a.kind === 'none' && live.length === 0 && !blocked) continue; // nothing names this id
    const livePayloads = [...new Set(live.map((r) => canonicalPayload(r.item)))];
    const markerPayload = typeof marker?.payload === 'string' ? marker.payload : null; // any payload a marker names (bound or not)
    for (const p of [...livePayloads, ...(markerPayload !== null ? [markerPayload] : [])]) { const i = intentOf(parseObject(p)); if (i && !intents.some((x) => x.activityTitle === i.activityTitle && x.activityId === i.activityId)) intents.unshift(i); }
    const single = livePayloads.length === 1 ? livePayloads[0] : null;
    const display = (p: string | null) => parseObject(p);
    // R18: the validated marker's FACT about its own payload (kept even when the overall status is a conflict).
    const fact: PayloadFact | undefined = a.kind === 'success' ? { payload: a.receipt.payload, outcome: 'accepted', receipt: a.receipt, possiblySent: true }
      : a.kind === 'failed' ? { payload: markerPayload, outcome: 'rejected', httpStatus: a.status, possiblySent: false }
      : a.kind === 'discarded' ? { payload: markerPayload, outcome: 'discarded', possiblySent: a.possiblySent } : undefined;
    const op = (status: RecoveryStatus, dispatchPayload: string | null, shown: string | null): RecoveryOperation => {
      const o: RecoveryOperation = { clientRequestId: crid, attributable: true, status, ...(fact ? { fact } : {}), dispatchPayload, body: display(dispatchPayload ?? shown), intents, ...(fact?.receipt && status === 'confirmed' ? { receipt: fact.receipt } : {}), at };
      liveCopiesOf.set(o, dispatchPayload === null ? [] : live.filter((r) => canonicalPayload(r.item) === dispatchPayload));
      evidenceOf.set(o, { blocked, marker: a.kind !== 'none', named: [...new Set([...livePayloads, ...(markerPayload !== null ? [markerPayload] : [])])] });
      return o;
    };
    if (fact) {
      // R19 (39266 G13): a validated receipt / refusal / discard is a FACT about its own bound identity and payload only.
      // It accounts for live copies carrying exactly that payload; ANY other surviving copy naming this id -- a live copy
      // with another body, a blocked (damaged / contradictory / incomplete) copy, a retired entry of any format, or
      // anything beside a null-payload discard -- keeps the operation an open CONFLICT: shown, matched, never sent.
      const unaccounted = live.some((r) => fact.payload === null || canonicalPayload(r.item) !== fact.payload) || blockedRecords.length > 0 || retired.length > 0 || q.opaque;
      if (unaccounted) { out.set(crid, op('conflict', null, single)); continue; }
      out.set(crid, op(fact.outcome === 'accepted' ? 'confirmed' : fact.outcome === 'rejected' ? 'failed' : 'discarded', null, fact.payload));
      continue;
    }
    // No validated outcome (no marker, or a marker that proves nothing): the evidence is evaluated together.
    const named = new Set(livePayloads);
    if (markerPayload !== null) named.add(markerPayload);
    if (named.size > 1) { out.set(crid, op('conflict', null, single)); continue; } // G7: never send either body
    const only1 = named.size === 1 ? [...named][0] : null;
    if (a.kind === 'none') { out.set(crid, op(live.length ? 'pending' : 'unresolved', blocked ? null : only1, only1)); continue; }
    // An unverified marker: its single payload is recoverable when a live copy carries it, or when the marker itself is
    // correctly bound (decisionAuthority gave its payload) and that payload names this request (G9: an incomplete
    // marker never hides the live copy; an unbound marker's payload alone is never sent).
    const trusted = only1 !== null && !blocked && (livePayloads.includes(only1) || (a.kind === 'unverified' && a.payload === only1 && isQueuedHabitLog(parseObject(only1)) && parseObject(only1)!.clientRequestId === crid));
    out.set(crid, op('unresolved', trusted ? only1 : null, only1));
  }
  if (only === undefined) {
    // R18 (39262 G10): evidence whose request identity names no discovered id -- preserved, shown, matched, never sent.
    const unattributed = (key: string, intent: RecoveryIntent | null, at: number, candidates: string[]) => {
      const o: RecoveryOperation = { clientRequestId: `unattributed:${key}`, attributable: false, candidates, status: 'unresolved', dispatchPayload: null, body: intent ? { ...intent } : null, intents: intent ? [intent] : [], at };
      liveCopiesOf.set(o, []);
      evidenceOf.set(o, { blocked: true, marker: false, named: [] });
      out.set(o.clientRequestId, o);
    };
    for (const r of records) {
      const id = recordIdentity(owner, r);
      // represented only when EVERY id it may stand for is a discovered operation (else it also fences the others)
      if (id.crid || (id.candidates.length > 0 && id.candidates.every((c) => crids.has(c)))) continue;
      unattributed(`record:${r.recordId}`, intentOf(r.item), typeof r.queuedAt === 'number' ? r.queuedAt : 0, id.candidates);
    }
    // R19 (39266 G12) / R20 (39268 G10): ONE item per DISTINCT retired entry. The fingerprint only indexes a bucket;
    // inside it, entries are the same evidence only when their canonical content is EQUAL, and distinct contents get
    // a rank from their sorted canonical order -- so a fingerprint collision never merges or overwrites evidence, and
    // neither the array order nor the insertion order changes any item.
    for (const src of q.sources) {
      const buckets = new Map<string, string[]>();
      const pending = (src.intents ?? []).filter((x) => !(x.crid !== null || (x.candidates.length > 0 && x.candidates.every((c) => crids.has(c))))); // represented by every id it names
      for (const x of pending) if (x.canon !== null) { const b = buckets.get(x.fp) ?? []; if (!b.includes(x.canon)) b.push(x.canon); buckets.set(x.fp, b); }
      for (const b of buckets.values()) b.sort();
      for (const x of pending) if (x.canon !== null) unattributed(`retired:${src.key}#${x.fp}.${buckets.get(x.fp)!.indexOf(x.canon)}`, x.intent, 0, x.candidates);
      // R21 (39274): an UNCOMPARABLE entry (canonical content not established) is never merged with anything: EVERY
      // occurrence is its own item. Occurrences are labelled by what the decision reads from them (intent, candidate
      // ids -- small, exactly comparable) and numbered within equal labels, so the decision is the same in every order.
      const labels = new Map<string, string[]>(), seen = new Map<string, number>();
      const labelOf = (x: RetiredEvidence) => JSON.stringify([x.intent ? [x.intent.activityTitle, x.intent.activityId ?? null] : null, [...x.candidates].sort()]);
      for (const x of pending) if (x.canon === null) { const l = labelOf(x), f = fingerprint(l), b = labels.get(f) ?? []; if (!b.includes(l)) b.push(l); labels.set(f, b); }
      for (const b of labels.values()) b.sort();
      for (const x of pending) if (x.canon === null) { const l = labelOf(x), f = fingerprint(l), k = `${f}.${labels.get(f)!.indexOf(l)}`, occ = seen.get(k) ?? 0; seen.set(k, occ + 1); unattributed(`retired:${src.key}#u${k}.${occ}`, x.intent, 0, x.candidates); }
    }
  }
  return out;
}
/** R18: the live copies that carry an operation's dispatch payload (internal; never exposed to the UI). */
const liveCopiesOf = new WeakMap<RecoveryOperation, Stored[]>();
/** R18: what the decision was made from (internal): a blocking copy, a marker, every payload the evidence names. */
const evidenceOf = new WeakMap<RecoveryOperation, { blocked: boolean; marker: boolean; named: string[] }>();
/**
 * R18 (39262 G11) -- THE mapping from the recovery decision to the state of ONE proposed payload under its id. Every
 * consumer (transmission gate, explicit Retry, enqueue recovery, Check again) reads this; nothing returns a terminal
 * outcome the decision does not hold.
 */
function stateForPayload(d: RecoveryOperation | undefined, payload: string): RequestState {
  if (!d) return { kind: 'absent' };
  const f = d.fact;
  if (d.status === 'confirmed') return f?.payload === payload && f.receipt ? { kind: 'success', receipt: f.receipt, possiblySent: true } : { kind: 'conflict' };
  if (d.status === 'failed') return f?.payload === payload ? { kind: 'failed', status: f.httpStatus ?? 400 } : { kind: 'conflict' };
  if (d.status === 'discarded') return !f || f.payload === null || f.payload === payload ? { kind: 'discarded', possiblySent: f?.possiblySent ?? false } : { kind: 'conflict' };
  if (d.status === 'conflict') return { kind: 'conflict' };
  const copies = d.dispatchPayload === payload ? liveCopiesOf.get(d) ?? [] : [];
  if (d.status === 'pending') {
    if (d.dispatchPayload === null) return { kind: 'paused' }; // a blocking (damaged / contradictory / retired) copy
    if (d.dispatchPayload !== payload) return { kind: 'conflict' }; // another body under this id
    return { kind: 'live', copies, paused: false };
  }
  // unresolved: the decision's one dispatch payload (if any) is the only recoverable body
  const ev = evidenceOf.get(d) ?? { blocked: false, marker: true, named: [] };
  if (ev.named.length > 0 && !ev.named.includes(payload)) return { kind: 'conflict' }; // the evidence names another body under this id
  if (!ev.marker && ev.blocked && d.dispatchPayload === null) return { kind: 'paused' }; // only blocking copies: paused, never sent
  return { kind: 'unverified', possiblySent: true, copies, dispatchable: d.dispatchPayload === payload };
}
/** R17: THE recovery decision for an account (null = it could not be read: unresolved, never "nothing open"). */
export async function readRecoveryDecision(owner: string): Promise<RecoveryOperation[] | null> {
  try {
    const q = inspectQuarantine(owner);
    if (q.state !== 'ok') return null;
    return [...(await tx('readonly', (st) => decideOperations(st, owner, q))).values()];
  } catch {
    return null;
  }
}
/** R17: the most recent OPEN operation of the decision that matches a new activity (the shared match rule). */
function openFor(ops: Iterable<RecoveryOperation>, next: RecoveryIntent): RecoveryOperation | undefined {
  let best: RecoveryOperation | undefined;
  // R19: deterministic (independent of storage order) -- most recent, then request id.
  for (const op of ops) if (isOpenRecovery(op) && matchesActivityIntent(op.intents, next) && (!best || op.at > best.at || (op.at === best.at && op.clientRequestId < best.clientRequestId))) best = op;
  return best;
}

type Decided = Extract<RequestState, { kind: 'success' | 'failed' | 'discarded' }>;
const settledResult = (d: Decided): Extract<EnqueueResult, { status: 'settled' }> =>
  d.kind === 'success' ? { status: 'settled', decision: 'settled', outcome: 'success', receipt: d.receipt, serverOutcome: 'accepted' }
  : d.kind === 'failed' ? { status: 'settled', decision: 'settled', outcome: 'failed', httpStatus: d.status, serverOutcome: 'rejected' }
  : { status: 'settled', decision: 'discarded', outcome: 'discarded' };

type Gate = { status: 'eligible'; copies: Stored[] } | { status: 'settled'; state: Decided } | { status: 'conflict' } | { status: 'paused' } | { status: 'unverified' };
/**
 * R11/R14/R15: the transmission eligibility gate = requestState, read inside the claiming transaction. An
 * unverified marker fences AUTOMATIC sends; only the user's explicit same-operation Retry may send it again
 * (the server is idempotent per account + request id, so the same id and payload can only converge).
 */
async function eligibilityGate(st: Stores, owner: string, crid: string, payload: string, q: Extract<Quarantine, { state: 'ok' }>, explicitRetry = false): Promise<Gate> {
  // R17/R18: THE recovery decision, evaluated in this same claiming transaction, is the only authority: only its one
  // dispatch payload may be sent under an existing id; terminal answers come only from its validated status.
  const state = await requestState(st, owner, crid, payload, q);
  if (state.kind === 'success' || state.kind === 'failed' || state.kind === 'discarded') return { status: 'settled', state };
  if (state.kind === 'conflict') return { status: 'conflict' };
  if (state.kind === 'paused' || (state.kind === 'live' && state.paused)) return { status: 'paused' };
  if (state.kind === 'absent') return { status: 'eligible', copies: [] }; // nothing names this id: a new operation
  if (state.kind === 'unverified') return explicitRetry && state.dispatchable ? { status: 'eligible', copies: state.copies } : { status: 'unverified' };
  return { status: 'eligible', copies: state.copies };
}

/**
 * Stores one ACTIVE record for its owner, atomically with the eligibility gate and (claimFor) the sender's claim.
 */
/** R13: a refusal decided INSIDE the transaction aborts it, so nothing it wrote commits. */
class EnqueueRefusal extends Error { constructor(readonly result: EnqueueResult) { super('enqueue refused'); } }

/**
 * Stores one ACTIVE record for its owner, atomically with the eligibility gate and (claimFor) the sender's claim.
 *
 * R13 -- transaction outcomes (each result is CONFIRMED unless it says otherwise):
 *   stored              committed: queued (claim = this attempt's token, or null when another attempt holds one)
 *   settled / paused / conflict / unavailable
 *                       confirmed NOT queued by this call: the transaction aborted before commit (a refusal at the
 *                       claim's linearization point aborts it, so a newly added record never survives a refusal)
 *   failed              confirmed not queued: storage could not be opened / the transaction never ran / it failed
 *                       before issuing any write, or the reconciliation read proved no copy was committed
 *   unknown             the commit could not be confirmed and the reconciliation read failed: possibly queued
 * A commit that is confirmed by the reconciliation read is reported as 'stored' (without a claim), never as a
 * rejection; it then replays under the same request id.
 */
/**
 * R17 (39260 G8) -- `newOperation`: the item is a NEW operation the user just initiated for this activity (not a
 * Retry, not a deliberately separate activity). Inside the SAME read-write transaction that would store and claim
 * it, THE recovery decision is evaluated; an open operation for the same activity refuses it ('recovery-required',
 * nothing written). This does not depend on any page having finished loading its projection: a delayed, held or
 * failed startup read cannot admit a fresh-id duplicate, and an unreadable store refuses (never "nothing open").
 */
export async function enqueueOwned(item: OwnedQueuedHabitLog, { claimFor, explicitRetry = false, newOperation }: { claimFor?: string; explicitRetry?: boolean; newOperation?: RecoveryIntent } = {}): Promise<EnqueueResult> {
  if (!item.ownerUserId || !item.clientRequestId) return { status: 'failed' };
  const owner = item.ownerUserId;
  const mine = canonicalPayload(item);
  let started = false;
  let wrote = false; // a write request was issued in the transaction (only then can a commit be uncertain)
  let addedRecordId: string | null = null;
  try {
    const now = Date.now();
    // R9: the retired sources are inspected BEFORE the transaction. A discard writes its decision and only then
    // removes a source, so either this inspection still sees the source (paused) or the decision is already
    // committed and the transaction below sees it (settled): no interleaving admits a discarded request.
    const q = inspectQuarantine(owner);
    if (q.state !== 'ok' || q.opaque) return { status: 'unavailable' };
    return await tx('readwrite', async (st) => {
      started = true;
      if (newOperation) {
        const open = openFor((await decideOperations(st, owner, q)).values(), newOperation);
        if (open && open.clientRequestId !== item.clientRequestId) return { status: 'recovery-required', operation: open } as const; // nothing written
      }
      const g = await eligibilityGate(st, owner, item.clientRequestId, mine, q, explicitRetry);
      if (g.status === 'settled') return settledResult(g.state); // nothing written
      // R17: the user's explicit Retry of an EXISTING operation that may not be sent (conflicting, paused or unprovable
      // evidence) leaves it unresolved -- never reported as "not stored", which would close an operation that may exist.
      if (g.status !== 'eligible' && explicitRetry) return { status: 'unverified' } as const; // nothing written
      if (g.status !== 'eligible') return { status: g.status } as const; // nothing written
      let recordId: string;
      if (g.copies.length > 0) {
        recordId = g.copies[0].recordId;
      } else {
        recordId = randomId();
        addedRecordId = recordId;
        wrote = true;
        const rec: Stored = { recordId, ownerUserId: owner, clientRequestId: item.clientRequestId, item: { ...item, recordId }, queuedAt: now, fmt: ACTIVE_RECORD_FORMAT };
        await asPromise(st.records.add(rec));
      }
      const stored = g.copies.length > 0 ? g.copies[0].item : { ...item, recordId };
      if (claimFor) wrote = true;
      const claim = claimFor ? await takeClaim(st, owner, item.clientRequestId, claimFor, now, { payload: mine, recordId, item: stored }) : null;
      // R13: abort -> the record added above does NOT commit; the result is exactly what storage holds.
      if (claim === 'blocked') throw new EnqueueRefusal({ status: 'paused' });
      if (claim === 'unavailable') throw new EnqueueRefusal({ status: 'unavailable' });
      return { status: 'stored', recordId, claim } as const;
    });
  } catch (e) {
    if (e instanceof EnqueueRefusal) return e.result;
    if (!started || !wrote) return { status: 'failed' }; // never ran, or failed before issuing any write: nothing can have committed
    // The commit could not be confirmed: reconcile from durable storage (R14: requestState -- the decision first,
    // then the live copies), never from the error and never from active-copy absence alone.
    try {
      const q2 = inspectQuarantine(owner);
      if (q2.state !== 'ok') return { status: 'unknown' };
      const state = await tx('readonly', (st) => requestState(st, owner, item.clientRequestId, mine, q2));
      if (state.kind === 'success' || state.kind === 'failed' || state.kind === 'discarded') return settledResult(state); // settled/discarded meanwhile (validated)
      if (state.kind === 'live') { const c = state.copies.find((x) => x.recordId === addedRecordId) ?? state.copies[0]; return { status: 'stored', recordId: c.recordId, claim: null }; }
      if (state.kind === 'absent') return { status: 'failed' }; // no copy AND no decision: never committed (removal invariant)
      if (state.kind === 'unverified') return { status: 'unverified' };
      return { status: 'unknown' }; // conflicting or paused evidence: unresolved
    } catch {
      return { status: 'unknown' };
    }
  }
}

export type ClaimResult = { status: 'claimed'; claim: ClaimToken } | { status: 'gone' } | { status: 'in-flight' } | { status: 'paused' } | { status: 'changed' } | { status: 'failed' };

/**
 * Atomically: an ACTIVE record of this request still exists, the request has no
 * decision, and no attempt holds a fresh claim on it -> this attempt claims it
 * (token) and the dispatch is recorded (before the send). Only 'claimed' permits sending.
 */
/**
 * R12/R13: `expected` binds the claim to what the caller inspected (account + request id + canonical payload). If the record at
 * `recordId` was replaced or modified since, the stale operation is refused ('changed') -- never claimed for a
 * different record or identity.
 */
export async function claimForDispatch(recordId: string, tab: string, expected?: { ownerUserId?: string; clientRequestId: string; payload: string }): Promise<ClaimResult> {
  try {
    const now = Date.now();
    return await tx('readwrite', async (st) => {
      const rec = (await asPromise(st.records.get(recordId))) as Stored | undefined;
      if (!rec) return { status: 'gone' } as const;
      const id = recordIdentity(rec.ownerUserId, rec);
      if (id.kind !== 'valid' || !isActive(rec)) return { status: 'paused' } as const; // R8/R11: never sent
      const payload = canonicalPayload(rec.item);
      // R13: the inspected ACCOUNT is part of the binding: a record replaced by another account's record (even with the
      // same record id, request id and payload) never inherits the inspection's eligibility.
      if (expected && ((expected.ownerUserId !== undefined && rec.ownerUserId !== expected.ownerUserId) || id.crid !== expected.clientRequestId || payload !== expected.payload)) return { status: 'changed' } as const;
      const q = inspectQuarantine(rec.ownerUserId);
      if (q.state !== 'ok') return { status: 'failed' } as const; // the request's quarantine state is unknown: never send
      // R11: the SAME gate as direct submission, at the final transmission boundary.
      const g = await eligibilityGate(st, rec.ownerUserId, id.crid!, payload, q);
      if (g.status === 'settled') return { status: 'gone' } as const;
      if (g.status !== 'eligible') return { status: 'paused' } as const; // R15: incl. an unverified marker (never sent automatically)
      const claim = await takeClaim(st, rec.ownerUserId, id.crid!, tab, now, { payload, recordId, item: rec.item });
      if (claim === 'unavailable') return { status: 'failed' } as const;
      if (claim === 'blocked') return { status: 'paused' } as const;
      return claim ? ({ status: 'claimed', claim } as const) : ({ status: 'in-flight' } as const);
    });
  } catch {
    return { status: 'failed' };
  }
}

/** Releases THIS attempt's claim (the send was unresolved; the records stay queued). Another attempt's claim is never touched. */
export async function releaseClaim(token: ClaimToken): Promise<'released' | 'superseded' | 'failed'> {
  try {
    return await tx('readwrite', async (st) => {
      const c = (await asPromise(st.claims.get(token.key))) as Claim | undefined;
      if (!c || c.attempt !== token.attempt) return 'superseded' as const;
      await asPromise(st.claims.delete(token.key));
      return 'released' as const;
    });
  } catch {
    return 'failed'; // the claim expires on its own
  }
}

export interface RemovalResult { removed: number; alreadyGone: number; failed: number; superseded?: boolean; /** R18: THE recovery decision's status for the settled id, read in the same transaction after the write. */ decision?: RecoveryStatus; /** Records of another account, left untouched. */ foreign?: number; /** R8: quarantined records, never settled by a send. */ paused?: number }

/** The account a settlement acts for (explicit, or the claim token's). */
const ownerOfToken = (token?: ClaimToken) => (token ? token.key.split('\u0000')[0] : undefined);

/**
 * Settlement after a DEFINITIVE server answer about the logical request of
 * these records: removes every active equivalent copy and records the
 * account's decision, atomically. The claim is cleared only if it is still
 * `token`'s attempt; the dispatch mark once no record of the request remains.
 */
/**
 * Settlement after a DEFINITIVE server answer. R12: bound to the CLAIM -- the answer concerns exactly the claimed
 * account, request id and payload, so only copies that STILL resolve (valid) to that identity and payload are
 * removed; a replaced, modified or newly contradictory copy is preserved. The decision is written for the claimed
 * identity. Without a token (tests, legacy callers) each given record is re-resolved first.
 */
export async function settleRecords(recordIds: Iterable<string>, token?: ClaimToken, opts: { owner?: string; serverOutcome?: 'accepted' | 'rejected'; receipt?: SettlementReceipt } = {}): Promise<RemovalResult> {
  const ids = [...recordIds];
  const owner = opts.owner ?? token?.owner ?? ownerOfToken(token);
  try {
    const now = Date.now();
    return await tx('readwrite', async (st) => {
      const out: RemovalResult = { removed: 0, alreadyGone: 0, failed: 0, foreign: 0, paused: 0 };
      const targets = new Map<string, { o: string; crid: string; payload: string }>(); // the identities the answer concerns
      if (token?.crid && token.payload !== undefined && token.owner) {
        if (owner !== undefined && token.owner !== owner) { out.foreign!++; return out; }
        targets.set(requestKey(token.owner, token.crid), { o: token.owner, crid: token.crid, payload: token.payload });
      }
      for (const id of ids) {
        const rec = (await asPromise(st.records.get(id))) as Stored | undefined;
        if (!rec) { out.alreadyGone++; continue; }
        if (owner !== undefined && rec.ownerUserId !== owner) { out.foreign!++; continue; } // never another account's record
        const rid = recordIdentity(rec.ownerUserId, rec);
        if (!isActive(rec) || rid.kind !== 'valid') { out.paused!++; continue; } // changed / contradictory / never sent: preserved
        const p = canonicalPayload(rec.item);
        if (token?.crid !== undefined && (rid.crid !== token.crid || p !== token.payload)) { out.paused!++; continue; } // not what was claimed
        const k = requestKey(rec.ownerUserId, rid.crid!);
        if (!targets.has(k)) targets.set(k, { o: rec.ownerUserId, crid: rid.crid!, payload: p });
      }
      for (const { o, crid, payload } of targets.values()) {
        // R15: the receipt applies only to the exact identity it was validated for; the matching copies are removed
        // in the SAME transaction that persists it (only copies carrying this account, request id and payload).
        const receipt = opts.receipt && validReceipt(opts.receipt, o, crid, payload) ? opts.receipt : undefined;
        // R16: a receipt that does not validate for THIS identity grants no settlement and no deletion authority.
        if (opts.receipt && !receipt) { out.paused!++; continue; }
        const serverOutcome = receipt ? (receipt.kind === 'accepted' ? 'accepted' : 'rejected') : opts.serverOutcome;
        const removedIds = new Set<string>();
        for (const copy of await activeCopies(st, o, crid, payload)) { await asPromise(st.records.delete(copy.recordId)); removedIds.add(copy.recordId); out.removed++; }
        // R19: the record THIS claim was taken on is part of what the answer concerns even when its stored value does not
        // pass full validation (e.g. the invalid timestamp a definitive refusal names) -- removed only while it still
        // carries exactly the claimed account, request id and payload (a copy changed since the claim is preserved).
        if (token?.recordId && token.crid === crid && token.payload === payload && !removedIds.has(token.recordId)) {
          const claimed = (await asPromise(st.records.get(token.recordId))) as Stored | undefined;
          const cid = claimed ? recordIdentity(o, claimed) : null; // same identity only: valid or merely damaged, never contradictory
          if (claimed && cid && (cid.kind === 'valid' || cid.kind === 'damaged') && cid.crid === crid && claimed.ownerUserId === o && (claimed.item as { ownerUserId?: unknown } | undefined)?.ownerUserId === o && isActive(claimed) && canonicalPayload(claimed.item) === payload) { await asPromise(st.records.delete(claimed.recordId)); out.removed++; }
        }
        await writeDecision(st, o, crid, payload, 'settled', now, true, serverOutcome, receipt);
      }
      if (token) {
        const c = (await asPromise(st.claims.get(token.key))) as Claim | undefined;
        if (c && c.attempt === token.attempt) await asPromise(st.claims.delete(token.key));
        else if (c) out.superseded = true;
      }
      for (const { o, crid } of targets.values()) {
        const stillNamed = (await relevantRecords(st, o)).some((r) => recordIdentity(o, r).candidates.includes(crid));
        if (!stillNamed) await asPromise(st.dispatches.delete(requestKey(o, crid)));
        // R18 (39262 G11): the outcome a sender reports is the decision's, never the answer alone (a surviving copy
        // with another body keeps the operation a conflict).
        const q = inspectQuarantine(o);
        if (q.state === 'ok') out.decision = (await decideOperations(st, o, q, crid)).get(crid)?.status;
      }
      return out;
    }).then((out) => { notifyOperationsChanged(owner); return out; });
  } catch {
    return { removed: 0, alreadyGone: 0, failed: ids.length, foreign: 0, paused: 0 };
  }
}

// ------------------------------------------------------------------ R15: operation evidence (one authority)

/** R15: a second tab's settlement or discard is announced so other tabs re-read the account's operations. */
const OPS_CHANNEL = 'aura-activity-operations';
/** A channel only where it belongs to this page's own event model (a non-browser runtime's channel is skipped). */
function openOpsChannel(): BroadcastChannel | null {
  const C = (globalThis as { BroadcastChannel?: typeof BroadcastChannel }).BroadcastChannel;
  if (typeof C !== 'function') return null;
  // A server runtime's own channel (e.g. Node under a DOM shim in tests) delivers its own event objects, which a shimmed
  // page cannot dispatch: only a browser's channel is used.
  const proc = (globalThis as { process?: { versions?: { node?: string } } }).process;
  if (proc?.versions?.node) return null;
  return new C(OPS_CHANNEL);
}
export function notifyOperationsChanged(owner: string | undefined) {
  if (!owner) return;
  try { const c = openOpsChannel(); if (c) { c.postMessage({ owner }); c.close(); } } catch { /* best effort */ }
}
export function onOperationsChanged(owner: string, cb: () => void): () => void {
  try {
    const c = openOpsChannel();
    if (!c) return () => {};
    c.onmessage = (e: MessageEvent) => { if ((e.data as { owner?: unknown } | null)?.owner === owner) cb(); };
    return () => c.close();
  } catch { return () => {}; }
}

/**
 * R15: upgrades an operation from POSITIVE authoritative evidence (a server row the shared decoder bound to this
 * exact operation, e.g. from the authenticated GET): persists the accepted receipt and removes ONLY the matching
 * copies, in one transaction. A valid discard / failure / other decision is never overridden.
 */
export async function recordVerifiedReceipt(receipt: AcceptedReceipt): Promise<boolean> {
  // R16: the receipt is validated (row binder against its own payload) BEFORE anything is removed.
  if (validReceipt(receipt, receipt.owner, receipt.crid, receipt.payload)?.kind !== 'accepted') return false;
  try {
    const ok = await tx('readwrite', async (st) => {
      const a = decisionAuthority(await asPromise(st.tombstones.get(decisionKey(receipt.owner, receipt.crid))), receipt.owner, receipt.crid, receipt.payload);
      if (a.kind === 'success') return true;
      if (a.kind !== 'none' && a.kind !== 'unverified') return false;
      for (const copy of await activeCopies(st, receipt.owner, receipt.crid, receipt.payload)) await asPromise(st.records.delete(copy.recordId));
      const d = await writeDecision(st, receipt.owner, receipt.crid, receipt.payload, 'settled', Date.now(), true, 'accepted', receipt);
      const stillNamed = (await relevantRecords(st, receipt.owner)).some((r) => recordIdentity(receipt.owner, r).candidates.includes(receipt.crid));
      if (!stillNamed) await asPromise(st.dispatches.delete(requestKey(receipt.owner, receipt.crid)));
      return decisionAuthority(d, receipt.owner, receipt.crid, receipt.payload).kind === 'success';
    });
    if (ok) notifyOperationsChanged(receipt.owner);
    return ok;
  } catch {
    return false;
  }
}

/** R15: the durable state of one exact operation (null = it could not be read: unresolved, never "absent"). */
export async function readOperationState(owner: string, crid: string, payload: string): Promise<RequestState | null> {
  try {
    const q = inspectQuarantine(owner);
    if (q.state !== 'ok') return null;
    return await tx('readonly', (st) => requestState(st, owner, crid, payload, q));
  } catch {
    return null;
  }
}

/**
 * R15: the account's operations as durable storage states them, keyed by request id -- the ONLY source the UI
 * projection reattaches to after refresh, remount or restart:
 *   pending     a copy is queued (or paused) and no decision exists
 *   confirmed   a validated accepted receipt
 *   failed      a validated definitive refusal
 *   discarded   a correctly bound durable discard
 *   unresolved  a marker that proves nothing, or conflicting evidence
 */
export type StoredOperationStatus = 'pending' | 'unresolved' | 'confirmed' | 'failed' | 'discarded';
/**
 * R17: the UI projection of THE recovery decision (no separate interpretation): `conflict` is presented as
 * unresolved with `retryable: false`; `body` is the operation's own intent (never a contradicting marker's body when
 * a live copy exists); `intents` lists every activity the evidence names under the id.
 */
export interface StoredOperation { clientRequestId: string; status: StoredOperationStatus; body: Record<string, unknown> | null; receipt?: AcceptedReceipt; at: number; retryable: boolean; conflict: boolean; intents: RecoveryIntent[] }
export const storedOperationOf = (op: RecoveryOperation): StoredOperation => ({
  clientRequestId: op.clientRequestId,
  status: op.status === 'conflict' ? 'unresolved' : op.status,
  body: op.body,
  ...(op.receipt ? { receipt: op.receipt } : {}),
  at: op.at,
  retryable: op.dispatchPayload !== null && (op.status === 'pending' || op.status === 'unresolved'),
  conflict: op.status === 'conflict',
  intents: op.intents,
});
export async function readActivityOperations(owner: string): Promise<StoredOperation[] | null> {
  const ops = await readRecoveryDecision(owner);
  return ops === null ? null : ops.map(storedOperationOf);
}

export interface DiscardResult {
  /** Removed from this device (includes `removedPossiblySent`). */
  removed: number;
  /** Of `removed`: the request had already been handed to the network -- it may have been sent and saved. */
  removedPossiblySent: number;
  /** Another context was sending the request at that moment: kept for its account. */
  keptInFlight: number;
  alreadyGone: number;
  /** Could not be removed (storage failure, or a quarantined entry changed since it was shown): still stored for their account. */
  failed: number;
  /** Records of another account, left untouched. */
  foreign?: number;
}

/**
 * A CONFIRMED discard of exactly these records (sign-out). Atomic. Removes each
 * record and every active equivalent copy of its request, and records the
 * account's 'discarded' decision for the request; a request another context is
 * sending right now is kept; one already dispatched is removed but reported as
 * possibly sent.
 */
export async function discardRecords(recordIds: Iterable<string>, { tab, owner }: { tab: string; owner?: string }): Promise<DiscardResult> {
  const ids = [...recordIds];
  try {
    const now = Date.now();
    return await tx('readwrite', async (st) => {
      const out: DiscardResult = { removed: 0, removedPossiblySent: 0, keptInFlight: 0, alreadyGone: 0, failed: 0, foreign: 0 };
      const touched = new Set<string>();
      const removed = new Set<string>();
      for (const id of ids) {
        if (removed.has(id)) continue;
        const rec = (await asPromise(st.records.get(id))) as Stored | undefined;
        if (!rec) { out.alreadyGone++; continue; }
        if (owner !== undefined && rec.ownerUserId !== owner) { out.foreign!++; continue; } // never another account's record
        const key = requestKey(rec.ownerUserId, rec.clientRequestId);
        const c = (await asPromise(st.claims.get(key))) as Claim | undefined;
        if (isActive(rec) && fresh(c, now) && c!.tab !== tab) { out.keptInFlight++; continue; }
        const dispatched = Boolean(await asPromise(st.dispatches.get(key)));
        const valid = isQueuedHabitLog(rec.item) && rec.item.clientRequestId === rec.clientRequestId;
        const copies = valid && isActive(rec) ? await activeCopies(st, rec.ownerUserId, rec.clientRequestId, canonicalPayload(rec.item)) : [];
        for (const r of [rec, ...copies.filter((x) => x.recordId !== rec.recordId)]) {
          await asPromise(st.records.delete(r.recordId));
          removed.add(r.recordId);
          out.removed++;
          if (dispatched) out.removedPossiblySent++;
        }
        if (valid) await writeDecision(st, rec.ownerUserId, rec.clientRequestId, canonicalPayload(rec.item), 'discarded', now);
        touched.add(key);
      }
      for (const key of touched) {
        const [o, crid] = key.split('\u0000');
        const left = (await asPromise(st.records.index('ownerCrid').getAll(IDBKeyRange.only([o, crid])))) as Stored[];
        if (left.length === 0) { await asPromise(st.dispatches.delete(key)); await asPromise(st.claims.delete(key)); }
      }
      return out;
    });
  } catch {
    return { removed: 0, removedPossiblySent: 0, keptInFlight: 0, alreadyGone: 0, failed: ids.length, foreign: 0 };
  }
}

/**
 * R9-R11: what one logical discard did, per LOGICAL activity (account + clientRequestId). Each activity of the
 * confirmed snapshot is in exactly ONE outcome; "possibly sent" is attributed within its outcome and is kept
 * with the decision, so it survives cleanup retries.
 */
export interface LogicalDiscardResult {
  /** Discarded (decision recorded) AND no copy of it remains on this device. */
  removed: number;
  /** Of `removed`: it had been handed to the network -- it may have been sent and saved. */
  removedPossiblySent: number;
  /** Discarded (decision recorded, never sent again) but a copy of it could not (yet) be deleted from this device. */
  cleanupPending: number;
  /** Of `cleanupPending`: it had been handed to the network. */
  cleanupPendingPossiblySent: number;
  /** R13: discarded (decision recorded, never sent again) but whether a copy remains could not be verified. */
  discardedUnverified: number;
  /** Of `discardedUnverified`: it had been handed to the network. */
  discardedUnverifiedPossiblySent: number;
  /** R14: diagnostic only -- cleanup operations that errored or could not be read back (the final verification decides the outcome). */
  cleanupErrors: number;
  /** Another context was sending it at that moment: nothing decided, nothing deleted. */
  keptInFlight: number;
  /** NOT discarded: the transaction did not record a decision (verified afterwards); kept exactly as before. */
  failed: number;
  /** R11: the transaction's outcome could not be established (no verification possible): kept or discarded, unknown. */
  uncertain: number;
  /** NOT discarded: its identity could not be established safely; preserved in quarantine, never sent. */
  unidentified: number;
  /** Already settled (sent and confirmed) or gone before the discard. */
  alreadyGone: number;
}

export interface DiscardSnapshot {
  records: Array<{ recordId: string; item: { clientRequestId: string } }>;
  corruptIds: string[];
  corrupt?: Array<{ recordId: string; clientRequestId: string | null }>;
  quarantined: QuarantinedSource[];
}

/**
 * R12: what physically remains for these requests: any IndexedDB record of (or naming) the account whose identity or
 * candidates include one of them, and any retired localStorage entry that blocks one of them. null = cannot be read
 * (removal is then never reported).
 */
/**
 * R14 -- THE physical-state verification (cleanup reporting), per request:
 *   remaining  a copy that names it is observed (IndexedDB or retired storage)
 *   unknown    it could be held by storage that names no request id (an unparseable v2 array, an id-less entry or
 *              record) -- absence is never inferred from unreadable data
 *   absent     verified absent at this boundary (IndexedDB read, then retired storage inspected synchronously with
 *              the result); this is an observation, not a guarantee against later writes
 * Returns null when the verification itself cannot be completed (every request: unknown).
 */
async function remainingCopies(owner: string, crids: Set<string>): Promise<{ crids: Set<string>; unknown: Set<string>; unidentifiedRecordIds: string[]; unidentifiedKeys: string[] } | null> {
  if (crids.size === 0) return { crids: new Set(), unknown: new Set(), unidentifiedRecordIds: [], unidentifiedKeys: [] };
  try {
    const rows = await tx('readonly', (st) => relevantRecords(st, owner));
    // R13: retired storage is inspected AFTER the IndexedDB read completed, synchronously with computing the result.
    const q = inspectQuarantine(owner);
    if (q.state !== 'ok') return null;
    const left = new Set<string>(), unidentifiedRecordIds: string[] = [], unidentifiedKeys: string[] = [];
    let unattributable = q.opaque || q.sources.some((x) => (x.unattributable ?? 0) > 0);
    for (const r of rows) {
      const id = recordIdentity(owner, r);
      if ((id.kind === 'incomplete' || id.kind === 'contradictory') && id.candidates.length === 0) unattributable = true;
      const names = id.candidates.filter((c) => crids.has(c));
      if (names.length === 0) continue;
      for (const c of names) left.add(c);
      if (id.kind === 'incomplete' || id.kind === 'contradictory') unidentifiedRecordIds.push(r.recordId);
    }
    for (const src of q.sources) {
      const names = src.blocked.filter((c) => crids.has(c));
      if (names.length === 0) continue;
      for (const c of names) left.add(c);
      if (src.unidentified > 0) unidentifiedKeys.push(src.key);
    }
    const unknown = new Set<string>(unattributable ? [...crids].filter((c) => !left.has(c)) : []);
    return { crids: left, unknown, unidentifiedRecordIds, unidentifiedKeys };
  } catch {
    return null;
  }
}

/**
 * R9-R11 -- the account's CONFIRMED discard of exactly the logical activities it was shown (sign-out).
 *
 *   * The discard set is the snapshot's resolved identities ONLY. Inside the transaction every copy of the account
 *     is re-resolved (resolveIdentity); a copy is deleted only if it STILL resolves (valid or damaged) to a
 *     confirmed identity. A replacement or a newly appearing identity is never decided or deleted implicitly.
 *   * A logical activity with a fresh claim from another context (whatever the state of its copies) is kept,
 *     undecided, and nothing of it is deleted.
 *   * ONE transaction records every decision (with its prior-send fact) and deletes the copies; retired
 *     localStorage entries are removed only after it COMMITTED. If the commit cannot be confirmed, a separate read
 *     verifies which decisions exist: those are cleanup-pending (no cleanup is attempted), the others failed; if
 *     even that read fails the outcome is uncertain. Nothing is ever reported as rolled back without that read.
 */
export async function discardOwned(owner: string, snap: DiscardSnapshot, { tab }: { tab: string }): Promise<LogicalDiscardResult> {
  const out: LogicalDiscardResult = { removed: 0, removedPossiblySent: 0, cleanupPending: 0, cleanupPendingPossiblySent: 0, discardedUnverified: 0, discardedUnverifiedPossiblySent: 0, cleanupErrors: 0, keptInFlight: 0, failed: 0, uncertain: 0, unidentified: 0, alreadyGone: 0 };
  const own = (key: string) => QUARANTINED_PREFIXES.some((p) => key === `${p}${owner}` || key.startsWith(`${p}${owner}:`));
  const sources = snap.quarantined.filter((x) => own(x.key));
  const sourceCrids = new Set(sources.flatMap((x) => x.crids));
  const corrupt = snap.corrupt ?? snap.corruptIds.map((recordId) => ({ recordId, clientRequestId: null }));
  // The confirmed logical identities.
  const confirmed = new Set<string>([...snap.records.map((r) => r.item.clientRequestId), ...sourceCrids, ...corrupt.map((c) => c.clientRequestId).filter((c): c is string => c !== null)]);
  out.unidentified = sources.reduce((n, x) => n + x.unidentified, 0) + corrupt.filter((c) => c.clientRequestId === null).length;
  type Outcome = { decided: Map<string, boolean>; kept: Set<string> };
  let committed: Outcome | null = null;
  try {
    const now = Date.now();
    committed = await tx('readwrite', async (st) => {
      const decided = new Map<string, boolean>(); // crid -> possibly sent
      const kept = new Set<string>();
      const owned = await relevantRecords(st, owner); // R12: incl. records naming the account without (its) outer owner
      const resolved = owned.map((r) => ({ r, id: recordIdentity(owner, r) }));
      for (const crid of confirmed) {
        const key = requestKey(owner, crid);
        const c = (await asPromise(st.claims.get(key))) as Claim | undefined;
        if (fresh(c, now) && c!.tab !== tab) { kept.add(crid); out.keptInFlight++; continue; } // being sent elsewhere: whole activity kept
        const prior = (await asPromise(st.tombstones.get(decisionKey(owner, crid)))) as Decision | undefined;
        const mine = resolved.filter(({ id }) => (id.kind === 'valid' || id.kind === 'damaged') && id.crid === crid).map(({ r }) => r);
        if (prior?.decision === 'settled' && mine.length === 0 && !sourceCrids.has(crid)) { out.alreadyGone++; continue; }
        const sent = Boolean(await asPromise(st.dispatches.get(key))) || Boolean(prior?.possiblySent);
        // R20/R21 (39274): an EXACT discard payload only when EVERY evidence occurrence of this request establishes the
        // same complete payload. Any incomplete, damaged, uncomparable or unreadable occurrence makes it unknown (null);
        // the request-level discard itself is still recorded. Order-independent (a set plus an "incomplete" flag).
        const payloads = new Set<string>();
        let incomplete = false;
        for (const r of mine) { const pl = isQueuedHabitLog(r.item) ? boundedPayload(r.item) : null; if (pl === null) incomplete = true; else payloads.add(pl); }
        for (const src of sources) {
          if (!src.intents) { if (src.crids.includes(crid)) incomplete = true; continue; }
          for (const x of src.intents) if (x.crid === crid) { if (x.payload === null) incomplete = true; else payloads.add(x.payload); }
        }
        if (corrupt.some((c) => c.clientRequestId === crid)) incomplete = true;
        // R22 (39278): evidence that may be this request but cannot be safely associated also makes the payload
        // unknown -- a retired entry or IndexedDB copy naming this id only as a CANDIDATE (contradictory identity),
        // an unreadable account-scoped source (its contents cannot be inspected), an entry or record naming no id at
        // all, or an unreadable record. Only the marker's payload is affected: what cleanup may delete is unchanged.
        if (sources.some((src) => !src.intents || src.intents.some((x) => x.crid === null && (x.candidates.length === 0 || x.candidates.includes(crid))))) incomplete = true;
        if (resolved.some(({ r, id }) => !mine.includes(r) && (id.candidates.includes(crid) || id.candidates.length === 0))) incomplete = true;
        if (corrupt.some((c) => c.clientRequestId === null)) incomplete = true;
        for (const r of mine) await asPromise(st.records.delete(r.recordId));
        await writeDecision(st, owner, crid, !incomplete && payloads.size === 1 ? [...payloads][0] : null, 'discarded', now, sent);
        // The dispatch mark stays while ANY copy still names this request (e.g. a preserved contradictory copy).
        const stillNamed = resolved.some(({ r, id }) => !mine.includes(r) && id.candidates.includes(crid));
        if (!stillNamed) { await asPromise(st.dispatches.delete(key)); await asPromise(st.claims.delete(key)); }
        decided.set(crid, sent);
      }
      return { decided, kept };
    });
  } catch {
    committed = null;
  }
  if (!committed) {
    // The commit could not be confirmed. Verify, in a separate read, which decisions exist; never assume a rollback.
    out.keptInFlight = 0; out.alreadyGone = 0;
    let found: Map<string, boolean>;
    try {
      found = await tx('readonly', async (st) => {
        const m = new Map<string, boolean>();
        for (const crid of confirmed) { const a = decisionAuthority(await asPromise(st.tombstones.get(decisionKey(owner, crid))), owner, crid); if (a.kind === 'discarded') m.set(crid, a.possiblySent); }
        return m;
      });
    } catch {
      out.uncertain = confirmed.size;
      return out;
    }
    for (const crid of confirmed) if (!found.has(crid)) out.failed++;
    // Decided ones: no cleanup is attempted after an unconfirmed commit; report by what PHYSICALLY remains.
    classifyPhysical(out, found, await remainingCopies(owner, new Set(found.keys())));
    return out;
  }
  // Committed: now, and only now, remove the retired entries whose every entry is identified and decided. R14: a
  // cleanup error is DIAGNOSTIC only -- the final verification below decides what is reported (a source that was
  // skipped or survived is observed there; one whose read-back merely threw is verified there).
  const s = storageOrNull();
  for (const src of sources) {
    if (src.unidentified > 0 || !src.crids.every((c) => committed!.decided.has(c))) continue; // kept: observed by the final scan
    try {
      if (s && s.getItem(src.key) === src.raw) s.removeItem(src.key);
      if (s && s.getItem(src.key) !== null) out.cleanupErrors++;
    } catch { out.cleanupErrors++; }
  }
  // R12: report removal only after verifying what PHYSICALLY remains (IndexedDB and retired storage) for each decided
  // request; copies that appeared or changed meanwhile keep it cleanup-pending, and a newly unidentifiable copy that
  // names it is reported as preserved.
  const remaining = await remainingCopies(owner, new Set(committed.decided.keys()));
  const snapshotCorrupt = new Set(corrupt.map((c) => c.recordId));
  const snapshotKeys = new Set(sources.map((x) => x.key));
  if (remaining) out.unidentified += remaining.unidentifiedRecordIds.filter((id) => !snapshotCorrupt.has(id)).length + remaining.unidentifiedKeys.filter((k) => !snapshotKeys.has(k)).length;
  classifyPhysical(out, committed.decided, remaining);
  return out;
}

/**
 * R14 -- the ONE physical-outcome classification for discarded requests (committed and reconciled paths alike):
 * the FINAL verification is authoritative; earlier cleanup errors never override it.
 *   remaining          -> cleanupPending       (a copy is known to remain)
 *   unknown / no read  -> discardedUnverified  (decision durable; whether a copy remains could not be established)
 *   verified absent    -> removed              (observed absent at the reporting boundary)
 */
function classifyPhysical(out: LogicalDiscardResult, decided: Map<string, boolean>, remaining: Awaited<ReturnType<typeof remainingCopies>>) {
  for (const [crid, sent] of decided) {
    if (remaining?.crids.has(crid)) { out.cleanupPending++; if (sent) out.cleanupPendingPossiblySent++; }
    else if (remaining === null || remaining.unknown.has(crid)) { out.discardedUnverified++; if (sent) out.discardedUnverifiedPossiblySent++; }
    else { out.removed++; if (sent) out.removedPossiblySent++; }
  }
}

/** R9: the durable discard of the account's quarantined localStorage entries alone (decision first, then cleanup). */
export async function discardQuarantined(owner: string, sources: QuarantinedSource[]): Promise<LogicalDiscardResult> {
  return discardOwned(owner, { records: [], corruptIds: [], quarantined: sources }, { tab: 'discard-quarantined' });
}

// ------------------------------------------------------------------ legacy quarantine (read-only)

export type LegacySnapshot = { ok: true; count: number } | { ok: false };

/**
 * Pre-REL-04 entries (`offline_habit_queue`, a shared array written by OLD
 * bundles -- the one format ever released) have NO owner. They are
 * QUARANTINED: never replayed, never assigned to any account, never shown. R4:
 * this build never rewrites or removes that array. Old bundles update it with
 * an unsynchronised read-modify-write, and they may still be open in another
 * tab or context; any destructive cleanup here could lose or resurrect their
 * entries. Cleanup is deferred until older writers can no longer be active (an
 * activation-dependent decision); until then the entries are kept and only counted.
 */
export function readLegacySnapshot(): LegacySnapshot {
  const s = storageOrNull();
  if (!s) return { ok: false };
  try {
    const raw = s.getItem(LEGACY_QUEUE_KEY);
    if (raw === null) return { ok: true, count: 0 };
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? { ok: true, count: parsed.length } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Number of quarantined legacy entries; null if unreadable. */
export function legacyQueueCount(): number | null {
  const r = readLegacySnapshot();
  return r.ok ? r.count : null;
}

/** Test-only: the queue database (same schema/connection the module uses). */
export function __openQueueDbForTests(): Promise<IDBDatabase> { return openDb(); }

/** Test-only: forget the cached connection (e.g. after replacing the IndexedDB factory). */
export async function __resetQueueDbForTests(): Promise<void> {
  const p = dbPromise;
  dbPromise = null;
  if (p) { try { (await p).close(); } catch { /* ignore */ } }
}

/**
 * The reload-reconstruction counterpart to handleLogActivity's own
 * optimisticEntry literal (page.tsx) -- deliberately a separate mapper
 * rather than a shared one: the live optimistic path derives its fields
 * from function arguments mid-call (targetDate, calculatedMinute,
 * finalLogSource, ...), this derives the identical LoggedEntryItem shape
 * from the already-serialized queue payload. clientRequestId is reused
 * verbatim as both the entry's id and its own clientRequestId field --
 * never a newly generated identity -- so reconstructing the same
 * still-queued item on repeated reloads always produces the same logical
 * pending entry.
 */
export function toPendingLoggedEntry(item: QueuedHabitLog): LoggedEntryItem {
  return {
    id: item.clientRequestId,
    activityTitle: item.activityTitle,
    activeWindow: item.activeWindow,
    loggedAt: new Date(item.logTimestamp),
    logMinuteOfDay: item.logMinuteOfDay,
    durationMinutes: item.durationMinutes,
    notes: item.notes ?? null,
    logSource: isValidLogSource(item.logSource) ? item.logSource : 'MANUAL',
    activitySignificance: isValidActivitySignificance(item.activitySignificance) ? item.activitySignificance : 'MEDIUM',
    syncStatus: 'pending',
    clientRequestId: item.clientRequestId,
  };
}

/**
 * The decision behind page.tsx's loadUserDataAndLogs merge, extracted so
 * it's a real, independently testable function rather than logic buried
 * inside a useCallback closure. confirmedEntries always survive
 * unconditionally (server truth). A previously-pending row from
 * prevLogEntries survives alongside them only if it is BOTH not yet
 * confirmed (its clientRequestId doesn't appear among confirmedEntries)
 * AND still genuinely present in the live offline queue
 * (queuedClientRequestIds) -- the second condition is what lets a
 * permanently-rejected (4xx) replay's now-queue-removed stale row get
 * correctly cleared here, exactly as the pre-reload-visibility hard
 * replace already did (PR #86's own invariant), while a still-retryable
 * (5xx/network) entry, still in the queue, is preserved.
 */
export function mergeConfirmedLogEntries(
  confirmedEntries: LoggedEntryItem[],
  prevLogEntries: LoggedEntryItem[],
  queuedClientRequestIds: Set<string>,
  /**
   * R15 -- the operation projection (request id -> its outcome, from the ONE outcome authority). A server list,
   * however fresh, only ADDS evidence: its absence never releases an operation. A pending or unresolved operation
   * keeps its row; a confirmed one (validated receipt) is shown confirmed until the list carries its server row.
   */
  operations?: ReadonlyMap<string, { status: string; receipt?: { row: { id: string; activeWindow?: string; logMinuteOfDay?: number } } }>
): LoggedEntryItem[] {
  const confirmedClientRequestIds = new Set(
    confirmedEntries.map((entry) => entry.clientRequestId).filter((id): id is string => Boolean(id))
  );
  const kept: LoggedEntryItem[] = [];
  for (const item of prevLogEntries) {
    const crid = item.clientRequestId;
    if (!crid || confirmedClientRequestIds.has(crid)) continue; // the server list carries it: server truth wins
    const op = operations?.get(crid);
    if (op && (op.status === 'pending' || op.status === 'unresolved')) { if (item.syncStatus === 'pending') kept.push(item); continue; }
    if (op && op.status === 'confirmed' && op.receipt) {
      const r = op.receipt.row;
      kept.push({ ...item, id: r.id, activeWindow: r.activeWindow ?? item.activeWindow, logMinuteOfDay: r.logMinuteOfDay ?? item.logMinuteOfDay, syncStatus: undefined });
      continue;
    }
    if (op) continue; // failed / discarded: resolved, no longer local
    if (item.syncStatus === 'pending' && queuedClientRequestIds.has(crid)) kept.push(item);
  }
  return [...confirmedEntries, ...kept];
}

/**
 * The decision behind page.tsx's reload-reconstruction effect, extracted
 * for the same reason as mergeConfirmedLogEntries above. A queued item is
 * only worth reconstructing into a new pending presentation row if it
 * isn't already represented in logEntries -- neither as an identical id
 * (already reconstructed, or a live optimistic entry sharing the same
 * clientRequestId) nor as an already-confirmed entry (strong
 * clientRequestId match only; deliberately no title/timestamp
 * heuristic).
 */
export function selectQueueItemsToReconstruct(
  queued: QueuedHabitLog[],
  existingLogEntries: LoggedEntryItem[]
): QueuedHabitLog[] {
  const existingIds = new Set(existingLogEntries.map((item) => item.id));
  const confirmedClientRequestIds = new Set(
    existingLogEntries
      .filter((item) => item.syncStatus !== 'pending' && item.clientRequestId)
      .map((item) => item.clientRequestId as string)
  );
  return queued.filter((item) => !existingIds.has(item.clientRequestId) && !confirmedClientRequestIds.has(item.clientRequestId));
}
