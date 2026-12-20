/**
 * AURA-MG-01-I1 (63002) -- pure My Groups rules: the two server switches,
 * request validation, the privacy-safe product event, and source / migration
 * guards. No database. Run (CI: math-core-tests):
 *
 *   npx ts-node test/myGroupsRequest.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { isMyGroupsServerEnabled, isMyGroupsClientEffective, isMyGroupsPresentationEnabled, myGroupsCapabilityHeaderValue, MY_GROUPS_CAPABILITY_HEADER } from '../apps/web/lib/myGroupsGate';
import {
  normalizePeopleGroupName,
  parsePeopleGroupCreate,
  parsePeopleGroupMembersReplace,
  parsePeopleGroupPatch,
  PEOPLE_GROUP_LIMIT_PER_OWNER,
  PEOPLE_GROUP_MEMBER_LIMIT,
} from '../apps/web/lib/peopleGroupRequest';
import { validateProductEvent } from '../apps/web/lib/productEvents';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}
const root = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

// ---------------- 1. switches ----------------
check('1a. both server switches "1" -> enabled', isMyGroupsServerEnabled({ AURA_MY_GROUPS_ENABLED: '1', AURA_MY_PEOPLE_ENABLED: '1' }));
check('1b. Groups on, My People off -> DISABLED (Groups requires My People)', !isMyGroupsServerEnabled({ AURA_MY_GROUPS_ENABLED: '1' }));
check('1c. My People on, Groups unset -> disabled (default off)', !isMyGroupsServerEnabled({ AURA_MY_PEOPLE_ENABLED: '1' }));
check('1d. both unset -> disabled', !isMyGroupsServerEnabled({}));
check('1e. only the exact value "1" enables', ['true', 'TRUE', 'yes', ' 1', '1 ', '0', ''].every((v) => !isMyGroupsServerEnabled({ AURA_MY_GROUPS_ENABLED: v, AURA_MY_PEOPLE_ENABLED: '1' })));
check('1f. a My People value other than "1" disables Groups', ['true', '0', ''].every((v) => !isMyGroupsServerEnabled({ AURA_MY_GROUPS_ENABLED: '1', AURA_MY_PEOPLE_ENABLED: v })));
{
  const saved = { g: process.env.AURA_MY_GROUPS_ENABLED, p: process.env.AURA_MY_PEOPLE_ENABLED };
  delete process.env.AURA_MY_GROUPS_ENABLED; delete process.env.AURA_MY_PEOPLE_ENABLED;
  const offByDefault = !isMyGroupsServerEnabled();
  process.env.AURA_MY_GROUPS_ENABLED = '1'; process.env.AURA_MY_PEOPLE_ENABLED = '1';
  const onAtRuntime = isMyGroupsServerEnabled();
  process.env.AURA_MY_PEOPLE_ENABLED = '0';
  const peopleOffAtRuntime = !isMyGroupsServerEnabled();
  if (saved.g === undefined) delete process.env.AURA_MY_GROUPS_ENABLED; else process.env.AURA_MY_GROUPS_ENABLED = saved.g;
  if (saved.p === undefined) delete process.env.AURA_MY_PEOPLE_ENABLED; else process.env.AURA_MY_PEOPLE_ENABLED = saved.p;
  check('1g. the default reads the runtime env on every call: off by default, on, then off again with My People off', offByDefault && onAtRuntime && peopleOffAtRuntime);
}
check('1h. presentation flag is "1" only; client effective needs the server header too',
  isMyGroupsPresentationEnabled('1') && !isMyGroupsPresentationEnabled('true') && !isMyGroupsPresentationEnabled(undefined)
  && isMyGroupsClientEffective(true, 'enabled') && !isMyGroupsClientEffective(true, 'disabled') && !isMyGroupsClientEffective(true, null) && !isMyGroupsClientEffective(false, 'enabled'));
check('1i. capability header', MY_GROUPS_CAPABILITY_HEADER === 'x-aura-my-groups' && myGroupsCapabilityHeaderValue(true) === 'enabled' && myGroupsCapabilityHeaderValue(false) === 'disabled');
check('1j. gate never uses a NEXT_PUBLIC_ variable for the server decision', !/NEXT_PUBLIC_[A-Z_]*[\s\S]{0,40}isMyGroupsServerEnabled|isMyGroupsServerEnabled[\s\S]{0,400}NEXT_PUBLIC/.test(read('apps/web/lib/myGroupsGate.ts').replace(/\/\*[\s\S]*?\*\//g, '')));

// ---------------- 2. names ----------------
const nm = (v: unknown) => normalizePeopleGroupName(v);
check('2a. trims and collapses whitespace', (nm('  Cricket\t\n  friends  ') as any).value === 'Cricket friends');
check('2b. NFC normalization', (nm('Café') as any).value === 'Café');
check('2c. empty / whitespace / non-string rejected', [nm(''), nm('   '), nm(null), nm(5), nm(undefined)].every((r) => !r.ok));
check('2d. 60 characters (code points) accepted, 61 rejected', nm('a'.repeat(60)).ok && !nm('a'.repeat(61)).ok);
check('2e. emoji counted as one character each', nm('😀'.repeat(60)).ok && !nm('😀'.repeat(61)).ok);
check('2f. control characters rejected', !nm('Fam\u0000ily').ok && !nm('Fam\u0007ily').ok && !nm('Fam\u007fily').ok);
check('2g. non-Latin names kept', (nm('குடும்பம்') as any).value === 'குடும்பம்' && (nm('परिवार') as any).value === 'परिवार');

// ---------------- 3. create / patch / replace ----------------
const c = (b: Record<string, unknown>) => parsePeopleGroupCreate(b);
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
check('3a. create defaults kind OTHER and members []', JSON.stringify((c({ name: 'Family' }) as any).value) === JSON.stringify({ name: 'Family', kind: 'OTHER', memberIds: [] }));
check('3b. create accepts the four kinds only', ['FAMILY', 'FRIENDS', 'COLLEAGUES', 'OTHER'].every((k) => c({ name: 'x', kind: k }).ok) && !c({ name: 'x', kind: 'family' }).ok && !c({ name: 'x', kind: 'WORK' }).ok && !c({ name: 'x', kind: null }).ok);
check('3c. unknown field rejected (closed shape)', !c({ name: 'x', ownerUserId: 'u' }).ok && !c({ name: 'x', members: [] }).ok);
check('3d. member ids deduplicated and sorted', JSON.stringify((c({ name: 'x', memberIds: [uid(2), uid(1), uid(2)] }) as any).value.memberIds) === JSON.stringify([uid(1), uid(2)]));
check('3e. member ids must be canonical UUIDs', !c({ name: 'x', memberIds: [1] }).ok && !c({ name: 'x', memberIds: [''] }).ok && !c({ name: 'x', memberIds: ['a'.repeat(65)] }).ok && !c({ name: 'x', memberIds: 'a' }).ok && !c({ name: 'x', memberIds: ['p000'] }).ok);
const ids = (n: number) => Array.from({ length: n }, (_, i) => uid(i));
check('3f. 50 distinct members accepted, 51 rejected; duplicates do not count', c({ name: 'x', memberIds: ids(50) }).ok && !c({ name: 'x', memberIds: ids(51) }).ok && c({ name: 'x', memberIds: [...ids(50), ...ids(50)] }).ok);
check('3g. limits are 50 groups and 50 members', PEOPLE_GROUP_LIMIT_PER_OWNER === 50 && PEOPLE_GROUP_MEMBER_LIMIT === 50);
const p = (b: Record<string, unknown>) => parsePeopleGroupPatch(b);
check('3h. PATCH is partial: name only / kind only', JSON.stringify((p({ name: ' Friends ' }) as any).value) === '{"name":"Friends"}' && JSON.stringify((p({ kind: 'FRIENDS' }) as any).value) === '{"kind":"FRIENDS"}');
check('3i. PATCH with nothing to change / unknown field / memberIds rejected', !p({}).ok && !p({ colour: 'red' }).ok && !p({ memberIds: [] }).ok);
const r = (b: Record<string, unknown>) => parsePeopleGroupMembersReplace(b);
check('3j. PUT members: [] allowed; missing / unknown field rejected', r({ memberIds: [] }).ok && !r({}).ok && !r({ memberIds: [], name: 'x' }).ok);

// ---------------- 4. product event privacy ----------------
const ev = (metadata: Record<string, unknown>) => validateProductEvent('PEOPLE_GROUP_CREATED', metadata);
const evOk = (v: any) => v?.ok === true;
check('4a. PEOPLE_GROUP_CREATED accepts kind + memberCount', evOk(ev({ kind: 'FAMILY', memberCount: 4 })), ev({ kind: 'FAMILY', memberCount: 4 }));
const rejected = (m: Record<string, unknown>) => !evOk(ev(m));
check('4b. names never allowed in the event (name / groupName / memberNames / members / memberIds)',
  rejected({ kind: 'FAMILY', memberCount: 1, name: 'Family' }) && rejected({ kind: 'FAMILY', memberCount: 1, groupName: 'Family' })
  && rejected({ kind: 'FAMILY', memberCount: 1, GroupName: 'Family' }) && rejected({ kind: 'FAMILY', memberCount: 1, memberNames: ['Ravi'] })
  && rejected({ kind: 'FAMILY', memberCount: 1, members: ['Ravi'] }) && rejected({ kind: 'FAMILY', memberCount: 1, memberIds: ['id'] }));
check('4c. kind outside the vocabulary and memberCount above 50 rejected', rejected({ kind: 'WORK', memberCount: 1 }) && rejected({ kind: 'FAMILY', memberCount: 51 }));

// ---------------- 5. source guards ----------------
const routes = ['apps/web/app/api/groups/route.ts', 'apps/web/app/api/groups/[groupId]/route.ts', 'apps/web/app/api/groups/[groupId]/members/route.ts'];
for (const rel of routes) {
  const src = read(rel);
  const handlers = [...src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\([^)]*\)[^{]*\{\n([^\n]*)/g)];
  check(`5a. ${rel}: every handler's FIRST statement is the server switch (no session, no DB read while off)`,
    handlers.length > 0 && handlers.every((h) => h[2].trim() === 'if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();'), handlers.map((h) => h[2]));
  check(`5b. ${rel}: exports only route handlers + dynamic`, [...src.matchAll(/^export (?:async function|const|function) (\w+)/gm)].every((m) => ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'dynamic'].includes(m[1])));
}
const viewSrc = read('apps/web/lib/peopleGroupView.ts').replace(/\/\*[\s\S]*?\*\//g, '');
check('5c. group responses are allow-listed (no row spread, no ownerUserId)', !/\.\.\.g\b/.test(viewSrc) && !/ownerUserId/.test(viewSrc));
const personRoute = read('apps/web/app/api/people/[personId]/route.ts');
check('5d. My People detail adds `groups` only behind isMyGroupsServerEnabled()', /if \(!isMyGroupsServerEnabled\(\)\) return withCapability\(NextResponse\.json\(body\), true\);/.test(personRoute) && (personRoute.match(/listPeopleGroupsForPerson\(/g) ?? []).length === 1);
const dbSrc = read('apps/web/lib/db.ts');
const groupsSection = dbSrc.slice(dbSrc.indexOf('AURA-MG-01-I1 (63002) -- My Groups (migration 0059)'));
check('5e. every My Groups write transaction states READ COMMITTED explicitly', /async function inReadCommitted[\s\S]{0,200}client\.query\(BEGIN_READ_COMMITTED\)/.test(groupsSection) && !/client\.query\('BEGIN'\)/.test(groupsSection));
const replaceBody = groupsSection.slice(groupsSection.indexOf('export async function replacePeopleGroupMembers'), groupsSection.indexOf('export async function deletePeopleGroup'));
check('5f. lock order PERSON -> GROUP in membership replacement', replaceBody.indexOf('lockOwnedPeopleForMembership(') > 0 && replaceBody.indexOf('lockOwnedPeopleForMembership(') < replaceBody.indexOf('lockOwnedGroup('));
const createBody = groupsSection.slice(groupsSection.indexOf('export async function createPeopleGroupWithinLimit'), groupsSection.indexOf('export async function updatePeopleGroup'));
check('5g. create: owner advisory lock -> count -> PERSON lock -> insert', createBody.indexOf('pg_advisory_xact_lock') < createBody.indexOf('count(*)') && createBody.indexOf('count(*)') < createBody.indexOf('lockOwnedPeopleForMembership(') && createBody.indexOf('lockOwnedPeopleForMembership(') < createBody.indexOf('INSERT INTO "PeopleGroup"'));
const delPerson = dbSrc.slice(dbSrc.indexOf('export async function deleteSavedPerson'), dbSrc.indexOf('// AURA-MP-1 -- PersonOccasion (special days).'));
check('5h. deleteSavedPerson takes no group lock (memberships go by CASCADE)', !/PeopleGroup/.test(delPerson.replace(/\/\/.*$/gm, '')));
check('5i. people LIST route is untouched by Groups', !/Group/.test(read('apps/web/app/api/people/route.ts')));

// ---------------- 6. migration guards ----------------
const migDir = path.join(root, 'apps/web/prisma/migrations');
const migs = fs.readdirSync(migDir).filter((d) => /^\d{4}_/.test(d)).sort();
check('6a. the only migrations at or after 0059 are 0059_people_groups, (MG-3) 0060_planned_moments and (REL-01-I1) 0061_mcp_audit_event and (ACCOUNT-01-I1) 0062_account_deletion and AURA-UX-02-I3 for its 0063', JSON.stringify(migs.filter((d) => d >= '0059')) === '["0059_people_groups","0060_planned_moments","0061_mcp_audit_event","0062_account_deletion","0063_daily_reflection_mood"]', migs.slice(-4));
check('6b. migration numbers are unique', new Set(migs.map((d) => d.slice(0, 4))).size === migs.length);
const sql = read('apps/web/prisma/migrations/0059_people_groups/migration.sql');
const sqlCode = sql.replace(/--.*$/gm, '');
check('6c. 0059 is additive only: CREATE TABLE / CREATE INDEX, no ALTER / DROP / UPDATE / DELETE of existing tables',
  !/\bALTER\s+TABLE\b|\bDROP\b|\bUPDATE\s+"|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bINSERT\s+INTO\b/i.test(sqlCode) && (sqlCode.match(/CREATE TABLE/g) ?? []).length === 2);
check('6d. composite same-account FKs to PeopleGroup and SavedPerson, both CASCADE',
  /FOREIGN KEY \("groupId", "ownerUserId"\) REFERENCES "PeopleGroup"\(id, "ownerUserId"\) ON DELETE CASCADE/.test(sqlCode)
  && /FOREIGN KEY \("savedPersonId", "ownerUserId"\) REFERENCES "SavedPerson"\(id, "ownerUserId"\) ON DELETE CASCADE/.test(sqlCode));
check('6e. both tables cascade from User (account deletion)', (sqlCode.match(/FOREIGN KEY \("ownerUserId"\) REFERENCES "User"\(id\) ON DELETE CASCADE/g) ?? []).length === 2);
check('6f. R2 F3: unique index is (ownerUserId, public.people_group_name_key(name) COLLATE "C") -- no lower(), no ICU', /CREATE UNIQUE INDEX "PeopleGroup_owner_name_ci_key"\s+ON "PeopleGroup" \("ownerUserId", \(public\.people_group_name_key\(name\)\) COLLATE "C"\);/.test(sqlCode) && !/lower\(/.test(sqlCode) && !/und-x-icu|icu/i.test(sqlCode));
check('6f2. R1 F3: the database requires NFC names', /CONSTRAINT "PeopleGroup_name_nfc_check" CHECK \(name IS NFC NORMALIZED\)/.test(sqlCode));
check('6f3. R1 F3: no extension, no collation creation, no database/cluster collation change', !/CREATE\s+(EXTENSION|COLLATION)|ALTER\s+(DATABASE|SYSTEM)|\bcitext\b/i.test(sqlCode));
const schema = read('apps/web/prisma/schema.prisma');
check('6g. schema.prisma declares both models with the composite relations', /model PeopleGroup \{/.test(schema) && /model PeopleGroupMember \{/.test(schema) && /fields: \[groupId, ownerUserId\], references: \[id, ownerUserId\]/.test(schema) && /fields: \[savedPersonId, ownerUserId\], references: \[id, ownerUserId\]/.test(schema));
// The three existing "no new migration" guards accept exactly one new name.
for (const rel of ['test/availabilityPreferencesPref01.test.ts', 'test/insightsAlignmentSafeguards.test.ts', 'test/myRhythmPreferencesUi.test.ts']) {
  const src = read(rel);
  const lists = [...src.matchAll(/!\[([^\]]*)\]\.includes\(d\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  // 0057_mcp_consent_finalization (#407) may be added by whichever PR merges
  // second; nothing else at or after 0057 may appear.
  const late = lists.length === 1 ? lists[0].filter((n) => n >= '0057') : [];
  const ok = lists.length === 1 && late.includes('0058_my_people_relationship_rhythms') && late.includes('0059_people_groups')
    && late.every((n) => ['0057_mcp_consent_finalization', '0058_my_people_relationship_rhythms', '0059_people_groups', '0060_planned_moments', '0061_mcp_audit_event', '0062_account_deletion', '0063_daily_reflection_mood'].includes(n));
  check(`6h. ${rel} allow-list gains exactly 0059_people_groups and nothing else (0057 from #407 tolerated)`, ok, lists);
}

// ---------------- 7. R1 (63004) F2: malformed input refused before the database ----------------
const pt = (b: Record<string, unknown>) => parsePeopleGroupPatch(b);
const pu = (b: Record<string, unknown>) => parsePeopleGroupMembersReplace(b);
const emptyKey = JSON.parse('{"": 1, "name": "x", "memberIds": []}');
const protoKey = JSON.parse('{"__proto__": {"x": 1}, "name": "x"}');
const ctorKey = JSON.parse('{"constructor": 1, "name": "x"}');
check('7a. empty property name rejected on POST, PATCH and PUT', !c(emptyKey).ok && !pt(JSON.parse('{"": 1, "kind": "OTHER"}')).ok && !pu(JSON.parse('{"": 1, "memberIds": []}')).ok);
check('7b. prototype-named properties rejected (__proto__, constructor)', !c(protoKey).ok && !c(ctorKey).ok && !pt(JSON.parse('{"__proto__": 1, "kind": "OTHER"}')).ok && !pu(JSON.parse('{"__proto__": 1, "memberIds": []}')).ok);
check('7c. the unknown key is never echoed back', !String((c(emptyKey) as any).error).includes('""') && !String((c(JSON.parse('{"<script>": 1, "name": "x"}')) as any).error).includes('<script>'));
const NUL = JSON.parse('"\\u0000"');
check('7d. escaped NUL in a member id rejected (POST and PUT)', !c({ name: 'x', memberIds: [NUL] }).ok && !pu({ memberIds: [uid(1), `x${NUL}`] }).ok && !pu({ memberIds: [`${uid(1)}${NUL}`] }).ok);
check('7e. non-canonical ids rejected: uppercase, braces, whitespace, wrong length', ['abcdef00-0000-4000-8000-00000000abcd'.toUpperCase(), `{${uid(1)}}`, ` ${uid(1)}`, uid(1).slice(1), `${uid(1)}0`].every((id) => !pu({ memberIds: [id] }).ok));
check('7f. escaped NUL and other control characters in a name rejected', [`Fam${NUL}ily`, 'Fam\u0001ily', 'Fam\u001bily', 'Fam\u0085ily', 'Fam\u009fily'].every((n) => !nm(n).ok));
check('7g. lone surrogates rejected (high, low, reversed pair)', ['Fam\ud800ily', 'Fam\udc00ily', 'Fam\udc00\ud800ily'].every((n) => !nm(n).ok) && nm('Fam\ud83d\ude00ily').ok);
check('7h. bidi overrides / isolates, BOM, word joiner, soft hyphen rejected (invisible format characters)', ['Fam\u202eily', 'Fam\u2066ily', 'Fam\ufeffily', 'Fam\u2060ily', 'Fam\u00adily', 'Fam\u200bily'].every((n) => !nm(n).ok));
check('7i. private-use and noncharacters rejected', ['Fam\ue000ily', 'Fam\ufdd0ily', 'Fam\uffffily', 'Fam\udbff\udffdily'].every((n) => !nm(n).ok));
check('7j. international names, ZWJ emoji and ZWNJ kept as typed',
  ['Équipe', 'குடும்பம்', 'परिवार', '家族', 'عائلة', 'Семья', 'Οικογένεια', 'ครอบครัว', 'می\u200cخواهم', '👨\u200d👩\u200d👧 Family', 'Ñandú', 'Straße'].every((n) => (nm(n) as any).value === n.normalize('NFC')));
check('7k. NBSP, ideographic and other Unicode spaces collapse to one ASCII space', (nm('Cricket\u00a0\u3000\u2009friends') as any).value === 'Cricket friends');
check('7l. decomposed input is stored composed (NFC)', (nm('E\u0301quipe') as any).value === '\u00c9quipe');
const groupRouteSrc = read('apps/web/app/api/groups/[groupId]/route.ts');
const membersRouteSrc = read('apps/web/app/api/groups/[groupId]/members/route.ts');
check('7m. both id routes reject a malformed group id right after the session check, before any database call',
  (groupRouteSrc.match(/if \(!isCanonicalId\(params\.groupId\)\) return notFound\(\);/g) ?? []).length === 3 && /if \(!isCanonicalId\(params\.groupId\)\) return (?:markNotApplied\()?NextResponse\.json\(\{ error: 'Group not found\.' \}, \{ status: 404 \}\)\)?;/.test(membersRouteSrc) /* AUTH-SESSION-01-I2: may carry the not-applied attestation */
  && [groupRouteSrc, membersRouteSrc].every((src) => [...src.matchAll(/if \(!session\)[^\n]*\n[^\n]*\n([^\n]*)\n([^\n]*)/g)].every((m) => /isCanonicalId/.test(m[1]))));
// ---------------- 9. R1 refinements: noncharacters in every plane; no invisible-only names ----------------
{
  const { isNoncharacter } = require('../apps/web/lib/peopleGroupRequest');
  const nonchars: number[] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) if (isNoncharacter(cp)) nonchars.push(cp);
  const expected = [...Array.from({ length: 32 }, (_, i) => 0xfdd0 + i), ...Array.from({ length: 17 }, (_, pl) => [pl * 0x10000 + 0xfffe, pl * 0x10000 + 0xffff]).flat()].sort((a, b) => a - b);
  check('9a. exactly the 66 Unicode noncharacters are classified (U+FDD0-FDEF + U+nFFFE/nFFFF, planes 0-16)', nonchars.length === 66 && JSON.stringify(nonchars) === JSON.stringify(expected), nonchars.length);
  const rejectedAll = expected.every((cp) => !nm(`Fam${String.fromCodePoint(cp)}ily`).ok);
  check('9b. every one of the 66 noncharacters is rejected inside a name (incl. U+1FFFF, U+10FFFE, U+10FFFF)', rejectedAll && !nm('Fam\u{1FFFF}ily').ok && !nm('Fam\u{10FFFE}').ok && !nm('\u{10FFFF}').ok);
  check('9c. neighbours of noncharacters stay allowed (U+FDCF, U+FDF0, U+1FFFD, U+20000)', ['\uFDCF', '\uFDF0', '\u{1FFFD}', '\u{20000}'].every((c) => nm(`Fam${c}ily`).ok));
  const invisibleOnly = ['\u0301', '\u0301\u0308', '\u0bcd', '\u200d', '\u200c', '\u200d\u200c', '\ufe0f', '\u034f', '\u3164', '\u115f\u1160', '\uffa0', '\u2800', ' \u0301 ', '\u20dd', '\u{E0100}'];
  check('9d. names made ONLY of combining marks or invisible characters are rejected (marks, ZWJ/ZWNJ, VS16, CGJ, Hangul fillers, Braille blank, enclosing mark)',
    invisibleOnly.every((v) => { const r: any = nm(v); return !r.ok && /visible|name/.test(r.error); }), invisibleOnly.map((v) => [v.codePointAt(0)!.toString(16), nm(v).ok]));
  const keep = ['Équipe', 'E\u0301quipe', 'குடும்பம்', 'می\u200cخواهم', '👨\u200d👩\u200d👧', 'Love \u2764\ufe0f', '🇮🇳', 'A\u0301', '1', '★', '\u0915\u094d\u0937'];
  check('9e. names with at least one visible character stay allowed (marks, ZWNJ, ZWJ, VS16 inside a name)', keep.every((v) => nm(v).ok), keep.map((v) => nm(v).ok));
  check('9f. the other policy decisions are unchanged: tag-sequence flags and LRM/RLM still rejected; unassigned code points still allowed',
    !nm('\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}').ok && !nm('Fam\u200eily').ok && !nm('Fam\u200fily').ok && nm('Fam\u0378ily').ok);
  check('9g. invisible-only rejection also applies to PATCH', !parsePeopleGroupPatch({ name: '\u200d' }).ok && !parsePeopleGroupPatch({ name: '\u0301' }).ok && parsePeopleGroupPatch({ name: 'A\u0301' }).ok);
}

// ---------------- 10. R2 (63006) F3: pinned Unicode 15.0.0 simple case folding ----------------
{
  const crypto = require('crypto');
  const uniDir = path.join(root, 'apps/web/prisma/unicode');
  const cfBytes = fs.readFileSync(path.join(uniDir, 'CaseFolding-15.0.0.txt'));
  const lic = fs.readFileSync(path.join(uniDir, 'LICENSE-UNICODE.txt'));
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
  check('10a. pinned CaseFolding-15.0.0.txt: exact official bytes (SHA-256) and version header', sha(cfBytes) === 'cdd49e55eae3bbf1f0a3f6580c974a0263cb86a6a08daa10fbf705b4808a56f7' && cfBytes.length === 84690 && cfBytes.toString('utf8').startsWith('# CaseFolding-15.0.0.txt'));
  check('10b. Unicode License V3 kept beside it (SHA-256) and the README records source URLs and both checksums', sha(lic) === 'e7a93b009565cfce55919a381437ac4db883e9da2126fa28b91d12732bc53d96' && /UNICODE LICENSE V3/.test(lic.toString('utf8'))
    && /https:\/\/www\.unicode\.org\/Public\/15\.0\.0\/ucd\/CaseFolding\.txt/.test(read('apps/web/prisma/unicode/README.md')) && /cdd49e55eae3bbf1f0a3f6580c974a0263cb86a6a08daa10fbf705b4808a56f7/.test(read('apps/web/prisma/unicode/README.md')));
  // Independent re-derivation (not the generator): C + S lines only.
  const lines = cfBytes.toString('utf8').split('\n').map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean).map((l) => l.split(';').map((x) => x.trim()));
  const cs = lines.filter(([, st]) => st === 'C' || st === 'S').map(([c, , m]) => [parseInt(c, 16), m.split(/\s+/).map((h) => parseInt(h, 16))] as [number, number[]]);
  const counts = { C: lines.filter((l) => l[1] === 'C').length, S: lines.filter((l) => l[1] === 'S').length, F: lines.filter((l) => l[1] === 'F').length, T: lines.filter((l) => l[1] === 'T').length };
  check('10c. the pinned file has 1454 C+S, 104 F and 2 T entries; every C/S mapping is exactly one code point', cs.length === 1454 && counts.F === 104 && counts.T === 2 && cs.every(([, t]) => t.length === 1), counts);
  cs.sort((a, b) => a[0] - b[0]);
  const from = cs.map(([sc]) => String.fromCodePoint(sc)).join('');
  const to = cs.map(([, [tc]]) => String.fromCodePoint(tc)).join('');
  const m = sql.match(/pg_catalog\.translate\(\$1, '([^']*)', '([^']*)'\), 'NFC'\)/);
  check('10d. the migration translate() strings are EXACTLY the C+S table, in code-point order (no hand patches, no omissions)', !!m && m[1] === from && m[2] === to, m ? [Array.from(m[1]).length, Array.from(m[2]).length] : null);
  const gen = require('../apps/web/scripts/generate-people-group-name-fold.js');
  check('10e. the committed generator produces the same table', JSON.stringify(gen.simpleCaseFoldMappings()) === JSON.stringify(cs.map(([sc, [tc]]) => [sc, tc])) && gen.sqlLiterals().from === from && gen.sqlLiterals().to === to);
  const srcSet = new Set(cs.map(([sc]) => sc));
  const tgt = new Map(cs.map(([sc, [tc]]) => [sc, tc]));
  check('10f. F and T are excluded: U+00DF ß and U+0130 İ have no fold; U+1E9E ẞ folds to ß (S), U+0049 I to i (C, not Turkic ı)', !srcSet.has(0xdf) && !srcSet.has(0x130) && tgt.get(0x1e9e) === 0xdf && tgt.get(0x49) === 0x69 && ![...tgt.values()].includes(0x131));
  check('10g. Σ (U+03A3) and ς (U+03C2) both fold to σ (U+03C3)', tgt.get(0x3a3) === 0x3c3 && tgt.get(0x3c2) === 0x3c3 && !srcSet.has(0x3c3));
  const fn = sqlCode.slice(sqlCode.indexOf('CREATE FUNCTION'), sqlCode.indexOf('COMMENT ON FUNCTION'));
  check('10h. schema-qualified IMMUTABLE STRICT PARALLEL SAFE SQL function; built-ins pg_catalog-qualified (search_path independent)',
    /CREATE FUNCTION public\.people_group_name_key\(name text\) RETURNS text\s+LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE/.test(fn) && /pg_catalog\.normalize\(pg_catalog\.translate\(/.test(fn) && !/\b(?<!pg_catalog\.)(normalize|translate|lower|upper)\(/.test(fn.replace(/pg_catalog\.(normalize|translate)\(/g, '')));
}

// ---------------- 8. R1 (63004) F1: export contract ----------------
const exportFn = dbSrc.slice(dbSrc.indexOf('export function toPeopleGroupsExportPayload'), dbSrc.indexOf('export function toPeopleGroupsExportPayload') + 600);
check('8a. export payload is allow-listed to exactly {name, kind, members: [personName]} (no spread, no ids, no timestamps)',
  /name: group\.name,\s*kind: group\.kind,\s*members: group\.members\.map\(\(m\) => m\.name\),\s*\}\)\);/.test(exportFn) && !/\.\.\./.test(exportFn.split('\n}')[0]));
{
  const { toPeopleGroupsExportPayload } = require('../apps/web/lib/db');
  const out = toPeopleGroupsExportPayload([{ id: uid(9), ownerUserId: 'owner', name: 'Family', kind: 'FAMILY', createdAt: new Date(), updatedAt: new Date(), memberCount: 2, members: [{ id: uid(1), name: 'Amma', relationshipType: 'FAMILY' }, { id: uid(2), name: 'Ravi', relationshipType: 'FRIEND' }] }]);
  check('8b. export payload, run: [{name, kind, members: ["Amma","Ravi"]}] and nothing else', JSON.stringify(out) === JSON.stringify([{ name: 'Family', kind: 'FAMILY', members: ['Amma', 'Ravi'] }]), out);
}

console.log(`\n${count} checks`);
console.log(allPassed ? 'ALL MG-01-I1 MY GROUPS RULES CHECKS PASSED' : 'SOME MG-01-I1 MY GROUPS RULES CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
