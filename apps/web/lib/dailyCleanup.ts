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

export type DailyCleanupPart = { deleted: number } | { error: 'unavailable' };

export interface DailyCleanupReport {
  authSessionCleanup: DailyCleanupPart;
  mcpConsentCleanup: DailyCleanupPart;
  mcpStoreCleanup: Record<string, unknown> | { skipped: 'mcp_disabled' } | { error: 'unavailable' };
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
  return { authSessionCleanup, mcpConsentCleanup, mcpStoreCleanup };
}
