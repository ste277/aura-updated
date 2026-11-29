/**
 * AURA-MG-01-I1-R1 (63004) F3 -- My Groups case-insensitive uniqueness is
 * independent of the database's default collation. Creates two throwaway
 * PostgreSQL databases with the C locale (LC_COLLATE = LC_CTYPE = C, where
 * the default lower() folds ASCII only -- the 63003 reproduction):
 *
 *   1. FRESH path: an empty C database, the complete chain applied by
 *      `prisma migrate deploy`, then the real routes.
 *   2. POPULATED path: every migration before 0059 applied, realistic rows
 *      seeded (users, people with and without charts, special days, plans,
 *      a rhythm linked to a person), THEN 0059 applied; existing rows must
 *      be untouched and the new rules must hold.
 *
 * In-test negative controls: the pre-R1 index expression lower(name) must
 * ACCEPT Équipe / équipe on C, and the R1 expression lower(name COLLATE
 * "und-x-icu") must ACCEPT Σ / ς (the 63005 witness), proving this suite
 * detects both defects.
 *
 * R2 (63006): every Unicode 15.0.0 C+S simple case-fold mapping (1454) and
 * every unmapped code point (1,110,609) is evaluated by the database's own
 * public.people_group_name_key(), plus NFC, STRICT and catalog properties.
 *
 * Needs a role that may CREATE DATABASE (the CI service user does).
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/myGroupsCollationDb.test.ts
 */
import { Pool } from 'pg';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 700)}` : ''}`);
  if (!condition) allPassed = false;
}

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl) { console.error('DATABASE_URL is required'); process.exit(1); }
const urlFor = (dbName: string) => { const u = new URL(baseUrl!); u.pathname = `/${dbName}`; return u.toString(); };
const webDir = path.join(__dirname, '../apps/web');
const migrationsDir = path.join(webDir, 'prisma/migrations');
const stamp = Date.now();
const FRESH = `mg1_c_fresh_${stamp}`;
const POP = `mg1_c_pop_${stamp}`;

async function createCDatabase(admin: Pool, name: string) {
  await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C'`);
}

async function main() {
  const admin = new Pool({ connectionString: baseUrl });
  try {
    await createCDatabase(admin, FRESH);
    await createCDatabase(admin, POP);

    // ===================== 1. FRESH path =====================
    execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: webDir, env: { ...process.env, DATABASE_URL: urlFor(FRESH) }, stdio: 'pipe' });
    const fresh = new Pool({ connectionString: urlFor(FRESH) });
    const coll = (await fresh.query(`SELECT datcollate, datctype FROM pg_database WHERE datname = current_database()`)).rows[0];
    check('1a. fresh database really is C / C', coll.datcollate === 'C' && coll.datctype === 'C', coll);
    check('1b. the database default lower() is ASCII-only here (the 63003 precondition)', (await fresh.query(`SELECT lower('Équipe') AS l`)).rows[0].l === 'Équipe');
    check('1c. 0059 applied by prisma migrate deploy on C', (await fresh.query(`SELECT count(*)::int n FROM "_prisma_migrations" WHERE migration_name = '0059_people_groups' AND finished_at IS NOT NULL`)).rows[0].n === 1);

    // Negative control: the pre-R1 expression on C accepts the duplicate.
    await fresh.query(`CREATE TABLE mg1_nc (owner text, name text)`);
    await fresh.query(`CREATE UNIQUE INDEX mg1_nc_old ON mg1_nc (owner, lower(name))`);
    let ncAccepted = true;
    try { await fresh.query(`INSERT INTO mg1_nc VALUES ('o', 'Équipe'), ('o', 'équipe')`); } catch { ncAccepted = false; }
    check('1d. NEGATIVE CONTROL: the original lower(name) index accepts Équipe + équipe on C (the defect this suite must catch)', ncAccepted);
    await fresh.query(`DROP TABLE mg1_nc`);
    // R2 negative control: the R1 index (ICU root lowercasing) accepts Σ + ς.
    await fresh.query(`CREATE TABLE mg1_nc_r1 (owner text, name text)`);
    let r1Accepted = true;
    try {
      await fresh.query(`CREATE UNIQUE INDEX mg1_nc_r1_idx ON mg1_nc_r1 (owner, lower(name COLLATE "und-x-icu"))`);
      await fresh.query(`INSERT INTO mg1_nc_r1 VALUES ('o', 'Σ'), ('o', 'ς')`);
    } catch { r1Accepted = false; }
    let r2Refused = false;
    try {
      await fresh.query(`CREATE UNIQUE INDEX mg1_nc_r2_idx ON mg1_nc_r1 (owner, (public.people_group_name_key(name)) COLLATE "C")`);
    } catch (e: any) { r2Refused = e.code === '23505'; }
    check('1d2. NEGATIVE CONTROL (63005 witness): the R1 ICU lower() index accepts Σ + ς, while the R2 folded key refuses the same rows', r1Accepted && r2Refused, { r1Accepted, r2Refused });
    await fresh.query(`DROP TABLE mg1_nc_r1`);

    // R2: EVERY applicable Unicode 15.0.0 simple case-fold mapping, and EVERY
    // unmapped code point, evaluated by the database function itself.
    const foldGen = require('../apps/web/scripts/generate-people-group-name-fold.js');
    const mappings = JSON.stringify(foldGen.simpleCaseFoldMappings());
    const mapped = (await fresh.query(`
      WITH m AS (SELECT (e->>0)::int AS s, (e->>1)::int AS t FROM jsonb_array_elements($1::jsonb) e)
      SELECT count(*)::int AS n,
             count(*) FILTER (WHERE public.people_group_name_key(chr(s)) = pg_catalog.normalize(chr(t), 'NFC'))::int AS ok,
             count(*) FILTER (WHERE public.people_group_name_key(chr(s)) = public.people_group_name_key(chr(t)))::int AS same_as_target,
             count(*) FILTER (WHERE public.people_group_name_key(upper(chr(s) COLLATE "C") || 'x' || chr(s)) IS NULL)::int AS nulls
        FROM m`, [mappings])).rows[0];
    check('1l. all 1454 C+S mappings: key(source) = NFC(target) and key(source) = key(target), in the database', mapped.n === 1454 && mapped.ok === 1454 && mapped.same_as_target === 1454 && mapped.nulls === 0, mapped);
    const unmapped = (await fresh.query(`
      WITH m AS (SELECT (e->>0)::int AS s FROM jsonb_array_elements($1::jsonb) e)
      SELECT count(*)::int AS n,
             count(*) FILTER (WHERE public.people_group_name_key(chr(cp)) = pg_catalog.normalize(chr(cp), 'NFC'))::int AS ok
        FROM generate_series(1, 1114111) cp
       WHERE cp NOT BETWEEN 55296 AND 57343 AND cp NOT IN (SELECT s FROM m)`, [mappings])).rows[0];
    check('1m. every one of the 1,110,609 unmapped code points (all planes, surrogates excluded) is left unchanged apart from NFC', unmapped.n === 1110609 && unmapped.ok === 1110609, unmapped);
    const nfc = (await fresh.query(`SELECT public.people_group_name_key('E' || chr(769) || 'QUIPE') = public.people_group_name_key('équipe') AS decomposed,
                                           public.people_group_name_key(chr(8491)) = 'å' AS angstrom_singleton,
                                           public.people_group_name_key(pg_catalog.normalize('Α' || chr(837), 'NFC')) = public.people_group_name_key('ᾳ') AS ypogegrammeni,
                                           public.people_group_name_key('ΣΊΓΜΑ') = public.people_group_name_key('σίγμα') AND public.people_group_name_key('σίγμα') = public.people_group_name_key('ςίγμα') AS sigma,
                                           public.people_group_name_key('Straße') <> public.people_group_name_key('STRASSE') AS sharp_s_distinct,
                                           public.people_group_name_key('Équipe') <> public.people_group_name_key('Equipe') AS accent_distinct,
                                           public.people_group_name_key(NULL) IS NULL AS strict`)).rows[0];
    check('1n. key is NFC after folding (decomposed input, U+212B Angstrom singleton, stored-NFC Α+ypogegrammeni = ᾳ); Σ/σ/ς one key; ß/ss and accents distinct; STRICT',
      Object.values(nfc).every((v) => v === true), nfc);
    const fnRow = (await fresh.query(`SELECT p.provolatile, p.proparallel, p.proisstrict, n.nspname, p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql') AS is_sql
                                         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'people_group_name_key'`)).rows;
    check('1o. one function, public.people_group_name_key: SQL, IMMUTABLE, PARALLEL SAFE, STRICT', fnRow.length === 1 && fnRow[0].provolatile === 'i' && fnRow[0].proparallel === 's' && fnRow[0].proisstrict === true && fnRow[0].nspname === 'public' && fnRow[0].is_sql === true, fnRow);
    const icu = (await fresh.query(`SELECT count(*)::int n FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                                      WHERE c.relname = 'PeopleGroup_owner_name_ci_key' AND EXISTS (SELECT 1 FROM unnest(i.indcollation) coll WHERE coll IN (SELECT oid FROM pg_collation WHERE collprovider = 'i'))`)).rows[0].n;
    const idxColl = (await fresh.query(`SELECT array_agg(coalesce(cl.collname::text, '-') ORDER BY k.ord)::text[] AS c FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
                                       CROSS JOIN LATERAL unnest(i.indcollation) WITH ORDINALITY k(coll, ord) LEFT JOIN pg_collation cl ON cl.oid = k.coll
                                      WHERE c.relname = 'PeopleGroup_owner_name_ci_key'`)).rows[0].c;
    check('1p. the unique index uses no ICU collation; its key column is COLLATE "C"', icu === 0 && Array.isArray(idxColl) && idxColl[1] === 'C', { icu, idxColl });

    // Real routes against the fresh C database (modules read DATABASE_URL at load).
    process.env.DATABASE_URL = urlFor(FRESH);
    process.env.AURA_MY_GROUPS_ENABLED = '1';
    process.env.AURA_MY_PEOPLE_ENABLED = '1';
    const { createTestSessionToken, TEST_SESSION_COOKIE } = require('./authSessionTestSupport');
    const db = require('../apps/web/lib/db');
    const groupsRoute = require('../apps/web/app/api/groups/route');
    const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
    const req = (as: string, body?: unknown): any => ({ cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE ? { value: as } : undefined) }, json: async () => body, headers: new Headers(), nextUrl: new URL('http://localhost/') });
    const call = async (p: Promise<Response>) => { try { const r = await p; return { status: r.status, body: await r.json().catch(() => null) }; } catch (e: any) { return { status: 500, body: String(e?.code ?? e) }; } };
    const user = await db.upsertUserByEmail({ email: `c-${stamp}@mg1.aura.local`, cityName: 'T', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
    const other = await db.upsertUserByEmail({ email: `c-${stamp}-o@mg1.aura.local`, cityName: 'T', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
    const t = await createTestSessionToken(user.id, user.email);
    const ot = await createTestSessionToken(other.id, other.email);
    const post = (name: string, as = t) => call(groupsRoute.POST(req(as, { name })));
    const first = await post('Équipe');
    const variants = await Promise.all(['équipe', 'ÉQUIPE', 'Équipe', 'éQUIPE'].map((n) => post(n)));
    check('1e. C collation, real API: Équipe 201 then équipe / ÉQUIPE / decomposed / éQUIPE all 409',
      first.status === 201 && variants.every((r) => r.status === 409), [first.status, variants.map((r) => r.status)]);
    const pairs: Array<[string, string]> = [['Семья', 'СЕМЬЯ'], ['Οικογένεια', 'ΟΙΚΟΓΈΝΕΙΑ'], ['Ağabeyler', 'AĞABEYLER'], ['Family', 'FAMILY']];
    const pr: unknown[] = [];
    let ok = true;
    for (const [a, b] of pairs) { const ra = await post(a); const rb = await post(b); pr.push([a, ra.status, rb.status]); ok &&= ra.status === 201 && rb.status === 409; }
    check('1f. C collation: Cyrillic, Greek, Turkish and ASCII case variants collide', ok, pr);
    check('1g. C collation: accents stay significant (Equipe is a different name) and the display name is kept',
      (await post('Equipe')).status === 201 && (await fresh.query(`SELECT name FROM "PeopleGroup" WHERE id = $1`, [first.body.id])).rows[0].name === 'Équipe');
    check('1h. C collation: account-scoped (another owner may use équipe)', (await post('équipe', ot)).status === 201);
    const sig = [await post('Σ'), await post('ς'), await post('σ')];
    check('1h2. C collation, real API: the 63005 witness Σ / ς / σ -> 201, 409, 409', JSON.stringify(sig.map((r) => r.status)) === '[201,409,409]', sig.map((r) => r.status));
    const burst = await Promise.all(['Ñandú', 'ñandú', 'ÑANDÚ', 'ñANDÚ'].map((n) => post(n)));
    check('1i. C collation: 4 concurrent creates of case variants -> exactly one 201', burst.filter((r) => r.status === 201).length === 1 && burst.filter((r) => r.status === 409).length === 3, burst.map((r) => r.status));
    const ga = (await post('Race A')).body.id;
    const gb = (await post('Race B')).body.id;
    const renames = await Promise.all([
      call(groupRoute.PATCH(req(t, { name: 'Ölçek' }), { params: { groupId: ga } })),
      call(groupRoute.PATCH(req(t, { name: 'öLÇEK' }), { params: { groupId: gb } })),
    ]);
    check('1j. C collation: 2 concurrent renames to case variants -> one 200, one 409', renames.filter((r) => r.status === 200).length === 1 && renames.filter((r) => r.status === 409).length === 1, renames.map((r) => r.status));
    let sqlDup = '';
    try { await fresh.query(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'ÉqUiPe')`, [user.id]); } catch (e: any) { sqlDup = `${e.code}:${e.constraint}`; }
    check('1k. C collation: direct SQL duplicate refused by the database index', sqlDup === '23505:PeopleGroup_owner_name_ci_key', sqlDup);
    await fresh.end();

    // ===================== 2. POPULATED path =====================
    const pop = new Pool({ connectionString: urlFor(POP) });
    const dirs = fs.readdirSync(migrationsDir).filter((d) => /^\d{4}_/.test(d)).sort();
    const before0059 = dirs.filter((d) => d < '0059');
    for (const d of before0059) await pop.query(fs.readFileSync(path.join(migrationsDir, d, 'migration.sql'), 'utf8'));
    const hasGroups = (await pop.query(`SELECT to_regclass('"PeopleGroup"') AS r`)).rows[0].r;
    check('2a. populated path starts at the last migration before 0059 (no My Groups tables yet)', hasGroups === null && before0059[before0059.length - 1] === '0058_my_people_relationship_rhythms', before0059.slice(-2));
    // Seed realistic existing data, including non-ASCII names.
    const u1 = 'aaaaaaaa-0000-4000-8000-000000000001';
    const u2 = 'aaaaaaaa-0000-4000-8000-000000000002';
    await pop.query(`INSERT INTO "User" (id, email, "cityName", latitude, longitude) VALUES ($1, 'p1@mg1.aura.local', 'Chennai', 13.08, 80.27), ($2, 'p2@mg1.aura.local', 'Paris', 48.85, 2.35)`, [u1, u2]);
    const p1 = 'bbbbbbbb-0000-4000-8000-000000000001';
    const p2 = 'bbbbbbbb-0000-4000-8000-000000000002';
    const p3 = 'bbbbbbbb-0000-4000-8000-000000000003';
    await pop.query(`INSERT INTO "SavedPerson" (id, "ownerUserId", name, "relationshipType", "updatedAt") VALUES ($1, $4, 'Amma', 'FAMILY', now()), ($2, $4, 'Éloïse', 'FRIEND', now()), ($3, $5, 'Ravi', 'FRIEND', now())`, [p1, p2, p3, u1, u2]);
    await pop.query(`INSERT INTO "SavedPerson" (id, "ownerUserId", name, "relationshipType", "birthDate", "birthTime", "birthTimezone", "updatedAt") VALUES ('bbbbbbbb-0000-4000-8000-000000000004', $1, 'Priya', 'PARTNER', '1990-01-01', '06:30', 'Asia/Kolkata', now())`, [u1]);
    await pop.query(`INSERT INTO "PersonOccasion" (id, "ownerUserId", "savedPersonId", kind, month, day) VALUES ('cccccccc-0000-4000-8000-000000000001', $1, $2, 'BIRTHDAY', 2, 29)`, [u1, p1]);
    await pop.query(`INSERT INTO "PlannedActivity" (id, "userId", title, "plannedStartAt", "plannedEndAt", "durationMinutes", "windowType", "savedPersonId", "updatedAt")
                     VALUES ('dddddddd-0000-4000-8000-000000000001', $1, 'Dinner with Éloïse', now() + interval '1 day', now() + interval '1 day 2 hours', 120, 'NEUTRAL', $2, now())`, [u1, p2]);
    const fingerprint = async () => JSON.stringify(await Promise.all(['User', 'SavedPerson', 'PersonOccasion', 'PlannedActivity'].map(async (tbl) => (await pop.query(`SELECT * FROM "${tbl}" ORDER BY id`)).rows)));
    const before = await fingerprint();
    await pop.query(fs.readFileSync(path.join(migrationsDir, '0059_people_groups', 'migration.sql'), 'utf8'));
    check('2b. 0059 applies on a populated C database and leaves every existing row unchanged', (await fingerprint()) === before);
    await pop.query(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name, kind) VALUES ('eeeeeeee-0000-4000-8000-000000000001', $1, 'Équipe', 'FRIENDS')`, [u1]);
    await pop.query(`INSERT INTO "PeopleGroupMember" ("ownerUserId", "groupId", "savedPersonId") VALUES ($1, 'eeeeeeee-0000-4000-8000-000000000001', $2)`, [u1, p2]);
    const sqlErr = async (text: string, values: unknown[]) => { try { await pop.query(text, values); return null; } catch (e: any) { return `${e.code}:${e.constraint}`; } };
    check('2c. populated C database: case duplicate, non-NFC name and cross-account membership are all refused by SQL', [
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'équipe')`, [u1]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'ÉQUIPE')`, [u1]),
      await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, $2)`, [u1, 'Équipe 2']),
      await sqlErr(`INSERT INTO "PeopleGroupMember" ("ownerUserId", "groupId", "savedPersonId") VALUES ($1, 'eeeeeeee-0000-4000-8000-000000000001', $2)`, [u1, p3]),
    ].join(',') === '23505:PeopleGroup_owner_name_ci_key,23505:PeopleGroup_owner_name_ci_key,23514:PeopleGroup_name_nfc_check,23503:PeopleGroupMember_person_owner_fkey');
    check('2d. populated C database: another account may still use équipe', (await sqlErr(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) VALUES (gen_random_uuid()::text, $1, 'équipe')`, [u2])) === null);
    await pop.query(`DELETE FROM "User" WHERE id = $1`, [u1]);
    const left = (await pop.query(`SELECT (SELECT count(*) FROM "PeopleGroup" WHERE "ownerUserId" = $1)::int g, (SELECT count(*) FROM "PeopleGroupMember" WHERE "ownerUserId" = $1)::int m, (SELECT count(*) FROM "SavedPerson" WHERE "ownerUserId" = $1)::int p`, [u1])).rows[0];
    check('2e. populated C database: deleting the account removes its groups, memberships and people', left.g === 0 && left.m === 0 && left.p === 0, left);
    await pop.end();
  } finally {
    // lib/db's own pool (used by the real routes above) keeps idle
    // connections to FRESH until pg's idle timeout (10 s). Wait for them to
    // close instead of terminating them (a forced drop would surface as an
    // unhandled pool error after the checks ran).
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline && (await admin.query(`SELECT count(*)::int n FROM pg_stat_activity WHERE datname = ANY($1::text[])`, [[FRESH, POP]])).rows[0].n > 0) {
      await new Promise((r) => setTimeout(r, 250));
    }
    for (const name of [FRESH, POP]) await admin.query(`DROP DATABASE IF EXISTS "${name}"`).catch((e) => console.log(`(cleanup) could not drop ${name}: ${e.code}`));
    await admin.end();
  }
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(() => {
    console.log(`\n${count} checks`);
    console.log(allPassed ? 'ALL MG-01-I1-R1 MY GROUPS COLLATION DB CHECKS PASSED' : 'SOME MG-01-I1-R1 MY GROUPS COLLATION DB CHECKS FAILED');
    process.exit(allPassed ? 0 : 1);
  });
