/**
 * AURA-MCP-STG-03-FIX-02 -- session-bound access tokens, end to end, on the
 * staging-shaped authorization server (F-4 regression coverage).
 *
 * STG-03 (re-run) saw /api/mcp refuse freshly issued tokens with
 * `invalid_token`. Staging issues SESSION-BOUND tokens: refresh is disabled,
 * so no grant carries offline_access and oidc-provider sets
 * `expiresWithSession`. Every earlier DB test connected with offline_access,
 * so this path never reached the Postgres store in CI. (F-4's root cause was
 * the bundling of oidc-provider into the minified /api/mcp App Router bundle --
 * test/mcpStg03Fix02.test.ts; this file covers the token lifecycle itself.)
 *
 * Real pieces: createAuraOAuthServer with the staging_remote option set
 * (refresh disabled, configured-style keys, non-loopback peers allowed, a
 * static client plus an allowlisted CIMD entry so the CIMD feature is on),
 * the real Postgres OAuth adapter, the real Aura consent-finalization hooks
 * (lib/mcpLocalOAuth mcpConsentFinalizationHooks), the real verify-code sign-in
 * and session lookup, handleRemoteMcpRequest (the /api/mcp handler) and the
 * real find_best_time engine. Three independent server instances share only
 * the store (like separate serverless functions); requests rotate across them.
 *
 *   DATABASE_URL=... AURA_MCP_OAUTH_DATABASE_URL=... AUTH_SECRET=... npx ts-node test/mcpStg03Fix02Db.test.ts
 */
import { createHash, randomBytes } from 'crypto';
import { Pool } from 'pg';
import { NextRequest } from '../apps/web/node_modules/next/server';
import { createAuraOAuthServer, type AuraOAuthServerOptions } from '../packages/mcp-tools/src/auth/authorizationServer';
import { createPostgresAdapterStore, storageKey } from '../packages/mcp-tools/src/auth/postgresAdapter';
import { createRedactingAuditSink, TOKEN_REJECT_REASONS } from '../packages/mcp-tools/src/security/audit';
import { handleRemoteMcpRequest, MCP_SCOPE, type RemoteMcpDeps } from '../packages/mcp-tools/src/http/remoteMcpHandler';
import { executeFindBestTimeRemote } from '../packages/mcp-tools/src/findBestTimeRemote';
import { toFindBestTimeToolResult } from '../packages/mcp-tools/src/findBestTimeTool';
import { Browser, b64, check, sharedKeys, startCluster, summary, type Cluster } from './mcpOAuthI2bHarness';

const AURA = process.env.DATABASE_URL ?? '';
const OAUTH = process.env.AURA_MCP_OAUTH_DATABASE_URL ?? '';
for (const u of [AURA, OAUTH]) {
  if (!u || !['127.0.0.1', 'localhost', '::1'].includes(new URL(u).hostname)) {
    console.error('Refusing: DATABASE_URL and AURA_MCP_OAUTH_DATABASE_URL must be disposable loopback databases.');
    process.exit(2);
  }
}
if (new URL(AURA).pathname === new URL(OAUTH).pathname && new URL(AURA).port === new URL(OAUTH).port) {
  console.error('Refusing: the Aura and OAuth databases must be different databases.');
  process.exit(2);
}

const CLIENT = 'fix02-static-client';
const CLIENT_R = 'fix02-refresh-client';
const CIMD_ID = 'https://assistant.fix02.example/oauth/client.json'; // allowlisted, never fetched
const REDIRECT = 'http://127.0.0.1:8976/callback';
const NOW = new Date('2026-11-21T03:30:00.000Z');
const FIND_ARGS = { taskTitle: 'fix02 synthetic task', durationMinutes: 30, location: { latitude: 13.0827, longitude: 80.2707 }, timezone: 'Asia/Kolkata', horizon: 'TOMORROW', referenceTime: '2026-11-21T09:00:00+05:30' };

const aura = new Pool({ connectionString: AURA, max: 4 });
const oauth = new Pool({ connectionString: OAUTH, max: 6 });
const auditLines: string[] = [];
const secrets: string[] = []; // every token/code/verifier/cookie value seen; none may reach the audit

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

/** The staging_remote option set (lib/mcpLocalOAuth getStagingRemoteMcpAuth), on loopback. */
function stagingShaped(app: App, refresh: boolean): Partial<AuraOAuthServerOptions> {
  const keys = sharedKeys();
  return {
    keys,
    clients: [
      { client_id: CLIENT, redirect_uris: [REDIRECT], label: 'FIX-02 static client' },
      ...(refresh ? [{ client_id: CLIENT_R, redirect_uris: [REDIRECT], label: 'FIX-02 refresh client', allow_refresh: true }] : []),
    ],
    cimdClients: [{ client_id: CIMD_ID, label: 'FIX-02 CIMD (allowlisted, unused)' }],
    resolveSessionUser: app.resolveSessionUser,
    consentFinalization: app.hooks,
    signInUrl: (returnTo: string) => `/connect/sign-in?returnTo=${encodeURIComponent(returnTo)}`,
    connectionsUrl: '/connect/apps',
    audit: createRedactingAuditSink({ write: (l) => auditLines.push(l), knownTools: ['find_best_time'] }),
    adapterStore: createPostgresAdapterStore({ db: oauth, fieldKeys: keys.cookieKeys }),
    refreshTokens: refresh ? { enabled: true } : { enabled: false },
    allowNonLoopbackPeers: true,
  };
}

interface Conn {
  browser: Browser;
  code?: string;
  status: number;
  json: Record<string, unknown>;
  at: string;
}

/** Real browser authorization (Aura session cookie) + consent + PKCE code redemption. */
async function connect(c: Cluster, app: App, cookie: string, opts: { scope?: string; clientId?: string; browser?: Browser } = {}): Promise<Conn> {
  const browser = opts.browser ?? new Browser(c.origin);
  browser.jar.set(app.NAME, cookie);
  const verifier = b64(randomBytes(32));
  secrets.push(verifier);
  const q = new URLSearchParams({ client_id: opts.clientId ?? CLIENT, redirect_uri: REDIRECT, response_type: 'code', scope: opts.scope ?? MCP_SCOPE, resource: c.resource, code_challenge: b64(createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', state: 's' });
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
  if (!code) return { browser, status: 0, json: {}, at: '' };
  secrets.push(code);
  const t = await fetch(`${c.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: opts.clientId ?? CLIENT, code_verifier: verifier, resource: c.resource }) });
  const json = (await t.json()) as Record<string, unknown>;
  for (const k of ['access_token', 'refresh_token']) if (typeof json[k] === 'string') secrets.push(json[k] as string);
  return { browser, code, status: t.status, json, at: String(json.access_token ?? '') };
}

/** One /api/mcp request through the real handler on resource instance `i` (default: the last one). */
async function mcp(c: Cluster, i: number, authorization: string | null, method: string, params: unknown): Promise<{ status: number; body: any; www: string | null; text: string }> {
  const rs = c.instances[i];
  const deps: RemoteMcpDeps = {
    config: { resourceUrl: c.resource, authorizationServer: c.origin },
    verifyAccessToken: rs.verifyAccessToken,
    verifyAccessTokenDetailed: rs.verifyAccessTokenDetailed,
    isClientAllowed: rs.isClientAllowed,
    now: () => NOW,
    audit: createRedactingAuditSink({ write: (l) => auditLines.push(l), knownTools: ['find_best_time'] }),
  };
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' };
  if (authorization !== null) headers.authorization = authorization;
  const res = await handleRemoteMcpRequest(new Request(c.resource, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), deps);
  const text = await res.text();
  let body: any = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body, www: res.headers.get('www-authenticate'), text };
}
const bearer = (t: string) => `Bearer ${t}`;
const lastAudit = (): Record<string, unknown> => JSON.parse(auditLines[auditLines.length - 1]).aura_mcp_audit;

/** The stored row of a provider model (payload as stored). */
async function row(model: string, id: string): Promise<Record<string, any> | undefined> {
  return (await oauth.query(`SELECT "payload" FROM "McpOAuthPayload" WHERE "model" = $1 AND "id" = $2`, [model, storageKey(id)])).rows[0]?.payload;
}
async function patchToken(at: string, set: Record<string, unknown>): Promise<void> {
  await oauth.query(`UPDATE "McpOAuthPayload" SET "payload" = "payload" || $3::jsonb WHERE "model" = $1 AND "id" = $2`, ['AccessToken', storageKey(at), JSON.stringify(set)]);
}

/** Expect the uniform 401 invalid_token challenge, with `reason` only in the audit. */
async function refused(c: Cluster, label: string, authorization: string, reason: string, i = 2) {
  const r = await mcp(c, i, authorization, 'tools/list', {});
  const a = lastAudit();
  check(`${label}: 401 invalid_token`, r.status === 401 && /error="invalid_token"/.test(r.www ?? '') && r.body?.error === 'invalid_token', { status: r.status, www: r.www });
  check(`${label}: audit reason ${reason} (internal only)`, a.outcome === 'invalid_token' && a.reason === reason, a);
  check(`${label}: response does not disclose the reason`, !r.text.includes(reason) && !(r.www ?? '').includes(reason));
  return r;
}

async function main() {
  Object.assign(process.env, { NODE_ENV: 'development' });
  const app = await loadApp();
  const run = randomBytes(4).toString('hex');
  const A = await app.signIn(`fix02-a-${run}@example.test`);
  const B = await app.signIn(`fix02-b-${run}@example.test`);

  // ---------------------------------------------------------------- staging-shaped cluster (refresh disabled)
  const c = await startCluster(3, stagingShaped(app, false));
  try {
    // S1 -- issuance and authenticated invocation, across instances
    const a1 = await connect(c, app, A.cookie);
    check('S1 token: code+PKCE redemption 200, no refresh token (refresh disabled)', a1.status === 200 && typeof a1.json.access_token === 'string' && a1.json.refresh_token === undefined, a1.json);
    const stored = await row('AccessToken', a1.at);
    check('S1 token: stored session-bound (expiresWithSession, sessionUid set, no offline_access)', stored?.expiresWithSession === true && typeof stored?.sessionUid === 'string' && !String(stored?.scope ?? '').includes('offline_access'), stored && { ews: stored.expiresWithSession, scope: stored.scope });
    for (const i of [0, 1, 2]) {
      const v = await c.instances[i].verifyAccessTokenDetailed(a1.at, c.resource);
      check(`S1 verify on instance ${i}: accepted, user A, client ${CLIENT}`, v.ok && v.access.userId === A.userId && v.access.clientId === CLIENT, v);
    }
    const list = await mcp(c, 2, bearer(a1.at), 'tools/list', {});
    check('S1 /api/mcp tools/list with the session-bound token: 200, exactly find_best_time', list.status === 200 && list.body?.result?.tools?.length === 1 && list.body.result.tools[0].name === 'find_best_time', list.body);
    const call = await mcp(c, 1, bearer(a1.at), 'tools/call', { name: 'find_best_time', arguments: FIND_ARGS });
    const expected = toFindBestTimeToolResult(executeFindBestTimeRemote(FIND_ARGS, () => NOW));
    check('S1 /api/mcp tools/call find_best_time: 200, matches the engine result exactly', call.status === 200 && !call.body?.result?.isError && JSON.stringify(call.body?.result?.structuredContent) === JSON.stringify(expected.structuredContent), { status: call.status });
    check('S1 find_best_time returned ranked candidates', Array.isArray(call.body?.result?.structuredContent?.candidates) && call.body.result.structuredContent.candidates.length > 0);
    const okAudit = auditLines.map((l) => JSON.parse(l).aura_mcp_audit).filter((x) => x.event === 'mcp.request' && x.outcome === 'ok');
    check('S1 success audit carries no rejection reason', okAudit.length >= 2 && okAudit.every((x) => x.reason === undefined));

    // S2 -- unknown, malformed, expired, wrong resource / audience / scope
    await refused(c, 'S2 unknown token', bearer(b64(randomBytes(32))), 'token_not_found');
    await refused(c, 'S2 malformed bearer header', `Bearer ${a1.at} extra`, 'bearer_malformed');
    const over = await c.instances[2].verifyAccessTokenDetailed('x'.repeat(600), c.resource);
    check('S2 oversized token: token_malformed', !over.ok && over.reason === 'token_malformed');
    const wrongRes = await c.instances[2].verifyAccessTokenDetailed(a1.at, 'http://127.0.0.1:1/api/mcp');
    check('S2 wrong resource: resource_mismatch', !wrongRes.ok && wrongRes.reason === 'resource_mismatch');

    const a2 = await connect(c, app, A.cookie);
    await patchToken(a2.at, { exp: Math.floor(Date.now() / 1000) - 5 });
    await refused(c, 'S2 expired token', bearer(a2.at), 'token_expired');

    const a2b = await connect(c, app, A.cookie);
    await patchToken(a2b.at, { exp: String(Math.floor(Date.now() / 1000) + 3600) });
    await refused(c, 'S2 token whose stored exp is not a number (library type check kept)', bearer(a2b.at), 'token_malformed');

    const a3 = await connect(c, app, A.cookie);
    await patchToken(a3.at, { aud: 'http://127.0.0.1:1/api/mcp' });
    await refused(c, 'S2 wrong audience', bearer(a3.at), 'audience_mismatch');

    const a4 = await connect(c, app, A.cookie);
    await patchToken(a4.at, { scope: 'openid' });
    const scoped = await mcp(c, 2, bearer(a4.at), 'tools/list', {});
    check('S2 token without aura.planning.read: 403 insufficient_scope', scoped.status === 403 && /insufficient_scope/.test(scoped.www ?? ''), { status: scoped.status, www: scoped.www });

    // S3 -- session binding: a later consent in the same browser rebinds the provider session
    const s1 = await connect(c, app, A.cookie);
    check('S3 first token accepted', (await mcp(c, 2, bearer(s1.at), 'tools/list', {})).status === 200);
    const s2 = await connect(c, app, A.cookie, { browser: s1.browser });
    check('S3 second consent (same browser session) issues a new working token', (await mcp(c, 0, bearer(s2.at), 'tools/list', {})).status === 200);
    await refused(c, 'S3 first token after the session was rebound to the new grant', bearer(s1.at), 'session_grant_mismatch');

    // S4 -- missing / invalid session binding
    const m1 = await connect(c, app, A.cookie);
    const m1Row = await row('AccessToken', m1.at);
    await oauth.query(`DELETE FROM "McpOAuthPayload" WHERE "model" = 'Session' AND "uid" = $1`, [m1Row?.sessionUid]);
    await refused(c, 'S4 provider session terminated (session row gone)', bearer(m1.at), 'session_not_found');
    const m2 = await connect(c, app, A.cookie);
    await patchToken(m2.at, { sessionUid: b64(randomBytes(16)) });
    await refused(c, 'S4 token bound to an unknown session', bearer(m2.at), 'session_not_found');
    const m3 = await connect(c, app, A.cookie);
    const m3Row = await row('AccessToken', m3.at);
    await oauth.query(`UPDATE "McpOAuthPayload" SET "payload" = jsonb_set("payload", '{accountId}', to_jsonb($2::text)) WHERE "model" = 'Session' AND "uid" = $1`, [m3Row?.sessionUid, B.userId]);
    await refused(c, 'S4 session now holds another account', bearer(m3.at), 'session_account_mismatch');

    // S5 -- grant: missing, unfinalized, revoked
    const g1 = await connect(c, app, A.cookie);
    const g1Row = await row('AccessToken', g1.at);
    await aura.query(`DELETE FROM "McpConsentFinalization" WHERE "grantKey" = $1`, [storageKey(g1Row?.grantId)]);
    await refused(c, 'S5 grant without a live finalization', bearer(g1.at), 'grant_unfinalized');
    const g2 = await connect(c, app, A.cookie);
    const g2Row = await row('AccessToken', g2.at);
    await oauth.query(`DELETE FROM "McpOAuthPayload" WHERE "model" = 'Grant' AND "id" = $1`, [storageKey(g2Row?.grantId)]);
    await refused(c, 'S5 grant row gone', bearer(g2.at), 'grant_missing');
    const r1 = await connect(c, app, A.cookie);
    const rv = await fetch(`${c.origin}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: r1.at, client_id: CLIENT }) });
    check('S5 RFC 7009 revocation: 200', rv.status === 200);
    await refused(c, 'S5 revoked token', bearer(r1.at), 'token_not_found');

    // S6 -- cross-account isolation and disconnection
    const x1 = await connect(c, app, A.cookie);
    const y1 = await connect(c, app, B.cookie);
    const vx = await c.instances[2].verifyAccessTokenDetailed(x1.at, c.resource);
    const vy = await c.instances[2].verifyAccessTokenDetailed(y1.at, c.resource);
    check('S6 isolation: each token resolves to its own account only', vx.ok && vy.ok && vx.access.userId === A.userId && vy.access.userId === B.userId && A.userId !== B.userId);
    const revoked = await c.instances[0].revokeUserClientGrants(A.userId, CLIENT);
    check('S6 disconnect A (Aura /connect/apps path): grants revoked', revoked >= 1, revoked);
    await refused(c, 'S6 A token after disconnect', bearer(x1.at), 'token_not_found');
    check('S6 B token unaffected by A disconnect', (await mcp(c, 2, bearer(y1.at), 'tools/list', {})).status === 200);
    const bConns = await c.instances[1].listUserConnections(B.userId);
    check('S6 B still lists its connection; A lists none', bConns.length >= 1 && (await c.instances[1].listUserConnections(A.userId)).length === 0);
  } finally {
    await c.close();
  }

  // ---------------------------------------------------------------- refresh-enabled control (existing behaviour)
  const r = await startCluster(2, stagingShaped(app, true));
  try {
    const t = await connect(r, app, A.cookie, { scope: `${MCP_SCOPE} offline_access`, clientId: CLIENT_R });
    const st = await row('AccessToken', t.at);
    check('R1 refresh-enabled client with offline_access: access + refresh token issued', t.status === 200 && typeof t.json.refresh_token === 'string', Object.keys(t.json));
    check('R1 its access token is not session-bound', st?.expiresWithSession !== true);
    check('R1 /api/mcp accepts it', (await mcp(r, 1, bearer(t.at), 'tools/list', {})).status === 200);
    const rf = await fetch(`${r.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: String(t.json.refresh_token), client_id: CLIENT_R, resource: r.resource }) });
    const rj = (await rf.json()) as Record<string, unknown>;
    for (const k of ['access_token', 'refresh_token']) if (typeof rj[k] === 'string') secrets.push(rj[k] as string);
    check('R1 refresh grant works and the new access token is accepted', rf.status === 200 && (await mcp(r, 0, bearer(String(rj.access_token)), 'tools/list', {})).status === 200);
    const n = await connect(r, app, A.cookie, { clientId: CLIENT });
    check('R1 non-refresh client on the same server still gets a working session-bound token', n.json.refresh_token === undefined && (await row('AccessToken', n.at))?.expiresWithSession === true && (await mcp(r, 1, bearer(n.at), 'tools/list', {})).status === 200);
  } finally {
    await r.close();
  }

  // ---------------------------------------------------------------- diagnostic privacy
  const reasons = new Set<string>(TOKEN_REJECT_REASONS);
  const audits = auditLines.map((l) => JSON.parse(l).aura_mcp_audit as Record<string, unknown>);
  check('P1 every invalid_token audit carries a bounded reason code', audits.filter((x) => x.outcome === 'invalid_token').every((x) => typeof x.reason === 'string' && reasons.has(x.reason as string)));
  check('P2 no reason code on any other outcome', audits.filter((x) => x.outcome !== 'invalid_token').every((x) => x.reason === undefined));
  const all = auditLines.join('\n');
  check(`P3 no token, code, verifier, refresh token or session cookie value in ${auditLines.length} audit lines`, secrets.length > 20 && secrets.every((s) => s.length < 8 || !all.includes(s)), secrets.length);
  check('P4 no raw user id or email in the audit', !all.includes(A.userId) && !all.includes(B.userId) && !all.includes('@example.test'));
  check('P5 audit fields are the declared set only', audits.every((x) => Object.keys(x).every((k) => ['ts', 'event', 'outcome', 'status', 'clientId', 'userRef', 'rpcMethod', 'tool', 'errorCode', 'limitedBy', 'cause', 'reason', 'latencyMs'].includes(k))));

  await aura.end();
  await oauth.end();
  const { closeSessionPool } = await import('../apps/web/lib/session');
  await closeSessionPool().catch(() => undefined);
  summary('MCP-STG-03-FIX-02 session-bound token');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
