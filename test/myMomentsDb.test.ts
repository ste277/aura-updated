/**
 * AURA-MG-03-I1 (63014) -- Moments against the REAL route handlers and a REAL
 * disposable Postgres (migration 0060). Run (CI: day-constructor-acceptance-db-tests):
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/myMomentsDb.test.ts
 *
 * Covers: migration shape; switch isolation (Moments live under My Groups,
 * which requires My People); create / read / edit / delete; server-side
 * deduplication; FROZEN participants (group membership changes never reach a
 * saved Moment) and the explicit participant update incl. kept history;
 * person and group deletion keeping snapshot names; ownership at the API and
 * in SQL (composite FKs); malformed input refused before the database with
 * nothing changed; limits; export; account deletion; the privacy-safe event;
 * forced interleavings in BOTH orders with the MG-1 barrier technique.
 */
import { Pool, type PoolClient } from 'pg';
import { randomUUID } from 'crypto';

import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
const db = require('../apps/web/lib/db');
const momentsRoute = require('../apps/web/app/api/moments/route');
const momentRoute = require('../apps/web/app/api/moments/[momentId]/route');
const participantsRoute = require('../apps/web/app/api/moments/[momentId]/participants/route');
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
const GATE_KEY = 630141;

type Res = { status: number; body: any; headers: Headers };
const req = (as: string | null, body?: unknown): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && as ? { value: as } : undefined) },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: new Headers(),
  nextUrl: new URL('http://localhost/'),
});
const call = async (p: Promise<Response>): Promise<Res> => {
  try { const r = await p; const t = await r.text(); let b: any = null; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b, headers: r.headers }; }
  catch (err: any) { return { status: 500, body: { thrown: err?.code ?? String(err) }, headers: new Headers() }; }
};
const on = () => { process.env.AURA_MY_GROUPS_ENABLED = '1'; process.env.AURA_MY_PEOPLE_ENABLED = '1'; };

// ---------------- barrier machinery ----------------
async function installBarriers() {
  await q(`CREATE TABLE IF NOT EXISTS mg3_gate (kind text NOT NULL, id text NOT NULL, PRIMARY KEY (kind, id))`);
  await q(`CREATE TABLE IF NOT EXISTS mg3_isolation (op text NOT NULL, isolation text NOT NULL)`);
  await q(`CREATE OR REPLACE FUNCTION mg3_pause() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE target text;
    BEGIN
      IF TG_TABLE_NAME = 'PlannedMomentPerson' AND TG_OP = 'INSERT' THEN target := NEW."plannedMomentId";
      ELSIF TG_TABLE_NAME = 'SavedPerson' THEN target := OLD.id;
      ELSIF TG_TABLE_NAME = 'PeopleGroup' THEN target := OLD.id;
      ELSIF TG_TABLE_NAME = 'PlannedMoment' THEN target := OLD.id;
      END IF;
      INSERT INTO mg3_isolation VALUES (TG_ARGV[0], current_setting('transaction_isolation'));
      IF target IS NOT NULL AND EXISTS (SELECT 1 FROM mg3_gate WHERE kind = TG_ARGV[0] AND id = target) THEN
        PERFORM pg_advisory_xact_lock(${GATE_KEY});
      END IF;
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      RETURN NEW;
    END $$`);
  await q(`CREATE TRIGGER mg3_pause_participant_insert BEFORE INSERT ON "PlannedMomentPerson" FOR EACH ROW EXECUTE FUNCTION mg3_pause('participant-insert')`);
  await q(`CREATE TRIGGER mg3_pause_person_delete BEFORE DELETE ON "SavedPerson" FOR EACH ROW EXECUTE FUNCTION mg3_pause('person-delete')`);
  await q(`CREATE TRIGGER mg3_pause_group_delete BEFORE DELETE ON "PeopleGroup" FOR EACH ROW EXECUTE FUNCTION mg3_pause('group-delete')`);
  await q(`CREATE TRIGGER mg3_pause_moment_delete BEFORE DELETE ON "PlannedMoment" FOR EACH ROW EXECUTE FUNCTION mg3_pause('moment-delete')`);
  // A new Moment's id is unknown until insert: gate its participant inserts by title.
  await q(`CREATE OR REPLACE FUNCTION mg3_gate_new_moment() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.title LIKE 'mg3-gate %' THEN INSERT INTO mg3_gate VALUES ('participant-insert', NEW.id) ON CONFLICT DO NOTHING; END IF; RETURN NEW; END $$`);
  await q(`CREATE TRIGGER mg3_gate_new_moment AFTER INSERT ON "PlannedMoment" FOR EACH ROW EXECUTE FUNCTION mg3_gate_new_moment()`);
}
async function removeBarriers() {
  for (const [t, tbl] of [['mg3_pause_participant_insert', 'PlannedMomentPerson'], ['mg3_pause_person_delete', 'SavedPerson'], ['mg3_pause_group_delete', 'PeopleGroup'], ['mg3_pause_moment_delete', 'PlannedMoment'], ['mg3_gate_new_moment', 'PlannedMoment']]) await q(`DROP TRIGGER IF EXISTS ${t} ON "${tbl}"`);
  await q(`DROP FUNCTION IF EXISTS mg3_pause()`);
  await q(`DROP FUNCTION IF EXISTS mg3_gate_new_moment()`);
  await q(`DROP TABLE IF EXISTS mg3_gate`);
  await q(`DROP TABLE IF EXISTS mg3_isolation`);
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
async function race(gate: { kind: string; id: string }, first: () => Promise<Res>, second: () => Promise<Res>, secondPattern: RegExp) {
  const holder: PoolClient = await pool.connect();
  await holder.query('SELECT pg_advisory_lock($1)', [GATE_KEY]);
  await q('INSERT INTO mg3_gate (kind, id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [gate.kind, gate.id]);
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
    await q('DELETE FROM mg3_gate WHERE kind = $1 AND id = $2', [gate.kind, gate.id]);
  }
}

const participantsOf = async (mid: string) => (await q(`SELECT "savedPersonId", "displayNameSnapshot" AS n FROM "PlannedMomentPerson" WHERE "plannedMomentId" = $1 ORDER BY "displayNameSnapshot"`, [mid])).rows;
const orphans = async () => Number((await q(`
  SELECT (SELECT count(*) FROM "PlannedMomentPerson" p WHERE NOT EXISTS (SELECT 1 FROM "PlannedMoment" m WHERE m.id = p."plannedMomentId" AND m."ownerUserId" = p."ownerUserId"))
       + (SELECT count(*) FROM "PlannedMomentPerson" p WHERE p."savedPersonId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "SavedPerson" s WHERE s.id = p."savedPersonId" AND s."ownerUserId" = p."ownerUserId"))
       + (SELECT count(*) FROM "PlannedMomentGroup" g WHERE g."peopleGroupId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "PeopleGroup" x WHERE x.id = g."peopleGroupId" AND x."ownerUserId" = g."ownerUserId")) AS n`)).rows[0].n);

function containsKey(v: unknown, key: string): boolean {
  if (v === null || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => containsKey(x, key));
  return Object.entries(v as Record<string, unknown>).some(([k, x]) => k === key || containsKey(x, key));
}

async function main() {
  const tag = `mg3-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@mg3.aura.local`, cityName: 'Test', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);
  on();
  const addPerson = async (as: string, name: string) => (await call(peopleRoute.POST(req(as, { name, relationshipType: 'FRIEND' })))).body.id as string;
  const ravi = await addPerson(token, 'Ravi');
  const amma = await addPerson(token, 'Amma');
  const appa = await addPerson(token, 'Appa');
  const priya = await addPerson(token, 'Priya');
  const stranger = await addPerson(otherToken, 'Stranger');
  const family = (await call(groupsRoute.POST(req(token, { name: 'Family', kind: 'FAMILY', memberIds: [amma, appa, ravi] })))).body.id;
  const friends = (await call(groupsRoute.POST(req(token, { name: 'Friends', kind: 'FRIENDS', memberIds: [ravi, priya] })))).body.id;
  const otherGroup = (await call(groupsRoute.POST(req(otherToken, { name: 'Theirs', memberIds: [stranger] })))).body.id;

  // ============ 0. migration shape ============
  {
    const fks = (await q(`
      SELECT tc.table_name t, tc.constraint_name c, rc.delete_rule r FROM information_schema.table_constraints tc
        JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name LIKE 'PlannedMoment%' ORDER BY 2`)).rows;
    const rule = Object.fromEntries(fks.map((r: any) => [r.c, r.r]));
    check('0a. 7 FKs: owner and moment links CASCADE; person and group links NO ACTION (app unlinks, history kept)',
      fks.length === 7 && rule.PlannedMoment_ownerUserId_fkey === 'CASCADE' && rule.PlannedMomentPerson_ownerUserId_fkey === 'CASCADE' && rule.PlannedMomentGroup_ownerUserId_fkey === 'CASCADE'
      && rule.PlannedMomentPerson_moment_owner_fkey === 'CASCADE' && rule.PlannedMomentGroup_moment_owner_fkey === 'CASCADE'
      && rule.PlannedMomentPerson_person_owner_fkey === 'NO ACTION' && rule.PlannedMomentGroup_group_owner_fkey === 'NO ACTION', fks);
    const cols = (await q(`
      SELECT c.conname, array_agg(a.attname::text ORDER BY k.ord)::text[] AS cols FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       WHERE c.conname IN ('PlannedMomentPerson_person_owner_fkey', 'PlannedMomentGroup_group_owner_fkey', 'PlannedMomentPerson_moment_owner_fkey') GROUP BY c.conname ORDER BY 1`)).rows;
    check('0b. every cross-table link is composite (x, ownerUserId)', cols.every((r: any) => r.cols[1] === 'ownerUserId' && r.cols.length === 2), cols);
    check('0c. 0060 recorded as applied', (await q(`SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name = '0060_planned_moments' AND finished_at IS NOT NULL`)).rows[0].n === 1);
  }

  // ============ 1. switches ============
  const created = await call(momentsRoute.POST(req(token, { title: '  Family   dinner ', description: 'Bring dessert.\r\n\r\n\r\nAt home.', activityId: 'family-dinner', personIds: [amma, appa, ravi, priya, ravi], groupIds: [family, friends, family] })));
  const mid = created.body?.id;
  check('1a. on: POST creates (201); title normalized; description keeps one blank line; duplicates collapse (Ravi once); both groups kept as context',
    created.status === 201 && created.body.title === 'Family dinner' && created.body.description === 'Bring dessert.\n\nAt home.'
    && created.body.participants.length === 4 && created.body.participants.filter((p: any) => p.personId === ravi).length === 1
    && JSON.stringify(created.body.groups.map((g: any) => g.name)) === '["Family","Friends"]' && created.headers.get('x-aura-my-groups') === 'enabled', created.body);
  check('1b. response is allow-listed: no ownerUserId anywhere; participants carry {id, personId, name, removed}', !containsKey(created.body, 'ownerUserId') && JSON.stringify(Object.keys(created.body.participants[0]).sort()) === '["id","name","personId","removed"]');
  for (const [label, g, p] of [['Groups off', undefined, '1'], ['My People off', '1', undefined], ['both off', undefined, undefined]] as const) {
    if (g) process.env.AURA_MY_GROUPS_ENABLED = g; else delete process.env.AURA_MY_GROUPS_ENABLED;
    if (p) process.env.AURA_MY_PEOPLE_ENABLED = p; else delete process.env.AURA_MY_PEOPLE_ENABLED;
    const rs = [
      await call(momentsRoute.GET(req(token))),
      await call(momentsRoute.POST(req(token, { title: 'Leak', personIds: [ravi] }))),
      await call(momentRoute.GET(req(token), { params: { momentId: mid } })),
      await call(momentRoute.PATCH(req(token, { title: 'X' }), { params: { momentId: mid } })),
      await call(momentRoute.DELETE(req(token), { params: { momentId: mid } })),
      await call(participantsRoute.PUT(req(token, { personIds: [ravi] }), { params: { momentId: mid } })),
      await call(momentsRoute.GET(req(null))),
    ];
    check(`1c. ${label}: every Moments route -> 404 {error:"Not found."}, header disabled, no Moment data`,
      rs.every((r) => r.status === 404 && r.body?.error === 'Not found.' && Object.keys(r.body).length === 1 && r.headers.get('x-aura-my-groups') === 'disabled'), rs.map((r) => [r.status, r.body]));
  }
  on();
  check('1d. switching back on: the Moment is unchanged and nothing was written while off', (await call(momentRoute.GET(req(token), { params: { momentId: mid } }))).body.title === 'Family dinner' && (await q(`SELECT count(*)::int n FROM "PlannedMoment" WHERE "ownerUserId" = $1`, [user.id])).rows[0].n === 1);

  // ============ 2. frozen participants, explicit update, edits ============
  await call(membersRoute.PUT(req(token, { memberIds: [amma] }), { params: { groupId: family } }));
  check('2a. FROZEN: shrinking Family afterwards does not change the saved Moment', (await participantsOf(mid)).length === 4);
  const before = (await call(momentRoute.GET(req(token), { params: { momentId: mid } }))).body;
  await call(peopleRoute.POST(req(token, { name: 'Late', relationshipType: 'FRIEND' })));
  const patched = await call(momentRoute.PATCH(req(token, { title: 'Sunday family dinner', description: null, activityId: null }), { params: { momentId: mid } }));
  check('2b. PATCH edits title and clears description and activity; participants untouched', patched.status === 200 && patched.body.title === 'Sunday family dinner' && patched.body.description === null && patched.body.activityId === null && patched.body.participants.length === 4);
  const stamp = (await q(`SELECT "updatedAt" FROM "PlannedMoment" WHERE id = $1`, [mid])).rows[0].updatedAt;
  const noop = await call(momentRoute.PATCH(req(token, { title: 'Sunday family dinner' }), { params: { momentId: mid } }));
  check('2c. an unchanged PATCH writes nothing (updatedAt kept)', noop.status === 200 && +(await q(`SELECT "updatedAt" FROM "PlannedMoment" WHERE id = $1`, [mid])).rows[0].updatedAt === +stamp);
  const upd = await call(participantsRoute.PUT(req(token, { personIds: [amma, priya], groupIds: [friends] }), { params: { momentId: mid } }));
  check('2d. explicit participant update replaces the list (Amma, Priya) and groups (Friends) with fresh snapshots',
    upd.status === 200 && JSON.stringify(upd.body.participants.map((p: any) => p.name)) === '["Amma","Priya"]' && JSON.stringify(upd.body.groups.map((g: any) => g.name)) === '["Friends"]', upd.body);
  await call(personRoute.PATCH(req(token, { name: 'Priya S' }), { params: { personId: priya } }));
  check('2e. a later rename of Priya does not rewrite the frozen name', JSON.stringify((await participantsOf(mid)).map((r: any) => r.n)) === '["Amma","Priya"]');
  void before;

  // ============ 3. deletion keeps history ============
  const m2 = (await call(momentsRoute.POST(req(token, { title: 'Movie night', activityId: 'movie-night', personIds: [ravi, amma], groupIds: [friends] })))).body.id;
  const delPerson = await call(personRoute.DELETE(req(token), { params: { personId: ravi } }));
  const afterPerson = (await call(momentRoute.GET(req(token), { params: { momentId: m2 } }))).body;
  check('3a. deleting Ravi keeps him in the Moment as history (name kept, removed: true, personId null)',
    delPerson.status === 200 && afterPerson.participants.some((p: any) => p.name === 'Ravi' && p.removed === true && p.personId === null) && afterPerson.participants.length === 2, afterPerson.participants);
  const delGroup = await call(groupRoute.DELETE(req(token), { params: { groupId: friends } }));
  const afterGroup = (await call(momentRoute.GET(req(token), { params: { momentId: m2 } }))).body;
  check('3b. deleting Friends keeps it as history on both Moments (name kept, removed: true)',
    delGroup.status === 200 && afterGroup.groups.some((g: any) => g.name === 'Friends' && g.removed === true && g.groupId === null)
    && (await call(momentRoute.GET(req(token), { params: { momentId: mid } }))).body.groups.some((g: any) => g.name === 'Friends' && g.removed), afterGroup.groups);
  const histId = afterPerson.participants.find((p: any) => p.removed).id;
  const groupHistId = afterGroup.groups[0].id;
  const keep = await call(participantsRoute.PUT(req(token, { personIds: [amma, appa], keepRemovedIds: [histId, groupHistId] }), { params: { momentId: m2 } }));
  check('3c. an explicit update can KEEP history (Ravi, Friends) while changing live people', keep.status === 200 && JSON.stringify(keep.body.participants.map((p: any) => `${p.name}${p.removed ? '*' : ''}`)) === '["Amma","Appa","Ravi*"]' && keep.body.groups.length === 1 && keep.body.groups[0].removed);
  const drop = await call(participantsRoute.PUT(req(token, { personIds: [amma] }), { params: { momentId: m2 } }));
  check('3d. ...or DROP it by not listing it', drop.status === 200 && JSON.stringify(drop.body.participants.map((p: any) => p.name)) === '["Amma"]' && drop.body.groups.length === 0);
  const badKeep = await call(participantsRoute.PUT(req(token, { personIds: [amma], keepRemovedIds: [randomUUID()] }), { params: { momentId: m2 } }));
  check('3e. keepRemovedIds naming anything but this Moment\'s history -> 400, nothing changed', badKeep.status === 400 && (await participantsOf(m2)).length === 1);
  const delMoment = await call(momentRoute.DELETE(req(token), { params: { momentId: m2 } }));
  check('3f. deleting a Moment removes its rows only; people and groups untouched', delMoment.status === 200 && (await q(`SELECT count(*)::int n FROM "PlannedMomentPerson" WHERE "plannedMomentId" = $1`, [m2])).rows[0].n === 0
    && (await q(`SELECT count(*)::int n FROM "SavedPerson" WHERE id = $1`, [amma])).rows[0].n === 1 && (await call(momentRoute.GET(req(token), { params: { momentId: m2 } }))).status === 404);

  // ============ 4. ownership, malformed input, limits ============
  {
    const theirs = (await call(momentsRoute.POST(req(otherToken, { title: 'Theirs', personIds: [stranger] })))).body.id;
    const tries = [
      await call(momentRoute.GET(req(token), { params: { momentId: theirs } })),
      await call(momentRoute.PATCH(req(token, { title: 'Mine' }), { params: { momentId: theirs } })),
      await call(momentRoute.DELETE(req(token), { params: { momentId: theirs } })),
      await call(participantsRoute.PUT(req(token, { personIds: [amma] }), { params: { momentId: theirs } })),
      await call(momentRoute.GET(req(token), { params: { momentId: randomUUID() } })),
      await call(momentRoute.GET(req(token), { params: { momentId: 'x\u0000' } })),
    ];
    check('4a. another owner\'s Moment, an unknown id and a malformed id all -> 404 "Moment not found."', tries.every((r) => r.status === 404 && r.body.error === 'Moment not found.'), tries.map((r) => r.status));
    const foreign = [
      await call(momentsRoute.POST(req(token, { title: 'Sneaky', personIds: [stranger] }))),
      await call(momentsRoute.POST(req(token, { title: 'Sneaky', personIds: [amma], groupIds: [otherGroup] }))),
      await call(participantsRoute.PUT(req(token, { personIds: [stranger] }), { params: { momentId: mid } })),
      await call(participantsRoute.PUT(req(token, { personIds: [amma], groupIds: [otherGroup] }), { params: { momentId: mid } })),
    ];
    check('4b. another account\'s person or group -> 400 and nothing created or changed', foreign.every((r) => r.status === 400) && (await q(`SELECT count(*)::int n FROM "PlannedMoment" WHERE title = 'Sneaky'`)).rows[0].n === 0 && (await participantsOf(mid)).length === 2, foreign.map((r) => [r.status, r.body]));
    const sqlErr = async (text: string, v: unknown[]) => { try { await q(text, v); return null; } catch (e: any) { return `${e.code}:${e.constraint}`; } };
    check('4c. SQL refuses cross-account links whichever ownerUserId the writer claims, and a duplicate person in one Moment', [
      await sqlErr(`INSERT INTO "PlannedMomentPerson" (id, "ownerUserId", "plannedMomentId", "savedPersonId", "displayNameSnapshot") VALUES (gen_random_uuid()::text, $1, $2, $3, 'x')`, [user.id, mid, stranger]),
      await sqlErr(`INSERT INTO "PlannedMomentPerson" (id, "ownerUserId", "plannedMomentId", "savedPersonId", "displayNameSnapshot") VALUES (gen_random_uuid()::text, $1, $2, $3, 'x')`, [other.id, mid, stranger]),
      await sqlErr(`INSERT INTO "PlannedMomentGroup" (id, "ownerUserId", "plannedMomentId", "peopleGroupId", "groupNameSnapshot") VALUES (gen_random_uuid()::text, $1, $2, $3, 'x')`, [user.id, mid, otherGroup]),
      await sqlErr(`INSERT INTO "PlannedMomentPerson" (id, "ownerUserId", "plannedMomentId", "savedPersonId", "displayNameSnapshot") VALUES (gen_random_uuid()::text, $1, $2, $3, 'dup')`, [user.id, mid, amma]),
      await sqlErr(`INSERT INTO "PlannedMoment" (id, "ownerUserId", title) VALUES (gen_random_uuid()::text, $1, ' untrimmed')`, [user.id]),
      await sqlErr(`DELETE FROM "SavedPerson" WHERE id = $1`, [amma]),
    ].join(',') === '23503:PlannedMomentPerson_person_owner_fkey,23503:PlannedMomentPerson_moment_owner_fkey,23503:PlannedMomentGroup_group_owner_fkey,23505:PlannedMomentPerson_moment_person_key,23514:PlannedMoment_title_check,23503:PlannedMomentPerson_person_owner_fkey');
    const snap = async () => JSON.stringify([(await q(`SELECT * FROM "PlannedMoment" WHERE "ownerUserId" = $1 ORDER BY id`, [user.id])).rows, (await q(`SELECT * FROM "PlannedMomentPerson" WHERE "ownerUserId" = $1 ORDER BY id`, [user.id])).rows]);
    const s0 = await snap();
    const NUL = JSON.parse('"\\u0000"');
    const bad = [
      await call(momentsRoute.POST(req(token, JSON.parse(`{"": 1, "title": "x", "personIds": ["${amma}"]}`)))),
      await call(momentsRoute.POST(req(token, { title: 'x', personIds: [`${amma}${NUL}`] }))),
      await call(momentsRoute.POST(req(token, { title: '‍', personIds: [amma] }))),
      await call(momentsRoute.POST(req(token, { title: 'x', personIds: [] }))),
      await call(momentsRoute.POST(req(token, { title: 'x', personIds: [amma], activityId: 'marriage' }))),
      await call(momentsRoute.POST(req(token, { title: 'x', personIds: [amma], description: 'Fam‮ily' }))),
      await call(momentsRoute.POST(req(token, { title: 'x'.repeat(81), personIds: [amma] }))),
      await call(momentsRoute.POST(req(token, { title: 'x', personIds: Array.from({ length: 101 }, () => randomUUID()) }))),
      await call(momentRoute.PATCH(req(token, { participants: [] }), { params: { momentId: mid } })),
      await call(momentRoute.PATCH(req(token, {}), { params: { momentId: mid } })),
      await call(participantsRoute.PUT(req(token, { personIds: [], keepRemovedIds: [] }), { params: { momentId: mid } })),
      await call(participantsRoute.PUT(req(token, { groupIds: [] }), { params: { momentId: mid } })),
    ];
    check('4d. malformed / invalid bodies -> 400 (empty key, NUL id, invisible title, no people, ceremonial activity, bidi description, too long, 101 people, unknown PATCH field, empty PATCH, empty PUT) and nothing changed',
      bad.every((r) => r.status === 400) && (await snap()) === s0, bad.map((r) => [r.status, r.body?.error]));
  }

  // ============ 5. export, event ============
  {
    const r = await exportRoute.GET(req(token));
    const payload = JSON.parse(await r.text());
    const m = payload.moments?.find((x: any) => x.title === 'Sunday family dinner');
    check('5a. export: moments [{title, description, activityId, groups: [name], people: [name]}] with history names, no ids / owner / timestamps',
      Array.isArray(payload.moments) && m && JSON.stringify(Object.keys(m)) === '["title","description","activityId","groups","people"]' && JSON.stringify(m.people) === '["Amma","Priya"]' && JSON.stringify(m.groups) === '["Friends"]'
      && !containsKey(payload.moments, 'ownerUserId') && !containsKey(payload.moments, 'id') && !JSON.stringify(payload.moments).includes('Theirs'), payload.moments);
    const ev = (await q(`SELECT metadata FROM "ProductEvent" WHERE "userId" = $1 AND "eventName" = 'PLANNED_MOMENT_CREATED' ORDER BY "createdAt"`, [user.id])).rows;
    check('5b. PLANNED_MOMENT_CREATED: counts and activityId only, no title / names', ev.length >= 2 && JSON.stringify(Object.entries(ev[0].metadata).sort()) === JSON.stringify(Object.entries({ participantCount: 4, groupCount: 2, activityId: 'family-dinner' }).sort()) && !/dinner|Amma|Ravi|Family|Friends/.test(JSON.stringify(ev.map((e: any) => e.metadata)).replace('family-dinner', '')), ev);
  }

  // ============ 6. forced interleavings, both orders ============
  await installBarriers();
  try {
    // 6a. create FIRST (paused inserting participants, holding the person KEY SHARE), person delete SECOND
    {
      const p = await addPerson(token, 'Race A');
      const out = await race({ kind: 'noop', id: 'noop' },
        () => call(momentsRoute.POST(req(token, { title: 'mg3-gate A', personIds: [p, amma] }))),
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        /"SavedPerson" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      const rows = out.first.body?.id ? await participantsOf(out.first.body.id) : [];
      check('6a. create-then-delete person: delete waits; create commits; the deletion then unlinks the participation and the name stays as history',
        out.paused && out.secondBlockedOn !== null && out.first.status === 201 && out.second.status === 200 && rows.some((r: any) => r.n === 'Race A' && r.savedPersonId === null) && await orphans() === 0, { out, rows });
    }
    // 6b. person delete FIRST, create with that person SECOND
    {
      const p = await addPerson(token, 'Race B');
      const out = await race({ kind: 'person-delete', id: p },
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        () => call(momentsRoute.POST(req(token, { title: 'Race B moment', personIds: [p, amma] }))),
        /FOR KEY SHARE/);
      check('6b. delete-person-then-create: create waits on the person, then 400 and NO Moment is created',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 400 && (await q(`SELECT count(*)::int n FROM "PlannedMoment" WHERE title = 'Race B moment'`)).rows[0].n === 0, out);
    }
    // 6c. participant update FIRST (holding the person KEY SHARE + Moment), person delete SECOND
    {
      const p = await addPerson(token, 'Race C');
      const m = (await call(momentsRoute.POST(req(token, { title: 'Race C moment', personIds: [amma] })))).body.id;
      const out = await race({ kind: 'participant-insert', id: m },
        () => call(participantsRoute.PUT(req(token, { personIds: [p, amma] }), { params: { momentId: m } })),
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        /"SavedPerson" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      const rows = await participantsOf(m);
      check('6c. update-then-delete person: delete waits; update commits; Race C stays as history (unlinked)',
        out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 200 && rows.some((r: any) => r.n === 'Race C' && r.savedPersonId === null) && await orphans() === 0, rows);
    }
    // 6d. person delete FIRST, participant update SECOND
    {
      const p = await addPerson(token, 'Race D');
      const m = (await call(momentsRoute.POST(req(token, { title: 'Race D moment', personIds: [amma] })))).body.id;
      const out = await race({ kind: 'person-delete', id: p },
        () => call(personRoute.DELETE(req(token), { params: { personId: p } })),
        () => call(participantsRoute.PUT(req(token, { personIds: [p, amma] }), { params: { momentId: m } })),
        /FOR KEY SHARE/);
      check('6d. delete-person-then-update: update waits, then 400, Moment unchanged', out.paused && out.secondBlockedOn !== null && out.second.status === 400 && JSON.stringify((await participantsOf(m)).map((r: any) => r.n)) === '["Amma"]', out);
    }
    // 6e. group delete FIRST, create with that group SECOND
    {
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group E', memberIds: [amma] })))).body.id;
      const out = await race({ kind: 'group-delete', id: g },
        () => call(groupRoute.DELETE(req(token), { params: { groupId: g } })),
        () => call(momentsRoute.POST(req(token, { title: 'Race E moment', personIds: [amma], groupIds: [g] }))),
        /"PeopleGroup" WHERE "ownerUserId" = \$1 AND id = ANY/);
      check('6e. delete-group-then-create: create waits on the group, then 400 and no Moment', out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 400 && (await q(`SELECT count(*)::int n FROM "PlannedMoment" WHERE title = 'Race E moment'`)).rows[0].n === 0, out);
    }
    // 6f. create FIRST (holding the group KEY SHARE), group delete SECOND
    {
      const g = (await call(groupsRoute.POST(req(token, { name: 'Race group F', memberIds: [amma] })))).body.id;
      const out = await race({ kind: 'noop', id: 'noop' },
        () => call(momentsRoute.POST(req(token, { title: 'mg3-gate F', personIds: [amma], groupIds: [g] }))),
        () => call(groupRoute.DELETE(req(token), { params: { groupId: g } })),
        /"PeopleGroup" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      const groupsAfter = out.first.body?.id ? (await q(`SELECT "peopleGroupId", "groupNameSnapshot" FROM "PlannedMomentGroup" WHERE "plannedMomentId" = $1`, [out.first.body.id])).rows : [];
      check('6f. create-then-delete group: delete waits; create commits; the group stays as history on the Moment', out.paused && out.secondBlockedOn !== null && out.first.status === 201 && out.second.status === 200 && groupsAfter.length === 1 && groupsAfter[0].peopleGroupId === null && groupsAfter[0].groupNameSnapshot === 'Race group F', { out, groupsAfter });
    }
    // 6g. Moment delete FIRST, participant update SECOND
    {
      const m = (await call(momentsRoute.POST(req(token, { title: 'Race G moment', personIds: [amma] })))).body.id;
      const out = await race({ kind: 'moment-delete', id: m },
        () => call(momentRoute.DELETE(req(token), { params: { momentId: m } })),
        () => call(participantsRoute.PUT(req(token, { personIds: [amma, appa] }), { params: { momentId: m } })),
        /"PlannedMoment" WHERE id = \$1 AND "ownerUserId" = \$2 FOR UPDATE/);
      check('6g. delete-moment-then-update: update waits on the Moment, then 404, nothing left behind', out.paused && out.secondBlockedOn !== null && out.first.status === 200 && out.second.status === 404 && (await participantsOf(m)).length === 0, out);
    }
    const iso = (await q(`SELECT DISTINCT isolation FROM mg3_isolation`)).rows.map((r: any) => r.isolation);
    check('6h. every observed write ran at READ COMMITTED', JSON.stringify(iso) === '["read committed"]', iso);
  } finally {
    await removeBarriers();
  }
  check('6i. after all races: no orphaned or dangling links anywhere', await orphans() === 0);

  // ============ 7. limits under concurrency ============
  {
    const lim = await mkUser('limits');
    const lt = await createTestSessionToken(lim.id, lim.email);
    const lp = await addPerson(lt, 'Limit person');
    await q(`INSERT INTO "PlannedMoment" (id, "ownerUserId", title) SELECT gen_random_uuid()::text, $1, 'Seed ' || i FROM generate_series(1, 497) i`, [lim.id]);
    const burst = await Promise.all(Array.from({ length: 6 }, (_, i) => call(momentsRoute.POST(req(lt, { title: `Burst ${i}`, personIds: [lp] })))));
    check('7a. 6 concurrent creates at 497 Moments: exactly 3 succeed, 3 get 409 at the 500 limit', burst.filter((r) => r.status === 201).length === 3 && burst.filter((r) => r.status === 409).length === 3 && (await q(`SELECT count(*)::int n FROM "PlannedMoment" WHERE "ownerUserId" = $1`, [lim.id])).rows[0].n === 500, burst.map((r) => r.status));
  }

  // ============ 8. account deletion (ACCOUNT-01) ============
  // AURA-AUTH-SESSION-01-I2 reconciliation: the ACCOUNT-01 deletion statement over ALL THREE Moments tables,
  // seeded with BOTH historical row types -- a participant whose person was removed (savedPersonId NULL) and a
  // group participant whose group was deleted (peopleGroupId NULL) -- and with another account's Moments intact.
  {
    const acct = await mkUser('acct');
    const at = await createTestSessionToken(acct.id, acct.email);
    const a1 = await addPerson(at, 'Acct One');
    const a2 = await addPerson(at, 'Acct Two');
    const ag = (await call(groupsRoute.POST(req(at, { name: 'Acct group', memberIds: [a1, a2] })))).body.id;
    const ag2 = (await call(groupsRoute.POST(req(at, { name: 'Acct second group', memberIds: [a1] })))).body.id;
    const am = (await call(momentsRoute.POST(req(at, { title: 'Acct moment', personIds: [a1, a2], groupIds: [ag, ag2] })))).body.id;
    await call(personRoute.DELETE(req(at), { params: { personId: a2 } })); // -> removed-person history row
    await call(groupRoute.DELETE(req(at), { params: { groupId: ag2 } })); // -> deleted-group history row
    // Another account's Moment, which must survive.
    const keeper = await mkUser('acct-keeper');
    const kt = await createTestSessionToken(keeper.id, keeper.email);
    const k1 = await addPerson(kt, 'Keeper One');
    const kg = (await call(groupsRoute.POST(req(kt, { name: 'Keeper group', memberIds: [k1] })))).body.id;
    const km = (await call(momentsRoute.POST(req(kt, { title: 'Keeper moment', personIds: [k1], groupIds: [kg] })))).body.id;
    const counts = async (owner: string) => (await q(`SELECT
      (SELECT count(*) FROM "PlannedMoment" WHERE "ownerUserId" = $1)::int m,
      (SELECT count(*) FROM "PlannedMomentPerson" WHERE "ownerUserId" = $1)::int p,
      (SELECT count(*) FROM "PlannedMomentPerson" WHERE "ownerUserId" = $1 AND "savedPersonId" IS NULL)::int ph,
      (SELECT count(*) FROM "PlannedMomentGroup" WHERE "ownerUserId" = $1)::int g,
      (SELECT count(*) FROM "PlannedMomentGroup" WHERE "ownerUserId" = $1 AND "peopleGroupId" IS NULL)::int gh`, [owner])).rows[0];
    const b = await counts(acct.id);
    const kb = await counts(keeper.id);
    check('8a0. seeded: one Moment with live + removed-person participants and live + deleted-group rows (both history types present)',
      b.m === 1 && b.p === 2 && b.ph === 1 && b.g === 2 && b.gh === 1 && !!am, { b, am });
    // The single statement ACCOUNT-01 D4 will issue.
    await q(`DELETE FROM "User" WHERE id = $1`, [acct.id]);
    const a = await counts(acct.id);
    check('8a. deleting the account removes every Moment, participant (incl. removed-person history) and group row (incl. deleted-group history)',
      a.m === 0 && a.p === 0 && a.ph === 0 && a.g === 0 && a.gh === 0, { b, a });
    const ka = await counts(keeper.id);
    check('8a2. another account\'s Moments, participants and group rows are untouched by that deletion',
      JSON.stringify(ka) === JSON.stringify(kb) && ka.m === 1 && ka.p === 1 && ka.g === 1 && !!km, { kb, ka });
    const rules = (await q(`SELECT rc.delete_rule r FROM information_schema.table_constraints tc JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_name LIKE 'PlannedMoment%' AND ccu.table_name = 'User'`)).rows;
    check('8b. all three Moments tables reference "User" directly with CASCADE (ACCOUNT-01 enumeration-compatible)', rules.length === 3 && rules.every((r: any) => r.r === 'CASCADE'), rules);
  }

  // ============ 9. R2 (63017) F2: export vs concurrent Moment deletion ============
  // The export's Moments read is paused via the SAME pg Pool the app uses (the
  // 63015 witness technique). The hook matches the export's first owner-scoped
  // read of "PlannedMoment", so it pauses the old list-then-fetch loop and the
  // corrected single-snapshot statement alike (it is also the negative control).
  {
    const WebPool = require('../apps/web/node_modules/pg').Pool;
    const ex = await mkUser('export-race');
    const et = await createTestSessionToken(ex.id, ex.email);
    const e1 = await addPerson(et, 'Export One');
    const e2 = await addPerson(et, 'Export Two');
    const eg = (await call(groupsRoute.POST(req(et, { name: 'Export group', memberIds: [e1, e2] })))).body.id;
    const stable = (await call(momentsRoute.POST(req(et, { title: 'Keep in export', personIds: [e1, e2], groupIds: [eg] })))).body.id;
    await call(personRoute.DELETE(req(et), { params: { personId: e2 } })); // history snapshot on the stable Moment
    const mkDoomed = async (title: string) => (await call(momentsRoute.POST(req(et, { title, personIds: [e1], groupIds: [eg] })))).body.id as string;
    const exportNow = async () => { const r = await call(exportRoute.GET(req(et))); return { status: r.status, moments: r.body?.moments as any[] | undefined, thrown: r.body?.thrown }; };
    const stableOk = (ms: any[] | undefined) => !!ms && JSON.stringify(ms.find((m) => m.title === 'Keep in export')) === JSON.stringify({ title: 'Keep in export', description: null, activityId: null, groups: ['Export group'], people: ['Export One', 'Export Two'] });
    const wholeDoomed = (ms: any[], title: string) => JSON.stringify(ms.find((m) => m.title === title)) === JSON.stringify({ title, description: null, activityId: null, groups: ['Export group'], people: ['Export One'] });
    const del = (id: string) => call(momentRoute.DELETE(req(et), { params: { momentId: id } }));
    const detail = (id: string) => call(momentRoute.GET(req(et), { params: { momentId: id } }));
    /** Pause the export's first Moments read, 'before' it is sent or 'after' its rows return. */
    const pauseExport = (when: 'before' | 'after') => {
      const original = WebPool.prototype.query;
      let reached!: () => void; const atBarrier = new Promise<void>((r) => { reached = r; });
      let resume!: () => void; const gate = new Promise<void>((r) => { resume = r; });
      let armed = true;
      WebPool.prototype.query = function (this: any, sql: any, values?: any, ...rest: any[]) {
        if (armed && typeof sql === 'string' && /FROM "PlannedMoment"/.test(sql) && Array.isArray(values) && values[0] === ex.id) {
          armed = false;
          if (when === 'before') return (async () => { reached(); await gate; return original.call(this, sql, values, ...rest); })();
          return original.call(this, sql, values, ...rest).then(async (rows: any) => { reached(); await gate; return rows; });
        }
        return original.call(this, sql, values, ...rest);
      };
      const restore = () => { WebPool.prototype.query = original; resume(); };
      return { atBarrier: Promise.race([atBarrier, new Promise<void>((_, rej) => setTimeout(() => rej(new Error('export Moments read did not reach the barrier')), 5000))]), restore };
    };

    const baseline = await exportNow();
    check('9a0. baseline export 200 with the stable Moment and its history snapshot', baseline.status === 200 && stableOk(baseline.moments), baseline);

    // 9a. the exact 63015 interleaving: export has read the owner's Moments; the Moment is deleted
    // through the real DELETE route (200, then detail 404); export resumes.
    {
      const doomed = await mkDoomed('Delete during export');
      const p = pauseExport('after');
      let delStatus = 0, after = 0;
      const running = exportNow();
      try { await p.atBarrier; delStatus = (await del(doomed)).status; after = (await detail(doomed)).status; } finally { p.restore(); }
      const r = await running;
      check('9a. exact witness: delete (200, detail then 404) after the export read -> export still 200, nothing thrown, stable Moment + history intact',
        delStatus === 200 && after === 404 && r.status === 200 && !r.thrown && stableOk(r.moments), { delStatus, after, r });
      check('9a2. the concurrently deleted Moment is exported WHOLE from the snapshot (title, group and people), never partial or null',
        !!r.moments && wholeDoomed(r.moments, 'Delete during export') && r.moments.every((m) => m && typeof m.title === 'string' && Array.isArray(m.people) && Array.isArray(m.groups)), r.moments);
      const retry = await exportNow();
      check('9a3. the next export omits the deleted Moment and keeps the stable one', retry.status === 200 && stableOk(retry.moments) && !retry.moments!.some((m) => m.title === 'Delete during export'), retry);
    }
    // 9b. deletion BEFORE the export's read is issued -> absent, 200.
    {
      const doomed = await mkDoomed('Delete before read');
      const p = pauseExport('before');
      let delStatus = 0;
      const running = exportNow();
      try { await p.atBarrier; delStatus = (await del(doomed)).status; } finally { p.restore(); }
      const r = await running;
      check('9b. deletion before the export read -> 200, deleted Moment absent, stable Moment intact', delStatus === 200 && r.status === 200 && stableOk(r.moments) && !r.moments!.some((m) => m.title === 'Delete before read'), { delStatus, r });
    }
    // 9c. deletion IN PROGRESS (paused inside its transaction, Moment row locked and being deleted) while
    // the export runs: the export does not wait and sees the committed state; after commit it is gone.
    await installBarriers();
    try {
      const doomed = await mkDoomed('Delete in progress');
      const holder: PoolClient = await pool.connect();
      await holder.query('SELECT pg_advisory_lock($1)', [GATE_KEY]);
      await q('INSERT INTO mg3_gate (kind, id) VALUES ($1, $2)', ['moment-delete', doomed]);
      let released = false;
      const release = async () => { if (!released) { released = true; await holder.query('SELECT pg_advisory_unlock($1)', [GATE_KEY]); } };
      try {
        const deleting = del(doomed);
        const paused = (await waitForLockWait('advisory', /DELETE FROM "PlannedMoment"/, 8000)) !== null;
        const t0 = Date.now();
        const r = await exportNow();
        const ms = Date.now() - t0;
        check('9c. export during an in-flight deletion: 200 without waiting on the deletion; Moment still whole (uncommitted)', paused && r.status === 200 && stableOk(r.moments) && wholeDoomed(r.moments!, 'Delete in progress') && ms < 4000, { paused, status: r.status, ms });
        await release();
        const d = await deleting;
        const r2 = await exportNow();
        check('9c2. once the deletion commits (200), the next export omits it; no orphans', d.status === 200 && r2.status === 200 && stableOk(r2.moments) && !r2.moments!.some((m) => m.title === 'Delete in progress') && await orphans() === 0, { d: d.status, r2 });
      } finally {
        await release();
        holder.release();
        await q('DELETE FROM mg3_gate WHERE kind = $1', ['moment-delete']);
      }
    } finally {
      await removeBarriers();
    }
    // 9d. deletion AFTER the export.
    {
      const doomed = await mkDoomed('Delete after export');
      const r1 = await exportNow();
      const d = await del(doomed);
      const r2 = await exportNow();
      check('9d. deletion after export: first export has it whole, the next omits it', r1.status === 200 && wholeDoomed(r1.moments!, 'Delete after export') && d.status === 200 && r2.status === 200 && !r2.moments!.some((m) => m.title === 'Delete after export') && stableOk(r2.moments), { r1: r1.status, d: d.status, r2: r2.status });
    }
    // 9e. an unexpected database error in the Moments read is NOT suppressed.
    {
      const original = WebPool.prototype.query;
      WebPool.prototype.query = function (this: any, sql: any, values?: any, ...rest: any[]) {
        if (typeof sql === 'string' && /FROM "PlannedMoment"/.test(sql) && Array.isArray(values) && values[0] === ex.id) return Promise.reject(Object.assign(new Error('mg3r2 injected database failure'), { code: 'XX000' }));
        return original.call(this, sql, values, ...rest);
      };
      let r;
      try { r = await exportNow(); } finally { WebPool.prototype.query = original; }
      check('9e. an unexpected database error in the Moments read fails the export (not a silent partial 200)', r.status !== 200 && r.thrown === 'XX000', r);
    }
    // 9f. the formatter stays strict: a malformed row is an error, not silently skipped.
    {
      let threw = false;
      try { db.toPlannedMomentsExportPayload([null]); } catch { threw = true; }
      check('9f. toPlannedMomentsExportPayload throws on a malformed (null) row -- no silent suppression', threw);
    }
    // 9g. isolation: another account's export never sees these Moments.
    {
      const r = await call(exportRoute.GET(req(otherToken)));
      check('9g. the other account\'s export contains none of this account\'s Moments', r.status === 200 && !JSON.stringify(r.body?.moments ?? []).includes('export'), r.body?.moments);
    }
    // 9h. ordering and shape equal the per-Moment detail (snapshot names, removed included).
    {
      const r = await exportNow();
      const d = (await detail(stable)).body;
      check('9h. export people / groups equal the detail view\'s snapshot names in the same order', r.status === 200 && JSON.stringify(r.moments!.find((m) => m.title === 'Keep in export').people) === JSON.stringify(d.participants.map((x: any) => x.name)) && JSON.stringify(r.moments!.find((m) => m.title === 'Keep in export').groups) === JSON.stringify(d.groups.map((x: any) => x.name)), { r: r.moments, d });
    }
  }

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL MG-03 MOMENTS DB CHECKS PASSED' : 'SOME MG-03 MOMENTS DB CHECKS FAILED');
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => { await pool.end().catch(() => {}); process.exit(allPassed ? 0 : 1); });
