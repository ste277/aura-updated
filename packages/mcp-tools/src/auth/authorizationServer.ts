/// <reference path="./oidc-provider.d.ts" />
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import Provider, { errors, interactionPolicy, type InteractionDetails } from 'oidc-provider';
import { MCP_SCOPE, type AccessTokenVerifier, type DetailedAccessTokenVerifier } from '../http/remoteMcpHandler';
import { noopAuditSink, type McpAuditSink, type TokenRejectReason } from '../security/audit';
import { nodeAddressRequest, resolveClientAddressDetailed, type ClientAddressSource } from '../security/clientAddress';
import { isStoreUnavailableError, outsideRequestBudget, requestBudgetRemainingMs, runWithRequestBudget, StoreUnavailableError } from '../security/deadline';
import { grantAuthorizationItems, withConsentFinalization, type ConsentFinalizationHooks } from './consentFinalization';
import { buildPreAuthRules, type BucketHasher } from '../security/preAuthRules';
import type { McpRateLimiter } from '../security/rateLimit';
import { validateClientRegistry } from './clientPolicy';
import { CIMD_CACHE, CIMD_REWRITTEN_MAX_BYTES, CimdFetchError, cimdClientProblem, createCimdFetch, prepareCimdDocument, validateCimdRegistry, type CimdClient, type ResolvedCimdClient } from './cimd';
import { ephemeralOAuthKeys, type OAuthKeyMaterial } from './keys';
import { createMemoryAdapterStore } from './memoryAdapter';
import type { IssuedActivation, OAuthStore } from './oauthStore';

/**
 * AURA-MCP-02-I2a -- Aura OAuth authorization server foundation
 * (`oidc-provider` 9.13.3, D2 option A).
 *
 * Framework-free: `handle(req, res, path)` takes Node req/res, so the same
 * code runs under the Next Pages API mount (apps/web/pages/api/oauth) and
 * under a plain node:http server in tests.
 *
 * What it is (deliberately minimal for an MCP resource server):
 *   - Authorization Code + PKCE, S256 only, PKCE required for every client;
 *   - public clients (token_endpoint_auth_method "none"), statically
 *     registered by the caller, or (STG-01, D2) allowlisted Client ID
 *     Metadata Document clients (cimd.ts) -- never DCR;
 *   - RFC 8707 resource indicators: exactly one resource (the MCP URL),
 *     exactly one resource scope (`aura.planning.read`), opaque access
 *     tokens with a short TTL stored in the adapter, so revocation is
 *     immediate;
 *   - RFC 7009 revocation; RFC 9207 `iss` in authorization responses;
 *   - discovery at /.well-known/openid-configuration AND the RFC 8414 URL
 *     /.well-known/oauth-authorization-server (same document);
 *   - no refresh tokens, no userinfo, no end-session, no introspection, no
 *     registration, no device flow, no PAR, no DPoP, no dev interactions.
 *
 * Login reuses Aura's existing session: `resolveSessionUser(req)` is
 * injected (apps/web passes the existing `as_session` cookie verifier). The
 * server never sees a password or sign-in code. Consent is an explicit POST
 * protected by an HMAC CSRF token bound to (interaction uid, user id), an
 * Origin check and anti-framing headers.
 *
 * Identity binding (I2a-R1, F1): `oidc-provider` keeps its own login session
 * cookie. It is never trusted on its own. On EVERY authorization request the
 * login prompt re-checks that a current Aura session exists and names the
 * same user as the provider session; otherwise login is required again
 * (and `prompt=none` fails with login_required). Consent is also required on
 * every authorization request (`prompt=none` fails with consent_required),
 * so a previously authorized client can never obtain a code silently -- not
 * for another user, and not through an attacker-chosen PKCE challenge. A
 * stored grant is reused only if it belongs to the current account and
 * client.
 *
 * Only loopback peers may reach the authorization server (I2a-R1, F14).
 *
 * I2b additions (all opt-in; defaults keep the I2a behaviour):
 *   - durable, shared storage (`adapterStore`: postgresAdapter.ts) with
 *     atomic single-use codes and refresh tokens (F6);
 *   - configured signing / cookie keys with rotation (`keys`: keys.ts);
 *   - refresh tokens (`refreshTokens`): only for clients registered with
 *     `allow_refresh`, only when `offline_access` is requested and consented,
 *     always rotated, idle + absolute lifetime, replay revokes the grant;
 *   - pre-authentication throttling of every OAuth endpoint by trusted
 *     client address plus a global ceiling (`preAuth`, F5 / R1-L2). I2b-S2:
 *     addresses are bucketed IPv4 /32, IPv6 /64; a missing or invalid
 *     trusted address uses one shared bounded bucket and is audited
 *     (`oauth.address_unresolved`); the global ceiling is sharded with
 *     shard limits summing to exactly the ceiling (security/preAuthRules.ts);
 *   - I2b-S2 fail closed with 503: a limiter that cannot decide, or an
 *     OAuth state store that times out or errors, answers 503 (never 429,
 *     never a code or token);
 *   - ID tokens carry only a per-client pseudonymous `sub` (HMAC of client
 *     and user, keyed by the pairwise salt) -- never the Aura user id;
 *   - connected-assistant listing and disconnect (`listUserConnections`,
 *     `revokeUserClientGrants`), and a sign-in return URL.
 */

/** The slice of the Koa context the I2b-S4 issuance middleware uses. */
interface ProviderCtx {
  status: number;
  body: unknown;
  type: string;
  oidc?: { route?: string; entities?: unknown; params?: Record<string, unknown>; client?: { clientId?: string; redirectUris?: readonly string[] } };
  req: IncomingMessage;
  res: ServerResponse;
  response: { get(name: string): string };
  remove(name: string): void;
  set(name: string, value: string): void;
}

/** I2b-S12: the redirect statuses the provider uses for an authorization response. */
const AUTHORIZATION_REDIRECT_STATUSES: ReadonlySet<number> = new Set([302, 303]);

/**
 * AURA-MCP-02-I2b-S12 (S11 review R-P2-1): STRUCTURED validation of the
 * authorization-response redirect that carries a code -- no substring
 * matching. Valid only if ALL hold:
 *   - status 302 or 303;
 *   - `location` is an absolute URL whose origin and path are EXACTLY the
 *     registered callback's, with no userinfo and no fragment;
 *   - every query parameter registered on the callback is present with the
 *     same values (as a multiset);
 *   - exactly one `code` parameter, equal to the code; exactly one `state`
 *     equal to the requested state if one was requested, none otherwise; at
 *     most one `iss`, equal to the issuer (RFC 9207); nothing else;
 *   - the code occurs exactly ONCE in the whole location string (so it cannot
 *     also survive in the path, the fragment or another parameter).
 */
export function validateAuthorizationRedirect(x: { status: number; location: string; code: string; redirectUri: string; state?: string; issuer: string }): boolean {
  if (!AUTHORIZATION_REDIRECT_STATUSES.has(x.status) || typeof x.location !== 'string' || x.code.length === 0) return false;
  if (x.location.split(x.code).length - 1 !== 1) return false;
  let loc: URL;
  let reg: URL;
  try {
    loc = new URL(x.location);
    reg = new URL(x.redirectUri);
  } catch {
    return false;
  }
  if (loc.username || loc.password || loc.hash || x.location.includes('#')) return false;
  if (loc.origin !== reg.origin || loc.pathname !== reg.pathname) return false;
  const remaining = new Map<string, string[]>();
  for (const [k, v] of loc.searchParams) remaining.set(k, [...(remaining.get(k) ?? []), v]);
  const take = (k: string, v: string) => {
    const vals = remaining.get(k);
    const i = vals ? vals.indexOf(v) : -1;
    if (!vals || i < 0) return false;
    vals.splice(i, 1);
    if (vals.length === 0) remaining.delete(k);
    return true;
  };
  for (const [k, v] of reg.searchParams) if (!take(k, v)) return false; // registered parameters preserved
  if (!take('code', x.code)) return false;
  if (x.state !== undefined && !take('state', x.state)) return false;
  if (remaining.has('iss') && !take('iss', x.issuer)) return false;
  return remaining.size === 0; // no duplicate code / state / iss, nothing else
}

export interface AuraOAuthClient {
  client_id: string;
  redirect_uris: string[];
  /** Consent label. Chosen by Aura, never taken from the client. */
  label: string;
  /** I2b: may receive refresh tokens (also requires `refreshTokens.enabled` and consented offline_access). */
  allow_refresh?: boolean;
}

export interface RefreshTokenPolicy {
  enabled: boolean;
  /** Idle lifetime of each (rotated) refresh token, seconds (default 7 days). */
  ttlSeconds?: number;
  /** Absolute lifetime of the refresh-token chain from first issue, seconds (default 30 days). */
  absoluteLifetimeSeconds?: number;
}

export interface PreAuthThrottle {
  limiter: McpRateLimiter;
  /** Where the client address comes from (clientAddress.ts). */
  addressSource: ClientAddressSource;
  /** Requests per window per client address (default 120) and for all clients together (default 6000). */
  perAddress?: number;
  global?: number;
  /** Global ceiling shards (default: preAuthRules.defaultGlobalShards). */
  globalShards?: number;
  /** Test hook: shard selection (default: crypto random). */
  pickShard?: (shards: number) => number;
  /** I2b-S8 (S3-6): keyed hash for the address part of limiter keys (shared by every instance). */
  hashBucket?: BucketHasher;
}

export interface AuraConnection {
  grantId: string;
  clientId: string;
  /** Aura's label for the client (never client-supplied). */
  label: string;
  createdAt?: number;
}

export interface AuraOAuthServerOptions {
  /** Issuer (origin, no path), e.g. http://localhost:3000. */
  issuer: string;
  /** The only resource tokens can be issued for, e.g. http://localhost:3000/api/mcp. */
  resourceUrl: string;
  clients: readonly AuraOAuthClient[];
  /**
   * AURA-MCP-STG-01 (D2): allowlisted Client ID Metadata Document clients
   * (cimd.ts). Default none: CIMD is then disabled and not advertised. With
   * at least one, `clients` may be empty.
   */
  cimdClients?: readonly CimdClient[];
  /** Test hook: the metadata fetch (default: createCimdFetch over the allowlisted origins). */
  cimdFetch?: (input: string | URL, init?: { signal?: AbortSignal }) => Promise<Response>;
  /**
   * Resolves the signed-in Aura user from the request, or null when there is
   * no valid session. THROWS when the session cannot be verified (session
   * store unavailable): that is an outage (503, retry), never "signed out"
   * (I2-R1, 39246-03).
   */
  resolveSessionUser: (req: IncomingMessage) => Promise<{ userId: string } | null> | { userId: string } | null;
  /**
   * AURA-AUTH-SESSION-01-I2-R2 (Rev 4 B3): session-bound consent finalization
   * (consentFinalization.ts). When set, every consent saves a NEW grant,
   * finalizes it against the approving Aura session, and finishes the
   * interaction only after a confirmed finalization; and the provider's Grant
   * model returns only finalized grants. Aura's wiring always sets it
   * (apps/web/lib/mcpLocalOAuth.ts); package-only tests may omit it.
   */
  consentFinalization?: ConsentFinalizationHooks;
  /**
   * Where an unauthenticated user is sent to sign in. A function receives
   * the interaction path to return to (always an /oauth/interaction/ path).
   */
  signInUrl?: string | ((returnTo: string) => string);
  /**
   * Clients whose tokens the MCP resource accepts (client identity binding).
   * Defaults to every registered client.
   */
  resourceAllowedClientIds?: readonly string[];
  /** Access token lifetime in seconds (default 600). */
  accessTokenTtlSeconds?: number;
  audit?: McpAuditSink;
  /**
   * REL-01 (O-5): the platform's `waitUntil` (Vercel request context). The
   * code-activation COMMIT runs after the response is handed off; registering
   * it keeps a serverless instance from being frozen before the COMMIT and its
   * acknowledgement complete. Absent (local, tests): handle() still awaits it.
   * Must not throw; a throwing hook is ignored.
   */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Defaults to a fresh in-memory store (local/test only). */
  adapterStore?: OAuthStore;
  /** Defaults to fresh ephemeral keys (local/test only). */
  keys?: OAuthKeyMaterial;
  /** Default: no refresh tokens (I2a behaviour). */
  refreshTokens?: RefreshTokenPolicy;
  /** Default: none (local loopback only). */
  /**
   * I2b-S10: total time budget for the store calls of ONE request (after the
   * pre-auth throttle), ms (default 5000, 500..30000). Each store call is
   * also bounded by its own deadline; the budget caps their sum. The code
   * activation COMMIT after hand-off is bounded separately by the store.
   */
  requestBudgetMs?: number;
  preAuth?: PreAuthThrottle;
  /** Same-origin path of the connected-assistants page, linked from the consent page. */
  connectionsUrl?: string;
  /**
   * I2b ID-token policy. "disabled" (default): `openid` is removed from every request -- the MCP
   * flow is plain OAuth and needs no ID token, so none is issued. "pairwise":
   * ID tokens carry only a per-client pseudonymous `sub` (HMAC of client and
   * user, keyed by the pairwise salt); every client's redirect URIs must then
   * share one host (the pairwise sector).
   */
  idTokens?: 'disabled' | 'pairwise';
  /**
   * Accept requests whose TCP peer is not a loopback address. Default false:
   * a LAN peer of a local dev server gets 404 from every OAuth path.
   */
  allowNonLoopbackPeers?: boolean;
}

export interface AuraOAuthServer {
  provider: Provider;
  issuer: string;
  resourceUrl: string;
  /** Node request handler; `path` is the public path (e.g. /oauth/token). */
  handle(req: IncomingMessage, res: ServerResponse, path: string, search?: string): Promise<void>;
  /** Resource-server token verifier for remoteMcpHandler. */
  verifyAccessToken: AccessTokenVerifier;
  /** FIX-02: the same decision with the refusing gate (audit reason code only). */
  verifyAccessTokenDetailed: DetailedAccessTokenVerifier;
  /** Client identity binding for remoteMcpHandler. */
  isClientAllowed(clientId: string): boolean;
  /** Revokes every token of every grant a user holds for a client (disconnect). */
  revokeUserClientGrants(userId: string, clientId: string): Promise<number>;
  /** Assistants the user has connected (registered clients only). */
  listUserConnections(userId: string): Promise<AuraConnection[]>;
  adapterStore: OAuthStore;
}

export const OAUTH_ROUTES = {
  authorization: '/oauth/authorize',
  token: '/oauth/token',
  revocation: '/oauth/revoke',
  jwks: '/oauth/jwks',
} as const;
export const INTERACTION_PREFIX = '/oauth/interaction/';
const MAX_FORM_BYTES = 4096;
const LOOPBACK_PEERS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** True only for a loopback TCP peer address (as reported by the socket, not by headers). */
export function isLoopbackPeer(address: string | undefined): boolean {
  return typeof address === 'string' && LOOPBACK_PEERS.has(address);
}
const MAX_TOKEN_LENGTH = 512;
/**
 * AURA-MCP-STG-03-FIX-02 (F-4): oidc-provider names each model's storage
 * adapter after the model's JavaScript class name (`new Adapter(Model.name)`
 * in lib/models/base_model.js) and checks `kind` against it. A minifying
 * bundler that drops or mangles those class names (Next's App Router server
 * bundle did: every model became an anonymous class, name "") makes that copy
 * read and write rows under the wrong model name -- tokens issued by an intact
 * copy are then "not found" by the broken one. Refuse to build an
 * authorization server from such a copy: fail closed at construction rather
 * than refuse every token at run time.
 */
export const PROVIDER_STORE_MODELS = ['AccessToken', 'AuthorizationCode', 'RefreshToken', 'Grant', 'Session', 'Interaction', 'Client'] as const;
export function assertProviderModelNames(provider: unknown): void {
  const p = provider as Record<string, { name?: unknown } | undefined>;
  const wrong = PROVIDER_STORE_MODELS.filter((m) => p[m]?.name !== m);
  if (wrong.length) throw new Error(`oidc-provider model class names were altered by bundling (${wrong.join(', ')}); its store would use wrong model keys -- load oidc-provider unbundled`);
}

/** Session-binding fields oidc-provider sets on tokens but leaves out of its type definitions. */
interface SessionBoundFields {
  expiresWithSession?: boolean;
  sessionUid?: string;
}
interface SessionModelHost {
  Session: { findByUid(uid: string): Promise<{ accountId?: string; grantIdFor(clientId: string | undefined): string | undefined } | undefined> };
}
function noReason(reason: TokenRejectReason): { ok: false; reason: TokenRejectReason } {
  return { ok: false, reason };
}

function isOriginOnly(value: string): boolean {
  try {
    const u = new URL(value);
    return u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password && `${u.origin}` === value.replace(/\/$/, '');
  } catch {
    return false;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

const PAGE_HEADERS: Record<string, string> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  // STG-03-FIX-01 (F-3): `no-referrer` made browsers send `Origin: null` on the consent form POST
  // (Fetch: the request origin is serialised as "null" under no-referrer), so the strict Origin check
  // refused every real consent. `same-origin` sends the real Origin (and full Referer) only to Aura's
  // own origin and NO Referer at all to any other origin (the client callback included).
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
};

function sendPage(res: ServerResponse, status: number, title: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { ...PAGE_HEADERS, ...headers });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style></head><body>${body}</body></html>`);
}

const BODY_TIMED_OUT = Symbol('consent body not received within the deadline');

/**
 * Reads the url-encoded consent form (size limit MAX_FORM_BYTES, unchanged).
 * I2-R3 (39251-3): bounded by `waitMs`, what REMAINS of the request's own
 * budget (the consent POST's 2 000 ms deadline) -- no separate timeout. A
 * body not fully received in time yields BODY_TIMED_OUT.
 */
async function readForm(req: IncomingMessage, waitMs: number = Infinity): Promise<URLSearchParams | null | typeof BODY_TIMED_OUT> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return null;
  if (!(waitMs > 0)) return BODY_TIMED_OUT;
  const reading = (async () => {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_FORM_BYTES) return null;
      chunks.push(buf);
    }
    return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  })();
  reading.catch(() => undefined);
  if (!Number.isFinite(waitMs)) return reading;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<typeof BODY_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(BODY_TIMED_OUT), waitMs);
  });
  try {
    return await Promise.race([reading, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** I2-R2 (F2, approved): one consent-approval budget, and the least that must remain to attempt finalization. */
export const CONSENT_BUDGET_MS = 2000;
export const CONSENT_FINALIZE_MIN_MS = 300;

export function createAuraOAuthServer(options: AuraOAuthServerOptions): AuraOAuthServer {
  const issuer = options.issuer.replace(/\/$/, '');
  if (!isOriginOnly(issuer)) throw new TypeError('issuer must be an origin without a path');
  const resourceUrl = options.resourceUrl;
  if (new URL(resourceUrl).origin !== issuer) throw new TypeError('resourceUrl must share the issuer origin');
  const ttl = options.accessTokenTtlSeconds ?? 600;
  const audit = options.audit ?? noopAuditSink;
  const adapterStore: OAuthStore = options.adapterStore ?? createMemoryAdapterStore();
  // I2b: static registration policy (clientPolicy.ts); STG-01: plus allowlisted CIMD clients. Never DCR.
  const cimd = validateCimdRegistry(options.cimdClients ?? []);
  if (cimd.errors.length) throw new TypeError(`invalid CIMD client allowlist: ${cimd.errors.join('; ')}`);
  const cimdById: ReadonlyMap<string, CimdClient> = new Map(cimd.clients.map((c) => [c.client_id, c]));
  const registry = validateClientRegistry(options.clients, { allowEmpty: cimdById.size > 0 });
  if (registry.errors.length) throw new TypeError(`invalid OAuth client registry: ${registry.errors.join('; ')}`);
  const clientsById = new Map(options.clients.map((c) => [c.client_id, c]));
  /** Aura's own record of a client (static or allowlisted CIMD): label and refresh policy. */
  const auraClient = (clientId: string): { client_id: string; label: string; allow_refresh?: boolean } | undefined => clientsById.get(clientId) ?? cimdById.get(clientId);
  const resourceClients: ReadonlySet<string> = new Set(options.resourceAllowedClientIds ?? [...clientsById.keys(), ...cimdById.keys()]);
  const cimdOrigins: ReadonlySet<string> = new Set(cimd.clients.map((c) => new URL(c.client_id).origin));
  // Every outbound fetch the provider could make goes through this (fail closed when CIMD is off).
  const cimdFetch = options.cimdFetch ?? createCimdFetch({ allowedOrigins: cimdOrigins });

  // Keys: configured deployment secrets (keys.ts), or ephemeral per-process
  // keys for local development and tests. Never written or logged.
  const keys = options.keys ?? ephemeralOAuthKeys();
  // STG-03-FIX-01 (F-1): the provider's client metadata defaults to RS256; without an RS256 key every
  // client is refused at authorization time. Fail at construction instead (same rule as keys.ts).
  if (!keys.jwks.keys.some((k) => (k as Record<string, unknown>).alg === 'RS256')) throw new TypeError('signing keys must include at least one RS256 key');
  // The consent CSRF key derives from the first cookie key, so every
  // instance sharing the configured keys accepts the same CSRF tokens.
  const csrfKeys = keys.source === 'configured' ? keys.cookieKeys.map((k) => createHmac('sha256', k).update('aura-mcp-consent-csrf-v1').digest()) : [randomBytes(32)];
  const idTokens = options.idTokens ?? 'disabled';
  if (idTokens === 'pairwise') {
    if (cimdById.size > 0) throw new TypeError('idTokens "pairwise" is not supported with CIMD clients');
    for (const c of options.clients) {
      if (new Set(c.redirect_uris.map((u) => new URL(u).host)).size !== 1) throw new TypeError(`idTokens "pairwise" requires client ${c.client_id} redirect_uris to share one host`);
    }
  }
  const pairwiseSub = (clientId: string, accountId: string) => createHmac('sha256', keys.pairwiseSalt).update(`aura-mcp-sub-v1\0${clientId}\0${accountId}`).digest('base64url');

  const refresh = options.refreshTokens?.enabled === true;
  const refreshIdle = options.refreshTokens?.ttlSeconds ?? 7 * 24 * 3600;
  const refreshAbsolute = options.refreshTokens?.absoluteLifetimeSeconds ?? 30 * 24 * 3600;
  if (refresh && !(refreshIdle > 0 && refreshAbsolute >= refreshIdle)) throw new TypeError('refreshTokens: absoluteLifetimeSeconds must be >= ttlSeconds > 0');
  const refreshAllowed = (clientId: string) => refresh && auraClient(clientId)?.allow_refresh === true;

  // F1: never trust the provider's own login session on its own.
  // I2-R1 (39246-03): null = not signed in (invalid, missing or revoked
  // session); a resolver that THROWS could not verify the session, which is an
  // outage: it surfaces as StoreUnavailableError (503 + Retry-After), so an
  // unavailable session store never turns into a sign-in-required flow. Both
  // fail closed: nothing is granted or issued.
  async function currentAuraUser(req: IncomingMessage): Promise<{ userId: string } | null> {
    let user: { userId: string } | null;
    try {
      user = await options.resolveSessionUser(req);
    } catch (err) {
      if (isStoreUnavailableError(err)) throw err;
      throw new StoreUnavailableError('error');
    }
    return user && typeof user.userId === 'string' && user.userId.length > 0 ? user : null;
  }
  const { base: basePolicy, Check } = interactionPolicy;
  const policy = basePolicy();
  policy.get('login').checks.add(
    new Check('aura_session_binding', 'The Aura session does not match the authorization session', 'login_required', async (ctx: { req: IncomingMessage; oidc: { session?: { accountId?: string } } }) => {
      const user = await currentAuraUser(ctx.req);
      if (!user) return Check.REQUEST_PROMPT;
      return ctx.oidc.session?.accountId === user.userId ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT;
    }),
    0,
  );
  policy.get('consent').checks.add(
    new Check('aura_explicit_consent', 'Explicit consent is required for every authorization', 'consent_required', (ctx: { oidc: { result?: { consent?: unknown } } }) =>
      ctx.oidc.result?.consent ? Check.NO_NEED_TO_PROMPT : Check.REQUEST_PROMPT,
    ),
    0,
  );

  // Rev 4 B3: the provider sees only finalized grants (every Grant.find path).
  const providerStore = options.consentFinalization ? withConsentFinalization(adapterStore, options.consentFinalization) : adapterStore;
  const grantTtlSeconds = Math.max(30 * 24 * 3600, refreshAbsolute);
  const provider = new Provider(issuer, {
    adapter: providerStore.factory,
    clients: options.clients.map((c) => ({
      client_id: c.client_id,
      redirect_uris: c.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: refreshAllowed(c.client_id) ? ['authorization_code', 'refresh_token'] : ['authorization_code'],
      response_types: ['code'],
      // I2b-S11 (S10 review P2-2): codes are issued ONLY in a query redirect,
      // whose hand-off is verified at 'finish' (status + Location). form_post
      // and fragment are refused by the provider before any code exists.
      response_modes: ['query'],
      ...(idTokens === 'pairwise' ? { subject_type: 'pairwise' } : {}),
    })),
    ...(idTokens === 'pairwise'
      ? { subjectTypes: ['public', 'pairwise'], pairwiseIdentifier: async (_ctx: unknown, accountId: string, client: { clientId: string }) => pairwiseSub(client.clientId, accountId) }
      : {}),
    jwks: keys.jwks,
    cookies: { keys: keys.cookieKeys },
    fetch: async (input: string | URL, init?: { signal?: AbortSignal }) => {
      if (cimdById.size === 0) throw new TypeError('outbound fetch disabled');
      // Review P3-3: only an exact allowlisted client_id is ever fetched (no other fetch purpose).
      if (!cimdById.has(String(input))) throw new CimdFetchError('not an allowlisted client_id');
      const res = await cimdFetch(input, init);
      if (res.status !== 200) return res;
      // STG-01 R1/R3: external size limit, negotiation, internal size limit (prepareCimdDocument).
      const prepared = prepareCimdDocument(await res.text());
      if (!prepared.ok) throw new CimdFetchError(prepared.reason);
      return new Response(prepared.body, { status: 200, headers: res.headers });
    },
    // STG-01 R3 (P3-4): the provider sees only the re-serialised document (CIMD_REWRITTEN_MAX_BYTES);
    // the external download limit (CIMD_MAX_BYTES) is enforced before it, in the fetch.
    fetchResponseBodyLimits: { 'client_id metadata document': CIMD_REWRITTEN_MAX_BYTES, jwks_uri: 0, sector_identifier_uri: 0 },
    routes: OAUTH_ROUTES,
    responseTypes: ['code'],
    clientAuthMethods: ['none'],
    scopes: refresh ? ['openid', 'offline_access'] : ['openid'],
    claims: { openid: ['sub'] },
    pkce: { required: () => true },
    // No profile claims at all; `sub` is pairwise (pairwiseIdentifier) when ID tokens are enabled.
    findAccount: async (_ctx: unknown, id: string) => ({ accountId: id, claims: async () => ({ sub: id }) }),
    // Refresh-token policies are configured only when refresh is enabled, so
    // the default server advertises and supports authorization_code only.
    ...(refresh
      ? {
          issueRefreshToken: async (_ctx: unknown, client: { clientId: string; grantTypeAllowed(g: string): boolean }, code: { scopes: Set<string> }) =>
            refreshAllowed(client.clientId) && client.grantTypeAllowed('refresh_token') && code.scopes.has('offline_access'),
          // Public clients: every refresh token is single use (atomic consume, F6).
          rotateRefreshToken: true,
        }
      : {}),
    interactions: { policy, url: (_ctx: unknown, interaction: { uid: string }) => `${INTERACTION_PREFIX}${interaction.uid}` },
    // Reuse a stored grant only if it belongs to the current account and client
    // (the library would otherwise throw on a mismatch).
    loadExistingGrant: async (ctx: { oidc: { result?: { consent?: { grantId?: string } }; session: { accountId?: string; grantIdFor(clientId: string): string | undefined }; client: { clientId: string }; provider: Provider } }) => {
      const grantId = ctx.oidc.result?.consent?.grantId || ctx.oidc.session.grantIdFor(ctx.oidc.client.clientId);
      if (!grantId) return undefined;
      const grant = await ctx.oidc.provider.Grant.find(grantId);
      if (!grant || grant.accountId !== ctx.oidc.session.accountId || grant.clientId !== ctx.oidc.client.clientId) return undefined;
      return grant;
    },
    ttl: {
      AccessToken: ttl,
      IdToken: 300,
      AuthorizationCode: 60,
      Interaction: 600,
      Session: 3600,
      Grant: grantTtlSeconds,
      // Idle lifetime, capped by the absolute lifetime of the chain (iiat =
      // when the first refresh token of this grant was issued).
      RefreshToken: (_ctx: unknown, token: { iiat?: number }) => {
        const now = Math.floor(Date.now() / 1000);
        const remaining = (token.iiat ?? now) + refreshAbsolute - now;
        return Math.max(1, Math.min(refreshIdle, remaining));
      },
    },
    features: {
      devInteractions: { enabled: false },
      dPoP: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      userinfo: { enabled: false },
      introspection: { enabled: false },
      registration: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      // STG-01 (D2): only when clients are allowlisted. allowFetch: exact client_id; allowClient:
      // cimdClientProblem on every use (cached documents included).
      ...(cimdById.size > 0
        ? {
            clientIdMetadataDocument: {
              enabled: true,
              ack: 'draft-02',
              allowFetch: async (_ctx: unknown, clientId: string) => cimdById.has(clientId),
              allowClient: async (_ctx: unknown, client: ResolvedCimdClient) => cimdClientProblem(client, cimdById) === null,
              cacheDuration: { ...CIMD_CACHE },
            },
          }
        : {}),
      // RFC 7009: a client may revoke only its own tokens (others get a
      // silent 200, so token existence is not disclosed).
      revocation: { enabled: true, allowedPolicy: async (_ctx: unknown, client: { clientId: string }, token: { clientId?: string }) => token.clientId === client.clientId },
      resourceIndicators: {
        enabled: true,
        defaultResource: () => resourceUrl,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx: unknown, resourceIndicator: string) => {
          if (resourceIndicator !== resourceUrl) throw new errors.InvalidTarget();
          return { scope: MCP_SCOPE, audience: resourceUrl, accessTokenTTL: ttl, accessTokenFormat: 'opaque' };
        },
      },
    },
    // Error pages carry the OAuth error code only (no descriptions/stack).
    renderError: async (ctx: { type: string; body: string; status: number; set?: (k: string, v: string) => void }, out: { error?: string }) => {
      // I2-R1 (39246-03): an unavailable session or OAuth store is a retryable outage.
      if (ctx.status === 503) {
        ctx.set?.('retry-after', '1');
        ctx.type = 'html';
        ctx.body = '<!doctype html><meta charset="utf-8"><title>Temporarily unavailable</title><p>Aura is temporarily unavailable. Nothing was changed.</p><p>Try again in a moment.</p>';
        return;
      }
      const code = String(out.error ?? 'server_error');
      const hint =
        code === 'login_required' || code === 'consent_required' || code === 'interaction_required'
          ? 'Open Aura in this browser, sign in, and connect the assistant again.'
          : code === 'access_denied'
            ? 'The connection was not allowed. You can start again from your assistant.'
            : 'Return to your assistant and start connecting again.';
      ctx.type = 'html';
      ctx.body = `<!doctype html><meta charset="utf-8"><title>Authorization error</title><p>Authorization failed: ${escapeHtml(code)}</p><p>${hint}</p>`;
    },
  });
  // FIX-02 (F-4): the store is keyed by these names (see assertProviderModelNames).
  assertProviderModelNames(provider);

  // Audit hooks: ids and error codes only.
  provider.on('grant.success', (ctx: { oidc?: { params?: { grant_type?: string }; client?: { clientId?: string }; entities?: { AccessToken?: { accountId?: string } } } }) =>
    audit({
      event: ctx.oidc?.params?.grant_type === 'refresh_token' ? 'oauth.token_refreshed' : 'oauth.token_issued',
      outcome: 'ok',
      clientId: ctx.oidc?.client?.clientId,
      userId: ctx.oidc?.entities?.AccessToken?.accountId,
    }),
  );
  provider.on('grant.error', (ctx: { oidc?: { client?: { clientId?: string } } }, err: { error?: string; error_description?: string; message?: string }) => {
    // Code / refresh-token reuse (library check or lost atomic consume): the grant is revoked.
    const e = err as { error?: string; error_detail?: string; error_description?: string; message?: string };
    const replay = e?.error === 'invalid_grant' && /already (consumed|used)/.test(`${e?.error_detail ?? ''} ${e?.message ?? ''}`);
    audit(replay
      ? { event: 'oauth.replay_detected', outcome: 'grant_revoked', clientId: ctx.oidc?.client?.clientId, errorCode: err?.error }
      : { event: 'oauth.error', outcome: 'token_error', clientId: ctx.oidc?.client?.clientId, errorCode: err?.error });
  });
  provider.on('authorization.error', (ctx: { oidc?: { client?: { clientId?: string } } }, err: { error?: string }) =>
    audit({ event: 'oauth.error', outcome: 'authorization_error', clientId: ctx.oidc?.client?.clientId, errorCode: err?.error }),
  );
  provider.on('access_token.destroyed', (token: { clientId?: string; accountId?: string }) =>
    audit({ event: 'oauth.token_revoked', outcome: 'ok', clientId: token?.clientId, userId: token?.accountId }),
  );
  provider.on('revocation.error', (ctx: { oidc?: { client?: { clientId?: string } } }, err: { error?: string }) =>
    audit({ event: 'oauth.error', outcome: 'revocation_error', clientId: ctx.oidc?.client?.clientId, errorCode: err?.error }),
  );
  provider.on('server_error', (_ctx: unknown, err: unknown) => {
    audit({ event: 'oauth.error', outcome: isStoreUnavailableError(err) ? 'store_unavailable' : 'server_error', errorCode: err instanceof Error ? err.name : 'Error' });
  });

  /**
   * I2b-S4 / S10 (S3-1): authorization-code issuance is fail-closed by
   * database state, on every instance, with no write needed on failure.
   *
   * `oidc-provider` writes the code (the store makes it PENDING: not
   * findable, not consumable), sets the redirect, saves the session, and
   * Koa writes the response only after this outermost middleware returns.
   * For a code created by this request (any route but the token endpoint):
   *   1. It is deliverable only if the final response is < 400, actually
   *      carries the code in its redirect Location (I2b-S11: the only
   *      response mode offered is query; a body-carried code is never
   *      deliverable), headers are not yet
   *      sent and the client is still connected. Otherwise the code is
   *      never sent and stays pending.
   *   2. Before the response is written, `beginIssuedActivation` runs the
   *      activation UPDATE in a transaction that is NOT committed (it also
   *      proves the live pending row exists; if not, 503 and nothing sent).
   *   3. The response is written. Only when it has been COMPLETELY handed
   *      to the runtime (`finish`) with the same < 400 status that still
   *      carries the code is the activation COMMITTED: the code is "issued".
   *      Any other outcome -- close before finish (disconnect, partial
   *      write), a response Koa replaced with an error, a hand-off that
   *      never comes, a crash or freeze of this process, an unreachable
   *      database -- ABANDONS it: the transaction is never committed and the
   *      database rolls it back, so the code stays pending on every
   *      instance. Nothing depends on instance memory, a deny list or a
   *      revocation write that could fail in the same outage.
   *
   * What is and is not claimed:
   *   - "issued" means handed to the runtime, not received: hand-off cannot
   *     prove receipt (no atomicity between persistence and HTTP delivery
   *     is claimed). An issued code the client never received stays
   *     redeemable only with its PKCE verifier, once, until its 60 s TTL.
   *   - A partial write may have put code bytes on the wire; such a code is
   *     abandoned (pending), so it cannot be redeemed anywhere.
   *   - The COMMIT itself can be lost after hand-off ('unknown'): the code
   *     is then either redeemable (issued) or pending (the client's
   *     redemption fails, fail-closed). Both are safe.
   * Every response >= 400 loses its Location header. No code value is logged.
   */
  const connectionGone = (ctx: ProviderCtx) => ctx.res.destroyed === true || ctx.req.socket?.destroyed === true;
  /** Per response: settles once the activation of its code is committed or abandoned (handle() awaits it). */
  const issuance = new WeakMap<ServerResponse, Promise<void>>();
  const unavailable = (ctx: ProviderCtx) => {
    if (ctx.res.headersSent) return; // nothing can be changed; the code stays pending (never activated)
    ctx.remove('Location');
    ctx.status = 503;
    ctx.set('cache-control', 'no-store');
    ctx.set('retry-after', '1');
    ctx.type = 'json';
    ctx.body = JSON.stringify({ error: 'temporarily_unavailable' });
  };

  provider.use(async (ctx: ProviderCtx, next: () => Promise<void>) => {
    await next();
    let code: string | undefined;
    try {
      const ac = ctx.oidc?.route !== 'token' ? (ctx.oidc?.entities as { AuthorizationCode?: { jti?: string } } | undefined)?.AuthorizationCode : undefined;
      code = typeof ac?.jti === 'string' ? ac.jti : undefined;
    } catch {
      code = undefined;
    }
    if (code) {
      const location = String(ctx.response.get('Location') ?? '');
      const body = typeof ctx.body === 'string' ? ctx.body : '';
      // Any trace of the code anywhere: an undeliverable response is scrubbed (503).
      const carries = location.includes(code) || body.includes(code);
      // I2b-S12 (R-P2-1): deliverable only as a structurally valid query-mode
      // redirect to a callback REGISTERED for this client (S11: query mode only).
      const params = ctx.oidc?.params ?? {};
      const redirectUri = typeof params.redirect_uri === 'string' ? params.redirect_uri : '';
      const clientId = ctx.oidc?.client?.clientId;
      const registered =
        options.clients.some((c) => c.client_id === clientId && c.redirect_uris.includes(redirectUri)) ||
        // STG-01: a CIMD client's callbacks are those of its policy-checked document (cimdClientProblem).
        (typeof clientId === 'string' && cimdById.has(clientId) && (ctx.oidc?.client?.redirectUris ?? []).includes(redirectUri));
      const state = typeof params.state === 'string' ? params.state : undefined;
      const validRedirect = registered && validateAuthorizationRedirect({ status: ctx.status, location, code, redirectUri, state, issuer });
      const deliverable = validRedirect && !connectionGone(ctx) && !ctx.res.headersSent;
      let activation: IssuedActivation | null = null;
      let ready = !adapterStore.beginIssuedActivation; // stores without pending codes write them active
      if (deliverable && adapterStore.beginIssuedActivation) {
        try {
          activation = await adapterStore.beginIssuedActivation('AuthorizationCode', code);
        } catch {
          activation = null; // store unavailable: nothing was written, the code stays pending
        }
        ready = activation !== null;
      }
      if (deliverable && ready && connectionGone(ctx)) {
        // The client left during activation: nothing is sent.
        activation?.abort();
        audit({ event: 'oauth.error', outcome: 'not_delivered', errorCode: 'CodeDeliveryAbandoned' });
        ctx.remove('Location');
        ctx.status = 503;
        ctx.body = '';
      } else if (deliverable && !ready) {
        audit({ event: 'oauth.error', outcome: 'store_unavailable', errorCode: 'CodeActivationFailed' });
        unavailable(ctx);
      } else if (!deliverable) {
        // Never sent (error response, no code in it, or client gone): pending forever.
        if (carries) unavailable(ctx);
      } else if (activation) {
        const held = activation;
        const res = ctx.res;
        const status = ctx.status;
        // The exact redirect validated above: the hand-off must match it byte for byte.
        const validatedLocation = location;
        const issuedCode = code;
        const pending = new Promise<void>((resolve) => {
            let done = false;
            const settle = () => {
              if (done) return;
              done = true;
              clearTimeout(backstop);
              resolve();
            };
            const abandon = () => {
              held.abort();
              audit({ event: 'oauth.error', outcome: 'not_delivered', errorCode: 'CodeDeliveryAbandoned' });
              settle();
            };
            // Backstop only: a hand-off that never comes is abandoned (the store aborts it too).
            const backstop = setTimeout(abandon, 10_000);
            (backstop as { unref?: () => void }).unref?.();
            res.once('finish', () => {
              // I2b-S12 (R-P2-1): the FINISHED response must be exactly the validated
              // redirect -- same status, byte-identical Location.
              const intact = res.statusCode === status && String(res.getHeader('location') ?? '') === validatedLocation;
              if (!intact) return abandon(); // replaced (e.g. Koa error handler): never committed
              // The request budget does not apply: the response is already out.
              outsideRequestBudget(async () => {
                const outcome = await held.commit();
                if (outcome === 'committed') return;
                if (outcome === 'unknown' && adapterStore.confirmIssuedActivation) {
                  // REL-01 (O-5): the acknowledgement was not confirmed in time (e.g. the instance was
                  // frozen across it). Read the row back: only a CONFIRMED active or redeemed code is
                  // reported as a delayed acknowledgement; anything else stays a genuine failure.
                  const state = await adapterStore.confirmIssuedActivation('AuthorizationCode', issuedCode).catch(() => 'unreadable' as const);
                  if (state === 'active' || state === 'consumed') {
                    audit({ event: 'oauth.code_activation', outcome: 'ack_delayed_confirmed', errorCode: 'CodeActivationAckDelayed' });
                    return;
                  }
                }
                audit({ event: 'oauth.error', outcome: 'store_unavailable', errorCode: outcome === 'unknown' ? 'CodeActivationUnconfirmed' : 'CodeActivationNotCommitted' });
              }).then(settle, settle);
            });
            res.once('close', () => {
              if (!res.writableFinished) abandon(); // disconnect / partial write: never committed
            });
          });
        issuance.set(res, pending);
        // REL-01 (O-5): registered BEFORE the response is written, so the platform keeps the
        // instance alive until the activation is committed or abandoned (bounded by the store).
        if (options.waitUntil) {
          try {
            options.waitUntil(pending);
          } catch {
            // A platform hook failure never changes the response; handle() still awaits it.
          }
        }
      }
    }
    if (ctx.status >= 400) ctx.remove('Location');
    // I2b-S11 (P2-2): discovery advertises only the response mode Aura issues codes in.
    if (ctx.oidc?.route === 'discovery' && ctx.body && typeof ctx.body === 'object') (ctx.body as Record<string, unknown>).response_modes_supported = ['query'];
  });

  /**
   * I2b-S8 (I2b-R-3): request-origin pinning. `oidc-provider` builds every
   * absolute URL it emits (discovery endpoints, jwks_uri, the interaction
   * resume redirect) from Koa's `ctx.href`, i.e. from the request's Host
   * header -- client-controlled, and behind a TLS-terminating edge also on
   * the wrong scheme. Before the provider (or the interaction pages) see a
   * request, its origin is overwritten from the CONFIGURED issuer, and every
   * forwarded-origin header is replaced, so no client-supplied Host,
   * X-Forwarded-Host/-Proto/-Port, Forwarded or X-Forwarded-For value can
   * influence the issuer, an endpoint URL, a redirect, the resource identity
   * or cookie security. (The issuer and resource themselves already come
   * only from configuration.) Pre-auth address resolution runs before this
   * and reads only its configured source.
   */
  const requestBudgetMs = options.requestBudgetMs ?? 5000;
  if (!Number.isInteger(requestBudgetMs) || requestBudgetMs < 500 || requestBudgetMs > 30_000) throw new TypeError('requestBudgetMs must be an integer between 500 and 30000');
  const issuerUrl = new URL(issuer);
  provider.proxy = true;
  const ORIGIN_HEADERS = ['host', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-for', 'forwarded'];
  function pinRequestOrigin(req: IncomingMessage): void {
    for (const h of ORIGIN_HEADERS) delete req.headers[h];
    req.headers.host = issuerUrl.host;
    req.headers['x-forwarded-host'] = issuerUrl.host;
    req.headers['x-forwarded-proto'] = issuerUrl.protocol.replace(/:$/, '');
  }

  const providerCallback = provider.callback();
  const csrfWith = (key: Buffer, uid: string, userId: string) => createHmac('sha256', key).update(`${uid}\0${userId}`).digest('base64url');
  // New tokens use the first key; tokens made with any configured key verify (key rotation).
  const csrfFor = (uid: string, userId: string) => csrfWith(csrfKeys[0], uid, userId);
  const csrfValid = (presented: string, uid: string, userId: string) =>
    csrfKeys.some((k) => {
      const expected = csrfWith(k, uid, userId);
      return presented.length === expected.length && timingSafeEqual(Buffer.from(presented), Buffer.from(expected));
    });

  async function finish(req: IncomingMessage, res: ServerResponse, result: Record<string, unknown>): Promise<void> {
    const redirectTo = await provider.interactionResult(req, res, result, { mergeWithLastSubmission: false });
    res.writeHead(303, { location: redirectTo, 'cache-control': 'no-store' });
    res.end();
  }

  /**
   * F1: the provider session belongs to a different Aura user than the one
   * signed in now (sign-out + sign-in, or an account switch). Destroy that
   * provider session -- in the store, so it is unusable even if the browser
   * keeps the cookie, and by expiring its cookies -- then restart the same,
   * already validated authorization request so the current user logs in
   * fresh. (The library's own account-switch path needs RP-initiated logout,
   * which is deliberately disabled.)
   */
  async function resetProviderSessionAndRestart(req: IncomingMessage, res: ServerResponse, details: InteractionDetails): Promise<void> {
    const sessionCookie = provider.cookieName('session');
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === sessionCookie) {
        const jti = decodeURIComponent(part.slice(i + 1).trim());
        if (jti) await new adapterStore.factory('Session').destroy(jti);
      }
    }
    const expired = 'Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax';
    const restart = new URLSearchParams();
    for (const [k, v] of Object.entries(details.params)) if (typeof v === 'string') restart.set(k, v);
    audit({ event: 'oauth.error', outcome: 'provider_session_reset', clientId: String(details.params.client_id ?? '') });
    res.writeHead(303, {
      location: `${OAUTH_ROUTES.authorization}?${restart}`,
      'cache-control': 'no-store',
      'set-cookie': [`${sessionCookie}=; ${expired}`, `${sessionCookie}.sig=; ${expired}`],
    });
    res.end();
  }

  /**
   * A NEW grant with exactly the allowlisted scopes this request asked for.
   * Rev 4 B3 (I2-R2): never reuses or extends an existing grant -- a
   * finalized grant is immutable, so an incomplete consent can never widen a
   * completed authorization. Returns its id and canonical authorization items.
   */
  async function saveNewGrant(details: InteractionDetails, userId: string): Promise<{ grantId: string; authorization: string[] }> {
    const clientId = String(details.params.client_id);
    const grant = new provider.Grant({ accountId: userId, clientId });
    // Always (re)state the allowlisted scopes this request asked for.
    const requested = String(details.params.scope ?? '').split(' ');
    if (requested.includes(MCP_SCOPE)) grant.addResourceScope(resourceUrl, MCP_SCOPE);
    if (requested.includes('openid')) grant.addOIDCScope('openid');
    if (requested.includes('offline_access') && refreshAllowed(clientId)) grant.addOIDCScope('offline_access');
    const d = details.prompt.details as { missingOIDCScope?: string[]; missingResourceScopes?: Record<string, string[]> };
    const oidc = (d.missingOIDCScope ?? []).filter((s) => s === 'openid' || (s === 'offline_access' && refreshAllowed(clientId)));
    if (oidc.length) grant.addOIDCScope(oidc.join(' '));
    for (const [resource, scopes] of Object.entries(d.missingResourceScopes ?? {})) {
      const allowed = scopes.filter((s) => s === MCP_SCOPE);
      if (resource === resourceUrl && allowed.length) grant.addResourceScope(resource, allowed.join(' '));
    }
    const authorization = grantAuthorizationItems(grant as unknown as { openid?: unknown; resources?: unknown; rar?: unknown });
    if (!authorization || authorization.length === 0) throw new TypeError('consent produced no bindable authorization');
    const grantId = await grant.save();
    return { grantId, authorization };
  }

  async function handleInteraction(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const rest = path.slice(INTERACTION_PREFIX.length);
    const parts = rest.split('/');
    if (parts.length > 2 || !parts[0]) return sendPage(res, 404, 'Not found', '<h1>Not found</h1>');
    const [uid, action] = parts;
    let details: InteractionDetails;
    try {
      details = await provider.interactionDetails(req, res);
    } catch (err) {
      // I2b-S8 (S3-3): an unavailable store is an outage (503), not an expired request.
      if (isStoreUnavailableError(err)) throw err;
      return sendPage(res, 400, 'Request expired', '<h1>This request has expired</h1><p>Return to the assistant and start connecting again.</p>');
    }
    if (details.uid !== uid) return sendPage(res, 400, 'Request expired', '<h1>This connection request is no longer valid</h1><p>Return to your assistant and start connecting again.</p>');

    let user: { userId: string } | null;
    try {
      user = await currentAuraUser(req);
    } catch (err) {
      if (!isStoreUnavailableError(err)) throw err;
      // I2-R1 (39246-03): an outage, not "signed out" -- never the sign-in page.
      audit({ event: 'oauth.error', outcome: 'store_unavailable', errorCode: 'SessionUnavailable' });
      return sendPage(res, 503, 'Temporarily unavailable', '<h1>Aura is temporarily unavailable</h1><p>Your sign-in could not be checked just now. Nothing was changed. Try again in a moment.</p>', { 'retry-after': '1' });
    }
    if (!user) {
      if (req.method === 'POST') return sendPage(res, 401, 'Sign in required', '<h1>Sign in required</h1>');
      const returnTo = `${INTERACTION_PREFIX}${encodeURIComponent(uid)}`;
      const target = typeof options.signInUrl === 'function' ? options.signInUrl(returnTo) : (options.signInUrl ?? '/');
      const signIn = escapeHtml(target);
      return sendPage(res, 401, 'Sign in to Aura', `<h1>Sign in to Aura</h1><p>Sign in to Aura in this browser to continue connecting. You will come back here afterwards.</p><p><a href="${signIn}">Sign in</a></p>`);
    }

    // A provider session for a different Aura user must never be reused.
    const accountChanged = !!details.session?.accountId && details.session.accountId !== user.userId;

    if (details.prompt.name === 'login') {
      // Login is the existing Aura session; nothing new is collected here.
      if (req.method !== 'GET' || action) return sendPage(res, 405, 'Invalid request', '<h1>Invalid request</h1>');
      if (accountChanged) return resetProviderSessionAndRestart(req, res, details);
      // Transient provider session: it never outlives the browser session,
      // and it is re-bound to the Aura session on every request anyway.
      return finish(req, res, { login: { accountId: user.userId, remember: false } });
    }

    if (details.prompt.name !== 'consent') return finish(req, res, { error: 'access_denied' });

    const client = auraClient(String(details.params.client_id));
    if (!client) return finish(req, res, { error: 'unauthorized_client' });

    if (req.method === 'GET' && !action) {
      if (accountChanged) return resetProviderSessionAndRestart(req, res, details);
      const csrf = csrfFor(uid, user.userId);
      const base = `${INTERACTION_PREFIX}${encodeURIComponent(uid)}`;
      const stays = String(details.params.scope ?? '').split(' ').includes('offline_access') && refreshAllowed(client.client_id);
      // REL-01 (O-7): say how long access lasts, when the assistant asks again, and that signing
      // out of Aura does not disconnect it (only Disconnect does). No behaviour change.
      const duration = stays
        ? `<p>It will stay connected for up to ${Math.round(refreshAbsolute / 86400)} days, unless you disconnect it sooner.</p>`
        : `<p>Each access lasts up to ${Math.max(1, Math.round(ttl / 60))} minutes. After that, the assistant asks you to connect again: sign in to Aura and approve, as now.</p>`;
      const semantics =
        '<p>Signing out of Aura does <strong>not</strong> disconnect it. If a different Aura account later connects an assistant in this browser, this connection ends and the assistant will ask you to connect again.</p>';
      const manage = options.connectionsUrl
        ? `<p>To stop access immediately, disconnect it in <a href="${escapeHtml(options.connectionsUrl)}">Connected assistants</a>.</p>`
        : '';
      return sendPage(
        res,
        200,
        'Connect to Aura',
        `<h1>Connect ${escapeHtml(client.label)} to Aura?</h1>
<p>It will be able to <strong>find suitable times for activities</strong> using Aura's timing search (read-only). It cannot change anything in your Aura account.</p>
${duration}${semantics}${manage}
<form method="post" action="${base}/confirm"><input type="hidden" name="csrf" value="${csrf}"><button type="submit">Allow</button></form>
<form method="post" action="${base}/abort"><input type="hidden" name="csrf" value="${csrf}"><button type="submit">Deny</button></form>`,
      );
    }

    if (req.method !== 'POST' || (action !== 'confirm' && action !== 'abort')) return sendPage(res, 405, 'Invalid request', '<h1>Invalid request</h1>');
    // STG-03-FIX-01 (F-3): the consent POST must carry EXACTLY the issuer origin. A missing Origin,
    // `null` (opaque origins, no-referrer documents, sandboxed frames) or any foreign origin is refused
    // before the body is read. The CSRF token, session binding and interaction binding still apply.
    const origin = req.headers.origin;
    if (origin !== issuer) return sendPage(res, 403, 'Forbidden', '<h1>Forbidden</h1>');
    const form = await readForm(req, requestBudgetRemainingMs());
    // I2-R4 (39254): the absolute monotonic deadline is authoritative, not the body-read timer (a
    // stalled event loop runs it late). Recheck it after the body completed, before any form use.
    if (form === BODY_TIMED_OUT || !(requestBudgetRemainingMs() > 0)) {
      // I2-R3: the body did not arrive inside the consent deadline. Answer 503 and close the
      // connection, so a late body is never read or processed; nothing has been written.
      audit({ event: 'oauth.error', outcome: 'store_unavailable', clientId: client.client_id, errorCode: 'ConsentBodyDeadline' });
      res.once('finish', () => req.socket?.destroy());
      return sendPage(res, 503, 'Temporarily unavailable', '<h1>Aura is temporarily unavailable</h1><p>The connection was not completed. Try again in a moment.</p>', { 'retry-after': '1', connection: 'close' });
    }
    const presented = form?.get('csrf') ?? '';
    if (!csrfValid(presented, uid, user.userId)) return sendPage(res, 403, 'Forbidden', '<h1>Forbidden</h1>');
    if (accountChanged) return finish(req, res, { error: 'login_required', error_description: 'The signed-in account changed.' });

    if (action === 'abort') {
      audit({ event: 'oauth.grant', outcome: 'denied', clientId: client.client_id, userId: user.userId });
      return finish(req, res, { error: 'access_denied', error_description: 'The user denied access.' });
    }
    // Rev 4 B3 (I2-R2): save a NEW grant -> finalize it against the live Aura
    // session (the linearization point, in the Aura database) -> finish the
    // interaction ONLY after a confirmed finalization, all inside the one
    // consent budget (CONSENT_BUDGET_MS, started before the session check).
    // Anything else answers without finishing: an unfinalized grant is never
    // usable, so a late grant commit after logout authorizes nothing.
    const unavailable = (errorCode: string) => {
      audit({ event: 'oauth.error', outcome: 'store_unavailable', clientId: client.client_id, errorCode });
      return sendPage(res, 503, 'Temporarily unavailable', '<h1>Aura is temporarily unavailable</h1><p>The connection was not completed. Try again in a moment.</p>', { 'retry-after': '1' });
    };
    let grantId: string;
    try {
      const saved = await saveNewGrant(details, user.userId);
      grantId = saved.grantId;
      if (options.consentFinalization) {
        if (requestBudgetRemainingMs() < CONSENT_FINALIZE_MIN_MS) return unavailable('ConsentBudgetExhausted');
        const outcome = await options.consentFinalization.finalize({ req, grantId, accountId: user.userId, clientId: client.client_id, authorization: saved.authorization, grantLifetimeSeconds: grantTtlSeconds });
        if (outcome !== 'finalized') {
          audit({ event: 'oauth.grant', outcome: 'denied', clientId: client.client_id, userId: user.userId });
          return sendPage(res, 401, 'Sign in required', '<h1>Sign in required</h1>');
        }
        // A finalization confirmed only after the budget ran out finishes nothing.
        if (!(requestBudgetRemainingMs() > 0)) return unavailable('ConsentBudgetExhausted');
      }
    } catch (err) {
      if (!isStoreUnavailableError(err)) throw err;
      // I2-R1 (39246-03) / I2-R2: the grant save or the finalization could not be confirmed -- 503, not sign-in.
      return unavailable(err.name);
    }
    audit({ event: 'oauth.grant', outcome: 'ok', clientId: client.client_id, userId: user.userId });
    try {
      return await finish(req, res, { consent: { grantId } });
    } catch (err) {
      if (!isStoreUnavailableError(err) || res.headersSent) throw err;
      return unavailable(err.name);
    }
  }

  /**
   * The library keeps `offline_access` only when `prompt` includes `consent`
   * (an OIDC rule). Aura requires explicit consent on EVERY authorization
   * anyway (aura_explicit_consent), so for refresh-capable requests that rule
   * is made explicit. `prompt=none` is left alone, so it still fails.
   */
  function authorizationSearch(providerPath: string, search: string): string {
    if (providerPath !== OAUTH_ROUTES.authorization || !search) return search;
    const q = new URLSearchParams(search.slice(1));
    let scopes = String(q.get('scope') ?? '').split(' ').filter(Boolean);
    let changed = false;
    // ID tokens disabled: `openid` is removed, so the grant is narrower and
    // no ID token can be issued (RFC 6749 s3.3 allows a narrower scope).
    if (idTokens === 'disabled' && scopes.includes('openid')) {
      scopes = scopes.filter((s) => s !== 'openid');
      q.set('scope', scopes.join(' '));
      changed = true;
    }
    if (refresh && scopes.includes('offline_access')) {
      const prompts = String(q.get('prompt') ?? '').split(' ').filter(Boolean);
      if (!prompts.includes('none') && !prompts.includes('consent')) {
        q.set('prompt', [...prompts, 'consent'].join(' '));
        changed = true;
      }
    }
    return changed ? `?${q}` : search;
  }

  /** Returns the refusal (429 throttled, 503 limiter unavailable) when the request must not proceed, else null. */
  async function preAuthThrottled(req: IncomingMessage): Promise<{ status: 429 | 503; retryAfter: number } | null> {
    const pre = options.preAuth as PreAuthThrottle;
    const resolved = resolveClientAddressDetailed(nodeAddressRequest(req as never), pre.addressSource);
    // I2b-S2: no usable trusted address -> the shared bounded bucket, audited (never the value).
    if (resolved.kind === 'unresolved' && resolved.reason !== 'no_source') audit({ event: 'oauth.address_unresolved', outcome: 'unresolved', errorCode: resolved.reason });
    const rules = buildPreAuthRules(
      'preauth-as',
      resolved.kind === 'resolved' ? resolved.address : null,
      { perAddress: pre.perAddress ?? 120, global: pre.global ?? 6000, globalShards: pre.globalShards },
      pre.pickShard,
      pre.hashBucket,
    );
    const decision = await pre.limiter.check(rules);
    if (decision.allowed) return null;
    if (decision.limitedBy === 'unavailable') {
      audit({ event: 'oauth.throttled', outcome: 'limiter_unavailable', limitedBy: 'unavailable', cause: decision.cause });
      return { status: 503, retryAfter: 1 };
    }
    audit({ event: 'oauth.throttled', outcome: 'preauth_throttled', limitedBy: decision.limitedBy });
    return { status: 429, retryAfter: Math.max(1, decision.retryAfterSeconds) };
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string, search = ''): Promise<void> {
    try {
      if (!options.allowNonLoopbackPeers && !isLoopbackPeer(req.socket?.remoteAddress)) {
        res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
        res.end('Not Found');
        return;
      }
      // F5: throttle every unauthenticated OAuth request before any work.
      if (options.preAuth) {
        const throttled = await preAuthThrottled(req);
        if (throttled !== null) {
          res.writeHead(throttled.status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'retry-after': String(throttled.retryAfter) });
          res.end(JSON.stringify({ error: throttled.status === 503 ? 'temporarily_unavailable' : 'rate_limited' }));
          return;
        }
      }
      pinRequestOrigin(req);
      // I2b-S10: every store call of this request shares ONE budget (requestBudgetMs).
      // I2-R2 (F2): a consent POST gets the shorter consent budget, which starts
      // here -- before its session verification -- and covers pool acquisition,
      // the grant save, the finalization and the interaction completion.
      const consentPost = path.startsWith(INTERACTION_PREFIX) && req.method === 'POST';
      await runWithRequestBudget(consentPost ? Math.min(CONSENT_BUDGET_MS, requestBudgetMs) : requestBudgetMs, async () => {
        if (path.startsWith(INTERACTION_PREFIX)) {
          await handleInteraction(req, res, path);
          return;
        }
        // RFC 8414 discovery is served from the same document as OIDC discovery.
        const providerPath = path === '/.well-known/oauth-authorization-server' ? '/.well-known/openid-configuration' : path;
        req.url = `${providerPath}${authorizationSearch(providerPath, search)}`;
        await new Promise<void>((resolve) => {
          res.once('finish', resolve);
          res.once('close', resolve);
          providerCallback(req, res);
        });
      });
      // I2b-S10: stay alive until this response's code is committed or abandoned
      // (bounded: activation hold + COMMIT bound in the store).
      await issuance.get(res);
    } catch (err) {
      // I2b-S2: an unavailable OAuth state store is a 503; nothing was issued.
      const unavailable = isStoreUnavailableError(err);
      audit({ event: 'oauth.error', outcome: unavailable ? 'store_unavailable' : 'server_error', errorCode: err instanceof Error ? err.name : 'Error' });
      if (!res.headersSent) {
        // I2b-S4 (S3-1): never let a prepared success redirect out with an error.
        res.removeHeader('location');
        res.writeHead(unavailable ? 503 : 500, { 'content-type': 'application/json', 'cache-control': 'no-store', ...(unavailable ? { 'retry-after': '1' } : {}) });
        res.end(JSON.stringify({ error: unavailable ? 'temporarily_unavailable' : 'server_error' }));
      }
    }
  }

  /**
   * FIX-02: one gate per refusal reason, in the library's own order. The
   * session-binding gate is oidc-provider's checkSessionBinding
   * (models/token_helpers.js) stated explicitly -- same lookup, same three
   * conditions -- so a refusal can say which condition failed. Nothing is
   * relaxed: every check that refused a token before still refuses it.
   */
  const verifyAccessTokenDetailed: DetailedAccessTokenVerifier = async (token, resource) => {
    if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return noReason('token_malformed');
    if (resource !== resourceUrl) return noReason('resource_mismatch');
    // The library's checkSessionBinding is skipped here only because the next block applies it verbatim.
    const at = (await (provider.AccessToken.find as (t: string, o: object) => Promise<unknown>)(token, { ignoreExpiration: true, ignoreSessionBinding: true })) as
      | (Awaited<ReturnType<typeof provider.AccessToken.find>> & SessionBoundFields)
      | undefined;
    if (!at) return noReason('token_not_found');
    // ignoreExpiration also skips the library's `exp` type check (lib/helpers/jwt.js assertPayload): restore it.
    if (typeof at.exp !== 'number') return noReason('token_malformed');
    if (at.isExpired) return noReason('token_expired');
    if (at.expiresWithSession) {
      const session = typeof at.sessionUid === 'string' ? await (provider as unknown as SessionModelHost).Session.findByUid(at.sessionUid) : undefined;
      if (!session) return noReason('session_not_found');
      if (at.accountId !== session.accountId) return noReason('session_account_mismatch');
      if (at.grantId !== session.grantIdFor(at.clientId)) return noReason('session_grant_mismatch');
    }
    const aud = Array.isArray(at.aud) ? at.aud : [at.aud];
    if (!aud.includes(resourceUrl)) return noReason('audience_mismatch');
    if (!at.accountId || !at.clientId || !at.grantId) return noReason('token_incomplete');
    // Revoked grants (disconnect) invalidate their tokens immediately.
    const grant = await provider.Grant.find(at.grantId);
    if (!grant) {
      // Diagnostics only (refusal path): was the grant gone, or present but not finalized?
      // A failure of this extra lookup never changes the outcome (still a 401 refusal).
      const raw = await new adapterStore.factory('Grant').find(at.grantId).catch(() => undefined);
      return noReason(raw ? 'grant_unfinalized' : 'grant_missing');
    }
    if (grant.accountId !== at.accountId || grant.clientId !== at.clientId) return noReason('grant_mismatch');
    // STG-01: a CIMD client is checked against the allowlist (no metadata fetch on the resource path).
    if (cimdById.has(at.clientId)) {
      if (!resourceClients.has(at.clientId)) return noReason('client_not_allowed');
    } else if (!(await provider.Client.find(at.clientId))) return noReason('client_not_found');
    return { ok: true, access: { userId: at.accountId, clientId: at.clientId, scopes: (at.scope ?? '').split(' ').filter(Boolean) } };
  };
  const verifyAccessToken: AccessTokenVerifier = async (token, resource) => {
    const v = await verifyAccessTokenDetailed(token, resource);
    return v.ok ? v.access : null;
  };

  async function revokeUserClientGrants(userId: string, clientId: string): Promise<number> {
    const revoked = await adapterStore.revokeUserClientGrants(userId, clientId);
    audit({ event: 'oauth.grant_revoked', outcome: revoked ? 'ok' : 'none', clientId, userId });
    return revoked;
  }

  async function listUserConnections(userId: string): Promise<AuraConnection[]> {
    const grants = await adapterStore.listUserGrants(userId);
    const out: AuraConnection[] = [];
    const finalizedGrants = new providerStore.factory('Grant');
    for (const g of grants) {
      const client = auraClient(g.clientId);
      if (!client) continue;
      // Rev 4 B3: an unfinalized grant is not a connection (it can never be used). Outages throw (503).
      if (options.consentFinalization && !(await finalizedGrants.find(g.grantId))) continue;
      out.push({ grantId: g.grantId, clientId: g.clientId, label: client.label, createdAt: g.createdAt });
    }
    return out;
  }

  return {
    provider,
    issuer,
    resourceUrl,
    handle,
    verifyAccessToken,
    verifyAccessTokenDetailed,
    isClientAllowed: (clientId) => resourceClients.has(clientId),
    revokeUserClientGrants,
    listUserConnections,
    adapterStore,
  };
}
