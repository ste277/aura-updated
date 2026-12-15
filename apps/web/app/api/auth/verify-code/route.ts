import { NextRequest, NextResponse } from 'next/server';
import { hashAuthCode, authCodeHashesEqual, AUTH_CODE_MAX_ATTEMPTS, emailLogRef } from '../../../../lib/auth';
import { errorForLog } from '../../../../lib/authLog';
import {
  findActiveAuthCode,
  spendAuthCodeAttempt,
  consumeAuthCodeInTransaction,
  getOrCreateUserForAuth,
  findUserIdByEmail,
  consumeAuthCode,
} from '../../../../lib/db';
import { createSignInSession, setSessionCookie } from '../../../../lib/session';
import { readJsonObject } from '../../../../lib/request';

// One message for every "your input didn't verify" outcome, so an
// unauthenticated caller can't distinguish "no code pending for this email"
// from "wrong code" (an email-enumeration oracle).
const REJECTED = { error: 'That code is not valid. Check the email or request a new one.' };

// Code-entry counterpart of GET /api/auth/verify. Same outcome (session
// cookie), but works inside native webview shells where the emailed link
// would open in the system browser instead.
export async function POST(req: NextRequest) {
  const parsed = await readJsonObject(req);
  if (!parsed.ok) {
    return NextResponse.json({ error: 'Malformed request body.' }, { status: 400 });
  }
  const body = parsed.body;
  if (!body) return NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 });

  const { email: rawEmail, code: rawCode, intent } = body;
  // AURA-ACCOUNT-01-I1 (R2): the public /delete-account page verifies the email
  // with intent=delete. That path NEVER creates an account.
  const forDeletion = intent === 'delete';
  if (!rawEmail || typeof rawEmail !== 'string' || !rawCode || typeof rawCode !== 'string') {
    return NextResponse.json({ error: 'Email and code are required.' }, { status: 400 });
  }
  const email = rawEmail.trim().toLowerCase();
  const code = rawCode.trim();

  // Everything below touches the database. An outage must read as "service
  // unavailable", never as "your code is wrong" — otherwise users retype a
  // correct code, burn attempts, and conclude the feature is broken.
  try {
    const row = await findActiveAuthCode(email);
    if (!row) {
      console.warn('[auth] verify-code: no active code', { emailRef: emailLogRef(email) });
      return NextResponse.json(REJECTED, { status: 401 });
    }

    // Every verification request — right or wrong, sequential or parallel —
    // costs exactly one attempt; null means the cap is spent.
    const attempt = await spendAuthCodeAttempt(row.id, AUTH_CODE_MAX_ATTEMPTS);
    if (!attempt) {
      console.warn('[auth] verify-code: attempt cap reached', { emailRef: emailLogRef(email) });
      return NextResponse.json(
        { error: 'Too many incorrect attempts. Request a new code.' },
        { status: 429 }
      );
    }

    if (!authCodeHashesEqual(hashAuthCode(email, code), attempt.codeHash)) {
      console.warn('[auth] verify-code: incorrect code', { emailRef: emailLogRef(email) });
      return NextResponse.json(REJECTED, { status: 401 });
    }

    let deletionAccountId: string | null = null;
    if (forDeletion) {
      const existing = await findUserIdByEmail(email);
      if (!existing) {
        // Verified, but there is no account: the code is spent and no session or user is created.
        if (!(await consumeAuthCode(row.id))) return NextResponse.json(REJECTED, { status: 401 });
        const none = NextResponse.json({ ok: true, account: false });
        none.headers.set('Cache-Control', 'no-store');
        return none;
      }
      deletionAccountId = existing;
    }

    // Create/find the user BEFORE consuming the code: if user creation fails,
    // the code stays valid and the user can simply retry, instead of being
    // told to request a new one they may be rate-limited from getting.
    // (intent=delete reaches here only when the account exists, so nothing is created.)
    // Review SF-4: intent=delete never upserts. If the account was deleted meanwhile, the session INSERT's
    // foreign key fails and the answer is 503 -- no account is (re)created.
    const user = deletionAccountId ? { id: deletionAccountId } : await getOrCreateUserForAuth(email);

    // Single-use: only the request that flips consumedAt gets a session. A
    // concurrent duplicate submission loses the race and is rejected here.
    // AURA-AUTH-SESSION-01-I2 (design §2.4): the consume and the AuthSession
    // INSERT commit in ONE transaction; the cookie is set only after an
    // acknowledged, transaction-bound COMMIT. Any other outcome is 503 with no
    // cookie (a rolled-back transaction also leaves the code unconsumed).
    const signIn = await createSignInSession(user.id, (client) => consumeAuthCodeInTransaction(client, row.id));
    if (signIn.kind === 'rejected') {
      console.warn('[auth] verify-code: code already consumed', { emailRef: emailLogRef(email) });
      return NextResponse.json(REJECTED, { status: 401 });
    }
    if (signIn.kind !== 'issued') {
      console.error('[auth] verify-code: session not established', { emailRef: emailLogRef(email) });
      return NextResponse.json(
        { error: 'Sign-in is temporarily unavailable. Please try again in a moment.' },
        { status: 503, headers: { 'Retry-After': '2' } }
      );
    }

    // AURA-ANDROID-REL-04 IR-01 (R2) -- the account this code signed in, so
    // the client can correlate a pending action (the /find save) with THIS
    // verification instead of whatever session happens to be ambient later.
    const response = NextResponse.json(forDeletion ? { ok: true, account: true, userId: user.id } : { ok: true, userId: user.id });
    response.headers.set('Cache-Control', 'no-store');
    setSessionCookie(response, signIn.session);
    return response;
  } catch (err) {
    console.error('[auth] verify-code failed', { emailRef: emailLogRef(email), err: errorForLog(err) });
    return NextResponse.json(
      { error: 'Sign-in is temporarily unavailable. Please try again in a moment.' },
      { status: 503 }
    );
  }
}
