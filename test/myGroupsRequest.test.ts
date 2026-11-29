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
check('3a. create defaults kind OTHER and members []', JSON.stringify((c({ name: 'Family' }) as any).value) === JSON.stringify({ name: 'Family', kind: 'OTHER', memberIds: [] }));
check('3b. create accepts the four kinds only', ['FAMILY', 'FRIENDS', 'COLLEAGUES', 'OTHER'].every((k) => c({ name: 'x', kind: k }).ok) && !c({ name: 'x', kind: 'family' }).ok && !c({ name: 'x', kind: 'WORK' }).ok && !c({ name: 'x', kind: null }).ok);
check('3c. unknown field rejected (closed shape)', !c({ name: 'x', ownerUserId: 'u' }).ok && !c({ name: 'x', members: [] }).ok);
check('3d. member ids deduplicated and sorted', JSON.stringify((c({ name: 'x', memberIds: ['b', 'a', 'b'] }) as any).value.memberIds) === '["a","b"]');
check('3e. member ids must be non-empty strings of sane length', !c({ name: 'x', memberIds: [1] }).ok && !c({ name: 'x', memberIds: [''] }).ok && !c({ name: 'x', memberIds: ['a'.repeat(65)] }).ok && !c({ name: 'x', memberIds: 'a' }).ok);
const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i).padStart(3, '0')}`);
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
check('6a. the only migration at or after 0059 is 0059_people_groups', JSON.stringify(migs.filter((d) => d >= '0059')) === '["0059_people_groups"]', migs.slice(-4));
check('6b. migration numbers are unique', new Set(migs.map((d) => d.slice(0, 4))).size === migs.length);
const sql = read('apps/web/prisma/migrations/0059_people_groups/migration.sql');
const sqlCode = sql.replace(/--.*$/gm, '');
check('6c. 0059 is additive only: CREATE TABLE / CREATE INDEX, no ALTER / DROP / UPDATE / DELETE of existing tables',
  !/\bALTER\s+TABLE\b|\bDROP\b|\bUPDATE\s+"|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bINSERT\s+INTO\b/i.test(sqlCode) && (sqlCode.match(/CREATE TABLE/g) ?? []).length === 2);
check('6d. composite same-account FKs to PeopleGroup and SavedPerson, both CASCADE',
  /FOREIGN KEY \("groupId", "ownerUserId"\) REFERENCES "PeopleGroup"\(id, "ownerUserId"\) ON DELETE CASCADE/.test(sqlCode)
  && /FOREIGN KEY \("savedPersonId", "ownerUserId"\) REFERENCES "SavedPerson"\(id, "ownerUserId"\) ON DELETE CASCADE/.test(sqlCode));
check('6e. both tables cascade from User (account deletion)', (sqlCode.match(/FOREIGN KEY \("ownerUserId"\) REFERENCES "User"\(id\) ON DELETE CASCADE/g) ?? []).length === 2);
check('6f. case-insensitive unique name index on (ownerUserId, lower(name))', /CREATE UNIQUE INDEX "PeopleGroup_owner_name_ci_key" ON "PeopleGroup" \("ownerUserId", lower\(name\)\)/.test(sqlCode));
const schema = read('apps/web/prisma/schema.prisma');
check('6g. schema.prisma declares both models with the composite relations', /model PeopleGroup \{/.test(schema) && /model PeopleGroupMember \{/.test(schema) && /fields: \[groupId, ownerUserId\], references: \[id, ownerUserId\]/.test(schema) && /fields: \[savedPersonId, ownerUserId\], references: \[id, ownerUserId\]/.test(schema));
// The three existing "no new migration" guards accept exactly one new name.
for (const rel of ['test/availabilityPreferencesPref01.test.ts', 'test/insightsAlignmentSafeguards.test.ts', 'test/myRhythmPreferencesUi.test.ts']) {
  const src = read(rel);
  const lists = [...src.matchAll(/!\[([^\]]*)\]\.includes\(d\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  const ok = lists.length === 1 && lists[0][lists[0].length - 1] === '0059_people_groups' && lists[0].filter((n) => n >= '0057').join(',') === '0058_my_people_relationship_rhythms,0059_people_groups';
  check(`6h. ${rel} allow-list gains exactly 0059_people_groups and nothing else`, ok, lists);
}

console.log(`\n${count} checks`);
console.log(allPassed ? 'ALL MG-01-I1 MY GROUPS RULES CHECKS PASSED' : 'SOME MG-01-I1 MY GROUPS RULES CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
