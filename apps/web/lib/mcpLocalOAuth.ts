import type { IncomingMessage } from 'http';
import { Pool } from 'pg';
import { createAuraOAuthServer, type AuraOAuthServer } from '../../../packages/mcp-tools/src/auth/authorizationServer';
import { ephemeralOAuthKeys, loadOAuthKeysFromEnv, type OAuthKeyMaterial } from '../../../packages/mcp-tools/src/auth/keys';
import type { OAuthStore } from '../../../packages/mcp-tools/src/auth/oauthStore';
import { createPostgresAdapterStore } from '../../../packages/mcp-tools/src/auth/postgresAdapter';
import { auditAddressTag, auditUserRef, createRedactingAuditSink, type McpAuditSink } from '../../../packages/mcp-tools/src/security/audit';
import { DEFAULT_PREAUTH_LIMITS } from '../../../packages/mcp-tools/src/http/remoteMcpHandler';
import type { PreAuthLimits } from '../../../packages/mcp-tools/src/security/preAuthRules';
import { createMcpAuditStore, type McpAuditStore } from './mcpAuditStore';
import { platformWaitUntil } from './platformWaitUntil';
import {
  fetchAddressRequest,
  parseClientAddressSource,
  resolveClientAddressDetailed,
  type AddressUnresolvedReason,
  type ClientAddressSource,
} from '../../../packages/mcp-tools/src/security/clientAddress';
import { boundedStatement, COLD_CONNECT_DEADLINE_MS, MCP_PG_POOL_BOUNDS, requestBudgetRemainingMs, StoreUnavailableError } from '../../../packages/mcp-tools/src/security/deadline';
import { connectWithAllowance, isPoolCold, trackPoolWarmth } from './poolWarmth';
import { SessionVerificationUnavailableError } from './sessionErrors';
import { createHmac, randomBytes } from 'crypto';
import { createPostgresRateLimiter } from '../../../packages/mcp-tools/src/security/postgresRateLimit';
import { createBucketHasher, deriveBucketKey, type BucketHasher } from '../../../packages/mcp-tools/src/security/preAuthRules';
import { createFixedWindowRateLimiter, type McpRateLimiter } from '../../../packages/mcp-tools/src/security/rateLimit';
import type { RemoteMcpConfig } from '../../../packages/mcp-tools/src/http/remoteMcpHandler';
import { getSessionFromCookieHeader, getSessionPool, sessionRowRefFromCookieHeader } from './session';
import { finalizeConsent, isConsentFinalized } from './mcpConsentFinalization';
import { SESSION_LOOKUP_BOUNDS, SESSION_WRITE_BOUNDS, SYSTEM_SESSION_CLOCK } from './authSessionDb';
import type { ConsentFinalizationHooks } from '../../../packages/mcp-tools/src/auth/consentFinalization';
import { resolveRuntimeMcpAuthMode } from './mcpAuthGate';
import { parseClientRegistry } from '../../../packages/mcp-tools/src/auth/clientPolicy';
import { parseCimdRegistry } from '../../../packages/mcp-tools/src/auth/cimd';

/**
 * AURA-MCP-02-I2a / I2b -- the LOCAL development authorization server instance.
 *
 * Only ever loaded through a dynamic import after resolveRuntimeMcpAuthMode()
 * returned "local" (apps/web/app/api/mcp/route.ts,
 * apps/web/pages/api/oauth/[...oidc].ts and the I2b connection routes), and
 * it re-checks the gate itself before constructing anything.
 *
 * Login reuses Aura's session (AURA-AUTH-SESSION-01-I2, D6): the v2 session
 * cookie, verified against the database by lib/session.ts -- the same central
 * validation as every route. Consent approval saves a new grant and finalizes
 * it against the live session in the Aura database; only finalized grants are
 * usable (design Rev 4 B3, AURA-AUTH-SESSION-01-I2-R2).
 *
 * Storage (I2b):
 *   - default: in memory (lost on restart);
 *   - AURA_MCP_OAUTH_STORE=postgres: the durable Postgres adapter and the
 *     shared rate limiter (migration 0052), so the I2b production components
 *     can be exercised locally. It REQUIRES AURA_MCP_OAUTH_DATABASE_URL on a
 *     loopback host -- never DATABASE_URL, which may point at a shared or
 *     Production database.
 *   I2b-S2 (I2b-R-2): TWO bounded pools on that database -- one for the
 *     OAuth store, one for the two limiters -- so limiter saturation cannot
 *     block token/session reads and vice versa. Each has a checkout timeout
 *     and a client-side query timeout (MCP_PG_POOL_BOUNDS); the limiter
 *     adds transaction-local lock/statement timeouts and a decision
 *     deadline, the store a per-query deadline. Timeouts fail closed (503).
 * Client address for /api/mcp pre-auth (I2b-S2, I2b-R-3):
 *   AURA_MCP_CLIENT_ADDRESS_SOURCE (default "none"). Only "none" or
 *   "header:x-real-ip" / "header:x-vercel-forwarded-for" make sense for an
 *   App Router request; without a usable address /api/mcp uses the shared
 *   bounded "unresolved" bucket.
 * Keys: AURA_MCP_OAUTH_JWKS (+ cookie keys, pairwise salt, audit key; see
 * packages/mcp-tools/src/auth/keys.ts) when set, otherwise ephemeral.
 *
 * There is exactly one synthetic client, with loopback redirect URIs only.
 */

export const LOCAL_DEV_CLIENT_ID = 'aura-local-dev-client';

const LOCAL_CLIENTS = [
  {
    client_id: LOCAL_DEV_CLIENT_ID,
    redirect_uris: ['http://127.0.0.1:8976/callback', 'http://localhost:8976/callback'],
    label: 'Aura local development client',
    allow_refresh: true,
  },
];

const LOOPBACK_DB_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export interface LocalState {
  key: string;
  server: AuraOAuthServer;
  rateLimiter: McpRateLimiter;
  preAuthLimiter: McpRateLimiter;
  audit: McpAuditSink;
  storeKind: 'memory' | 'postgres';
  addressSource: ClientAddressSource;
  /** I2b-S8 (S3-6): keyed hash for limiter address buckets, shared by the AS and /api/mcp. */
  hashBucket: BucketHasher;
  /** REL-01 (D6): the pre-auth limits used by BOTH the AS and /api/mcp (per-address configurable). */
  preAuthLimits: PreAuthLimits;
  /** REL-01 (D6): daily-rotating address tag for authenticated /api/mcp requests (durable aggregate only). */
  addressTag: (addressRuleKey: string) => string;
  /** REL-01 (D7): durable audit store (Postgres store modes only). */
  auditStore?: McpAuditStore;
  /** REL-01 (O-6): bounded cleanup of expired limiter windows (Postgres store modes only). */
  limiterCleanup?: (batch?: number) => Promise<number>;
  /**
   * AURA-ACCOUNT-01-I1 (3.4a): removes every MCP record of a deleted account
   * from this instance's stores -- OAuth store rows, the per-user limiter
   * window and the durable audit events under the account's pseudonym.
   * Throws when any part cannot be confirmed (the caller retries; every part
   * is idempotent). Never logs the user id or the pseudonym.
   */
  purgeAccount: (userId: string) => Promise<void>;
  /**
   * AURA-ACCOUNT-01-I1 (PM review 1/2): the id-free backstop for purges that never succeeded. Deletes, in one
   * bounded batch, OAuth-store rows (grants, tokens, codes, provider sessions) whose `accountId` no longer
   * exists in "User" and that are older than `minAgeSeconds`. Needs no stored account id, so a deletion's
   * obligation stays recoverable after its receipt's id was cleared. Present only where the OAuth store and
   * the Aura database are the SAME database (staging / Production remote: enforced by the gate; local:
   * when the URLs match); otherwise undefined (`not_configured`).
   */
  deletedAccountSweep?: (batch?: number, minAgeSeconds?: number) => Promise<number>;
}

/** Rows of deleted accounts: only once older than this (never a row written while its account existed moments ago). */
export const DELETED_ACCOUNT_SWEEP_MIN_AGE_SECONDS = 600;

function deletedAccountSweep(pool: Pool): NonNullable<LocalState['deletedAccountSweep']> {
  return async (batch = 500, minAgeSeconds = DELETED_ACCOUNT_SWEEP_MIN_AGE_SECONDS) => {
    const n = Number.isInteger(batch) && batch >= 1 && batch <= 10_000 ? batch : 500;
    const age = Number.isInteger(minAgeSeconds) && minAgeSeconds >= 60 && minAgeSeconds <= 86_400 ? minAgeSeconds : DELETED_ACCOUNT_SWEEP_MIN_AGE_SECONDS;
    const r = await boundedStatement(
      pool,
      `DELETE FROM "McpOAuthPayload" WHERE ctid IN (
         SELECT p.ctid FROM "McpOAuthPayload" p
          WHERE p."accountId" IS NOT NULL AND p."createdAt" < now() - make_interval(secs => $2::int)
            AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."id" = p."accountId")
          LIMIT $1)`,
      [n, age],
      { deadlineMs: 5000, statementTimeoutMs: 4000, lockTimeoutMs: 1000 }
    );
    return r.rowCount ?? 0;
  };
}

/** Host (Neon -pooler suffix removed), port and database of a Postgres URL; null when unparsable. */
function dbIdentity(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null;
    const [first, ...rest] = u.hostname.toLowerCase().split('.');
    const host = [first.replace(/-pooler$/, ''), ...rest].join('.');
    return `${host}:${u.port || '5432'}/${decodeURIComponent(u.pathname.replace(/^\//, ''))}`;
  } catch {
    return null;
  }
}

/** Final review F2: the OAuth store is the Aura database (same host, port and database -- as the gate compares). */
function oauthStoreIsAuraDb(env: Record<string, string | undefined>, storeUrl: string): boolean {
  const aura = env.AURA_DATABASE_URL || env.DATABASE_URL;
  if (!aura) return false;
  const a = dbIdentity(aura);
  return a !== null && a === dbIdentity(storeUrl);
}

/** Bounds for the purge's own statements (one attempt; the caller owns retries). */
const PURGE_STATEMENT = { deadlineMs: 3000, statementTimeoutMs: 2000, lockTimeoutMs: 1000 } as const;

/**
 * 3.4a: the purge for a Postgres-backed instance. `auditKey` undefined = the
 * unkeyed local pseudonym. After an audit-key rotation the previous key is not
 * retained, so rows under it cannot be matched and expire with the retention.
 */
function durableAccountPurge(store: OAuthStore, pool: Pool, auditKey: string | undefined): LocalState['purgeAccount'] {
  return async (userId) => {
    await store.deleteAccount(userId);
    await boundedStatement(pool, `DELETE FROM "McpRateLimitWindow" WHERE "key" = $1`, [`user:${userId}`], PURGE_STATEMENT);
    await boundedStatement(pool, `DELETE FROM "McpAuditEvent" WHERE "userRef" = $1`, [auditUserRef(userId, auditKey)], PURGE_STATEMENT);
  };
}

/**
 * REL-01 (D6): AURA_MCP_PREAUTH_PER_ADDRESS -- the pre-authentication
 * per-address limit (requests per minute per address bucket) for this
 * deployment. Unset: the default 120. Set: an integer from 1 to the global
 * ceiling (6000), otherwise MCP refuses to start (fail closed). The global
 * ceiling, its 16 shards and the per-user / per-client limits are unchanged.
 */
export function preAuthLimitsFromEnv(env: Record<string, string | undefined>): PreAuthLimits {
  const raw = env.AURA_MCP_PREAUTH_PER_ADDRESS;
  if (raw === undefined || raw.trim() === '') return { ...DEFAULT_PREAUTH_LIMITS };
  const value = raw.trim();
  const n = /^[0-9]{1,5}$/.test(value) ? Number(value) : NaN;
  if (!(Number.isInteger(n) && n >= 1 && n <= DEFAULT_PREAUTH_LIMITS.global)) {
    throw new Error(`AURA_MCP_PREAUTH_PER_ADDRESS must be an integer 1-${DEFAULT_PREAUTH_LIMITS.global}`);
  }
  return { perAddress: n, global: DEFAULT_PREAUTH_LIMITS.global };
}

/** REL-01 (D6): the address-tag function, keyed by a key derived from the audit key (or per process when ephemeral). */
function addressTagger(auditKey: string | undefined): (addressRuleKey: string) => string {
  const key = auditKey ? createHmac('sha256', auditKey).update('aura-mcp-address-tag-key-v1').digest() : randomBytes(32);
  return (addressRuleKey) => auditAddressTag(key, addressRuleKey);
}

/** REL-01 (D7): a small dedicated pool for durable audit writes (never competes with the store pool). */
function auditStoreFor(connectionString: string): McpAuditStore {
  const pool = new Pool({ connectionString, ...MCP_PG_POOL_BOUNDS, max: 2, application_name: 'aura-mcp-oauth-audit' });
  pool.on('error', (err) => console.error(`[aura-mcp-oauth] audit pool client error (${err instanceof Error ? err.name : 'Error'})`));
  return createMcpAuditStore(pool);
}

/**
 * I2b-S8 (S3-4): ONE parsed client-address source for both pre-auth paths.
 * When AURA_MCP_CLIENT_ADDRESS_SOURCE is set, the authorization server and
 * /api/mcp both use it (previously the AS always used the TCP peer, so
 * behind an edge every client shared one bucket). When it is unset, local
 * development keeps its defaults: the AS (a Node request from a directly
 * connected client) uses the TCP peer, /api/mcp (an App Router request with
 * no socket) uses "none" -- the shared bounded bucket.
 */
export function preAuthAddressSources(env: Record<string, string | undefined>): { authorizationServer: ClientAddressSource; mcp: ClientAddressSource } {
  const configured = (env.AURA_MCP_CLIENT_ADDRESS_SOURCE ?? '').trim();
  if (configured === '') return { authorizationServer: { kind: 'socket' }, mcp: { kind: 'none' } };
  const source = parseClientAddressSource(configured);
  return { authorizationServer: source, mcp: source };
}

/** I2b-S2: a pool with the shared bounds (security/deadline.ts MCP_PG_POOL_BOUNDS). */
function boundedPool(connectionString: string, role: 'store' | 'limiter'): Pool {
  const pool = new Pool({ connectionString, ...MCP_PG_POOL_BOUNDS, application_name: `aura-mcp-oauth-${role}` });
  // REL-01 (O-1): the limiter pool gets the first-connection allowance (cold detection + per-checkout driver timeout).
  if (role === 'limiter') trackPoolWarmth(pool, { baseConnectMs: MCP_PG_POOL_BOUNDS.connectionTimeoutMillis, coldConnectMs: COLD_CONNECT_DEADLINE_MS });
  // An idle client that errors (server restart, destroyed connection) must
  // not crash the process; log the class only.
  pool.on('error', (err) => console.error(`[aura-mcp-oauth] ${role} pool client error (${err instanceof Error ? err.name : 'Error'})`));
  return pool;
}

// Survives Next dev hot reloads within one process.
const globalRef = globalThis as typeof globalThis & { __auraMcpLocalOAuth?: LocalState };


/**
 * Aura user id from a Cookie header (database-backed, lib/session.ts), or
 * null when not authenticated. Throws SessionVerificationUnavailableError
 * when the session cannot be verified (callers answer 503 / fail closed).
 */
export async function sessionUserFromCookie(cookieHeader: string | null | undefined): Promise<string | null> {
  const session = await getSessionFromCookieHeader(cookieHeader);
  return session?.userId ?? null;
}

/**
 * B3 (design §3) for consent approval: the grant is issued only while the
 * approving user's session row is held FOR SHARE after a live re-check, so a
 * concurrent logout is strictly ordered before (no grant: null) or after it.
 */
/** The caller deadline (session clock) = what remains of this request's OAuth budget, capped by `capMs`. */
function budgetDeadlineAt(capMs: number): number {
  // REL-01 (O-1): a cold session pool may use the first-connection allowance (still within the request budget).
  const cap = isPoolCold(getSessionPool()) ? Math.max(capMs, COLD_CONNECT_DEADLINE_MS) : capMs;
  return SYSTEM_SESSION_CLOCK.now() + Math.min(cap, requestBudgetRemainingMs());
}

/** Session-store outage -> the OAuth server's 503 (never "signed out" / "not authorized"). */
async function asStoreOutcome<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof SessionVerificationUnavailableError) throw new StoreUnavailableError(err.reason === 'deadline' ? 'timeout' : 'error');
    throw err;
  }
}

/**
 * Rev 4 B3 (AURA-AUTH-SESSION-01-I2-R2): session-bound consent finalization.
 * finalize: binds the freshly saved grant to its exact account, client and
 * authorization, conditional on the approving Aura session being live, in
 * one Aura-database statement (lib/mcpConsentFinalization.ts). isFinalized:
 * the check the OAuth server's Grant model applies on every grant use.
 * Both run inside the request's OAuth budget (the consent POST's is 2 s).
 */
const consentFinalization: ConsentFinalizationHooks = {
  finalize: ({ req, grantId, accountId, clientId, authorization, grantLifetimeSeconds }) =>
    asStoreOutcome(async () => {
      const session = sessionRowRefFromCookieHeader((req as IncomingMessage).headers.cookie);
      if (!session || session.userId !== accountId) return 'refused';
      return finalizeConsent(getSessionPool(), { grantId, userId: accountId, clientId, authorization, grantLifetimeSeconds, session, deadlineAt: budgetDeadlineAt(SESSION_WRITE_BOUNDS.deadlineMs) });
    }),
  isFinalized: ({ grantId, accountId, clientId, authorization }) =>
    asStoreOutcome(() => isConsentFinalized(getSessionPool(), { grantId, accountId, clientId, authorization, deadlineAt: budgetDeadlineAt(SESSION_LOOKUP_BOUNDS.deadlineMs) })),
};

/**
 * FIX-02 (tests): the exact finalization hooks every MCP authorization server
 * instance uses (local and staging_remote), so DB regression tests run the
 * staging-shaped server with them. Exporting adds no new capability.
 */
export const mcpConsentFinalizationHooks: ConsentFinalizationHooks = consentFinalization;

/** Only an explicit loopback database may hold local OAuth state. */
export function localOAuthDatabaseUrl(env: Record<string, string | undefined>): string {
  const raw = env.AURA_MCP_OAUTH_DATABASE_URL;
  if (!raw) throw new Error('AURA_MCP_OAUTH_STORE=postgres requires AURA_MCP_OAUTH_DATABASE_URL');
  let host: string;
  try {
    host = new URL(raw).hostname;
  } catch {
    throw new Error('AURA_MCP_OAUTH_DATABASE_URL is not a URL');
  }
  if (!LOOPBACK_DB_HOSTS.has(host)) throw new Error('AURA_MCP_OAUTH_DATABASE_URL must point at a loopback host for local OAuth');
  return raw;
}

function keyMaterial(env: Record<string, string | undefined>): OAuthKeyMaterial {
  return env.AURA_MCP_OAUTH_JWKS ? loadOAuthKeysFromEnv(env) : ephemeralOAuthKeys();
}

export function getLocalMcpAuth(config: RemoteMcpConfig): LocalState {
  const gate = resolveRuntimeMcpAuthMode(config);
  if (gate.mode !== 'local') throw new Error(`local MCP auth refused (${gate.mode === 'reject_all' ? gate.reason : gate.mode})`);
  const env = process.env;
  const storeKind: LocalState['storeKind'] = env.AURA_MCP_OAUTH_STORE === 'postgres' ? 'postgres' : 'memory';
  const key = `${config.authorizationServer} ${config.resourceUrl} ${storeKind}`;
  if (globalRef.__auraMcpLocalOAuth?.key === key) return globalRef.__auraMcpLocalOAuth;

  const keys = keyMaterial(env);
  const sources = preAuthAddressSources(env);
  // Configured keys: every instance derives the same bucket key. Ephemeral
  // (local, one process): a per-process key is enough.
  const hashBucket = createBucketHasher(keys.source === 'configured' ? deriveBucketKey(keys.auditKey) : randomBytes(32));
  const preAuthLimits = preAuthLimitsFromEnv(env);
  const addressTag = addressTagger(keys.source === 'configured' ? keys.auditKey : undefined);

  let adapterStore: OAuthStore | undefined;
  let rateLimiter: McpRateLimiter;
  let preAuthLimiter: McpRateLimiter;
  let auditStore: McpAuditStore | undefined;
  let limiterCleanup: LocalState['limiterCleanup'];
  let purgeAccount: LocalState['purgeAccount'] | undefined;
  let sweepDeleted: LocalState['deletedAccountSweep'];
  if (storeKind === 'postgres') {
    const connectionString = localOAuthDatabaseUrl(env);
    const storePool = boundedPool(connectionString, 'store');
    const limiterPool = boundedPool(connectionString, 'limiter');
    // I2b-R1: recoverable identifiers are sealed with keys derived from the cookie keys.
    adapterStore = createPostgresAdapterStore({ db: storePool, fieldKeys: keys.cookieKeys });
    const pgLimiter = createPostgresRateLimiter({ pool: limiterPool, windowMs: 60_000, isPoolCold: () => isPoolCold(limiterPool), checkout: (cold) => connectWithAllowance(limiterPool, cold) });
    rateLimiter = pgLimiter;
    preAuthLimiter = rateLimiter;
    limiterCleanup = (batch) => pgLimiter.cleanupExpired(batch);
    auditStore = auditStoreFor(connectionString);
    purgeAccount = durableAccountPurge(adapterStore, limiterPool, keys.source === 'configured' ? keys.auditKey : undefined);
    if (oauthStoreIsAuraDb(env, connectionString)) sweepDeleted = deletedAccountSweep(limiterPool);
  } else {
    // Local: 1-minute windows, bounded at 10,000 windows each.
    rateLimiter = createFixedWindowRateLimiter({ windowMs: 60_000, maxKeys: 10_000 });
    preAuthLimiter = createFixedWindowRateLimiter({ windowMs: 60_000, maxKeys: 10_000 });
  }
  const audit = createRedactingAuditSink({ knownTools: ['find_best_time'], userRefKey: keys.source === 'configured' ? keys.auditKey : undefined, persist: auditStore?.persist });

  const server = createAuraOAuthServer({
    issuer: config.authorizationServer,
    resourceUrl: config.resourceUrl,
    clients: LOCAL_CLIENTS,
    resolveSessionUser: async (req: IncomingMessage) => {
      // Inside the request's OAuth budget (consent POST: 2 s, Rev 4 / F2).
      const session = await getSessionFromCookieHeader(req.headers.cookie, { deadlineAt: budgetDeadlineAt(SESSION_LOOKUP_BOUNDS.deadlineMs) });
      return session ? { userId: session.userId } : null;
    },
    consentFinalization,
    signInUrl: (returnTo) => `/connect/sign-in?returnTo=${encodeURIComponent(returnTo)}`,
    connectionsUrl: '/connect/apps',
    audit,
    adapterStore,
    keys,
    refreshTokens: { enabled: true },
    preAuth: { limiter: preAuthLimiter, addressSource: sources.authorizationServer, hashBucket, perAddress: preAuthLimits.perAddress, global: preAuthLimits.global },
    waitUntil: (p) => void platformWaitUntil(p),
  });
  // Memory store (local only): the provider's own per-process store; limiter windows are in-memory and expire within 2 minutes.
  purgeAccount ??= async (userId) => {
    await server.adapterStore.deleteAccount(userId);
  };
  const state: LocalState = { key, server, rateLimiter, preAuthLimiter, audit, storeKind, addressSource: sources.mcp, hashBucket, preAuthLimits, addressTag, auditStore, limiterCleanup, purgeAccount, deletedAccountSweep: sweepDeleted };
  globalRef.__auraMcpLocalOAuth = state;
  return state;
}

/**
 * AURA-MCP-STG-01 (D5) -- the staging_remote authorization server instance.
 * Built only after resolveRuntimeMcpAuthMode() granted staging_remote (which
 * already verified project, origin, readiness and database identity) and it
 * re-checks that itself. Unlike local mode: configured keys only (never
 * ephemeral), the durable Postgres store and limiter on the verified staging
 * database, the trusted proxy address header, non-loopback peers, static
 * and/or allowlisted CIMD clients, refresh tokens only when
 * AURA_MCP_OAUTH_REFRESH_DAYS is set (D3: off for staging acceptance).
 * PROD-OPTIN: the same instance serves production_remote, once the gate has
 * granted it (pinned Production project, origin, database and keys).
 */
const stagingRef = globalThis as typeof globalThis & { __auraMcpStagingOAuth?: LocalState };

export function getStagingRemoteMcpAuth(config: RemoteMcpConfig): LocalState {
  const gate = resolveRuntimeMcpAuthMode(config);
  if (gate.mode !== 'staging_remote' && gate.mode !== 'production_remote') throw new Error(`remote MCP auth refused (${gate.mode === 'reject_all' ? gate.reason : gate.mode})`);
  const env = process.env;
  const key = `${config.authorizationServer} ${config.resourceUrl} postgres`;
  if (stagingRef.__auraMcpStagingOAuth?.key === key) return stagingRef.__auraMcpStagingOAuth;

  const keys = loadOAuthKeysFromEnv(env);
  const addressSource = parseClientAddressSource(env.AURA_MCP_CLIENT_ADDRESS_SOURCE);
  if (addressSource.kind !== 'header') throw new Error('staging remote MCP auth requires a trusted proxy address header');
  const cimd = parseCimdRegistry(env.AURA_MCP_OAUTH_CIMD_CLIENTS);
  const registry = parseClientRegistry(env.AURA_MCP_OAUTH_CLIENTS, { allowEmpty: cimd.clients.length > 0 });
  if (cimd.errors.length || registry.errors.length) throw new Error('staging remote MCP auth: invalid client configuration');
  const refreshDays = env.AURA_MCP_OAUTH_REFRESH_DAYS === undefined ? undefined : Number(env.AURA_MCP_OAUTH_REFRESH_DAYS);
  if (refreshDays !== undefined && !(Number.isInteger(refreshDays) && refreshDays >= 1 && refreshDays <= 90)) throw new Error('AURA_MCP_OAUTH_REFRESH_DAYS must be an integer 1-90');

  // The gate verified that this URL is the pinned staging (S6) or Production (P6) database.
  const connectionString = (env.AURA_MCP_OAUTH_DATABASE_URL || env.AURA_DATABASE_URL || env.DATABASE_URL) as string;
  const storePool = boundedPool(connectionString, 'store');
  const limiterPool = boundedPool(connectionString, 'limiter');
  const adapterStore = createPostgresAdapterStore({ db: storePool, fieldKeys: keys.cookieKeys });
  const rateLimiter = createPostgresRateLimiter({ pool: limiterPool, windowMs: 60_000, isPoolCold: () => isPoolCold(limiterPool), checkout: (cold) => connectWithAllowance(limiterPool, cold) });
  const hashBucket = createBucketHasher(deriveBucketKey(keys.auditKey));
  const preAuthLimits = preAuthLimitsFromEnv(env);
  const addressTag = addressTagger(keys.auditKey);
  const auditStore = auditStoreFor(connectionString);
  const audit = createRedactingAuditSink({ knownTools: ['find_best_time'], userRefKey: keys.auditKey, persist: auditStore.persist });

  const server = createAuraOAuthServer({
    issuer: config.authorizationServer,
    resourceUrl: config.resourceUrl,
    clients: registry.clients,
    cimdClients: cimd.clients,
    resolveSessionUser: async (req: IncomingMessage) => {
      const session = await getSessionFromCookieHeader(req.headers.cookie, { deadlineAt: budgetDeadlineAt(SESSION_LOOKUP_BOUNDS.deadlineMs) });
      return session ? { userId: session.userId } : null;
    },
    consentFinalization,
    signInUrl: (returnTo) => `/connect/sign-in?returnTo=${encodeURIComponent(returnTo)}`,
    connectionsUrl: '/connect/apps',
    audit,
    adapterStore,
    keys,
    refreshTokens: refreshDays === undefined ? { enabled: false } : { enabled: true, ttlSeconds: refreshDays * 86400, absoluteLifetimeSeconds: refreshDays * 86400 },
    preAuth: { limiter: rateLimiter, addressSource, hashBucket, perAddress: preAuthLimits.perAddress, global: preAuthLimits.global },
    allowNonLoopbackPeers: true,
    waitUntil: (p) => void platformWaitUntil(p),
  });
  const state: LocalState = {
    key,
    server,
    rateLimiter,
    preAuthLimiter: rateLimiter,
    audit,
    storeKind: 'postgres',
    addressSource,
    hashBucket,
    preAuthLimits,
    addressTag,
    auditStore,
    limiterCleanup: (batch) => rateLimiter.cleanupExpired(batch),
    purgeAccount: durableAccountPurge(adapterStore, limiterPool, keys.auditKey),
    // The gate verified the store database IS the pinned Aura database (S6 / P6 + store_not_production_db).
    deletedAccountSweep: oauthStoreIsAuraDb(env, connectionString) ? deletedAccountSweep(limiterPool) : undefined,
  };
  stagingRef.__auraMcpStagingOAuth = state;
  return state;
}

/** The instance for whichever mode the gate granted (callers checked isMcpAuthEnabled first). */
export function getMcpAuthState(config: RemoteMcpConfig): LocalState {
  const gate = resolveRuntimeMcpAuthMode(config);
  if (gate.mode === 'staging_remote' || gate.mode === 'production_remote') return getStagingRemoteMcpAuth(config);
  return getLocalMcpAuth(config);
}

export const localMcpAudit = createRedactingAuditSink({ knownTools: ['find_best_time'] });

/** I2b-S2: the trusted client address of an /api/mcp request (or why there is none). */
export function localMcpClientAddress(state: LocalState, req: Request): { clientAddress: string | null; clientAddressProblem?: AddressUnresolvedReason } {
  const r = resolveClientAddressDetailed(fetchAddressRequest(req), state.addressSource);
  return r.kind === 'resolved' ? { clientAddress: r.address } : { clientAddress: null, clientAddressProblem: r.reason };
}

/** I2b-S8 (S3-6): the /api/mcp pre-auth dependencies that must match the AS (REL-01: limits and address tag too). */
export function localMcpPreAuthDeps(state: LocalState): { preAuthBucketHasher: BucketHasher; preAuthLimits: PreAuthLimits; addressTag: (addressRuleKey: string) => string } {
  return { preAuthBucketHasher: state.hashBucket, preAuthLimits: state.preAuthLimits, addressTag: state.addressTag };
}
