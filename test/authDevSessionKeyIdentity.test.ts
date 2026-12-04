/**
 * AURA-AUTH-DEV-02 -- session key identity across module instances.
 *
 *   npx ts-node test/authDevSessionKeyIdentity.test.ts
 *
 * `next dev` loads a separate copy of lib/session.ts and lib/authSessionToken.ts
 * per route bundle and per hot reload, all sharing one globalThis. A key cached
 * on globalThis by one copy was rejected by another copy's module-local brand
 * check ("A key from deriveSessionKey() is required"). This test loads
 * independent copies in one process the same way and checks that tokens cross
 * between them while the brand check stays strict.
 *
 * N5 is the negative control: the pre-fix globalThis cache, rebuilt in memory
 * from the current source, must fail the same scenario.
 *
 * No database, no network. Synthetic secrets and ids only; no key material is
 * printed.
 */
import { spawnSync } from 'child_process';
import { createHmac, hkdfSync, randomBytes, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const Module = require('module');
import * as ts from 'typescript';

const SECRET = 'test-only-auth-dev-02-secret-0123456789-abcdefghij';
process.env.AUTH_SECRET = SECRET;

const LIB = path.resolve(__dirname, '../apps/web/lib');
const SESSION_TS = path.join(LIB, 'session.ts');

type SessionLib = typeof import('../apps/web/lib/session');
type TokenLib = typeof import('../apps/web/lib/authSessionToken');
interface Instance { session: SessionLib; tok: TokenLib }

let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? ` -- ${detail}` : ''}`);
}
function errorOf(fn: () => unknown): Error | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e as Error;
  }
}
const BRAND_ERROR = 'A key from deriveSessionKey() is required.';

/** A fresh copy of every apps/web/lib module, as a new route bundle or a hot reload gets. */
function freshInstance(): Instance {
  for (const id of Object.keys(require.cache)) if (id.startsWith(LIB + path.sep)) delete require.cache[id];
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const session = require(SESSION_TS) as SessionLib;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const tok = require(path.join(LIB, 'authSessionToken.ts')) as TokenLib;
  return { session, tok };
}

const now = Date.now();
function committed(): Parameters<SessionLib['issueSessionToken']>[0] {
  const sid = randomBytes(32).toString('base64url');
  return { state: 'committed', sid, idHash: 'x', userId: randomUUID(), expiresAt: new Date(now + 3_600_000) } as unknown as Parameters<SessionLib['issueSessionToken']>[0];
}
function cookieHeader(inst: Instance, token: string): string {
  return `other=1; ${inst.session.activeSessionCookieName()}=${encodeURIComponent(token)}`;
}

// --- Independent instances -------------------------------------------------------
const A = freshInstance();
const B = freshInstance();
check('S1. two independent module instances (distinct authSessionToken copies, shared globalThis)', A.tok !== B.tok && A.session !== B.session && A.tok.deriveSessionKey !== B.tok.deriveSessionKey);

// --- Cross-instance: issue in one route bundle, verify in another -----------------
const s1 = committed();
const issuedByA = errorOf(() => A.session.issueSessionToken(s1, now));
const tokenA = A.session.issueSessionToken(s1, now);
check('C1. instance A issues a token', issuedByA === null && typeof tokenA === 'string', issuedByA?.message);
let refB: ReturnType<SessionLib['sessionRowRefFromCookieHeader']> = null;
const verifyInB = errorOf(() => { refB = B.session.sessionRowRefFromCookieHeader(cookieHeader(B, tokenA)); });
check('C2. instance B verifies A\'s token without the brand error', verifyInB === null, verifyInB?.message);
check('C3. ...and resolves the same session (uid, idHash, exp)', !!refB && (refB as { userId: string }).userId === s1.userId && (refB as { idHash: string }).idHash === B.tok.hashSessionId(s1.sid) && (refB as { expiresAt: Date }).expiresAt.getTime() === s1.expiresAt.getTime());
check('C4. issuedSessionAccount in B (logout account check) reads A\'s token', B.session.issuedSessionAccount({ cookies: { get: (n: string) => (n === B.session.activeSessionCookieName() ? { value: tokenA } : undefined) } } as never) === s1.userId);

const s2 = committed();
let tokenB = '';
const reverse = errorOf(() => { tokenB = B.session.issueSessionToken(s2, now); });
check('C5. reverse direction: B issues, A verifies', reverse === null && A.session.sessionRowRefFromCookieHeader(cookieHeader(A, tokenB))?.userId === s2.userId, reverse?.message);
if (reverse) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}

// --- Hot reload: a third copy after the first two have cached their keys -----------
const C = freshInstance();
check('C6. a reloaded instance verifies tokens from both earlier instances', C.session.sessionRowRefFromCookieHeader(cookieHeader(C, tokenA))?.userId === s1.userId && C.session.sessionRowRefFromCookieHeader(cookieHeader(C, tokenB))?.userId === s2.userId);
check('C7. ...and its token verifies in the earlier instances', (() => { const s = committed(); const t = C.session.issueSessionToken(s, now); return A.session.sessionRowRefFromCookieHeader(cookieHeader(A, t))?.userId === s.userId && B.session.sessionRowRefFromCookieHeader(cookieHeader(B, t))?.userId === s.userId; })());
check('C8. no session key is placed on globalThis', !Object.getOwnPropertyNames(globalThis).some((k) => /sessionkey/i.test(k)));

// --- Compatibility: token format, algorithm and key derivation unchanged ----------
const kBytes = Buffer.from(hkdfSync('sha256', SECRET, 'aura.session', 'aura-session-v2', 32));
function handSigned(claims: { sid: string; uid: string; iat: number; exp: number }): string {
  const body = Buffer.from(JSON.stringify({ typ: 'aura.session', v: 2, sid: claims.sid, uid: claims.uid, iat: claims.iat, exp: claims.exp }), 'utf8').toString('base64url');
  return `${body}.${createHmac('sha256', kBytes).update(body).digest('base64url')}`;
}
check('K1. an issued token is byte-identical to the documented HKDF + HMAC-SHA256 construction', tokenA === handSigned({ sid: s1.sid, uid: s1.userId, iat: now, exp: s1.expiresAt.getTime() }));
const s3 = committed();
const existing = handSigned({ sid: s3.sid, uid: s3.userId, iat: now - 60_000, exp: s3.expiresAt.getTime() });
check('K2. an existing (independently minted) token still verifies in every instance', [A, B, C].every((i) => i.session.sessionRowRefFromCookieHeader(cookieHeader(i, existing))?.userId === s3.userId));

// --- Negative controls: unapproved keys and bad tokens stay rejected --------------
const keyFromA = A.tok.deriveSessionKey(SECRET);
const crossKey = errorOf(() => B.tok.verifySessionTokenV2(keyFromA, tokenA, now));
check('N1. the brand check is still per instance: A\'s key is refused by B\'s authSessionToken', crossKey instanceof TypeError && crossKey.message === BRAND_ERROR, crossKey?.message ?? 'accepted');
const forged = Object.freeze(Object.defineProperty({ purpose: 'aura-session-v2' }, 'bytes', { value: kBytes, enumerable: false }));
check('N2. a forged key object carrying the correct bytes is refused by every instance', [A, B, C].every((i) => { const e = errorOf(() => i.tok.verifySessionTokenV2(forged as never, tokenA, now)); return e instanceof TypeError && e.message === BRAND_ERROR; }) && [A, B, C].every((i) => { const e = errorOf(() => i.tok.createSessionTokenV2(forged as never, { sid: s1.sid, uid: s1.userId, iat: now, exp: s1.expiresAt.getTime() })); return e instanceof TypeError; }));
const wrongKey = B.tok.deriveSessionKey('another-test-only-secret-value-9876543210-zyx');
const wrongSigned = B.tok.createSessionTokenV2(wrongKey, { sid: s1.sid, uid: s1.userId, iat: now, exp: s1.expiresAt.getTime() });
check('N3. a token signed under a different secret is rejected in every instance', [A, B, C].every((i) => i.session.sessionRowRefFromCookieHeader(cookieHeader(i, wrongSigned)) === null));
const [body, sig] = tokenA.split('.');
const tampered = `${Buffer.from(JSON.stringify({ typ: 'aura.session', v: 2, sid: s1.sid, uid: randomUUID(), iat: now, exp: s1.expiresAt.getTime() })).toString('base64url')}.${sig}`;
check('N4. a tampered token (uid swapped) and a malformed token are rejected', body.length > 0 && [A, B, C].every((i) => i.session.sessionRowRefFromCookieHeader(cookieHeader(i, tampered)) === null && i.session.sessionRowRefFromCookieHeader(cookieHeader(i, 'not.a-token')) === null));

// --- Missing or invalid secret: still fails closed, in every instance -------------
check('M1. deriveSessionKey refuses a missing, empty or short secret in every instance', [A, B, C].every((i) => [undefined, '', 'x'.repeat(i.tok.MIN_SESSION_SECRET_LENGTH - 1)].every((s) => errorOf(() => i.tok.deriveSessionKey(s as unknown as string)) instanceof TypeError)));
function loadSessionInChild(env: Record<string, string | undefined>): { status: number | null; out: string } {
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete childEnv[k]; else childEnv[k] = v;
  const r = spawnSync(process.execPath, ['-r', 'ts-node/register', '-e', `require(${JSON.stringify(SESSION_TS)}); console.log('loaded')`], { env: childEnv, encoding: 'utf8', cwd: path.resolve(__dirname, '..') });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const prodMissing = loadSessionInChild({ NODE_ENV: 'production', AUTH_SECRET: undefined });
const prodShort = loadSessionInChild({ NODE_ENV: 'production', AUTH_SECRET: 'too-short-test-secret' });
check('M2. production refuses to load lib/session.ts with a missing AUTH_SECRET', prodMissing.status !== 0 && /AUTH_SECRET must be set/.test(prodMissing.out), prodMissing.out.slice(0, 200));
check('M3. production refuses to load lib/session.ts with a short AUTH_SECRET', prodShort.status !== 0 && /AUTH_SECRET must be set/.test(prodShort.out), prodShort.out.slice(0, 200));
const prodValid = loadSessionInChild({ NODE_ENV: 'production', AUTH_SECRET: SECRET });
check('M4. control: production loads with a valid AUTH_SECRET', prodValid.status === 0 && prodValid.out.includes('loaded'), prodValid.out.slice(0, 200));

// --- N5 negative control: the pre-fix globalThis cache fails the same scenario -----
const PREFIX_SESSION_KEY = `function sessionKey(): SessionKey {
  const g = globalThis as typeof globalThis & { __auraSessionKeyFixture?: SessionKey };
  if (!g.__auraSessionKeyFixture) g.__auraSessionKeyFixture = deriveSessionKey(getAuthSecret());
  return g.__auraSessionKeyFixture;
}`;
const source = fs.readFileSync(SESSION_TS, 'utf8');
const current = /function sessionKey\(\): SessionKey \{[\s\S]*?\n\}/.exec(source);
check('N5a. the fixture can locate sessionKey() in lib/session.ts', !!current);
function prefixInstance(): SessionLib {
  for (const id of Object.keys(require.cache)) if (id.startsWith(LIB + path.sep)) delete require.cache[id];
  const js = ts.transpileModule(source.replace(current![0], PREFIX_SESSION_KEY), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const filename = path.join(LIB, '__auraDev02PrefixSession.js'); // virtual: never written to disk
  const m = new Module(filename, module);
  m.filename = filename;
  m.paths = Module._nodeModulePaths(LIB);
  m._compile(js, filename);
  return m.exports as SessionLib;
}
const P1 = prefixInstance();
const P2 = prefixInstance();
const pTokenErr = errorOf(() => P1.issueSessionToken(s1, now));
const pVerifyErr = errorOf(() => P2.sessionRowRefFromCookieHeader(`${P2.activeSessionCookieName()}=${encodeURIComponent(tokenA)}`));
check('N5b. pre-fix: the first instance works', pTokenErr === null, pTokenErr?.message);
check('N5c. pre-fix: a second instance throws the reported brand error', pVerifyErr instanceof TypeError && pVerifyErr.message === BRAND_ERROR, pVerifyErr?.message ?? 'no error');
delete (globalThis as Record<string, unknown>).__auraSessionKeyFixture;

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
