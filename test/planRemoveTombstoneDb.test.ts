/**
 * AURA-PLAN-WRITE-01 (removal tombstone) -- an explicit hard removal (DELETE /api/plans/:id?intent=remove) keeps
 * the plan's save identity, unlinked, so a replay of that identity is refused (attested 409
 * PLAN_REQUEST_SUPERSEDED, planStatus REMOVED) and never recreates the plan. No schema change: the claim is
 * unlinked before the delete, inside one transaction under the per-user scheduling lock, so the
 * plannedActivityId FK's ON DELETE CASCADE (migration 0025) no longer removes it. Real Plan routes, real
 * (throwaway) database. Requires DATABASE_URL and AUTH_SECRET.
 *
 *   D  delayed replay after removal (LOGGED and CANCELLED): refused, attested, no plan created, identity kept;
 *   K  concurrent removal and replay: removal waits for the lock; both orders and free races never recreate;
 *   P  repeated removal: 404 attested, the tombstone stays and still refuses;
 *   T  transaction rollback: a refused removal (and a failed ROLLBACK) keeps the claim linked; a lost COMMIT
 *      reply is an unattested 500 whose committed tombstone still refuses the replay;
 *   N  intentional new scheduling: a fresh identity, and a keyless save, schedule again;
 *   X  cross-account isolation: identities are per account; another account can neither remove nor unlink;
 *   Z  account deletion removes every tombstone of that account and nothing of another;
 *   L  legacy identities (pre-I1 deterministic Day Builder keys, pre-I1 orphan claims) cannot recreate; Day
 *      Constructor / goal-rhythm acceptance claims keep their established cascade;
 *   C  source guard: lock, unlink-before-delete in one transaction, refusal before any claim.
 */
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { boundHeaders } from './rel04BoundTestHeaders';
import { guardSuite } from './suiteIntegrity';
import { isAttestedRejection } from '../apps/web/lib/writeOutcomeContract';
const db = require('../apps/web/lib/db');
const plansRoute = require('../apps/web/app/api/plans/route');
const planRoute = require('../apps/web/app/api/plans/[planId]/route');
const logRoute = require('../apps/web/app/api/plans/[planId]/log/route');
// The SAME pg module the app's pool uses (fault injection only; restored after each use).
const pg = require(require.resolve('pg', { paths: [resolve(__dirname, '../apps/web/lib')] }));

const I = guardSuite('planRemoveTombstoneDb', ['D', 'K', 'P', 'T', 'N', 'X', 'Z', 'L', 'C'], { timeoutMs: 300_000 });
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isRemovedRefusal = (r: Res) => r.status === 409 && r.body?.code === 'PLAN_REQUEST_SUPERSEDED' && r.body?.planStatus === 'REMOVED' && attested(r);

let slot = 0;
/** A future, whole-minute, non-overlapping one-hour slot per plan. */
function nextSlot(): { plannedStartAt: string; plannedEndAt: string } {
  slot++;
  const start = new Date(Date.UTC(2032, 0, 1) + slot * 3 * 3600_000);
  return { plannedStartAt: start.toISOString(), plannedEndAt: new Date(start.getTime() + 3600_000).toISOString() };
}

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

async function main() {
  const tag = `pwtomb-${Date.now()}`;
  const mkUser = (s: string) => db.upsertUserByEmail({ email: `${tag}-${s}@pw.aura.local`, cityName: 'Test', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const user = await mkUser('a');
  const other = await mkUser('b');
  const token = await createTestSessionToken(user.id, user.email);
  const otherToken = await createTestSessionToken(other.id, other.email);
  let n = 0;
  /** A keyed save body; resend the SAME object to replay it. */
  const body = (key: string | null, over: Record<string, unknown> = {}) => ({ title: `Tomb ${++n}`, ...nextSlot(), durationMinutes: 60, windowType: 'ABHIJIT', ...(key ? { clientRequestId: key } : {}), ...over });
  const post = (as: string, b: unknown) => call(plansRoute.POST(req(as, b)));
  const claimOf = async (userId: string, key: string) => (await q(`SELECT "plannedActivityId" FROM "PlanCreationIdempotency" WHERE "userId" = $1 AND "clientRequestId" = $2`, [userId, key])).rows;
  const plansTitled = async (userId: string, title: string) => (await q(`SELECT id, status FROM "PlannedActivity" WHERE "userId" = $1 AND title = $2`, [userId, title])).rows;
  const planCount = async (userId: string) => Number((await q(`SELECT count(*) FROM "PlannedActivity" WHERE "userId" = $1`, [userId])).rows[0].count);
  /** Keyed save -> cancel (or log) -> explicit remove. Returns the body, plan id and remove response. */
  const removedPlan = async (as: string, key: string, how: 'cancel' | 'log', over: Record<string, unknown> = {}) => {
    const b = body(key, over);
    const saved = await post(as, b);
    if (how === 'cancel') await del(as, saved.body.id);
    else await call(logRoute.POST(req(as), p(saved.body.id)));
    const removed = await del(as, saved.body.id, 'remove');
    return { b, id: saved.body.id as string, saved, removed };
  };

  // ---- D: delayed replay after hard removal ------------------------------------------------------
  I.ran('D');
  for (const how of ['log', 'cancel'] as const) {
    const key = `plan-tab:${tag}-d-${how}`;
    const { b, id, saved, removed } = await removedPlan(token, key, how);
    check(`D ${how}: keyed save then remove succeeds (200 then 204) and the plan is gone`, saved.status === 200 && removed.status === 204 && (await plansTitled(user.id, b.title)).length === 0, { saved: saved.status, removed: removed.status });
    const kept = await claimOf(user.id, key);
    check(`D ${how}: the save identity is KEPT, unlinked (not cascaded with the plan)`, kept.length === 1 && kept[0].plannedActivityId === null, kept);
    const before = await planCount(user.id);
    const replay = await post(token, b);
    check(`D ${how}: a delayed replay of that identity is an attested 409 PLAN_REQUEST_SUPERSEDED / REMOVED`, isRemovedRefusal(replay), { status: replay.status, body: replay.body });
    check(`D ${how}: the replay created no plan`, (await planCount(user.id)) === before && (await plansTitled(user.id, b.title)).length === 0);
    const again = await post(token, b);
    check(`D ${how}: a second replay is refused the same way and still creates nothing; the identity is unchanged`, isRemovedRefusal(again) && (await planCount(user.id)) === before && JSON.stringify(await claimOf(user.id, key)) === JSON.stringify(kept));
    check(`D ${how}: the removed plan id is not reused by anything`, (await q(`SELECT 1 FROM "PlannedActivity" WHERE id = $1`, [id])).rows.length === 0);
  }

  // ---- K: concurrent removal and replay ----------------------------------------------------------
  I.ran('K');
  const lockKey = `day-constructor-accept:${user.id}`;
  for (const order of ['remove-first', 'replay-first'] as const) {
    const key = `plan-tab:${tag}-k-${order}`;
    const b = body(key);
    const saved = await post(token, b);
    await del(token, saved.body.id);
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
    let firstDone = false;
    const first = order === 'remove-first' ? del(token, saved.body.id, 'remove') : post(token, b);
    first.then(() => { firstDone = true; }, () => { firstDone = true; });
    await sleep(400);
    const stillThere = (await q(`SELECT status FROM "PlannedActivity" WHERE id = $1`, [saved.body.id])).rows[0]?.status;
    check(`K ${order}: while the per-user scheduling lock is held, the first operation waits (nothing removed yet)`, !firstDone && stillThere === 'CANCELLED', { firstDone, stillThere });
    const second = order === 'remove-first' ? post(token, b) : del(token, saved.body.id, 'remove');
    await sleep(200);
    await holder.query('COMMIT');
    holder.release();
    const [r1, r2] = await Promise.all([first, second]);
    const [rm, rp] = order === 'remove-first' ? [r1, r2] : [r2, r1];
    const replayOk = order === 'remove-first' ? isRemovedRefusal(rp) : rp.status === 200 && rp.body?.id === saved.body.id && rp.body?.status === 'CANCELLED';
    check(`K ${order}: removal 204; the replay answers ${order === 'remove-first' ? 'REMOVED (409, attested)' : 'the cancelled plan unchanged (200)'}; no plan recreated`, rm.status === 204 && replayOk && (await plansTitled(user.id, b.title)).length === 0, { rm: rm.status, rp: [rp.status, rp.body?.code ?? rp.body?.status] });
    const late = await post(token, b);
    check(`K ${order}: a later replay is refused as REMOVED`, isRemovedRefusal(late) && (await plansTitled(user.id, b.title)).length === 0);
  }
  // Free races: removal and replay fired together, many times; never a recreated or duplicate plan.
  let raceBad: unknown[] = [];
  for (let i = 0; i < 12; i++) {
    const key = `plan-tab:${tag}-race-${i}`;
    const b = body(key);
    const saved = await post(token, b);
    await del(token, saved.body.id);
    const [rm, rp] = await Promise.all([del(token, saved.body.id, 'remove'), post(token, b)]);
    const rows = await plansTitled(user.id, b.title);
    const replayOk = isRemovedRefusal(rp) || (rp.status === 200 && rp.body?.id === saved.body.id && rp.body?.status === 'CANCELLED');
    if (!(rm.status === 204 && replayOk && rows.length === 0)) raceBad.push({ i, rm: rm.status, rp: [rp.status, rp.body?.code ?? rp.body?.status], rows });
  }
  check('K 12 free races (remove || replay): removal always 204, replay REMOVED or the unchanged cancelled plan, never a plan left behind', raceBad.length === 0, raceBad);

  // ---- P: repeated removal ----------------------------------------------------------------------
  I.ran('P');
  {
    const key = `plan-tab:${tag}-p`;
    const { b, id } = await removedPlan(token, key, 'cancel');
    const again = await del(token, id, 'remove');
    check('P a repeated removal is a 404 attested (nothing changed)', again.status === 404 && attested(again), again);
    const kept = await claimOf(user.id, key);
    check('P the tombstone survives the repeated removal and still refuses the replay', kept.length === 1 && kept[0].plannedActivityId === null && isRemovedRefusal(await post(token, b)) && (await plansTitled(user.id, b.title)).length === 0);
  }

  // ---- T: transaction rollback -------------------------------------------------------------------
  I.ran('T');
  {
    const key = `plan-tab:${tag}-t-upcoming`;
    const b = body(key);
    const saved = await post(token, b);
    const refused = await del(token, saved.body.id, 'remove');
    const linked = await claimOf(user.id, key);
    check('T removing an UPCOMING plan: 400 INVALID_STATE attested; the unlink is rolled back (claim still linked)', refused.status === 400 && refused.body?.code === 'INVALID_STATE' && attested(refused) && linked.length === 1 && linked[0].plannedActivityId === saved.body.id, { refused, linked });
    const replay = await post(token, b);
    check('T after the refused removal a replay is the established keyed replay (200, the same UPCOMING plan)', replay.status === 200 && replay.body?.id === saved.body.id && replay.body?.status === 'UPCOMING' && (await plansTitled(user.id, b.title)).length === 1);

    const restore = failAfter((s) => s.toUpperCase() === 'ROLLBACK', 'Synthetic ROLLBACK failure');
    let failedRollback: Res;
    try { failedRollback = await del(token, saved.body.id, 'remove'); } finally { restore(); }
    const stillLinked = await claimOf(user.id, key);
    check('T a refused removal whose ROLLBACK fails is an unattested 500; the plan and its linked claim are unchanged', failedRollback.status === 500 && !attested(failedRollback) && (await plansTitled(user.id, b.title))[0]?.status === 'UPCOMING' && stillLinked[0]?.plannedActivityId === saved.body.id, { status: failedRollback.status, stillLinked });

    const key2 = `plan-tab:${tag}-t-commit`;
    const b2 = body(key2);
    const s2 = await post(token, b2);
    await del(token, s2.body.id);
    const restore2 = failAfter((s) => s.toUpperCase() === 'COMMIT', 'Connection terminated unexpectedly');
    let lost: Res;
    try { lost = await del(token, s2.body.id, 'remove'); } finally { restore2(); }
    const tomb = await claimOf(user.id, key2);
    check('T a removal whose COMMIT reply is lost is an unattested 500 (outcome unknown), never a false failure', lost.status === 500 && !attested(lost), lost.status);
    check('T ...it did commit atomically: the plan is gone AND the tombstone exists; the replay is refused', (await plansTitled(user.id, b2.title)).length === 0 && tomb.length === 1 && tomb[0].plannedActivityId === null && isRemovedRefusal(await post(token, b2)));
  }

  // ---- N: intentional new scheduling --------------------------------------------------------------
  I.ran('N');
  {
    const key = `plan-tab:${tag}-n`;
    const { b } = await removedPlan(token, key, 'log');
    const fresh = await post(token, { ...b, clientRequestId: `plan-tab:${tag}-n-fresh` });
    check('N the same details under a FRESH identity schedule a new UPCOMING plan (explicit re-plan)', fresh.status === 200 && fresh.body?.status === 'UPCOMING' && (await plansTitled(user.id, b.title)).length === 1, fresh);
    check('N ...and the removed identity still refuses (the fresh identity did not revive it)', isRemovedRefusal(await post(token, b)) && (await plansTitled(user.id, b.title)).length === 1);
    const { b: kb } = await removedPlan(token, `plan-tab:${tag}-n2`, 'cancel');
    const { clientRequestId: _drop, ...keyless } = kb as Record<string, unknown>;
    const keylessSave = await post(token, keyless);
    check('N a keyless save of the same details after a removal keeps the established keyless path (200, new plan)', keylessSave.status === 200 && keylessSave.body?.status === 'UPCOMING' && (await plansTitled(user.id, kb.title)).length === 1, keylessSave);
  }

  // ---- X: cross-account isolation -----------------------------------------------------------------
  I.ran('X');
  {
    const key = `plan-tab:${tag}-x`;
    const { b } = await removedPlan(token, key, 'cancel');
    const otherSave = await post(otherToken, b);
    check("X another account using the same request identity is its own namespace: a normal save (200, its own plan)", otherSave.status === 200 && otherSave.body?.status === 'UPCOMING' && (await plansTitled(other.id, b.title)).length === 1, otherSave);
    check("X ...and the first account's tombstone is unchanged and still refuses its own replay", (await claimOf(user.id, key))[0]?.plannedActivityId === null && isRemovedRefusal(await post(token, b)) && (await plansTitled(user.id, b.title)).length === 0);
    const keyA = `plan-tab:${tag}-x-a`;
    const bA = body(keyA);
    const sA = await post(token, bA);
    await del(token, sA.body.id);
    const foreign = await del(otherToken, sA.body.id, 'remove');
    check("X another account cannot remove the plan (404 attested) and cannot unlink its identity", foreign.status === 404 && attested(foreign) && (await claimOf(user.id, keyA))[0]?.plannedActivityId === sA.body.id && (await plansTitled(user.id, bA.title)).length === 1, foreign);
  }

  // ---- Z: account deletion ------------------------------------------------------------------------
  I.ran('Z');
  {
    const gone = await mkUser('z');
    const goneToken = await createTestSessionToken(gone.id, gone.email);
    await removedPlan(goneToken, `plan-tab:${tag}-z1`, 'cancel');
    await removedPlan(goneToken, `plan-tab:${tag}-z2`, 'cancel');
    const before = (await q(`SELECT count(*) FROM "PlanCreationIdempotency" WHERE "userId" = $1 AND "plannedActivityId" IS NULL`, [gone.id])).rows[0].count;
    const othersBefore = (await q(`SELECT count(*) FROM "PlanCreationIdempotency" WHERE "userId" <> $1`, [gone.id])).rows[0].count;
    await q(`DELETE FROM "AuthSession" WHERE "userId" = $1`, [gone.id]).catch(() => {});
    await q(`DELETE FROM "User" WHERE id = $1`, [gone.id]);
    const after = (await q(`SELECT count(*) FROM "PlanCreationIdempotency" WHERE "userId" = $1`, [gone.id])).rows[0].count;
    const othersAfter = (await q(`SELECT count(*) FROM "PlanCreationIdempotency" WHERE "userId" <> $1`, [gone.id])).rows[0].count;
    check('Z deleting the account removes every tombstone of that account (User FK ON DELETE CASCADE) and no other account\'s claims', Number(before) === 2 && Number(after) === 0 && othersAfter === othersBefore, { before, after, othersBefore, othersAfter });
  }

  // ---- L: legacy identities and acceptance claims ------------------------------------------------
  I.ran('L');
  {
    const legacyKey = `daybuilder:walk-${tag}:2026-12-04`; // pre-I1 deterministic Day Builder key (REL-05 clients)
    const { b, removed } = await removedPlan(token, legacyKey, 'cancel');
    check('L a legacy deterministic Day Builder key is kept on removal like any /api/plans identity', removed.status === 204 && (await claimOf(user.id, legacyKey))[0]?.plannedActivityId === null);
    check('L ...so a stale pre-I1 client re-sending it cannot recreate the removed plan (attested REMOVED, nothing created)', isRemovedRefusal(await post(token, b)) && (await plansTitled(user.id, b.title)).length === 0);
    const orphanKey = `daybuilder:orphan-${tag}:2026-11-01`;
    await q(`INSERT INTO "PlanCreationIdempotency" ("userId", "clientRequestId") VALUES ($1, $2)`, [user.id, orphanKey]); // a pre-I1 unfilled orphan
    const ob = body(orphanKey);
    const orphanReplay = await post(token, ob);
    check('L a pre-I1 orphan (unlinked) claim is refused alike: attested, nothing written, claim unchanged', isRemovedRefusal(orphanReplay) && (await plansTitled(user.id, ob.title)).length === 0 && (await claimOf(user.id, orphanKey))[0]?.plannedActivityId === null, orphanReplay);

    // Day Constructor / goal-rhythm acceptance claims keep their cascade; unrelated claims are untouched.
    const key = `plan-tab:${tag}-l-mixed`;
    const mb = body(key);
    const saved = await post(token, mb);
    const dcKey = `day-constructor:9:${tag.slice(0, 9)}:intent-1`;
    await q(`INSERT INTO "PlanCreationIdempotency" ("userId", "clientRequestId", "plannedActivityId") VALUES ($1, $2, $3)`, [user.id, dcKey, saved.body.id]);
    const unrelatedKey = `weekly-binding:${tag}`; // an unlinked binding claim of another flow
    await q(`INSERT INTO "PlanCreationIdempotency" ("userId", "clientRequestId") VALUES ($1, $2)`, [user.id, unrelatedKey]);
    const keepKey = `plan-tab:${tag}-l-keep`;
    const keepSaved = await post(token, body(keepKey));
    await del(token, saved.body.id);
    const rm = await del(token, saved.body.id, 'remove');
    check('L removal of a plan that also carries a Day Constructor acceptance claim: that claim cascades exactly as before', rm.status === 204 && (await claimOf(user.id, dcKey)).length === 0);
    check('L ...while its /api/plans identity is kept unlinked', (await claimOf(user.id, key))[0]?.plannedActivityId === null);
    check("L ...and other claims (another plan's, an unlinked binding claim) are untouched", (await claimOf(user.id, keepKey))[0]?.plannedActivityId === keepSaved.body.id && (await claimOf(user.id, unrelatedKey)).length === 1);
  }

  // ---- C: source guard ---------------------------------------------------------------------------
  I.ran('C');
  const dbSrc = readFileSync(join(__dirname, '../apps/web/lib/db.ts'), 'utf8');
  const start = dbSrc.indexOf('export async function deletePlannedActivity');
  const fnSrc = dbSrc.slice(start, dbSrc.indexOf('\nexport ', start + 10));
  const iLock = fnSrc.indexOf('pg_advisory_xact_lock');
  const iUnlink = fnSrc.indexOf('SET "plannedActivityId" = NULL');
  const iDelete = fnSrc.indexOf('DELETE FROM "PlannedActivity"');
  check('C deletePlannedActivity: one inReadCommitted transaction; per-user lock, then unlink, then delete', /await inReadCommitted\(async \(client\) =>/.test(fnSrc) && iLock > 0 && iLock < iUnlink && iUnlink < iDelete && /day-constructor-accept:\$\{userId\}/.test(fnSrc) && !/pool\.query/.test(fnSrc));
  const postSrc = readFileSync(join(__dirname, '../apps/web/app/api/plans/route.ts'), 'utf8');
  check('C POST /api/plans: an existing unlinked claim is refused as REMOVED and never re-claimed', /\} else if \(claim\) \{[\s\S]{0,900}?code: 'PLAN_REQUEST_SUPERSEDED', planStatus: 'REMOVED'/.test(postSrc) && /\} else \{\s*\/\/ No claim yet[^\n]*\n\s*await claimPlanCreation\(/.test(postSrc));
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
