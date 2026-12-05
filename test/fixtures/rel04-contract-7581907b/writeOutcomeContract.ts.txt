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

// ---- record validators (the routes' response shapes: lib/plannedMomentView.ts, lib/peopleGroupView.ts)

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNullableString = (v: unknown) => v === null || typeof v === 'string';
/** createdAt / updatedAt: optional (unused by the client); a string when present. */
const optionalTimestamp = (v: unknown) => v === undefined || typeof v === 'string';

function isMomentParticipant(v: unknown): boolean {
  return isObject(v) && isId(v.id) && (v.personId === null || isId(v.personId)) && typeof v.name === 'string' && typeof v.removed === 'boolean';
}
function isMomentGroup(v: unknown): boolean {
  return isObject(v) && isId(v.id) && (v.groupId === null || isId(v.groupId)) && typeof v.name === 'string' && typeof v.removed === 'boolean';
}

/** toMomentResponse: the complete record, every nested entry included. */
export function isMomentRecord(v: unknown): boolean {
  return (
    isObject(v) &&
    isId(v.id) &&
    typeof v.title === 'string' &&
    isNullableString(v.description) &&
    isNullableString(v.activityId) &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt) &&
    Array.isArray(v.participants) &&
    v.participants.every(isMomentParticipant) &&
    Array.isArray(v.groups) &&
    v.groups.every(isMomentGroup)
  );
}

function isGroupMember(v: unknown): boolean {
  return isObject(v) && isId(v.id) && typeof v.name === 'string' && typeof v.relationshipType === 'string';
}

/** toPeopleGroupResponse: the complete record, every member included (an empty group is valid). */
export function isGroupRecord(v: unknown): boolean {
  return (
    isObject(v) &&
    isId(v.id) &&
    typeof v.name === 'string' &&
    typeof v.kind === 'string' &&
    v.kind.length > 0 &&
    Number.isInteger(v.memberCount) &&
    (v.memberCount as number) >= 0 &&
    optionalTimestamp(v.createdAt) &&
    optionalTimestamp(v.updatedAt) &&
    Array.isArray(v.members) &&
    v.members.every(isGroupMember)
  );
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
