/**
 * AURA-MG-03-I1 (63014) -- pure Moments rules: request validation, the
 * participant preview (deduplication, take-out, history), request bodies,
 * messages, the privacy-safe event, and source / migration guards. No
 * database, no DOM. Run (CI: math-core-tests, after the apps/web install):
 *
 *   npx ts-node test/myMomentsRules.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  MOMENT_ACTIVITY_IDS,
  normalizeMomentDescription,
  normalizeMomentTitle,
  parseMomentCreate,
  parseMomentParticipantsReplace,
  parseMomentPatch,
} from '../apps/web/lib/plannedMomentRequest';
import {
  buildMomentCreateBody,
  buildMomentPatchBody,
  buildParticipantPreview,
  buildParticipantsBody,
  deleteMomentConfirmation,
  momentRequestErrorMessage,
  momentWithLine,
  participantsChanged,
  removeFromPreview,
  selectionFromMoment,
  toggleGroup,
  togglePerson,
  orderedMomentActivities,
  MOMENT_ACTIVITY_SHORTLIST,
  type ParticipantSelection,
} from '../apps/web/lib/myMomentsUi';
import { normalizePeopleGroupName } from '../apps/web/lib/peopleGroupRequest';
import { validateProductEvent } from '../apps/web/lib/productEvents';
import { ACTIVITY_DEFINITIONS_BY_ID } from '../packages/recommendation/src/activityDefinitions';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}
const root = path.join(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// 1. validation (shared Unicode policy)
check('1a. title uses the approved display-text policy (same accept / reject as group names, own messages)',
  ['  Family   dinner ', 'Équipe outing', 'Σύλλογος', '👨‍👩‍👧 night'].every((t) => normalizeMomentTitle(t).ok && (normalizeMomentTitle(t) as any).value === (normalizePeopleGroupName(t) as any).value)
  && ['‍', 'Fam‮ily', 'x\u{1FFFF}', '', '   '].every((t) => !normalizeMomentTitle(t).ok) && /Moment/.test((normalizeMomentTitle('') as any).error));
check('1b. title 80 code points max', normalizeMomentTitle('😀'.repeat(80)).ok && !normalizeMomentTitle('😀'.repeat(81)).ok);
check('1c. description optional (null / blank -> null), line breaks kept (CRLF -> LF, one blank line max), 500 max, same character policy',
  (normalizeMomentDescription(null) as any).value === null && (normalizeMomentDescription('   ') as any).value === null
  && (normalizeMomentDescription('a\r\n\r\n\r\n  b  c') as any).value === 'a\n\nb c' && !normalizeMomentDescription('x'.repeat(501)).ok && !normalizeMomentDescription('a‮b').ok && !normalizeMomentDescription('́').ok);
check('1d. activities: 21 canonical, non-ceremonial, social catalog ids (FAMILY / GROUP / PAIR + chosen everyday ones)',
  MOMENT_ACTIVITY_IDS.length === 21 && MOMENT_ACTIVITY_IDS.every((id) => { const d = ACTIVITY_DEFINITIONS_BY_ID[id]; return d && d.status === 'CANONICAL' && d.experience.planningMode !== 'CEREMONIAL' && d.socialMode !== 'SOLO'; })
  && ['family-dinner', 'movie-night', 'birthday-party', 'road-trip'].every((id) => MOMENT_ACTIVITY_IDS.includes(id)) && !MOMENT_ACTIVITY_IDS.includes('marriage') && !MOMENT_ACTIVITY_IDS.includes('meditation'));
{
  const ord = orderedMomentActivities();
  check('1d2. chip order: group / family first (Family Dinner first), couple-only last (Dating last); the same 21 ids; shortlist of 8', ord.length === 21 && new Set(ord).size === 21 && ord.every((id) => MOMENT_ACTIVITY_IDS.includes(id)) && ord[0] === 'family-dinner' && ord[ord.length - 1] === 'dating' && MOMENT_ACTIVITY_SHORTLIST === 8 && !ord.slice(0, 8).some((id) => /date|dating/.test(id)), ord);
}
const c = (b: Record<string, unknown>) => parseMomentCreate(b);
check('1e. create: closed shape (incl. "" and __proto__), canonical ids, at least one person, ids deduplicated and sorted',
  !c(JSON.parse(`{"": 1, "title": "x", "personIds": ["${uid(1)}"]}`)).ok && !c(JSON.parse(`{"__proto__": 1, "title": "x", "personIds": ["${uid(1)}"]}`)).ok
  && !c({ title: 'x', personIds: ['abc'] }).ok && !c({ title: 'x', personIds: [] }).ok && !c({ title: 'x' }).ok
  && JSON.stringify((c({ title: 'x', personIds: [uid(2), uid(1), uid(2)] }) as any).value.personIds) === JSON.stringify([uid(1), uid(2)]));
check('1f. create: 100 people / 10 groups max; unknown activity refused', c({ title: 'x', personIds: Array.from({ length: 100 }, (_, i) => uid(i)) }).ok && !c({ title: 'x', personIds: Array.from({ length: 101 }, (_, i) => uid(i)) }).ok
  && !c({ title: 'x', personIds: [uid(1)], groupIds: Array.from({ length: 11 }, (_, i) => uid(i)) }).ok && !c({ title: 'x', personIds: [uid(1)], activityId: 'marriage' }).ok);
check('1g. patch: partial, null clears description / activity, participants not editable here, empty refused',
  JSON.stringify((parseMomentPatch({ description: null, activityId: null }) as any).value) === '{"description":null,"activityId":null}' && !parseMomentPatch({ personIds: [] }).ok && !parseMomentPatch({}).ok);
check('1h. participants PUT: personIds required, empty list allowed only with kept history, keepRemovedIds must be ids',
  !parseMomentParticipantsReplace({ groupIds: [] }).ok && !parseMomentParticipantsReplace({ personIds: [] }).ok && parseMomentParticipantsReplace({ personIds: [], keepRemovedIds: [uid(9)] }).ok && !parseMomentParticipantsReplace({ personIds: [uid(1)], keepRemovedIds: ['x'] }).ok);

// 2. preview: deduplication and adjustment
const people = [{ id: 'a', name: 'Amma' }, { id: 'p', name: 'Appa' }, { id: 'r', name: 'Ravi' }, { id: 'y', name: 'Priya' }];
const groups = [{ id: 'F', name: 'Family' }, { id: 'R', name: 'Friends' }];
const members = new Map([['F', [{ id: 'a', name: 'Amma' }, { id: 'p', name: 'Appa' }, { id: 'r', name: 'Ravi' }]], ['R', [{ id: 'r', name: 'Ravi' }, { id: 'y', name: 'Priya' }]]]);
const empty: ParticipantSelection = { groupIds: [], personIds: [], excludedPersonIds: [], keepRemovedIds: [] };
let sel = toggleGroup(toggleGroup(empty, 'F'), 'R');
sel = togglePerson(sel, 'r');
let prev = buildParticipantPreview(sel, people, groups, members);
check('2a. Family + Friends + Ravi chosen -> 4 people, Ravi ONCE (via Family, Friends, chosen)', prev.length === 4 && prev.filter((r) => r.personId === 'r').length === 1 && JSON.stringify(prev.find((r) => r.personId === 'r')!.via) === '["Family","Friends","chosen"]', prev);
sel = removeFromPreview(sel, prev.find((r) => r.personId === 'p')!);
prev = buildParticipantPreview(sel, people, groups, members);
check('2b. taking out Appa (came via a group) excludes him; the group stays selected', prev.length === 3 && !prev.some((r) => r.personId === 'p') && sel.groupIds.includes('F'));
sel = togglePerson(sel, 'p');
check('2c. choosing Appa again brings him back', buildParticipantPreview(sel, people, groups, members).some((r) => r.personId === 'p'));
const onlyChosen = removeFromPreview(togglePerson(empty, 'y'), { key: 'y', personId: 'y', name: 'Priya', via: ['chosen'], removed: false });
check('2d. taking out a person chosen one by one un-chooses them (no exclusion needed)', onlyChosen.personIds.length === 0 && onlyChosen.excludedPersonIds.length === 0);
check('2e. a person no longer in My People is not offered even if still chosen', buildParticipantPreview(togglePerson(empty, 'gone'), people, groups, members).length === 0);
const hist = [{ id: 'h1', personId: null, name: 'Old friend', removed: true }];
const withHist = { ...empty, personIds: ['a'], keepRemovedIds: ['h1'] };
const ph = buildParticipantPreview(withHist, people, groups, members, hist);
check('2f. kept history appears last, marked removed; taking it out drops it from keepRemovedIds', ph.length === 2 && ph[1].removed && ph[1].name === 'Old friend' && removeFromPreview(withHist, ph[1]).keepRemovedIds.length === 0);

// 3. bodies
const cb = buildMomentCreateBody({ title: ' Dinner ', description: '', activityId: 'family-dinner' }, buildParticipantPreview(sel, people, groups, members), sel);
check('3a. create body = preview people (sorted ids) + selected groups; empty description omitted', cb.ok && JSON.stringify(cb.body) === JSON.stringify({ title: 'Dinner', personIds: ['a', 'p', 'r', 'y'], activityId: 'family-dinner', groupIds: ['F', 'R'] }), cb);
check('3b. create refused with an empty preview, before any request', !buildMomentCreateBody({ title: 'x', description: '', activityId: null }, [], empty).ok);
const orig = { title: 'Dinner', description: 'Bring dessert', activityId: 'family-dinner' };
check('3c. patch body: only changes; clearing description sends null; unchanged -> null', JSON.stringify((buildMomentPatchBody(orig, { title: 'Dinner', description: 'Bring dessert', activityId: 'family-dinner' }) as any).body) === 'null'
  && JSON.stringify((buildMomentPatchBody(orig, { title: 'Dinner', description: '', activityId: null }) as any).body) === '{"description":null,"activityId":null}');
const savedMoment = { id: 'm', title: 'D', description: null, activityId: null, participants: [{ id: 'x1', personId: 'a', name: 'Amma', removed: false }, { id: 'x2', personId: null, name: 'Old friend', removed: true }], groups: [{ id: 'g1', groupId: 'F', name: 'Family', removed: false }, { id: 'g2', groupId: null, name: 'Old group', removed: true }] };
const s0 = selectionFromMoment(savedMoment);
check('3d. editing people starts from the frozen list (people chosen, live groups selected, history kept)', JSON.stringify(s0) === JSON.stringify({ groupIds: ['F'], personIds: ['a'], excludedPersonIds: [], keepRemovedIds: ['x2', 'g2'] }));
const pb = buildParticipantsBody(buildParticipantPreview(s0, people, groups, new Map([['F', [{ id: 'a', name: 'Amma' }]]]), savedMoment.participants), s0);
check('3e. saving without changes is detected as no change', pb.ok && !participantsChanged(savedMoment, pb.body), pb);

// 4. messages and copy
check('4a. server messages shown for 400 / 409; calm lines otherwise', momentRequestErrorMessage(400, 'Add at least one person to the Moment.', 'create') === 'Add at least one person to the Moment.' && /no longer exists/.test(momentRequestErrorMessage(404, null, 'participants')) && /offline/.test(momentRequestErrorMessage(null, null, 'create')) && !/500/.test(momentRequestErrorMessage(500, 'boom', 'delete')));
check('4b. delete confirmation says people and groups stay', /stay in My People\. Only the Moment is removed/.test(deleteMomentConfirmation('Dinner')));
check('4c. list line: groups first, else names with +N', momentWithLine({ participantCount: 5, participantNames: ['Amma', 'Appa', 'Priya'], groupNames: ['Family'] }) === 'with Family · 5 people' && momentWithLine({ participantCount: 5, participantNames: ['Amma', 'Appa', 'Priya'], groupNames: [] }) === 'with Amma, Appa, Priya +2');

// 5. event privacy
const ev = (m: Record<string, unknown>) => validateProductEvent('PLANNED_MOMENT_CREATED', m) as any;
check('5a. PLANNED_MOMENT_CREATED accepts counts + catalog activityId', ev({ participantCount: 4, groupCount: 2, activityId: 'family-dinner' }).ok === true);
check('5b. title / description / names / ids never allowed in any event', ['title', 'description', 'participants', 'participantNames', 'personIds', 'groupIds', 'groupNameSnapshot', 'displayNameSnapshot', 'name'].every((k) => ev({ participantCount: 1, groupCount: 0, [k]: 'x' }).ok !== true) && ev({ participantCount: 101, groupCount: 0 }).ok !== true);

// 6. source guards
const routes = ['apps/web/app/api/moments/route.ts', 'apps/web/app/api/moments/[momentId]/route.ts', 'apps/web/app/api/moments/[momentId]/participants/route.ts'];
for (const rel of routes) {
  const src = read(rel);
  const handlers = [...src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\([^)]*\)[^{]*\{\n([^\n]*)/g)];
  check(`6a. ${rel}: every handler's first statement is the My Groups server switch (Moments share it, MG-D8)`, handlers.length > 0 && handlers.every((h) => h[2].trim() === 'if (!isMyGroupsServerEnabled()) return notFoundWhileDisabled();'), handlers.map((h) => h[2]));
  if (rel.includes('[momentId]')) check(`6b. ${rel}: malformed id answered right after the session check`, [...src.matchAll(/if \(!session\)[^\n]*\n([^\n]*)/g)].every((m) => /isCanonicalId\(params\.momentId\)/.test(m[1])));
}
const mm = read('apps/web/components/MyMoments.tsx');
check('6c. MyMoments.tsx sends requests through ONE helper (momentsRequest) -- the single place #392 binds Moment writes', (mm.match(/fetch\(/g) ?? []).length === 1 && /async function momentsRequest/.test(mm) && (mm.match(/run\(async/g) ?? []).length >= 3 && /if \(busy\.current\) return;/.test(mm));
check('6d. Moments UI has no time, plans, sharing or invitations (MG-4+)', !/\/api\/(plans|aura-moments|timing-search)|invite|rsvp/i.test(mm.replace(/\/\*[\s\S]*?\*\//g, '')));
const dbSrc = read('apps/web/lib/db.ts');
const mSec = dbSrc.slice(dbSrc.indexOf('AURA-MG-03-I1 (63014) -- Moments (migration 0060)'));
const replaceBody = mSec.slice(mSec.indexOf('export async function replacePlannedMomentParticipants'), mSec.indexOf('export async function deletePlannedMoment'));
check('6e. lock order PERSON -> GROUP -> MOMENT in participant updates; all Moment writes at explicit READ COMMITTED', replaceBody.indexOf('lockMomentReferences(') > 0 && replaceBody.indexOf('lockMomentReferences(') < replaceBody.indexOf('FOR UPDATE') && !/client\.query\('BEGIN'\)/.test(mSec) && (mSec.match(/inReadCommitted\(/g) ?? []).length === 4);
const lockFn = mSec.slice(mSec.indexOf('async function lockMomentReferences'), mSec.indexOf('async function insertMomentParticipants'));
check('6f. people are locked before groups, both FOR KEY SHARE in id order', lockFn.indexOf('"SavedPerson"') < lockFn.indexOf('"PeopleGroup"') && (lockFn.match(/ORDER BY id FOR KEY SHARE/g) ?? []).length === 2);
const delPerson = dbSrc.slice(dbSrc.indexOf('export async function deleteSavedPerson'), dbSrc.indexOf('// AURA-MP-1 -- PersonOccasion (special days).'));
check('6g. deleteSavedPerson unlinks Moment participations (keeps snapshots) BEFORE deleting the person', delPerson.indexOf('UPDATE "PlannedMomentPerson" SET "savedPersonId" = NULL') > 0 && delPerson.indexOf('UPDATE "PlannedMomentPerson"') < delPerson.indexOf('DELETE FROM "SavedPerson"'));
const delGroup = dbSrc.slice(dbSrc.indexOf('export async function deletePeopleGroup'), dbSrc.indexOf('export async function listAllPeopleGroupsForExport'));
check('6h. deletePeopleGroup unlinks Moment groups (keeps snapshots) BEFORE deleting the group', delGroup.indexOf('UPDATE "PlannedMomentGroup" SET "peopleGroupId" = NULL') > 0 && delGroup.indexOf('UPDATE "PlannedMomentGroup"') < delGroup.indexOf('DELETE FROM "PeopleGroup"'));
const view = read('apps/web/lib/plannedMomentView.ts').replace(/\/\*[\s\S]*?\*\//g, '');
const exportFn = dbSrc.slice(dbSrc.indexOf('export function toPlannedMomentsExportPayload'), dbSrc.indexOf('export function toPlannedMomentsExportPayload') + 600);
check('6i. responses and export are allow-listed (no spread, no ownerUserId)', !/\.\.\.m\b/.test(view) && !/ownerUserId/.test(view) && !/\.\.\./.test(exportFn.split('\n}')[0]));

// 7. migration guards
const migs = fs.readdirSync(path.join(root, 'apps/web/prisma/migrations')).filter((d) => /^\d{4}_/.test(d)).sort();
check('7a. the only new migration is 0060_planned_moments', migs[migs.length - 1] === '0060_planned_moments' && JSON.stringify(migs.filter((d) => d >= '0059')) === '["0059_people_groups","0060_planned_moments"]');
const sql = read('apps/web/prisma/migrations/0060_planned_moments/migration.sql').replace(/--.*$/gm, '');
check('7b. 0060 is additive (3 CREATE TABLE, no ALTER / DROP / UPDATE / DELETE / INSERT of anything)', (sql.match(/CREATE TABLE/g) ?? []).length === 3 && !/\bALTER\s+TABLE\b|\bDROP\b|\bUPDATE\s+"|\bDELETE\s+FROM\b|\bINSERT\s+INTO\b|\bTRUNCATE\b/i.test(sql));
check('7c. person / group links are composite and NO ACTION; moment and owner links CASCADE',
  /FOREIGN KEY \("savedPersonId", "ownerUserId"\) REFERENCES "SavedPerson"\(id, "ownerUserId"\),/.test(sql) && /FOREIGN KEY \("peopleGroupId", "ownerUserId"\) REFERENCES "PeopleGroup"\(id, "ownerUserId"\),/.test(sql)
  && (sql.match(/FOREIGN KEY \("plannedMomentId", "ownerUserId"\) REFERENCES "PlannedMoment"\(id, "ownerUserId"\) ON DELETE CASCADE/g) ?? []).length === 2 && (sql.match(/FOREIGN KEY \("ownerUserId"\) REFERENCES "User"\(id\) ON DELETE CASCADE/g) ?? []).length === 3);
check('7d. partial uniques deduplicate a person / group within a Moment', /UNIQUE INDEX "PlannedMomentPerson_moment_person_key" ON "PlannedMomentPerson" \("plannedMomentId", "savedPersonId"\) WHERE "savedPersonId" IS NOT NULL/.test(sql) && /UNIQUE INDEX "PlannedMomentGroup_moment_group_key"/.test(sql));
for (const rel of ['test/availabilityPreferencesPref01.test.ts', 'test/insightsAlignmentSafeguards.test.ts', 'test/myRhythmPreferencesUi.test.ts']) {
  const src = read(rel);
  const lists = [...src.matchAll(/!\[([^\]]*)\]\.includes\(d\)/g)].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  check(`7e. ${rel} allow-list gains exactly 0060_planned_moments`, lists.length === 1 && lists[0].filter((n) => n >= '0060').join(',') === '0060_planned_moments');
}
const pkg = JSON.parse(read('apps/web/package.json'));
check('7f. no new dependency (same apps/web dependency names as MG-2)', JSON.stringify(Object.keys(pkg.dependencies).sort()) === JSON.stringify(['@capacitor/android', '@capacitor/app', '@capacitor/cli', '@capacitor/core', '@capacitor/geolocation', '@capacitor/haptics', '@capacitor/ios', '@capacitor/local-notifications', '@mediapipe/tasks-vision', '@prisma/client', 'astronomy-engine', 'next', 'pg', 'react', 'react-dom', 'web-push']));

console.log(`\n${count} checks`);
console.log(allPassed ? 'ALL MG-03 MOMENTS RULES CHECKS PASSED' : 'SOME MG-03 MOMENTS RULES CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
