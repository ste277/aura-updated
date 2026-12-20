import { NextRequest, NextResponse } from 'next/server';
import { listDailyReflectionHistory } from '../../../../../lib/db';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../../../lib/session';
import { checkReflectionDate } from '../../../../../lib/reflectionRules';

const PAGE_SIZE = 30;
const PRIVATE = { 'Cache-Control': 'private, no-store' };
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE });

/**
 * AURA-UX-02-I3 -- the owner's days with something in them, newest first, 30 at a time (`before`: an earlier page).
 * The answer holds journal text: never stored by a cache, and a failure logs only its error code.
 */
export async function GET(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return answer({ error: 'Not authenticated.' }, 401);
  if (!session.user) return answer({ error: 'User not found.' }, 404);

  const raw = req.nextUrl.searchParams.get('before');
  const before = raw === null ? null : checkReflectionDate(raw, session.user.timezone);
  if (before && !before.ok) return answer({ error: before.error, code: before.code }, 400);
  try {
    const rows = await listDailyReflectionHistory(session.userId, before ? before.value : null, PAGE_SIZE + 1);
    const reflections = rows.slice(0, PAGE_SIZE);
    return answer({ reflections, nextBefore: rows.length > PAGE_SIZE ? reflections[PAGE_SIZE - 1].date : null });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    console.error(`[daily-reflection] history failed (${typeof code === 'string' ? code : 'no code'})`);
    return answer({ error: 'Could not load your reflections.' }, 500);
  }
}
