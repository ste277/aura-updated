/**
 * AURA-ANDROID-REL-04 -- RV-1 (S5-A revocation check), run in-process.
 *
 *   npx ts-node test/rel04Rv1TokenReplay.test.ts
 *
 * S5-A defined RV-1 as: replay a synthetic session token after logout. Under the v1 stateless token the result was
 * ACCEPTED until `exp` (the documented residual of revocation Option B).
 *
 * 39309 (AUTH + Android convergence): sessions are AUTH I2's server-side sessions, so the residual is CLOSED and this
 * check is flipped, as the original header instructed. With the real logout route and the real lib/session.ts over the
 * REL-04 harness's in-memory AuthSession rows (no database, no network, no real account):
 *  - POST /api/auth/logout (account-bound) revokes the session row and answers 200 { loggedOut: true }, no-store,
 *    with a Set-Cookie that clears the session cookie (Max-Age=0, Path=/, HttpOnly, SameSite=Lax);
 *  - a copy of the token taken before logout is REJECTED afterwards (the row is revoked), although its signature and
 *    `exp` are still valid;
 *  - a logout that states another account is refused (409) and revokes nothing;
 *  - a tampered token never authenticates.
 */
import { mintSession, liveSessionUser, addUser, SESSION_COOKIE } from './rel04AccountIsolationHarness';
const logoutRoute = require('../apps/web/app/api/auth/logout/route');
const session = require('../apps/web/lib/session');
const { NextRequest } = require(require.resolve('next/server', { paths: [require('path').join(__dirname, '..', 'apps', 'web', 'app', 'api', 'auth')] }));

let passed = 0, failed = 0;
function check(label: string, ok: boolean) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`); }
const U = '6e1f2a00-0000-4000-8000-0000000000a1';
const OTHER = '6e1f2a00-0000-4000-8000-0000000000b2';
const cookieReq = (token: string) => ({ cookies: { get: (n: string) => (n === SESSION_COOKIE ? { value: token } : undefined) }, headers: new Headers() });

(async () => {
  addUser(U, 'rv1@example.invalid');
  const token = mintSession(U);
  check('synthetic v2 session authenticates before logout', (await session.getSessionFromRequest(cookieReq(token)))?.userId === U && liveSessionUser(token) === U);

  const wrong = await logoutRoute.POST(new NextRequest('http://localhost/api/auth/logout', { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}`, 'X-Aura-Expected-Account': OTHER } }));
  check('a logout stating ANOTHER account is refused 409 and revokes nothing', wrong.status === 409 && liveSessionUser(token) === U && !wrong.headers.get('set-cookie'));

  const res = await logoutRoute.POST(new NextRequest('http://localhost/api/auth/logout', { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${token}`, 'X-Aura-Expected-Account': U } }));
  const setCookie = res.headers.get('set-cookie') ?? '';
  check('logout responds 200 { loggedOut: true }', res.status === 200 && (await res.json()).loggedOut === true);
  check(`logout Set-Cookie empties ${SESSION_COOKIE} with Max-Age=0 on path /`, new RegExp(`(^|, )${SESSION_COOKIE}=;`).test(setCookie) && /Max-Age=0/i.test(setCookie) && /Path=\//i.test(setCookie));
  check('logout Set-Cookie keeps HttpOnly and SameSite=Lax', /HttpOnly/i.test(setCookie) && /SameSite=lax/i.test(setCookie));
  check('logout response is Cache-Control: no-store', res.headers.get('cache-control') === 'no-store');

  // RV-1, flipped: the residual of the v1 stateless token is closed by server-side revocation.
  check('RV-1 CLOSED: a token copied before logout is REJECTED afterwards (its session row is revoked)', (await session.getSessionFromRequest(cookieReq(token))) === null && liveSessionUser(token) === null);

  const [body, sig] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ typ: 'aura.session', v: 2, sid: 'a'.repeat(43), uid: OTHER, iat: Date.now(), exp: Date.now() + 1e9 })).toString('base64url');
  check('a token with a swapped payload or signature never authenticates', (await session.getSessionFromRequest(cookieReq(`${forged}.${sig}`))) === null && (await session.getSessionFromRequest(cookieReq(`${body}.x${sig}`))) === null);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
