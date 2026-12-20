import { NextRequest, NextResponse } from 'next/server';
import { listMoodHistory } from '../../../../../lib/db';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../../../lib/session';
import { lastNCalendarDateKeys } from '../../../../../lib/insightsTimezone';
import { RECENT_DAYS } from '../../../../../lib/insightsPage';

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/**
 * AURA-UX-02 Insights -- the owner's moods of the last 30 local days, as they noted them. The journal text is not
 * part of the query, so it cannot reach Insights.
 */
export async function GET(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return answer({ error: 'Not authenticated.' }, 401);
  if (!session.user) return answer({ error: 'User not found.' }, 404);

  const days = lastNCalendarDateKeys(session.user.timezone, new Date(), RECENT_DAYS);
  try {
    return answer({ moods: await listMoodHistory(session.userId, days[0], days[days.length - 1]) });
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    console.error(`[daily-reflection] moods failed (${typeof code === 'string' ? code : 'no code'})`);
    return answer({ error: 'Could not load your moods.' }, 500);
  }
}
