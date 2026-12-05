import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { deletePeopleGroup, getPeopleGroupForOwner, PeopleGroupNameTakenError, PeopleGroupNotFoundError, updatePeopleGroup } from '../../../../lib/db';
import { parseJsonObject } from '../../../../lib/request';
import { isCanonicalId, parsePeopleGroupPatch } from '../../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../../lib/myGroupsGate';
import { toPeopleGroupResponse } from '../../../../lib/peopleGroupView';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../../lib/myGroupsRoutes';

/**
 * AURA-MG-01-I1 (63002) -- one group: DETAIL, partial UPDATE, DELETE.
 * Another owner's group behaves exactly like a nonexistent one (404).
 *   PATCH { name?, kind? } -- partial, locked read-merge-validate (db.ts);
 *         409 when the new name is already one of the owner's groups.
 *   DELETE -- the group and its memberships; the people are untouched.
 * 404 while Groups is disabled on the server, before any database read; 404
 * for a malformed (non-UUID) group id, also before any database access.
 */
export const dynamic = 'force-dynamic';

/** Unknown / another owner's / malformed id: answered before any write (or after rollback) -- attested. */
const notFound = () => markNotApplied(NextResponse.json({ error: 'Group not found.' }, { status: 404 }));

export async function GET(req: NextRequest, { params }: { params: { groupId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  // R1 F2: a malformed id can never be a group -- answered before any database access.
  if (!isCanonicalId(params.groupId)) return notFound();
  const group = await getPeopleGroupForOwner(session.userId, params.groupId);
  if (!group) return notFound();
  return withGroupsCapability(NextResponse.json(toPeopleGroupResponse(group)), true);
}

export async function PATCH(req: NextRequest, { params }: { params: { groupId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  // R1 F2: a malformed id can never be a group -- answered before any database access.
  if (!isCanonicalId(params.groupId)) return notFound();
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parsePeopleGroupPatch(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));
  try {
    const group = await updatePeopleGroup(session.userId, params.groupId, parsed.value);
    return withGroupsCapability(NextResponse.json(toPeopleGroupResponse(group)), true);
  } catch (err) {
    if (err instanceof PeopleGroupNotFoundError) return notFound();
    if (err instanceof PeopleGroupNameTakenError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 409 }));
    console.error('[groups] update failed');
    return NextResponse.json({ error: 'Could not update this group.' }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { groupId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  // R1 F2: a malformed id can never be a group -- answered before any database access.
  if (!isCanonicalId(params.groupId)) return notFound();
  try {
    await deletePeopleGroup(session.userId, params.groupId);
    return withGroupsCapability(NextResponse.json({ ok: true }), true);
  } catch (err) {
    if (err instanceof PeopleGroupNotFoundError) return notFound();
    console.error('[groups] delete failed');
    return NextResponse.json({ error: 'Could not delete this group.' }, { status: 500 });
  }
}
