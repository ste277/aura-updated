/**
 * AURA-AUTH-SESSION-01-I2 -- fault injection for the transaction helper behind the eight Moments /
 * Groups write routes (lib/db.ts inReadCommitted), with a scripted pg driver (no database).
 *
 * A not-applied attestation may follow ONLY a rejection whose ROLLBACK succeeded:
 *   R1  domain rejection, ROLLBACK acknowledged  -> attested 4xx, emitted only after ROLLBACK completes,
 *                                                  connection released normally
 *   R2  domain rejection, ROLLBACK rejected      -> 500, NOT attested, connection discarded
 *                                                  (release(err)), both errors kept, generic body, log has
 *                                                  no driver message text
 *   S1  successful transaction (DELETE)          -> 2xx, COMMIT, not attested, released normally
 *   U1  COMMIT rejected, ROLLBACK acknowledged   -> 500, NOT attested (outcome uncertain)
 *   U2  COMMIT rejected, ROLLBACK rejected       -> 500, NOT attested, connection discarded
 *   U3  driver error inside the transaction      -> 500, NOT attested
 *   N1  name conflict (23505) after ROLLBACK ok   -> 409 attested;  N2 with ROLLBACK rejected -> 500
 */
import { resolve } from 'node:path';

process.env.AURA_MY_GROUPS_ENABLED = '1';
process.env.AURA_MY_PEOPLE_ENABLED = '1';
const pg = require(require.resolve('pg', { paths: [resolve(__dirname, '../apps/web/lib')] }));
const session = require('../apps/web/lib/session');
session.getSessionFromRequest = async () => ({ userId: 'fixture-user' });
const db = require('../apps/web/lib/db');
const momentsRoute = require('../apps/web/app/api/moments/route');
const momentRoute = require('../apps/web/app/api/moments/[momentId]/route');
const participantsRoute = require('../apps/web/app/api/moments/[momentId]/participants/route');
const groupsRoute = require('../apps/web/app/api/groups/route');
const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
const membersRoute = require('../apps/web/app/api/groups/[groupId]/members/route');
const { WRITE_OUTCOME_HEADER } = require('../apps/web/lib/writeOutcomeContract');

let failures = 0;
let passed = 0;
function check(cond: unknown, label: string, detail?: unknown) {
  if (cond) passed++;
  else {
    failures++;
    console.error(`FAIL ${label}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

const ID = '00000000-0000-4000-8000-000000000000';
const PERSON = '00000000-0000-4000-8000-000000000001';
const req = (body?: unknown): any => ({
  cookies: { get: () => undefined },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: new Headers(),
  nextUrl: new URL('http://localhost/'),
});
const SECRET = 'row value Zelda@example.invalid';

interface Script {
  /** Rows for a matching statement; throw to fail it. */
  answer(sql: string): { rows: unknown[]; rowCount?: number };
  rollback: 'ok' | 'reject';
  commit?: 'ok' | 'reject';
}

async function drive(label: string, call: () => Promise<Response>, script: Script) {
  const events: string[] = [];
  let released: 'normal' | 'discarded' | null = null;
  let releaseArg: unknown;
  let rollbackDone = false;
  let deliveredBeforeRollback = false;
  const original = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = async () => ({
    async query(sql: string) {
      const kind = sql.trim().split(/\s+/)[0].toUpperCase();
      events.push(kind);
      if (kind === 'ROLLBACK') {
        await new Promise((r) => setTimeout(r, 5)); // the route must wait for this
        if (script.rollback === 'reject') throw Object.assign(new Error(`rollback failed near ${SECRET}`), { code: '08006' });
        rollbackDone = true;
        return { rows: [] };
      }
      if (kind === 'COMMIT') {
        if (script.commit === 'reject') throw Object.assign(new Error(`commit lost near ${SECRET}`), { code: '08006' });
        return { rows: [] };
      }
      if (kind === 'BEGIN') return { rows: [] };
      return script.answer(sql);
    },
    release(err?: unknown) {
      released = err ? 'discarded' : 'normal';
      releaseArg = err;
    },
  });
  const logs: string[] = [];
  const origError = console.error;
  console.error = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  let res: Response;
  try {
    res = await call().then((r) => { if (!rollbackDone && events.includes('ROLLBACK')) deliveredBeforeRollback = true; return r; });
  } finally {
    console.error = origError;
    pg.Pool.prototype.connect = original;
  }
  const body = await res!.json().catch(() => null);
  return { label, status: res!.status, attested: res!.headers.get(WRITE_OUTCOME_HEADER), events, released, releaseArg, body, logs, deliveredBeforeRollback };
}

const none = () => ({ rows: [] as unknown[] });
const overLimit = (sql: string) => (/count\(\*\)/i.test(sql) ? { rows: [{ n: 1_000_000 }] } : { rows: [] });
const throwsInWork = () => { throw Object.assign(new Error(`connection terminated near ${SECRET}`), { code: '57P01' }); };

/** Each write route with a script that reaches a DOMAIN rejection inside the transaction. */
const DOMAIN: Array<[string, number, () => Promise<Response>, (sql: string) => { rows: unknown[] }]> = [
  ['Moment POST (limit)', 409, () => momentsRoute.POST(req({ title: 'T', personIds: [PERSON] })), overLimit],
  ['Moment PATCH (not found)', 404, () => momentRoute.PATCH(req({ title: 'T' }), { params: { momentId: ID } }), none],
  ['Moment DELETE (not found)', 404, () => momentRoute.DELETE(req(), { params: { momentId: ID } }), none],
  ['Moment participants PUT (not found)', 404, () => participantsRoute.PUT(req({ personIds: [PERSON] }), { params: { momentId: ID } }), none],
  ['Group POST (limit)', 409, () => groupsRoute.POST(req({ name: 'G', kind: 'OTHER' })), overLimit],
  ['Group PATCH (not found)', 404, () => groupRoute.PATCH(req({ name: 'G' }), { params: { groupId: ID } }), none],
  ['Group DELETE (not found)', 404, () => groupRoute.DELETE(req(), { params: { groupId: ID } }), none],
  ['Group members PUT (not found)', 404, () => membersRoute.PUT(req({ memberIds: [] }), { params: { groupId: ID } }), none],
];

function noLeak(r: { body: any; logs: string[] }, tag: string) {
  check(!JSON.stringify(r.body ?? '').includes('Zelda') && !/rollback failed near|commit lost near|connection terminated near/.test(JSON.stringify(r.body ?? '')), `${tag}: no driver detail in the response`);
  check(!r.logs.some((l) => l.includes('Zelda')), `${tag}: no driver message text in server logs`, r.logs);
}

async function main() {
  for (const [name, status, call, answer] of DOMAIN) {
    const ok = await drive(name, call, { answer, rollback: 'ok' });
    check(ok.status === status && ok.attested === 'not-applied', `R1 ${name}: ${status} attested after ROLLBACK acknowledged`, ok);
    check(ok.events.includes('ROLLBACK') && !ok.events.includes('COMMIT'), `R1 ${name}: rolled back, never committed`, ok.events);
    check(!ok.deliveredBeforeRollback, `R1 ${name}: response only after ROLLBACK completed`);
    check(ok.released === 'normal', `R1 ${name}: connection returned to the pool`, ok.released);

    const bad = await drive(name, call, { answer, rollback: 'reject' });
    check(bad.status === 500 && bad.attested === null, `R2 ${name}: ROLLBACK rejected -> 500, not attested`, { status: bad.status, attested: bad.attested });
    check(bad.released === 'discarded', `R2 ${name}: connection discarded (release(err))`, bad.released);
    const arg = bad.releaseArg as { name?: string; originalError?: any; rollbackError?: any } | undefined;
    check(arg?.name === 'TransactionRollbackError' && arg.originalError instanceof Error && arg.rollbackError instanceof Error && arg.rollbackError.code === '08006',
      `R2 ${name}: original and rollback errors both preserved`, { name: arg?.name });
    check(/(NotFound|Limit)Error$/.test(String(arg?.originalError?.constructor?.name)), `R2 ${name}: the original domain error is retained (not attested)`, arg?.originalError?.constructor?.name);
    check(bad.logs.some((l) => l.includes('[db] rollback failed') && l.includes('08006')), `R2 ${name}: rollback failure logged with SQLSTATE`, bad.logs);
    noLeak(bad, `R2 ${name}`);

    const u3 = await drive(name, call, { answer: throwsInWork, rollback: 'ok' });
    check(u3.status === 500 && u3.attested === null && u3.released === 'normal', `U3 ${name}: driver error in the transaction -> 500, not attested`, { status: u3.status, attested: u3.attested, released: u3.released });
    noLeak(u3, `U3 ${name}`);
  }

  // S1 / U1 / U2: a delete that reaches COMMIT.
  const found = (sql: string) => (/^\s*SELECT/i.test(sql) ? { rows: [{ id: ID, name: 'G', kind: 'OTHER', ownerUserId: 'fixture-user' }] } : { rows: [], rowCount: 1 });
  for (const [name, call] of [
    ['Moment DELETE', () => momentRoute.DELETE(req(), { params: { momentId: ID } })],
    ['Group DELETE', () => groupRoute.DELETE(req(), { params: { groupId: ID } })],
  ] as Array<[string, () => Promise<Response>]>) {
    const s1 = await drive(name, call, { answer: found, rollback: 'ok', commit: 'ok' });
    check(s1.status === 200 && s1.attested === null && s1.events.includes('COMMIT') && !s1.events.includes('ROLLBACK') && s1.released === 'normal',
      `S1 ${name}: success commits, not attested, released normally`, s1);
    const u1 = await drive(name, call, { answer: found, rollback: 'ok', commit: 'reject' });
    check(u1.status === 500 && u1.attested === null, `U1 ${name}: COMMIT rejected -> 500, not attested`, { status: u1.status, attested: u1.attested });
    noLeak(u1, `U1 ${name}`);
    const u2 = await drive(name, call, { answer: found, rollback: 'reject', commit: 'reject' });
    check(u2.status === 500 && u2.attested === null && u2.released === 'discarded', `U2 ${name}: COMMIT and ROLLBACK rejected -> 500, not attested, discarded`, { status: u2.status, attested: u2.attested, released: u2.released });
    noLeak(u2, `U2 ${name}`);
  }

  // N1 / N2: the name conflict is translated outside the transaction helper -- only after ROLLBACK succeeded.
  const conflict = (sql: string) => {
    if (/^\s*SELECT/i.test(sql)) return { rows: [{ id: ID, name: 'Old', kind: 'OTHER', ownerUserId: 'fixture-user' }] };
    if (/^\s*UPDATE/i.test(sql)) throw Object.assign(new Error(`duplicate key near ${SECRET}`), { code: '23505', constraint: 'PeopleGroup_owner_name_ci_key' });
    return { rows: [] };
  };
  const n1 = await drive('Group PATCH name taken', () => groupRoute.PATCH(req({ name: 'New' }), { params: { groupId: ID } }), { answer: conflict, rollback: 'ok' });
  check(n1.status === 409 && n1.attested === 'not-applied' && n1.released === 'normal' && !n1.deliveredBeforeRollback, 'N1 name conflict after ROLLBACK acknowledged -> 409 attested', n1);
  const n2 = await drive('Group PATCH name taken', () => groupRoute.PATCH(req({ name: 'New' }), { params: { groupId: ID } }), { answer: conflict, rollback: 'reject' });
  check(n2.status === 500 && n2.attested === null && n2.released === 'discarded', 'N2 name conflict with ROLLBACK rejected -> 500, not attested, discarded', { status: n2.status, attested: n2.attested, released: n2.released });
  noLeak(n2, 'N2');

  // The helper's error type is exported for diagnostics and carries no driver text in its message.
  check(typeof db.TransactionRollbackError === 'function' && !/Zelda/.test(new db.TransactionRollbackError(new Error(SECRET), new Error(SECRET)).message), 'TransactionRollbackError message is generic');

  console.log(`Transaction fault injection: ${passed} passed, ${failures} failed`);
  if (failures) process.exitCode = 1;
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
