import type { PeopleGroupWithCount, PeopleGroupWithMembers } from './db';

/**
 * AURA-MG-01-I1 (63002) -- the API shapes for My Groups. Allow-listed fields
 * only (never a spread of the row), so ownerUserId and any future column
 * never reach a response by accident.
 */
export function toPeopleGroupListItem(g: PeopleGroupWithCount) {
  return { id: g.id, name: g.name, kind: g.kind, memberCount: g.memberCount, createdAt: g.createdAt, updatedAt: g.updatedAt };
}

export function toPeopleGroupResponse(g: PeopleGroupWithMembers) {
  return {
    ...toPeopleGroupListItem(g),
    members: g.members.map((m) => ({ id: m.id, name: m.name, relationshipType: m.relationshipType })),
  };
}
