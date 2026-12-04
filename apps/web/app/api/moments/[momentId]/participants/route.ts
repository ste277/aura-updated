import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import {
  PlannedMomentNotFoundError,
  PlannedMomentParticipantLimitError,
  PlannedMomentReferenceError,
  replacePlannedMomentParticipants,
} from '../../../../../lib/db';
import { parseJsonObject } from '../../../../../lib/request';
import { parseMomentParticipantsReplace } from '../../../../../lib/plannedMomentRequest';
import { isCanonicalId } from '../../../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../../../lib/myGroupsGate';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../../../lib/myGroupsRoutes';
import { toMomentResponse } from '../../../../../lib/plannedMomentView';

/**
 * AURA-MG-03-I1 (63014) -- PUT { personIds, groupIds?, keepRemovedIds? }: the
 * EXPLICIT participant update (the only way a saved Moment's people change;
 * group membership changes never reach it). One transaction; nothing changes
 * on any 4xx. 404 unknown / another owner's / malformed Moment; 400 for an id
 * that is not one of the owner's people / groups / this Moment's history.
 */
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest, { params }: { params: { momentId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  if (!isCanonicalId(params.momentId)) return markNotApplied(NextResponse.json({ error: 'Moment not found.' }, { status: 404 }));
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parseMomentParticipantsReplace(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));
  try {
    return withGroupsCapability(NextResponse.json(toMomentResponse(await replacePlannedMomentParticipants(session.userId, params.momentId, parsed.value))), true);
  } catch (err) {
    if (err instanceof PlannedMomentNotFoundError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 404 }));
    if (err instanceof PlannedMomentReferenceError || err instanceof PlannedMomentParticipantLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
    console.error('[moments] participant update failed');
    return NextResponse.json({ error: 'Could not update the people in this Moment.' }, { status: 500 });
  }
}
