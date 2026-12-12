/**
 * AURA-MCP-REL-01 (O-6, D7) -- the MCP part of the daily cleanup.
 *
 * Loaded ONLY by lib/dailyCleanup.ts inside the same build-time guard as the
 * OAuth route (dead code, and not bundled, in every build that is not local
 * development or a staging-remote build), and run only when the runtime gate
 * enables MCP. It deletes, in bounded batches:
 *   - expired OAuth store rows (codes, tokens, sessions, interactions, grants);
 *   - ORPHANED tokens and codes: rows whose grant no longer exists and that
 *     are older than ORPHAN_MIN_AGE_SECONDS (the code-reuse race of #458).
 *     They are already refused (`grant_missing`); removal is data hygiene;
 *   - expired rate-limit windows;
 *   - durable audit events past the retention (mcpAuditStore.ts);
 *   - AURA-ACCOUNT-01-I1: OAuth-store rows of DELETED accounts (the id-free
 *     backstop behind the per-account purge; same database only).
 * Live rows are never touched: every statement is conditional on expiry or
 * on the grant being gone. A repeated run deletes nothing new (idempotent).
 * Each part reports its own count or `unavailable`; one failing part never
 * stops the others. The whole run is bounded by MCP_CLEANUP_BUDGET_MS.
 */
import type { RemoteMcpConfig } from '../../../packages/mcp-tools/src/http/remoteMcpHandler';
import { getMcpAuthState } from './mcpLocalOAuth';

export const MCP_CLEANUP_BUDGET_MS = 20_000;
export const MCP_CLEANUP_BATCH = 500;
export const MCP_CLEANUP_MAX_BATCHES = 20;
export const ORPHAN_MIN_AGE_SECONDS = 120;

export type CleanupPart = { deleted: number; truncated?: true } | { error: 'unavailable' } | { skipped: 'not_configured' };

export interface McpStoreCleanupReport {
  oauthExpired: CleanupPart;
  oauthOrphaned: CleanupPart;
  rateLimitWindows: CleanupPart;
  auditEvents: CleanupPart;
  deletedAccounts: CleanupPart;
}

async function batches(run: (() => Promise<number>) | undefined, batch: number, deadlineAt: number, now: () => number): Promise<CleanupPart> {
  if (!run) return { skipped: 'not_configured' };
  let deleted = 0;
  try {
    for (let i = 0; i < MCP_CLEANUP_MAX_BATCHES; i += 1) {
      if (now() >= deadlineAt) return { deleted, truncated: true };
      const n = await run();
      deleted += n;
      if (n < batch) return { deleted };
    }
    return { deleted, truncated: true };
  } catch {
    return deleted > 0 ? { deleted, truncated: true } : { error: 'unavailable' };
  }
}

export async function runMcpStoreCleanup(config: RemoteMcpConfig, now: () => number = Date.now): Promise<McpStoreCleanupReport> {
  const state = getMcpAuthState(config);
  const store = state.server.adapterStore;
  const deadlineAt = now() + MCP_CLEANUP_BUDGET_MS;
  const B = MCP_CLEANUP_BATCH;
  const durable = state.storeKind === 'postgres';
  return {
    oauthExpired: await batches(durable ? () => store.cleanupExpired(B) : undefined, B, deadlineAt, now),
    oauthOrphaned: await batches(durable && store.cleanupOrphanedTokens ? () => store.cleanupOrphanedTokens!(B, ORPHAN_MIN_AGE_SECONDS) : undefined, B, deadlineAt, now),
    rateLimitWindows: await batches(state.limiterCleanup ? () => state.limiterCleanup!(B) : undefined, B, deadlineAt, now),
    auditEvents: await batches(state.auditStore ? () => state.auditStore!.cleanupExpired(B) : undefined, B, deadlineAt, now),
    deletedAccounts: await batches(state.deletedAccountSweep ? () => state.deletedAccountSweep!(B) : undefined, B, deadlineAt, now),
  };
}
