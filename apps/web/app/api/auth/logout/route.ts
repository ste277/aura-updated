import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookies, issuedSessionAccount, revokeRequestSession } from '../../../../lib/session';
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
 *   - the session cookie was issued to another account (verified token
 *     claims), or the client states "signed out" while a session cookie is
 *     present: 409 account_mismatch, nothing revoked, cookie untouched.
 */
export async function POST(req: NextRequest) {
  const expected = expectedAccountOf(req);
  if (!expected) {
    return NextResponse.json(
      { error: 'This version of Aura is out of date. Reload to sign out.', code: 'client_upgrade_required' },
      { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '3600' } }
    );
  }
  // The account the session cookie was ISSUED to (verified signature and claims, no database read): enough to REFUSE
  // a logout stated for another account, or a stated "signed out" with a session. Revocation (below) is the
  // database-backed step; its outage answers 503 and keeps the cookie.
  const issued = issuedSessionAccount(req);
  if (issued && issued !== expected) return accountMismatchResponse();
  const result = await revokeRequestSession(req);
  if (result.kind === 'unavailable') return couldNotSignOut();
  const response = NextResponse.json({ loggedOut: true });
  response.headers.set('Cache-Control', 'no-store');
  clearSessionCookies(response);
  return response;
}
