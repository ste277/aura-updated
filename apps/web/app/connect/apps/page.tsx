import { notFound } from 'next/navigation';
import { AccountScoped } from '../../../components/AccountScoped';
import { remoteMcpConfigFromEnv } from '../../../lib/mcpRemoteConfig';
import { isMcpAuthEnabled, resolveRuntimeMcpAuthMode } from '../../../lib/mcpAuthGate';
import { ConnectedAppsClient } from './ConnectedAppsClient';

/**
 * AURA-MCP-02-I2b -- connected assistants: list and disconnect (revokes the
 * grant and every token issued under it). Exists only where the OAuth
 * authorization server is enabled (404 otherwise).
 */
export const dynamic = 'force-dynamic';

export default function ConnectedAppsPage() {
  // STG-01 / PROD-OPTIN: production builds serve this only when built as a remote build (literal, inlined).
  if (process.env.NODE_ENV === 'production' && process.env.AURA_MCP_REMOTE_BUILD !== 'staging-remote' && process.env.AURA_MCP_REMOTE_BUILD !== 'production-remote') notFound();
  if (!isMcpAuthEnabled(resolveRuntimeMcpAuthMode(remoteMcpConfigFromEnv()))) notFound();
  // AURA-ANDROID-REL-04 (R3): client-fetched account data -> remount on account change.
  return <AccountScoped><ConnectedAppsClient /></AccountScoped>;
}
