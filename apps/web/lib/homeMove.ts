/**
 * Daily Experience V1 PR D3 -- Home Move: an ACCESS POINT to the existing Move
 * lifecycle (POST /api/plans/[planId]/move -> movePlannedActivity, D2), never a
 * second scheduling implementation. Home picks an EXACT destination time; the
 * server owns conflicts, lifecycle state, linked Moments, the DB-clock future
 * check, and the source-continuity repoint. Nothing here touches Captures,
 * Goals, HabitLogs or plan timestamps. Pure/injectable so it is testable
 * without a component harness (same pattern as homeCompletion).
 */
import { planToAgendaItem, type DailyAgenda, type DailyAgendaItem } from './dailyAgenda';
import type { PlannedActivity } from './db';
import type { HomeTimelineItem } from './homeTimelineTypes';
import { parsePlanOverlapConflict, presentSchedulingEligibilityError, type PlanOverlapConflictView } from './schedulingEligibilityPresentation';
import { addDaysToDateStr, getDatePartsInTimezone, getMinuteOfDayInTimezone, resolveLocalDateTime } from './timezone';

// ---------------------------------------------------------------------------
// Destination selection (Today / Tomorrow + a minute-precision time)
// ---------------------------------------------------------------------------

export type MoveDay = 'TODAY' | 'TOMORROW';

export interface MoveSelection {
  day: MoveDay;
  /** "HH:MM" -- minute precision only; the picker never exposes seconds. */
  time: string;
}

/** "YYYY-MM-DD" of the chosen day in the Home timezone (canonical timezone utilities only). */
export function moveDayDate(day: MoveDay, now: Date, timezone: string): string {
  const today = getDatePartsInTimezone(timezone, now).dateStr;
  return day === 'TODAY' ? today : addDaysToDateStr(today, 1);
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * AURA-UX-02-I2 -- where the picker starts: the plan's OWN day and time, so a small change is a small change. A plan
 * from before today (or whose time has passed) keeps its time with Today; the picker then says that time is over.
 */
export function currentMoveSelection(currentStartIso: string, now: Date, timezone: string): MoveSelection {
  const start = new Date(currentStartIso);
  const minuteOfDay = getMinuteOfDayInTimezone(timezone, start);
  return {
    day: getDatePartsInTimezone(timezone, start).dateStr === moveDayDate('TOMORROW', now, timezone) ? 'TOMORROW' : 'TODAY',
    time: `${pad(Math.floor(minuteOfDay / 60))}:${pad(minuteOfDay % 60)}`,
  };
}

/** GET /api/plans/:id/move?newStartAt -- what that time would meet. `cautions` null: it cannot be said. */
export interface MovePreview {
  cautions: string | null;
  overlap: PlanOverlapConflictView | null;
  blocked: MoveFailureCode | null;
}
export function parseMovePreview(ok: boolean, body: unknown): MovePreview | null {
  const b = (ok && body && typeof body === 'object' ? body : null) as { cautions?: unknown; overlap?: unknown; blocked?: unknown } | null;
  if (!b || !(b.cautions === null || typeof b.cautions === 'string')) return null;
  return { cautions: b.cautions, overlap: parsePlanOverlapConflict({ conflict: b.overlap }), blocked: typeof b.blocked === 'string' && KNOWN_CODES.has(b.blocked) ? (b.blocked as MoveFailureCode) : null };
}

/** "to 7:15 PM today" / "to 7:15 PM tomorrow, Tue, Dec 22" -- what a successful Move says. */
export function describeMovedTo(newStart: Date, now: Date, timezone: string): string {
  const time = formatMoveTime(newStart.toISOString(), timezone);
  const date = getDatePartsInTimezone(timezone, newStart).dateStr;
  if (date === moveDayDate('TODAY', now, timezone)) return `to ${time} today`;
  const day = newStart.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: timezone });
  return `to ${time} ${date === moveDayDate('TOMORROW', now, timezone) ? `tomorrow, ${day}` : `on ${day}`}`;
}

export type MoveDestinationRejection = 'INVALID' | 'PAST' | 'SAME' | 'NONEXISTENT' | 'AMBIGUOUS';
export type MoveDestination = { ok: true; newStartAt: string } | { ok: false; reason: MoveDestinationRejection };

/**
 * Local selection -> absolute instant via the canonical strict resolver
 * (resolveLocalDateTime; no new timezone math). The instant returned is the
 * one whose wall time in the Home timezone is EXACTLY the selection: a wall
 * time that does not exist (spring-forward gap) or occurs twice (fall-back
 * overlap) is refused rather than silently corrected or guessed. Also rejects
 * only what is obviously wrong before a request (invalid value, not in the
 * future, identical to the current start). Conflicts, lifecycle state, linked
 * Moments and the DB-clock future check stay with the server; touching a
 * blocker's end is NOT rejected here.
 */
export function resolveMoveDestination(selection: MoveSelection, currentStartIso: string, now: Date, timezone: string): MoveDestination {
  const match = /^(\d{2}):(\d{2})$/.exec(selection.time);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return { ok: false, reason: 'INVALID' };
  const resolved = resolveLocalDateTime(moveDayDate(selection.day, now, timezone), selection.time, timezone);
  if (resolved.status === 'NONEXISTENT') return { ok: false, reason: 'NONEXISTENT' };
  if (resolved.status === 'AMBIGUOUS') return { ok: false, reason: 'AMBIGUOUS' };
  if (resolved.status !== 'OK' || !Number.isFinite(resolved.instant.getTime())) return { ok: false, reason: 'INVALID' };
  const start = resolved.instant;
  if (start.getTime() <= now.getTime()) return { ok: false, reason: 'PAST' };
  if (start.getTime() === Date.parse(currentStartIso)) return { ok: false, reason: 'SAME' };
  return { ok: true, newStartAt: start.toISOString() };
}

export function moveDestinationMessage(reason: MoveDestinationRejection): string {
  switch (reason) {
    case 'INVALID':
      return 'Choose a valid time.';
    case 'PAST':
      return 'Choose a time later than now.';
    case 'NONEXISTENT':
      return "That local time doesn't exist because the clocks change. Choose another time.";
    case 'AMBIGUOUS':
      return 'That time occurs twice because the clocks change. Choose another time.';
    case 'SAME':
      return 'Choose a different time than the current one.';
  }
}

/** "3:30 PM" in the Home timezone, for the confirm label. */
export function formatMoveTime(newStartAt: string, timezone: string): string {
  return new Date(newStartAt).toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
}

// ---------------------------------------------------------------------------
// Response handling
// ---------------------------------------------------------------------------

export type MoveFailureCode =
  | 'CONFLICT'
  | 'HAS_LINKED_MOMENT'
  | 'INVALID_STATE'
  | 'ALREADY_MOVED'
  | 'INVALID_DESTINATION'
  // HPG3-A4a -- the 3 scheduling-eligibility codes movePlannedActivity's own
  // applyMoveWrites (planMove.ts) already throws, identical strings to the
  // ones schedulingEligibilityError.ts reuses. Previously absent from
  // KNOWN_CODES, so every one of these fell into the generic FAILED bucket
  // below even though the server already told Home exactly what happened.
  | 'CAPACITY_EXCEEDED'
  | 'DAILY_CAPACITY_EXCEEDED'
  | 'DAILY_ATTRIBUTION_UNRESOLVED'
  | 'FAILED';

/** `conflict`: for CONFLICT, the plan already at that time (null if the answer did not name it). */
export type MoveOutcome = { status: 'MOVED'; successor: PlannedActivity } | { status: MoveFailureCode; conflict?: PlanOverlapConflictView | null };

const KNOWN_CODES = new Set<string>(['CONFLICT', 'HAS_LINKED_MOMENT', 'INVALID_STATE', 'ALREADY_MOVED', 'INVALID_DESTINATION', 'CAPACITY_EXCEEDED', 'DAILY_CAPACITY_EXCEEDED', 'DAILY_ATTRIBUTION_UNRESOLVED']);

/**
 * A success is ONLY a 2xx whose body truthfully reports the original as MOVED
 * and a NEW UPCOMING successor with usable times. Anything else -- a 401, a
 * 5xx, an unparseable or half-shaped 200 -- is FAILED (never a fabricated
 * move). Known 4xx `code`s keep their identity so Home can say what happened.
 */
export function parseMoveResponse(planId: string, ok: boolean, body: unknown): MoveOutcome {
  const b = (body && typeof body === 'object' ? body : null) as { from?: any; plan?: any; code?: unknown } | null;
  if (!ok) {
    const status = typeof b?.code === 'string' && KNOWN_CODES.has(b.code) ? (b.code as MoveFailureCode) : 'FAILED';
    return status === 'CONFLICT' ? { status, conflict: parsePlanOverlapConflict(body) } : { status };
  }
  const from = b?.from;
  const plan = b?.plan;
  const validSuccessor =
    from && from.id === planId && from.status === 'MOVED' &&
    plan && typeof plan.id === 'string' && plan.id !== planId && plan.status === 'UPCOMING' &&
    typeof plan.title === 'string' && Number.isFinite(Date.parse(plan.plannedStartAt)) && Number.isFinite(Date.parse(plan.plannedEndAt)) && typeof plan.durationMinutes === 'number';
  if (!validSuccessor) return { status: 'FAILED' };
  return { status: 'MOVED', successor: { ...plan, plannedStartAt: new Date(plan.plannedStartAt), plannedEndAt: new Date(plan.plannedEndAt) } as PlannedActivity };
}

export function moveFailureMessage(code: MoveFailureCode): string {
  switch (code) {
    case 'CONFLICT':
      return 'That time conflicts with another plan. Choose another time.';
    case 'HAS_LINKED_MOMENT':
      return 'This plan is shared with someone. Reschedule it from the shared moment.';
    case 'INVALID_STATE':
    case 'ALREADY_MOVED':
      return 'This plan was just changed. Updating your day…';
    case 'INVALID_DESTINATION':
      return 'Choose a time later than now.';
    // HPG3-A4a -- reuse schedulingEligibilityPresentation.ts's own copy
    // verbatim, the SAME strings Plan-with-Aura's reschedule-via-Move
    // banner already shows for these same 3 codes (HPG3-A3b), rather than
    // a second, separately-maintained set of messages. Weekly and daily
    // capacity, and unresolved legacy attribution, each keep their own
    // distinct wording -- never collapsed into one generic conflict
    // message, and never implying a plain retry (a different time, or
    // trying again unchanged) would resolve a capacity/attribution
    // conflict that is unrelated to the time just picked.
    case 'CAPACITY_EXCEEDED':
    case 'DAILY_CAPACITY_EXCEEDED':
    case 'DAILY_ATTRIBUTION_UNRESOLVED':
      return presentSchedulingEligibilityError(code).detail;
    case 'FAILED':
      return "Couldn't move that. Try again.";
  }
}

// ---------------------------------------------------------------------------
// Confirmed-move projection
// ---------------------------------------------------------------------------

const NEXT_STATUSES = new Set(['UPCOMING', 'STARTING_SOON', 'WAITING', 'CONFIRMED']);

/**
 * Overlays SERVER-CONFIRMED moves onto the agenda Home already holds, so the
 * visible day is right even if the follow-up refresh fails, is slow, or returns
 * stale data: the original A becomes MOVED (resolved, never active/imminent)
 * and the successor B appears at its new time -- but only when B lands on this
 * agenda's local day (a move to tomorrow simply removes A from today). B is
 * skipped when an authoritative refresh already delivered it (no duplicate).
 * current/next/planned counts are recomputed with the agenda's own rules.
 */
export function applyConfirmedSuccessors<T extends DailyAgenda | null | undefined>(agenda: T, successors: ReadonlyMap<string, PlannedActivity>, now: Date): T {
  if (!agenda || successors.size === 0) return agenda;
  const items: DailyAgendaItem[] = agenda.items.map((item) => {
    const id = item.type === 'PLAN' && item.id.startsWith('plan:') ? item.id.slice('plan:'.length) : null;
    return id !== null && successors.has(id) && item.status !== 'MOVED' ? { ...item, status: 'MOVED' } : item;
  });
  for (const successor of successors.values()) {
    if (items.some((item) => item.id === `plan:${successor.id}`)) continue;
    if (getDatePartsInTimezone(agenda.timezone, successor.plannedStartAt).dateStr !== agenda.localDate) continue;
    items.push(planToAgendaItem(successor, now));
  }
  items.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  return {
    ...agenda,
    items,
    currentItem: items.find((item) => item.status === 'CURRENT'),
    nextItem: items.find((item) => NEXT_STATUSES.has(item.status)),
    completedCount: items.filter((item) => item.status === 'COMPLETED').length,
    plannedCount: items.filter((item) => item.type !== 'COMPLETED_ACTIVITY' && item.status !== 'SKIPPED' && item.status !== 'MOVED').length,
  } as T;
}

/** AURA-UX-02-I2 -- an undone Move removed the plan it had created: it leaves the day at once, also before a refresh. */
export function withoutRemovedPlans<T extends DailyAgenda | null | undefined>(agenda: T, removed: ReadonlySet<string>): T {
  if (!agenda || removed.size === 0 || !agenda.items.some((item) => removed.has(item.id.replace(/^plan:/, '')))) return agenda;
  const items = agenda.items.filter((item) => !removed.has(item.id.replace(/^plan:/, '')));
  return { ...agenda, items, currentItem: items.find((item) => item.status === 'CURRENT'), nextItem: items.find((item) => NEXT_STATUSES.has(item.status)) } as T;
}

/**
 * Live-day presentation choice (D3): a MOVED original is history, not part of
 * the day still ahead, so Home's live Timeline hides it (the successor shows at
 * its new time). The authoritative read model keeps it for a future Day Review.
 */
export function hideMovedTimelineItems(timeline: HomeTimelineItem[]): HomeTimelineItem[] {
  return timeline.some((item) => item.metadata?.agendaStatus === 'MOVED') ? timeline.filter((item) => item.metadata?.agendaStatus !== 'MOVED') : timeline;
}
