/**
 * AURA-MG-01-I1 (63002) -- My Groups against the REAL route handlers and a
 * REAL disposable Postgres (migration 0059 applied). Run (CI:
 * day-constructor-acceptance-db-tests):
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/myGroupsDb.test.ts
 *
 * Covers: migration shape; both server switches (Groups requires My People)
 * and switch-off responses exposing no group data; CRUD; case-insensitive
 * unique names; partial PATCH; atomic, idempotent membership replacement;
 * limits (50 groups, 50 members), including under concurrency; same-account
 * ownership at the API and in SQL; My People detail integration with My
 * People unchanged while Groups is off; person and group deletion; export;
 * account-deletion compatibility against the new schema; the privacy-safe
 * product event; forced interleavings in BOTH orders (membership
 * replacement vs person deletion, group deletion vs membership replacement,
 * group creation vs person deletion) with the MP-3/MP-4 barrier technique.
 */
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'crypto';

import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
const db = require('../apps/web/lib/db');
const groupsRoute = require('../apps/web/app/api/groups/route');
const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
const membersRoute = require('../apps/web/app/api/groups/[groupId]/members/route');
const peopleRoute = require('../apps/web/app/api/people/route');
const personRoute = require('../apps/web/app/api/people/[personId]/route');
const exportRoute = require('../apps/web/app/api/users/export/route');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 700)}` : ''}`);
  if (!condition) allPassed = false;
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = (text: string, values?: unknown[]) => pool.query(text, values);
const GATE_KEY = 630021;

type Res = { status: number; body: any; headers: Headers };
const req = (as: string | null, body?: unknown, url = 'http://localhost/'): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && as ? { value: as } : undefined) },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: new Headers(),
  nextUrl: new URL(url),
});
const call = async (p: Promise<Response>): Promise<Res> => {
  try {
    const r = await p;
    const text = await r.text();
    let body: any = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { status: r.status, body, headers: r.headers };
  } catch (err: any) { return { status: 500, body: { thrown: err?.code ?? String(err) }, headers: new Headers() }; }
};

const groupsOn = () => { process.env.AURA_MY_GROUPS_ENABLED = '1'; process.env.AURA_MY_PEOPLE_ENABLED = '1'; };
const groupsOff = () => { delete process.env.AURA_MY_GROUPS_ENABLED; process.env.AURA_MY_PEOPLE_ENABLED = '1'; };
const peopleOff = () => { process.env.AURA_MY_GROUPS_ENABLED = '1'; delete process.env.AURA_MY_PEOPLE_ENABLED; };
const allOff = () => { delete process.env.AURA_MY_GROUPS_ENABLED; delete process.env.AURA_MY_PEOPLE_ENABLED; };

// ---------------- barrier machinery (MP-3-R1 / MP-4 technique) ----------------
async function installBarriers() {
  await q(`CREATE TABLE IF NOT EXISTS mg1_gate (kind text NOT NULL, id text NOT NULL, PRIMARY KEY (kind, id))`);
  await q(`CREATE TABLE IF NOT EXISTS mg1_isolation (op text NOT NULL, isolation text NOT NULL)`);
  await q(`CREATE OR REPLACE FUNCTION mg1_pause() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target text;
    BEGIN
      IF TG_TABLE_NAME = 'PeopleGroupMember' THEN target := NEW."groupId";
      ELSIF TG_TABLE_NAME = 'SavedPerson' THEN target := OLD.id;
      ELSIF TG_TABLE_NAME = 'PeopleGroup' THEN target := OLD.id;
      END IF;
      INSERT INTO mg1_isolation VALUES (TG_ARGV[0], current_setting('transaction_isolation'));
      IF target IS NOT NULL AND EXISTS (SELECT 1 FROM mg1_gate WHERE kind = TG_ARGV[0] AND id = target) THEN
        PERFORM pg_advisory_xact_lock(${GATE_KEY});
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END $$`);
  await q(`CREATE TRIGGER mg1_pause_member_insert BEFORE INSERT ON "PeopleGroupMember" FOR EACH ROW EXECUTE FUNCTION mg1_pause('member-insert')`);
  await q(`CREATE TRIGGER mg1_pause_person_delete BEFORE DELETE ON "SavedPerson" FOR EACH ROW EXECUTE FUNCTION mg1_pause('person-delete')`);
  await q(`CREATE TRIGGER mg1_pause_group_delete BEFORE DELETE ON "PeopleGroup" FOR EACH ROW EXECUTE FUNCTION mg1_pause('group-delete')`);
}
async function removeBarriers() {
  await q(`DROP TRIGGER IF EXISTS mg1_pause_member_insert ON "PeopleGroupMember"`);
  await q(`DROP TRIGGER IF EXISTS mg1_pause_person_delete ON "SavedPerson"`);
  await q(`DROP TRIGGER IF EXISTS mg1_pause_group_delete ON "PeopleGroup"`);
  await q(`DROP FUNCTION IF EXISTS mg1_pause()`);
  await q(`DROP TABLE IF EXISTS mg1_gate`);
  await q(`DROP TABLE IF EXISTS mg1_isolation`);
}
async function waitForLockWait(kind: 'advisory' | 'row', pattern: RegExp, ms: number): Promise<string | null> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const rows = (await q(`SELECT query, wait_event FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`)).rows;
    const hit = rows.find((r: any) => (kind === 'advisory' ? r.wait_event === 'advisory' : r.wait_event !== 'advisory') && pattern.test(r.query));
    if (hit) return String(hit.query).replace(/\s+/g, ' ').trim();
    await new Promise((r) => setTimeout(r, 20));
  }
  return null;
}
/** `first` runs until its gated trigger pauses it (holding its locks), then
 * `second` starts and must block on a row lock matching `secondPattern`;
 * then the gate opens and both finish. */
async function race(gate: { kind: string; id: string }, first: () => Promise<Res>, second: () => Promise<Res>, secondPattern: RegExp) {
  const holder: PoolClient = await pool.connect();
  await holder.query('SELECT pg_advisory_lock($1)', [GATE_KEY]);
  await q('INSERT INTO mg1_gate (kind, id) VALUES ($1, $2)', [gate.kind, gate.id]);
  let released = false;
  const release = async () => { if (!released) { released = true; await holder.query('SELECT pg_advisory_unlock($1)', [GATE_KEY]); } };
  try {
    const p1 = first();
    const paused = (await waitForLockWait('advisory', /./, 8000)) !== null;
    const p2 = second();
    const secondBlockedOn = paused ? await waitForLockWait('row', secondPattern, 4000) : null;
    await release();
    const [r1, r2] = await Promise.all([p1, p2]);
    return { first: r1, second: r2, paused, secondBlockedOn };
  } finally {
    await release();
    holder.release();
    await q('DELETE FROM mg1_gate WHERE kind = $1 AND id = $2', [gate.kind, gate.id]);
  }
}

const memberIdsOf = async (groupId: string): Promise<string[]> =>
  (await q(`SELECT "savedPersonId" FROM "PeopleGroupMember" WHERE "groupId" = $1 ORDER BY "savedPersonId"`, [groupId])).rows.map((r: any) => r.savedPersonId);
const orphanCount = async () => Number((await q(`
  SELECT count(*)::int AS n FROM "PeopleGroupMember" m
   WHERE NOT EXISTS (SELECT 1 FROM "SavedPerson" p WHERE p.id = m."savedPersonId" AND p."ownerUserId" = m."ownerUserId")
      OR NOT EXISTS (SELECT 1 FROM "PeopleGroup" g WHERE g.id = m."groupId" AND g."ownerUserId" = m."ownerUserId")`)).rows[0].n);
const crossAccountCount = async () => Number((await q(`
  SELECT count(*)::int AS n FROM "PeopleGroupMember" m
    JOIN "SavedPerson" p ON p.id = m."savedPersonId" JOIN "PeopleGroup" g ON g.id = m."groupId"
   WHERE p."ownerUserId" <> g."ownerUserId" OR p."ownerUserId" <> m."ownerUserId"`)).rows[0].n);

function containsKeyOrValue(v: unknown, key: string, value: string): boolean {
  if (v === null || typeof v !== 'object') return v === value;
  if (Array.isArray(v)) return v.some((x) => containsKeyOrValue(x, key, value));
  return Object.entries(v as Record<string, unknown>).some(([k, x]) => k === key || containsKeyOrValue(x, key, value));
}

async function main() {
  const tag = `mg1-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@mg1.aura.local`, cityName: 'Test', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);

  groupsOn();
  const addPerson = async (as: string, name: string) => {
    const r = await call(peopleRoute.POST(req(as, { name, relationshipType: 'FRIEND' })));
    if (r.status !== 201) throw new Error(`person create failed ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.id as string;
  };
  const ravi = await addPerson(token, 'Ravi');
  const amma = await addPerson(token, 'Amma');
  const priya = await addPerson(token, 'Priya');
  const otherPerson = await addPerson(otherToken, 'Other Ravi');

  // ================= 0. migration shape =================
  {
    const fks = (await q(`
      SELECT tc.table_name, tc.constraint_name, rc.delete_rule, ccu.table_name AS ref
        FROM information_schema.table_constraints tc
        JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
        JOIN (SELECT DISTINCT constraint_name, table_name FROM information_schema.constraint_column_usage) ccu ON ccu.constraint_name = tc.constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name IN ('PeopleGroup', 'PeopleGroupMember')
       ORDER BY tc.constraint_name`)).rows;
    const byName = Object.fromEntries(fks.map((r: any) => [r.constraint_name, r]));
    check('0a. four foreign keys, all ON DELETE CASCADE',
      fks.length === 4 && fks.every((r: any) => r.delete_rule === 'CASCADE'), fks);
    check('0b. PeopleGroup and PeopleGroupMember both reference "User" directly (account deletion)',
      byName.PeopleGroup_ownerUserId_fkey?.ref === 'User' && byName.PeopleGroupMember_ownerUserId_fkey?.ref === 'User');
    const compositeCols = (await q(`
      SELECT c.conname, array_agg(a.attname::text ORDER BY k.ord) AS cols
        FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       WHERE c.conname IN ('PeopleGroupMember_group_owner_fkey', 'PeopleGroupMember_person_owner_fkey') GROUP BY c.conname ORDER BY c.conname`)).rows;
    check('0c. membership FKs are composite (x, ownerUserId) -> (id, ownerUserId)',
      JSON.stringify(compositeCols.map((r: any) => r.cols)) === JSON.stringify([['groupId', 'ownerUserId'], ['savedPersonId', 'ownerUserId']]), compositeCols);
    const idx = (await q(`SELECT indexdef FROM pg_indexes WHERE indexname = 'PeopleGroup_owner_name_ci_key'`)).rows[0]?.indexdef ?? '';
    check('0d. case-insensitive unique name index exists, on people_group_name_key(name) COLLATE "C"', /UNIQUE INDEX/.test(idx) && /people_group_name_key\(name\) COLLATE "C"/.test(idx) && !/icu/i.test(idx), idx);
    const applied = (await q(`SELECT migration_name FROM "_prisma_migrations" WHERE migration_name = '0059_people_groups' AND finished_at IS NOT NULL`)).rows.length;
    check('0e. 0059_people_groups recorded as applied', applied === 1);
  }

  // ================= 1. switches: off exposes nothing =================
  let familyId = '';
  {
    const created = await call(groupsRoute.POST(req(token, { name: 'Family', kind: 'FAMILY', memberIds: [amma, ravi] })));
    familyId = created.body?.id;
    check('1a. switched on: POST creates (201) with header enabled', created.status === 201 && created.headers.get('x-aura-my-groups') === 'enabled', created);
    for (const [label, set] of [['Groups off', groupsOff], ['My People off (Groups requires it)', peopleOff], ['both off', allOff]] as const) {
      set();
      const rs = [
        await call(groupsRoute.GET(req(token))),
        await call(groupsRoute.POST(req(token, { name: 'Leak test' }))),
        await call(groupRoute.GET(req(token), { params: { groupId: familyId } })),
        await call(groupRoute.PATCH(req(token, { name: 'Renamed' }), { params: { groupId: familyId } })),
        await call(groupRoute.DELETE(req(token), { params: { groupId: familyId } })),
        await call(membersRoute.PUT(req(token, { memberIds: [] }), { params: { groupId: familyId } })),
        await call(groupsRoute.GET(req(null))),
      ];
      const leak = rs.some((r) => containsKeyOrValue(r.body, 'members', 'Family') || JSON.stringify(r.body).includes('Family') || JSON.stringify(r.body).includes(familyId));
      check(`1b. ${label}: every groups route (incl. unauthenticated) -> 404 {error:'Not found.'}, header disabled, no group data`,
        rs.every((r) => r.status === 404 && r.body?.error === 'Not found.' && Object.keys(r.body).length === 1 && r.headers.get('x-aura-my-groups') === 'disabled') && !leak, rs.map((r) => [r.status, r.body]));
    }
    groupsOn();
    const after = await call(groupRoute.GET(req(token), { params: { groupId: familyId } }));
    check('1c. switched back on: the group, its name and members are unchanged (off wrote nothing)',
      after.status === 200 && after.body.name === 'Family' && after.body.memberCount === 2 && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE "ownerUserId" = $1 AND name = 'Leak test'`, [user.id])).rows[0].n === 0, after.body);
    check('1d. unauthenticated while on -> 401', (await call(groupsRoute.GET(req(null)))).status === 401);
  }

  // ================= 2. CRUD =================
  {
    const fam = await call(groupRoute.GET(req(token), { params: { groupId: familyId } }));
    check('2a. detail: allow-listed fields, members sorted by name, no ownerUserId',
      JSON.stringify(Object.keys(fam.body).sort()) === JSON.stringify(['createdAt', 'id', 'kind', 'memberCount', 'members', 'name', 'updatedAt'])
      && JSON.stringify(fam.body.members.map((m: any) => m.name)) === '["Amma","Ravi"]'
      && JSON.stringify(Object.keys(fam.body.members[0]).sort()) === '["id","name","relationshipType"]' && !containsKeyOrValue(fam.body, 'ownerUserId', user.id), fam.body);
    const friends = await call(groupsRoute.POST(req(token, { name: '  Cricket   friends ', kind: 'FRIENDS' })));
    check('2b. name stored trimmed + collapsed; no members by default', friends.status === 201 && friends.body.name === 'Cricket friends' && friends.body.memberCount === 0, friends.body);
    const dupe = await call(groupsRoute.POST(req(token, { name: 'FAMILY' })));
    const dupe2 = await call(groupsRoute.POST(req(token, { name: ' family ' })));
    check('2c. duplicate name, any case / spacing -> 409', dupe.status === 409 && dupe2.status === 409, [dupe, dupe2]);
    const otherSame = await call(groupsRoute.POST(req(otherToken, { name: 'Family', memberIds: [otherPerson] })));
    check('2d. another owner may use the same name', otherSame.status === 201, otherSame);
    const list = await call(groupsRoute.GET(req(token)));
    check('2e. list: only this owner\'s groups, name order, counts, no members array',
      list.status === 200 && JSON.stringify(list.body.map((g: any) => [g.name, g.memberCount])) === '[["Cricket friends",0],["Family",2]]'
      && list.body.every((g: any) => !('members' in g) && !('ownerUserId' in g)), list.body);

    const before = (await q(`SELECT * FROM "PeopleGroup" WHERE id = $1`, [friends.body.id])).rows[0];
    const kindOnly = await call(groupRoute.PATCH(req(token, { kind: 'OTHER' }), { params: { groupId: friends.body.id } }));
    check('2f. PATCH kind only keeps the name', kindOnly.status === 200 && kindOnly.body.name === 'Cricket friends' && kindOnly.body.kind === 'OTHER', kindOnly.body);
    const nameOnly = await call(groupRoute.PATCH(req(token, { name: 'Friends' }), { params: { groupId: friends.body.id } }));
    check('2g. PATCH name only keeps the kind', nameOnly.status === 200 && nameOnly.body.name === 'Friends' && nameOnly.body.kind === 'OTHER', nameOnly.body);
    const mid = (await q(`SELECT "updatedAt" FROM "PeopleGroup" WHERE id = $1`, [friends.body.id])).rows[0].updatedAt;
    const noop = await call(groupRoute.PATCH(req(token, { name: 'Friends', kind: 'OTHER' }), { params: { groupId: friends.body.id } }));
    const afterNoop = (await q(`SELECT "updatedAt" FROM "PeopleGroup" WHERE id = $1`, [friends.body.id])).rows[0].updatedAt;
    check('2h. an unchanged PATCH writes nothing (updatedAt unchanged); a real change moves it',
      noop.status === 200 && +afterNoop === +mid && +mid > +before.updatedAt, [before.updatedAt, mid, afterNoop]);
    const caseOnly = await call(groupRoute.PATCH(req(token, { name: 'friends' }), { params: { groupId: friends.body.id } }));
    check('2i. renaming a group to a different case of its OWN name is allowed', caseOnly.status === 200 && caseOnly.body.name === 'friends', caseOnly);
    const renameClash = await call(groupRoute.PATCH(req(token, { name: 'family' }), { params: { groupId: friends.body.id } }));
    check('2j. PATCH to another group\'s name (any case) -> 409, nothing changed', renameClash.status === 409
      && (await q(`SELECT name FROM "PeopleGroup" WHERE id = $1`, [friends.body.id])).rows[0].name === 'friends', renameClash);
    const badPatch = [
      await call(groupRoute.PATCH(req(token, {}), { params: { groupId: friends.body.id } })),
      await call(groupRoute.PATCH(req(token, { name: '' }), { params: { groupId: friends.body.id } })),
      await call(groupRoute.PATCH(req(token, { kind: 'WORK' }), { params: { groupId: friends.body.id } })),
      await call(groupRoute.PATCH(req(token, { ownerUserId: other.id }), { params: { groupId: friends.body.id } })),
      await call(groupRoute.PATCH(req(token), { params: { groupId: friends.body.id } })),
    ];
    check('2k. invalid PATCH bodies -> 400', badPatch.every((r) => r.status === 400), badPatch.map((r) => r.status));
    const badCreate = [
      await call(groupsRoute.POST(req(token, { name: 'x'.repeat(61) }))),
      await call(groupsRoute.POST(req(token, { name: 'x', kind: 'family' }))),
      await call(groupsRoute.POST(req(token, { name: 'x', extra: 1 }))),
      await call(groupsRoute.POST(req(token, { name: 'x', memberIds: 'not-a-list' }))),
      await call(groupsRoute.POST(req(token))),
    ];
    check('2l. invalid POST bodies -> 400 and nothing created', badCreate.every((r) => r.status === 400)
      && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE "ownerUserId" = $1`, [user.id])).rows[0].n === 2, badCreate.map((r) => r.status));

    const delOk = await call(groupRoute.DELETE(req(token), { params: { groupId: friends.body.id } }));
    const goneGet = await call(groupRoute.GET(req(token), { params: { groupId: friends.body.id } }));
    const goneDel = await call(groupRoute.DELETE(req(token), { params: { groupId: friends.body.id } }));
    check('2m. DELETE -> 200, then GET/DELETE -> 404', delOk.status === 200 && goneGet.status === 404 && goneDel.status === 404, [delOk, goneGet, goneDel]);
  }

  // ================= 3. ownership (API + SQL) =================
  {
    const otherGroupId = (await q(`SELECT id FROM "PeopleGroup" WHERE "ownerUserId" = $1`, [other.id])).rows[0].id;
    const tries = [
      await call(groupRoute.GET(req(token), { params: { groupId: otherGroupId } })),
      await call(groupRoute.PATCH(req(token, { name: 'Mine now' }), { params: { groupId: otherGroupId } })),
      await call(groupRoute.DELETE(req(token), { params: { groupId: otherGroupId } })),
      await call(membersRoute.PUT(req(token, { memberIds: [ravi] }), { params: { groupId: otherGroupId } })),
      await call(groupRoute.GET(req(token), { params: { groupId: randomUUID() } })),
    ];
    check('3a. another owner\'s group: GET / PATCH / DELETE / PUT members -> 404, same as an unknown id',
      tries.every((r) => r.status === 404 && r.body?.error === 'Group not found.') && JSON.stringify(tries[0].body) === JSON.stringify(tries[4].body), tries.map((r) => [r.status, r.body]));
    const otherAfter = (await q(`SELECT name FROM "PeopleGroup" WHERE id = $1`, [otherGroupId])).rows[0];
    check('3b. the other owner\'s group is untouched', otherAfter?.name === 'Family' && JSON.stringify(await memberIdsOf(otherGroupId)) === JSON.stringify([otherPerson]));
    const foreign = await call(membersRoute.PUT(req(token, { memberIds: [ravi, otherPerson] }), { params: { groupId: familyId } }));
    const unknown = await call(membersRoute.PUT(req(token, { memberIds: [ravi, randomUUID()] }), { params: { groupId: familyId } }));
    check('3c. another owner\'s person / an unknown person in memberIds -> 400, identical message, nothing changed',
      foreign.status === 400 && unknown.status === 400 && foreign.body.error === unknown.body.error
      && JSON.stringify(await memberIdsOf(familyId)) === JSON.stringify([amma, ravi].sort()), [foreign, unknown]);
    const createForeign = await call(groupsRoute.POST(req(token, { name: 'Sneaky', memberIds: [otherPerson] })));
    check('3d. create with another owner\'s person -> 400, no group created', createForeign.status === 400
      && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE name = 'Sneaky'`)).rows[0].n === 0, createForeign);
    let sqlCross: string | null = null;
    try { await q(`INSERT INTO "PeopleGroupMember" ("ownerUserId", "groupId", "savedPersonId") VALUES ($1, $2, $3)`, [user.id, familyId, otherPerson]); } catch (e: any) { sqlCross = `${e.code}:${e.constraint}`; }
    let sqlCross2: string | null = null;
    try { await q(`INSERT INTO "PeopleGroupMember" ("ownerUserId", "groupId", "savedPersonId") VALUES ($1, $2, $3)`, [other.id, familyId, otherPerson]); } catch (e: any) { sqlCross2 = `${e.code}:${e.constraint}`; }
    check('3e. SQL refuses a cross-account membership whichever ownerUserId the writer claims (composite FKs)',
      sqlCross === '23503:PeopleGroupMember_person_owner_fkey' && sqlCross2 === '23503:PeopleGroupMember_group_owner_fkey', [sqlCross, sqlCross2]);
    const sqlErr = async (text: string, values: unknown[]) => { try { await q(text, values); return null; } catch (e: any) { return `${e.code}:${e.constraint}`; } };
    check('3f. SQL refuses an untrimmed / empty / 61-char name, an unknown kind and a case-duplicate name', [
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, ' x')`, [user.id]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, '')`, [user.id]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, repeat('x', 61))`, [user.id]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name, kind) VALUES (gen_random_uuid()::text, $1, 'k', 'WORK')`, [user.id]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'fAmIlY')`, [user.id]),
    ].join(',') === '23514:PeopleGroup_name_check,23514:PeopleGroup_name_check,23514:PeopleGroup_name_check,23514:PeopleGroup_kind_check,23505:PeopleGroup_owner_name_ci_key');
  }

  // ================= 4. membership replacement =================
  {
    const set1 = await call(membersRoute.PUT(req(token, { memberIds: [priya, ravi, priya] }), { params: { groupId: familyId } }));
    check('4a. PUT replaces the whole set (Amma removed, Priya added, duplicates collapse)',
      set1.status === 200 && JSON.stringify(set1.body.members.map((m: any) => m.name)) === '["Priya","Ravi"]' && JSON.stringify(await memberIdsOf(familyId)) === JSON.stringify([priya, ravi].sort()), set1.body);
    const stamp = (await q(`SELECT "updatedAt" FROM "PeopleGroup" WHERE id = $1`, [familyId])).rows[0].updatedAt;
    const again = await call(membersRoute.PUT(req(token, { memberIds: [ravi, priya] }), { params: { groupId: familyId } }));
    const stamp2 = (await q(`SELECT "updatedAt" FROM "PeopleGroup" WHERE id = $1`, [familyId])).rows[0].updatedAt;
    const rows2 = (await q(`SELECT "savedPersonId", "createdAt" FROM "PeopleGroupMember" WHERE "groupId" = $1 ORDER BY 1`, [familyId])).rows;
    check('4b. idempotent: the same set again changes nothing (rows and updatedAt kept)', again.status === 200 && +stamp === +stamp2 && rows2.length === 2, rows2);
    const work = await call(groupsRoute.POST(req(token, { name: 'Colleagues', kind: 'COLLEAGUES', memberIds: [ravi] })));
    const detail = await call(personRoute.GET(req(token), { params: { personId: ravi } }));
    check('4c. one person in several groups; My People detail lists them (name order) when Groups is on',
      work.status === 201 && detail.status === 200 && JSON.stringify(detail.body.groups?.map((g: any) => g.name)) === '["Colleagues","Family"]'
      && detail.headers.get('x-aura-my-groups') === 'enabled' && detail.body.groups.every((g: any) => JSON.stringify(Object.keys(g).sort()) === '["id","kind","name"]'), detail.body.groups);
    const empty = await call(membersRoute.PUT(req(token, { memberIds: [] }), { params: { groupId: work.body.id } }));
    check('4d. PUT [] empties a group; the people remain', empty.status === 200 && empty.body.memberCount === 0
      && (await q(`SELECT count(*)::int n FROM "SavedPerson" WHERE id = $1`, [ravi])).rows[0].n === 1);
    const ids51 = Array.from({ length: 51 }, () => randomUUID());
    const tooMany = await call(membersRoute.PUT(req(token, { memberIds: ids51 }), { params: { groupId: familyId } }));
    let dbTooMany = '';
    try { await db.replacePeopleGroupMembers(user.id, familyId, ids51); } catch (e: any) { dbTooMany = e?.constructor?.name; }
    check('4e. 51 members -> 400 at the API and refused by the database layer itself', tooMany.status === 400 && dbTooMany === 'PeopleGroupMemberLimitError', [tooMany.status, dbTooMany]);
  }

  // ================= 5. limits under concurrency =================
  {
    const lim = await mkUser('limits');
    const limToken = await createTestSessionToken(lim.id, lim.email);
    const peopleIds: string[] = [];
    for (let i = 0; i < 50; i++) peopleIds.push(await addPerson(limToken, `L${String(i).padStart(2, '0')}`));
    for (let i = 0; i < 47; i++) {
      const r = await call(groupsRoute.POST(req(limToken, { name: `G${i}` })));
      if (r.status !== 201) throw new Error('setup group failed');
    }
    const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => call(groupsRoute.POST(req(limToken, { name: `Burst ${i}` })))));
    const created = burst.filter((r) => r.status === 201).length;
    const refused = burst.filter((r) => r.status === 409 && /up to 50 groups/.test(r.body?.error ?? '')).length;
    const total = (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE "ownerUserId" = $1`, [lim.id])).rows[0].n;
    check('5a. 8 concurrent creates at 47 groups: exactly 3 succeed, 5 get 409, total is exactly 50', created === 3 && refused === 5 && total === 50, { created, refused, total });
    const sameName = await Promise.all(Array.from({ length: 4 }, () => call(groupsRoute.POST(req(token, { name: 'Neighbours' })))));
    check('5b. 4 concurrent creates of the same name: exactly one 201, three 409',
      sameName.filter((r) => r.status === 201).length === 1 && sameName.filter((r) => r.status === 409).length === 3, sameName.map((r) => r.status));
    const g = (await q(`SELECT id FROM "PeopleGroup" WHERE "ownerUserId" = $1 AND name = 'G0'`, [lim.id])).rows[0].id;
    const a = peopleIds.slice(0, 50);
    const b = peopleIds.slice(0, 25);
    const both = await Promise.all([
      call(membersRoute.PUT(req(limToken, { memberIds: a }), { params: { groupId: g } })),
      call(membersRoute.PUT(req(limToken, { memberIds: b }), { params: { groupId: g } })),
      call(membersRoute.PUT(req(limToken, { memberIds: a }), { params: { groupId: g } })),
    ]);
    const final = await memberIdsOf(g);
    check('5c. concurrent whole-set replacements serialize: the final set is exactly one requested set, never a mix, never > 50',
      both.every((r) => r.status === 200) && (JSON.stringify(final) === JSON.stringify([...a].sort()) || JSON.stringify(final) === JSON.stringify([...b].sort())) && final.length <= 50, final.length);
  }

  // ================= 6. person deletion; My People unchanged while Groups is off =================
  {
    groupsOff();
    const offDetail = await call(personRoute.GET(req(token), { params: { personId: ravi } }));
    groupsOn();
    const onDetail = await call(personRoute.GET(req(token), { params: { personId: ravi } }));
    const { groups: _g, ...onWithoutGroups } = onDetail.body;
    check('6a. Groups off: My People detail has no `groups` key and no x-aura-my-groups header; otherwise identical to the on response',
      offDetail.status === 200 && !('groups' in offDetail.body) && offDetail.headers.get('x-aura-my-groups') === null
      && offDetail.headers.get('x-aura-my-people') === 'enabled' && JSON.stringify(offDetail.body) === JSON.stringify(onWithoutGroups), [Object.keys(offDetail.body), offDetail.headers.get('x-aura-my-groups')]);
    groupsOff();
    const offList = await call(peopleRoute.GET(req(token)));
    groupsOn();
    const onList = await call(peopleRoute.GET(req(token)));
    check('6b. the people LIST is byte-identical with Groups on and off', JSON.stringify(offList.body) === JSON.stringify(onList.body) && offList.headers.get('x-aura-my-groups') === null && onList.headers.get('x-aura-my-groups') === null);
    const temp = await addPerson(token, 'Temp');
    await call(membersRoute.PUT(req(token, { memberIds: [priya, ravi, temp] }), { params: { groupId: familyId } }));
    const del = await call(personRoute.DELETE(req(token), { params: { personId: temp } }));
    check('6c. deleting a person removes only their memberships; the group and other members stay',
      del.status === 200 && JSON.stringify(await memberIdsOf(familyId)) === JSON.stringify([priya, ravi].sort()) && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE id = $1`, [familyId])).rows[0].n === 1);
    groupsOff();
    const temp2 = await addPerson(token, 'Temp2');
    await q(`INSERT INTO "PeopleGroupMember" ("ownerUserId", "groupId", "savedPersonId") VALUES ($1, $2, $3)`, [user.id, familyId, temp2]);
    const delOff = await call(personRoute.DELETE(req(token), { params: { personId: temp2 } }));
    groupsOn();
    check('6d. person deletion still removes memberships while Groups is switched off', delOff.status === 200 && !(await memberIdsOf(familyId)).includes(temp2));
    const gid = (await call(groupsRoute.POST(req(token, { name: 'Short-lived', memberIds: [priya] })))).body.id;
    await call(groupRoute.DELETE(req(token), { params: { groupId: gid } }));
    check('6e. deleting a group removes its memberships, never the people', (await memberIdsOf(gid)).length === 0
      && (await q(`SELECT count(*)::int n FROM "SavedPerson" WHERE id = $1`, [priya])).rows[0].n === 1);
  }

  // ================= 7. export =================
  {
    for (const [label, set] of [['on', groupsOn], ['off', allOff]] as const) {
      set();
      const r = await exportRoute.GET(req(token));
      const payload = JSON.parse(await r.text());
      const fam = payload.groups?.find((g: any) => g.name === 'Family');
      check(`7a. export (${label}): R1 F1 contract exactly {name, kind, members: [personName]} -- no ids, timestamps or member objects`,
        r.status === 200 && Array.isArray(payload.groups) && fam && JSON.stringify(fam) === JSON.stringify({ name: 'Family', kind: 'FAMILY', members: ['Priya', 'Ravi'] })
        && payload.groups.every((g: any) => JSON.stringify(Object.keys(g)) === '["name","kind","members"]' && g.members.every((m: unknown) => typeof m === 'string'))
        && !containsKeyOrValue(payload.groups, 'ownerUserId', user.id) && !JSON.stringify(payload.groups).includes(familyId) && !JSON.stringify(payload.groups).includes(ravi), payload.groups);
      check(`7c. export (${label}): the My People section keeps its MP-1 shape (ids, occasions, no ownerUserId)`,
        Array.isArray(payload.people) && payload.people.some((p: any) => p.id === ravi && p.name === 'Ravi' && Array.isArray(p.occasions)) && !containsKeyOrValue(payload.people, 'ownerUserId', user.id));
      check(`7b. export (${label}) holds only this owner\'s groups`, !JSON.stringify(payload.groups).includes('Other Ravi') && !JSON.stringify(payload).includes(other.id));
    }
    groupsOn();
  }

  // ================= 8. product event =================
  {
    const ev = (await q(`SELECT metadata FROM "ProductEvent" WHERE "userId" = $1 AND "eventName" = 'PEOPLE_GROUP_CREATED' ORDER BY "createdAt"`, [user.id])).rows;
    const famEv = ev[0]?.metadata;
    check('8a. PEOPLE_GROUP_CREATED recorded with exactly {kind, memberCount}', ev.length >= 3 && JSON.stringify(famEv) === JSON.stringify({ kind: 'FAMILY', memberCount: 2 }), ev);
    const all = JSON.stringify(ev);
    check('8b. no group or person name in any group event', !/Family|Ravi|Amma|Priya|Colleagues|Neighbours|Short-lived/.test(all), all);
  }

  // ================= 9. forced interleavings, both orders =================
  await installBarriers();
  try {
    // 9a. membership replacement FIRST (paused holding Ravi KEY SHARE + group lock), person delete SECOND
    {
      const p = await addPerson(token, 'Race A');
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group A' })))).body.id;
      const out = await race({ kind: 'member-insert', id: g },
        () => call(membersRoute.PUT(req(token, { memberIds: [p, ravi] }), { params: { groupId: g } })),
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        /"SavedPerson" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      check('9a. replace-then-delete: delete waits on the person lock; replace commits; the cascade then removes the membership (no orphan)',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 200
        && JSON.stringify(await memberIdsOf(g)) === JSON.stringify([ravi]) && await orphanCount() === 0, { ...out, members: await memberIdsOf(g) });
    }
    // 9b. person delete FIRST (paused holding the person FOR UPDATE), membership replacement SECOND
    {
      const p = await addPerson(token, 'Race B');
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group B', memberIds: [ravi] })))).body.id;
      const out = await race({ kind: 'person-delete', id: p },
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        () => call(membersRoute.PUT(req(token, { memberIds: [p, priya] }), { params: { groupId: g } })),
        /FROM "SavedPerson" WHERE "ownerUserId" = \$1 AND id = ANY\(\$2::text\[\]\) ORDER BY id FOR KEY SHARE/);
      check('9b. delete-then-replace: replace waits on the person, then finds them gone -> 400 and the group is unchanged (atomic, no orphan)',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 400
        && JSON.stringify(await memberIdsOf(g)) === JSON.stringify([ravi]) && await orphanCount() === 0, { ...out, members: await memberIdsOf(g) });
    }
    // 9c. membership replacement FIRST (holding the group FOR UPDATE), group delete SECOND
    {
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group C', memberIds: [ravi] })))).body.id;
      const out = await race({ kind: 'member-insert', id: g },
        () => call(membersRoute.PUT(req(token, { memberIds: [ravi, priya] }), { params: { groupId: g } })),
        () => call(groupRoute.DELETE(req(token), { params: { groupId: g } })),
        /"PeopleGroup" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      check('9c. replace-then-delete group: delete waits on the group lock; replace commits whole; delete then removes group and every membership',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.first.body.memberCount === 2 && out.second.status === 200
        && (await memberIdsOf(g)).length === 0 && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE id = $1`, [g])).rows[0].n === 0, out);
    }
    // 9d. group delete FIRST (paused holding the group FOR UPDATE), membership replacement SECOND
    {
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group D', memberIds: [ravi] })))).body.id;
      const out = await race({ kind: 'group-delete', id: g },
        () => call(groupRoute.DELETE(req(token), { params: { groupId: g } })),
        () => call(membersRoute.PUT(req(token, { memberIds: [ravi, priya] }), { params: { groupId: g } })),
        /"PeopleGroup" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      check('9d. delete-group-then-replace: replace waits on the group, then 404; no membership row survives for the deleted group',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 404 && (await memberIdsOf(g)).length === 0 && await orphanCount() === 0, out);
    }
    // 9e. group creation FIRST (paused inserting members, holding the person KEY SHARE), person delete SECOND
    {
      const p = await addPerson(token, 'Race E');
      const name = 'Race group E';
      const pending = { id: '' };
      // The new group's id is unknown until insert: gate on every member insert by this owner via a fresh gate row.
      await q(`CREATE OR REPLACE FUNCTION mg1_gate_new_group() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.name = '${name}' THEN INSERT INTO mg1_gate VALUES ('member-insert', NEW.id) ON CONFLICT DO NOTHING; END IF; RETURN NEW; END $$`);
      await q(`CREATE TRIGGER mg1_gate_new_group AFTER INSERT ON "PeopleGroup" FOR EACH ROW EXECUTE FUNCTION mg1_gate_new_group()`);
      try {
        const out = await race({ kind: 'noop', id: 'noop' },
          () => call(groupsRoute.POST(req(token, { name, memberIds: [p] }))),
          () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
          /"SavedPerson" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
        pending.id = out.first.body?.id;
        const members = pending.id ? await memberIdsOf(pending.id) : ['?'];
        check('9e. create-then-delete person: delete waits; create commits with the member; the cascade then removes it (no orphan)',
          out.paused && out.secondBlockedOn !== null && out.first.status === 201 && out.second.status === 200 && members.length === 0 && await orphanCount() === 0, { out, members });
      } finally {
        await q(`DROP TRIGGER IF EXISTS mg1_gate_new_group ON "PeopleGroup"`);
        await q(`DROP FUNCTION IF EXISTS mg1_gate_new_group()`);
        await q(`DELETE FROM mg1_gate WHERE kind = 'member-insert'`);
      }
    }
    // 9f. person delete FIRST, group creation with that person SECOND
    {
      const p = await addPerson(token, 'Race F');
      const out = await race({ kind: 'person-delete', id: p },
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        () => call(groupsRoute.POST(req(token, { name: 'Race group F', memberIds: [p] }))),
        /FOR KEY SHARE/);
      check('9f. delete-person-then-create: create waits on the person, then 400 and NO group is created (atomic)',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 400
        && (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE name = 'Race group F'`)).rows[0].n === 0, out);
    }
    const iso = (await q(`SELECT DISTINCT isolation FROM mg1_isolation`)).rows.map((r: any) => r.isolation);
    check('9g. every observed My Groups / person-delete write ran at READ COMMITTED', JSON.stringify(iso) === '["read committed"]', iso);
  } finally {
    await removeBarriers();
  }
  check('9h. after all races: no orphaned and no cross-account membership anywhere', await orphanCount() === 0 && await crossAccountCount() === 0);

  // ================= 11. R1 (63004) F2: malformed input -> 400 before the database, nothing changes =================
  {
    const snapshot = async () => JSON.stringify({
      g: (await q(`SELECT id, name, kind, "updatedAt" FROM "PeopleGroup" WHERE "ownerUserId" = $1 ORDER BY id`, [user.id])).rows,
      m: (await q(`SELECT "groupId", "savedPersonId" FROM "PeopleGroupMember" WHERE "ownerUserId" = $1 ORDER BY 1, 2`, [user.id])).rows,
    });
    const before = await snapshot();
    const NUL = JSON.parse('"\\u0000"');
    const g = { params: { groupId: familyId } };
    const bad = [
      ['POST empty key', groupsRoute.POST(req(token, JSON.parse('{"": 1, "name": "Empty key"}')))],
      ['POST __proto__ key', groupsRoute.POST(req(token, JSON.parse('{"__proto__": {"a": 1}, "name": "Proto"}')))],
      ['POST NUL member id', groupsRoute.POST(req(token, { name: 'Nul member', memberIds: [NUL] }))],
      ['POST NUL name', groupsRoute.POST(req(token, { name: `Fam${NUL}ily` }))],
      ['POST lone surrogate name', groupsRoute.POST(req(token, { name: 'Fam\ud800ily' }))],
      ['POST bidi override name', groupsRoute.POST(req(token, { name: 'Fam\u202eily' }))],
      ['POST uppercase member id', groupsRoute.POST(req(token, { name: 'Upper', memberIds: [ravi.toUpperCase()] }))],
      ['POST supplementary noncharacter name', groupsRoute.POST(req(token, { name: 'Fam\u{1FFFF}ily' }))],
      ['POST combining-mark-only name', groupsRoute.POST(req(token, { name: '\u0301\u0308' }))],
      ['POST ZWJ-only name', groupsRoute.POST(req(token, { name: '\u200d' }))],
      ['POST Hangul-filler-only name', groupsRoute.POST(req(token, { name: '\u3164' }))],
      ['PATCH noncharacter name', groupRoute.PATCH(req(token, { name: '\u{10FFFF}' }), g)],
      ['PATCH combining-mark-only name', groupRoute.PATCH(req(token, { name: '\u0301' }), g)],
      ['PATCH empty key', groupRoute.PATCH(req(token, JSON.parse('{"": 1, "kind": "OTHER"}')), g)],
      ['PATCH NUL name', groupRoute.PATCH(req(token, { name: `Fam${NUL}` }), g)],
      ['PATCH array body', groupRoute.PATCH(req(token, ['name']), g)],
      ['PUT empty key', membersRoute.PUT(req(token, JSON.parse('{"": 1, "memberIds": []}')), g)],
      ['PUT NUL member id', membersRoute.PUT(req(token, { memberIds: [ravi, `x${NUL}`] }), g)],
      ['PUT NUL-suffixed real id', membersRoute.PUT(req(token, { memberIds: [`${ravi}${NUL}`] }), g)],
      ['PUT number id', membersRoute.PUT(req(token, { memberIds: [1] }), g)],
    ] as const;
    const results = [] as Array<[string, Res]>;
    for (const [label, p] of bad) results.push([label, await call(p as Promise<Response>)]);
    check('11a. every malformed POST / PATCH / PUT body -> 400 (never 500, never 2xx)', results.every(([, r]) => r.status === 400), results.map(([l, r]) => [l, r.status, r.body]));
    const badPaths = [
      await call(groupRoute.GET(req(token), { params: { groupId: `${familyId}${NUL}` } })),
      await call(groupRoute.PATCH(req(token, { kind: 'OTHER' }), { params: { groupId: NUL } })),
      await call(groupRoute.DELETE(req(token), { params: { groupId: familyId.toUpperCase() } })),
      await call(membersRoute.PUT(req(token, { memberIds: [] }), { params: { groupId: `x${NUL}` } })),
    ];
    check('11b. a malformed group id in the path -> 404 Group not found (never 500)', badPaths.every((r) => r.status === 404 && r.body?.error === 'Group not found.'), badPaths.map((r) => [r.status, r.body]));
    check('11c. after all malformed requests every group and membership is unchanged', (await snapshot()) === before);
  }

  // ================= 12. R1 (63004) F3: Unicode-aware case-insensitive uniqueness =================
  {
    const post = (name: string, as = token) => call(groupsRoute.POST(req(as, { name })));
    const e1 = await post('Équipe');
    const dupes = [await post('équipe'), await post('ÉQUIPE'), await post('éQUIPE'), await post('E\u0301QUIPE')];
    check('12a. Équipe then équipe / ÉQUIPE / éQUIPE / decomposed E+◌́QUIPE -> 409 each', e1.status === 201 && dupes.every((r) => r.status === 409 && /already have a group with this name/.test(r.body?.error)), dupes.map((r) => r.status));
    check('12b. the display name is preserved exactly as first typed', (await q(`SELECT name FROM "PeopleGroup" WHERE id = $1`, [e1.body.id])).rows[0].name === 'Équipe');
    const pairs: Array<[string, string]> = [['Семья', 'СЕМЬЯ'], ['Οικογένεια', 'ΟΙΚΟΓΈΝΕΙΑ'], ['Ağabeyler', 'AĞABEYLER'], ['Ünal ailesi', 'ÜNAL AILESI'], ['Cricket Club', 'cricket club']];
    const pr = [] as unknown[];
    let pairsOk = true;
    for (const [a, b] of pairs) { const ra = await post(a); const rb = await post(b); pr.push([a, ra.status, b, rb.status]); pairsOk &&= ra.status === 201 && rb.status === 409; }
    check('12c. ASCII, Cyrillic, Greek and Turkish case variants collide (409)', pairsOk, pr);
    const distinct = [await post('Equipe'), await post('Straße'), await post('STRASSE'), await post('ｆａｍｉｌｙ')];
    check('12d. accents, ß/ss and full-width forms stay DISTINCT names (case-insensitive only, no broader equivalence)', distinct.every((r) => r.status === 201), distinct.map((r) => [r.status, r.body?.error]));
    check('12e. account-scoped: another owner may use équipe', (await post('équipe', otherToken)).status === 201);
    const other1 = (await post('Équipe Two')).body.id;
    const renameClash = await call(groupRoute.PATCH(req(token, { name: 'ÉQUIPE' }), { params: { groupId: other1 } }));
    const ownCase = await call(groupRoute.PATCH(req(token, { name: 'ÉQUIPE' }), { params: { groupId: e1.body.id } }));
    check('12f. rename to another group\'s name in another case -> 409; changing the case of its own name -> 200, display kept as typed',
      renameClash.status === 409 && ownCase.status === 200 && ownCase.body.name === 'ÉQUIPE' && (await q(`SELECT name FROM "PeopleGroup" WHERE id = $1`, [other1])).rows[0].name === 'Équipe Two', [renameClash.status, ownCase.status, ownCase.body?.name]);
    const burst = await Promise.all(['Ñandú', 'ñandú', 'ÑANDÚ', 'ñANDÚ', 'Ñandú'].map((n) => post(n)));
    check('12g. 5 concurrent creates of case variants: exactly one 201, four 409', burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 409).length === 4, burst.map((r) => r.status));
    const ga = (await post('Rename race A')).body.id;
    const gb = (await post('Rename race B')).body.id;
    const renames = await Promise.all([
      call(groupRoute.PATCH(req(token, { name: 'Ğrup' }), { params: { groupId: ga } })),
      call(groupRoute.PATCH(req(token, { name: 'ğRUP' }), { params: { groupId: gb } })),
    ]);
    const finalNames = (await q(`SELECT name FROM "PeopleGroup" WHERE id = ANY($1::text[]) ORDER BY name`, [[ga, gb]])).rows.map((r: any) => r.name);
    check('12h. 2 concurrent renames of different groups to case variants: exactly one 200, one 409, the loser keeps its name',
      renames.filter((r) => r.status === 200).length === 1 && renames.filter((r) => r.status === 409).length === 1
      && finalNames.some((n: string) => n === 'Ğrup' || n === 'ğRUP') && finalNames.some((n: string) => /^Rename race [AB]$/.test(n)), [renames.map((r) => r.status), finalNames]);
    const sqlErr = async (text: string, values: unknown[]) => { try { await q(text, values); return null; } catch (e: any) { return `${e.code}:${e.constraint}`; } };
    check('12i. SQL itself refuses a case duplicate and a non-NFC name (database-level, not app-only)', [
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'éQuIpE')`, [user.id]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, $2)`, [user.id, 'Decomposed E\u0301']),
    ].join(',') === '23505:PeopleGroup_owner_name_ci_key,23514:PeopleGroup_name_nfc_check');
    const idx = (await q(`SELECT indexdef FROM pg_indexes WHERE indexname = 'PeopleGroup_owner_name_ci_key'`)).rows[0].indexdef;
    check('12j. the index expression is the folded key compared under COLLATE "C"', /people_group_name_key\(name\) COLLATE "C"/.test(idx), idx);
  }

  // ================= 13. R2 (63006) F3: Unicode simple case folding (Greek sigma and friends) =================
  {
    const post = (name: string, as = token) => call(groupsRoute.POST(req(as, { name })));
    const sig = [await post('Σ'), await post('ς'), await post('σ')];
    check('13a. 63005 witness B: Σ then ς then σ -> 201, 409, 409', JSON.stringify(sig.map((r) => r.status)) === '[201,409,409]', sig.map((r) => r.status));
    const w = [await post('Ομάδας'), await post('ΟμάδαΣ'), await post('ΟΜΆΔΑΣ'), await post('ομάδασ')];
    check('13b. 63005 witness A and variants: Ομάδας / ΟμάδαΣ / ΟΜΆΔΑΣ / ομάδασ -> one name', JSON.stringify(w.map((r) => r.status)) === '[201,409,409,409]', w.map((r) => r.status));
    const greekAccent = await post('Ομαδας');
    check('13c. accent distinction kept in Greek (Ομαδας without tonos is a different name)', greekAccent.status === 201, greekAccent);
    const more: Array<[string, string]> = [['Straße', 'STRAẞE'], ['Ꭰꭱ cherokee', 'ꭰᎡ CHEROKEE'], ['𐐀𐐩 deseret', '𐐨𐐁 DESERET'], ['Ǆemal', 'ǆEMAL'], ['ΐ ϐ', 'ΐ Β']];
    const rr: unknown[] = [];
    let ok = true;
    for (const [a, b] of more) { const ra = await post(a); const rb = await post(b); rr.push([a, ra.status, b, rb.status]); ok &&= rb.status === 409 && (ra.status === 201 || ra.status === 409); }
    check('13d. simple folds collide: Straße/STRAẞE (S: ẞ→ß), Cherokee, Deseret (supplementary), titlecase Ǆ/ǆ, Greek ϐ/β', ok, rr);
    const kept = [await post('Fußball'), await post('FUSSBALL'), await post('İstanbul'), await post('ıstanbul'), await post('istanbul'), await post('ﬁve'), await post('fіve')];
    check('13e. no full or Turkic folds: Fußball and FUSSBALL distinct (ß/ss, as Straße/STRASSE in 12d); İ, ı and i distinct; ﬁ ligature and Cyrillic і not merged',
      kept.every((r) => r.status === 201), kept.map((r) => [r.status, r.body?.error]));
    const burst = await Promise.all(['Σίγμα', 'σίγμα', 'ςίγμα', 'ΣΊΓΜΑ', 'σΊΓΜΑ'].map((n) => post(n)));
    check('13f. 5 concurrent creates of sigma case variants -> exactly one 201, four 409', burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 409).length === 4, burst.map((r) => r.status));
    const ra = (await post('Rename sigma A')).body.id;
    const rb = (await post('Rename sigma B')).body.id;
    const ren = await Promise.all([
      call(groupRoute.PATCH(req(token, { name: 'Λέσχη Σ' }), { params: { groupId: ra } })),
      call(groupRoute.PATCH(req(token, { name: 'λέσχη ς' }), { params: { groupId: rb } })),
    ]);
    check('13g. 2 concurrent renames to Σ/ς variants -> one 200, one 409', ren.filter((r) => r.status === 200).length === 1 && ren.filter((r) => r.status === 409).length === 1, ren.map((r) => r.status));
    const sqlErr = async (text: string, values: unknown[]) => { try { await q(text, values); return null; } catch (e: any) { return `${e.code}:${e.constraint}`; } };
    check('13h. direct SQL: ς INSERT and an UPDATE to ΣΊΓΜΑ are refused by the index (no client-supplied key exists)', [
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'ς')`, [user.id]),
      await sqlErr(`UPDATE "PeopleGroup" SET name = 'ΣΊΓΜΑ' WHERE id = $1`, [ra]),
    ].join(',') === '23505:PeopleGroup_owner_name_ci_key,23505:PeopleGroup_owner_name_ci_key');
    check('13i. account-scoped: another owner may create ς', (await post('ς', otherToken)).status === 201);
    check('13j. display names are stored exactly as normalized input (ΟμάδαΣ was refused; Ομάδας kept with its final sigma)', (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE "ownerUserId" = $1 AND name = 'Ομάδας'`, [user.id])).rows[0].n === 1);
  }

    // ================= 10. account-deletion compatibility (ACCOUNT-01) =================
  {
    const acct = await mkUser('acct');
    const acctToken = await createTestSessionToken(acct.id, acct.email);
    const a1 = await addPerson(acctToken, 'Acct One');
    const a2 = await addPerson(acctToken, 'Acct Two');
    await call(groupsRoute.POST(req(acctToken, { name: 'Acct family', memberIds: [a1, a2] })));
    await call(groupsRoute.POST(req(acctToken, { name: 'Acct friends', memberIds: [a1] })));
    const counts = async () => (await q(`SELECT
      (SELECT count(*) FROM "PeopleGroup" WHERE "ownerUserId" = $1)::int AS g,
      (SELECT count(*) FROM "PeopleGroupMember" WHERE "ownerUserId" = $1)::int AS m,
      (SELECT count(*) FROM "SavedPerson" WHERE "ownerUserId" = $1)::int AS p`, [acct.id])).rows[0];
    const before = await counts();
    // The single statement ACCOUNT-01 D4 will issue. (This user has no HabitLog /
    // VisitLog / Habit rows, whose RESTRICT keys ACCOUNT-01 D5 migrates separately.)
    await q(`DELETE FROM "User" WHERE id = $1`, [acct.id]);
    const after = await counts();
    check('10a. deleting the User removes every group, membership and person of that account in one statement',
      before.g === 2 && before.m === 3 && before.p === 2 && after.g === 0 && after.m === 0 && after.p === 0, { before, after });
    const otherIntact = (await q(`SELECT count(*)::int n FROM "PeopleGroup" WHERE "ownerUserId" = $1`, [user.id])).rows[0].n;
    check('10b. other accounts\' groups are untouched by that deletion', otherIntact >= 3, otherIntact);
    // The ACCOUNT-01 Test 1 shape: enumerate every FK into User / SavedPerson /
    // PeopleGroup from the My Groups tables -- all must cascade.
    const rules = (await q(`
      SELECT tc.table_name, rc.delete_rule FROM information_schema.table_constraints tc
        JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
        JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name IN ('User', 'SavedPerson', 'PeopleGroup')
         AND tc.table_name IN ('PeopleGroup', 'PeopleGroupMember')`)).rows;
    check('10c. every My Groups FK into User / SavedPerson / PeopleGroup is CASCADE (ACCOUNT-01 enumeration-test compatible)',
      rules.length >= 4 && rules.every((r: any) => r.delete_rule === 'CASCADE'), rules);
  }

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL MG-01-I1 MY GROUPS DB CHECKS PASSED' : 'SOME MG-01-I1 MY GROUPS DB CHECKS FAILED');
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => {
    await pool.end().catch(() => {});
    process.exit(allPassed ? 0 : 1);
  });
