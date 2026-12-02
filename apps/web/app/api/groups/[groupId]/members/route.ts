import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { PeopleGroupMemberLimitError, PeopleGroupNotFoundError, PeopleGroupPersonNotFoundError, replacePeopleGroupMembers } from '../../../../../lib/db';
import { parseJsonObject } from '../../../../../lib/request';
import { isCanonicalId, parsePeopleGroupMembersReplace } from '../../../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../../../lib/myGroupsGate';
import { toPeopleGroupResponse } from '../../../../../lib/peopleGroupView';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../../../lib/myGroupsRoutes';

/**
 * AURA-MG-01-I1 (63002) -- PUT { memberIds: [...] } replaces the group's
 * whole member set in one transaction (idempotent; [] empties the group).
 * 404 unknown / another owner's group; 400 when any id is not one of the
 * owner's people (nothing changes); at most 50 people.
 * 404 while Groups is disabled on the server, before any database read; 404
 * for a malformed (non-UUID) group id and 400 for any malformed body, both
 * before any database access.
 */
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest, { params }: { params: { groupId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  // R1 F2: a malformed id can never be a group -- answered before any database access.
  if (!isCanonicalId(params.groupId)) return markNotApplied(NextResponse.json({ error: 'Group not found.' }, { status: 404 }));
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parsePeopleGroupMembersReplace(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));
  try {
    const group = await replacePeopleGroupMembers(session.userId, params.groupId, parsed.value);
    return withGroupsCapability(NextResponse.json(toPeopleGroupResponse(group)), true);
  } catch (err) {
    if (err instanceof PeopleGroupNotFoundError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 404 }));
    if (err instanceof PeopleGroupPersonNotFoundError || err instanceof PeopleGroupMemberLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
    console.error('[groups] member update failed');
    return NextResponse.json({ error: 'Could not update the people in this group.' }, { status: 500 });
  }
}
