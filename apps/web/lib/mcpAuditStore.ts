/**
 * AURA-MCP-REL-01 (D7) -- durable, privacy-preserving MCP audit storage.
 *
 * What is stored: ONLY the sanitized audit event (packages/mcp-tools/src/
 * security/audit.ts sanitizeAuditEvent): an allowlist of bounded codes,
 * the keyed `userRef` pseudonym and latency. The D6 daily-rotating
 * `addressTag` goes to a SEPARATE aggregate ("McpAddressBucketDay": day,
 * client, tag -- no user, no time), so no stored row links a user to an
 * address bucket (independent review S3). No token, code, cookie, verifier, email, raw user id, IP
 * address, tool argument or tool result can reach it, because the
 * sanitizer has no field for them; the table's CHECK constraints
 * (migration 0061) enforce the same shapes again.
 *
 * Failure behaviour: persistence is best-effort and NEVER affects a request.
 *   - events are queued in memory (bounded: MAX_QUEUE) and written in
 *     batches by one single-flight flusher, outside any request budget, with
 *     a bounded statement (AUDIT_WRITE_DEADLINE_MS);
 *   - a full queue (events or address tags) or a failed write DROPS them and
 *     counts them; one log line per failure class names the count, never an
 *     event;
 *   - EVERY enqueue registers the current pending write with the platform
 *     `waitUntil` while its own request is still open (also when a write is
 *     already scheduled), and that pending write settles only once the queue
 *     and the tag set are empty (bounded rounds), so a serverless freeze
 *     after the response does not strand the event (platformWaitUntil.ts;
 *     REL-01-I1 acceptance check 1, independent review SF-1).
 *   The redacted log line (1-hour runtime logs) is still written for every
 *   event, so a dropped durable row is not a silent loss.
 *
 * Retention: provisional 30 days (AUDIT_RETENTION_DAYS), removed in bounded
 * batches by the daily cleanup (lib/mcpDailyCleanup.ts).
 */
import { boundedStatement, outsideRequestBudget, type BoundedPool } from '../../../packages/mcp-tools/src/security/deadline';
import type { SanitizedAuditEvent } from '../../../packages/mcp-tools/src/security/audit';
import { platformWaitUntil } from './platformWaitUntil';

export const AUDIT_RETENTION_DAYS = 30;
export const AUDIT_MAX_QUEUE = 1000;
export const AUDIT_BATCH = 100;
export const AUDIT_WRITE_DEADLINE_MS = 2000;
/** Bounded drain rounds per pending write (each round empties the queue; more only while requests keep adding). */
const MAX_DRAIN_ROUNDS = 20;

const TABLE = '"McpAuditEvent"';
const BUCKETS = '"McpAddressBucketDay"';
const COLUMNS = ['ts', 'event', 'outcome', 'status', 'clientId', 'userRef', 'rpcMethod', 'tool', 'errorCode', 'limitedBy', 'cause', 'reason', 'latencyMs'] as const;

export interface McpAuditStoreStats {
  written: number;
  dropped: number;
  /** D6 address tags dropped because the tag set was full (measurement only). */
  tagsDropped: number;
  failures: number;
  queued: number;
}

export interface McpAuditStore {
  /** Enqueue one sanitized event (never throws, never blocks). */
  persist(event: SanitizedAuditEvent): void;
  /** Writes what is queued now (single-flight). Resolves when that flush settled; never rejects. */
  flush(): Promise<void>;
  /** Daily cleanup: deletes up to `batch` events older than the retention. Throws when the store cannot answer. */
  cleanupExpired(batch?: number): Promise<number>;
  stats(): McpAuditStoreStats;
}

export function createMcpAuditStore(pool: BoundedPool, options: { log?: (line: string) => void; waitUntil?: (p: Promise<unknown>) => void } = {}): McpAuditStore {
  const log = options.log ?? ((line: string) => console.error(line));
  const waitUntil = options.waitUntil ?? platformWaitUntil;
  const queue: SanitizedAuditEvent[] = [];
  /** D6 aggregate: distinct "day|clientId|tag" keys waiting to be written (bounded like the queue). */
  const buckets = new Set<string>();
  const stats = { written: 0, dropped: 0, tagsDropped: 0, failures: 0 };
  /** Overflow drops only (failed writes are counted in `stats` too): the log cadence is first + every 100th. */
  const overflow = { events: 0, tags: 0 };
  let flushing: Promise<void> | null = null;
  let pending: Promise<void> | null = null;

  const query = (text: string, params: unknown[]) =>
    outsideRequestBudget(() => boundedStatement(pool, text, params, { deadlineMs: AUDIT_WRITE_DEADLINE_MS, statementTimeoutMs: 1500, lockTimeoutMs: 500 }));

  async function writeBatch(batch: SanitizedAuditEvent[]): Promise<void> {
    const params: unknown[] = [];
    const rows = batch.map((e) => {
      const values = COLUMNS.map((c) => (e as unknown as Record<string, unknown>)[c] ?? null);
      const start = params.length;
      params.push(...values);
      return `(${values.map((_, i) => `$${start + i + 1}`).join(', ')})`;
    });
    await query(`INSERT INTO ${TABLE} (${COLUMNS.map((c) => `"${c}"`).join(', ')}) VALUES ${rows.join(', ')}`, params);
  }

  async function writeBuckets(keys: string[]): Promise<void> {
    const params: unknown[] = [];
    const rows = keys.map((k) => {
      const [day, clientId, tag] = k.split('|');
      params.push(day, clientId, tag);
      const i = params.length;
      return `($${i - 2}::date, $${i - 1}, $${i})`;
    });
    await query(`INSERT INTO ${BUCKETS} ("day", "clientId", "addressTag") VALUES ${rows.join(', ')} ON CONFLICT DO NOTHING`, params);
  }

  async function drain(): Promise<void> {
    if (buckets.size > 0) {
      const keys = [...buckets].slice(0, AUDIT_BATCH);
      keys.forEach((k) => buckets.delete(k));
      try {
        await writeBuckets(keys);
      } catch (err) {
        stats.failures += 1;
        stats.tagsDropped += keys.length;
        log(`[aura-mcp-audit-store] bucket write failed (${err instanceof Error ? err.name : 'Error'}); ${keys.length} tag(s) dropped`);
      }
    }
    while (queue.length > 0) {
      const batch = queue.splice(0, AUDIT_BATCH);
      try {
        await writeBatch(batch);
        stats.written += batch.length;
      } catch (err) {
        stats.failures += 1;
        stats.dropped += batch.length;
        // Class and count only: never an event or a driver message.
        log(`[aura-mcp-audit-store] write failed (${err instanceof Error ? err.name : 'Error'}); ${batch.length} event(s) dropped, ${stats.dropped} total`);
      }
    }
  }

  function flush(): Promise<void> {
    if (flushing) return flushing;
    flushing = drain().finally(() => {
      flushing = null;
      if (queue.length > 0 || buckets.size > 0) keepAlive(schedule());
    });
    return flushing;
  }

  function keepAlive(p: Promise<void>): void {
    try {
      waitUntil(p);
    } catch {
      // No platform hook: the flush still runs in-process.
    }
  }

  /** The one pending write: starts on the next tick, settles when nothing is waiting (never rejects). */
  function schedule(): Promise<void> {
    if (pending) return pending;
    const p: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(async () => {
        // A flush already in flight may have taken its batch before a later enqueue: keep going until empty.
        for (let round = 0; round < MAX_DRAIN_ROUNDS && (queue.length > 0 || buckets.size > 0); round += 1) await flush();
      })
      .catch(() => undefined)
      .then(() => {
        if (pending === p) pending = null;
        // Only after the round bound under sustained traffic: hand over to a new pending write.
        if (queue.length > 0 || buckets.size > 0) keepAlive(schedule());
      });
    pending = p;
    return p;
  }

  return {
    persist(event) {
      try {
        if (queue.length >= AUDIT_MAX_QUEUE) {
          stats.dropped += 1;
          overflow.events += 1;
          if (overflow.events % 100 === 1) log(`[aura-mcp-audit-store] queue full; ${stats.dropped} event(s) dropped in total`);
          return;
        }
        const { addressTag, ...row } = event;
        queue.push(row);
        // The tag is kept only as (UTC day, client, tag): never with the user or the time of day.
        if (addressTag && event.clientId) {
          if (buckets.size < AUDIT_MAX_QUEUE) buckets.add(`${event.ts.slice(0, 10)}|${event.clientId}|${addressTag}`);
          else {
            stats.tagsDropped += 1;
            overflow.tags += 1;
            if (overflow.tags % 100 === 1) log(`[aura-mcp-audit-store] tag set full; ${stats.tagsDropped} tag(s) dropped in total`);
          }
        }
        // Registered from THIS request's context every time, even when a write is already pending.
        keepAlive(schedule());
      } catch {
        // Never affects the request.
      }
    },
    flush,
    async cleanupExpired(batch = 5000) {
      const n = Number.isInteger(batch) && batch >= 1 && batch <= 50_000 ? batch : 5000;
      const b = await outsideRequestBudget(() =>
        boundedStatement(pool, `DELETE FROM ${BUCKETS} WHERE ctid IN (SELECT ctid FROM ${BUCKETS} WHERE "day" < (now() AT TIME ZONE 'UTC')::date - $2::int LIMIT $1)`, [n, AUDIT_RETENTION_DAYS], {
          deadlineMs: 6000,
          statementTimeoutMs: 5000,
          lockTimeoutMs: 1000,
        }),
      );
      const r = await outsideRequestBudget(() =>
        boundedStatement(pool, `DELETE FROM ${TABLE} WHERE ctid IN (SELECT ctid FROM ${TABLE} WHERE "ts" < now() - make_interval(days => $2::int) LIMIT $1)`, [n, AUDIT_RETENTION_DAYS], {
          deadlineMs: 6000,
          statementTimeoutMs: 5000,
          lockTimeoutMs: 1000,
        }),
      );
      return (r.rowCount ?? 0) + (b.rowCount ?? 0);
    },
    stats: () => ({ ...stats, queued: queue.length }),
  };
}
