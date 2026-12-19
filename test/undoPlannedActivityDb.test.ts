/**
 * AURA-UX-02-I2 -- live-DB proof of Undo after Done or Skip, through the real route handlers
 * (POST /api/plans/[planId]/log, .../skip, .../undo) and the real DB functions:
 * everything Done wrote is reversed together (plan, HabitLog, goal evidence, linked Capture), a later Done
 * counts again exactly once, and a plan that changed since, is too old or is not the caller's is never touched.
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/undoPlannedActivityDb.test.ts
 */
import {
  upsertUserByEmail, createCapture, getCaptureWithLinkedPlanStatus, createGoalWithActivities, addGoalActivity, deleteGoal,
  listGoalActivitiesWithLinkedPlanStatus, createPlannedActivity, cancelPlannedActivity, beginTransaction,
} from '../apps/web/lib/db';
import { persistAcceptedConstructedDay } from '../apps/web/lib/dayConstructorAcceptancePersistence';
import { deriveCaptureState } from '../apps/web/lib/captures';
import { deriveGoalActivityState } from '../apps/web/lib/goals';
import { acceptRestoredPlan } from '../apps/web/lib/planWriteOutcome';
import { isAttestedRejection } from '../apps/web/lib/writeOutcomeContract';
import { POST as skipRoute } from '../apps/web/app/api/plans/[planId]/skip/route';
import { POST as logRoute } from '../apps/web/app/api/plans/[planId]/log/route';
import { POST as undoRoute } from '../apps/web/app/api/plans/[planId]/undo/route';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) passed += 1; else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}
const TZ = 'Asia/Kolkata';
const HOUR = 3600_000;
const RUN = `${Date.now()}`;
async function sql(t: string, p: unknown[] = []): Promise<any[]> {
  const c = await beginTransaction();
  try { const r = await c.query(t, p); await c.query('COMMIT'); return r.rows; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

async function main() {
  // Fresh accounts each run: nothing here depends on, or leaves state for, another run.
  const user = (name: string) => upsertUserByEmail({ email: `test-undo-${name}-${RUN}@example.com`, cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  const A = await user('a');
  const B = await user('b');
  const tokens = { a: await createTestSessionToken(A.id, A.email), b: await createTestSessionToken(B.id, B.email) };
  const call = async (route: any, planId: string, body: unknown = {}, token: string | null = tokens.a) => {
    const req: any = { cookies: { get: (n: string) => (token && n === TEST_SESSION_COOKIE ? { value: token } : undefined) }, json: async () => body };
    const res = await route(req, { params: { planId } });
    const attested = res.status >= 400 && isAttestedRejection(res);
    return { status: res.status as number, body: JSON.parse(JSON.stringify(await res.json())), attested };
  };
  const log = (id: string, body?: unknown) => call(logRoute, id, body);
  const skip = (id: string) => call(skipRoute, id);
  const undo = (id: string, outcome: unknown, token?: string | null) => call(undoRoute, id, { outcome }, token);
  const row = async (id: string) => (await sql(`SELECT * FROM "PlannedActivity" WHERE id = $1`, [id]))[0];
  const logs = async () => Number((await sql(`SELECT count(*)::int AS n FROM "HabitLog" WHERE "userId" = $1`, [A.id]))[0].n);
  const evidence = async (id: string) => sql(`SELECT * FROM "GoalActivityExecution" WHERE "plannedActivityId" = $1`, [id]);
  let seq = 0;
  const mk = (startMs = 2 * HOUR) => createPlannedActivity({ userId: A.id, title: `Undo ${RUN}-${seq++}`, plannedStartAt: new Date(Date.now() + startMs), plannedEndAt: new Date(Date.now() + startMs + HOUR), durationMinutes: 60, windowType: 'NEUTRAL' });
  const untouched = (before: any, after: any) => ['title', 'activityId', 'plannedStartAt', 'plannedEndAt', 'durationMinutes', 'schedulingMode', 'windowType', 'score', 'createdAt'].every((k) => String(before[k]) === String(after[k]));
  const goals: string[] = [];
  /** A plan for a goal activity or capture, saved the way the app saves it (far-future days, one per call). */
  let dayNo = 1;
  const planned = async (title: string, link: { goal?: string; capture?: string }) => {
    const day = `2038-03-${String(dayNo++).padStart(2, '0')}`;
    const at = (h: number, m = 0) => new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
    const request: any = { clientRequestId: `undo-${RUN}-${dayNo}`, constructionWindow: { date: day, start: at(9), end: at(17), timezone: TZ, source: 'EXPLICIT_RANGE' }, proposedItems: [{ intentId: 'i', title, start: at(10), end: at(10, 30), placementSource: 'SELECTED_CANDIDATE' }] };
    const saved: any = await persistAcceptedConstructedDay(A.id, request, at(8), link.goal ? new Map([['i', link.goal]]) : new Map(), link.capture ? new Map([['i', link.capture]]) : new Map());
    if (saved.status !== 'SAVED') throw new Error(`setup: ${JSON.stringify(saved)}`);
    return saved.plans[0].id as string;
  };

  try {
    // ---- an ordinary plan ----
    const p = await mk();
    const before = await row(p.id);
    const n0 = await logs();
    await log(p.id);
    const done = await row(p.id);
    const u1 = await undo(p.id, 'DONE');
    const restored = await row(p.id);
    check('1. Done then Undo: the plan is upcoming again at its own time, and its log is gone', done.status === 'LOGGED' && u1.status === 200 && restored.status === 'UPCOMING' && !restored.loggedAt && !restored.habitLogId && untouched(before, restored) && (await logs()) === n0, restored);
    check('2. the answer is a complete record Home accepts', acceptRestoredPlan(p.id)(u1.body, 200) !== null);
    const again = await undo(p.id, 'DONE');
    check('3. repeating the Undo is harmless', again.status === 200 && again.body.plan.status === 'UPCOMING' && (await logs()) === n0);
    await log(p.id);
    const wrong = await undo(p.id, 'SKIPPED');
    check('4. an Undo of Skip never reverses a Done', wrong.status === 409 && wrong.attested && (await row(p.id)).status === 'LOGGED' && (await logs()) === n0 + 1);
    const q = await mk();
    await skip(q.id);
    const u2 = await undo(q.id, 'SKIPPED');
    const qr = await row(q.id);
    check('5. Skip then Undo: upcoming again, no log ever written', u2.status === 200 && qr.status === 'UPCOMING' && !qr.skippedAt && (await logs()) === n0 + 1);
    check('6. ...and it can be skipped or done afterwards', (await log(q.id)).status === 200 && (await logs()) === n0 + 2);

    // ---- refusals ----
    const foreign = await undo(q.id, 'DONE', tokens.b);
    const nobody = await undo(q.id, 'DONE', null);
    check('7. another account gets 404, no session 401, and nothing changes', foreign.status === 404 && foreign.attested && nobody.status === 401 && (await row(q.id)).status === 'LOGGED');
    const bad = await Promise.all([undefined, 'UPCOMING', 1, null].map((outcome) => undo(q.id, outcome)));
    check('8. an unknown outcome is refused before anything is read', bad.every((r) => r.status === 400 && r.attested) && (await row(q.id)).status === 'LOGGED');
    await sql(`UPDATE "PlannedActivity" SET "loggedAt" = "loggedAt" - interval '25 hours' WHERE id = $1`, [q.id]);
    const old = await undo(q.id, 'DONE');
    check('9. older history is never rewritten (more than 24 hours)', old.status === 409 && old.attested && (await row(q.id)).status === 'LOGGED' && (await logs()) === n0 + 2);
    const c = await mk();
    await cancelPlannedActivity(A.id, c.id);
    check('10. a cancelled plan is not brought back', (await undo(c.id, 'SKIPPED')).status === 409 && (await row(c.id)).status === 'CANCELLED');

    // ---- goal progress ----
    const goal = await createGoalWithActivities({ userId: A.id, title: `Undo goal ${RUN}`, targetDate: null, activities: [] });
    goals.push(goal.goal.id);
    const state = async (id: string) => { const g: any = (await listGoalActivitiesWithLinkedPlanStatus(A.id, goal.goal.id)).find((r) => r.id === id)!; return { derived: deriveGoalActivityState({ status: g.status, plannedActivityId: g.plannedActivityId, linkedPlanStatus: g.linkedPlanStatus, everCompleted: g.everCompleted } as any), everCompleted: g.everCompleted, value: g.currentValue }; };
    const ga = (await addGoalActivity(A.id, goal.goal.id, { title: 'Read pages', activityId: null, completionRequirement: { kind: 'MEASURED_TARGET', targetValue: 20, unit: 'pages' } as any }))!;
    const gp = await planned('Read pages', { goal: ga.id });
    const g0 = await state(ga.id);
    const logged = await log(gp, { actualValue: 12 });
    const g1 = await state(ga.id);
    const ev1 = await evidence(gp);
    const gu = await undo(gp, 'DONE');
    const g2 = await state(ga.id);
    check('11. Done on a goal activity completes it with its value; Undo takes the progress back', g0.derived === 'PLANNED' && logged.status === 200 && g1.derived === 'COMPLETED' && Number(g1.value) === 12 && ev1.length === 1 && gu.status === 200 && JSON.stringify(g2) === JSON.stringify(g0) && (await evidence(gp)).length === 0, { g0, g1, g2, logged });
    await log(gp, { actualValue: 20 });
    const g3 = await state(ga.id);
    check('12. done again after the Undo counts once, with the new value', g3.derived === 'COMPLETED' && Number(g3.value) === 20 && (await evidence(gp)).length === 1);
    await undo(gp, 'DONE');
    await skip(gp);
    await undo(gp, 'SKIPPED');
    check('13. after Undo of a Skip the goal activity is planned again', (await state(ga.id)).derived === 'PLANNED');

    // ---- a weekly rhythm ----
    const weekly = (await addGoalActivity(A.id, goal.goal.id, { title: 'Walk', activityId: null, rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 3 } as any }))!;
    const w1 = await planned('Walk', { goal: weekly.id });
    await log(w1);
    const doneWalks = async () => Number((await sql(`SELECT count(*)::int AS n FROM "GoalActivityOccurrence" o JOIN "PlannedActivity" p ON p.id = o."plannedActivityId" WHERE o."goalActivityId" = $1 AND p.status = 'LOGGED'`, [weekly.id]))[0].n);
    const occ = async () => sql(`SELECT id, "plannedActivityId" FROM "GoalActivityOccurrence" WHERE "goalActivityId" = $1`, [weekly.id]);
    const occBefore = await occ();
    const counted = await doneWalks();
    await undo(w1, 'DONE');
    check('14. a weekly occurrence is counted when done and not after Undo; the occurrence itself stays', occBefore.length === 1 && counted === 1 && (await doneWalks()) === 0 && (await evidence(w1)).length === 0 && JSON.stringify(await occ()) === JSON.stringify(occBefore), { occBefore, counted });

    // ---- a captured task ----
    const cap = await createCapture(A.id, 'Call John');
    const cp = await planned('Call John', { capture: cap.id });
    const capState = async () => { const x = (await getCaptureWithLinkedPlanStatus(A.id, cap.id))!; return deriveCaptureState({ status: x.status, completedAt: x.completedAt, linkedPlanStatus: x.linkedPlanStatus }); };
    await log(cp);
    const capDone = await capState();
    await undo(cp, 'DONE');
    check('15. a captured task completed by Done is planned again after Undo', capDone === 'COMPLETED' && (await capState()) === 'PLANNED', { capDone, now: await capState() });
    const earlier = new Date(Date.now() - 5 * HOUR);
    await sql(`UPDATE "Capture" SET "completedAt" = $2 WHERE id = $1`, [cap.id, earlier]);
    await log(cp);
    await undo(cp, 'DONE');
    const kept = (await getCaptureWithLinkedPlanStatus(A.id, cap.id))!;
    check('16. a completion recorded earlier, not by this Done, is kept', new Date(kept.completedAt!).getTime() === earlier.getTime());

    // ---- races: never half an Undo ----
    let consistent = true;
    for (let i = 0; i < 10; i++) {
      const r = await planned('Read pages', {});
      await log(r);
      const l0 = await logs();
      const answers = await Promise.all([undo(r, 'DONE'), undo(r, 'DONE'), i % 2 ? skip(r) : log(r)]);
      const end = await row(r);
      const has = Number((await sql(`SELECT count(*)::int AS n FROM "HabitLog" WHERE "originatingPlannedActivityId" = $1`, [r]))[0].n);
      const valid = (end.status === 'UPCOMING' && has === 0 && !end.loggedAt && !end.skippedAt && !end.habitLogId)
        || (end.status === 'LOGGED' && has === 1 && !!end.loggedAt && !!end.habitLogId)
        || (end.status === 'SKIPPED' && has === 0 && !!end.skippedAt && !end.loggedAt && !end.habitLogId);
      if (!valid || answers.some((x) => x.status >= 500) || (await logs()) !== l0 - 1 + has) consistent = false;
    }
    check('17. Undo racing Undo, Done and Skip (x10) always ends in one consistent state, with exactly its own log', consistent);
    const orphans = await sql(`SELECT count(*)::int AS n FROM "HabitLog" h WHERE h."userId" = $1 AND NOT EXISTS (SELECT 1 FROM "PlannedActivity" p WHERE p."habitLogId" = h.id)`, [A.id]);
    check('18. no log is left behind without its plan', Number(orphans[0].n) === 0);
  } finally {
    for (const id of [A.id, B.id]) {
      await sql(`DELETE FROM "Capture" WHERE "userId" = $1`, [id]).catch(() => {});
      await sql(`DELETE FROM "PlanCreationIdempotency" WHERE "userId" = $1`, [id]).catch(() => {});
      await sql(`DELETE FROM "GoalActivityExecution" WHERE "userId" = $1`, [id]).catch(() => {});
      await sql(`DELETE FROM "PlannedActivity" WHERE "userId" = $1`, [id]).catch(() => {});
      await sql(`DELETE FROM "HabitLog" WHERE "userId" = $1`, [id]).catch(() => {});
    }
    for (const g of goals) await deleteGoal(A.id, g).catch(() => {});
    for (const id of [A.id, B.id]) await sql(`DELETE FROM "User" WHERE id = $1`, [id]).catch(() => {});
  }
}
main().catch((e) => { failed += 1; console.error(e); }).finally(() => { console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed === 0 ? 0 : 1); });
