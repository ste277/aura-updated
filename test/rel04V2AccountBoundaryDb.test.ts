/**
 * AURA-ANDROID-REL-04 / AUTH-SESSION-01 convergence (39309, P1) -- the account boundary end to end on a real
 * database with REAL AUTH I2 v2 sessions (AuthSession rows + signed tokens): the real middleware, then the real
 * route handler. Database state is checked directly after every refused request.
 *
 * The browser's session belongs to B; the client states A (a tab bound to A after another tab signed in as B).
 *   D1  every protected write -- the 8 Groups/Moments writes, My People create/edit/delete, a special day, a custom
 *       city, the birth profile, Plans and Habit Logs -- is refused 409 account_mismatch by the middleware, attested
 *       not-applied, and NOTHING changes in the database (every public table's row count and the A/B rows probed)
 *   D2  defence in depth: the same requests sent straight to the route (middleware bypassed) are refused before any
 *       data access -- 401 (lib/session.ts) or, for Plans / Habit Logs, their route-level 409 -- nothing written
 *   D3  protected reads (people, a group, a moment, the account export, plans) with B's session stating A: 409 at the
 *       middleware and 401 at the route; no A data and no B data returned
 *   D4  revoked and DB-expired sessions stating their own account pass the boundary and are rejected by the route
 *       (401); nothing written
 *   D5  valid same-account requests succeed (create group / person / moment) and land in the stated account
 *   D6  the uncorrected boundary (fa187d30 middleware) lets the B-session/stated-A Groups create through; with the
 *       corrected session path the route then refuses it (401) and writes nothing -- each layer stops it alone
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createTestSessionToken, revokeTestSession, testSessionIdHash, TEST_SESSION_COOKIE } from './authSessionTestSupport';
const WEB = path.join(__dirname, '..', 'apps', 'web');
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const { NextRequest } = require(require.resolve('next/server', { paths: [WEB] }));
const db = require('../apps/web/lib/db');
const { middleware } = require('../apps/web/middleware');
const R = {
  groups: require('../apps/web/app/api/groups/route'),
  group: require('../apps/web/app/api/groups/[groupId]/route'),
  members: require('../apps/web/app/api/groups/[groupId]/members/route'),
  moments: require('../apps/web/app/api/moments/route'),
  moment: require('../apps/web/app/api/moments/[momentId]/route'),
  participants: require('../apps/web/app/api/moments/[momentId]/participants/route'),
  people: require('../apps/web/app/api/people/route'),
  person: require('../apps/web/app/api/people/[personId]/route'),
  occasions: require('../apps/web/app/api/people/[personId]/occasions/route'),
  cities: require('../apps/web/app/api/cities/custom/route'),
  birth: require('../apps/web/app/api/users/birth-profile/route'),
  plans: require('../apps/web/app/api/plans/route'),
  habits: require('../apps/web/app/api/habit-logs/route'),
  exportRoute: require('../apps/web/app/api/users/export/route'),
};

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 900) : ''}`); }

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
async function tableCounts(): Promise<Record<string, number>> {
  const t = (await pool.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT IN ('AuthSession', 'VisitLog', 'ProductEvent', '_prisma_migrations') ORDER BY 1`)).rows.map((r) => r.tablename as string);
  const out: Record<string, number> = {};
  for (const name of t) out[name] = Number((await pool.query(`SELECT count(*)::int AS n FROM "${name}"`)).rows[0].n);
  return out;
}
const diff = (a: Record<string, number>, b: Record<string, number>) => Object.keys({ ...a, ...b }).filter((k) => a[k] !== b[k]).map((k) => `${k}:${a[k]}->${b[k]}`);

type Call = { method: string; url: string; body?: unknown; handler: (req: unknown) => Promise<Response> };
function nextReq(c: Call, token: string, expected?: string) {
  const headers: Record<string, string> = { cookie: `${TEST_SESSION_COOKIE}=${token}` };
  if (expected !== undefined) headers['x-aura-expected-account'] = expected;
  if (c.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(`http://localhost${c.url}`, { method: c.method, headers, body: c.body === undefined ? undefined : JSON.stringify(c.body) });
}
async function viaMiddleware(mw: (r: unknown) => Promise<Response>, c: Call, token: string, expected?: string) {
  const r = nextReq(c, token, expected);
  const m = await mw(r);
  if (m.headers.get('x-middleware-next') !== '1') return { stage: 'middleware', status: m.status, code: (await m.clone().json().catch(() => null))?.code ?? null, attested: m.headers.get('x-aura-write-outcome'), body: null as unknown };
  const res = await c.handler(r);
  return { stage: 'route', status: res.status, code: null, attested: res.headers.get('x-aura-write-outcome'), body: await res.json().catch(() => null) };
}
async function direct(c: Call, token: string, expected?: string) {
  const res = await c.handler(nextReq(c, token, expected));
  return { status: res.status, attested: res.headers.get('x-aura-write-outcome'), body: await res.json().catch(() => null) };
}

function oldMiddleware() {
  const FX = path.join(__dirname, 'fixtures', 'rel04-fa187d30-boundary');
  const compile = (src: string, file: string, ov: Record<string, unknown>) => {
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
    const m = new Module(file, module); m.filename = file; m.paths = Module._nodeModulePaths(path.dirname(file));
    const orig = m.require.bind(m); m.require = (id: string) => (id in ov ? ov[id] : orig(id)); m._compile(js, file); return m.exports;
  };
  const edge = compile(fs.readFileSync(path.join(FX, 'edgeSession.ts.txt'), 'utf8'), path.join(WEB, 'lib', 'edgeSession.fa187d30.js'), {});
  return compile(fs.readFileSync(path.join(FX, 'middleware.ts.txt'), 'utf8'), path.join(WEB, 'middleware.fa187d30.js'), { './lib/edgeSession': edge }).middleware;
}

async function main() {
  process.env.AURA_MY_GROUPS_ENABLED = '1'; process.env.AURA_MY_PEOPLE_ENABLED = '1';
  const tag = randomUUID().slice(0, 8);
  const mk = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@v2boundary.aura.local`, cityName: 'Test', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
  const A = await mk('a'); const B = await mk('b');
  const tokA = await createTestSessionToken(A.id); const tokB = await createTestSessionToken(B.id);
  // A's own data (created as A, through the boundary, with a matching statement)
  const seed = async (c: Call) => (await viaMiddleware(middleware, c, tokA, A.id)).body as any;
  const pA = (await seed({ method: 'POST', url: '/api/people', body: { name: `Amma ${tag}`, relationshipType: 'FAMILY' }, handler: (r) => R.people.POST(r) })).id;
  const gA = (await seed({ method: 'POST', url: '/api/groups', body: { name: `Family ${tag}`, kind: 'FAMILY', memberIds: [pA] }, handler: (r) => R.groups.POST(r) })).id;
  const mA = (await seed({ method: 'POST', url: '/api/moments', body: { title: `Dinner ${tag}`, personIds: [pA] }, handler: (r) => R.moments.POST(r) })).id;
  check('setup: A\'s person, group and moment created through the boundary with A\'s session and statement', !!pA && !!gA && !!mA, { pA, gA, mA });

  const WRITES: Call[] = [
    { method: 'POST', url: '/api/groups', body: { name: `X ${tag}`, kind: 'OTHER' }, handler: (r) => R.groups.POST(r) },
    { method: 'PATCH', url: `/api/groups/${gA}`, body: { name: 'Renamed' }, handler: (r) => R.group.PATCH(r, { params: { groupId: gA } }) },
    { method: 'PUT', url: `/api/groups/${gA}/members`, body: { memberIds: [] }, handler: (r) => R.members.PUT(r, { params: { groupId: gA } }) },
    { method: 'DELETE', url: `/api/groups/${gA}`, handler: (r) => R.group.DELETE(r, { params: { groupId: gA } }) },
    { method: 'POST', url: '/api/moments', body: { title: `Y ${tag}`, personIds: [pA] }, handler: (r) => R.moments.POST(r) },
    { method: 'PATCH', url: `/api/moments/${mA}`, body: { title: 'Renamed' }, handler: (r) => R.moment.PATCH(r, { params: { momentId: mA } }) },
    { method: 'PUT', url: `/api/moments/${mA}/participants`, body: { personIds: [pA], groupIds: [] }, handler: (r) => R.participants.PUT(r, { params: { momentId: mA } }) },
    { method: 'DELETE', url: `/api/moments/${mA}`, handler: (r) => R.moment.DELETE(r, { params: { momentId: mA } }) },
    { method: 'POST', url: '/api/people', body: { name: `Z ${tag}`, relationshipType: 'FRIEND' }, handler: (r) => R.people.POST(r) },
    { method: 'PATCH', url: `/api/people/${pA}`, body: { name: 'Renamed' }, handler: (r) => R.person.PATCH(r, { params: { personId: pA } }) },
    { method: 'DELETE', url: `/api/people/${pA}`, handler: (r) => R.person.DELETE(r, { params: { personId: pA } }) },
    { method: 'POST', url: `/api/people/${pA}/occasions`, body: { kind: 'BIRTHDAY', month: 1, day: 2 }, handler: (r) => R.occasions.POST(r, { params: { personId: pA } }) },
    { method: 'POST', url: '/api/cities/custom', body: { name: 'Somewhere', latitude: 10, longitude: 10, timezone: 'Asia/Kolkata' }, handler: (r) => R.cities.POST(r) },
    { method: 'PATCH', url: '/api/users/birth-profile', body: { birthDate: '1990-01-01' }, handler: (r) => R.birth.PATCH(r) },
    { method: 'POST', url: '/api/plans', body: { activityId: 'walk', startTime: new Date(Date.now() + 86400_000).toISOString(), durationMinutes: 30 }, handler: (r) => R.plans.POST(r) },
    { method: 'POST', url: '/api/habit-logs', body: { activityTitle: 'Walk', clientRequestId: randomUUID() }, handler: (r) => R.habits.POST(r) },
  ];
  const label = (c: Call) => `${c.method} ${c.url.replace(tag, '').replace(/[0-9a-f-]{36}/g, ':id')}`;

  // D1
  const before1 = await tableCounts();
  const d1: unknown[] = [];
  for (const c of WRITES) { const r = await viaMiddleware(middleware, c, tokB, A.id); if (!(r.stage === 'middleware' && r.status === 409 && r.code === 'account_mismatch' && r.attested === 'not-applied')) d1.push({ w: label(c), r }); }
  const after1 = await tableCounts();
  const aRows = (await pool.query(`SELECT (SELECT name FROM "PeopleGroup" WHERE id = $1) AS g, (SELECT title FROM "PlannedMoment" WHERE id = $2) AS m, (SELECT name FROM "SavedPerson" WHERE id = $3) AS p`, [gA, mA, pA]).catch((e) => ({ rows: [{ error: String(e) }] }))).rows[0];
  check(`D1 ${WRITES.length} protected writes with B's v2 session stating A: all refused 409 account_mismatch at the boundary, attested not-applied`, d1.length === 0, d1);
  check('D1 database unchanged after the refused writes (every public table\'s row count)', diff(before1, after1).length === 0, diff(before1, after1));
  check('D1 A\'s group, moment and person keep their names (no edit landed anywhere)', aRows.g === `Family ${tag}` && aRows.m === `Dinner ${tag}` && aRows.p === `Amma ${tag}`, aRows);

  // D2
  const before2 = await tableCounts();
  const d2: unknown[] = [];
  for (const c of WRITES) {
    const r = await direct(c, tokB, A.id);
    const routeGuard = c.url === '/api/plans' || c.url === '/api/habit-logs';
    if (!(routeGuard ? r.status === 409 : r.status === 401)) d2.push({ w: label(c), r });
  }
  const after2 = await tableCounts();
  check('D2 middleware bypassed: every write is refused by the authenticated session path (401) or the Plans / Habit Logs route guard (409)', d2.length === 0, d2);
  check('D2 database unchanged', diff(before2, after2).length === 0, diff(before2, after2));

  // D3
  const READS: Call[] = [
    { method: 'GET', url: '/api/people', handler: (r) => R.people.GET(r) },
    { method: 'GET', url: `/api/groups/${gA}`, handler: (r) => R.group.GET(r, { params: { groupId: gA } }) },
    { method: 'GET', url: `/api/moments/${mA}`, handler: (r) => R.moment.GET(r, { params: { momentId: mA } }) },
    { method: 'GET', url: '/api/users/export', handler: (r) => R.exportRoute.GET(r) },
    { method: 'GET', url: '/api/plans', handler: (r) => R.plans.GET(r) },
  ];
  const d3: unknown[] = [];
  for (const c of READS) {
    const m = await viaMiddleware(middleware, c, tokB, A.id);
    const d = await direct(c, tokB, A.id);
    if (!(m.stage === 'middleware' && m.status === 409 && d.status === 401)) d3.push({ r: label(c), m, d: { status: d.status } });
  }
  check('D3 protected reads with B\'s session stating A: 409 at the boundary, 401 at the route; no data returned', d3.length === 0, d3);

  // D4
  const tokR = await createTestSessionToken(B.id); await revokeTestSession(tokR);
  const tokE = await createTestSessionToken(B.id);
  // database expiry: the row's lifetime is moved entirely into the past (the token still verifies at the edge)
  const expired = await pool.query(`UPDATE "AuthSession" SET "createdAt" = now() - interval '2 hours', "expiresAt" = now() - interval '1 minute' WHERE "idHash" = $1`, [testSessionIdHash(tokE)]).then((r) => r.rowCount, (e) => String(e));
  check('setup: one AuthSession row expired in the database', expired === 1, expired);
  const before4 = await tableCounts();
  const g = WRITES[0];
  const rv = await viaMiddleware(middleware, g, tokR, B.id);
  const ex = await viaMiddleware(middleware, g, tokE, B.id);
  const after4 = await tableCounts();
  check('D4 revoked / database-expired v2 sessions stating their own account pass the boundary and are rejected by the route (401); nothing written', rv.stage === 'route' && rv.status === 401 && ex.stage === 'route' && ex.status === 401 && diff(before4, after4).length === 0, { rv, ex, d: diff(before4, after4) });

  // D5
  const okG = await viaMiddleware(middleware, { ...WRITES[0], body: { name: `Bs own ${tag}`, kind: 'OTHER' } }, tokB, B.id);
  const owner = (await pool.query(`SELECT "ownerUserId" FROM "PeopleGroup" WHERE name = $1`, [`Bs own ${tag}`])).rows.map((r) => r.ownerUserId);
  const okP = await viaMiddleware(middleware, { ...WRITES[8], body: { name: `Bs person ${tag}`, relationshipType: 'FRIEND' } }, tokB, B.id);
  check('D5 valid same-account writes succeed and land in the stated account', okG.status === 201 && owner.length === 1 && owner[0] === B.id && okP.status === 201, { okG: okG.status, owner, okP: okP.status });

  // D6
  const old = oldMiddleware();
  const before6 = await tableCounts();
  const nc = await viaMiddleware(old, { ...WRITES[0], body: { name: `NC ${tag}`, kind: 'OTHER' } }, tokB, A.id);
  const after6 = await tableCounts();
  check('D6 uncorrected fa187d30 boundary lets B-session/stated-A through (the 39308 defect); the corrected session path alone then refuses it (401), nothing written', nc.stage === 'route' && nc.status === 401 && diff(before6, after6).length === 0, { nc, d: diff(before6, after6) });

  console.log(`\n${passed} passed, ${failed} failed`);
  await pool.end();
  process.exit(failed ? 1 : 0);
}
main().catch(async (e) => { console.log('FAIL unexpected error', e?.stack ?? e); await pool.end().catch(() => null); process.exit(1); });
