/**
 * AURA-PLAN-WRITE-01 -- test fixtures for the Plan write-outcome contract: COMPLETE PlannedActivity
 * records (they pass lib/planWriteOutcome.ts's validators, value invariants included) and route-ATTESTED
 * rejections. Tests that script Plan route answers use these instead of skeletal `{ id, status }` rows
 * or bare non-2xx statuses, which the corrected client reads as UNCONFIRMED.
 */
import { WRITE_NOT_APPLIED, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';

type Status = 'UPCOMING' | 'LOGGED' | 'CANCELLED' | 'SKIPPED' | 'MOVED';

export function planRecord(id: string, status: Status = 'UPCOMING', over: Record<string, unknown> = {}): Record<string, unknown> {
  const start = typeof over.plannedStartAt === 'string' ? over.plannedStartAt : '2031-01-01T04:00:00.000Z';
  const duration = typeof over.durationMinutes === 'number' ? over.durationMinutes : 60;
  const end = typeof over.plannedEndAt === 'string' ? over.plannedEndAt : new Date(Date.parse(start) + duration * 60_000).toISOString();
  return {
    id, userId: 'fixture-user', title: 'Planned activity', activityType: null, icon: null, status, activityId: null,
    plannedStartAt: start, plannedEndAt: end, durationMinutes: duration,
    windowType: 'NEUTRAL', windowLabel: null, matchLabel: null, score: null, recommendation: null, calendarUrl: null,
    loggedAt: status === 'LOGGED' ? end : null, skippedAt: status === 'SKIPPED' ? end : null,
    movedAt: status === 'MOVED' ? start : null, rescheduledFromPlanId: null, habitLogId: status === 'LOGGED' ? `log-${id}` : null,
    eventTimezone: null, eventLocationName: null, savedPersonId: null,
    ...over,
  };
}

/** POST /api/plans/:id/log 200 body. */
export const logBody = (id: string, over: Record<string, unknown> = {}) => JSON.stringify({ plan: planRecord(id, 'LOGGED', over), habitLog: { id: `log-${id}` } });
/** POST /api/plans/:id/skip 200 body. */
export const skipBody = (id: string, over: Record<string, unknown> = {}) => JSON.stringify({ plan: planRecord(id, 'SKIPPED', over) });
/** POST /api/plans/:id/move 200 body: the MOVED original and its UPCOMING successor. */
export const moveBody = (id: string, successorId: string, newStartAt: string, over: Record<string, unknown> = {}) =>
  JSON.stringify({ from: planRecord(id, 'MOVED'), plan: planRecord(successorId, 'UPCOMING', { plannedStartAt: newStartAt, rescheduledFromPlanId: id, ...over }) });

/** A route-attested not-applied rejection (lib/writeOutcomeContract.ts). */
export function attested(status: number, body: unknown = { error: 'Not applied.' }): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', [WRITE_OUTCOME_HEADER]: WRITE_NOT_APPLIED } });
}
