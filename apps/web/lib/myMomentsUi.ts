/**
 * AURA-MG-03-I1 (63014) -- pure helpers for the Moments screens
 * (components/MyMoments.tsx). No fetch, no React, no clock.
 *
 * Participant selection = groups + individual people. The PREVIEW is the
 * deduplicated union of the selected groups' current members and the
 * individually chosen people, minus anyone the user took out, plus any
 * historical participants (removed from My People) the user keeps. What the
 * preview shows is exactly what is saved: personIds = the preview's live
 * people; the server freezes them with their current names.
 */
import {
  MOMENT_ACTIVITY_IDS,
  MOMENT_DESCRIPTION_MAX,
  MOMENT_GROUP_LIMIT,
  MOMENT_PARTICIPANT_LIMIT,
  MOMENT_TITLE_MAX,
  momentActivityLabel,
  normalizeMomentDescription,
  normalizeMomentTitle,
} from './plannedMomentRequest';

export { MOMENT_ACTIVITY_IDS, MOMENT_DESCRIPTION_MAX, MOMENT_GROUP_LIMIT, MOMENT_PARTICIPANT_LIMIT, MOMENT_TITLE_MAX, momentActivityLabel };

/** Display order for the activity chips: group and family activities first,
 * couple-only ones last. Any catalog id not listed keeps its catalog order
 * after these. The first MOMENT_ACTIVITY_SHORTLIST are shown before "More". */
const MOMENT_ACTIVITY_PRIORITY = ['family-dinner', 'dinner-with-friends', 'movie-night', 'family-outing', 'birthday-party', 'celebration-dinner', 'game-night', 'day-trip',
  'road-trip', 'picnic', 'family-movie-night', 'visit-family', 'walk-together', 'coffee-tea', 'catch-up', 'party', 'shopping-trip', 'anniversary-dinner', 'dinner-date', 'date-night', 'dating'];
export const MOMENT_ACTIVITY_SHORTLIST = 8;
export function orderedMomentActivities(): string[] {
  const rank = (id: string) => { const i = MOMENT_ACTIVITY_PRIORITY.indexOf(id); return i === -1 ? MOMENT_ACTIVITY_PRIORITY.length : i; };
  return [...MOMENT_ACTIVITY_IDS].sort((a, b) => rank(a) - rank(b));
}

export interface MomentPersonRef { id: string; name: string }
export interface MomentParticipantView { id: string; personId: string | null; name: string; removed: boolean }
export interface MomentGroupView { id: string; groupId: string | null; name: string; removed: boolean }
export interface MomentDetailView {
  id: string;
  title: string;
  description: string | null;
  activityId: string | null;
  participants: MomentParticipantView[];
  groups: MomentGroupView[];
}
export interface MomentListView {
  id: string;
  title: string;
  activityId: string | null;
  participantCount: number;
  participantNames: string[];
  groupNames: string[];
}

export interface ParticipantSelection {
  /** Selected groups (live ids). */
  groupIds: string[];
  /** People chosen one by one. */
  personIds: string[];
  /** People taken out of the preview (e.g. one member of a selected group). */
  excludedPersonIds: string[];
  /** Historical (removed) participant / group row ids still kept. */
  keepRemovedIds: string[];
}

/**
 * R2 (63017) F1: why a person is in the preview. TYPED sources, keyed by
 * stable ids -- never display text. A group is identified by its id; its name
 * is carried only for display, so any valid group name (including "chosen")
 * can never be mistaken for the individual-selection source.
 */
export type PreviewSource =
  | { kind: 'group'; groupId: string; name: string }
  | { kind: 'individual' };

export interface PreviewRow {
  key: string;
  personId: string | null;
  name: string;
  /** Why they are in: the selected groups they belong to, and/or chosen one by one. */
  via: PreviewSource[];
  removed: boolean;
}

/** Display label for a source (UI text only; never used for decisions). */
export function previewSourceLabel(s: PreviewSource): string {
  return s.kind === 'group' ? s.name : 'chosen';
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name) || 0;

/**
 * The deduplicated participant preview. A person in several selected groups,
 * or in a group AND chosen individually, appears ONCE. Historical rows (person
 * removed from My People) appear only while kept.
 */
export function buildParticipantPreview(
  sel: ParticipantSelection,
  people: readonly MomentPersonRef[],
  groups: ReadonlyArray<{ id: string; name: string }>,
  groupMembers: ReadonlyMap<string, readonly MomentPersonRef[]>,
  historical: readonly MomentParticipantView[] = [],
): PreviewRow[] {
  const excluded = new Set(sel.excludedPersonIds);
  const rows = new Map<string, PreviewRow>();
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  for (const gid of sel.groupIds) {
    const gName = groups.find((g) => g.id === gid)?.name ?? '';
    for (const m of groupMembers.get(gid) ?? []) {
      if (excluded.has(m.id)) continue;
      const row: PreviewRow = rows.get(m.id) ?? { key: m.id, personId: m.id, name: nameOf.get(m.id) ?? m.name, via: [], removed: false };
      if (!row.via.some((v) => v.kind === 'group' && v.groupId === gid)) row.via.push({ kind: 'group', groupId: gid, name: gName });
      rows.set(m.id, row);
    }
  }
  for (const pid of sel.personIds) {
    if (excluded.has(pid)) continue;
    const name = nameOf.get(pid);
    if (name === undefined) continue; // no longer in My People
    const row: PreviewRow = rows.get(pid) ?? { key: pid, personId: pid, name, via: [], removed: false };
    if (!row.via.some((v) => v.kind === 'individual')) row.via.push({ kind: 'individual' });
    rows.set(pid, row);
  }
  const live = [...rows.values()].sort(byName);
  const kept = new Set(sel.keepRemovedIds);
  const past: PreviewRow[] = historical.filter((h) => h.removed && kept.has(h.id)).map((h) => ({ key: h.id, personId: null, name: h.name, via: [], removed: true })).sort(byName);
  return [...live, ...past];
}

/** Take one row out of the preview. The person is always un-chosen; if they
 * are also in through any selected group they are excluded too (decided by
 * the typed source kind, never by a name); a historical row is dropped.
 * Post-condition: the row is absent from the next preview and payload. */
export function removeFromPreview(sel: ParticipantSelection, row: PreviewRow): ParticipantSelection {
  if (row.removed) return { ...sel, keepRemovedIds: sel.keepRemovedIds.filter((id) => id !== row.key) };
  const pid = row.personId!;
  const viaGroup = row.via.some((v) => v.kind === 'group');
  return {
    ...sel,
    personIds: sel.personIds.filter((id) => id !== pid),
    excludedPersonIds: viaGroup ? [...new Set([...sel.excludedPersonIds, pid])] : sel.excludedPersonIds,
  };
}

/** Choose / un-choose a person one by one. Choosing someone who was excluded
 * brings them back. */
export function togglePerson(sel: ParticipantSelection, personId: string): ParticipantSelection {
  if (sel.personIds.includes(personId)) return { ...sel, personIds: sel.personIds.filter((id) => id !== personId) };
  return { ...sel, personIds: [...sel.personIds, personId], excludedPersonIds: sel.excludedPersonIds.filter((id) => id !== personId) };
}

export function toggleGroup(sel: ParticipantSelection, groupId: string): ParticipantSelection {
  return sel.groupIds.includes(groupId)
    ? { ...sel, groupIds: sel.groupIds.filter((id) => id !== groupId) }
    : { ...sel, groupIds: [...sel.groupIds, groupId] };
}

/** The selection a saved Moment starts from when its people are edited. */
export function selectionFromMoment(m: MomentDetailView): ParticipantSelection {
  const groupIds = m.groups.filter((g) => !g.removed && g.groupId).map((g) => g.groupId!);
  return {
    groupIds,
    // Saved participants are re-offered as chosen people (frozen list), so
    // nothing changes unless the user changes it.
    personIds: m.participants.filter((p) => !p.removed && p.personId).map((p) => p.personId!),
    excludedPersonIds: [],
    keepRemovedIds: [...m.participants.filter((p) => p.removed).map((p) => p.id), ...m.groups.filter((g) => g.removed).map((g) => g.id)],
  };
}

export type BodyResult<T> = { ok: true; body: T } | { ok: false; error: string };

function participantsCheck(preview: readonly PreviewRow[], sel: ParticipantSelection): string | null {
  if (preview.length === 0) return 'Add at least one person to the Moment.';
  if (preview.length > MOMENT_PARTICIPANT_LIMIT) return `A Moment can include up to ${MOMENT_PARTICIPANT_LIMIT} people.`;
  if (sel.groupIds.length > MOMENT_GROUP_LIMIT) return `A Moment can include up to ${MOMENT_GROUP_LIMIT} groups.`;
  return null;
}

const liveIds = (preview: readonly PreviewRow[]) => preview.filter((r) => !r.removed && r.personId).map((r) => r.personId!).sort();

export function buildMomentCreateBody(fields: { title: string; description: string; activityId: string | null }, preview: readonly PreviewRow[], sel: ParticipantSelection):
  BodyResult<{ title: string; description?: string; activityId?: string; personIds: string[]; groupIds?: string[] }> {
  const title = normalizeMomentTitle(fields.title);
  if (!title.ok) return { ok: false, error: title.error };
  const description = normalizeMomentDescription(fields.description);
  if (!description.ok) return { ok: false, error: description.error };
  const p = participantsCheck(preview, sel);
  if (p) return { ok: false, error: p };
  const body: { title: string; description?: string; activityId?: string; personIds: string[]; groupIds?: string[] } = { title: title.value, personIds: liveIds(preview) };
  if (description.value) body.description = description.value;
  if (fields.activityId) body.activityId = fields.activityId;
  if (sel.groupIds.length) body.groupIds = [...new Set(sel.groupIds)].sort();
  return { ok: true, body };
}

/** PATCH body: only what changed (description / activity may be cleared to null); null when nothing did. */
export function buildMomentPatchBody(original: { title: string; description: string | null; activityId: string | null }, fields: { title: string; description: string; activityId: string | null }):
  BodyResult<{ title?: string; description?: string | null; activityId?: string | null } | null> {
  const title = normalizeMomentTitle(fields.title);
  if (!title.ok) return { ok: false, error: title.error };
  const description = normalizeMomentDescription(fields.description);
  if (!description.ok) return { ok: false, error: description.error };
  const body: { title?: string; description?: string | null; activityId?: string | null } = {};
  if (title.value !== original.title) body.title = title.value;
  if (description.value !== original.description) body.description = description.value;
  if (fields.activityId !== original.activityId) body.activityId = fields.activityId;
  return { ok: true, body: Object.keys(body).length ? body : null };
}

export function buildParticipantsBody(preview: readonly PreviewRow[], sel: ParticipantSelection):
  BodyResult<{ personIds: string[]; groupIds: string[]; keepRemovedIds: string[] }> {
  const p = participantsCheck(preview, sel);
  if (p) return { ok: false, error: p };
  return {
    ok: true,
    body: {
      personIds: liveIds(preview),
      groupIds: [...new Set(sel.groupIds)].sort(),
      // Historical rows (removed person / deleted group) the user kept.
      keepRemovedIds: [...new Set(sel.keepRemovedIds)].sort(),
    },
  };
}

/** True when a participant update would change something. */
export function participantsChanged(m: MomentDetailView, body: { personIds: string[]; groupIds: string[]; keepRemovedIds: string[] }): boolean {
  const before = selectionFromMoment(m);
  const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
  return !same(before.personIds, body.personIds) || !same(before.groupIds, body.groupIds) || !same(before.keepRemovedIds, body.keepRemovedIds);
}

/** "with Family, Friends · Ravi, Priya +3" style line for the list. */
export function momentWithLine(m: Pick<MomentListView, 'participantCount' | 'participantNames' | 'groupNames'>): string {
  const groups = m.groupNames.length ? m.groupNames.join(', ') : '';
  const more = m.participantCount - m.participantNames.length;
  const people = m.participantNames.join(', ') + (more > 0 ? ` +${more}` : '');
  if (groups) return `with ${groups} · ${m.participantCount === 1 ? '1 person' : `${m.participantCount} people`}`;
  return `with ${people}`;
}

export function momentRequestErrorMessage(status: number | null, serverMessage: string | null | undefined, action: 'create' | 'update' | 'participants' | 'delete' | 'load'): string {
  if ((status === 400 || status === 409) && serverMessage) return serverMessage;
  if (status === 404) return action === 'load' ? 'This Moment is no longer available.' : 'This Moment no longer exists. Nothing was changed.';
  if (status === 401) return 'Please sign in again.';
  // 39310: a READ with no answer says nothing about writes -- after an unconfirmed write, "Nothing was changed" would
  // contradict the UNCONFIRMED message (the write-outcome contract). Writes never reach here with no answer: the request
  // funnels classify those as UNCONFIRMED first.
  if (status === null) return action === 'load' ? 'You seem to be offline. Check your connection and try again.' : 'You seem to be offline. Nothing was changed.';
  switch (action) {
    case 'create': return 'Could not save this Moment. Please try again.';
    case 'update': return 'Could not update this Moment. Nothing was changed.';
    case 'participants': return 'Could not update the people in this Moment. Nothing was changed.';
    case 'delete': return 'Could not delete this Moment. Nothing was changed.';
    default: return 'Could not load your Moments. Please try again.';
  }
}

export function deleteMomentConfirmation(title: string): string {
  return `Delete ${title}? The people and groups in it stay in My People. Only the Moment is removed. This can't be undone.`;
}
