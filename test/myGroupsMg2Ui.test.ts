/**
 * AURA-MG-02-I1 (63009) -- pure My Groups UI rules (lib/myGroupsUi.ts) and
 * source guards on the screens. No database, no DOM. Run (CI:
 * math-core-tests, after the apps/web dependency install):
 *
 *   npx ts-node test/myGroupsMg2Ui.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  GROUP_KIND_OPTIONS,
  buildGroupCreateBody,
  buildGroupPatchBody,
  checkGroupName,
  deleteGroupConfirmation,
  filterPeople,
  groupKindIcon,
  groupKindLabel,
  groupRequestErrorMessage,
  memberCountLabel,
  membershipChanged,
  withoutMember,
} from '../apps/web/lib/myGroupsUi';
import { normalizePeopleGroupName, PEOPLE_GROUP_KINDS } from '../apps/web/lib/peopleGroupRequest';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  if (!condition) allPassed = false;
}
const root = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// 1. kinds and counts
check('1a. the four server kinds, each labelled with an icon, in Family / Friends / Colleagues / Other order', JSON.stringify(GROUP_KIND_OPTIONS.map((k) => k.value)) === '["FAMILY","FRIENDS","COLLEAGUES","OTHER"]' && PEOPLE_GROUP_KINDS.every((k) => groupKindLabel(k) && groupKindIcon(k)));
check('1b. an unknown kind still renders as Other', groupKindLabel('WORK') === 'Other' && groupKindIcon('WORK') === '👥');
check('1c. member counts read naturally', memberCountLabel(0) === 'No one yet' && memberCountLabel(1) === '1 person' && memberCountLabel(4) === '4 people');

// 2. names use the SERVER's rules (same function), so client and API never disagree
const samples = ['  Cricket \t friends ', 'Équipe', 'Σύλλογος', '👨‍👩‍👧 Family', '‍', '́', 'Fam‮ily', '', 'x'.repeat(61), 'Fam\u{1FFFF}ily'];
check('2a. checkGroupName agrees with normalizePeopleGroupName on accepted and rejected names', samples.every((s) => { const a = checkGroupName(s); const b = normalizePeopleGroupName(s); return a.ok === b.ok && (!a.ok || (b.ok && a.name === b.value)); }));
const created = buildGroupCreateBody('  Cricket   friends ', 'FRIENDS');
check('2b. create body: normalized name, kind, no memberIds when none', created.ok && JSON.stringify(created.body) === '{"name":"Cricket friends","kind":"FRIENDS"}', created);
check('2c. create refuses an invisible-only, bidi-override or empty name before any request', !buildGroupCreateBody('‍', 'OTHER').ok && !buildGroupCreateBody('Fam‮ily', 'OTHER').ok && !buildGroupCreateBody('   ', 'OTHER').ok);
check('2d. create with members sorts and de-duplicates; more than 50 refused', (() => { const r = buildGroupCreateBody('G', 'OTHER', [uid(2), uid(1), uid(2)]); return r.ok && JSON.stringify(r.body.memberIds) === JSON.stringify([uid(1), uid(2)]); })() && !buildGroupCreateBody('G', 'OTHER', Array.from({ length: 51 }, (_, i) => uid(i))).ok);
const orig = { name: 'Family', kind: 'FAMILY' as const };
check('2e. patch sends only what changed; an unchanged (or whitespace-only) edit sends nothing', JSON.stringify((buildGroupPatchBody(orig, 'Family ', 'FAMILY') as any).body) === 'null' && JSON.stringify((buildGroupPatchBody(orig, 'Famille', 'FAMILY') as any).body) === '{"name":"Famille"}' && JSON.stringify((buildGroupPatchBody(orig, 'Family', 'FRIENDS') as any).body) === '{"kind":"FRIENDS"}');
check('2f. a case-only rename is a change (the display name is kept as typed)', JSON.stringify((buildGroupPatchBody(orig, 'FAMILY', 'FAMILY') as any).body) === '{"name":"FAMILY"}');

// 3. membership
check('3a. membershipChanged ignores order and duplicates', !membershipChanged([uid(1), uid(2)], [uid(2), uid(1), uid(1)]) && membershipChanged([uid(1)], [uid(1), uid(2)]) && membershipChanged([uid(1)], []));
check('3b. withoutMember removes exactly one person', JSON.stringify(withoutMember([uid(3), uid(1), uid(2)], uid(2))) === JSON.stringify([uid(1), uid(3)]));

// 4. search
const people = [{ id: '1', name: 'Ravi Kumar', relationshipLabel: 'best friend' }, { id: '2', name: 'Priya' }, { id: '3', name: 'Éloïse' }, { id: '4', name: 'Eloise' }, { id: '5', name: 'அம்மா', relationshipLabel: 'Amma' }];
const ids = (q: string) => filterPeople(people, q).map((p) => p.id).join(',');
check('4a. empty query lists everyone in order', ids('') === '1,2,3,4,5' && ids('   ') === '1,2,3,4,5');
check('4b. case-insensitive substring on the name and on "what you call them"', ids('RAVI') === '1' && ids('kum') === '1' && ids('BEST') === '1' && ids('amma') === '5');
check('4c. accents are not ignored (Éloïse and Eloise are different), decomposed input matches the composed name', ids('élo') === '3' && ids('elo') === '4' && ids('Élo') === '3');
check('4d. non-Latin search works', ids('அம்') === '5');
check('4e. no match -> empty list', ids('zzz') === '');

// 5. messages
check('5a. 409 / 400 show the server message (duplicate name, limits, invalid name)', groupRequestErrorMessage(409, 'You already have a group with this name.', 'create') === 'You already have a group with this name.' && groupRequestErrorMessage(409, 'You can have up to 50 groups.', 'create') === 'You can have up to 50 groups.' && groupRequestErrorMessage(400, 'A group can have up to 50 people.', 'members') === 'A group can have up to 50 people.');
check('5b. 404, 401, offline and 500 get calm, specific lines (never a raw status)', /no longer exists/.test(groupRequestErrorMessage(404, null, 'update')) && /no longer available/.test(groupRequestErrorMessage(404, null, 'load')) && /sign in/.test(groupRequestErrorMessage(401, null, 'load')) && /offline/.test(groupRequestErrorMessage(null, null, 'create')) && !/500/.test(groupRequestErrorMessage(500, 'boom', 'members')) && /Nothing was changed/.test(groupRequestErrorMessage(500, null, 'delete')));
check('5c. delete confirmation says the people stay in My People', /The 3 people in it stay in My People\. Only the group is removed/.test(deleteGroupConfirmation('Family', 3)) && /The person in it stays/.test(deleteGroupConfirmation('Duo', 1)) && /no one in it/.test(deleteGroupConfirmation('Empty', 0)));

// 6. source guards
const pv = read('apps/web/components/PeopleView.tsx');
const mg = read('apps/web/components/MyGroups.tsx');
check('6a. PeopleView requests /api/groups only behind the public flag, and only after My People is effective', /if \(effective\) \{[\s\S]{0,300}if \(isMyGroupsPresentationEnabled\(\)(?:\) await loadGroups\(\);| && \(await loadGroups\(\)\))/.test(pv) /* AUTH-SESSION-01-I2 40719: may use loadGroups()'s result to load Moments once */ && (pv.match(/\b(?:apiFetch|viewFetch\.scoped\([^\n]*?\))\('\/api\/groups'\)/g) ?? []).length === 1 /* I2-R9: through the session operation (40725: its view-scoped fetch) */);
check('6b. Groups UI renders only while groupsEffective (tab, list) and the person section needs the server header too', /mode\.kind === 'LIST' && groupsEffective && \(/.test(pv) && /effective && groupsEffective && Array\.isArray\(person\.groups\)/.test(pv) && /isMyGroupsClientEffective\(isMyGroupsPresentationEnabled\(\), res\.headers\?\.get\(MY_GROUPS_CAPABILITY_HEADER\)/.test(pv));
check('6c. MyGroups.tsx talks to the API only through groupsRequest, only on /api/groups*', /* I2-R9: one request point (the caller's bound fetchImpl), no raw fetch */ (mg.match(/\bfetchImpl\(/g) ?? []).length === 1 && !/(?<![\w.$])fetch\(/.test(mg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')) && [...mg.matchAll(/groupsRequest<?[^(]*\(\s*apiFetch,\s*'(GET|POST|PATCH|PUT|DELETE)',\s*`?'?([^`',]+)/g)].length >= 1 && [...mg.matchAll(/groupsRequest<?[^(]*\(\s*apiFetch,\s*'(GET|POST|PATCH|PUT|DELETE)',\s*`?'?([^`',]+)/g)].every((m) => m[2].startsWith('/api/groups')));
check('6d. every write goes through the single-flight guard', (mg.match(/run\(async/g) ?? []).length === 3 && /if \(busy\.current\) return;/.test(mg));
check('6e. no Moments, invitations, plans or timing in MG-2 screens', !/\/api\/(plans|aura-moments|timing-search|moments)|PlannedMoment|invite/i.test(mg.replace(/\/\*[\s\S]*?\*\//g, '')));
const migs = fs.readdirSync(path.join(root, 'apps/web/prisma/migrations')).filter((d) => /^\d{4}_/.test(d)).sort();
check('6f. MG-2 itself added no migration (after it: MG-3\'s 0060_planned_moments and REL-01-I1\'s 0061_mcp_audit_event and ACCOUNT-01-I1\'s 0062_account_deletion and AURA-UX-02-I3 for its 0063)', JSON.stringify(migs.filter((d) => d >= '0059')) === '["0059_people_groups","0060_planned_moments","0061_mcp_audit_event","0062_account_deletion","0063_daily_reflection_mood"]', migs.slice(-3));
// Pinned from main 300acadd (MG-2 base); CI checkouts are shallow, so no git lookup.
const BASE_DEPS = ["@capacitor/android", "@capacitor/app", "@capacitor/cli", "@capacitor/core", "@capacitor/geolocation", "@capacitor/haptics", "@capacitor/ios", "@capacitor/local-notifications", "@mediapipe/tasks-vision", "@prisma/client", "astronomy-engine", "next", "pg", "react", "react-dom", "web-push"];
const BASE_DEV_DEPS = ["@types/node", "@types/pg", "@types/react", "@types/react-dom", "@types/web-push", "dotenv", "prisma", "typescript"];
{
  const pkg = JSON.parse(read('apps/web/package.json'));
  check('6g. no new dependency (apps/web dependencies and devDependencies equal the MG-2 base)', JSON.stringify(Object.keys(pkg.dependencies ?? {}).sort()) === JSON.stringify(BASE_DEPS) && JSON.stringify(Object.keys(pkg.devDependencies ?? {}).sort()) === JSON.stringify(BASE_DEV_DEPS));
}

console.log(`\n${count} checks`);
console.log(allPassed ? 'ALL MG-02 MY GROUPS UI RULES CHECKS PASSED' : 'SOME MG-02 MY GROUPS UI RULES CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
