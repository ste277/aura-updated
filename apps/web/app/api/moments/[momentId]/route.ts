import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { deletePlannedMoment, getPlannedMomentForOwner, PlannedMomentNotFoundError, updatePlannedMoment } from '../../../../lib/db';
import { parseJsonObject } from '../../../../lib/request';
import { parseMomentPatch } from '../../../../lib/plannedMomentRequest';
import { isCanonicalId } from '../../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../../lib/myGroupsGate';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../../lib/myGroupsRoutes';
import { toMomentResponse } from '../../../../lib/plannedMomentView';

/**
 * AURA-MG-03-I1 (63014) -- one Moment: DETAIL, partial UPDATE (title,
 * description, activity; participants change only through
 * PUT /participants), DELETE. Another owner's Moment and a malformed id behave
 * exactly like an unknown one (404). 404 while My Groups is disabled.
 */
export const dynamic = 'force-dynamic';

/** Unknown / another owner's / malformed id: answered before any write (or after rollback) -- attested. */
const notFound = () => markNotApplied(NextResponse.json({ error: 'Moment not found.' }, { status: 404 }));

export async function GET(req: NextRequest, { params }: { params: { momentId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  if (!isCanonicalId(params.momentId)) return notFound();
  const moment = await getPlannedMomentForOwner(session.userId, params.momentId);
  if (!moment) return notFound();
  return withGroupsCapability(NextResponse.json(toMomentResponse(moment)), true);
}

export async function PATCH(req: NextRequest, { params }: { params: { momentId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  if (!isCanonicalId(params.momentId)) return notFound();
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parseMomentPatch(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));
  try {
    return withGroupsCapability(NextResponse.json(toMomentResponse(await updatePlannedMoment(session.userId, params.momentId, parsed.value))), true);
  } catch (err) {
    if (err instanceof PlannedMomentNotFoundError) return notFound();
    console.error('[moments] update failed');
    return NextResponse.json({ error: 'Could not update this Moment.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { momentId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  if (!isCanonicalId(params.momentId)) return notFound();
  try {
    await deletePlannedMoment(session.userId, params.momentId);
    return withGroupsCapability(NextResponse.json({ ok: true }), true);
  } catch (err) {
    if (err instanceof PlannedMomentNotFoundError) return notFound();
    console.error('[moments] delete failed');
    return NextResponse.json({ error: 'Could not delete this Moment.' }, { status: 500 });
  }
}
