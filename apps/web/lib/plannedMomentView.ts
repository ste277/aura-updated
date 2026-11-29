import type { PlannedMomentDetail, PlannedMomentListItem } from './db';

/**
 * AURA-MG-03-I1 (63014) -- API shapes for Moments. Allow-listed fields only
 * (never a row spread), so ownerUserId and any future column never reach a
 * response. `removed: true` marks a participant / group kept only as history
 * (the person or group was deleted; its name is the frozen snapshot).
 */
export function toMomentListItem(m: PlannedMomentListItem) {
  return {
    id: m.id,
    title: m.title,
    activityId: m.activityId,
    participantCount: m.participantCount,
    participantNames: m.participantNames,
    groupNames: m.groupNames,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

export function toMomentResponse(m: PlannedMomentDetail) {
  return {
    id: m.id,
    title: m.title,
    description: m.description,
    activityId: m.activityId,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    participants: m.participants.map((p) => ({ id: p.id, personId: p.savedPersonId, name: p.name, removed: p.savedPersonId === null })),
    groups: m.groups.map((g) => ({ id: g.id, groupId: g.peopleGroupId, name: g.name, removed: g.peopleGroupId === null })),
  };
}
