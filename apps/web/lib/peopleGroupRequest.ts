/**
 * AURA-MG-01-I1 (63002) -- pure request validation for /api/groups. No
 * database, no I/O. Every body is a closed shape: an unknown key is a 400,
 * so a typo can never be silently ignored.
 *
 * Names are normalized exactly once, here: Unicode NFC, runs of whitespace
 * collapsed to one space, trimmed; 1..60 characters (code points, the same
 * measure as the database's char_length CHECK); no control characters.
 * Uniqueness is case-insensitive and enforced by the database
 * ("PeopleGroup_owner_name_ci_key" on lower(name)), never by a racy read.
 */

export const PEOPLE_GROUP_KINDS = ['FAMILY', 'FRIENDS', 'COLLEAGUES', 'OTHER'] as const;
export type PeopleGroupKind = (typeof PEOPLE_GROUP_KINDS)[number];

export const PEOPLE_GROUP_NAME_MAX = 60;
export const PEOPLE_GROUP_LIMIT_PER_OWNER = 50;
export const PEOPLE_GROUP_MEMBER_LIMIT = 50;
/** SavedPerson ids are UUIDs; anything longer is never a real id. */
const MAX_ID_LENGTH = 64;

export interface PeopleGroupCreateInput {
  name: string;
  kind: PeopleGroupKind;
  memberIds: string[];
}

export interface PeopleGroupPatch {
  name?: string;
  kind?: PeopleGroupKind;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function unknownKey(body: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(body).find((k) => !allowed.includes(k)) ?? null;
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

export function normalizePeopleGroupName(raw: unknown): Result<string> {
  if (typeof raw !== 'string') return fail('Give the group a name.');
  if (CONTROL_CHARS.test(raw.replace(/[\t\n\r]/g, ' '))) return fail('The group name contains characters that are not allowed.');
  const name = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name.length === 0) return fail('Give the group a name.');
  if (Array.from(name).length > PEOPLE_GROUP_NAME_MAX) return fail(`Keep the group name to ${PEOPLE_GROUP_NAME_MAX} characters or fewer.`);
  return { ok: true, value: name };
}

function parseKind(raw: unknown): Result<PeopleGroupKind> {
  return typeof raw === 'string' && (PEOPLE_GROUP_KINDS as readonly string[]).includes(raw)
    ? { ok: true, value: raw as PeopleGroupKind }
    : fail('Choose Family, Friends, Colleagues or Other.');
}

/** Member ids: an array of strings; duplicates collapse (a set), at most
 * PEOPLE_GROUP_MEMBER_LIMIT distinct people. Returned sorted, the order the
 * database locks them in. Ownership is checked in the database layer. */
export function parsePeopleGroupMemberIds(raw: unknown): Result<string[]> {
  if (!Array.isArray(raw)) return fail('memberIds must be a list of people.');
  const ids = new Set<string>();
  for (const id of raw) {
    if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH) return fail('memberIds must be a list of people.');
    ids.add(id);
  }
  if (ids.size > PEOPLE_GROUP_MEMBER_LIMIT) return fail(`A group can have up to ${PEOPLE_GROUP_MEMBER_LIMIT} people.`);
  return { ok: true, value: Array.from(ids).sort() };
}

export function parsePeopleGroupCreate(body: Record<string, unknown>): Result<PeopleGroupCreateInput> {
  const extra = unknownKey(body, ['name', 'kind', 'memberIds']);
  if (extra) return fail(`Unknown field: ${extra}.`);
  const name = normalizePeopleGroupName(body.name);
  if (!name.ok) return name;
  const kind = body.kind === undefined ? { ok: true as const, value: 'OTHER' as PeopleGroupKind } : parseKind(body.kind);
  if (!kind.ok) return kind;
  const memberIds = body.memberIds === undefined ? { ok: true as const, value: [] as string[] } : parsePeopleGroupMemberIds(body.memberIds);
  if (!memberIds.ok) return memberIds;
  return { ok: true, value: { name: name.value, kind: kind.value, memberIds: memberIds.value } };
}

/** PARTIAL: an absent key leaves that field unchanged; at least one is required. */
export function parsePeopleGroupPatch(body: Record<string, unknown>): Result<PeopleGroupPatch> {
  const extra = unknownKey(body, ['name', 'kind']);
  if (extra) return fail(`Unknown field: ${extra}.`);
  const patch: PeopleGroupPatch = {};
  if (body.name !== undefined) {
    const name = normalizePeopleGroupName(body.name);
    if (!name.ok) return name;
    patch.name = name.value;
  }
  if (body.kind !== undefined) {
    const kind = parseKind(body.kind);
    if (!kind.ok) return kind;
    patch.kind = kind.value;
  }
  if (patch.name === undefined && patch.kind === undefined) return fail('Nothing to change.');
  return { ok: true, value: patch };
}

export function parsePeopleGroupMembersReplace(body: Record<string, unknown>): Result<string[]> {
  const extra = unknownKey(body, ['memberIds']);
  if (extra) return fail(`Unknown field: ${extra}.`);
  return parsePeopleGroupMemberIds(body.memberIds);
}
