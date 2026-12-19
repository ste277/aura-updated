/**
 * AURA-UX-02-I2 -- live-DB proof of Undo after Done, Skip or Move, through the real route handlers
 * (POST /api/plans/[planId]/log, .../skip, .../move, .../undo) and the real DB functions:
 * everything Done wrote is reversed together (plan, HabitLog, goal evidence, linked Capture), a later Done
 * counts again exactly once, and a plan that changed since, is too old or is not the caller's is never touched.
 * A goal activity or captured task planned again in between is never planned twice, whatever tab did it.
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/undoPlannedActivityDb.test.ts
 */
import {
  archiveGoal,
  upsertUserByEmail, createCapture, getCaptureWithLinkedPlanStatus, createGoalWithActivities, addGoalActivity, deleteGoal,
  listGoalActivitiesWithLinkedPlanStatus, createPlannedActivity, cancelPlannedActivity, beginTransaction, deleteSavedPerson,
} from '../apps/web/lib/db';
import { persistAcceptedConstructedDay } from '../apps/web/lib/dayConstructorAcceptancePersistence';
import { deriveCaptureState } from '../apps/web/lib/captures';
import { deriveGoalActivityState } from '../apps/web/lib/goals';
import { acceptRestoredPlan } from '../apps/web/lib/planWriteOutcome';
import { isAttestedRejection } from '../apps/web/lib/writeOutcomeContract';
import { POST as skipRoute } from '../apps/web/app/api/plans/[planId]/skip/route';
import { POST as logRoute } from '../apps/web/app/api/plans/[planId]/log/route';
import { POST as moveRoute, GET as movePreviewRoute } from '../apps/web/app/api/plans/[planId]/move/route';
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
  // As Home does it: the links a Skip answered go back with its Undo, and a Move's Undo names the plan it created.
  const linksOf = new Map<string, unknown>();
  const skip = async (id: string) => { const r = await call(skipRoute, id); if (r.body.links) linksOf.set(id, r.body.links); return r; };
  const move = (id: string, to: Date, extra: object = {}) => call(moveRoute, id, { newStartAt: to.toISOString(), ...extra });
  const preview = async (id: string, to: Date, token: string | null = tokens.a) => {
    const req: any = { cookies: { get: (n: string) => (token && n === TEST_SESSION_COOKIE ? { value: token } : undefined) }, nextUrl: { searchParams: new URLSearchParams({ newStartAt: to.toISOString() }) } };
    const res = await movePreviewRoute(req, { params: { planId: id } });
    return { status: res.status as number, body: JSON.parse(JSON.stringify(await res.json())) };
  };
  const undo = (id: string, outcome: unknown, token?: string | null, extra: object = {}) => call(undoRoute, id, { outcome, ...(outcome === 'SKIPPED' ? { links: linksOf.get(id) ?? { goalActivityId: null, captureId: null } } : {}), ...extra }, token);
  const row = async (id: string) => (await sql(`SELECT * FROM "PlannedActivity" WHERE id = $1`, [id]))[0];
  const logs = async () => Number((await sql(`SELECT count(*)::int AS n FROM "HabitLog" WHERE "userId" = $1`, [A.id]))[0].n);
  const evidence = async (id: string) => sql(`SELECT * FROM "GoalActivityExecution" WHERE "plannedActivityId" = $1`, [id]);
  let seq = 0;
  const T0 = Math.floor(Date.now() / 60_000) * 60_000; // Move takes whole minutes
  const mk = (startMs = (2 + 2 * seq) * HOUR) => createPlannedActivity({ userId: A.id, title: `Undo ${RUN}-${seq++}`, plannedStartAt: new Date(T0 + startMs), plannedEndAt: new Date(T0 + startMs + HOUR), durationMinutes: 60, windowType: 'NEUTRAL' });
  const untouched = (before: any, after: any) => ['title', 'activityId', 'plannedStartAt', 'plannedEndAt', 'durationMinutes', 'schedulingMode', 'windowType', 'score', 'createdAt'].every((k) => String(before[k]) === String(after[k]));
  const goals: string[] = [];
  /** A plan for a goal activity or capture, saved the way the app saves it (far-future days, one per call). */
  let dayNo = 1;
  const planned = async (title: string, link: { goal?: string; capture?: string }, onDay?: string) => {
    const n = dayNo++;
    const day = onDay ?? new Date(Date.UTC(2040, 0, n)).toISOString().slice(0, 10);
    const at = (h: number, m = 0) => new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
    const request: any = { clientRequestId: `undo-${RUN}-${n}`, constructionWindow: { date: day, start: at(9), end: at(17), timezone: TZ, source: 'EXPLICIT_RANGE' }, proposedItems: [{ intentId: 'i', title, start: at(10), end: at(10, 30), placementSource: 'SELECTED_CANDIDATE' }] };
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
    const bad = await Promise.all([...[undefined, 'UPCOMING', 1, null].map((outcome) => call(undoRoute, q.id, { outcome })), call(undoRoute, q.id, { outcome: 'SKIPPED' }), call(undoRoute, q.id, { outcome: 'SKIPPED', links: { goalActivityId: 5 } }), call(undoRoute, q.id, { outcome: 'MOVED' })]);
    check('8. an unknown outcome, or one without what it needs, is refused before anything is read', bad.every((r) => r.status === 400 && r.attested) && (await row(q.id)).status === 'LOGGED');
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

    // ---- skip in one tab, planned again in another, Undo in the first ----
    const book = (await addGoalActivity(A.id, goal.goal.id, { title: 'Book dentist', activityId: null }))!;
    const first = await planned('Book dentist', { goal: book.id });
    await skip(first);
    const second = await planned('Book dentist', { goal: book.id });
    const twice = await undo(first, 'SKIPPED');
    const pointer = async () => (await sql(`SELECT "plannedActivityId" FROM "GoalActivity" WHERE id = $1`, [book.id]))[0].plannedActivityId;
    check('19. a goal activity planned again meanwhile is never planned twice: refused, naming the new plan; nothing changed', twice.status === 409 && twice.attested && twice.body.code === 'REPLANNED' && twice.body.other.planId === second && twice.body.other.title === 'Book dentist' && (await row(first)).status === 'SKIPPED' && (await row(second)).status === 'UPCOMING' && (await pointer()) === second, twice);
    await skip(second);
    const back = await undo(first, 'SKIPPED');
    check('20. once that new plan is itself skipped, Undo restores the first AND its goal link, so its progress counts', back.status === 200 && (await pointer()) === first && (await log(first)).status === 200 && (await state(book.id)).derived === 'COMPLETED', { back, pointer: await pointer() });
    check('21. ...and then the second cannot come back beside it', (await undo(second, 'SKIPPED')).body.code === 'REPLANNED' && (await row(second)).status === 'SKIPPED');
    const cap2 = await createCapture(A.id, 'Buy paper');
    const c1 = await planned('Buy paper', { capture: cap2.id });
    await skip(c1);
    const c2 = await planned('Buy paper', { capture: cap2.id });
    const capTwice = await undo(c1, 'SKIPPED');
    check('22. the same for a captured task', capTwice.body.code === 'REPLANNED' && capTwice.body.other.planId === c2 && (await row(c1)).status === 'SKIPPED' && (await getCaptureWithLinkedPlanStatus(A.id, cap2.id))!.plannedActivityId === c2);

    // ---- a weekly target filled up meanwhile ----
    const swim = (await addGoalActivity(A.id, goal.goal.id, { title: 'Swim', activityId: null, rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 2 } as any }))!;
    const s1 = await planned('Swim', { goal: swim.id }, '2038-04-06');
    await planned('Swim', { goal: swim.id }, '2038-04-07');
    await skip(s1);
    const s3 = await planned('Swim', { goal: swim.id }, '2038-04-08');
    const full = await undo(s1, 'SKIPPED');
    const weekCommitted = async () => Number((await sql(`SELECT count(*)::int AS n FROM "GoalActivityOccurrence" o JOIN "PlannedActivity" p ON p.id = o."plannedActivityId" WHERE o."goalActivityId" = $1 AND p.status = 'UPCOMING'`, [swim.id]))[0].n);
    check('23. a weekly goal already fully planned without it is not over-planned by Undo', full.status === 409 && full.body.code === 'GOAL_WEEK_FULL' && (await row(s1)).status === 'SKIPPED' && (await weekCommitted()) === 2, full);
    await skip(s3);
    check('24. when there is room again, the same Undo works', (await undo(s1, 'SKIPPED')).status === 200 && (await weekCommitted()) === 2);

    // ---- the freed time was used ----
    const slot = await mk(300 * HOUR);
    await skip(slot.id);
    const taker = await mk(300 * HOUR);
    const clash = await undo(slot.id, 'SKIPPED');
    const anyway = await undo(slot.id, 'SKIPPED', undefined, { allowOverlap: true });
    check('25. a skipped plan whose time was used since names that plan, and comes back only when that is accepted', clash.status === 409 && clash.body.code === 'SLOT_TAKEN' && clash.body.other.planId === taker.id && anyway.status === 200 && (await row(slot.id)).status === 'UPCOMING', clash);

    // ---- Move ----
    const m = await mk(400 * HOUR);
    const m0 = await row(m.id);
    const moved = await move(m.id, new Date(m0.plannedStartAt.getTime() + 3 * HOUR));
    const next = moved.body.plan.id as string;
    const um = await undo(m.id, 'MOVED', undefined, { successorId: next });
    const m1 = await row(m.id);
    check('26. Undo of a Move: the original is back at its own time, the new plan is gone', moved.status === 200 && um.status === 200 && m1.status === 'UPCOMING' && !m1.movedAt && untouched(m0, m1) && (await row(next)) === undefined && acceptRestoredPlan(m.id)(um.body, 200) !== null, { um, m1 });
    check('27. repeating it is harmless, and the plan can be moved again', (await undo(m.id, 'MOVED', undefined, { successorId: next })).status === 200 && (await move(m.id, new Date(m0.plannedStartAt.getTime() + 5 * HOUR))).status === 200);
    const onward = (await sql(`SELECT id FROM "PlannedActivity" WHERE "rescheduledFromPlanId" = $1`, [m.id]))[0].id;
    check('28. the Undo of an earlier Move never removes a later one', (await undo(m.id, 'MOVED', undefined, { successorId: next })).body.code === 'CHANGED' && (await row(onward)).status === 'UPCOMING');
    await log(onward);
    const afterDone = await undo(m.id, 'MOVED', undefined, { successorId: onward });
    await undo(onward, 'DONE');
    const afterUndo = await undo(m.id, 'MOVED', undefined, { successorId: onward });
    check('29. a moved plan that was done since is not undone; after undoing that Done it is', afterDone.body.code === 'CHANGED' && afterUndo.status === 200 && (await row(m.id)).status === 'UPCOMING');
    check('30. another account can neither undo nor preview a Move', (await undo(m.id, 'MOVED', tokens.b, { successorId: onward })).status === 404 && (await preview(m.id, new Date(Date.now() + 500 * HOUR), tokens.b)).status === 404 && (await preview(m.id, new Date(Date.now() + 500 * HOUR), null)).status === 401);

    // ---- Move of a goal activity, a weekly session and a captured task keeps and returns every link ----
    const call1 = (await addGoalActivity(A.id, goal.goal.id, { title: 'Call school', activityId: null }))!;
    const g5 = await planned('Call school', { goal: call1.id });
    const cap3 = await createCapture(A.id, 'Fix lamp');
    const k1 = await planned('Fix lamp', { capture: cap3.id });
    const r1 = await planned('Swim', { goal: swim.id }, '2038-05-05');
    const occRow = async () => (await sql(`SELECT "plannedActivityId", "scheduledWeekStart", "scheduledLocalDate" FROM "GoalActivityOccurrence" WHERE "goalActivityId" = $1 AND "plannedActivityId" IN (SELECT id FROM "PlannedActivity" WHERE id = $2 OR "rescheduledFromPlanId" = $2)`, [swim.id, r1]))[0];
    const occ0 = JSON.stringify(await occRow());
    const moveAndBack = async (id: string, days: number) => { const a = await row(id); const res = await move(id, new Date(a.plannedStartAt.getTime() + days * 24 * HOUR)); return { res, occ: JSON.stringify(await occRow()), un: await undo(id, 'MOVED', undefined, { successorId: res.body.plan.id }) }; };
    const g6 = await moveAndBack(g5, 40);
    const k2 = await moveAndBack(k1, 41);
    const r2 = await moveAndBack(r1, 8);
    const goalBack = (await sql(`SELECT "plannedActivityId" FROM "GoalActivity" WHERE id = $1`, [call1.id]))[0].plannedActivityId;
    check('31. after Undo the goal activity, the captured task and the weekly session (with its own week and day) are back on the original plan', g6.un.status === 200 && k2.un.status === 200 && r2.un.status === 200 && goalBack === g5 && (await getCaptureWithLinkedPlanStatus(A.id, cap3.id))!.plannedActivityId === k1 && r2.occ !== occ0 && JSON.stringify(await occRow()) === occ0, { g6, k2, r2, occ0, now: await occRow() });
    check('32. ...and completing it then counts for the goal', (await log(g5)).status === 200 && (await state(call1.id)).derived === 'COMPLETED');

    // ---- overlaps while moving ----
    const busy = await mk(700 * HOUR);
    const mover = await mk(710 * HOUR);
    const onto = new Date((await row(busy.id)).plannedStartAt.getTime() + 15 * 60_000);
    const look = await preview(mover.id, onto);
    const refused = await move(mover.id, onto);
    const accepted = await move(mover.id, onto, { allowOverlap: true });
    check('33. moving onto another plan: the preview and the refusal name it; an explicit choice moves it', look.status === 200 && look.body.overlap.planId === busy.id && look.body.blocked === null && refused.status === 409 && refused.attested && refused.body.code === 'CONFLICT' && refused.body.conflict.planId === busy.id && accepted.status === 200, { look, refused });
    const day1 = await planned('Swim', { goal: swim.id }, '2038-06-01');
    await planned('Swim', { goal: swim.id }, '2038-06-08');
    await planned('Swim', { goal: swim.id }, '2038-06-09');
    const fullWeek = new Date('2038-06-10T10:00:00Z');
    const hard = await move(day1, fullWeek, { allowOverlap: true });
    check('34. accepting an overlap lifts no other rule: a full week stays refused, and the preview says so', hard.status === 409 && hard.body.code === 'CAPACITY_EXCEEDED' && (await preview(day1, fullWeek)).body.blocked === 'CAPACITY_EXCEEDED' && (await move(mover.id, new Date(Date.now() - HOUR), { allowOverlap: true })).status !== 200);
    // Chennai, Tuesday 2 March 2038: Rahu Kalam is in the afternoon (about 15:00 to 16:30 IST).
    const rahu = await preview(busy.id, new Date('2038-03-02T10:00:00Z'));
    const calm = await preview(busy.id, new Date('2038-03-02T14:30:00Z'));
    check('35. the preview names the caution periods of the chosen day, and none when there is none', /Rahu Kalam/.test(rahu.body.cautions) && calm.body.cautions === '', { rahu: rahu.body, calm: calm.body });
    await sql(`UPDATE "PlannedActivity" SET "eventTimezone" = 'Europe/London', "eventLocationName" = 'London' WHERE id = $1`, [busy.id]);
    check('36. for a plan with its own location no caution is claimed either way', (await preview(busy.id, new Date('2038-03-02T10:00:00Z'))).body.cautions === null);
    const everything = async () => JSON.stringify([await sql(`SELECT * FROM "PlannedActivity" WHERE "userId" = $1 ORDER BY id`, [A.id]), await sql(`SELECT * FROM "GoalActivityOccurrence" WHERE "userId" = $1 ORDER BY id`, [A.id]), await sql(`SELECT * FROM "GoalActivity" WHERE "userId" = $1 ORDER BY id`, [A.id])]);
    const before37 = await everything();
    await preview(busy.id, new Date('2038-03-02T10:00:00Z'));
    await preview(day1, fullWeek);
    await preview(mover.id, onto);
    check('37. previews change nothing at all', (await everything()) === before37);
    const shareIt = (planId: string) => sql(`INSERT INTO "AuraMoment" (id, "ownerUserId", "publicToken", scope, source, "activityId", "activityTitle", "startAt", "endAt", timezone, "plannedActivityId")
      VALUES (gen_random_uuid()::text, $1, gen_random_uuid()::text, 'SHARED', 'PLAN', 'date-night', 'Shared', now() + interval '40 days', now() + interval '41 days', $2, $3)`, [A.id, TZ, planId]);
    await shareIt(busy.id);
    check('37b. a plan shared in a live Moment is said to be unmovable before the user tries', (await preview(busy.id, new Date('2038-03-02T10:00:00Z'))).body.blocked === 'HAS_LINKED_MOMENT' && (await move(busy.id, new Date('2038-03-02T10:00:00Z'))).body.code === 'HAS_LINKED_MOMENT');

    // ---- the once-a-day rule, repeated Skips, a task finished meanwhile, moves undone out of order ----
    const daily = (await addGoalActivity(A.id, goal.goal.id, { title: 'Stretch', activityId: null, rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 5 } as any }))!;
    const d1 = await planned('Stretch', { goal: daily.id }, '2038-07-06');
    await skip(d1);
    await planned('Stretch', { goal: daily.id }, '2038-07-06');
    const dayFull = await undo(d1, 'SKIPPED');
    check('40. one a day: the refusal is about that day, not the week', dayFull.status === 409 && dayFull.body.code === 'GOAL_DAY_FULL' && (await row(d1)).status === 'SKIPPED', dayFull);
    const linked = (await addGoalActivity(A.id, goal.goal.id, { title: 'Renew pass', activityId: null }))!;
    const l1 = await planned('Renew pass', { goal: linked.id });
    await call(skipRoute, l1);
    const again2 = await skip(l1);
    check('41. a repeated Skip still knows a link that is in place, and its Undo works', again2.body.links?.goalActivityId === linked.id && (await undo(l1, 'SKIPPED')).status === 200);
    await skip(l1);
    await planned('Renew pass', { goal: linked.id });
    const plainPlan = await mk();
    await call(skipRoute, plainPlan.id);
    check('42. a repeated Skip that can no longer know says so (no links), so no Undo is promised', (await call(skipRoute, l1)).body.links === null && (await call(skipRoute, plainPlan.id)).body.links === null);
    const cap4 = await createCapture(A.id, 'Post letter');
    const c4 = await planned('Post letter', { capture: cap4.id });
    await skip(c4);
    await sql(`UPDATE "Capture" SET "completedAt" = now() WHERE id = $1`, [cap4.id]);
    check('43. a captured task finished on its own meanwhile is not planned again by Undo', (await undo(c4, 'SKIPPED')).body.code === 'CHANGED' && (await row(c4)).status === 'SKIPPED');
    const o1 = await mk(900 * HOUR);
    const o2 = (await move(o1.id, new Date(T0 + 902 * HOUR))).body.plan.id;
    const o3 = (await move(o2, new Date(T0 + 904 * HOUR))).body.plan.id;
    const outOfOrder = await undo(o1.id, 'MOVED', undefined, { successorId: o2 });
    const inOrder = [await undo(o2, 'MOVED', undefined, { successorId: o3 }), await undo(o1.id, 'MOVED', undefined, { successorId: o2 })];
    check('44. moved twice: undoing the first move first is refused; in order both work', outOfOrder.body.code === 'CHANGED' && inOrder.every((x) => x.status === 200) && (await row(o1.id)).status === 'UPCOMING' && !(await row(o2)) && !(await row(o3)));
    const p1 = await mk(920 * HOUR);
    const p2 = (await move(p1.id, new Date(T0 + 925 * HOUR))).body.plan.id;
    const squatter = await mk(920 * HOUR);
    const taken = await undo(p1.id, 'MOVED', undefined, { successorId: p2 });
    check('45. Undo of a Move whose old time was used since names that plan; the moved plan stays until the user accepts', taken.body.code === 'SLOT_TAKEN' && taken.body.other.planId === squatter.id && (await row(p2)).status === 'UPCOMING' && (await undo(p1.id, 'MOVED', undefined, { successorId: p2, allowOverlap: true })).status === 200 && !(await row(p2)));

    const h1 = await mk(940 * HOUR);
    const h2 = (await move(h1.id, new Date(T0 + 945 * HOUR))).body.plan.id;
    await shareIt(h2);
    check('47. a moved plan that was shared since is not removed by Undo', (await undo(h1.id, 'MOVED', undefined, { successorId: h2 })).body.code === 'CHANGED' && (await row(h2)).status === 'UPCOMING');

    // ---- a goal archived meanwhile: its existing plans stay, but Undo never ties a new one to it ----
    const oldGoal = await createGoalWithActivities({ userId: A.id, title: `Archived goal ${RUN}`, targetDate: null, activities: [] });
    const tieTo = async (title: string) => (await addGoalActivity(A.id, oldGoal.goal.id, { title, activityId: null }))!;
    const visa = await tieTo('Renew visa');
    const v1 = await planned('Renew visa', { goal: visa.id });
    await skip(v1);
    const v2 = await planned('Renew visa', { goal: visa.id });
    await skip(v2);
    const own = await tieTo('Pack bags');
    const bags1 = await planned('Pack bags', { goal: own.id });
    await skip(bags1);
    await archiveGoal(A.id, oldGoal.goal.id);
    const visaPlan = async () => (await sql(`SELECT "plannedActivityId" FROM "GoalActivity" WHERE id = $1`, [visa.id]))[0].plannedActivityId;
    const retied = await undo(v1, 'SKIPPED');
    check('48. Undo never ties a plan to a goal archived meanwhile: refused, nothing changed', retied.status === 409 && retied.attested && retied.body.code === 'CHANGED' && (await row(v1)).status === 'SKIPPED' && (await visaPlan()) === v2, retied);
    check('49. a plan that still holds its own link comes back, as archiving leaves existing plans alone', (await undo(bags1, 'SKIPPED')).status === 200 && (await row(bags1)).status === 'UPCOMING');

    // ---- a person deleted while their shared rhythm's Skip is undone: both finish ----
    let clean = true;
    for (let i = 0; i < 6; i++) {
      const person = (await sql(`INSERT INTO "SavedPerson" (id, "ownerUserId", name, "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, now(), now()) RETURNING id`, [A.id, `P${i}`]))[0].id;
      const g = (await addGoalActivity(A.id, goal.goal.id, { title: `With ${i}`, activityId: null, rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 5 } as any }))!;
      await sql(`UPDATE "GoalActivity" SET "savedPersonId" = $2 WHERE id = $1`, [g.id, person]);
      const a = await planned(`With ${i}`, { goal: g.id }, `2039-0${i + 3}-07`);
      const b = await planned(`With ${i}`, { goal: g.id }, `2039-0${i + 3}-08`);
      await sql(`UPDATE "PlannedActivity" SET "savedPersonId" = $3 WHERE id IN ($1, $2)`, [a, b, person]);
      await skip(a);
      const [u, del] = await Promise.all([undo(a, 'SKIPPED'), deleteSavedPerson(A.id, person).then(() => 'ok', (e: Error) => e.message)]);
      if (u.status !== 200 || del !== 'ok') { clean = false; console.log('person race', i, u, del); }
    }
    check('46. Undo racing the deletion of the person a rhythm is with (x6): no deadlock, both succeed', clean);

    // ---- an Undo racing a replan in another tab: one plan for the goal, never two ----
    let single = true;
    let undoWon = 0;
    for (let i = 0; i < 8; i++) {
      const g = (await addGoalActivity(A.id, goal.goal.id, { title: `Race ${i}`, activityId: null }))!;
      const a = await planned(`Race ${i}`, { goal: g.id }, `2039-01-${String(i + 1).padStart(2, '0')}`);
      await skip(a);
      const [u, p2] = await Promise.all([undo(a, 'SKIPPED'), planned(`Race ${i}`, { goal: g.id }, `2039-02-${String(i + 1).padStart(2, '0')}`).then((id) => id, () => null)]);
      const live = await sql(`SELECT id FROM "PlannedActivity" WHERE "userId" = $1 AND title = $2 AND status = 'UPCOMING'`, [A.id, `Race ${i}`]);
      const at = (await sql(`SELECT "plannedActivityId" FROM "GoalActivity" WHERE id = $1`, [g.id]))[0].plannedActivityId;
      if (u.status === 200) undoWon += 1;
      if (live.length !== 1 || at !== live[0].id || (u.status === 200) === (p2 !== null)) single = false;
    }
    check(`38. Undo racing a new plan for the same goal (x8): exactly one live plan, and the goal points at it (Undo won ${undoWon})`, single);
    let oneMove = true;
    for (let i = 0; i < 8; i++) {
      const a = await mk(800 * HOUR + i * 4 * HOUR);
      const t = (await row(a.id)).plannedStartAt.getTime();
      const b = (await move(a.id, new Date(t + 2 * HOUR))).body.plan.id;
      await Promise.all([undo(a.id, 'MOVED', undefined, { successorId: b }), i % 2 ? log(b) : move(b, new Date(t + 3 * HOUR))]);
      const chain = await sql(`SELECT id, status FROM "PlannedActivity" WHERE id = $1 OR id = $2 OR "rescheduledFromPlanId" = $2`, [a.id, b]);
      if (chain.filter((x) => x.status === 'UPCOMING' || x.status === 'LOGGED').length !== 1) oneMove = false;
    }
    check('39. Undo of a Move racing a Done or another Move (x8): always exactly one live plan', oneMove);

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
      await sql(`DELETE FROM "AuraMoment" WHERE "ownerUserId" = $1`, [id]).catch(() => {});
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
