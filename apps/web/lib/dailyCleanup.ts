/**
 * AURA-MCP-REL-01 (O-6) -- the ONE daily, bounded, idempotent cleanup.
 *
 * Called only by the authenticated internal dispatch route
 * (/api/internal/reminders/dispatch: shared-secret Bearer check, 404
 * otherwise; Vercel Cron daily). Parts:
 *   - AuthSession rows expired or revoked for more than 7 days
 *     (authSessionStore.cleanupAuthSessions; unchanged);
 *   - expired MCP consent finalizations (mcpConsentFinalization; unchanged);
 *   - MCP OAuth store, orphaned tokens, rate-limit windows and durable audit
 *     events (mcpDailyCleanup.ts) -- only in a build and runtime where MCP is
 *     enabled; everywhere else `skipped`.
 *   - AURA-ACCOUNT-01-I1 (3.4): due retries of the MCP OAuth-store purge for
 *     deleted accounts (at most 5 attempts in total), and expired deletion
 *     receipts whose purge state is terminal (accountDeletion.ts). Runs in
 *     every build: a pending row with no MCP code to run it fails its attempt
 *     and is abandoned after the 5th, clearing the stored account id.
 * Every part is bounded, deletes only expired / orphaned rows, and reports
 * its own count or `unavailable`; a failure never throws and never blocks the
 * other parts. Live sessions, finalizations and credentials are never
 * deleted.
 */
import { cleanupAuthSessions } from './authSessionStore';
import { getSessionPool } from './session';
import { cleanupConsentFinalizations } from './mcpConsentFinalization';
import { remoteMcpConfigFromEnv } from './mcpRemoteConfig';
import { isMcpAuthEnabled, resolveRuntimeMcpAuthMode } from './mcpAuthGate';
import { cleanupExpiredReceipts, runDueMcpPurges, type PurgeReport } from './accountDeletion';

export type DailyCleanupPart = { deleted: number } | { error: 'unavailable' };

export interface DailyCleanupReport {
  authSessionCleanup: DailyCleanupPart;
  mcpConsentCleanup: DailyCleanupPart;
  mcpStoreCleanup: Record<string, unknown> | { skipped: 'mcp_disabled' } | { error: 'unavailable' };
  accountDeletionPurge: PurgeReport | { error: 'unavailable' };
  accountDeletionReceipts: DailyCleanupPart;
}

export async function runDailyCleanup(): Promise<DailyCleanupReport> {
  let authSessionCleanup: DailyCleanupPart;
  try {
    authSessionCleanup = { deleted: await cleanupAuthSessions(getSessionPool()) };
  } catch {
    console.error('[auth-session] daily cleanup unavailable');
    authSessionCleanup = { error: 'unavailable' };
  }
  let mcpConsentCleanup: DailyCleanupPart;
  try {
    mcpConsentCleanup = { deleted: await cleanupConsentFinalizations(getSessionPool()) };
  } catch {
    console.error('[mcp-consent] daily cleanup unavailable');
    mcpConsentCleanup = { error: 'unavailable' };
  }
  let mcpStoreCleanup: DailyCleanupReport['mcpStoreCleanup'] = { skipped: 'mcp_disabled' };
  // Same build-time guard as pages/api/oauth/[...oidc].ts: in every other
  // build the import below is dead code and is not bundled.
  if (process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') {
    const config = remoteMcpConfigFromEnv();
    if (config && isMcpAuthEnabled(resolveRuntimeMcpAuthMode(config))) {
      try {
        const { runMcpStoreCleanup } = await import('./mcpDailyCleanup');
        mcpStoreCleanup = { ...(await runMcpStoreCleanup(config)) };
      } catch {
        console.error('[aura-mcp] daily store cleanup unavailable');
        mcpStoreCleanup = { error: 'unavailable' };
      }
    }
  }
  let accountDeletionPurge: DailyCleanupReport['accountDeletionPurge'];
  try {
    accountDeletionPurge = await runDueMcpPurges({ limit: 50 });
  } catch {
    console.error('[account-deletion] daily purge retry unavailable');
    accountDeletionPurge = { error: 'unavailable' };
  }
  let accountDeletionReceipts: DailyCleanupPart;
  try {
    // Review SF-2 / final F1: batches until a short one, within a time budget. Probe rows are also bounded on
    // their own (1-hour lifetime, removed by later probes), so this sweep is not their only limit.
    let deleted = 0;
    const until = Date.now() + 10_000;
    for (let i = 0; i < 40 && Date.now() < until; i++) {
      const n = await cleanupExpiredReceipts(500);
      deleted += n;
      if (n < 500) break;
    }
    accountDeletionReceipts = { deleted };
  } catch {
    console.error('[account-deletion] daily receipt cleanup unavailable');
    accountDeletionReceipts = { error: 'unavailable' };
  }
  return { authSessionCleanup, mcpConsentCleanup, mcpStoreCleanup, accountDeletionPurge, accountDeletionReceipts };
}
