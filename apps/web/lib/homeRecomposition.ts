/**
 * Remaining-Day Recomposition V1 PR F4 -- the Home experience for F2 (proposal) and F3 (acceptance).
 *
 *   F2 DECIDES. F3 VALIDATES + COMMITS. F4 EXPLAINS + LETS THE USER ACT.
 *
 * This module contains NO scheduling intelligence: it never imports the Day Constructor, Timing Search, timing
 * scoring, placement/collision logic or scheduling-mode authority (a structural test pins that). It only
 *   - parses the two server responses defensively (unknown/malformed -> fail closed),
 *   - holds the proposal state machine (a pure reducer) plus a small store that owns the async races,
 *   - prepares presentation rows, and
 *   - projects a SERVER-CONFIRMED batch into Home's existing overlay maps.
 *
 * Trust boundary: the client may only choose whether to accept a valid, server-generated proposal. The accept
 * request is EXACTLY `{ proposalToken }`; plan ids, times and decisions are never sent, and nothing about a
 * proposal's meaning can be edited here. The proposal is ephemeral -- never persisted, never in DailyAgenda.
 */
import type { PlannedActivity } from './db';
import { getDatePartsInTimezone } from './timezone';
import type { SchedulingEligibilityErrorCode } from './schedulingEligibilityError';

// ---------------------------------------------------------------------------
// Parsed shapes (own types on purpose: nothing from the scheduling domain leaks into Home)
// ---------------------------------------------------------------------------

/** Goals V2 G3.5 -- Goal IDENTITY only (id/title): never execution id, source, completion snapshot or
 * currentValue. Recomposition explains "how should the remaining day change", not action progress (Right Now
 * already owns that, G3.3). */
export interface RecompositionGoalContext {
  goal: { id: string; title: string };
}

export interface RecompositionMoveRow {
  planId: string;
  title: string;
  fromIso: string;
  toIso: string;
  /** Goals V2 G3.5 -- additive, optional. Absent for a non-Goal-linked plan: never a placeholder/blank line. */
  goalContext?: RecompositionGoalContext;
}

export interface RecompositionUnresolvedRow {
  planId: string;
  title: string;
  atIso: string;
}

/** AURA-UX-02-I2 -- why Aura leaves a plan alone: the user's own saved time, or a time shared with someone. */
export interface RecompositionFixedRow {
  planId: string;
  title: string;
  why: 'SAVED_TIME' | 'SHARED';
}

export type RecompositionView =
  /** `fixed`: plans ahead that Aura may not move by itself, and why (absent when none). */
  | { kind: 'NO_CHANGES'; keepCount: number; fixed?: RecompositionFixedRow[] }
  | { kind: 'CHANGES_PROPOSED'; proposalToken: string; moves: RecompositionMoveRow[]; unresolved: RecompositionUnresolvedRow[]; keepCount: number }
  | { kind: 'NEEDS_ATTENTION'; unresolved: RecompositionUnresolvedRow[]; keepCount: number; fixed?: RecompositionFixedRow[] }
  | { kind: 'NO_USABLE_CAPACITY'; fixed?: RecompositionFixedRow[] };

export type RecomposeOutcome = { kind: 'VIEW'; view: RecompositionView } | { kind: 'TIMING_FAILED' } | { kind: 'ERROR' };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isInstantString = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

function parseSlotStart(value: unknown): string | null {
  return isObject(value) && isInstantString(value.start) && isInstantString(value.end) && Date.parse(value.end) > Date.parse(value.start) ? value.start : null;
}

/**
 * Goals V2 G3.5 -- `undefined` = genuinely absent (a non-Goal-linked plan: fine, never an error). `null` = present
 * but malformed: fails closed exactly like every other field this parser reads, rather than silently dropping a
 * corrupt Goal reference. Only goal.id/goal.title are ever read -- no execution/completion field has a parse path
 * here at all, so one could never leak in even if the server sent it.
 */
function parseGoalContext(value: unknown): RecompositionGoalContext | null | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value) || !isObject(value.goal) || !isNonEmptyString(value.goal.id) || typeof value.goal.title !== 'string') return null;
  return { goal: { id: value.goal.id, title: value.goal.title } };
}

/** The protected plans worth explaining. Purely explanatory, so anything unreadable is left out, never an error. */
function parseFixedPlans(value: unknown): RecompositionFixedRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((row): RecompositionFixedRow[] => {
    if (!isObject(row) || !isNonEmptyString(row.planId) || !isNonEmptyString(row.title)) return [];
    const why = row.reason === 'SCHEDULING_MODE_NOT_FLEXIBLE' ? 'SAVED_TIME' : row.reason === 'HAS_ACTIVE_MOMENT' ? 'SHARED' : null;
    return why ? [{ planId: row.planId, title: row.title, why }] : [];
  });
}

const withFixed = (value: unknown): { fixed?: RecompositionFixedRow[] } => {
  const fixed = parseFixedPlans(value);
  return fixed.length > 0 ? { fixed } : {};
};

/**
 * F2 response -> what Home may show. Only fields Home actually presents are read (ids, titles, times, the summary
 * state and the token); evidence and timing tiers are never copied, so they cannot leak into the UI. Protected-plan
 * reasons are read only to say why nothing can be rearranged (parseFixedPlans). Anything inconsistent fails closed to ERROR -- a proposal is never half-trusted. Goals V2 G3.5 --
 * decision.goalContext is read ONLY for a MOVE decision (Recomposition's own presentation scope, this ticket's
 * section 10 -- KEEP is never itemised in the card at all, and UNRESOLVED rows stay exactly as before).
 */
export function parseRecomposeResponse(httpOk: boolean, body: unknown): RecomposeOutcome {
  if (!httpOk || !isObject(body)) return { kind: 'ERROR' };
  if (body.status === 'NO_USABLE_CAPACITY') return { kind: 'VIEW', view: { kind: 'NO_USABLE_CAPACITY', ...withFixed(body.protectedPlans) } };
  if (body.status === 'TIMING_FAILED') return { kind: 'TIMING_FAILED' };
  if (body.status !== 'READY' || !isObject(body.proposal)) return { kind: 'ERROR' };
  const proposal = body.proposal;
  const state = isObject(proposal.summary) ? proposal.summary.state : null;
  if (state !== 'NO_CHANGES' && state !== 'CHANGES_PROPOSED' && state !== 'NEEDS_ATTENTION') return { kind: 'ERROR' };
  if (!Array.isArray(proposal.decisions)) return { kind: 'ERROR' };

  const moves: RecompositionMoveRow[] = [];
  const unresolved: RecompositionUnresolvedRow[] = [];
  let keepCount = 0;
  const seen = new Set<string>();
  for (const decision of proposal.decisions) {
    if (!isObject(decision) || !isNonEmptyString(decision.planId) || typeof decision.title !== 'string' || seen.has(decision.planId)) return { kind: 'ERROR' };
    seen.add(decision.planId);
    const fromIso = parseSlotStart(decision.current);
    if (fromIso === null) return { kind: 'ERROR' };
    if (decision.decision === 'KEEP') {
      keepCount += 1;
    } else if (decision.decision === 'MOVE') {
      const toIso = parseSlotStart(decision.to);
      if (toIso === null) return { kind: 'ERROR' };
      const goalContext = parseGoalContext(decision.goalContext);
      if (goalContext === null) return { kind: 'ERROR' }; // present but malformed -- fail closed
      moves.push({ planId: decision.planId, title: decision.title, fromIso, toIso, ...(goalContext ? { goalContext } : {}) });
    } else if (decision.decision === 'UNRESOLVED') {
      unresolved.push({ planId: decision.planId, title: decision.title, atIso: fromIso });
    } else {
      return { kind: 'ERROR' };
    }
  }

  // The summary must agree with the decisions it summarises; a disagreement is a contract violation, not a display choice.
  // Only CHANGES_PROPOSED may carry an acceptance token: a token attached to any other summary is a contract
  // violation, not something to silently drop -- fail closed rather than accept a proposal whose shape is wrong.
  const hasToken = body.proposalToken !== undefined && body.proposalToken !== null;
  const fixed = withFixed(proposal.protectedPlans);
  if (state === 'NO_CHANGES') return moves.length === 0 && unresolved.length === 0 && !hasToken ? { kind: 'VIEW', view: { kind: 'NO_CHANGES', keepCount, ...fixed } } : { kind: 'ERROR' };
  if (state === 'NEEDS_ATTENTION') return moves.length === 0 && unresolved.length > 0 && !hasToken ? { kind: 'VIEW', view: { kind: 'NEEDS_ATTENTION', unresolved, keepCount, ...fixed } } : { kind: 'ERROR' };
  if (moves.length === 0 || !isNonEmptyString(body.proposalToken)) return { kind: 'ERROR' };
  return { kind: 'VIEW', view: { kind: 'CHANGES_PROPOSED', proposalToken: body.proposalToken, moves, unresolved, keepCount } };
}

// ---------------------------------------------------------------------------
// F3 acceptance response
// ---------------------------------------------------------------------------

export interface ConfirmedMove {
  sourcePlanId: string;
  successor: PlannedActivity;
}

export type AcceptOutcome =
  | { kind: 'COMMITTED'; alreadyAccepted: boolean; moves: ConfirmedMove[] }
  | { kind: 'STALE' }
  | { kind: 'INVALID_TOKEN' }
  /** HPG4-1 -- `code` is optional and additive, same validate-don't-trust
   * contract as acceptConstructedDay.ts's own SAVE_FAILED: only one of the
   * three scheduling-conflict codes the accept route can actually produce
   * is ever carried through; anything else collapses to the codeless,
   * pre-existing generic case. */
  | { kind: 'SAVE_FAILED'; code?: SchedulingEligibilityErrorCode }
  /** No trustworthy answer (transport failure, 401, unparseable body, a "success" whose mapping is unusable): the commit status is UNKNOWN, never assumed to be a failure. */
  | { kind: 'UNKNOWN' };

// HPG4-1 -- the only three codes `/api/day/recompose/accept` can actually
// produce (apps/web/app/api/day/recompose/accept/route.ts); narrower than
// acceptConstructedDay.ts's 5-code allowlist on purpose, since this route
// never emits GOAL_NOT_ACTIVE/GOAL_ACTIVITY_NOT_AVAILABLE.
const KNOWN_RECOMPOSITION_CONFLICT_CODES = new Set<SchedulingEligibilityErrorCode>(['CAPACITY_EXCEEDED', 'DAILY_CAPACITY_EXCEEDED', 'DAILY_ATTRIBUTION_UNRESOLVED']);

/**
 * `expectedSourceIds` are the plan ids of the proposal's MOVE rows; a success whose mapping does not match them is
 * not trusted as a projection (UNKNOWN -> reconcile from the server instead).
 */
export function parseAcceptResponse(httpOk: boolean, body: unknown, expectedSourceIds: readonly string[]): AcceptOutcome {
  if (!isObject(body)) return { kind: 'UNKNOWN' };
  const status = body.status;
  if (!httpOk) {
    if (status === 'STALE') return { kind: 'STALE' };
    if (status === 'INVALID_TOKEN') return { kind: 'INVALID_TOKEN' };
    if (status === 'SAVE_FAILED') {
      // HPG4-1 -- validate, never trust an arbitrary server-provided string.
      if (typeof body.code === 'string' && KNOWN_RECOMPOSITION_CONFLICT_CODES.has(body.code as SchedulingEligibilityErrorCode)) {
        return { kind: 'SAVE_FAILED', code: body.code as SchedulingEligibilityErrorCode };
      }
      return { kind: 'SAVE_FAILED' };
    }
    return { kind: 'UNKNOWN' };
  }
  if ((status !== 'ACCEPTED' && status !== 'ALREADY_ACCEPTED') || !Array.isArray(body.moves) || body.moves.length === 0) return { kind: 'UNKNOWN' };
  const moves: ConfirmedMove[] = [];
  const sources = new Set<string>();
  const successors = new Set<string>();
  for (const move of body.moves) {
    const plan = isObject(move) ? move.successor : null;
    if (
      !isObject(move) || !isObject(plan) ||
      !isNonEmptyString(move.sourcePlanId) || !isNonEmptyString(move.successorPlanId) ||
      plan.id !== move.successorPlanId || plan.id === move.sourcePlanId || plan.status !== 'UPCOMING' ||
      typeof plan.title !== 'string' || !isInstantString(plan.plannedStartAt) || !isInstantString(plan.plannedEndAt) || typeof plan.durationMinutes !== 'number' ||
      sources.has(move.sourcePlanId) || successors.has(plan.id as string)
    ) {
      return { kind: 'UNKNOWN' };
    }
    sources.add(move.sourcePlanId);
    successors.add(plan.id as string);
    moves.push({ sourcePlanId: move.sourcePlanId, successor: { ...(plan as object), plannedStartAt: new Date(plan.plannedStartAt as string), plannedEndAt: new Date(plan.plannedEndAt as string) } as unknown as PlannedActivity });
  }
  if (sources.size !== expectedSourceIds.length || expectedSourceIds.some((id) => !sources.has(id))) return { kind: 'UNKNOWN' };
  return { kind: 'COMMITTED', alreadyAccepted: status === 'ALREADY_ACCEPTED', moves };
}

// ---------------------------------------------------------------------------
// Confirmed-batch projection (pure; Home applies both results in one batched update)
// ---------------------------------------------------------------------------

/** Every source becomes MOVED in the execution-fact map -- so Right Now, reminders and the next-item filter treat it as resolved. */
export function withMovedSources<V extends string>(facts: ReadonlyMap<string, V | 'MOVED'>, moves: readonly ConfirmedMove[]): Map<string, V | 'MOVED'> {
  const next = new Map(facts);
  for (const move of moves) next.set(move.sourcePlanId, 'MOVED');
  return next;
}

/** Every source -> successor mapping, added together (the existing applyConfirmedSuccessors overlay then swaps them all in one pass). */
export function withConfirmedMoves(successors: ReadonlyMap<string, PlannedActivity>, moves: readonly ConfirmedMove[]): Map<string, PlannedActivity> {
  const next = new Map(successors);
  for (const move of moves) next.set(move.sourcePlanId, move.successor);
  return next;
}

// ---------------------------------------------------------------------------
// State machine
// ---------------------------------------------------------------------------

export type RecompositionErrorKind = 'GENERIC' | 'TIMING_FAILED' | 'INVALID_TOKEN';
export type RecompositionNotice = 'SAVE_FAILED' | 'UNCONFIRMED' | null;

export type RecompositionState = { generation: number } & (
  /** `updated`: a batch was just accepted -- the card shows "Your day is updated." until closed. */
  | { phase: 'IDLE'; updated: boolean }
  | { phase: 'LOADING' }
  /** HPG4-1 -- `noticeCode` is optional and additive, set only alongside
   * `notice === 'SAVE_FAILED'` when the server's response carried one of
   * the three known scheduling-conflict codes; `notice` itself is never
   * widened, so every pre-existing `notice === 'SAVE_FAILED'`/`'UNCONFIRMED'`
   * check keeps working unchanged. */
  | { phase: 'PROPOSAL'; view: RecompositionView; notice: RecompositionNotice; noticeCode?: SchedulingEligibilityErrorCode }
  | { phase: 'ACCEPTING'; view: RecompositionView; reconciling: boolean }
  | { phase: 'STALE' }
  | { phase: 'ERROR'; error: RecompositionErrorKind }
);

export type RecompositionAction =
  | { type: 'REQUEST_STARTED' }
  | { type: 'REQUEST_RESOLVED'; generation: number; outcome: RecomposeOutcome }
  | { type: 'ACCEPT_STARTED' }
  | { type: 'ACCEPT_RECONCILING'; generation: number }
  | { type: 'ACCEPT_SUCCEEDED'; generation: number }
  | { type: 'ACCEPT_SAVE_FAILED'; generation: number; code?: SchedulingEligibilityErrorCode }
  | { type: 'ACCEPT_UNCONFIRMED'; generation: number }
  | { type: 'ACCEPT_STALE'; generation: number }
  | { type: 'ACCEPT_INVALID'; generation: number }
  /** A committed result whose UI request was already superseded: committed truth still ends any older proposal. */
  | { type: 'COMMITTED_ELSEWHERE' }
  | { type: 'DISMISS' }
  | { type: 'INVALIDATE' }
  | { type: 'RESET' };

export const initialRecompositionState: RecompositionState = { generation: 0, phase: 'IDLE', updated: false };

const idle = (generation: number, updated = false): RecompositionState => ({ generation, phase: 'IDLE', updated });

export function recompositionReducer(state: RecompositionState, action: RecompositionAction): RecompositionState {
  switch (action.type) {
    case 'REQUEST_STARTED':
      // A re-run supersedes any previous proposal/request by moving the generation on; an in-flight accept is never displaced.
      return state.phase === 'ACCEPTING' ? state : { generation: state.generation + 1, phase: 'LOADING' };
    case 'REQUEST_RESOLVED': {
      if (action.generation !== state.generation || state.phase !== 'LOADING') return state; // obsolete response: never reopen an old proposal
      const { outcome } = action;
      if (outcome.kind === 'VIEW') return { generation: state.generation, phase: 'PROPOSAL', view: outcome.view, notice: null };
      return { generation: state.generation, phase: 'ERROR', error: outcome.kind === 'TIMING_FAILED' ? 'TIMING_FAILED' : 'GENERIC' };
    }
    case 'ACCEPT_STARTED':
      return state.phase === 'PROPOSAL' && state.view.kind === 'CHANGES_PROPOSED' ? { generation: state.generation, phase: 'ACCEPTING', view: state.view, reconciling: false } : state;
    case 'ACCEPT_RECONCILING':
      return action.generation === state.generation && state.phase === 'ACCEPTING' ? { ...state, reconciling: true } : state;
    case 'ACCEPT_SUCCEEDED':
      return action.generation === state.generation && state.phase === 'ACCEPTING' ? idle(state.generation, true) : state;
    case 'ACCEPT_SAVE_FAILED':
    case 'ACCEPT_UNCONFIRMED': {
      if (action.generation !== state.generation || state.phase !== 'ACCEPTING') return state;
      const notice: RecompositionNotice = action.type === 'ACCEPT_SAVE_FAILED' ? 'SAVE_FAILED' : 'UNCONFIRMED';
      // HPG4-1 -- only ACCEPT_SAVE_FAILED ever carries a code; UNCONFIRMED never sets noticeCode.
      const noticeCode = action.type === 'ACCEPT_SAVE_FAILED' ? action.code : undefined;
      return { generation: state.generation, phase: 'PROPOSAL', view: state.view, notice, ...(noticeCode ? { noticeCode } : {}) };
    }
    case 'ACCEPT_STALE':
      return action.generation === state.generation && state.phase === 'ACCEPTING' ? { generation: state.generation, phase: 'STALE' } : state;
    case 'ACCEPT_INVALID':
      return action.generation === state.generation && state.phase === 'ACCEPTING' ? { generation: state.generation, phase: 'ERROR', error: 'INVALID_TOKEN' } : state;
    case 'COMMITTED_ELSEWHERE':
      return idle(state.generation + 1, true);
    case 'DISMISS':
      return state.phase === 'ACCEPTING' ? state : idle(state.generation + 1);
    case 'INVALIDATE':
      // Also detaches an in-flight accept from the UI (its committed result is still projected, see the store).
      return state.phase === 'IDLE' && !state.updated ? state : idle(state.generation + 1);
    case 'RESET':
      return idle(state.generation + 1);
  }
}

// ---------------------------------------------------------------------------
// Store: owns the async races around the reducer
// ---------------------------------------------------------------------------

export interface RecompositionStoreDeps {
  fetchImpl: typeof fetch;
  /** Project a SERVER-CONFIRMED batch into Home in one update. Never called for anything unconfirmed. */
  applyConfirmedMoves: (moves: ConfirmedMove[]) => void;
  /** Best-effort Home reconciliation (the existing refresh). It reconciles VISIBLE Home state; it is never proof that
   * this proposal committed -- Home's own agenda carries no lineage back to a specific F3 acceptance, so a plan
   * merely reading MOVED after a refresh is not evidence this token was the one that moved it. */
  reconcile: () => Promise<void> | void;
  /** True while a conflicting Home mutation (Done/Skip/Move) is in flight -- an optional second guard alongside the
   * UI's own disabled state; accept() also checks it at handler entry. */
  isMutationInFlight?: () => boolean;
}

export interface RecompositionStore {
  getState(): RecompositionState;
  subscribe(listener: (state: RecompositionState) => void): () => void;
  /** Explicit user request (F2). Ignored while a request or accept is in flight (synchronous guard). */
  request(): Promise<void>;
  /** Explicit acceptance of the CURRENT proposal. Sends exactly `{ proposalToken }`. Ignored unless a CHANGES_PROPOSED proposal is showing. */
  accept(): Promise<void>;
  dismiss(): void;
  invalidate(): void;
  reset(): void;
  /** True while an accept is in flight (including its reconciliation): conflicting plan mutations must not start. */
  isAccepting(): boolean;
  /** Mount/unmount: a detached store performs no notifications or projections (nothing to show them in). Returns the detach function. */
  attach(): () => void;
}

export const RECOMPOSE_ENDPOINT = '/api/day/recompose';
export const RECOMPOSE_ACCEPT_ENDPOINT = '/api/day/recompose/accept';

export function createRecompositionStore(deps: RecompositionStoreDeps): RecompositionStore {
  let state = initialRecompositionState;
  let attached = true;
  let acceptInFlight = false;
  const listeners = new Set<(s: RecompositionState) => void>();

  const dispatch = (action: RecompositionAction) => {
    const next = recompositionReducer(state, action);
    if (next === state) return;
    state = next;
    if (attached) for (const listener of [...listeners]) listener(state);
  };
  const reconcile = async () => {
    try {
      await deps.reconcile();
    } catch {
      // last valid Home stays
    }
  };
  const project = (moves: ConfirmedMove[]) => {
    if (attached) deps.applyConfirmedMoves(moves);
  };

  const request = async () => {
    if (acceptInFlight || state.phase === 'LOADING' || state.phase === 'ACCEPTING') return;
    dispatch({ type: 'REQUEST_STARTED' });
    const generation = state.generation;
    let outcome: RecomposeOutcome;
    try {
      const res = await deps.fetchImpl(RECOMPOSE_ENDPOINT, { method: 'POST' });
      const body = await res.json().catch(() => null);
      outcome = parseRecomposeResponse(res.ok, body);
    } catch {
      outcome = { kind: 'ERROR' };
    }
    dispatch({ type: 'REQUEST_RESOLVED', generation, outcome });
  };

  const accept = async () => {
    const start = state;
    if (acceptInFlight || start.phase !== 'PROPOSAL' || start.view.kind !== 'CHANGES_PROPOSED') return;
    if (deps.isMutationInFlight?.()) return; // a conflicting plan mutation is running; the UI's own guard already prevents this, this is a cheap second check
    const view = start.view;
    const generation = start.generation;
    acceptInFlight = true; // synchronous: a second click in the same task sees this before any re-render
    const sourceIds = view.moves.map((m) => m.planId);
    dispatch({ type: 'ACCEPT_STARTED' });
    try {
      let outcome: AcceptOutcome;
      try {
        const res = await deps.fetchImpl(RECOMPOSE_ACCEPT_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ proposalToken: view.proposalToken }),
        });
        const body = await res.json().catch(() => null);
        outcome = parseAcceptResponse(res.ok, body, sourceIds);
      } catch {
        outcome = { kind: 'UNKNOWN' };
      }
      const isCurrent = () => state.generation === generation && state.phase === 'ACCEPTING';

      if (outcome.kind === 'COMMITTED') {
        // Committed server truth is projected even if the UI moved on (dismiss/invalidate/re-run) while it was in flight.
        const current = isCurrent();
        project(outcome.moves);
        dispatch(current ? { type: 'ACCEPT_SUCCEEDED', generation } : { type: 'COMMITTED_ELSEWHERE' });
        await reconcile();
      } else if (outcome.kind === 'UNKNOWN') {
        // The server may have committed before the answer was lost: the outcome is UNKNOWN, never a claimed success
        // or a claimed failure. Home's own agenda carries no lineage back to a specific F3 acceptance, so nothing
        // observable here -- a source reading MOVED, a row disappearing -- is evidence THIS proposal committed;
        // only F3 itself can resolve that. Refresh for VISIBLE truth (never treated as proof), keep the exact same
        // token, and let the existing Accept control retry it: F3 is state-idempotent, so a retry safely resolves
        // to ALREADY_ACCEPTED if it already committed, or ACCEPTED if it did not.
        if (isCurrent()) dispatch({ type: 'ACCEPT_RECONCILING', generation });
        await reconcile();
        dispatch({ type: 'ACCEPT_UNCONFIRMED', generation });
      } else if (outcome.kind === 'SAVE_FAILED') {
        dispatch({ type: 'ACCEPT_SAVE_FAILED', generation, code: outcome.code });
      } else if (outcome.kind === 'STALE') {
        dispatch({ type: 'ACCEPT_STALE', generation });
        await reconcile();
      } else {
        dispatch({ type: 'ACCEPT_INVALID', generation });
        await reconcile();
      }
    } finally {
      acceptInFlight = false;
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    request,
    accept,
    dismiss: () => dispatch({ type: 'DISMISS' }),
    invalidate: () => dispatch({ type: 'INVALIDATE' }),
    reset: () => dispatch({ type: 'RESET' }),
    isAccepting: () => acceptInFlight,
    attach() {
      attached = true;
      return () => {
        attached = false;
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

export function formatRecompositionTime(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
}

export interface PresentedMove {
  key: string;
  title: string;
  from: string;
  to: string;
  /** "Finish presentation, from 2:00 PM to 3:30 PM" -- the readable equivalent of the visual arrow. Goals V2 G3.5:
   * for a Goal-linked move, "for <goal title>" is folded in right after the title (a screen reader hears the
   * context inline, not as a disconnected second line) -- absent entirely for a non-Goal move, byte-identical to
   * pre-G3.5 text. */
  accessibleText: string;
  /** Goals V2 G3.5 -- secondary context only; absent for a non-Goal-linked plan. */
  goalTitle?: string;
}

export function presentMove(move: RecompositionMoveRow, timezone: string): PresentedMove {
  const from = formatRecompositionTime(move.fromIso, timezone);
  const to = formatRecompositionTime(move.toIso, timezone);
  const accessibleText = move.goalContext ? `${move.title}, for ${move.goalContext.goal.title}, from ${from} to ${to}` : `${move.title}, from ${from} to ${to}`;
  return { key: move.planId, title: move.title, from, to, accessibleText, ...(move.goalContext ? { goalTitle: move.goalContext.goal.title } : {}) };
}

/** "3 things stay as they are" -- null when nothing stays (never a "0 things" line). */
export function keepSummary(keepCount: number): string | null {
  if (keepCount <= 0) return null;
  return keepCount === 1 ? '1 thing stays as it is' : `${keepCount} things stay as they are`;
}

/**
 * Plain reason an unresolved item needs the user. F2's UNRESOLVED means the current slot was found infeasible AND
 * one greedy hypothetical placement pass found no other slot for it -- not a proof that no slot exists anywhere
 * today (the Constructor is greedy and other reconsidered plans may have taken the room). The copy says only what
 * that supports: this time no longer fits, and Aura's search came up empty -- never "nothing else fits" or
 * "impossible today".
 */
export function unresolvedText(row: RecompositionUnresolvedRow, timezone: string): string {
  return `${row.title}, at ${formatRecompositionTime(row.atIso, timezone)}. This time no longer fits, and Aura couldn't find another time for it today.`;
}

/**
 * F2's NO_CHANGES means every reconsidered plan was evaluated and kept (a genuine "nothing needs to move"). A
 * keepCount of 0 means there was nothing TO reconsider (no candidates at all -- an empty day, or every plan is
 * protected), which is a materially different case: Aura evaluated nothing, so the copy must not imply it checked
 * the whole day and found it already works.
 */
export function noChangesText(keepCount: number): string {
  return keepCount > 0 ? 'Nothing needs to move.' : "There's nothing Aura can rearrange right now.";
}

const joinTitles = (titles: string[]): string => {
  const shown = titles.length > 3 ? [...titles.slice(0, 2), `${titles.length - 2} more`] : titles;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
};

/** Why nothing was rearranged, one plain sentence per reason. */
export function noChangesReasons(view: { keepCount: number; fixed?: RecompositionFixedRow[] }): string[] {
  const titles = (why: RecompositionFixedRow['why']) => (view.fixed ?? []).filter((row) => row.why === why).map((row) => row.title);
  const saved = titles('SAVED_TIME');
  const shared = titles('SHARED');
  const reasons: string[] = [];
  if (view.keepCount > 0) reasons.push(view.keepCount === 1 ? 'Aura checked 1 flexible plan and found no better time for it today.' : `Aura checked ${view.keepCount} flexible plans and found no better times for them today.`);
  if (saved.length > 0) reasons.push(`${joinTitles(saved)} ${saved.length === 1 ? 'has a time' : 'have times'} you saved, so Aura won't move ${saved.length === 1 ? 'it' : 'them'} on its own.`);
  if (shared.length > 0) reasons.push(`${joinTitles(shared)} ${shared.length === 1 ? 'is' : 'are'} shared with someone, so the time is agreed together.`);
  if (reasons.length === 0) reasons.push('No plan still ahead today can be moved automatically.');
  return reasons;
}

/**
 * Presentation heuristic ONLY (F2 stays authoritative about what can actually change): today's view, something still
 * upcoming, and no conflicting Home mutation/accept running. It does NOT inspect scheduling flexibility.
 */
export function shouldOfferRecomposition(input: {
  agendaLocalDate: string | null | undefined;
  now: Date;
  timezone: string;
  items: ReadonlyArray<{ kind: string; planned: boolean; metadata?: { agendaStatus?: string } }>;
  mutationInFlight: boolean;
}): boolean {
  if (input.mutationInFlight || !input.agendaLocalDate) return false;
  if (input.agendaLocalDate !== getDatePartsInTimezone(input.timezone, input.now).dateStr) return false;
  return input.items.some((item) => item.kind === 'PLAN' && item.planned && (item.metadata?.agendaStatus === 'UPCOMING' || item.metadata?.agendaStatus === 'STARTING_SOON'));
}
