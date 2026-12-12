/**
 * AURA-READY-03-F2 -- the one client call that asks the EXISTING sign-in
 * endpoint (POST /api/auth/request-link) for a 6-digit code, shared by the
 * Home sign-in screen and the guest /find save flow for both the first send
 * and "Resend code".
 *
 * Nothing about authentication changes here: the server still decides
 * everything (open registration, the 3-per-10-minutes quota, the
 * local-development-only magic link, the identical response for new and
 * existing accounts). This only turns its response into one of three
 * outcomes the screens can show.
 */

import { DEADLINE, beginTransition, boundedExchange, getVerifiedAccount, isJsonMediaType, readSessionAnswer, withAuthLock } from './accountSession';

/** Client-side pause between sends, so a quick double-tap or impatient
 * re-tap can't burn the user's server quota (3 requests per 10 minutes). The
 * server's own limit is unchanged and still authoritative. */
export const RESEND_COOLDOWN_SECONDS = 30;

export const SIGN_IN_OFFLINE_MESSAGE = "Couldn't reach the server. Check your connection and try again.";

export type SignInCodeRequestResult =
  | { kind: 'SENT'; devLoginCode: string | null; devLoginUrl: string | null }
  | { kind: 'RATE_LIMITED'; message: string }
  | { kind: 'FAILED'; message: string };

export async function requestSignInCode(
  body: { email: string; guestStateToken?: string | null; intent?: 'delete' },
  fetchImpl: typeof fetch = fetch
): Promise<SignInCodeRequestResult> {
  let res: Response;
  try {
    res = await fetchImpl('/api/auth/request-link', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        body.intent === 'delete'
          ? { email: body.email, intent: 'delete' } // AURA-ACCOUNT-01-I1 (R2): code only; never creates an account
          : body.guestStateToken ? { email: body.email, guestStateToken: body.guestStateToken } : { email: body.email }
      ),
    });
  } catch (err) {
    console.error('request-link failed:', err);
    return { kind: 'FAILED', message: SIGN_IN_OFFLINE_MESSAGE };
  }
  const data = await res.json().catch(() => null);
  if (res.status === 429) {
    return { kind: 'RATE_LIMITED', message: data?.error ?? 'Too many sign-in requests. Please wait a few minutes and try again.' };
  }
  if (!res.ok) {
    return { kind: 'FAILED', message: data?.error ?? `Sign-in request failed (${res.status}). Try again.` };
  }
  return {
    kind: 'SENT',
    devLoginCode: typeof data?.devLoginCode === 'string' ? data.devLoginCode : null,
    devLoginUrl: typeof data?.devLoginUrl === 'string' ? data.devLoginUrl : null,
  };
}

// ---------------------------------------------------------------------------
// AURA-ANDROID-REL-04 IR-01 / IR-03 (R2) -- code verification as a
// coordinated auth transition, shared by the Home sign-in screen and /find.
//
//  - Runs under the same cross-tab auth lock as sign-out, so a pending
//    logout's response can't clear this sign-in's cookie (and vice versa).
//  - The server names the account the code signed in (`userId`); the client
//    then requires a FRESH, strictly parsed session answer for that same
//    account before anything is bound to it. A competing sign-in elsewhere
//    therefore can't rebind a pending action (e.g. the /find save).
//  - Every stage is bounded.
// ---------------------------------------------------------------------------

export const VERIFY_TIMEOUT_MS = 15_000;
export const NO_ACCOUNT_TO_DELETE_MESSAGE = 'No Aura account uses this email address. There is nothing to delete.';
export const AUTH_TRANSITION_UNSETTLED_CODE = 'auth_transition_unsettled';
export const AUTH_TRANSITION_UNSETTLED_MESSAGE = 'Signing in or out is still in progress on this device. Nothing was changed; try again in a moment.';
export const SIGN_IN_BUSY_MESSAGE = 'Another window is signing in or out. Try again in a moment.';
export const SIGN_IN_UNCONFIRMED_MESSAGE = "Signed in, but Aura couldn't confirm which account is active. Check your connection and try again.";

export type VerifySignInResult =
  | { kind: 'VERIFIED'; userId: string }
  /** AURA-ACCOUNT-01-I1 (R2), intent=delete only: the code verified and no account uses the email (no session). */
  | { kind: 'NO_ACCOUNT'; message: string }
  | { kind: 'REJECTED'; message: string }
  | { kind: 'FAILED'; message: string }
  | { kind: 'BUSY'; message: string }
  | { kind: 'UNCONFIRMED'; message: string };

async function readVerifyAnswer(res: Response): Promise<{ ok: true; userId: string } | { ok: true; noAccount: true } | { ok: false; status: number; error: string | null } | null> {
  if (res.redirected || res.type === 'opaqueredirect') return null;
  if (!isJsonMediaType(res.headers?.get?.('content-type'))) return res.status >= 400 && res.status < 500 ? { ok: false, status: res.status, error: null } : null;
  let body: unknown;
  try { body = await res.json(); } catch { return null; }
  if (res.status === 200) {
    const b = body as { ok?: unknown; userId?: unknown; account?: unknown };
    if (b && b.ok === true && b.account === false) return { ok: true, noAccount: true };
    return b && b.ok === true && typeof b.userId === 'string' && b.userId ? { ok: true, userId: b.userId } : null;
  }
  if (res.status >= 400 && res.status < 500) {
    const err = (body as { error?: unknown })?.error;
    return { ok: false, status: res.status, error: typeof err === 'string' ? err : null };
  }
  // R5: the service worker refused to send this sign-in behind an auth request that has not
  // settled yet (public/sw.js). It was NOT sent; say so instead of "couldn't reach the server".
  if (res.status === 503 && (body as { code?: unknown })?.code === AUTH_TRANSITION_UNSETTLED_CODE) {
    return { ok: false, status: 503, error: AUTH_TRANSITION_UNSETTLED_MESSAGE };
  }
  return null;
}

export async function verifySignInCode(body: { email: string; code: string; intent?: 'delete' }, fetchImpl: typeof fetch = (i, n) => fetch(i, n)): Promise<VerifySignInResult> {
  const r = await withAuthLock(async (): Promise<VerifySignInResult> => {
    const previous = getVerifiedAccount();
    const tx = beginTransition('signing-in');
    if (!tx) return { kind: 'BUSY', message: SIGN_IN_BUSY_MESSAGE };
    let answer: Awaited<ReturnType<typeof readVerifyAnswer>> | typeof DEADLINE = null;
    try {
      answer = await boundedExchange(fetchImpl, '/api/auth/verify-code', {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      }, VERIFY_TIMEOUT_MS, readVerifyAnswer);
    } catch {
      answer = null;
    }
    if (!answer || answer === DEADLINE || !answer.ok) {
      // R3 -- ANY non-success (4xx included: it may come from an intermediary,
      // and a session may have changed) is reconciled with a fresh, strictly
      // parsed session answer before anything resumes; the previous account is
      // never restored on the strength of the error alone.
      let check: Awaited<ReturnType<typeof readSessionAnswer>> | typeof DEADLINE = null;
      try {
        check = await boundedExchange(fetchImpl, '/api/auth/session', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }, VERIFY_TIMEOUT_MS, readSessionAnswer);
      } catch {
        check = null;
      }
      const message = answer && answer !== DEADLINE && !answer.ok
        ? answer.error ?? `That code did not work (${answer.status}). Try again.`
        : SIGN_IN_OFFLINE_MESSAGE;
      if (check && check !== DEADLINE) {
        if (check.kind === 'none') { tx.end(previous === null ? 'resumed-verified' : 'signed-out'); return { kind: 'REJECTED', message }; }
        if (check.kind === 'user' && check.id === previous) { tx.end('resumed-verified'); return { kind: 'REJECTED', message }; }
        // The session changed anyway (or differs from what this tab believed).
        tx.end(check.kind === 'user' ? { switchedTo: check.id } : 'signed-out');
        return { kind: 'FAILED', message };
      }
      tx.end('unknown');
      return { kind: 'FAILED', message };
    }
    if ('noAccount' in answer) {
      // No session was created; the session stays as it was (no cookie was set).
      tx.end('resumed');
      return { kind: 'NO_ACCOUNT', message: NO_ACCOUNT_TO_DELETE_MESSAGE };
    }
    let session: Awaited<ReturnType<typeof readSessionAnswer>> | typeof DEADLINE = null;
    try {
      session = await boundedExchange(fetchImpl, '/api/auth/session', { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }, VERIFY_TIMEOUT_MS, readSessionAnswer);
    } catch {
      session = null;
    }
    if (session && session !== DEADLINE && session.kind === 'user' && session.id === answer.userId) {
      tx.end({ switchedTo: answer.userId });
      return { kind: 'VERIFIED', userId: answer.userId };
    }
    tx.end('unknown');
    return { kind: 'UNCONFIRMED', message: SIGN_IN_UNCONFIRMED_MESSAGE };
  });
  return r ?? { kind: 'BUSY', message: SIGN_IN_BUSY_MESSAGE };
}
