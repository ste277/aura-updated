import { NextRequest, NextResponse } from 'next/server';
import { readJsonObject } from '../../../../lib/request';
import { isRateLimited } from '../../../../lib/inMemoryRateLimit';
import { isCrossSiteRequest } from '../../../../lib/sameOrigin';
import { probeDeletion, receiptHashOf } from '../../../../lib/accountDeletion';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * AURA-ACCOUNT-01-I1 (3.5) -- POST /api/account-deletion/status { requestId }
 * No session: knowing the 256-bit requestId is the credential. Rate-limited.
 *
 *   200 { status: 'deleted' }      the deletion committed
 *   200 { status: 'not_deleted' }  it did not, and now never can with this requestId
 *   503 { status: 'unknown' }      the answer could not be established; ask again
 */
export async function POST(req: NextRequest) {
  if (isCrossSiteRequest(req)) return NextResponse.json({ error: 'This request is not allowed.', code: 'cross_site' }, { status: 403, headers: NO_STORE });
  const ip = req.headers.get('x-real-ip')?.trim() || 'unknown';
  // Review SF-2: per address, plus a per-instance ceiling (every probe with a new requestId writes a row).
  if (isRateLimited(`account-deletion-status:${ip}`, 10, 60 * 1000) || isRateLimited('account-deletion-status:all', 300, 60 * 1000)) {
    return NextResponse.json({ error: 'Too many requests. Try again in a moment.' }, { status: 429, headers: { ...NO_STORE, 'Retry-After': '60' } });
  }
  const parsed = await readJsonObject(req);
  const receiptHash = parsed.ok && parsed.body ? receiptHashOf(parsed.body.requestId) : null;
  if (!receiptHash) return NextResponse.json({ error: 'A valid requestId is required.' }, { status: 400, headers: NO_STORE });
  const status = await probeDeletion(receiptHash);
  if (status === 'unknown') return NextResponse.json({ status }, { status: 503, headers: { ...NO_STORE, 'Retry-After': '3' } });
  return NextResponse.json({ status }, { status: 200, headers: NO_STORE });
}
