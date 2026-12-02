/**
 * AURA-AUTH-SESSION-01-I2 -- the documented server contract for Moments / Groups writes.
 *
 * A non-2xx answer proves nothing by itself: a gateway, a platform error page or a route's own
 * failure after a commit can all answer with a readable JSON error. A write is a CONFIRMED
 * REJECTION only when the route itself attests that the mutation did not occur:
 *
 *   header  X-Aura-Write-Outcome: not-applied
 *   status  one of NOT_APPLIED_STATUSES
 *
 * The routes set it only on responses returned before any write, or after the write's
 * transaction rolled back (validation 400, 401, 404, the 409 limits / name conflict, the
 * switched-off 404). A 500 is never attested. The session-outage 503 is left unattested (the
 * AUTH session-coverage guard pins its exact form), so it reads as UNCONFIRMED; 503 stays in
 * the documented set for pre-route refusals that do attest. Every other non-2xx write answer is
 * UNCONFIRMED.
 *
 * Framework-free: imported by the API routes and by the client helpers.
 */
import { PEOPLE_GROUP_KINDS } from './peopleGroupRequest';
export const WRITE_OUTCOME_HEADER = 'X-Aura-Write-Outcome';
export const WRITE_NOT_APPLIED = 'not-applied';
export const NOT_APPLIED_STATUSES: ReadonlySet<number> = new Set([400, 401, 404, 409, 503]);

/** Marks a route's response as a guaranteed non-mutation (see above). */
export function markNotApplied<R extends Response>(res: R): R {
  res.headers.set(WRITE_OUTCOME_HEADER, WRITE_NOT_APPLIED);
  return res;
}

/** True only for a route-attested rejection: the mutation did not occur. */
export function isAttestedRejection(res: { status: number; headers?: { get(name: string): string | null } | null }): boolean {
  return NOT_APPLIED_STATUSES.has(res.status) && res.headers?.get?.(WRITE_OUTCOME_HEADER) === WRITE_NOT_APPLIED;
}

// ---- record validators: the routes' response shapes (lib/plannedMomentView.ts, lib/peopleGroupView.ts)
// AND their documented invariants (migrations 0059 / 0060 CHECKs and unique indexes, the views'
// derived fields). A record that breaks one was not produced by a correct route: not a confirmed result.

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
/** Postgres char_length counts code points. */
const codePoints = (s: string) => Array.from(s).length;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && codePoints(v) >= 1 && codePoints(v) <= max;
const isTrimmedText = (v: unknown, max: number): v is string => isText(v, max) && v === v.trim();
/**
 * Stored text the database CHECKs as `IS NFC NORMALIZED` (0059 group name; 0060 title, description).
 * A record carrying another form was not produced by a correct route: it is rejected, never normalized.
 */
const isNfcText = (v: unknown, max: number): v is string => isTrimmedText(v, max) && v === v.normalize('NFC');
/** createdAt / updatedAt: optional (unused by the client); a string when present. */
const optionalTimestamp = (v: unknown) => v === undefined || typeof v === 'string';
function unique(values: unknown[]): boolean {
  return new Set(values).size === values.length;
}

/** A snapshot entry: linked (id set, removed false) or historical (id null, removed true) -- never mixed. */
function isLinkedEntry(v: unknown, link: 'personId' | 'groupId', nameMax: number): boolean {
  if (!isObject(v) || !isId(v.id) || !isText(v.name, nameMax) || typeof v.removed !== 'boolean') return false;
  const linkValue = v[link];
  return v.removed ? linkValue === null : isId(linkValue);
}

/** toMomentResponse: complete record, every nested entry, and the 0060 invariants. */
export function isMomentRecord(v: unknown): boolean {
  if (!isObject(v)) return false;
  const { participants, groups } = v;
  return (
    isId(v.id) &&
    isNfcText(v.title, 80) &&
    (v.description === null || isNfcText(v.description, 500)) &&
    (v.activityId === null || isText(v.activityId, 64)) &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt) &&
    // A Moment always keeps at least one person (live or historical); groups may be empty.
    Array.isArray(participants) &&
    participants.length >= 1 &&
    participants.every((p) => isLinkedEntry(p, 'personId', 200)) &&
    Array.isArray(groups) &&
    groups.every((g) => isLinkedEntry(g, 'groupId', 60)) &&
    unique(participants.map((p: Json) => p.id)) &&
    unique(groups.map((g: Json) => g.id)) &&
    unique(participants.filter((p: Json) => p.personId !== null).map((p: Json) => p.personId)) &&
    unique(groups.filter((g: Json) => g.groupId !== null).map((g: Json) => g.groupId))
  );
}

function isGroupMember(v: unknown): boolean {
  return isObject(v) && isId(v.id) && typeof v.name === 'string' && typeof v.relationshipType === 'string';
}

/** toPeopleGroupResponse: complete record, every member, and the 0059 invariants (an empty group is valid). */
export function isGroupRecord(v: unknown): boolean {
  if (!isObject(v)) return false;
  const { members } = v;
  return (
    isId(v.id) &&
    isNfcText(v.name, 60) &&
    typeof v.kind === 'string' &&
    (PEOPLE_GROUP_KINDS as readonly string[]).includes(v.kind) &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt) &&
    Array.isArray(members) &&
    members.every(isGroupMember) &&
    unique(members.map((m: Json) => m.id)) &&
    // getPeopleGroupForOwner derives memberCount from the members it returns.
    v.memberCount === members.length
  );
}

// ---- collection validators (GET /api/moments, GET /api/groups: toMomentListItem / toPeopleGroupListItem)
// A collection refresh delivers nothing unless every item is valid; a malformed one is a load failure.

const isNameList = (v: unknown): v is string[] => Array.isArray(v) && v.every((n) => typeof n === 'string');

function isMomentListItem(v: unknown): boolean {
  return (
    isObject(v) &&
    isId(v.id) &&
    isNfcText(v.title, 80) &&
    (v.activityId === null || isText(v.activityId, 64)) &&
    Number.isInteger(v.participantCount) &&
    (v.participantCount as number) >= 0 &&
    isNameList(v.participantNames) &&
    // listPlannedMoments previews exactly min(3, participantCount) names (LIMIT 3 over the same rows
    // the count covers): fewer or more is not a record the route produced.
    v.participantNames.length === Math.min(3, v.participantCount as number) &&
    isNameList(v.groupNames) &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt)
  );
}

function isGroupListItem(v: unknown): boolean {
  return (
    isObject(v) &&
    isId(v.id) &&
    isNfcText(v.name, 60) &&
    typeof v.kind === 'string' &&
    (PEOPLE_GROUP_KINDS as readonly string[]).includes(v.kind) &&
    Number.isInteger(v.memberCount) &&
    (v.memberCount as number) >= 0 &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt)
  );
}

/** GET /api/moments: every item complete, ids unique (an empty list is valid). */
export function isMomentList(v: unknown): boolean {
  return Array.isArray(v) && v.every(isMomentListItem) && unique(v.map((m: Json) => m.id));
}
/** GET /api/groups: every item complete, ids unique (an empty list is valid). */
export function isGroupList(v: unknown): boolean {
  return Array.isArray(v) && v.every(isGroupListItem) && unique(v.map((g: Json) => g.id));
}

/**
 * The complete-record validator for a Moments / Groups request, or null when it returns no record
 * (DELETE, collection GETs). Every record the client renders or reconciles from -- write results
 * and detail reads alike -- passes through it.
 */
export function recordValidatorFor(method: string, url: string): ((v: unknown) => boolean) | null {
  const path = url.split('?')[0];
  if (method === 'DELETE') return null;
  const m = /^\/api\/(moments|groups)(\/[^/]+(\/(participants|members))?)?$/.exec(path);
  if (!m) return null;
  if (method === 'GET' && !m[2]) return null; // collection list: not a record
  return m[1] === 'moments' ? isMomentRecord : isGroupRecord;
}
