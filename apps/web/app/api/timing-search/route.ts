import { NextRequest, NextResponse } from 'next/server';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../lib/session';
import { getUserById } from '../../../lib/db';
import { parseJsonObject } from '../../../lib/request';
import { resolveTzOffsetMinutes } from '../../../lib/timezone';
import { buildPersonalMuhurtaContextForUser } from '../../../lib/natalContext';
import { buildTimingSearchRequest } from '../../../lib/timingSearchRequest';
import { DailyAssistantContext } from '../../../../../packages/recommendation/src/dailyAssistant';
import { recordProductEvent } from '../../../lib/productEvents';
import { runConstrainedTimingSearch } from '../../../lib/constrainedTimingSearch';

/**
 * The Timing Search API: a thin HTTP wrapper around runTimingSearch() (the
 * only calculation entry point -- no search/scoring logic is duplicated
 * here). Request validation lives in ../../../lib/timingSearchRequest.ts
 * (Next's route modules may only export HTTP handlers + a few config
 * options, so a testable pure validation function can't live in this file).
 *
 * buildPersonalMuhurtaContext() below shares its actual astronomy work with
 * ../muhurtham-search/route.ts and ../panchang/natal-chart/route.ts via
 * ../../../lib/natalContext.ts's natalContextFromBirthDetails() -- the
 * "collapse all three copies" consolidation flagged as future work in an
 * earlier PR, done as part of the Partner Profile Foundation PR (which needs
 * this same shared conversion for SavedPerson). resolveRequestNow() is still
 * duplicated from ../daily-assistant/slot-task/route.ts, since that route
 * must not be touched here.
 */

const MAX_CLIENT_CLOCK_SKEW_MS = 12 * 60 * 60 * 1000;

function resolveRequestNow(clientNow: unknown): Date {
  const serverNow = new Date();
  if (typeof clientNow !== 'string') return serverNow;

  const parsed = new Date(clientNow);
  if (Number.isNaN(parsed.getTime())) return serverNow;

  if (Math.abs(parsed.getTime() - serverNow.getTime()) > MAX_CLIENT_CLOCK_SKEW_MS) return serverNow;
  return parsed;
}

export async function POST(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });

  const user = session.user;
  if (!user) return NextResponse.json({ error: 'User not found.' }, { status: 404 });

  const body = await parseJsonObject(req);
  if (!body) return NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 });

  const now = resolveRequestNow(body.clientNow);
  const context: DailyAssistantContext = {
    now,
    latitude: user.latitude,
    longitude: user.longitude,
    timezone: user.timezone,
    tzOffsetMinutes: resolveTzOffsetMinutes(user.timezone, now),
    personalContext: buildPersonalMuhurtaContextForUser(user),
  };

  const startedAt = Date.now();
  const validated = buildTimingSearchRequest(body, context);
  if (!validated.ok) return NextResponse.json({ error: validated.error }, { status: validated.status });

  // AURA-HOME-FIX-02 -- the availability/plans constraints (AURA-HPG5-V2-I1)
  // and the Daily Rhythm work-hours preference (DR4-B / AURA-PREF-01) now
  // live in lib/constrainedTimingSearch.ts, moved there verbatim so Ask Aura
  // and Home's Daily Guidance suggestion run the identical evaluation for
  // equivalent inputs. This route's request/response contract is unchanged.
  const result = await runConstrainedTimingSearch(user, validated.request, now);

  void recordProductEvent({
    eventName: 'PLAN_SEARCH_COMPLETED',
    userId: session.userId,
    metadata: {
      mode: result.mode,
      resultCount: result.candidates.length,
      durationMs: Date.now() - startedAt,
    },
  });

  return NextResponse.json(result);
}
