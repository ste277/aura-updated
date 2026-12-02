/**
 * AUTH + Android convergence (39309) -- REAL AUTH I2 v2 sessions for the REL-04 browser suites, which run the
 * production-built app (`next start`, NODE_ENV=production). A session is a committed AuthSession row on the suite's
 * database plus its signed token, presented in the production cookie `__Host-as_sid` (Secure; 127.0.0.1 is a
 * potentially trustworthy origin, so Chromium accepts it over http). These replace the retired v1 `as_session` tokens:
 * the suites now exercise the actual combined authentication architecture (middleware v2 boundary, database-backed
 * session, account statement).
 *
 * Modules are loaded lazily: each suite sets process.env.AUTH_SECRET / DATABASE_URL before its first session, and
 * lib/auth.ts resolves the secret when it is first loaded.
 */
export const V2_PROD_COOKIE = '__Host-as_sid';

/** A new live session for `userId` (a real "User".id); its token. */
export async function v2SessionToken(userId: string): Promise<string> {
  const { createTestSessionToken } = require('./authSessionTestSupport') as typeof import('./authSessionTestSupport');
  return createTestSessionToken(userId);
}

/** A Playwright cookie carrying a new live v2 session for `userId` on `origin`. */
export async function v2BrowserCookie(userId: string, origin: string): Promise<{ name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: 'Lax' }> {
  return v2BrowserCookieFor(await v2SessionToken(userId), origin);
}
/** The Playwright cookie for an existing token (host-only, Path=/, Secure: the `__Host-` rules; CDP rejects Secure with an http `url`). */
export function v2BrowserCookieFor(token: string, origin: string) {
  return { name: V2_PROD_COOKIE, value: token, domain: new URL(origin).hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Lax' as const };
}

/** A `Cookie` request-header value carrying a new live v2 session for `userId`. */
export async function v2CookieHeader(userId: string): Promise<string> {
  return `${V2_PROD_COOKIE}=${await v2SessionToken(userId)}`;
}
