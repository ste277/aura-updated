/**
 * AURA-AUTH-SESSION-01-I2 -- the server side of the Moments / Groups write-outcome contract
 * (lib/writeOutcomeContract.ts), against the real routes and a real database:
 *
 *   A  every documented rejection of every write route carries X-Aura-Write-Outcome: not-applied
 *      AND the database is unchanged (the attestation is true);
 *   B  2xx answers are never attested, and the records the routes really return pass the client's
 *      complete record validators (nullable / optional fields included);
 *   C  source: in the eight write handlers every non-2xx return except 500 and the session-outage 503
 *      (left in the form the AUTH coverage guard pins) is attested, a 500 never is, and no 500 body claims "Nothing was changed".
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { isAttestedRejection, isGroupList, isGroupRecord, isMomentList, isMomentRecord, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';
const db = require('../apps/web/lib/db');
const momentsRoute = require('../apps/web/app/api/moments/route');
const momentRoute = require('../apps/web/app/api/moments/[momentId]/route');
const participantsRoute = require('../apps/web/app/api/moments/[momentId]/participants/route');
const groupsRoute = require('../apps/web/app/api/groups/route');
const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
const membersRoute = require('../apps/web/app/api/groups/[groupId]/members/route');
const peopleRoute = require('../apps/web/app/api/people/route');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = (text: string, values?: unknown[]) => pool.query(text, values);
const req = (as: string | null, body?: unknown): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && as ? { value: as } : undefined) },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: new Headers(),
  nextUrl: new URL('http://localhost/'),
});
type Res = { status: number; body: any; headers: Headers };
const call = async (p: Promise<Response>): Promise<Res> => {
  const r = await p;
  const t = await r.text();
  let b: any = null;
  try { b = JSON.parse(t); } catch { b = t; }
  return { status: r.status, body: b, headers: r.headers };
};
const on = () => { process.env.AURA_MY_GROUPS_ENABLED = '1'; process.env.AURA_MY_PEOPLE_ENABLED = '1'; };
const off = () => { delete process.env.AURA_MY_GROUPS_ENABLED; };

async function snapshot(ownerUserId: string): Promise<string> {
  const rows = await Promise.all([
    q(`SELECT id, title, description, "activityId", "updatedAt" FROM "PlannedMoment" WHERE "ownerUserId" = $1 ORDER BY id`, [ownerUserId]),
    q(`SELECT id, "plannedMomentId", "savedPersonId", "displayNameSnapshot" FROM "PlannedMomentPerson" WHERE "ownerUserId" = $1 ORDER BY id`, [ownerUserId]),
    q(`SELECT id, "plannedMomentId", "peopleGroupId", "groupNameSnapshot" FROM "PlannedMomentGroup" WHERE "ownerUserId" = $1 ORDER BY id`, [ownerUserId]),
    q(`SELECT id, name, kind, "updatedAt" FROM "PeopleGroup" WHERE "ownerUserId" = $1 ORDER BY id`, [ownerUserId]),
    q(`SELECT "groupId", "savedPersonId" FROM "PeopleGroupMember" WHERE "ownerUserId" = $1 ORDER BY 1, 2`, [ownerUserId]),
  ]);
  return JSON.stringify(rows.map((r) => r.rows));
}

async function main() {
  const tag = `wo-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@wo.aura.local`, cityName: 'Test', latitude: 0, longitude: 0, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);
  on();
  const addPerson = async (as: string, name: string) => (await call(peopleRoute.POST(req(as, { name, relationshipType: 'FRIEND' })))).body.id as string;
  const p1 = await addPerson(token, 'Asha');
  const p2 = await addPerson(token, 'Ben');
  const foreignPerson = await addPerson(otherToken, 'Zed');

  // ---- B: confirmed successes are never attested; real records pass the client validators
  const g = await call(groupsRoute.POST(req(token, { name: 'Family', kind: 'FAMILY', memberIds: [p1] })));
  check('B group create 201, not attested', g.status === 201 && g.headers.get(WRITE_OUTCOME_HEADER) === null, g);
  check('B group create record passes isGroupRecord', isGroupRecord(g.body), g.body);
  const empty = await call(groupsRoute.POST(req(token, { name: 'Empty', kind: 'OTHER' })));
  check('B empty group record passes isGroupRecord', empty.status === 201 && isGroupRecord(empty.body), empty.body);
  const gid = g.body.id as string;
  const m = await call(momentsRoute.POST(req(token, { title: 'Dinner', personIds: [p1], groupIds: [gid] })));
  check('B moment create 201, not attested', m.status === 201 && m.headers.get(WRITE_OUTCOME_HEADER) === null, m);
  check('B moment record (null description/activityId) passes isMomentRecord', isMomentRecord(m.body) && m.body.description === null, m.body);
  const mid = m.body.id as string;
  const mp = await call(momentRoute.PATCH(req(token, { description: 'Bring snacks', activityId: m.body.activityId }), { params: { momentId: mid } }));
  check('B moment PATCH record passes isMomentRecord', mp.status === 200 && isMomentRecord(mp.body), mp);
  const gp = await call(groupRoute.PATCH(req(token, { name: 'Whole family' }), { params: { groupId: gid } }));
  check('B group PATCH record passes isGroupRecord', gp.status === 200 && isGroupRecord(gp.body), gp);
  const gm = await call(membersRoute.PUT(req(token, { memberIds: [p1, p2] }), { params: { groupId: gid } }));
  check('B group members PUT record passes isGroupRecord', gm.status === 200 && isGroupRecord(gm.body), gm);
  const mpu = await call(participantsRoute.PUT(req(token, { personIds: [p1, p2], groupIds: [gid] }), { params: { momentId: mid } }));
  check('B moment participants PUT record passes isMomentRecord', mpu.status === 200 && isMomentRecord(mpu.body), mpu);
  // History rows (removed person): personId null, removed true -- a legitimate nullable field.
  const gone = await addPerson(token, 'Gone');
  const mh = await call(momentsRoute.POST(req(token, { title: 'History', personIds: [p1, gone] })));
  await db.deleteSavedPerson(user.id, gone);
  const mhGet = await call(momentRoute.GET(req(token), { params: { momentId: mh.body.id } }));
  const hasHistory = Array.isArray(mhGet.body?.participants) && mhGet.body.participants.some((p: any) => p.personId === null && p.removed === true);
  check('B record with a removed participant passes isMomentRecord', hasHistory && isMomentRecord(mhGet.body), mhGet.body);

  // Real records under the documented invariants: every supported kind, and a removed GROUP entry.
  const { PEOPLE_GROUP_KINDS } = require('../apps/web/lib/peopleGroupRequest');
  for (const kind of PEOPLE_GROUP_KINDS as string[]) {
    const k = await call(groupsRoute.POST(req(token, { name: `Kind ${kind}`, kind, memberIds: [p2] })));
    check(`B real ${kind} group record passes isGroupRecord (memberCount = members)`, k.status === 201 && isGroupRecord(k.body) && k.body.memberCount === k.body.members.length, k.body);
  }
  const tmpGroup = await call(groupsRoute.POST(req(token, { name: 'Temporary', kind: 'OTHER', memberIds: [p1] })));
  const withGroup = await call(momentsRoute.POST(req(token, { title: 'With group', personIds: [p1], groupIds: [tmpGroup.body.id] })));
  check('B real record with a linked group entry passes isMomentRecord', withGroup.status === 201 && isMomentRecord(withGroup.body) && withGroup.body.groups.some((g: any) => g.groupId && g.removed === false), withGroup.body);
  await call(groupRoute.DELETE(req(token), { params: { groupId: tmpGroup.body.id } }));
  const afterGroupDelete = await call(momentRoute.GET(req(token), { params: { momentId: withGroup.body.id } }));
  check('B real record with a removed group entry (groupId null, removed true) passes isMomentRecord',
    isMomentRecord(afterGroupDelete.body) && afterGroupDelete.body.groups.some((g: any) => g.groupId === null && g.removed === true), afterGroupDelete.body);

  // NFC: decomposed input is normalized ONCE by the server (0059/0060 CHECKs); the record it returns is NFC
  // and passes; the real collections pass the list validators.
  const decomposed = 'Cafe\u0301';
  const nfcGroup = await call(groupsRoute.POST(req(token, { name: `${decomposed} club`, kind: 'FRIENDS' })));
  check('B decomposed group name is stored and returned as NFC; record passes', nfcGroup.status === 201 && nfcGroup.body.name === 'Caf\u00e9 club' && isGroupRecord(nfcGroup.body), nfcGroup.body);
  const nfcMoment = await call(momentsRoute.POST(req(token, { title: `${decomposed} night`, description: `${decomposed} with friends`, personIds: [p1] })));
  check('B decomposed title/description are stored and returned as NFC; record passes',
    nfcMoment.status === 201 && nfcMoment.body.title === 'Caf\u00e9 night' && nfcMoment.body.description === 'Caf\u00e9 with friends' && isMomentRecord(nfcMoment.body), nfcMoment.body);
  // 40719: real previews are exactly min(3, participantCount) for 1, 2, 3 and >3 participants.
  const p3 = await addPerson(token, 'Chitra');
  const p4 = await addPerson(token, 'Dev');
  const sizes: Array<[string, string[]]> = [['Count one', [p1]], ['Count two', [p1, p2]], ['Count three', [p1, p2, p3]], ['Count four', [p1, p2, p3, p4]]];
  for (const [title, ids] of sizes) await call(momentsRoute.POST(req(token, { title, personIds: ids })));
  const counted = (await call(momentsRoute.GET(req(token)))).body as Array<{ title: string; participantCount: number; participantNames: string[] }>;
  for (const [title, ids] of sizes) {
    const item = counted.find((m) => m.title === title);
    check(`B real list item with ${ids.length} participant(s): previews = min(3, count)`, !!item && item.participantCount === ids.length && item.participantNames.length === Math.min(3, ids.length), item);
  }
  const momentList = await call(momentsRoute.GET(req(token)));
  check('B real Moments collection passes isMomentList', momentList.status === 200 && isMomentList(momentList.body) && momentList.body.length > 0, momentList.body);
  const groupList = await call(groupsRoute.GET(req(token)));
  check('B real Groups collection passes isGroupList', groupList.status === 200 && isGroupList(groupList.body) && groupList.body.length > 0, groupList.body);

  // ---- A: documented rejections are attested, and nothing changed
  const unknownId = '00000000-0000-4000-8000-000000000000';
  type Case = { label: string; status: number; run: () => Promise<Res> };
  const cases: Case[] = [
    // 401: no session
    { label: 'moment POST unauthenticated', status: 401, run: () => call(momentsRoute.POST(req(null, { title: 'x', personIds: [p1] }))) },
    { label: 'moment PATCH unauthenticated', status: 401, run: () => call(momentRoute.PATCH(req(null, { title: 'x' }), { params: { momentId: mid } })) },
    { label: 'moment DELETE unauthenticated', status: 401, run: () => call(momentRoute.DELETE(req(null), { params: { momentId: mid } })) },
    { label: 'participants PUT unauthenticated', status: 401, run: () => call(participantsRoute.PUT(req(null, { personIds: [p1] }), { params: { momentId: mid } })) },
    { label: 'group POST unauthenticated', status: 401, run: () => call(groupsRoute.POST(req(null, { name: 'x', kind: 'OTHER' }))) },
    { label: 'group PATCH unauthenticated', status: 401, run: () => call(groupRoute.PATCH(req(null, { name: 'x' }), { params: { groupId: gid } })) },
    { label: 'group DELETE unauthenticated', status: 401, run: () => call(groupRoute.DELETE(req(null), { params: { groupId: gid } })) },
    { label: 'members PUT unauthenticated', status: 401, run: () => call(membersRoute.PUT(req(null, { memberIds: [] }), { params: { groupId: gid } })) },
    // 400: invalid body / references (rolled back)
    { label: 'moment POST no body', status: 400, run: () => call(momentsRoute.POST(req(token))) },
    { label: 'moment POST invalid', status: 400, run: () => call(momentsRoute.POST(req(token, { title: '', personIds: [p1] }))) },
    { label: "moment POST another account's person", status: 400, run: () => call(momentsRoute.POST(req(token, { title: 'x', personIds: [foreignPerson] }))) },
    { label: 'moment PATCH invalid', status: 400, run: () => call(momentRoute.PATCH(req(token, { title: '' }), { params: { momentId: mid } })) },
    { label: "participants PUT another account's person", status: 400, run: () => call(participantsRoute.PUT(req(token, { personIds: [p1, foreignPerson] }), { params: { momentId: mid } })) },
    { label: 'group POST invalid', status: 400, run: () => call(groupsRoute.POST(req(token, { name: '', kind: 'OTHER' }))) },
    { label: 'group PATCH invalid', status: 400, run: () => call(groupRoute.PATCH(req(token, { name: '' }), { params: { groupId: gid } })) },
    { label: "members PUT another account's person", status: 400, run: () => call(membersRoute.PUT(req(token, { memberIds: [p1, foreignPerson] }), { params: { groupId: gid } })) },
    // 404: unknown / another account's
    { label: 'moment PATCH unknown', status: 404, run: () => call(momentRoute.PATCH(req(token, { title: 'x' }), { params: { momentId: unknownId } })) },
    { label: 'moment DELETE unknown', status: 404, run: () => call(momentRoute.DELETE(req(token), { params: { momentId: unknownId } })) },
    { label: "moment DELETE another account's", status: 404, run: () => call(momentRoute.DELETE(req(otherToken), { params: { momentId: mid } })) },
    { label: 'participants PUT unknown', status: 404, run: () => call(participantsRoute.PUT(req(token, { personIds: [p1] }), { params: { momentId: unknownId } })) },
    { label: 'group PATCH unknown', status: 404, run: () => call(groupRoute.PATCH(req(token, { name: 'x' }), { params: { groupId: unknownId } })) },
    { label: "group DELETE another account's", status: 404, run: () => call(groupRoute.DELETE(req(otherToken), { params: { groupId: gid } })) },
    { label: 'members PUT unknown', status: 404, run: () => call(membersRoute.PUT(req(token, { memberIds: [p1] }), { params: { groupId: unknownId } })) },
    // 409: name conflict (rolled back)
    { label: 'group POST name taken', status: 409, run: () => call(groupsRoute.POST(req(token, { name: 'Whole family', kind: 'OTHER' }))) },
    { label: 'group PATCH name taken', status: 409, run: () => call(groupRoute.PATCH(req(token, { name: 'Empty' }), { params: { groupId: gid } })) },
  ];
  for (const c of cases) {
    const before = await snapshot(user.id);
    const otherBefore = await snapshot(other.id);
    const r = await c.run();
    const after = await snapshot(user.id);
    const otherAfter = await snapshot(other.id);
    check(`A ${c.label}: ${c.status} attested not-applied`, r.status === c.status && isAttestedRejection(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER), body: r.body });
    check(`A ${c.label}: database unchanged`, before === after && otherBefore === otherAfter);
  }
  // 404 while the switch is off: before the session check or any read.
  off();
  for (const [label, run] of [
    ['moment POST switched off', () => call(momentsRoute.POST(req(token, { title: 'x', personIds: [p1] })))],
    ['group DELETE switched off', () => call(groupRoute.DELETE(req(token), { params: { groupId: gid } }))],
  ] as Array<[string, () => Promise<Res>]>) {
    const before = await snapshot(user.id);
    const r = await run();
    check(`A ${label}: 404 attested not-applied, database unchanged`, r.status === 404 && isAttestedRejection(r) && before === (await snapshot(user.id)), { status: r.status });
  }
  on();
  // DELETE successes: not attested.
  const md = await call(momentRoute.DELETE(req(token), { params: { momentId: mid } }));
  check('B moment DELETE 2xx, not attested', md.status === 200 && md.headers.get(WRITE_OUTCOME_HEADER) === null, md);
  const gd = await call(groupRoute.DELETE(req(token), { params: { groupId: gid } }));
  check('B group DELETE 2xx, not attested', gd.status === 200 && gd.headers.get(WRITE_OUTCOME_HEADER) === null, gd);

  const helperSrc = readFileSync(join(__dirname, '../apps/web/lib/myGroupsRoutes.ts'), 'utf8');
  check('C notFoundWhileDisabled is attested by definition', /export const notFoundWhileDisabled = \(\) =>\s*markNotApplied\(/.test(helperSrc));
  for (const f of ['moments/[momentId]/route.ts', 'groups/[groupId]/route.ts']) {
    const src = readFileSync(join(__dirname, '../apps/web/app/api', f), 'utf8');
    check(`C ${f}: local notFound is attested by definition`, /const notFound = \(\) => markNotApplied\(NextResponse\.json\(/.test(src));
  }
  // ---- D: real driver -- a rejected ROLLBACK discards the connection (pg release(err)), never pooled
  {
    const { resolve } = require('node:path');
    const pg = require(require.resolve('pg', { paths: [resolve(__dirname, '../apps/web/lib')] }));
    const original = pg.Pool.prototype.connect;
    const runWith = async (failRollback: boolean) => {
      let pid: number | null = null;
      pg.Pool.prototype.connect = async function (this: any, ...args: unknown[]) {
        const client = await original.apply(this, args);
        pid = client.processID;
        const query = client.query.bind(client);
        client.query = (sql: any, ...rest: unknown[]) =>
          failRollback && typeof sql === 'string' && sql.trim().toUpperCase() === 'ROLLBACK' ? Promise.reject(Object.assign(new Error('injected'), { code: '08006' })) : query(sql, ...rest);
        return client;
      };
      const origError = console.error;
      console.error = () => {};
      try {
        const r = await call(momentRoute.PATCH(req(token, { title: 'x' }), { params: { momentId: unknownId } }));
        return { r, pid };
      } finally {
        console.error = origError;
        pg.Pool.prototype.connect = original;
      }
    };
    const alive = async (p: number | null) => (await q(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1`, [p])).rows[0].n === 1;
    const ok = await runWith(false);
    check('D real driver, ROLLBACK ok: 404 attested, connection kept in the pool', ok.r.status === 404 && isAttestedRejection(ok.r) && (await alive(ok.pid)), { status: ok.r.status });
    const bad = await runWith(true);
    let gone = false;
    for (let i = 0; i < 50 && !gone; i++) { gone = !(await alive(bad.pid)); if (!gone) await new Promise((r) => setTimeout(r, 50)); }
    check('D real driver, ROLLBACK rejected: 500, not attested', bad.r.status === 500 && bad.r.headers.get(WRITE_OUTCOME_HEADER) === null, { status: bad.r.status });
    check('D real driver, ROLLBACK rejected: the backend connection is closed (discarded, not pooled)', bad.pid !== null && gone, { pid: bad.pid });
    const next = await call(momentRoute.GET(req(token), { params: { momentId: unknownId } }));
    check('D the pool keeps serving after a discarded connection', next.status === 404);
  }

  // ---- C: source -- every write handler's non-2xx return is attested except 500; no 500 is
  const routeFiles = ['moments/route.ts', 'moments/[momentId]/route.ts', 'moments/[momentId]/participants/route.ts', 'groups/route.ts', 'groups/[groupId]/route.ts', 'groups/[groupId]/members/route.ts'];
  for (const f of routeFiles) {
    const src = readFileSync(join(__dirname, '../apps/web/app/api', f), 'utf8');
    const handlers = src.split(/^export async function /m).slice(1).filter((h) => /^(POST|PATCH|PUT|DELETE)\b/.test(h));
    for (const h of handlers) {
      const name = `${f} ${h.split('(')[0]}`;
      const returns = h.split('\n').filter((l) => /\breturn\b/.test(l));
      const bad = returns.filter((l) => {
        const success = /withGroupsCapability\(NextResponse\.json\((to|\{ ok: true \})/.test(l);
        const is500 = /status: 500/.test(l);
        // The session-outage 503 keeps the exact form the AUTH coverage guard requires: unattested (reads as unconfirmed).
        if (/return sessionUnavailableResponse\(\);/.test(l)) return false;
        // notFoundWhileDisabled() and the routes' notFound() are attested by definition (checked at runtime in A).
        const attested = /return (markNotApplied\(|notFoundWhileDisabled\(\);|notFound\(\);)/.test(l);
        return is500 ? attested : !success && !attested;
      });
      check(`C ${name}: non-2xx returns attested, 500 never`, returns.length > 0 && bad.length === 0, bad);
      check(`C ${name}: no 500 body claims "Nothing was changed"`, !h.split('\n').some((l) => /status: 500/.test(l) && /Nothing was changed/.test(l)));
    }
  }

  console.log(`\n${allPassed ? 'PASS' : 'FAIL'} write-outcome attestation (${count} checks)`);
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => { await pool.end().catch(() => {}); process.exit(allPassed ? 0 : 1); });
