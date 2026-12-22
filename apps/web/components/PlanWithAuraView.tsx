'use client';
import { useSessionFetch, useSessionOperation, useSessionState, writeOutcomeMessage } from '../lib/sessionOperation';
import { acceptLoggedPlan, acceptMovedPlan, acceptRemovedPlan, acceptRestoredPlan, acceptSkippedPlan, newPlanRequestId, PLAN_CONFIRMED_NOT_SHOWN, PLAN_LIST_LOAD_FAILED, planRemovalUrl, planRequestRefusalMessage, PlanSaveIdentities, planWriteMessage, PlanWriteOutcomeError, readPlanList, sendPlanSave, sendPlanWrite, type PlanWriteResult } from '../lib/planWriteOutcome';
import { ambientApiFetch, isNotDispatchedError } from '../lib/apiTransport';

import { describeFindATimePreferenceHint } from '../lib/preferenceLinks';
import React, { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { PlanningHorizon, TimePreference } from '../../../packages/recommendation/src/dailyAssistant';
import { buildGoogleCalendarUrl } from '../../../packages/recommendation/src/dailyAssistant';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { getActivityDefinition } from '../../../packages/recommendation/src/activityDefinitions';
import type { EverydaySharedCandidate } from '../../../packages/recommendation/src/everydayTimingFit';
import { SavedPersonRow, PersonForm } from './PeopleView';
import { isMyPeopleClientEffective, isMyPeoplePresentationEnabled, MY_PEOPLE_CAPABILITY_HEADER } from '../lib/myPeopleGate';
import { SharedMomentsView } from './SharedMomentsView';
import { rem, spacing, tokens, typography } from './theme';
import { PageHeader, SectionHeader, SegmentedControl, PrimaryButton, SecondaryButton, StatusBadge, SurfaceCard, EmptyState, TextButton, type StatusTone } from './ui';
import { Icon } from './Icon';
import { planChangeSaid, planRestoredSaid, planUndoRefusal, parseUndoOtherPlan, type PlanUndoIssue, type PlanUndoOutcome } from '../lib/planUndoMessages';
import { moveFailureMessage } from '../lib/homeMove';
import { groupPlansByDay, planDayOf, planStartTime } from '../lib/planDayGroups';
import type { TimingCandidate, TimingCandidateLabel, TimingSearchDateRange, TimingSearchMode, TimingTimePreference } from '../../../packages/recommendation/src/timingSearch';
import { rahuYamaStartNote, topPickNote } from '../../../packages/recommendation/src/timingRecommendationOrder';
import { formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import type { TimingSearchResponseWithDailyRhythm } from '../lib/timingSearchDailyRhythm';
import type { MuhurtaReason } from '../../../packages/muhurta/src/activityOntology';
import { formatMuhurtaReason } from '../../../packages/muhurta/src/muhurtaReasonFormat';
import { localDateTimeToUTC, getDatePartsInTimezone, getMinuteOfDayInTimezone } from '../lib/timezone';
import { useCurrentMinuteOfDay } from '../lib/useCurrentMinuteOfDay';
import { triggerHaptic } from '../lib/haptics';
import { DEFAULT_FIND_TIME_PREFERENCE, activityDefaultTimePreference, describeTodayOnlySearch, findATimeClock, resolveAutomaticTimePreference, searchIsTodayOnly, type TodayOnlySearchDescription } from '../lib/findATimeDefaults';
import { trackEvent } from '../lib/trackEvent';
import { formatPlanOverlapTime, isKnownSchedulingEligibilityCode, presentSchedulingEligibilityError, type SchedulingEligibilityPresentation, isPlanOverlapResponse, parsePlanOverlapConflict, presentProposedPlanOverlap, presentFindATimeEmptyReason, type FindATimeEmptyContext, type PlanOverlapConflictView } from '../lib/schedulingEligibilityPresentation';
import { PlanOverlapConflictPanel } from './PlanOverlapConflictPanel';
import { FindTimeError, FIND_TIME_ERROR_COPY, assertFindTimeCandidates, classifyFindTimeError, withFindTimeTimeout, type FindTimeErrorKind } from '../lib/findTimeErrors';
// Event Location Plan Persistence V1 closeout: pure plan display/formatting
// logic moved to a plain .ts module so it can be unit-tested under this
// repo's normal (non-JSX) test runner -- see planFormatting.ts's own doc
// comment. Re-exported below (RESULT_LABEL_TEXT, findCandidateKey,
// planPayloadFromCandidate, PlanEventLocation) for the handful of other
// files that already import them `from './PlanWithAuraView'`, so none of
// those call sites need to change.
import type {
  PlanEventLocation,
  UpcomingPlan,
  PlanApiRow,
  PlanIcon,
  SaveUpcomingPlanOptions,
} from '../lib/planFormatting';
import {
  RESULT_LABEL_TEXT,
  durationLabel,
  minutesFromDuration,
  windowTypeFromLabel,
  mapPlanRow,
  isUpcomingOrCurrentPlan,
  isMissedPlan,
  isCompletedPlan,
  findCandidateKey,
  planPayloadFromCandidate,
  resolveCandidatePlanTitle,
  getTodayForTimezone,
  addDays,
  formatShortDate,
} from '../lib/planFormatting';
// HPG4-2 CI/functional hardening -- reuses Home's own generic, timeline-
// agnostic succeeded/failed tally helper (pure string-outcome counting only;
// Plan's own eligibility derivation and its own fetch/skip transport stay
// fully independent of Home's, unchanged from the original HPG4-2 PR).
import { summarizeSkipAllOutcome, collectSkipAllOutcomes, skipAllUnresolvedText } from '../lib/homeMissedRecovery';
import { boundFetch, captureAccountBinding, type AccountBinding } from '../lib/accountBoundFetch';

export type { PlanEventLocation };
export { RESULT_LABEL_TEXT, findCandidateKey, planPayloadFromCandidate };

interface TaskSuggestion {
  title: string;
  icon: string;
  keywords: string[];
  defaultDurationMinutes?: number;
}

interface PlanWithAuraViewProps {
  /** Client-facing subset of TimingSearchRequest -- `context` (location/timezone/
   * personal Muhurta context) is resolved server-side from the session user,
   * exactly like the legacy slot-task route did, so it's never built or sent
   * from here. */
  onTimingSearch: (request: {
    mode: TimingSearchMode;
    activityId?: string;
    taskTitle?: string;
    durationMinutes: number;
    dateRange?: TimingSearchDateRange;
    horizon?: PlanningHorizon;
    customStartDate?: string;
    customEndDate?: string;
    timePreference?: TimingTimePreference;
    limit?: number;
    candidateStart?: string;
    checkNearbyWindowMinutes?: number;
    candidateStarts?: string[];
  }) => Promise<TimingSearchResponseWithDailyRhythm>;
  onViewDay?: () => void;
  onPlanLogged?: () => void;
  timezone?: string;
  initialActivity?: string | null;
  initialActivityKey?: number;
  /** HPG1 -- a stable, already-resolved catalog activity id to prefer over
   * re-deriving identity from `initialActivity`'s title text. Only ever
   * set by a caller that genuinely already has one (e.g. a Good Right Now
   * card's own `ActionCard.activityId`, or Ask Aura's own resolved
   * `action.activityId`) -- never backfilled by matching titles. Validated
   * against FULL_ACTIVITY_CATALOG on arrival (see the prefill effect
   * below); a missing, stale, malformed, or otherwise unrecognized id is
   * silently ignored and this falls back to the exact title-only behavior
   * that existed before this field was added. */
  initialActivityId?: string | null;
  /** Daily Reflection & Tomorrow Preview V1 (brief section 5) -- the
   * "Plan tomorrow" handoff from a Tomorrow Preview suggestion preselects
   * both the activity AND this horizon, so the search itself still runs
   * through the normal FIND flow below rather than creating a Plan
   * directly. Only meaningful together with initialActivity/
   * initialActivityKey (same effect, same key). */
  initialHorizon?: PlanningHorizon;
  /** Product Structure V2 (brief section 10/22) -- "Add someone" from the
   * Who's-this-with picker navigates to the existing People screen; Plan
   * itself never builds a second Add Person UI. */
  onOpenPeople?: () => void;
  /** AURA-MP-3 -- a My People hand-off (Home card / person / special day):
   * preselects this person in "Who's this with?" and, when both dates are
   * given, the custom date range. Applied with initialActivityKey, like the
   * activity prefill. It only pre-fills; nothing is searched or saved. */
  initialPersonId?: string | null;
  initialCustomStartDate?: string | null;
  initialCustomEndDate?: string | null;
  /** Product Structure V2 (brief section 19) -- jump straight to the
   * bottom-of-Plan "Your Moments" section. */
  focusMomentsKey?: number;
  /** Forwarded to the embedded SharedMomentsView's own onSeen (brief
   * section 6 of Aura Updates V1) -- keeps the bell's unread badge accurate
   * even when a moment is viewed from Plan's "Your Moments", not just You. */
  onMomentSeen?: () => void;
  /** Forwarded to the embedded SharedMomentsView -- jumps straight into one
   * moment's alternatives when arriving via a "Find another time" deep
   * link (Home's card, or the old Shared Moments entry under You). */
  focusMomentToken?: string;
  /** Insights V1 PR7 (finding F-4) -- an Insights suggestion's "Review
   * plans"/"Open Plan" CTA jump, mirroring focusMomentsKey's own
   * established pattern: an incrementing counter so the destination
   * effect re-fires even when the SAME plan/filter is requested twice in
   * a row. Only meaningful together with focusPlanId/focusPlansFilter. */
  focusPlansKey?: number;
  /** A specific, real PlannedActivity id to expand (e.g. a Move chain's
   * live terminal, or the one unconfirmed plan when there is exactly
   * one). If the id no longer matches any loaded plan (deleted, or
   * resolved and moved to a different list between the suggestion being
   * shown and clicked), nothing matches and nothing expands -- the user
   * still safely lands on "My Plans" with its real current contents,
   * never a crash or a fabricated row. */
  focusPlanId?: string | null;
  /** Pre-filters the "Upcoming Plans" list to this criterion when more
   * than one plan is the suggestion's subject (so no single `focusPlanId`
   * exists) -- currently only 'AWAITING_CONFIRMATION' is defined. */
  focusPlansFilter?: 'AWAITING_CONFIRMATION' | null;
}

// Product Structure V2 (brief section 8): "Suggested" leads with everyday
// TOGETHER activities (❤️ Date Night, 🍽 Dinner, ☕ Coffee, 🎬 Movie) --
// filteredTasks shows only the first 4 when the search box is empty, so
// ordering here is what actually decides the default suggestion set.
// Titles are exact FULL_ACTIVITY_CATALOG matches so resolveActivitySelection
// sends a real activityId, not a free-text fallback.
const TASKS: TaskSuggestion[] = [
  { title: 'Date Night', icon: '❤️', keywords: ['date', 'romantic', 'relationship', 'partner'] },
  { title: 'Dinner Date', icon: '🍽️', keywords: ['dinner', 'romantic dinner'] },
  { title: 'Coffee / Tea', icon: '☕', keywords: ['coffee', 'tea'] },
  { title: 'Movie Night', icon: '🎬', keywords: ['movie', 'film'] },
  { title: 'Workout', icon: '🏋️', keywords: ['workout', 'exercise', 'gym', 'training', 'fitness'] },
  { title: 'Deep work', icon: '🧠', keywords: ['deep work', 'focus', 'coding', 'research', 'writing'] },
  { title: 'Study', icon: '📖', keywords: ['study', 'learn', 'course', 'exam', 'reading'] },
  { title: 'Journey', icon: '🚗', keywords: ['journey', 'travel', 'trip', 'flight', 'train'] },
  { title: 'Party', icon: '🎉', keywords: ['party', 'social', 'celebration', 'night out'] },
  { title: 'Meditation', icon: '🧘', keywords: ['meditation', 'mindful', 'breath', 'prayer'] },
];


const ALL_TASKS: TaskSuggestion[] = [
  ...TASKS,
  ...FULL_ACTIVITY_CATALOG.map((activity) => ({
    title: activity.title,
    icon: activity.icon,
    keywords: activity.aliases,
    defaultDurationMinutes: activity.defaultDurationMinutes,
  })),
].filter((task, index, list) => list.findIndex((item) => item.title.toLowerCase() === task.title.toLowerCase()) === index);

const HORIZONS: Array<{ value: PlanningHorizon; label: string }> = [
  { value: 'TODAY', label: 'Today' },
  { value: 'TOMORROW', label: 'Tomorrow' },
  { value: 'WEEKEND', label: 'This weekend' },
  { value: 'SEVEN_DAYS', label: 'Next 7 days' },
  { value: 'CUSTOM', label: 'Pick dates' },
];

export const DURATIONS = [
  { value: 15, label: '15 min', helper: 'Quick reset' },
  { value: 30, label: '30 min', helper: 'Short block' },
  { value: 60, label: '60 min', helper: 'You can adjust later' },
  { value: 90, label: '90 min', helper: 'Deep session' },
  { value: 120, label: '2h', helper: 'Long block' },
];

// DR4-F2C -- a rescheduled plan's own durationMinutes (always what Move
// actually persists, never whatever this selector shows) is frequently NOT
// one of the 5 presets above (e.g. 45, 75 minutes). A native <select>
// whose value matches none of its <option>s falls back to displaying its
// FIRST option -- so the locked selector was silently showing "15 min" for
// a 45-minute plan, even though the correct value was already selected
// internally and Move was already persisting it correctly. This appends a
// single non-duplicate, non-rounded option representing the actual
// duration only when it isn't already one of the presets -- DURATIONS
// itself, and every other caller of it, is untouched.
export function durationSelectOptions(minutes: number): Array<{ value: number; label: string }> {
  return DURATIONS.some((option) => option.value === minutes) ? DURATIONS : [...DURATIONS, { value: minutes, label: durationLabel(minutes) }];
}

const TIME_PREFERENCES: Array<{ value: TimePreference; label: string; icon: string }> = [
  { value: 'ANYTIME', label: 'Anytime', icon: '∞' },
  { value: 'MORNING', label: 'Morning', icon: '☀️' },
  { value: 'AFTERNOON', label: 'Afternoon', icon: '☀' },
  { value: 'EVENING', label: 'Evening', icon: '🌅' },
  // Existing product semantics: Night runs 21:00-05:00 (wraps past midnight),
  // not 21:00-24:00 -- deliberately not stating an exact range here so the
  // wording can't imply the shorter window (see timingSearch.ts's
  // mapTimingTimePreference doc comment for where this is preserved).
  { value: 'NIGHT', label: 'Night', icon: '🌙' },
];

// DR4-F2B -- while rescheduling, the mode switcher offers exactly these two
// reschedule-framed choices instead of the normal three: FIND and CHECK are
// both reschedule-aware (prefilled, duration-locked, Move-backed); COMPARE
// stays out of scope for this ticket (AURA_DR4_F2_TIMING_CHOICE_UX_AUDIT.md
// section 9 / the DR4-F2B brief section 3) and is simply never offered as
// an option here, rather than left reachable-but-stale as it briefly was
// before DR4-F2A's own fix. Same underlying TimingSearchMode values.
export const RESCHEDULE_MODES: Array<{ value: 'FIND' | 'CHECK'; label: string; helper: string }> = [
  { value: 'FIND', label: 'Find a Better Time', helper: 'Choose from Aura’s recommended timings.' },
  { value: 'CHECK', label: 'Choose My Own Time', helper: 'Pick your own date and time and see Aura’s assessment.' },
];

/** TimingCandidateLabel -> friendly copy (section 11). Do not invent a second
 * fit classification -- this is purely a display mapping of the engine's own
 * label values. */
export const RESULT_LABEL_TONE: Record<TimingCandidateLabel, StatusTone> = {
  EXCELLENT: 'positive',
  VERY_GOOD: 'positive',
  GOOD: 'info',
  USABLE: 'caution',
  CAUTION: 'danger',
};

const REASON_FACTOR_LABEL: Record<MuhurtaReason['factor'], string> = {
  NAKSHATRA: 'Nakshatra',
  TITHI: 'Tithi',
  YOGA: 'Yoga',
  KARANA: 'Karana',
  SOLAR_WINDOW: 'Solar window',
  PERSONAL: 'Personal Tara',
  ACTIVITY: 'Activity rule',
};

export function toTimingPreference(preference: TimePreference): TimingTimePreference {
  // WORK_HOURS is part of the legacy TimePreference union but was never
  // offered by this component's own TIME_PREFERENCES picker (unreachable via
  // the UI) -- mapped to ANY defensively rather than narrowing the shared type.
  if (preference === 'MORNING' || preference === 'AFTERNOON' || preference === 'EVENING' || preference === 'NIGHT') return preference;
  return 'ANY';
}

/** Section 8: known activity selection must send activityId, not a title
 * string converted back to free text. A title that exactly matches a
 * catalog entry (whether picked from a chip or typed verbatim) is treated
 * as that known activity; anything else falls through to taskTitle, which
 * the API resolves via the same classifyTask() fallback as ever. */
export function resolveActivitySelection(rawTitle: string): { activityId?: string; taskTitle?: string } {
  const trimmed = rawTitle.trim();
  const known = FULL_ACTIVITY_CATALOG.find((activity) => activity.title.toLowerCase() === trimmed.toLowerCase());
  return known ? { activityId: known.id } : { taskTitle: trimmed };
}

/**
 * HPG1 -- resolves the Home -> Plan handoff's own `initialActivity` /
 * `initialActivityId` pair into what the prefill effect should apply.
 *
 * `activityId` is trusted directly (an exact `.id` lookup against
 * FULL_ACTIVITY_CATALOG, the same static, non-user-scoped catalog
 * `resolveActivitySelection` itself reads) -- it is NEVER derived by
 * matching `rawTitle`'s text, so two catalog entries that happen to share
 * a title can never cross-resolve as long as the caller passed the
 * correct id. A missing, empty, malformed, stale, or otherwise
 * unrecognized id (anything `FULL_ACTIVITY_CATALOG.find` doesn't match)
 * is silently ignored -- this falls through to the exact title-only
 * resolution that already existed before `activityId` was introduced,
 * never a thrown error or a blocked handoff.
 *
 * When the id resolves, the returned `taskTitle` is the catalog entry's
 * OWN title (not whatever string the caller happened to send) so every
 * later resolveActivitySelection(taskTitle) call keeps agreeing with it.
 */
export function resolvePrefillActivity(rawTitle: string, activityId?: string | null): { taskTitle: string; isCustomTask: boolean; activityId?: string } {
  const trimmedTitle = rawTitle.trim();
  const matched = activityId ? FULL_ACTIVITY_CATALOG.find((activity) => activity.id === activityId) : undefined;
  const taskTitle = matched?.title ?? trimmedTitle;
  const isCustomTask = matched === undefined && !TASKS.some((task) => task.title.toLowerCase() === taskTitle.toLowerCase());
  return { taskTitle, isCustomTask, activityId: matched?.id };
}

type SpeechRecognitionConstructor = new () => {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

// DR4-E2 -- SKIPPING added for the Missed Activities card's Skip action
// (reuses the existing skipPlannedActivity workflow, same busy-state
// convention as LOGGING/CANCELLING -- no new mutation, no new status).
type PlanActionState = 'LOGGING' | 'CANCELLING' | 'SKIPPING';

type PlanUndoEntry = { planId: string; title: string; outcome: PlanUndoOutcome; successorId?: string; links?: unknown; said: string; issue?: PlanUndoIssue };

/** Rows shown before "View all" / "Show more". */
const FIRST_UPCOMING = 6;
const FIRST_COMPLETED = 5;

function recommendedPreference(taskTitle: string): TimePreference {
  const title = taskTitle.toLowerCase();
  if (/(date|party|social|romantic|meal|dinner)/.test(title)) return 'EVENING';
  if (/(sleep|wind down|night)/.test(title)) return 'NIGHT';
  if (/(workout|exercise|journey|travel|deep work|study|learn|meditat|meeting)/.test(title)) return 'MORNING';
  return 'ANYTIME';
}

function getHorizonHelper(horizon: PlanningHorizon, timezone?: string): string {
  const today = getTodayForTimezone(timezone);
  if (horizon === 'TODAY') return 'Best moments today';
  if (horizon === 'TOMORROW') return `Tomorrow, ${formatShortDate(addDays(today, 1))}`;
  if (horizon === 'WEEKEND') {
    const day = today.getDay();
    const saturdayOffset = (6 - day + 7) % 7 || 7;
    const sundayOffset = saturdayOffset + 1;
    return `${formatShortDate(addDays(today, saturdayOffset))} to ${formatShortDate(addDays(today, sundayOffset))}`;
  }
  if (horizon === 'SEVEN_DAYS') return `Today to ${formatShortDate(addDays(today, 6))}`;
  return 'Choose a date range';
}

/**
 * Saves a TimingCandidate-shaped result straight to POST /api/plans, using
 * planPayloadFromCandidate() (planFormatting.ts) for the exact same field
 * mapping PlanWithAuraView's own handleSavePlan() uses -- for callers
 * (Muhurtham Finder's "Use this time ->") that need the same save pipeline
 * but aren't PlanWithAuraView itself, so don't have its local savedPlans
 * list state to update. Intentionally does none of that list bookkeeping;
 * callers that want the saved plan reflected immediately in their own UI
 * should refetch (e.g. via the onPlanLogged callback already threaded
 * through page.tsx). See SaveUpcomingPlanOptions (planFormatting.ts) for
 * what each option does.
 */



export async function saveUpcomingPlanFromCandidate(candidate: TimingCandidate, durationMinutes: number, options: SaveUpcomingPlanOptions = {}): Promise<UpcomingPlan> {
  // AURA-ANDROID-REL-04 IR-01 (R2) -- bound before any await: the account
  // the user acted under (or, if the caller didn't capture one, now).
  // 39309 (AUTH + Android convergence): inside a session-keyed tree the caller passes its OPERATION's fetch (bound to
  // the generation it originated in -- a new account or re-login is a new generation, so it is never re-acquired);
  // otherwise the request is bound to the account captured when the user acted (Android binding, then the same
  // transport through boundFetch). Either way the server checks the stated account.
  const binding = options.fetchImpl ? options.binding : (options.binding ?? captureAccountBinding());
  const { sharedWithName, guestConversionToken, eventLocation, activityId, overlapPolicy } = options;
  // AURA-PLAN-WRITE-01 (F3) -- every save carries a request identity. Callers pass their ACTION's identity
  // (PlanSaveIdentities) so a retry of the same action is recognised as a replay; a call without one (and
  // without a guest token) still gets a fresh identity for this attempt.
  const clientRequestId = options.clientRequestId ?? (guestConversionToken ? undefined : newPlanRequestId('plan-save'));
  const send = ((input: string, init: RequestInit) => (options.fetchImpl ? options.fetchImpl(input, init) : boundFetch(binding!, input, init))) as unknown as typeof fetch;
  const plan = planPayloadFromCandidate(candidate, durationMinutes, sharedWithName, eventLocation);
  const outcome = await sendPlanSave(send, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: plan.title,
      activityType: plan.title,
      icon: plan.icon,
      plannedStartAt: plan.plannedStartAt,
      plannedEndAt: plan.plannedEndAt,
      durationMinutes: minutesFromDuration(plan.duration),
      windowType: windowTypeFromLabel(plan.window),
      windowLabel: plan.window,
      matchLabel: plan.match,
      score: plan.score,
      recommendation: plan.details,
      calendarUrl: plan.googleCalendarUrl,
      // Planned Activity Canonical Identity Propagation V1 -- the caller's
      // own already-known canonical id (or null when none is known). No
      // resolution happens here; the server (POST /api/plans) validates.
      activityId: activityId ?? null,
      ...(guestConversionToken ? { guestConversionToken } : {}),
      ...(clientRequestId ? { clientRequestId } : {}),
      ...(eventLocation ? { eventLocation } : {}),
      ...(overlapPolicy ? { overlapPolicy } : {}),
    }),
  });
  if (outcome.kind === 'success') return mapPlanRow(outcome.value as PlanApiRow);
  if (outcome.kind === 'rejected') {
    // AURA-HPG5-V2-I2 (R1-05) -- a refused REJECT_ACTIVE_OVERLAP save is a typed, overridable conflict.
    // AURA-PLAN-WRITE-01 -- only when the route ATTESTED that nothing was written.
    if (outcome.status === 409 && isPlanOverlapResponse(outcome.body)) throw new PlanOverlapSaveError(parsePlanOverlapConflict(outcome.body), plan, binding);
    throw new PlanWriteOutcomeError('rejected', outcome.error ?? 'Unable to save plan.', outcome.code, outcome.status, outcome.body);
  }
  // Never sent / unconfirmed / stale / done-but-not-shown: never "not saved", never retried here.
  throw new PlanWriteOutcomeError(outcome.kind, planWriteMessage(outcome.kind, 'saved', '') ?? 'Unable to save plan.');
}

/** AURA-HPG5-V2-I2 (R1-05) -- thrown by saveUpcomingPlanFromCandidate for a
 * 409 PLAN_OVERLAP. Carries the conflicting plan (when the server named it)
 * and the exact refused plan payload, so the caller can show both sides and
 * offer an explicit override of the SAME payload. */
export class PlanOverlapSaveError extends Error {
  constructor(public readonly conflict: PlanOverlapConflictView | null, public readonly proposed: UpcomingPlan, public readonly binding?: AccountBinding) {
    super('That time overlaps another plan.');
    this.name = 'PlanOverlapSaveError';
  }
}

/** HPG3-A3b -- carries an optional, untrusted-until-validated `code` string
 * alongside a human-readable message, so a catch block can distinguish "a
 * known scheduling-eligibility code" from "an ordinary save/move failure"
 * without re-reading the response body it was built from. Never thrown
 * for anything this file hasn't itself read off a real response. */
class PlanActionError extends Error {
  constructor(message: string, public readonly code?: string, public readonly shownAsIs = false) {
    super(message);
    this.name = 'PlanActionError';
  }
}

/** AURA-HPG5-V2-I1 -- POST /api/plans refused a Find a Time save with 409
 * PLAN_OVERLAP (overlapPolicy REJECT_ACTIVE_OVERLAP). Nothing was written. */
class PlanOverlapActionError extends PlanActionError {
  // AURA-HPG5-V2-I2 -- `sentGoalActivityId` is the goal link the REFUSED
  // request actually carried, so "Save anyway" can prove it re-sends the
  // identical payload (see handleSaveAnyway).
  constructor(message: string, public readonly conflict: PlanOverlapConflictView | null, public readonly sentGoalActivityId: string | null = null, public readonly binding?: AccountBinding) {
    super(message, 'PLAN_OVERLAP');
    this.name = 'PlanOverlapActionError';
  }
}

type PlanSaveOptions = {
  /** Omitted -> field not sent (server default ALLOW, unchanged contract). */
  overlapPolicy?: 'ALLOW' | 'REJECT_ACTIVE_OVERLAP';
  /** AURA-ANDROID-REL-04 (R3) -- the account of the ORIGINAL action; "Save
   * anyway" re-sends with it instead of capturing a new one. */
  binding?: AccountBinding;
};

type PendingPlanOverlap = {
  key: string;
  /** Which of Find, Check or Compare the refused option was shown in. */
  mode: TimingSearchMode;
  /** The exact refused payload (title + instants); re-sent verbatim. */
  plan: UpcomingPlan;
  activityId?: string | null;
  /** AURA-HPG5-V2-I2 -- the goal link the refused request carried. */
  goalActivityId: string | null;
  conflict: PlanOverlapConflictView | null;
  /** AURA-ANDROID-REL-04 (R3) -- the account the refused save was bound to. */
  binding?: AccountBinding;
};

export function PlanWithAuraView({ onTimingSearch, onViewDay, onPlanLogged, timezone, initialActivity, initialActivityKey, initialActivityId, initialHorizon, onOpenPeople, initialPersonId, initialCustomStartDate, initialCustomEndDate, focusMomentsKey, onMomentSeen, focusMomentToken, focusPlansKey, focusPlanId, focusPlansFilter }: PlanWithAuraViewProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  // AURA-UX-02 Plan -- two views of one tab. Both stay mounted (only one is displayed), so a search, its
  // results and an open plan survive switching between them.
  const [planView, setPlanView] = useSessionState<'FIND' | 'PLANS'>('FIND');
  const [planMode, setPlanMode] = useSessionState<TimingSearchMode>('FIND');
  const [taskTitle, setTaskTitle] = useSessionState('');
  const [, setIsCustomTask] = useSessionState(false);
  // HPG1 -- the caller-confirmed activityId for the CURRENT taskTitle, if
  // any. Set only from a validated initialActivityId (prefill effect
  // below) or left unset; cleared the instant taskTitle changes through
  // any OTHER path (typing, voice, a chip, or starting a reschedule) so a
  // stale id can never outlive the title it was resolved for, and two
  // catalog entries that happen to share a title can never cross-resolve.
  const [prefillActivityId, setPrefillActivityId] = useSessionState<string | undefined>(undefined);
  // HPG2 -- explicit Goal-activity linkage for the plan ABOUT TO BE
  // CREATED. A SEPARATE identity space from prefillActivityId above
  // (catalog activity vs. a real, per-user GoalActivity database row --
  // never interchangeable, never inferred from title). Set ONLY by an
  // explicit selection in the "Link to a Goal" picker below; cleared the
  // instant taskTitle changes through any OTHER path, exactly mirroring
  // prefillActivityId's own discipline, so a stale Goal link can never
  // outlive the title/selection it was made for.
  const [showGoalLinker, setShowGoalLinker] = useSessionState(false);
  const [goalOptions, setGoalOptions] = useSessionState<{ id: string; title: string }[] | null>(null);
  const [loadingGoals, setLoadingGoals] = useSessionState(false);
  const [selectedGoalId, setSelectedGoalId] = useSessionState('');
  const [goalActivityOptions, setGoalActivityOptions] = useSessionState<{ id: string; title: string; activityId: string | null }[] | null>(null);
  const [loadingGoalActivities, setLoadingGoalActivities] = useSessionState(false);
  const [selectedGoalActivityId, setSelectedGoalActivityId] = useSessionState<string | undefined>(undefined);
  const [selectedGoalActivityTitle, setSelectedGoalActivityTitle] = useSessionState<string | undefined>(undefined);
  const [horizon, setHorizon] = useSessionState<PlanningHorizon>('TODAY');
  const [durationMinutes, setDurationMinutes] = useSessionState(30);
  const [timePreference, setTimePreference] = useSessionState<TimePreference>(DEFAULT_FIND_TIME_PREFERENCE);
  const [customStartDate, setCustomStartDate] = useSessionState('');
  const [customEndDate, setCustomEndDate] = useSessionState('');
  const [findResult, setFindResult] = useSessionState<TimingSearchResponseWithDailyRhythm | null>(null);
  const [error, setError] = useSessionState('');
  // HPG3-A3b -- a SEPARATE state from `error` above, deliberately: a known
  // scheduling-eligibility code (from POST /api/plans or the reschedule-
  // via-Move route, both below) gets this dedicated, richer banner
  // (headline + non-technical detail + a severity-gated recovery action);
  // every OTHER failure in this view (search, voice input, an unrecognized
  // save/move failure) keeps using the plain `error` string exactly as
  // before. The two are mutually exclusive by construction -- whichever
  // catch block runs sets exactly one of them and clears the other, so
  // the view never renders two overlapping failure banners for one event.
  const [schedulingConflict, setSchedulingConflict] = useSessionState<SchedulingEligibilityPresentation | null>(null);
  // AURA-HPG5-V2-I1 -- a Find a Time save the server refused because it now
  // overlaps another plan. Shown as an inline choice; never auto-retried.
  const [planOverlap, setPlanOverlap] = useSessionState<PendingPlanOverlap | null>(null);
  const planOverlapHeadingRef = useRef<HTMLDivElement | null>(null);
  // AURA-HPG5-V2-I2 -- see saveOpportunity: same-batch double-submit guard.
  const savingOpportunityRef = useRef(false);
  const findResultsHeadingRef = useRef<HTMLDivElement | null>(null);
  const [isLoading, setIsLoading] = useSessionState(false);
  // AURA-READY-02-F4 -- a FAILED Find a Time search (connection, server,
  // timeout, unreadable response), kept apart from the genuine "no suitable
  // time" result and from the shared `error` line other actions use.
  const [findError, setFindError] = useSessionState<FindTimeErrorKind | null>(null);
  // Synchronous guard: isLoading only updates on the next render, so two taps
  // in the same tick could otherwise both start a search.
  const findInFlightRef = useRef(false);
  const [isListening, setIsListening] = useSessionState(false);

  // Product Structure V2 -- "Who's this with?" (brief section 10/11).
  // Lazily fetched the first time an activity whose socialMode permits a
  // person is selected, never on mount (most FIND searches are solo).
  const [savedPeople, setSavedPeople] = useSessionState<SavedPersonRow[] | null>(null);
  const [loadingPeople, setLoadingPeople] = useSessionState(false);
  const [selectedPersonId, setSelectedPersonId] = useSessionState<string>('');
  // AURA-MP-3 -- My People is effective (public flag AND the server's
  // x-aura-my-people: enabled on GET /api/people). Then a selected person
  // uses the MAIN Find a Time route (Panchang ranking + the user's own
  // availability and Daily Rhythm) and becomes the saved plan's link; the
  // person's availability is never assumed. Otherwise the pre-existing
  // shared route is used, unchanged.
  const [peopleEffective, setPeopleEffective] = useSessionState(false);
  const [quickAddOpen, setQuickAddOpen] = useSessionState(false);
  const [sharedFindResult, setSharedFindResult] = useSessionState<EverydaySharedCandidate[] | null>(null);
  const [momentSavingKey, setMomentSavingKey] = useSessionState<string | null>(null);
  const [momentSavedKeys, setMomentSavedKeys] = useSessionState<Set<string>>(() => new Set());
  // Share option under Plan (parity with Muhurtham Finder's "Share this
  // moment"): once a moment is saved, its shareUrl/id are kept here so a
  // second click can open the native share sheet / copy the link without
  // re-creating the moment.
  const [momentShareInfo, setMomentShareInfo] = useSessionState<Record<string, { id: string; shareUrl: string }>>({});
  const [sharingMomentKey, setSharingMomentKey] = useSessionState<string | null>(null);
  const [momentShareFeedback, setMomentShareFeedback] = useSessionState<{ key: string; text: string } | null>(null);
  const momentsSectionRef = useRef<HTMLDivElement | null>(null);

  // CHECK mode
  const [checkTaskTitle, setCheckTaskTitle] = useSessionState('');
  const [checkDate, setCheckDate] = useSessionState('');
  const [checkStartTime, setCheckStartTime] = useSessionState('');
  const [checkDurationMinutes, setCheckDurationMinutes] = useSessionState(60);
  const [checkResult, setCheckResult] = useSessionState<TimingSearchResponseWithDailyRhythm | null>(null);
  const [checkError, setCheckError] = useSessionState('');
  const [isChecking, setIsChecking] = useSessionState(false);

  // COMPARE mode
  const [compareTaskTitle, setCompareTaskTitle] = useSessionState('');
  const [compareDurationMinutes, setCompareDurationMinutes] = useSessionState(60);
  const [compareADate, setCompareADate] = useSessionState('');
  const [compareAStartTime, setCompareAStartTime] = useSessionState('');
  const [compareBDate, setCompareBDate] = useSessionState('');
  const [compareBStartTime, setCompareBStartTime] = useSessionState('');
  const [compareResult, setCompareResult] = useSessionState<TimingSearchResponseWithDailyRhythm | null>(null);
  const [compareError, setCompareError] = useSessionState('');
  const [isComparing, setIsComparing] = useSessionState(false);
  const [showAllPlans, setShowAllPlans] = useSessionState(false);
  // DR4-E2 -- the Missed Activities section's own independent expansion
  // control (2-item default, same pattern as showAllPlans' 3-item default
  // for Upcoming). Deliberately a second, separate flag rather than
  // overloading showAllPlans -- "View all upcoming" and "View all missed"
  // must work independently (collapsing one never affects the other).
  const [showAllMissed, setShowAllMissed] = useSessionState(false);
  const [completedShown, setCompletedShown] = useSessionState(FIRST_COMPLETED);
  // The last Done, Skip or Move made here, with its Undo (the same server Undo Home offers).
  const [planUndo, setPlanUndo] = useSessionState<PlanUndoEntry | null>(null);
  const [undoingPlanId, setUndoingPlanId] = useSessionState<string | null>(null);
  const undoingPlanRef = useRef<string | null>(null);
  const planUndoRef = useRef<PlanUndoEntry | null>(null);
  planUndoRef.current = planUndo;
  const [planUndoSaid, setPlanUndoSaid] = useSessionState<string | null>(null);
  const plansNoticeRef = useRef<HTMLDivElement | null>(null);
  // Insights V1 PR7 (finding F-4) -- when an Insights suggestion's
  // subject is more than one unconfirmed plan, the CTA pre-filters this
  // list to that criterion instead of pointing at an invented single
  // plan. null = no filter. DR4-E2: "awaiting confirmation" plans are
  // exactly the Missed collection, so this now drives the Missed section
  // (not Upcoming, which no longer has any missed items to filter to).
  const [plansFilter, setPlansFilter] = useSessionState<'AWAITING_CONFIRMATION' | null>(null);
  const [showMoreActivities, setShowMoreActivities] = useSessionState(false);
  const [savedPlans, setSavedPlans] = useSessionState<UpcomingPlan[]>([]);
  // AURA-PLAN-WRITE-01 (F5) -- the plans list's own load state: an empty list is shown as empty only once a
  // VALID list was loaded; a failed / malformed load keeps the last valid list and says so.
  const [plansLoad, setPlansLoad] = useSessionState<'loading' | 'loaded' | 'failed'>('loading');
  /** The latest plans load: an older (or abandoned, e.g. StrictMode-replayed) load never applies. */
  const plansLoadSeq = useRef(0);
  const movedPlansRef = useRef<Map<string, string>>(new Map());
  const saveIdentities = useRef(new PlanSaveIdentities('plan-tab'));
  const [expandedPlanId, setExpandedPlanId] = useSessionState<string | null>(null);
  const [reschedulingPlanId, setReschedulingPlanId] = useSessionState<string | null>(null);
  // DR4-F2B blocking-fix -- a single monotonic counter is the one source of
  // truth for "is this response still relevant". The original DR4-F2B
  // guard only compared reschedulingPlanId before/after a request, which
  // caught a changed RESCHEDULE TARGET but not a changed DATE, TIME,
  // DURATION, TITLE or MODE -- a user who edited any of those while a
  // Check-a-Time (or Find-a-Time) request was still in flight could have
  // the now-irrelevant response silently repopulate the result card (and,
  // if "Use this time" was then clicked, silently Move to the STALE
  // instant instead of whatever the form currently showed -- reproduced
  // live and confirmed via a 200 Move response during the DR4-F2B Final
  // Review). bumpRequestGeneration() is called from every input whose
  // change should invalidate an in-flight request (see each call site's
  // own comment) and once more, unconditionally, at the very start of
  // handleFindTime/handleCheckTime themselves, so even re-running the
  // IDENTICAL search invalidates whatever request came before it. A
  // response is applied ONLY if the generation it captured at request
  // time still strictly equals requestGenerationRef.current when it
  // resolves -- never by comparing input VALUES (which could
  // coincidentally return to what they were and falsely look "unchanged").
  const requestGenerationRef = useRef(0);
  const bumpRequestGeneration = () => { requestGenerationRef.current += 1; };
  const [confirmingRemovePlanId, setConfirmingRemovePlanId] = useSessionState<string | null>(null);
  const [savingOpportunityKey, setSavingOpportunityKey] = useSessionState<string | null>(null);
  const [planActionStates, setPlanActionStates] = useSessionState<Record<string, PlanActionState>>({});
  // HPG4-2 -- "Skip all missed", a parallel implementation to Home's own
  // (deliberately not unified -- this surface already has its own separate
  // per-item Skip mechanism, handleSkipPlan). The ref is a synchronous
  // same-tick double-click guard, same idiom as the executor's own
  // inFlight Set elsewhere in this codebase.
  const skipAllMissedRunningRef = useRef(false);
  const [skipAllMissedBusy, setSkipAllMissedBusy] = useSessionState(false);
  const [skipAllMissedNotice, setSkipAllMissedNotice] = useSessionState<{ succeeded: number; failed: number; unconfirmed?: number; notSent?: number } | null>(null);
  const [plannedOpportunityKeys, setPlannedOpportunityKeys] = useSessionState<Set<string>>(() => new Set());
  // Aura Reminders V1 dedup linkage (brief section 7): the real saved
  // PlannedActivity id for each candidate key that's already been "Plan
  // this"-saved in this session -- handleMakeMoment passes this along when
  // the same candidate is then also "Make this a Moment"-saved, so the two
  // rows can be linked (AuraMoment.plannedActivityId) instead of silently
  // duplicating the same real-world event.
  const [plannedActivityIdByKey, setPlannedActivityIdByKey] = useSessionState<Record<string, string>>({});
  const plansSectionRef = useRef<HTMLElement | null>(null);
  // DR4-E2 -- the Missed Activities section's own scroll target, separate
  // from plansSectionRef (Upcoming Plans), so an Insights "awaiting
  // confirmation" deep link lands on the right section.
  const missedSectionRef = useRef<HTMLElement | null>(null);
  // DR4-E2 -- an Insights suggestion naming exactly ONE awaiting-confirmation
  // plan targets it by focusPlanId alone (no focusPlansFilter -- see the
  // focusPlansKey effect's own doc comment: planFilter is only set "when
  // the subject is MORE than one unconfirmed plan"). Whether that one plan
  // is missed can only be known by looking it up in the loaded savedPlans,
  // which may not have arrived yet on a fresh mount (the GET /api/plans
  // fetch is async) -- these two refs let the resolution effect below wait
  // for data instead of guessing from a stale/empty missedPlans.
  const completedRef = useRef<HTMLDetailsElement | null>(null);
  const pendingFocusRef = useRef<{ planId: string | null; isAwaitingConfirmation: boolean } | null>(null);
  const plansLoadedRef = useRef(false);
  // AURA-UX-P0 -- Find a Time's time-of-day default. An explicit tile pick
  // (timePreferenceChosenRef) is never overridden by an activity change;
  // otherwise the activity's suggestion (or ANYTIME) is applied, adjusted
  // for a today-only search whose window has already passed
  // (lib/findATimeDefaults.ts). A fresh handoff or reschedule starts over.
  const timePreferenceChosenRef = useRef(false);
  const suggestedTimePreferenceRef = useRef<TimePreference>(DEFAULT_FIND_TIME_PREFERENCE);
  const [lastFindTimeOfDay, setLastFindTimeOfDay] = useSessionState<TodayOnlySearchDescription>({ noTimeLeftToday: false, preferenceWindowPassedToday: false });
  // The resolved catalog activity's own time of day: the engine applies it to
  // any request that says ANY, so the automatic tile shows it (same
  // resolution as resolveCurrentActivitySelection below).
  const activityTimeOfDay = useMemo(
    () => activityDefaultTimePreference(getActivityDefinition((prefillActivityId ? { activityId: prefillActivityId } : resolveActivitySelection(taskTitle)).activityId ?? '')),
    [taskTitle, prefillActivityId]
  );
  const clockTimezone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const resolveTimePreference = (suggestion: TimePreference, overrides?: { horizon?: PlanningHorizon; durationMinutes?: number }): TimePreference => {
    const clock = findATimeClock(new Date(), clockTimezone);
    return resolveAutomaticTimePreference({
      suggestion,
      activityDefault: activityTimeOfDay,
      todayOnly: searchIsTodayOnly(overrides?.horizon ?? horizon, clock.today, customStartDate, customEndDate),
      minuteOfDay: clock.minuteOfDay,
      durationMinutes: overrides?.durationMinutes ?? durationMinutes,
    });
  };
  const suggestTimePreference = (title: string, options?: { resetExplicitChoice?: boolean; horizon?: PlanningHorizon; durationMinutes?: number }) => {
    if (options?.resetExplicitChoice) timePreferenceChosenRef.current = false;
    // The catalog's own window is authoritative; the title heuristic is only
    // for activities without one (never inferred over a catalog window).
    suggestedTimePreferenceRef.current = activityDefaultTimePreference(getActivityDefinition(resolveActivitySelection(title).activityId ?? '')) ?? recommendedPreference(title);
    if (!timePreferenceChosenRef.current) setTimePreference(resolveTimePreference(suggestedTimePreferenceRef.current, options));
  };
  // Re-apply the automatic preference when the searched dates, duration or
  // resolved activity change (e.g. Today at 10 PM -> Tomorrow restores a
  // Morning suggestion; picking a catalog activity shows its own window).
  useEffect(() => {
    if (!timePreferenceChosenRef.current) setTimePreference(resolveTimePreference(suggestedTimePreferenceRef.current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [horizon, customStartDate, customEndDate, durationMinutes, clockTimezone, activityTimeOfDay]);

  useEffect(() => {
    // initialHorizon (e.g. Tomorrow Preview's TOMORROW handoff) must apply
    // even when no specific activity was preselected -- the generic "Plan
    // tomorrow" link carries a horizon but no activity.
    if (initialHorizon) {
      setHorizon(initialHorizon);
      setPlanView('FIND');
    }
    // AURA-PANCHANG-EXPLORE-01 PX-1 -- a date-only CUSTOM hand-off (Panchang
    // Selected Day -> Find a Time) carries its dates without a person; the
    // MP-3 person effect below still applies them for person hand-offs.
    if (initialHorizon === 'CUSTOM' && initialCustomStartDate && initialCustomEndDate) {
      setCustomStartDate(initialCustomStartDate);
      setCustomEndDate(initialCustomEndDate);
    }

    const nextActivity = initialActivity?.trim();
    if (!nextActivity) return;

    // HPG1 -- see resolvePrefillActivity's own doc comment: activityId is
    // trusted directly when it resolves, never inferred from title text.
    const resolved = resolvePrefillActivity(nextActivity, initialActivityId);
    setPlanView('FIND');
    setPlanMode('FIND');
    setTaskTitle(resolved.taskTitle);
    setIsCustomTask(resolved.isCustomTask);
    setPrefillActivityId(resolved.activityId);
    // HPG2 -- a Home/Ask Aura handoff never carries a Goal selection of
    // its own (that identity space is scoped to this file's explicit
    // picker only); clears defensively so a prior selection can never
    // survive onto a newly-handed-off activity.
    clearGoalActivitySelection();
    suggestTimePreference(resolved.taskTitle, { resetExplicitChoice: true });
    setFindResult(null);
    setError('');
    setSchedulingConflict(null);
    setShowAllPlans(false);
    setPlansFilter(null);
    setShowMoreActivities(false);
    setExpandedPlanId(null);
    setReschedulingPlanId(null);
    bumpRequestGeneration();
    setSavingOpportunityKey(null);
    setPlanActionStates({});
    setPlannedOpportunityKeys(new Set());
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
    // PX-1: the custom dates always arrive together with a new initialActivityKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialActivity, initialActivityKey, initialActivityId, initialHorizon]);

  // AURA-MP-3 -- the My People part of a hand-off (same key as the activity
  // prefill above). Only fields the hand-off carries are applied.
  useEffect(() => {
    if (!initialPersonId) return;
    setSelectedPersonId(initialPersonId);
    if (initialCustomStartDate && initialCustomEndDate) {
      setHorizon('CUSTOM');
      setCustomStartDate(initialCustomStartDate);
      setCustomEndDate(initialCustomEndDate);
    }
    setSharedFindResult(null);
    setQuickAddOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialActivityKey, initialPersonId]);

  /**
   * AURA-PLAN-WRITE-01 (F5) -- one validated read of GET /api/plans through THIS view's originating operation.
   * Applied only while it is the latest load (an abandoned or out-of-order one never applies) and only when
   * every row is a complete plan record; otherwise the last valid list stays and the list is marked failed.
   */
  const loadPlanList = async (): Promise<boolean> => {
    const seq = ++plansLoadSeq.current;
    const read = await readPlanList(apiFetch);
    if (seq !== plansLoadSeq.current) return false;
    if (read.kind === 'loaded') {
      // The list leaves moved plans out; the plan each move made names the one it replaced.
      movedPlansRef.current = new Map((read.rows as Array<{ title?: unknown; rescheduledFromPlanId?: unknown }>).flatMap((row) => (typeof row.rescheduledFromPlanId === 'string' ? [[row.rescheduledFromPlanId, String(row.title)] as [string, string]] : [])));
      setSavedPlans(read.rows.map((row) => mapPlanRow(row as PlanApiRow, timezone)));
      setPlansLoad('loaded');
    } else {
      setPlansLoad('failed');
    }
    // DR4-E2 -- see plansLoadedRef's own doc comment: the Insights
    // focus-jump effect needs to know plans have at least been
    // attempted once (success or failure) before it can correctly
    // decide Upcoming vs. Missed for a focusPlanId-only target.
    plansLoadedRef.current = true;
    return read.kind === 'loaded';
  };

  useEffect(() => {
    void loadPlanList();
    setExpandedPlanId(null);
    return () => {
      plansLoadSeq.current++; // the effect run ended: its load never applies (StrictMode replay, timezone change, unmount)
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timezone]);

  const filteredTasks = useMemo(() => {
    const query = taskTitle.trim().toLowerCase();
    if (!query) return showMoreActivities ? ALL_TASKS : TASKS.slice(0, 4);
    return ALL_TASKS
      .filter((task) => task.title.toLowerCase().includes(query) || task.keywords.some((keyword) => keyword.includes(query)))
      .slice(0, showMoreActivities ? 14 : 5);
  }, [taskTitle, showMoreActivities]);

  // HPG1 -- prefers a caller-confirmed identity (prefillActivityId, already
  // validated against the catalog in the prefill effect above) over a
  // fresh title match for the CURRENT taskTitle, exactly once per use site
  // -- never introduces a new title-matching inference of its own. Used
  // everywhere FIND mode resolves "what activity is this" so a caller-
  // supplied id and a pasted/typed title can never silently disagree, even
  // if two catalog entries happened to share a title.
  const resolveCurrentActivitySelection = (): { activityId?: string; taskTitle?: string } =>
    // Same mutually-exclusive {activityId} XOR {taskTitle} shape
    // resolveActivitySelection itself always returns -- never both at once.
    prefillActivityId ? { activityId: prefillActivityId } : resolveActivitySelection(taskTitle);

  // The exact same resolution handleFindTime's own selection will use
  // (resolveActivitySelection, not the looser alias matcher) -- the person
  // picker must only appear when the search is actually about to resolve
  // to this specific catalog activity.
  const resolvedActivityDefinition = useMemo(() => {
    const selection = prefillActivityId ? { activityId: prefillActivityId } : resolveActivitySelection(taskTitle);
    return selection.activityId ? getActivityDefinition(selection.activityId) : undefined;
  }, [taskTitle, prefillActivityId]);
  const showPersonPicker = planMode === 'FIND' && resolvedActivityDefinition?.socialMode !== undefined && resolvedActivityDefinition.socialMode !== 'SOLO';
  // AURA-MP-3 -- the person a saved plan is linked to: only a VISIBLE,
  // explicit selection, and only while My People is effective.
  const linkedPerson = peopleEffective && showPersonPicker && selectedPersonId ? savedPeople?.find((p) => p.id === selectedPersonId) ?? null : null;

  useEffect(() => {
    if (!showPersonPicker || savedPeople !== null || loadingPeople) return;
    setLoadingPeople(true);
    apiFetch('/api/people')
      .then((res) => {
        if (!res.ok) return Promise.reject(new Error('Unable to load people.'));
        setPeopleEffective(isMyPeopleClientEffective(isMyPeoplePresentationEnabled(), res.headers?.get(MY_PEOPLE_CAPABILITY_HEADER) ?? null));
        return res.json();
      })
      .then((data: SavedPersonRow[]) => setSavedPeople(data))
      .catch(() => setSavedPeople([]))
      .finally(() => setLoadingPeople(false));
  }, [showPersonPicker, savedPeople, loadingPeople]);

  // HPG2 -- lazy: only fetched once the user actually opens "Link to a
  // Goal" (never on every Plan mount, the common non-Goal case stays at
  // zero extra cost). Reuses the EXISTING GET /api/goals list endpoint
  // unmodified.
  useEffect(() => {
    if (!showGoalLinker || goalOptions !== null || loadingGoals) return;
    setLoadingGoals(true);
    apiFetch('/api/goals')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Unable to load goals.'))))
      .then((data: { id: string; title: string }[]) => setGoalOptions(Array.isArray(data) ? data.map((g) => ({ id: g.id, title: g.title })) : []))
      .catch(() => setGoalOptions([]))
      .finally(() => setLoadingGoals(false));
  }, [showGoalLinker, goalOptions, loadingGoals]);

  // HPG2 -- reuses the EXISTING GET /api/goals/:goalId detail endpoint
  // unmodified, including its own already-correct derivedState
  // computation (deriveGoalActivityState, lib/goals.ts) -- filtered here
  // to exactly the activities linkGoalActivityToPlannedActivity (db.ts)
  // would itself accept (SUGGESTED = currently unlinked, or linked only to
  // a CANCELLED/SKIPPED plan), so this picker never offers a selection the
  // server-side save would then reject. A stale/now-ineligible selection
  // is still safely rejected server-side regardless (never trusted from
  // this read alone) -- see POST /api/plans's own goalActivityId handling.
  useEffect(() => {
    if (!selectedGoalId) {
      setGoalActivityOptions(null);
      return;
    }
    let cancelled = false;
    setLoadingGoalActivities(true);
    setGoalActivityOptions(null);
    apiFetch(`/api/goals/${selectedGoalId}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('Unable to load this goal.'))))
      .then((data: { activities: { id: string; title: string; activityId: string | null; derivedState: string }[] }) => {
        if (cancelled) return;
        const eligible = (data.activities ?? []).filter((a) => a.derivedState === 'SUGGESTED').map((a) => ({ id: a.id, title: a.title, activityId: a.activityId }));
        setGoalActivityOptions(eligible);
      })
      .catch(() => {
        if (!cancelled) setGoalActivityOptions([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingGoalActivities(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedGoalId]);

  // HPG2 -- explicit selection only, never inferred from taskTitle's text.
  // Adopts the GoalActivity's OWN canonical title (same discipline as
  // resolvePrefillActivity, HPG1) and, when that GoalActivity also carries
  // its own catalog activityId, threads it into prefillActivityId too --
  // a GoalActivity CAN optionally have a catalog identity alongside its
  // Goal identity; the two are independent and this is the one place both
  // are known at once, so both are preserved together.
  const selectGoalActivity = (activity: { id: string; title: string; activityId: string | null }) => {
    setTaskTitle(activity.title);
    setIsCustomTask(false);
    setPrefillActivityId(activity.activityId ?? undefined);
    setSelectedGoalActivityId(activity.id);
    setSelectedGoalActivityTitle(activity.title);
    suggestTimePreference(activity.title);
    setFindResult(null);
    setError('');
    setSchedulingConflict(null);
    // AURA-HPG5-V2-I2 -- a pending conflict belongs to the previous link.
    setPlanOverlap(null);
    bumpRequestGeneration();
  };

  const clearGoalActivitySelection = () => {
    setSelectedGoalActivityId(undefined);
    setSelectedGoalActivityTitle(undefined);
    // AURA-HPG5-V2-I1 -- a pending overlap choice belongs to the link it was
    // refused with; once the link changes it is stale.
    setPlanOverlap(null);
  };

  useEffect(() => {
    if (!focusMomentsKey) return;
    setPlanView('PLANS');
    // Two frames: My plans must be showing before it can be scrolled (as in the plans jump below).
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        momentsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }, [focusMomentsKey]);

  // Insights V1 PR7 (finding F-4) -- an Insights suggestion CTA jump:
  // reveal "My Plans" (the exact same reveal handleMyPlansClick already
  // performs, never the new-activity composer), optionally expand one
  // specific plan, optionally pre-filter the list. A stale/deleted
  // focusPlanId simply matches no row below -- safe, no crash, the user
  // still lands on their real current plans. DR4-E2: this only CAPTURES
  // the request (plansFilter/expandedPlanId, plus what's needed to resolve
  // Upcoming vs. Missed) -- the actual section-targeting/scroll is a
  // separate effect below, after missedPlans exists, because a single-plan
  // suggestion (the common case: "subject is exactly one unconfirmed plan")
  // sets focusPlanId ALONE, no focusPlansFilter (see this same comment
  // historically -- planFilter is used only when "more than one" plan is
  // the subject), and whether THAT plan is missed can only be known by
  // looking it up in savedPlans, which has not necessarily loaded yet.
  useEffect(() => {
    if (!focusPlansKey) return;
    setPlanView('PLANS');
    setPlansFilter(focusPlansFilter ?? null);
    setExpandedPlanId(focusPlanId ?? null);
    pendingFocusRef.current = { planId: focusPlanId ?? null, isAwaitingConfirmation: focusPlansFilter === 'AWAITING_CONFIRMATION' };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusPlansKey]);

  const selectedHorizon = HORIZONS.find((item) => item.value === horizon) ?? HORIZONS[0];
  const horizonHelper = useMemo(() => getHorizonHelper(horizon, timezone), [horizon, timezone]);
  // DR4-E1 (Time-Aware Upcoming Plans) -- the DR4-E audit's Defect 1: status
  // alone (the old isActionableUpcomingPlan-only filter) never excluded a
  // plan whose scheduled window had already elapsed, so a plan from 11 days
  // ago sat here indefinitely. isUpcomingOrCurrentPlan adds the same
  // time-aware MISSED check Home's own agenda already uses (dailyAgenda.ts's
  // timeBasedStatus, via planFormatting.ts's derivedPlanLifecycle) -- not a
  // new classification. Explicitly sorted start-ASC on the client rather
  // than trusting the API's own ordering verbatim (that ordering is
  // Defect 2 and is deliberately left untouched server-side -- GET /api/plans
  // has other consumers, see DR4-E1's own PR notes -- so this view must not
  // depend on it beyond "contains the right rows").
  // HPG4-3 -- the same per-user, 30s-ticking clock Home already drives its
  // own MISSED/eligibility recomputation from (useCurrentMinuteOfDay), so
  // missedPlans below stays fresh when an activity becomes MISSED purely
  // from time advancing, not only when savedPlans itself changes. Reused,
  // not reimplemented -- no second clock mechanism, no polling tighter than
  // what Home already uses.
  const currentMinuteOfDay = useCurrentMinuteOfDay(timezone || 'UTC');
  const upcomingOrCurrentPlans = useMemo(
    () =>
      savedPlans
        .filter((plan) => isUpcomingOrCurrentPlan(plan))
        .sort((a, b) => new Date(a.plannedStartAt).getTime() - new Date(b.plannedStartAt).getTime()),
    [savedPlans, currentMinuteOfDay]
  );
  // DR4-E1 -- persisted UPCOMING whose scheduled end has elapsed. No longer
  // part of the default "Upcoming Plans" view or its 3-slot limit (that's
  // the fix), but still reachable via "View all" below, most-recently-missed
  // first, through the exact same card -- DR4-E2 owns giving this its own
  // section/actions/labeling; this PR is classification and ordering only.
  // HPG4-3 -- currentMinuteOfDay added to deps (isMissedPlan's underlying
  // MISSED check is time-dependent; this memo must recompute on the tick,
  // not only when savedPlans changes), so every consumer of missedPlans --
  // the "Skip all missed" visibility gate, the "View all missed" count, the
  // section-visibility check, and the focus-jump effect below -- all stay
  // consistent with the same single, already-existing MISSED definition.
  const missedPlans = useMemo(
    () =>
      savedPlans
        .filter((plan) => isMissedPlan(plan))
        .sort((a, b) => new Date(b.plannedEndAt).getTime() - new Date(a.plannedEndAt).getTime()),
    [savedPlans, currentMinuteOfDay]
  );
  // DR4-E2 -- resolves and performs the Insights focus-jump the effect
  // above captured, once it's actually possible to tell Upcoming from
  // Missed. A filter-based request (focusPlansFilter === 'AWAITING_CONFIRMATION')
  // resolves immediately -- it needs no data lookup. A single-plan request
  // (focusPlanId alone) waits for plansLoadedRef so a plan that's actually
  // missed is never misrouted to Upcoming just because savedPlans hadn't
  // loaded yet on a fresh mount (the bug this replaces: that fresh-mount
  // race previously left the page unscrolled, or scrolled to the wrong
  // section, for the single-missed-plan Insights suggestion -- confirmed
  // live). Runs again whenever missedPlans changes (i.e., whenever
  // savedPlans loads/reloads) but is a no-op once pendingFocusRef is
  // cleared, so it never re-scrolls on an unrelated later plan mutation.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (!pending.isAwaitingConfirmation && pending.planId && !plansLoadedRef.current) return;
    pendingFocusRef.current = null;
    const isAwaitingConfirmation = pending.isAwaitingConfirmation || (pending.planId ? missedPlans.some((p) => p.id === pending.planId) : false);
    setShowAllPlans(!isAwaitingConfirmation);
    setShowAllMissed(isAwaitingConfirmation);
    // Already done since: it is in Completed, so open that.
    const completedAt = savedPlans.filter(isCompletedPlan).findIndex((plan) => plan.id === pending.planId);
    if (completedAt >= 0) {
      setCompletedShown((count) => Math.max(count, completedAt + 1));
      if (completedRef.current) completedRef.current.open = true;
    }
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        (completedAt >= 0 ? completedRef : isAwaitingConfirmation ? missedSectionRef : plansSectionRef).current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }, [focusPlansKey, missedPlans]);
  const completedPlans = useMemo(() => savedPlans.filter(isCompletedPlan), [savedPlans]);
  // DR4-E2 -- Upcoming Plans is now ALWAYS upcomingOrCurrentPlans (missed
  // plans have their own section below and no longer pass through this
  // one at all, filtered or not) -- the 3-slot default limit applies only
  // to genuinely upcoming/current plans, unconditionally.
  // AURA-UX-02 Plan -- My plans is its own view now, so it opens on the next few days rather than three rows.
  const visibleUpcomingPlans = showAllPlans ? upcomingOrCurrentPlans : upcomingOrCurrentPlans.slice(0, FIRST_UPCOMING);
  const upcomingByDay = groupPlansByDay(visibleUpcomingPlans, timezone || 'UTC', new Date());
  // DR4-E2 (Missed Activity Presentation) -- its own independent 2-item
  // default / "View all missed activities" expansion, entirely separate
  // from Upcoming's own showAllPlans (section 6: "avoid adding a third
  // global expansion state" -- these are the two, each scoped to its own
  // collection, never a combined one). plansFilter === 'AWAITING_CONFIRMATION'
  // (Insights V1 PR7's own existing filter -- now that Missed has its own
  // section, "awaiting confirmation" IS the Missed collection) forces the
  // full list open, same as showAllMissed, so the Insights deep link still
  // shows everything it promised.
  const visibleMissedPlans = showAllMissed || plansFilter === 'AWAITING_CONFIRMATION' ? missedPlans : missedPlans.slice(0, 2);
  const visibleCompletedPlans = completedPlans.slice(0, completedShown);
  const canSubmit = Boolean(taskTitle.trim()) && (horizon !== 'CUSTOM' || Boolean(customStartDate && customEndDate && customEndDate >= customStartDate));

  // DR4-F1 -- rescheduling an EXISTING plan now goes through the same
  // POST /api/plans/{id}/move contract Home's own Move already uses
  // (lib/planMove.ts's movePlannedActivity/applyMoveWrites), instead of
  // the old create-a-new-plan + fire-and-forget-DELETE-the-old-one
  // sequence. Move is one atomic transaction, server-side: it inherits
  // title/activityType/icon/durationMinutes/activityId/schedulingMode
  // verbatim from the ORIGINAL row (never from this search's own
  // candidate), and -- in the SAME transaction -- repoints
  // GoalActivity/GoalActivityOccurrence/GoalActivityExecution/Capture to
  // the replacement and stamps rescheduledFromPlanId. None of that needs
  // any client-side logic; this function only needs to send the chosen
  // instant. See AURA_DR4_F_RESCHEDULING_AUDIT.md for the full audit this
  // fixes (goal association silently lost; activity title silently
  // renamed via the search's own catalog match).
  // AURA-PLAN-WRITE-01 -- read-only reconciliation after an UNCONFIRMED Plan write: one GET /api/plans through
  // THIS view's originating operation (apiFetch; it never re-acquires a newer session), applied through the
  // session-guarded setter. It replaces the list only with a complete, valid answer; any failure keeps the list
  // and the unconfirmed message exactly as they are, and never touches the search, results or selections.
  const reconcilePlans = (): Promise<boolean> => loadPlanList();


  const handleReschedulePlanViaMove = async (replacedPlanId: string, newStartAt: string): Promise<UpcomingPlan> => {
    const outcome = await sendPlanWrite(apiFetch, `/api/plans/${replacedPlanId}/move`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newStartAt }),
    }, acceptMovedPlan(replacedPlanId));
    if (outcome.kind === 'rejected') {
      // HPG3-A3b -- Move's own route returns `{error, code}`; 3 of its codes are the scheduling-eligibility
      // codes, carried as a PlanActionError. AURA-PLAN-WRITE-01 -- only for an ATTESTED rejection.
      // The same words Home uses for a time that has just passed (the server's own text names the field).
      throw new PlanActionError(outcome.code === 'INVALID_DESTINATION' ? moveFailureMessage('INVALID_DESTINATION') : outcome.error || 'Unable to reschedule this activity.', outcome.code ?? undefined);
    }
    if (outcome.kind !== 'success') throw new PlanWriteOutcomeError(outcome.kind, planWriteMessage(outcome.kind, 'rescheduled', '') ?? '');
    const saved = mapPlanRow(outcome.value.plan as PlanApiRow, timezone);
    setSavedPlans((plans) => [
      saved,
      ...plans.filter((item) => item.id !== saved.id && item.id !== replacedPlanId),
    ]);
    setExpandedPlanId(null);
    setReschedulingPlanId(null);
    bumpRequestGeneration();
    setShowAllPlans(true);
    setPlanView('PLANS');
    offerPlanUndo({ planId: replacedPlanId, title: saved.title, outcome: 'MOVED', successorId: saved.id }, `${saved.title} moved to ${planDayOf(saved, timezone || 'UTC', new Date())}, ${planStartTime(saved, timezone || 'UTC')}.`);
    onPlanLogged?.();
    triggerHaptic('success');
    sessionOp.track('PLAN_RESULT_SELECTED', { metadata: { mode: planMode } });
    return saved;
  };

  const handleSavePlan = async (plan: UpcomingPlan, activityId?: string | null, options?: PlanSaveOptions): Promise<UpcomingPlan> => {
    // AURA-ANDROID-REL-04 IR-01 (R2/R3) -- the account the user acted under:
    // the original action's binding when re-sent (Save anyway), else captured now.
    const binding = options?.binding ?? captureAccountBinding();
    const replacedPlanId = reschedulingPlanId;
    if (replacedPlanId) {
      try {
        return await handleReschedulePlanViaMove(replacedPlanId, plan.plannedStartAt);
      } catch (err) {
        // Deliberately does NOT clear reschedulingPlanId -- same as the
        // pre-existing catch below, a failed save leaves the user still
        // "in reschedule mode" so they can pick a different candidate and
        // retry, rather than having to tap Reschedule again. The Move
        // transaction itself guarantees the original is untouched on any
        // failure (lib/planMove.ts), so there is nothing to roll back here.
        //
        // HPG3-A3b -- a known scheduling-eligibility code (the 3 Move and
        // schedulingEligibilityError.ts genuinely share) gets the SAME
        // typed banner as a failed NEW-plan save below, for consistent
        // treatment of the same underlying conflict regardless of which
        // action triggered it. Every other Move failure (NOT_FOUND,
        // CONFLICT, HAS_LINKED_MOMENT, etc.) keeps showing Move's own
        // existing message text via the plain `error` state, unchanged.
        if (err instanceof PlanActionError && isKnownSchedulingEligibilityCode(err.code)) {
          setSchedulingConflict(presentSchedulingEligibilityError(err.code));
        } else if (err instanceof PlanWriteOutcomeError) {
          // AURA-PLAN-WRITE-01: never sent / unconfirmed / stale -- never a definite failure, never retried.
          if (err.message) setError(err.message);
          if (err.outcome === 'unconfirmed') void reconcilePlans();
        } else {
          setError(err instanceof PlanActionError ? err.message || 'Unable to reschedule this activity. Please check your connection and try again.' : writeOutcomeMessage('unconfirmed', 'rescheduled', ''));
        }
        triggerHaptic('warning');
        throw err instanceof Error ? err : new Error('Unable to reschedule plan.');
      }
    }
    // AURA-PLAN-WRITE-01 (F3/F4) -- the identity of THIS save action (this time, activity and title): every
    // retry of it -- after an unconfirmed or refused attempt, and "Save anyway" -- sends the SAME identity;
    // a confirmed save ends it, so planning the same time again later is a new plan, never a replay.
    const saveAction = `${plan.title}|${plan.plannedStartAt}|${plan.plannedEndAt}|${activityId ?? ''}`;
    try {
      const outcome = await sendPlanSave(apiFetch, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: plan.title,
          activityType: plan.title,
          icon: plan.icon,
          plannedStartAt: plan.plannedStartAt,
          plannedEndAt: plan.plannedEndAt,
          durationMinutes: minutesFromDuration(plan.duration),
          windowType: windowTypeFromLabel(plan.window),
          windowLabel: plan.window,
          matchLabel: plan.match,
          score: plan.score,
          recommendation: plan.details,
          calendarUrl: plan.googleCalendarUrl,
          // Planned Activity Canonical Identity Propagation V1 -- the
          // already-resolved catalog activity for this search's own
          // taskTitle (resolveActivitySelection, the same exact-match
          // resolution FIND/CHECK/COMPARE already use for AuraMoment
          // creation), or null for a free-text/no-match search. No
          // resolution happens here; the server validates.
          activityId: activityId ?? null,
          // HPG2 -- only ever set via this view's own explicit "Link to a
          // Goal" picker (selectGoalActivity), never inferred from
          // `plan.title`'s text. The server independently validates
          // ownership/eligibility and fails the WHOLE save closed if it no
          // longer holds (see POST /api/plans's own handling) -- this is
          // advisory intent, not a trusted fact.
          goalActivityId: selectedGoalActivityId ?? null,
          // AURA-MP-3 -- the explicitly selected person (My People effective
          // only). The server owner-validates it (404) and ignores it while
          // My People is disabled.
          ...(linkedPerson ? { savedPersonId: linkedPerson.id } : {}),
          // AURA-HPG5-V2-I1 -- "Use this time" in Find a Time, Check a Time and
          // Compare (AURA-UX-02 Plan follow-up) opts in to REJECT_ACTIVE_OVERLAP;
          // "Save anyway" sends ALLOW. Every other save omits the field.
          ...(options?.overlapPolicy ? { overlapPolicy: options.overlapPolicy } : {}),
          clientRequestId: saveIdentities.current.keyFor(saveAction),
        }),
      });
      if (outcome.kind === 'rejected') {
        // HPG3-A3b -- POST /api/plans returns `{error, code}` for every rejection. AURA-PLAN-WRITE-01 -- a
        // definite rejection ONLY when the route attested nothing was written.
        if (outcome.status === 409 && isPlanOverlapResponse(outcome.body)) {
          throw new PlanOverlapActionError(outcome.error || 'That time overlaps another plan.', parsePlanOverlapConflict(outcome.body), selectedGoalActivityId ?? null, binding);
        }
        const identityRefusal = planRequestRefusalMessage(outcome.code, outcome.body);
        throw new PlanActionError(identityRefusal ?? (outcome.error || 'Unable to save plan.'), outcome.code ?? undefined, identityRefusal !== null);
      }
      if (outcome.kind !== 'success') throw new PlanWriteOutcomeError(outcome.kind, planWriteMessage(outcome.kind, 'saved', '') ?? '');
      const row = outcome.value;
      saveIdentities.current.settle(saveAction, 'success');
      setError(''); // a confirmed save supersedes an earlier "couldn't confirm" for it
      setSchedulingConflict(null); // ...and an earlier refusal
      setPlanOverlap(null);
      const saved = mapPlanRow(row as PlanApiRow, timezone);
      setSavedPlans((plans) => [saved, ...plans.filter((item) => item.id !== saved.id)]);
      setExpandedPlanId(saved.id);
      setShowAllPlans(true);
      // HPG2 -- the Goal-linking intent was just consumed by this specific
      // save; clear it so a subsequent, unrelated search/save in the same
      // Plan session never silently reuses it.
      clearGoalActivitySelection();
      onPlanLogged?.();
      triggerHaptic('success');
      sessionOp.track('PLAN_RESULT_SELECTED', { metadata: { mode: planMode } });
      return saved;
    } catch (err) {
      // AURA-PLAN-WRITE-01 (F3/F4) -- an identity refusal ends this action's identity; anything else keeps it.
      saveIdentities.current.settleFromError(saveAction, err);
      // The plan was NOT actually persisted -- do not add it to savedPlans
      // (that previously faked a success the server never confirmed, so the
      // plan silently vanished on the next page load/GET /api/plans). Surface
      // a real error instead.
      //
      // HPG3-A3b -- a known scheduling-eligibility code gets the dedicated
      // `schedulingConflict` banner (headline + non-technical detail +, for
      // a genuine conflict, a real "View your plans" action); every other
      // failure (a network error, an unrecognized/codeless rejection) keeps
      // the exact same generic `error` text as before this ticket.
      if (err instanceof PlanOverlapActionError) {
        // AURA-HPG5-V2-I1 -- surfaced by saveOpportunity as the inline
        // "Choose another time / Save anyway" choice, not a generic error.
        triggerHaptic('warning');
        throw err;
      }
      if (err instanceof PlanActionError && isKnownSchedulingEligibilityCode(err.code)) {
        setSchedulingConflict(presentSchedulingEligibilityError(err.code));
      } else if (err instanceof PlanWriteOutcomeError) {
        // AURA-PLAN-WRITE-01: not sent / unconfirmed / stale (stale shows nothing). The search, its results and
        // any Goal / person selection are kept; nothing is retried. Unconfirmed: a read-only list reconciliation.
        if (err.message) setError(err.message);
        if (err.outcome === 'unconfirmed') void reconcilePlans();
      } else if (isNotDispatchedError(err)) {
        // I2-R9: never sent -> definitely not saved.
        setError(writeOutcomeMessage('not_dispatched', 'saved', ''));
      } else if (!(err instanceof PlanActionError)) {
        // I2-R9: sent with no definitive answer (network failure, or the session ended) -- the server may have
        // saved it, so never claim it was not persisted.
        setError(writeOutcomeMessage('unconfirmed', 'saved', ''));
      } else {
        // An ATTESTED refusal (nothing was saved): an identity refusal says what happened; others keep their copy.
        setError(err.shownAsIs ? err.message : 'Unable to save this plan. Please check your connection and try again.');
      }
      triggerHaptic('warning');
      throw new Error('Unable to save plan.');
    }
  };

  const handleReschedulePlan = (plan: UpcomingPlan) => {
    // DR4-F2A -- a reschedule always starts on FIND, regardless of which
    // mode tab happened to be active when "Reschedule" was tapped (Upcoming
    // Plans/Missed Activities render outside the FIND/CHECK/COMPARE blocks,
    // so this could previously be reached from any of the three). FIND is
    // the only mode whose title/duration prefill was reschedule-aware
    // before DR4-F2B; the reschedule-scoped mode switcher rendered below
    // now also offers CHECK ("Choose My Own Time"), prefilled the same way.
    setPlanMode('FIND');
    setPlanView('FIND');
    // Moving is for the plan's own times: a person picked for an earlier search would send this one to
    // the shared search, whose results cannot move a plan.
    setSelectedPersonId('');
    setSharedFindResult(null);
    setQuickAddOpen(false);
    setTaskTitle(plan.title);
    setIsCustomTask(true);
    // HPG1 -- Move always inherits the ORIGINAL plan's own activityId
    // server-side (see handleReschedulePlanViaMove's own comment below),
    // never whatever this search resolves, so no prefill id applies here.
    setPrefillActivityId(undefined);
    // HPG2 -- likewise, Move inherits the original plan's existing Goal
    // linkage server-side (applyMoveWrites, lib/planMove.ts) -- a
    // reschedule search never creates a NEW Goal link of its own.
    clearGoalActivitySelection();
    // DR4-F1 -- synced across all three composer modes (not just FIND's own
    // durationMinutes) because the "How long?" selector is locked to this
    // value for the duration of a reschedule (Move always inherits the
    // ORIGINAL plan's own durationMinutes, never whatever this search
    // picks -- see handleReschedulePlanViaMove). Switching to Check/Compare
    // mid-reschedule must show the same, correct, locked duration, not
    // whatever those modes' own fields were last left at.
    setDurationMinutes(minutesFromDuration(plan.duration));
    setCheckDurationMinutes(minutesFromDuration(plan.duration));
    setCompareDurationMinutes(minutesFromDuration(plan.duration));
    suggestTimePreference(plan.title, { resetExplicitChoice: true, horizon: 'SEVEN_DAYS' });
    setHorizon('SEVEN_DAYS');
    setCustomStartDate('');
    setCustomEndDate('');
    setFindResult(null);
    // DR4-F2B -- "Choose My Own Time" prefills the original plan's own
    // date/time (in the composer's own display timezone, the same
    // convention homeMove.ts's defaultMoveSelection already uses), so a
    // user who just wants to nudge the time slightly isn't starting from a
    // blank form. Only the DISPLAY is prefilled -- Move itself inherits
    // duration/title/metadata from the original row regardless of what's
    // shown here, exactly as it already does for FIND. checkResult/
    // checkError are cleared so a PREVIOUS reschedule's (or a plain
    // stand-alone check's) now-irrelevant result/error can never bleed
    // into this one.
    setCheckTaskTitle(plan.title);
    const planStart = new Date(plan.plannedStartAt);
    const tz = timezone || 'UTC';
    setCheckDate(getDatePartsInTimezone(tz, planStart).dateStr);
    const minuteOfDay = getMinuteOfDayInTimezone(tz, planStart);
    setCheckStartTime(`${String(Math.floor(minuteOfDay / 60)).padStart(2, '0')}:${String(minuteOfDay % 60).padStart(2, '0')}`);
    setCheckResult(null);
    setCheckError('');
    setShowAllPlans(false);
    setPlansFilter(null);
    setExpandedPlanId(null);
    setReschedulingPlanId(plan.status === 'UPCOMING' ? plan.id : null);
    // DR4-F2B blocking-fix -- starting (or re-starting, for a DIFFERENT
    // plan) a reschedule invalidates any FIND/CHECK request still in
    // flight for whatever was on screen before, so its response can never
    // land on the new target.
    bumpRequestGeneration();
    setSavingOpportunityKey(null);
    setPlannedOpportunityKeys(new Set());
    triggerHaptic('light');
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  /** AURA-PLAN-WRITE-01 -- a non-success single-plan write: message (none when stale) and, when unconfirmed, a read-only reconciliation. */
  const reportPlanWrite = (outcome: Exclude<PlanWriteResult<unknown>, { kind: 'success' }>, action: string, rejected: string) => {
    // An ATTESTED refusal keeps the established definite lead ('Unable to skip this activity.') plus the route's reason.
    const message = planWriteMessage(outcome.kind, action, outcome.kind === 'rejected' && outcome.error ? `${rejected} ${outcome.error}` : rejected);
    if (message) setError(message);
    if (outcome.kind !== 'stale' && outcome.kind !== 'confirmed_not_shown') triggerHaptic('warning');
    if (outcome.kind === 'unconfirmed') void reconcilePlans();
  };

  const offerPlanUndo = (entry: Omit<PlanUndoEntry, 'said'>, said = planChangeSaid(entry.outcome, entry.title)) => {
    setError(''); // an earlier refusal is answered now
    setSchedulingConflict(null);
    setPlanUndoSaid(null);
    setPlanUndo({ ...entry, said });
  };
  // The row that had focus has gone: continue at the notice that says what happened.
  useEffect(() => {
    if ((planUndo || planUndoSaid) && (!document.activeElement || document.activeElement === document.body)) plansNoticeRef.current?.focus();
  }, [planUndo, planUndoSaid]);
  // POST /api/plans/:id/undo, unchanged: the server reverses what that change wrote, or refuses and says why.
  // Never optimistic and never retried; the plan list is re-read afterwards, so it shows what the server has.
  const handleUndoPlan = async (allowOverlap = false) => {
    const entry = planUndo;
    if (!entry || undoingPlanRef.current) return;
    undoingPlanRef.current = entry.planId; // same-tick double taps send one
    setUndoingPlanId(entry.planId);
    const body = { outcome: entry.outcome, ...(entry.links ? { links: entry.links } : {}), ...(entry.successorId ? { successorId: entry.successorId } : {}), ...(allowOverlap ? { allowOverlap: true } : {}) };
    let outcome: PlanWriteResult<unknown>;
    try {
      outcome = await sendPlanWrite(apiFetch, `/api/plans/${entry.planId}/undo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, acceptRestoredPlan(entry.planId));
    } catch {
      outcome = { kind: 'unconfirmed' } as PlanWriteResult<unknown>;
    }
    undoingPlanRef.current = null;
    setUndoingPlanId(null);
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'success') {
      // Another plan may have been changed meanwhile: its own Undo stays.
      setPlanUndo((current) => (current && current.planId !== entry.planId ? current : null));
      setPlanUndoSaid(planRestoredSaid(entry.title));
      triggerHaptic('success');
    } else {
      const issue = outcome.kind === 'rejected'
        ? planUndoRefusal(entry.title, outcome.code ?? null, parseUndoOtherPlan((outcome.body as { other?: unknown } | null)?.other), timezone || 'UTC')
        : { text: planWriteMessage(outcome.kind, 'undone', '') ?? '' };
      if (planUndoRef.current?.planId === entry.planId) setPlanUndo({ ...entry, issue });
      // Another plan's Undo is showing by now: say this one beside it rather than not at all.
      else setPlanUndoSaid(issue.text);
      triggerHaptic('warning');
    }
    plansNoticeRef.current?.focus();
    void reconcilePlans();
    onPlanLogged?.();
  };
  // The plan being moved was finished, skipped or cancelled in My plans instead: there is nothing left to move.
  useEffect(() => {
    if (!reschedulingPlanId || plansLoad !== 'loaded' || savedPlans.some((plan) => plan.id === reschedulingPlanId && plan.status === 'UPCOMING')) return;
    setReschedulingPlanId(null);
    setFindResult(null);
    setCheckResult(null);
    bumpRequestGeneration();
    // Settled while the user was still choosing (in either view): usually a move whose answer was lost but which
    // did happen. Its title must not stay behind as a new search, which would plan the activity a second time.
    const movedTitle = movedPlansRef.current.get(reschedulingPlanId);
    setTaskTitle('');
    setCheckTaskTitle('');
    if (planView === 'FIND') setPlanView('PLANS');
    if (movedTitle !== undefined) {
      setError('');
      setPlanUndo(null);
      setPlanUndoSaid(planChangeSaid('MOVED', movedTitle));
    }
    // Otherwise it was done, skipped or cancelled: any message (the move's "couldn't confirm", or another
    // plan's) stays as it is, since only the move's own successor proves what happened to the move.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedPlans, plansLoad, reschedulingPlanId]);
  // The search button is disabled while it runs, which drops keyboard focus: continue at the answer.
  const checkAnswerRef = useRef<HTMLDivElement | null>(null);
  const compareAnswerRef = useRef<HTMLDivElement | null>(null);
  const focusAnswer = (ref: React.MutableRefObject<HTMLDivElement | null>) => {
    if (!document.activeElement || document.activeElement === document.body) ref.current?.focus();
  };
  useEffect(() => { if (findResult) focusAnswer(findResultsHeadingRef); }, [findResult]);
  useEffect(() => { if (checkResult) focusAnswer(checkAnswerRef); }, [checkResult]);
  useEffect(() => { if (compareResult) focusAnswer(compareAnswerRef); }, [compareResult]);
  const stopRescheduling = () => {
    setReschedulingPlanId(null);
    bumpRequestGeneration();
    setFindResult(null);
    setCheckResult(null);
    setPlanMode('FIND');
    handleMyPlansClick();
  };

  const handleLogPlan = async (plan: UpcomingPlan) => {
    if (planActionStates[plan.id] || plan.status === 'LOGGED' || plan.status === 'CANCELLED' || plan.status === 'SKIPPED' || plan.status === 'MOVED') return;
    setPlanActionStates((states) => ({ ...states, [plan.id]: 'LOGGING' }));
    try {
      // I2-R9 (39280): never sent / sent but unconfirmed / confirmed -- never collapsed into one failure.
      const outcome = await sendPlanWrite(apiFetch, `/api/plans/${plan.id}/log`, { method: 'POST' }, acceptLoggedPlan(plan.id));
      if (outcome.kind !== 'success') {
        reportPlanWrite(outcome, 'logged', 'Unable to log this activity.');
        return;
      }
      const updated = mapPlanRow(outcome.value as PlanApiRow, timezone);
      setError('');
      setSavedPlans((plans) => plans.map((item) => item.id === plan.id ? updated : item));
      setExpandedPlanId(null);
      offerPlanUndo({ planId: plan.id, title: plan.title, outcome: 'DONE' });
      onPlanLogged?.();
      triggerHaptic('success');
    } catch {
      // Bug: Logged Plan Returns To Upcoming Plans After Page Refresh --
      // this previously faked a local 'LOGGED' state on ANY failure
      // (non-2xx status or a network/exception), the same "trust the
      // client over the server" mistake handleSavePlan's own catch above
      // already learned not to make. POST /api/plans/[planId]/log never
      // actually persisted anything in that case, so status stayed
      // UPCOMING in the database -- the very next GET /api/plans (a page
      // reload, or even this same session's next fetch) always overwrote
      // the fake optimistic entry with the true, still-unlogged row. Real
      // completion state now comes exclusively from the server's own
      // response above; a failure surfaces as a real, visible error
      // instead of a false success.
      // AURA-PLAN-WRITE-01: sendPlanWrite never throws for a request outcome; reaching here is local, after the
      // request -- so the write itself is not confirmed either way.
      setError(writeOutcomeMessage('unconfirmed', 'logged', ''));
      triggerHaptic('warning');
    } finally {
      setPlanActionStates((states) => {
        const next = { ...states };
        delete next[plan.id];
        return next;
      });
    }
  };

  const handleCancelPlan = async (plan: UpcomingPlan) => {
    if (planActionStates[plan.id]) return;

    setPlanActionStates((states) => ({ ...states, [plan.id]: 'CANCELLING' }));
    try {
      // AURA-PLAN-WRITE-01 (F1) -- the intent is explicit: an upcoming plan is CANCELLED (soft, idempotent,
      // links kept); only a completed / cancelled plan is REMOVED, and only because the user chose Remove.
      const intent = plan.status === 'LOGGED' || plan.status === 'CANCELLED' ? 'remove' : 'cancel';
      const outcome = await sendPlanWrite(apiFetch, planRemovalUrl(plan.id, intent), { method: 'DELETE' }, acceptRemovedPlan(plan.id));
      // An attested 404 on Remove: the plan is already gone (nothing changed by this request) -- show it gone.
      const alreadyGone = outcome.kind === 'rejected' && outcome.status === 404;
      if (outcome.kind !== 'success' && !alreadyGone) {
        // AURA-PLAN-WRITE-01: an unconfirmed removal is never reported as failed (it may have happened) and is
        // reconciled read-only; an attested rejection says so.
        reportPlanWrite(outcome, 'removed', 'Unable to remove this plan.');
        return;
      }
      setError('');
      setSavedPlans((plans) => plans.filter((item) => item.id !== plan.id));
      setExpandedPlanId(null);
      setConfirmingRemovePlanId(null);
      setPlanUndo(null);
      setPlanUndoSaid(`${plan.title} ${intent === 'remove' ? 'removed' : 'cancelled'}.`);
      onPlanLogged?.();
      triggerHaptic('success');
    } catch (err) {
      console.error('Failed to remove plan:', err);
    } finally {
      setPlanActionStates((states) => {
        const next = { ...states };
        delete next[plan.id];
        return next;
      });
    }
  };

  // DR4-E2 -- Skip is the Missed Activities card's primary dismissal action
  // (never Cancel -- that stays reachable only through the existing
  // UpcomingPlan card's own flow, unchanged). Reuses the existing
  // POST /api/plans/[planId]/skip route verbatim (skipPlannedActivity,
  // already shipped for Home's own Missed Recovery) -- no new mutation, no
  // new status. The server's returned plan (status SKIPPED) naturally drops
  // out of missedPlans on the next render via isMissedPlan/derivedPlanLifecycle
  // (a SKIPPED persisted status is terminal, never MISSED) -- no separate
  // "remove from missed" bookkeeping needed.
  const handleSkipPlan = async (plan: UpcomingPlan) => {
    if (planActionStates[plan.id]) return;
    setPlanActionStates((states) => ({ ...states, [plan.id]: 'SKIPPING' }));
    try {
      let links: unknown;
      const outcome = await sendPlanWrite(apiFetch, `/api/plans/${plan.id}/skip`, { method: 'POST' }, (body, status) => {
        const skipped = acceptSkippedPlan(plan.id)(body, status);
        // What the plan was linked to: its Undo sends it back, so the server can tell if that changed.
        if (skipped) links = (body as { links?: unknown }).links;
        return skipped;
      });
      if (outcome.kind !== 'success') {
        reportPlanWrite(outcome, 'skipped', 'Unable to skip this activity.');
        return;
      }
      const updated = mapPlanRow(outcome.value as PlanApiRow, timezone);
      setSavedPlans((plans) => plans.map((item) => item.id === plan.id ? updated : item));
      setExpandedPlanId(null);
      if (links) offerPlanUndo({ planId: plan.id, title: plan.title, outcome: 'SKIPPED', links });
      onPlanLogged?.();
      triggerHaptic('success');
    } catch {
      setError(writeOutcomeMessage('unconfirmed', 'skipped', ''));
      triggerHaptic('warning');
    } finally {
      setPlanActionStates((states) => {
        const next = { ...states };
        delete next[plan.id];
        return next;
      });
    }
  };

  // HPG4-2 -- "Skip all missed", calling the exact same per-item skip route
  // handleSkipPlan already uses, once per eligible plan, sequentially (no
  // new endpoint, no second lifecycle path). Eligibility is recomputed
  // fresh here from the live savedPlans/isMissedPlan at the moment of the
  // click -- never from the missedPlans memo, which only recomputes when
  // savedPlans changes and could otherwise show a plan as eligible after
  // the clock alone has already moved it past the missed boundary.
  const handleSkipAllMissed = async () => {
    if (skipAllMissedRunningRef.current) return;
    const eligible = savedPlans.filter((plan) => isMissedPlan(plan));
    if (eligible.length < 2) return;
    skipAllMissedRunningRef.current = true;
    setSkipAllMissedBusy(true);
    setSkipAllMissedNotice(null);
    const outcomes = await collectSkipAllOutcomes(
      eligible,
      (plan) => Boolean(planActionStates[plan.id]),
      async (plan) => {
        setPlanActionStates((states) => ({ ...states, [plan.id]: 'SKIPPING' }));
        try {
          // I2-R9: each item's outcome stays classified; an unconfirmed skip is never a definite failure.
          const outcome = await sendPlanWrite(apiFetch, `/api/plans/${plan.id}/skip`, { method: 'POST' }, acceptSkippedPlan(plan.id));
          if (outcome.kind === 'not_dispatched') return 'NOT_SENT';
          // AURA-PLAN-WRITE-01: only an attested rejection is FAILED; stale counts as unconfirmed (never failed).
          if (outcome.kind === 'rejected') return 'FAILED';
          if (outcome.kind === 'unconfirmed' || outcome.kind === 'stale') return 'UNCONFIRMED';
          if (outcome.kind === 'success') {
            const updated = mapPlanRow(outcome.value as PlanApiRow, timezone);
            setSavedPlans((plans) => plans.map((item) => item.id === plan.id ? updated : item));
          }
          // confirmed_not_shown: confirmed by the server; only its presentation was withheld.
          return 'SKIPPED';
        } catch {
          return 'UNCONFIRMED';
        } finally {
          setPlanActionStates((states) => {
            const next = { ...states };
            delete next[plan.id];
            return next;
          });
        }
      },
      // I2-R9: the sequence ends as soon as its originating session is no longer current.
      () => sessionOp.isCurrent(),
    );
    skipAllMissedRunningRef.current = false;
    setSkipAllMissedBusy(false);
    const summary = summarizeSkipAllOutcome(outcomes);
    const { succeeded } = summary;
    setSkipAllMissedNotice(summary);
    if (succeeded > 0) onPlanLogged?.();
    if (summary.unconfirmed) void reconcilePlans();
  };

  const handleFindTime = async () => {
    if (!canSubmit || findInFlightRef.current) return;
    findInFlightRef.current = true;
    setIsLoading(true);
    setError('');
    setFindError(null);
    setSchedulingConflict(null);
    setPlanOverlap(null);
    // DR4-F2B blocking-fix -- bumped unconditionally so THIS request's own
    // generation is always strictly newer than whatever came before it
    // (including an identical re-run of the same search: "a newer
    // assessment request" invalidates an older one even with unchanged
    // inputs). Captured immediately after the bump; the response is
    // applied only if nothing -- not task title, horizon, custom dates,
    // duration, time preference, person selection, mode, or reschedule
    // target -- has bumped the generation again before it resolves.
    bumpRequestGeneration();
    const myRequestGeneration = requestGenerationRef.current;
    // AURA-UX-P0 -- an automatic preference is re-checked against the clock
    // at search time (a tab left open can cross out of the suggested
    // window); an explicit pick is sent exactly as chosen.
    const searchTimePreference = timePreferenceChosenRef.current ? timePreference : resolveTimePreference(suggestedTimePreferenceRef.current);
    if (searchTimePreference !== timePreference) setTimePreference(searchTimePreference);
    const searchClock = findATimeClock(new Date(), clockTimezone);
    setLastFindTimeOfDay(describeTodayOnlySearch({ preference: searchTimePreference, activityDefault: activityTimeOfDay, explicit: timePreferenceChosenRef.current, todayOnly: searchIsTodayOnly(horizon, searchClock.today, customStartDate, customEndDate), minuteOfDay: searchClock.minuteOfDay, durationMinutes }));
    try {
      const selection = resolveCurrentActivitySelection();
      // Product Structure V2 (brief section 12): a person is selected AND
      // resolves to a known catalog activity -> everyday SHARED timing,
      // never findSharedMuhurthams (see everydayTimingFit.ts's own doc
      // comment for why). Otherwise, existing GENERAL/personalized FIND is
      // completely unchanged.
      // AURA-MP-3 -- with My People effective the selected person is only the
      // plan's link: the MAIN route below ranks the user's own times.
      if (selectedPersonId && selection.activityId && !peopleEffective) {
        const res = await withFindTimeTimeout(apiFetch('/api/timing-search/shared', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            activityId: selection.activityId,
            durationMinutes,
            horizon,
            customStartDate: horizon === 'CUSTOM' ? customStartDate : undefined,
            customEndDate: horizon === 'CUSTOM' ? customEndDate : undefined,
            timePreference: toTimingPreference(searchTimePreference),
            limit: 3,
            savedPersonId: selectedPersonId,
          }),
        }));
        if (!res.ok) throw new FindTimeError('SERVER');
        const data = assertFindTimeCandidates(await res.json());
        if (myRequestGeneration !== requestGenerationRef.current) return;
        setSharedFindResult(data.candidates as EverydaySharedCandidate[]);
        setFindResult(null);
      } else {
        const next = assertFindTimeCandidates(await withFindTimeTimeout(onTimingSearch({
          mode: 'FIND',
          ...selection,
          durationMinutes,
          horizon,
          customStartDate: horizon === 'CUSTOM' ? customStartDate : undefined,
          customEndDate: horizon === 'CUSTOM' ? customEndDate : undefined,
          timePreference: toTimingPreference(searchTimePreference),
          limit: 3,
        })));
        if (myRequestGeneration !== requestGenerationRef.current) return;
        setFindResult(next);
        setSharedFindResult(null);
      }
      setSavingOpportunityKey(null);
      setPlannedOpportunityKeys(new Set());
      setMomentSavedKeys(new Set());
      triggerHaptic('success');
    } catch (err) {
      if (myRequestGeneration !== requestGenerationRef.current) return;
      // A timed-out request that answers later is ignored: this handler has
      // already moved on, and nothing else awaits that promise.
      setFindError(classifyFindTimeError(err));
    } finally {
      findInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  /** Product Structure V2 -- "Make this a Moment" (brief section 9/17):
   * generalizes AuraMoment creation beyond Muhurtham Finder. Reuses the
   * exact same POST /api/aura-moments endpoint, just with source: 'PLAN'.
   * Solo results use scope PERSONAL (Timing Search already personalizes
   * when profile data exists); a selected person uses SHARED. */
  const handleMakeMoment = async (key: string, params: { activityId: string; start: string; end: string; ratingLabel: string; savedPersonId?: string }) => {
    setMomentSavingKey(key);
    try {
      // Aura Reminders V1 dedup linkage (brief section 7): only ever set
      // when THIS candidate was already "Plan this"-saved in this same
      // session, so the client can honestly vouch for both ids referring to
      // the same real-world event -- never inferred any other way.
      const plannedActivityId = plannedOpportunityKeys.has(key) ? plannedActivityIdByKey[key] : undefined;
      const res = await apiFetch('/api/aura-moments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scope: params.savedPersonId ? 'SHARED' : 'PERSONAL',
          source: 'PLAN',
          activityId: params.activityId,
          startAt: params.start,
          endAt: params.end,
          ratingLabel: params.ratingLabel,
          savedPersonId: params.savedPersonId,
          plannedActivityId,
        }),
      });
      if (!res.ok) throw new Error('Unable to create this moment.');
      const data = await res.json();
      setMomentSavedKeys((prev) => new Set(prev).add(key));
      setMomentShareInfo((prev) => ({ ...prev, [key]: { id: data.id, shareUrl: data.shareUrl } }));
      triggerHaptic('success');
    } catch {
      // Best-effort, same convention as saveOpportunity's own catch below --
      // no destructive state to roll back, the user can just retry.
    } finally {
      setMomentSavingKey(null);
    }
  };

  /** Share option under Plan -- parity with Muhurtham Finder's "Share this
   * moment" (handleShareMoment there): the moment already exists (created by
   * handleMakeMoment above), so this only ever hands its shareUrl to the
   * user -- native share sheet where supported, else copy-to-clipboard,
   * else show the raw link. Never re-POSTs /api/aura-moments. */
  const handleShareSavedMoment = async (key: string, scope: 'PERSONAL' | 'SHARED', activityId: string) => {
    const info = momentShareInfo[key];
    if (!info) return;
    setSharingMomentKey(key);
    setMomentShareFeedback(null);
    const shareTitle = `A moment from Aura — ${FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId)?.title ?? 'Timing'}`;
    const shareText = 'Aura found a good time — take a look.';
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: shareTitle, text: shareText, url: info.shareUrl });
        setMomentShareFeedback({ key, text: 'Shared!' });
        sessionOp.track('AURA_MOMENT_SHARE_INITIATED', { auraMomentId: info.id, metadata: { scope, method: 'native_share', planningMode: getActivityDefinition(activityId)?.experience.planningMode ?? 'EVERYDAY' } });
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(info.shareUrl);
        setMomentShareFeedback({ key, text: 'Link copied!' });
        sessionOp.track('AURA_MOMENT_SHARE_INITIATED', { auraMomentId: info.id, metadata: { scope, method: 'copy_link', planningMode: getActivityDefinition(activityId)?.experience.planningMode ?? 'EVERYDAY' } });
      } else {
        setMomentShareFeedback({ key, text: info.shareUrl });
      }
    } catch (shareErr) {
      // navigator.share() throws AbortError when the user simply dismisses
      // the native sheet -- not a failure, nothing to show for that.
      if (shareErr instanceof Error && shareErr.name === 'AbortError') {
        setSharingMomentKey(null);
        return;
      }
      setMomentShareFeedback({ key, text: info.shareUrl });
    } finally {
      setSharingMomentKey(null);
    }
  };

  const handleCheckTime = async () => {
    if (!checkTaskTitle.trim() || !checkDate || !checkStartTime) return;
    setIsChecking(true);
    setCheckError('');
    setSchedulingConflict(null);
    setPlanOverlap(null); // a new check answers afresh, as a new Find a time search does
    // DR4-F2B blocking-fix -- same generation guard as handleFindTime (see
    // its own comment). The ORIGINAL DR4-F2B guard here only compared
    // reschedulingPlanId, which missed the actual reported defect: editing
    // checkDate/checkStartTime/checkDurationMinutes/checkTaskTitle while
    // THIS SAME request was still in flight let its stale response
    // silently repopulate checkResult for the NEW (not what was checked)
    // inputs -- confirmed live, including a successful Move to the stale
    // date while the form showed a different one. Every one of those
    // inputs' own onChange now also calls bumpRequestGeneration().
    bumpRequestGeneration();
    const myRequestGeneration = requestGenerationRef.current;
    try {
      const selection = resolveActivitySelection(checkTaskTitle);
      const candidateStart = localDateTimeToUTC(checkDate, checkStartTime, timezone || 'UTC').toISOString();
      const next = await onTimingSearch({
        mode: 'CHECK',
        ...selection,
        durationMinutes: checkDurationMinutes,
        candidateStart,
      });
      if (myRequestGeneration !== requestGenerationRef.current) return;
      setCheckResult(next);
      setSavingOpportunityKey(null);
      setPlannedOpportunityKeys(new Set());
      triggerHaptic('success');
    } catch {
      if (myRequestGeneration !== requestGenerationRef.current) return;
      setCheckError('Aura could not check that time. Double check the date and time and try again.');
    } finally {
      setIsChecking(false);
    }
  };

  const handleCompareTimes = async () => {
    if (!compareTaskTitle.trim() || !compareADate || !compareAStartTime || !compareBDate || !compareBStartTime) return;
    setIsComparing(true);
    setCompareError('');
    setSchedulingConflict(null);
    setPlanOverlap(null);
    try {
      const selection = resolveActivitySelection(compareTaskTitle);
      const candidateStarts = [
        localDateTimeToUTC(compareADate, compareAStartTime, timezone || 'UTC').toISOString(),
        localDateTimeToUTC(compareBDate, compareBStartTime, timezone || 'UTC').toISOString(),
      ];
      const next = await onTimingSearch({
        mode: 'COMPARE',
        ...selection,
        durationMinutes: compareDurationMinutes,
        candidateStarts,
      });
      setCompareResult(next);
      setSavingOpportunityKey(null);
      setPlannedOpportunityKeys(new Set());
      triggerHaptic('success');
    } catch {
      setCompareError('Aura could not compare those times. Double check both dates and times and try again.');
    } finally {
      setIsComparing(false);
    }
  };

  const handleVoiceInput = () => {
    if (typeof window === 'undefined' || isListening) return;
    const SpeechRecognition = (
      (window as typeof window & {
        SpeechRecognition?: SpeechRecognitionConstructor;
        webkitSpeechRecognition?: SpeechRecognitionConstructor;
      }).SpeechRecognition ||
      (window as typeof window & {
        SpeechRecognition?: SpeechRecognitionConstructor;
        webkitSpeechRecognition?: SpeechRecognitionConstructor;
      }).webkitSpeechRecognition
    );

    if (!SpeechRecognition) {
      setError('Voice input is not available in this browser. Type the activity instead.');
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.lang = 'en-US';
    setError('');
    setSchedulingConflict(null);
    setIsListening(true);

    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim();
      if (!transcript) return;
      setTaskTitle(transcript);
      setIsCustomTask(true);
      setPrefillActivityId(undefined); // HPG1 -- free-text voice input, never a validated id
      clearGoalActivitySelection(); // HPG2 -- same reasoning
      suggestTimePreference(transcript);
      setFindResult(null);
      bumpRequestGeneration();
    };
    recognition.onerror = () => {
      setError('Aura could not hear that clearly. Try typing the activity.');
    };
    recognition.onend = () => {
      setIsListening(false);
    };
    recognition.start();
  };

  const handleMyPlansClick = () => {
    setPlanView('PLANS');
    setShowAllPlans(true);
    // A manual "My Plans" click always shows the real, full list -- a
    // filter left over from an earlier Insights CTA jump must not
    // silently persist past the user's own explicit navigation.
    setPlansFilter(null);
    requestAnimationFrame(() => {
      plansSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const saveOpportunity = async (key: string, plan: UpcomingPlan, activityId?: string | null, options?: PlanSaveOptions) => {
    // AURA-HPG5-V2-I2 (R1-04) -- synchronous in-flight guard. The state flag
    // below only takes effect after a re-render, so two clicks handled in the
    // same React batch could otherwise both POST (the second one then hitting
    // the user's own just-saved plan as a "conflict").
    if (savingOpportunityRef.current || savingOpportunityKey || plannedOpportunityKeys.has(key)) return;
    savingOpportunityRef.current = true;
    setSavingOpportunityKey(key);
    try {
      const saved = await handleSavePlan(plan, activityId, options);
      setPlannedOpportunityKeys((prev) => new Set(prev).add(key));
      setPlannedActivityIdByKey((prev) => ({ ...prev, [key]: saved.id }));
    } catch (err) {
      // handleSavePlan() already surfaced this via the `error` state -- leave
      // the opportunity unmarked (not planned) so the user can retry.
      // AURA-HPG5-V2-I1 -- except an overlap refusal, which becomes the
      // explicit choice below (same plan payload and goal link preserved).
      if (err instanceof PlanOverlapActionError) {
        setPlanOverlap({ key, mode: planMode, plan, activityId, goalActivityId: err.sentGoalActivityId, conflict: err.conflict, binding: err.binding });
      }
    } finally {
      savingOpportunityRef.current = false;
      setSavingOpportunityKey(null);
    }
  };

  // DR4-F2B blocking-fix -- an INDEPENDENT guard at the SAVE boundary
  // itself, not just at the fetch-response boundary (the fix brief's own
  // section 3: "Do not rely solely on hiding stale assessment cards").
  // handleCheckTime's generation guard already ensures checkResult can
  // never be SET to a stale value once the user changes an input -- this
  // additionally recomputes, at the moment "Use this time" is actually
  // clicked, the exact instant checkDate/checkStartTime currently
  // represent, and refuses to save a requestedCandidate whose own .start
  // doesn't match it precisely. Two independent layers (never set stale +
  // never save mismatched) so Move can never be invoked for anything
  // other than the CURRENTLY confirmed destination. betterNearby is
  // intentionally NOT held to this same exact-match check -- it is, by
  // design, a genuinely different instant than checkDate/checkStartTime --
  // but is equally protected by handleCheckTime's generation guard, which
  // is what determines whether checkResult (and therefore betterNearby)
  // exists at all.
  const handleUseCheckedRequestedTime = () => {
    const candidate = checkResult?.requestedCandidate;
    if (!candidate) return;
    const expectedStart = localDateTimeToUTC(checkDate, checkStartTime, timezone || 'UTC').toISOString();
    if (candidate.start !== expectedStart) {
      setCheckResult(null);
      setCheckError('This assessment no longer matches the selected date and time. Check this time again before saving.');
      return;
    }
    setPlanOverlap(null);
    void saveOpportunity(findCandidateKey(candidate), planPayloadFromCandidate(candidate, checkDurationMinutes, undefined, undefined, checkTaskTitle), resolveActivitySelection(checkTaskTitle).activityId, { overlapPolicy: 'REJECT_ACTIVE_OVERLAP' });
  };

  // DR4-F2B blocking-fix -- FIND's equivalent save-boundary guard (section
  // 4). FIND has no user-typed "expected instant" to recompute against the
  // way CHECK does -- its candidates ARE the search results -- so instead
  // this independently re-confirms, at the moment "Use this time" is
  // clicked, that the candidate being saved is still one of the CURRENT
  // findResult's own candidates. Combined with handleFindTime's generation
  // guard (which already guarantees findResult can never be SET to a stale
  // response) and the existing setFindResult(null) calls on every relevant
  // input change, this closes the same loop as CHECK's guard without
  // introducing any new timing calculation.
  const handleUseFoundCandidate = (candidate: TimingCandidate) => {
    const stillCurrent = findResult?.candidates.some((entry) => entry.start === candidate.start && entry.end === candidate.end) ?? false;
    if (!stillCurrent) {
      setFindResult(null);
      setError('This result no longer matches your current search. Find a time again before saving.');
      return;
    }
    setPlanOverlap(null);
    // AURA-HPG5-V2-I1 -- a Find a Time recommendation may have gone stale
    // (another plan created since the search): the server re-checks overlap
    // inside the save transaction and refuses with PLAN_OVERLAP instead of
    // saving silently.
    // AURA-MP-3 -- a linked person adds the existing "Planned with {name}" note (D6);
    // the user's own title (taskTitle) is passed either way (HPG-FIX-01).
    const payload = linkedPerson
      ? planPayloadFromCandidate(candidate, durationMinutes, linkedPerson.name, undefined, taskTitle)
      : planPayloadFromCandidate(candidate, durationMinutes, undefined, undefined, taskTitle);
    void saveOpportunity(findCandidateKey(candidate), payload, resolvedActivityDefinition?.id, { overlapPolicy: 'REJECT_ACTIVE_OVERLAP' });
  };

  // AURA-HPG5-V2-I1 -- the two explicit choices after a PLAN_OVERLAP refusal.
  // AURA-UX-02 Plan follow-up -- Check a Time and Compare ask before overlapping a plan, as Find a time does.
  const shownCandidates = (mode: TimingSearchMode): TimingCandidate[] =>
    mode === 'FIND' ? findResult?.candidates ?? []
      : mode === 'CHECK' ? [checkResult?.requestedCandidate, checkResult?.betterNearby].filter((c): c is TimingCandidate => Boolean(c))
        : compareResult?.candidates ?? [];
  const overlapStillShown = (pending: PendingPlanOverlap) => pending.mode === planMode && shownCandidates(pending.mode).some((candidate) => findCandidateKey(candidate) === pending.key);
  const visiblePlanOverlap = planOverlap && overlapStillShown(planOverlap) ? planOverlap : null;
  const handleChooseAnotherTime = () => {
    setPlanOverlap(null);
    requestAnimationFrame(() => (planMode === 'CHECK' ? checkAnswerRef : planMode === 'COMPARE' ? compareAnswerRef : findResultsHeadingRef).current?.focus());
  };
  const handleSaveAnyway = () => {
    // Only for a refusal whose candidate is still part of the CURRENT result
    // (a new search or input change hides the choice entirely).
    const pending = visiblePlanOverlap;
    if (!pending || savingOpportunityKey) return;
    // AURA-HPG5-V2-I2 (R1-04) -- the override must be the EXACT refused
    // payload. `pending.plan`/`pending.activityId` are that payload; the goal
    // link is read from the current selection by handleSavePlan, so it is
    // re-checked here against the link the refused request carried. Any
    // difference means the conflict is stale: close it, save nothing.
    if ((selectedGoalActivityId ?? null) !== pending.goalActivityId) {
      setPlanOverlap(null);
      return;
    }
    // Intentional, user-confirmed manual overlap: the S2 contract's explicit
    // allowance (overlapPolicy ALLOW). The goal link is still the current
    // explicit selection -- a refusal never clears it (only a successful save
    // does), and changing the selection clears the result and hides this
    // choice, so it is the same link the refused attempt carried.
    // AURA-ANDROID-REL-04 (R3) -- re-sent for the ORIGINAL action's account.
    void saveOpportunity(pending.key, pending.plan, pending.activityId, { overlapPolicy: 'ALLOW', binding: pending.binding });
  };
  const planOverlapPresentation = visiblePlanOverlap
    ? presentProposedPlanOverlap({ title: visiblePlanOverlap.plan.title, plannedStartAt: visiblePlanOverlap.plan.plannedStartAt, plannedEndAt: visiblePlanOverlap.plan.plannedEndAt }, visiblePlanOverlap.conflict, timezone || 'UTC')
    : null;
  useEffect(() => {
    if (planOverlap) planOverlapHeadingRef.current?.focus();
  }, [planOverlap]);
  // AURA-HPG5-V2-I2 -- clear (not merely hide) a conflict whose refused
  // candidate is no longer in the current result: a new search, any input
  // change that nulls the result, or a different result set. A later result
  // that happens to contain the same slot can never resurrect it.
  useEffect(() => {
    if (planOverlap && !overlapStillShown(planOverlap)) setPlanOverlap(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findResult, checkResult, compareResult, planMode, planOverlap]);
  // Rendered directly under the refused card (never above a different one).
  const renderPlanOverlapPanel = (candidateKey: string) =>
    visiblePlanOverlap && planOverlapPresentation && visiblePlanOverlap.key === candidateKey ? (
      <PlanOverlapConflictPanel
        idPrefix="plan-overlap"
        presentation={planOverlapPresentation}
        headingRef={planOverlapHeadingRef}
        onChooseAnotherTime={handleChooseAnotherTime}
        onSaveAnyway={handleSaveAnyway}
        saveDisabled={savingOpportunityKey !== null}
        saving={savingOpportunityKey === visiblePlanOverlap.key}
      />
    ) : null;

  // Said on the option itself, before saving. Presentation only: what a save may overlap is still decided when
  // it is sent (and the plan being moved is not in its own way).
  const overlapNote = (candidate: TimingCandidate): string | undefined => {
    const key = findCandidateKey(candidate);
    const savedHere = plannedOpportunityKeys.has(key) ? plannedActivityIdByKey[key] : undefined;
    const from = new Date(candidate.start).getTime();
    const to = new Date(candidate.end).getTime();
    const others = upcomingOrCurrentPlans.filter((plan) => plan.id !== reschedulingPlanId && plan.id !== savedHere && new Date(plan.plannedStartAt).getTime() < to && new Date(plan.plannedEndAt).getTime() > from);
    if (others.length === 0) return undefined;
    return `Overlaps your plan “${others[0].title}” (${formatPlanOverlapTime(others[0], timezone || 'UTC')})${others.length > 1 ? ` and ${others.length - 1} more` : ''}`;
  };

  const pickHorizon = (value: string | number) => { setHorizon(value as PlanningHorizon); bumpRequestGeneration(); };
  const pickDuration = (value: string | number) => { setDurationMinutes(Number(value)); bumpRequestGeneration(); };
  const pickTimePreference = (value: string | number) => { timePreferenceChosenRef.current = true; setTimePreference(value as TimePreference); bumpRequestGeneration(); };
  const chooseMode = (mode: TimingSearchMode) => {
    // DR4-F2B blocking-fix -- a mode change invalidates any
    // in-flight FIND/CHECK request: its response, whichever mode it
    // belonged to, must not land once the user has moved elsewhere.
    bumpRequestGeneration();
    setPlanMode(mode);
  };
  // Suggestions help until an activity is chosen; then they would only push the times further down.
  const activityChosen = ALL_TASKS.some((task) => task.title.toLowerCase() === taskTitle.trim().toLowerCase());
  const showSuggestions = !reschedulingPlanId && filteredTasks.length > 0 && (!activityChosen || showMoreActivities);
  const moreGlance = [selectedGoalActivityTitle ? `Goal: ${selectedGoalActivityTitle}` : null, showPersonPicker ? (selectedPersonId ? `With ${savedPeople?.find((p) => p.id === selectedPersonId)?.name ?? 'someone'}` : 'Just me') : null].filter(Boolean).join(' · ');

  const noticeShown = planView === 'PLANS' && Boolean(error || planUndo || planUndoSaid);
  // Shown once, in whichever view the user is on.
  const errorNotice = error ? <div role="alert" style={noticeStyle('danger')}>{error}</div> : null;
  const movingTitle = savedPlans.find((plan) => plan.id === reschedulingPlanId)?.title;
  const conflictNotice = schedulingConflict ? (
    <div role="alert" style={noticeStyle('danger')}>
      <div style={typography.bodyStrong}>{schedulingConflict.headline}</div>
      <div style={{ ...typography.meta, color: tokens.textSecondary, marginTop: 4 }}>{schedulingConflict.detail}</div>
      {schedulingConflict.severity === 'conflict' && (
        <div style={{ marginTop: spacing.sm }}>
          <SecondaryButton onClick={handleMyPlansClick} style={{ minHeight: 44 }}>View your plans</SecondaryButton>
        </div>
      )}
    </div>
  ) : null;
  const rescheduleNotice = (text: string) => reschedulingPlanId ? (
    <div style={{ ...typography.meta, color: tokens.textSecondary }}>
      {text}{' '}
      <TextButton onClick={stopRescheduling} style={{ minHeight: 44 }}>Keep the original time</TextButton>
    </div>
  ) : null;
  const savedNote = (key: string) => plannedOpportunityKeys.has(key) ? <TextButton onClick={handleMyPlansClick} style={{ minHeight: 44 }}>See it in My plans</TextButton> : null;

  const foundCard = (candidate: TimingCandidate, best: boolean) => {
    const key = findCandidateKey(candidate);
    return (
      <Fragment key={key}>
        <TimingResultCard
          kicker={best ? 'Best match' : undefined}
          overlapNote={overlapNote(candidate)}
                  candidate={candidate}
          activityTitle={resolveCandidatePlanTitle(candidate, taskTitle)}
          durationMinutes={durationMinutes}
          timezone={timezone || 'UTC'}
          isSaving={savingOpportunityKey === key}
          isPlanned={plannedOpportunityKeys.has(key)}
          onPlan={() => handleUseFoundCandidate(candidate)}
          onMakeMoment={resolvedActivityDefinition?.experience.momentEligible ? () => handleMakeMoment(key, { activityId: resolvedActivityDefinition.id, start: candidate.start, end: candidate.end, ratingLabel: candidate.label }) : undefined}
          isMomentSaving={momentSavingKey === key}
          isMomentSaved={momentSavedKeys.has(key)}
          onShareMoment={resolvedActivityDefinition ? () => handleShareSavedMoment(key, 'PERSONAL', resolvedActivityDefinition.id) : undefined}
          isSharingMoment={sharingMomentKey === key}
          shareFeedback={momentShareFeedback?.key === key ? momentShareFeedback.text : null}
          dailyRhythmNote={findResult?.dailyRhythmNotes?.[candidate.start]}
          rankingNote={best && findResult ? [candidate.label !== 'CAUTION' ? topPickNote(findResult.candidates) : undefined, rahuYamaStartNote(candidate)].filter(Boolean).join(' ') || undefined : undefined}
          afterSave={savedNote(key)}
        />
        {renderPlanOverlapPanel(key)}
      </Fragment>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body, sans-serif)', color: tokens.textPrimary }}>
      <style>{PLAN_CSS}</style>
      <PageHeader title="Plan" />
      <SegmentedControl
        ariaLabel="Plan"
        options={[{ value: 'FIND' as const, label: 'Find a time' }, { value: 'PLANS' as const, label: 'My plans' }]}
        value={planView}
        onChange={(view) => {
          setPlanUndoSaid(null);
          if (view === 'PLANS') handleMyPlansClick();
          else setPlanView('FIND');
        }}
      />

      <div data-plan-view="find" style={{ ...viewStyle, display: planView === 'FIND' ? 'flex' : 'none' }}>
      {/* DR4-F2B -- while rescheduling, exactly the two Move-backed choices (COMPARE is never offered there). */}
      {reschedulingPlanId ? (
        <SegmentedControl
          ariaLabel="Choose a new time"
          options={RESCHEDULE_MODES.map((mode) => ({ value: mode.value, label: mode.label }))}
          value={planMode === 'CHECK' ? 'CHECK' : 'FIND'}
          onChange={chooseMode}
        />
      ) : planMode !== 'FIND' ? (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
          <h2 style={typography.sectionTitle}>{planMode === 'CHECK' ? 'Check a time' : 'Compare two times'}</h2>
          <TextButton onClick={() => chooseMode('FIND')} style={{ minHeight: 44 }}>Find a time instead</TextButton>
        </div>
      ) : null}

      {planMode === 'FIND' && (
      <>
      <section aria-label="Find a time" style={viewStyle}>
        {/* DR4-F1 -- choosing a time below moves this plan (the same Move Home uses), never replaces it. */}
        {rescheduleNotice(`Moving “${movingTitle ?? taskTitle}”. Its title, length and any goal link stay the same.`)}
        <div style={inputShellStyle}>
          <input
            value={taskTitle}
            aria-label="What do you want to do?"
            onChange={(event) => {
              setTaskTitle(event.target.value);
              setIsCustomTask(true);
              setPrefillActivityId(undefined); // HPG1 -- free-text typing, never a validated id
              clearGoalActivitySelection(); // HPG2 -- same reasoning
              setFindResult(null);
              bumpRequestGeneration();
            }}
            placeholder="e.g. Workout, Deep work, Study, Date night..."
            style={inputStyle}
          />
          <button
            type="button"
            onClick={handleVoiceInput}
            aria-label={isListening ? 'Listening for activity' : 'Voice input'}
            style={{ ...voiceButtonStyle, color: isListening ? tokens.positive : tokens.textMuted }}
          >
            <MicIcon />
          </button>
        </div>

        {showSuggestions && (
          <div style={chipRowStyle}>
            {filteredTasks.map((task) => (
              <ActivityChip
                key={task.title}
                task={task}
                active={taskTitle.toLowerCase() === task.title.toLowerCase()}
                onClick={() => {
                  setTaskTitle(task.title);
                  setIsCustomTask(false);
                  // HPG1 -- chips carry no id of their own (TaskSuggestion has
                  // none); resolveActivitySelection's own exact-title match
                  // against FULL_ACTIVITY_CATALOG already resolves these
                  // correctly today (titles are deliberately kept identical),
                  // so this just defers to that existing, unchanged path.
                  setPrefillActivityId(undefined);
                  clearGoalActivitySelection(); // HPG2 -- a chip pick is not an explicit Goal selection
                  setShowMoreActivities(false);
                  if (task.defaultDurationMinutes) setDurationMinutes(task.defaultDurationMinutes);
                  suggestTimePreference(task.title, { durationMinutes: task.defaultDurationMinutes || undefined });
                  setFindResult(null);
                  bumpRequestGeneration();
                }}
              />
            ))}
            <TextButton aria-expanded={showMoreActivities} onClick={() => setShowMoreActivities((value) => !value)} style={{ minHeight: 44, padding: '0 8px' }}>
              {showMoreActivities ? 'Show less' : 'More'}
            </TextButton>
          </div>
        )}

        <div style={chipRowStyle}>
          <ControlPill label="When" value={selectedHorizon.label} options={HORIZONS} selectedValue={horizon} onChange={pickHorizon} />
          {/* DR4-F1 -- locked while rescheduling: Move always keeps the plan's own duration. */}
          <ControlPill label="Duration" value={durationLabel(durationMinutes)} options={durationSelectOptions(durationMinutes)} selectedValue={durationMinutes} onChange={pickDuration} disabled={Boolean(reschedulingPlanId)} />
          <ControlPill label="Preferred time" value={TIME_PREFERENCES.find((item) => item.value === timePreference)?.label ?? 'Anytime'} options={TIME_PREFERENCES} selectedValue={timePreference} onChange={pickTimePreference} />
        </div>
        {horizon === 'CUSTOM' ? (
          <div style={fieldRowStyle}>
            <label style={dateLabelStyle}>
              Start
              <input type="date" value={customStartDate} onChange={(event) => { setCustomStartDate(event.target.value); bumpRequestGeneration(); }} style={dateInputStyle} />
            </label>
            <label style={dateLabelStyle}>
              End
              <input type="date" value={customEndDate} min={customStartDate || undefined} onChange={(event) => { setCustomEndDate(event.target.value); bumpRequestGeneration(); }} style={dateInputStyle} />
            </label>
          </div>
        ) : horizon !== 'TODAY' && horizon !== 'TOMORROW' ? (
          <p style={quietLineStyle}>{horizonHelper}</p>
        ) : null}
        {/* AURA-UX-P0 -- Anytime with a catalog activity window: the engine
            still searches that window, so say so instead of implying all day. */}
        {timePreference === 'ANYTIME' && activityTimeOfDay && activityTimeOfDay !== 'ANYTIME' && (
          <p data-testid="activity-window-note" style={quietLineStyle}>
            Aura plans this activity for the {activityTimeOfDay.toLowerCase()}, so Anytime still searches the {activityTimeOfDay.toLowerCase()}.
          </p>
        )}

        {/* HPG2 -- explicit Goal-activity linkage. Selection only, never
            inferred from taskTitle's text (see selectGoalActivity's own doc
            comment). The link is persisted server-side, inside POST
            /api/plans's own transaction. A reschedule keeps its own link. */}
        {!reschedulingPlanId && (
        <details data-plan-more style={{ borderTop: `1px solid ${tokens.borderSubtle}`, borderBottom: `1px solid ${tokens.borderSubtle}` }}>
          <summary style={summaryStyle}>
            <span style={{ ...typography.bodyStrong, flex: 1, minWidth: 0 }}>
              More options
              {moreGlance && <span style={{ fontWeight: 400, color: tokens.textMuted }}> · {moreGlance}</span>}
            </span>
            <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
          </summary>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, paddingBottom: spacing.lg }}>
          {showPersonPicker && (
            <div>
              <h3 style={typography.sectionEyebrow}>Who&apos;s this with?</h3>
              <div style={{ ...chipRowStyle, marginTop: spacing.sm }}>
                <PersonPickerChip label="Just me" active={!selectedPersonId} onClick={() => { setSelectedPersonId(''); setFindResult(null); setSharedFindResult(null); bumpRequestGeneration(); }} />
                {loadingPeople && savedPeople === null && <span style={quietLineStyle}>Loading…</span>}
                {savedPeople?.map((person) => (
                  <PersonPickerChip
                    key={person.id}
                    label={person.name}
                    active={selectedPersonId === person.id}
                    onClick={() => { setSelectedPersonId(person.id); setFindResult(null); setSharedFindResult(null); bumpRequestGeneration(); }}
                  />
                ))}
                {peopleEffective ? (
                  // AURA-MP-3 -- quick-add reuses the My People form in place, so the
                  // activity, dates and preferences on this screen are kept.
                  <TextButton onClick={() => setQuickAddOpen(true)} aria-expanded={quickAddOpen} style={{ minHeight: 44, padding: '0 8px' }}>+ Add someone</TextButton>
                ) : (
                  <TextButton onClick={onOpenPeople} style={{ minHeight: 44, padding: '0 8px' }}>+ Choose someone</TextButton>
                )}
              </div>
              {peopleEffective && quickAddOpen && (
                <div data-testid="plan-quick-add" style={{ marginTop: spacing.md }}>
                  <PersonForm
                    mode="ADD"
                    myPeopleEffective
                    serverEnabled
                    onSaved={(createdId?: string) => {
                      setQuickAddOpen(false);
                      setSavedPeople(null); // re-fetch, then select the new person
                      if (createdId) { setSelectedPersonId(createdId); setFindResult(null); setSharedFindResult(null); bumpRequestGeneration(); }
                    }}
                    onCancel={() => setQuickAddOpen(false)}
                  />
                </div>
              )}
              {savedPeople && savedPeople.length === 0 && <p style={{ ...quietLineStyle, marginTop: spacing.sm }}>Add someone to find timings that work well for both of you.</p>}
            </div>
          )}

          <div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm }}>
              <h3 style={typography.sectionEyebrow}>Goal</h3>
              {selectedGoalActivityId ? (
                <TextButton onClick={() => { clearGoalActivitySelection(); setSelectedGoalId(''); }} style={{ minHeight: 44 }}>Unlink</TextButton>
              ) : (
                !showGoalLinker && <TextButton onClick={() => setShowGoalLinker(true)} style={{ minHeight: 44 }}>+ Link to a Goal</TextButton>
              )}
            </div>
            {selectedGoalActivityId && selectedGoalActivityTitle && (
              <p style={quietLineStyle}>Linked to &ldquo;{selectedGoalActivityTitle}&rdquo; -- completing this plan will count toward that goal.</p>
            )}
            {showGoalLinker && !selectedGoalActivityId && (
              <>
                {loadingGoals && <span style={quietLineStyle}>Loading your goals…</span>}
                {goalOptions && goalOptions.length === 0 && <p style={quietLineStyle}>You don&apos;t have any active goals yet.</p>}
                {goalOptions && goalOptions.length > 0 && (
                  <div style={chipRowStyle}>
                    {goalOptions.map((goal) => (
                      <PersonPickerChip key={goal.id} label={goal.title} active={selectedGoalId === goal.id} onClick={() => setSelectedGoalId(goal.id)} />
                    ))}
                  </div>
                )}
                {selectedGoalId && (
                  <div style={{ marginTop: spacing.md }}>
                    {loadingGoalActivities && <span style={quietLineStyle}>Loading activities…</span>}
                    {goalActivityOptions && goalActivityOptions.length === 0 && <p style={quietLineStyle}>No activities under this goal are available to link right now.</p>}
                    {goalActivityOptions && goalActivityOptions.length > 0 && (
                      <div style={chipRowStyle}>
                        {goalActivityOptions.map((activity) => (
                          <PersonPickerChip key={activity.id} label={activity.title} active={false} onClick={() => selectGoalActivity(activity)} />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          </div>
        </details>
        )}
        {linkedPerson && (
          <p data-testid="plan-with-person-note" style={quietLineStyle}>
            Planning with {linkedPerson.name}. Aura suggests times from your own calendar, rhythm and Panchang. Check that it works for {linkedPerson.name} too.
          </p>
        )}

        <PrimaryButton disabled={!canSubmit || isLoading} onClick={handleFindTime} style={{ width: '100%' }}>
          {isLoading ? 'Finding...' : 'Find My Best Time'}
        </PrimaryButton>
        {!reschedulingPlanId && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', columnGap: spacing.lg, marginTop: -spacing.sm }}>
            <span style={quietLineStyle}>Have a time in mind?</span>
            <TextButton onClick={() => chooseMode('CHECK')} style={{ minHeight: 44 }}>Check a Time</TextButton>
            <TextButton onClick={() => chooseMode('COMPARE')} style={{ minHeight: 44 }}>Compare</TextButton>
          </div>
        )}

        {planView === 'FIND' && errorNotice}
        {findError && (
          <div role="alert" data-find-error={findError} style={noticeStyle('danger')}>
            <div style={typography.bodyStrong}>{FIND_TIME_ERROR_COPY[findError].title}</div>
            <div style={{ ...typography.meta, color: tokens.textSecondary, marginTop: 4 }}>{FIND_TIME_ERROR_COPY[findError].message}</div>
            <div style={{ marginTop: spacing.sm }}>
              <SecondaryButton onClick={handleFindTime} disabled={isLoading || !canSubmit} style={{ minHeight: 44 }}>
                {isLoading ? 'Trying again…' : 'Try again'}
              </SecondaryButton>
            </div>
          </div>
        )}
        {/* HPG3-A3b -- the dedicated scheduling-eligibility banner, never shown with the generic error (mutually
            exclusive by construction). "View your plans" only for a genuine conflict, never for the 'blocked' codes. */}
        {conflictNotice}
      </section>

      {findResult && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <div ref={findResultsHeadingRef} tabIndex={-1} style={{ outline: 'none' }}>
            <SectionHeader label="Aura's Best Moments" right={onViewDay ? <TextButton onClick={onViewDay} style={{ minHeight: 44 }}>View my day</TextButton> : undefined} />
            {findResult.candidates[0] && <p style={{ ...quietLineStyle, marginTop: -spacing.sm }}>{resolveCandidatePlanTitle(findResult.candidates[0], taskTitle)} · {durationLabel(durationMinutes)}</p>}
          </div>
          {findResult.candidates.length > 0 && (() => {
            // AURA-PREF-01: one optional line when a preference that would
            // tailor these times isn't set (signed-in Find a Time only).
            const hint = describeFindATimePreferenceHint((findResult as { constraintsApplied?: Parameters<typeof describeFindATimePreferenceHint>[0] }).constraintsApplied);
            return hint ? (
              <p data-testid="find-preference-hint" style={quietLineStyle}>
                {hint.text}{' '}
                <a href={hint.href} style={{ color: tokens.accent, fontWeight: 600 }}>{hint.linkLabel}</a>
              </p>
            ) : null;
          })()}
          {findResult.candidates.length === 0 && (
            <p role="status" style={typography.body}>{presentFindATimeEmptyReason((findResult as { emptyReason?: unknown }).emptyReason, { constraints: (findResult as { constraintsApplied?: FindATimeEmptyContext['constraints'] }).constraintsApplied, ...lastFindTimeOfDay }) ?? 'Aura could not find a usable time for this request. Try a shorter duration, a wider date range, or a different preferred time.'}</p>
          )}
          {findResult.candidates.length > 0 && (
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              {findResult.candidates.map((candidate, index) => foundCard(candidate, index === 0))}
            </SurfaceCard>
          )}
        </section>
      )}

      {sharedFindResult && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <SectionHeader label="Best For You Two" />
          {sharedFindResult.length === 0 && (
            <p role="status" style={typography.body}>Aura could not find a shared time for this request. Try a shorter duration or a wider date range.</p>
          )}
          {sharedFindResult.length > 0 && (
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              {sharedFindResult.map((candidate, index) => {
                const key = `${candidate.start}-${candidate.end}`;
                return (
                  <EverydaySharedResultCard
                    key={key}
                    kicker={index === 0 ? 'Best for you two' : undefined}
                    activityTitle={resolvedActivityDefinition ? FULL_ACTIVITY_CATALOG.find((a) => a.id === resolvedActivityDefinition.id)?.title ?? taskTitle : taskTitle}
                    candidate={candidate}
                    durationMinutes={durationMinutes}
                    timezone={timezone || 'UTC'}
                    isMomentSaving={momentSavingKey === key}
                    isMomentSaved={momentSavedKeys.has(key)}
                    onMakeMoment={() => resolvedActivityDefinition && handleMakeMoment(key, { activityId: resolvedActivityDefinition.id, start: candidate.start, end: candidate.end, ratingLabel: candidate.rating, savedPersonId: selectedPersonId })}
                    onShareMoment={resolvedActivityDefinition ? () => handleShareSavedMoment(key, 'SHARED', resolvedActivityDefinition.id) : undefined}
                    isSharingMoment={sharingMomentKey === key}
                    shareFeedback={momentShareFeedback?.key === key ? momentShareFeedback.text : null}
                  />
                );
              })}
            </SurfaceCard>
          )}
        </section>
      )}
      </>
      )}

      {planMode === 'CHECK' && (
        <section aria-label="Check a time" style={viewStyle}>
          {/* DR4-F2B -- prefilled from the original plan; saving moves it there. */}
          {rescheduleNotice(`Moving “${movingTitle ?? checkTaskTitle}”. Choose a date and time; its title, length and any goal link stay the same.`)}
          <div style={inputShellStyle}>
            <input
              value={checkTaskTitle}
              aria-label="Activity"
              onChange={(event) => { setCheckTaskTitle(event.target.value); setCheckResult(null); bumpRequestGeneration(); }}
              placeholder="e.g. Important meeting"
              style={inputStyle}
            />
          </div>
          <div style={fieldRowStyle}>
            <label style={dateLabelStyle}>
              Date
              {/* DR4-F2B blocking-fix -- bumpRequestGeneration() is what invalidates an
               * in-flight request for the OLD date (see handleCheckTime's own guard). */}
              <input type="date" value={checkDate} onChange={(event) => { setCheckDate(event.target.value); setCheckResult(null); bumpRequestGeneration(); }} style={dateInputStyle} />
            </label>
            <label style={dateLabelStyle}>
              Start time
              <input type="time" value={checkStartTime} onChange={(event) => { setCheckStartTime(event.target.value); setCheckResult(null); bumpRequestGeneration(); }} style={dateInputStyle} />
            </label>
          </div>
          <div style={chipRowStyle}>
            <ControlPill label="Duration" value={durationLabel(checkDurationMinutes)} options={durationSelectOptions(checkDurationMinutes)} selectedValue={checkDurationMinutes} onChange={(value) => { setCheckDurationMinutes(Number(value)); setCheckResult(null); bumpRequestGeneration(); }} disabled={Boolean(reschedulingPlanId)} />
          </div>
          <PrimaryButton disabled={!checkTaskTitle.trim() || !checkDate || !checkStartTime || isChecking} onClick={handleCheckTime} style={{ width: '100%' }}>
            {isChecking ? 'Checking...' : 'Check This Time'}
          </PrimaryButton>
          {checkError && <div role="alert" style={noticeStyle('danger')}>{checkError}</div>}
          {planView === 'FIND' && errorNotice}
          {conflictNotice}

          {checkResult?.requestedCandidate && (
            <div ref={checkAnswerRef} tabIndex={-1} role="group" aria-label="How this time looks" style={{ outline: 'none' }}>
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              <TimingResultCard
                kicker="Your time"
                overlapNote={overlapNote(checkResult.requestedCandidate)}
                  candidate={checkResult.requestedCandidate}
                activityTitle={resolveCandidatePlanTitle(checkResult.requestedCandidate, checkTaskTitle)}
                durationMinutes={checkDurationMinutes}
                timezone={timezone || 'UTC'}
                isSaving={savingOpportunityKey === findCandidateKey(checkResult.requestedCandidate)}
                isPlanned={plannedOpportunityKeys.has(findCandidateKey(checkResult.requestedCandidate))}
                onPlan={handleUseCheckedRequestedTime}
                dailyRhythmNote={checkResult.dailyRhythmNotes?.[checkResult.requestedCandidate.start]}
                afterSave={savedNote(findCandidateKey(checkResult.requestedCandidate))}
              />
              {renderPlanOverlapPanel(findCandidateKey(checkResult.requestedCandidate))}
              {checkResult.betterNearby && (
                <TimingResultCard
                  kicker="Better nearby"
                  overlapNote={overlapNote(checkResult.betterNearby)}
                  candidate={checkResult.betterNearby}
                  activityTitle={resolveCandidatePlanTitle(checkResult.betterNearby, checkTaskTitle)}
                  durationMinutes={checkDurationMinutes}
                  timezone={timezone || 'UTC'}
                  planCtaLabel="Use better time"
                  isSaving={savingOpportunityKey === findCandidateKey(checkResult.betterNearby)}
                  isPlanned={plannedOpportunityKeys.has(findCandidateKey(checkResult.betterNearby))}
                  onPlan={() => { setPlanOverlap(null); void saveOpportunity(findCandidateKey(checkResult.betterNearby!), planPayloadFromCandidate(checkResult.betterNearby!, checkDurationMinutes, undefined, undefined, checkTaskTitle), resolveActivitySelection(checkTaskTitle).activityId, { overlapPolicy: 'REJECT_ACTIVE_OVERLAP' }); }}
                  afterSave={savedNote(findCandidateKey(checkResult.betterNearby))}
                />
              )}
              {checkResult.betterNearby && renderPlanOverlapPanel(findCandidateKey(checkResult.betterNearby))}
            </SurfaceCard>
            </div>
          )}
        </section>
      )}

      {planMode === 'COMPARE' && (
        <section aria-label="Compare two times" style={viewStyle}>
          <div style={inputShellStyle}>
            <input
              value={compareTaskTitle}
              aria-label="Activity"
              onChange={(event) => { setCompareTaskTitle(event.target.value); setCompareResult(null); }}
              placeholder="e.g. Dinner date"
              style={inputStyle}
            />
          </div>
          <div style={chipRowStyle}>
            <ControlPill label="Duration" value={durationLabel(compareDurationMinutes)} options={durationSelectOptions(compareDurationMinutes)} selectedValue={compareDurationMinutes} onChange={(value) => { setCompareDurationMinutes(Number(value)); setCompareResult(null); }} disabled={Boolean(reschedulingPlanId)} />
          </div>
          <fieldset style={fieldsetStyle}>
            <legend style={typography.sectionEyebrow}>First time</legend>
            <div style={fieldRowStyle}>
              <label style={dateLabelStyle}>
                Date
                <input type="date" value={compareADate} onChange={(event) => { setCompareADate(event.target.value); setCompareResult(null); }} style={dateInputStyle} />
              </label>
              <label style={dateLabelStyle}>
                Start time
                <input type="time" value={compareAStartTime} onChange={(event) => { setCompareAStartTime(event.target.value); setCompareResult(null); }} style={dateInputStyle} />
              </label>
            </div>
          </fieldset>
          <fieldset style={fieldsetStyle}>
            <legend style={typography.sectionEyebrow}>Second time</legend>
            <div style={fieldRowStyle}>
              <label style={dateLabelStyle}>
                Date
                <input type="date" value={compareBDate} onChange={(event) => { setCompareBDate(event.target.value); setCompareResult(null); }} style={dateInputStyle} />
              </label>
              <label style={dateLabelStyle}>
                Start time
                <input type="time" value={compareBStartTime} onChange={(event) => { setCompareBStartTime(event.target.value); setCompareResult(null); }} style={dateInputStyle} />
              </label>
            </div>
          </fieldset>
          <PrimaryButton disabled={!compareTaskTitle.trim() || !compareADate || !compareAStartTime || !compareBDate || !compareBStartTime || isComparing} onClick={handleCompareTimes} style={{ width: '100%' }}>
            {isComparing ? 'Comparing...' : 'Compare Times'}
          </PrimaryButton>
          {compareError && <div role="alert" style={noticeStyle('danger')}>{compareError}</div>}
          {planView === 'FIND' && errorNotice}
          {conflictNotice}

          {compareResult && compareResult.candidates.length >= 2 && (
            <div ref={compareAnswerRef} tabIndex={-1} role="group" aria-label="How these times compare" style={{ outline: 'none' }}>
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              {compareResult.candidates.map((candidate, index) => (
                <Fragment key={findCandidateKey(candidate)}>
                <TimingResultCard
                  kicker={index === 0 ? 'Recommended' : undefined}
                  overlapNote={overlapNote(candidate)}
                  candidate={candidate}
                  activityTitle={resolveCandidatePlanTitle(candidate, compareTaskTitle)}
                  durationMinutes={compareDurationMinutes}
                  timezone={timezone || 'UTC'}
                  isSaving={savingOpportunityKey === findCandidateKey(candidate)}
                  isPlanned={plannedOpportunityKeys.has(findCandidateKey(candidate))}
                  onPlan={() => { setPlanOverlap(null); void saveOpportunity(findCandidateKey(candidate), planPayloadFromCandidate(candidate, compareDurationMinutes, undefined, undefined, compareTaskTitle), resolveActivitySelection(compareTaskTitle).activityId, { overlapPolicy: 'REJECT_ACTIVE_OVERLAP' }); }}
                  dailyRhythmNote={compareResult.dailyRhythmNotes?.[candidate.start]}
                  rankingNote={index === 0 ? [compareResult.candidates[0].label !== 'CAUTION' ? topPickNote(compareResult.candidates) : undefined, rahuYamaStartNote(compareResult.candidates[0])].filter(Boolean).join(' ') || undefined : undefined}
                  afterSave={savedNote(findCandidateKey(candidate))}
                />
                {renderPlanOverlapPanel(findCandidateKey(candidate))}
                </Fragment>
              ))}
            </SurfaceCard>
            </div>
          )}
        </section>
      )}
      </div>

      <div data-plan-view="plans" style={{ ...viewStyle, gap: spacing.xxl, display: planView === 'PLANS' ? 'flex' : 'none' }}>
      {/* What the last action here did. It follows the reader down a long list. */}
      <div ref={plansNoticeRef} tabIndex={-1} data-plans-notice style={{ position: 'sticky', top: spacing.sm, zIndex: 1, outline: 'none', display: noticeShown ? 'flex' : 'none', flexDirection: 'column', gap: spacing.sm }}>
        {planView === 'PLANS' && errorNotice}
        {planUndo ? (
          <div role="status" data-plan-undo style={{ ...noticeStyle('neutral'), display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: spacing.md }}>
            <span style={{ ...typography.body, color: tokens.textPrimary, flex: '1 1 180px' }}>{planUndo.issue ? planUndo.issue.text : planUndo.said}</span>
            <span style={{ display: 'inline-flex', gap: spacing.lg }}>
              {!planUndo.issue?.final && (
                <TextButton onClick={() => void handleUndoPlan(Boolean(planUndo.issue?.overlap))} disabled={undoingPlanId !== null} ariaLabel={`Undo: ${planUndo.said}`} style={{ minHeight: 44 }}>
                  {undoingPlanId === planUndo.planId ? 'Undoing…' : planUndo.issue?.overlap ? 'Undo anyway' : planUndo.issue ? 'Try undo again' : 'Undo'}
                </TextButton>
              )}
              <TextButton onClick={() => setPlanUndo(null)} ariaLabel="Dismiss this message" style={{ minHeight: 44 }}>Dismiss</TextButton>
            </span>
          </div>
        ) : null}
        {planUndoSaid && (
          <div role="status" style={{ ...noticeStyle('neutral'), display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md }}>
            <span>{planUndoSaid}</span>
            <TextButton onClick={() => setPlanUndoSaid(null)} ariaLabel="Dismiss this message" style={{ minHeight: 44 }}>Dismiss</TextButton>
          </div>
        )}
      </div>

      <section ref={plansSectionRef} aria-label="Upcoming plans" style={{ ...viewStyle, scrollMarginTop: noticeShown ? 90 : 18 }}>
        {upcomingByDay.map((day) => (
          <div key={day.date}>
            <h2 style={dayHeadingStyle}>{day.label}</h2>
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              {day.plans.map((plan) => (
                <UpcomingPlan
                  key={plan.id}
                  plan={plan}
                  timezone={timezone || 'UTC'}
                  expanded={expandedPlanId === plan.id}
                  actionState={planActionStates[plan.id]}
                  onToggle={() => setExpandedPlanId((id) => id === plan.id ? null : plan.id)}
                  onReschedule={() => handleReschedulePlan(plan)}
                  onLog={() => handleLogPlan(plan)}
                  onSkip={() => handleSkipPlan(plan)}
                  confirmingRemove={confirmingRemovePlanId === plan.id}
                  onRequestRemove={() => setConfirmingRemovePlanId(plan.id)}
                  onCancelRemove={() => setConfirmingRemovePlanId(null)}
                  onConfirmRemove={() => handleCancelPlan(plan)}
                />
              ))}
            </SurfaceCard>
          </div>
        ))}
        {upcomingOrCurrentPlans.length > FIRST_UPCOMING && (
          <TextButton onClick={() => setShowAllPlans((value) => !value)} aria-expanded={showAllPlans} style={{ minHeight: 44, alignSelf: 'flex-start' }}>
            {showAllPlans ? 'Show less' : `View all ${upcomingOrCurrentPlans.length} plans`}
          </TextButton>
        )}
        {visibleUpcomingPlans.length === 0 && (plansLoad === 'loaded' ? (
          <EmptyState
            title="Nothing planned yet."
            description="Choose an activity and Aura will find a good time for it."
            action={<SecondaryButton onClick={() => setPlanView('FIND')} style={{ minHeight: 44 }}>Find a time</SecondaryButton>}
          />
        ) : plansLoad === 'loading' ? (
          <div data-testid="plans-loading" role="status" style={quietLineStyle}>Loading your plans…</div>
        ) : null)}
        {plansLoad === 'failed' && (
          <div data-testid="plans-load-failed" role="alert" style={{ ...noticeStyle('caution'), display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
            <span>{PLAN_LIST_LOAD_FAILED}</span>
            <SecondaryButton onClick={() => { setPlansLoad('loading'); void loadPlanList(); }} style={{ minHeight: 44 }}>Try again</SecondaryButton>
          </div>
        )}
      </section>

      {/* DR4-E2 -- persisted-UPCOMING plans whose end has passed. No section
       * when there are none, except while an Insights "awaiting confirmation"
       * deep link is active, which keeps its own empty state. */}
      {(missedPlans.length > 0 || plansFilter === 'AWAITING_CONFIRMATION') && (
        <section ref={missedSectionRef} style={{ scrollMarginTop: noticeShown ? 90 : 18 }}>
          <SectionHeader
            label="Missed"
            right={missedPlans.length >= 2 ? (
              <TextButton onClick={() => void handleSkipAllMissed()} disabled={skipAllMissedBusy} ariaLabel="Skip all missed activities" style={{ minHeight: 44 }}>
                {skipAllMissedBusy ? 'Skipping…' : 'Skip all missed'}
              </TextButton>
            ) : undefined}
          />
          {skipAllMissedNotice && (
            // HPG4-3 -- role="alert" only for the genuine all-failed
            // outcome (zero successes); success and partial success stay
            // role="status".
            <p role={skipAllMissedNotice.succeeded === 0 ? 'alert' : 'status'} style={{ ...quietLineStyle, marginBottom: spacing.sm }}>
              {skipAllUnresolvedText(skipAllMissedNotice) ?? (skipAllMissedNotice.failed === 0
                ? `Skipped ${skipAllMissedNotice.succeeded} missed ${skipAllMissedNotice.succeeded === 1 ? 'activity' : 'activities'}.`
                : skipAllMissedNotice.succeeded === 0
                  ? "Couldn't skip those. Try again."
                  : `Skipped ${skipAllMissedNotice.succeeded} of ${skipAllMissedNotice.succeeded + skipAllMissedNotice.failed}.`)}
            </p>
          )}
          {plansFilter === 'AWAITING_CONFIRMATION' && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, ...typography.meta }}>
              <span>Showing missed activities</span>
              <TextButton onClick={() => setPlansFilter(null)} style={{ minHeight: 44 }}>Show all</TextButton>
            </div>
          )}
          {visibleMissedPlans.length > 0 ? (
            <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
              {visibleMissedPlans.map((plan) => (
                <MissedActivityCard
                  key={plan.id}
                  plan={plan}
                  day={planDayOf(plan, timezone || 'UTC', new Date())}
                  actionState={planActionStates[plan.id]}
                  onLog={() => handleLogPlan(plan)}
                  onReschedule={() => handleReschedulePlan(plan)}
                  onSkip={() => handleSkipPlan(plan)}
                />
              ))}
            </SurfaceCard>
          ) : (
            <EmptyState
              title="No missed activities."
              description="The one this suggestion pointed at has been dealt with since."
              action={<SecondaryButton onClick={() => setPlansFilter(null)} style={{ minHeight: 44 }}>Show all plans</SecondaryButton>}
            />
          )}
          {missedPlans.length > 2 && plansFilter !== 'AWAITING_CONFIRMATION' && (
            <TextButton onClick={() => setShowAllMissed((value) => !value)} aria-expanded={showAllMissed} style={{ minHeight: 44 }}>
              {showAllMissed ? 'Show less' : `View all ${missedPlans.length} missed`}
            </TextButton>
          )}
        </section>
      )}

      {completedPlans.length > 0 && (
        <details ref={completedRef} data-plans-completed style={{ borderTop: `1px solid ${tokens.borderSubtle}` }}>
          <summary style={summaryStyle}>
            <span style={{ ...typography.bodyStrong, flex: 1 }}>Completed<span style={{ fontWeight: 400, color: tokens.textMuted }}> · {completedPlans.length}</span></span>
            <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
          </summary>
          <SurfaceCard padding={0} style={{ padding: `0 ${spacing.lg}px` }}>
            {visibleCompletedPlans.map((plan) => (
              <UpcomingPlan
                key={plan.id}
                plan={plan}
                day={planDayOf(plan, timezone || 'UTC', new Date())}
                timezone={timezone || 'UTC'}
                expanded={expandedPlanId === plan.id}
                actionState={planActionStates[plan.id]}
                onToggle={() => setExpandedPlanId((id) => id === plan.id ? null : plan.id)}
                onReschedule={() => handleReschedulePlan(plan)}
                onLog={() => handleLogPlan(plan)}
                confirmingRemove={confirmingRemovePlanId === plan.id}
                onRequestRemove={() => setConfirmingRemovePlanId(plan.id)}
                onCancelRemove={() => setConfirmingRemovePlanId(null)}
                onConfirmRemove={() => handleCancelPlan(plan)}
              />
            ))}
          </SurfaceCard>
          {completedPlans.length > visibleCompletedPlans.length && (
            <TextButton onClick={() => setCompletedShown((count) => count + 10)} style={{ minHeight: 44 }}>Show more</TextButton>
          )}
        </details>
      )}

      {/* Product Structure V2 (brief section 19): Moments belong to Plan.
       * SharedMomentsView as-is (embedded), never a second implementation. */}
      <div ref={momentsSectionRef} style={{ scrollMarginTop: noticeShown ? 90 : 18 }}>
        <SharedMomentsView embedded onSeen={onMomentSeen} focusMomentToken={focusMomentToken} />
      </div>
      </div>
    </div>
  );
}

/** A compact control: the current choice as a pill over a native select, so the platform's own picker,
 * keyboard behaviour and screen-reader semantics are kept. */
function ControlPill({ label, value, options, selectedValue, onChange, disabled }: {
  label: string;
  value: string;
  options: ReadonlyArray<{ value: string | number; label: string }>;
  selectedValue: string | number;
  onChange: (value: string | number) => void;
  disabled?: boolean;
}) {
  return (
    <span className="as-plan-pill" data-plan-control={label} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 6, minHeight: 44, padding: '0 12px 0 14px', boxSizing: 'border-box', borderRadius: 999, border: `1px solid ${tokens.borderDefault}`, background: tokens.controlBg, color: disabled ? tokens.textMuted : tokens.textPrimary, fontSize: rem(14), fontWeight: 600 }}>
      <span aria-hidden="true">{value}</span>
      {!disabled && <Icon name="chevronDown" size={16} style={{ color: tokens.textMuted }} />}
      <select
        aria-label={label}
        value={selectedValue}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        style={{ position: 'absolute', inset: -1, width: 'calc(100% + 2px)', height: 'calc(100% + 2px)', opacity: 0, cursor: disabled ? 'default' : 'pointer', fontSize: 16 }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </span>
  );
}

function MicIcon() {
  return (
    <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 14.5a3 3 0 0 0 3-3v-5a3 3 0 0 0-6 0v5a3 3 0 0 0 3 3zM6 11.5a6 6 0 0 0 12 0M12 17.5v3M9 20.5h6" />
    </svg>
  );
}

function PersonPickerChip({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={active} onClick={onClick} style={chipStyle(active)}>
      {label}
    </button>
  );
}

function ActivityChip({ task, active, onClick }: { task: TaskSuggestion; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} style={chipStyle(active)}>
      {task.title}
    </button>
  );
}

/**
 * One plan as a row: when it starts, what it is, how long. Opening it shows the rest and what can be done with it.
 * Before it starts the first action is Move; once it has started, Done (the order Home uses).
 */
function UpcomingPlan({
  plan,
  day,
  timezone,
  expanded,
  actionState,
  onToggle,
  onReschedule,
  onLog,
  onSkip,
  confirmingRemove,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  plan: UpcomingPlan;
  /** Where no day heading precedes the row. */
  day?: string;
  timezone: string;
  expanded: boolean;
  actionState?: PlanActionState;
  onToggle: () => void;
  onReschedule: () => void;
  onLog: () => void;
  onSkip?: () => void;
  confirmingRemove: boolean;
  onRequestRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}) {
  const isLogged = plan.status === 'LOGGED';
  const isBusy = Boolean(actionState);
  const started = new Date(plan.plannedStartAt).getTime() <= Date.now();
  // The question replaces the button that asked it, so keyboard focus goes to the question.
  const confirmRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (confirmingRemove) confirmRef.current?.focus(); }, [confirmingRemove]);
  const actions = [
    <SecondaryButton key="done" onClick={onLog} disabled={isLogged || isBusy} style={rowActionStyle} ariaLabel={`Mark ${plan.title} done`}>{actionState === 'LOGGING' ? 'Saving…' : 'Done'}</SecondaryButton>,
    <SecondaryButton key="move" onClick={onReschedule} disabled={isBusy} style={rowActionStyle} ariaLabel={`Move ${plan.title}`}>Move</SecondaryButton>,
  ];
  return (
    <article data-plan-row={plan.id} style={rowStyle}>
      <button type="button" onClick={onToggle} aria-expanded={expanded} style={rowButtonStyle}>
        {/* With enlarged text the title goes under the time instead of being squeezed beside it. */}
        <span style={{ minWidth: 0, flex: 1, display: 'flex', flexWrap: 'wrap', columnGap: spacing.md }}>
        <span style={{ ...typography.meta, color: tokens.textSecondary, width: rem(64), flexShrink: 0, paddingTop: 2 }}>{planStartTime(plan, timezone)}</span>
        <span style={{ minWidth: 0, flex: `1 1 ${rem(112)}` }}>
          <span style={{ ...typography.bodyStrong, display: 'block', overflowWrap: 'anywhere', color: isLogged ? tokens.textSecondary : tokens.textPrimary }}>{plan.title}</span>
          <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{[day, plan.duration, plan.eventLocationName].filter(Boolean).join(' · ')}</span>
        </span>
        </span>
        {/* DR4-E3 -- "Done" is completion and "Now" is the clock; a match rating is neither and stays in the details. */}
        {isLogged ? <StatusBadge label="Done" tone="positive" /> : started ? <StatusBadge label="Now" tone="positive" /> : null}
        <span aria-hidden="true" style={{ color: tokens.textMuted, display: 'inline-flex', transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 160ms ease', paddingTop: 2 }}><Icon name="chevronDown" size={18} /></span>
      </button>
      {expanded && (
        <div style={{ paddingBottom: spacing.lg }}>
          <p style={typography.meta}>{[plan.time, plan.window, isLogged ? (plan.loggedAt ? `Done at ${plan.loggedAt}` : null) : plan.match].filter(Boolean).join(' · ')}</p>
          {plan.details && <p style={{ ...typography.body, marginTop: spacing.xs }}>{plan.details}</p>}
          {confirmingRemove ? (
            <div ref={confirmRef} tabIndex={-1} role="group" aria-label={isLogged ? `Remove ${plan.title}?` : `Cancel ${plan.title}?`} style={{ ...actionRowStyle, alignItems: 'center', outline: 'none' }}>
              <span style={typography.meta}>{isLogged ? 'Remove this from your history?' : 'Cancel this plan?'}</span>
              <SecondaryButton onClick={onConfirmRemove} disabled={isBusy} style={{ ...rowActionStyle, background: tokens.dangerSoft, color: tokens.danger, borderColor: 'var(--as-danger-border)' }}>
                {isBusy ? 'Removing...' : isLogged ? 'Confirm remove' : 'Confirm cancel'}
              </SecondaryButton>
              <TextButton onClick={onCancelRemove} disabled={isBusy} style={{ minHeight: 44 }}>Keep it</TextButton>
            </div>
          ) : (
            <div style={actionRowStyle}>
              {isLogged ? null : started ? actions : [...actions].reverse()}
              {onSkip && !isLogged && <SecondaryButton onClick={onSkip} disabled={isBusy} style={rowActionStyle} ariaLabel={`Skip ${plan.title}`}>{actionState === 'SKIPPING' ? 'Skipping...' : 'Skip'}</SecondaryButton>}
              {isLogged && <TextButton onClick={onReschedule} disabled={isBusy} style={{ minHeight: 44 }}>Plan again</TextButton>}
              {plan.googleCalendarUrl && !isLogged && <a href={plan.googleCalendarUrl} target="_blank" rel="noreferrer" style={rowLinkStyle}>Add to calendar</a>}
              <TextButton onClick={onRequestRemove} disabled={isBusy} color={tokens.danger} style={{ minHeight: 44 }}>{isLogged ? 'Remove' : 'Cancel plan'}</TextButton>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

/**
 * DR4-E2 (Missed Activity Presentation) -- a missed plan. Its actions are
 * always visible: something missed is waiting for an answer. No completion or
 * match badge -- either would suggest it happened or is still ahead. Done
 * comes first, as in Home's missed review.
 */
function MissedActivityCard({
  plan,
  day,
  actionState,
  onLog,
  onReschedule,
  onSkip,
}: {
  plan: UpcomingPlan;
  day: string;
  actionState?: PlanActionState;
  onLog: () => void;
  onReschedule: () => void;
  onSkip: () => void;
}) {
  const isBusy = Boolean(actionState);
  return (
    <article data-missed-plan={plan.id} style={{ ...rowStyle, padding: `${spacing.md}px 0` }}>
      <div style={{ ...typography.bodyStrong, overflowWrap: 'anywhere' }}>{plan.title}</div>
      <p style={{ ...typography.meta, marginTop: 2 }}>{[day, plan.time, plan.eventLocationName].filter(Boolean).join(' · ')}</p>
      <div role="group" aria-label={`What happened with “${plan.title}”?`} style={actionRowStyle}>
        <SecondaryButton onClick={onLog} disabled={isBusy} style={rowActionStyle}>{actionState === 'LOGGING' ? 'Saving…' : 'Done'}</SecondaryButton>
        <SecondaryButton onClick={onReschedule} disabled={isBusy} style={rowActionStyle}>Move</SecondaryButton>
        <SecondaryButton onClick={onSkip} disabled={isBusy} style={rowActionStyle}>{actionState === 'SKIPPING' ? 'Skipping...' : 'Skip'}</SecondaryButton>
      </div>
    </article>
  );
}

/**
 * One timing option for FIND/CHECK/COMPARE: when, how suitable, one line of
 * why, and anything to be careful about. The engine's own label
 * (RESULT_LABEL_TEXT) and reasons (formatMuhurtaReason) -- no second
 * classification and no new copy. The Aura Fit number and every reason are
 * under "Why this time?".
 */
export function TimingResultCard({
  kicker,
  candidate,
  activityTitle,
  durationMinutes,
  timezone,
  planCtaLabel = 'Use this time',
  isSaving,
  isPlanned,
  onPlan,
  onMakeMoment,
  isMomentSaving,
  isMomentSaved,
  onShareMoment,
  isSharingMoment,
  shareFeedback,
  dailyRhythmNote,
  rankingNote,
  afterSave,
  overlapNote,
}: {
  /** Only where it tells this option apart ("Best match"). */
  kicker?: string;
  candidate: TimingCandidate;
  activityTitle: string;
  durationMinutes: number;
  /** DR4-B.1 -- the user's real IANA timezone; never the browser's. */
  timezone: string;
  planCtaLabel?: string;
  isSaving?: boolean;
  isPlanned?: boolean;
  onPlan: () => void;
  /** Product Structure V2 -- present only when the resolved activity is
   * momentEligible (brief section 3). */
  onMakeMoment?: () => void;
  isMomentSaving?: boolean;
  isMomentSaved?: boolean;
  /** Share option under Plan -- present once the moment has been saved. */
  onShareMoment?: () => void;
  isSharingMoment?: boolean;
  shareFeedback?: string | null;
  /** Daily Rhythm V1 PR DR4-B -- the response's own `dailyRhythmNotes[candidate.start]`,
   * looked up by the caller. Never invented here. */
  dailyRhythmNote?: string;
  /** AURA-O4-I1 -- why this option is listed first, when that is its
   * stronger start rather than its whole-duration score. */
  rankingNote?: string;
  /** Where to go once it is planned. */
  afterSave?: React.ReactNode;
  /** The user's own plan this time would overlap. */
  overlapNote?: string;
}) {
  const start = new Date(candidate.start);
  const end = new Date(candidate.end);
  const timeOpts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: timezone };
  const timeRange = `${start.toLocaleTimeString('en-US', timeOpts)} - ${end.toLocaleTimeString('en-US', timeOpts)}`;
  const leadingReasons = candidate.reasons.slice(0, 2).map((reason) => formatMuhurtaReason(reason)).join('; ');
  const PlanButton = kicker ? PrimaryButton : SecondaryButton;

  return (
    <article data-timing-option style={{ ...rowStyle, padding: `${spacing.lg}px 0` }}>
      {kicker && <div style={{ ...typography.meta, color: tokens.accent, fontWeight: 600, marginBottom: 2 }}>{kicker}</div>}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md }}>
        <h3 style={{ ...typography.bodyStrong, fontSize: rem(16), minWidth: 0 }}>{candidate.metadata.dateLabel} · <span style={{ whiteSpace: 'nowrap' }}>{timeRange}</span></h3>
        <StatusBadge label={RESULT_LABEL_TEXT[candidate.label]} tone={RESULT_LABEL_TONE[candidate.label]} />
      </div>
      {leadingReasons && <p style={{ ...typography.body, marginTop: spacing.xs }}>{leadingReasons}.</p>}
      {/* Daily Rhythm V1 PR DR4-B -- personal fit, kept apart from the
          astrological timing label and reasons above. */}
      {dailyRhythmNote && <p style={{ ...typography.body, color: tokens.textSecondary, marginTop: spacing.xs }}>{dailyRhythmNote}</p>}
      {rankingNote && <p data-timing-ranking-note style={{ ...typography.body, marginTop: spacing.xs }}>{rankingNote}</p>}
      {candidate.conflicts && candidate.conflicts.length > 0 && (
        <div style={{ ...typography.body, color: tokens.danger, marginTop: spacing.xs }}>
          {candidate.conflicts.map((conflict, index) => <div key={index}>⚠ {conflict.message}</div>)}
        </div>
      )}
      {overlapNote && <div data-timing-plan-overlap style={{ ...typography.body, color: tokens.caution, marginTop: spacing.xs }}>⚠ {overlapNote}</div>}
      {/* AURA-HOME-FIX-02 (D3) -- every caution window this time overlaps
       * (shared helper wording), whether or not it affected the label. */}
      {candidate.cautionOverlaps && candidate.cautionOverlaps.length > 0 && (
        <div data-timing-caution-overlap style={{ ...typography.body, color: tokens.caution, marginTop: spacing.xs }}>
          ⚠ Overlaps {formatCautionOverlapList(candidate.cautionOverlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapMinutes })))}
        </div>
      )}

      <div style={{ ...actionRowStyle, alignItems: 'center' }}>
        <PlanButton
          onClick={onPlan}
          disabled={isSaving || isPlanned}
          ariaLabel={isSaving || isPlanned ? undefined : `${planCtaLabel}: ${activityTitle}, ${candidate.metadata.dateLabel}, ${timeRange}`}
          style={{ minHeight: 44 }}
        >
          {isSaving ? 'Saving...' : isPlanned ? 'Planned' : planCtaLabel}
        </PlanButton>
        {isPlanned && afterSave}
        {onMakeMoment && (
          <TextButton onClick={onMakeMoment} disabled={isMomentSaving || isMomentSaved} style={{ minHeight: 44 }}>
            {isMomentSaving ? 'Saving…' : isMomentSaved ? '✓ Moment saved' : 'Make this a Moment'}
          </TextButton>
        )}
        {isMomentSaved && onShareMoment && (
          <TextButton onClick={onShareMoment} disabled={isSharingMoment} style={{ minHeight: 44 }}>
            {shareFeedback ?? (isSharingMoment ? 'Sharing…' : 'Share this moment')}
          </TextButton>
        )}
      </div>

      {candidate.reasons.length > 0 && (
        <details>
          <summary style={{ ...typography.meta, minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 4, color: tokens.info, fontWeight: 600, cursor: 'pointer', listStyle: 'none' }}>
            Why this time?
            <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
          </summary>
          <p style={typography.meta}>Aura Fit {candidate.score.toFixed(1)} out of 10 · {durationLabel(durationMinutes)}</p>
          <ul style={{ ...typography.meta, margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.55 }}>
            {candidate.reasons.map((reason, index) => (
              <li key={index}><strong style={{ color: tokens.textSecondary }}>{REASON_FACTOR_LABEL[reason.factor]}:</strong> {formatMuhurtaReason(reason)}</li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}

/** Section 14's everyday shared result experience: "Strong shared fit / Good
 * social window / Supportive for you / Supportive for Anna" -- never
 * "Muhurtham"/"auspicious" language (that's Explore's ceremonial framing). */
export const EVERYDAY_SHARED_RATING_TEXT: Record<string, string> = {
  STRONG_TOGETHER_FIT: 'Strong shared fit',
  GOOD_TOGETHER_FIT: 'Good shared fit',
  EASY_TOGETHER_FIT: 'Easy fit together',
};

function EverydaySharedResultCard({
  kicker,
  activityTitle,
  candidate,
  durationMinutes,
  timezone,
  onMakeMoment,
  isMomentSaving,
  isMomentSaved,
  onShareMoment,
  isSharingMoment,
  shareFeedback,
}: {
  kicker?: string;
  activityTitle: string;
  candidate: EverydaySharedCandidate;
  durationMinutes: number;
  /** DR4-B.1 -- see TimingResultCard's own `timezone`. */
  timezone: string;
  onMakeMoment: () => void;
  isMomentSaving?: boolean;
  isMomentSaved?: boolean;
  /** Share option under Plan -- present once the moment has been saved. */
  onShareMoment?: () => void;
  isSharingMoment?: boolean;
  shareFeedback?: string | null;
}) {
  const start = new Date(candidate.start);
  const end = new Date(candidate.end);
  const timeOpts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: timezone };
  const timeRange = `${start.toLocaleTimeString('en-US', timeOpts)} - ${end.toLocaleTimeString('en-US', timeOpts)}`;
  const dateLabel = start.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: timezone });

  return (
    <article style={{ ...rowStyle, padding: `${spacing.lg}px 0` }}>
      {kicker && <div style={{ ...typography.meta, color: tokens.accent, fontWeight: 600, marginBottom: 2 }}>{kicker}</div>}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md }}>
        <h3 style={{ ...typography.bodyStrong, fontSize: rem(16), minWidth: 0 }}>{dateLabel} · <span style={{ whiteSpace: 'nowrap' }}>{timeRange}</span></h3>
        <StatusBadge label={EVERYDAY_SHARED_RATING_TEXT[candidate.rating]} tone="relationship" />
      </div>
      <p style={{ ...typography.body, marginTop: spacing.xs }}>
        {activityTitle} · {durationLabel(durationMinutes)}. Supportive for you{candidate.partnerScore >= candidate.generalCandidate.score ? ' and them' : ''}.
      </p>
      <div style={{ ...actionRowStyle, alignItems: 'center' }}>
        <SecondaryButton onClick={onMakeMoment} disabled={isMomentSaving || isMomentSaved} style={{ minHeight: 44 }}>
          {isMomentSaving ? 'Saving…' : isMomentSaved ? '✓ Moment saved' : 'Make this a Moment'}
        </SecondaryButton>
        {isMomentSaved && onShareMoment && (
          <TextButton onClick={onShareMoment} disabled={isSharingMoment} style={{ minHeight: 44 }}>
            {shareFeedback ?? (isSharingMoment ? 'Sharing…' : 'Share this moment')}
          </TextButton>
        )}
      </div>
    </article>
  );
}

/** Rows are divided, not boxed; the pill shows the focus of the select it covers. */
const PLAN_CSS = `
[data-plan-row] + [data-plan-row], [data-missed-plan] + [data-missed-plan], [data-timing-option] ~ [data-timing-option] { border-top: 1px solid var(--as-border-subtle); }
.as-plan-pill:focus-within { outline: 2px solid var(--as-border-focus); outline-offset: 2px; }
`;

const viewStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: spacing.lg };
const quietLineStyle: React.CSSProperties = { ...typography.meta, lineHeight: 1.5 };
const chipRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: spacing.sm };
const fieldRowStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(140px, 100%), 1fr))', gap: spacing.md };
const fieldsetStyle: React.CSSProperties = { border: 'none', margin: 0, padding: 0, minWidth: 0, display: 'flex', flexDirection: 'column', gap: spacing.sm };
const summaryStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 52, cursor: 'pointer', listStyle: 'none' };
const dayHeadingStyle: React.CSSProperties = { ...typography.bodyStrong, margin: `0 0 ${spacing.sm}px` };
const rowStyle: React.CSSProperties = { minWidth: 0 };
const rowButtonStyle: React.CSSProperties = { width: '100%', display: 'flex', alignItems: 'flex-start', gap: spacing.md, minHeight: 56, padding: `${spacing.md}px 0`, border: 'none', background: 'transparent', color: tokens.textPrimary, textAlign: 'left', cursor: 'pointer' };
const actionRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: spacing.sm, columnGap: spacing.md, marginTop: spacing.md };
const rowActionStyle: React.CSSProperties = { minHeight: 44, padding: '0 16px' };
const rowLinkStyle: React.CSSProperties = { minHeight: 44, display: 'inline-flex', alignItems: 'center', color: tokens.info, fontSize: rem(13), fontWeight: 600, textDecoration: 'none' };

const noticeStyle = (tone: 'danger' | 'caution' | 'neutral'): React.CSSProperties => ({
  ...typography.body,
  padding: `${spacing.sm}px ${spacing.md}px`,
  borderRadius: 12,
  border: `1px solid ${tone === 'neutral' ? tokens.borderDefault : `var(--as-${tone}-border)`}`,
  // Opaque: the notice in My plans stays in place over the list.
  background: 'var(--as-surface-raised)',
  color: tone === 'danger' ? tokens.danger : tone === 'caution' ? tokens.caution : tokens.textPrimary,
});

const chipStyle = (active: boolean): React.CSSProperties => ({
  minHeight: 44,
  maxWidth: '100%',
  border: `1px solid ${active ? tokens.accent : tokens.borderDefault}`,
  background: active ? tokens.surfaceSelected : tokens.controlBg,
  color: tokens.textPrimary,
  borderRadius: 999,
  padding: '0 16px',
  fontSize: rem(13),
  fontWeight: 600,
  cursor: 'pointer',
});

const inputShellStyle: React.CSSProperties = {
  minHeight: 52,
  display: 'flex',
  alignItems: 'center',
  gap: spacing.sm,
  border: `1px solid ${tokens.borderDefault}`,
  borderRadius: 14,
  background: tokens.controlBg,
  padding: '0 6px 0 16px',
};

const inputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  minHeight: 48,
  border: 'none',
  outline: 'none',
  background: 'transparent',
  color: tokens.textPrimary,
  // 16px or more: iOS zooms the page into a smaller focused field.
  fontSize: rem(16),
};

const voiceButtonStyle: React.CSSProperties = { width: 44, height: 44, flexShrink: 0, border: 'none', borderRadius: 22, background: 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' };

const dateLabelStyle: React.CSSProperties = { ...typography.meta, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 };

const dateInputStyle: React.CSSProperties = {
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  minHeight: 48,
  border: `1px solid ${tokens.borderDefault}`,
  borderRadius: 12,
  background: tokens.controlBg,
  color: tokens.textPrimary,
  fontSize: rem(16),
  padding: '0 12px',
};
