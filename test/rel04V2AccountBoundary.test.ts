/**
 * AURA-ANDROID-REL-04 / AUTH-SESSION-01 convergence (39309, P1) -- the server-side account boundary
 * (apps/web/middleware.ts + lib/edgeSession.ts) with AUTH I2's real v2 session tokens.
 *
 * 39308 P1: the boundary read only the v1 `as_session` cookie, which I2 never issues, so with a v2 session every
 * account mismatch passed through and a write bound to A was committed into B. The negative control below replays
 * the uncorrected boundary (vendored from fa187d30, the accepted Android head, checked against git) on the same
 * requests: it must let the mismatches through.
 *
 *   B1  both v2 cookie formats: `as_sid` (non-production) and `__Host-as_sid` (production), each only where active
 *   B2  session B + stated A -> 409 account_mismatch, attested not-applied, before any route
 *   B3  session B + stated signed-out -> 409
 *   B4  session cookie + NO stated account -> 503 client_upgrade_required (Android client-upgrade protection)
 *   B5  valid same-account request -> passes to the route
 *   B6  missing / expired / bad-signature / malformed / wrong-type / future-iat v2 cookie + stated account -> passes
 *       to the route, which answers 401 (the boundary never grants and never decides authentication)
 *   B7  conflicting legacy + v2 cookies: the legacy cookie is never read -- it neither satisfies nor overrides v2
 *   B8  the inactive v2 cookie name is ignored (AUTH reads only the active one)
 *   B9  production with no usable AUTH_SECRET + a session cookie -> 503 account_check_unavailable (fail closed)
 *   B10 exempt / optional routes keep their policy (auth, guest, location, health; telemetry, calendar feed)
 *   B11 edge verification agrees with AUTH's Node verifier (verifySessionTokenV2) on valid and tampered tokens
 *   NC  the uncorrected fa187d30 boundary lets B2/B3/B4 through with v2 sessions (the 39308 defect)
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
const WEB = path.join(__dirname, '..', 'apps', 'web');
const SECRET = 'k'.repeat(48);
process.env.AUTH_SECRET = SECRET;
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const { NextRequest } = require(require.resolve('next/server', { paths: [WEB] }));
const tok = require(path.join(WEB, 'lib', 'authSessionToken'));
const { SIGNED_OUT_ACCOUNT } = require(path.join(WEB, 'lib', 'accountRoutePolicy'));
const edge = require(path.join(WEB, 'lib', 'edgeSession'));
const { middleware } = require(path.join(WEB, 'middleware'));

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 600) : ''}`); }

const FX = path.join(__dirname, 'fixtures', 'rel04-fa187d30-boundary');
const fx = (f: string) => fs.readFileSync(path.join(FX, f), 'utf8');
(function provenance() {
  try { execFileSync('git', ['cat-file', '-e', 'fa187d30^{commit}'], { stdio: 'ignore' }); } catch { console.log('SKIP fixture re-check: fa187d30 not in this checkout'); return; }
  for (const [src, f] of [['apps/web/middleware.ts', 'middleware.ts.txt'], ['apps/web/lib/edgeSession.ts', 'edgeSession.ts.txt']]) {
    check(`fixture ${f} == fa187d30 ${src}`, execFileSync('git', ['show', `fa187d30:${src}`], { encoding: 'utf8' }) === fx(f));
  }
})();
function compile(source: string, fakeFile: string, overrides: Record<string, unknown>) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const m = new Module(fakeFile, module); m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile));
  const orig = m.require.bind(m); m.require = (id: string) => (id in overrides ? overrides[id] : orig(id));
  m._compile(js, fakeFile); return m.exports;
}
const oldEdge = compile(fx('edgeSession.ts.txt'), path.join(WEB, 'lib', 'edgeSession.fa187d30.js'), {});
const oldMw = compile(fx('middleware.ts.txt'), path.join(WEB, 'middleware.fa187d30.js'), { './lib/edgeSession': oldEdge }).middleware;

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const key = tok.deriveSessionKey(SECRET);
const now = Date.now();
const mint = (uid: string, over: Partial<{ iat: number; exp: number }> = {}) => tok.createSessionTokenV2(key, { sid: tok.generateSessionId(), uid, iat: over.iat ?? now - 1000, exp: over.exp ?? now + 3600_000 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');
const hmac = (body: string) => require('crypto').createHmac('sha256', Buffer.from(require('crypto').hkdfSync('sha256', SECRET, 'aura.session', 'aura-session-v2', 32))).update(body).digest('base64url');
const forge = (payload: Record<string, unknown>) => { const body = b64(payload); return `${body}.${hmac(body)}`; };

type Out = { status: number | 'next'; code: string | null; attested: string | null };
async function run(mw: (r: unknown) => Promise<Response>, method: string, url: string, cookies: Record<string, string>, expected?: string): Promise<Out> {
  const headers: Record<string, string> = {};
  const c = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  if (c) headers.cookie = c;
  if (expected !== undefined) headers['x-aura-expected-account'] = expected;
  const res = await mw(new NextRequest(`http://localhost${url}`, { method, headers }));
  if (res.headers.get('x-middleware-next') === '1') return { status: 'next', code: null, attested: null };
  return { status: res.status, code: (await res.clone().json().catch(() => null))?.code ?? null, attested: res.headers.get('x-aura-write-outcome') };
}
const withEnv = async <T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> => {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k]; if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
};

const ROUTES: Array<[string, string]> = [
  ['POST', '/api/groups'], ['PATCH', '/api/groups/g1'], ['PUT', '/api/groups/g1/members'], ['DELETE', '/api/groups/g1'],
  ['POST', '/api/moments'], ['PATCH', '/api/moments/m1'], ['PUT', '/api/moments/m1/participants'], ['DELETE', '/api/moments/m1'],
  ['POST', '/api/people'], ['PATCH', '/api/people/p1'], ['POST', '/api/people/p1/occasions'], ['POST', '/api/cities/custom'], ['PATCH', '/api/user/birth-profile'],
  ['POST', '/api/plans'], ['POST', '/api/habit-logs'],
  ['GET', '/api/groups'], ['GET', '/api/moments/m1'], ['GET', '/api/people/p1'], ['GET', '/api/users/export'], ['GET', '/api/plans'],
];

async function main() {
  const tA = mint(A), tB = mint(B);
  // B1-B5, both formats (each where it is the active name)
  for (const [env, name] of [[{ NODE_ENV: 'test' }, 'as_sid'], [{ NODE_ENV: 'production' }, '__Host-as_sid']] as const) {
    await withEnv(env as Record<string, string>, async () => {
      check(`B1 active cookie name under NODE_ENV=${env.NODE_ENV} is ${name} (= AUTH lib/authSessionToken)`, edge.edgeActiveSessionCookieName() === name && tok.sessionCookieName(env.NODE_ENV === 'production') === name);
      const bad: unknown[] = [];
      for (const [m, u] of ROUTES) {
        const mis = await run(middleware, m, u, { [name]: tB }, A);
        const so = await run(middleware, m, u, { [name]: tB }, SIGNED_OUT_ACCOUNT);
        const none = await run(middleware, m, u, { [name]: tB });
        const same = await run(middleware, m, u, { [name]: tB }, B);
        if (!(mis.status === 409 && mis.code === 'account_mismatch' && mis.attested === 'not-applied')) bad.push({ m, u, mis });
        if (!(so.status === 409 && so.code === 'account_mismatch')) bad.push({ m, u, so });
        if (!(none.status === 503 && none.code === 'client_upgrade_required')) bad.push({ m, u, none });
        if (same.status !== 'next') bad.push({ m, u, same });
      }
      check(`B2-B5 (${name}) ${ROUTES.length} protected routes: B-session stated-A 409 attested; stated signed-out 409; unstated 503 upgrade; same account passes`, bad.length === 0, bad);
    });
  }
  // B6
  const invalid: Array<[string, string]> = [
    ['expired', mint(A, { iat: now - 7200_000, exp: now - 1000 })],
    ['bad signature', tA.slice(0, -2) + (tA.endsWith('AA') ? 'BB' : 'AA')],
    ['signed by another secret', (() => { const body = tA.split('.')[0]; return `${body}.${require('crypto').createHmac('sha256', 'z'.repeat(40)).update(body).digest('base64url')}`; })()],
    ['malformed', 'not-a-token'],
    ['undecodable signature (bad base64url length)', 'forged.signature'],
    ['undecodable body', 'a.' + tA.split('.')[1]],
    ['wrong typ', forge({ typ: 'aura.other', v: 2, sid: 'a'.repeat(43), uid: B, iat: now - 1000, exp: now + 3600_000 })],
    ['v1 shape in v2 cookie', forge({ userId: B, exp: now + 3600_000 })],
    ['future iat', forge({ typ: 'aura.session', v: 2, sid: 'a'.repeat(43), uid: B, iat: now + 3600_000, exp: now + 7200_000 })],
    ['extra key', forge({ typ: 'aura.session', v: 2, sid: 'a'.repeat(43), uid: B, iat: now - 1000, exp: now + 3600_000, admin: true })],
  ];
  const b6: unknown[] = [];
  for (const [label, t] of invalid) {
    const st = (await edge.readEdgeSession(t)).status;
    const r = await run(middleware, 'POST', '/api/groups', { as_sid: t }, A);
    if (st !== 'invalid' || r.status !== 'next') b6.push({ label, st, r });
  }
  const missing = await run(middleware, 'POST', '/api/groups', {}, A);
  check('B6 missing / expired / tampered / foreign-secret / malformed / wrong-type / v1-shaped / future-iat / extra-key v2 cookies are "invalid" and pass to the route (which answers 401); no cookie passes', b6.length === 0 && missing.status === 'next', { b6, missing });
  // B7
  const legacyB = Buffer.from(JSON.stringify({ userId: B, exp: now + 3600_000 })).toString('base64url') + '.sig';
  const l1 = await run(middleware, 'POST', '/api/groups', { as_session: legacyB, as_sid: tA }, A);
  const l2 = await run(middleware, 'POST', '/api/groups', { as_session: legacyB, as_sid: tB }, A);
  const l3 = await run(middleware, 'POST', '/api/groups', { as_session: legacyB }, A);
  const l4 = await run(middleware, 'POST', '/api/groups', { as_session: legacyB });
  check('B7 legacy cookie never read: legacy(B)+v2(A) stated A passes; legacy(B)+v2(B) stated A -> 409; legacy alone is "no session" (passes; the route answers 401); legacy alone without header is not an upgrade refusal', l1.status === 'next' && l2.status === 409 && l3.status === 'next' && l4.status === 'next', { l1, l2, l3, l4 });
  // B8
  const inactive = await run(middleware, 'POST', '/api/groups', { '__Host-as_sid': tB }, A);
  check('B8 non-production: a `__Host-as_sid` cookie is not the active name and is ignored (AUTH never authenticates it either)', inactive.status === 'next', inactive);
  // B9
  const b9 = await withEnv({ NODE_ENV: 'production', AUTH_SECRET: undefined }, () => run(middleware, 'POST', '/api/groups', { '__Host-as_sid': tB }, A));
  check('B9 production without a usable AUTH_SECRET + session cookie -> 503 account_check_unavailable (fail closed)', b9.status === 503 && b9.code === 'account_check_unavailable', b9);
  // B10
  const ex = await Promise.all([['POST', '/api/auth/logout'], ['POST', '/api/auth/verify-code'], ['GET', '/api/guest/activities'], ['GET', '/api/location/search?q=x'], ['GET', '/api/health']].map(([m, u]) => run(middleware, m, u, { as_sid: tB }, A)));
  const opt = await Promise.all([run(middleware, 'POST', '/api/product-events', { as_sid: tB }), run(middleware, 'POST', '/api/product-events', { as_sid: tB }, A), run(middleware, 'GET', '/api/calendar/feed', { as_sid: tB })]);
  check('B10 exempt routes pass untouched; optional routes allow absence but enforce a stated account', ex.every((o) => o.status === 'next') && opt[0].status === 'next' && opt[1].status === 409 && opt[2].status === 'next', { ex, opt });
  // B11
  const agree: unknown[] = [];
  for (const t of [tA, tB, ...invalid.map((x) => x[1])]) {
    const nodeUid = tok.verifySessionTokenV2(key, t)?.uid ?? null;
    const e = await edge.readEdgeSession(t);
    if ((e.status === 'valid' ? e.userId : null) !== nodeUid) agree.push({ t: t.slice(0, 12), nodeUid, e });
  }
  check('B11 edge v2 verification agrees with AUTH verifySessionTokenV2 (valid -> same uid; every invalid token rejected by both)', agree.length === 0, agree);
  // NC
  const nc: Out[] = [await run(oldMw, 'POST', '/api/groups', { as_sid: tB }, A), await run(oldMw, 'POST', '/api/groups', { as_sid: tB }, SIGNED_OUT_ACCOUNT), await run(oldMw, 'POST', '/api/groups', { as_sid: tB })];
  check('NC reproduces 39308 P1 on the uncorrected fa187d30 boundary: with a v2 session, stated-A / stated-signed-out / unstated all pass through', nc.every((o) => o.status === 'next'), nc);
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e?.stack ?? e); process.exit(1); });
