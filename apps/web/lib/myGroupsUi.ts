/**
 * AURA-MG-02-I1 (63009) -- pure helpers for the My Groups screens
 * (components/MyGroups.tsx). No fetch, no React, no clock.
 *
 * The name rules are the server's own (lib/peopleGroupRequest.ts: NFC,
 * whitespace collapse, 1..60 code points, the approved character policy), so
 * the form can say what is wrong before sending and never disagrees with the
 * API. Uniqueness is NOT checked here: only the database knows (case-
 * insensitive, Unicode simple case folding), and its 409 is shown as-is.
 */
import {
  normalizePeopleGroupName,
  PEOPLE_GROUP_KINDS,
  PEOPLE_GROUP_LIMIT_PER_OWNER,
  PEOPLE_GROUP_MEMBER_LIMIT,
  PEOPLE_GROUP_NAME_MAX,
  type PeopleGroupKind,
} from './peopleGroupRequest';

export { PEOPLE_GROUP_LIMIT_PER_OWNER, PEOPLE_GROUP_MEMBER_LIMIT, PEOPLE_GROUP_NAME_MAX, type PeopleGroupKind };

export interface GroupListItem {
  id: string;
  name: string;
  kind: PeopleGroupKind;
  memberCount: number;
}

export interface GroupMember {
  id: string;
  name: string;
  relationshipType: string;
}

export interface GroupDetail extends GroupListItem {
  members: GroupMember[];
}

export interface PickablePerson {
  id: string;
  name: string;
  relationshipLabel?: string | null;
}

/** The four kinds, in the order the form offers them (MG-01 S3). */
export const GROUP_KIND_OPTIONS: ReadonlyArray<{ value: PeopleGroupKind; label: string; icon: string }> = [
  { value: 'FAMILY', label: 'Family', icon: '🏠' },
  { value: 'FRIENDS', label: 'Friends', icon: '🎉' },
  { value: 'COLLEAGUES', label: 'Colleagues', icon: '💼' },
  { value: 'OTHER', label: 'Other', icon: '👥' },
];
// Every server kind has a label and icon, so a group always renders.
if (GROUP_KIND_OPTIONS.length !== PEOPLE_GROUP_KINDS.length) throw new Error('GROUP_KIND_OPTIONS out of sync with PEOPLE_GROUP_KINDS');

export function groupKindLabel(kind: string): string {
  return GROUP_KIND_OPTIONS.find((k) => k.value === kind)?.label ?? 'Other';
}

export function groupKindIcon(kind: string): string {
  return GROUP_KIND_OPTIONS.find((k) => k.value === kind)?.icon ?? '👥';
}

/** "No one yet", "1 person", "4 people". */
export function memberCountLabel(count: number): string {
  if (count <= 0) return 'No one yet';
  return count === 1 ? '1 person' : `${count} people`;
}

/** Client-side name check with the SERVER's rules. */
export function checkGroupName(raw: string): { ok: true; name: string } | { ok: false; error: string } {
  const r = normalizePeopleGroupName(raw);
  return r.ok ? { ok: true, name: r.value } : { ok: false, error: r.error };
}

/** Body for POST /api/groups. Kind is always sent (the form always shows one). */
export function buildGroupCreateBody(rawName: string, kind: PeopleGroupKind, memberIds: readonly string[] = []):
  { ok: true; body: { name: string; kind: PeopleGroupKind; memberIds?: string[] } } | { ok: false; error: string } {
  const name = checkGroupName(rawName);
  if (!name.ok) return name;
  const ids = uniqueSorted(memberIds);
  if (ids.length > PEOPLE_GROUP_MEMBER_LIMIT) return { ok: false, error: `A group can have up to ${PEOPLE_GROUP_MEMBER_LIMIT} people.` };
  return { ok: true, body: ids.length ? { name: name.name, kind, memberIds: ids } : { name: name.name, kind } };
}

/** Body for PATCH /api/groups/:id: only what changed; null when nothing did. */
export function buildGroupPatchBody(original: { name: string; kind: PeopleGroupKind }, rawName: string, kind: PeopleGroupKind):
  { ok: true; body: { name?: string; kind?: PeopleGroupKind } | null } | { ok: false; error: string } {
  const name = checkGroupName(rawName);
  if (!name.ok) return name;
  const body: { name?: string; kind?: PeopleGroupKind } = {};
  if (name.name !== original.name) body.name = name.name;
  if (kind !== original.kind) body.kind = kind;
  return { ok: true, body: Object.keys(body).length ? body : null };
}

export function uniqueSorted(ids: readonly string[]): string[] {
  return Array.from(new Set(ids)).sort();
}

/** True when the picked set differs from the current members (so Save sends something). */
export function membershipChanged(currentIds: readonly string[], pickedIds: readonly string[]): boolean {
  const a = uniqueSorted(currentIds);
  const b = uniqueSorted(pickedIds);
  return a.length !== b.length || a.some((id, i) => id !== b[i]);
}

/** The member set after removing one person (for the per-row Remove). */
export function withoutMember(currentIds: readonly string[], personId: string): string[] {
  return uniqueSorted(currentIds.filter((id) => id !== personId));
}

/** Search for the member picker: NFC, case-insensitive (locale-independent),
 * on the name and "what you call them". Accents are NOT ignored -- the same
 * distinction the group-name contract keeps. Empty query = everyone. Results
 * keep the given order. */
export function filterPeople<T extends PickablePerson>(people: readonly T[], query: string): T[] {
  const q = foldForSearch(query);
  if (!q) return [...people];
  return people.filter((p) => foldForSearch(p.name).includes(q) || (p.relationshipLabel ? foldForSearch(p.relationshipLabel).includes(q) : false));
}

function foldForSearch(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The message to show for a failed groups request. The server's own message
 * is used for 400 / 409 (duplicate name, limits, invalid name -- written for
 * people); everything else gets a calm, specific line. Never a raw status.
 */
export function groupRequestErrorMessage(status: number | null, serverMessage: string | null | undefined, action: 'create' | 'update' | 'members' | 'delete' | 'load'): string {
  if (status === 409 || status === 400) {
    if (serverMessage) return serverMessage;
  }
  if (status === 404) return action === 'load' ? 'This group is no longer available.' : 'This group no longer exists. Nothing was changed.';
  if (status === 401) return 'Please sign in again.';
  // 39310: a READ with no answer says nothing about writes -- after an unconfirmed write, "Nothing was changed" would
  // contradict the UNCONFIRMED message (the write-outcome contract). Writes never reach here with no answer: the request
  // funnels classify those as UNCONFIRMED first.
  if (status === null) return action === 'load' ? 'You seem to be offline. Check your connection and try again.' : 'You seem to be offline. Nothing was changed.';
  switch (action) {
    case 'create': return 'Could not save this group. Please try again.';
    case 'update': return 'Could not update this group. Nothing was changed.';
    case 'members': return 'Could not update the people in this group. Nothing was changed.';
    case 'delete': return 'Could not delete this group. Nothing was changed.';
    default: return 'Could not load your groups. Please try again.';
  }
}

/** Confirmation copy for deleting a group (MG-01: people are never deleted). */
export function deleteGroupConfirmation(name: string, memberCount: number): string {
  const people = memberCount === 0 ? 'It has no one in it.' : memberCount === 1 ? 'The person in it stays in My People.' : `The ${memberCount} people in it stay in My People.`;
  return `Delete ${name}? ${people} Only the group is removed. This can't be undone.`;
}
