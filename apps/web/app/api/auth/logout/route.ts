import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookies, getSessionFromRequest, revokeRequestSession, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { expectedAccountOf, accountMismatchResponse } from '../../../../lib/expectedAccount';

const couldNotSignOut = () =>
  NextResponse.json({ error: "Couldn't sign out. Try again." }, { status: 503, headers: { 'Retry-After': '2', 'Cache-Control': 'no-store' } });

/**
 * AURA-AUTH-SESSION-01-I2 -- D8 durable logout. The session row is revoked
 * (idempotent UPDATE, one bounded retry of an uncertain outcome within the
 * same 2 s deadline) BEFORE success is reported. Only then are the cookies
 * cleared and 200 returned. If the revocation cannot be confirmed the answer
 * is 503, the cookie is KEPT and no Set-Cookie is sent: there is no
 * local-only logout fallback.
 *
 * AURA-ANDROID-REL-04 IR-03 (R2/R3), kept in the converged boundary (39309):
 * the logout is ACCOUNT-BOUND. The client states the account it is signing
 * out (X-Aura-Expected-Account).
 *   - no statement: a bundle loaded before account binding; it cannot say which
 *     account it means, so it is refused (503 client_upgrade_required) and
 *     nothing is revoked or cleared -- an unbound logout must never end a
 *     replacement account's session;
 *   - the request's AUTHENTICATED session (database-validated, lib/session.ts)
 *     belongs to another account, or the client states "signed out" while a
 *     session is live: 409 account_mismatch, nothing revoked, cookie untouched.
 */
export async function POST(req: NextRequest) {
  const expected = expectedAccountOf(req);
  if (!expected) {
    return NextResponse.json(
      { error: 'This version of Aura is out of date. Reload to sign out.', code: 'client_upgrade_required' },
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3600' } }
    );
  }
  const session = await getSessionFromRequest(req, { enforceExpectedAccount: false });
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse(); // 503: nothing revoked, cookie kept
  if (session && session.userId !== expected) return accountMismatchResponse();
  const result = await revokeRequestSession(req);
  if (result.kind === 'unavailable') return couldNotSignOut();
  const response = NextResponse.json({ loggedOut: true });
  response.headers.set('Cache-Control', 'no-store');
  clearSessionCookies(response);
  return response;
}
