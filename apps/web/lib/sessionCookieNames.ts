/**
 * AURA-AUTH-SESSION-01-I2 -- the ONE source of the v2 session cookie names (39309: moved out of
 * lib/authSessionToken.ts, which re-exports them, so the edge runtime -- middleware.ts via lib/edgeSession.ts --
 * can share them without importing Node's crypto). test/authSessionCoverage.test.ts C3 allows the literals here only.
 */
/** Used whenever the cookie is Secure (every Vercel deployment). `__Host-` makes the browser require Secure, Path=/ and no Domain. */
export const SECURE_SESSION_COOKIE_NAME = '__Host-as_sid';
/** Local http development only (including the Android emulator over cleartext). */
export const INSECURE_SESSION_COOKIE_NAME = 'as_sid';
