import { ambientApiFetch } from './apiTransport';
/**
 * Daily Experience V1 PR B -- complete a committed plan from Home.
 *
 * Home is another ACCESS POINT to the existing PlannedActivity logging
 * lifecycle (POST /api/plans/[planId]/log -> logPlannedActivity, db.ts): the
 * same route, transaction, HabitLog, Capture.completedAt materialization and
 * derived GoalActivity completion the Plan tab already uses. Nothing here
 * defines completion, generates a timestamp, or synchronizes a source
 * object. Pure/injectable so it is testable without a component harness.
 */
import type { HomeTimelineItem } from './homeTimelineTypes';
import type { RightNowState } from './rightNowSelection';
import type { DailyAgenda, DailyAgendaItem } from './dailyAgenda';
import { parseMoveResponse, type MoveOutcome } from './homeMove';
import { acceptLoggedPlan, acceptMovedPlan, acceptRestoredPlan, acceptSkippedPlan, sendPlanWrite, type PlanWriteResult } from './planWriteOutcome';

/** DailyAgenda projects a plan as `plan:<PlannedActivity.id>` (dailyAgenda.ts). Returns null for anything else. */
export function planIdFromTimelineItem(item: HomeTimelineItem): string | null {
  if (item.source !== 'PLAN' || !item.id.startsWith('plan:')) return null;
  const id = item.id.slice('plan:'.length);
  return id.length > 0 ? id : null;
}

/** Done is offered only for a committed plan Right Now is showing (active, or imminent -- the existing log route already accepts an UPCOMING plan early). Never for an Opportunity or the context state. */
export function completablePlanId(state: RightNowState): string | null {
  if (state.kind !== 'ACTIVE_PLAN' && state.kind !== 'IMMINENT_PLAN') return null;
  return planIdFromTimelineItem(state.item);
}

/** Daily Experience V1 PR C2 -- the server-CONFIRMED execution outcome of a plan, held by Home until the authoritative refresh catches up (or fails). Deliberately two values, not a generic "resolved": Done and Skip stay distinct facts. */
export type ExecutionOutcome = 'COMPLETED' | 'SKIPPED' | 'MOVED';

/** Skip is offered for the committed plan that is happening now or about to start (PM decision, AURA-UX-02-I2: deciding against a plan need not wait for its time). Never for an Opportunity, the context state, or anything already resolved. */
export function skippablePlanId(state: RightNowState): string | null {
  if (state.kind !== 'ACTIVE_PLAN' && state.kind !== 'IMMINENT_PLAN') return null;
  return planIdFromTimelineItem(state.item);
}

/** Move is offered for a committed plan Right Now is showing -- active or imminent (D2's domain also allows missed, but Home exposure for that is a later slice). Never for an Opportunity, the context state, or anything resolved. */
export function moveablePlanId(state: RightNowState): string | null {
  if (state.kind !== 'ACTIVE_PLAN' && state.kind !== 'IMMINENT_PLAN') return null;
  return planIdFromTimelineItem(state.item);
}

/** Overlays CONFIRMED execution outcomes onto the composed timeline so the day stays truthful even if the follow-up agenda refresh fails, is slow, or returns stale data. Only marks the confirmed plans; everything else is untouched. COMPLETED and SKIPPED keep distinct agendaStatus values. */
export function overlayExecutionFacts(timeline: HomeTimelineItem[], facts: ReadonlyMap<string, ExecutionOutcome>): HomeTimelineItem[] {
  if (facts.size === 0) return timeline;
  return timeline.map((item) => {
    const planId = planIdFromTimelineItem(item);
    const outcome = planId ? facts.get(planId) : undefined;
    if (!outcome) return item;
    if (outcome === 'COMPLETED') {
      if (item.metadata?.isCompleted) return item;
      return { ...item, metadata: { ...item.metadata, agendaStatus: 'COMPLETED', isCompleted: true, isCurrent: false, isPast: true } };
    }
    const status = outcome === 'MOVED' ? 'MOVED' : 'SKIPPED';
    if (item.metadata?.agendaStatus === status) return item;
    return { ...item, metadata: { ...item.metadata, agendaStatus: status, isCompleted: false, isCurrent: false, isPast: true } };
  });
}

/** PR B's completion-only overlay, kept as the single-outcome form its suite exercises. */
export function overlayLoggedPlans(timeline: HomeTimelineItem[], loggedPlanIds: ReadonlySet<string>): HomeTimelineItem[] {
  return overlayExecutionFacts(timeline, new Map([...loggedPlanIds].map((id): [string, ExecutionOutcome] => [id, 'COMPLETED'])));
}

const NEXT_ITEM_STATUSES = new Set(['UPCOMING', 'STARTING_SOON', 'WAITING', 'CONFIRMED']);

function planIdFromAgendaItem(item: DailyAgendaItem): string | null {
  if (item.type !== 'PLAN' || !item.id.startsWith('plan:')) return null;
  const id = item.id.slice('plan:'.length);
  return id.length > 0 ? id : null;
}

/** A plan with a confirmed outcome must not remain the agenda's "next" item. Replaces it with the next eligible unresolved item (or none); a next item that is not a resolved plan is returned untouched. */
export function agendaWithoutResolvedNext(agenda: DailyAgenda | null | undefined, facts: { has(planId: string): boolean }): DailyAgenda | null | undefined {
  const next = agenda?.nextItem;
  if (!agenda || !next) return agenda;
  const nextPlanId = planIdFromAgendaItem(next);
  if (!nextPlanId || !facts.has(nextPlanId)) return agenda;
  const replacement = agenda.items.find((item) => {
    if (!NEXT_ITEM_STATUSES.has(item.status)) return false;
    const id = planIdFromAgendaItem(item);
    return !(id && facts.has(id));
  });
  return { ...agenda, nextItem: replacement };
}

export interface CompletionError {
  planId: string;
  message: string;
}

/** A completion error belongs to the plan that failed: it is shown only while THAT plan is the one Done would act on. */
export function visibleCompletionError(error: CompletionError | null, currentPlanId: string | null): string | null {
  return error && currentPlanId !== null && error.planId === currentPlanId ? error.message : null;
}

/**
 * AURA-PLAN-WRITE-01 -- a definitive FAILED is now ONLY a route-attested rejection (nothing changed).
 * UNCONFIRMED: sent with no definitive answer (network loss, an unattested non-2xx such as a gateway 502/504,
 * or a 2xx without a valid record) -- the server may have applied it. NOT_SENT: never dispatched. STALE: the
 * originating session ended first -- deliver nothing. None is retried automatically.
 */
export type UnresolvedPlanWrite = 'UNCONFIRMED' | 'NOT_SENT' | 'STALE';
export type CompletePlanResult = 'DONE' | 'FAILED' | 'BUSY' | UnresolvedPlanWrite;
export type SkipPlanResult = 'SKIPPED' | 'FAILED' | 'BUSY' | UnresolvedPlanWrite;
/** What is being undone: a Move names the plan it created. `allowOverlap`: the user accepted a plan now at that time. */
export type UndoRequest = { outcome: 'DONE' | 'SKIPPED' | 'MOVED'; successorId?: string; allowOverlap?: boolean };
/** REFUSED: an attested refusal, nothing changed; `code` is planUndo.ts's reason and `other` the plan in the way. */
export type UndoPlanResult = { status: 'RESTORED' } | { status: 'REFUSED'; code: string | null; other: UndoOtherPlan | null } | { status: 'BUSY' | UnresolvedPlanWrite };
export interface UndoOtherPlan {
  planId: string;
  title: string;
  plannedStartAt: string;
  plannedEndAt: string;
}

function unresolved(kind: PlanWriteResult<unknown>['kind']): UnresolvedPlanWrite | null {
  if (kind === 'unconfirmed') return 'UNCONFIRMED';
  if (kind === 'not_dispatched') return 'NOT_SENT';
  // Confirmed, but the session ended before it could be shown: nothing may be delivered to this view.
  if (kind === 'stale' || kind === 'confirmed_not_shown') return 'STALE';
  return null;
}

/**
 * One execution-action submitter per Home instance, shared by Done and Skip.
 * `inFlight` is a single closure Set keyed by plan id, so a second action --
 * of EITHER kind -- for the same plan in the SAME task sees the first (React
 * state would not) and never issues a competing request. Success requires
 * the server to return the complete record of THIS plan in the expected
 * terminal state (lib/planWriteOutcome.ts); FAILED only for an attested rejection.
 */
export function createPlanExecutor(fetchImpl: typeof fetch = ambientApiFetch) {
  const inFlight = new Set<string>();
  // What each Skip said the plan was linked to; its Undo sends it back so the server can tell if that changed.
  const skipLinks = new Map<string, unknown>();
  const run = async <R extends string>(planId: string, action: 'log' | 'skip', success: R): Promise<R | 'FAILED' | 'BUSY' | UnresolvedPlanWrite> => {
    if (inFlight.has(planId)) return 'BUSY';
    inFlight.add(planId);
    try {
      const accept = action === 'log' ? acceptLoggedPlan(planId) : (body: unknown, status: number) => {
        const plan = acceptSkippedPlan(planId)(body, status);
        if (plan) skipLinks.set(planId, (body as { links?: unknown }).links);
        return plan;
      };
      const outcome = await sendPlanWrite(fetchImpl, `/api/plans/${encodeURIComponent(planId)}/${action}`, { method: 'POST' }, accept);
      if (outcome.kind === 'success') return success;
      if (outcome.kind === 'rejected') return 'FAILED';
      return unresolved(outcome.kind) ?? 'UNCONFIRMED';
    } catch {
      return 'UNCONFIRMED';
    } finally {
      inFlight.delete(planId);
    }
  };
  return {
    isBusy: (planId: string) => inFlight.has(planId),
    complete: (planId: string): Promise<CompletePlanResult> => run(planId, 'log', 'DONE'),
    skip: (planId: string): Promise<SkipPlanResult> => run(planId, 'skip', 'SKIPPED'),
    /** False when the server could not say what the skipped plan was for (a repeated Skip): its Undo would be refused. */
    canUndoSkip: (planId: string) => Boolean(skipLinks.get(planId)),
    /** AURA-UX-02-I2 -- restores the plan whose Done, Skip or Move was just confirmed; same per-plan guard. */
    undo: async (planId: string, { outcome, successorId, allowOverlap }: UndoRequest): Promise<UndoPlanResult> => {
      if (inFlight.has(planId)) return { status: 'BUSY' };
      inFlight.add(planId);
      try {
        const body = { outcome, ...(outcome === 'SKIPPED' ? { links: skipLinks.get(planId) } : {}), ...(successorId ? { successorId } : {}), ...(allowOverlap ? { allowOverlap: true } : {}) };
        const answer = await sendPlanWrite(fetchImpl, `/api/plans/${encodeURIComponent(planId)}/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, acceptRestoredPlan(planId));
        if (answer.kind === 'success') return { status: 'RESTORED' };
        if (answer.kind === 'rejected') return { status: 'REFUSED', code: answer.code, other: parseOtherPlan((answer.body as { other?: unknown } | null)?.other) };
        return { status: unresolved(answer.kind) ?? 'UNCONFIRMED' };
      } catch {
        return { status: 'UNCONFIRMED' };
      } finally {
        inFlight.delete(planId);
      }
    },
    /** Move shares the SAME synchronous per-plan guard as Done and Skip. */
    move: async (planId: string, newStartAt: string, allowOverlap = false): Promise<MoveOutcome | { status: 'BUSY' } | { status: UnresolvedPlanWrite }> => {
      if (inFlight.has(planId)) return { status: 'BUSY' };
      inFlight.add(planId);
      try {
        const outcome = await sendPlanWrite(
          fetchImpl,
          `/api/plans/${encodeURIComponent(planId)}/move`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(allowOverlap ? { newStartAt, allowOverlap: true } : { newStartAt }) },
          (body) => {
            const parsed = acceptMovedPlan(planId)(body, 200);
            return parsed ? parseMoveResponse(planId, true, body) : null;
          },
        );
        if (outcome.kind === 'success') return outcome.value.status === 'MOVED' ? outcome.value : { status: 'UNCONFIRMED' };
        if (outcome.kind === 'rejected') return parseMoveResponse(planId, false, outcome.body);
        return { status: unresolved(outcome.kind) ?? 'UNCONFIRMED' };
      } catch {
        return { status: 'UNCONFIRMED' };
      } finally {
        inFlight.delete(planId);
      }
    },
  };
}

function parseOtherPlan(value: unknown): UndoOtherPlan | null {
  const other = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  return other && typeof other.planId === 'string' && typeof other.title === 'string' && typeof other.plannedStartAt === 'string' && typeof other.plannedEndAt === 'string'
    ? { planId: other.planId, title: other.title, plannedStartAt: other.plannedStartAt, plannedEndAt: other.plannedEndAt }
    : null;
}

/** PR B's completion-only submitter form, backed by the shared executor. */
export function createPlanCompleter(fetchImpl?: typeof fetch) {
  return createPlanExecutor(fetchImpl).complete;
}
