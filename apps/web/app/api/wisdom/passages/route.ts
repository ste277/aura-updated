import { NextRequest, NextResponse } from 'next/server';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../../lib/session';
import { readableWisdom } from '../../../../lib/wisdomReading';

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * AURA-WISDOM-05 -- the passages for reading, development only (404 in every production build).
 *
 * Takes nothing but the session: both traditions are always sent, so which one someone reads, and which passage, is
 * never told to the server. Nothing is stored or logged.
 */
export async function GET(req: NextRequest) {
  const passages = readableWisdom();
  if (!passages) return answer({ error: 'Not found.' }, 404);
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return answer({ error: 'Not authenticated.' }, 401);
  return answer({ passages });
}
