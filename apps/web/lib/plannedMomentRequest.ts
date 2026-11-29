/**
 * AURA-MG-03-I1 (63014) -- pure request validation for /api/moments. No
 * database, no I/O; everything malformed is refused HERE with a 400 before
 * any database access (the MG-1 R1 F2 rule): closed body shapes (any unknown
 * key, "" included), canonical UUID ids, and the approved display-text policy
 * (normalizeDisplayText: the same Unicode rules as group names).
 *
 * A Moment: title (1..80), optional description (1..500, line breaks kept),
 * optional activity (one of MOMENT_ACTIVITY_IDS), and participants chosen as
 * groups + individual people. The client shows a preview (groups expanded,
 * deduplicated, adjusted); the server stores exactly the final person list it
 * is sent (personIds, deduplicated) plus the chosen groups as context.
 */
import { isCanonicalId, normalizeDisplayText } from './peopleGroupRequest';
import { ACTIVITY_DEFINITIONS } from '../../../packages/recommendation/src/activityDefinitions';
import { getActivityProfileById } from '../../../packages/recommendation/src/personalizedTasks';

export const MOMENT_TITLE_MAX = 80;
export const MOMENT_DESCRIPTION_MAX = 500;
export const MOMENT_PARTICIPANT_LIMIT = 100;
export const MOMENT_GROUP_LIMIT = 10;
export const MOMENT_LIMIT_PER_OWNER = 500;

/** Everyday shared activities offered as a Moment's category: canonical
 * FAMILY / GROUP / PAIR activities and a few social "ANY" ones; never
 * ambiguous / legacy entries and never CEREMONIAL occasions (those belong to
 * Muhurtham Finder). Ids only -- titles and icons come from the catalog. */
const SOCIAL_ANY = new Set(['movie-night', 'walk-together', 'road-trip', 'day-trip', 'picnic', 'shopping-trip', 'coffee-tea']);
export const MOMENT_ACTIVITY_IDS: readonly string[] = ACTIVITY_DEFINITIONS
  .filter((d) => d.status === 'CANONICAL' && d.experience.planningMode !== 'CEREMONIAL'
    && (d.socialMode === 'FAMILY' || d.socialMode === 'GROUP' || d.socialMode === 'PAIR' || (d.socialMode === 'ANY' && SOCIAL_ANY.has(d.id))))
  .map((d) => d.id);

export function momentActivityLabel(id: string | null | undefined): { title: string; icon: string } | null {
  if (!id) return null;
  const p = getActivityProfileById(id);
  return p ? { title: p.title, icon: p.icon } : null;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const UNKNOWN_FIELD = 'The request contains a field that is not supported.';
const hasUnknownKey = (body: Record<string, unknown>, allowed: readonly string[]) => Object.keys(body).some((k) => !allowed.includes(k));

export function normalizeMomentTitle(raw: unknown): Result<string> {
  return normalizeDisplayText(raw, {
    max: MOMENT_TITLE_MAX,
    empty: 'Give the Moment a name.',
    unsupported: 'The name contains characters that are not allowed.',
    invisible: 'Give the Moment a name with at least one visible letter, number or symbol.',
    tooLong: `Keep the name to ${MOMENT_TITLE_MAX} characters or fewer.`,
  });
}

/** Optional: null / undefined / blank -> null (no description). */
export function normalizeMomentDescription(raw: unknown): Result<string | null> {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === 'string' && raw.trim() === '') return { ok: true, value: null };
  return normalizeDisplayText(raw, {
    max: MOMENT_DESCRIPTION_MAX,
    multiline: true,
    empty: 'The description is empty.',
    unsupported: 'The description contains characters that are not allowed.',
    invisible: 'The description needs at least one visible letter, number or symbol.',
    tooLong: `Keep the description to ${MOMENT_DESCRIPTION_MAX} characters or fewer.`,
  });
}

export function parseMomentActivityId(raw: unknown): Result<string | null> {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  return typeof raw === 'string' && MOMENT_ACTIVITY_IDS.includes(raw) ? { ok: true, value: raw } : fail('Choose an activity from the list, or none.');
}

function parseIdList(raw: unknown, limit: number, what: 'people' | 'groups'): Result<string[]> {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail(`${what === 'people' ? 'personIds' : 'groupIds'} must be a list.`);
  const ids = new Set<string>();
  for (const id of raw) {
    if (!isCanonicalId(id)) return fail(`${what === 'people' ? 'personIds' : 'groupIds'} must be a list of ${what}.`);
    ids.add(id);
  }
  if (ids.size > limit) return fail(what === 'people' ? `A Moment can include up to ${limit} people.` : `A Moment can include up to ${limit} groups.`);
  return { ok: true, value: Array.from(ids).sort() };
}

export interface MomentParticipantsInput {
  /** The final, deduplicated person list (sorted). */
  personIds: string[];
  /** Groups shown as context ("with Family"); sorted, deduplicated. */
  groupIds: string[];
  /** Historical rows (person or group deleted, snapshot only) to KEEP on an
   * explicit participant update; any unlinked row not listed is removed. */
  keepRemovedIds: string[];
}

export interface MomentCreateInput extends MomentParticipantsInput {
  title: string;
  description: string | null;
  activityId: string | null;
}

export interface MomentPatch {
  title?: string;
  description?: string | null;
  activityId?: string | null;
}

function parseParticipants(body: Record<string, unknown>, allowKeep: boolean): Result<MomentParticipantsInput> {
  const personIds = parseIdList(body.personIds, MOMENT_PARTICIPANT_LIMIT, 'people');
  if (!personIds.ok) return personIds;
  const groupIds = parseIdList(body.groupIds, MOMENT_GROUP_LIMIT, 'groups');
  if (!groupIds.ok) return groupIds;
  let keep: string[] = [];
  if (allowKeep && body.keepRemovedIds !== undefined) {
    const k = parseIdList(body.keepRemovedIds, MOMENT_PARTICIPANT_LIMIT + MOMENT_GROUP_LIMIT, 'people');
    if (!k.ok) return fail('keepRemovedIds must be a list of earlier participants.');
    keep = k.value;
  }
  return { ok: true, value: { personIds: personIds.value, groupIds: groupIds.value, keepRemovedIds: keep } };
}

export function parseMomentCreate(body: Record<string, unknown>): Result<MomentCreateInput> {
  if (hasUnknownKey(body, ['title', 'description', 'activityId', 'personIds', 'groupIds'])) return fail(UNKNOWN_FIELD);
  const title = normalizeMomentTitle(body.title);
  if (!title.ok) return title;
  const description = normalizeMomentDescription(body.description);
  if (!description.ok) return description;
  const activityId = parseMomentActivityId(body.activityId);
  if (!activityId.ok) return activityId;
  const participants = parseParticipants(body, false);
  if (!participants.ok) return participants;
  if (participants.value.personIds.length === 0) return fail('Add at least one person to the Moment.');
  return { ok: true, value: { title: title.value, description: description.value, activityId: activityId.value, ...participants.value } };
}

/** PARTIAL: an absent key leaves that field unchanged; null clears description / activity. */
export function parseMomentPatch(body: Record<string, unknown>): Result<MomentPatch> {
  if (hasUnknownKey(body, ['title', 'description', 'activityId'])) return fail(UNKNOWN_FIELD);
  const patch: MomentPatch = {};
  if (body.title !== undefined) {
    const t = normalizeMomentTitle(body.title);
    if (!t.ok) return t;
    patch.title = t.value;
  }
  if (body.description !== undefined) {
    const d = normalizeMomentDescription(body.description);
    if (!d.ok) return d;
    patch.description = d.value;
  }
  if (body.activityId !== undefined) {
    const a = parseMomentActivityId(body.activityId);
    if (!a.ok) return a;
    patch.activityId = a.value;
  }
  if (Object.keys(patch).length === 0) return fail('Nothing to change.');
  return { ok: true, value: patch };
}

/** PUT /api/moments/:id/participants -- an explicit participant update. */
export function parseMomentParticipantsReplace(body: Record<string, unknown>): Result<MomentParticipantsInput> {
  if (hasUnknownKey(body, ['personIds', 'groupIds', 'keepRemovedIds'])) return fail(UNKNOWN_FIELD);
  if (body.personIds === undefined) return fail('personIds must be a list.');
  const p = parseParticipants(body, true);
  if (!p.ok) return p;
  if (p.value.personIds.length === 0 && p.value.keepRemovedIds.length === 0) return fail('A Moment needs at least one person.');
  return p;
}
