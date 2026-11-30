/**
 * AURA-PLAN-WRITE-01 -- the server side of the Plan write-outcome contract, against the real Plan
 * routes and a real database:
 *
 *   A  documented rejections answered with no write are attested not-applied AND the database
 *      (both accounts) is unchanged -- the attestation is true;
 *   B  2xx answers are never attested, and the records the routes really return pass the client's
 *      record validators (lib/planWriteOutcome.ts), value invariants included;
 *   D  NOT attested, by design until the AUTH-owned rollback mechanism is integrated: refusals inside
 *      a transaction whose catch swallows a failed ROLLBACK (move, POST overlap / eligibility), and
 *      rejections after an idempotency claim was written;
 *   F  fault injection: a ROLLBACK failure after a log refusal is never attested; a cancel whose
 *      answer is lost after COMMIT never falls through to a hard delete (negative control: the base
 *      route deleted the just-cancelled plan); a driver error is an unattested 500;
 *   C  source guard over every Plan write handler.
 */
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { isAttestedRejection, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';
import { acceptLoggedPlan, acceptMovedPlan, acceptRemovedPlan, acceptSavedPlan, acceptSkippedPlan, isPlanRecord } from '../apps/web/lib/planWriteOutcome';
const db = require('../apps/web/lib/db');
const plansRoute = require('../apps/web/app/api/plans/route');
const planRoute = require('../apps/web/app/api/plans/[planId]/route');
const logRoute = require('../apps/web/app/api/plans/[planId]/log/route');
const skipRoute = require('../apps/web/app/api/plans/[planId]/skip/route');
const moveRoute = require('../apps/web/app/api/plans/[planId]/move/route');
const peopleRoute = require('../apps/web/app/api/people/route');
// The SAME pg module the app's pool uses (fault injection only; restored after each use).
const pg = require(require.resolve('pg', { paths: [resolve(__dirname, '../apps/web/lib')] }));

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
const p = (planId: string) => ({ params: { planId } });

async function snapshot(userId: string): Promise<string> {
  const rows = await Promise.all([
    q(`SELECT id, status, "plannedStartAt", "loggedAt", "skippedAt", "movedAt", "rescheduledFromPlanId", "habitLogId", "updatedAt" FROM "PlannedActivity" WHERE "userId" = $1 ORDER BY id`, [userId]),
    q(`SELECT id, "originatingPlannedActivityId" FROM "HabitLog" WHERE "userId" = $1 ORDER BY id`, [userId]),
    q(`SELECT "clientRequestId", "plannedActivityId" FROM "PlanCreationIdempotency" WHERE "userId" = $1 ORDER BY 1`, [userId]),
  ]);
  return JSON.stringify(rows.map((r) => r.rows));
}

let slot = 0;
/** A future, whole-minute, non-overlapping one-hour slot per plan. */
function nextSlot(): { plannedStartAt: string; plannedEndAt: string } {
  slot++;
  const start = new Date(Date.UTC(2031, 0, 1) + slot * 3 * 3600_000);
  return { plannedStartAt: start.toISOString(), plannedEndAt: new Date(start.getTime() + 3600_000).toISOString() };
}
const planBody = (over: Record<string, unknown> = {}) => ({ title: 'Deep work', ...nextSlot(), durationMinutes: 60, windowType: 'ABHIJIT', ...over });

/** Patch pg so the NEXT transaction's ROLLBACK runs and then reports failure (outcome not established). */
function failNextRollback(): () => void {
  const original = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = function (this: any, ...args: any[]) {
    // Only the promise form (the transaction callers'); pool.query's callback form is left untouched.
    if (args.length > 0) return original.apply(this, args);
    return wrap(original.apply(this, args));
  };
  const wrap = async (pending: Promise<any>) => {
    const client = await pending;
    const query = client.query.bind(client);
    client.query = async (text: any, values?: any) => {
      const sql = typeof text === 'string' ? text : text?.text;
      if (typeof sql === 'string' && sql.trim().toUpperCase() === 'ROLLBACK') {
        await query(text, values);
        pg.Pool.prototype.connect = original;
        delete client.query; // back to the prototype method: the pooled client is not left patched
        throw new Error('Synthetic ROLLBACK failure');
      }
      return query(text, values);
    };
    return client;
  };
  return () => { pg.Pool.prototype.connect = original; };
}

async function main() {
  const tag = `pw-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@pw.aura.local`, cityName: 'Test', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);
  const save = async (as: string, over: Record<string, unknown> = {}) => call(plansRoute.POST(req(as, planBody(over))));

  // ---- B: confirmed successes are never attested; real records pass the validators
  const s1 = await save(token);
  check('B save 200, not attested', s1.status === 200 && s1.headers.get(WRITE_OUTCOME_HEADER) === null, s1);
  check('B save record passes acceptSavedPlan (invariants)', acceptSavedPlan(s1.body, 200) !== null, s1.body);
  const s2 = await save(token, { matchLabel: 'Best Match', score: 87, recommendation: 'Good window', eventLocation: { cityName: 'Chennai', timezone: 'Asia/Kolkata' }, activityId: null });
  check('B save with matchLabel/score/event location passes acceptSavedPlan', s2.status === 200 && acceptSavedPlan(s2.body, 200) !== null, s2.body);
  const lg = await call(logRoute.POST(req(token), p(s1.body.id)));
  check('B log 200, not attested, passes acceptLoggedPlan', lg.status === 200 && lg.headers.get(WRITE_OUTCOME_HEADER) === null && acceptLoggedPlan(s1.body.id)(lg.body, 200) !== null, lg.body);
  const lg2 = await call(logRoute.POST(req(token), p(s1.body.id)));
  check('B log retry (idempotent) passes acceptLoggedPlan', lg2.status === 200 && acceptLoggedPlan(s1.body.id)(lg2.body, 200) !== null, lg2.body);
  const s3 = await save(token);
  const sk = await call(skipRoute.POST(req(token), p(s3.body.id)));
  check('B skip 200, not attested, passes acceptSkippedPlan', sk.status === 200 && sk.headers.get(WRITE_OUTCOME_HEADER) === null && acceptSkippedPlan(s3.body.id)(sk.body, 200) !== null, sk.body);
  const sk2 = await call(skipRoute.POST(req(token), p(s3.body.id)));
  check('B skip retry (idempotent) passes acceptSkippedPlan', sk2.status === 200 && acceptSkippedPlan(s3.body.id)(sk2.body, 200) !== null);
  const s4 = await save(token);
  const dest = new Date(Date.UTC(2031, 5, 1, 6, 0)).toISOString();
  const mv = await call(moveRoute.POST(req(token, { newStartAt: dest }), p(s4.body.id)));
  check('B move 200, not attested, passes acceptMovedPlan (lineage)', mv.status === 200 && mv.headers.get(WRITE_OUTCOME_HEADER) === null && acceptMovedPlan(s4.body.id)(mv.body, 200) !== null, mv.body);
  const s5 = await save(token);
  const cancel = await call(planRoute.DELETE(req(token), p(s5.body.id)));
  check('B remove UPCOMING -> 200 CANCELLED, passes acceptRemovedPlan', cancel.status === 200 && cancel.headers.get(WRITE_OUTCOME_HEADER) === null && acceptRemovedPlan(s5.body.id)(cancel.body, 200) === 'CANCELLED', cancel.body);
  const del = await call(planRoute.DELETE(req(token), p(s5.body.id)));
  check('B remove CANCELLED -> 204, not attested, accepted as REMOVED', del.status === 204 && del.headers.get(WRITE_OUTCOME_HEADER) === null && acceptRemovedPlan(s5.body.id)(null, 204) === 'REMOVED', del);
  const list = await call(plansRoute.GET(req(token)));
  check('B every row of GET /api/plans (the reconciliation read: UPCOMING incl. a move successor, LOGGED) passes isPlanRecord', Array.isArray(list.body) && list.body.length >= 3 && list.body.some((r: any) => r.status === 'LOGGED') && list.body.some((r: any) => r.rescheduledFromPlanId === s4.body.id) && list.body.every(isPlanRecord), list.body?.filter?.((r: unknown) => !isPlanRecord(r)));

  // ---- A: documented rejections with no write: attested, nothing changed (either account)
  const live = (await save(token)).body.id as string;
  const unknownId = '00000000-0000-4000-8000-000000000000';
  type Case = { label: string; status: number; run: () => Promise<Res> };
  process.env.AURA_MY_PEOPLE_ENABLED = '1';
  const cases: Case[] = [
    { label: 'save unauthenticated', status: 401, run: () => call(plansRoute.POST(req(null, planBody()))) },
    { label: 'save no body', status: 400, run: () => call(plansRoute.POST(req(token))) },
    { label: 'save empty title', status: 400, run: () => save(token, { title: '' }) },
    { label: 'save end before start', status: 400, run: () => save(token, { plannedEndAt: '2030-01-01T00:00:00.000Z' }) },
    { label: 'save unknown windowType', status: 400, run: () => save(token, { windowType: 'NOON' }) },
    { label: 'save unknown activity', status: 400, run: () => save(token, { activityId: 'no-such-activity' }) },
    { label: 'save bad overlapPolicy', status: 400, run: () => save(token, { overlapPolicy: 'MAYBE' }) },
    { label: "save another account's person", status: 404, run: () => save(token, { savedPersonId: unknownId }) },
    { label: 'log unauthenticated', status: 401, run: () => call(logRoute.POST(req(null), p(live))) },
    { label: 'log invalid actualValue', status: 400, run: () => call(logRoute.POST(req(token, { actualValue: 'ten' }), p(live))) },
    { label: 'log unknown plan', status: 400, run: () => call(logRoute.POST(req(token), p(unknownId))) },
    { label: "log another account's plan", status: 400, run: () => call(logRoute.POST(req(otherToken), p(live))) },
    { label: 'log a SKIPPED plan', status: 400, run: () => call(logRoute.POST(req(token), p(s3.body.id))) },
    { label: 'log actualValue on a non-Goal plan (rolled back)', status: 400, run: () => call(logRoute.POST(req(token, { actualValue: 3 }), p(live))) },
    { label: 'skip unauthenticated', status: 401, run: () => call(skipRoute.POST(req(null), p(live))) },
    { label: 'skip unknown plan', status: 404, run: () => call(skipRoute.POST(req(token), p(unknownId))) },
    { label: "skip another account's plan", status: 404, run: () => call(skipRoute.POST(req(otherToken), p(live))) },
    { label: 'skip a LOGGED plan', status: 409, run: () => call(skipRoute.POST(req(token), p(s1.body.id))) },
    { label: 'remove unauthenticated', status: 401, run: () => call(planRoute.DELETE(req(null), p(live))) },
    { label: 'remove unknown plan', status: 400, run: () => call(planRoute.DELETE(req(token), p(unknownId))) },
    { label: "remove another account's plan", status: 400, run: () => call(planRoute.DELETE(req(otherToken), p(live))) },
    { label: 'remove a SKIPPED plan (neither cancellable nor removable)', status: 400, run: () => call(planRoute.DELETE(req(token), p(s3.body.id))) },
    { label: 'move unauthenticated', status: 401, run: () => call(moveRoute.POST(req(null, { newStartAt: dest }), p(live))) },
    { label: 'move invalid newStartAt', status: 400, run: () => call(moveRoute.POST(req(token, { newStartAt: 'soon' }), p(live))) },
  ];
  for (const c of cases) {
    const before = await snapshot(user.id);
    const otherBefore = await snapshot(other.id);
    const r = await c.run();
    const unchanged = before === (await snapshot(user.id)) && otherBefore === (await snapshot(other.id));
    check(`A ${c.label}: ${c.status} attested not-applied`, r.status === c.status && isAttestedRejection(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER), body: r.body });
    check(`A ${c.label}: database unchanged`, unchanged);
  }

  // ---- D: deliberately NOT attested yet (an unestablished ROLLBACK could precede them, or a claim was written)
  const dCases: Case[] = [
    { label: 'move unknown plan (MovePlanError inside the move transaction)', status: 404, run: () => call(moveRoute.POST(req(token, { newStartAt: dest }), p(unknownId))) },
    { label: 'move a LOGGED plan', status: 409, run: () => call(moveRoute.POST(req(token, { newStartAt: dest }), p(s1.body.id))) },
    { label: 'save overlap refused inside the save transaction', status: 409, run: () => call(plansRoute.POST(req(token, { ...planBody(), plannedStartAt: s2.body.plannedStartAt, plannedEndAt: s2.body.plannedEndAt, overlapPolicy: 'REJECT_ACTIVE_OVERLAP' }))) },
  ];
  for (const c of dCases) {
    const before = await snapshot(user.id);
    const r = await c.run();
    check(`D ${c.label}: ${c.status} NOT attested (reads UNCONFIRMED until the AUTH rollback mechanism is integrated)`, r.status === c.status && !isAttestedRejection(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER) });
    check(`D ${c.label}: database unchanged`, before === (await snapshot(user.id)));
  }
  const claimRej = await call(plansRoute.POST(req(token, planBody({ title: '', clientRequestId: `${tag}-claim` }))));
  const claimRow = await q(`SELECT 1 FROM "PlanCreationIdempotency" WHERE "userId" = $1 AND "clientRequestId" = $2`, [user.id, `${tag}-claim`]);
  check('D save rejected AFTER this request wrote an idempotency claim: 400 NOT attested (a write occurred)', claimRej.status === 400 && !isAttestedRejection(claimRej) && claimRow.rows.length === 1, { status: claimRej.status, header: claimRej.headers.get(WRITE_OUTCOME_HEADER) });
  const preClaim = await call(plansRoute.POST(req(token, planBody({ clientRequestId: 'x'.repeat(201) }))));
  check('A save with an over-long clientRequestId (rejected before any claim): 400 attested', preClaim.status === 400 && isAttestedRejection(preClaim));

  // ---- F: fault injection
  {
    const before = await snapshot(user.id);
    const restore = failNextRollback();
    const r = await call(logRoute.POST(req(token), p(unknownId)));
    restore();
    check('F log refusal followed by a failed ROLLBACK: unattested 500 (never "not applied")', r.status === 500 && !isAttestedRejection(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER), body: r.body });
    check('F log refusal followed by a failed ROLLBACK: database unchanged', before === (await snapshot(user.id)));
  }
  {
    const lostId = (await save(token)).body.id as string;
    const realCancel = db.cancelPlannedActivity;
    const r = await call(planRoute.DELETE(req(token), p(lostId)));
    db.cancelPlannedActivity = realCancel;
    const row = await q(`SELECT status FROM "PlannedActivity" WHERE id = $1`, [lostId]);
    check('F cancel committed but its answer was lost: unattested 500', r.status === 500 && !isAttestedRejection(r), { status: r.status });
    check('F cancel committed but its answer was lost: NO fall-through hard delete (the plan stays CANCELLED)', row.rows.length === 1 && row.rows[0].status === 'CANCELLED', row.rows);
  }
  {
    const realSkip = db.skipPlannedActivity;
    db.skipPlannedActivity = async () => { throw Object.assign(new Error('terminating connection'), { code: '57P01' }); };
    const r = await call(skipRoute.POST(req(token), p(live)));
    db.skipPlannedActivity = realSkip;
    check('F skip driver error: unattested 500', r.status === 500 && !isAttestedRejection(r));
    const realLog = db.logPlannedActivity;
    db.logPlannedActivity = async () => { throw Object.assign(new Error('could not serialize access'), { code: '40001' }); };
    const r2 = await call(logRoute.POST(req(token), p(live)));
    db.logPlannedActivity = realLog;
    check('F log driver error: unattested 500 (was a 400 carrying the driver message)', r2.status === 500 && !isAttestedRejection(r2) && !/serialize/.test(JSON.stringify(r2.body)), r2);
  }

  // ---- C: source guard -- in every Plan write handler a non-2xx return is attested, a 500, the session
  // outage 503, or one of the documented, deliberately unattested returns (D)
  const routeFiles = ['plans/route.ts', 'plans/[planId]/route.ts', 'plans/[planId]/log/route.ts', 'plans/[planId]/skip/route.ts', 'plans/[planId]/move/route.ts'];
  for (const f of routeFiles) {
    const src = readFileSync(join(__dirname, '../apps/web/app/api', f), 'utf8');
    const handlers = src.split(/^export async function /m).slice(1).filter((h) => /^(POST|PATCH|PUT|DELETE)\b/.test(h));
    for (const h of handlers) {
      const name = `${f} ${h.split('(')[0]}`;
      const bad = h.split('\n').filter((l) => /\breturn\b/.test(l) && /status: \d{3}/.test(l)).filter((l) => {
        if (/status: 500/.test(l)) return /markNotApplied/.test(l);
        if (/markNotApplied\(|rejectBeforeWrite\(/.test(l)) return false;
        if (/status: STATUS_BY_CODE\[err\.code\]/.test(l) && f.endsWith('move/route.ts')) return false; // D: pending AUTH rollback mechanism
        if (/PLAN_OVERLAP_CODE|SCHEDULING_ELIGIBILITY_STATUS_BY_CODE/.test(l) && f === 'plans/route.ts') return false; // D
        if (/status: 204/.test(l)) return false;
        return true;
      });
      check(`C ${name}: every non-2xx return attested or documented-unattested`, bad.length === 0, bad);
    }
  }
  const dbSrc = readFileSync(join(__dirname, '../apps/web/lib/db.ts'), 'utf8');
  check('C DELETE falls back to delete ONLY on PlanNotChangedError', /if \(!\(cancelErr instanceof PlanNotChangedError\)\) return NextResponse\.json\(\{ error: 'Could not remove plan\.' \}, \{ status: 500 \}\);/.test(readFileSync(join(__dirname, '../apps/web/app/api/plans/[planId]/route.ts'), 'utf8')));
  const logFn = dbSrc.slice(dbSrc.indexOf('export async function logPlannedActivity'), dbSrc.indexOf('export async function', dbSrc.indexOf('export async function logPlannedActivity') + 10));
  check("C logPlannedActivity's ROLLBACK failure replaces the refusal (no swallowing .catch)", /catch \(err\) \{\s*await client\.query\('ROLLBACK'\);\s*throw err;/.test(logFn) && !/ROLLBACK'\)\.catch/.test(logFn));

  console.log(`\n${allPassed ? 'PASS' : 'FAIL'} Plan write-outcome attestation (${count} checks)`);
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => { await pool.end().catch(() => {}); process.exit(allPassed ? 0 : 1); });
