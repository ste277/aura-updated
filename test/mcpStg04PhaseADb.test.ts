/**
 * AURA-MCP-STG-04 Phase A -- local controlled-load validation (V4), audit-key
 * rotation rehearsal (V5) and the O-1 / O-5 reliability investigations, on
 * the staging-shaped authorization server and /api/mcp handler. Test-only.
 *
 * Real pieces (as in getStagingRemoteMcpAuth): createAuraOAuthServer with
 * refresh disabled, configured-style keys, non-loopback peers and the trusted
 * `x-real-ip` address header; per instance TWO bounded pools
 * (MCP_PG_POOL_BOUNDS) -- one for the Postgres OAuth store, one for the
 * Postgres limiter (pre-auth + per-user/per-client); bucket hashing and audit
 * pseudonyms keyed by the audit key; the real Aura sign-in, session lookup and
 * consent finalization; handleRemoteMcpRequest with the real find_best_time
 * engine. Three instances share only the databases.
 *
 * Network model: every OAuth/limiter connection goes through a latency proxy
 * in a CHILD process (so its timers never compete with the system under
 * test) adding `STG04_RTT_MS` round-trip time (default 2 ms: Vercel iad1 to
 * Neon us-east-1, same region) and, for the O-1 scenario, a first-connect
 * delay standing in for a Neon scale-to-zero wake plus TLS.
 *
 * Scenarios (each separately reported; normal load is never mixed with
 * intentional overload):
 *   N  normal load: users connect (OAuth latency) and call find_best_time at
 *      the agreed rate (MCP latency); availability, P95/P99, 5xx, duplicate
 *      issuance, cross-account leakage, DB connections.
 *   O  intentional overload: per-user burst, pre-auth address flood, a
 *      single-instance concurrency surge (pool shedding), then recovery.
 *   C  O-1 cold start: first limiter decision on a cold pool vs connect delay.
 *   F  O-5 serverless freeze around the code-activation COMMIT.
 *   R  V5 audit-key rotation rehearsal with synthetic keys.
 *   L  AURA-MCP-REL-01-I1: O-1 first-connection allowance (limiter and
 *      session pool, steady-state bounds kept), O-5 waitUntil registration and
 *      activation read-back (genuine failures still reported), O-6 orphaned /
 *      expired row cleanup (live credentials untouched), D6 configurable
 *      per-address limit and address tags, D7 durable audit store (privacy,
 *      failure behaviour, bounded queue, retention, storage growth), O-7 copy.
 *
 *   STG04_PROFILE=ci (default, ~1-2 min) | full (longer measurement run)
 *   STG04_EVIDENCE_FILE=path  writes the metrics JSON there as well.
 *   DATABASE_URL=... AURA_MCP_OAUTH_DATABASE_URL=... AUTH_SECRET=... npx ts-node test/mcpStg04PhaseADb.test.ts
 *
 * Synthetic users, clients, keys and loopback databases only. No token, code,
 * cookie or verifier is ever printed; the audit is scanned for them.
 */
import { spawn, type ChildProcess } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import * as fs from 'fs';
import { monitorEventLoopDelay } from 'perf_hooks';
import { Pool } from 'pg';
import { NextRequest } from '../apps/web/node_modules/next/server';
import { createAuraOAuthServer, type AuraOAuthServer, type AuraOAuthServerOptions } from '../packages/mcp-tools/src/auth/authorizationServer';
import { createPostgresAdapterStore, storageKey } from '../packages/mcp-tools/src/auth/postgresAdapter';
import type { OAuthKeyMaterial } from '../packages/mcp-tools/src/auth/keys';
import { createRedactingAuditSink, type McpAuditSink } from '../packages/mcp-tools/src/security/audit';
import { COLD_CONNECT_DEADLINE_MS, MCP_PG_POOL_BOUNDS } from '../packages/mcp-tools/src/security/deadline';
import { auditAddressTag, sanitizeAuditEvent, type SanitizedAuditEvent } from '../packages/mcp-tools/src/security/audit';
import { buildPreAuthRules, defaultGlobalShards } from '../packages/mcp-tools/src/security/preAuthRules';
import { connectWithAllowance, isPoolCold, trackPoolWarmth } from '../apps/web/lib/poolWarmth';
import { boundedSessionQuery, createSessionPool, SESSION_LOOKUP_BOUNDS } from '../apps/web/lib/authSessionDb';
import { AUDIT_MAX_QUEUE, createMcpAuditStore } from '../apps/web/lib/mcpAuditStore';
import type { OAuthStore } from '../packages/mcp-tools/src/auth/oauthStore';
import { createPostgresRateLimiter, type PostgresRateLimiter } from '../packages/mcp-tools/src/security/postgresRateLimit';
import { createBucketHasher, deriveBucketKey, type BucketHasher, type PreAuthLimits } from '../packages/mcp-tools/src/security/preAuthRules';
import { parseClientAddressSource } from '../packages/mcp-tools/src/security/clientAddress';
import { DEFAULT_PREAUTH_LIMITS, DEFAULT_RATE_LIMITS, handleRemoteMcpRequest, MCP_SCOPE, type RemoteMcpDeps } from '../packages/mcp-tools/src/http/remoteMcpHandler';
import { Browser, b64, check, sharedKeys, startCluster, summary, type Cluster } from './mcpOAuthI2bHarness';

const AURA = process.env.DATABASE_URL ?? '';
const OAUTH = process.env.AURA_MCP_OAUTH_DATABASE_URL ?? '';
for (const u of [AURA, OAUTH]) {
  if (!u || !['127.0.0.1', 'localhost', '[::1]'].includes(new URL(u).hostname)) {
    console.error('Refusing: DATABASE_URL and AURA_MCP_OAUTH_DATABASE_URL must be disposable loopback databases.');
    process.exit(2);
  }
}
if (new URL(AURA).pathname === new URL(OAUTH).pathname && new URL(AURA).port === new URL(OAUTH).port) {
  console.error('Refusing: the Aura and OAuth databases must be different databases.');
  process.exit(2);
}

const FULL = process.env.STG04_PROFILE === 'full';
const RTT_MS = Number(process.env.STG04_RTT_MS ?? 2);
/**
 * Agreed initial-release profile (STG-04 proposal §Load profile): up to 30
 * connected users, ~1 tool call per user per 10 s at peak = 3 MCP rps, plus a
 * new connection every few seconds. `full` also runs 2x headroom (6 rps).
 */
const PROFILE = FULL
  ? { users: 30, rates: [3, 6], seconds: 60, connectEveryMs: 3000 }
  : { users: 12, rates: [3], seconds: 20, connectEveryMs: 4000 };
const CLIENT = 'stg04-static-client';
/** Overload scenarios use their own client, so per-client rows never carry counts over from normal load. */
const CLIENT_O = 'stg04-overload-client';
const REDIRECT = 'http://127.0.0.1:8976/callback';
const NOW = new Date('2026-11-21T03:30:00.000Z');
const FIND_ARGS = { taskTitle: 'stg04 synthetic task', durationMinutes: 30, location: { latitude: 13.0827, longitude: 80.2707 }, timezone: 'Asia/Kolkata', horizon: 'TOMORROW', referenceTime: '2026-11-21T09:00:00+05:30' };

const aura = new Pool({ connectionString: AURA, max: 4 });
const admin = new Pool({ connectionString: OAUTH, max: 2 });
const secrets: string[] = [];
const auditLines: string[] = [];
const metrics: Record<string, unknown> = { profile: FULL ? 'full' : 'ci', rttMs: RTT_MS, poolBounds: MCP_PG_POOL_BOUNDS };
const run = randomBytes(4).toString('hex');

// ---------------------------------------------------------------- latency proxy (child process)
const PROXY_SRC = `
const net = require('net');
const [, host, port, rtt, connectDelay] = process.argv;
const half = Number(rtt) / 2;
let wakeAt;
// Each chunk is delayed in order (a per-direction queue), so pipelined bursts accumulate delay:
// conservative -- it can only overstate latency.
function pipe(from, to) {
  let chain = Promise.resolve();
  from.on('data', (d) => { chain = chain.then(() => new Promise((r) => setTimeout(() => { if (!to.destroyed) to.write(d); r(); }, half))); });
  from.on('end', () => chain.then(() => to.end()));
  from.on('error', () => to.destroy());
  from.on('close', () => chain.then(() => to.destroy()));
}
const server = net.createServer((client) => {
  client.pause();
  // Scale-to-zero wake model: the FIRST connection wakes the compute (connectDelay); connections
  // opened during the wake wait for it to finish; after that, connects are immediate.
  if (wakeAt === undefined) wakeAt = Date.now() + Number(connectDelay);
  setTimeout(() => {
    const up = net.connect(Number(port), host, () => { pipe(client, up); pipe(up, client); client.resume(); });
    up.on('error', () => client.destroy());
  }, Math.max(0, wakeAt - Date.now()));
});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\\n'));
`;
interface Proxy {
  url: (db: string) => string;
  close(): void;
}
const proxies: ChildProcess[] = [];
async function startProxy(rttMs: number, connectDelayMs = 0): Promise<Proxy> {
  const up = new URL(OAUTH);
  const child = spawn(process.execPath, ['-e', PROXY_SRC, up.hostname, up.port || '5432', String(rttMs), String(connectDelayMs)], { stdio: ['ignore', 'pipe', 'inherit'] });
  proxies.push(child);
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout?.once('data', (d) => resolve(Number(String(d).trim())));
    child.once('exit', () => reject(new Error('proxy exited')));
  });
  return {
    url: (db: string) => {
      const u = new URL(db);
      u.hostname = '127.0.0.1';
      u.port = String(port);
      return u.toString();
    },
    close: () => child.kill(),
  };
}

// ---------------------------------------------------------------- app pieces
type App = {
  NAME: string;
  signIn(email: string): Promise<{ cookie: string; userId: string }>;
  resolveSessionUser: AuraOAuthServerOptions['resolveSessionUser'];
  hooks: NonNullable<AuraOAuthServerOptions['consentFinalization']>;
};
async function loadApp(): Promise<App> {
  const { upsertUserByEmail, createAuthCode } = await import('../apps/web/lib/db');
  const { hashAuthCode } = await import('../apps/web/lib/auth');
  const { activeSessionCookieName, getSessionFromCookieHeader } = await import('../apps/web/lib/session');
  const { POST: verifyCode } = await import('../apps/web/app/api/auth/verify-code/route');
  const { mcpConsentFinalizationHooks } = await import('../apps/web/lib/mcpLocalOAuth');
  const NAME = activeSessionCookieName();
  return {
    NAME,
    hooks: mcpConsentFinalizationHooks,
    resolveSessionUser: async (req) => {
      const s = await getSessionFromCookieHeader(req.headers.cookie, {});
      return s ? { userId: s.userId } : null;
    },
    async signIn(email) {
      const user = await upsertUserByEmail({ email, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata' });
      const code = String(100000 + Math.floor(Math.random() * 899999));
      await aura.query(`DELETE FROM "AuthCode" WHERE email = $1`, [email]);
      await createAuthCode({ email, codeHash: hashAuthCode(email, code), expiresAt: new Date(Date.now() + 600_000) });
      const res = await verifyCode(new NextRequest('http://localhost/api/auth/verify-code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code }) }));
      const sc = (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie().find((c) => c.startsWith(NAME + '='))!;
      const cookie = decodeURIComponent(sc.slice(NAME.length + 1).split(';')[0]);
      secrets.push(cookie, code);
      return { cookie, userId: (user as { id: string }).id };
    },
  };
}

/** One "deployment instance": its own two bounded pools, limiter, hasher and audit (getStagingRemoteMcpAuth). */
interface Stack {
  keys: OAuthKeyMaterial;
  storePool: Pool;
  limiterPool: Pool;
  limiter: PostgresRateLimiter;
  hashBucket: BucketHasher;
  audit: McpAuditSink;
  /** SQLSTATEs of server-initiated terminations seen on limiter connections (e.g. 25P03 idle-in-transaction timeout). */
  terminations: string[];
  options: Partial<AuraOAuthServerOptions>;
}
const pools: Pool[] = [];
function boundedPool(url: string, role: string): Pool {
  const p = new Pool({ connectionString: url, ...MCP_PG_POOL_BOUNDS, application_name: `stg04-${role}` });
  p.on('error', () => undefined);
  pools.push(p);
  return p;
}
/**
 * Observation only: a pool facade that records the SQLSTATE of any 'error' event a checked-out connection
 * receives (the limiter's own handling is untouched). 25P03 = Postgres ended a transaction left idle past
 * idle_in_transaction_session_timeout.
 */
function observedPool(pool: Pool, terminations: string[], stallAfterBeginMs = 0) {
  return {
    query: pool.query.bind(pool),
    connect: async () => {
      const client = await pool.connect();
      if (!(client as unknown as { __stg04?: boolean }).__stg04) {
        (client as unknown as { __stg04?: boolean }).__stg04 = true;
        client.on('error', (e: Error & { code?: string }) => { if (e.code) terminations.push(e.code); });
        // A termination can also arrive as the rejection of the next query (pg hands a server FATAL to
        // the active query); record its SQLSTATE too, then pass the rejection through unchanged.
        const q = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
        (client as unknown as { query: (...a: unknown[]) => Promise<unknown> }).query = (...a: unknown[]) => {
          const r = q(...a).catch((e: Error & { code?: string }) => {
            if (e?.code) terminations.push(e.code);
            throw e;
          });
          // Control only: block this process right after BEGIN is acknowledged (a serverless stall mid-decision).
          return stallAfterBeginMs > 0 && typeof a[0] === 'string' && a[0].startsWith('BEGIN') ? r.then((v) => (freeze(stallAfterBeginMs), v)) : r;
        };
      }
      return client;
    },
  } as unknown as Parameters<typeof createPostgresRateLimiter>[0]['pool'];
}

function makeStack(app: App, url: string, keys: OAuthKeyMaterial, opts: { windowMs?: number; perAddress?: number; global?: number } = {}): Stack {
  const storePool = boundedPool(url, 'store');
  const limiterPool = boundedPool(url, 'limiter');
  const terminations: string[] = [];
  const limiter = createPostgresRateLimiter({ pool: observedPool(limiterPool, terminations), windowMs: opts.windowMs ?? 60_000 });
  const hashBucket = createBucketHasher(deriveBucketKey(keys.auditKey));
  const audit = createRedactingAuditSink({ write: (l) => auditLines.push(l), knownTools: ['find_best_time'], userRefKey: keys.auditKey });
  return {
    keys,
    storePool,
    limiterPool,
    limiter,
    hashBucket,
    audit,
    terminations,
    options: {
      keys,
      clients: [
        { client_id: CLIENT, redirect_uris: [REDIRECT], label: 'STG-04 static client' },
        { client_id: CLIENT_O, redirect_uris: [REDIRECT], label: 'STG-04 overload client' },
      ],
      resolveSessionUser: app.resolveSessionUser,
      consentFinalization: app.hooks,
      signInUrl: (returnTo: string) => `/connect/sign-in?returnTo=${encodeURIComponent(returnTo)}`,
      connectionsUrl: '/connect/apps',
      audit,
      adapterStore: createPostgresAdapterStore({ db: storePool, fieldKeys: keys.cookieKeys }),
      refreshTokens: { enabled: false },
      preAuth: { limiter, addressSource: parseClientAddressSource('header:x-real-ip'), hashBucket, perAddress: opts.perAddress, global: opts.global },
      allowNonLoopbackPeers: true,
    },
  };
}

/** A browser at a fixed client address (the trusted proxy header). */
class AddrBrowser extends Browser {
  constructor(origin: string, readonly ip: string) {
    super(origin);
  }
  override fetch(url: string, init: RequestInit = {}): Promise<Response> {
    return super.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), 'x-real-ip': this.ip } });
  }
}
const ipOf = (i: number) => `203.0.${113 + ((i >> 8) & 3)}.${i & 255}`;

interface Conn {
  ok: boolean;
  at: string;
  userId: string;
  code?: string;
  flowMs: number;
  tokenMs: number;
  tokenStatus: number;
  exactlyOnce?: boolean;
  duplicate?: boolean;
}
async function connect(c: Cluster, app: App, user: { cookie: string; userId: string }, ip: string, clientId = CLIENT): Promise<Conn> {
  const t0 = performance.now();
  const browser = new AddrBrowser(c.origin, ip);
  browser.jar.set(app.NAME, user.cookie);
  const verifier = b64(randomBytes(32));
  secrets.push(verifier);
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', scope: MCP_SCOPE, resource: c.resource, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state: 's' });
  let res = await browser.fetch(`/oauth/authorize?${q}`);
  let code: string | undefined;
  for (let i = 0; i < 14 && !code; i += 1) {
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      if (loc.startsWith(REDIRECT)) code = new URL(loc).searchParams.get('code') ?? undefined;
      else res = await browser.fetch(loc);
      continue;
    }
    const html = await res.text();
    const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
    const action = /action="([^"]+\/confirm)"/.exec(html)?.[1];
    if (!csrf || !action) break;
    res = await browser.fetch(action, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: c.origin }, body: `csrf=${encodeURIComponent(csrf)}` });
  }
  if (!code) return { ok: false, at: '', userId: user.userId, flowMs: performance.now() - t0, tokenMs: 0, tokenStatus: res.status };
  secrets.push(code);
  const t1 = performance.now();
  const t = await fetch(`${c.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': ip }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: c.resource }) });
  const json = (await t.json().catch(() => ({}))) as Record<string, unknown>;
  const tokenMs = performance.now() - t1;
  const flowMs = performance.now() - t0;
  if (typeof json.access_token === 'string') secrets.push(json.access_token);
  // Exactly-once evidence, read at once (codes expire after 60 s and opportunistic cleanup removes them).
  const issued = await tokenRowsFor([code]);
  return { ok: t.status === 200 && typeof json.access_token === 'string', at: String(json.access_token ?? ''), userId: user.userId, code, flowMs, tokenMs, tokenStatus: t.status, exactlyOnce: issued.codesConsumed === 1 && issued.tokens === 1, duplicate: issued.codesConsumed > 1 || issued.tokens > 1 };
}

interface McpResult {
  status: number;
  ms: number;
  retryAfter: string | null;
  outcome?: string;
  cause?: string;
  verifiedUser?: string;
  limitedBy?: string;
  reason?: string;
}
/** One /api/mcp tools/call through the real handler on `stack`/`server`, with per-request audit capture. */
async function mcpCall(c: Cluster, server: AuraOAuthServer, stack: Stack, at: string | null, ip: string, rateLimits: { perUser: number; perClient: number } = DEFAULT_RATE_LIMITS, preAuthLimits: PreAuthLimits = DEFAULT_PREAUTH_LIMITS, limiter?: PostgresRateLimiter): Promise<McpResult> {
  let event: Record<string, unknown> = {};
  let verifiedUser: string | undefined;
  const sink: McpAuditSink = (e) => {
    event = e as unknown as Record<string, unknown>;
    stack.audit(e);
  };
  const deps: RemoteMcpDeps = {
    config: { resourceUrl: c.resource, authorizationServer: c.origin },
    verifyAccessToken: server.verifyAccessToken,
    verifyAccessTokenDetailed: async (t, r) => {
      const v = await server.verifyAccessTokenDetailed(t, r);
      if (v.ok) verifiedUser = v.access.userId;
      return v;
    },
    isClientAllowed: server.isClientAllowed,
    now: () => NOW,
    rateLimiter: limiter ?? stack.limiter,
    rateLimits,
    preAuthRateLimiter: limiter ?? stack.limiter,
    preAuthLimits,
    preAuthBucketHasher: stack.hashBucket,
    clientAddress: ip,
    audit: sink,
  };
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' };
  if (at !== null) headers.authorization = `Bearer ${at}`;
  const t0 = performance.now();
  const res = await handleRemoteMcpRequest(new Request(c.resource, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_best_time', arguments: FIND_ARGS } }) }), deps);
  await res.text();
  return { status: res.status, ms: performance.now() - t0, retryAfter: res.headers.get('retry-after'), outcome: event.outcome as string | undefined, cause: event.cause as string | undefined, limitedBy: event.limitedBy as string | undefined, reason: event.reason as string | undefined, verifiedUser };
}

// ---------------------------------------------------------------- stats
function pct(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]);
}
const lat = (v: number[]) => ({ n: v.length, p50: pct(v, 50), p95: pct(v, 95), p99: pct(v, 99), max: Math.round(Math.max(0, ...v)) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function dbConnections(): Promise<{ total: number; mcp: number }> {
  const r = await admin.query<{ total: string; mcp: string }>(`SELECT count(*) AS total, count(*) FILTER (WHERE application_name LIKE 'stg04-%') AS mcp FROM pg_stat_activity WHERE backend_type = 'client backend'`);
  return { total: Number(r.rows[0].total), mcp: Number(r.rows[0].mcp) };
}
async function tokenRowsFor(codes: string[]): Promise<{ codesConsumed: number; tokens: number }> {
  const keys = codes.map((c) => storageKey(c));
  const consumed = await admin.query(`SELECT count(*)::int AS n FROM "McpOAuthPayload" WHERE "model" = 'AuthorizationCode' AND "id" = ANY($1) AND "consumedAt" IS NOT NULL`, [keys]);
  const grants = await admin.query(`SELECT "grantId" FROM "McpOAuthPayload" WHERE "model" = 'AuthorizationCode' AND "id" = ANY($1)`, [keys]);
  const tokens = await admin.query(`SELECT count(*)::int AS n FROM "McpOAuthPayload" WHERE "model" = 'AccessToken' AND "grantId" = ANY($1)`, [grants.rows.map((r) => r.grantId)]);
  return { codesConsumed: consumed.rows[0].n, tokens: tokens.rows[0].n };
}

async function cluster(n: number, stacks: Stack[]): Promise<Cluster> {
  return startCluster(n, stacks[0].options, (i) => stacks[i % stacks.length].options);
}

// ================================================================ scenarios
async function scenarioNormal(app: App, proxy: Proxy, keys: OAuthKeyMaterial) {
  const stacks = [0, 1, 2].map(() => makeStack(app, proxy.url(OAUTH), keys));
  const c = await cluster(3, stacks);
  const users = await Promise.all(Array.from({ length: PROFILE.users }, (_, i) => app.signIn(`stg04-n${i}-${run}@example.test`)));

  // OAuth: initial connections, 4 at a time (separate latency series).
  const conns: Conn[] = [];
  for (let i = 0; i < users.length; i += 4) conns.push(...(await Promise.all(users.slice(i, i + 4).map((u, j) => connect(c, app, u, ipOf(i + j))))));
  const owner = new Map(conns.filter((x) => x.ok).map((x) => [x.at, x.userId]));
  check('N connect: every synthetic user connected through the real flow', conns.every((x) => x.ok), conns.map((x) => x.tokenStatus));

  const results: Record<string, unknown> = {};
  let sampler = true;
  let peak = { total: 0, mcp: 0 };
  const sampling = (async () => {
    while (sampler) {
      const d = await dbConnections();
      peak = { total: Math.max(peak.total, d.total), mcp: Math.max(peak.mcp, d.mcp) };
      await sleep(250);
    }
  })();
  for (const rate of PROFILE.rates) {
    const mcp: (McpResult & { expectedUser: string })[] = [];
    const extraConns: Conn[] = [];
    const inflight: Promise<void>[] = [];
    const t0 = performance.now();
    let k = 0;
    let nextConnect = t0 + PROFILE.connectEveryMs;
    // Host-stall attribution: event-loop delay of THIS process during the phase (reported, not asserted).
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    while (performance.now() - t0 < PROFILE.seconds * 1000) {
      // Open-loop arrivals (exponential gaps), each from a random connected user on a random instance.
      const u = Math.floor(Math.random() * conns.length);
      const i = Math.floor(Math.random() * 3);
      inflight.push(mcpCall(c, c.instances[i], stacks[i], conns[u].at, ipOf(u)).then((r) => void mcp.push({ ...r, expectedUser: conns[u].userId })));
      if (performance.now() >= nextConnect) {
        nextConnect += PROFILE.connectEveryMs;
        const v = (k += 1) % users.length;
        inflight.push(connect(c, app, users[v], ipOf(v)).then((x) => {
          extraConns.push(x);
          if (x.ok) owner.set(x.at, x.userId);
        }));
      }
      await sleep(-Math.log(1 - Math.random()) * (1000 / rate));
    }
    await Promise.all(inflight);
    loop.disable();
    const eventLoopDelayMs = { p99: Math.round(loop.percentile(99) / 1e6), max: Math.round(loop.max / 1e6) };
    const ok = mcp.filter((r) => r.status === 200).length;
    const s5 = mcp.filter((r) => r.status >= 500);
    const allConns = [...conns, ...extraConns];
    const issued = { codesConsumedOnce: allConns.filter((x) => x.exactlyOnce).length, duplicates: allConns.filter((x) => x.duplicate).length, failed: allConns.filter((x) => !x.ok).length, connects: allConns.length };
    const tag = `${rate}rps`;
    results[tag] = {
      mcpRequests: mcp.length,
      availability: mcp.length ? ok / mcp.length : 0,
      mcpLatencyMs: lat(mcp.map((r) => r.ms)),
      mcpStatus: tally(mcp.map((r) => String(r.status))),
      oauthConnectFlowMs: lat(allConns.map((x) => x.flowMs)),
      oauthTokenEndpointMs: lat(allConns.map((x) => x.tokenMs)),
      oauthConnects: allConns.length,
      oauthFailures: allConns.filter((x) => !x.ok).length,
      connectsRedeemedExactlyOnce: issued.codesConsumedOnce,
      duplicateIssuance: issued.duplicates,
      fiveXx: s5.map((r) => `${r.status}:${r.outcome}:${r.cause ?? ''}`),
      eventLoopDelayMs,
    };
    const r = results[tag] as Record<string, any>;
    check(`N ${tag}: availability >= 99.5% (${(r.availability * 100).toFixed(2)}% of ${mcp.length})`, r.availability >= 0.995, { status: r.mcpStatus, eventLoopDelayMs });
    check(`N ${tag}: MCP P95 <= 2 s and P99 <= 5 s, in-process handler incl. limiter/store round trips (${r.mcpLatencyMs.p95} / ${r.mcpLatencyMs.p99} ms)`, r.mcpLatencyMs.p95 <= 2000 && r.mcpLatencyMs.p99 <= 5000, r.mcpLatencyMs);
    check(`N ${tag}: zero 5xx and zero 429 under normal load`, s5.length === 0 && !mcp.some((x) => x.status === 429), { fiveXx: r.fiveXx, eventLoopDelayMs });
    check(`N ${tag}: zero duplicate issuance (no code consumed twice, never more than one token per code)`, issued.duplicates === 0, issued);
    check(`N ${tag}: every connect succeeded and its code was redeemed exactly once`, issued.failed === 0 && issued.codesConsumedOnce === allConns.length, { ...issued, eventLoopDelayMs });
    const mismatched = mcp.filter((x) => x.status === 200 && x.verifiedUser !== x.expectedUser).length;
    check(`N ${tag}: every admitted call, under concurrent load through the handler, was served as the user who owns its token`, mismatched === 0, mismatched);
  }
  // Cross-account: every token resolves to exactly the user who connected it, on every instance.
  let leaks = 0;
  for (const [at, uid] of owner) for (const i of [0, 1, 2]) if ((await c.instances[i].verifyAccessToken(at, c.resource))?.userId !== uid) leaks += 1;
  sampler = false;
  await sampling;
  check(`N zero cross-account leakage (${owner.size} tokens x 3 instances)`, leaks === 0, leaks);
  const maxConn = Number((await admin.query<{ max_connections: string }>('SHOW max_connections')).rows[0].max_connections);
  const checkoutFailures = Object.values(results).flatMap((v) => (v as Record<string, any>)?.fiveXx ?? []).filter((x: string) => /checkout/.test(x)).length;
  check(`N no connection exhaustion: no pool-checkout failure under normal load; peak backends ${peak.total} (MCP pools ${peak.mcp}) < max_connections ${maxConn}`, checkoutFailures === 0 && peak.total < maxConn, { peak, maxConn });
  results.peakDbConnections = peak;
  results.connectionBudget = { perInstance: 2 * MCP_PG_POOL_BOUNDS.max + 5, note: '2 MCP pools x 5 + session pool 5 (SESSION_POOL_BOUNDS); Prisma pool not counted' };
  metrics.normal = results;
  await c.close();
}

/**
 * Documented fail-closed shedding: the limiter answered within its bound that it could not decide in
 * time (deadline, pool checkout, COMMIT past the deadline), or the token store timed out. Infrastructure
 * failures (commit_lost, commit_failed, driver, internal) are NOT shedding and count as unexplained.
 */
function isShedding(r: McpResult): boolean {
  return r.status === 503 && (r.outcome === 'store_unavailable' || (r.outcome === 'limiter_unavailable' && /^(deadline|checkout|commit_timeout|commit_late)$/.test(r.cause ?? '')));
}

function tally(xs: string[]): Record<string, number> {
  const o: Record<string, number> = {};
  for (const x of xs) o[x] = (o[x] ?? 0) + 1;
  return o;
}

async function scenarioOverload(app: App, proxy: Proxy, keys: OAuthKeyMaterial) {
  // Short (15 s) windows here so recovery is observable quickly; the decision logic is identical to 60 s.
  const WINDOW = 15_000;
  const stacks = [0, 1, 2].map(() => makeStack(app, proxy.url(OAUTH), keys, { windowMs: WINDOW }));
  const c = await cluster(3, stacks);
  const [u1, u2] = await Promise.all([app.signIn(`stg04-o1-${run}@example.test`), app.signIn(`stg04-o2-${run}@example.test`)]);
  const a = await connect(c, app, u1, '198.51.100.1', CLIENT_O);
  const b = await connect(c, app, u2, '198.51.100.2', CLIENT_O);
  const out: Record<string, unknown> = {};
  const limits = { perUser: 20, perClient: 200 };

  // O1 per-user burst: 40 calls (concurrency 8) against a per-user limit of 20 per window.
  const burst: McpResult[] = [];
  for (let i = 0; i < 40; i += 8) burst.push(...(await Promise.all(Array.from({ length: 8 }, (_, j) => mcpCall(c, c.instances[(i + j) % 3], stacks[(i + j) % 3], a.at, '198.51.100.1', limits)))));
  const other = await mcpCall(c, c.instances[0], stacks[0], b.at, '198.51.100.2', limits);
  const r429 = burst.filter((r) => r.status === 429);
  const shedB = burst.filter((r) => r.status === 503);
  const admitted = burst.filter((r) => r.status === 200).length;
  out.userBurst = { status: tally(burst.map((r) => String(r.status))), retryAfter: [...new Set(r429.map((r) => r.retryAfter))], shedCauses: tally(shedB.map((r) => `${r.outcome}:${r.cause ?? ''}`)), otherUser: other.status };
  check('O1 per-user burst: never more than the limit admitted, the rest 429 (limited by the per-user rule) with Retry-After >= 1; any 503 is classified time-bound shedding', admitted <= limits.perUser && admitted + shedB.length >= limits.perUser && r429.length + admitted + shedB.length === 40 && r429.every((r) => Number(r.retryAfter) >= 1 && r.limitedBy === 'user') && shedB.every(isShedding), out.userBurst);
  check('O1 another user is unaffected during the burst (200)', other.status === 200, other.status);

  // O2 pre-auth address flood (no token): per-address limit 30.
  const pre = { perAddress: 30, global: 6000 };
  const flood: McpResult[] = [];
  for (let i = 0; i < 50; i += 10) flood.push(...(await Promise.all(Array.from({ length: 10 }, (_, j) => mcpCall(c, c.instances[(i + j) % 3], stacks[(i + j) % 3], null, '198.51.100.9', limits, pre)))));
  out.addressFlood = tally(flood.map((r) => String(r.status)));
  check('O2 pre-auth flood from one address: 30 reach authentication (401), the rest 429 with Retry-After, zero 5xx', flood.filter((r) => r.status === 401).length === 30 && flood.filter((r) => r.status === 429 && Number(r.retryAfter) >= 1).length === 20 && !flood.some((r) => r.status >= 500), out.addressFlood);

  // O3 recovery: after the window, the throttled user and address are admitted again.
  await sleep(WINDOW + 1000);
  const again = await mcpCall(c, c.instances[1], stacks[1], a.at, '198.51.100.1', limits);
  const againPre = await mcpCall(c, c.instances[2], stacks[2], null, '198.51.100.9', limits, pre);
  out.recovery = { user: again.status, address: againPre.status };
  check('O3 recovery after overload: the user is served again (200) and the address reaches authentication again (401)', again.status === 200 && againPre.status === 401, out.recovery);

  // O4 single-instance surge: 60 simultaneous calls on ONE instance (pools of 5). Shedding is allowed
  // only as the documented fail-closed 503 with a classified cause; nothing else.
  const termBefore = stacks[0].terminations.filter((c) => c === '25P03').length;
  const surgeLoop = monitorEventLoopDelay({ resolution: 10 });
  surgeLoop.enable();
  const surge = await Promise.all(Array.from({ length: 60 }, (_, j) => mcpCall(c, c.instances[0], stacks[0], j % 2 ? a.at : b.at, `198.51.101.${j}`, { perUser: 1000, perClient: 10_000 })));
  surgeLoop.disable();
  const surgeLoopMaxMs = Math.round(surgeLoop.max / 1e6);
  // `driver` = the limiter lost its connection. It is counted as documented fail-closed ONLY with the
  // expected database signature -- Postgres ended a transaction left idle past
  // idle_in_transaction_session_timeout (SQLSTATE 25P03, I2b-S8 S3-8), observed on this instance's limiter
  // connections, at least once per such 503 -- AND a measured stall of this process >= 1 s. Otherwise it is
  // unexplained. (O4 is intentional overload only; normal-load availability counts every 503 as unavailable.)
  const idleTerminations = stacks[0].terminations.filter((c) => c === '25P03').length - termBefore;
  const driver503 = surge.filter((r) => r.status === 503 && r.outcome === 'limiter_unavailable' && r.cause === 'driver').length;
  const driverExplained = driver503 === 0 || (surgeLoopMaxMs >= 1000 && idleTerminations >= driver503);
  const overloadClassified = (r: McpResult) => isShedding(r) || (r.status === 503 && r.outcome === 'limiter_unavailable' && r.cause === 'driver' && driverExplained);
  const shed = surge.filter((r) => r.status === 503);
  out.surge = { status: tally(surge.map((r) => String(r.status))), latencyMs: lat(surge.map((r) => r.ms)), shedCauses: tally(shed.map((r) => `${r.outcome}:${r.cause ?? ''}`)), eventLoopDelayMaxMs: surgeLoopMaxMs, driver503, idleTerminations25P03: idleTerminations };
  check('O4 surge: every response is 200 or a classified fail-closed 503 (time-bound shedding, store timeout, or driver only with the 25P03 idle-termination signature AND a measured >= 1 s stall); no other status', surge.some((r) => r.status === 200) && surge.every((r) => r.status === 200 || (r.status === 503 && overloadClassified(r))), out.surge);
  const after = await mcpCall(c, c.instances[0], stacks[0], a.at, '198.51.100.1', { perUser: 1000, perClient: 10_000 });
  check('O4 recovery after the surge: the next call on the same instance is served (200)', after.status === 200, after);
  metrics.overload = out;
  await c.close();
}

async function scenarioColdStart(keys: OAuthKeyMaterial) {
  const rows: Record<string, unknown>[] = [];
  for (const delay of [0, 400, 900, 1400]) {
    const p = await startProxy(RTT_MS, delay);
    const pool = boundedPool(p.url(OAUTH), 'cold');
    const limiter = createPostgresRateLimiter({ pool, windowMs: 60_000 });
    const hash = createBucketHasher(deriveBucketKey(keys.auditKey));
    const rules = (n: number) => [{ key: `stg04-cold:${run}:${delay}:${n}`, limit: 100 }, { key: hash(`stg04-${run}-${delay}`), limit: 100 }];
    const t0 = performance.now();
    const first = await limiter.check(rules(0));
    const firstMs = performance.now() - t0;
    const t1 = performance.now();
    const second = await limiter.check(rules(1));
    rows.push({ connectDelayMs: delay, first: first.allowed ? 'allowed' : `${first.limitedBy}:${first.cause}`, firstMs: Math.round(firstMs), second: second.allowed ? 'allowed' : `${second.limitedBy}:${second.cause}`, secondMs: Math.round(performance.now() - t1) });
    p.close();
  }
  metrics.coldStart = rows;
  const by = (d: number) => rows.find((r) => r.connectDelayMs === d) as Record<string, unknown>;
  check('C O-1: a cold pool whose first connect takes <= 900 ms still decides within the 1250 ms deadline (allowed)', by(0).first === 'allowed' && by(400).first === 'allowed' && by(900).first === 'allowed', rows);
  check('C O-1 reproduced: a first connect of 1400 ms exceeds the decision deadline and fails CLOSED (503 cause deadline), never admits', String(by(1400).first).startsWith('unavailable:'), by(1400));
  check('C O-1 recovery: in every case the next decision on the now-warm pool is allowed', rows.every((r) => r.second === 'allowed'), rows);

  // Signature control for the O4 `driver` classification: a decision whose transaction is left idle past
  // a SHORT idle_in_transaction_session_timeout (process stalled mid-decision) must surface as cause
  // `driver` AND be observed as SQLSTATE 25P03 -- so the O4 gate can only accept a driver 503 it can attribute.
  const term: string[] = [];
  const ctlPool = boundedPool(OAUTH, 'sigctl');
  const ctl = createPostgresRateLimiter({ pool: observedPool(ctlPool, term, 600), windowMs: 60_000, lockTimeoutMs: 1000, idleInTransactionTimeoutMs: 100 });
  const sig = await ctl.check([{ key: `stg04-sig:${run}`, limit: 100 }]);
  await sleep(100);
  metrics.driverSignatureControl = { decision: sig.allowed ? 'allowed' : `${sig.limitedBy}:${sig.cause}`, sqlstates: term };
  check('C signature control: a mid-decision stall past the idle-in-transaction timeout fails CLOSED with cause driver and is observed as SQLSTATE 25P03', !sig.allowed && sig.cause === 'driver' && term.includes('25P03'), metrics.driverSignatureControl);
}

/** Blocks this process's event loop (a serverless freeze stand-in). */
function freeze(ms: number) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

async function scenarioFreeze(app: App, keys: OAuthKeyMaterial) {
  // Direct (unproxied) database: the proxy would be frozen too.
  const stacks = [0, 1].map(() => makeStack(app, OAUTH, keys));
  const c = await cluster(2, stacks);
  const user = await app.signIn(`stg04-f-${run}@example.test`);
  const out: Record<string, unknown> = {};

  async function flow(mode: 'after-commit-sent' | 'before-commit', ms: number) {
    const start = auditLines.length;
    c.route.onRequest = (req, res) => {
      if (!String(req.url).startsWith('/oauth/authorize') && !String(req.url).includes('/resume')) return;
      res.once('finish', () => {
        const loc = String(res.getHeader('location') ?? '');
        if (!loc.startsWith(REDIRECT) || !loc.includes('code=')) return;
        if (mode === 'before-commit') freeze(ms); // runs before the server's own finish listener: COMMIT not yet sent
        else setImmediate(() => freeze(ms)); // after the server's finish listener sent COMMIT
      });
    };
    const conn = await connect(c, app, user, '192.0.2.7');
    c.route.onRequest = undefined;
    await sleep(300);
    const codes = auditLines.slice(start).map((l) => JSON.parse(l).aura_mcp_audit).filter((a) => a.event === 'oauth.error' || a.event === 'oauth.code_activation').map((a) => a.errorCode);
    // Concurrent double redemption of the same code is covered by the normal flow (connect redeemed once);
    // here: replay after the first redemption, on the other instance.
    let replay = 0;
    if (conn.code) {
      const r = await fetch(`${c.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': '192.0.2.7' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: conn.code, redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: 'x'.repeat(43), resource: c.resource }) });
      replay = r.status;
    }
    const issued = conn.code ? await tokenRowsFor([conn.code]) : { codesConsumed: 0, tokens: 0 };
    return { tokenStatus: conn.tokenStatus, ok: conn.ok, audits: codes, replay, ...issued };
  }

  out.afterCommitSent = await flow('after-commit-sent', 2500);
  const a = out.afterCommitSent as Record<string, any>;
  // REL-01 (O-5): the acknowledgement is still late (past its 1500 ms bound), but the read-back now CONFIRMS
  // the activation, so it is audited as a delayed acknowledgement, not as an unconfirmed failure.
  check('F O-5 (REL-01): a freeze after COMMIT was sent is audited CodeActivationAckDelayed (read-back confirmed), not CodeActivationUnconfirmed', a.audits.includes('CodeActivationAckDelayed') && !a.audits.includes('CodeActivationUnconfirmed'), a);
  check('F O-5: the COMMIT landed during the freeze -- the code redeems exactly once (200) and yields exactly one token', a.ok && a.tokenStatus === 200 && a.codesConsumed === 1 && a.tokens === 1, a);
  check('F O-5: a replay of the redeemed code is refused (400) and issues nothing more', a.replay === 400 && a.tokens === 1, a);

  out.beforeCommit = await flow('before-commit', 3500);
  const b = out.beforeCommit as Record<string, any>;
  check('F freeze BEFORE the COMMIT is sent (past the 2000 ms hold): the activation is abandoned, never committed (audited)', b.audits.includes('CodeActivationNotCommitted') || b.audits.includes('CodeDeliveryAbandoned'), b);
  check('F ... the delivered code stays unusable: redemption refused, zero tokens, nothing consumed (consistent; the client re-authorizes)', !b.ok && b.tokenStatus === 400 && b.tokens === 0, b);

  // Concurrent duplicate redemption across instances on a normally issued code.
  const fresh = await (async () => {
    const browser = new AddrBrowser(c.origin, '192.0.2.8');
    browser.jar.set(app.NAME, user.cookie);
    const verifier = b64(randomBytes(32));
    secrets.push(verifier);
    const q = new URLSearchParams({ client_id: CLIENT, redirect_uri: REDIRECT, response_type: 'code', scope: MCP_SCOPE, resource: c.resource, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state: 's' });
    let res = await browser.fetch(`/oauth/authorize?${q}`);
    for (let i = 0; i < 14; i += 1) {
      const loc = res.headers.get('location');
      if (loc?.startsWith(REDIRECT)) return { code: new URL(loc).searchParams.get('code') as string, verifier };
      if (loc) res = await browser.fetch(loc);
      else {
        const html = await res.text();
        const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
        const action = /action="([^"]+\/confirm)"/.exec(html)?.[1];
        if (!csrf || !action) break;
        res = await browser.fetch(action, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: c.origin }, body: `csrf=${encodeURIComponent(csrf)}` });
      }
    }
    return null;
  })();
  if (fresh) {
    secrets.push(fresh.code);
    await sleep(200);
    const grantId = (await admin.query<{ grantId: string }>(`SELECT "grantId" FROM "McpOAuthPayload" WHERE "model" = 'AuthorizationCode' AND "id" = $1`, [storageKey(fresh.code)])).rows[0]?.grantId;
    let pick = 0;
    const issuedTokens: string[] = [];
    c.route.pick = () => pick++ % 2;
    const statuses = await Promise.all(
      Array.from({ length: 6 }, () =>
        fetch(`${c.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': '192.0.2.8' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: fresh.code, redirect_uri: REDIRECT, client_id: CLIENT, code_verifier: fresh.verifier, resource: c.resource }) }).then(async (r) => {
          const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
          if (typeof j.access_token === 'string') {
            secrets.push(j.access_token);
            issuedTokens.push(j.access_token);
          }
          return r.status;
        }),
      ),
    );
    c.route.pick = undefined;
    // The grant (looked up by the id captured BEFORE the race) must be gone: that is what makes every
    // token of it unusable. A token row MAY briefly outlive it: the winning redemption can store its
    // token after a concurrent reuse request has already deleted the grant's rows (seen on hosted CI,
    // #454 run 48552439287). Such an orphan is unusable (no grant) and expires with the 10 min token
    // TTL; it is reported, not asserted.
    const rows = async (model: string) => (grantId ? (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM "McpOAuthPayload" WHERE "model" = $2 AND "grantId" = $1`, [grantId, model])).rows[0].n : -1);
    const valid = async () => (await Promise.all(issuedTokens.map((t) => c.instances[0].verifyAccessToken(t, c.resource)))).filter(Boolean).length;
    // The revocation may settle just after the 400 responses: wait (bounded, 3 s) for the SETTLED state.
    let grantRows = await rows('Grant');
    let stillValid = await valid();
    for (let w = 0; w < 30 && (grantRows !== 0 || stillValid !== 0); w += 1) {
      await sleep(100);
      grantRows = await rows('Grant');
      stillValid = await valid();
    }
    const orphanTokenRows = await rows('AccessToken');
    const issued = { grantFound: Boolean(grantId), grantRowsAfter: grantRows, orphanTokenRows };
    // The residual token through the ACTUAL MCP authorization path (/api/mcp handler, real verifier).
    const viaMcp = issuedTokens.length === 1 ? await mcpCall(c, c.instances[1], stacks[1], issuedTokens[0], '192.0.2.8') : undefined;
    out.concurrentRedeem = { statuses: tally(statuses.map(String)), tokensIssued: issuedTokens.length, tokensStillValid: stillValid, ...issued, residualViaMcp: viaMcp ? { status: viaMcp.status, outcome: viaMcp.outcome, reason: viaMcp.reason } : null };
    check('F 6 concurrent redemptions of one code across 2 instances: exactly one 200 (one token ever issued), the rest 400, no 5xx', statuses.filter((s) => s === 200).length === 1 && issuedTokens.length === 1 && statuses.filter((s) => s === 400).length === 5, out.concurrentRedeem);
    check('F ... the detected code reuse revokes the grant (oidc-provider, RFC 6749 4.1.2): the grant row is gone and the one issued token no longer verifies (an orphan token row, if any, is unusable)', issued.grantFound && grantRows === 0 && stillValid === 0 && orphanTokenRows <= 1, out.concurrentRedeem);
    const expectedReason = orphanTokenRows >= 1 ? 'grant_missing' : 'token_not_found';
    check(`F ... the residual token cannot authenticate through /api/mcp: 401 invalid_token, audited ${expectedReason} (token row ${orphanTokenRows >= 1 ? 'present, grant gone' : 'gone'}); no tool runs`, viaMcp?.status === 401 && viaMcp.outcome === 'invalid_token' && viaMcp.reason === expectedReason && viaMcp.verifiedUser === undefined, out.concurrentRedeem);
    // Deterministic reproduction of the residual state the race can leave (token row present, grant row
    // gone), on a normally issued token in this disposable database: it must not authenticate either.
    const resid = await connect(c, app, user, '192.0.2.9');
    const residGrant = resid.ok ? (await admin.query<{ grantId: string }>(`SELECT "grantId" FROM "McpOAuthPayload" WHERE "model" = 'AccessToken' AND "id" = $1`, [storageKey(resid.at)])).rows[0]?.grantId : undefined;
    const before = resid.ok ? await mcpCall(c, c.instances[0], stacks[0], resid.at, '192.0.2.9') : undefined;
    if (residGrant) await admin.query(`DELETE FROM "McpOAuthPayload" WHERE "model" = 'Grant' AND "grantId" = $1`, [residGrant]);
    const tokenRowKept = residGrant ? (await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM "McpOAuthPayload" WHERE "model" = 'AccessToken' AND "grantId" = $1`, [residGrant])).rows[0].n : 0;
    const after = residGrant ? await mcpCall(c, c.instances[1], stacks[1], resid.at, '192.0.2.9') : undefined;
    out.residualReproduction = { before: before?.status, tokenRowKept, after: after ? { status: after.status, outcome: after.outcome, reason: after.reason } : null };
    check('F residual-state reproduction: a token whose grant row is gone (token row kept) gets 401 invalid_token, audited grant_missing, on another instance; it worked (200) before', before?.status === 200 && tokenRowKept === 1 && after?.status === 401 && after.outcome === 'invalid_token' && after.reason === 'grant_missing' && after.verifiedUser === undefined, out.residualReproduction);
  } else check('F concurrent redemption setup obtained a code', false);
  metrics.freeze = out;
  await c.close();
}

async function scenarioRotation(app: App, proxy: Proxy, base: OAuthKeyMaterial) {
  // Synthetic keys only. Old and new deployments share every key except the audit key.
  const keyA = { ...base, auditKey: randomBytes(32).toString('base64url') };
  const keyB = { ...base, auditKey: randomBytes(32).toString('base64url') };
  const lim = { perAddress: 10, global: 30 };
  const oldS = makeStack(app, proxy.url(OAUTH), keyA, lim);
  const newS = makeStack(app, proxy.url(OAUTH), keyB, lim);
  const c = await cluster(2, [oldS, newS]); // instance 0 = old (key A), 1 = new (key B)
  const user = await app.signIn(`stg04-r-${run}@example.test`);
  const out: Record<string, unknown> = {};
  const IP = '192.0.2.44';
  const pre = { perAddress: lim.perAddress, global: lim.global, globalShards: 1 };

  // 1. Before cutover: connect on OLD only.
  c.route.pick = () => 0;
  const conn = await connect(c, app, user, '192.0.2.45');
  c.route.pick = undefined;
  const refs = (from: number) => auditLines.slice(from).map((l) => JSON.parse(l).aura_mcp_audit).filter((x) => x.userRef).map((x) => x.userRef as string);
  let m = auditLines.length;
  const onOld = await mcpCall(c, c.instances[0], oldS, conn.at, IP, DEFAULT_RATE_LIMITS, pre);
  await mcpCall(c, c.instances[0], oldS, conn.at, IP, DEFAULT_RATE_LIMITS, pre);
  const refA = refs(m);
  // 2. Cutover: the same token on NEW (cookie/sealing keys retained).
  m = auditLines.length;
  const onNew = await mcpCall(c, c.instances[1], newS, conn.at, IP, DEFAULT_RATE_LIMITS, pre);
  await mcpCall(c, c.instances[1], newS, conn.at, IP, DEFAULT_RATE_LIMITS, pre);
  const refB = refs(m);
  out.tokenAcrossCutover = { old: onOld.status, new: onNew.status };
  check('R token issued before the cutover is accepted by the new deployment (cookie/sealing keys retained; RSA key unchanged)', onOld.status === 200 && onNew.status === 200, out.tokenAcrossCutover);
  check('R audit pseudonym changes at the cutover (userRef A != B), stable within each key, never the raw user id', refA.length >= 2 && refB.length >= 2 && new Set(refA).size === 1 && new Set(refB).size === 1 && refA[0] !== refB[0] && !refA.includes(user.userId) && !refB.includes(user.userId), { a: refA.length, b: refB.length });

  // 3. Limiter rows: per-address buckets differ by key; global shard and unresolved buckets are shared.
  const addrA = oldS.hashBucket(`v4:${IP}`);
  const addrB = newS.hashBucket(`v4:${IP}`);
  const rows = await admin.query<{ key: string; count: number }>(`SELECT key, count FROM "McpRateLimitWindow" WHERE key = ANY($1)`, [[`preauth-mcp:addr:${addrA}`, `preauth-mcp:addr:${addrB}`]]);
  check('R per-address buckets are keyed per audit key: one row under A, a separate row under B', addrA !== addrB && rows.rows.length === 2, rows.rows);
  check('R the unresolved bucket key is identical under both keys (persists across rotation)', oldS.hashBucket('unresolved') === newS.hashBucket('unresolved'));

  // 4. Overlap bound: one address flooding BOTH deployments at once.
  const flood: McpResult[] = [];
  for (let i = 0; i < 30; i += 10) flood.push(...(await Promise.all(Array.from({ length: 10 }, (_, k) => mcpCall(c, c.instances[(i + k) % 2], (i + k) % 2 ? newS : oldS, null, '192.0.2.99', DEFAULT_RATE_LIMITS, pre)))));
  const admittedOld = flood.filter((r, j) => j % 2 === 0 && r.status === 401).length;
  const admittedNew = flood.filter((r, j) => j % 2 === 1 && r.status === 401).length;
  out.overlap = { admittedOld, admittedNew, perAddress: lim.perAddress };
  check('R overlap: each deployment admits at most perAddress for the address; together more than perAddress (the overlap is real) but at most 2x perAddress', admittedOld <= lim.perAddress && admittedNew <= lim.perAddress && admittedOld + admittedNew > lim.perAddress && admittedOld + admittedNew <= 2 * lim.perAddress && !flood.some((r) => r.status >= 500), out.overlap);
  // Global ceiling is ONE shared row for both keys (globalShards 1, same g/n): combined admissions across many addresses <= global.
  const many: McpResult[] = [];
  for (let i = 0; i < 60; i += 10) many.push(...(await Promise.all(Array.from({ length: 10 }, (_, k) => mcpCall(c, c.instances[(i + k) % 2], (i + k) % 2 ? newS : oldS, null, `192.0.3.${i + k}`, DEFAULT_RATE_LIMITS, pre)))));
  const globalRow = await admin.query<{ count: number }>(`SELECT count FROM "McpRateLimitWindow" WHERE key = $1`, [`preauth-mcp:global:g${lim.global}n1:0`]);
  out.global = { admitted: many.filter((r) => r.status === 401).length, globalRowCount: globalRow.rows[0]?.count };
  check('R the global ceiling persists across the rotation: one shared row, total admissions over both deployments <= global', globalRow.rows.length === 1 && Number(globalRow.rows[0].count) <= lim.global && !many.some((r) => r.status >= 500), out.global);

  // 5. Rollback to A: the old address bucket (already consumed) is still in force; tokens still valid.
  // A fresh global row (different ceiling => different key), the SAME hashed address key: only A's address bucket can refuse.
  const back = await mcpCall(c, c.instances[0], oldS, null, '192.0.2.99', DEFAULT_RATE_LIMITS, { perAddress: lim.perAddress, global: 6000, globalShards: 1 });
  const addrRowA = (await admin.query<{ count: number }>(`SELECT count FROM "McpRateLimitWindow" WHERE key = $1`, [`preauth-mcp:addr:${oldS.hashBucket('v4:192.0.2.99')}`])).rows[0]?.count;
  const backTok = await mcpCall(c, c.instances[0], oldS, conn.at, '192.0.2.46', DEFAULT_RATE_LIMITS, { perAddress: 120, global: 6000 });
  out.rollback = { floodedAddressOnOld: back.status, addressRowUnderA: addrRowA, tokenOnOld: backTok.status };
  check('R rollback: reverting to key A resumes A\'s per-address state (still throttled 429) and tokens remain valid (200)', back.status === 429 && Number(addrRowA) === lim.perAddress && backTok.status === 200, out.rollback);

  // 6. Retirement: key A's deployment is gone (its pools closed); the new deployment alone serves the
  // pre-rotation token and completes a fresh connection -- nothing in the OAuth store depends on the audit key.
  await Promise.all([oldS.storePool.end(), oldS.limiterPool.end()]);
  pools.splice(pools.indexOf(oldS.storePool), 1);
  pools.splice(pools.indexOf(oldS.limiterPool), 1);
  c.route.pick = () => 1;
  const ret = await mcpCall(c, c.instances[1], newS, conn.at, '192.0.2.47', DEFAULT_RATE_LIMITS, { perAddress: 120, global: 6000 });
  const fresh = await connect(c, app, user, '192.0.2.48');
  const freshCall = fresh.ok ? await mcpCall(c, c.instances[1], newS, fresh.at, '192.0.2.48', DEFAULT_RATE_LIMITS, { perAddress: 120, global: 6000 }) : { status: 0 };
  c.route.pick = undefined;
  out.retirement = { preRotationToken: ret.status, freshConnect: fresh.ok, freshCall: freshCall.status };
  check('R retirement of key A: with only the key-B deployment, the pre-rotation token is served (200) and a fresh connection works', ret.status === 200 && fresh.ok && freshCall.status === 200, out.retirement);
  metrics.rotation = out;
  await c.close();
}

// ================================================================ L: AURA-MCP-REL-01-I1
async function timedCheck<T>(fn: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t0 = performance.now();
  const v = await fn();
  return { v, ms: Math.round(performance.now() - t0) };
}

async function scenarioRel01(app: App, keys: OAuthKeyMaterial) {
  const out: Record<string, unknown> = {};
  const hash = createBucketHasher(deriveBucketKey(keys.auditKey));
  const rules = (tag: string, n: number) => [{ key: `rel01-cold:${run}:${tag}:${n}`, limit: 100 }, { key: hash(`rel01-${run}-${tag}`), limit: 100 }];

  // ---- O-1: limiter first-connection allowance ------------------------------------------------------------
  const cold: Record<string, unknown>[] = [];
  for (const [tag, delay, mode] of [['tracked-1400', 1400, 'tracked'], ['tracked-2400', 2400, 'tracked'], ['steady-forced-1400', 1400, 'steady'], ['tracked-3600', 3600, 'tracked']] as const) {
    const p = await startProxy(RTT_MS, delay);
    const pool = boundedPool(p.url(OAUTH), `rel01-${tag}`);
    // As in mcpLocalOAuth: the limiter pool is tracked with the per-checkout driver connect timeout.
    if (mode === 'tracked') trackPoolWarmth(pool, { baseConnectMs: MCP_PG_POOL_BOUNDS.connectionTimeoutMillis, coldConnectMs: COLD_CONNECT_DEADLINE_MS });
    const probe = mode === 'tracked' ? () => isPoolCold(pool) : () => false;
    const limiter = createPostgresRateLimiter({ pool, windowMs: 60_000, isPoolCold: probe, checkout: (cold) => connectWithAllowance(pool, cold) });
    const coldBefore = mode === 'tracked' ? isPoolCold(pool) : false;
    const first = await timedCheck(() => limiter.check(rules(tag, 0)));
    const coldAfter = mode === 'tracked' ? isPoolCold(pool) : false;
    const second = await timedCheck(() => limiter.check(rules(tag, 1)));
    cold.push({ tag, delay, coldBefore, first: first.v.allowed ? 'allowed' : `${first.v.limitedBy}:${first.v.cause}`, firstMs: first.ms, coldAfter, second: second.v.allowed ? 'allowed' : `${second.v.limitedBy}:${second.v.cause}`, secondMs: second.ms });
    p.close();
  }
  out.limiterCold = cold;
  const by = (t: string) => cold.find((r) => r.tag === t) as Record<string, any>;
  check('L O-1 limiter: a TRACKED cold pool whose first connect takes 1400 ms (the STG-03 failure) is now allowed within the 3000 ms first-connection bound', by('tracked-1400').coldBefore === true && by('tracked-1400').first === 'allowed', by('tracked-1400'));
  check('L O-1 limiter: 2400 ms first connect is allowed too; the pool is then WARM and the next decision is allowed fast', by('tracked-2400').first === 'allowed' && by('tracked-2400').coldAfter === false && by('tracked-2400').second === 'allowed' && by('tracked-2400').secondMs < 1250, by('tracked-2400'));
  check('L O-1 limiter steady-state bound preserved: the SAME 1400 ms connect on a pool reported warm still fails CLOSED at ~1250 ms (503, never admits)', String(by('steady-forced-1400').first).startsWith('unavailable:') && by('steady-forced-1400').firstMs < 1600, by('steady-forced-1400'));
  check('L O-1 limiter: beyond the first-connection bound (3600 ms connect) the decision still fails CLOSED by ~3000 ms (503 deadline or checkout; no retry, no admit)', /^unavailable:(deadline|checkout)$/.test(String(by('tracked-3600').first)) && by('tracked-3600').firstMs >= 2900 && by('tracked-3600').firstMs < 3600, by('tracked-3600'));
  check('L O-1 bounds: COLD_CONNECT_DEADLINE_MS 3000; steady MCP pool connect bound unchanged (2000 ms, switched to 3000 only for a cold checkout and back after)', COLD_CONNECT_DEADLINE_MS === 3000 && MCP_PG_POOL_BOUNDS.connectionTimeoutMillis === 2000);

  // ---- O-1: session pool first-connection allowance --------------------------------------------------------
  const sess: Record<string, unknown> = {};
  {
    const p = await startProxy(RTT_MS, 1400);
    const sp = createSessionPool(p.url(AURA));
    const r = await timedCheck(() => boundedSessionQuery(sp, 'SELECT 1', SESSION_LOOKUP_BOUNDS).then(() => 'ok', (e: { reason?: string }) => `fail:${e?.reason}`));
    sess.cold1400 = { result: r.v, ms: r.ms, coldAfter: isPoolCold(sp) };
    // Steady state: a WARM pool with its only connection busy keeps the 500 ms acquisition bound.
    const sp1 = createSessionPool(p.url(AURA), { max: 1 });
    await boundedSessionQuery(sp1, 'SELECT 1', SESSION_LOOKUP_BOUNDS);
    const held = await sp1.connect();
    const busy = await timedCheck(() => boundedSessionQuery(sp1, 'SELECT 1', SESSION_LOOKUP_BOUNDS).then(() => 'ok', (e: { reason?: string }) => `fail:${e?.reason}`));
    held.release();
    sess.warmBusy = { result: busy.v, ms: busy.ms };
    // Beyond the allowance: a 3600 ms wake fails closed (unavailable), bounded.
    const p2 = await startProxy(RTT_MS, 3600);
    const sp2 = createSessionPool(p2.url(AURA));
    const far = await timedCheck(() => boundedSessionQuery(sp2, 'SELECT 1', SESSION_LOOKUP_BOUNDS).then(() => 'ok', (e: { reason?: string }) => `fail:${e?.reason}`));
    sess.cold3600 = { result: far.v, ms: far.ms };
    // Review S1: after a cold checkout the driver connect timeout is back at the steady value, so a BARE
    // pool.connect() (e.g. withSessionShareLock) on a warm, full pool still fails at ~500 ms.
    const p3 = await startProxy(RTT_MS, 1400);
    const sp3 = createSessionPool(p3.url(AURA), { max: 1 });
    await boundedSessionQuery(sp3, 'SELECT 1', SESSION_LOOKUP_BOUNDS);
    const driverTimeoutAfterCold = (sp3 as unknown as { options: { connectionTimeoutMillis: number } }).options.connectionTimeoutMillis;
    const held3 = await sp3.connect();
    const bare = await timedCheck(() => sp3.connect().then((c) => (c.release(), 'ok'), () => 'timeout'));
    held3.release();
    sess.bareAfterCold = { driverTimeoutAfterCold, result: bare.v, ms: bare.ms };
    // Review N4: a caller deadline caps the cold allowance; a deliberately tight own budget is never extended.
    const p4 = await startProxy(RTT_MS, 2400);
    const sp4 = createSessionPool(p4.url(AURA));
    const capped = await timedCheck(() => boundedSessionQuery(sp4, 'SELECT 1', SESSION_LOOKUP_BOUNDS, { deadlineAt: performance.now() + 1000 }).then(() => 'ok', (e: { reason?: string }) => `fail:${e?.reason}`));
    sess.callerCapped = { result: capped.v, ms: capped.ms };
    const p5 = await startProxy(RTT_MS, 1400);
    const sp5 = createSessionPool(p5.url(AURA));
    const tight = await timedCheck(() => boundedSessionQuery(sp5, 'SELECT 1', { statementTimeoutMs: 1000, lockTimeoutMs: 250, deadlineMs: 200 }).then(() => 'ok', (e: { reason?: string }) => `fail:${e?.reason}`));
    sess.tightOwnBudget = { result: tight.v, ms: tight.ms };
    await Promise.allSettled([sp.end(), sp1.end(), sp2.end(), sp3.end(), sp4.end(), sp5.end()]);
    for (const x of [p, p2, p3, p4, p5]) x.close();
  }
  out.sessionCold = sess;
  const sc = sess as Record<string, any>;
  check('L O-1 session pool: a cold first connect of 1400 ms now succeeds (was: 500 ms acquisition failure); the pool is warm afterwards', sc.cold1400.result === 'ok' && sc.cold1400.coldAfter === false, sc.cold1400);
  check('L O-1 session pool steady-state bound preserved: a warm pool with no free connection fails CLOSED at the 500 ms acquisition bound', sc.warmBusy.result === 'fail:acquire' && sc.warmBusy.ms < 900, sc.warmBusy);
  check('L O-1 session pool: beyond the allowance (3600 ms wake) the lookup fails CLOSED, bounded by ~3000 ms', String(sc.cold3600.result).startsWith('fail:') && sc.cold3600.ms < 3600, sc.cold3600);
  check('L O-1 session pool (review S1): after a cold checkout the driver connect timeout is restored to 500 ms; a bare connect() on a warm full pool fails at ~500 ms', sc.bareAfterCold.driverTimeoutAfterCold === 500 && sc.bareAfterCold.result === 'timeout' && sc.bareAfterCold.ms < 900, sc.bareAfterCold);
  check('L O-1 session pool (review N4): a caller deadline (1000 ms) caps the cold allowance -- fails CLOSED at ~1000 ms on a 2400 ms wake', String(sc.callerCapped.result).startsWith('fail:') && sc.callerCapped.ms >= 900 && sc.callerCapped.ms < 1400, sc.callerCapped);
  check('L O-1 session pool (review N4): a deliberately tight own budget (200 ms, below the 500 ms acquisition bound) is never extended on a cold pool', String(sc.tightOwnBudget.result).startsWith('fail:') && sc.tightOwnBudget.ms < 600, sc.tightOwnBudget);

  // ---- O-5: waitUntil registration, read-back, genuine failures ---------------------------------------------
  const registered: { at: number; settled: boolean }[] = [];
  let finishAt = 0;
  const stackW = makeStack(app, OAUTH, keys);
  stackW.options.waitUntil = (p) => {
    const rec = { at: performance.now(), settled: false };
    registered.push(rec);
    p.then(() => (rec.settled = true), () => (rec.settled = true));
  };
  const cW = await cluster(1, [stackW]);
  const userW = await app.signIn(`rel01-w-${run}@example.test`);
  cW.route.onRequest = (req, res) => {
    res.once('finish', () => {
      if (String(res.getHeader('location') ?? '').includes('code=')) finishAt = performance.now();
    });
  };
  const connW = await connect(cW, app, userW, '192.0.2.21');
  cW.route.onRequest = undefined;
  await sleep(100);
  out.waitUntil = { registrations: registered.length, registeredBeforeFinish: registered[0] ? registered[0].at <= finishAt : false, settled: registered.every((r) => r.settled), connectOk: connW.ok, exactlyOnce: connW.exactlyOnce };
  check('L O-5 waitUntil: the code-activation commit is registered with the platform hook exactly once per issued code, BEFORE the response finished, and settles', registered.length === 1 && registered[0].at <= finishAt && registered.every((r) => r.settled), out.waitUntil);
  check('L O-5 waitUntil: issuance is unchanged -- the connect succeeds and the code redeems exactly once', connW.ok && connW.exactlyOnce === true, out.waitUntil);
  await cW.close();

  // A throwing platform hook is ignored (handle() still awaits the activation).
  const stackT = makeStack(app, OAUTH, keys);
  stackT.options.waitUntil = () => {
    throw new Error('platform hook failure');
  };
  const cT = await cluster(1, [stackT]);
  const connT = await connect(cT, app, userW, '192.0.2.22');
  check('L O-5 waitUntil: a throwing platform hook never changes the outcome (connect OK, exactly once)', connT.ok && connT.exactlyOnce === true, { ok: connT.ok });
  await cT.close();

  // Genuine failure is NOT suppressed: an unknown commit whose read-back cannot be made stays CodeActivationUnconfirmed.
  const stackG = makeStack(app, OAUTH, keys);
  const inner = stackG.options.adapterStore as OAuthStore;
  stackG.options.adapterStore = { ...inner, confirmIssuedActivation: async () => { throw new Error('store unreadable'); } } as OAuthStore;
  const cG = await cluster(1, [stackG]);
  const startG = auditLines.length;
  cG.route.onRequest = (req, res) => {
    res.once('finish', () => {
      if (String(res.getHeader('location') ?? '').includes('code=')) setImmediate(() => freeze(2500));
    });
  };
  const connG = await connect(cG, app, userW, '192.0.2.23');
  cG.route.onRequest = undefined;
  await sleep(300);
  const gAudits = auditLines.slice(startG).map((l) => JSON.parse(l).aura_mcp_audit).filter((a) => a.event === 'oauth.error' || a.event === 'oauth.code_activation').map((a) => a.errorCode);
  out.genuineUnconfirmed = { audits: gAudits, tokenStatus: connG.tokenStatus, exactlyOnce: connG.exactlyOnce };
  check('L O-5 negative control: when the read-back cannot confirm, the late acknowledgement is still reported as CodeActivationUnconfirmed (no suppression); issuance stays exactly once', gAudits.includes('CodeActivationUnconfirmed') && !gAudits.includes('CodeActivationAckDelayed') && connG.exactlyOnce === true, out.genuineUnconfirmed);
  await cG.close();

  // Read-back states on the real store.
  const store = createPostgresAdapterStore({ db: boundedPool(OAUTH, 'rel01-confirm'), fieldKeys: keys.cookieKeys });
  const Code = new store.factory('AuthorizationCode');
  const cid = `rel01-code-${run}-${randomBytes(6).toString('hex')}`;
  await Code.upsert(cid, { grantId: `rel01-grant-${run}`, accountId: 'rel01-acct', clientId: CLIENT } as never, 60);
  const sPending = await store.confirmIssuedActivation!('AuthorizationCode', cid);
  const act = await store.beginIssuedActivation!('AuthorizationCode', cid);
  const committed = act ? await act.commit() : 'none';
  const sActive = await store.confirmIssuedActivation!('AuthorizationCode', cid);
  await Code.consume(cid);
  const sConsumed = await store.confirmIssuedActivation!('AuthorizationCode', cid);
  const sAbsent = await store.confirmIssuedActivation!('AuthorizationCode', `rel01-none-${run}`);
  out.readBack = { sPending, committed, sActive, sConsumed, sAbsent };
  check('L O-5 read-back: pending -> active (after commit) -> consumed; unknown id -> absent (read-only, bounded)', sPending === 'pending' && committed === 'committed' && sActive === 'active' && sConsumed === 'consumed' && sAbsent === 'absent', out.readBack);

  // ---- O-6: orphaned and expired rows, live credentials untouched ------------------------------------------
  const stackC = makeStack(app, OAUTH, keys);
  const cC = await cluster(1, [stackC]);
  const userC = await app.signIn(`rel01-c-${run}@example.test`);
  const live = await connect(cC, app, userC, '192.0.2.31');
  const orphan = await connect(cC, app, userC, '192.0.2.32');
  const grantOf = async (at: string) => (await admin.query<{ grantId: string }>(`SELECT "grantId" FROM "McpOAuthPayload" WHERE "model" = 'AccessToken' AND "id" = $1`, [storageKey(at)])).rows[0]?.grantId;
  const orphanGrant = orphan.ok ? await grantOf(orphan.at) : undefined;
  // Reproduce the #458 residual state: the grant row is gone, the token row is kept.
  if (orphanGrant) await admin.query(`DELETE FROM "McpOAuthPayload" WHERE "model" = 'Grant' AND "grantId" = $1`, [orphanGrant]);
  const orphanBefore = await mcpCall(cC, cC.instances[0], stackC, orphan.at, '192.0.2.32');
  const cs = stackC.options.adapterStore as OAuthStore;
  const orphanRowsPre = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "grantId" = $1`, [orphanGrant])).rows[0].n;
  // Review S2: the LIVE grant's rows are aged past the in-flight guard too, so only the grant join protects them.
  const liveGrant = live.ok ? await grantOf(live.at) : undefined;
  await admin.query(`UPDATE "McpOAuthPayload" SET "createdAt" = now() - interval '10 minutes' WHERE "grantId" = $1`, [liveGrant]);
  const liveRowsPre = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "grantId" = $1`, [liveGrant])).rows[0].n;
  const tooYoung = await cs.cleanupOrphanedTokens!(500, 120);
  const orphanRowsYoung = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "grantId" = $1`, [orphanGrant])).rows[0].n;
  // Age it (test-only, disposable DB): an orphan older than the in-flight guard.
  await admin.query(`UPDATE "McpOAuthPayload" SET "createdAt" = now() - interval '10 minutes' WHERE "grantId" = $1`, [orphanGrant]);
  const removed = await cs.cleanupOrphanedTokens!(500, 120);
  const removedAgain = await cs.cleanupOrphanedTokens!(500, 120);
  const orphanRowsAfter = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "grantId" = $1`, [orphanGrant])).rows[0].n;
  // Expired rows: one expired Interaction-like row is removed; live rows stay.
  const expId = `rel01-exp-${run}`;
  await admin.query(`INSERT INTO "McpOAuthPayload" ("model","id","payload","expiresAt") VALUES ('Interaction', $1, '{}'::jsonb, now() - interval '1 minute')`, [storageKey(expId)]);
  let expired = 0;
  for (let i = 0; i < 20; i += 1) {
    const n = await cs.cleanupExpired(500);
    expired += n;
    if (n < 500) break;
  }
  const expGone = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "id" = $1`, [storageKey(expId)])).rows[0].n === 0;
  const liveAfter = await mcpCall(cC, cC.instances[0], stackC, live.at, '192.0.2.31');
  const liveRowsAfter = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpOAuthPayload" WHERE "grantId" = $1`, [liveGrant])).rows[0].n;
  const liveSessionOk = (await app.resolveSessionUser({ headers: { cookie: `${app.NAME}=${userC.cookie}` } } as never))?.userId === userC.userId;
  out.cleanup = { orphanBefore: { status: orphanBefore.status, reason: orphanBefore.reason }, orphanRowsPre, liveRowsPre, liveRowsAfter, tooYoung, orphanRowsYoung, removed, removedAgain, orphanRowsAfter, expired, expGone, liveAfter: liveAfter.status, liveSessionOk };
  check('L O-6 the orphaned token (grant gone) cannot authenticate: 401 grant_missing', orphanBefore.status === 401 && orphanBefore.reason === 'grant_missing', out.cleanup);
  check('L O-6 an orphan younger than the in-flight guard (120 s) is left alone (its row count unchanged)', orphanRowsPre >= 1 && orphanRowsYoung === orphanRowsPre, out.cleanup); // (tooYoung counts aged orphans other scenarios left in this database)
  check('L O-6 routine cleanup removes the aged orphaned token rows; a second run removes nothing (idempotent)', removed >= 1 && orphanRowsAfter === 0 && removedAgain === 0, out.cleanup);
  check('L O-6 expired OAuth rows are removed in bounded batches', expGone, out.cleanup);
  check('L O-6 live credentials and sessions are unaffected -- even with their rows AGED past the guard (review S2): every live grant row survives, the live token still authenticates (200) and the Aura session still resolves', liveGrant !== undefined && liveRowsPre >= 2 && liveRowsAfter === liveRowsPre && liveAfter.status === 200 && liveSessionOk, out.cleanup);
  // Refresh-token rotation is not exercised: refresh is disabled in the staging configuration (D3) and in this stack.
  await cC.close();

  // Rate-limit windows: expired rows go, live rows stay.
  await admin.query(`INSERT INTO "McpRateLimitWindow" ("key","windowStart","count","expiresAt") VALUES ($1, now() - interval '2 hours', 1, now() - interval '1 hour'), ($2, now(), 1, now() + interval '1 hour')`, [`rel01-old-${run}`, `rel01-new-${run}`]);
  let rl = 0;
  // A plain limiter on a plain pool, as in mcpLocalOAuth (the Stack limiter sits on an observation facade).
  const cleanLimiter = createPostgresRateLimiter({ pool: boundedPool(OAUTH, 'rel01-rl'), windowMs: 60_000 });
  for (let i = 0; i < 20; i += 1) {
    const n = await cleanLimiter.cleanupExpired(500);
    rl += n;
    if (n < 500) break;
  }
  const rlRows = (await admin.query<{ key: string }>(`SELECT key FROM "McpRateLimitWindow" WHERE key IN ($1, $2)`, [`rel01-old-${run}`, `rel01-new-${run}`])).rows.map((r) => r.key);
  check('L O-6 rate-limit cleanup removes expired windows only', rl >= 1 && JSON.stringify(rlRows) === JSON.stringify([`rel01-new-${run}`]), { rl, rlRows });

  // ---- D6: configurable per-address limit, unchanged ceilings, address tags --------------------------------
  const { preAuthLimitsFromEnv } = await import('../apps/web/lib/mcpLocalOAuth');
  const parse = (v: string | undefined) => {
    try {
      return preAuthLimitsFromEnv({ AURA_MCP_PREAUTH_PER_ADDRESS: v }).perAddress;
    } catch {
      return 'refused';
    }
  };
  const parsed = { unset: parse(undefined), empty: parse(''), v600: parse('600'), v0: parse('0'), v6001: parse('6001'), neg: parse('-5'), junk: parse('12a'), big: parse('99999') };
  out.perAddressConfig = parsed;
  check('L D6 AURA_MCP_PREAUTH_PER_ADDRESS: unset/empty = 120 (default kept); 600 accepted; 0, 6001, -5, 12a, 99999 refused (fail closed)', parsed.unset === 120 && parsed.empty === 120 && parsed.v600 === 600 && ['v0', 'v6001', 'neg', 'junk', 'big'].every((k) => (parsed as Record<string, unknown>)[k] === 'refused'), parsed);
  check('L D6 unchanged: per-user 60/min, per-client 600/min, pre-auth global 6000/min with 16 shards', DEFAULT_RATE_LIMITS.perUser === 60 && DEFAULT_RATE_LIMITS.perClient === 600 && DEFAULT_PREAUTH_LIMITS.global === 6000 && DEFAULT_PREAUTH_LIMITS.perAddress === 120 && defaultGlobalShards(6000) === 16);
  // 600/min candidate: one address gets exactly 600 admissions in a window, the 601st is 429-limited by its address row.
  const lim600 = createPostgresRateLimiter({ pool: boundedPool(OAUTH, 'rel01-600'), windowMs: 60_000 });
  const addr = `198.51.100.${(parseInt(run.slice(0, 2), 16) % 200) + 1}`;
  const hb = createBucketHasher(randomBytes(32));
  let admitted600 = 0;
  let firstRefusal: string | undefined;
  for (let i = 0; i < 601; i += 1) {
    const d = await lim600.check(buildPreAuthRules('preauth-mcp', addr, { perAddress: 600, global: 6000 }, undefined, hb));
    if (d.allowed) admitted600 += 1;
    else if (!firstRefusal) firstRefusal = `${d.limitedBy}`;
  }
  const addrKey = buildPreAuthRules('preauth-mcp', addr, { perAddress: 600, global: 6000 }, undefined, hb).find((r) => r.key.startsWith('preauth-mcp:addr:'))!.key;
  const addrCount = (await admin.query<{ count: number }>(`SELECT "count" FROM "McpRateLimitWindow" WHERE "key" = $1`, [addrKey])).rows[0]?.count;
  out.perAddress600 = { admitted600, firstRefusal, addrCount };
  check('L D6 600/min staging candidate: one address bucket admits exactly 600 per window, the 601st is refused (429 path) by its address row, which holds 600 (global 6000 / 16 shards unchanged)', admitted600 === 600 && firstRefusal === 'preauth-mcp' && addrCount === 600, out.perAddress600);
  // Address tags: daily-rotating, 8 hex, only on authenticated requests, never in the log line.
  const k = randomBytes(32);
  const t1 = auditAddressTag(k, 'preauth-mcp:addr:abc', new Date('2026-12-11T01:00:00Z'));
  const t2 = auditAddressTag(k, 'preauth-mcp:addr:abc', new Date('2026-12-11T23:00:00Z'));
  const t3 = auditAddressTag(k, 'preauth-mcp:addr:abc', new Date('2026-12-12T01:00:00Z'));
  const t4 = auditAddressTag(k, 'preauth-mcp:addr:def', new Date('2026-12-11T01:00:00Z'));
  check('L D6 address tag: 8 hex digits, stable within a UTC day, different across days and buckets', /^[0-9a-f]{8}$/.test(t1) && t1 === t2 && t1 !== t3 && t1 !== t4, { t1, t3, t4 });

  // ---- D7: durable audit store -----------------------------------------------------------------------------
  await admin.query(`DELETE FROM "McpAuditEvent" WHERE "clientId" = $1`, [`rel01-${run}`]);
  await admin.query(`DELETE FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [`rel01-${run}`]);
  const auditPool = new Pool({ connectionString: OAUTH, ...MCP_PG_POOL_BOUNDS, max: 2 });
  pools.push(auditPool);
  const logs: string[] = [];
  const as = createMcpAuditStore(auditPool, { log: (l) => logs.push(l), waitUntil: () => undefined });
  const persisted: SanitizedAuditEvent[] = [];
  const lines: string[] = [];
  const sink = createRedactingAuditSink({ write: (l) => lines.push(l), knownTools: ['find_best_time'], userRefKey: keys.auditKey, persist: (e) => (persisted.push(e), as.persist(e)) });
  const leakBait = { token: `at-${randomBytes(12).toString('hex')}`, email: `rel01-${run}@example.test`, cookie: `ck-${randomBytes(12).toString('hex')}` };
  secrets.push(leakBait.token, leakBait.cookie);
  for (let i = 0; i < 50; i += 1) {
    sink({ event: 'mcp.request', outcome: 'ok', status: 200, clientId: `rel01-${run}`, userId: `user-${i % 5}`, rpcMethod: 'tools/call', tool: 'find_best_time', latencyMs: 100 + i, addressTag: auditAddressTag(k, `b${i % 3}`) });
  }
  // Hostile input: free text in every string field must not reach storage.
  sink({ event: 'mcp.request', outcome: `token ${leakBait.token}`, errorCode: leakBait.email, clientId: `rel01-${run}`, userId: leakBait.email, tool: leakBait.cookie, rpcMethod: leakBait.token, reason: leakBait.email, cause: leakBait.token, limitedBy: leakBait.cookie, addressTag: leakBait.token } as never);
  await as.flush();
  await sleep(50);
  await as.flush();
  const rows = (await admin.query(`SELECT * FROM "McpAuditEvent" WHERE "clientId" = $1`, [`rel01-${run}`])).rows as Record<string, unknown>[];
  const dump = JSON.stringify(rows);
  const tagsInLog = lines.some((l) => l.includes('addressTag'));
  const distinct = (await admin.query<{ n: number }>(`SELECT count(DISTINCT "addressTag")::int n FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [`rel01-${run}`])).rows[0].n;
  const eventCols = (await admin.query<{ c: string }>(`SELECT column_name c FROM information_schema.columns WHERE table_name = 'McpAuditEvent'`)).rows.map((r) => r.c);
  const bucketCols = (await admin.query<{ c: string }>(`SELECT column_name c FROM information_schema.columns WHERE table_name = 'McpAddressBucketDay' ORDER BY ordinal_position`)).rows.map((r) => r.c);
  out.auditStore = { rows: rows.length, stats: as.stats(), tagsInLog, distinctTags: distinct, bucketCols };
  check('L D7 every sanitized event is stored durably (51 rows) with the sanitizer fields only', rows.length === 51 && as.stats().written === 51 && as.stats().dropped === 0, out.auditStore);
  check('L D7 sensitive-data exclusion: no token, email, cookie or raw user id reaches storage (free text normalised away; userRef is the keyed pseudonym)', !dump.includes(leakBait.token) && !dump.includes(leakBait.email) && !dump.includes(leakBait.cookie) && !dump.includes('user-1') && rows.every((r) => r.userRef === null || /^[0-9a-f]{16}$/.test(String(r.userRef))), { sample: rows[rows.length - 1] });
  check('L D7/D6 the address tag is stored only in the (day, client, tag) aggregate -- never with a user or time (review S3), never in an event row, never in the log line -- and counts distinct buckets per client per day', distinct === 3 && !tagsInLog && !eventCols.includes('addressTag') && JSON.stringify(bucketCols) === '["day","clientId","addressTag"]', out.auditStore);
  // Defence in depth: the table refuses free text even from a faulty writer.
  const refused = await admin.query(`INSERT INTO "McpAuditEvent" ("ts","event","outcome","userRef") VALUES (now(), 'mcp.request', 'ok', $1)`, [leakBait.email]).then(() => false, () => true);
  const refused2 = await admin.query(`INSERT INTO "McpAuditEvent" ("ts","event","outcome") VALUES (now(), 'mcp.request', $1)`, [`token ${leakBait.token}`]).then(() => false, () => true);
  check('L D7 CHECK constraints refuse free text written directly (userRef / outcome shapes)', refused && refused2);
  // Failure behaviour: an unreachable database never throws into the request path; events are counted as dropped.
  const deadPool = new Pool({ connectionString: 'postgresql://synthetic@127.0.0.1:1/none', connectionTimeoutMillis: 300, max: 1 });
  deadPool.on('error', () => undefined);
  pools.push(deadPool);
  const deadLogs: string[] = [];
  const dead = createMcpAuditStore(deadPool, { log: (l) => deadLogs.push(l), waitUntil: () => undefined });
  const deadSink = createRedactingAuditSink({ write: () => undefined, persist: dead.persist });
  let threw = false;
  try {
    for (let i = 0; i < AUDIT_MAX_QUEUE + 200; i += 1) deadSink({ event: 'mcp.request', outcome: 'ok', status: 200 });
  } catch {
    threw = true;
  }
  const queuedPeak = dead.stats().queued;
  await dead.flush();
  await sleep(50);
  await dead.flush();
  const ds = dead.stats();
  out.auditFailure = { threw, queuedPeak, ...ds, logLines: deadLogs.length, logSample: deadLogs[0] };
  check('L D7 failure behaviour: a dead audit database never throws into the request; the queue is bounded (<= 1000) and every event is counted as dropped', !threw && queuedPeak <= AUDIT_MAX_QUEUE && ds.written === 0 && ds.dropped === AUDIT_MAX_QUEUE + 200 && ds.queued === 0, out.auditFailure);
  check('L D7 failure log lines carry a class and counts only (no event content)', deadLogs.length > 0 && deadLogs.every((l) => /^\[aura-mcp-audit-store\] (write failed \([A-Za-z]+\); \d+ event\(s\) dropped, \d+ total|queue full; \d+ event\(s\) dropped in total)$/.test(l)), deadLogs.slice(0, 2));
  // Retention: rows older than 30 days are removed in bounded batches; recent rows stay.
  await admin.query(`UPDATE "McpAuditEvent" SET "ts" = now() - interval '31 days' WHERE "clientId" = $1 AND "latencyMs" < 120`, [`rel01-${run}`]);
  const aged = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAuditEvent" WHERE "clientId" = $1 AND "ts" < now() - interval '30 days'`, [`rel01-${run}`])).rows[0].n;
  let retained = 0;
  for (let i = 0; i < 20; i += 1) {
    const n = await as.cleanupExpired(5000);
    retained += n;
    if (n < 5000) break;
  }
  const left = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAuditEvent" WHERE "clientId" = $1`, [`rel01-${run}`])).rows[0].n;
  await admin.query(`INSERT INTO "McpAddressBucketDay" ("day","clientId","addressTag") VALUES ((now() AT TIME ZONE 'UTC')::date - 31, $1, 'abcdef01')`, [`rel01-${run}`]);
  const oldBucketsBefore = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAddressBucketDay" WHERE "clientId" = $1 AND "day" < (now() AT TIME ZONE 'UTC')::date - 30`, [`rel01-${run}`])).rows[0].n;
  const retainedB = await as.cleanupExpired(5000);
  const oldBucketsAfter = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAddressBucketDay" WHERE "clientId" = $1 AND "day" < (now() AT TIME ZONE 'UTC')::date - 30`, [`rel01-${run}`])).rows[0].n;
  check('L D7 retention: events and bucket-day rows older than 30 days are deleted, newer ones kept; a repeat deletes nothing', aged === 20 && retained >= 20 && left === 31 && oldBucketsBefore === 1 && retainedB >= 1 && oldBucketsAfter === 0 && (await as.cleanupExpired(5000)) === 0, { aged, retained, left, oldBucketsBefore, oldBucketsAfter });
  // Storage growth estimate (bytes per stored event, table + indexes).
  const g0 = (await admin.query<{ b: string }>(`SELECT pg_total_relation_size('"McpAuditEvent"')::text b`)).rows[0].b;
  const w0 = as.stats().written;
  // Fed in chunks below the queue bound (the bound itself is covered by the failure check above).
  for (let chunk = 0; chunk < 4; chunk += 1) {
    for (let i = 0; i < 500; i += 1) as.persist(sanitizeAuditEvent({ event: 'mcp.request', outcome: 'ok', status: 200, clientId: `rel01-${run}`, userId: `u${i % 30}`, rpcMethod: 'tools/call', tool: 'find_best_time', latencyMs: 150, addressTag: auditAddressTag(k, `b${i % 4}`) }, undefined, new Set(['find_best_time']), keys.auditKey));
    for (let w = 0; w < 50 && as.stats().queued > 0; w += 1) {
      await as.flush();
      await sleep(10);
    }
  }
  const g1 = (await admin.query<{ b: string }>(`SELECT pg_total_relation_size('"McpAuditEvent"')::text b`)).rows[0].b;
  const grown = as.stats().written - w0;
  const perEvent = Math.round((Number(g1) - Number(g0)) / Math.max(1, grown));
  out.auditGrowth = { events: grown, bytesPerEvent: perEvent, dropped: as.stats().dropped, at10kPerDayFor30DaysMB: Math.round((perEvent * 10_000 * 30) / 1e6) };
  check('L D7 storage growth is small and bounded by retention: all 2000 events written, < 1 KB per event (10k events/day x 30 days well under the 1 GB free storage)', grown === 2000 && perEvent > 0 && perEvent < 1024 && (perEvent * 10_000 * 30) / 1e6 < 300, out.auditGrowth);
  await admin.query(`DELETE FROM "McpAuditEvent" WHERE "clientId" = $1`, [`rel01-${run}`]);
  await admin.query(`DELETE FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [`rel01-${run}`]);

  // Serverless lifecycle (acceptance check 1): only the waitUntil promises registered DURING a request's
  // persist() are awaited -- never flush() -- and the event must be stored once they settle, including an
  // event that arrives while an earlier flush is already in flight.
  {
    const wuClient = `rel01-wu-${run}`;
    const regs: Promise<unknown>[] = [];
    let inRequest = false;
    const wu = createMcpAuditStore(auditPool, { log: () => undefined, waitUntil: (p) => { if (inRequest) regs.push(p); } });
    const request = (n: number, tagged: boolean) => {
      inRequest = true;
      try {
        for (let i = 0; i < n; i += 1) wu.persist(sanitizeAuditEvent({ event: 'mcp.request', outcome: 'ok', status: 200, clientId: wuClient, latencyMs: i, ...(tagged ? { addressTag: auditAddressTag(k, `wu${i}`) } : {}) }, undefined, new Set(), keys.auditKey));
      } finally {
        inRequest = false;
      }
    };
    request(150, false); // request 1: its flush starts on the next tick
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    const inFlight = wu.stats().queued < 150; // request 1's first batch has been taken
    // Request 2 arrives while that flush is in flight. Its address tags are not in the in-flight flush (tags
    // are taken once, at its start), so they are stored only if request 2's own promise covers a later flush.
    request(3, true);
    const registered = regs.length;
    await Promise.all(regs);
    const stored = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAuditEvent" WHERE "clientId" = $1`, [wuClient])).rows[0].n;
    const tagRows = (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [wuClient])).rows[0].n;
    out.auditLifecycle = { inFlight, registered, stored, tagRows, stats: wu.stats() };
    check('L D7 lifecycle: every enqueue registers the pending write with waitUntil from its own request (review SF-1); once those promises settle every event and address tag is stored, including ones enqueued during an in-flight flush (no flush() call)', inFlight && registered === 153 && stored === 153 && tagRows === 3 && wu.stats().dropped === 0 && wu.stats().tagsDropped === 0, out.auditLifecycle);
    await admin.query(`DELETE FROM "McpAuditEvent" WHERE "clientId" = $1`, [wuClient]);
    await admin.query(`DELETE FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [wuClient]);
  }
  // Tag-set overflow is counted and logged (class and count only), like the event queue.
  {
    const tagLogs: string[] = [];
    const full = createMcpAuditStore(deadPool, { log: (l) => tagLogs.push(l), waitUntil: () => undefined });
    const tagged = (from: number, n: number) => {
      for (let i = from; i < from + n; i += 1) full.persist({ ts: new Date().toISOString(), event: 'mcp.request', outcome: 'ok', clientId: `rel01-tags-${run}`, addressTag: i.toString(16).padStart(8, '0') } as SanitizedAuditEvent);
    };
    tagged(0, AUDIT_MAX_QUEUE); // queue and tag set both full
    await full.flush(); // dead database: all events dropped, one tag batch (100) dropped, 900 tags still waiting
    tagged(AUDIT_MAX_QUEUE, 150); // the queue has room again; the tag set takes 100 more, then overflows by 50
    const tagsDropped = full.stats().tagsDropped;
    out.tagOverflow = { tagsDropped, logs: tagLogs.filter((l) => l.includes('tag')).slice(0, 2) };
    check('L D6 address-tag overflow is bounded, counted and logged with counts only', tagsDropped === 150 && tagLogs.some((l) => /^\[aura-mcp-audit-store\] tag set full; \d+ tag\(s\) dropped in total$/.test(l)), out.tagOverflow);
  }
  // Scheduled cleanup coverage (acceptance check 2): the daily route's MCP part, end to end through the app's
  // own MCP state, removes aged audit events AND address-bucket rows, keeps fresh ones, and is idempotent.
  {
    const schedClient = `rel01-sched-${run}`;
    await admin.query(`INSERT INTO "McpAuditEvent" ("ts","event","outcome","clientId") VALUES (now() - interval '31 days', 'mcp.request', 'ok', $1), (now(), 'mcp.request', 'ok', $1)`, [schedClient]);
    await admin.query(`INSERT INTO "McpAddressBucketDay" ("day","clientId","addressTag") VALUES ((now() AT TIME ZONE 'UTC')::date - 31, $1, 'abcdef02'), ((now() AT TIME ZONE 'UTC')::date, $1, 'abcdef03')`, [schedClient]);
    await admin.query(`INSERT INTO "McpRateLimitWindow" ("key","windowStart","count","expiresAt") VALUES ($1, now() - interval '2 hours', 1, now() - interval '1 hour')`, [`rel01-sched-old-${run}`]);
    const saved = { mode: process.env.AURA_MCP_AUTH_MODE, store: process.env.AURA_MCP_OAUTH_STORE, en: process.env.AURA_MCP_REMOTE_ENABLED, res: process.env.AURA_MCP_RESOURCE_URL, as: process.env.AURA_MCP_AUTHORIZATION_SERVER, node: process.env.NODE_ENV };
    Object.assign(process.env, { AURA_MCP_AUTH_MODE: 'local-dev', AURA_MCP_OAUTH_STORE: 'postgres', AURA_MCP_REMOTE_ENABLED: '1', AURA_MCP_RESOURCE_URL: 'http://127.0.0.1:9/api/mcp', AURA_MCP_AUTHORIZATION_SERVER: 'http://127.0.0.1:9' });
    const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    try {
      const { runDailyCleanup } = await import('../apps/web/lib/dailyCleanup');
      const r1 = await runDailyCleanup();
      const remaining = async () => ({
        events: (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpAuditEvent" WHERE "clientId" = $1`, [schedClient])).rows[0].n,
        buckets: (await admin.query<{ d: string }>(`SELECT "addressTag" d FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [schedClient])).rows.map((x) => x.d),
        window: (await admin.query<{ n: number }>(`SELECT count(*)::int n FROM "McpRateLimitWindow" WHERE key = $1`, [`rel01-sched-old-${run}`])).rows[0].n,
      });
      const after1 = await remaining();
      const r2 = await runDailyCleanup();
      const after2 = await remaining();
      const mcp1 = r1.mcpStoreCleanup as Record<string, { deleted?: number; error?: string; skipped?: string }>;
      const parts = ['oauthExpired', 'oauthOrphaned', 'rateLimitWindows', 'auditEvents'];
      process.env.NODE_ENV = 'production'; // a Production build (no staging-remote opt-in): the MCP part never runs
      const rProd = await runDailyCleanup();
      out.scheduledCleanup = { r1, after1, after2, prod: rProd.mcpStoreCleanup };
      check('L O-6/D7 scheduled daily cleanup (runDailyCleanup): every MCP part runs without error; aged audit events and address-bucket rows and expired limiter windows are removed, fresh ones kept; a second run leaves them unchanged',
        parts.every((p) => typeof mcp1[p]?.deleted === 'number') && (mcp1.auditEvents.deleted ?? 0) >= 2 && after1.events === 1 && JSON.stringify(after1.buckets) === '["abcdef03"]' && after1.window === 0 && JSON.stringify(after2) === JSON.stringify(after1) && 'authSessionCleanup' in r2, out.scheduledCleanup);
      check('L O-6 Production exclusion: in a Production build without the staging-remote opt-in the MCP part is skipped (mcp_disabled)', JSON.stringify(rProd.mcpStoreCleanup) === '{"skipped":"mcp_disabled"}', rProd.mcpStoreCleanup);
    } finally {
      restore('AURA_MCP_AUTH_MODE', saved.mode);
      restore('AURA_MCP_OAUTH_STORE', saved.store);
      restore('AURA_MCP_REMOTE_ENABLED', saved.en);
      restore('AURA_MCP_RESOURCE_URL', saved.res);
      restore('AURA_MCP_AUTHORIZATION_SERVER', saved.as);
      restore('NODE_ENV', saved.node);
      await admin.query(`DELETE FROM "McpAuditEvent" WHERE "clientId" = $1`, [schedClient]);
      await admin.query(`DELETE FROM "McpAddressBucketDay" WHERE "clientId" = $1`, [schedClient]);
    }
  }

  // ---- O-7: copy only (behaviour unchanged; covered by the session-binding tests) ---------------------------
  const stackP = makeStack(app, OAUTH, keys);
  const cP = await cluster(1, [stackP]);
  const browser = new AddrBrowser(cP.origin, '192.0.2.41');
  browser.jar.set(app.NAME, userW.cookie);
  const verifier = b64(randomBytes(32));
  secrets.push(verifier);
  const q = new URLSearchParams({ client_id: CLIENT, redirect_uri: REDIRECT, response_type: 'code', scope: MCP_SCOPE, resource: cP.resource, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state: 's' });
  let res = await browser.fetch(`/oauth/authorize?${q}`);
  let html = '';
  for (let i = 0; i < 10; i += 1) {
    const loc = res.headers.get('location');
    if (loc && !loc.startsWith(REDIRECT)) res = await browser.fetch(loc);
    else {
      html = await res.text();
      break;
    }
  }
  check('L O-7 consent copy: access lasts up to 10 minutes then the assistant asks again; signing out does not disconnect; another account connecting in this browser ends it; Disconnect stops access immediately',
    /Each access lasts up to 10 minutes/.test(html) && /Signing out of Aura does <strong>not<\/strong> disconnect it/.test(html) && /different Aura account later connects an assistant in this browser/.test(html) && /To stop access immediately, disconnect it/.test(html), html.slice(0, 200));
  await cP.close();
  metrics.rel01 = out;
}

async function main() {
  Object.assign(process.env, { NODE_ENV: 'development' });
  await admin.query(`TRUNCATE "McpRateLimitWindow"`);
  const app = await loadApp();
  const keys = sharedKeys();
  const proxy = await startProxy(RTT_MS);
  const started = Date.now();
  await scenarioNormal(app, proxy, keys);
  await scenarioOverload(app, proxy, keys);
  await scenarioColdStart(keys);
  await scenarioFreeze(app, keys);
  await scenarioRotation(app, proxy, keys);
  await scenarioRel01(app, keys);
  metrics.seconds = Math.round((Date.now() - started) / 1000);

  // Privacy: no token, code, cookie or verifier reaches the audit; every line is the redacted shape.
  const leaked = secrets.filter((s) => s.length >= 8 && auditLines.some((l) => l.includes(s))).length;
  check(`P audit (${auditLines.length} lines) contains no token, code, cookie or verifier`, leaked === 0, leaked);
  console.log(`STG04_METRICS ${JSON.stringify(metrics)}`);
  if (process.env.STG04_EVIDENCE_FILE) fs.writeFileSync(process.env.STG04_EVIDENCE_FILE, JSON.stringify(metrics, null, 2) + '\n');
}

main()
  .catch((err) => {
    console.error(err);
    check('no unexpected exception', false, err instanceof Error ? err.message : String(err));
  })
  .finally(async () => {
    for (const p of proxies) p.kill();
    await Promise.allSettled([...pools.map((p) => p.end()), aura.end(), admin.end()]);
    const { getSessionPool } = await import('../apps/web/lib/session');
    await getSessionPool().end().catch(() => undefined);
    summary('MCP-STG-04 Phase A');
  });
