import { NextRequest, NextResponse } from 'next/server';
import { markNotApplied } from '../../../lib/writeOutcomeContract';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../lib/session';
import {
  createPeopleGroupWithinLimit,
  listPeopleGroups,
  PeopleGroupLimitError,
  PeopleGroupMemberLimitError,
  PeopleGroupNameTakenError,
  PeopleGroupPersonNotFoundError,
} from '../../../lib/db';
import { parseJsonObject } from '../../../lib/request';
import { parsePeopleGroupCreate } from '../../../lib/peopleGroupRequest';
import { isMyGroupsServerEnabled } from '../../../lib/myGroupsGate';
import { notFoundWhileDisabled, withGroupsCapability } from '../../../lib/myGroupsRoutes';
import { toPeopleGroupListItem, toPeopleGroupResponse } from '../../../lib/peopleGroupView';
import { recordProductEvent } from '../../../lib/productEvents';

/**
 * AURA-MG-01-I1 (63002) -- My Groups LIST + CREATE.
 *
 *   GET  -> the owner's groups (name order) with member counts.
 *   POST { name, kind?, memberIds? } -> 201 with the group and its members.
 *        400 invalid body or a member id that is not one of the owner's
 *        people (unknown and another account's are indistinguishable);
 *        409 duplicate name (case-insensitive) or the 50-group limit.
 *
 * 404 while Groups is disabled on the SERVER (AURA_MY_GROUPS_ENABLED and
 * AURA_MY_PEOPLE_ENABLED), answered before the session or any database read,
 * so a switched-off deployment exposes no group data.
 */
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  const groups = await listPeopleGroups(session.userId);
  return withGroupsCapability(NextResponse.json(groups.map(toPeopleGroupListItem)), true);
}

export async function POST(req: NextRequest) {
  if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();
  // AURA-AUTH-SESSION-01-I2: database-backed session check; an outage is 503, never "signed out".
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));
  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(NextResponse.json({ error: 'A valid JSON request body is required.' }, { status: 400 }));
  const parsed = parsePeopleGroupCreate(body);
  if (!parsed.ok) return markNotApplied(NextResponse.json({ error: parsed.error }, { status: 400 }));

  let group;
  try {
    group = await createPeopleGroupWithinLimit(session.userId, parsed.value);
  } catch (err) {
    if (err instanceof PeopleGroupPersonNotFoundError || err instanceof PeopleGroupMemberLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
    if (err instanceof PeopleGroupNameTakenError || err instanceof PeopleGroupLimitError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 409 }));
    console.error('[groups] create failed');
    return NextResponse.json({ error: 'Could not save this group.' }, { status: 500 });
  }

  // Privacy: kind and a count only -- never the group's or any person's name.
  void recordProductEvent({
    eventName: 'PEOPLE_GROUP_CREATED',
    userId: session.userId,
    metadata: { kind: group.kind, memberCount: group.memberCount },
  });

  return withGroupsCapability(NextResponse.json(toPeopleGroupResponse(group), { status: 201 }), true);
}
