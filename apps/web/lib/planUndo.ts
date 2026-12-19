/**
 * AURA-UX-02-I2 -- Undo of the Done, Skip or Move a user just made. Each reverses exactly what that action wrote, in
 * one transaction, or changes nothing and says why. Nothing is ever restored twice, and a goal activity or captured
 * task that has been planned again meanwhile keeps its new plan: the caller is told which one it is.
 *
 * Lock order (the same as the writers it can meet): the per-user planning lock that Plan saves, Day Constructor
 * acceptance and Move take, then linked people, then the plan rows, then goal evidence.
 */
import type { PoolClient } from 'pg';
import { inReadCommitted, linkCaptureToPlannedActivity, linkGoalActivityToPlannedActivity, lockGoalParentLifecycleForPlanning, skipPlannedActivity, type PlannedActivity } from './db';
import { enforceDestinationWeekCapacity, findBlockingPlan, lockLinkedPeopleBeforePlans, MovePlanError, type BlockingPlan } from './planMove';
import { getDatePartsInTimezone } from './timezone';
import { localCalendarWeekStart } from './goalActivityRhythm';

/** How long after the action it can be undone: correcting a mistake, never rewriting older history. */
export const PLAN_UNDO_WINDOW_HOURS = 24;

export type PlanUndoErrorCode =
  | 'NOT_FOUND'
  /** The plan (or, for a Move, its new plan) is no longer as that action left it. */
  | 'CHANGED'
  | 'TOO_OLD'
  /** Its goal activity or captured task has another plan now: restoring would plan it twice. */
  | 'REPLANNED'
  /** Its weekly goal target is already fully planned without it. */
  | 'GOAL_WEEK_FULL'
  /** The goal allows one a day, and that day has another now. */
  | 'GOAL_DAY_FULL'
  /** An older session cannot be placed on a day, so the once-a-day rule cannot be confirmed. */
  | 'GOAL_UNCLEAR'
  /** Another plan occupies its time now; `allowOverlap` restores it anyway. */
  | 'SLOT_TAKEN';

/** A refusal thrown inside the transaction and rolled back with it: nothing changed. */
export class PlanUndoError extends Error {
  constructor(public readonly code: PlanUndoErrorCode, message: string, public readonly other: BlockingPlan | null = null) {
    super(message);
    this.name = 'PlanUndoError';
  }
}

/** What a plan stood for when it was skipped. Skipping frees a goal activity or captured task to be planned again, and
 * planning it again moves the link away; this is how Undo can tell. */
export interface SkippedPlanLinks {
  goalActivityId: string | null;
  captureId: string | null;
}

const lockPlanning = (client: PoolClient, userId: string) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`day-constructor-accept:${userId}`]);

async function lockPlan(client: PoolClient, userId: string, planId: string): Promise<PlannedActivity & { recent: boolean | null }> {
  const found = await client.query(
    `SELECT *, (COALESCE("loggedAt", "skippedAt", "movedAt") >= now() - make_interval(hours => $3)) AS recent
       FROM "PlannedActivity" WHERE id = $1 AND "userId" = $2 FOR UPDATE`,
    [planId, userId, PLAN_UNDO_WINDOW_HOURS]
  );
  if (found.rows.length === 0) throw new PlanUndoError('NOT_FOUND', 'Plan not found.');
  return found.rows[0];
}
const withoutRecent = ({ recent: _recent, ...plan }: PlannedActivity & { recent: boolean | null }): PlannedActivity => plan as PlannedActivity;

/** Skip, plus the links it leaves behind. On a repeat (the first answer was lost, or another tab) only links that are
 * still in place can be known; with none left they are null, and this Skip is not offered an Undo. */
export async function skipPlannedActivityWithLinks(userId: string, planId: string): Promise<{ plan: PlannedActivity; links: SkippedPlanLinks | null }> {
  return inReadCommitted(async (client) => {
    const updated = await client.query(
      `UPDATE "PlannedActivity" SET status = 'SKIPPED', "skippedAt" = now(), "updatedAt" = now()
        WHERE id = $1 AND "userId" = $2 AND status = 'UPCOMING' RETURNING *`,
      [planId, userId]
    );
    const repeated = updated.rows.length === 0;
    // A weekly session keeps its own occurrence row; only a one-off goal activity or a captured task points at one plan.
    const links = await client.query(
      `SELECT (SELECT ga.id FROM "GoalActivity" ga WHERE ga."plannedActivityId" = $1 AND ga."userId" = $2
                 AND NOT EXISTS (SELECT 1 FROM "GoalActivityOccurrence" o WHERE o."plannedActivityId" = $1)) AS "goalActivityId",
              (SELECT c.id FROM "Capture" c WHERE c."plannedActivityId" = $1 AND c."userId" = $2) AS "captureId",
              EXISTS (SELECT 1 FROM "GoalActivityOccurrence" o WHERE o."plannedActivityId" = $1 AND o."userId" = $2) AS "session"`,
      [planId, userId]
    );
    const { session, ...found } = links.rows[0] as SkippedPlanLinks & { session: boolean };
    const known = !repeated || session || found.goalActivityId !== null || found.captureId !== null;
    return { plan: (updated.rows[0] ?? null) as PlannedActivity | null, links: known ? found : null };
  }).then(async ({ plan, links }) => ({ plan: plan ?? (await skipPlannedActivity(userId, planId)), links }));
}

/**
 * Done wrote exactly (logPlannedActivity): the plan's status/loggedAt/habitLogId, its HabitLog, the linked Capture's
 * completedAt (same instant; an earlier completion is kept) and, for a goal activity, its GoalActivityExecution
 * (plannedActivityId is unique, and Done is its only creator). Goal progress is derived from those rows and the
 * plan's status, so it is right again as soon as they are gone; a later Done writes new ones. A completed plan keeps
 * its goal link and its time, so nothing can have taken its place.
 */
export async function undoDone(userId: string, planId: string): Promise<PlannedActivity> {
  return inReadCommitted(async (client) => {
    const plan = await lockPlan(client, userId, planId);
    if (plan.status === 'UPCOMING') return withoutRecent(plan);
    if (plan.status !== 'LOGGED') throw new PlanUndoError('CHANGED', 'This plan has changed since.');
    if (!plan.recent) throw new PlanUndoError('TOO_OLD', 'This was recorded too long ago to undo.');
    const evidence = await client.query(`SELECT 1 FROM "GoalActivityExecution" WHERE "plannedActivityId" = $1 AND "userId" = $2`, [planId, userId]);
    if (evidence.rows.length > 0) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`goal-evidence:${userId}`]);
      await client.query(`DELETE FROM "GoalActivityExecution" WHERE "plannedActivityId" = $1 AND "userId" = $2`, [planId, userId]);
    }
    await client.query(
      `UPDATE "Capture" SET "completedAt" = NULL, "updatedAt" = now()
        WHERE "plannedActivityId" = $1 AND "userId" = $2
          AND "completedAt" = (SELECT "loggedAt" FROM "PlannedActivity" WHERE id = $1)`,
      [planId, userId]
    );
    if (plan.habitLogId) await client.query(`DELETE FROM "HabitLog" WHERE id = $1 AND "userId" = $2`, [plan.habitLogId, userId]);
    return restore(client, userId, planId);
  });
}

export async function undoSkip(userId: string, planId: string, links: SkippedPlanLinks, allowOverlap: boolean): Promise<PlannedActivity> {
  return inReadCommitted(async (client) => {
    await lockPlanning(client, userId);
    // The goal check below locks this activity's other sessions: the person they are with comes first, as everywhere.
    await lockLinkedPeopleBeforePlans(client, userId, [planId]);
    const plan = await lockPlan(client, userId, planId);
    if (plan.status === 'UPCOMING') return withoutRecent(plan);
    if (plan.status !== 'SKIPPED') throw new PlanUndoError('CHANGED', 'This plan has changed since.');
    if (!plan.recent) throw new PlanUndoError('TOO_OLD', 'This was recorded too long ago to undo.');

    if (links.goalActivityId) await reclaim(client, userId, planId, 'GoalActivity', links.goalActivityId);
    if (links.captureId) await reclaim(client, userId, planId, 'Capture', links.captureId);
    await refuseIfGoalFull(client, userId, plan, new Date(plan.plannedStartAt));
    if (!allowOverlap) await refuseIfSlotTaken(client, userId, plan, [planId]);
    return restore(client, userId, planId);
  });
}

/**
 * Undo of a Move (movePlannedActivity): the original is UPCOMING again and the plan the Move created is removed, with
 * every link it carried back on the original. Only while that new plan is exactly as the Move left it: still upcoming,
 * not moved on, not shared. The new plan is deleted, not cancelled: it exists only because of this Move, and the
 * original could otherwise never be moved again (one successor per plan).
 */
export async function undoMove(userId: string, planId: string, successorId: string, allowOverlap: boolean): Promise<PlannedActivity> {
  return inReadCommitted(async (client) => {
    await lockPlanning(client, userId);
    await lockLinkedPeopleBeforePlans(client, userId, [planId, successorId]);
    const plan = await lockPlan(client, userId, planId);
    const next = (await client.query(`SELECT * FROM "PlannedActivity" WHERE "rescheduledFromPlanId" = $1 AND "userId" = $2 FOR UPDATE`, [planId, userId])).rows[0] as PlannedActivity | undefined;
    if (plan.status === 'UPCOMING' && !next) return withoutRecent(plan);
    if (plan.status !== 'MOVED' || !next || next.id !== successorId || next.status !== 'UPCOMING') throw new PlanUndoError('CHANGED', 'This plan has changed since.');
    if (!plan.recent) throw new PlanUndoError('TOO_OLD', 'This was moved too long ago to undo.');
    const shared = await client.query(`SELECT 1 FROM "AuraMoment" WHERE "plannedActivityId" = $1 LIMIT 1`, [successorId]);
    if (shared.rows.length > 0) throw new PlanUndoError('CHANGED', 'This plan has been shared since.');

    const originalStart = new Date(plan.plannedStartAt);
    const occurrence = await refuseIfGoalFull(client, userId, next, originalStart);
    if (!allowOverlap) await refuseIfSlotTaken(client, userId, plan, [planId, successorId]);

    for (const table of ['Capture', 'GoalActivity', 'GoalActivityExecution']) {
      await client.query(`UPDATE "${table}" SET "plannedActivityId" = $1, "updatedAt" = now() WHERE "plannedActivityId" = $2 AND "userId" = $3`, [planId, successorId, userId]);
    }
    if (occurrence) {
      const day = getDatePartsInTimezone(occurrence.timezone, originalStart).dateStr;
      await client.query(
        `UPDATE "GoalActivityOccurrence" SET "plannedActivityId" = $1, "scheduledWeekStart" = $2, "scheduledWeekTimezone" = $3, "scheduledLocalDate" = $4, "scheduledLocalTimezone" = $3
          WHERE id = $5 AND "userId" = $6`,
        [planId, localCalendarWeekStart(day), occurrence.timezone, day, occurrence.occurrenceId, userId]
      );
    }
    await client.query(`DELETE FROM "PlannedActivity" WHERE id = $1 AND "userId" = $2`, [successorId, userId]);
    return restore(client, userId, planId);
  });
}

async function restore(client: PoolClient, userId: string, planId: string): Promise<PlannedActivity> {
  const restored = await client.query(
    `UPDATE "PlannedActivity"
        SET status = 'UPCOMING', "loggedAt" = NULL, "skippedAt" = NULL, "movedAt" = NULL, "habitLogId" = NULL, "updatedAt" = now()
      WHERE id = $1 AND "userId" = $2
      RETURNING *`,
    [planId, userId]
  );
  return restored.rows[0];
}

/** The goal activity or captured task must still be this plan's: untouched, or free again because the plan that
 * replaced this one was itself skipped or cancelled (the rule planning uses to relink it). */
async function reclaim(client: PoolClient, userId: string, planId: string, table: 'GoalActivity' | 'Capture', id: string): Promise<void> {
  // The goal first, as every writer of a goal link does: one archived since never gets a new plan tied to it. A plan
  // that still holds its own link comes back regardless: archiving leaves existing plans alone.
  const goalActive = table === 'Capture' || (await lockGoalParentLifecycleForPlanning(userId, [id], client)).active.has(id);
  const open = table === 'Capture' ? `status = 'OPEN' AND "completedAt" IS NULL` : `status <> 'DISMISSED'`;
  const source = (await client.query(`SELECT "plannedActivityId", (${open}) AS open FROM "${table}" WHERE id = $1 AND "userId" = $2 FOR UPDATE`, [id, userId])).rows[0] as { plannedActivityId: string | null; open: boolean } | undefined;
  if (source?.open && source.plannedActivityId === planId) return;
  if (goalActive && source?.plannedActivityId && source.plannedActivityId !== planId) {
    const relinked = table === 'GoalActivity' ? await linkGoalActivityToPlannedActivity(userId, id, planId, client) : await linkCaptureToPlannedActivity(userId, id, planId, client);
    if (relinked) return;
    const other = (await client.query(`SELECT id, title, "plannedStartAt", "plannedEndAt" FROM "PlannedActivity" WHERE id = $1 AND "userId" = $2`, [source.plannedActivityId, userId])).rows[0];
    if (other) throw new PlanUndoError('REPLANNED', 'This has been planned again since.', { planId: other.id, title: other.title, plannedStartAt: other.plannedStartAt, plannedEndAt: other.plannedEndAt });
  }
  // Removed, archived, completed on its own, or no longer tied to any plan: what this plan stood for is gone.
  throw new PlanUndoError('CHANGED', 'What this plan was for has changed since.');
}

async function refuseIfGoalFull(client: PoolClient, userId: string, plan: PlannedActivity, startAt: Date): Promise<{ occurrenceId: string; timezone: string } | null> {
  try {
    return await enforceDestinationWeekCapacity(client, userId, plan, startAt);
  } catch (err) {
    if (err instanceof MovePlanError) {
      if (err.code === 'CAPACITY_EXCEEDED') throw new PlanUndoError('GOAL_WEEK_FULL', 'The weekly goal is already fully planned without this.');
      if (err.code === 'DAILY_CAPACITY_EXCEEDED') throw new PlanUndoError('GOAL_DAY_FULL', 'That day already has another of these.');
      throw new PlanUndoError('GOAL_UNCLEAR', 'It cannot be confirmed that this still fits the goal.');
    }
    throw err;
  }
}

/** A plan whose own time is over occupies nothing, so it cannot clash. */
async function refuseIfSlotTaken(client: PoolClient, userId: string, plan: PlannedActivity, exclude: string[]): Promise<void> {
  const now: Date = (await client.query('SELECT clock_timestamp() AS now')).rows[0].now;
  const end = new Date(plan.plannedEndAt);
  if (end.getTime() < now.getTime()) return;
  const other = await findBlockingPlan(client, userId, exclude, new Date(plan.plannedStartAt), end, now);
  if (other) throw new PlanUndoError('SLOT_TAKEN', 'Another plan is at that time now.', other);
}
