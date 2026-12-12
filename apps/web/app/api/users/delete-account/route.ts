import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookies, getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { refuseAccountMismatch, refuseUnboundWrite } from '../../../../lib/expectedAccount';
import { readJsonObject } from '../../../../lib/request';
import { isRateLimited } from '../../../../lib/inMemoryRateLimit';
import { isCrossSiteRequest } from '../../../../lib/sameOrigin';
import { deleteAccountTransaction, receiptHashOf, runDueMcpPurges } from '../../../../lib/accountDeletion';

/** The inline MCP purge attempt's budget (3.4): a failure never changes the 200. */
const INLINE_PURGE_MS = 3000;

const NO_STORE = { 'Cache-Control': 'no-store' };
const json = (body: Record<string, unknown>, status: number, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });

/**
 * AURA-ACCOUNT-01-I1 (3.2, 3.3) -- POST /api/users/delete-account
 * Body: { confirm: "DELETE", requestId } (requestId: 32 random bytes, base64url).
 *
 *   400 confirmation_required  the typed confirmation or requestId is missing / wrong
 *   401                        no live session
 *   403 cross_site             a cross-site request
 *   403 reauth_required        the session was signed in more than 10 minutes ago
 *   409 request_reused         this requestId already has a receipt (deletion or probe)
 *   429                        too many attempts
 *   503 deletion_unavailable   nothing was deleted; try again
 *   503 deletion_status_unknown the outcome is unknown: ask POST /api/account-deletion/status
 *   200 { deleted: true }      ONLY after an acknowledged COMMIT; the cookies are cleared
 *
 * Account-bound (X-Aura-Expected-Account; middleware.ts and the checks below).
 */
export async function POST(req: NextRequest) {
  if (isCrossSiteRequest(req)) return json({ error: 'This request is not allowed.', code: 'cross_site' }, 403);
  const unbound = refuseUnboundWrite(req);
  if (unbound) return unbound;
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return json({ error: 'Not authenticated.' }, 401);
  const mismatch = refuseAccountMismatch(req, session.userId);
  if (mismatch) return mismatch;
  if (isRateLimited(`account-delete:${session.userId}`, 5, 10 * 60 * 1000)) {
    return json({ error: 'Too many attempts. Try again in a few minutes.' }, 429, { 'Retry-After': '600' });
  }

  const parsed = await readJsonObject(req);
  const body = parsed.ok ? parsed.body : null;
  const receiptHash = body ? receiptHashOf(body.requestId) : null;
  if (!body || body.confirm !== 'DELETE' || !receiptHash) {
    return json({ error: 'Type DELETE to confirm.', code: 'confirmation_required' }, 400);
  }

  const result = await deleteAccountTransaction({ userId: session.userId, idHash: session.idHash, receiptHash });
  switch (result.kind) {
    case 'not_authenticated':
      return json({ error: 'Not authenticated.' }, 401);
    case 'reauth_required':
      return json({ error: 'For your security, sign in again to delete your account.', code: 'reauth_required' }, 403);
    case 'request_reused':
      return json({ error: 'This request was already used. Start again.', code: 'request_reused' }, 409);
    case 'unavailable':
      return json({ error: 'Your account was not deleted. Try again in a moment.', code: 'deletion_unavailable' }, 503, { 'Retry-After': '5' });
    case 'status_unknown':
      return json({ error: "Aura couldn't confirm whether your account was deleted.", code: 'deletion_status_unknown' }, 503);
    case 'deleted':
      break;
  }
  if (result.purge === 'pending') {
    // Attempt 1 of the MCP store purge, plus at most two other due retries. Security does not depend on it.
    const attempt = Promise.all([runDueMcpPurges({ receiptHash }), runDueMcpPurges({ limit: 2 })]).catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([attempt, new Promise((resolve) => { timer = setTimeout(resolve, INLINE_PURGE_MS); })]);
    clearTimeout(timer);
  }
  const response = json({ deleted: true }, 200);
  clearSessionCookies(response);
  return response;
}
