/**
 * AURA-ACCOUNT-01-I1 -- account deletion, server side.
 *
 * 3.3 One Aura-DB transaction on the dedicated, bounded session pool:
 *   1. INSERT the receipt row (SHA-256 of the client's 256-bit requestId).
 *      A receipt that already exists (a deletion or a probe) -> request_reused.
 *   2. Lock the caller's session row FOR UPDATE: live, owned by this user and
 *      created within the last 10 minutes by the DATABASE clock (D3).
 *   3. Lock the User row FOR UPDATE and read its email.
 *   4. DELETE the email's AuthCode rows (D4).
 *   5. DELETE the User: every user-linked row cascades (migration 0062 for
 *      HabitLog, VisitLog, Habit), including every AuthSession and every MCP
 *      consent finalization, so all sessions and MCP grants stop working at
 *      the COMMIT (D6).
 *   6. COMMIT. 'deleted' is returned ONLY for an acknowledged COMMIT. A COMMIT
 *      whose reply is lost or late is 'status_unknown' (the client asks the
 *      receipt probe); PostgreSQL's own rejection is a confirmed rollback.
 *
 * 3.5 The receipt probe answers definitively: inserting the same primary key
 * waits for an in-flight deletion transaction to finish. A probe row, once
 * written, makes any later deletion with that requestId abort (request_reused).
 *
 * 3.4 The MCP OAuth-store purge is data hygiene only: grants already stopped
 * working at the COMMIT (every grant use reads Grant.find, which requires the
 * McpConsentFinalization row that cascaded with the User). When MCP is
 * enabled the receipt records the account id as `pending`; the request runs
 * attempt 1, and the daily cleanup retries (at most MCP_PURGE_MAX_ATTEMPTS in
 * total). On `done` or `abandoned` the account id is cleared (the migration's
 * CHECKs require it). `abandoned` does NOT end the obligation: the daily MCP
 * cleanup's id-free sweep (mcpLocalOAuth.ts deletedAccountSweep) removes every
 * OAuth-store row whose account no longer exists, every day, without the id;
 * tokens linked only by grant go with the existing orphan sweep; limiter
 * windows expire within 2 minutes; audit events under the account's
 * pseudonym expire with the 30-day retention. Each abandonment is logged and
 * counted in the daily report.
 *
 * Nothing here logs a user id, email, requestId or receipt hash.
 */
import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import { boundedSessionQuery, SESSION_CLEANUP_BOUNDS, SYSTEM_SESSION_CLOCK, type SessionClock } from './authSessionDb';
import { SESSION_ID_HASH_PATTERN, USER_ID_PATTERN } from './authSessionToken';
import { getSessionPool } from './session';
import { isMcpAuthEnabled, resolveRuntimeMcpAuthMode } from './mcpAuthGate';
import { remoteMcpConfigFromEnv } from './mcpRemoteConfig';

export const REAUTH_WINDOW_MINUTES = 10;
export const RECEIPT_TTL_DAYS = 7;
/**
 * Final review F1: a PROBE row only has to outlive any deletion attempt with the same requestId (that
 * transaction's own deadline is DELETION_BOUNDS.deadlineMs = 8 s, and a client never re-sends a requestId),
 * so it lives one hour, and every probe removes a bounded batch of expired probe rows: the table holds at
 * most about one hour of probe traffic, independent of the daily sweep.
 */
export const PROBE_TTL_MINUTES = 60;
const PROBE_SELF_CLEAN_BATCH = 50;
export const MCP_PURGE_MAX_ATTEMPTS = 5;
/** Between purge attempts. Below 24 h so a daily cleanup never skips a due row by minutes. */
export const MCP_PURGE_RETRY_HOURS = 20;
/** The deletion transaction: acquisition, statement / lock limits and one absolute deadline (ms). */
export const DELETION_BOUNDS = Object.freeze({ acquireTimeoutMs: 500, lockTimeoutMs: 2000, statementTimeoutMs: 5000, deadlineMs: 8000 });

/** The client's requestId: 32 random bytes, base64url without padding. */
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const RECEIPT_PATTERN = /^[0-9a-f]{64}$/;

/** SHA-256 (hex) of a well-formed requestId; null otherwise. Only the hash is ever stored. */
export function receiptHashOf(requestId: unknown): string | null {
  if (typeof requestId !== 'string' || !REQUEST_ID_PATTERN.test(requestId)) return null;
  return createHash('sha256').update(requestId, 'utf8').digest('hex');
}

function receiptLiteral(receiptHash: string): string {
  if (!RECEIPT_PATTERN.test(receiptHash)) throw new TypeError('Invalid receipt.');
  return `'${receiptHash}'`;
}

export type DeleteAccountResult =
  | { readonly kind: 'deleted'; readonly purge: 'pending' | 'not_needed' }
  /** The session is older than the re-authentication window (403). Nothing changed. */
  | { readonly kind: 'reauth_required' }
  /** The session is not live (revoked, expired, other user) (401). Nothing changed. */
  | { readonly kind: 'not_authenticated' }
  /** A receipt (deletion or probe) already exists for this requestId (409). Nothing changed. */
  | { readonly kind: 'request_reused' }
  /** Confirmed: nothing committed (503, retry with a new requestId is safe). */
  | { readonly kind: 'unavailable' }
  /** The COMMIT was sent and its outcome is unknown (503 deletion_status_unknown). */
  | { readonly kind: 'status_unknown' };

export interface DeleteAccountInput {
  userId: string;
  /** The caller's session row (RequestSession.idHash). */
  idHash: string;
  receiptHash: string;
}

const TIMED_OUT = Symbol('deletion-deadline');
/** SQLSTATE classes with which PostgreSQL rejects a COMMIT that therefore did not commit. */
const ROLLED_BACK_AT_COMMIT = ['23', '25', '40'];

function onClientError(err: unknown): void {
  console.error(`[account-deletion] checked-out client error (${err instanceof Error ? err.name : 'Error'})`);
}

/** True when this build and runtime serve MCP, so an OAuth store may hold the account's records. */
export function mcpPurgeNeeded(): boolean {
  // Same build-time guard as pages/api/oauth/[...oidc].ts.
  if (process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') {
    const config = remoteMcpConfigFromEnv();
    return !!config && isMcpAuthEnabled(resolveRuntimeMcpAuthMode(config));
  }
  return false;
}

/**
 * 3.3: the deletion transaction. Never throws: every failure is a result.
 * `inTransactionHook` exists for fault-injection tests only (refused in production).
 */
export async function deleteAccountTransaction(
  input: DeleteAccountInput,
  opts: {
    clock?: SessionClock;
    purgeNeeded?: boolean;
    inTransactionHook?: (client: PoolClient, step: 'before_commit') => Promise<void>;
    /** Fault injection (tests only): runs instead of the plain COMMIT, e.g. COMMIT then a lost acknowledgement. */
    commitHook?: (client: PoolClient) => Promise<unknown>;
  } = {}
): Promise<DeleteAccountResult> {
  if (!USER_ID_PATTERN.test(input.userId) || !SESSION_ID_HASH_PATTERN.test(input.idHash) || !RECEIPT_PATTERN.test(input.receiptHash)) {
    return { kind: 'not_authenticated' };
  }
  if ((opts.inTransactionHook || opts.commitHook) && process.env.NODE_ENV === 'production') throw new Error('Test hooks are unavailable in production.');
  const purge: 'pending' | 'not_needed' = (opts.purgeNeeded ?? mcpPurgeNeeded()) ? 'pending' : 'not_needed';
  const clock = opts.clock ?? SYSTEM_SESSION_CLOCK;
  const deadlineAt = clock.now() + DELETION_BOUNDS.deadlineMs;
  const remaining = () => deadlineAt - clock.now();
  const within = async <T>(work: Promise<T>, cap: number = Number.POSITIVE_INFINITY): Promise<T> => {
    work.catch(() => {});
    const wait = Math.min(cap, remaining());
    if (!(wait > 0)) throw TIMED_OUT;
    let timer: unknown;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = clock.setTimer(() => resolve(TIMED_OUT), wait);
    });
    try {
      const r = await Promise.race([work, timeout]);
      if (r === TIMED_OUT) throw TIMED_OUT;
      return r as T;
    } finally {
      clock.clearTimer(timer);
    }
  };

  let client: PoolClient;
  let abandoned = false;
  try {
    const connecting = getSessionPool().connect();
    connecting.then(
      (c) => {
        if (abandoned) c.release(new Error('account deletion checkout abandoned'));
      },
      () => {}
    );
    try {
      client = await within(connecting, DELETION_BOUNDS.acquireTimeoutMs);
    } catch (err) {
      abandoned = true;
      throw err;
    }
  } catch {
    return { kind: 'unavailable' };
  }
  client.on('error', onClientError);
  let released = false;
  const release = (discard: boolean) => {
    if (released) return;
    released = true;
    client.off('error', onClientError);
    client.release(discard ? new Error('account deletion connection discarded') : undefined);
  };
  /** Ends a transaction that did not reach COMMIT: nothing committed. */
  const rollback = async (result: DeleteAccountResult): Promise<DeleteAccountResult> => {
    try {
      await within(client.query('ROLLBACK'));
      release(false);
    } catch {
      release(true); // the server rolls back when the backend ends
    }
    return result;
  };

  try {
    const left = Math.floor(remaining());
    if (left < 1) throw TIMED_OUT;
    const statementMs = Math.min(DELETION_BOUNDS.statementTimeoutMs, left);
    const lockMs = Math.min(DELETION_BOUNDS.lockTimeoutMs, statementMs);
    await within(
      client.query(
        `BEGIN; SET LOCAL statement_timeout = '${statementMs}ms'; SET LOCAL lock_timeout = '${lockMs}ms'; ` +
          `SET LOCAL idle_in_transaction_session_timeout = '${left}ms'`
      )
    );
    // 1. The receipt, first.
    const receipt = await within(
      client.query(
        `INSERT INTO "AccountDeletion" ("receiptHash", "kind", "expiresAt", "mcpPurgeState", "mcpPurgeUserId", "mcpPurgeNextAt")
         VALUES ($1, 'deletion', now() + make_interval(days => ${RECEIPT_TTL_DAYS}), $2::text, $3::text, CASE WHEN $2::text = 'pending' THEN now() END)
         ON CONFLICT ("receiptHash") DO NOTHING RETURNING 1`,
        // A pending purge is due at once: attempt 1 runs right after the COMMIT.
        [input.receiptHash, purge, purge === 'pending' ? input.userId : null]
      )
    );
    if (receipt.rowCount !== 1) return await rollback({ kind: 'request_reused' });
    // 2. The caller's session: live, this user's, and recent by the database clock.
    const session = await within(
      client.query(
        `SELECT ("createdAt" > now() - make_interval(mins => ${REAUTH_WINDOW_MINUTES})) AS recent FROM "AuthSession"
          WHERE "idHash" = $1 AND "userId" = $2 AND "revokedAt" IS NULL AND "expiresAt" > now() FOR UPDATE`,
        [input.idHash, input.userId]
      )
    );
    if (session.rowCount !== 1) return await rollback({ kind: 'not_authenticated' });
    if (session.rows[0].recent !== true) return await rollback({ kind: 'reauth_required' });
    // 3. The user, locked.
    const user = await within(client.query(`SELECT "email" FROM "User" WHERE "id" = $1 FOR UPDATE`, [input.userId]));
    if (user.rowCount !== 1 || typeof user.rows[0].email !== 'string') return await rollback({ kind: 'not_authenticated' });
    // 4. Pending sign-in codes for the email.
    await within(client.query(`DELETE FROM "AuthCode" WHERE "email" = $1`, [user.rows[0].email]));
    // 5. The account; everything linked cascades.
    const deleted = await within(client.query(`DELETE FROM "User" WHERE "id" = $1`, [input.userId]));
    if (deleted.rowCount !== 1) return await rollback({ kind: 'unavailable' });
    if (opts.inTransactionHook) await within(opts.inTransactionHook(client, 'before_commit'));
  } catch {
    // Unknown connection state before COMMIT was sent: discard; nothing committed.
    release(true);
    return { kind: 'unavailable' };
  }

  // 6. COMMIT, classified.
  if (!(remaining() >= 1)) return rollback({ kind: 'unavailable' });
  let reply: unknown;
  try {
    reply = await within(opts.commitHook ? opts.commitHook(client) : client.query('COMMIT'));
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    if (err !== TIMED_OUT && typeof code === 'string' && ROLLED_BACK_AT_COMMIT.includes(code.slice(0, 2))) {
      release(true);
      return { kind: 'unavailable' };
    }
    release(true);
    return { kind: 'status_unknown' };
  }
  const command = (reply as { command?: unknown } | null)?.command;
  if (command === 'ROLLBACK') {
    release(false);
    return { kind: 'unavailable' };
  }
  if (command !== 'COMMIT' || !(remaining() > 0)) {
    // An unexpected or late acknowledgement proves nothing either way.
    release(true);
    return { kind: 'status_unknown' };
  }
  release(false);
  return { kind: 'deleted', purge };
}

export type ProbeResult = 'deleted' | 'not_deleted' | 'unknown';

/**
 * 3.5: the definitive answer for a receipt. Inserting the probe row waits for
 * any in-flight deletion transaction with the same receipt; the follow-up read
 * runs on a fresh snapshot. Never 'deleted' without a committed deletion row.
 */
export async function probeDeletion(receiptHash: string, opts: { clock?: SessionClock } = {}): Promise<ProbeResult> {
  if (!RECEIPT_PATTERN.test(receiptHash)) return 'not_deleted';
  const r = receiptLiteral(receiptHash);
  try {
    const pool = getSessionPool();
    const inserted = await boundedSessionQuery(
      pool,
      `INSERT INTO "AccountDeletion" ("receiptHash", "kind", "expiresAt") VALUES (${r}, 'probe', now() + make_interval(mins => ${PROBE_TTL_MINUTES})) ` +
        `ON CONFLICT ("receiptHash") DO NOTHING RETURNING "kind"`,
      SESSION_CLEANUP_BOUNDS,
      { clock: opts.clock }
    );
    if (inserted.rowCount === 1) {
      await removeExpiredProbes(pool, opts.clock);
      return 'not_deleted';
    }
    const existing = await boundedSessionQuery(pool, `SELECT "kind" FROM "AccountDeletion" WHERE "receiptHash" = ${r}`, SESSION_CLEANUP_BOUNDS, { clock: opts.clock });
    if (existing.rows.length !== 1) return 'unknown';
    if (existing.rows[0].kind === 'deletion') return 'deleted';
    if (existing.rows[0].kind === 'probe') return 'not_deleted';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Best effort, bounded: expired PROBE rows only (deletion receipts are never touched here). */
async function removeExpiredProbes(pool: ReturnType<typeof getSessionPool>, clock?: SessionClock): Promise<void> {
  try {
    await boundedSessionQuery(
      pool,
      `DELETE FROM "AccountDeletion" WHERE ctid IN (SELECT ctid FROM "AccountDeletion" WHERE "kind" = 'probe' AND "expiresAt" < now() LIMIT ${PROBE_SELF_CLEAN_BATCH})`,
      SESSION_CLEANUP_BOUNDS,
      { clock }
    );
  } catch {
    /* the daily sweep removes them too */
  }
}

// --- 3.4 MCP OAuth-store purge ----------------------------------------------------

/** Runs the store purge for one account. Loaded only where MCP code is bundled. */
type PurgeRunner = (userId: string) => Promise<void>;

async function defaultPurgeRunner(): Promise<PurgeRunner | null> {
  if (process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') {
    const config = remoteMcpConfigFromEnv();
    if (!config || !isMcpAuthEnabled(resolveRuntimeMcpAuthMode(config))) return null;
    const { getMcpAuthState } = await import('./mcpLocalOAuth');
    return (userId) => getMcpAuthState(config).purgeAccount(userId);
  }
  return null;
}

export interface PurgeReport {
  attempted: number;
  done: number;
  abandoned: number;
  failed: number;
}

/**
 * Claims due `pending` rows (at most `limit`; one row when `receiptHash` is
 * given), counts the attempt BEFORE running it, then runs the purge. Success
 * -> 'done'; failure at the last attempt -> 'abandoned'. Both clear the
 * account id. A claim is exclusive (SKIP LOCKED + the attempt count), so two
 * workers never run the same attempt. Throws only if the Aura DB is unreachable.
 */
export async function runDueMcpPurges(
  opts: { limit?: number; receiptHash?: string; runner?: PurgeRunner | null; clock?: SessionClock } = {}
): Promise<PurgeReport> {
  const report: PurgeReport = { attempted: 0, done: 0, abandoned: 0, failed: 0 };
  const limit = Number.isInteger(opts.limit) && (opts.limit as number) >= 1 && (opts.limit as number) <= 100 ? (opts.limit as number) : 20;
  const only = opts.receiptHash === undefined ? '' : `AND "receiptHash" = ${receiptLiteral(opts.receiptHash)} `;
  const pool = getSessionPool();
  // Review SF-1: a row whose LAST attempt was claimed but never finished (process frozen or killed after the
  // claim, or its terminal UPDATE failed) is never claimable again. Once it is due, it is abandoned here and
  // its account id cleared, so no account id outlives the attempt limit.
  const stuck = await boundedSessionQuery(
    pool,
    `UPDATE "AccountDeletion" SET "mcpPurgeState" = 'abandoned', "mcpPurgeUserId" = NULL, "mcpPurgeNextAt" = NULL ` +
      `WHERE "mcpPurgeState" = 'pending' AND "mcpPurgeAttempts" >= ${MCP_PURGE_MAX_ATTEMPTS} AND "mcpPurgeNextAt" <= now() ${only}`,
    SESSION_CLEANUP_BOUNDS,
    { clock: opts.clock }
  );
  if (stuck.rowCount > 0) {
    report.abandoned += stuck.rowCount;
    console.error(`[account-deletion] ${stuck.rowCount} MCP store purge(s) abandoned after an unfinished final attempt`);
  }
  const claimed = await boundedSessionQuery(
    pool,
    `UPDATE "AccountDeletion" SET "mcpPurgeAttempts" = "mcpPurgeAttempts" + 1, ` +
      `"mcpPurgeNextAt" = now() + make_interval(hours => ${MCP_PURGE_RETRY_HOURS}) ` +
      `WHERE "receiptHash" IN (SELECT "receiptHash" FROM "AccountDeletion" WHERE "mcpPurgeState" = 'pending' ` +
      `AND "mcpPurgeNextAt" <= now() AND "mcpPurgeAttempts" < ${MCP_PURGE_MAX_ATTEMPTS} ${only}` +
      `ORDER BY "mcpPurgeNextAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED) ` +
      `RETURNING "receiptHash", "mcpPurgeUserId", "mcpPurgeAttempts"`,
    SESSION_CLEANUP_BOUNDS,
    { clock: opts.clock }
  );
  if (claimed.rows.length === 0) return report;
  const runner = opts.runner !== undefined ? opts.runner : await defaultPurgeRunner().catch(() => null);
  for (const row of claimed.rows) {
    const receipt = String(row.receiptHash);
    const userId = String(row.mcpPurgeUserId);
    const attempts = Number(row.mcpPurgeAttempts);
    if (!RECEIPT_PATTERN.test(receipt) || !USER_ID_PATTERN.test(userId)) continue;
    report.attempted += 1;
    let ok = false;
    if (runner) {
      try {
        await runner(userId);
        ok = true;
      } catch {
        ok = false;
      }
    }
    const terminal = ok ? 'done' : attempts >= MCP_PURGE_MAX_ATTEMPTS ? 'abandoned' : null;
    if (!terminal) {
      report.failed += 1;
      continue;
    }
    try {
      await boundedSessionQuery(
        pool,
        `UPDATE "AccountDeletion" SET "mcpPurgeState" = '${terminal}', "mcpPurgeUserId" = NULL, "mcpPurgeNextAt" = NULL ` +
          `WHERE "receiptHash" = ${receiptLiteral(receipt)} AND "mcpPurgeState" = 'pending'`,
        SESSION_CLEANUP_BOUNDS,
        { clock: opts.clock }
      );
      if (terminal === 'done') report.done += 1;
      else {
        report.abandoned += 1;
        console.error(`[account-deletion] MCP store purge abandoned after ${MCP_PURGE_MAX_ATTEMPTS} attempts; the daily deleted-account sweep continues without the id`);
      }
    } catch {
      // The state stays 'pending' with the attempt counted: the next run finishes it.
      report.failed += 1;
    }
  }
  return report;
}

/** Removes expired receipts whose purge state is terminal (and expired probes). Bounded batch. Returns rows deleted. */
export async function cleanupExpiredReceipts(batch = 500, opts: { clock?: SessionClock } = {}): Promise<number> {
  const n = Number.isInteger(batch) && batch >= 1 && batch <= 10_000 ? batch : 500;
  const { rowCount } = await boundedSessionQuery(
    getSessionPool(),
    `DELETE FROM "AccountDeletion" WHERE ctid IN (SELECT ctid FROM "AccountDeletion" WHERE "expiresAt" < now() ` +
      `AND ("kind" = 'probe' OR "mcpPurgeState" IN ('not_needed', 'done', 'abandoned')) LIMIT ${n})`,
    SESSION_CLEANUP_BOUNDS,
    { clock: opts.clock }
  );
  return rowCount;
}
