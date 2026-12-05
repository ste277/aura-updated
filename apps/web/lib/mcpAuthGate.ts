import type { RemoteMcpConfig } from '../../../packages/mcp-tools/src/http/remoteMcpHandler';
import { assessRemoteMcpReadiness } from './mcpRemoteReadiness';

// The reviewed build-time database identity guard (scripts/check-db-identity.js), reused at runtime.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dbIdentity = require('../scripts/check-db-identity') as {
  evaluate(env: Record<string, string | undefined>): { ok: boolean; code: string };
  parseConnection(raw: string): { ok: true; conn: { host: string; port: number; database: string; user: string } } | { ok: false; reason: string };
};

/**
 * AURA-MCP-02-I2a -- explicit environment gate for MCP token validation.
 *
 * Decides whether a real access-token verifier may be used. Everything that
 * is not a deliberately configured LOCAL development server resolves to
 * `reject_all`, so /api/mcp keeps answering 401 to every token and the OAuth
 * routes answer 404. This does not rely on the feature flag alone; each of
 * these independently forces reject_all:
 *
 *   1. the Aura Production Vercel project id (pinned below);
 *   2. the aura-staging Vercel project id (staging stays disabled until a
 *      separately approved ticket changes this code);
 *   3. ANY Vercel deployment signal (VERCEL, VERCEL_ENV, VERCEL_URL,
 *      VERCEL_PROJECT_ID) -- Production, Preview and unknown projects alike;
 *   4. NODE_ENV other than "development"/"test" at runtime, AND (in
 *      resolveRuntimeMcpAuthMode) a literal `process.env.NODE_ENV` check
 *      that Next inlines at build time: in a `next build` bundle it is the
 *      constant "production", so the local path is unreachable code in any
 *      production build, whatever its runtime env vars;
 *   5. the explicit opt-in AURA_MCP_AUTH_MODE=local-dev missing;
 *   5b. (I2a-R1 F14) AUTH_SECRET missing, shorter than 32 characters, or
 *      equal to the development fallback published in lib/auth.ts -- the
 *      OAuth consent flow trusts the Aura session cookie, so a publicly
 *      known signing key must never authenticate OAuth users;
 *   6. remote MCP config disabled (AURA_MCP_REMOTE_ENABLED != "1");
 *   7. resource or issuer not a loopback http(s) URL, issuer not an origin,
 *      or issuer and resource on different origins.
 *
 * resolveMcpAuthMode is a pure function of (env, config), unit-tested in
 * test/mcpOAuthLocal.test.ts. Routes call resolveRuntimeMcpAuthMode.
 *
 * AURA-MCP-STG-01 (D5) -- a second, separately gated mode, "staging_remote",
 * selected only by AURA_MCP_AUTH_MODE=staging-remote. It never yields "local",
 * and it is granted only when EVERY check in resolveStagingRemote holds:
 *   S1. VERCEL_PROJECT_ID is exactly the pinned aura-staging project (the
 *       Production project is refused first, before any opt-in is read);
 *   S2. VERCEL_ENV=production (the staging project's own deployment target)
 *       and NODE_ENV=production (a real build);
 *   S3. AUTH_SECRET is safe (as 5b);
 *   S4. issuer and resource are https on exactly the pinned staging origin,
 *       issuer = origin, resource under it;
 *   S5. the readiness preflight (mcpRemoteReadiness.ts) reports ready;
 *   S6. database identity: scripts/check-db-identity.js evaluates the staging
 *       database as STAGING_VERIFIED (pinned host digest, forbidden hosts,
 *       role), and the OAuth store URL resolves to that same database.
 * In a production build the authorization server code is present only when
 * the build itself was a staging-remote build (AURA_MCP_REMOTE_BUILD, set by
 * next.config.js via mcpRemoteBuild.js); in every other build -- Production
 * included -- it is still eliminated at build time (F15).
 */

/** Aura Production (team aura-56a1). Same pin as scripts/check-db-identity.js. */
export const PRODUCTION_PROJECT_ID = 'prj_iY4xteQOWUNsV85NnbyIylBAba6t';
/** aura-staging. Local mode is never allowed there; only staging_remote (STG-01). */
export const STAGING_PROJECT_IDS: readonly string[] = Object.freeze(['prj_0wR8cnuX0dphdd3ExRGOT0AqcuEa']);
export const LOCAL_DEV_OPT_IN = 'local-dev';
/** STG-01: the explicit staging opt-in, and the build marker (mcpRemoteBuild.js). */
export const STAGING_REMOTE_OPT_IN = 'staging-remote';
/** STG-01: the one origin staging_remote may serve (aura-staging production alias). */
export const STAGING_REMOTE_ORIGIN = 'https://aura-staging-aura-56a1.vercel.app';
/** lib/auth.ts development fallback (public in the repo); never acceptable for local OAuth. */
const PUBLIC_DEV_SESSION_SECRET = 'dev-only-insecure-secret-change-me';
const MIN_SESSION_SECRET_LENGTH = 32;

export type McpAuthMode = { mode: 'local' } | { mode: 'staging_remote' } | { mode: 'reject_all'; reason: string };

type Env = Record<string, string | undefined>;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

function loopbackUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return LOOPBACK_HOSTS.has(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

export function resolveMcpAuthMode(env: Env, config: RemoteMcpConfig | null, deps: StagingRemoteDeps = {}): McpAuthMode {
  const reject = (reason: string): McpAuthMode => ({ mode: 'reject_all', reason });
  const projectId = env.VERCEL_PROJECT_ID;
  if (projectId === PRODUCTION_PROJECT_ID) return reject('production_project');
  if (env.AURA_MCP_AUTH_MODE === STAGING_REMOTE_OPT_IN) return resolveStagingRemote(env, config, deps);
  if (projectId && STAGING_PROJECT_IDS.includes(projectId)) return reject('staging_not_authorized');
  if (env.VERCEL_ENV === 'production') return reject('production_env');
  if (env.VERCEL || env.VERCEL_ENV || env.VERCEL_URL || projectId) return reject('vercel_deployment');
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') return reject('not_development_build');
  if (env.AURA_MCP_AUTH_MODE !== LOCAL_DEV_OPT_IN) return reject('local_opt_in_missing');
  if (unsafeSessionSecret(env.AUTH_SECRET)) return reject('unsafe_session_secret');
  if (!config) return reject('remote_mcp_disabled');
  const resource = loopbackUrl(config.resourceUrl);
  const issuer = loopbackUrl(config.authorizationServer);
  if (!resource || !issuer) return reject('non_loopback_url');
  if (issuer.pathname !== '/' || issuer.origin !== resource.origin) return reject('issuer_resource_mismatch');
  return { mode: 'local' };
}

function unsafeSessionSecret(secret: string | undefined): boolean {
  return !secret || secret.length < MIN_SESSION_SECRET_LENGTH || secret === PUBLIC_DEV_SESSION_SECRET;
}

/**
 * Test seam only: the database identity evaluation. Routes always use the
 * reviewed guard with its pinned staging digest (scripts/check-db-identity.js);
 * tests pass the same guard with a synthetic pin.
 */
export interface StagingRemoteDeps {
  evaluateDbIdentity?: (env: Env) => { ok: boolean; code: string };
}

/** STG-01: the staging_remote checks S1-S6 (see the header). Every failure is reject_all. */
export function resolveStagingRemote(env: Env, config: RemoteMcpConfig | null, deps: StagingRemoteDeps = {}): McpAuthMode {
  const reject = (reason: string): McpAuthMode => ({ mode: 'reject_all', reason });
  const projectId = env.VERCEL_PROJECT_ID;
  if (projectId === PRODUCTION_PROJECT_ID || STAGING_PROJECT_IDS.includes(PRODUCTION_PROJECT_ID)) return reject('production_project');
  // Review P3-1: the runtime opt-in is re-checked here too (a staging-remote BUILD alone is not consent).
  if (env.AURA_MCP_AUTH_MODE !== STAGING_REMOTE_OPT_IN) return reject('staging_remote_opt_in_missing');
  if (!projectId || projectId !== STAGING_PROJECT_IDS[0]) return reject('staging_remote_project_not_pinned');
  if (env.VERCEL_ENV !== 'production' || env.NODE_ENV !== 'production') return reject('staging_remote_not_deployment');
  if (unsafeSessionSecret(env.AUTH_SECRET)) return reject('unsafe_session_secret');
  if (!config) return reject('remote_mcp_disabled');
  let issuer: URL;
  let resource: URL;
  try {
    issuer = new URL(config.authorizationServer);
    resource = new URL(config.resourceUrl);
  } catch {
    return reject('staging_remote_origin_mismatch');
  }
  if (issuer.protocol !== 'https:' || issuer.origin !== STAGING_REMOTE_ORIGIN || issuer.pathname !== '/' || resource.origin !== STAGING_REMOTE_ORIGIN) return reject('staging_remote_origin_mismatch');
  if (!assessRemoteMcpReadiness(env).ready) return reject('staging_remote_not_ready');
  let identity: { ok: boolean; code: string };
  try {
    identity = (deps.evaluateDbIdentity ?? dbIdentity.evaluate)(env);
  } catch {
    identity = { ok: false, code: 'GUARD_ERROR' };
  }
  if (!identity.ok || identity.code !== 'STAGING_VERIFIED') return reject('staging_remote_db_unverified');
  // The OAuth store must be the verified staging database (same host, port, database).
  const store = env.AURA_MCP_OAUTH_DATABASE_URL || env.AURA_DATABASE_URL || env.DATABASE_URL;
  const verified = dbIdentity.parseConnection(env.DATABASE_URL ?? '');
  const parsed = dbIdentity.parseConnection(store ?? '');
  if (!verified.ok || !parsed.ok) return reject('staging_remote_db_unverified');
  if (parsed.conn.host !== verified.conn.host || parsed.conn.port !== verified.conn.port || parsed.conn.database !== verified.conn.database) return reject('staging_remote_store_not_staging_db');
  return { mode: 'staging_remote' };
}

/**
 * What routes call. The literal `process.env.NODE_ENV` and
 * `process.env.AURA_MCP_REMOTE_BUILD` below (not read through the env object)
 * are replaced by Next at build time, so in a production build that is not a
 * staging-remote build this returns reject_all before looking at anything
 * else; in a staging-remote build only staging_remote can be granted.
 */
export function resolveRuntimeMcpAuthMode(config: RemoteMcpConfig | null): McpAuthMode {
  if (process.env.NODE_ENV === 'production') {
    if (process.env.AURA_MCP_REMOTE_BUILD !== STAGING_REMOTE_OPT_IN) return { mode: 'reject_all', reason: 'production_build' };
    return resolveStagingRemote(process.env, config);
  }
  return resolveMcpAuthMode(process.env, config);
}

/** True for a mode that serves the authorization server and /api/mcp tokens. */
export function isMcpAuthEnabled(gate: McpAuthMode): gate is { mode: 'local' } | { mode: 'staging_remote' } {
  return gate.mode === 'local' || gate.mode === 'staging_remote';
}
