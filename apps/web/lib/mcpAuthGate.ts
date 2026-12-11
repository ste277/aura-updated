import { createHash, createHmac } from 'crypto';
import type { RemoteMcpConfig } from '../../../packages/mcp-tools/src/http/remoteMcpHandler';
import { loadOAuthKeysFromEnv } from '../../../packages/mcp-tools/src/auth/keys';
import { assessRemoteMcpReadiness } from './mcpRemoteReadiness';

// The reviewed build-time database identity guard (scripts/check-db-identity.js), reused at runtime.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dbIdentity = require('../scripts/check-db-identity') as {
  evaluate(env: Record<string, string | undefined>): { ok: boolean; code: string };
  normalizeHost(host: string): string;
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
 *
 * AURA-MCP-PROD-OPTIN -- a third mode, "production_remote", DISABLED BY
 * DEFAULT. Reachable only from a production-remote BUILD (the pinned
 * Production project's production target built with the explicit opt-in
 * AURA_MCP_AUTH_MODE=production-remote), and granted only when EVERY check in
 * resolveProductionRemote holds:
 *   P1. VERCEL_PROJECT_ID is exactly the pinned Production project, and the
 *       runtime opt-in is exactly "production-remote" (re-checked here);
 *   P2. VERCEL_ENV=production and NODE_ENV=production;
 *   P3. AUTH_SECRET is safe and differs from every MCP secret;
 *   P4. issuer and resource are https on exactly the canonical Production
 *       origin, issuer = origin;
 *   P5. the readiness preflight reports ready (configured keys, durable
 *       store, trusted proxy header, clients);
 *   P6. database identity: the reviewed guard reports PRODUCTION_PROJECT (it
 *       refuses a staging database), the migration host is in the reviewed
 *       Production host pin, and the runtime and OAuth-store URLs are that
 *       same database;
 *   P7. Production-only keys: every signing key's RFC 7638 thumbprint and a
 *       one-way, role-bound commitment to every cookie key, the pairwise salt,
 *       the audit key and AUTH_SECRET are in the reviewed activation pins, and
 *       NONE of them matches the reviewed staging lists (staging thumbprints,
 *       and commitments to every staging secret under every role);
 *   P8. who may connect and how: a digest of the client registry, the CIMD
 *       allowlist, the client-address source, the refresh-token setting and
 *       the per-address limit equals the reviewed pin, so an environment
 *       edit alone cannot add a client or turn on refresh tokens.
 * The pins (PRODUCTION_ACTIVATION_PINS) are EMPTY: until a separately
 * authorized, reviewed activation change fills them, production_remote can
 * never be granted, whatever the environment says.
 *
 * Emergency disable (Production): PROMOTE the recorded MCP-off standby
 * deployment (the last ordinary Production deployment before activation,
 * named in the activation record and built from a schema-compatible commit)
 * -- instant, no build. Removing AURA_MCP_AUTH_MODE on Vercel does NOT
 * affect the running deployment (environment values are bound when a
 * deployment is created); remove it afterwards so that every later build is
 * ordinary again. An ordinary build contains no authorization-server code:
 * /api/mcp refuses every token (401), every OAuth and /connect route
 * answers 404. Effect on existing data, which stays in the database
 * untouched:
 *   - access tokens stop working at once (nothing can verify them) and
 *     expire within their 10-minute lifetime;
 *   - refresh tokens (off unless AURA_MCP_OAUTH_REFRESH_DAYS is set) and
 *     grants are refused while disabled but would be honoured again if MCP
 *     were re-enabled before they expire, so re-enabling after an incident
 *     must first purge the OAuth store (McpOAuthPayload);
 *   - provider browser sessions expire within 1 hour; assistants see 401 and
 *     cannot reconnect (404) until MCP is enabled again;
 *   - users cannot open Connected assistants (404) while disabled; the
 *     daily OAuth-store / limiter / audit cleanup does not run in an
 *     ordinary build (consent-finalization cleanup still does);
 *   - after a KEY compromise, re-enabling also needs new Production keys
 *     and therefore a new reviewed pin change (the pins are in code).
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
/** PROD-OPTIN: the explicit Production opt-in and build marker value (mcpRemoteBuild.js). Unset by default. */
export const PRODUCTION_REMOTE_OPT_IN = 'production-remote';
/** PROD-OPTIN: the canonical Production origin (the Production project's production domain). */
export const PRODUCTION_REMOTE_ORIGIN = 'https://aura-updated.vercel.app';

/**
 * PROD-OPTIN P6-P8: reviewed activation pins, produced by scripts/mcp-production-pins.js. Values are public by
 * construction (a host digest, public-key thumbprints, HMAC commitments, a configuration digest). Publishing the
 * Production database host digest reverses the earlier "not committed" choice in check-db-identity.js; the
 * activation change must record the owner's acceptance of that.
 */
export interface ProductionActivationPins {
  /** SHA-256 hex of the normalized Production database host. */
  readonly dbHostSha256: readonly string[];
  /** RFC 7638 JWK thumbprints (base64url SHA-256) of the Production signing keys. */
  readonly signingKeyThumbprints: readonly string[];
  /** productionKeyCommitment(role, secret) of every Production cookie key, the pairwise salt, the audit key and AUTH_SECRET. */
  readonly secretCommitments: readonly string[];
  /** productionConfigDigest(env) of the Production client / refresh / address / limit configuration. */
  readonly configDigest: readonly string[];
  /** FORBIDDEN: thumbprints of the staging signing keys. */
  readonly stagingThumbprints: readonly string[];
  /** FORBIDDEN: commitments to every staging secret (cookie keys, salt, audit key, AUTH_SECRET) under EVERY role. */
  readonly stagingCommitments: readonly string[];
}
/** EMPTY: Production MCP cannot be granted until a separately authorized, reviewed activation change pins it. */
export const PRODUCTION_ACTIVATION_PINS: ProductionActivationPins = Object.freeze({
  dbHostSha256: Object.freeze([] as string[]),
  signingKeyThumbprints: Object.freeze([] as string[]),
  secretCommitments: Object.freeze([] as string[]),
  configDigest: Object.freeze([] as string[]),
  stagingThumbprints: Object.freeze([] as string[]),
  stagingCommitments: Object.freeze([] as string[]),
});
export type ProductionSecretRole = 'cookie' | 'pairwise' | 'audit' | 'session';
export const PRODUCTION_SECRET_ROLES: readonly ProductionSecretRole[] = Object.freeze(['cookie', 'pairwise', 'audit', 'session'] as ProductionSecretRole[]);
/** P8: the environment values that decide who may connect and how. */
export const PRODUCTION_CONFIG_KEYS: readonly string[] = Object.freeze(['AURA_MCP_OAUTH_CLIENTS', 'AURA_MCP_OAUTH_CIMD_CLIENTS', 'AURA_MCP_CLIENT_ADDRESS_SOURCE', 'AURA_MCP_OAUTH_REFRESH_DAYS', 'AURA_MCP_PREAUTH_PER_ADDRESS']);
/** SHA-256 hex over the exact values (absent = null) of PRODUCTION_CONFIG_KEYS; scripts/mcp-production-pins.js computes the same. */
export function productionConfigDigest(env: Env): string {
  return createHash('sha256').update(JSON.stringify(PRODUCTION_CONFIG_KEYS.map((k) => [k, env[k] ?? null]))).digest('hex');
}
/** One-way, role-bound commitment to a Production secret (reveals nothing about it; scripts/mcp-production-pins.js computes the same). */
export function productionKeyCommitment(role: ProductionSecretRole, secret: string): string {
  return createHmac('sha256', secret).update(`aura-mcp-production-key-commitment-v1:${role}`).digest('hex');
}
/** RFC 7638 thumbprint of an RSA or EC public key (base64url SHA-256 of the required members, lexicographic). */
export function jwkThumbprint(jwk: Record<string, unknown>): string {
  const members = jwk.kty === 'EC' ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } : { e: jwk.e, kty: jwk.kty, n: jwk.n };
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
}
/** lib/auth.ts development fallback (public in the repo); never acceptable for local OAuth. */
const PUBLIC_DEV_SESSION_SECRET = 'dev-only-insecure-secret-change-me';
const MIN_SESSION_SECRET_LENGTH = 32;

export type McpAuthMode = { mode: 'local' } | { mode: 'staging_remote' } | { mode: 'production_remote' } | { mode: 'reject_all'; reason: string };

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
/** Test seam only: synthetic activation pins (routes always use PRODUCTION_ACTIVATION_PINS). */
export interface ProductionRemoteDeps extends StagingRemoteDeps {
  pins?: ProductionActivationPins;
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

/** PROD-OPTIN: the production_remote checks P1-P7 (see the header). Every failure is reject_all. */
export function resolveProductionRemote(env: Env, config: RemoteMcpConfig | null, deps: ProductionRemoteDeps = {}): McpAuthMode {
  const reject = (reason: string): McpAuthMode => ({ mode: 'reject_all', reason });
  const pins = deps.pins ?? PRODUCTION_ACTIVATION_PINS;
  // P1
  if (env.VERCEL_PROJECT_ID !== PRODUCTION_PROJECT_ID || STAGING_PROJECT_IDS.includes(PRODUCTION_PROJECT_ID)) return reject('production_remote_project_not_pinned');
  if (env.AURA_MCP_AUTH_MODE !== PRODUCTION_REMOTE_OPT_IN) return reject('production_remote_opt_in_missing');
  // P2
  if (env.VERCEL_ENV !== 'production' || env.NODE_ENV !== 'production') return reject('production_remote_not_deployment');
  // P3
  if (unsafeSessionSecret(env.AUTH_SECRET)) return reject('unsafe_session_secret');
  // P4
  if (!config) return reject('remote_mcp_disabled');
  let issuer: URL;
  let resource: URL;
  try {
    issuer = new URL(config.authorizationServer);
    resource = new URL(config.resourceUrl);
  } catch {
    return reject('production_remote_origin_mismatch');
  }
  if (issuer.protocol !== 'https:' || issuer.origin !== PRODUCTION_REMOTE_ORIGIN || issuer.pathname !== '/' || resource.origin !== PRODUCTION_REMOTE_ORIGIN) return reject('production_remote_origin_mismatch');
  // P5
  if (!assessRemoteMcpReadiness(env).ready) return reject('production_remote_not_ready');
  // Activation pins: any list empty means not activated (checked before any key or database work).
  if ([pins.dbHostSha256, pins.signingKeyThumbprints, pins.secretCommitments, pins.configDigest, pins.stagingThumbprints, pins.stagingCommitments].some((l) => l.length === 0)) return reject('production_remote_not_activated');
  // P6
  let identity: { ok: boolean; code: string };
  try {
    identity = (deps.evaluateDbIdentity ?? dbIdentity.evaluate)(env);
  } catch {
    identity = { ok: false, code: 'GUARD_ERROR' };
  }
  if (!identity.ok || identity.code !== 'PRODUCTION_PROJECT') return reject('production_remote_db_unverified');
  const migration = dbIdentity.parseConnection(env.DATABASE_URL ?? '');
  if (!migration.ok) return reject('production_remote_db_unverified');
  const hostDigest = createHash('sha256').update(dbIdentity.normalizeHost(migration.conn.host), 'utf8').digest('hex');
  if (!pins.dbHostSha256.map((h) => h.toLowerCase()).includes(hostDigest)) return reject('production_remote_db_not_pinned');
  for (const raw of [env.AURA_DATABASE_URL, env.AURA_MCP_OAUTH_DATABASE_URL]) {
    if (raw === undefined || raw === '') continue;
    const other = dbIdentity.parseConnection(raw);
    if (!other.ok || other.conn.host !== migration.conn.host || other.conn.port !== migration.conn.port || other.conn.database !== migration.conn.database) return reject('production_remote_store_not_production_db');
  }
  // P7 (and P3: AUTH_SECRET is not one of the MCP secrets)
  let keys: ReturnType<typeof loadOAuthKeysFromEnv>;
  try {
    keys = loadOAuthKeysFromEnv(env);
  } catch {
    return reject('production_remote_not_ready');
  }
  const mcpSecrets: Array<[ProductionSecretRole, string]> = [...keys.cookieKeys.map((k): [ProductionSecretRole, string] => ['cookie', k]), ['pairwise', keys.pairwiseSalt], ['audit', keys.auditKey]];
  if (mcpSecrets.some(([, v]) => v === env.AUTH_SECRET)) return reject('production_remote_secret_reused');
  const secrets: Array<[ProductionSecretRole, string]> = [...mcpSecrets, ['session', env.AUTH_SECRET as string]];
  const thumbprints = keys.jwks.keys.map(jwkThumbprint);
  const commitments = secrets.map(([role, v]) => productionKeyCommitment(role, v));
  // Separate from staging: no signing key and no secret (under any role) may be a staging one.
  if (thumbprints.some((t) => pins.stagingThumbprints.includes(t)) || commitments.some((c) => pins.stagingCommitments.includes(c))) return reject('production_remote_secret_reused');
  if (!thumbprints.every((t) => pins.signingKeyThumbprints.includes(t)) || !commitments.every((c) => pins.secretCommitments.includes(c))) return reject('production_remote_keys_not_pinned');
  // P8
  if (!pins.configDigest.includes(productionConfigDigest(env))) return reject('production_remote_config_not_pinned');
  return { mode: 'production_remote' };
}

/**
 * Review N5: the Production decision validates keys (RSA checks, sign/verify probes) and is reached several times
 * per request, before pre-auth throttling. Environment values are fixed for a deployment, so the result is cached
 * per process, keyed by a digest (never the values) of every input the gate reads.
 */
let productionMemo: { key: string; result: McpAuthMode } | null = null;
function memoizedProductionRemote(env: Env, config: RemoteMcpConfig | null): McpAuthMode {
  const inputs = Object.keys(env).filter((k) => k.startsWith('AURA_') || k.startsWith('VERCEL') || k === 'NODE_ENV' || k === 'AUTH_SECRET' || k === 'DATABASE_URL').sort().map((k) => [k, env[k]]);
  const key = createHash('sha256').update(JSON.stringify([inputs, config])).digest('hex');
  if (productionMemo?.key === key) return productionMemo.result;
  const result = resolveProductionRemote(env, config);
  productionMemo = { key, result };
  return result;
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
    if (process.env.AURA_MCP_REMOTE_BUILD === STAGING_REMOTE_OPT_IN) return resolveStagingRemote(process.env, config);
    if (process.env.AURA_MCP_REMOTE_BUILD === PRODUCTION_REMOTE_OPT_IN) return memoizedProductionRemote(process.env, config);
    return { mode: 'reject_all', reason: 'production_build' };
  }
  return resolveMcpAuthMode(process.env, config);
}

/** True for a mode that serves the authorization server and /api/mcp tokens. */
export function isMcpAuthEnabled(gate: McpAuthMode): gate is { mode: 'local' } | { mode: 'staging_remote' } | { mode: 'production_remote' } {
  return gate.mode === 'local' || gate.mode === 'staging_remote' || gate.mode === 'production_remote';
}
