import { notFound } from 'next/navigation';
import { remoteMcpConfigFromEnv } from '../../../lib/mcpRemoteConfig';
import { isMcpAuthEnabled, resolveRuntimeMcpAuthMode } from '../../../lib/mcpAuthGate';
import { safeOAuthReturnTo } from '../../../lib/mcpConnectReturn';
import { ConnectSignInClient } from './ConnectSignInClient';

/**
 * AURA-MCP-02-I2b -- sign in, then return to the assistant-connection
 * (OAuth consent) page. Uses the existing LoginScreen unchanged. Exists only
 * where the OAuth authorization server is enabled (404 otherwise).
 */
export const dynamic = 'force-dynamic';

export default function ConnectSignInPage({ searchParams }: { searchParams: { returnTo?: string | string[] } }) {
  // STG-01 / PROD-OPTIN: production builds serve this only when built as a remote build (literal, inlined).
  if (process.env.NODE_ENV === 'production' && process.env.AURA_MCP_REMOTE_BUILD !== 'staging-remote' && process.env.AURA_MCP_REMOTE_BUILD !== 'production-remote') notFound();
  if (!isMcpAuthEnabled(resolveRuntimeMcpAuthMode(remoteMcpConfigFromEnv()))) notFound();
  const returnTo = safeOAuthReturnTo(searchParams.returnTo);
  return <ConnectSignInClient returnTo={returnTo} />;
}
