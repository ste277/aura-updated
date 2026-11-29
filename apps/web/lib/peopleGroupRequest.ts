/**
 * AURA-MG-01-I1 (63002) -- pure request validation for /api/groups. No
 * database, no I/O. Every body is a closed shape: an unknown key is a 400,
 * so a typo can never be silently ignored.
 *
 * Names are normalized exactly once, here: Unicode NFC, runs of whitespace
 * collapsed to one space, trimmed; 1..60 characters (code points, the same
 * measure as the database's char_length CHECK); no control characters.
 * Uniqueness is case-insensitive and enforced by the database
 * ("PeopleGroup_owner_name_ci_key" on lower(name COLLATE "und-x-icu")),
 * never by a racy read.
 *
 * R1 (63004) F2: everything malformed is refused HERE, before any database
 * access, with a 400 -- including an empty ("") or prototype-named property,
 * a member id that is not a canonical SavedPerson UUID (so no NUL or other
 * byte can ever reach a query), and names with unsupported characters.
 */

export const PEOPLE_GROUP_KINDS = ['FAMILY', 'FRIENDS', 'COLLEAGUES', 'OTHER'] as const;
export type PeopleGroupKind = (typeof PEOPLE_GROUP_KINDS)[number];

export const PEOPLE_GROUP_NAME_MAX = 60;
export const PEOPLE_GROUP_LIMIT_PER_OWNER = 50;
export const PEOPLE_GROUP_MEMBER_LIMIT = 50;
/** SavedPerson and PeopleGroup ids are canonical lowercase UUIDs
 * (randomUUID / Prisma uuid()); anything else can never be a real id. */
const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isCanonicalId(value: unknown): value is string {
  return typeof value === 'string' && CANONICAL_UUID.test(value);
}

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

/** R1 F2: true when the body has ANY property outside `allowed` -- an empty
 * key ("") included (the original find() returned "", which is falsy). The
 * key itself is never echoed back. */
function hasUnknownKey(body: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(body).some((k) => !allowed.includes(k));
}
const UNKNOWN_FIELD = 'The request contains a field that is not supported.';

/** Characters a group name may not contain (R1 F2): control characters
 * (C0, DEL, C1 -- tab / newline / carriage return are whitespace and are
 * collapsed first), lone surrogates, private-use characters, and invisible
 * format characters EXCEPT zero-width non-joiner / joiner (U+200C / U+200D),
 * which Indic and Perso-Arabic scripts and emoji sequences need. Letters,
 * marks, digits, punctuation, symbols and emoji of every script stay
 * allowed. Noncharacters are checked separately (isNoncharacter). */
const UNSUPPORTED_NAME_CHARS = /[\p{Cc}\p{Cs}\p{Co}]|(?![\u200C\u200D])\p{Cf}/u;

/** R1 refinement (63005 prep): the 66 Unicode noncharacters, in EVERY plane
 * -- U+FDD0..U+FDEF, and U+nFFFE / U+nFFFF for planes 0..16 (the last two
 * code points of each plane). A fixed arithmetic definition (Unicode
 * Chapter 23.7), so it never depends on the Node.js Unicode version. */
export function isNoncharacter(codePoint: number): boolean {
  return (codePoint >= 0xfdd0 && codePoint <= 0xfdef) || (codePoint & 0xfffe) === 0xfffe;
}

/** R1 refinement: a character that shows nothing on its own -- combining
 * marks (Mn / Mc / Me), default-ignorable code points (ZWJ, ZWNJ, variation
 * selectors, combining grapheme joiner, Hangul fillers U+115F / U+1160 /
 * U+3164 / U+FFA0, ...), white space, and the Braille blank U+2800. A name
 * made ONLY of these is rejected; inside a name they stay allowed (a
 * combining accent, ZWNJ in Persian, a ZWJ emoji sequence). */
const INVISIBLE_ON_ITS_OWN = /^[\p{M}\p{Default_Ignorable_Code_Point}\p{White_Space}\u2800]$/u;

function hasVisibleCharacter(name: string): boolean {
  for (const ch of name) if (!INVISIBLE_ON_ITS_OWN.test(ch)) return true;
  return false;
}

/**
 * AURA-MG-03-I1: the ONE display-text rule shared by group names and Moment
 * titles / descriptions -- the approved character policy (R1/R2), NFC, and
 * the visible-character requirement. `multiline` keeps line breaks (CR/LF
 * normalized to LF, at most one blank line, spaces collapsed within lines);
 * otherwise all whitespace collapses to one space. Messages are the caller's.
 */
export function normalizeDisplayText(
  raw: unknown,
  opts: { max: number; multiline?: boolean; empty: string; unsupported: string; invisible: string; tooLong: string }
): Result<string> {
  if (typeof raw !== 'string') return fail(opts.empty);
  if (UNSUPPORTED_NAME_CHARS.test(raw.replace(/[\t\n\r]/g, ' '))) return fail(opts.unsupported);
  for (const ch of raw) if (isNoncharacter(ch.codePointAt(0)!)) return fail(opts.unsupported);
  const nfc = raw.normalize('NFC');
  const text = opts.multiline
    ? nfc.replace(/\r\n?/g, '\n').split('\n').map((line) => line.replace(/[^\S\n]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    : nfc.replace(/\s+/g, ' ').trim();
  if (text.length === 0) return fail(opts.empty);
  if (!hasVisibleCharacter(text)) return fail(opts.invisible);
  if (Array.from(text).length > opts.max) return fail(opts.tooLong);
  return { ok: true, value: text };
}

export function normalizePeopleGroupName(raw: unknown): Result<string> {
  return normalizeDisplayText(raw, {
    max: PEOPLE_GROUP_NAME_MAX,
    empty: 'Give the group a name.',
    unsupported: 'The group name contains characters that are not allowed.',
    invisible: 'Give the group a name with at least one visible letter, number or symbol.',
    tooLong: `Keep the group name to ${PEOPLE_GROUP_NAME_MAX} characters or fewer.`,
  });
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
    if (!isCanonicalId(id)) return fail('memberIds must be a list of people.');
    ids.add(id);
  }
  if (ids.size > PEOPLE_GROUP_MEMBER_LIMIT) return fail(`A group can have up to ${PEOPLE_GROUP_MEMBER_LIMIT} people.`);
  return { ok: true, value: Array.from(ids).sort() };
}

export function parsePeopleGroupCreate(body: Record<string, unknown>): Result<PeopleGroupCreateInput> {
  if (hasUnknownKey(body, ['name', 'kind', 'memberIds'])) return fail(UNKNOWN_FIELD);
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
  if (hasUnknownKey(body, ['name', 'kind'])) return fail(UNKNOWN_FIELD);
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
  if (hasUnknownKey(body, ['memberIds'])) return fail(UNKNOWN_FIELD);
  return parsePeopleGroupMemberIds(body.memberIds);
}
