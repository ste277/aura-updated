/**
 * AURA-MCP-REL-01 (O-1) -- cold-pool detection for the first-connection
 * allowance (packages/mcp-tools/src/security/deadline.ts
 * COLD_CONNECT_DEADLINE_MS).
 *
 * A pool is COLD when it has no established connection: after idle the
 * database may be scaled to zero, so its first connection can take longer
 * than the steady-state bounds. pg-pool emits 'connect' after a NEW client
 * has connected and 'remove' after a connected client was closed (idle
 * timeout, error, release with an error); the tracker keeps that set.
 *
 * Driver connect timeout: pg-pool reads `options.connectionTimeoutMillis`
 * synchronously inside every `connect()` call. `connectWithAllowance` raises
 * it to the first-connection allowance for ONE cold checkout and restores the
 * steady-state value immediately after that call, so every other checkout
 * (including bare `pool.connect()` callers and queued waiters) keeps the
 * original driver bound.
 *
 * No imports, no I/O, no environment reads: safe for every bundle.
 */
export interface WarmthTrackablePool {
  on(event: 'connect' | 'remove', listener: (client: unknown) => void): unknown;
}

interface Tracked {
  clients: Set<unknown>;
  baseConnectMs?: number;
  coldConnectMs?: number;
}

const tracked = new WeakMap<object, Tracked>();

/**
 * Starts tracking `pool` (idempotent). Call once where the pool is created.
 * With `connectTimeouts`, `connectWithAllowance` also switches the driver connect
 * timeout between the steady-state value and the first-connection allowance.
 */
export function trackPoolWarmth(pool: WarmthTrackablePool, connectTimeouts?: { baseConnectMs: number; coldConnectMs: number }): void {
  if (tracked.has(pool)) return;
  const t: Tracked = { clients: new Set<unknown>(), ...connectTimeouts };
  tracked.set(pool, t);
  pool.on('connect', (c) => t.clients.add(c));
  pool.on('remove', (c) => t.clients.delete(c));
}

/** True only for a TRACKED pool with no established connection. An untracked pool is never cold (steady-state bounds). */
export function isPoolCold(pool: object): boolean {
  const t = tracked.get(pool);
  return t !== undefined && t.clients.size === 0;
}

/**
 * Checks out a connection, using the first-connection allowance only when
 * `cold` is true: the driver connect timeout is set for THIS `connect()` call
 * and restored to the pool's steady-state value synchronously right after it
 * (pg-pool reads it synchronously inside `connect()`, both for a new client
 * and for a queued wait), so no other checkout ever sees the raised value.
 * Untracked pools (or pools tracked without timeouts) are plain `connect()`.
 */
export function connectWithAllowance<C>(pool: { connect(): Promise<C> }, cold: boolean): Promise<C> {
  const t = tracked.get(pool);
  const options = (pool as unknown as { options?: { connectionTimeoutMillis?: number } }).options;
  if (!cold || !t || t.baseConnectMs === undefined || t.coldConnectMs === undefined || !options) return pool.connect();
  options.connectionTimeoutMillis = t.coldConnectMs;
  try {
    return pool.connect();
  } finally {
    options.connectionTimeoutMillis = t.baseConnectMs;
  }
}
