'use client';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';


import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { UserChartContext, FULL_ACTIVITY_CATALOG, normalizeWindowType, findActivityIntent } from '../../../packages/recommendation/src/personalizedTasks';
import { getActionCards, getActivityDiscoveryCards, ActionCard } from '../../../packages/recommendation/src/actionCards';
import { formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import { describeIntervalCautionOverlaps } from '../lib/cautionOverlapText';
import type { PersonalMuhurtaContext } from '../../../packages/recommendation/src/auraFitEngine';
import { getActivityDefinition, ImmediateAction, ActivityDurationMode } from '../../../packages/recommendation/src/activityDefinitions';
import type { DailyBriefing } from '../../../packages/recommendation/src/dailyAssistant';
import type { TimingCandidate, TimingSearchResponse } from '../../../packages/recommendation/src/timingSearch';
import type { DailyGuidanceRecommendation } from '../../../packages/personal-intelligence/src/context';
import type { AuraUpdate } from '../lib/auraUpdates';
import type { AuraReminder } from '../lib/auraReminders';
import { formatReminderTiming } from '../lib/auraReminders';
import { triggerHaptic } from '../lib/haptics';
import { getMinuteOfDayInTimezone } from '../lib/timezone';
import { trackEvent } from '../lib/trackEvent';
import { resolveHomeAskAuraSubmission } from '../lib/homeAskAuraHandoff';
import * as theme from './theme';
import { spacing, tokens, toneToken, typography, rem } from './theme';
import { PageHeader, SectionHeader, SurfaceCard, StatusBadge, IconButton, SecondaryButton, TextButton, PrimaryButton, ActivityChip, FieldLabel, TextInput, SelectInput } from './ui';
import type { DailyAgenda, DailyAgendaItem } from '../lib/dailyAgenda';
import type { DailyStory } from '../lib/dailyStory';
import type { DailyReflection } from '../lib/dailyReflection';
import { requestLeave } from '../lib/unsavedChanges';
import type { TomorrowPreview } from '../lib/tomorrowPreview';
import { deriveNextMeaningfulThing } from '../lib/nextMeaningfulThing';
import type { PendingActivityPresentationItem } from '../lib/myDayPendingOverlay';
import { LoggedEntryItem } from './CalendarViewSection';
import { findAttachableOperation, UNVERIFIED_ACTIVITY_MESSAGE, recoveryOperationOf, type ActivityLogResult, type ActivityOperationRequest, type ActivityOperations, type CheckActivity } from '../lib/pendingReplayReconciliation';
import { DayBuilderCard } from './DayBuilderCard';
import { PersonalizationPromptCard } from './PersonalizationPromptCard';
import { saveUpcomingPlanFromCandidate, PlanOverlapSaveError } from './PlanWithAuraView';
import { PlanOverlapConflictPanel } from './PlanOverlapConflictPanel';
import { presentProposedPlanOverlap, type PlanOverlapConflictView, formatPlanOverlapTime, presentMoveOverlap } from '../lib/schedulingEligibilityPresentation';
import type { DailyIntentionGroupId } from '../lib/dailyIntentions';
import { HomeTimeline } from './HomeTimeline';
import { buildHomeTimeline } from '../lib/homeTimelineComposer';
import { eveningStartMinute, homeDaypart, type HomeWorkHours, homeSectionOrder, type HomeSection } from '../lib/homeLayout';
import { Icon, type IconName } from './Icon';
import { getDatePartsInTimezone } from '../lib/timezone';
import { hasWorkPriority, isWorkActivity, mayVolunteerWorkAt } from '../lib/volunteeredWork';
import { LoadingBlock, Skeleton } from './Skeleton';
import { panchangDisplayName, panchangKey } from '../lib/panchangDisplayName';
import { activityIconForCategory } from './activityIcon';
import { selectRightNowState, withoutStaleOpportunities, isStaleOpportunity } from '../lib/rightNowSelection';
import type { HomeTimelineContextWindow, HomeTimelineItem } from '../lib/homeTimelineTypes';
import { buildWhyAuraExplanation } from '../lib/whyAuraViewModel';
import type { GuidanceUiState } from '../lib/bestForYouViewModel';
import { HomeQuickCapture } from './HomeQuickCapture';
import { planSaveErrorMessage, planWriteMessage, PlanSaveIdentities } from '../lib/planWriteOutcome';
import { createPlanExecutor, completablePlanId, skippablePlanId, moveablePlanId, overlayExecutionFacts, planIdFromTimelineItem, agendaWithoutResolvedNext, visibleCompletionError, type CompletionError, type ExecutionOutcome , type UndoOtherPlan } from '../lib/homeCompletion';
import { selectVisibleStartingSoonReminder } from '../lib/reminderConsistency';
import { createSuccessorFocusController, successorOnAgendaDay, type SuccessorFocusController } from '../lib/homeSuccessorFocus';
import { missedRecoveryPlanId, overlayElapsedMissed, overlayRestoredPlans, isResolvedOutcome, missedSkipEligiblePlanIds, summarizeSkipAllOutcome, collectSkipAllOutcomes, skipAllUnresolvedText } from '../lib/homeMissedRecovery';
import { formatActivityDuration } from '../lib/activityDuration';
import { applyConfirmedSuccessors, hideMovedTimelineItems, currentMoveSelection, describeMovedTo, parseMovePreview, withoutRemovedPlans, type MovePreview, resolveMoveDestination, moveDestinationMessage, moveFailureMessage, formatMoveTime, type MoveSelection } from '../lib/homeMove';
import type { PlannedActivity } from '../lib/db';
import { RecompositionCard } from './RecompositionCard';
import { createRecompositionStore, initialRecompositionState, shouldOfferRecomposition, withConfirmedMoves, withMovedSources, type ConfirmedMove, type RecompositionStore } from '../lib/homeRecomposition';
import { formatGoalActivityCompletion } from '../lib/goalActivityExecution';
import { DailyBriefingCard } from './DailyBriefingCard';
import { MyPeopleHomeCard } from './MyPeopleHomeCard';
import type { PersonPlanHandoff } from '../lib/myPeopleOccasionUi';
import { captureAccountBinding } from '../lib/accountBoundFetch';

/** Matches page.tsx's own FALLBACK_TZ -- defensive only, page.tsx always supplies a real value today. */
const FALLBACK_HOME_TZ = 'Asia/Kolkata';

interface HomeDashboardProps {
  /** AURA DB2 -- namespaces the Personalized Daily Briefing's own
   * per-user "already shown expanded today" localStorage key (see
   * DailyBriefingCard.tsx / lib/dailyBriefingViewState.ts) so switching
   * users on the same browser can never read or clobber another user's
   * state. Optional/undefined simply defers that card's fetch until the
   * real id is known (matching this file's own existing `user?.id`
   * reset convention elsewhere in page.tsx). */
  userId?: string;
  userName: string;
  /** PA-3C-C1B-01: null when the active classification is 'UNAVAILABLE'
   * (a legitimate solar no-event condition) -- never 0 or a fabricated
   * NEUTRAL-style number. */
  energyScore: number | null;
  themeText: string;
  nextShift: {
    windowName: string;
    /** AURA-HOME-FIX-02 -- null when no upcoming window exists. */
    startsIn: string | null;
    startTime: string | null;
    score: number | null;
    themeText: string;
  };
  currentWindow?: {
    name: string;
    /** null when there is no active named window right now (a Neutral gap)
     * -- see Finding C (AURA HOME IA V2 FOLLOW-UP FIXES): this used to be
     * the literal string 'Current' in that case, a non-time sentinel that
     * rendered as a fabricated clock time. */
    startTime: string | null;
    endTime: string;
    /** True when `endTime` is tomorrow's clock, not today's (the boundary
     * wrapped past midnight) -- must be surfaced explicitly rather than
     * left for the reader to infer from a bare clock time. */
    boundaryIsTomorrow?: boolean;
    timeRemaining: string;
  };
  activeWindowName?: string;
  /** Full-day window list, already computed in page.tsx (mappedTimelineWindows).
   * Home UI V2 -- this is now ALSO adapted into the canonical timeline
   * composer's own `HomeTimelineContextWindow[]` input (see the
   * `timelineWindows` useMemo below); it is never re-derived, only
   * reshaped field-by-field. */
  dayWindows?: HomeDayWindow[];
  loggedActivitiesToday?: string[];
  dailyBriefing?: DailyBriefing | null;
  /** PA-3C-C1B-03: 'unavailable' is the one state that gets its own honest,
   * non-fabricating caption below -- a legitimate solar no-event
   * condition, never silently indistinguishable from an ordinary
   * successful load. 'error'/'loading' intentionally get no dedicated
   * banner here, matching this component's existing pattern for its other
   * best-effort signals (no global error UI) -- `dailyBriefing` is simply
   * `null` in both cases, so the existing safe fallback below (sourced
   * from the independently-computed currentWindow/activeWindowName, never
   * from this prop) already renders honest, non-stale content. */
  dailyBriefingStatus?: 'loading' | 'available' | 'unavailable' | 'error';
  /** PANCH-OVERLAP-01-I1-F2 -- live, client-recomputed commencement-caution
   * state (page.tsx's evaluatePanchangOverlap(windows, currentMinuteOfDay),
   * the SAME windows/minute activeWindowName already uses) -- the
   * AUTHORITATIVE source for every "is a caution genuinely active right
   * now" claim rendered by this component. Never derive present-tense
   * caution truth from dailyBriefing.commencementCaution (a server
   * snapshot that only updates on a successful, scheduled refetch, and
   * that schedule only covers peak-overlapping cautions -- a standalone
   * caution's own end was confirmed to leave that snapshot stale for the
   * rest of the day). dailyBriefing.commencementCaution.cautionWindows/
   * overlapsPeakWindow remain valid and unchanged for their own, separate,
   * legitimately-static purposes: the UPCOMING-framing case (the peak
   * window hasn't started yet, so there's nothing "active now" to report)
   * and page.tsx's own refresh-scheduling loop. */
  liveCommencementCaution?: {
    activeNow: boolean;
    activeCautionWindows: Array<{ name: string; windowType: string }>;
  };
  todayReflection?: {
    outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW';
    followedGuidance: boolean;
  } | null;
  userChart?: UserChartContext;
  personalContext?: PersonalMuhurtaContext;
  onLogActivity?: (
    activityTitle: string,
    notes?: string,
    customTimestamp?: Date,
    overrideWindowType?: string,
    durationMinutes?: number,
    logSource?: 'AURA_PLANNED' | 'AURA_DO_NOW' | 'MANUAL' | 'OVERRIDE_CAUTION',
    activitySignificance?: 'LOW' | 'MEDIUM' | 'HIGH',
    activityId?: string,
    operation?: ActivityOperationRequest
  ) => Promise<ActivityLogResult>;
  /** R15: the ID-keyed operation projection (page.tsx) and "Check again". */
  operations?: ActivityOperations;
  onCheckActivity?: CheckActivity;
  onSubmitReflection?: (outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW', followedGuidance: boolean) => Promise<void>;
  onNextShiftClick?: () => void;
  /** Cross-tab handoff (DR4-D follow-up) -- Ask Aura's "See all activities"
   * (TODAY_GUIDANCE) and Plan with Aura's "View my day" both navigate to
   * the Home tab first, then bump this key to scroll/focus the real
   * HomeTimeline region once it has mounted, mirroring PlanWithAuraView's
   * own focusMomentsKey/focusPlansKey convention. */
  focusTimelineKey?: number;
  /** HPG1 -- activityId is optional; passed only when the caller (e.g. a
   * Good Right Now card) already has a genuine, resolved catalog id. Never
   * inferred from `activity`'s text. */
  onPlanClick?: (activity?: string, activityId?: string) => void;
  /** HOME-INTENT-1 -- the real text entered into the "What would you like
   * to do?" input, once non-empty and submitted. Distinct from
   * `onPlanClick`: this hands free text off into the existing Ask Aura
   * tab/pipeline (page.tsx owns the actual navigation + one-shot handoff
   * state), never straight into Plan. */
  onAskAuraSubmit?: (text: string) => void;
  /** Day Constructor V1 -- PR F2. Navigates to the dedicated `/plan-day`
   * entry experience (this ticket's own section 6) -- distinct from
   * `onPlanClick` (Ask Aura, single-activity search/check) and Day
   * Builder's own single-suggestion add affordance (HomeTimeline's own
   * `onAddSomething`): this is the only Home entry point for arranging
   * MULTIPLE things together in one pass. A real navigation (cross-route,
   * not another `activeTab`), so this component never performs it itself
   * -- the caller (page.tsx) owns the actual redirect, matching every
   * other cross-route Home callback's own convention. */
  onPlanDay?: () => void;
  onInsightsClick?: () => void;
  onNotificationsClick?: () => void;
  unreadUpdatesCount?: number;
  onPanchangClick?: () => void;
  topMomentUpdate?: AuraUpdate;
  onViewMomentUpdate?: (momentToken: string) => void;
  onViewMomentInvitation?: (momentToken: string) => void;
  onFindAnotherTimeForMoment?: (momentToken: string) => void;
  /** The authoritative upcoming reminders (auraUpdates.upcoming). Home filters out plans it has CONFIRMED logged, then shows the first remaining one (lib/reminderConsistency.ts). */
  startingSoonReminders?: readonly AuraReminder[] | null;
  onOpenReminder?: (reminder: AuraReminder) => void;
  myDayAgenda?: DailyAgenda | null;
  /** AURA-UX-02-I2 -- the user's own work hours (from /api/my-day): Home's evening starts when work ends. */
  workHours?: HomeWorkHours | null;
  /** AURA-UX-02-I2 -- /api/my-day failed (Home shows a retry, never an empty day). */
  myDayUnavailable?: boolean;
  /** AURA-UX-02-I2 -- My Day has not answered yet: Home shows a placeholder, never an empty day. */
  myDayLoading?: boolean;
  onRetryMyDay?: () => void;
  /** Home UI V2 -- only `.phase` is still read (Day Builder's own
   * `dayPhase` prop); the narrative fields (`headline`/`narrative`/
   * `suggestedIntentions`/`primaryPrompt`) are no longer rendered on Home
   * -- Right Now already owns "what matters right now," and Your Day's
   * own empty state now owns intent-discovery. */
  myDayStory?: DailyStory | null;
  myDayReflection?: DailyReflection | null;
  myDayTomorrowPreview?: TomorrowPreview | null;
  myDayPendingActivities?: PendingActivityPresentationItem[];
  timezone?: string;
  /** Home UI V2 -- the composer's own required, non-optional input; no
   * new clock is created here, this is threaded straight from page.tsx's
   * existing `useCurrentMinuteOfDay` value. */
  currentMinuteOfDay: number;
  logEntries?: LoggedEntryItem[];
  onMyDayChanged?: () => void;
  /** AURA-HOME-FIX-02 (H2) -- asks the page for fresh personalised guidance
   * (GET /api/daily-assistant/guidance) when an Opportunity active now has
   * passed its Right Now grace, so the engine re-evaluates from now. */
  onGuidanceStale?: () => void;
  /** Daily Experience V1 PR B -- called after the server CONFIRMS a plan was logged from Home; page.tsx passes the same handler the Plan tab uses (refreshes logs, My Day, guidance). */
  onPlanCompleted?: () => Promise<void> | void;
  onOpenAgendaItem?: (item: DailyAgendaItem) => void;
  onPlanTomorrow?: (activityTitle?: string) => void;
  onMuteDayBuilderGroup?: (groupId: DailyIntentionGroupId) => void;
  dayBuilderEnabled?: boolean;
  dayBuilderPriorities?: string[];
  dayBuilderPrioritiesPromptDismissed?: boolean;
  onDayBuilderPrefsChange?: (next: Partial<{ dayBuilderPriorities: string[]; dayBuilderPrioritiesPromptDismissed: boolean }>) => void;
  guidance?: GuidanceUiState;
  // AURA-UX-02-I2: the weekly rhythm (HGR1/MR2/HPG-FIX-01 props) moved to You -> My Rhythm (MyRhythmView).
  onOpenBirthProfile?: () => void;
  /** Home Plan/Add Actions fix -- "+ Add something"'s own fallback when
   * Day Builder has nothing to show (NIGHT phase / no agenda yet, see
   * `dayBuilderBlock` below): the SAME existing Explore navigation
   * `onPanchangClick` already performs (`setActiveTab('explore')` in
   * page.tsx) -- a second, distinctly-named prop for a distinct caller
   * rather than repurposing `onPanchangClick` for an unrelated action,
   * but no new navigation mechanism. Never fires while Day Builder's own
   * block is available -- see `handleAddSomething` below. */
  onExploreClick?: () => void;
  /** Home UI V2 -- reuses page.tsx's existing `handleTimingSearch`
   * (already passed to Plan/Ask Aura/Muhurtham) so an OPPORTUNITY row's
   * "Plan" action can re-evaluate its own already-chosen instant via a
   * CHECK call and obtain a genuine, non-fabricated `TimingCandidate` to
   * hand to `saveUpcomingPlanFromCandidate` -- see this file's own
   * `handlePlanOpportunity` for why this is necessary (a `HomeTimelineItem`
   * deliberately never carries a full `TimingCandidate`, only the safe
   * presentation fields). Not a new endpoint -- `/api/timing-search`
   * already exists and this same handler already calls it elsewhere;
   * only fired on this explicit user action, never at render time. */
  onTimingSearch?: (request: {
    mode: 'CHECK';
    activityId?: string;
    durationMinutes: number;
    candidateStart: string;
  }) => Promise<TimingSearchResponse>;
  /** AURA-MP-3 -- the My People special-day card's actions (card hidden when absent). */
  onPlanWithPerson?: (handoff: PersonPlanHandoff) => void;
  onOpenMyPeople?: () => void;
}

interface HomeDayWindow {
  name: string;
  startTime: string;
  endTime: string;
  startMinute: number;
  endMinute: number;
  type: string;
}

const PROMPT_CHIPS = ['Workout', 'Deep work', 'Study', 'Date night'];

/** AURA-HOME-FIX-02 -- the engine's own label, in Home's existing
 * Best/Good/Workable vocabulary (homeTimelineComposer's mapping). */
const SUGGESTION_LABEL: Record<'EXCELLENT' | 'VERY_GOOD' | 'GOOD' | 'USABLE', string> = {
  EXCELLENT: 'Best',
  VERY_GOOD: 'Good',
  GOOD: 'Good',
  USABLE: 'Workable',
};

export function formatSuggestionTime(startIso: string, endIso: string, timezone: string): string {
  const fmt = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone });
  return `${fmt(startIso)} – ${fmt(endIso)}`;
}

function joinTitles(titles: readonly string[]): string {
  const lower = titles.map((t) => t.toLowerCase());
  if (lower.length <= 1) return lower.join('');
  return `${lower.slice(0, -1).join(', ')} or ${lower[lower.length - 1]}`;
}

/** AURA-HOME-FIX-01 -- the one neutral colour every "unavailable" tone uses
 * (solar failure and missing rating alike); toneToStatusTone maps it to the
 * 'neutral' badge, never to a judgment tone. */
export const UNAVAILABLE_TONE_COLOR = '#94a3b8';

// "Best Time" is a claim of credibility: it should only appear once the engine
// has actually evaluated a window as genuinely strong. Neutral Flow is the
// *absence* of a special window, so it always gets its own honest "Flexible"
// framing regardless of its numeric score.
export function getWindowTone(score: number | null, windowName: string) {
  const cleanWindow = windowName.toUpperCase();
  // PA-3C-C1B-01: a legitimate solar no-event condition -- must never be
  // classified as Caution/Neutral/Strong/Good/Light, all of which imply a
  // real computed timing judgment. Checked before any score comparison
  // since score is null here, not a fabricable number.
  if (cleanWindow.includes('UNAVAILABLE')) {
    return {
      label: 'Timing Unavailable',
      pill: 'Unavailable',
      color: UNAVAILABLE_TONE_COLOR,
      description: 'Solar timing could not be computed for your location today. Your plans and activities are unaffected.',
    };
  }
  if (cleanWindow.includes('RAHU') || cleanWindow.includes('YAMA') || (score !== null && score < 4)) {
    return { label: 'Use Caution', pill: 'Caution', color: '#fb6b6b', description: 'Better for routine, low-stakes tasks and cleanup.' };
  }
  if (cleanWindow.includes('NEUTRAL')) {
    return {
      label: 'Neutral Flow',
      pill: 'Flexible',
      color: '#38bdf8',
      description: 'Flexible period for steady progress. Good for existing work, everyday tasks, and activities that don’t need a special window.',
    };
  }
  // AURA-HOME-FIX-02 -- Brahma Muhurtham's own guidance. The pill still
  // comes from the general window rating (score thresholds below, unchanged);
  // only the label/description stop reusing the generic "momentum-building
  // work" copy, which does not fit a quiet pre-dawn window.
  if (cleanWindow.includes('BRAHMA') && score !== null) {
    const pill = score >= 7.5 ? 'Best Time' : score >= 5 ? 'Good Time' : 'Steady Time';
    return {
      label: 'Quiet Clarity',
      pill,
      color: score >= 5 ? '#4ade80' : '#facc15',
      description: 'Calm pre-dawn time for meditation, reflection, study and unhurried planning. Save intense effort for later in the day.',
    };
  }
  // AURA-HOME-FIX-01 -- a MISSING RATING, deliberately distinct from the
  // solar-failure branch above: the window itself was computed (it is not
  // 'UNAVAILABLE'), only no score exists for it. scoreEngine.ts gives every
  // computed window type (BRAHMA/ABHIJIT/RAHU_KALAM/YAMA/GULIKA/NEUTRAL) a
  // real score, enforced at compile time, so this is reached only by an
  // unrecognized runtime window name. It must neither claim that solar
  // timing failed (it did not) nor read as "Light Flow" (a real, if modest,
  // computed judgment). Same neutral styling as the solar-failure state.
  if (score === null) {
    return {
      label: 'Rating Unavailable',
      pill: 'Unavailable',
      color: UNAVAILABLE_TONE_COLOR,
      description: 'A timing rating is not available for this window right now. Your plans and activities are unaffected.',
    };
  }
  if (score >= 7.5) return { label: 'Strong Window', pill: 'Best Time', color: '#4ade80', description: 'Good for focused, important, or momentum-building work.' };
  if (score >= 5) return { label: 'Good Window', pill: 'Good Time', color: '#4ade80', description: 'Good for steady progress, planning, and everyday tasks.' };
  return { label: 'Light Flow', pill: 'Steady Time', color: '#facc15', description: 'Good for maintenance, reflection, and gentle progress.' };
}

export function toneToStatusTone(hexColor: string): 'positive' | 'caution' | 'danger' | 'info' | 'neutral' {
  // AURA-HOME-FIX-01 -- an unavailable state is not a judgment: it previously
  // fell through to 'positive' (a green "Unavailable" badge).
  if (hexColor === UNAVAILABLE_TONE_COLOR) return 'neutral';
  if (hexColor === '#fb6b6b') return 'danger';
  if (hexColor === '#38bdf8') return 'info';
  if (hexColor === '#facc15') return 'caution';
  return 'positive';
}

const NEUTRAL_HEADLINE = 'Good time to keep things moving';
export function getHeroHeadline(windowName: string): string {
  const cleanWindow = windowName.toUpperCase();
  if (cleanWindow.includes('UNAVAILABLE')) return 'Solar timing unavailable for your location today';
  if (cleanWindow.includes('RAHU')) return 'Better to avoid important new starts';
  if (cleanWindow.includes('YAMA')) return 'Keep things routine for now';
  if (cleanWindow.includes('BRAHMA')) return 'Quiet time for clarity and reflection';
  if (cleanWindow.includes('ABHIJIT') || cleanWindow.includes('VIJAYA')) return 'Strong time for important work';
  if (cleanWindow.includes('GULIKA')) return 'Steady time for ongoing work';
  return NEUTRAL_HEADLINE;
}

/**
 * Home UI V2 -- Next Best Moment no longer renders as a standalone card on
 * Home, so this pure helper is no longer called from anywhere in this
 * file. Kept, exported, and unmodified purely because `nextMomentSurfaceLabel`
 * still has a real, passing existing test (test/nextMomentSurface.test.ts)
 * that imports it directly -- deleting it would break that test, which
 * this PR was not asked to modify. Flagged as a dead-code cleanup
 * candidate for a dedicated follow-up (removing this function and its
 * test together), not silently deleted as part of this IA migration.
 */
export function nextMomentSurfaceLabel(tone: { pill: string }): { icon: string; label: string } {
  return tone.pill === 'Caution' ? { icon: '🕐', label: 'Coming Up' } : { icon: '⭐', label: 'Next Best Moment' };
}

function formatWindowName(name: string) {
  // AURA-UX-02-I2 -- one display name per period (Gulika -> Gulika Kalam), shared with the timeline bands.
  return panchangDisplayName(name);
}

/** HOME-RHYTHM-01-A1-F1 -- `now`/`timezone` are threaded in explicitly (same
 * convention as `defaultMoveSelection(new Date(), effectiveTimezone)` and
 * every other timezone-aware call in this file) so the date label reflects
 * the account's resolved location, never the viewing device's own clock. */
export function todayLabel(now: Date, timezone: string) {
  return now.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: timezone });
}

/** HOME-RHYTHM-01-A1-F1 -- previously `new Date().getHours()`, which read the
 * VIEWING DEVICE's local hour regardless of the account's own confirmed
 * location -- a user in Los Angeles evening whose device happened to be set
 * to a morning timezone saw "Good Morning" above evening-specific Right Now
 * content. Reuses `getMinuteOfDayInTimezone` (lib/timezone.ts), the exact
 * same helper `useCurrentMinuteOfDay` already uses to drive `currentMinuteOfDay`
 * every 30s -- no new timezone-conversion code, no new fallback hierarchy.
 * Thresholds/wording unchanged (>=17 Evening, >=12 Afternoon, else Morning). */
/** AURA-UX-02-I2 -- the greeting uses the first name only (the full name stays in You). */
export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0];
  return first || name;
}

export function greeting(now: Date, timezone: string, eveningStart = 17 * 60) {
  // AURA-UX-02-I2 -- `eveningStart` (minute of day) follows the user's work hours, the same
  // boundary Home's layout uses (lib/homeLayout.ts eveningStartMinute); 17:00 by default.
  const minute = getMinuteOfDayInTimezone(timezone, now);
  if (minute >= eveningStart) return 'Good Evening';
  if (minute >= 12 * 60) return 'Good Afternoon';
  return 'Good Morning';
}

/** DR4-B.2 -- `timezone` is the effective IANA timezone the caller already
 * resolved (HomeDashboard's own `effectiveTimezone`, same `timezone ??
 * FALLBACK_HOME_TZ` convention this component already established --
 * never a second, different fallback). `iso` is an absolute instant
 * (Moment.eventStartAt); previously this formatted it with no `timeZone`
 * at all, so both the day label and the time label silently used the
 * BROWSER's own local timezone instead of the user's configured one. */
function formatUpdateDateTime(iso: string, timezone: string) {
  const date = new Date(iso);
  return {
    day: date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: timezone }),
    time: date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone }),
  };
}

const PREFERENCE_TEXT: Record<string, string> = {
  EARLIER: 'Earlier',
  LATER: 'Later',
  DIFFERENT_DAY: 'A different day',
  NO_PREFERENCE: 'Anything else',
};

/**
 * "Good right now" -- the deterministic window -> 3 activity cards table
 * (packages/recommendation/src/actionCards.ts). A card whose canonical
 * activity has already been logged TODAY, other than one logged from THIS
 * Home visit's own cards, is swapped for the next-best still-undone
 * activity for this SAME window. PLAN-only alternatives are excluded --
 * "Good Right Now" is about doing something now.
 *
 * Home UI V2 -- Right Now now surfaces only `goodRightNow[0]` by default
 * (or the personalized current-guidance spotlight when one exists); the
 * full ranked list this function returns is preserved unchanged so the
 * existing swap/exemption/fallback behavior stays intact, and the deeper
 * alternatives remain reachable via the existing Timeline screen.
 */
export function selectGoodRightNowCards(
  activeWindowName: string,
  loggedActivitiesToday: string[],
  justLoggedTitles: Set<string> = new Set(),
  personalContext?: PersonalMuhurtaContext,
  /** AURA-UX-02-I2 -- false: Home volunteers no work activity now (lib/volunteeredWork.ts). Order is unchanged. */
  allowWork = true
): ActionCard[] {
  const loggedTitles = new Set(loggedActivitiesToday.map((title) => title.trim().toLowerCase()));
  const cardTitle = (card: ActionCard) =>
    (card.activityId ? FULL_ACTIVITY_CATALOG.find((activity) => activity.id === card.activityId)?.title : undefined) ?? card.title;
  const isLogged = (card: ActionCard) => {
    const title = cardTitle(card).toLowerCase();
    return loggedTitles.has(title) && !justLoggedTitles.has(title);
  };

  const base = getActionCards(activeWindowName);
  const mayOffer = (card: ActionCard) => allowWork || !isWorkActivity(card.activityId, card.category) || justLoggedTitles.has(cardTitle(card).toLowerCase());
  const kept = base.filter((card) => !isLogged(card) && mayOffer(card));
  const stillNeeded = 3 - kept.length;
  if (stillNeeded <= 0) return kept.slice(0, 3);

  const usedActivityKeys = new Set(kept.map((card) => card.activityId ?? card.id));
  const alternatives = getActivityDiscoveryCards(activeWindowName, allowWork ? 12 : FULL_ACTIVITY_CATALOG.length, personalContext).filter((card) => {
    if (isLogged(card) || !mayOffer(card) || usedActivityKeys.has(card.activityId ?? card.id)) return false;
    const definition = card.activityId ? getActivityDefinition(card.activityId) : undefined;
    return (definition?.experience.immediateAction ?? 'LOG_NOW') !== 'PLAN';
  });

  return [...kept, ...alternatives.slice(0, stillNeeded)];
}

/** One confirmed Done, Skip, Skip all or Move that can still be undone. A newer one never removes an older one. */
interface UndoEntry {
  id: number;
  outcome: 'DONE' | 'SKIPPED' | 'MOVED';
  /** `successorId`: for a Move, the plan it created. */
  plans: { planId: string; title: string; successorId?: string }[];
  /** "Call Amma moved to 7:15 PM today." */
  said: string;
  /** Why the last Undo did not happen. `overlap`: it can, if the user accepts `other` at that time. `final`: it cannot. */
  issue?: { text: string; overlap?: boolean; final?: boolean; other?: UndoOtherPlan };
}

/** A plan or shared Moment that is still ahead and unresolved. */
function isUpcomingToday(item: HomeTimelineItem): boolean {
  return (item.kind === 'PLAN' || item.kind === 'MOMENT') && Date.parse(item.start) > Date.now() && item.metadata?.agendaStatus !== 'COMPLETED' && item.metadata?.agendaStatus !== 'SKIPPED' && item.metadata?.agendaStatus !== 'MOVED';
}

/** Where a plan is shown: the card for what is happening now, else its row (a hidden row cannot take focus). */
function visiblePlanElement(planId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-home-plan-now="plan:${planId}"]`)
    ?? document.querySelector<HTMLElement>(`[data-timeline-item-id="plan:${planId}"]:not([hidden])`);
}
/** Brings an opened panel fully into view above the dock; one taller than the screen starts at the top. */
function revealPanel(selector: string): void {
  setTimeout(() => {
    const panel = document.querySelector(selector)?.getBoundingClientRect();
    if (!panel || panel.height === 0) return;
    const margin = 12;
    const bottom = (document.querySelector('nav[aria-label="Primary"]')?.getBoundingClientRect().top ?? window.innerHeight) - margin;
    const by = panel.height > bottom - margin || panel.top < margin ? panel.top - margin : panel.bottom > bottom ? panel.bottom - bottom : 0;
    if (by !== 0) window.scrollBy(0, by);
  }, 0);
}
/** Moves focus only when it was lost with the control that had it, never away from where the user went. */
function focusIfLost(selector: string): void {
  if (!document.activeElement || document.activeElement === document.body) document.querySelector<HTMLElement>(selector)?.focus();
}
/** The suggestion's button becomes "Planned": focus follows it, unless the user has already moved on. */
function focusPlannedSuggestion(): void {
  setTimeout(() => focusIfLost('[data-home-green-light-planned]'), 50);
}
function yourDayElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-home-plan-now]') ?? document.querySelector<HTMLElement>('[data-home-timeline-region]');
}
function focusYourDay(): void {
  yourDayElement()?.focus();
}
/** After a Done, Skip or Undo: focus `find()`, and again if the update just made removes it (the card of the current
 * plan gives way to its row, or back). Over within a second, and never away from where the user went meanwhile: only
 * when focus is lost, or still where it was when the action began (`from`). */
function keepFocus(find: () => HTMLElement | null, from: Element | null): void {
  const lost = () => !document.activeElement || document.activeElement === document.body;
  setTimeout(() => { if (lost() || document.activeElement === from) find()?.focus(); }, 0);
  for (const ms of [80, 250, 700]) setTimeout(() => { if (lost()) find()?.focus(); }, ms);
}

const changeSaid = (outcome: UndoEntry['outcome'], plans: UndoEntry['plans']) => (plans.length === 1
  ? `${plans[0].title} ${outcome === 'DONE' ? 'marked done' : outcome === 'SKIPPED' ? 'skipped' : 'moved'}.`
  : `Skipped ${plans.length} missed activities.`);
const backInDay = (plans: UndoEntry['plans']) => (plans.length === 1 ? `${plans[0].title} is back in your day.` : `${plans.length} plans are back in your day.`);

export function HomeDashboard({
  userId,
  userName,
  energyScore,
  themeText,
  nextShift,
  currentWindow,
  activeWindowName = 'NEUTRAL',
  dayWindows,
  loggedActivitiesToday = [],
  dailyBriefing,
  dailyBriefingStatus,
  liveCommencementCaution,
  todayReflection,
  personalContext,
  onLogActivity,
  operations,
  onCheckActivity,
  onSubmitReflection,
  onNextShiftClick,
  focusTimelineKey,
  onPlanClick,
  onAskAuraSubmit,
  onPlanDay,
  onInsightsClick,
  onNotificationsClick,
  unreadUpdatesCount = 0,
  onPanchangClick,
  topMomentUpdate,
  onViewMomentUpdate,
  onViewMomentInvitation,
  onFindAnotherTimeForMoment,
  startingSoonReminders,
  onOpenReminder,
  myDayAgenda,
  myDayUnavailable = false,
  myDayLoading = false,
  workHours = null,
  onRetryMyDay,
  myDayStory,
  myDayReflection,
  myDayTomorrowPreview,
  myDayPendingActivities = [],
  timezone,
  currentMinuteOfDay,
  logEntries = [],
  onMyDayChanged,
  onGuidanceStale,
  onPlanCompleted,
  onOpenAgendaItem,
  onPlanTomorrow,
  onMuteDayBuilderGroup,
  dayBuilderEnabled,
  dayBuilderPriorities,
  dayBuilderPrioritiesPromptDismissed,
  onDayBuilderPrefsChange,
  guidance,
  onOpenBirthProfile,
  onTimingSearch,
  onExploreClick,
  onPlanWithPerson,
  onOpenMyPeople,
}: HomeDashboardProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  const effectiveTimezone = timezone ?? FALLBACK_HOME_TZ;

  const [askAuraIdeasOpen, setAskAuraIdeasOpen] = useSessionState(false);
  // HOME-INTENT-1 -- the real, controlled value of the "What would you
  // like to do?" input. Cleared the instant a submission is accepted so
  // a rapid repeated Enter/click reads an already-empty, non-submittable
  // value on any second firing within the same render.
  const [homeAskAuraInput, setHomeAskAuraInput] = useSessionState('');
  const handleHomeAskAuraSubmit = () => {
    const { shouldSubmit, text } = resolveHomeAskAuraSubmission(homeAskAuraInput);
    if (!shouldSubmit) return;
    // Submitting leaves Home: if the user stays to keep unsaved text, the question stays in the box too.
    requestLeave(() => {
      setHomeAskAuraInput('');
      onAskAuraSubmit?.(text);
    });
  };
  const [reflectionSaved, setReflectionSaved] = useSessionState(Boolean(todayReflection));
  const [isEditingReflection, setIsEditingReflection] = useSessionState(false);
  const [isSavingReflection, setIsSavingReflection] = useSessionState(false);
  const [reflectionError, setReflectionError] = useSessionState('');
  const [selectedReflection, setSelectedReflection] = useSessionState<'LOW' | 'MODERATE' | 'PEAK_FLOW' | null>(todayReflection?.outputLevel ?? null);
  const [showReflectionWhy, setShowReflectionWhy] = useSessionState(false);
  // Home UI V2 -- one expanded timeline item at a time (Why Aura), keyed by
  // HomeTimelineItem.id, generalizing the same single-expansion pattern
  // BestForYouSection.tsx already established for the section it replaces.
  const [expandedTimelineId, setExpandedTimelineId] = useSessionState<string | null>(null);
  // Home UI V2 -- Day Builder's own intent-setting UI is now reached from
  // Your Day's own empty state or its "+ Add something" toggle, never a
  // permanently-visible top-level module.
  const [showDayBuilder, setShowDayBuilder] = useSessionState(false);
  // Quick Capture V1 PR C -- the Home capture composer (open/closed) and its
  // transient confirmation. No Capture list lives on Home.
  const [captureOpen, setCaptureOpen] = useSessionState(false);
  const [captureConfirmed, setCaptureConfirmed] = useSessionState(false);
  useEffect(() => {
    if (!captureConfirmed) return;
    const timer = setTimeout(() => setCaptureConfirmed(false), 5000);
    return () => clearTimeout(timer);
  }, [captureConfirmed]);
  const [planningOpportunityId, setPlanningOpportunityId] = useSessionState<string | null>(null);
  const [opportunityError, setOpportunityError] = useSessionState('');
  // AURA-HOME-FIX-02 -- which opportunity the current error belongs to, so
  // the Daily Guidance suggestion's error renders beside it (not under the
  // Right Now spotlight) and vice versa.
  const [opportunityErrorItemId, setOpportunityErrorItemId] = useSessionState<string | null>(() => null);
  // AURA-HOME-FIX-02 -- the evaluated suggestion this Home visit already
  // planned (so it shows as planned instead of offering "Plan this" again).
  const [plannedGreenLightId, setPlannedGreenLightId] = useSessionState<string | null>(() => null);
  // AURA-HPG5-V2-I3 (I3-B) -- a Home "Plan" refused at save time (409
  // PLAN_OVERLAP: another plan now overlaps it). Holds the EXACT refused
  // save (candidate + duration + options) so "Save anyway" re-sends it with
  // only the overlap policy changed, and which surface was tapped so the
  // panel renders beside that action.
  const [homeOverlap, setHomeOverlap] = useSessionState<{
    itemId: string;
    itemStart: string;
    source: 'SPOTLIGHT' | 'TIMELINE' | 'GUIDANCE';
    candidate: TimingCandidate;
    durationMinutes: number;
    options: { activityId: string; clientRequestId: string };
    activityTitle: string;
    conflict: PlanOverlapConflictView | null;
    proposed: { title: string; plannedStartAt: string; plannedEndAt: string };
  } | null>(null);
  const homeOverlapHeadingRef = useRef<HTMLDivElement | null>(null);
  // Synchronous in-flight guard: the state flag only takes effect after a
  // re-render, so two taps in one React batch could otherwise both save.
  const planningOpportunityRef = useRef(false);
  // AURA-HPG5-V2-I3 -- set to 'SPOTLIGHT' by a capture-phase click on the
  // Right Now Plan button; read once and reset by handlePlanOpportunity.
  const planSourceRef = useRef<'SPOTLIGHT' | 'TIMELINE' | 'GUIDANCE'>('TIMELINE');

  // Cross-tab handoff target for focusTimelineKey above -- same
  // requestAnimationFrame + scrollIntoView convention PlanWithAuraView's
  // own focusMomentsKey/focusPlansKey effects already use.
  useEffect(() => {
    if (!focusTimelineKey) return;
    requestAnimationFrame(() => {
      const timelineRegion = document.querySelector<HTMLElement>('[data-home-timeline-region]');
      timelineRegion?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      timelineRegion?.focus({ preventScroll: true });
    });
  }, [focusTimelineKey]);

  useEffect(() => {
    setReflectionSaved(Boolean(todayReflection));
    setSelectedReflection(todayReflection?.outputLevel ?? null);
    setIsEditingReflection(false);
    setReflectionError('');
  }, [todayReflection?.outputLevel]);

  // PANCH-OVERLAP-01-I1 -- `activeWindowName`/`activeType` come from the
  // client's own getActiveWindow() call (page.tsx), which is DELIBERATELY
  // unchanged (array-order first-match remains correct for briefingState's
  // UPCOMING/ACTIVE/COMPLETED transitions -- see windows.ts's own doc
  // comment). That means it still reports 'ABHIJIT' -- never the
  // overlapping caution type -- on every weekday where they coincide (a
  // geometric certainty, not a rare edge case; see issue #331), so
  // getWindowTone()'s own 'RAHU'/'YAMA' text match below can never catch
  // this case on its own: getWindowTone() itself, and the score it's
  // called with, are UNCHANGED (no scoring/ranking-model edit) -- this is a
  // presentation-only override of the rendered label/pill/color/
  // description at this one call site, using the SAME commencementCaution
  // signal the Green Light/Next Action copy above already uses, so Right
  // Now's hero visual framing can't keep claiming "Best Time"/green while
  // the text underneath it (once rendered) says a caution also applies.
  // PANCH-OVERLAP-01-I1-F2 -- `cautionAppliesNow` (and every other "is a
  // caution genuinely active right now" claim below) now reads EXCLUSIVELY
  // from `liveCommencementCaution`, the live client-side value computed in
  // page.tsx from the SAME windows/currentMinuteOfDay activeWindowName
  // already uses -- never from dailyBriefing.commencementCaution.activeNow,
  // a server snapshot that only updates on a successful, scheduled
  // refetch. Confirmed regression this fixes: that refetch schedule only
  // covers peak-overlapping cautions, so a STANDALONE caution (no Abhijit
  // overlap) could end with nothing left to ever refresh the snapshot --
  // Home then kept showing it as active for the rest of the day (85 to
  // 636 minutes, reproduced on real calendar fixtures).
  const cautionAppliesNow = Boolean(liveCommencementCaution?.activeNow);
  const cautionAppliesToPeakWindow = Boolean(
    dailyBriefing &&
      (dailyBriefing.briefingState === 'ACTIVE'
        ? liveCommencementCaution?.activeNow
        : dailyBriefing.commencementCaution?.overlapsPeakWindow)
  );
  // PANCH-OVERLAP-01-I1-F1/-F2 -- two DIFFERENT lists, never interchangeable:
  // `activeCautionWindowNames` (LIVE -- which caution(s) genuinely contain
  // the current minute, i.e. what `cautionAppliesNow` itself was computed
  // from) is the ONLY correct source for any "also active/applies right
  // now" text. `cautionWindowNames` (static -- which caution(s) overlap
  // peakWindow's span TODAY, independent of the current minute) is only
  // correct for the UPCOMING "overlaps part of this window" framing,
  // before the window has even started, and for page.tsx's own refresh-
  // scheduling loop. Using the static list (F1) or a server-snapshot-
  // derived dynamic list (F2) for "active now" text was each, in turn, a
  // confirmed defect (e.g. naming an already-ended Rahu Kalam while Yama
  // was the window actually active; or continuing to name a standalone
  // caution as active after it had genuinely ended because no refetch
  // ever fired to clear it).
  const activeCautionWindowNames = liveCommencementCaution?.activeCautionWindows.map((w) => w.name).join(' and ') ?? '';
  const activeCautionCount = liveCommencementCaution?.activeCautionWindows.length ?? 0;
  // AURA-HOME-FIX-02 (D3) -- every caution overlapping the peak window, with
  // its overlap length and partial/full coverage (shared helper output).
  const peakCautionOverlapText = formatCautionOverlapList(
    (dailyBriefing?.commencementCaution?.cautionWindows ?? []).map((w) => ({ label: w.name, coverage: w.coverage ?? 'PARTIAL', minutes: w.overlapMinutes ?? 0 }))
  );
  const baseTone = getWindowTone(energyScore, activeWindowName);
  // AURA-UX-02-I2 (A) -- "also" only when the caution period overlaps a DIFFERENT current window.
  const cautionIsMainWindow = (liveCommencementCaution?.activeCautionWindows ?? []).some((w) => panchangKey(w.windowType) === panchangKey(activeWindowName) || panchangKey(w.name) === panchangKey(activeWindowName));
  const tone = cautionAppliesNow
    ? {
        ...baseTone,
        label: 'Use Caution',
        pill: 'Caution',
        color: '#fb6b6b',
        description: cautionIsMainWindow
          ? 'Fine for routine, low-stakes tasks; hold off starting anything important.'
          : `${activeCautionWindowNames || 'A caution period'} also ${activeCautionCount > 1 ? 'overlap' : 'overlaps'} right now. Fine for routine, low-stakes tasks; hold off starting anything important.`,
      }
    : baseTone;
  // PANCH-OVERLAP-01-I1-F1 -- the hero headline (rendered just below, in the
  // Right Now card) called getHeroHeadline(activeWindowName) unconditionally
  // before this fix, so it could still say something like "Strong time for
  // important work" directly above this same tone pill/description once
  // cautionAppliesNow flips it to "Caution" -- confirmed reproducible, a
  // direct above-the-fold contradiction. Overriding only the HEADLINE
  // STRING here, never activeWindowName/getActiveWindow/energyScore/
  // getWindowTone's own color logic (unchanged) -- this is presentation-
  // only, and PD-02: it still never implies a low-stakes activity is
  // prohibited or that ongoing work must stop, it just stops claiming an
  // unqualified "favorable, start now" headline while a caution is active.
  const heroHeadline = cautionAppliesNow
    ? activeCautionWindowNames ? `Caution: ${activeCautionWindowNames}` : 'Caution period active'
    : homeDaypart(new Date(), effectiveTimezone, workHours) === 'evening' && getHeroHeadline(activeWindowName) === NEUTRAL_HEADLINE
      ? 'Ease into the evening'
      : getHeroHeadline(activeWindowName);
  const currentWindowLabel = dailyBriefing?.briefingState === 'ACTIVE'
    ? dailyBriefing.peakWindow.name
    : formatWindowName(currentWindow?.name ?? activeWindowName);
  // Finding C (AURA HOME IA V2 FOLLOW-UP FIXES): currentWindow.startTime is
  // null while in a Neutral gap (no active named window) -- previously this
  // templated straight into "{startTime} - {endTime}" using the literal
  // string 'Current' as a fake start time, producing labels like
  // "Current - 4:31 AM" that read as "it is currently 4:31 AM" when it was
  // actually evening. A gap now gets its own honest sentence naming
  // `endTime` as the next window's boundary, not "now" -- and calls out
  // explicitly when that boundary is tomorrow's clock, not today's.
  // The window's name is left out only when the headline just said it; its times are never shown unnamed.
  const currentLabelIsHeadline = cautionAppliesNow && (liveCommencementCaution?.activeCautionWindows ?? []).some((w) => panchangKey(w.name) === panchangKey(currentWindowLabel));
  const currentTimeRange = dailyBriefing?.briefingState === 'ACTIVE'
    ? `${dailyBriefing.peakWindow.startTime} – ${dailyBriefing.peakWindow.endTime}`
    : currentWindow
      ? currentWindow.startTime !== null
        ? `${currentWindow.startTime} – ${currentWindow.endTime}`
        : `Open until ${currentWindow.endTime}${currentWindow.boundaryIsTomorrow ? ' tomorrow' : ''}`
      : nextShift.startTime
        ? `Next shift ${nextShift.startTime}`
        : 'No upcoming timing change';
  const remainingText = currentWindow ? `${currentWindow.timeRemaining} left` : nextShift.startsIn ?? '';

  const [justLoggedTitles, setJustLoggedTitles] = useSessionState<Set<string>>(() => new Set());
  const handleCardLogged = (title: string) => {
    setJustLoggedTitles((prev) => new Set(prev).add(title.trim().toLowerCase()));
  };

  // AURA-UX-02-I2 -- whether Home may volunteer work now. Not re-decided while the general activity is in use, so
  // the activity never changes under an open duration picker or a save.
  const generalBusyRef = useRef(false);
  const dayFirstRef = useRef(true);
  const [generalInUse, setGeneralInUse] = useSessionState(false);
  // null: folded behind a personal suggestion, open without one; a tap decides from then on.
  const [generalOpen, setGeneralOpen] = useSessionState<boolean | null>(null);
  const reportGeneralBusy = useCallback((busy: boolean) => { generalBusyRef.current = busy; setGeneralInUse(busy); if (busy) setGeneralOpen(true); }, [setGeneralInUse, setGeneralOpen]);
  const allowWorkRef = useRef(true);
  if (!generalBusyRef.current) allowWorkRef.current = mayVolunteerWorkAt(new Date(), effectiveTimezone, workHours, hasWorkPriority(dayBuilderPriorities));
  const allowWork = allowWorkRef.current;
  const goodRightNow = useMemo(
    () => selectGoodRightNowCards(activeWindowName, loggedActivitiesToday, justLoggedTitles, personalContext, allowWork),
    [activeWindowName, loggedActivitiesToday, justLoggedTitles, personalContext, allowWork]
  );

  const guidanceState: GuidanceUiState = guidance ?? { status: 'loading' };
  const readyGuidance = guidanceState.status === 'READY' ? guidanceState : null;

  // Home UI V2 -- the canonical timeline projection. Every input here is
  // already fetched/computed elsewhere (page.tsx); this useMemo performs
  // NO joining/deduplication/ranking/sorting of its own -- buildHomeTimeline
  // owns all of that. dayWindows is only field-adapted (name->label), never
  // recomputed.
  const timelineWindows: HomeTimelineContextWindow[] = useMemo(
    () => (dayWindows ?? []).map((w) => ({ label: w.name, startMinute: w.startMinute, endMinute: w.endMinute, type: panchangKey(w.name) === panchangKey('GULIKA') ? 'friction' as const : w.type as HomeTimelineContextWindow['type'] })),
    [dayWindows]
  );

  // Daily Experience V1 PR B -- plans the server has confirmed as logged from
  // Home, overlaid on the composed timeline until the authoritative agenda
  // refresh catches up (or if it fails).
  // Daily Experience V1 PR C2 -- generalized to both confirmed outcomes: Done
  // (COMPLETED) and Skip (SKIPPED). One map, keyed by plan id, never a generic
  // "resolved" state: presentation keeps the outcome distinct.
  const [executionFacts, setExecutionFacts] = useSessionState<ReadonlyMap<string, ExecutionOutcome>>(new Map());
  // AURA-UX-02-I2 -- plans whose Done or Skip the server CONFIRMED undone, until the refreshed agenda shows it too.
  const [restoredPlanIds, setRestoredPlanIds] = useSessionState<ReadonlySet<string>>(new Set());
  // Every confirmed Done, Skip, Skip all and Move of this visit that can still be undone, oldest first.
  const [undos, setUndos] = useSessionState<readonly UndoEntry[]>([]);
  const undoEntryId = useRef(0);
  // What the last Undo did, until the next change.
  const [undoSaid, setUndoSaid] = useSessionState<string | null>(null);
  const [earlierUndosOpen, setEarlierUndosOpen] = useSessionState(false);
  const [undoBusy, setUndoBusy] = useSessionState(false);
  // Plans whose Undo got no clear answer (or was refused because they changed): the next agenda decides what they are.
  const unsettledUndo = useRef(new Set<string>());
  // Plans an undone Move removed, until the refreshed agenda no longer has them.
  const [removedPlanIds, setRemovedPlanIds] = useSessionState<ReadonlySet<string>>(new Set());
  // One shared execution guard per plan: Done and Skip can never race each other from this client.
  const planExecutor = useRef(createPlanExecutor(apiFetch));
  const opportunityIdentities = useRef(new PlanSaveIdentities('home-opportunity'));
  // Per-plan in-flight ids and a plan-owned error: A's saving state / error never leak onto B.
  const [completingPlanIds, setCompletingPlanIds] = useSessionState<ReadonlySet<string>>(new Set());
  const [skippingPlanIds, setSkippingPlanIds] = useSessionState<ReadonlySet<string>>(new Set());
  const [completeError, setCompleteError] = useSessionState<CompletionError | null>(null);
  const [skipError, setSkipError] = useSessionState<CompletionError | null>(null);
  // HPG4-2 -- "Skip all missed": a synchronous ref (mirroring the executor's
  // own inFlight-Set idiom, and recomposition's acceptInFlight boolean)
  // guards against a same-tick double click that React state alone could
  // not catch; the paired state value only drives the button's own label.
  const skipAllMissedRunningRef = useRef(false);
  const [skipAllMissedBusy, setSkipAllMissedBusy] = useSessionState(false);
  const [skipAllConfirming, setSkipAllConfirming] = useSessionState(false);
  const [reviewAllMissed, setReviewAllMissed] = useSessionState(false);
  const [adjustDayOpen, setAdjustDayOpen] = useSessionState(false);
  // A confirmed log outlives the card that made it: wherever that activity is shown next in the same window, it
  // still reads "Logged at", never a fresh Start now.
  const [generalLogged, setGeneralLogged] = useSessionState<{ key: string; at: string } | null>(null);
  const [skipAllMissedNotice, setSkipAllMissedNotice] = useSessionState<{ succeeded: number; failed: number; unconfirmed?: number; notSent?: number } | null>(null);
  // Daily Experience V1 PR D3 -- Move. A confirmed Move is recorded as A -> MOVED in the
  // same execution-fact map (so Right Now, the reminder filter and the next-item filter
  // treat A as resolved) PLUS the confirmed successor B, so the day is right even if
  // every refresh fails. Nothing here knows about linked sources or HabitLogs.
  const [confirmedSuccessors, setConfirmedSuccessors] = useSessionState<ReadonlyMap<string, PlannedActivity>>(new Map());
  useEffect(() => {
    if (!myDayAgenda) return;
    setRemovedPlanIds((current) => {
      const still = new Set([...current].filter((id) => myDayAgenda.items.some((item) => item.id === `plan:${id}`)));
      return still.size === current.size ? current : still;
    });
    if (unsettledUndo.current.size === 0) return;
    const ids = new Set(unsettledUndo.current);
    unsettledUndo.current.clear();
    setExecutionFacts((current) => new Map([...current].filter(([id]) => !ids.has(id))));
    setConfirmedSuccessors((current) => new Map([...current].filter(([id]) => !ids.has(id))));
    const isBack = (planId: string) => ids.has(planId) && myDayAgenda.items.some((item) => item.id === `plan:${planId}` && !['COMPLETED', 'SKIPPED', 'MOVED'].includes(item.status));
    const back = undos.filter((entry) => entry.issue && entry.plans.every((plan) => isBack(plan.planId)));
    if (back.length === 0) return;
    setUndos((current) => current.filter((entry) => !back.some((done) => done.id === entry.id)));
    setUndoSaid(backInDay(back[back.length - 1].plans));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myDayAgenda]);
  const [movePickerFor, setMovePickerFor] = useSessionState<string | null>(null);
  const [moveSelection, setMoveSelection] = useSessionState<MoveSelection>({ day: 'TODAY', time: '09:00' });
  const [movingPlanIds, setMovingPlanIds] = useSessionState<ReadonlySet<string>>(new Set());
  const [moveError, setMoveError] = useSessionState<CompletionError | null>(null);
  const moveDayRef = useRef<HTMLSelectElement>(null);
  // What the chosen time would meet (read-only; keyed by that time), and a Move refused because another plan is there.
  const [movePreview, setMovePreview] = useSessionState<{ key: string; found: MovePreview | null } | null>(null);
  const [moveOverlap, setMoveOverlap] = useSessionState<{ planId: string; newStartAt: string; conflict: PlanOverlapConflictView | null } | null>(null);
  const moveOverlapHeadingRef = useRef<HTMLDivElement>(null);

  // Remaining-Day Recomposition V1 PR F4 -- an explicit, user-requested proposal. The store (lib/homeRecomposition.ts)
  // owns the state machine and the async races; Home only mirrors its state and supplies the projection/reconcile seams.
  // F2 decides, F3 validates + commits, Home explains and lets the user act: nothing here schedules anything.
  const onPlanCompletedRef = useRef(onPlanCompleted);
  onPlanCompletedRef.current = onPlanCompleted;
  // Read fresh on every render (the store below is created once, so its own closures cannot see later renders' state).
  const mutationInFlightRef = useRef(false);
  mutationInFlightRef.current = undoBusy || completingPlanIds.size > 0 || skippingPlanIds.size > 0 || movingPlanIds.size > 0;
  const recompositionStoreRef = useRef<RecompositionStore | null>(null);
  if (recompositionStoreRef.current === null) {
    recompositionStoreRef.current = createRecompositionStore({
      fetchImpl: (...args) => apiFetch(...args),
      // ONE batched transition for the whole confirmed batch: every source resolves and every successor appears together.
      applyConfirmedMoves: (moves: ConfirmedMove[]) => {
        setExecutionFacts((current) => withMovedSources(current, moves));
        setConfirmedSuccessors((current) => withConfirmedMoves(current, moves));
      },
      // Best-effort reconciliation only -- NEVER evidence that a specific F3 acceptance committed. Home's own agenda
      // carries no lineage back to a signed proposal, so an unknown accept outcome is resolved by retrying the SAME
      // token through F3 (state-idempotent: ALREADY_ACCEPTED if it already landed), never by inferring from refreshed
      // Home state.
      reconcile: async () => {
        await onPlanCompletedRef.current?.();
      },
      isMutationInFlight: () => mutationInFlightRef.current,
    });
  }
  const recompositionStore = recompositionStoreRef.current;
  const [recomposition, setRecomposition] = useSessionState(initialRecompositionState);
  useEffect(() => {
    const detach = recompositionStore.attach();
    const unsubscribe = recompositionStore.subscribe(setRecomposition);
    setRecomposition(recompositionStore.getState());
    return () => {
      unsubscribe();
      detach(); // leaving Home destroys the proposal: nothing is persisted, returning needs a fresh request
    };
  }, [recompositionStore]);
  // A proposal never survives a local-day rollover.
  const agendaLocalDate = myDayAgenda?.localDate;
  useEffect(() => {
    recompositionStore.reset();
  }, [recompositionStore, agendaLocalDate]);
  const recompositionAccepting = recomposition.phase === 'ACCEPTING';
  // Focus follows the card's own transitions (never a successor, never a scroll jump): the heading when a proposal/status
  // appears or changes, the success status after a batch acceptance -- but ONLY while focus is still owned by the
  // recomposition interaction (the entry button that started it, or the card itself). If the user has since focused
  // something else -- typed into Quick Capture, opened another Home control -- an arriving proposal/status must never
  // steal that focus back: a plain activeElement check at the moment of focusing is enough here (no need for
  // homeSuccessorFocus's fuller epoch/cancel machinery, which exists for a bounded DOM-polling wait this doesn't have).
  const previousRecomposition = useRef(initialRecompositionState);
  useEffect(() => {
    const keyOf = (state: typeof recomposition) => (state.phase === 'IDLE' ? `IDLE:${state.updated}` : state.phase);
    const changed = keyOf(previousRecomposition.current) !== keyOf(recomposition);
    previousRecomposition.current = recomposition;
    if (!changed) return;
    const selector = recomposition.phase === 'IDLE' ? (recomposition.updated ? '[data-recomposition-status]' : null) : '[data-recomposition-heading]';
    if (!selector) return;
    setTimeout(() => {
      const active = document.activeElement;
      const focusOwnedByRecomposition = !active || active === document.body || active.id === 'home-recomposition-entry' || !!active.closest('[data-recomposition-card]');
      if (!focusOwnedByRecomposition) return;
      document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
      revealPanel('[data-recomposition-card]');
    }, 0);
  }, [recomposition]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const agendaForHome = useMemo(() => withoutRemovedPlans(applyConfirmedSuccessors(myDayAgenda ?? null, confirmedSuccessors, new Date()), removedPlanIds), [myDayAgenda, confirmedSuccessors, removedPlanIds, currentMinuteOfDay]);

  const composedTimeline: HomeTimelineItem[] = useMemo(
    () =>
      buildHomeTimeline({
        agenda: agendaForHome,
        guidance: readyGuidance?.guidance ?? null,
        selectedActivities: readyGuidance?.selectedActivities,
        timelineWindows,
        currentMinuteOfDay,
        timezone: effectiveTimezone,
      }),
    [agendaForHome, readyGuidance, timelineWindows, currentMinuteOfDay, effectiveTimezone]
  );
  // Daily Experience V1 PR E -- an elapsed, unresolved plan reads as MISSED against the live clock (same rule as the agenda's own derivation); confirmed execution facts are overlaid AFTER, so a stale MISSED never beats a server-confirmed outcome.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const homeTimeline: HomeTimelineItem[] = useMemo(() => hideMovedTimelineItems(overlayExecutionFacts(overlayElapsedMissed(overlayRestoredPlans(composedTimeline, restoredPlanIds, new Date()), new Date()), executionFacts)), [composedTimeline, restoredPlanIds, executionFacts, currentMinuteOfDay]);
  useEffect(() => {
    // The agenda has caught up (or the plan left the day): its own status is the truth again.
    setRestoredPlanIds((current) => {
      const still = new Set([...current].filter((id) => composedTimeline.some((item) => item.id === `plan:${id}` && isResolvedOutcome(item))));
      return still.size === current.size ? current : still;
    });
  }, [composedTimeline, setRestoredPlanIds]);

  // Home UI V2 -- Why Aura lines, resolved once here (never inside
  // HomeTimeline itself) by matching each annotated item back to its
  // ORIGINAL DailyGuidanceRecommendation via `rank` -- rank is unique
  // within one DailyGuidanceContext.recommendations array by construction,
  // so this is a safe, deterministic identity match, never a title/family
  // guess (see this PR's own pre-PR review §30). An item with no rank (an
  // unannotated Plan, a Moment, a completed activity, context) never gets
  // an entry here -- Why fails closed, never shows for the wrong item.
  const explanationsById = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (!readyGuidance) return map;
    for (const item of homeTimeline) {
      if (item.rank === undefined) continue;
      if (item.source !== 'PLAN' && item.source !== 'DAY_BUILDER_INTENTION') continue;
      const recommendation = readyGuidance.guidance.recommendations.find((r: DailyGuidanceRecommendation) => r.rank === item.rank);
      if (!recommendation) continue;
      const lines = buildWhyAuraExplanation(recommendation, item.source, item.metadata?.behavioralAffinity).lines;
      if (lines.length > 0) map[item.id] = lines;
    }
    return map;
  }, [homeTimeline, readyGuidance]);

  // Home UI V2 -- the current-guidance spotlight (architecture audit §9):
  // a preview of the SAME canonical timeline object, never a second
  // recommendation source.
  //
  // AURA HOME IA V2 FOLLOW-UP FIXES, Finding E: rank===1 alone used to be
  // treated as "the best option right now" regardless of whether it was
  // already a committed Plan -- selectRightNowState (rightNowSelection.ts)
  // still only ever looks at the SAME single rank-1 item, but reinterprets
  // its own source/agendaStatus/isCurrent into the correct one of four
  // states (ACTIVE_PLAN/IMMINENT_PLAN/OPPORTUNITY/CONTEXT_OPEN) -- see that
  // module's own doc comment for the full contract. PLANNED != RECOMMENDED
  // OPTION.
  // Right Now is decided from ABSOLUTE instants against the current instant.
  // `currentMinuteOfDay` is the per-minute clock tick this component already
  // receives; listing it as a dependency re-evaluates "now" every minute, so
  // future -> imminent -> active -> past happens on a mounted Home without
  // refetching the agenda.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  // AURA-HOME-FIX-02 (H2) -- Right Now only offers an Opportunity close to the
  // start it was evaluated for (rightNowSelection.ts withoutStaleOpportunities);
  // an Opportunity whose start has passed the grace triggers ONE fresh guidance
  // request (per item AND evaluated start, so a re-evaluated intention that
  // goes stale again is re-searched once more) so the engine re-evaluates from now.
  const rightNowNow = new Date();
  const staleNowOpportunityIds = homeTimeline
    .filter((item) => item.kind === 'OPPORTUNITY' && item.end && Date.parse(item.end) >= rightNowNow.getTime() && isStaleOpportunity(item, rightNowNow))
    .map((item) => `${item.id}@${item.start}`)
    .join('|');
  const rightNowState = useMemo(() => selectRightNowState(withoutStaleOpportunities(homeTimeline, new Date()), new Date()), [homeTimeline, currentMinuteOfDay]);
  const staleGuidanceRequestedFor = useRef('');
  useEffect(() => {
    if (!staleNowOpportunityIds || staleGuidanceRequestedFor.current === staleNowOpportunityIds) return;
    staleGuidanceRequestedFor.current = staleNowOpportunityIds;
    onGuidanceStale?.();
  }, [staleNowOpportunityIds, onGuidanceStale]);
  const spotlightItem = rightNowState.kind !== 'CONTEXT_OPEN' ? rightNowState.item : undefined;
  // AURA-UX-02-I2 -- a plan that is happening or about to start is shown in Your Day, never in Right Now.
  const planNow = rightNowState.kind === 'ACTIVE_PLAN' || rightNowState.kind === 'IMMINENT_PLAN' ? spotlightItem : undefined;
  const completablePlanIdNow = completablePlanId(rightNowState);
  const skippablePlanIdNow = skippablePlanId(rightNowState);
  const moveablePlanIdNow = moveablePlanId(rightNowState);

  // HOME-RHYTHM-01-I1-F2 -- independent client-side Green Light eligibility
  // guard. `dailyBriefing.briefingState` alone is NOT trusted as proof the
  // peak window is still current: packages/panchang/src/windows.ts's
  // getActiveWindow() treats `endMinutes` as INCLUSIVE, so a server response
  // computed anywhere during that final minute (including a stale/delayed
  // one that started before the window truly ended but resolves after) can
  // legitimately say `briefingState: 'ACTIVE'` even though real wall-clock
  // time has already passed the window's true end. This hook derives
  // eligibility from `peakWindow.endTimestamp` (the real producer timestamp,
  // confirmed computed via localInstantForMinute -- always a :00.000-aligned
  // instant for the START of that inclusive final minute) plus a 60-second
  // (one-minute) correction to land on the first EXCLUSIVE instant, and
  // compares it directly against the client's own clock -- never the
  // server's state label. This is the same correction page.tsx's refresh
  // timer below now applies when scheduling its own re-fetch; the two are
  // independent defenses (one decides WHEN to re-fetch, this one decides
  // WHETHER to currently render, and holds even if the re-fetch is late,
  // fails, or returns a stale 'ACTIVE' body).
  const greenLightExpiryMs = useMemo(() => {
    const iso = dailyBriefing?.peakWindow?.endTimestamp;
    if (!iso) return null;
    const end = new Date(iso).getTime();
    return Number.isFinite(end) ? end + 60_000 : null;
  }, [dailyBriefing?.peakWindow?.endTimestamp]);
  const [greenLightExpired, setGreenLightExpired] = useSessionState(
    () => greenLightExpiryMs !== null && Date.now() >= greenLightExpiryMs
  );
  useEffect(() => {
    if (greenLightExpiryMs === null) {
      setGreenLightExpired(false);
      return undefined;
    }
    const checkNow = () => {
      const expired = Date.now() >= greenLightExpiryMs;
      setGreenLightExpired(expired);
      return expired;
    };
    if (checkNow()) return undefined;
    // Bounded: exactly one timer, re-derived whenever greenLightExpiryMs
    // itself changes (a fresh briefing arrived) and cleared on unmount --
    // never continuous polling. The visibility listener exists because a
    // backgrounded tab's JS timers are commonly throttled/suspended by the
    // browser, so resuming the tab re-checks immediately against the real
    // clock rather than waiting for a possibly-delayed timer to fire.
    const timer = setTimeout(checkNow, greenLightExpiryMs - Date.now());
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') checkNow();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [greenLightExpiryMs]);

  // HOME-RHYTHM-01-I1-F3 -- nextAction has FOUR distinct state-dependent
  // variants from buildNextAction() (dailyAssistant.ts): UPCOMING's
  // "Prepare X for the peak window" (forward-looking, not an immediacy
  // claim), ACTIVE's "Do your highest-value X now." (peak-specific,
  // immediate -- the ONLY variant that asserts the peak is current right
  // now), the nextWindow-present fallback "Shift to Y at Z" (refers to a
  // DIFFERENT, later window's own start time -- not invalidated by the
  // peak's own expiry, and self-correcting since nextWindow.startTimestamp
  // is already one of the two candidates page.tsx's refresh timer below
  // schedules against), and the final "Today's key windows are complete..."
  // fallback (general, not time-sensitive, always accurate once genuinely
  // COMPLETED with no nextWindow). Only the ACTIVE variant is reachable via
  // the exact F2 clock-skew defect (a stale response landing just inside
  // the server's still-inclusive final minute, after which no further
  // timer may be scheduled) -- so this reuses the SAME greenLightExpired
  // calculation (never a second, independently-drifting one) and narrows
  // suppression to specifically `briefingState === 'ACTIVE'`, never
  // touching UPCOMING/nextWindow/general text, which are not evidence of
  // anything wrong on their own.
  const nextActionExpired = dailyBriefing?.briefingState === 'ACTIVE' && greenLightExpired;

  // `origin` only chooses where focus lands afterwards (Right Now region vs the resolved Timeline row); the lifecycle path is identical.
  const focusTimelineRow = (planId: string, from: Element | null) => keepFocus(() => visiblePlanElement(planId) ?? document.querySelector<HTMLElement>('[data-home-timeline-region]'), from);
  // AURA-PLAN-WRITE-01 -- after an UNCONFIRMED Plan write: the existing read-only Home refresh (GET only,
  // last-known-good on failure, lib/homeRefresh.ts) shows what the server actually holds. Never a write.
  const reconcileAfterUnconfirmed = async () => {
    try {
      await onPlanCompleted?.();
    } catch {
      // last valid Home stays
    }
  };
  const titleOf = (planId: string) => homeTimeline.find((item) => item.id === `plan:${planId}`)?.title ?? 'That plan';
  // A new change is offered with its own Undo; the earlier ones stay, except for a plan that just changed again.
  const offerUndo = (outcome: UndoEntry['outcome'], plans: UndoEntry['plans'], said: string) => {
    const id = ++undoEntryId.current;
    const again = new Set(plans.map((plan) => plan.planId));
    setRestoredPlanIds((current) => new Set([...current].filter((id) => !again.has(id))));
    setSkipAllMissedNotice(null);
    setUndoSaid(null);
    setUndos((current) => [...current.map((entry) => ({ ...entry, plans: entry.plans.filter((plan) => !again.has(plan.planId)) })).filter((entry) => entry.plans.length > 0), { id, outcome, plans, said }]);
  };
  const undoRefusal = (title: string, code: string | null, other: UndoOtherPlan | null): NonNullable<UndoEntry['issue']> => {
    const at = other ? `“${other.title}” (${formatPlanOverlapTime(other, effectiveTimezone)})` : 'another plan';
    switch (code) {
      case 'SLOT_TAKEN':
        return { text: `${title}'s time now overlaps ${at}. Other plans may overlap it too: undoing anyway accepts all of them.`, overlap: true, ...(other ? { other } : {}) };
      case 'REPLANNED':
        return { text: `${title} has been planned again since: ${at}. Bringing this one back would plan it twice, so it stays as it is.`, final: true, ...(other ? { other } : {}) };
      case 'GOAL_WEEK_FULL':
        return { text: `This week's sessions for ${title} are all planned already. Skip or move one, then undo this.` };
      case 'GOAL_DAY_FULL':
        return { text: `${title} is planned once a day, and that day has another one now. Skip or move it, then undo this.` };
      case 'GOAL_UNCLEAR':
        return { text: `Aura can't confirm that ${title} still fits its goal, so it stays as it is.`, final: true };
      case 'TOO_OLD':
        return { text: `${title} was changed too long ago to undo.`, final: true };
      default:
        return { text: `Aura can't undo this now: ${title}, or what it was for, has changed since. It stays as it is.` };
    }
  };
  // Undo is its own server write (POST /api/plans/[id]/undo): never optimistic, never retried. The server reverses
  // everything that change wrote together, or refuses and says why; Home's refresh then shows the result.
  const handleUndo = async (entry: UndoEntry, allowOverlap = false) => {
    const from = document.activeElement;
    if (undoBusy || recompositionStore.isAccepting()) return;
    setUndoBusy(true);
    const newestAtStart = undoEntryId.current;
    const restored: UndoEntry['plans'] = [];
    const left: UndoEntry['plans'] = [];
    let issue: UndoEntry['issue'];
    // A plan that can no longer be restored gets its own line, so it never takes the Undo of the others away.
    const settled: UndoEntry[] = [];
    for (const plan of entry.plans) {
      const result = await planExecutor.current.undo(plan.planId, { outcome: entry.outcome, successorId: plan.successorId, allowOverlap });
      if (result.status === 'RESTORED') { restored.push(plan); continue; }
      if (result.status === 'STALE') { setUndoBusy(false); return; }
      const refused = result.status === 'REFUSED' ? undoRefusal(plan.title, result.code, result.other) : null;
      // Still skipped, done or moved for certain in the named cases; otherwise the next agenda says.
      if (!refused?.overlap && !(result.status === 'REFUSED' && ['REPLANNED', 'GOAL_WEEK_FULL', 'GOAL_DAY_FULL', 'GOAL_UNCLEAR', 'TOO_OLD'].includes(result.code ?? ''))) unsettledUndo.current.add(plan.planId);
      if (refused?.final && entry.plans.length > 1) {
        settled.push({ id: ++undoEntryId.current, outcome: entry.outcome, plans: [plan], said: changeSaid(entry.outcome, [plan]), issue: refused });
        continue;
      }
      left.push(plan);
      issue ??= refused ?? { text: result.status === 'BUSY' ? 'That plan is still being saved. Try again in a moment.' : planWriteMessage(result.status === 'NOT_SENT' ? 'not_dispatched' : 'unconfirmed', 'undone', '')! };
    }
    setUndoBusy(false);
    if (restored.length > 0) {
      const ids = new Set(restored.map((plan) => plan.planId));
      setExecutionFacts((current) => new Map([...current].filter(([id]) => !ids.has(id))));
      setConfirmedSuccessors((current) => new Map([...current].filter(([id]) => !ids.has(id))));
      setRemovedPlanIds((current) => new Set([...current, ...restored.flatMap((plan) => plan.successorId ?? [])]));
      setRestoredPlanIds((current) => new Set([...current, ...ids]));
      setSkipAllMissedNotice(null);
      recompositionStore.invalidate();
      // A restored plan whose time has passed is a missed plan again: keep it in view.
      setReviewAllMissed(true);
      // A change made meanwhile stays in front, with its own Undo.
      if (left.length === 0 && settled.length === 0 && undoEntryId.current === newestAtStart) setUndoSaid(backInDay(restored));
    }
    setUndos((current) => current.flatMap((each) => (each.id !== entry.id ? [each] : [...settled, ...(left.length > 0 ? [{ ...each, plans: left, issue, said: left.length < each.plans.length ? changeSaid(each.outcome, left) : each.said }] : [])])));
    if (restored.length > 0) focusTimelineRow(restored[0].planId, from);
    try {
      await onPlanCompleted?.();
    } catch {
      // last valid Home stays
    }
  };
  const handleCompleteRightNow = async (planId: string, origin: 'RIGHT_NOW' | 'TIMELINE' = 'RIGHT_NOW') => {
    const from = document.activeElement;
    // planId is captured at click time; every state change below is keyed by it,
    // never by whichever plan Right Now shows when the response arrives. The
    // completer's own synchronous in-flight guard blocks same-task bursts.
    if (planExecutor.current.isBusy(planId)) return;
    if (recompositionStore.isAccepting()) return; // a batch acceptance is in flight: no conflicting per-plan mutation
    setCompleteError((current) => (current?.planId === planId ? null : current));
    setSkipError((current) => (current?.planId === planId ? null : current));
    setCompletingPlanIds((current) => new Set(current).add(planId));
    const result = await planExecutor.current.complete(planId);
    if (result === 'BUSY') return;
    setCompletingPlanIds((current) => {
      const next = new Set(current);
      next.delete(planId);
      return next;
    });
    if (result === 'STALE') return; // the originating session ended: nothing is delivered
    if (result === 'FAILED') {
      // AURA-PLAN-WRITE-01: an attested rejection -- the completion did not happen; the plan stays actionable.
      setCompleteError({ planId, message: "Couldn't mark that done. Try again." });
      return;
    }
    if (result === 'UNCONFIRMED' || result === 'NOT_SENT') {
      // Never reported as failed, never retried: the server may have logged it. A read-only refresh reconciles.
      setCompleteError({ planId, message: planWriteMessage(result === 'NOT_SENT' ? 'not_dispatched' : 'unconfirmed', 'marked done', '')! });
      if (result === 'UNCONFIRMED') await reconcileAfterUnconfirmed();
      return;
    }
    // The server CONFIRMED LOGGED for this plan id: remember it and clear its error.
    setExecutionFacts((current) => new Map(current).set(planId, 'COMPLETED'));
    recompositionStore.invalidate(); // the day changed: any open proposal is obsolete
    setCompleteError((current) => (current?.planId === planId ? null : current));
    offerUndo('DONE', [{ planId, title: titleOf(planId) }], changeSaid('DONE', [{ planId, title: titleOf(planId) }]));
    // The Done button unmounts on success: focus stays in Your Day.
    if (origin === 'TIMELINE') focusTimelineRow(planId, from);
    else keepFocus(yourDayElement, from);
    // Reconciliation is secondary and can never fail the completion: the refresh
    // keeps last-known-good state on any failure (lib/homeRefresh.ts).
    try {
      await onPlanCompleted?.();
    } catch {
      // last valid Home stays
    }
  };
  // Skip is a separate execution outcome (POST /api/plans/[id]/skip), never a
  // variant of Done. Same ownership rules: keyed by the plan id captured at click,
  // never applied optimistically, reconciliation can never fail a confirmed Skip.
  const handleSkipRightNow = async (planId: string, origin: 'RIGHT_NOW' | 'TIMELINE' = 'RIGHT_NOW') => {
    const from = document.activeElement;
    if (planExecutor.current.isBusy(planId)) return;
    if (recompositionStore.isAccepting()) return; // a batch acceptance is in flight: no conflicting per-plan mutation
    setSkipError((current) => (current?.planId === planId ? null : current));
    setCompleteError((current) => (current?.planId === planId ? null : current));
    setSkippingPlanIds((current) => new Set(current).add(planId));
    const result = await planExecutor.current.skip(planId);
    if (result === 'BUSY') return;
    setSkippingPlanIds((current) => {
      const next = new Set(current);
      next.delete(planId);
      return next;
    });
    if (result === 'STALE') return;
    if (result === 'FAILED') {
      // AURA-PLAN-WRITE-01: an attested rejection -- nothing is recorded; the plan stays actionable.
      setSkipError({ planId, message: "Couldn't skip that. Try again." });
      return;
    }
    if (result === 'UNCONFIRMED' || result === 'NOT_SENT') {
      setSkipError({ planId, message: planWriteMessage(result === 'NOT_SENT' ? 'not_dispatched' : 'unconfirmed', 'skipped', '')! });
      if (result === 'UNCONFIRMED') await reconcileAfterUnconfirmed();
      return;
    }
    setExecutionFacts((current) => new Map(current).set(planId, 'SKIPPED'));
    recompositionStore.invalidate();
    if (planExecutor.current.canUndoSkip(planId)) offerUndo('SKIPPED', [{ planId, title: titleOf(planId) }], changeSaid('SKIPPED', [{ planId, title: titleOf(planId) }]));
    else setUndoSaid(null);
    setSkipError((current) => (current?.planId === planId ? null : current));
    // The Skip button unmounts on success: hand focus to the stable, updated Right Now region rather than <body>.
    if (origin === 'TIMELINE') focusTimelineRow(planId, from);
    else keepFocus(yourDayElement, from);
    try {
      await onPlanCompleted?.();
    } catch {
      // last valid Home stays
    }
  };
  // Move = "I still intend to do this, but at another time" -- an exact time the user
  // picks, sent to the existing POST /api/plans/[id]/move. The server is authoritative
  // for conflicts, lifecycle state and linked Moments; Home is never optimistic.
  // The trigger is found by plan id (Right Now's Move and each missed row's Move can coexist).
  const moveTriggerPlanRef = useRef<string | null>(null);
  const focusMoveTrigger = () => setTimeout(() => (document.getElementById(`home-move-trigger-${moveTriggerPlanRef.current}`) ?? (moveTriggerPlanRef.current ? visiblePlanElement(moveTriggerPlanRef.current) : null))?.focus(), 0);
  const openMovePicker = (planId: string) => {
    setMoveError(null);
    setMoveOverlap(null);
    setMovePreview(null); // an earlier answer, for this or another plan, says nothing now
    // The plan's own day and time, so a small change is a small change.
    const item = homeTimeline.find((each) => each.id === `plan:${planId}`);
    if (item) setMoveSelection(currentMoveSelection(item.start, new Date(), effectiveTimezone));
    moveTriggerPlanRef.current = planId;
    setMovePickerFor(planId);
    setTimeout(() => moveDayRef.current?.focus({ preventScroll: true }), 0);
    revealPanel('[data-home-move-picker]');
  };
  const closeMovePicker = () => {
    setMovePickerFor(null);
    setMoveError(null);
    setMoveOverlap(null);
    focusMoveTrigger();
  };
  // While a time is being chosen, what it would meet -- by the server's own Move rules and that day's Panchang. A read:
  // Move decides again on submit.
  const movingItem = movePickerFor ? homeTimeline.find((item) => item.id === `plan:${movePickerFor}`) : undefined;
  const moveDestination = movingItem ? resolveMoveDestination(moveSelection, movingItem.start, new Date(), effectiveTimezone) : null;
  const moveStartAt = moveDestination?.ok ? moveDestination.newStartAt : null;
  useEffect(() => {
    if (!movePickerFor || !moveStartAt) return;
    let current = true;
    const timer = setTimeout(async () => {
      let found: MovePreview | null = null;
      try {
        const res = await apiFetch(`/api/plans/${encodeURIComponent(movePickerFor)}/move?newStartAt=${encodeURIComponent(moveStartAt)}`);
        found = parseMovePreview(res.ok, await res.json());
      } catch {
        found = null; // said as "couldn't check", never as clear
      }
      if (!current) return;
      setMovePreview({ key: `${movePickerFor}|${moveStartAt}`, found });
      revealPanel('[data-home-move-picker]');
    }, 250);
    return () => { current = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movePickerFor, moveStartAt]);
  useEffect(() => {
    if (!moveOverlap) return;
    moveOverlapHeadingRef.current?.focus({ preventScroll: true });
    revealPanel('[data-home-move-picker]');
  }, [moveOverlap]);
  // The successor row is rendered by the state updates just made, so a bounded wait for it is owned by ONE
  // component-level controller (lib/homeSuccessorFocus.ts): newer Move supersedes older, user focus/pointer/key
  // activity or unmount cancels, and only a still-current request may focus B or the Right Now fallback.
  const successorFocus = useRef<SuccessorFocusController | null>(null);
  if (successorFocus.current === null) {
    successorFocus.current = createSuccessorFocusController<HTMLElement>({
      schedule: (fn, ms) => setTimeout(fn, ms),
      clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      findRow: (successorId) => visiblePlanElement(successorId),
      focus: (element) => element.focus(),
      focusFallback: focusYourDay,
    });
  }
  useEffect(() => {
    const controller = successorFocus.current!;
    const onUserIntent = () => controller.noteUserIntent();
    document.addEventListener('focusin', onUserIntent, true);
    document.addEventListener('pointerdown', onUserIntent, true);
    document.addEventListener('keydown', onUserIntent, true);
    return () => {
      document.removeEventListener('focusin', onUserIntent, true);
      document.removeEventListener('pointerdown', onUserIntent, true);
      document.removeEventListener('keydown', onUserIntent, true);
      controller.cancel();
    };
  }, []);
  const handleMoveRightNow = async (planId: string, currentStartIso: string, confirmedOverlapAt?: string) => {
    if (planExecutor.current.isBusy(planId)) return;
    if (recompositionStore.isAccepting()) return; // a batch acceptance is in flight: no conflicting per-plan mutation
    const title = titleOf(planId);
    const destination = resolveMoveDestination(moveSelection, currentStartIso, new Date(), effectiveTimezone);
    if (!destination.ok) {
      setMoveError({ planId, message: moveDestinationMessage(destination.reason) });
      return;
    }
    // User activity between now (submit) and the confirmed success means the user has moved on: no successor focus then.
    const focusIntentEpoch = successorFocus.current!.epoch();
    setMoveError(null);
    setCompleteError((current) => (current?.planId === planId ? null : current));
    setSkipError((current) => (current?.planId === planId ? null : current));
    setMovingPlanIds((current) => new Set(current).add(planId));
    // An accepted overlap belongs to exactly the time it was shown for.
    const result = await planExecutor.current.move(planId, destination.newStartAt, confirmedOverlapAt === destination.newStartAt);
    if (result.status === 'BUSY') return;
    setMovingPlanIds((current) => {
      const next = new Set(current);
      next.delete(planId);
      return next;
    });
    if (result.status === 'STALE') return;
    if (result.status === 'UNCONFIRMED' || result.status === 'NOT_SENT') {
      // AURA-PLAN-WRITE-01: the picker keeps the chosen time; never retried; a read-only refresh reconciles.
      setMoveError({ planId, message: planWriteMessage(result.status === 'NOT_SENT' ? 'not_dispatched' : 'unconfirmed', 'moved', '')! });
      if (result.status === 'UNCONFIRMED') await reconcileAfterUnconfirmed();
      return;
    }
    if (result.status === 'CONFLICT') {
      setMoveOverlap({ planId, newStartAt: destination.newStartAt, conflict: result.conflict ?? null });
      return;
    }
    if (result.status !== 'MOVED') {
      // An attested rejection: nothing changed. A stays actionable, the picker stays open with the chosen time.
      setMoveError({ planId, message: moveFailureMessage(result.status) });
      if (result.status === 'INVALID_STATE' || result.status === 'ALREADY_MOVED') {
        try {
          await onPlanCompleted?.();
        } catch {
          // last valid Home stays
        }
      }
      return;
    }
    const successor = result.successor;
    setExecutionFacts((current) => new Map(current).set(planId, 'MOVED'));
    setConfirmedSuccessors((current) => new Map(current).set(planId, successor));
    recompositionStore.invalidate();
    offerUndo('MOVED', [{ planId, title, successorId: successor.id }], `${title} moved ${describeMovedTo(successor.plannedStartAt, new Date(), effectiveTimezone)}.`);
    setMovePickerFor(null);
    setMoveError(null);
    setMoveOverlap(null);
    // Focus the successor when it is on today's list, otherwise the stable Right Now region.
    successorFocus.current!.request(successor.id, { expectRow: successorOnAgendaDay(successor.plannedStartAt, agendaForHome), since: focusIntentEpoch });
    try {
      await onPlanCompleted?.();
    } catch {
      // last valid Home stays
    }
  };
  const renderMoveCheck = (currentStartIso: string): React.ReactNode => {
    if (!moveDestination) return null;
    if (!moveDestination.ok) {
      const time = formatMoveTime(currentStartIso, effectiveTimezone);
      return moveDestination.reason === 'SAME' ? `It is at ${time} now. Choose a new time.`
        : moveDestination.reason === 'PAST' ? 'That time has already passed. Choose a later time, or tomorrow.'
        : moveDestinationMessage(moveDestination.reason);
    }
    if (movePreview?.key !== `${movePickerFor}|${moveDestination.newStartAt}`) return 'Checking this time…';
    const found = movePreview.found;
    if (!found) return "Couldn't check this time for caution periods or other plans. You can still move it.";
    return (
      <>
        {found.blocked && <span data-home-move-blocked style={{ color: tokens.danger }}>{found.blocked === 'INVALID_STATE' ? 'This plan has changed since. Check your day first.' : moveFailureMessage(found.blocked)}</span>}
        {found.overlap && <span data-home-move-clash style={{ color: tokens.textPrimary, fontWeight: 600 }}>Overlaps “{found.overlap.title}” ({formatSuggestionTime(found.overlap.plannedStartAt, found.overlap.plannedEndAt, effectiveTimezone)})</span>}
        {found.cautions ? <span data-home-move-caution style={{ color: tokens.caution, fontWeight: 600 }}>Overlaps {found.cautions}</span> : found.cautions === null ? <span>Caution periods aren&rsquo;t available for this time.</span> : null}
        {!found.blocked && !found.overlap && found.cautions === '' && <span>No caution periods or other plans at this time.</span>}
      </>
    );
  };
  // The single Move picker (Right Now and Missed Recovery both render THIS -- there is no second picker).
  const renderMovePicker = (planId: string, title: string, currentStartIso: string, durationMinutes: number | undefined) => (
    <form
      data-home-move-picker
      aria-label={`Move "${title}" to another time`}
      onSubmit={(event) => {
        event.preventDefault();
        void handleMoveRightNow(planId, currentStartIso);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          closeMovePicker();
        }
      }}
      style={{ marginTop: spacing.md, padding: spacing.md, border: `1px solid ${tokens.borderSubtle}`, borderRadius: 12, display: 'flex', flexDirection: 'column', gap: spacing.sm }}
    >
      <div style={{ ...typography.caption, color: tokens.textSecondary }}>
        Same activity{durationMinutes ? `, still ${durationMinutes} min` : ''} — pick a new start time.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8rem), 1fr))', gap: spacing.sm }}>
        <div>
          <FieldLabel htmlFor="home-move-day">Day</FieldLabel>
          <SelectInput id="home-move-day" ref={moveDayRef} value={moveSelection.day} onChange={(event) => { setMoveOverlap(null); setMoveSelection((current) => ({ ...current, day: event.target.value as MoveSelection['day'] })); }} disabled={movingPlanIds.has(planId)}>
            <option value="TODAY">Today</option>
            <option value="TOMORROW">Tomorrow</option>
          </SelectInput>
        </div>
        <div>
          <FieldLabel htmlFor="home-move-time">Start time</FieldLabel>
          <TextInput id="home-move-time" type="time" step={60} value={moveSelection.time} onChange={(event) => { setMoveOverlap(null); setMoveSelection((current) => ({ ...current, time: event.target.value })); }} disabled={movingPlanIds.has(planId)} />
        </div>
      </div>
      <div role="status" data-home-move-check style={{ ...typography.caption, color: tokens.textSecondary, display: 'flex', flexDirection: 'column', gap: 2, minHeight: rem(20) }}>{renderMoveCheck(currentStartIso)}</div>
      {moveOverlap?.planId === planId ? (
        <PlanOverlapConflictPanel
          idPrefix="home-move-overlap"
          testId="home-move-overlap"
          presentation={presentMoveOverlap({ title, plannedStartAt: moveOverlap.newStartAt, plannedEndAt: new Date(Date.parse(moveOverlap.newStartAt) + (durationMinutes ?? 30) * 60_000).toISOString() }, moveOverlap.conflict, effectiveTimezone)}
          headingRef={moveOverlapHeadingRef}
          onChooseAnotherTime={() => { setMoveOverlap(null); setTimeout(() => document.getElementById('home-move-time')?.focus(), 0); }}
          onSaveAnyway={() => void handleMoveRightNow(planId, currentStartIso, moveOverlap.newStartAt)}
          saveDisabled={movingPlanIds.has(planId)}
          saving={movingPlanIds.has(planId)}
          savingLabel="Moving…"
        />
      ) : (
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <PrimaryButton type="submit" disabled={movingPlanIds.has(planId)} style={{ padding: '6px 16px', fontSize: rem(13) }}>
          {movingPlanIds.has(planId) ? 'Moving…' : (() => { const preview = resolveMoveDestination(moveSelection, currentStartIso, new Date(), effectiveTimezone); return preview.ok ? `Move to ${formatMoveTime(preview.newStartAt, effectiveTimezone)}${moveSelection.day === 'TOMORROW' ? ' tomorrow' : ''}` : 'Move'; })()}
        </PrimaryButton>
        <TextButton onClick={closeMovePicker} disabled={movingPlanIds.has(planId)} style={{ minHeight: 44, padding: '0 8px' }} color={tokens.textSecondary}>
          Cancel
        </TextButton>
      </div>
      )}
      {visibleCompletionError(moveError, planId) && (
        <div role="alert" style={{ color: tokens.danger, fontSize: rem(12) }}>{visibleCompletionError(moveError, planId)}</div>
      )}
    </form>
  );
  // Daily Experience V1 PR E -- Missed Recovery. Rendered beneath a derived-MISSED plan row: the SAME Done / Skip / Move
  // paths as Right Now (shared executor + guard, confirmed facts, single Move picker). Three direct actions fit at 375px
  // (they wrap), so there is no overflow menu. Cancel is deliberately absent: the occurrence already passed.
  const renderMissedRecovery = (item: HomeTimelineItem) => {
    const planId = missedRecoveryPlanId(item, new Date(), executionFacts);
    if (planId === null) return null;
    // AURA-UX-02-I2 (C) -- using any missed plan's actions opens the review: if another plan is missed
    // meanwhile, the rows do not collapse under the user (open Move picker, pending save or error included).
    const busy = completingPlanIds.has(planId) || skippingPlanIds.has(planId) || movingPlanIds.has(planId) || recompositionAccepting;
    const error = visibleCompletionError(completeError, planId) ?? visibleCompletionError(skipError, planId);
    return (
      <MissedRecoveryGroup role="group" aria-label={`What happened with "${item.title}"?`} planId={planId} onUse={() => setReviewAllMissed(true)}>
        {/* AURA-UX-02-I2 -- compact pills; the group's own label carries "What happened with …?". */}
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
          <TextButton onClick={() => void handleCompleteRightNow(planId, 'TIMELINE')} disabled={busy} ariaLabel={`Mark "${item.title}" done`} style={{ ...RECOVERY_PILL_STYLE, minHeight: 44 }}>
            {completingPlanIds.has(planId) ? 'Saving…' : 'Done'}
          </TextButton>
          <TextButton onClick={() => void handleSkipRightNow(planId, 'TIMELINE')} disabled={busy} ariaLabel={`Skip "${item.title}"`} color={tokens.textSecondary} style={{ ...RECOVERY_PILL_QUIET_STYLE, minHeight: 44 }}>
            {skippingPlanIds.has(planId) ? 'Skipping…' : 'Skip'}
          </TextButton>
          <TextButton
            id={`home-move-trigger-${planId}`}
            onClick={() => (movePickerFor === planId ? closeMovePicker() : openMovePicker(planId))}
            disabled={busy}
            ariaLabel={`Move "${item.title}"`}
            color={tokens.textSecondary}
            style={{ ...RECOVERY_PILL_QUIET_STYLE, minHeight: 44 }}
          >
            Move
          </TextButton>
        </div>
        {error && (
          <div role="alert" style={{ color: tokens.danger, fontSize: rem(12) }}>
            {error}
          </div>
        )}
        {movePickerFor === planId && renderMovePicker(planId, item.title, item.start, item.metadata?.durationMinutes)}
      </MissedRecoveryGroup>
    );
  };
  const spotlightExplanation = spotlightItem ? explanationsById[spotlightItem.id] : undefined;
  // Finding D: the spotlight's own "Why?" now expands INLINE (below),
  // sharing `expandedTimelineId` with HomeTimeline's own row toggle so
  // both stay in sync -- never a click that only ever affects a distant,
  // possibly off-screen row with no visible feedback at the click site.
  const spotlightWhyExpanded = Boolean(spotlightItem && expandedTimelineId === spotlightItem.id);
  // Goals V2 G3.3 -- present only, never a selection/ranking input:
  // spotlightItem is already fully decided above (rightNowSelection.ts
  // never reads goalContext); this is purely "does the ALREADY-CHOSEN item
  // happen to be Goal-linked". Absent for every non-Goal item (Capture/
  // Habit/Opportunity/typed Plan/etc.) -- undefined, not a fabricated
  // empty value, so the conditional renders below simply emit nothing.
  const spotlightGoalContext = spotlightItem?.metadata?.goalContext;
  const spotlightCompletionDetail = spotlightGoalContext ? formatGoalActivityCompletion(spotlightGoalContext.goalActivity.completionRequirement, spotlightGoalContext.currentValue) : null;

  // Home UI V2 -- Your Day is genuinely empty only when the composer's own
  // output has nothing to show. Distinguishing this from "still loading"
  // is intentionally left to myDayAgenda's own null vs. real-empty-array
  // shape, matching every other My Day slice's existing convention.
  // AURA-UX-02-I2 -- matches HomeTimeline: context bands alone are an empty day (Day Builder may offer ideas).
  const isTimelineEmpty = !homeTimeline.some((item) => item.kind !== 'CONTEXT_WINDOW');
  // Loaded, with nothing on it yet: Plan my day and quick entry lead, everything else waits under "More ways to start".
  const openDay = Boolean(myDayAgenda) && isTimelineEmpty && myDayPendingActivities.length === 0;

  // HPG4-2 -- "Skip all missed": a deliberate, user-triggered action distinct
  // from any automatic/recomposition-style recovery (Missed Recovery's own
  // module keeps none of that, by design). This value is for the button's
  // VISIBILITY only -- it is recomputed on every render as the clock/ fact
  // map tick, same as every other missed-row check on this page; the actual
  // set a click acts on is always recomputed fresh inside the handler
  // itself, never read from this value, so a stale render can never cause a
  // stale skip.
  const missedSkipEligibleCount = missedSkipEligiblePlanIds(homeTimeline, new Date(), executionFacts).length;
  const missedRecoveryIds = homeTimeline
    .map((item) => missedRecoveryPlanId(item, new Date(), executionFacts))
    .filter((id): id is string => id !== null);
  // AURA-UX-02-I2 (C) -- missed plans wait behind "Review N missed" (kept in the page, hidden), their one entry
  // point. A plan whose picker, save or error is showing is never hidden under the user.
  const missedInUse = (planId: string) => movePickerFor === planId || completingPlanIds.has(planId) || skippingPlanIds.has(planId) || movingPlanIds.has(planId)
    || Boolean(visibleCompletionError(completeError, planId) ?? visibleCompletionError(skipError, planId) ?? visibleCompletionError(moveError, planId));
  const collapsedMissedItemIds: ReadonlySet<string> = new Set([
    ...(reviewAllMissed ? [] : homeTimeline.filter((item) => { const planId = missedRecoveryPlanId(item, new Date(), executionFacts); return planId !== null && !missedInUse(planId); }).map((item) => item.id)),
    // Shown in full above the list.
    ...(planNow ? [planNow.id] : []),
  ]);
  // Sequential, one request at a time -- simpler error attribution than a
  // parallel batch, and this reuses the EXISTING single-item Skip mechanism
  // (planExecutor.skip, the same inFlight guard, the same executionFacts
  // map) for every item: no second endpoint, no second lifecycle path.
  // A second click while one run is already going is rejected synchronously
  // (the ref, checked before any state write or await) -- never two
  // overlapping runs. Confirmed-fact writes only happen after the executor
  // reports SKIPPED, exactly the no-optimistic-write discipline every other
  // Home execution handler already follows; Done is never called here.
  const handleSkipAllMissed = async () => {
    const from = document.activeElement;
    if (skipAllMissedRunningRef.current) return;
    if (recompositionStore.isAccepting()) return; // a batch acceptance is in flight: no conflicting per-plan mutation
    const eligible = missedSkipEligiblePlanIds(homeTimeline, new Date(), executionFacts);
    if (eligible.length < 2) return;
    skipAllMissedRunningRef.current = true;
    setSkipAllMissedBusy(true);
    setSkipAllConfirming(false);
    setSkipAllMissedNotice(null);
    const skipped: string[] = [];
    // HPG4-3 -- explicit cleanup: the guard must release even if the skip
    // implementation unexpectedly throws (previously relied only on
    // planExecutor.current.skip() being guaranteed never to throw -- an
    // implicit, not explicit, guarantee). Mirrors the per-item try/finally
    // the Plan tab's own handler already uses.
    let outcomes: string[];
    try {
      outcomes = await collectSkipAllOutcomes(
        eligible,
        (planId) => planExecutor.current.isBusy(planId),
        async (planId) => {
          setSkippingPlanIds((current) => new Set(current).add(planId));
          const result = await planExecutor.current.skip(planId);
          setSkippingPlanIds((current) => {
            const next = new Set(current);
            next.delete(planId);
            return next;
          });
          if (result === 'SKIPPED') {
            setExecutionFacts((current) => new Map(current).set(planId, 'SKIPPED'));
            skipped.push(planId);
          }
          return result;
        },
      );
    } finally {
      skipAllMissedRunningRef.current = false;
      setSkipAllMissedBusy(false);
    }
    // AURA-PLAN-WRITE-01-I1 -- the full tally: an unconfirmed or never-sent skip is never reported as failed
    // (shared copy with the Plan tab), and an unconfirmed one is reconciled by the read-only refresh below.
    const summary = summarizeSkipAllOutcome(outcomes);
    const { succeeded } = summary;
    if (outcomes.length > 0 && outcomes.every((o) => o === 'STALE')) return; // the originating session ended: nothing
    const offered = skipped.filter((planId) => planExecutor.current.canUndoSkip(planId)).map((planId) => ({ planId, title: titleOf(planId) }));
    if (offered.length > 0) offerUndo('SKIPPED', offered, changeSaid('SKIPPED', offered));
    // When every skip went through and can be undone, the change above says it all. Anything else (some failed, are
    // unconfirmed, or cannot be undone) is said on its own line, which never carries an Undo.
    setSkipAllMissedNotice(offered.length === outcomes.length ? null : summary);
    keepFocus(yourDayElement, from);
    if (succeeded > 0 || summary.unconfirmed) {
      recompositionStore.invalidate();
      try {
        await onPlanCompleted?.();
      } catch {
        // last valid Home stays
      }
    }
  };

  // Remaining-Day Recomposition V1 PR F4 -- entry visibility is a PRESENTATION heuristic only (today, something still
  // upcoming, nothing conflicting running); whether anything can actually change is F2's call, never Home's.
  const recompositionCardVisible = recomposition.phase !== 'IDLE' || recomposition.updated;
  const planMutationRunning = completingPlanIds.size > 0 || skippingPlanIds.size > 0 || movingPlanIds.size > 0;
  const offerRecomposition = !recompositionCardVisible && shouldOfferRecomposition({ agendaLocalDate: myDayAgenda?.localDate, now: new Date(), timezone: effectiveTimezone, items: homeTimeline, mutationInFlight: planMutationRunning });
  const handleRecompositionDismiss = () => {
    recompositionStore.dismiss();
    setTimeout(() => document.getElementById('home-recomposition-entry')?.focus(), 0);
  };
  // Opening the review brings the first missed plan into view (the button keeps focus).
  const handleToggleMissedReview = () => {
    const opening = !reviewAllMissed;
    setReviewAllMissed(opening);
    setSkipAllConfirming(false);
    if (opening) setTimeout(() => document.querySelector('[data-missed-recovery]')?.closest('[data-timeline-item-id]')?.scrollIntoView?.({ block: 'center' }), 0);
  };
  const dayPart = homeDaypart(new Date(), effectiveTimezone, workHours);
  // Not offered while the day's plans are unknown (a failed load).
  const offerPlanDay = Boolean(onPlanDay) && !(myDayUnavailable && !myDayAgenda);
  // Two ways to change a planned day share one disclosure. Decided without the in-flight guard, so nothing moves
  // while a Done, Skip or Move is being saved.
  const groupDayActions = offerPlanDay && shouldOfferRecomposition({ agendaLocalDate: myDayAgenda?.localDate, now: new Date(), timezone: effectiveTimezone, items: homeTimeline, mutationInFlight: false });
  const reorganizeAction = offerRecomposition ? (
    <TextButton id="home-recomposition-entry" onClick={() => void recompositionStore.request()} style={groupDayActions ? DAY_ACTION_TEXT_STYLE : DAY_ACTION_PILL_STYLE}>
      Reorganize the rest of my day
    </TextButton>
  ) : null;
  const planDayAction = offerPlanDay ? (
    <TextButton onClick={onPlanDay} style={groupDayActions ? DAY_ACTION_TEXT_STYLE : DAY_ACTION_PILL_STYLE}>
      <span data-home-plan-day-row>{dayPart === 'evening' ? 'Plan my evening' : 'Plan my day'}</span>
    </TextButton>
  ) : null;
  const cancelSkipAll = () => {
    setSkipAllConfirming(false);
    setTimeout(() => document.getElementById('home-skip-all-missed')?.focus(), 0);
  };
  // HPG4-3 -- role="alert" only for the genuine all-failed outcome (zero successes, matching DayPlanPreview.tsx's own
  // alert-vs-status convention); success and partial-success stay role="status", unchanged.
  const skipAllNotice = skipAllMissedNotice && (
    <span data-testid="home-skip-all-notice" role={skipAllMissedNotice.succeeded === 0 ? 'alert' : 'status'} style={NOTICE_LINE_STYLE}>
      {skipAllUnresolvedText(skipAllMissedNotice) ?? (skipAllMissedNotice.failed === 0
        ? `Skipped ${skipAllMissedNotice.succeeded} missed ${skipAllMissedNotice.succeeded === 1 ? 'activity' : 'activities'}.`
        : skipAllMissedNotice.succeeded === 0
          ? "Couldn't skip those. Try again."
          : `Skipped ${skipAllMissedNotice.succeeded} of ${skipAllMissedNotice.succeeded + skipAllMissedNotice.failed}.`)}
    </span>
  );
  /** One change with its Undo -- or why it was not undone, and what can be done instead. */
  const renderUndoRow = (entry: UndoEntry) => (
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
      <span role="status" style={UNDO_TEXT_STYLE}>{entry.said}</span>
      {entry.issue && <div role="alert" data-home-undo-issue style={{ ...typography.caption, color: tokens.textPrimary, flex: '1 1 100%', overflowWrap: 'anywhere' }}>{entry.issue.text}</div>}
      {!entry.issue?.final && (
        <TextButton onClick={() => void handleUndo(entry, entry.issue?.overlap === true)} disabled={undoBusy} ariaLabel={`${entry.issue?.overlap ? 'Undo anyway' : 'Undo'}: ${entry.said}`} style={DAY_ACTION_PILL_STYLE}>
          {undoBusy ? 'Undoing…' : entry.issue?.overlap ? 'Undo anyway' : 'Undo'}
        </TextButton>
      )}
      {entry.issue?.final && entry.issue.other && onOpenAgendaItem && (
        <TextButton onClick={() => openOtherPlan(entry.issue!.other!)} style={DAY_ACTION_PILL_STYLE}>Open my plans</TextButton>
      )}
      {entry.issue && <TextButton onClick={() => keepAsIs(entry)} color={tokens.textSecondary} style={{ minHeight: 44, padding: '0 8px' }}>Keep as is</TextButton>}
    </div>
  );
  const openOtherPlan = (other: UndoOtherPlan) => onOpenAgendaItem?.({ id: `plan:${other.planId}`, type: 'PLAN', title: other.title, icon: null, startAt: other.plannedStartAt, endAt: other.plannedEndAt, status: 'UPCOMING', target: { type: 'PLAN', id: other.planId } });
  const latestUndo = undoSaid ? undefined : undos[undos.length - 1];
  const earlierUndos = undoSaid ? undos : undos.slice(0, -1);
  const keepAsIs = (entry: UndoEntry) => {
    setSkipAllMissedNotice(null);
    setUndos((current) => current.filter((each) => each.id !== entry.id));
    keepFocus(yourDayElement, document.activeElement);
  };
  const dayNotice = (
    <>
      {skipAllConfirming && missedSkipEligibleCount >= 2 && (
        <div
          role="group"
          data-home-skip-all-confirm
          tabIndex={-1}
          aria-label={`Skip ${missedSkipEligibleCount} missed activities?`}
          onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); cancelSkipAll(); } }}
          style={DAY_NOTICE_STYLE}
        >
          <span style={{ ...typography.body, color: tokens.textPrimary, flex: '1 1 160px' }}>Skip {missedSkipEligibleCount} missed activities? You can undo this.</span>
          <TextButton onClick={() => void handleSkipAllMissed()} style={DAY_ACTION_PILL_STYLE}>Skip {missedSkipEligibleCount}</TextButton>
          <TextButton onClick={cancelSkipAll} color={tokens.textSecondary} style={{ minHeight: 44, padding: '0 8px' }}>Keep them</TextButton>
        </div>
      )}
      {(undos.length > 0 || undoSaid || skipAllMissedNotice) && (
        <div data-home-undo style={{ ...DAY_NOTICE_STYLE, flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch' }}>
          {skipAllNotice}
          {undoSaid && <span role="status" style={NOTICE_LINE_STYLE}>{undoSaid}</span>}
          {latestUndo && renderUndoRow(latestUndo)}
          {earlierUndos.length > 0 && (
            <TextButton onClick={() => setEarlierUndosOpen((open) => !open)} aria-expanded={earlierUndosOpen} color={tokens.textSecondary} style={{ minHeight: 44, padding: 0, alignSelf: 'flex-start' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>Earlier changes ({earlierUndos.length})<span aria-hidden="true" style={{ display: 'inline-flex', transform: earlierUndosOpen ? 'rotate(180deg)' : undefined }}><Icon name="chevronDown" size={16} /></span></span>
            </TextButton>
          )}
          {earlierUndosOpen && [...earlierUndos].reverse().map((entry) => <div key={entry.id} data-home-undo-earlier>{renderUndoRow(entry)}</div>)}
        </div>
      )}
    </>
  );
  const recompositionSlot = (
    <>
      {/* AURA-UX-02-I2 -- Your Day's two day-level actions share one row under the header. */}
      {(groupDayActions || reorganizeAction || (planDayAction && !openDay) || missedRecoveryIds.length > 0) && (
        <div data-home-day-actions style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap', marginBottom: spacing.md }}>
          {missedRecoveryIds.length > 0 && (
            <TextButton
              onClick={handleToggleMissedReview}
              aria-expanded={reviewAllMissed}
              color={tokens.textSecondary}
              style={DAY_ACTION_PILL_STYLE}
            >
              {reviewAllMissed ? 'Hide missed' : `Review ${missedRecoveryIds.length} missed`}
            </TextButton>
          )}
          {missedSkipEligibleCount >= 2 && !skipAllConfirming && (reviewAllMissed || skipAllMissedBusy) && (
          <TextButton
            id="home-skip-all-missed"
            onClick={() => { setSkipAllConfirming(true); setTimeout(() => document.querySelector<HTMLElement>('[data-home-skip-all-confirm]')?.focus({ preventScroll: true }), 0); revealPanel('[data-home-skip-all-confirm]'); }}
            disabled={skipAllMissedBusy}
            ariaLabel="Skip all missed activities"
            color={tokens.textSecondary}
            style={SKIP_ALL_STYLE}
          >
            {skipAllMissedBusy ? 'Skipping…' : 'Skip all missed'}
          </TextButton>
          )}
          {groupDayActions ? (
            <TextButton onClick={() => setAdjustDayOpen((open) => !open)} aria-expanded={adjustDayOpen} style={DAY_ACTION_PILL_STYLE}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><span>Adjust<span style={VISUALLY_HIDDEN}> my day</span></span><span aria-hidden="true" style={{ display: 'inline-flex', transform: adjustDayOpen ? 'rotate(180deg)' : undefined }}><Icon name="chevronDown" size={16} /></span></span>
            </TextButton>
          ) : reorganizeAction || planDayAction}
          {groupDayActions && (
            <div data-home-adjust-day hidden={!adjustDayOpen} style={{ display: adjustDayOpen ? 'flex' : 'none', flexWrap: 'wrap', columnGap: spacing.lg, flexBasis: '100%' }}>{reorganizeAction}{planDayAction}</div>
          )}
        </div>
      )}
      <RecompositionCard
        state={recomposition}
        timezone={effectiveTimezone}
        acceptBlocked={planMutationRunning}
        onAccept={() => void recompositionStore.accept()}
        onDismiss={handleRecompositionDismiss}
        onRetry={() => void recompositionStore.request()}
        movablePlans={homeTimeline.flatMap((item) => {
          const planId = planIdFromTimelineItem(item);
          return planId && item.kind === 'PLAN' && ['UPCOMING', 'STARTING_SOON'].includes(item.metadata?.agendaStatus ?? '') && Date.parse(item.start) > Date.now() ? [{ planId, title: item.title }] : [];
        })}
        onMovePlan={(planId) => { recompositionStore.dismiss(); openMovePicker(planId); }}
      />
    </>
  );

  const dayPhase = myDayStory?.phase ?? 'MORNING';
  const dayBuilderBlock =
    myDayAgenda && dayPhase !== 'NIGHT' ? (
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg }}>
        {/* AURA-UX-02-I2 -- the "what matters most" prompt is a morning question (start-of-day
         * intent); later in the day it only adds weight. Always editable in You > Day Builder. */}
        {onDayBuilderPrefsChange && homeDaypart(new Date(), effectiveTimezone, workHours) === 'morning' && (
          <PersonalizationPromptCard
            dayBuilderEnabled={dayBuilderEnabled ?? true}
            dayBuilderPriorities={dayBuilderPriorities ?? []}
            dayBuilderPrioritiesPromptDismissed={dayBuilderPrioritiesPromptDismissed ?? false}
            onChange={onDayBuilderPrefsChange}
          />
        )}
        <DayBuilderCard key={myDayAgenda.localDate} dayPhase={dayPhase} localDate={myDayAgenda.localDate} onCreated={() => { setShowDayBuilder(false); onMyDayChanged?.(); }} onMuteGroup={onMuteDayBuilderGroup} />
      </div>
    ) : null;

  /**
   * Home Plan/Add Actions fix -- "+ Add something" must never produce a
   * click with no visible result (the dead-click audit's own §12
   * invariant). `dayBuilderBlock` above is the ONLY thing toggling
   * `showDayBuilder` can ever reveal; when it's `null` (NIGHT phase, or
   * `myDayAgenda` not yet loaded), toggling state that renders to nothing
   * is exactly the bug being fixed here -- so this falls through to the
   * existing Explore navigation instead, the SAME one-line
   * `setActiveTab('explore')` pattern `onPanchangClick` already uses.
   * Day Builder's own NIGHT semantics are completely unchanged by this --
   * this only decides what HOME does when Day Builder has nothing to
   * show, never what Day Builder itself shows.
   */
  const handleAddSomething = () => {
    if (dayBuilderBlock) {
      setShowDayBuilder((current) => !current);
    } else {
      onExploreClick?.();
    }
  };

  const focusAddSomethingOpener = () => {
    // After the composer closes, return focus to the opener (a button, so no
    // on-screen keyboard is summoned).
    setTimeout(() => document.querySelector<HTMLButtonElement>('[data-home-add-something] button')?.focus(), 0);
  };
  const handleCloseCapture = () => {
    setCaptureOpen(false);
    focusAddSomethingOpener();
  };
  const handleCaptureSaved = () => {
    setCaptureOpen(false);
    setCaptureConfirmed(true);
    focusAddSomethingOpener();
  };
  // The field, and what opens under it, clear of the dock (html scroll-padding in the calm theme).
  const revealQuickEntry = () => setTimeout(() => document.querySelector('[data-home-quick-entry]')?.scrollIntoView?.({ block: 'nearest' }), 0);
  const handleSeeSuggestions = () => {
    setCaptureOpen(false);
    if (openDay) return; // the ideas are already listed right below
    handleAddSomething();
  };

  const startingSoonReminder = selectVisibleStartingSoonReminder(startingSoonReminders, executionFacts);
  // While the day is still loading Your Day is about to show that plan, so its reminder waits too rather than appear
  // for a moment and push the page down. If the day cannot be loaded, the reminder is shown.
  const reminderShownInYourDay = Boolean(startingSoonReminder?.scheduledItemType === 'PLANNED_ACTIVITY' && ((myDayLoading && !myDayAgenda) || planNow?.id === `plan:${startingSoonReminder.scheduledItemId}`));
  const nextThing = deriveNextMeaningfulThing({ topMomentUpdate, startingSoonReminder: reminderShownInYourDay ? null : startingSoonReminder, agenda: agendaWithoutResolvedNext(agendaForHome, executionFacts) });

  const handleReflection = async (outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW') => {
    if (!onSubmitReflection || isSavingReflection) return;
    setIsSavingReflection(true);
    setReflectionError('');
    try {
      await onSubmitReflection(outputLevel, loggedActivitiesToday.length > 0);
      setSelectedReflection(outputLevel);
      setReflectionSaved(true);
      setIsEditingReflection(false);
      triggerHaptic('success');
      // The answer buttons are gone: focus moves to the result instead of being lost.
      setTimeout(() => focusIfLost('[data-home-reflection-result]'), 0);
    } catch (err) {
      setReflectionError(err instanceof Error ? err.message : 'Could not save check-in. Try again.');
    } finally {
      setIsSavingReflection(false);
    }
  };

  const handleToggleExpand = (id: string) => setExpandedTimelineId((current) => (current === id ? null : id));

  // A HomeTimelineItem's own id is reused verbatim from DailyAgendaItem.id
  // for every agenda-sourced kind (composer's own contract) -- looking the
  // real agenda item back up lets this reuse onOpenAgendaItem's existing
  // Plan/Moment routing completely unchanged, rather than duplicating it.
  const handleOpenTimelineItem = (item: HomeTimelineItem) => {
    const agendaItem = myDayAgenda?.items.find((candidate) => candidate.id === item.id);
    if (agendaItem) onOpenAgendaItem?.(agendaItem);
  };

  /**
   * Home UI V2 -- Opportunity "Plan" action. A HomeTimelineItem
   * deliberately carries no raw score/evidence/full TimingCandidate (PR A's
   * own presentation-safety contract), so `saveUpcomingPlanFromCandidate`
   * (which requires a genuine TimingCandidate -- start/end/score/label/
   * muhurtaScore/reasons/metadata) cannot be called with fabricated data.
   * This re-evaluates the exact same already-chosen instant via a CHECK
   * call (the same pattern `collectPlanCandidates` itself already uses
   * server-side to re-evaluate an already-scheduled Plan) to obtain a real,
   * truthful TimingCandidate, then hands it to the one canonical Plan
   * creation path -- never a second save implementation.
   */
  // AURA-HOME-FIX-02 -- Daily Guidance's evaluated suggestion as a Home
  // opportunity, so "Plan this" carries forward the evaluated activity,
  // duration and exact time through the SAME re-check + save flow the
  // timeline's own opportunities use (handlePlanOpportunity).
  const suggestion = dailyBriefing?.greenLight?.status === 'SUGGESTED' ? dailyBriefing.greenLight : null;
  const greenLightItem: HomeTimelineItem | null = useMemo(
    () =>
      suggestion
        ? {
            id: `green-light:${suggestion.activityId}:${suggestion.opportunity.start}`,
            kind: 'OPPORTUNITY',
            start: suggestion.opportunity.start,
            end: suggestion.opportunity.end,
            title: suggestion.title,
            planned: false,
            source: 'DAY_BUILDER_INTENTION',
            metadata: { activityId: suggestion.activityId, durationMinutes: suggestion.durationMinutes },
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [suggestion?.activityId, suggestion?.opportunity.start, suggestion?.opportunity.end, suggestion?.durationMinutes, suggestion?.title]
  );
  const isLiveOpportunity = (itemId: string, itemStart: string) =>
    homeTimeline.some((entry) => entry.id === itemId && entry.start === itemStart) || (greenLightItem !== null && greenLightItem.id === itemId && greenLightItem.start === itemStart);

  const handlePlanOpportunity = async (item: HomeTimelineItem) => {
    // Which surface was tapped (beside which the conflict panel renders): the
    // Right Now button marks itself in the capture phase; anything else
    // (the HomeTimeline row) is the timeline. Read once, then reset.
    const source = planSourceRef.current;
    planSourceRef.current = 'TIMELINE';
    if (!onTimingSearch || !item.metadata?.activityId || planningOpportunityId || planningOpportunityRef.current) return;
    planningOpportunityRef.current = true;
    setPlanningOpportunityId(item.id);
    setOpportunityError('');
    setOpportunityErrorItemId(item.id);
    setHomeOverlap(null);
    try {
      // AURA-ANDROID-REL-04 IR-01 (R2) -- the account the user acted under,
      // captured at the tap, before the CHECK request.
      const binding = captureAccountBinding();
      const durationMinutes = item.metadata.durationMinutes ?? 45;
      const response = await onTimingSearch({ mode: 'CHECK', activityId: item.metadata.activityId, durationMinutes, candidateStart: item.start });
      const candidate: TimingCandidate | undefined = response.requestedCandidate ?? response.candidates[0];
      if (!candidate) throw new Error('No candidate returned');
      // Defensive fail-closed check (pre-PR review §8/§9): CHECK mode's own
      // contract guarantees candidates[0]/requestedCandidate always
      // describes the exact requested candidateStart, never a substituted
      // instant -- but this is verified explicitly rather than assumed, so
      // a contract violation surfaces as a clean failure instead of a
      // silently-wrong save.
      if (candidate.start !== item.start) throw new Error('CHECK returned a different instant than the opportunity displayed');
      // AURA-HOME-FIX-02 (H2) -- revalidation before saving, for EVERY Home
      // opportunity (Daily Guidance, Right Now, timeline): each was evaluated
      // as suitable; if the re-check at that exact instant no longer agrees
      // (e.g. a stale briefing/guidance), nothing is saved and the user is told.
      if (candidate.label === 'CAUTION') {
        setOpportunityError('This time is no longer a good fit for this activity. Use Find a Time to choose another.');
        setOpportunityErrorItemId(item.id);
        return;
      }
      // AURA-ANDROID-REL-04 IR-01 (R2) -- the binding captured at the tap
      // (above) travels in `options`, so the explicit overlap override re-sends
      // for the SAME account.
      // AURA-PLAN-WRITE-01 (F3/F4) -- the identity of THIS planning action for this opportunity: kept across
      // its retries and "Save anyway", ended by a confirmed save, so a later re-plan is a new identity.
      const options = { activityId: item.metadata.activityId, clientRequestId: opportunityIdentities.current.keyFor(item.id), binding };
      try {
        // AURA-HPG5-V2-I3 (I3-B) -- a Home opportunity is a recommended time
        // computed earlier: opt in to REJECT_ACTIVE_OVERLAP so a slot that
        // went stale (another plan created since, e.g. in a second tab) is
        // refused inside the save transaction instead of saved over.
        await saveUpcomingPlanFromCandidate(candidate, durationMinutes, { ...options, overlapPolicy: 'REJECT_ACTIVE_OVERLAP', fetchImpl: apiFetch });
      } catch (saveErr) {
        if (saveErr instanceof PlanOverlapSaveError) {
          setHomeOverlap({ itemId: item.id, itemStart: item.start, source, candidate, durationMinutes, options, activityTitle: item.title, conflict: saveErr.conflict, proposed: { title: saveErr.proposed.title, plannedStartAt: saveErr.proposed.plannedStartAt, plannedEndAt: saveErr.proposed.plannedEndAt } });
          return;
        }
        throw saveErr;
      }
      opportunityIdentities.current.settle(item.id, 'success');
      if (source === 'GUIDANCE') { setPlannedGreenLightId(item.id); focusPlannedSuggestion(); }
      sessionOp.track('PLAN_RESULT_SELECTED', { metadata: { mode: 'CHECK', source: 'HOME_TIMELINE' } });
      onMyDayChanged?.();
    } catch (err) {
      console.error('Failed to plan opportunity from Home:', err);
      opportunityIdentities.current.settleFromError(item.id, err);
      // AURA-PLAN-WRITE-01: an unconfirmed save is never "could not" (it may have been saved); stale: nothing.
      const message = planSaveErrorMessage(err, 'Could not plan this. Try again.');
      if (message) setOpportunityError(message);
    } finally {
      planningOpportunityRef.current = false;
      setPlanningOpportunityId(null);
    }
  };

  // AURA-HPG5-V2-I3 (I3-B) -- explicit override: the EXACT refused save
  // (same candidate, duration, activityId and clientRequestId) with only
  // overlapPolicy ALLOW. Refused (and the panel closed) if the opportunity
  // is no longer on the timeline at the same time.
  const handleHomeOverlapSaveAnyway = async () => {
    const pending = homeOverlap;
    if (!pending || planningOpportunityId || planningOpportunityRef.current) return;
    if (!isLiveOpportunity(pending.itemId, pending.itemStart)) {
      setHomeOverlap(null);
      return;
    }
    planningOpportunityRef.current = true;
    setPlanningOpportunityId(pending.itemId);
    setOpportunityError('');
    try {
      await saveUpcomingPlanFromCandidate(pending.candidate, pending.durationMinutes, { ...pending.options, overlapPolicy: 'ALLOW', fetchImpl: apiFetch });
      setHomeOverlap(null);
      opportunityIdentities.current.settle(pending.itemId, 'success');
      if (pending.source === 'GUIDANCE') { setPlannedGreenLightId(pending.itemId); focusPlannedSuggestion(); }
      sessionOp.track('PLAN_RESULT_SELECTED', { metadata: { mode: 'CHECK', source: 'HOME_TIMELINE' } });
      onMyDayChanged?.();
    } catch (err) {
      console.error('Failed to plan opportunity from Home:', err);
      opportunityIdentities.current.settleFromError(pending.itemId, err);
      // AURA-PLAN-WRITE-01: an unconfirmed save is never "could not" (it may have been saved); stale: nothing.
      const message = planSaveErrorMessage(err, 'Could not plan this. Try again.');
      if (message) setOpportunityError(message);
    } finally {
      planningOpportunityRef.current = false;
      setPlanningOpportunityId(null);
    }
  };

  // "Choose another time": the core Plan tab, prefilled with this activity
  // (its Find a Time applies the validated availability/plan constraints).
  const handleHomeOverlapChooseAnotherTime = () => {
    const pending = homeOverlap;
    setHomeOverlap(null);
    if (pending) onPlanClick?.(pending.activityTitle, pending.options.activityId);
  };

  // Stale cleanup: the refused opportunity left the timeline or moved.
  useEffect(() => {
    if (homeOverlap && !isLiveOpportunity(homeOverlap.itemId, homeOverlap.itemStart)) setHomeOverlap(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeTimeline, homeOverlap, greenLightItem]);
  useEffect(() => {
    if (homeOverlap) homeOverlapHeadingRef.current?.focus();
  }, [homeOverlap]);

  const renderHomeOverlap = (itemId: string | undefined, source: 'SPOTLIGHT' | 'TIMELINE' | 'GUIDANCE') => {
    if (!homeOverlap || homeOverlap.itemId !== itemId || homeOverlap.source !== source) return null;
    return (
      <div style={{ marginTop: spacing.sm }}>
        <PlanOverlapConflictPanel
          idPrefix={`home-overlap-${source.toLowerCase()}`}
          testId="home-overlap-conflict"
          presentation={presentProposedPlanOverlap(homeOverlap.proposed, homeOverlap.conflict, effectiveTimezone)}
          headingRef={homeOverlapHeadingRef}
          onChooseAnotherTime={handleHomeOverlapChooseAnotherTime}
          onSaveAnyway={handleHomeOverlapSaveAnyway}
          saveDisabled={planningOpportunityId !== null}
          saving={planningOpportunityId === homeOverlap.itemId}
        />
        {opportunityError ? <div role="alert" style={{ color: tokens.danger, fontSize: rem(12), marginTop: spacing.xs }}>{opportunityError}</div> : null}
      </div>
    );
  };

  // AURA-HOME-FIX-02 (D3) -- an opportunity's caution overlaps, from the
  // SAME shared helper and the SAME day windows the timeline/briefing use.
  const opportunityOverlapNote = (item: HomeTimelineItem | undefined) => {
    if (!item || item.kind !== 'OPPORTUNITY' || !item.end) return null;
    const text = describeIntervalCautionOverlaps(item.start, item.end, effectiveTimezone, dayWindows ?? []);
    return text ? <div data-home-opportunity-overlap style={{ color: tokens.caution, fontSize: rem(12), marginTop: spacing.xs }}>⚠ Overlaps {text}</div> : null;
  };

  // AURA-UX-02-I2 -- the same plain fact for a plan that is ahead or under way; nothing about the plan changes. Once
  // it has started the line stays for as long as a caution period still touches what is left of the plan.
  // A plan with its own event location is left alone: these windows are the profile location's.
  const planOverlapText = (item: HomeTimelineItem): string => {
    if (item.kind !== 'PLAN' || !item.end || item.metadata?.hasEventLocation || item.metadata?.isPast || (item.metadata?.agendaStatus && !['UPCOMING', 'STARTING_SOON', 'CURRENT'].includes(item.metadata.agendaStatus)) || Date.parse(item.end) <= Date.now()) return '';
    if (Date.parse(item.start) <= Date.now() && !describeIntervalCautionOverlaps(new Date().toISOString(), item.end, effectiveTimezone, dayWindows ?? [])) return '';
    const text = describeIntervalCautionOverlaps(item.start, item.end, effectiveTimezone, dayWindows ?? []);
    return text ? `Overlaps ${text}` : '';
  };
  const planOverlapNote = (item: HomeTimelineItem) => {
    const text = planOverlapText(item);
    return text ? <div data-home-plan-overlap style={{ color: tokens.caution, fontSize: rem(12), fontWeight: 600 }}>{text}</div> : null;
  };

  const renderTimelineRowExtras = (item: HomeTimelineItem) => {
    const recovery = renderMissedRecovery(item);
    const overlap = renderHomeOverlap(item.id, 'TIMELINE');
    const cautionNote = opportunityOverlapNote(item) ?? planOverlapNote(item);
    // Moving an upcoming plan from the reorganize card: the one Move picker, in that plan's own row.
    const planId = planIdFromTimelineItem(item);
    const picker = !recovery && item.id !== planNow?.id && planId !== null && movePickerFor === planId ? renderMovePicker(planId, item.title, item.start, item.metadata?.durationMinutes) : null;
    return recovery || overlap || cautionNote || picker ? <>{cautionNote}{recovery}{overlap}{picker}</> : null;
  };

  // AURA-UX-02-I2 -- Home is ordered for the time of day (lib/homeLayout.ts):
  // Right Now leads; mornings put Plan my day before Your day, evenings bring
  // the reflection up. Every section stays reachable; only the order changes.
  // 'Your rhythm this week' moved to You -> My Rhythm (MyRhythmView).
  const daypart = homeDaypart(new Date(), effectiveTimezone, workHours);
  const briefingSection = (
    <>
      {/* ============================================================
       * PERSONALIZED DAILY BRIEFING (AURA DB2) -- explains the day's
       * overall traditional astrological themes. Distinct from Right Now
       * below (which remains the sole source of immediate timing/
       * activity recommendations) -- this card never names a "best time"
       * of its own, only traditional theme/career/finance/focus/caution
       * framing, read verbatim from the DB1 engine's response.
       * ============================================================ */}
      <DailyBriefingCard hideWhenUnavailable userId={userId} timezone={effectiveTimezone} onOpenBirthProfile={onOpenBirthProfile} onPlanClick={onPlanClick} />
    </>
  );
  const greenLightIsSpotlight = Boolean(suggestion && rightNowState.kind === 'OPPORTUNITY' && spotlightItem?.metadata?.activityId === suggestion.activityId && spotlightItem.start === suggestion.opportunity.start);
  const hasCommitments = Boolean(planNow) || homeTimeline.some(isUpcomingToday);
  // The card itself reports when it is busy, so the hold ends when its picker closes or its save settles.
  const descriptionInOpenAlways = cautionAppliesNow || tone.pill === 'Caution' || tone.pill === 'Unavailable';
  const generalCardKey = `${getDatePartsInTimezone(effectiveTimezone, new Date()).dateStr}|${goodRightNow[0]?.activityId ?? goodRightNow[0]?.title ?? ''}|${activeWindowName}`;
  // Offered only while its start is ahead (planned: until its end), re-evaluated every minute tick. The lead,
  // its provenance line and the disclosure label all use this ONE fact, so Right Now can never lead with nothing.
  const greenLightShowable = Boolean(dailyBriefingStatus === 'available' && dailyBriefing && suggestion && greenLightItem) && !greenLightIsSpotlight && Boolean(suggestion && greenLightItem && (plannedGreenLightId === greenLightItem.id ? Date.parse(suggestion.opportunity.end) > Date.now() : Date.parse(suggestion.opportunity.start) > Date.now()));
  const opportunityNow = rightNowState.kind === 'OPPORTUNITY' && Boolean(spotlightItem);
  // Ideas wait in Right Now's disclosure, the personal one first, so an open day starts with Plan my day and quick
  // entry. While the general activity is in use (picker, save or fresh confirmation) it stays in the page, whatever
  // plan becomes current around it.
  const generalInOptions = Boolean(goodRightNow[0]) && (generalInUse || (!opportunityNow && !planNow));
  // The disclosure exists whenever it has something to hold -- also without a briefing (loading, error, no
  // solar event) -- so general guidance and its Start/Log/Plan action are never lost behind a missing briefing.
  const rightNowHasMore = Boolean(dailyBriefingStatus === 'available' && dailyBriefing) || (generalInOptions && Boolean(goodRightNow[0])) || !descriptionInOpenAlways;
  const suggestionLabel = suggestion?.source === 'GOAL' ? 'For your goal: ' : 'Suggested for you: ';
  const renderGreenLight = (ActionButton: typeof PrimaryButton | typeof SecondaryButton) => greenLightShowable && suggestion && greenLightItem && (
                <div data-home-green-light style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
                  <div style={{ margin: 0, color: tokens.textSecondary, fontSize: rem(14), lineHeight: 1.4, flex: '1 1 160px' }}>
                    {/* The label belongs to the suggestion itself; as the lead it sits on its own line and replaces the section heading. */}
                    <span role="heading" aria-level={2} style={{ ...typography.sectionEyebrow, display: 'block', marginBottom: spacing.xs }}>{suggestionLabel.slice(0, -2)}<span style={VISUALLY_HIDDEN}>{': '}</span></span>
                    <span style={{ display: 'block', color: tokens.textPrimary, fontSize: rem(16), fontWeight: 600 }}>{suggestion.title}<span style={VISUALLY_HIDDEN}>{' · '}</span></span><span style={{ whiteSpace: 'nowrap' }}>{formatSuggestionTime(suggestion.opportunity.start, suggestion.opportunity.end, effectiveTimezone)}</span>
                    {` · ${SUGGESTION_LABEL[suggestion.opportunity.label]}`}
                    {suggestion.opportunity.cautionOverlaps.length > 0 && (
                      <span style={{ display: 'block', color: tokens.caution, fontSize: rem(13), fontWeight: 600 }}>
                        <span style={VISUALLY_HIDDEN}>{' · '}</span>{`Overlaps ${formatCautionOverlapList(suggestion.opportunity.cautionOverlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapMinutes })))}`}
                      </span>
                    )}
                  </div>
                  {plannedGreenLightId === greenLightItem.id ? (
                    <span data-home-green-light-planned tabIndex={-1} style={{ color: tokens.positive, fontSize: rem(12), fontWeight: 600 }}>Planned ✓</span>
                  ) : onTimingSearch && (
                    <ActionButton
                      onClick={() => {
                        planSourceRef.current = 'GUIDANCE';
                        void handlePlanOpportunity(greenLightItem);
                      }}
                      disabled={planningOpportunityId !== null}
                    >
                      {planningOpportunityId === greenLightItem.id ? 'Planning…' : 'Plan this'}
                    </ActionButton>
                  )}
                  {opportunityError && !homeOverlap && opportunityErrorItemId === greenLightItem.id ? <div role="alert" style={{ color: tokens.danger, fontSize: rem(12), width: '100%' }}>{opportunityError}</div> : null}
                  {renderHomeOverlap(greenLightItem.id, 'GUIDANCE')}
                </div>
              );
  // The disclosure's "Timing" group: true when at least one of its lines below has something to say.
  const hasTimingLines = Boolean(dailyBriefingStatus === 'available' && dailyBriefing && (
    (dailyBriefing.nextAction && !nextActionExpired && !cautionAppliesNow)
    || (dailyBriefing.briefingState !== 'COMPLETED' && !greenLightExpired)
    || greenLightIsSpotlight
    || dailyBriefing.greenLight?.status === 'NONE_SUITABLE'
    || dailyBriefing.greenLight?.status === 'UNAVAILABLE'
  ));
  // AURA-UX-02-I2 -- Right Now's navigation links live inside its disclosure (or here when there is none).
  const rightNowLinks = (
          <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: spacing.lg, marginTop: spacing.sm }}>
            <TextButton onClick={onNextShiftClick} style={{ fontSize: rem(13), minHeight: 44 }}>View full day timeline →</TextButton>
            {onPanchangClick && <TextButton onClick={onPanchangClick} style={{ fontSize: rem(13), minHeight: 44 }}>Explore →</TextButton>}
            {guidanceState.status === 'BIRTH_PROFILE_REQUIRED' && onOpenBirthProfile && (
              <TextButton onClick={onOpenBirthProfile} style={{ fontSize: rem(13), minHeight: 44 }}>Personalize your timing →</TextButton>
            )}
          </div>
  );
  // During a caution period the general activity is never headed as "good".
  const generalHeading = cautionAppliesNow ? 'If you do something now' : daypart === 'evening' ? 'If you still want to do something' : 'Good for this time';
  // Caution and missing timing are always explained in the open; only an ordinary window's explanation may wait.
  const descriptionInOpen = descriptionInOpenAlways || !rightNowHasMore;
  const rightNowDescription = (
        <p data-home-right-now-description style={{ margin: '8px 0 0', color: tokens.textFaint, fontSize: rem(14), lineHeight: 1.45 }}>{!descriptionInOpen && daypart === 'evening' && currentWindow?.boundaryIsTomorrow && <span style={{ color: tokens.textPrimary, fontWeight: 600 }}>{currentWindowLabel}: </span>}{tone.description}</p>
  );
  // Retrying replaces the notice, so focus moves to Right Now's label instead of being lost.
  const handleRetryMyDay = () => {
    onRetryMyDay?.();
    document.querySelector<HTMLElement>('[data-home-right-now-label]')?.focus();
  };
  // AURA-UX-02-I2 -- a failed My Day load is never presented as an empty day: the timeline's
  // empty state is replaced by this notice (header and "+ Add something" stay available).
  const myDayUnavailableNotice = (
        <SurfaceCard role="alert">
          <div data-home-my-day-unavailable style={{ margin: '-8px 0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, flexWrap: 'wrap' }}>
            <span style={{ ...typography.body, color: tokens.textSecondary }}>Couldn&rsquo;t load your plans for today.</span>
            {onRetryMyDay && <TextButton onClick={handleRetryMyDay} style={{ minHeight: 44 }}>Try again</TextButton>}
          </div>
        </SurfaceCard>
  );
  // One colour for caution everywhere on Home (the timeline's); other tones keep their own.
  const toneColor = tone.pill === 'Caution' ? tokens.caution : toneToken(tone.color);
  // How much of the current named window is left, drawn as a thin line under "46m left" (end minute included, as
  // everywhere else). Nothing is drawn where no such span is known: a gap, no day windows, unavailable timing.
  const spanWindow = (dayWindows ?? []).find((w) => formatWindowName(w.name) === currentWindowLabel && currentWindow?.startTime !== null && w.startMinute <= currentMinuteOfDay && currentMinuteOfDay <= w.endMinute);
  const windowLeft = energyScore === null ? null : spanWindow ? (spanWindow.endMinute - currentMinuteOfDay) / Math.max(1, spanWindow.endMinute - spanWindow.startMinute) : 0;
  // A plan that has not started: changing its time comes first. Done stays available (it records the activity as
  // done now, as it always has), quieter, and can be undone.
  const startsLater = rightNowState.kind === 'IMMINENT_PLAN';
  const moveNowButton = spotlightItem && moveablePlanIdNow && (
                  <TextButton
                    id={`home-move-trigger-${moveablePlanIdNow}`}
                    onClick={() => (movePickerFor === moveablePlanIdNow ? closeMovePicker() : openMovePicker(moveablePlanIdNow))}
                    disabled={movingPlanIds.has(moveablePlanIdNow) || completingPlanIds.has(moveablePlanIdNow) || skippingPlanIds.has(moveablePlanIdNow) || recompositionAccepting}
                    ariaLabel={`Move "${spotlightItem.title}"`}
                    color={startsLater ? undefined : tokens.textSecondary}
                    style={startsLater ? { ...RECOVERY_PILL_STYLE, background: tokens.positiveSoft, marginLeft: 'auto' } : { minHeight: 44, padding: '0 8px' }}
                  >
                    Move
                  </TextButton>
                );
  const doneNowButton = spotlightItem && completablePlanIdNow && (startsLater ? (
                  <TextButton
                    onClick={() => void handleCompleteRightNow(completablePlanIdNow)}
                    disabled={completingPlanIds.has(completablePlanIdNow) || skippingPlanIds.has(completablePlanIdNow) || movingPlanIds.has(completablePlanIdNow) || recompositionAccepting}
                    ariaLabel={`Mark "${spotlightItem.title}" done`}
                    color={tokens.textSecondary}
                    style={{ minHeight: 44, padding: '0 8px' }}
                  >
                    {completingPlanIds.has(completablePlanIdNow) ? 'Saving…' : 'Done'}
                  </TextButton>
  ) : (
                  <SecondaryButton
                    onClick={() => void handleCompleteRightNow(completablePlanIdNow)}
                    disabled={completingPlanIds.has(completablePlanIdNow) || skippingPlanIds.has(completablePlanIdNow) || movingPlanIds.has(completablePlanIdNow) || recompositionAccepting}
                    ariaLabel={`Mark "${spotlightItem.title}" done`}
                    style={{ padding: '6px 16px', fontSize: rem(13), marginLeft: 'auto' }}
                  >
                    {completingPlanIds.has(completablePlanIdNow) ? 'Saving…' : 'Done'}
                  </SecondaryButton>
  ));
  const skipNowButton = spotlightItem && skippablePlanIdNow && (
                  <TextButton
                    onClick={() => void handleSkipRightNow(skippablePlanIdNow)}
                    disabled={skippingPlanIds.has(skippablePlanIdNow) || completingPlanIds.has(skippablePlanIdNow) || movingPlanIds.has(skippablePlanIdNow) || recompositionAccepting}
                    ariaLabel={`Skip "${spotlightItem.title}"`}
                    color={tokens.textSecondary}
                    style={{ minHeight: 44, padding: '0 8px' }}
                  >
                    {skippingPlanIds.has(skippablePlanIdNow) ? 'Skipping…' : 'Skip'}
                  </TextButton>
                );
  const spotlightBlock = spotlightItem && (
            <div>
              {/* Finding E -- PLANNED != RECOMMENDED OPTION: an ACTIVE_PLAN/
               * IMMINENT_PLAN is a commitment the user already made, never
               * described as an "option" (that copy is reserved for a
               * genuine, unplanned OPPORTUNITY). */}
              <div style={{ ...typography.bodyStrong, fontSize: rem(15) }}>
                {planNow && (
                  <button type="button" onClick={() => handleOpenTimelineItem(planNow)} aria-describedby="home-plan-now-details" style={{ display: 'block', width: '100%', minHeight: 44, padding: 0, border: 'none', background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer', overflowWrap: 'anywhere' }}>
                    {rightNowState.kind === 'ACTIVE_PLAN' && `${spotlightItem.title} is happening now.`}
                    {rightNowState.kind === 'IMMINENT_PLAN' && `${spotlightItem.title} starts soon.`}
                    <span aria-hidden="true" style={{ display: 'inline-flex', verticalAlign: '-3px', marginLeft: 4, color: tokens.textMuted }}><Icon name="chevronRight" size={16} /></span>
                  </button>
                )}
                {rightNowState.kind === 'OPPORTUNITY' && `${spotlightItem.title} is a strong option right now.`}
              </div>
              {/* AURA-HOME-FIX-02 (H2) -- personalised, and says what it was checked against. */}
              {rightNowState.kind === 'OPPORTUNITY' && (
                <div data-home-right-now-personal style={{ ...typography.caption, color: tokens.textSecondary, margin: '2px 0 0' }}>
                  For you · checked against your plans, availability, work hours and today&apos;s Panchang
                </div>
              )}
              {/* Goals V2 G3.3 -- SECONDARY tier (title is PRIMARY, existing
                  timing/status/Why stays TERTIARY below): at most one Goal-
                  context line plus one completion-detail line, both plain
                  text (never color/icon-only), entirely conditional on the
                  ALREADY-SELECTED item happening to carry goalContext.
                  Distinct from "Why?" (which explains Aura's OWN placement
                  reasoning, expands lazily, and is never replaced here) --
                  Goal context instead answers "why is this part of my day
                  at all", visible immediately, no toggle needed. */}
              {spotlightGoalContext && (
                <div style={{ ...typography.meta, color: tokens.textSecondary, marginTop: spacing.xs }}>For: {spotlightGoalContext.goal.title}</div>
              )}
              {spotlightCompletionDetail && <div style={{ ...typography.meta, color: tokens.textSecondary, marginTop: 2 }}>{spotlightCompletionDetail}</div>}
              <div
                style={{ display: 'flex', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm, flexWrap: 'wrap' }}
                onClickCapture={(event) => {
                  // AURA-HPG5-V2-I3 (RV-1 fix) -- decided synchronously in the capture
                  // phase, with no deferred reset (in a real browser React's capture and
                  // bubble handlers run in separate native listeners, so a microtask
                  // would run in between). Only the row's own Plan button marks the
                  // spotlight; ANY other click in this row (Move, Done, Why...) marks
                  // the timeline, and handlePlanOpportunity resets after reading, so a
                  // stale SPOTLIGHT can never leak into a later timeline tap.
                  const button = (event.target as HTMLElement | null)?.closest?.('button');
                  planSourceRef.current = button && /^(Plan|Planning…)$/.test((button.textContent ?? '').trim()) ? 'SPOTLIGHT' : 'TIMELINE';
                }}
              >
                {spotlightItem.status && <StatusBadge label={spotlightItem.status} tone={spotlightItem.status === 'Best' ? 'positive' : 'info'} />}
                {/* Finding D -- a Why control only ever renders when a real
                 * explanation exists (fail closed, never a dead no-op), and
                 * activating it now toggles an explanation panel rendered
                 * INLINE right here, sharing state with HomeTimeline's own
                 * row so both stay in sync. */}
                {spotlightExplanation && spotlightExplanation.length > 0 && (
                  <TextButton onClick={() => handleToggleExpand(spotlightItem.id)} aria-expanded={spotlightWhyExpanded}>
                    {spotlightWhyExpanded ? 'Why? ↑' : 'Why? →'}
                  </TextButton>
                )}
                {/* Finding E §4.C -- OPPORTUNITY supports the existing Plan
                 * action, the same canonical CHECK-then-save path
                 * HomeTimeline's own Opportunity rows already use. */}
                {startsLater ? <>{moveNowButton}{doneNowButton}{skipNowButton}</> : <>{doneNowButton}{skipNowButton}{moveNowButton}</>}
                {rightNowState.kind === 'OPPORTUNITY' && (
                  <PrimaryButton
                    onClick={() => handlePlanOpportunity(spotlightItem)}
                    disabled={planningOpportunityId === spotlightItem.id}
                    style={{ padding: '6px 16px', fontSize: rem(13), marginLeft: 'auto' }}
                  >
                    {planningOpportunityId === spotlightItem.id ? 'Planning…' : 'Plan'}
                  </PrimaryButton>
                )}
              </div>
              {/* Home Plan/Add Actions fix -- moved here from far below
               * HomeTimeline (this ticket's own §4/§25): a CHECK/save
               * failure must be visible where the user actually tapped
               * "Plan," not require scrolling past the entire "Your Day"
               * list to discover. `handlePlanOpportunity` already clears
               * this at the start of every new attempt (`setOpportunityError('')`),
               * so a stale error never lingers into a fresh Planning… state. */}
              {visibleCompletionError(completeError, completablePlanIdNow) && (
                <div role="alert" style={{ color: tokens.danger, fontSize: rem(12), marginTop: spacing.xs }}>{visibleCompletionError(completeError, completablePlanIdNow)}</div>
              )}
              {visibleCompletionError(skipError, skippablePlanIdNow) && (
                <div role="alert" style={{ color: tokens.danger, fontSize: rem(12), marginTop: spacing.xs }}>{visibleCompletionError(skipError, skippablePlanIdNow)}</div>
              )}
              {moveablePlanIdNow && movePickerFor === moveablePlanIdNow && spotlightItem && renderMovePicker(moveablePlanIdNow, spotlightItem.title, spotlightItem.start, spotlightItem.metadata?.durationMinutes)}
              {rightNowState.kind === 'OPPORTUNITY' && opportunityError && (
                homeOverlap || (greenLightItem !== null && opportunityErrorItemId === greenLightItem.id) ? null : <div style={{ color: tokens.danger, fontSize: rem(12), marginTop: spacing.xs }}>{opportunityError}</div>
              )}
              {rightNowState.kind === 'OPPORTUNITY' && opportunityOverlapNote(spotlightItem)}
              {rightNowState.kind === 'OPPORTUNITY' && renderHomeOverlap(spotlightItem?.id, 'SPOTLIGHT')}
              {spotlightWhyExpanded && spotlightExplanation && spotlightExplanation.length > 0 && (
                <div style={{ marginTop: spacing.sm, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ ...typography.caption, color: tokens.textMuted, fontWeight: 600 }}>Why this time?</div>
                  {spotlightExplanation.map((line, index) => (
                    <div key={index} style={{ ...typography.caption, color: tokens.textSecondary }}>
                      {line}
                    </div>
                  ))}
                </div>
              )}
            </div>
  );
  const rightNowSection = (
    <div data-home-section="rightNow">
      {/* ============================================================
       * RIGHT NOW
       * ============================================================ */}
      {/* HOME-RHYTHM-01-I1-C -- padding trimmed xxl(24)->xl(20); this card
       * is the single tallest above-the-fold element on mobile (FlowRing +
       * headline + pill + timing line + description), so its own padding
       * is the highest-leverage, lowest-risk trim available without
       * touching the FlowRing/typography/content it wraps. */}
      <SurfaceCard elevated accentColor={toneColor} padding={spacing.xl}>
        <div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
              <div data-home-right-now-label tabIndex={-1} style={{ ...typography.sectionEyebrow, outline: 'none' }}>● Right Now</div>
              {/* AURA-UX-02-I2 (A) -- in a caution period the headline already says so; the badge is not repeated. */}
              {!cautionAppliesNow && <StatusBadge label={tone.pill} tone={toneToStatusTone(tone.color)} />}
            </div>
            <h2 style={{ margin: '6px 0 0', fontFamily: 'var(--as-title-font)', fontSize: rem(20), fontWeight: 700, color: tokens.textPrimary, lineHeight: 1.2 }}>{heroHeadline}</h2>
          </div>
        </div>
            {/* AURA-UX-02-I2 -- one meta line: the period, its time and what is left (the overnight countdown is
             * dropped in the evening). */}
            <div style={{ marginTop: spacing.xs, color: tokens.textSecondary, fontSize: rem(14), display: 'flex', flexWrap: 'wrap', columnGap: spacing.sm }}>
              {/* With no time to show, the badge and headline already name an ordinary gap; its name opens the timing details. */}
              {!(daypart === 'evening' && currentWindow?.boundaryIsTomorrow) && (
                <>
                  {!currentLabelIsHeadline && <span style={{ fontWeight: 600 }}>{currentWindowLabel}</span>}
                  <span style={{ whiteSpace: 'nowrap' }}>{currentTimeRange}</span>
                  <span style={{ whiteSpace: 'nowrap', fontWeight: 600, color: toneColor }}>{remainingText}</span>
                </>
              )}
            </div>
            <TimeLeftLine left={windowLeft} color={toneColor} />
        {/* AURA-UX-02-I2 -- caution guidance is always in the open and complete; the explanation of an ordinary
         * window sits under Other options (or here when there is no disclosure). */}
        {descriptionInOpen && rightNowDescription}
        {/* HOME-RHYTHM-01-I1-A -- dailyBriefing.nextAction/greenLight are
         * fetched (via loadAssistantSignals' existing stale-request-guarded
         * fetch, same object already read above for currentWindowLabel/
         * currentTimeRange) but were never rendered anywhere in the app.
         * Two distinct concepts, kept visually and semantically separate
         * per their actual source (dailyAssistant.ts buildDailyBriefing()):
         * nextAction is a plain timing-state instruction string (never a
         * scheduled commitment, no activityId exists for it -- informational
         * only, no action control); greenLight is the peak/active window's
         * action-card recommendation (title+description+windowType) -- a
         * favorable-timing suggestion, not a commitment, so its optional
         * "Plan this" control reuses the exact same title-only,
         * no-activityId precedent DailyBriefingCard's own "Find time for
         * focused work" button already uses (onPlanClick('Focused work'))
         * rather than inventing an identifier greenLight doesn't carry.
         * Strictly additive single lines, not a new card -- avoids
         * duplicating goodRightNow[0]/spotlightItem's own, separately
         * sourced (selectGoodRightNowCards) recommendation+CTA below. Gated
         * on dailyBriefingStatus === 'available' so a loading/error/
         * unavailable/stale state (already enforced by the existing
         * isLatestBriefingRequest() guard in page.tsx) never shows this --
         * never a fabricated favorable value for any other state.
         *
         * HOME-RHYTHM-01-I1-F1 -- greenLight.windowType is always the SAME
         * window buildDailyBriefing() derives `peak`/`peakWindow`/
         * `briefingState` from (dailyAssistant.ts: `peak = findWindow(windows,
         * 'ABHIJIT') ?? windows[0]`; `greenLight.windowType: peak?.type`;
         * `peakWindow: {name: peakName, startTime: peakStart, endTime:
         * peakEnd}` built from that SAME `peak`), including in the no-ABHIJIT
         * fallback branch -- so briefingState is already the authoritative,
         * non-fabricated temporal-validity signal for greenLight specifically,
         * not a generic unrelated flag. COMPLETED means peakWindow's own
         * endTime has passed; showing greenLight's favorable-activity text as
         * if still current would be misleading (the confirmed P1). No new
         * data field was needed -- peakWindow/briefingState already fully
         * describe greenLight's window and its validity. */}
        {dailyBriefingStatus === 'unavailable' && (
          // PA-3C-C1B-03: honest, non-fabricating disclosure for a
          // legitimate solar no-event condition -- the Right Now card
          // above already renders safely from independently-computed data
          // (never from `dailyBriefing`, which is null here), so this is
          // purely an additive note, not a replacement for anything.
          <p style={{ margin: '7px 0 0', color: tokens.textFaint, fontSize: rem(13), lineHeight: 1.4, fontStyle: 'italic' }}>
            Today's briefing is unavailable because solar timing could not be determined for this location.
          </p>
        )}

        <div>
          {opportunityNow && (
            <div style={{ marginTop: spacing.md, paddingTop: spacing.md, borderTop: `1px solid ${tokens.borderSubtle}` }}>
              <h2 style={LEAD_LABEL_STYLE}>Best option right now</h2>
              {spotlightBlock}
            </div>
          )}
        {/* AURA-UX-02-I2 (E) -- one lead recommendation above; the timing narrative (Next / Coming up)
           * and the personal suggestion for later sit one tap away in a native disclosure (still in the
           * page for assistive tech). The suggestion keeps its own label ("Suggested for you" / "For your
           * goal") so personal, schedule-checked guidance stays distinct from general Panchang guidance. */}
          {rightNowHasMore && (
            <details data-home-right-now-more style={{ marginBottom: -spacing.sm }}>
              <summary style={RIGHT_NOW_MORE_SUMMARY_STYLE}>
                {generalInOptions || greenLightShowable ? 'Ideas and timing' : 'Timing'}
                <DisclosureChevron />
              </summary>
            <div style={{ paddingBottom: spacing.sm }}>
              {!descriptionInOpen && <div style={{ marginBottom: spacing.lg }}>{rightNowDescription}</div>}
              {greenLightShowable && <div style={RIGHT_NOW_GROUP_STYLE}>{renderGreenLight(SecondaryButton)}</div>}
              {greenLightShowable && (
                <p data-home-right-now-provenance style={{ ...typography.caption, fontSize: rem(13), color: tokens.textSecondary, margin: `${spacing.xs}px 0 0` }}>
                  Your suggestion is checked against your plans, availability, work hours and today&apos;s Panchang.
                </p>
              )}
              {dailyBriefingStatus === 'available' && dailyBriefing && hasTimingLines && (
              <div data-home-right-now-timing style={RIGHT_NOW_GROUP_STYLE}>
                <div style={{ ...typography.sectionEyebrow, margin: `0 0 ${spacing.xs}px` }}>Timing</div>
              {/* PANCH-OVERLAP-01-I1 -- PD-01: peakWindow/greenLight only ever
               * name the favorable (ABHIJIT) side; on most weekdays a
               * commencement-caution window (Rahu Kalam/Yama/Gulika) also
               * overlaps part or all of that same span (a geometric
               * certainty, not a rare edge case -- see issue #331). An
               * unqualified "favorable... Plan this" claim during that
               * overlap would be exactly the misleading commencement
               * guidance Timing Search's own resolveOverlappingCandidate()
               * already avoids. `cautionAppliesNow` drives the 'ACTIVE'-state
               * wording (precise to the current minute, via
               * commencementCaution.activeNow); `cautionAppliesToPeakWindow`
               * additionally covers 'UPCOMING' framing using the static
               * whole-window overlapsPeakWindow fact, so the caveat appears
               * before the window even starts, not only once it's active.
               * PD-02: this qualifies the claim, it does not remove the CTA
               * -- Plan's own flow is a general scheduling action, not an
               * implied-favorable-right-now commitment, and a low-stakes
               * activity is never blocked by this. */}
                  {dailyBriefing.nextAction && !nextActionExpired && !cautionAppliesNow && (
                    <p style={{ margin: 0, color: tokens.textSecondary, fontSize: rem(13), lineHeight: 1.4 }}>
                      {dailyBriefing.nextAction}
                    </p>
                  )}
                  {/* AURA-UX-02-I2 (A) -- during a caution period the Right Now description already states it; no repeated "Next:" caution line. */}
                  {/* AURA-HOME-FIX-02 (D3) -- the peak window as a fact, naming
                   * EVERY caution window that overlaps it (static peak-overlap list,
                   * shared describeCautionOverlaps helper) with partial/full
                   * coverage; while ACTIVE, the live list names what applies now. */}
                  {dailyBriefing.briefingState !== 'COMPLETED' && !greenLightExpired && (
                    <p data-home-peak-window style={{ margin: '4px 0 0', color: tokens.textSecondary, fontSize: rem(13), lineHeight: 1.4 }}>
                      <span style={{ color: tokens.textPrimary, fontWeight: 600 }}>{dailyBriefing.briefingState === 'ACTIVE' ? 'Active now: ' : 'Coming up: '}</span>
                      {dailyBriefing.peakWindow?.name ?? 'Peak window'}
                      {dailyBriefing.peakWindow?.startTime && dailyBriefing.peakWindow?.endTime
                        ? ` (${dailyBriefing.peakWindow.startTime}–${dailyBriefing.peakWindow.endTime})`
                        : ''}
                      {cautionAppliesToPeakWindow
                        ? dailyBriefing.briefingState === 'ACTIVE' && activeCautionWindowNames
                          ? ` — ${activeCautionWindowNames} also ${activeCautionCount > 1 ? 'apply' : 'applies'} right now; hold off starting anything important.`
                          : ` — overlaps ${peakCautionOverlapText || 'a commencement caution period'}; hold off starting anything important during the overlap.`
                        : '.'}
                    </p>
                  )}
                  {/* AURA-HOME-FIX-02 (D1/D2) -- the evaluated, personalised
                   * suggestion: an activity AND the exact time the constrained
                   * Timing Search (Find a Time's own evaluation) found suitable --
                   * never an activity recommended merely because a favourable
                   * window is approaching. Honest states when nothing is suitable
                   * or the data could not be read. */}
                  {/* Offered only while its start is still ahead (re-evaluated on
                   * every minute tick); once planned here it shows as planned. */}
                  {/* AURA-HOME-FIX-02 (H2) -- distinct purposes: when Right Now is
                   * already spotlighting this exact activity at this exact time,
                   * Daily Guidance points to it instead of repeating it. */}
              {suggestion && rightNowState.kind === 'OPPORTUNITY' && spotlightItem?.metadata?.activityId === suggestion.activityId && spotlightItem.start === suggestion.opportunity.start && (
                <p data-home-green-light-in-right-now style={{ margin: '4px 0 0', color: tokens.textFaint, fontSize: rem(12), lineHeight: 1.4 }}>
                  Your top suggestion, {suggestion.title.toLowerCase()}, fits right now — see Right Now above.
                </p>
              )}
              {dailyBriefing.greenLight?.status === 'NONE_SUITABLE' && (
                <p data-home-green-light style={{ margin: '4px 0 0', color: tokens.textFaint, fontSize: rem(12), lineHeight: 1.4 }}>
                  No suitable time is left today for {joinTitles(dailyBriefing.greenLight.evaluatedTitles) || 'your usual activities'}.
                  {onPlanClick ? ' ' : ''}
                  {onPlanClick && (
                    <TextButton onClick={() => onPlanClick()} style={{ fontSize: rem(12) }}>
                      Find another day →
                    </TextButton>
                  )}
                </p>
              )}
              {dailyBriefing.greenLight?.status === 'UNAVAILABLE' && (
                <p data-home-green-light style={{ margin: '4px 0 0', color: tokens.textFaint, fontSize: rem(12), lineHeight: 1.4 }}>
                  Personal suggestions are unavailable right now.
                </p>
              )}
              </div>
              )}
              {/* A personal suggestion comes first; general guidance is folded behind it, and open when it is all there is. */}
              {generalInOptions && goodRightNow[0] && (
                <details data-home-right-now-general-option open={generalOpen ?? (generalInUse || !greenLightShowable)} style={{ ...RIGHT_NOW_GROUP_STYLE, paddingTop: 0 }}>
                  <summary
                    style={RIGHT_NOW_MORE_SUMMARY_STYLE}
                    onClick={(event) => { event.preventDefault(); setGeneralOpen((current) => !(current ?? (generalInUse || !greenLightShowable))); }}
                  >
                    {generalHeading}
                    <DisclosureChevron />
                  </summary>
                  <div data-home-right-now-general style={{ ...typography.caption, color: tokens.textFaint, margin: `0 0 ${spacing.xs}px` }}>
                    General Panchang guidance for this window · not checked against your schedule
                  </div>
                  <GoodRightNowCard card={goodRightNow[0]} activeWindowName={activeWindowName} onLogActivity={onLogActivity} operations={operations} onCheckActivity={onCheckActivity} onPlanClick={onPlanClick} onLogged={handleCardLogged} loggedAt={generalLogged?.key === generalCardKey ? generalLogged.at : undefined} cardKey={generalCardKey} onConfirmed={(key, at) => setGeneralLogged({ key, at })} logEntries={logEntries} cautionAppliesNow={cautionAppliesNow} activeCautionWindowNames={activeCautionWindowNames} cautionIsMainWindow={cautionIsMainWindow} onBusyChange={reportGeneralBusy} />
                </details>
              )}
                {rightNowLinks}
          </div>
            </details>
          )}
            {!rightNowHasMore && rightNowLinks}
          {/* Pre-PR review §40 fix: BestForYouSection used to own this CTA
           * for BIRTH_PROFILE_REQUIRED -- removing that section silently
           * dropped it. Never implies personalized timing exists; only
           * ever shown for this exact guidance status. */}
        </div>

        {/* Product-critical Moment/reminder facts that need the owner's
         * attention right now -- folded into Right Now rather than a
         * separate permanent section (architecture: "avoid inserting other
         * permanent intelligence sections"). Genuinely absent most of the
         * time (deriveNextMeaningfulThing returns null far more often than
         * not); tier 3 (a plain upcoming agenda item) is deliberately
         * excluded here -- Your Day's own NEXT tag already owns that. */}
        {nextThing && nextThing.kind !== 'AGENDA_ITEM' && (
          <div style={{ marginTop: spacing.xl, paddingTop: spacing.lg, borderTop: `1px solid ${tokens.borderSubtle}` }}>
            {nextThing.kind === 'MOMENT_UPDATE' && (() => {
              const update = nextThing.update;
              const { day, time } = formatUpdateDateTime(update.eventStartAt, effectiveTimezone);
              const isAccepted = update.type === 'MOMENT_ACCEPTED';
              return (
                <div>
                  <div style={{ fontSize: rem(13), fontWeight: 600, color: isAccepted ? tokens.positive : tokens.caution }}>
                    {isAccepted ? `❤️ ${update.recipientDisplayName ?? 'They'} is in` : `↻ ${update.recipientDisplayName ?? 'They'} want${update.recipientDisplayName ? 's' : ''} another time`}
                  </div>
                  <div style={{ marginTop: spacing.sm, fontSize: rem(14), fontWeight: 600, color: tokens.textPrimary }}>{update.activityTitle}</div>
                  <div style={{ marginTop: 3, fontSize: rem(12), color: tokens.textFaint }}>
                    {isAccepted ? `${day} · ${time}` : `Prefers: ${PREFERENCE_TEXT[update.preference ?? 'NO_PREFERENCE']}`}
                  </div>
                  <div style={{ marginTop: spacing.md, display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
                    <SecondaryButton onClick={() => (isAccepted ? onViewMomentUpdate?.(update.momentToken) : onFindAnotherTimeForMoment?.(update.momentToken))}>
                      {isAccepted ? 'View details' : 'Find another time'}
                    </SecondaryButton>
                    {isAccepted && (
                      <TextButton onClick={() => onViewMomentInvitation?.(update.momentToken)} color={tokens.textMuted}>
                        View invitation
                      </TextButton>
                    )}
                  </div>
                </div>
              );
            })()}
            {nextThing.kind === 'STARTING_SOON' && <StartingSoonCard reminder={nextThing.reminder} onOpen={onOpenReminder} timezone={effectiveTimezone} />}
          </div>
        )}
      </SurfaceCard>
    </div>
  );
  const captureSlot = captureOpen ? (
            <HomeQuickCapture onClose={handleCloseCapture} onSaved={handleCaptureSaved} onSeeSuggestions={handleSeeSuggestions} />
          ) : captureConfirmed ? (
            <div role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginBottom: spacing.md }}>
              <span style={{ ...typography.body, color: tokens.textSecondary }}>Added to Things you want to do</span>
              <TextButton onClick={() => { sessionOp.navigate('/captures'); }}>View →</TextButton>
            </div>
          ) : null;
  const askSection = (
    <>
      {/* ============================================================
       * ASK AURA -- HOME-INTENT-1. Previously a decorative pair of
       * buttons that both unconditionally navigated to Plan regardless
       * of anything "typed" (there was no input to type into). Now a
       * real, accessible text input: non-empty submit hands the exact
       * typed text off into the existing Ask Aura tab/pipeline (never a
       * second classifier/chat UI), empty submit is a pure no-op (no
       * navigation at all -- this is the one deliberate behavior change
       * from the old button, which always navigated). The arrow button
       * is repurposed from its old, functionally-identical no-op into
       * this input's own submit action; the "Ideas" chips below remain
       * the separate, already-explicit, unchanged way to jump straight
       * into Plan with a fixed suggestion.
       * ============================================================ */}
      <div data-home-quick-entry tabIndex={-1}>
        {/* A plain <div>, not a <form> -- HomeDashboard.tsx's existing
         * Move picker is the file's one legitimate <form> (missedRecovery
         * guard check 12/15 asserts exactly one, proving no forked picker
         * exists); Enter-to-submit is wired directly via onKeyDown below
         * instead, so this addition can never trip that unrelated count. */}
        <div style={inputShellStyle}>
          <span style={{ color: tokens.info, fontSize: rem(23) }}>✦</span>
          <FieldLabel htmlFor="home-ask-aura-input" visuallyHidden>
            What would you like to do?
          </FieldLabel>
          <TextInput
            id="home-ask-aura-input"
            type="text"
            value={homeAskAuraInput}
            onChange={(e) => setHomeAskAuraInput(e.target.value)}
            onFocus={() => { if (!openDay) setAskAuraIdeasOpen(true); revealQuickEntry(); }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleHomeAskAuraSubmit();
              }
            }}
            placeholder="Ask or plan…"
            style={promptInputStyle}
          />
          <button type="button" onClick={handleHomeAskAuraSubmit} style={voiceButtonStyle} aria-label="Ask Aura" disabled={!homeAskAuraInput.trim()}>
            <Icon name="arrowRight" size={20} />
          </button>
        </div>
        {(askAuraIdeasOpen || !hasCommitments) && <TextButton onClick={() => { if (askAuraIdeasOpen && hasCommitments) document.querySelector<HTMLElement>('[data-home-quick-entry]')?.focus(); setAskAuraIdeasOpen((open) => !open); }} aria-expanded={askAuraIdeasOpen} color={tokens.textSecondary} style={{ minHeight: 44, padding: 0 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{openDay ? 'More ways to start' : askAuraIdeasOpen ? 'Hide quick starts' : 'Quick starts'}<span aria-hidden="true" style={{ display: 'inline-flex', transform: askAuraIdeasOpen ? 'rotate(180deg)' : undefined }}><Icon name="chevronDown" size={16} /></span></span>
        </TextButton>}
        {askAuraIdeasOpen && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            {PROMPT_CHIPS.filter((chip) => allowWork || !isWorkActivity(findActivityIntent(chip)?.id, 'WORK')).map((chip) => (
              <ActivityChip key={chip} label={chip} onClick={() => onPlanClick?.(chip)} />
            ))}
          </div>
        )}
        {openDay && askAuraIdeasOpen && (
          <div data-home-more-ways style={{ marginTop: spacing.sm, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: spacing.md }}>
            <span data-home-add-something>
              <TextButton onClick={() => { setCaptureConfirmed(false); setCaptureOpen(true); }} style={{ minHeight: 44 }}>+ Add something for later</TextButton>
            </span>
            {captureSlot && <div style={{ alignSelf: 'stretch' }}>{captureSlot}</div>}
            {dayBuilderBlock && <div style={{ alignSelf: 'stretch' }}>{dayBuilderBlock}</div>}
          </div>
        )}
      </div>
    </>
  );
  // The day's first load: its placeholder fills the screen, so the sections after it would be out of sight, and
  // would then jump into view under a finger. They arrive with the day (or with its error) instead.
  const daySettled = useRef(false);
  if (myDayAgenda || myDayUnavailable) daySettled.current = true;
  const dayPending = myDayLoading && !daySettled.current;
  const myDayNotice = myDayAgenda ? undefined : myDayUnavailable ? myDayUnavailableNotice : myDayLoading ? (
    // Fills the screen down to the dock; what comes after Your Day is added with the plans (see `sections`).
    <div key="loading" style={{ display: 'grid', gap: spacing.md }}>
      <Skeleton width="45%" height={44} rounded={22} />
      <SurfaceCard style={{ minHeight: 'max(280px, 60vh)' }}><LoadingBlock label="Loading your day" lines={9} /></SurfaceCard>
    </div>
  ) : undefined;
  const yourDaySection = (
    <>
      {/* ============================================================
       * YOUR DAY
       * ============================================================ */}
      <HomeTimeline
        items={homeTimeline}
        timezone={effectiveTimezone}
        pendingActivities={myDayPendingActivities}
        nextItemId={myDayAgenda?.nextItem?.id}
        spotlightItemId={spotlightItem?.id}
        recoverySlot={renderTimelineRowExtras}
        explanationsById={explanationsById}
        expandedId={expandedTimelineId}
        onToggleExpand={handleToggleExpand}
        onOpenItem={handleOpenTimelineItem}
        onPlanOpportunity={handlePlanOpportunity}
        planningId={planningOpportunityId}
        onAddSomething={openDay ? undefined : handleAddSomething}
        onQuickCapture={openDay ? undefined : () => { setCaptureConfirmed(false); setCaptureOpen(true); }}
        describeItem={planOverlapText}
        quickCaptureSlot={
          <>
            {recompositionSlot}
            {dayNotice}
            {planNow && (
              <div data-home-plan-now={planNow.id} tabIndex={-1} style={PLAN_NOW_STYLE}>
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: spacing.sm }}>
                  <h3 style={LEAD_LABEL_STYLE}>{rightNowState.kind === 'ACTIVE_PLAN' ? 'Happening now' : 'Next, starting soon'}</h3>
                  <span id="home-plan-now-details" style={{ ...typography.meta, color: tokens.textSecondary }}>
                    {planOverlapText(planNow) && <span style={VISUALLY_HIDDEN}>{planOverlapText(planNow)}. </span>}
                    {planNow.end ? formatSuggestionTime(planNow.start, planNow.end, effectiveTimezone) : new Date(planNow.start).toLocaleTimeString('en-US', { timeZone: effectiveTimezone, hour: 'numeric', minute: '2-digit' })}
                    {planNow.metadata?.durationMinutes !== undefined && ` · ${formatActivityDuration({ durationMinutes: planNow.metadata.durationMinutes })}`}
                  </span>
                </div>
                {spotlightBlock}
                {planOverlapNote(planNow)}
              </div>
            )}
            {/* With other rows already shown, missing plans are still named as loading or failed. */}
            {(!isTimelineEmpty || myDayPendingActivities.length > 0) && myDayNotice && <div style={{ marginBottom: spacing.md }}>{myDayNotice}</div>}
            {!openDay && captureSlot}
          </>
        }
        emptyStateExtra={openDay
          ? (!offerPlanDay ? undefined : daypart === 'evening' ? planDayAction : (
            <PrimaryButton onClick={onPlanDay}><span data-home-plan-day-row>Plan my day</span></PrimaryButton>
          ))
          : showDayBuilder ? dayBuilderBlock : undefined}
        emptyStateOverride={myDayNotice}
        isEvening={daypart === 'evening'}
        hiddenItemIds={collapsedMissedItemIds}
      />
      {/* The evening's one main action: set up tomorrow (the night preview in Daily Reflection has its own). */}
      {daypart === 'evening' && onPlanTomorrow && !myDayTomorrowPreview && !dayPending && (
        <div data-home-plan-tomorrow style={{ marginTop: spacing.md }}><PrimaryButton onClick={() => onPlanTomorrow()}>Plan tomorrow</PrimaryButton></div>
      )}
    </>
  );
  const peopleSection = (
    <>
      {/* AURA-MP-3 (design 5.7) -- at most one My People card, after Starting soon and before Goal Rhythm suggestions. */}
      {onPlanWithPerson && onOpenMyPeople && <MyPeopleHomeCard onPlan={onPlanWithPerson} onOpenMyPeople={onOpenMyPeople} />}
    </>
  );
  // AURA-UX-02-I2 (B) -- before the evening, Daily Reflection is one compact, accessible row that
  // expands in place (native <details>: keyboard and screen-reader operable); in the evening it is
  // open and second on Home. The check-in itself is unchanged (Stage 3 redesigns it).
  const reflectionCard = (
        <SurfaceCard>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: spacing.sm, alignItems: 'center', flexWrap: 'wrap' }}>
            <div style={{ ...typography.bodyStrong }}>How did today feel?</div>
            <div
              style={whyAskWrapStyle}
              onMouseEnter={() => setShowReflectionWhy(true)}
              onMouseLeave={() => setShowReflectionWhy(false)}
              onFocus={() => setShowReflectionWhy(true)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setShowReflectionWhy(false);
              }}
            >
              <button type="button" aria-expanded={showReflectionWhy} onClick={() => setShowReflectionWhy((value) => !value)} style={whyAskButtonStyle}>
                Why we ask ⓘ
              </button>
              {showReflectionWhy && (
                <div style={whyAskPanelStyle}>
                  Aura compares how your day felt with when you logged activities, so Insights can learn which windows actually help you.
                </div>
              )}
            </div>
          </div>
          {reflectionSaved && !isEditingReflection ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, marginTop: spacing.lg }}>
              <div data-home-reflection-result tabIndex={-1} style={{ display: 'flex', alignItems: 'center', gap: 8, color: tokens.textSecondary, fontSize: rem(13.5), fontWeight: 600 }}>
                <span aria-hidden="true" style={{ fontSize: rem(12) }}>{selectedReflection === 'PEAK_FLOW' ? '🟢' : selectedReflection === 'LOW' ? '🔵' : '🟡'}</span>
                Today feels {selectedReflection ? formatReflectionLabel(selectedReflection) : 'logged'}
              </div>
              <TextButton onClick={() => setIsEditingReflection(true)} color={tokens.textMuted}>
                Change →
              </TextButton>
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: spacing.sm, marginTop: spacing.lg }}>
                <ReflectionButton label="Low" icon="moodLow" disabled={isSavingReflection} onClick={() => handleReflection('LOW')} />
                <ReflectionButton label="Balanced" icon="moodBalanced" disabled={isSavingReflection} onClick={() => handleReflection('MODERATE')} />
                <ReflectionButton label="Strong" icon="moodStrong" disabled={isSavingReflection} onClick={() => handleReflection('PEAK_FLOW')} />
              </div>
              {isSavingReflection && <div role="status" style={{ color: tokens.textFaint, fontSize: rem(12), marginTop: spacing.sm }}>Saving check-in...</div>}
              {reflectionError && <div role="alert" style={{ color: tokens.danger, fontSize: rem(12), marginTop: spacing.sm }}>{reflectionError}</div>}
            </>
          )}

          {myDayReflection && (
            <p style={{ margin: `${spacing.lg}px 0 0`, color: tokens.textSecondary, fontSize: rem(13.5), lineHeight: 1.4 }}>{myDayReflection.summary}</p>
          )}

          <div style={{ display: 'flex', alignItems: 'flex-start', gap: spacing.md, marginTop: spacing.lg, paddingTop: spacing.lg, borderTop: `1px solid ${tokens.borderSubtle}` }}>
            <div style={{ color: tokens.positive, width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <AuraInsightIcon />
            </div>
            <div style={{ minWidth: 0 }}>
              {/* AURA-INS-01 (PV-F04) -- Home no longer shows the check-in
                * comparison (an observational association, easily read as a
                * causal claim). It lives in Insights with its sample sizes,
                * method and thresholds; Home only points there. */}
              <div style={{ color: tokens.textSecondary, fontSize: rem(13.5), lineHeight: 1.4 }}>
                Your check-ins help you notice patterns in how your days feel over time.
              </div>
              <TextButton onClick={onInsightsClick} style={{ minHeight: 44, fontSize: rem(13) }}>View insights →</TextButton>
            </div>
          </div>

          {/* Preserves the exact existing NIGHT-only gating (myDayOrchestrator.ts
           * only ever populates myDayTomorrowPreview at the NIGHT phase). */}
          {myDayTomorrowPreview && (
            <div style={{ marginTop: spacing.lg, paddingTop: spacing.lg, borderTop: `1px solid ${tokens.borderSubtle}` }}>
              <div style={{ ...typography.sectionEyebrow }}>{myDayTomorrowPreview.headline}</div>
              <p style={{ ...typography.body, marginTop: spacing.sm, lineHeight: 1.5 }}>{myDayTomorrowPreview.narrative}</p>
              {myDayTomorrowPreview.goodForCategories.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
                  {myDayTomorrowPreview.goodForCategories.map((c) => (
                    <ActivityChip key={c.activityId} label={c.label} icon={c.icon} onClick={() => onPlanTomorrow?.(c.label)} />
                  ))}
                </div>
              )}
              <div style={{ marginTop: spacing.md }}>
                <TextButton onClick={() => onPlanTomorrow?.()}>Plan tomorrow →</TextButton>
              </div>
            </div>
          )}
        </SurfaceCard>
  );
  const reflectionSection = daypart === 'evening' ? (
    <div data-home-reflection style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      <SectionHeader label="Daily Reflection" />
      {reflectionCard}
    </div>
  ) : (
    <details data-home-reflection data-home-reflection-compact style={REFLECTION_ROW_STYLE}>
      <summary style={REFLECTION_SUMMARY_STYLE}>
        <h2 style={{ ...typography.bodyStrong }}>Daily Reflection</h2>
        <span style={{ ...typography.caption, color: tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>{reflectionSaved ? 'Checked in today' : 'Check in this evening'} <DisclosureChevron /></span>
      </summary>
      <div style={{ marginTop: spacing.md }}>{reflectionCard}</div>
    </details>
  );

  const allSections: Record<HomeSection, React.ReactNode> = { rightNow: rightNowSection, yourDay: yourDaySection, ask: askSection, people: peopleSection, briefing: briefingSection, reflection: reflectionSection };
  const sections = dayPending ? { ...allSections, ask: null, people: null, briefing: null, reflection: null } : allSections;
  // Your Day comes before quick entry once there is a day to show. The order is kept while quick entry is in use,
  // so it never moves under someone typing.
  const askInUse = askAuraIdeasOpen || homeAskAuraInput.trim().length > 0;
  if (!askInUse) dayFirstRef.current = !myDayAgenda || (daypart === 'evening' ? hasCommitments : homeTimeline.some((item) => item.kind === 'PLAN' || item.kind === 'MOMENT'));
  const dayFirst = dayFirstRef.current;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary }}>
      {/* HOME-RHYTHM-01-I1-C -- gap trimmed from spacing.xxl (24) to
       * spacing.xl (20) between every top-level Home section. No
       * breakpoint exists in this codebase (confirmed during D1: zero
       * @media queries under apps/web), so this is a small, universal
       * tightening rather than a mobile-only rule -- it reduces the
       * vertical budget consumed before a user reaches Right Now's
       * actionable content on a narrow viewport without visibly harming
       * desktop, where the same 4px-per-gap reduction is imperceptible. */}
      <PageHeader
        title={<>{greeting(new Date(), effectiveTimezone, eveningStartMinute(new Date(), effectiveTimezone, workHours))}, {firstName(userName)}</>}
        subtitle={todayLabel(new Date(), effectiveTimezone)}
        rightAction={
          <IconButton
            onClick={onNotificationsClick}
            ariaLabel="Updates"
            badge={
              unreadUpdatesCount > 0 && (
                <span style={{ position: 'absolute', right: 1, top: 0, minWidth: 16, height: 16, borderRadius: 8, background: tokens.danger, color: tokens.textInverse, fontSize: 10, fontWeight: 600, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>
                  {unreadUpdatesCount > 9 ? '9+' : unreadUpdatesCount}
                </span>
              )
            }
          >
            <BellIcon />
          </IconButton>
        }
      />

      {homeSectionOrder(daypart, dayFirst).map((section) => <React.Fragment key={section}>{sections[section]}</React.Fragment>)}
    </div>
  );
}

/** Decorative: the same fact is in words right above it. null = timing unavailable, 0 = no known span. */
function TimeLeftLine({ left, color }: { left: number | null; color: string }) {
  if (left === null || left <= 0) return null;
  return (
    <div aria-hidden="true" data-home-time-left={Math.round(left * 100)} style={{ height: 3, marginTop: spacing.sm, borderRadius: 2, background: tokens.neutralSoft, overflow: 'hidden' }}>
      <div style={{ width: `${Math.min(100, left * 100)}%`, height: '100%', borderRadius: 2, background: color }} />
    </div>
  );
}

function BellIcon() {
  return (
    <svg width="27" height="27" viewBox="0 2 32 32" aria-hidden="true">
      <path d="M12 26a4 4 0 0 0 8 0" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M8.5 23h15c-1.7-2.2-2.3-4.8-2.3-8.2A5.2 5.2 0 0 0 16 9.5a5.2 5.2 0 0 0-5.2 5.3c0 3.4-.6 6-2.3 8.2Z" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinejoin="round" />
    </svg>
  );
}

function AuraInsightIcon() {
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 25V9" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M16 14c-5 0-8-2.5-8-7 5 0 8 2.5 8 7Z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M16 20c5 0 8-2.5 8-7-5 0-8 2.5-8 7Z" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M10 25h12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

/** DR4-B.2 -- `timezone` is the caller's own already-resolved
 * `effectiveTimezone` (HomeDashboard's `timezone ?? FALLBACK_HOME_TZ`),
 * same convention `formatUpdateDateTime` above now uses, never a second,
 * different fallback. `reminder.startAt`/`.endAt` are absolute instants;
 * previously formatted with no `timeZone`, so this card silently used
 * the BROWSER's own local timezone instead of the user's configured one
 * -- the exact bug class DR4-B.1 already fixed in Find a Time. */
function StartingSoonCard({ reminder, onOpen, timezone }: { reminder: AuraReminder; onOpen?: (reminder: AuraReminder) => void; timezone: string }) {
  const start = new Date(reminder.startAt);
  const end = new Date(reminder.endAt);
  const timeOpts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', timeZone: timezone };
  const timeRange = `${start.toLocaleTimeString('en-US', timeOpts)} – ${end.toLocaleTimeString('en-US', timeOpts)}`;
  const participantLine = reminder.participantDisplayName
    ? reminder.momentResponseState === 'ACCEPTED'
      ? `${reminder.participantDisplayName} confirmed`
      : `Waiting for ${reminder.participantDisplayName}`
    : null;
  const actionLabel = reminder.type === 'MOMENT_APPROACHING' ? 'View Moment' : 'Open Plan';

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: spacing.sm }}>
        <span style={{ color: tokens.caution }} aria-hidden="true"><Icon name="bell" size={20} /></span>
        <div style={{ fontSize: rem(14), fontWeight: 600, color: tokens.textPrimary }}>{reminder.activityTitle}</div>
      </div>
      <div style={{ marginTop: spacing.sm, fontSize: rem(13), fontWeight: 600, color: tokens.caution }}>{formatReminderTiming(reminder.minutesUntilStart)}</div>
      <div style={{ marginTop: 3, fontSize: rem(12), color: tokens.textFaint }}>{timeRange}</div>
      {participantLine && <div style={{ marginTop: 3, fontSize: rem(12), color: tokens.textFaint }}>{participantLine}</div>}
      <div style={{ marginTop: spacing.md }}>
        <SecondaryButton onClick={() => onOpen?.(reminder)} style={{ borderColor: 'var(--as-caution-border)', color: tokens.caution, background: tokens.cautionSoft }}>
          {actionLabel}
        </SecondaryButton>
      </div>
    </div>
  );
}

function primaryActionLabel(durationMode: ActivityDurationMode): string {
  if (durationMode === 'INSTANT') return 'Log now';
  if (durationMode === 'FIXED') return 'Do now';
  return 'Start now';
}

const CONFIRMATION_READ_MS = 6000;

function GoodRightNowCard({
  card,
  activeWindowName,
  onLogActivity,
  operations,
  onCheckActivity,
  onPlanClick,
  onLogged,
  logEntries,
  cautionAppliesNow,
  activeCautionWindowNames,
  cautionIsMainWindow = false,
  onBusyChange,
  loggedAt,
  cardKey,
  onConfirmed,
}: {
  card: ActionCard;
  activeWindowName: string;
  onLogActivity?: HomeDashboardProps['onLogActivity'];
  operations?: ActivityOperations;
  onCheckActivity?: CheckActivity;
  onPlanClick?: (activity?: string, activityId?: string) => void;
  onLogged?: (title: string) => void;
  logEntries?: LoggedEntryItem[];
  cautionAppliesNow?: boolean;
  activeCautionWindowNames?: string;
  /** The caution period IS the current window (not an overlap with another one). */
  cautionIsMainWindow?: boolean;
  /** Reports while a picker, a save or its unsettled outcome is showing, and briefly after a confirmation. */
  onBusyChange?: (busy: boolean) => void;
  /** This activity was already confirmed in this window by an earlier mount of the card. */
  loggedAt?: string;
  /** Day, activity and window this card stands for; a confirmation belongs to the one it was logged under. */
  cardKey?: string;
  onConfirmed?: (key: string, at: string) => void;
}) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  const onConfirmedRef = useRef(onConfirmed);
  onConfirmedRef.current = onConfirmed;
  const loggedUnderKeyRef = useRef(cardKey ?? '');
  const [status, setStatus] = useSessionState<'idle' | 'loading' | 'logged' | 'pending' | 'unresolved' | 'error'>(loggedAt ? 'logged' : 'idle');
  const [loggedAtLabel, setLoggedAtLabel] = useSessionState(loggedAt ?? '');
  const [errorText, setErrorText] = useSessionState("Couldn't log. Try again.");
  const [showDurationPicker, setShowDurationPicker] = useSessionState(false);
  // A confirmation stays in place long enough to be read before another lead may take over.
  const [confirmationRead, setConfirmationRead] = useSessionState(Boolean(loggedAt));
  useEffect(() => {
    if (status !== 'logged' || !loggedAtLabel) return;
    onConfirmedRef.current?.(loggedUnderKeyRef.current, loggedAtLabel);
    const timer = setTimeout(() => setConfirmationRead(true), CONFIRMATION_READ_MS);
    return () => clearTimeout(timer);
  }, [status, loggedAtLabel, setConfirmationRead]);
  const busy = showDurationPicker || (status === 'logged' ? !confirmationRead : status !== 'idle');
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const loggingRef = useRef(false);
  // AURA-ANDROID-REL-04 R15 -- THE operation this card started (its request id), or the still-open operation it
  // reattaches to after a remount / refresh / restart. Its state comes ONLY from the ID-keyed projection; a list,
  // a title match among server rows or an empty queue view never releases it.
  const [operationId, setOperationId] = useSessionState<string | null>(null);
  // R16: the user explicitly chose to log a SEPARATE activity although an earlier one is still open.
  const [separate, setSeparate] = useSessionState(false);

  const definition = card.activityId ? getActivityDefinition(card.activityId) : undefined;
  const action: ImmediateAction = definition?.experience.immediateAction ?? card.immediateAction ?? 'LOG_NOW';
  const durationMode: ActivityDurationMode = definition?.experience.durationMode ?? 'USER_SELECTED';
  const catalogTitle = card.activityId ? FULL_ACTIVITY_CATALOG.find((activity) => activity.id === card.activityId)?.title : undefined;
  const planTitle = catalogTitle ?? card.title;
  const startOfToday = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }, []);
  const attachable = findAttachableOperation(operations, { activityTitle: planTitle, activityId: card.activityId, logSource: 'AURA_DO_NOW', sinceMs: startOfToday });
  const operation = operationId ? operations?.[operationId] : undefined;

  useEffect(() => {
    if (!operationId && !separate && attachable && status === 'idle') {
      loggedUnderKeyRef.current = cardKey ?? ''; // the still-open log is this card's own activity, now
      setOperationId(attachable.clientRequestId);
    }
  }, [operationId, separate, attachable, status, cardKey, setOperationId]);

  // R15 -- the card follows its operation's outcome (by request id).
  useEffect(() => {
    if (!operation || status === 'loading') return;
    if (operation.status === 'confirmed') {
      if (status !== 'logged') { setStatus('logged'); setLoggedAtLabel(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })); }
    } else if (operation.status === 'pending') {
      if (status !== 'pending') setStatus('pending');
    } else if (operation.status === 'unresolved') {
      if (status !== 'unresolved') setStatus('unresolved');
    } else if (status === 'pending' || status === 'unresolved') {
      // failed / discarded: resolved by evidence -- a separate operation may now start under a new id.
      setOperationId(null);
      setStatus('idle');
    }
  }, [operation, status]);

  // A settled confirmation never carries over to another day, activity or window shown by the same card.
  useEffect(() => {
    if (status !== 'logged' || loggedUnderKeyRef.current === (cardKey ?? '')) return;
    loggedUnderKeyRef.current = cardKey ?? '';
    setOperationId(null);
    setConfirmationRead(false);
    setStatus('idle');
  }, [status, cardKey, setOperationId, setConfirmationRead, setStatus]);

  const runLog = async (call: () => Promise<ActivityLogResult>) => {
    if (loggingRef.current || status === 'loading' || !onLogActivity) return;
    loggingRef.current = true;
    loggedUnderKeyRef.current = cardKey ?? '';
    setStatus('loading');
    setShowDurationPicker(false);
    try {
      const outcome = await call();
      if (outcome === 'unresolved') {
        setStatus('unresolved');
      } else if (outcome === 'pending') {
        setStatus('pending');
      } else {
        setStatus('logged');
        setLoggedAtLabel(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
        triggerHaptic('success');
        return true;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      // R16: the shared recovery contract withheld a fresh submission -- follow THAT operation (its original id).
      const recovered = recoveryOperationOf(err);
      if (recovered) { setOperationId(recovered); setSeparate(false); }
      if (message === UNVERIFIED_ACTIVITY_MESSAGE) { setStatus('unresolved'); return; }
      setErrorText("Couldn't log. Try again.");
      setOperationId(null);
      setStatus('error');
    } finally {
      loggingRef.current = false;
    }
    return false;
  };

  const logWithDuration = async (durationMinutes: number) => {
    if (!onLogActivity) return;
    onLogged?.(planTitle);
    const asSeparate = separate;
    setSeparate(false);
    const confirmed = await runLog(() => onLogActivity(planTitle, undefined, undefined, activeWindowName, durationMinutes, 'AURA_DO_NOW', definition?.muhurta.significance, card.activityId, { onOperation: (id) => setOperationId(id), separate: asSeparate }));
    if (confirmed) {
      sessionOp.track('ACTIVITY_LOGGED_NOW', {
        metadata: {
          ...(card.activityId ? { activityId: card.activityId } : {}),
          source: 'HOME',
          windowType: normalizeWindowType(activeWindowName),
          actionType: action === 'BOTH' ? 'START_NOW' : (action as 'LOG_NOW' | 'START_NOW'),
          durationMode,
          durationMinutes,
        },
      });
    }
  };

  // R15: Retry resumes THIS operation (same request id and body); never a new one.
  const retryOperation = async () => {
    if (!onLogActivity || !operationId) return;
    await runLog(() => onLogActivity(planTitle, undefined, undefined, activeWindowName, undefined, 'AURA_DO_NOW', undefined, card.activityId, { retryOf: operationId }));
  };
  const checkOperation = async () => {
    if (!onCheckActivity || loggingRef.current) return;
    loggingRef.current = true;
    if (!operationId) loggedUnderKeyRef.current = cardKey ?? '';
    try {
      const next = await onCheckActivity(operationId ?? undefined);
      if (next === 'confirmed') { setStatus('logged'); setLoggedAtLabel(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })); }
      else if (next === 'pending') setStatus('pending');
      else if (next === 'failed' || next === 'discarded') { setOperationId(null); setStatus('idle'); }
      else setStatus('unresolved');
    } catch {
      setStatus('unresolved');
    } finally {
      loggingRef.current = false;
    }
  };

  const handlePrimaryClick = () => {
    if (durationMode === 'INSTANT') {
      logWithDuration(0);
    } else if (durationMode === 'FIXED') {
      logWithDuration(definition?.experience.defaultDurationMinutes ?? 10);
    } else {
      setShowDurationPicker(true);
    }
  };

  if (status === 'unresolved') {
    return (
      <div style={goodRightNowCardStyle} data-operation-state="unresolved">
        <span style={CARD_TITLE_ROW_STYLE}>
          <span style={{ color: tokens.accent, display: 'inline-flex' }} data-activity-icon aria-hidden="true"><Icon name={activityIconForCategory(card.category)} size={22} /></span>
          <span>{card.title}</span>
        </span>
        <span role="status" style={{ marginTop: 'auto', paddingTop: 8, color: tokens.caution, fontSize: rem(12), fontWeight: 600 }}>{UNVERIFIED_ACTIVITY_MESSAGE}</span>
        <div style={{ display: 'flex', gap: 5, marginTop: 6, width: '100%' }}>
          <button type="button" onClick={checkOperation} style={{ ...goodRightNowActionButtonStyle, flex: 1 }} aria-label={`Check again ${planTitle}`}>Check again</button>
          {operationId && operation && operation.retryable !== false && <button type="button" onClick={retryOperation} style={{ ...goodRightNowActionButtonStyle, flex: 1 }} aria-label={`Retry ${planTitle}`}>Retry</button>}
        </div>
        {/* R16: a deliberately separate activity (identical intent allowed) -- never a silent replacement */}
        <button type="button" onClick={() => { setSeparate(true); setOperationId(null); setStatus('idle'); }} style={{ ...goodRightNowSecondaryLinkStyle, marginTop: 4 }} aria-label={`Log ${planTitle} as a separate activity`}>Log as a separate activity</button>
      </div>
    );
  }

  if (status === 'logged' || status === 'pending') {
    return (
      <div style={goodRightNowCardStyle}>
        <span style={CARD_TITLE_ROW_STYLE}>
          <span style={{ color: tokens.accent, display: 'inline-flex' }} data-activity-icon aria-hidden="true"><Icon name={activityIconForCategory(card.category)} size={22} /></span>
          <span>{card.title}</span>
        </span>
        {status === 'logged' ? (
          <span style={{ marginTop: 'auto', paddingTop: 8, color: tokens.positive, fontSize: rem(12), fontWeight: 600 }}>✓ Logged at {loggedAtLabel}</span>
        ) : (
          <span style={{ marginTop: 'auto', paddingTop: 8, color: tokens.caution, fontSize: rem(12), fontWeight: 600 }}>⏳ Not confirmed yet</span>
        )}
      </div>
    );
  }

  return (
    <div style={goodRightNowCardStyle}>
      {/* AURA-UX-02-I2 (A) -- the activity keeps ONE activity-specific caution line (below) while a
       * caution period is active (PANCH-334 safeguard); the separate caution pill is not repeated. */}
      <span style={CARD_TITLE_ROW_STYLE}>
        <span style={{ color: tokens.accent, display: 'inline-flex' }} data-activity-icon aria-hidden="true"><Icon name={activityIconForCategory(card.category)} size={22} /></span>
        <span>{card.title}</span>
      </span>
      {cautionAppliesNow && (
        // PANCH-FOLLOWUP-334-P1-B -- a dedicated line for the caution window
        // name(s), so they have their own width budget instead of fighting
        // the single-line-truncated description below for space (a real
        // two-window overlap, e.g. "Rahu Kalam and Gulika Kalam", could
        // otherwise be clipped away by the description's own ellipsis --
        // confirmed by independent review). A 2-line clamp (not single-line
        // ellipsis) keeps a realistic 1-2 window overlap fully readable;
        // only a hypothetical 3+ window overlap would ever clip, and never
        // by inventing an abbreviation. Echoes the Right Now hero's own
        // established caution voice/wording (see the tone override above)
        // for cross-surface consistency, never a separately-invented phrase.
        <span
          style={{
            marginTop: 4,
            color: tokens.caution,
            fontSize: rem(12),
            fontWeight: 650,
            lineHeight: 1.35,
            width: '100%',
          }}
        >
          {activeCautionWindowNames || 'A caution period'} {cautionIsMainWindow ? '' : 'also '}active — hold off starting anything important
        </span>
      )}
      {!(cautionAppliesNow && cautionIsMainWindow) && (
        <span style={{ marginTop: 4, color: tokens.textSecondary, fontSize: rem(13), lineHeight: 1.4, width: '100%' }}>
          {card.description}
        </span>
      )}
      <div style={{ marginTop: 'auto', paddingTop: 8, width: '100%' }}>
        {action === 'PLAN' ? (
          <button type="button" onClick={() => onPlanClick?.(planTitle, card.activityId)} style={goodRightNowActionButtonStyle} aria-label={`Plan ${planTitle}`}>
            Plan
          </button>
        ) : showDurationPicker ? (
          <DurationPicker options={definition?.experience.suggestedDurations ?? [30, 60, 90]} onSelect={logWithDuration} onCancel={() => setShowDurationPicker(false)} />
        ) : (
          <button
            type="button"
            onClick={handlePrimaryClick}
            disabled={status === 'loading'}
            style={{ ...goodRightNowActionButtonStyle, opacity: status === 'loading' ? 0.6 : 1, cursor: status === 'loading' ? 'default' : 'pointer' }}
            aria-label={`${primaryActionLabel(durationMode)} ${planTitle}`}
          >
            {status === 'loading' ? 'Logging…' : primaryActionLabel(durationMode)}
          </button>
        )}
        {status === 'error' && <div style={{ color: tokens.dangerAlt, fontSize: rem(12), marginTop: 5 }}>{errorText}</div>}
      </div>
    </div>
  );
}

function DurationPicker({ options, onSelect, onCancel }: { options: number[]; onSelect: (minutes: number) => void; onCancel: () => void }) {
  return (
    <div>
      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
        {options.map((minutes) => (
          <button key={minutes} type="button" onClick={() => onSelect(minutes)} aria-label={`Start now for ${minutes} minutes`} style={{ ...goodRightNowActionButtonStyle, width: 'auto', flex: '1 1 auto', minWidth: 0, padding: '0 6px' }}>
            {minutes}m
          </button>
        ))}
      </div>
      <button type="button" onClick={onCancel} style={{ ...goodRightNowSecondaryLinkStyle, marginTop: 5 }}>
        Cancel
      </button>
    </div>
  );
}

function ReflectionButton({ label, icon, disabled, onClick }: { label: string; icon: IconName; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '8px 2px', minWidth: 0, minHeight: 64, borderRadius: 10, border: `1px solid ${tokens.borderDefault}`, background: tokens.cellBg, color: tokens.textPrimary, fontSize: 'min(0.8125rem, 4vw)', fontWeight: 600, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
      <span aria-hidden="true" style={{ display: 'inline-flex', color: label === 'Strong' ? tokens.positive : label === 'Balanced' ? tokens.caution : tokens.info }}><Icon name={icon} size={24} /></span>
      {label}
    </button>
  );
}

function formatReflectionLabel(outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW') {
  if (outputLevel === 'LOW') return 'Low';
  if (outputLevel === 'PEAK_FLOW') return 'Strong';
  return 'Balanced';
}

const inputShellStyle: React.CSSProperties = {
  minHeight: 56,
  border: `1px solid ${tokens.panelBorder}`,
  borderRadius: theme.radius.md,
  background: tokens.cardBg,
  boxShadow: tokens.cardShadow,
  display: 'grid',
  gridTemplateColumns: '28px minmax(0, 1fr) 44px',
  alignItems: 'center',
  gap: 7,
  padding: '0 10px 0 13px',
  width: '100%',
  boxSizing: 'border-box',
};

// HOME-INTENT-1 -- was `promptButtonStyle`, for the old decorative
// `<button>`; renamed now that it styles a real `<input>` sitting
// borderless/transparent inside `inputShellStyle`'s own pill shell.
const promptInputStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: tokens.textPrimary,
  fontSize: rem(16),
  textAlign: 'left',
  padding: 0,
  // AURA-UX-02-I2 -- shrinks instead of clipping at 320px / large text.
  flex: 1,
  minWidth: 0,
  textOverflow: 'ellipsis',
};

const voiceButtonStyle: React.CSSProperties = {
  width: 42,
  height: 42,
  borderRadius: 21,
  border: `1px solid ${tokens.borderDefault}`,
  background: tokens.neutralSoft,
  color: tokens.textPrimary,
  display: 'grid',
  placeItems: 'center',
  padding: 0,
  cursor: 'pointer',
};

const whyAskWrapStyle: React.CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  justifyContent: 'flex-end',
  zIndex: 2,
};

const whyAskButtonStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: tokens.textFaint,
  fontSize: rem(13),
  fontWeight: 600,
  padding: 0,
  minHeight: 44,
  margin: '-10px 0',
  cursor: 'pointer',
};

const whyAskPanelStyle: React.CSSProperties = {
  position: 'absolute',
  right: 0,
  top: 'calc(100% + 8px)',
  width: 'min(300px, calc(100vw - 48px))',
  border: `1px solid ${tokens.panelBorder}`,
  borderRadius: 10,
  background: tokens.surfaceRaised,
  boxShadow: '0 18px 34px rgba(0, 0, 0, 0.22)',
  color: tokens.textSecondary,
  fontSize: rem(12),
  lineHeight: 1.45,
  padding: 11,
  textAlign: 'left',
};

const CARD_TITLE_ROW_STYLE: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: spacing.sm, color: tokens.textPrimary, fontSize: rem(15), fontWeight: 600, lineHeight: 1.3 };

const goodRightNowCardStyle: React.CSSProperties = {
  marginTop: spacing.sm,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  textAlign: 'left',
  // AURA-UX-02-I2 -- flat inside Right Now (no card-in-card).
  minHeight: 0,
  border: 'none',
  borderRadius: 0,
  background: 'transparent',
  padding: 0,
};

const goodRightNowActionButtonStyle: React.CSSProperties = {
  padding: '0 20px',
  minHeight: 44,
  border: `1px solid ${tokens.accentBorder}`,
  borderRadius: theme.radius.md,
  background: tokens.positiveSoft,
  color: tokens.positive,
  fontSize: rem(13),
  fontWeight: 600,
  cursor: 'pointer',
};

const goodRightNowSecondaryLinkStyle: React.CSSProperties = {
  display: 'block',
  width: '100%',
  textAlign: 'center',
  marginTop: 6,
  border: 'none',
  background: 'transparent',
  color: tokens.textMuted,
  fontSize: rem(12),
  fontWeight: 600,
  cursor: 'pointer',
  padding: 0,
  minHeight: 44,
};

// AURA-UX-02-I2 -- missed-plan recovery as compact pills (40px targets).
const RECOVERY_PILL_STYLE: React.CSSProperties = {
  minHeight: 44,
  padding: '0 clamp(10px, 3.6vw, 16px)',
  borderRadius: 999,
  background: 'transparent',
  border: `1px solid ${tokens.accentBorder}`,
  color: tokens.positive,
  fontSize: rem(14),
  fontWeight: 600,
};
const RECOVERY_PILL_QUIET_STYLE: React.CSSProperties = {
  ...RECOVERY_PILL_STYLE,
  background: 'transparent',
  border: `1px solid ${tokens.borderDefault}`,
  color: tokens.textSecondary,
};

// A bulk change, so it does not look like the Review / Hide toggle beside it.
const DAY_ACTION_TEXT_STYLE: React.CSSProperties = { minHeight: 44, padding: 0, color: tokens.accent, fontSize: rem(14), fontWeight: 600 };

const SKIP_ALL_STYLE: React.CSSProperties = { minHeight: 44, padding: '0 4px', fontSize: rem(13), textDecoration: 'underline', textUnderlineOffset: 3 };

const DAY_ACTION_PILL_STYLE: React.CSSProperties = {
  minHeight: 44,
  padding: '0 12px',
  borderRadius: 999,
  border: `1px solid ${tokens.borderDefault}`,
  background: tokens.cardBg,
  color: tokens.accent,
  fontSize: rem(13),
  fontWeight: 600,
};

/** A short confirmation or result under Your Day's actions. */
const DAY_NOTICE_STYLE: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm, padding: `${spacing.xs}px ${spacing.md}px`, marginBottom: spacing.md, borderRadius: theme.radius.md, background: tokens.surfaceSubtle, border: `1px solid ${tokens.borderSubtle}` };

const UNDO_TEXT_STYLE: React.CSSProperties = { ...typography.body, color: tokens.textPrimary, flex: '1 1 160px', overflowWrap: 'anywhere' };

/** The same text on a line of its own in the stacked notice, where a flex-basis would set its height. */
const NOTICE_LINE_STYLE: React.CSSProperties = { ...UNDO_TEXT_STYLE, flex: '0 0 auto', padding: `${spacing.xs}px 0` };

const LEAD_LABEL_STYLE: React.CSSProperties = { ...typography.sectionEyebrow, marginBottom: 2 };

/** The plan happening now or about to start, at the top of Your Day. */
const PLAN_NOW_STYLE: React.CSSProperties = { background: tokens.cardBg, border: `1px solid ${tokens.accentBorder}`, borderRadius: theme.radius.lg, boxShadow: tokens.cardShadow, padding: spacing.lg, marginBottom: spacing.md };

/** One group inside Right Now's disclosure, separated from the previous one. */
const RIGHT_NOW_GROUP_STYLE: React.CSSProperties = { marginTop: spacing.md, paddingTop: spacing.md, borderTop: `1px solid ${tokens.borderSubtle}` };

const RIGHT_NOW_MORE_SUMMARY_STYLE: React.CSSProperties = {
  outlineOffset: -4,
  minHeight: 44,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  cursor: 'pointer',
  color: tokens.textSecondary,
  fontSize: rem(13),
  fontWeight: 500,
  listStyle: 'none',
};

const REFLECTION_ROW_STYLE: React.CSSProperties = {
  background: tokens.cardBg,
  border: `1px solid ${tokens.cardBorder}`,
  boxShadow: tokens.cardShadow,
  borderRadius: theme.radius.lg,
  padding: `0 ${spacing.lg}px`,
};
const REFLECTION_SUMMARY_STYLE: React.CSSProperties = {
  minHeight: 52,
  padding: '6px 0',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: spacing.md,
  cursor: 'pointer',
  listStyle: 'none',
};

function DisclosureChevron() {
  return <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={16} /></span>;
}

const VISUALLY_HIDDEN: React.CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 };

/** AURA-UX-02-I2 (C) -- a missed plan's action group. Using it (focus or click, so also where a tap does not
 * focus buttons) reports back, and Home keeps the missed review open around the user. */
function MissedRecoveryGroup({ planId, onUse, children, ...group }: { role: 'group'; 'aria-label': string; planId: string; onUse: () => void; children: React.ReactNode }) {
  return (
    <div {...group} data-missed-recovery={planId} onFocusCapture={onUse} onClickCapture={onUse}>
      {children}
    </div>
  );
}
