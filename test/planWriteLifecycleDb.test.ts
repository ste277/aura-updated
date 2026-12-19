/**
 * AURA-PLAN-WRITE-01-I1 -- the server side of the safe Plan write lifecycle, against the REAL Plan routes and a
 * real (throwaway) database. Requires DATABASE_URL and AUTH_SECRET.
 *
 *   B  confirmed successes are never attested, and the records the routes really return pass the client's
 *      validators (lib/planWriteOutcome.ts), lists included;
 *   A  every documented refusal -- before the write AND inside a transaction (overlap, goal link, move, log) --
 *      is attested not-applied, and both accounts' data is unchanged;
 *   X  F1 cancel / remove: repeated and concurrent cancels are idempotent (never a delete), linked records are
 *      kept, a hard delete needs the explicit remove intent and is refused for an upcoming plan;
 *   R  F3/F4 save identity: replay before the overlap / goal-link checks, concurrent duplicates, conflicting
 *      payload reuse refused without mutation, an old replay after Cancel never recreates or reports a plan,
 *      a new identity re-plans, keyless exact-payload dedup preserved;
 *   F  fault injection: lost database answers (cancel, save COMMIT) and failed ROLLBACKs (log, move, save) are
 *      unattested 500s and never a hard delete / duplicate;
 *   C  source guard over every Plan write handler.
 */
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { boundHeaders } from './rel04BoundTestHeaders';
import { guardSuite } from './suiteIntegrity';
import { isAttestedRejection, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';
import { acceptLoggedPlan, acceptMovedPlan, acceptRemovedPlan, acceptSavedPlan, acceptSkippedPlan, isPlanList, isPlanRecord } from '../apps/web/lib/planWriteOutcome';
const db = require('../apps/web/lib/db');
const undoLib: any = require('../apps/web/lib/planUndo');
const plansRoute = require('../apps/web/app/api/plans/route');
const planRoute = require('../apps/web/app/api/plans/[planId]/route');
const logRoute = require('../apps/web/app/api/plans/[planId]/log/route');
const skipRoute = require('../apps/web/app/api/plans/[planId]/skip/route');
const moveRoute = require('../apps/web/app/api/plans/[planId]/move/route');
// The SAME pg module the app's pool uses (fault injection only; restored after each use).
const pg = require(require.resolve('pg', { paths: [resolve(__dirname, '../apps/web/lib')] }));

const I = guardSuite('planWriteLifecycleDb', ['B', 'A', 'X', 'R', 'F', 'C'], { timeoutMs: 300_000 });
let passed = 0;
let failed = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  I.checked(label);
  if (condition) passed++;
  else failed++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = (text: string, values?: unknown[]) => pool.query(text, values);
const req = (as: string | null, body?: unknown, url = 'http://localhost/'): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && as ? { value: as } : undefined) },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: boundHeaders(as),
  nextUrl: new URL(url),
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
const attested = (r: Res) => isAttestedRejection(r);
const del = (as: string | null, id: string, intent?: string) => call(planRoute.DELETE(req(as, undefined, `http://localhost/api/plans/${id}${intent ? `?intent=${intent}` : ''}`), p(id)));

async function snapshot(userId: string): Promise<string> {
  const rows = await Promise.all([
    q(`SELECT id, status, "plannedStartAt", "loggedAt", "skippedAt", "movedAt", "rescheduledFromPlanId", "habitLogId", "updatedAt" FROM "PlannedActivity" WHERE "userId" = $1 ORDER BY id`, [userId]),
    q(`SELECT id, "originatingPlannedActivityId" FROM "HabitLog" WHERE "userId" = $1 ORDER BY id`, [userId]),
    q(`SELECT "clientRequestId", "plannedActivityId" FROM "PlanCreationIdempotency" WHERE "userId" = $1 ORDER BY 1`, [userId]),
    q(`SELECT id, "plannedActivityId" FROM "GoalActivity" WHERE "userId" = $1 ORDER BY id`, [userId]),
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

/** Patch pg so the NEXT pooled transaction's statement matching `match` runs and then reports failure. */
function failAfter(match: (sql: string) => boolean, message: string): () => void {
  const original = pg.Pool.prototype.connect;
  pg.Pool.prototype.connect = function (this: any, ...args: any[]) {
    if (args.length > 0) return original.apply(this, args);
    return wrap(original.apply(this, args));
  };
  const wrap = async (pending: Promise<any>) => {
    const client = await pending;
    const query = client.query.bind(client);
    client.query = async (text: any, values?: any) => {
      const sql = typeof text === 'string' ? text : text?.text;
      if (typeof sql === 'string' && match(sql.trim())) {
        await query(text, values);
        pg.Pool.prototype.connect = original;
        delete client.query;
        throw new Error(message);
      }
      return query(text, values);
    };
    return client;
  };
  return () => { pg.Pool.prototype.connect = original; };
}
const failNextRollback = () => failAfter((s) => s.toUpperCase() === 'ROLLBACK', 'Synthetic ROLLBACK failure');
const loseNextCommitReply = () => failAfter((s) => s.toUpperCase() === 'COMMIT', 'Connection terminated unexpectedly');
/** Pool-level (autocommit) statement whose reply is lost after it ran. */
function loseNextPoolQueryReply(match: RegExp): () => void {
  const original = pg.Pool.prototype.query;
  pg.Pool.prototype.query = function (this: any, text: any, ...rest: any[]) {
    if (typeof text === 'string' && match.test(text)) {
      pg.Pool.prototype.query = original;
      return (original as any).call(this, text, ...rest).then(() => { throw new Error('Connection terminated unexpectedly'); });
    }
    return (original as any).call(this, text, ...rest);
  };
  return () => { pg.Pool.prototype.query = original; };
}

async function main() {
  const tag = `pwi1-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@pw.aura.local`, cityName: 'Test', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);
  const save = async (as: string, over: Record<string, unknown> = {}) => call(plansRoute.POST(req(as, planBody(over))));
  const rowsOf = async (title: string) => (await q(`SELECT id, status FROM "PlannedActivity" WHERE "userId" = $1 AND title = $2 ORDER BY "createdAt"`, [user.id, title])).rows;
  const statusOf = async (id: string) => (await q(`SELECT status FROM "PlannedActivity" WHERE id = $1`, [id])).rows[0]?.status ?? null;
  const goalActivity = async (title: string) => {
    const goal = await db.createGoalWithActivities({ userId: user.id, title: `${title} goal ${tag}`, targetDate: null, activities: [] });
    return db.addGoalActivity(user.id, goal.goal.id, { title, activityId: null });
  };

  // ---- B -----------------------------------------------------------------------------------------
  I.ran('B');
  const s1 = await save(token);
  check('B save 200, not attested, passes acceptSavedPlan', s1.status === 200 && s1.headers.get(WRITE_OUTCOME_HEADER) === null && acceptSavedPlan(s1.body, 200) !== null, s1);
  const lg = await call(logRoute.POST(req(token), p(s1.body.id)));
  check('B log 200 passes acceptLoggedPlan', lg.status === 200 && !attested(lg) && acceptLoggedPlan(s1.body.id)(lg.body, 200) !== null, lg.body);
  const lg2 = await call(logRoute.POST(req(token), p(s1.body.id)));
  check('B log retry (idempotent) passes acceptLoggedPlan', lg2.status === 200 && acceptLoggedPlan(s1.body.id)(lg2.body, 200) !== null);
  const s3 = await save(token);
  const sk = await call(skipRoute.POST(req(token), p(s3.body.id)));
  check('B skip 200 passes acceptSkippedPlan', sk.status === 200 && !attested(sk) && acceptSkippedPlan(s3.body.id)(sk.body, 200) !== null, sk.body);
  const s4 = await save(token);
  const dest = nextSlot().plannedStartAt;
  const mv = await call(moveRoute.POST(req(token, { newStartAt: dest }), p(s4.body.id)));
  check('B move 200 passes acceptMovedPlan (lineage)', mv.status === 200 && !attested(mv) && acceptMovedPlan(s4.body.id)(mv.body, 200) !== null, mv.body);
  const list = await call(plansRoute.GET(req(token)));
  check('B GET /api/plans passes isPlanList (the LOGGED plan and the UPCOMING move successor it lists)', list.status === 200 && isPlanList(list.body) && list.body.length === 2 && list.body.some((r: any) => r.status === 'LOGGED') && list.body.some((r: any) => r.rescheduledFromPlanId === s4.body.id), { n: list.body?.length, valid: isPlanList(list.body), succ: list.body?.map?.((r: any) => [r.status, r.rescheduledFromPlanId === s4.body.id]) });

  // ---- A -----------------------------------------------------------------------------------------
  I.ran('A');
  const live = (await save(token)).body.id as string;
  const blocker = (await save(token, { title: 'Blocker' })).body;
  const unknownId = '00000000-0000-4000-8000-000000000000';
  const takenGa = await goalActivity('Taken');
  const holder = await save(token, { title: 'Holder', goalActivityId: takenGa.id });
  check('A setup: a goal activity linked to an upcoming plan', holder.status === 200, holder);
  process.env.AURA_MY_PEOPLE_ENABLED = '1';
  type Case = { label: string; status: number; run: () => Promise<Res> };
  const cases: Case[] = [
    { label: 'save unauthenticated', status: 401, run: () => call(plansRoute.POST(req(null, planBody()))) },
    { label: 'save no body', status: 400, run: () => call(plansRoute.POST(req(token))) },
    { label: 'save empty title', status: 400, run: () => save(token, { title: '' }) },
    { label: 'save end before start', status: 400, run: () => save(token, { plannedEndAt: '2030-01-01T00:00:00.000Z' }) },
    { label: 'save unknown activity', status: 400, run: () => save(token, { activityId: 'no-such-activity' }) },
    { label: 'save over-long clientRequestId', status: 400, run: () => save(token, { clientRequestId: 'x'.repeat(201) }) },
    { label: "save another account's person", status: 404, run: () => save(token, { savedPersonId: unknownId }) },
    { label: 'save overlap refused inside the transaction (keyed: the claim is rolled back too)', status: 409, run: () => save(token, { plannedStartAt: blocker.plannedStartAt, plannedEndAt: blocker.plannedEndAt, overlapPolicy: 'REJECT_ACTIVE_OVERLAP', clientRequestId: `${tag}-overlap` }) },
    { label: 'save goal activity not available (inside the transaction)', status: 400, run: () => save(token, { goalActivityId: takenGa.id, clientRequestId: `${tag}-goal` }) },
    { label: 'log unauthenticated', status: 401, run: () => call(logRoute.POST(req(null), p(live))) },
    { label: 'log unknown plan', status: 400, run: () => call(logRoute.POST(req(token), p(unknownId))) },
    { label: "log another account's plan", status: 400, run: () => call(logRoute.POST(req(otherToken), p(live))) },
    { label: 'log a SKIPPED plan', status: 400, run: () => call(logRoute.POST(req(token), p(s3.body.id))) },
    { label: 'log actualValue on a non-Goal plan (rolled back)', status: 400, run: () => call(logRoute.POST(req(token, { actualValue: 3 }), p(live))) },
    { label: 'skip unknown plan', status: 404, run: () => call(skipRoute.POST(req(token), p(unknownId))) },
    { label: 'skip a LOGGED plan', status: 409, run: () => call(skipRoute.POST(req(token), p(s1.body.id))) },
    { label: 'cancel unauthenticated', status: 401, run: () => del(null, live) },
    { label: 'cancel unknown plan', status: 404, run: () => del(token, unknownId) },
    { label: "cancel another account's plan", status: 404, run: () => del(otherToken, live) },
    { label: 'cancel a SKIPPED plan (documented V1 400)', status: 400, run: () => del(token, s3.body.id) },
    { label: 'cancel with an unknown intent', status: 400, run: () => del(token, live, 'purge') },
    { label: 'move unknown plan (inside the move transaction)', status: 404, run: () => call(moveRoute.POST(req(token, { newStartAt: dest }), p(unknownId))) },
    { label: 'move a LOGGED plan', status: 409, run: () => call(moveRoute.POST(req(token, { newStartAt: nextSlot().plannedStartAt }), p(s1.body.id))) },
    { label: 'move invalid newStartAt', status: 400, run: () => call(moveRoute.POST(req(token, { newStartAt: 'soon' }), p(live))) },
  ];
  for (const c of cases) {
    const before = await snapshot(user.id);
    const otherBefore = await snapshot(other.id);
    const r = await c.run();
    const unchanged = before === (await snapshot(user.id)) && otherBefore === (await snapshot(other.id));
    check(`A ${c.label}: ${c.status} attested not-applied`, r.status === c.status && attested(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER), body: r.body });
    check(`A ${c.label}: database unchanged`, unchanged);
  }
  const overlapClaim = await q(`SELECT 1 FROM "PlanCreationIdempotency" WHERE "userId" = $1 AND "clientRequestId" = $2`, [user.id, `${tag}-overlap`]);
  check('A a refused keyed save leaves no idempotency claim (rolled back with the transaction)', overlapClaim.rows.length === 0);
  const anyway = await save(token, { plannedStartAt: blocker.plannedStartAt, plannedEndAt: blocker.plannedEndAt, overlapPolicy: 'ALLOW', clientRequestId: `${tag}-overlap` });
  check('A "Save anyway" with the SAME identity after the refusal saves (one new plan)', anyway.status === 200 && anyway.body.id !== blocker.id, anyway);

  {
    // Verifier finding 6: once this request wrote its guest-conversion claim (before the transaction), a later
    // refusal inside the transaction is NOT attested (a write occurred).
    const { createGuestStateToken } = require('../apps/web/lib/guestState');
    const guestToken = typeof createGuestStateToken === 'function' ? createGuestStateToken({ activityId: 'workout', horizon: 'TODAY', timePreference: 'MORNING', durationMinutes: 60, cityName: 'Test', candidateStart: blocker.plannedStartAt, candidateEnd: blocker.plannedEndAt, source: 'DIRECT' } as any) : null;
    if (guestToken) {
      const r = await save(token, { plannedStartAt: blocker.plannedStartAt, plannedEndAt: blocker.plannedEndAt, overlapPolicy: 'REJECT_ACTIVE_OVERLAP', title: 'A guest refused', guestConversionToken: guestToken });
      check('A a refusal after this request wrote its guest-conversion claim: not attested (a write occurred)', r.status === 409 && !attested(r), { status: r.status, header: r.headers.get(WRITE_OUTCOME_HEADER) });
    } else {
      check('A guest-conversion attestation: guest token helper unavailable (see report)', false, Object.keys(require('../apps/web/lib/guestState')));
    }
  }

  // ---- X: F1 -------------------------------------------------------------------------------------
  I.ran('X');
  {
    const ga = await goalActivity('Cancel-linked');
    const linked = await save(token, { title: 'X linked', goalActivityId: ga.id });
    const c1 = await del(token, linked.body.id);
    const c2 = await del(token, linked.body.id);
    const c3 = await del(token, linked.body.id);
    const link = (await q(`SELECT "plannedActivityId" FROM "GoalActivity" WHERE id = $1`, [ga.id])).rows[0];
    check('X cancel 200 CANCELLED, accepted by acceptRemovedPlan', c1.status === 200 && acceptRemovedPlan(linked.body.id)(c1.body, 200) === 'CANCELLED', c1);
    check('X repeated cancel of a CANCELLED plan: 200 CANCELLED again, never deleted (x2)', c2.status === 200 && c3.status === 200 && c2.body.status === 'CANCELLED' && (await statusOf(linked.body.id)) === 'CANCELLED', [c2.status, c3.status]);
    check('X cancellation keeps the goal-activity link', link?.plannedActivityId === linked.body.id, link);
    const conc = await save(token, { title: 'X concurrent' });
    const all = await Promise.all([1, 2, 3, 4, 5].map(() => del(token, conc.body.id)));
    check('X five concurrent cancels: all 200 CANCELLED, the plan still exists', all.every((r) => r.status === 200 && r.body.status === 'CANCELLED') && (await statusOf(conc.body.id)) === 'CANCELLED', all.map((r) => r.status));
    const logged = await save(token, { title: 'X logged' });
    await call(logRoute.POST(req(token), p(logged.body.id)));
    const noIntent = await del(token, logged.body.id);
    check('X DELETE without intent on a LOGGED plan: 409 REMOVE_INTENT_REQUIRED attested, still LOGGED', noIntent.status === 409 && attested(noIntent) && noIntent.body.code === 'REMOVE_INTENT_REQUIRED' && (await statusOf(logged.body.id)) === 'LOGGED', noIntent);
    const removed = await del(token, logged.body.id, 'remove');
    check('X explicit remove of a LOGGED plan: 204, deleted', removed.status === 204 && acceptRemovedPlan(logged.body.id)(null, 204) === 'REMOVED' && (await statusOf(logged.body.id)) === null, removed.status);
    const again = await del(token, logged.body.id, 'remove');
    check('X remove repeated after it succeeded: 404 attested (nothing changed)', again.status === 404 && attested(again));
    const upcoming = await save(token, { title: 'X upcoming' });
    const removeUpcoming = await del(token, upcoming.body.id, 'remove');
    check('X explicit remove of an UPCOMING plan: 400 INVALID_STATE attested, still UPCOMING', removeUpcoming.status === 400 && removeUpcoming.body.code === 'INVALID_STATE' && attested(removeUpcoming) && (await statusOf(upcoming.body.id)) === 'UPCOMING', removeUpcoming);
    const removeCancelled = await del(token, linked.body.id, 'remove');
    check('X explicit remove of a CANCELLED plan: 204', removeCancelled.status === 204 && (await statusOf(linked.body.id)) === null);
  }

  // ---- R: F3 / F4 --------------------------------------------------------------------------------
  I.ran('R');
  {
    const key = `${tag}-r1`;
    const body = planBody({ title: 'R replay', overlapPolicy: 'REJECT_ACTIVE_OVERLAP', clientRequestId: key });
    const first = await call(plansRoute.POST(req(token, body)));
    const replay = await call(plansRoute.POST(req(token, body)));
    check('R keyed replay of a committed "Use this time": 200, the SAME plan (never a self-overlap 409)', first.status === 200 && replay.status === 200 && replay.body.id === first.body.id && acceptSavedPlan(replay.body, 200) !== null, [first.status, replay.status, replay.body?.code]);
    check('R ... one plan only', (await rowsOf('R replay')).length === 1);
    const changed = await call(plansRoute.POST(req(token, { ...body, ...nextSlot() })));
    check('R the same identity with a changed payload: 409 PLAN_REQUEST_REUSED attested, no new plan', changed.status === 409 && attested(changed) && changed.body.code === 'PLAN_REQUEST_REUSED' && (await rowsOf('R replay')).length === 1, changed);
    const changedTitle = await call(plansRoute.POST(req(token, { ...body, title: 'R other title' })));
    check('R the same identity with another title: 409 PLAN_REQUEST_REUSED, nothing created', changedTitle.status === 409 && changedTitle.body.code === 'PLAN_REQUEST_REUSED' && (await rowsOf('R other title')).length === 0);
    await del(token, first.body.id);
    const old = await call(plansRoute.POST(req(token, body)));
    check('R old replay after Cancel: 200 the SAME plan, still CANCELLED (planStatusPreservation contract), never recreated', old.status === 200 && old.body.id === first.body.id && old.body.status === 'CANCELLED' && (await rowsOf('R replay')).every((r: any) => r.status === 'CANCELLED') && (await rowsOf('R replay')).length === 1, old);
    check('R ... the client never accepts it as a newly scheduled plan', acceptSavedPlan(old.body, 200) === null);
    const replan = await call(plansRoute.POST(req(token, { ...body, clientRequestId: `${tag}-r1-replan` })));
    check('R explicit re-plan with a NEW identity: a new UPCOMING plan', replan.status === 200 && replan.body.id !== first.body.id && replan.body.status === 'UPCOMING' && (await rowsOf('R replay')).length === 2, replan);
    const ga = await goalActivity('Replay-goal');
    const gBody = planBody({ title: 'R goal', goalActivityId: ga.id, clientRequestId: `${tag}-g` });
    const g1 = await call(plansRoute.POST(req(token, gBody)));
    const g2 = await call(plansRoute.POST(req(token, gBody)));
    check('R goal-linked keyed replay: 200 the SAME plan (never GOAL_ACTIVITY_NOT_AVAILABLE)', g1.status === 200 && g2.status === 200 && g2.body.id === g1.body.id, [g1.status, g2.status, g2.body?.code]);
    const gk1 = planBody({ title: 'R goal keyless', goalActivityId: (await goalActivity('Keyless-goal')).id });
    const k1 = await call(plansRoute.POST(req(token, gk1)));
    const k2 = await call(plansRoute.POST(req(token, gk1)));
    // Keyless saves keep the established path (every client save now carries an identity; the keyed replay is above).
    check('R keyless goal-linked exact retry: established behaviour unchanged (attested refusal, one plan, nothing written)', k1.status === 200 && k2.status >= 400 && k2.status < 500 && attested(k2) && (await rowsOf('R goal keyless')).length === 1, [k1.status, k2.status, k2.body?.code]);
    const kb = planBody({ title: 'R keyless', overlapPolicy: 'REJECT_ACTIVE_OVERLAP' });
    const kb1 = await call(plansRoute.POST(req(token, kb)));
    const kb2 = await call(plansRoute.POST(req(token, kb)));
    check('R keyless exact retry of "Use this time": unchanged established behaviour (409 PLAN_OVERLAP attested, HPG5-V2 T20), one plan', kb1.status === 200 && kb2.status === 409 && attested(kb2) && kb2.body.code === 'PLAN_OVERLAP' && (await rowsOf('R keyless')).length === 1, [kb1.status, kb2.status]);
    const kb3 = await call(plansRoute.POST(req(token, { ...kb, overlapPolicy: 'ALLOW' })));
    check('R keyless "Save anyway" of the same payload: the SAME plan (dedup preserved)', kb3.status === 200 && kb3.body.id === kb1.body.id && (await rowsOf('R keyless')).length === 1);
    // Verifier finding 2: an identical upcoming plan exists that is NOT this request (another catalog activity);
    // createPlannedActivity's soft-dedup returns it -- the identity must not be bound to it, so an exact retry
    // takes the same path again (200 the same plan), never a 409 "already used with different details".
    const sd = planBody({ title: 'R softdedup' });
    const sd0 = await call(plansRoute.POST(req(token, sd)));
    const sdKeyed = { ...sd, activityId: 'workout', clientRequestId: `${tag}-sd` };
    const sd1 = await call(plansRoute.POST(req(token, sdKeyed)));
    const sd2 = await call(plansRoute.POST(req(token, sdKeyed)));
    const sdClaim = await q(`SELECT "plannedActivityId" FROM "PlanCreationIdempotency" WHERE "userId" = $1 AND "clientRequestId" = $2`, [user.id, `${tag}-sd`]);
    check('R a keyed save soft-deduped onto ANOTHER request\'s identical plan: 200, and its exact retry is 200 too (never PLAN_REQUEST_REUSED)', sd0.status === 200 && sd1.status === 200 && sd2.status === 200 && sd2.body.id === sd1.body.id && sdClaim.rows.length === 0, [sd1.status, sd2.status, sd2.body?.code, sdClaim.rows]);
    const sdGa = await goalActivity('Softdedup-goal');
    const sg = planBody({ title: 'R softdedup goal', goalActivityId: sdGa.id });
    await call(plansRoute.POST(req(token, sg)));
    const sgKeyed = { ...sg, goalActivityId: undefined, clientRequestId: `${tag}-sg` };
    const sg1 = await call(plansRoute.POST(req(token, sgKeyed)));
    const sg2 = await call(plansRoute.POST(req(token, sgKeyed)));
    check('R ... the same with a goal-linked identical plan and a keyed save without a goal: exact retry not refused as reused', sg1.status === sg2.status && sg2.body?.code !== 'PLAN_REQUEST_REUSED', [sg1.status, sg2.status, sg2.body?.code]);
    const cKey = `${tag}-conc`;
    const cBody = planBody({ title: 'R concurrent', clientRequestId: cKey });
    const conc = await Promise.all([1, 2, 3, 4].map(() => call(plansRoute.POST(req(token, cBody)))));
    check('R four concurrent requests with one identity: all 200, one plan', conc.every((r) => r.status === 200 && r.body.id === conc[0].body.id) && (await rowsOf('R concurrent')).length === 1, conc.map((r) => r.status));
    const otherAcct = await call(plansRoute.POST(req(otherToken, cBody)));
    check("R the same identity from ANOTHER account is that account's own save", otherAcct.status === 200 && otherAcct.body.id !== conc[0].body.id);
  }

  // ---- F -----------------------------------------------------------------------------------------
  I.ran('F');
  {
    const lostId = (await save(token, { title: 'F lost cancel' })).body.id as string;
    const restore = loseNextPoolQueryReply(/SET status = 'CANCELLED'/);
    const r = await del(token, lostId);
    restore();
    check('F cancel committed but its database answer lost: unattested 500', r.status === 500 && !attested(r), r);
    check('F ... NO hard delete: the plan stays CANCELLED', (await statusOf(lostId)) === 'CANCELLED');
    const retry = await del(token, lostId);
    check('F ... the user retries: 200 CANCELLED (idempotent), still not deleted', retry.status === 200 && retry.body.status === 'CANCELLED' && (await statusOf(lostId)) === 'CANCELLED', retry);
  }
  {
    const key = `${tag}-lostcommit`;
    const body = planBody({ title: 'F lost commit', clientRequestId: key });
    const restore = loseNextCommitReply();
    const r = await call(plansRoute.POST(req(token, body))).catch((e) => ({ status: 500, body: String(e), headers: new Headers() }) as Res);
    restore();
    check('F save COMMIT ran but its answer was lost: not a 2xx and not attested', r.status >= 500 && !attested(r), r.status);
    const retry = await call(plansRoute.POST(req(token, body)));
    check('F ... the retry with the same identity is a replay: 200, exactly one plan', retry.status === 200 && (await rowsOf('F lost commit')).length === 1, [retry.status, (await rowsOf('F lost commit')).length]);
  }
  {
    const before = await snapshot(user.id);
    const restore = failNextRollback();
    const r = await call(logRoute.POST(req(token), p(unknownId)));
    restore();
    check('F log refusal followed by a failed ROLLBACK: unattested 500', r.status === 500 && !attested(r), r);
    check('F ... database unchanged', before === (await snapshot(user.id)));
  }
  {
    const restore = failNextRollback();
    const r = await call(moveRoute.POST(req(token, { newStartAt: nextSlot().plannedStartAt }), p(unknownId)));
    restore();
    check('F move refusal followed by a failed ROLLBACK: unattested 500', r.status === 500 && !attested(r), r);
  }
  {
    const before = await snapshot(user.id);
    const restore = failNextRollback();
    const r = await call(plansRoute.POST(req(token, planBody({ title: 'F rollback fails', plannedStartAt: blocker.plannedStartAt, plannedEndAt: blocker.plannedEndAt, overlapPolicy: 'REJECT_ACTIVE_OVERLAP', clientRequestId: `${tag}-rbf` })))).catch(() => ({ status: 500, body: null, headers: new Headers() }) as Res);
    restore();
    check('F save overlap refusal followed by a failed ROLLBACK: never an attested 409', r.status >= 500 && !attested(r), r.status);
    check('F ... database unchanged', before === (await snapshot(user.id)));
  }
  {
    const realLog = db.logPlannedActivity;
    db.logPlannedActivity = async () => { throw Object.assign(new Error('could not serialize access'), { code: '40001' }); };
    const r = await call(logRoute.POST(req(token), p(live)));
    db.logPlannedActivity = realLog;
    check('F log driver error: unattested 500 without the driver message (was a definitive 400)', r.status === 500 && !attested(r) && !/serialize/.test(JSON.stringify(r.body)), r);
    const realSkip = undoLib.skipPlannedActivityWithLinks;
    undoLib.skipPlannedActivityWithLinks = async () => { throw Object.assign(new Error('terminating connection'), { code: '57P01' }); };
    const r2 = await call(skipRoute.POST(req(token), p(live)));
    undoLib.skipPlannedActivityWithLinks = realSkip;
    check('F skip driver error: unattested 500', r2.status === 500 && !attested(r2));
    const realCancel = db.cancelPlannedActivity;
    db.cancelPlannedActivity = async () => { throw new Error('terminating connection'); };
    const r3 = await del(token, live);
    db.cancelPlannedActivity = realCancel;
    check('F cancel driver error: unattested 500 and the plan is untouched (no fallback)', r3.status === 500 && !attested(r3) && (await statusOf(live)) === 'UPCOMING', r3.status);
  }

  // ---- C -----------------------------------------------------------------------------------------
  I.ran('C');
  const routeFiles = ['plans/route.ts', 'plans/[planId]/route.ts', 'plans/[planId]/log/route.ts', 'plans/[planId]/skip/route.ts', 'plans/[planId]/move/route.ts'];
  for (const f of routeFiles) {
    const src = readFileSync(join(__dirname, '../apps/web/app/api', f), 'utf8');
    const handlers = src.split(/^export async function /m).slice(1).filter((h) => /^(POST|PATCH|PUT|DELETE)\b/.test(h));
    for (const h of handlers) {
      const name = `${f} ${h.split('(')[0]}`;
      const bad = h.split('\n').filter((l) => /\breturn\b/.test(l) && /status: (\d{3}|status)\b/.test(l)).filter((l) => {
        if (/status: 500/.test(l)) return /markNotApplied/.test(l);
        if (/markNotApplied\(|rejectBeforeWrite\(|\battest\(/.test(l)) return false;
        if (/status: 204/.test(l)) return false;
        return true;
      });
      check(`C ${name}: every non-2xx return attested, or a 500`, bad.length === 0, bad);
    }
  }
  const delSrc = readFileSync(join(__dirname, '../apps/web/app/api/plans/[planId]/route.ts'), 'utf8');
  check('C DELETE has no cancel -> delete fallback (deletePlannedActivity only under the remove intent)', (delSrc.match(/deletePlannedActivity\(/g) ?? []).length === 1 && /if \(intent === 'cancel'\) \{[\s\S]*?return NextResponse\.json\(plan\);\s*\}\s*await deletePlannedActivity/.test(delSrc));
  const dbSrc = readFileSync(join(__dirname, '../apps/web/lib/db.ts'), 'utf8');
  const fn = (name: string) => dbSrc.slice(dbSrc.indexOf(`export async function ${name}`), dbSrc.indexOf('\nexport ', dbSrc.indexOf(`export async function ${name}`) + 10));
  check('C logPlannedActivity rolls back through rollbackOrDiscard (no swallowed ROLLBACK)', /rollbackOrDiscard\(client, err\)/.test(fn('logPlannedActivity')) && !/ROLLBACK'\)\.catch/.test(fn('logPlannedActivity')));
  const moveSrc = readFileSync(join(__dirname, '../apps/web/lib/planMove.ts'), 'utf8');
  check('C movePlannedActivity rolls back through rollbackOrDiscard', /rollbackOrDiscard\(client, err\)/.test(moveSrc) && !/ROLLBACK'\)\.catch/.test(moveSrc));
  const postSrc = readFileSync(join(__dirname, '../apps/web/app/api/plans/route.ts'), 'utf8');
  check('C POST /api/plans: a failed ROLLBACK becomes TransactionRollbackError and is thrown before any answer; the connection is released with it', /await client\.query\('ROLLBACK'\)\.catch\(\(rollbackErr: unknown\) => \{ discard = new TransactionRollbackError\(err, rollbackErr\); \}\);\s*[\s\S]{0,600}?if \(discard\) throw discard;/.test(postSrc) && /client\.release\(discard\)/.test(postSrc));
}

main()
  .catch((err) => { failed++; console.log(`FAIL exception ${err instanceof Error ? err.stack : String(err)}`); })
  .finally(async () => {
    await pool.end().catch(() => {});
    I.complete(() => {
      console.log(`${passed} passed, ${failed} failed`);
      process.exit(failed === 0 ? 0 : 1);
    }, (label) => { failed++; console.log(`FAIL ${label}`); });
  });
