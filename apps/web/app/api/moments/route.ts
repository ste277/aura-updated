import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../lib/session';
import {
  createPlannedMomentWithinLimit,
  listPlannedMoments,
  PlannedMomentLimitError,
  PlannedMomentParticipantLimitError,
  PlannedMomentReferenceError,
} from '../../../lib/db';
import { parseJsonObject } from '../../../lib/request';
import { parseMomentCreate } from '../../../lib/plannedMomentRequest';
import { isMyGroupsServerEnabled } from '../../../lib/myGroupsGate';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../lib/myGroupsRoutes';
import { toMomentListItem, toMomentResponse } from '../../../lib/plannedMomentView';
import { recordProductEvent } from '../../../lib/productEvents';

/**
 * AURA-MG-03-I1 (63014) -- Moments LIST + CREATE.
 *
 *   GET  -> the owner's Moments, newest first (counts, up to 3 names, groups).
 *   POST { title, description?, activityId?, personIds, groupIds? } -> 201.
 *        400 invalid body, no person, or an id that is not one of the owner's
 *        people / groups (unknown and another account's are identical);
 *        409 at the 500-Moment limit.
 *
 * Moments live under the My Groups switch (MG-D8): 404 while Groups (which
 * requires My People) is disabled on the server, before the session or any
 * database read.
 */
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  const moments = await listPlannedMoments(session.userId);
  return withGroupsCapability(NextResponse.json(moments.map(toMomentListItem)), true);
}

export async function POST(req: NextRequest) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parseMomentCreate(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));

  let moment;
  try {
    moment = await createPlannedMomentWithinLimit(session.userId, parsed.value);
  } catch (err) {
    if (err instanceof PlannedMomentReferenceError || err instanceof PlannedMomentParticipantLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
    if (err instanceof PlannedMomentLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 409 }));
    console.error('[moments] create failed');
    return NextResponse.json({ error: 'Could not save this Moment.' }, { status: 500 });
  }

  // Privacy: counts and a catalog id only -- never a title, description or name.
  void recordProductEvent({
    eventName: 'PLANNED_MOMENT_CREATED',
    userId: session.userId,
    metadata: { participantCount: moment.participants.length, groupCount: moment.groups.length, ...(moment.activityId ? { activityId: moment.activityId } : {}) },
  });

  return withGroupsCapability(NextResponse.json(toMomentResponse(moment), { status: 201 }), true);
}
