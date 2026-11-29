import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '../../../../../lib/session';
import { PeopleGroupMemberLimitError, PeopleGroupNotFoundError, PeopleGroupPersonNotFoundError, replacePeopleGroupMembers } from '../../../../../lib/db';
import { parseJsonObject } from '../../../../../lib/request';
import { parsePeopleGroupMembersReplace } from '../../../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../../../lib/myGroupsGate';
import { toPeopleGroupResponse } from '../../../../../lib/peopleGroupView';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../../../lib/myGroupsRoutes';

/**
 * AURA-MG-01-I1 (63002) -- PUT { memberIds: [...] } replaces the group's
 * whole member set in one transaction (idempotent; [] empties the group).
 * 404 unknown / another owner's group; 400 when any id is not one of the
 * owner's people (nothing changes); at most 50 people.
 * 404 while Groups is disabled on the server, before any database read.
 */
export const dynamic = 'force-dynamic';

export async function PUT(req: NextRequest, { params }: { params: { groupId: string } }) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  const session = getSessionFromRequest(req);
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  const body = await parseJsonObject(req);
  if (!body) return NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 });
  const parsed = parsePeopleGroupMembersReplace(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const group = await replacePeopleGroupMembers(session.userId, params.groupId, parsed.value);
    return withGroupsCapability(NextResponse.json(toPeopleGroupResponse(group)), true);
  } catch (err) {
    if (err instanceof PeopleGroupNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 });
    if (err instanceof PeopleGroupPersonNotFoundError || err instanceof PeopleGroupMemberLimitError) return NextResponse.json({ error: err.message }, { status: 400 });
    console.error('[groups] member update failed');
    return NextResponse.json({ error: 'Could not update the people in this group. Nothing was changed.' }, { status: 500 });
  }
}
