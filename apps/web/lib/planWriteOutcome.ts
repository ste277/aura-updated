/**
 * AURA-PLAN-WRITE-01 -- Plan write outcomes (save, log, skip, remove, move) over the AUTH #407
 * write-outcome contract (lib/writeOutcomeContract.ts) and session transport (lib/apiTransport.ts).
 * This module adds no attestation, transport or rollback mechanism of its own; it only classifies a
 * Plan write and validates the Plan records the routes return.
 *
 *   not_dispatched      never sent (the originating session ended or was never verified first)
 *   stale               sent, but the originating session ended before an answer: deliver nothing
 *   unconfirmed         sent, no definitive answer: network loss, any unattested non-2xx (500, 502,
 *                       503, 504, 408, 429, an unattested 4xx), or a 2xx without a valid record
 *   rejected            a route-ATTESTED not-applied rejection: nothing was changed
 *   confirmed_not_shown a 2xx whose body could not be read because the session ended: done, withheld
 *   success             a 2xx whose record passed the operation's validator
 *
 * Never retried automatically. Framework-free (no React), so the Home executor, the Plan tab, the
 * shared save helper and Ask Aura use the one classification.
 */
import { isAttestedRejection } from './writeOutcomeContract';
import { isNotDispatchedError, isSessionFencedError } from './apiTransport';

export type PlanWriteResult<T> =
  | { readonly kind: 'not_dispatched' }
  | { readonly kind: 'stale' }
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'rejected'; readonly status: number; readonly error: string | null; readonly code: string | null; readonly body: unknown }
  | { readonly kind: 'confirmed_not_shown' }
  | { readonly kind: 'success'; readonly value: T };

/**
 * The Android account-binding outcomes of lib/accountBoundFetch.ts (REL-04): AccountUnavailableError and
 * DispatchCanceledError (never sent), StaleAccountCompletionError (sent, the account changed: check the original
 * account). They are already classified, with their own established copy and caller handling, so a Plan write
 * passes them through UNCHANGED instead of re-classifying them. Matched by name: no dependency on that module.
 */
const ACCOUNT_BINDING_OUTCOMES = new Set(['AccountUnavailableError', 'DispatchCanceledError', 'StaleAccountCompletionError']);
export function isAccountBindingOutcome(err: unknown): err is Error {
  return err instanceof Error && ACCOUNT_BINDING_OUTCOMES.has(err.name);
}

/** Validates a 2xx answer for one operation; null = not a valid record (the write is then UNCONFIRMED). */
export type PlanRecordAccept<T> = (body: unknown, status: number) => T | null;

export async function sendPlanWrite<T>(fetchImpl: typeof fetch, url: string, init: RequestInit, accept: PlanRecordAccept<T>): Promise<PlanWriteResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(url, init);
  } catch (err) {
    if (isAccountBindingOutcome(err)) throw err;
    if (isNotDispatchedError(err)) return { kind: 'not_dispatched' };
    if (isSessionFencedError(err)) return { kind: 'stale' };
    return { kind: 'unconfirmed' };
  }
  if (!res.ok) {
    // Status or a readable JSON body prove nothing: only the route's attestation does.
    if (!isAttestedRejection(res)) return { kind: 'unconfirmed' };
    let body: any = null;
    try {
      body = await res.json();
    } catch (err) {
      if (isSessionFencedError(err)) return { kind: 'stale' };
      body = null; // attested: nothing changed, even if the message is unreadable
    }
    return {
      kind: 'rejected',
      status: res.status,
      error: body && typeof body.error === 'string' && body.error.length > 0 ? body.error : null,
      code: body && typeof body.code === 'string' && body.code.length > 0 ? body.code : null,
      body,
    };
  }
  let body: unknown = null;
  if (res.status !== 204) {
    try {
      body = await res.json();
    } catch (err) {
      if (isSessionFencedError(err)) return { kind: 'confirmed_not_shown' };
      return { kind: 'unconfirmed' };
    }
  }
  const value = accept(body, res.status);
  return value === null ? { kind: 'unconfirmed' } : { kind: 'success', value };
}

// ---------------------------------------------------------------- record validators

/** The persisted PlannedActivity lifecycle (schema.prisma: PlannedActivity.status). */
export const PLAN_STATUSES = ['UPCOMING', 'LOGGED', 'CANCELLED', 'SKIPPED', 'MOVED'] as const;
export type PlanRecordStatus = (typeof PLAN_STATUSES)[number];
/** POST /api/plans VALID_WINDOW_TYPES -- the Panchang window types a plan is persisted with. */
const WINDOW_TYPES = new Set(['BRAHMA', 'ABHIJIT', 'RAHU_KALAM', 'GULIKA', 'YAMA', 'NEUTRAL']);
const MATCH_LABELS = new Set(['Best Match', 'Good Match']);

type Json = Record<string, any>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isNullableString = (v: unknown) => v === null || v === undefined || typeof v === 'string';
/** An ISO-8601 instant as the routes serialize it (JSON Date): parseable, with an explicit offset. */
function instant(v: unknown): number | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}
const isNullableInstant = (v: unknown) => v === null || v === undefined || instant(v) !== null;

/**
 * The complete PlannedActivity record (SELECT * / RETURNING *), types AND documented value invariants:
 *   - id non-empty; title a non-empty string (schema: String, required; POST: 1..200 characters);
 *   - status one of PLAN_STATUSES; windowType one of the Panchang window types;
 *   - plannedStartAt / plannedEndAt ISO instants with end > start;
 *   - durationMinutes a positive integer within 1 minute of end - start (POST's own tolerance);
 *   - score null or an integer 0..100; matchLabel null or Best Match / Good Match;
 *   - lifecycle timestamps: loggedAt set iff LOGGED, skippedAt set iff SKIPPED, movedAt never on an
 *     UPCOMING / LOGGED / SKIPPED plan;
 *   - eventTimezone / eventLocationName both present or both absent (Event Location snapshot);
 *   - rescheduledFromPlanId null or a non-empty id other than the plan's own.
 */
export function isPlanRecord(v: unknown): v is Json {
  if (!isObject(v)) return false;
  if (!isId(v.id) || typeof v.title !== 'string' || v.title.trim().length === 0) return false;
  if (!(PLAN_STATUSES as readonly string[]).includes(v.status)) return false;
  if (typeof v.windowType !== 'string' || !WINDOW_TYPES.has(v.windowType)) return false;
  const start = instant(v.plannedStartAt);
  const end = instant(v.plannedEndAt);
  if (start === null || end === null || end <= start) return false;
  if (!Number.isInteger(v.durationMinutes) || v.durationMinutes <= 0) return false;
  if (Math.abs((end - start) / 60_000 - v.durationMinutes) > 1) return false;
  if (!(v.score === null || v.score === undefined || (Number.isInteger(v.score) && v.score >= 0 && v.score <= 100))) return false;
  if (!(v.matchLabel === null || v.matchLabel === undefined || MATCH_LABELS.has(v.matchLabel))) return false;
  for (const key of ['activityType', 'activityId', 'icon', 'windowLabel', 'recommendation', 'calendarUrl', 'habitLogId', 'savedPersonId']) {
    if (!isNullableString(v[key])) return false;
  }
  if (!isNullableInstant(v.loggedAt) || !isNullableInstant(v.skippedAt) || !isNullableInstant(v.movedAt)) return false;
  const present = (x: unknown) => x !== null && x !== undefined;
  if ((v.status === 'LOGGED') !== present(v.loggedAt)) return false;
  if ((v.status === 'SKIPPED') !== present(v.skippedAt)) return false;
  if (present(v.movedAt) && (v.status === 'UPCOMING' || v.status === 'LOGGED' || v.status === 'SKIPPED')) return false;
  const tz = v.eventTimezone;
  const loc = v.eventLocationName;
  if (!isNullableString(tz) || !isNullableString(loc)) return false;
  if (present(tz) !== present(loc) || (present(tz) && (!isId(tz) || !isId(loc)))) return false;
  if (!(v.rescheduledFromPlanId === null || v.rescheduledFromPlanId === undefined || (isId(v.rescheduledFromPlanId) && v.rescheduledFromPlanId !== v.id))) return false;
  return true;
}

const planWith = (v: unknown, status: PlanRecordStatus, id?: string): Json | null =>
  isPlanRecord(v) && v.status === status && (id === undefined || v.id === id) ? v : null;

/** POST /api/plans: the NEW plan, UPCOMING. */
export const acceptSavedPlan: PlanRecordAccept<Json> = (body) => planWith(body, 'UPCOMING');

/**
 * POST /api/plans, classified. A replay of an earlier save answers 200 with THAT plan in its current persisted
 * status (planStatusPreservationDb). A plan that is no longer UPCOMING (cancelled, completed, skipped, moved
 * since) is never reported as newly scheduled: it is a confirmed no-op, returned as the identity refusal
 * PLAN_REQUEST_SUPERSEDED (status 200, body { planStatus }), which ends the action's identity (a tap again
 * is an explicit re-plan with a new one).
 */
export async function sendPlanSave(fetchImpl: typeof fetch, init: RequestInit): Promise<PlanWriteResult<Json>> {
  const outcome = await sendPlanWrite<Json>(fetchImpl, '/api/plans', init, (body) => (isPlanRecord(body) ? body : null));
  if (outcome.kind !== 'success' || outcome.value.status === 'UPCOMING') return outcome;
  return { kind: 'rejected', status: 200, error: null, code: PLAN_REQUEST_SUPERSEDED, body: { planStatus: outcome.value.status } };
}

/** POST /api/plans/:id/log: { plan: LOGGED (this id), habitLog } with plan.habitLogId === habitLog.id. */
export function acceptLoggedPlan(planId: string): PlanRecordAccept<Json> {
  return (body) => {
    if (!isObject(body)) return null;
    const plan = planWith(body.plan, 'LOGGED', planId);
    const log = body.habitLog;
    if (!plan || !isObject(log) || !isId(log.id) || plan.habitLogId !== log.id) return null;
    return plan;
  };
}

/** POST /api/plans/:id/skip: { plan: SKIPPED (this id) }. */
export function acceptSkippedPlan(planId: string): PlanRecordAccept<Json> {
  return (body) => (isObject(body) ? planWith(body.plan, 'SKIPPED', planId) : null);
}

/** POST /api/plans/:id/undo: { plan: UPCOMING again (this id) }. */
export function acceptRestoredPlan(planId: string): PlanRecordAccept<Json> {
  return (body) => (isObject(body) ? planWith(body.plan, 'UPCOMING', planId) : null);
}

/** DELETE /api/plans/:id: 200 with the CANCELLED plan (this id), or a bodyless 204 (permanently removed). */
export function acceptRemovedPlan(planId: string): PlanRecordAccept<'CANCELLED' | 'REMOVED'> {
  return (body, status) => (status === 204 ? 'REMOVED' : status === 200 && planWith(body, 'CANCELLED', planId) ? 'CANCELLED' : null);
}

/** POST /api/plans/:id/move: { from: MOVED (this id), plan: UPCOMING successor whose rescheduledFromPlanId is this id }. */
export function acceptMovedPlan(planId: string): PlanRecordAccept<{ from: Json; plan: Json }> {
  return (body) => {
    if (!isObject(body)) return null;
    const from = planWith(body.from, 'MOVED', planId);
    const plan = planWith(body.plan, 'UPCOMING');
    if (!from || !plan || plan.id === planId || plan.rescheduledFromPlanId !== planId) return null;
    return { from, plan };
  };
}

// ---------------------------------------------------------------- user-facing outcome

/** A Plan write that did not end in a shown success. `stale` delivers nothing. */
export class PlanWriteOutcomeError extends Error {
  constructor(readonly outcome: 'not_dispatched' | 'unconfirmed' | 'stale' | 'confirmed_not_shown' | 'rejected', message: string, readonly code: string | null = null, readonly status: number | null = null, readonly body: unknown = null) {
    super(message);
    this.name = 'PlanWriteOutcomeError';
  }
}

export const PLAN_CONFIRMED_NOT_SHOWN = 'Done. You were signed out before Aura could show the update.';

/** Copy for a non-success outcome, or null when nothing may be shown (stale). Never calls an unconfirmed write failed. */
export function planWriteMessage(kind: Exclude<PlanWriteResult<unknown>['kind'], 'success'>, action: string, rejected: string): string | null {
  if (kind === 'stale') return null;
  if (kind === 'not_dispatched') return `Not sent: you were signed out, so nothing was ${action}.`;
  if (kind === 'unconfirmed') return `Aura couldn't confirm whether this was ${action}. Check before trying again.`;
  if (kind === 'confirmed_not_shown') return PLAN_CONFIRMED_NOT_SHOWN;
  return rejected;
}

/** The message for an error thrown by saveUpcomingPlanFromCandidate (or anything else a save caller catches). */
export function planSaveErrorMessage(err: unknown, rejected: string): string | null {
  // An attested rejection keeps the caller's own copy (its pre-existing wording); the others never claim failure.
  if (err instanceof PlanWriteOutcomeError) {
    if (err.outcome === 'rejected') return planRequestRefusalMessage(err.code, err.body) ?? rejected;
    return planWriteMessage(err.outcome, 'saved', rejected);
  }
  if (isAccountBindingOutcome(err)) return err.message; // REL-04's own copy (e.g. "Your account changed. Nothing was saved for the new account.")
  if (isNotDispatchedError(err)) return planWriteMessage('not_dispatched', 'saved', rejected);
  if (isSessionFencedError(err)) return null;
  return rejected; // a pre-save step (e.g. the CHECK re-resolve) failed: nothing was sent to POST /api/plans
}

// ---------------------------------------------------------------- list validator (F5)

/** GET /api/plans: every row a complete PlannedActivity record, ids unique. An empty array is a valid (empty) list. */
export function isPlanList(v: unknown): v is Json[] {
  return Array.isArray(v) && v.every(isPlanRecord) && new Set(v.map((p: Json) => p.id)).size === v.length;
}

/** A read of GET /api/plans: `loaded` (validated, possibly empty) or `failed` (unreachable, non-2xx, unreadable or malformed). */
export type PlanListRead = { readonly kind: 'loaded'; readonly rows: Json[] } | { readonly kind: 'failed' };

export async function readPlanList(fetchImpl: typeof fetch): Promise<PlanListRead> {
  try {
    const res = await fetchImpl('/api/plans');
    if (!res.ok) return { kind: 'failed' };
    const rows: unknown = await res.json();
    return isPlanList(rows) ? { kind: 'loaded', rows } : { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  }
}

export const PLAN_LIST_LOAD_FAILED = "Aura couldn't load your plans. What you see may be out of date.";

// ---------------------------------------------------------------- remove intent (F1)

/** DELETE /api/plans/:id: CANCEL (an upcoming plan) or explicit REMOVE (a completed / cancelled plan). Never inferred. */
export function planRemovalUrl(planId: string, intent: 'cancel' | 'remove'): string {
  const base = `/api/plans/${encodeURIComponent(planId)}`;
  return intent === 'remove' ? `${base}?intent=remove` : base;
}

// ---------------------------------------------------------------- save identity (F3 / F4)

/** Refusals of a request identity, nothing changed: REUSED (server 409, attested); SUPERSEDED -- sendPlanSave (a 200
 * replay no longer UPCOMING) or the server (409, attested, planStatus REMOVED: the plan was explicitly removed). */
export const PLAN_REQUEST_SUPERSEDED = 'PLAN_REQUEST_SUPERSEDED';
export const PLAN_REQUEST_REUSED = 'PLAN_REQUEST_REUSED';

// REMOVED: the server's 409 for a replay of a plan that was explicitly removed (its identity is kept unlinked).
const STATUS_WORD: Record<string, string> = { CANCELLED: 'cancelled', LOGGED: 'completed', SKIPPED: 'skipped', MOVED: 'moved', REMOVED: 'removed' };

/** Copy for an identity refusal, or null for any other code. */
export function planRequestRefusalMessage(code: string | null | undefined, body?: unknown): string | null {
  if (code === PLAN_REQUEST_SUPERSEDED) {
    const status = isObject(body) && typeof body.planStatus === 'string' ? STATUS_WORD[body.planStatus] : undefined;
    return `You already planned this${status ? ` and it was ${status} since` : ' and it has changed since'}. Nothing new was saved. Tap again to plan it as a new plan.`;
  }
  if (code === PLAN_REQUEST_REUSED) return 'This save was already used with different details. Nothing was changed. Tap again to save these details.';
  return null;
}

/** A fresh request identity for a save that has no action-scoped identity of its own. */
export function newPlanRequestId(prefix: string): string {
  return `${prefix}:${randomId()}`;
}

function randomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * The request identity (clientRequestId) of each intentional save ACTION, keyed by the caller's own
 * action key (a candidate, an opportunity, a suggestion). The SAME identity is sent by every retry of
 * that action -- after an unconfirmed, not-sent or refused attempt, and by "Save anyway" -- so the
 * server recognises a replay of a save that did commit. It ends (the next save of that action is a NEW
 * identity: an explicit re-plan) only once the action is settled: a confirmed success, or a refusal of
 * the identity itself (superseded / reused).
 */
export class PlanSaveIdentities {
  private readonly keys = new Map<string, string>();
  constructor(private readonly prefix: string) {}
  keyFor(action: string): string {
    let key = this.keys.get(action);
    if (!key) {
      key = `${this.prefix}:${randomId()}`;
      this.keys.set(action, key);
    }
    return key;
  }
  peek(action: string): string | undefined {
    return this.keys.get(action);
  }
  /** After a save of `action`: `success` / an identity refusal end the identity; anything else keeps it. */
  settle(action: string, outcome: 'success' | 'identity_refused' | 'unresolved'): void {
    if (outcome !== 'unresolved') this.keys.delete(action);
  }
  /** Settles from what a save threw (saveUpcomingPlanFromCandidate / a caller's own POST). */
  settleFromError(action: string, err: unknown): void {
    const code = err instanceof PlanWriteOutcomeError ? err.code : (err as { code?: unknown } | null)?.code;
    this.settle(action, code === PLAN_REQUEST_SUPERSEDED || code === PLAN_REQUEST_REUSED ? 'identity_refused' : 'unresolved');
  }
}
