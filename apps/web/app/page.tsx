'use client';

import { createSessionOperation, SessionOperationProvider, useSessionOperation, useSessionState } from '../lib/sessionOperation';
import { isNotDispatchedError, isSessionFencedError, sharedTransport } from '../lib/apiTransport';
import React, { useEffect, useMemo, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import { computeSolarEphemeris, isSolarError } from '../../../packages/astronomy/src/ephemeris';
import {
  computePanchangWindows,
  evaluatePanchangOverlap,
  getActiveWindow,
  SolarWindowType,
  WeekdayIndex,
} from '../../../packages/panchang/src/windows';
import { computeDailyEnergyInsight } from '../lib/scoreEngine';
import { computeOnboardingRecommendation } from '../lib/onboardingRecommendation';
import { computeCurrentWindowStatus } from '../lib/currentWindowStatus';
import { getActionCards, ActionCard } from '../../../packages/recommendation/src/actionCards';
import { findActivityIntent } from '../../../packages/recommendation/src/personalizedTasks';
import type { PersonalMuhurtaContext } from '../../../packages/recommendation/src/auraFitEngine';
import type { DailyBriefing, PlanningHorizon } from '../../../packages/recommendation/src/dailyAssistant';
import type { TimingSearchDateRange, TimingSearchMode, TimingTimePreference } from '../../../packages/recommendation/src/timingSearch';
import type { TimingSearchResponseWithDailyRhythm } from '../lib/timingSearchDailyRhythm';
import type { AuraUpdatesResponse } from '../lib/auraUpdates';
import type { AuraReminder } from '../lib/auraReminders';
import type { DailyAgenda, DailyAgendaItem } from '../lib/dailyAgenda';
import type { DailyStory } from '../lib/dailyStory';
import type { DailyReflection } from '../lib/dailyReflection';
import type { TomorrowPreview } from '../lib/tomorrowPreview';
import { shouldRefreshMyDayForDateChange } from '../lib/myDayRefreshPolicy';
import { readOfflineQueueView, toPendingLoggedEntry, mergeConfirmedLogEntries, selectQueueItemsToReconstruct } from '../lib/offlineHabitQueue';
import { readActivityOperations, onOperationsChanged, storedOperationOf, type StoredOperation } from '../lib/offlineHabitQueue';
import { fetchVerifiedSession, subscribeAccount, getAccountEpoch, getVerifiedAccount, AccountUnavailableError, startForegroundReverification, captureAccountBinding } from '../lib/accountSession';
import { installAccountBoundFetch } from '../lib/accountBoundFetch';
import { readLegacySnapshot } from '../lib/offlineHabitQueue';
import { UPGRADE_MESSAGE } from '../lib/activitySync';
import { submitActivityLog, checkActivityOperation, operationStatusOf, OFFLINE_MESSAGE, type HabitLogPayload } from '../lib/activitySync';
import { UNVERIFIED_ACTIVITY_MESSAGE, ActivityRecoveryRequiredError, findRecoverableOperation, unresolvedOperations, type ActivityLogResult, type ActivityOperationRequest, type ActivityOperations, type ActivityOperationView, type OperationStatus } from '../lib/pendingReplayReconciliation';
import { refreshAfterHomeCompletion } from '../lib/homeRefresh';
import { isPlanList, PlanSaveIdentities } from '../lib/planWriteOutcome';
import type { ReflectionChange } from '../lib/reflectionClient';
import { useReflectionDay } from '../lib/useReflectionDay';
import { emptyAskConversation, type AskConversation } from '../lib/askAuraConversation';
import { createPlanWriteRefreshRule, type PlanWriteRefreshRule } from '../lib/planWriteRefresh';
import { selectTodaysPendingActivities } from '../lib/myDayPendingOverlay';
import type { GuidanceUiState } from '../lib/bestForYouViewModel';
import { buildHomeGoalRhythmSuggestions, type GoalRhythmHomeResponse, type HomeGoalRhythmSuggestion, type HomePausedGoalRhythm } from '../lib/homeGoalRhythmSuggestions';
import { createAskAuraHandoff, type AskAuraHandoffRequest } from '../lib/homeAskAuraHandoff';

// UI Modules
import { HomeDashboard } from '../components/HomeDashboard';
import { TimelineView } from '../components/Timeline';
import { AskAuraView } from '../components/AskAuraView';
import { CalendarViewSection, LoggedEntryItem } from '../components/CalendarViewSection';
import { InsightsView } from '../components/InsightsView';
import { NavDock, navSectionForTab, type NavSection } from '../components/NavDock';
import { useThemeScope } from '../components/useThemeScope';
import { calmThemeForTab, THEME_HINT_KEY } from '../lib/uxThemeScope';
import { workHoursFromUser, type HomeWorkHours, type UserWorkHoursFields } from '../lib/homeLayout';
import { LoadingBlock } from '../components/Skeleton';
import { WindowShiftToast } from '../components/WindowShiftToast';
import { UnsavedChangesDialog } from '../components/UnsavedChangesDialog';
import { LocationTrustBanner } from '../components/LocationTrustBanner';
import { OnboardingJourney } from '../components/OnboardingJourney';
import { PlanWithAuraView } from '../components/PlanWithAuraView';
import { YouView } from '../components/YouView';
import { MyReflectionsView } from '../components/MyReflectionsView';
import { MyRhythmView } from '../components/MyRhythmView';
import { PanchangCalendarView, type PanchangFindTimeHandoff } from '../components/PanchangCalendarView';
import { MuhurthamFinderView } from '../components/MuhurthamFinderView';
import { PeopleView } from '../components/PeopleView';
import { ExploreView } from '../components/ExploreView';
import { PalmistryView, isPalmistryAvailable, PALMISTRY_EXPLORE_CARD } from '../components/PalmistryView';
import { NumerologyView, isNumerologyAvailable, NUMEROLOGY_EXPLORE_CARD } from '../components/NumerologyView';
import { UpdatesView } from '../components/UpdatesView';
import { ForwardPlannerView } from '../components/ForwardPlannerView';

import { BirthChartSection } from '../components/BirthChartSection';
import { LoginScreen } from '../components/LoginScreen';
import { useCurrentMinuteOfDay } from '../lib/useCurrentMinuteOfDay';
import { resolveTzOffsetMinutes, getDatePartsInTimezone } from '../lib/timezone';
import { formatDisplayName } from '../lib/displayName';
import { trackEvent } from '../lib/trackEvent';
import { generateClientRequestId } from '../lib/clientId';
import { fetchSessionBootstrap, SIGN_OUT_FAILED_MESSAGE } from '../lib/sessionClient';
import { sessionStore } from '../lib/sessionStore';

import { requestLeave } from '../lib/unsavedChanges';
import { useAndroidBackButton } from '../lib/useAndroidBackButton';
import { performSignOut, signOutOutcomeMessage, type SignOutResult } from '../lib/signOut';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import type { PersonPlanHandoff } from '../lib/myPeopleOccasionUi';
import {
  loadNotificationPrefs,
  saveNotificationPrefs,
  syncWindowNotifications,
  clearWindowNotifications,
  getWindowAlertPermission,
  loadAlertConsent,
  saveAlertConsent,
  getAlertCancelFailed,
  subscribeAlertCancelFailed,
  ALERT_CANCEL_FAILED_TEXT,
  requestWindowAlertPermission,
  DEFAULT_NOTIFICATION_PREFS,
  NotificationPrefs,
  type AlertPermission,
} from '../lib/windowNotifications';

// The work-hour fields are display-only here: they decide when Home's evening begins.
interface SessionUser extends UserWorkHoursFields {
  id: string;
  email: string;
  cityName: string;
  latitude: number;
  longitude: number;
  timezone: string;
  /** Onboarding V1 PR 1 -- Location Trust Foundation. An ISO timestamp
   * string (as it arrives over JSON) or null -- never parsed into a
   * `Date` here, since every consumer only ever needs "is this null or
   * not" (see `locationConfirmed` derivations below), matching this
   * client type's own existing convention of carrying wire-shaped
   * values, not domain `Date` objects. */
  locationConfirmedAt: string | null;
  remindersEnabled: boolean;
  reminderLeadMinutes: number;
  dayBuilderEnabled: boolean;
  dayBuilderMutedGroups: string[];
  dayBuilderPriorities: string[];
  dayBuilderPriorityPersonIds: string[];
  dayBuilderPrioritiesPromptDismissed: boolean;
}

interface PlannedActivityState {
  id: string;
  title: string;
  icon?: string | null;
  status: 'UPCOMING' | 'LOGGED' | 'CANCELLED' | 'SKIPPED' | 'MOVED';
  plannedStartAt: string;
  plannedEndAt: string;
  durationMinutes: number;
  windowType?: string | null;
  windowLabel?: string | null;
  matchLabel?: string | null;
  recommendation?: string | null;
}

const FALLBACK_TZ = 'Asia/Kolkata';

type LogSource = 'AURA_PLANNED' | 'AURA_DO_NOW' | 'MANUAL' | 'OVERRIDE_CAUTION';
type ActivitySignificance = 'LOW' | 'MEDIUM' | 'HIGH';

function inferActivitySignificance(activityTitle: string): ActivitySignificance {
  return findActivityIntent(activityTitle)?.significance ?? 'MEDIUM';
}

function isFrictionWindow(windowName: string): boolean {
  const normalized = windowName.toUpperCase();
  return normalized.includes('RAHU') || normalized.includes('YAMA');
}

/** I2-R8: a dispatched write whose outcome could not be confirmed -- never reported as "not logged". */
const UNCONFIRMED_LOG_MESSAGE = "Signed out before Aura could confirm this activity was saved. It may have been logged; check after signing in.";
/** I2-R9: the server confirmed the write (2xx) but the session ended before Aura could show it. */
const CONFIRMED_LOG_SESSION_ENDED_MESSAGE = 'Logged. You were signed out before Aura could show it.';

/**
 * AURA-AUTH-SESSION-01-I2-R8 (39276) -- session shell. Everything authenticated
 * on Home (state, effects, timers, debounces, dialogs, child views) lives in
 * HomeApp, keyed by the session generation: when a session ends the whole
 * tree is unmounted and cleaned up, so nothing from it can mutate the next
 * session's UI. A failed sign-out keeps the generation (and the signed-in
 * presentation); the transport holds requests while it is unresolved.
 *
 * AUTH + Android convergence (39309): the generation also advances when a
 * session check confirms a DIFFERENT account or the same account in a NEW
 * session (re-login), or when another tab's news invalidates it -- so keying
 * on it is Android's account-epoch remount: no account-scoped state, ref or
 * in-component cache survives an account change.
 */
/** AURA-PLAN-WRITE-01 (F6) -- the views that show what a Plan write changes: Home (today's agenda, guidance, rhythm)
 * and every view rendering the activity logs a completion adds (timeline, insights, activity calendar, chart, people). */
const PLAN_WRITE_DESTINATION_TABS: ReadonlySet<string> = new Set(['home', 'timeline', 'insights', 'activity', 'chart', 'people']);

export default function DashboardPage() {
  const generation = useSyncExternalStore(sessionStore.subscribe, () => sessionStore.generation, () => 0);
  // I2-R9 (39280): ONE session operation per generation; everything in the tree is bound to it.
  const operation = useMemo(() => createSessionOperation(sessionStore, sharedTransport, generation), [generation]);
  // AURA-ANDROID-REL-04 IR-03: re-verify when the app returns to the foreground (Capacitor resume).
  useEffect(() => startForegroundReverification(), []);
  return (
    <SessionOperationProvider operation={operation}>
      <HomeApp key={generation} />
    </SessionOperationProvider>
  );
}

function HomeApp() {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  // I2-R8: a tree mounted after a confirmed sign-out starts signed out (no stale bootstrap).
  const [user, setUser] = useSessionState<SessionUser | null | undefined>(() => (sessionStore.lifecycle === 'signed_out' ? null : undefined));
  // AURA-AUTH-SESSION-01-I2 -- the session check could not be completed (503 /
  // offline). Never read as signed out; the last known state is kept.
  const [sessionUnavailable, setSessionUnavailable] = useSessionState(false);
  const [sessionRetryTick, setSessionRetryTick] = useSessionState(0);
  // D8 / B6 -- sign-out in progress, and the message shown when it could not be confirmed.
  const [signingOut, setSigningOut] = useSessionState(false);
  // I2-R8 (39276): the per-tab session authority (lib/sessionStore.ts); R1 refresh tickets are on it too.
  const authFenceRef = useRef(sessionStore);
  // The generation this tree belongs to (the tree is keyed by it). Effects outside React check it synchronously.
  const sessionGeneration = sessionOp.generation;
  // Home runs the session checks and bounded retries itself: it owns verification while mounted.
  const ownerDetachRef = useRef<(() => void) | null>(null);
  if (ownerDetachRef.current === null) ownerDetachRef.current = sessionStore.attachOwner();
  useEffect(() => () => ownerDetachRef.current?.(), []);
  // I2-R8/R9: every Home request goes through THIS tree's session operation (bound to its generation;
  // a later request never re-acquires a newer session).
  const authFetch = sessionOp.fetch;
  // I2-R5: a sign-out failed; until a definitive session check, the bounded session retry below keeps checking.
  const [reverifyAfterSignOut, setReverifyAfterSignOut] = useSessionState(false);
  // I2-R6 (39271): the lifecycle, mirrored for rendering. Authenticated surfaces are interactive only while 'active'.
  const [sessionLifecycle, setSessionLifecycle] = useSessionState(authFenceRef.current.lifecycle);
  useEffect(() => authFenceRef.current.subscribe(() => setSessionLifecycle(authFenceRef.current.lifecycle)), []);
  const [signOutError, setSignOutError] = useSessionState<string | null>(null);
  // Quarantined pre-update activity logs (no owner): shown with an explicit
  // choice, never assigned automatically.
  const [legacyCount, setLegacyCount] = useSessionState(0);
  // AURA-ANDROID-REL-04 (R5): the offline queue could not be read -- pending activity is UNKNOWN, not none.
  const [queueUnavailable, setQueueUnavailable] = useSessionState(false);
  // R8: this account's activity kept on this device that does NOT sync automatically (quarantined).
  const [pausedCount, setPausedCount] = useSessionState(0);
  // AURA-ANDROID-REL-04 IR-01 -- the verified account this dashboard instance
  // belongs to (set from the session answer; the instance is remounted when
  // the account changes).
  const accountIdRef = useRef<string | null>(null);
  // AURA-ANDROID-REL-04 R15 (39256 option B) -- the ID-KEYED operation projection: request id -> outcome, kept
  // from the ONE outcome authority (lib/activitySync.ts + lib/offlineHabitQueue.ts). A server list, an empty queue
  // view or a title never releases an entry here; only evidence about that exact request id does. `body` is the
  // operation's immutable canonical dispatch body (Retry reuses it verbatim, incl. the original timestamp).
  type OperationRecord = ActivityOperationView & { account: string; body: HabitLogPayload | null; dispatched: boolean; serverLog?: { id: string; activeWindow?: string; logMinuteOfDay?: number; logTimestamp?: string } };
  const operationsRef = useRef<Record<string, OperationRecord>>({});
  const [operations, setOperationsState] = useSessionState<ActivityOperations>({});
  // R15: the account's operations could not be read from durable storage: whether an earlier operation is still
  // unresolved cannot be established, so NEW activity writes are blocked until a read succeeds (Check again).
  const operationsUnreadableRef = useRef(false);
  const [operationsUnreadable, setOperationsUnreadable] = useSessionState(false);
  const commitOperations = useCallback((next: Record<string, OperationRecord>) => {
    operationsRef.current = next;
    setOperationsState(next);
  }, []);
  // R17 (39260 G8) -- stale-read fencing. One logical clock orders projection READS (stamped when they start) and
  // in-memory operation UPDATES: a read that started before a newer read was applied is discarded entirely, and a
  // read never overwrites an operation this page updated after that read started. A read for another account than
  // the current one is never applied.
  const opsClockRef = useRef(0);
  const opsAppliedReadRef = useRef(0);
  const opsUpdatedAtRef = useRef<Record<string, number>>({});
  const beginOperationsRead = useCallback(() => ++opsClockRef.current, []);
  const readOperationsFenced = useCallback(async (owner: string) => {
    const stamp = beginOperationsRead();
    return { stamp, stored: await readActivityOperations(owner) };
  }, [beginOperationsRead]);
  const putOperation = useCallback((op: OperationRecord) => {
    opsUpdatedAtRef.current[op.clientRequestId] = ++opsClockRef.current;
    commitOperations({ ...operationsRef.current, [op.clientRequestId]: op });
  }, [commitOperations]);
  const dropOperation = useCallback((clientRequestId: string) => {
    opsUpdatedAtRef.current[clientRequestId] = ++opsClockRef.current;
    const { [clientRequestId]: _gone, ...rest } = operationsRef.current;
    commitOperations(rest);
  }, [commitOperations]);
  /** Folds durable storage's view of the account's operations into the projection (storage is authoritative). */
  const applyStoredOperations = useCallback((owner: string, stored: StoredOperation[] | null, stamp?: number): ReadonlyMap<string, OperationRecord> => {
    const current = () => new Map(Object.entries(operationsRef.current));
    if (accountIdRef.current !== null && owner !== accountIdRef.current) return current(); // R17: another account's read
    if (stamp !== undefined) {
      if (stamp < opsAppliedReadRef.current) return current(); // R17: superseded by a newer applied read
      opsAppliedReadRef.current = stamp;
    }
    if (stored === null) {
      operationsUnreadableRef.current = true;
      setOperationsUnreadable(true);
      return new Map(Object.entries(operationsRef.current)); // unknown, never "nothing open": keep every in-memory operation
    }
    operationsUnreadableRef.current = false;
    setOperationsUnreadable(false);
    const next: Record<string, OperationRecord> = { ...operationsRef.current };
    for (const so of stored) {
      const prev = next[so.clientRequestId];
      // R17: this page updated the operation after the read started: the newer in-memory state stands.
      if (stamp !== undefined && prev && (opsUpdatedAtRef.current[so.clientRequestId] ?? 0) > stamp) continue;
      // R17 (39260 G7/G9): THE recovery decision supplies the operation's body (its own intent -- a live copy before a
      // contradicting marker) and whether it may be retried; an in-memory body is kept only where storage names none.
      const body = ((so.body as HabitLogPayload | null) ?? (so.conflict ? null : prev?.body)) ?? null;
      next[so.clientRequestId] = {
        clientRequestId: so.clientRequestId,
        account: owner,
        // R16: an in-memory UNRESOLVED (the last answer proved nothing) is never downgraded to "pending" merely because
        // its copy is still stored; only terminal durable evidence (or a durable unresolved marker) replaces it.
        // R18 (online-first): a stored, unconfirmed copy is UNRESOLVED (nothing sends it automatically) -- except this
        // page's own submission that is still in flight (in memory: pending).
        status: so.status === 'pending' && prev?.status !== 'pending' ? 'unresolved' : so.status,
        activityTitle: typeof body?.activityTitle === 'string' ? body.activityTitle : prev?.activityTitle ?? '',
        activityId: typeof (body as unknown as { activityId?: unknown } | null)?.activityId === 'string' ? (body as unknown as { activityId: string }).activityId : prev?.activityId,
        logSource: typeof body?.logSource === 'string' ? body.logSource : prev?.logSource,
        at: prev?.at ?? so.at,
        body,
        dispatched: prev?.dispatched ?? false,
        serverLog: so.receipt?.row ?? prev?.serverLog,
        retryable: so.retryable,
        intents: so.intents,
      };
    }
    commitOperations(next);
    return new Map(Object.entries(next));
  }, [commitOperations]);
  // Onboarding V1 PR 1 -- Location Trust Foundation: lets the global
  // disclosure banner's action land directly on the already-expanded
  // Location & Time panel, instead of a collapsed You tab the user then
  // has to find the right row in themselves. Read only once on YouView's
  // initial mount (see YouView's own `initialOpenPanel` doc comment).
  const [youInitialPanel, setYouInitialPanel] = useSessionState<'location' | undefined>(undefined);
  // Onboarding V1 PR 2 -- Welcome journey. `onboardingActive` decides
  // whether the Welcome/Confirm Location/Recommendation flow renders
  // instead of the normal tab UI. Seeded ONLY from the first resolved
  // `GET /api/auth/session` response of this page load (`onboardingResolved`,
  // a durable server-side fact -- see that route's own doc comment) via
  // `onboardingDecidedRef`. This guard is still required even though the
  // underlying signal is now durable (First-Run Reliability Correction):
  // without it, a LATER session refetch (plan logged, offline sync, 401
  // re-check) landing before handleExitOnboarding's own PATCH call has
  // finished persisting would see onboardingResolved still false and could
  // yank the user back into Welcome mid-use -- exactly the "trap the
  // user"/redirect-loop failure this guard exists to prevent. Exiting the
  // journey (Skip, Go to Home, Plan my day) sets it false locally and
  // fires that PATCH; it is never true again for the rest of this page
  // load regardless of what a later session fetch reports.
  const [onboardingActive, setOnboardingActive] = useSessionState(false);
  const onboardingDecidedRef = useRef(false);
  const [logEntries, setLogEntries] = useSessionState<LoggedEntryItem[]>([]);
  const [, setHabits] = useSessionState<any[]>([]);
  const [dailyBriefing, setDailyBriefing] = useSessionState<DailyBriefing | null>(null);
  // PA-3C-C1B-03: explicit lifecycle for the Daily Assistant briefing
  // specifically (distinct from goalReportingStatus's deliberate "keep
  // stale data on a transient refetch failure" convention a few lines
  // below) -- a briefing is sourced from a legitimate solar no-event
  // condition, so a failed/unavailable refresh must NOT leave a
  // previously successful briefing displayed as though it were current.
  // 'unavailable' = a real, typed, expected polar no-event response;
  // 'error' = anything else (network failure, non-OK HTTP status,
  // unexpected server error) -- never the same copy/handling as the
  // honest 'unavailable' case.
  const [dailyBriefingStatus, setDailyBriefingStatus] = useSessionState<'loading' | 'available' | 'unavailable' | 'error'>('loading');
  // Race-condition guard: loadAssistantSignals has no params and can be
  // triggered again (Timing Location change, manual refresh) before an
  // earlier in-flight call resolves. Only the response belonging to the
  // MOST RECENTLY STARTED call may ever update dailyBriefing/
  // personalContext/dailyBriefingStatus -- an older call resolving later
  // must not overwrite a newer result. The other three signals fetched in
  // the same Promise.all keep their existing (unguarded) behavior; this
  // ticket's scope is the Daily Assistant briefing specifically.
  const dailyBriefingRequestIdRef = useRef(0);
  // HOME-RHYTHM-01-I1-F1 -- when the most recent loadAssistantSignals()
  // call STARTED (not resolved); used only by the bounded
  // visibility-restoration refresh below to decide whether a resumed tab
  // is stale enough to be worth a fresh fetch. Never read by anything that
  // affects what is displayed -- display state is still governed entirely
  // by isLatestBriefingRequest()/dailyBriefingStatus, unchanged.
  const lastBriefingFetchStartedAtRef = useRef(0);
  // HOME-RHYTHM-01-I1-F3 -- counts consecutive fetches that came back
  //'ACTIVE' for a peak window whose own (corrected, +60s) endTimestamp is
  // already in the client's past -- client/server clock skew, not a real
  // data problem. Reset to 0 by the retry effect below on any fetch that
  // ISN'T in that inconsistent state (including a normal user/location
  // change, which already triggers a fresh loadAssistantSignals() via the
  // mount effect and therefore a fresh, usually-consistent dailyBriefing).
  const clockSkewRetryCountRef = useRef(0);
  // Home Good Right Now Personalization V1 -- the owner's derived natal
  // context (never raw birth date/time/timezone), returned as a sibling
  // field alongside DailyBriefing by the SAME existing
  // GET /api/daily-assistant/briefing request below -- no second Home API
  // call. Undefined for an incomplete birth profile, exactly
  // buildPersonalMuhurtaContextForUser's own existing contract.
  const [personalContext, setPersonalContext] = useSessionState<PersonalMuhurtaContext | undefined>(undefined);
  const [assistantInsight, setAssistantInsight] = useSessionState<any>(null);
  // Insights V1 PR4 -- Goal/planning reporting, fetched the SAME way as
  // assistantInsight above (one GET, state set on success, logged (never
  // thrown) on failure) -- InsightsView renders its own empty state when
  // this stays null, same as it already does for a null assistantInsight.
  const [goalReporting, setGoalReporting] = useSessionState<any>(null);
  // Insights V1 PR7 -- explicit fetch-lifecycle state for goalReporting
  // (AURA_INSIGHTS_V1_PRODUCT_COMPLETION_AUDIT.md §19 scenario 20), so
  // InsightsView can show an honest loading/error state instead of
  // silently staying blank. 'loading' until the first fetch below
  // resolves one way or the other.
  const [goalReportingStatus, setGoalReportingStatus] = useSessionState<'loading' | 'loaded' | 'error'>('loading');
  // Insights V1 PR7 (finding F-4) -- the "Review plans"/"Open Plan"/
  // "Review today's plan" CTAs now thread the clicked suggestion's own
  // plan identity through to the Plan tab (planFocusId for a single
  // deterministic plan, planFocusFilter for a pre-filtered review list)
  // instead of always landing on the generic new-activity composer.
  // planFocusKey mirrors momentsFocusKey's own established pattern: an
  // incrementing counter so PlanWithAuraView's effect re-fires even when
  // the SAME plan/filter is requested twice in a row.
  const [planFocusKey, setPlanFocusKey] = useSessionState(0);
  const [planFocusId, setPlanFocusId] = useSessionState<string | null>(null);
  const [planFocusFilter, setPlanFocusFilter] = useSessionState<'AWAITING_CONFIRMATION' | null>(null);
  // AURA-UX-02-I3 -- today's private check-in, by the owner's own calendar day.
  const todayReflection = useReflectionDay();
  // A choice that could not be saved after its card was left. Never says which mood.
  const [reflectionFailures, setReflectionFailures] = useSessionState<Readonly<Record<string, string>>>({});
  const reportReflectionFailure = useCallback((answer: string, message: string | null) => setReflectionFailures((current) => {
    if (message) return { ...current, [answer]: message };
    if (!(answer in current)) return current;
    const { [answer]: _madeGood, ...rest } = current;
    return rest;
  }), [setReflectionFailures]);
  const reflectionTimezoneRef = useRef<string | null>(null);
  reflectionTimezoneRef.current = user?.timezone ?? null;
  const loadTodayReflection = useCallback(() => {
    if (reflectionTimezoneRef.current) void todayReflection.open(getDatePartsInTimezone(reflectionTimezoneRef.current, new Date()).dateStr);
  }, [todayReflection.open]);
  const [plannedActivities, setPlannedActivities] = useSessionState<PlannedActivityState[]>([]);
  // Recipient Conversion V1 Hardening (brief section 8) -- an existing
  // user routed here from /find with `?activity=` (their acquisition
  // intent, e.g. "Date Night") lands directly in Plan with it prefilled,
  // via the exact same mechanism handleOpenPlan() already uses for every
  // other "jump into Plan with this activity" entry point in the app.
  // HPG1 -- activityId is optional and ONLY ever set by a caller that
  // already has a genuine, non-title-derived catalog identity in hand
  // (e.g. a Good Right Now card's own ActionCard.activityId, or Ask
  // Aura's own resolved action.activityId) -- never backfilled here by
  // matching `activity`'s text. The `?activity=` URL entry point below has
  // no such id available, so it correctly stays title-only, exactly as
  // before this field was added.
  // AURA-MP-3 -- personId/startDate/endDate: a My People hand-off (pre-fill only).
  const [planPrefill, setPlanPrefill] = useSessionState<{ activity: string; activityId?: string; key: number; horizon?: PlanningHorizon; personId?: string; startDate?: string; endDate?: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    const requested = new URLSearchParams(window.location.search).get('activity');
    return requested?.trim() ? { activity: requested.trim(), key: Date.now() } : null;
  });
  const [mounted, setMounted] = useSessionState(false);
  const [auraUpdates, setAuraUpdates] = useSessionState<AuraUpdatesResponse | null>(null);
  const [myDayUnavailable, setMyDayUnavailable] = useSessionState(false);
  const [myDay, setMyDay] = useSessionState<{ agenda: DailyAgenda; story: DailyStory; reflection: DailyReflection | null; tomorrowPreview: TomorrowPreview | null; workHours?: HomeWorkHours | null } | null>(null);
  // New Aura Home V1 -- the "Best For You" section's own guidance fetch
  // state. Reset to 'loading' on every user?.id change (stricter than
  // several legacy Home slices, which only ever overwrite on the next
  // successful fetch and never explicitly reset) -- see the loadGuidance
  // effect below for why this one is deliberately stricter: guidance is
  // highly personalized, so a stale prior user's recommendations must
  // never render attributed to a different logged-in user.
  const [guidance, setGuidance] = useSessionState<GuidanceUiState>({ status: 'loading' });
  // HGR1 -- Home Goal-Rhythm Integration. Same best-effort, reset-on-user-
  // change fetch discipline as `guidance` above (a stale prior user's
  // Rhythm suggestions must never render attributed to a different user).
  const [goalRhythmSuggestions, setGoalRhythmSuggestions] = useSessionState<readonly HomeGoalRhythmSuggestion[]>([]);
  // AURA-MR2 -- paused rhythms (shown as paused, never suggested).
  const [pausedGoalRhythms, setPausedGoalRhythms] = useSessionState<readonly HomePausedGoalRhythm[]>([]);
  /** AURA-UX-02-I2 -- My Rhythm must not call a loading or failed read "no rhythms". */
  const [goalRhythmStatus, setGoalRhythmStatus] = useSessionState<'loading' | 'loaded' | 'error'>('loading');
  // HOME-INTENT-1 -- Home's own "What would you like to do?" input hands a
  // free-text request off into the existing Ask Aura tab/pipeline exactly
  // once (see homeAskAuraHandoff.ts). `null` once consumed by AskAuraView
  // (its own callback clears this); a fresh `key` on every submission
  // ensures two consecutive, even textually identical, requests are both
  // honored, mirroring planPrefill/planFocusKey's own established pattern.
  const [pendingAskAuraHandoff, setPendingAskAuraHandoff] = useSessionState<AskAuraHandoffRequest | null>(null);
  // UX-P1-A -- the Ask Aura conversation lives here, not in AskAuraView, so it survives switching tabs. HomeApp is
  // keyed by the session generation, so sign-out, an account change or re-authentication discards it (memory only,
  // owner D-1: never persisted across a reload).
  const [askConversation, setAskConversation] = useSessionState<AskConversation>(() => emptyAskConversation(1));
  const askSaveIdentitiesRef = useRef(new Map<number, PlanSaveIdentities>());
  // HOME-INTENT-1 P2-1 -- a monotonic counter, not Date.now(), stamps each
  // handoff's `key`. Date.now() has only millisecond resolution and is not
  // structurally guaranteed unique between two calls; a ref-based counter
  // guarantees every submission within this mounted page instance gets a
  // genuinely distinct key, so two consecutive, even textually identical,
  // requests are never coalesced or dropped as "the same one".
  const askAuraHandoffKeyRef = useRef(0);
  // Product Structure V2 -- "Your Moments" now lives inside Plan (brief
  // section 19), so any entry point that used to jump to the standalone
  // Shared Moments tab (Home's actionable card, You's row) now jumps into
  // Plan and focuses this token instead.
  const [momentsFocusToken, setMomentsFocusToken] = useSessionState<string | undefined>(undefined);
  const [momentsFocusKey, setMomentsFocusKey] = useSessionState(0);
  // Cross-tab timeline handoff -- Ask Aura's TODAY_GUIDANCE "See all
  // activities" and Plan with Aura's "View my day" both navigate to Home
  // and bump this key so HomeDashboard scrolls/focuses its real timeline
  // region once mounted (mirrors momentsFocusKey's own pattern).
  const [homeTimelineFocusKey, setHomeTimelineFocusKey] = useSessionState(0);
  // Product Structure V2 (brief section 28): Plan -> People -> Plan return
  // flow. One small piece of local state, not a global navigation
  // framework -- People's own onBack just reads it.
  const [peopleReturnTo, setPeopleReturnTo] = useSessionState<'you' | 'plan' | 'home'>('you');
  // AURA-UX-02-I1 (D-2): Insights lives under You but Home's Insights shortcut
  // still opens it -- back (and the dock's current section) follow the origin.
  const [insightsReturnTo, setInsightsReturnTo] = useSessionState<'you' | 'home'>('you');
  const [reflectionsReturnTo, setReflectionsReturnTo] = useSessionState<'you' | 'home'>('you');

  type AppTab = 'home' | 'timeline' | 'ask' | 'plan' | 'insights' | 'rhythm' | 'reflections' | 'you' | 'chart' | 'activity' | 'explore' | 'panchang' | 'muhurtham' | 'people' | 'updates' | 'planner' | 'palmistry' | 'numerology';
  // AURA-PALM-01-I1 launch gate: in a production build the Palmistry tab is
  // only reachable once its content has qualified human approval (see
  // isPalmistryAvailable in components/PalmistryView.tsx). AURA-PALM-01-P1:
  // production builds also swap that module for an empty stand-in until
  // approval (apps/web/palmistry-build-exclusion.js), so no content ships.
  const palmistryAvailable = isPalmistryAvailable();
  // AURA-NUM-03-I1: same launch-gate shape -- the numerology tab is refused in
  // a production build until packages/numerology/src/review-status.json is APPROVED.
  const numerologyAvailable = isNumerologyAvailable();
  const VALID_TABS: AppTab[] = (['home', 'timeline', 'ask', 'plan', 'insights', 'rhythm', 'reflections', 'you', 'chart', 'activity', 'explore', 'panchang', 'muhurtham', 'people', 'updates', 'planner', 'palmistry'] as AppTab[]).filter((tab) => tab !== 'palmistry' || palmistryAvailable).concat(numerologyAvailable ? (['numerology'] as AppTab[]) : []);
  // Recipient Conversion V1 (brief section 16/33) -- an already-signed-in
  // visitor who lands on /find (e.g. via "Find your own moment" on a Moment
  // they received) is redirected to `/?tab=plan` rather than the guest
  // wizard. This is the one place that redirect needs to land on a specific
  // tab; every other entry to '/' keeps defaulting to Home, unaffected.
  const [activeTab, setActiveTabState] = useSessionState<AppTab>(() => {
    if (typeof window === 'undefined') return 'home';
    const requested = new URLSearchParams(window.location.search).get('tab');
    return (VALID_TABS as string[]).includes(requested ?? '') ? (requested as AppTab) : 'home';
  });
  // I2-R5/R6 (39271): authenticated navigation happens only while the session is verified ('active').
  // While a sign-out is pending or unverified no other view can be opened -- so no view (Plan, People,
  // Ask, ...) can mount and dispatch its own requests; the user stays on You with the signed-in
  // presentation and the designated recovery paths (Sign out, the session re-check).
  const openTab = useCallback<React.Dispatch<React.SetStateAction<AppTab>>>((next) => {
    if (!authFenceRef.current.usable) return;
    setActiveTabState(next);
  }, []);
  // AURA-UX-02-I3: leaving a view with unsaved text is asked about first. Staying on the same view loses nothing.
  // A handler that does more than open a tab runs whole inside requestLeave, so declining does nothing at all.
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const setActiveTab = useCallback<React.Dispatch<React.SetStateAction<AppTab>>>((next) => {
    const target = typeof next === 'function' ? next(activeTabRef.current) : next;
    if (target === activeTabRef.current) openTab(next);
    else requestLeave(() => openTab(next));
  }, [openTab]);
  // AURA-MOBILE-01-M2-B/AND-02 -- Android hardware back button: no-op on
  // web/iOS, see lib/useAndroidBackButton.ts for the full rationale.
  useAndroidBackButton(activeTab, setActiveTab, Boolean(user));
  // AURA-UX-02-I1 -- a dock selection moves keyboard/screen-reader focus to
  // the start of the newly shown section (the content region, tabIndex -1)
  // instead of leaving it on the dock, and the section opens at its top.
  const mainContentRef = useRef<HTMLDivElement>(null);
  // AURA-UX-02-I2 -- modernized screens render in the calm theme (scope on <html>, so banners,
  // sheets and modals opened from them match); every other tab keeps the legacy theme.
  useThemeScope(user === undefined ? 'inherit' : user && calmThemeForTab(activeTab) ? 'calm' : 'legacy');
  useEffect(() => {
    if (user === undefined) return;
    try {
      window.localStorage.setItem(THEME_HINT_KEY, user ? 'calm' : 'legacy');
    } catch {
      // storage unavailable: the theme still applies after hydration
    }
  }, [user]);
  // A newly opened section starts at its top, with focus on its own heading (named for assistive tech), else on
  // the content region. rAF lets the section render first; jsdom has none.
  const showSectionFromTop = useCallback(() => {
    const move = () => {
      const region = mainContentRef.current;
      if (!region) return;
      window.scrollTo?.(0, 0);
      const heading = region.querySelector<HTMLElement>('h1');
      if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
      (heading ?? region).focus({ preventScroll: true });
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(move);
    else window.setTimeout(move, 0);
  }, []);
  const handleNavSelect = useCallback((section: NavSection) => {
    if (!authFenceRef.current.usable) return;
    const open = () => {
      openTab(section);
      showSectionFromTop();
    };
    if (section === activeTabRef.current) open();
    else requestLeave(open);
  }, [openTab, showSectionFromTop]);
  const [panchangDateJump, setPanchangDateJump] = useSessionState<{ date: string; key: number } | null>(null);
  const [muhurthamActivityJump, setMuhurthamActivityJump] = useSessionState<{ activityId: string; key: number } | null>(null);

  const [notificationPrefs, setNotificationPrefs] = useSessionState<NotificationPrefs>(DEFAULT_NOTIFICATION_PREFS);

  // Product Instrumentation V1 -- client-side "viewed"/"started" UI intent
  // signals with no reliable server equivalent. Fires once per tab switch,
  // only once the user is actually signed in (never for the logged-out
  // LoginScreen). Outcome events (searches completing, moments created,
  // etc.) are tracked server-side instead -- see the relevant API routes.
  useEffect(() => {
    if (!user) return;
    if (activeTab === 'home') sessionOp.track('AURA_HOME_VIEWED');
    else if (activeTab === 'panchang') sessionOp.track('PANCHANG_CALENDAR_VIEWED');
    else if (activeTab === 'palmistry') sessionOp.track('PALMISTRY_GUIDE_OPENED');
    else if (activeTab === 'plan') sessionOp.track('PLAN_STARTED');
  }, [activeTab, user]);

  useEffect(() => {
    setMounted(true);

    // AURA-REM-01: no permission prompt on page load. An unprompted request
    // on every visit is quieted or auto-blocked by browsers, and a denial
    // there also blocks reminder notifications. Permission is now requested
    // only from You -> Reminders -> "Enable notifications". Window alert
    // toasts still show in-app; their optional system notification
    // (WindowShiftToast) is shown only if permission was already granted.

    // Register Service Worker for PWA Offline Caching
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.error('ServiceWorker registration failed:', err);
      });
    }

    if (typeof window !== 'undefined' && 'serviceWorker' in navigator && process.env.NODE_ENV !== 'production') {
      navigator.serviceWorker.getRegistrations().then((registrations) => {
        registrations.forEach((registration) => registration.unregister());
      }).catch((err) => {
        console.warn('Could not clear development service worker:', err);
      });
      if ('caches' in window) {
        caches.keys().then((keys) => {
          keys.filter((key) => key.startsWith('aura-')).forEach((key) => caches.delete(key));
        }).catch((err) => {
          console.warn('Could not clear development app cache:', err);
        });
      }
    }
  }, []);

  const currentMinuteOfDay = useCurrentMinuteOfDay(user?.timezone ?? FALLBACK_TZ);

  // Shared by loadUserDataAndLogs and the Home post-completion refresh: maps
  // the confirmed /api/habit-logs rows into Home's log entries (unchanged logic).
  const applyConfirmedLogs = useCallback((logs: any[]) => {
    const confirmedEntries: LoggedEntryItem[] = logs.map((l: any) => ({
      id: l.id,
      activityTitle: l.activityTitle,
      activeWindow: l.activeWindow,
      loggedAt: new Date(l.logTimestamp || l.createdAt || Date.now()),
      logMinuteOfDay: l.logMinuteOfDay,
      durationMinutes: l.durationMinutes ?? 30,
      notes: l.notes || null,
      logSource: l.logSource || 'MANUAL',
      activitySignificance: l.activitySignificance || 'MEDIUM',
      // Pending Activity Reload Visibility V1 -- propagated so a
      // still-queued offline entry (reconstructed from
      // localStorage's own copy of this same clientRequestId) can be
      // reliably recognized as now-confirmed and never shown as a
      // duplicate pending row alongside its real, persisted one.
      clientRequestId: l.clientRequestId ?? undefined,
    }));
    // Pending Activity Reload Visibility V1 -- this used to be a hard
    // replace (setLogEntries(confirmedEntries)), which would silently
    // wipe out any pending entry reconstructed from the offline queue
    // if this confirmed fetch happened to resolve AFTER that
    // reconstruction ran. mergeConfirmedLogEntries (lib/offlineHabitQueue.ts)
    // makes the final state the same deterministic union regardless of
    // which of the two initialization paths finishes first, while
    // still correctly clearing a permanently-rejected (4xx) entry's
    // stale row once it's no longer in the queue (PR #86's own
    // invariant) -- see that function's own doc comment.
    // R4: the queue read is asynchronous (IndexedDB); the merge itself is unchanged.
    const owner = accountIdRef.current;
    // R15: the operation projection is re-read with the queue view; the merge never releases an operation the
    // projection still holds open (a stale or empty list is not evidence).
    void Promise.all([readOfflineQueueView(owner), owner ? readOperationsFenced(owner) : Promise.resolve({ stamp: undefined, stored: [] as StoredOperation[] })]).then(([view, read]) => {
      if (accountIdRef.current !== owner) return; // the account changed meanwhile: this page is being replaced
      const ops = owner ? applyStoredOperations(owner, read.stored, read.stamp) : new Map<string, OperationRecord>();
      // R5: an UNREADABLE queue is unknown, not empty -- keep every pending row (never treat them as gone).
      const queued = view ? view.items : null;
      setQueueUnavailable(queued === null);
      if (view) setPausedCount(view.paused);
      setLogEntries((prev) => {
        const queuedClientRequestIds = queued === null
          ? new Set(prev.filter((e) => e.syncStatus === 'pending' && e.clientRequestId).map((e) => e.clientRequestId as string))
          : new Set(queued.map((item) => item.clientRequestId));
        return mergeConfirmedLogEntries(confirmedEntries, prev, queuedClientRequestIds, ops);
      });
    });
  }, [applyStoredOperations, readOperationsFenced]);

  // Parallelize Session & Initial Data Fetches
  const loadUserDataAndLogs = useCallback(async () => {
    // I2-R1 (39246-05): paused while signing out; a result is applied only if
    // no sign-out started or ended since this refresh began.
    const ticket = authFenceRef.current.begin();
    if (ticket === null) return;
    const current = () => authFenceRef.current.isCurrent(ticket);
    // I2-R9 (39280): this session check is bound to the lifecycle context it starts in.
    const verification = authFenceRef.current.beginVerification();
    if (verification === null) return;
    try {
      // AURA-AUTH-SESSION-01-I2: 503 / offline = unknown, never signed out (N7).
      // 39309: the answer carries the session's identity (account + session reference) for the one session store.
      const boot = await fetchSessionBootstrap<{ user?: SessionUser; onboardingResolved?: boolean; session?: { ref?: unknown } }>((input, init) => fetch(input, init));
      if (!current()) return;
      if (boot.kind === 'unknown') {
        // I6: unknown account -- never shown as "signed out", never trusted as A.
        setSessionUnavailable(true);
        return;
      }
      setSessionUnavailable(false);
      setReverifyAfterSignOut(false);
      if (boot.kind === 'signed_out') {
        if (!authFenceRef.current.completeVerification(verification, 'signed_out')) return;
        accountIdRef.current = null;
        setUser(null);
        setPlannedActivities([]);
        return;
      }
      const sessionData = boot.data;

      // I2-R8 / 39309: a NEW session -- after a sign-out, another account, or a re-login (session reference) --
      // starts a new generation and remounts the tree keyed by it; that tree loads itself.
      const identity = { account: sessionData.user!.id, ref: typeof sessionData.session?.ref === 'string' ? sessionData.session.ref : null };
      const generationBefore = authFenceRef.current.generation;
      if (!authFenceRef.current.completeVerification(verification, 'signed_in', identity)) return;
      if (authFenceRef.current.generation !== generationBefore) return;
      accountIdRef.current = identity.account;
      setUser(sessionData.user);
      const legacy = readLegacySnapshot();
      setLegacyCount(legacy.ok ? legacy.count : 0);

      // Pending Activity Reload Visibility V1, now account-scoped: only the
      // verified account's own queued entries are reconstructed.
      const view = await readOfflineQueueView(identity.account);
      if (!current()) return;
      if (accountIdRef.current !== identity.account) return;
      const queued = view ? view.items : null;
      setQueueUnavailable(queued === null);
      setPausedCount(view ? view.paused : 0);
      // R15: reattach the account's operations (ID-keyed projection) after refresh / remount / restart.
      const storedOps = await readOperationsFenced(identity.account);
      if (!current()) return;
      if (accountIdRef.current !== identity.account) return;
      applyStoredOperations(identity.account, storedOps.stored, storedOps.stamp);
      if (queued && queued.length > 0) {
        setLogEntries((prev) => {
          const reconstructed = selectQueueItemsToReconstruct(queued, prev).map(toPendingLoggedEntry);
          return reconstructed.length === 0 ? prev : [...reconstructed, ...prev];
        });
      }

      // Onboarding V1 PR 2 -- captured exactly once per page load (see
      // onboardingDecidedRef's own doc comment above); a later refetch
      // (plan logged elsewhere, offline sync, 401 re-check) must never
      // re-trigger the Welcome journey after this page's first decision.
      if (!onboardingDecidedRef.current) {
        onboardingDecidedRef.current = true;
        setOnboardingActive(sessionData.onboardingResolved === false);
      }

      // I2-R6: through the same session boundary as every other authenticated Home request (and the ticket).
      const [logsRes, habitsRes, plansRes] = await Promise.all([
        authFetch('/api/habit-logs'),
        authFetch('/api/habits'),
        authFetch('/api/plans'),
      ]);
      if (!current()) return;

      if (logsRes.ok) {
        const logs = await logsRes.json();
        if (!current()) return;
        applyConfirmedLogs(logs);
      }

      if (habitsRes.ok) {
        const habitsData = await habitsRes.json();
        if (!current()) return;
        setHabits(habitsData);
      }

      if (plansRes.ok) {
        const plans = await plansRes.json();
        if (!current()) return;
        // AURA-PLAN-WRITE-01 (F5) -- only a complete, valid list replaces the last valid one.
        if (isPlanList(plans)) setPlannedActivities(plans as any);
      }
    } catch {
      // AURA-AUTH-SESSION-01-I2 (N7): a failed refresh after the session check
      // keeps the last known state; only a definitive { user: null } signs out.
    }
  }, [applyConfirmedLogs, applyStoredOperations, readOperationsFenced]);

  useEffect(() => {
    // I2-R8: a tree mounted after a confirmed sign-out is signed out; it sends no session check of its own.
    if (sessionStore.lifecycle === 'signed_out') return;
    loadUserDataAndLogs();
  }, [loadUserDataAndLogs]);

  // Pending Activity Reload Visibility V1 -- reconstruction of still-queued
  // offline logs now runs inside loadUserDataAndLogs, after the session
  // answer verified WHICH account's queue may be shown (AURA-ANDROID-REL-04).

  // My Day Timing Location Change Refresh V1 -- extracted from its
  // original inline form (previously only reachable via the user-id-gated
  // mount effect below) so it can ALSO be called directly from a confirmed
  // Timing Location save (handleLocationChanged below). Endpoints, response
  // handling, and state updates are unchanged; only the shape moved.
  const loadAssistantSignals = useCallback(async () => {
    const dailyBriefingRequestId = ++dailyBriefingRequestIdRef.current;
    lastBriefingFetchStartedAtRef.current = Date.now();
    try {
      loadTodayReflection();
      const [briefingRes, insightRes, goalReportingRes] = await Promise.all([
        authFetch('/api/daily-assistant/briefing'),
        authFetch('/api/daily-assistant/insights'),
        authFetch('/api/insights/reporting'),
      ]);

      // PA-3C-C1B-03: an older in-flight request resolving after a newer
      // one must never overwrite the newer result -- skip applying ANY
      // briefing-specific state once a later call has already started.
      const isLatestBriefingRequest = () => dailyBriefingRequestId === dailyBriefingRequestIdRef.current;
      if (briefingRes.ok) {
        const briefingData = await briefingRes.json();
        if (isLatestBriefingRequest()) {
          if (briefingData.status === 'OK') {
            setDailyBriefing(briefingData.briefing);
            setPersonalContext(briefingData.personalContext);
            setDailyBriefingStatus('available');
          } else if (briefingData.status === 'UNAVAILABLE') {
            // A legitimate, expected solar no-event condition -- never the
            // previous briefing, never a fabricated one.
            setDailyBriefing(null);
            setPersonalContext(undefined);
            setDailyBriefingStatus('unavailable');
          } else {
            // CALCULATION_UNAVAILABLE or any other non-OK status body: a
            // genuine failure, not an honest "no event today".
            setDailyBriefing(null);
            setPersonalContext(undefined);
            setDailyBriefingStatus('error');
          }
        }
      } else if (isLatestBriefingRequest()) {
        setDailyBriefing(null);
        setPersonalContext(undefined);
        setDailyBriefingStatus('error');
      }
      if (insightRes.ok) setAssistantInsight(await insightRes.json());
      if (goalReportingRes.ok) {
        setGoalReporting(await goalReportingRes.json());
        setGoalReportingStatus('loaded');
      } else {
        // loadAssistantSignals can also run again later (e.g. a manual
        // refresh) after an earlier successful load -- a transient
        // refetch failure must not tear down already-displayed data back
        // into a blank error state, only the FIRST load (still 'loading')
        // surfaces as 'error'. Same reasoning in the catch block below.
        // (The Daily Assistant briefing deliberately does NOT follow this
        // convention -- see dailyBriefingStatus's own comment above.)
        setGoalReportingStatus((prev) => (prev === 'loaded' ? prev : 'error'));
      }
    } catch (err) {
      console.error('Failed to load daily assistant signals:', err);
      if (dailyBriefingRequestId === dailyBriefingRequestIdRef.current) {
        setDailyBriefing(null);
        setPersonalContext(undefined);
        setDailyBriefingStatus('error');
      }
      setGoalReportingStatus((prev) => (prev === 'loaded' ? prev : 'error'));
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    loadAssistantSignals();
  }, [user?.id, loadAssistantSignals]);

  // HOME-RHYTHM-01-I1-F1 -- long-mounted-tab freshness, scheduled
  // transition. dailyBriefing/dailyBriefingStatus are computed once per
  // loadAssistantSignals() call, at fetch time; a tab left open past a
  // timing boundary (e.g. past peakWindow's own end) would otherwise go on
  // showing a Green Light/nextAction line describing a window that has
  // since expired, with nothing to trigger a re-fetch until a location/
  // user change. This schedules exactly ONE bounded timer per successful
  // 'available' briefing -- re-calling the EXISTING loadAssistantSignals()
  // (reusing its own isLatestBriefingRequest guard completely unchanged,
  // never a new fetch path or a parallel state write) at the next real
  // transition THIS briefing already told us about: peakWindow.endTimestamp
  // (only while briefingState isn't already 'COMPLETED') or
  // nextWindow.startTimestamp, whichever is sooner and still in the
  // future. Never continuous polling -- cleared and re-derived from
  // scratch every time a fresh briefing arrives (including the one this
  // very timer causes), and on unmount. If a scheduled refresh itself
  // fails or returns a non-OK/unavailable result, loadAssistantSignals'
  // own existing branches handle it exactly as any other failure already
  // would (clears to 'error'/'unavailable', never silently keeps the
  // expired favorable copy) -- this effect adds no new error handling of
  // its own, it only decides WHEN to call the same function again.
  const briefingRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (briefingRefreshTimerRef.current) {
      clearTimeout(briefingRefreshTimerRef.current);
      briefingRefreshTimerRef.current = null;
    }
    if (dailyBriefingStatus !== 'available' || !dailyBriefing) return undefined;
    const candidateTimestamps: number[] = [];
    if (dailyBriefing.briefingState !== 'COMPLETED' && dailyBriefing.peakWindow.endTimestamp) {
      // HOME-RHYTHM-01-I1-F2 -- peakWindow.endTimestamp is the START of the
      // final INCLUSIVE minute (packages/panchang/src/windows.ts's
      // getActiveWindow treats `endMinutes` as inclusive: `currentMinuteOfDay
      // <= w.endMinutes`), not its end. Scheduling the refetch exactly AT
      // endTimestamp would land inside that still-active final minute and
      // come back 'ACTIVE' again, never triggering a transition out of the
      // stale recommendation on a day with no nextWindow. +60_000ms is pure
      // UTC-instant arithmetic on an already-resolved absolute timestamp
      // (DST-safe -- the local-to-UTC conversion already happened inside
      // localInstantForMinute()), landing on the first EXCLUSIVE instant
      // after the window truly ends.
      candidateTimestamps.push(new Date(dailyBriefing.peakWindow.endTimestamp).getTime() + 60_000);
    }
    if (dailyBriefing.nextWindow?.startTimestamp) {
      candidateTimestamps.push(new Date(dailyBriefing.nextWindow.startTimestamp).getTime());
    }
    // PANCH-OVERLAP-01-I1 -- a commencement-caution window's own start/end
    // can fall strictly INSIDE peakWindow's span (e.g. Rahu Kalam ending
    // mid-Abhijit on a Friday), a transition neither of the two candidates
    // above would ever catch -- so Home's "favorable... but caution also
    // applies" qualifier (HomeDashboard.tsx's cautionAppliesNow) could stay
    // stale (either direction: showing the qualifier after the caution has
    // actually ended, or not yet showing it once the caution has actually
    // begun) for the rest of the mounted tab. Reuses the exact same bounded
    // single-timer mechanism -- these are additional candidates in the
    // same "soonest future transition" list, not a second timer.
    for (const cautionWindow of dailyBriefing.commencementCaution?.cautionWindows ?? []) {
      // PANCH-OVERLAP-01-I1-F1 -- the caution's own START is not subject to
      // the inclusive-minute issue (a window simply isn't active yet before
      // its start minute, so scheduling exactly at startTimestamp is
      // correct as-is, same as nextWindow.startTimestamp above never needing
      // a correction). Its END needs the SAME +60_000 correction
      // peakWindow.endTimestamp already gets above, for the identical
      // reason: getActiveWindow/evaluatePanchangOverlap treat a window's
      // end minute as inclusive, so refetching exactly AT endTimestamp would
      // still land inside the caution's still-active final minute and come
      // back unchanged -- this was a confirmed, reproducible bug (a
      // long-mounted tab could keep the caution caveat visible for the rest
      // of the day on a fixture with no later transition to catch it).
      candidateTimestamps.push(new Date(cautionWindow.startTimestamp).getTime());
      candidateTimestamps.push(new Date(cautionWindow.endTimestamp).getTime() + 60_000);
    }
    const now = Date.now();
    const futureTimestamps = candidateTimestamps.filter((t) => Number.isFinite(t) && t > now);
    if (futureTimestamps.length === 0) return undefined;
    const delayMs = Math.min(...futureTimestamps) - now;
    briefingRefreshTimerRef.current = setTimeout(() => {
      briefingRefreshTimerRef.current = null;
      loadAssistantSignals();
    }, delayMs);
    return () => {
      if (briefingRefreshTimerRef.current) {
        clearTimeout(briefingRefreshTimerRef.current);
        briefingRefreshTimerRef.current = null;
      }
    };
  }, [dailyBriefing, dailyBriefingStatus, loadAssistantSignals]);

  // HOME-RHYTHM-01-I1-F3 -- bounded clock-skew recovery. The scheduling
  // effect above already corrects the KNOWN inclusive-minute boundary
  // (+60s), but a few seconds of genuine client/server clock disagreement
  // can still make a FRESH fetch come back `briefingState: 'ACTIVE'` for a
  // peak whose own corrected endTimestamp is already in the client's past
  // -- exactly the condition HomeDashboard's own independent
  // `greenLightExpired` guard (same +60s correction) already uses to hide
  // the stale Green Light/nextAction text, so the UI stays honest
  // regardless of whether this retry ever runs or succeeds. This effect is
  // a RECOVERY convenience only: on detecting that specific inconsistency,
  // it schedules ONE short re-fetch (reusing the existing
  // loadAssistantSignals(), never a new fetch path or state-write), with a
  // small bounded attempt budget so persistent skew (or a server that is
  // itself simply slow to roll over) can never become a retry storm. Any
  // fetch that resolves WITHOUT that inconsistency (including the normal
  // case, and including after a user/location change already triggers its
  // own fresh fetch via the mount effect above) resets the counter to 0.
  const clockSkewRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (clockSkewRetryTimerRef.current) {
      clearTimeout(clockSkewRetryTimerRef.current);
      clockSkewRetryTimerRef.current = null;
    }
    if (dailyBriefingStatus !== 'available' || !dailyBriefing) return undefined;
    const endTimestamp = dailyBriefing.peakWindow?.endTimestamp;
    const isClockSkewInconsistent =
      dailyBriefing.briefingState === 'ACTIVE' &&
      Boolean(endTimestamp) &&
      new Date(endTimestamp as string).getTime() + 60_000 <= Date.now();
    if (!isClockSkewInconsistent) {
      clockSkewRetryCountRef.current = 0;
      return undefined;
    }
    const MAX_CLOCK_SKEW_RETRIES = 2;
    const CLOCK_SKEW_RETRY_DELAY_MS = 45_000;
    if (clockSkewRetryCountRef.current >= MAX_CLOCK_SKEW_RETRIES) return undefined;
    clockSkewRetryCountRef.current += 1;
    clockSkewRetryTimerRef.current = setTimeout(() => {
      clockSkewRetryTimerRef.current = null;
      loadAssistantSignals();
    }, CLOCK_SKEW_RETRY_DELAY_MS);
    return () => {
      if (clockSkewRetryTimerRef.current) {
        clearTimeout(clockSkewRetryTimerRef.current);
        clockSkewRetryTimerRef.current = null;
      }
    };
  }, [dailyBriefing, dailyBriefingStatus, loadAssistantSignals]);

  // HOME-RHYTHM-01-I1-F1 -- long-mounted-tab freshness, visibility
  // restoration. The scheduled-transition timer above can be unreliable
  // while a tab/app is backgrounded (many platforms suspend JS timers), so
  // a tab resumed after a long background period could still show a
  // briefing well past its computed transition with no pending timer left
  // to catch it. On becoming visible again, if more than
  // STALE_AFTER_MS has passed since the last fetch attempt STARTED, this
  // re-calls the SAME existing loadAssistantSignals() once -- bounded
  // (checked only on this one transition, never a poll loop), still fully
  // governed by the unchanged isLatestBriefingRequest guard, so a slow
  // response from the just-superseded earlier call can never overwrite
  // whatever this new call resolves to. This does not guarantee a
  // backgrounded tab never shows stale content WHILE backgrounded (that is
  // unobservable to the user by definition) -- it only guarantees a
  // bounded re-check specifically on the resume transition, which is the
  // moment a stale value would actually become visible again.
  useEffect(() => {
    const STALE_AFTER_MS = 15 * 60 * 1000;
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      // HOME-RHYTHM-01-I1-F2 -- without this guard, a visitor who is not
      // logged in (or whose session ended) could still trigger this
      // authenticated fetch on tab-visibility restoration, same guard the
      // mount effect above already applies before its own first call.
      if (!user) return;
      if (Date.now() - lastBriefingFetchStartedAtRef.current < STALE_AFTER_MS) return;
      loadAssistantSignals();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [loadAssistantSignals, user]);

  // New Aura Home V1 -- GET /api/daily-assistant/guidance, same
  // best-effort fetch discipline as loadAssistantSignals/loadMyDay above
  // (silent console.error on failure, no retry infrastructure, no global
  // error UI). Parses the response as PersonalDailyGuidanceResult
  // verbatim -- never reorders/filters `recommendations`, that stays
  // #104's own contract.
  const loadGuidance = useCallback(async () => {
    try {
      const res = await authFetch('/api/daily-assistant/guidance');
      if (res.ok) {
        setGuidance(await res.json());
      } else {
        setGuidance({ status: 'error' });
      }
    } catch (err) {
      console.error('Failed to load daily guidance:', err);
      setGuidance({ status: 'error' });
    }
  }, []);
  // AURA-HOME-FIX-02 (H2) -- the automatic re-evaluation Home asks for when a
  // Right Now opportunity's evaluated start has passed. Unlike loadGuidance,
  // a failed refresh keeps guidance that is already showing (it is still the
  // day's valid guidance) instead of replacing it with the error state.
  const refreshStaleGuidance = useCallback(async () => {
    const keepReadyOnFailure = () => setGuidance((prev) => (prev.status === 'loading' || prev.status === 'error' ? { status: 'error' } : prev));
    try {
      const res = await authFetch('/api/daily-assistant/guidance');
      if (res.ok) {
        setGuidance(await res.json());
      } else {
        keepReadyOnFailure();
      }
    } catch (err) {
      console.error('Failed to refresh daily guidance:', err);
      keepReadyOnFailure();
    }
  }, []);

  // New Aura Home V1 -- resets to 'loading' on EVERY user?.id change
  // (including a transition to no user at all) BEFORE fetching, so a
  // prior user's personalized recommendations can never render
  // attributed to a different logged-in user during the gap -- stricter
  // than the loadAssistantSignals/loadMyDay effect above, deliberately,
  // since this state is the most personalized slice on Home.
  useEffect(() => {
    setGuidance({ status: 'loading' });
    if (!user) return;
    loadGuidance();
  }, [user?.id, loadGuidance]);

  // HGR1 -- GET /api/daily-assistant/goal-rhythm, same pure-wiring fetch
  // calling loadEligibleGoalDemand verbatim. LOAD_FAILED/network failure
  // both degrade to an empty list (best-effort, matching this file's own
  // loadAssistantSignals/loadAuraUpdates convention) rather than any
  // retry/global error UI -- Home already renders fine with zero Rhythm
  // suggestions.
  // AURA-HPG-FIX-01 (V1-09) -- `preserveOnFailure` is used by the
  // post-change refreshes below: a transient failure right after a
  // successful schedule/complete/skip/move keeps the last-known-good
  // suggestions instead of blanking the card. The initial load keeps its
  // original degrade-to-empty behaviour.
  const loadGoalRhythmSuggestions = useCallback(async (options?: { preserveOnFailure?: boolean }) => {
    const onFailure = () => {
      if (!options?.preserveOnFailure) {
        setGoalRhythmStatus('error');
        setGoalRhythmSuggestions([]);
        setPausedGoalRhythms([]);
      }
    };
    try {
      const res = await authFetch('/api/daily-assistant/goal-rhythm');
      if (!res.ok) {
        onFailure();
        return;
      }
      const result: GoalRhythmHomeResponse = await res.json();
      if (result.status === 'OK') {
        setGoalRhythmSuggestions(buildHomeGoalRhythmSuggestions(result));
        setPausedGoalRhythms(result.pausedRhythms ?? []);
        setGoalRhythmStatus('loaded');
      }
      else onFailure();
    } catch (err) {
      console.error('Failed to load goal rhythm suggestions:', err);
      onFailure();
    }
  }, []);

  // AURA-HPG-FIX-01 (V1-09) -- Home's "Your rhythm this week" counts were
  // only ever fetched on sign-in (the effect below), so scheduling,
  // completing, skipping, moving or a weekly review left them stale until
  // a full reload. Every confirmed plan-changing path now also refreshes
  // them (no full-page reload).
  const refreshGoalRhythmSuggestions = useCallback(() => loadGoalRhythmSuggestions({ preserveOnFailure: true }), [loadGoalRhythmSuggestions]);

  useEffect(() => {
    setGoalRhythmSuggestions([]);
    setPausedGoalRhythms([]);
    setGoalRhythmStatus('loading');
    if (!user) return;
    loadGoalRhythmSuggestions();
  }, [user?.id, loadGoalRhythmSuggestions]);

  // Aura Updates V1 -- ordinary fetch on the same lifecycle as the other
  // Home data above, no polling faster than the app's existing refresh
  // pattern (brief: "not faster than existing normal app refresh
  // patterns"). Refetched after actions that change seen/actionable state
  // (see loadAuraUpdates callers below) so the badge/section stay current
  // without a background timer.
  const loadAuraUpdates = useCallback(async () => {
    try {
      const res = await authFetch('/api/aura-updates');
      if (res.ok) setAuraUpdates(await res.json());
    } catch {
      // Best-effort -- Home/You already render fine with no updates data.
    }
  }, []);

  // My Day V1 -- same on-mount/on-tab-switch lifecycle as Aura Updates
  // above, no polling. Home-only (unlike Aura Updates, which also serves
  // the Updates tab) since My Day's own agenda/story only render on Home.
  // My Day Day-Boundary Refresh V1 -- lastLoadedMyDayDateKeyRef records
  // which Timing Location date this snapshot actually reflects, read
  // straight off the server's own agenda.localDate (no new server field,
  // no separate client-side "today" computation that could itself drift
  // from the server's). Only recorded on a CONFIRMED success -- a failed
  // fetch leaves the previous key in place so a later natural lifecycle
  // event retries instead of silently giving up (brief section 17).
  const lastLoadedMyDayDateKeyRef = useRef<string | null>(null);
  // Reads can overlap (a Done and its Undo each refresh): an older answer never replaces a newer one.
  const myDayReadSeq = useRef({ sent: 0, shown: 0 });
  const loadMyDay = useCallback(async () => {
    const seq = ++myDayReadSeq.current.sent;
    const isOlder = () => seq < myDayReadSeq.current.shown;
    try {
      const res = await authFetch('/api/my-day');
      if (res.ok) {
        const data = await res.json();
        if (isOlder()) return;
        myDayReadSeq.current.shown = seq;
        setMyDay({ agenda: data.agenda, story: data.story, reflection: data.reflection ?? null, tomorrowPreview: data.tomorrowPreview ?? null, workHours: data.workHours ?? null });
        lastLoadedMyDayDateKeyRef.current = data.agenda.localDate;
        setMyDayUnavailable(false);
      } else if (!isOlder()) {
        setMyDayUnavailable(true);
      }
    } catch {
      // Best-effort -- Home degrades with myDay null and offers a retry (AURA-UX-02-I2).
      if (!isOlder()) setMyDayUnavailable(true);
    }
  }, []);

  // My Day Day-Boundary Refresh V1 -- the one thing that decides whether a
  // "the app just became visible again" moment is worth a refetch is the
  // pure shouldRefreshMyDayForDateChange() comparison (lib/myDayRefreshPolicy.ts)
  // against the user's Timing Location date key (getDatePartsInTimezone,
  // the exact same timezone-aware helper My Day's own display logic
  // already uses below -- never browser-local, never UTC). Deliberately
  // NOT a timer: this only runs from the visibilitychange/focus listeners
  // wired below, so an idle background tab does no work at all until the
  // user actually returns to it. myDayDateBoundaryRefreshInFlightRef stops
  // visibilitychange and focus firing together for the same return-to-app
  // moment from starting two concurrent fetches.
  const myDayDateBoundaryRefreshInFlightRef = useRef<string | null>(null);
  const checkMyDayDateBoundary = useCallback(() => {
    if (!user || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    const currentDateKey = getDatePartsInTimezone(user.timezone, new Date()).dateStr;
    if (!shouldRefreshMyDayForDateChange(lastLoadedMyDayDateKeyRef.current, currentDateKey)) return;
    if (myDayDateBoundaryRefreshInFlightRef.current === currentDateKey) return;
    myDayDateBoundaryRefreshInFlightRef.current = currentDateKey;
    loadMyDay().finally(() => {
      if (myDayDateBoundaryRefreshInFlightRef.current === currentDateKey) {
        myDayDateBoundaryRefreshInFlightRef.current = null;
      }
    });
  }, [user, loadMyDay]);

  // visibilitychange covers the app being backgrounded/foregrounded
  // (mobile web, Capacitor's WKWebView/Android WebView, or a desktop tab
  // being switched away and back); window focus covers alt-tabbing back
  // on desktop without a visibility change. Both are standard DOM events
  // that already fire inside a Capacitor WebView (it's a real browser
  // context) -- no @capacitor/app plugin needed just for this. Neither
  // listener does anything by itself; both only ever call the same
  // guarded checkMyDayDateBoundary, so there is exactly one decision point.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') checkMyDayDateBoundary();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', checkMyDayDateBoundary);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', checkMyDayDateBoundary);
    };
  }, [checkMyDayDateBoundary]);

  // Web Push V1 (brief section 10) -- when a push notification is clicked
  // while Aura is ALREADY open, the service worker focuses this tab and
  // posts a message instead of opening a second one. The mark-seen call
  // and REMINDER_OPENED analytics already happened in the service worker
  // itself (sw.js's notificationclick handler) -- this listener only
  // handles navigation, reusing the EXACT same target semantics
  // handleOpenReminder already uses for in-app clicks, so a push-driven
  // open behaves identically to an in-app one once the tab is focused.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'AURA_REMINDER_NAVIGATE') return;
      const target = event.data.target as AuraReminder['target'] | undefined;
      if (!target) return;
      if (target.type === 'MOMENT') {
        sessionOp.openWindow(`${window.location.origin}/moment/${target.momentToken}`, '_blank', 'noopener,noreferrer');
      } else {
        setActiveTab('plan');
      }
      loadAuraUpdates();
    };
    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleMessage);
  }, [loadAuraUpdates]);

  // Aura Reminders V1 (brief section 27) extended this beyond its original
  // "once on sign-in" trigger: a Starting Soon reminder is time-sensitive in
  // a way moment responses alone weren't (a Plan saved for "15 minutes from
  // now" needs to actually show up within that window, not just at the next
  // full page load). Reusing the existing per-tab-switch refresh point (the
  // same activeTab effect above that fires AURA_HOME_VIEWED) rather than
  // adding a new timer -- signing in, or visiting Home/Updates, simply
  // re-fetches the same data those screens already render. Deliberately NOT
  // a setInterval/polling loop (section 27 explicitly forbids that); a
  // reminder becoming active while the user sits idle on Home only appears
  // on their next natural visit/switch, matching V1's scope (real-time
  // delivery while idle is Web Push V1's job).
  useEffect(() => {
    if (!user) return;
    if (activeTab === 'home' || activeTab === 'updates') loadAuraUpdates();
    if (activeTab === 'home') {
      loadMyDay();
      loadTodayReflection(); // today may have been edited in My Reflections
    }
  }, [activeTab, user?.id, loadAuraUpdates, loadMyDay, loadTodayReflection]);

  // Moment View Navigation Fix -- the owner's own "View details" on a
  // responded-to Moment update must land on the OWNER's canonical Plan/
  // Moment details destination (the Plan tab, PlanWithAuraView.tsx via
  // setActiveTab('plan')), the exact same destination every other "open my
  // own scheduled item" action in this app already uses
  // (handleOpenAgendaItem's PLAN branch, handleOpenReminder's
  // PLAN_APPROACHING branch, handleFindAnotherTimeForMoment below).
  // Previously this opened /moment/[token] -- the PUBLIC, RECIPIENT-facing
  // page (see AuraMomentClient.tsx: "✓ [sender] will know you're in", "Does
  // this work for you?") -- which reads as wrong/confusing from the
  // owner's own point of view, and is never the right default destination
  // for the owner's "View" action regardless of SOLO/SHARED scope or
  // response state. The invitation page itself is untouched and remains
  // reachable via the separate, explicit handleViewMomentInvitation below.
  const handleViewMomentUpdate = useCallback((momentToken: string) => {
    requestLeave(() => {
      setActiveTab('plan');
      // E2E Journey Coverage V1.1 stabilization -- this previously called
      // loadAuraUpdates() unchained, racing the seen POST instead of waiting
      // for it (handleOpenReminder below already gets this right). Matching
      // that convention: never blocks the navigation on the POST, but the
      // refetch now always happens after it settles.
      authFetch(`/api/aura-moments/${momentToken}/seen`, { method: 'POST' }).catch(() => {}).finally(() => loadAuraUpdates());
    });
  }, [loadAuraUpdates]);

  // Moment View Navigation Fix -- the SEPARATE, explicit "View invitation"
  // action (brief: "if the invitation screen is still needed, expose it as
  // a separate explicit action"). This is exactly handleViewMomentUpdate's
  // OWN previous behavior, preserved verbatim and simply no longer the
  // default -- the public /moment/[token] page and its own accept/decline/
  // response logic are completely untouched by this fix. Deliberately no
  // /seen POST here: that side effect stays tied to the main "View
  // details" action above, which is the action guaranteed to be available
  // for every update; this secondary action is purely navigational.
  const handleViewMomentInvitation = useCallback((momentToken: string) => {
    sessionOp.openWindow(`${window.location.origin}/moment/${momentToken}`, '_blank', 'noopener,noreferrer');
  }, []);

  const handleFindAnotherTimeForMoment = useCallback((momentToken: string) => {
    requestLeave(() => {
      setMomentsFocusToken(momentToken);
      setMomentsFocusKey(Date.now());
      setActiveTab('plan');
    });
  }, []);

  // Aura Reminders V1 (brief section 22) -- every reminder needs an
  // explicit destination: MOMENT_APPROACHING opens the moment's own public
  // link (same navigation pattern handleViewMomentUpdate already uses,
  // reused rather than duplicated), PLAN_APPROACHING opens Plan (Plans have
  // no dedicated detail route -- Home's own Upcoming Plans section already
  // lives there). Never routes to Home itself.
  //
  // Notification Delivery Readiness V1 (brief section 6) -- this is the
  // ONE place a reminder is marked seen: the owner intentionally opening
  // this SPECIFIC reminder, from either Home's Starting Soon card or
  // Updates' Upcoming section (both already call this same handler, so
  // there is no separate Bell-vs-destination path to double-fire from --
  // opening the Bell itself never marks anything seen). Best-effort POST,
  // same convention as handleViewMomentUpdate's own /seen call just below:
  // never blocks the navigation/open action on it.
  const handleOpenReminder = useCallback((reminder: AuraReminder) => {
    const open = () => {
      if (reminder.target.type === 'MOMENT') {
        sessionOp.openWindow(`${window.location.origin}/moment/${reminder.target.momentToken}`, '_blank', 'noopener,noreferrer');
      } else {
        setActiveTab('plan');
      }
      authFetch('/api/reminders/seen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledItemType: reminder.scheduledItemType,
          scheduledItemId: reminder.scheduledItemId,
          reminderAt: reminder.reminderAt,
        }),
      }).catch(() => {}).finally(() => loadAuraUpdates());
      sessionOp.track('REMINDER_OPENED', {
        metadata: {
          scheduledItemType: reminder.scheduledItemType,
          leadTimeMinutes: Math.max(0, Math.round((new Date(reminder.startAt).getTime() - new Date(reminder.reminderAt).getTime()) / 60000)),
          // Web Push V1 (brief section 31) -- distinguishes this in-app open
          // from the service worker's own REMINDER_OPENED call (source:
          // 'PUSH', sw.js) for the same canonical event.
          source: 'IN_APP',
        },
      });
    };
    // A Moment opens in its own window: nothing is left.
    if (reminder.target.type === 'MOMENT') open();
    else requestLeave(open);
  }, [loadAuraUpdates]);

  // My Day V1 (brief section 36) -- same routing convention
  // handleOpenReminder already uses: a Moment target opens the owner's own
  // public /moment/[token] link (the same one Aura Updates' "View" and
  // reminders already use), everything else opens Plan (My Day items have
  // no per-row deep link into Plan/Timeline yet -- a reasonable V1 scope
  // limit, not a new navigation system).
  const handleOpenAgendaItem = useCallback((item: DailyAgendaItem) => {
    const open = () => {
      sessionOp.track('MY_DAY_ITEM_OPENED', { metadata: { itemType: item.type, dayPhase: myDay?.story.phase ?? 'MORNING' } });
      if (item.target.type === 'MOMENT') {
        sessionOp.openWindow(`${window.location.origin}/moment/${item.target.id}`, '_blank', 'noopener,noreferrer');
      } else {
        setActiveTab('plan');
        showSectionFromTop();
      }
    };
    // A Moment opens in its own window: nothing is left.
    if (item.target.type === 'MOMENT') open();
    else requestLeave(open);
  }, [myDay]);

  // The focus token is only meant for ONE visit to Your Moments -- clear it
  // as soon as the tab changes away, so a later, unrelated visit to Plan
  // never auto-re-triggers an old moment's alternatives search.
  useEffect(() => {
    if (activeTab !== 'plan') setMomentsFocusToken(undefined);
  }, [activeTab]);

  const handleOpenUpdates = useCallback(() => {
    setActiveTab('updates');
  }, []);

  // Aura Reminders V1 (brief section 14/15) -- optimistic toggle, same
  // pattern as onLocationChanged: update local user state immediately, then
  // persist. Refetches Aura Updates so a just-disabled toggle clears
  // Starting Soon/Upcoming without waiting for the next natural refresh.
  const handleRemindersEnabledChange = useCallback(async (next: boolean) => {
    setUser((current) => (current ? { ...current, remindersEnabled: next } : current));
    try {
      const res = await authFetch('/api/users/reminder-preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remindersEnabled: next }),
      });
      if (res.ok) loadAuraUpdates();
    } catch {
      // Best-effort -- the optimistic UI already reflects the user's choice.
    }
  }, [loadAuraUpdates]);

  // Intentional Day Builder V1 (brief section 6/35), extended by
  // Personalization Foundation V1 -- same optimistic pattern as
  // handleRemindersEnabledChange above. Accepts a PARTIAL update (any
  // subset of the 5 Day Builder preference fields) -- PATCH
  // /api/users/day-builder-preferences itself defaults any omitted field
  // to the user's current stored value, so a caller that only knows about
  // priorities (PersonalizationPromptCard) never has to also know/send
  // dayBuilderEnabled/dayBuilderMutedGroups just to avoid wiping them.
  const handleDayBuilderPrefsChange = useCallback(async (next: Partial<{
    dayBuilderEnabled: boolean;
    dayBuilderMutedGroups: string[];
    dayBuilderPriorities: string[];
    dayBuilderPriorityPersonIds: string[];
    dayBuilderPrioritiesPromptDismissed: boolean;
  }>) => {
    setUser((current) => (current ? { ...current, ...next } : current));
    try {
      await authFetch('/api/users/day-builder-preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
    } catch {
      // Best-effort -- the optimistic UI already reflects the user's choice.
    }
  }, []);

  const handleOpenMomentsFromYou = useCallback(() => {
    requestLeave(() => {
      setMomentsFocusKey(Date.now());
      setActiveTab('plan');
    });
  }, []);

  // Offline Log Sync Listener
  // Good Right Now / Log Activity Failure State Correctness V1 -- this
  // previously POSTed every queued payload without ever checking the
  // response, then unconditionally cleared the WHOLE queue regardless of
  // outcome -- a permanently-failing entry was silently and irrecoverably
  // discarded with no signal to the user. Each item's outcome is now
  // checked individually: 2xx (including an idempotent replay that finds
  // its own already-committed row) is confirmed and removed; a 4xx is a
  // permanent failure (would fail identically forever) and is also
  // removed, but never counted as a success; a 5xx or a thrown network
  // exception during replay is retained for a later attempt. The queue is
  // rewritten to hold only what's still genuinely retry-worthy, never
  // blanket-cleared.
  // AURA-ANDROID-REL-04 IR-01 -- replay goes through lib/activitySync.ts:
  // only the VERIFIED account's own entries, each request bound to that
  // account (the server refuses it under any other session), single-flight,
  // stopped by any auth transition, and removing only the ids it settled.
  // It starts only once this instance has a verified signed-in account.
  // AURA-ANDROID-REL-04 R18 (39265, online-first): NO automatic dispatch -- not at startup, on connectivity restoration,
  // on visibility changes or after a submission. Stored, unconfirmed operations stay unresolved until the user acts
  // (Retry / Check again). Only a read-only re-read of the account's operations runs here.
  const verifiedUserId = user ? user.id : null;
  useEffect(() => {
    if (!verifiedUserId) return;
    let active = true;
    // R15: another tab settled or discarded one of this account's operations: re-read (account-scoped, read-only).
    const unsubscribe = onOperationsChanged(verifiedUserId, () => { if (active) loadUserDataAndLogs(); });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [verifiedUserId, loadUserDataAndLogs]);

  // The panchang day is defined by the USER'S timezone (their selected city),
  // never the browser clock or UTC: the weekday selects the Rahu/Gulika/Yama
  // segments and the date drives the ephemeris, so a NY browser with a Chennai
  // profile must still compute Chennai's "today".
  const userTz = user?.timezone ?? FALLBACK_TZ;
  const todayParts = mounted ? getDatePartsInTimezone(userTz, new Date()) : null;
  const todayDateStr = todayParts?.dateStr ?? '';

  // Precise Date-Filtered Titles for Activities Logged TODAY (user-tz day)
  const loggedActivitiesToday = useMemo(() => {
    if (!todayDateStr) return [];
    return logEntries
      .filter(
        (entry) =>
          getDatePartsInTimezone(userTz, new Date(entry.loggedAt)).dateStr === todayDateStr
      )
      .map((entry) => entry.activityTitle.trim().toLowerCase());
  }, [logEntries, userTz, todayDateStr]);

  // Pending Activity My Day Visibility V1 -- a client-only presentation
  // composition: today's still-pending logEntries (already reload-safe
  // and already correctly deduped against confirmation by PR #91's own
  // mergeConfirmedLogEntries), classified as "today" using the exact
  // same Timing-Location timezone helper as loggedActivitiesToday above.
  // myDay/myDay.agenda themselves are never touched -- this is passed
  // down as a separate prop, composed only at the YourDayTimeline render
  // boundary.
  const myDayPendingActivities = useMemo(
    () => selectTodaysPendingActivities(logEntries, userTz, todayDateStr),
    [logEntries, userTz, todayDateStr]
  );

  // Date-memoized Solar Ephemeris Calculation
  //
  // PA-3C-C1A: a legitimate polar no-event condition (or invalid stored
  // location data) must not crash the Home render tree -- confirmed
  // (PA-3C-A3) there is no error boundary anywhere under apps/web, so an
  // uncaught throw here previously took down the entire page. Only the
  // typed solar errors are swallowed (returning null, which every
  // downstream consumer of `solar` already treats as "no windows today" --
  // see `windows` below); any other error still propagates, so an
  // unrelated bug is not silently hidden.
  const solar = useMemo(() => {
    if (!user || !mounted || !todayParts) return null;
    const tzOffsetMinutes = resolveTzOffsetMinutes(user.timezone, new Date());
    try {
      return computeSolarEphemeris({
        year: todayParts.year,
        month: todayParts.month,
        day: todayParts.day,
        latitude: user.latitude,
        longitude: user.longitude,
        tzOffsetMinutes,
      });
    } catch (err) {
      if (isSolarError(err)) return null;
      throw err;
    }
  }, [user?.latitude, user?.longitude, user?.timezone, todayDateStr, mounted]);

  const weekday = (todayParts?.weekday ?? 0) as WeekdayIndex;

  // Memoize static daily Panchang windows
  const windows = useMemo(() => {
    return solar ? computePanchangWindows(solar, weekday) : [];
  }, [solar, weekday]);

  // Keep the device's scheduled window alerts in sync with today's windows
  // and the user's per-window preferences. Reads the current minute through a
  // ref so the per-minute clock tick doesn't cancel/reschedule every minute.
  const minuteRef = React.useRef(currentMinuteOfDay);
  minuteRef.current = currentMinuteOfDay;
  // AURA-B5 (NOTIFY-01): alerts belong to the signed-in account. They are
  // scheduled only with permission the user granted through an explicit
  // action (You -> Window Alerts -> Turn on), never prompted here; a sync is
  // bound to this account and session generation, and every account change
  // (sign-out, another account, deletion) clears them first.
  const [alertPermission, setAlertPermission] = useSessionState<AlertPermission>('unsupported');
  // AURA-B5.1: this account's explicit "Turn on window alerts" choice. An OS permission alone
  // (e.g. granted to the pre-B5 automatic prompt) is never treated as consent.
  const [alertConsent, setAlertConsent] = useSessionState(false);
  // AURA-B5.1: a cancellation could not be confirmed -- say so until a later retry succeeds.
  const alertCancelFailed = React.useSyncExternalStore(subscribeAlertCancelFailed, getAlertCancelFailed, () => false);
  // B5.1: while a cancellation is unconfirmed, retry it on return to the app and every minute
  // (signed out: clear again; signed in: re-run this account's sync, which cancels first).
  const [alertRetryTick, setAlertRetryTick] = useSessionState(0);
  useEffect(() => {
    if (!alertCancelFailed) return;
    const retry = () => {
      // Always retry the cancellation itself (also when there are no windows to sync);
      // signed in, the next sync then reschedules for the consented account.
      clearWindowNotifications();
      if (accountIdRef.current !== null) setAlertRetryTick((n) => n + 1);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') retry(); };
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(retry, 60_000);
    return () => { document.removeEventListener('visibilitychange', onVisible); clearInterval(timer); };
  }, [alertCancelFailed]);
  useEffect(() => {
    if (!user) {
      // Signed out (confirmed) or not yet known: no account's alerts may stay scheduled.
      if (user === null) clearWindowNotifications();
      setNotificationPrefs(DEFAULT_NOTIFICATION_PREFS);
      setAlertConsent(false);
      return;
    }
    setNotificationPrefs(loadNotificationPrefs(user.id));
    setAlertConsent(loadAlertConsent(user.id));
    getWindowAlertPermission().then(setAlertPermission);
    // The user may allow notifications in the device settings and come back: re-check on return (never prompts).
    const onVisible = () => {
      if (document.visibilityState === 'visible') getWindowAlertPermission().then(setAlertPermission);
    };
    document.addEventListener('visibilitychange', onVisible);
    const owner = user.id;
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      // Belt and braces: the subscribeAccount listener below and the signed-out mount are the primary clears.
      if (accountIdRef.current !== owner) clearWindowNotifications();
    };
  }, [user?.id, user === null]);
  useEffect(() => {
    // Another tab or window changed the verified account: clear at once, before any reload.
    return subscribeAccount(() => {
      const shown = accountIdRef.current;
      if (typeof shown !== 'string') return; // no account shown yet: nothing of ours is scheduled for it
      const verified = getVerifiedAccount();
      if (verified === null || (typeof verified === 'string' && verified !== shown)) clearWindowNotifications();
    });
  }, []);
  useEffect(() => {
    if (!user || windows.length === 0) return;
    const owner = user.id;
    const epoch = getAccountEpoch();
    // Bound to THIS tree's session generation (refused while signing out or after any account change).
    syncWindowNotifications(owner, windows, minuteRef.current, notificationPrefs, () => accountIdRef.current === owner && getAccountEpoch() === epoch && authFenceRef.current.isUsableIn(sessionGeneration), alertConsent).catch((err) => {
      console.warn('Could not sync window notifications:', err);
    });
  }, [user?.id, windows, notificationPrefs, alertPermission, alertConsent, alertRetryTick]);

  // Active window type lookup
  // PA-3C-C1B-01: `solar` is null exactly when C1A's containment caught a
  // legitimate SolarNoEventError -- that must surface as 'UNAVAILABLE',
  // never silently as 'NEUTRAL' (which already means "computed
  // successfully, nothing special active").
  const activeType = useMemo(() => {
    return solar ? getActiveWindow(windows, currentMinuteOfDay) : 'UNAVAILABLE';
  }, [solar, windows, currentMinuteOfDay]);

  // PANCH-OVERLAP-01-I1-F2 -- live, client-recomputed commencement-caution
  // state, built from the EXACT SAME `windows`/`currentMinuteOfDay` values
  // `activeType` above already trusts (never a second, independently-timed
  // or independently-fetched source) -- so this inherits `windows`'s own
  // existing date-rollover/location/timezone-change invalidation (via
  // `solar`'s dependency array: user.latitude/longitude/timezone,
  // todayDateStr) for free, the same way activeType already does. This is
  // what fixes the confirmed F1 regression: dailyBriefing.commencementCaution
  // is a SERVER SNAPSHOT that only updates when a scheduled refetch
  // succeeds, and that schedule only covers peak-overlapping cautions, so a
  // STANDALONE caution (no Abhijit overlap) could end with nothing to ever
  // refresh it -- Home then kept showing it as active for the rest of the
  // day. This value recomputes every time currentMinuteOfDay ticks (every
  // 30s, via useCurrentMinuteOfDay), independent of any network request
  // succeeding or being scheduled at all.
  const liveCommencementCaution = useMemo(() => {
    if (!solar) {
      return { activeNow: false, activeCautionWindows: [] as Array<{ name: string; windowType: SolarWindowType }> };
    }
    const overlap = evaluatePanchangOverlap(windows, currentMinuteOfDay);
    return {
      activeNow: overlap.commencementCaution,
      activeCautionWindows: overlap.cautionWindows.map((w) => ({ name: w.label, windowType: w.type })),
    };
  }, [solar, windows, currentMinuteOfDay]);

  // AURA-READY-03-F1 -- onboarding's first recommendation: a favourable,
  // caution-free window only (never the any-type energyInsight.nextShift).
  const onboardingRecommendation = useMemo(
    () => computeOnboardingRecommendation(windows, currentMinuteOfDay),
    [windows, currentMinuteOfDay]
  );

  // Daily energy insight score
  const energyInsight = useMemo(() => {
    return computeDailyEnergyInsight(windows, activeType, currentMinuteOfDay);
  }, [windows, activeType, currentMinuteOfDay]);

  // AURA-HOME-FIX-02 -- the next timing change exactly as computed
  // (computeDailyEnergyInsight), or an explicit empty state. The former
  // "safe" fallback invented times and a score ("In 1h 20m", "04:30 AM",
  // 7.8, "In 45m", "11:40 AM") whenever the computed values were missing.
  const safeNextShift = useMemo(() => {
    const { windowName, startsIn, startTime, score, themeText } = energyInsight.nextShift;
    const valid = (value: string | null) => (value && !value.includes('NaN') ? value : null);
    return {
      windowName: windowName ? String(windowName).replace('_', ' ') : 'Next Window',
      startsIn: valid(startsIn),
      startTime: valid(startTime),
      score,
      themeText,
    };
  }, [energyInsight]);

  // Current window timing calculations for TimelineView Banner.
  //
  // This answers "how long until the next meaningful timing change" — NOT
  // "how long until this window's underlying block ends." Those are different
  // questions: when we're in a Neutral gap, the gap itself may run until
  // midnight, but if a real window (Gulika, Rahu Kalam, etc.) starts sooner,
  // that's the moment the user's experience actually changes, so that's what
  // should drive the countdown. Previously this always used the matched
  // window's own end time and fell back to literal midnight for Neutral,
  // which produced misleading "8h 9m left" countdowns straight through a
  // window that started in the next hour.
  const currentWindowInfo = useMemo(
    () => computeCurrentWindowStatus(activeType, windows, currentMinuteOfDay),
    [windows, activeType, currentMinuteOfDay]
  );

  // Dynamically map timeline windows and auto-fill unassigned time gaps as Neutral Flow
  const mappedTimelineWindows = useMemo(() => {
    const parseMinute = (val: any) => {
      if (typeof val === 'number' && !isNaN(val)) return val;
      if (typeof val === 'string' && val.includes(':')) {
        const [h, m] = val.split(':').map(Number);
        if (!isNaN(h) && !isNaN(m)) return h * 60 + m;
      }
      return 0;
    };

    const formatTime = (m: number) => {
      const totalMins = Math.floor(m) % 1440;
      const hrs = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      const period = hrs >= 12 ? 'PM' : 'AM';
      const displayHr = hrs % 12 === 0 ? 12 : hrs % 12;
      return `${displayHr}:${String(mins).padStart(2, '0')} ${period}`;
    };

    const rawWindows = windows
      .map((w: any) => {
        const windowType = w.type || w.windowType || w.name || 'NEUTRAL';
        const cleanName = String(windowType).replace('_', ' ');

        const sMin = parseMinute(w.startMinutes ?? w.startMinute ?? w.start);
        const eMin = parseMinute(w.endMinutes ?? w.endMinute ?? w.end);

        const isFriction = cleanName.includes('RAHU') || cleanName.includes('YAMA');
        const isAuspicious = cleanName.includes('ABHIJIT') || cleanName.includes('VIJAYA');

        return {
          name: cleanName,
          startMinute: sMin,
          endMinute: eMin,
          startTime: formatTime(sMin),
          endTime: formatTime(eMin),
          type: isFriction ? 'friction' : isAuspicious ? 'auspicious' : 'neutral',
          color: isFriction ? '#fb6b6b' : isAuspicious ? '#4ade80' : '#facc15',
        };
      })
      .sort((a, b) => a.startMinute - b.startMinute);

    const completeTimeline: typeof rawWindows = [];
    let currentCursor = 0;

    rawWindows.forEach((win) => {
      if (win.startMinute > currentCursor) {
        completeTimeline.push({
          name: 'Neutral Flow',
          startMinute: currentCursor,
          endMinute: win.startMinute,
          startTime: formatTime(currentCursor),
          endTime: formatTime(win.startMinute),
          type: 'neutral',
          color: '#64748b',
        });
      }
      completeTimeline.push(win);
      currentCursor = Math.max(currentCursor, win.endMinute);
    });

    if (currentCursor < 1440) {
      completeTimeline.push({
        name: 'Neutral Flow',
        startMinute: currentCursor,
        endMinute: 1440,
        startTime: formatTime(currentCursor),
        endTime: '12:00 AM',
        type: 'neutral',
        color: '#64748b',
      });
    }

    return completeTimeline;
  }, [windows]);

  // Quick-Log Habit Handler with Optimistic UI & Offline Queueing
  // AURA-ANDROID-REL-04 R15 -- every call is ONE operation: either an explicit NEW operation (a request id minted
  // once, here) or `operation.retryOf`: the user's Retry of an existing operation, resubmitted with its ORIGINAL
  // request id and canonical body. 'unresolved' = it may have been saved; the identity is kept and no new
  // operation may replace it (the caller shows "Couldn't verify whether this activity was saved").
  const handleLogActivity = useCallback(
    async (
      activityTitle: string,
      notes?: string,
      customTimestamp?: Date,
      overrideWindowType?: string,
      durationMinutes = 30,
      logSource: LogSource = 'MANUAL',
      activitySignificance?: ActivitySignificance,
      // Prospective Canonical Activity Identity V1 -- appended last so
      // every existing positional caller (Timeline, PastActivityModal via
      // onConfirmLog, etc.) keeps working unchanged. Passed straight
      // through to the server, never derived/guessed here -- the server
      // (POST /api/habit-logs) independently re-validates it against
      // FULL_ACTIVITY_CATALOG regardless of what this client sends.
      activityId?: string,
      operation?: ActivityOperationRequest
    ): Promise<ActivityLogResult> => {
      // AURA-ANDROID-REL-04 IR-01 (R2) -- bound to the account the user acted
      // under, captured now (throws, with a message, during a transition or
      // without a verified account).
      const binding = captureAccountBinding();
      const retryOf = operation?.retryOf ? operationsRef.current[operation.retryOf] : undefined;
      if (operation?.retryOf) {
        // R15: Retry resumes the ORIGINAL operation. If its identity cannot be recovered safely, the action is
        // blocked -- a replacement id is never generated.
        // R17 (39260 G7): only an operation for which THE recovery decision established one dispatch payload; the
        // claiming transaction re-checks that exact payload (conflicting evidence is never sent).
        if (!retryOf || !retryOf.body || retryOf.account !== binding.account || retryOf.retryable === false) throw new Error(UNVERIFIED_ACTIVITY_MESSAGE);
      } else if (operationsUnreadableRef.current) {
        // R15: this device's operations could not be read, so an earlier operation may still be unresolved: no
        // new operation until a read succeeds.
        throw new Error(UNVERIFIED_ACTIVITY_MESSAGE);
      } else if (!operation?.separate) {
        // R16 (39258 G6): the shared recovery contract -- an OPEN operation for this activity (durable projection,
        // so it survives remount, navigation and restart) withholds a fresh submission until the user recovers it
        // or explicitly logs a separate activity.
        const mine = Object.fromEntries(Object.entries(operationsRef.current).filter(([, op]) => op.account === binding.account));
        const open = findRecoverableOperation(mine, { activityTitle, activityId });
        if (open) { operation?.onOperation?.(open.clientRequestId); throw new ActivityRecoveryRequiredError(open.clientRequestId, open.activityTitle, open.retryable !== false); }
      }
      const tempId = `temp-${Date.now()}`;
      let dispatchBody: HabitLogPayload;
      let operationId: string;
      if (retryOf && retryOf.body) {
        dispatchBody = { ...retryOf.body };
        operationId = retryOf.clientRequestId;
      } else {
        const targetDate = customTimestamp ? new Date(customTimestamp) : new Date();
        const calculatedMinute = targetDate.getHours() * 60 + targetDate.getMinutes();
        // Good Right Now / Log Activity Failure State Correctness V1 --
        // generated once and reused verbatim across every retry, including
        // offline-queue replay -- never regenerated per attempt. This is
        // what lets the server (POST /api/habit-logs's own idempotent-replay
        // check) recognize a retry as the SAME request instead of a new one.
        const clientRequestId = generateClientRequestId();
        const activeWindowForLog = overrideWindowType || activeType || 'NEUTRAL';
        const inferredSignificance = activitySignificance ?? inferActivitySignificance(activityTitle);
        const finalLogSource = logSource === 'MANUAL' && isFrictionWindow(activeWindowForLog) && inferredSignificance !== 'LOW'
          ? 'OVERRIDE_CAUTION'
          : logSource;
        const payload = {
          activityTitle,
          // Prospective Canonical Activity Identity V1 -- only the value
          // explicitly propagated by the caller (e.g. a Good Right Now
          // ActionCard's own activityId), never derived/guessed here.
          // Omitted (undefined) for every non-catalog-backed caller, which
          // JSON.stringify drops from the request body entirely -- the
          // server then persists activityId = null, exactly as intended.
          activityId,
          activeWindow: activeWindowForLog,
          logMinuteOfDay: calculatedMinute,
          logTimestamp: targetDate.toISOString(),
          notes: notes ? String(notes).trim() || undefined : undefined,
          durationMinutes,
          logSource: finalLogSource,
          activitySignificance: inferredSignificance,
          clientRequestId,
        };
        dispatchBody = payload as HabitLogPayload;
        operationId = clientRequestId;
      }
      const payload = dispatchBody;
      const clientRequestId = operationId;
      const opBase = {
        clientRequestId,
        account: binding.account,
        activityTitle: payload.activityTitle,
        activityId: (payload as { activityId?: string }).activityId,
        logSource: payload.logSource,
        at: retryOf?.at ?? Date.now(),
        body: payload,
      };
      // R15: the operation is known BEFORE the first dispatch (its durable anchor is the outbox record written by
      // submitActivityLog's enqueue, in the same transaction as the claim).
      putOperation({ ...opBase, status: 'pending', dispatched: retryOf?.dispatched ?? false });
      operation?.onOperation?.(clientRequestId);

      const optimisticEntry: LoggedEntryItem = {
        id: tempId,
        // Same identity as its outbox entry, so a reload-reconstruction never
        // shows it twice while it is being sent.
        clientRequestId,
        activityTitle: payload.activityTitle,
        activeWindow: payload.activeWindow,
        loggedAt: new Date(payload.logTimestamp),
        logMinuteOfDay: payload.logMinuteOfDay,
        durationMinutes: payload.durationMinutes,
        notes: payload.notes ?? null,
        logSource: payload.logSource,
        activitySignificance: payload.activitySignificance,
      };

      // 1. Optimistic UI Update (a Retry reuses the operation's existing row)
      setLogEntries((prev) => (prev.some((item) => item.clientRequestId === clientRequestId) ? prev : [optimisticEntry, ...prev]));
      const isMine = (item: LoggedEntryItem) => item.id === tempId || item.clientRequestId === clientRequestId;

      // AURA-ANDROID-REL-04 IR-01 -- through the account boundary
      // (lib/activitySync.ts): refused without a verified account or during
      // a sign-out; the request carries the expected account; a network
      // failure queues the entry for THIS account only while it is current.
      let outcome: Awaited<ReturnType<typeof submitActivityLog>>;
      try {
        // R17 (39260 G8): a NEW operation (not a Retry, not a separate entry) carries its activity, so the claiming
        // transaction evaluates THE recovery decision itself -- independent of this page's projection having loaded.
        outcome = await submitActivityLog(payload, tempId, undefined, binding, retryOf ? { explicitRetry: true } : operation?.separate ? {} : { newOperation: { activityTitle, ...(activityId ? { activityId } : {}) } });
      } catch (err) {
        // runActivityOperation refused BEFORE anything was stored (no verified account / transition).
        if (!retryOf) setLogEntries((prev) => prev.filter((item) => item.id !== tempId));
        putOperation({ ...opBase, status: retryOf ? retryOf.status : 'failed', dispatched: retryOf?.dispatched ?? false });
        if (err instanceof AccountUnavailableError) throw err;
        throw new Error('Unable to log this activity.');
      }
      if (outcome.kind === 'recovery-required') {
        // R17: nothing was stored or sent. The candidate operation is withdrawn and the durable open operation (from
        // the same transaction's decision) is offered for recovery under ITS original id.
        setLogEntries((prev) => prev.filter((item) => item.id !== tempId));
        dropOperation(clientRequestId);
        const open = storedOperationOf(outcome.operation);
        applyStoredOperations(binding.account, [open], beginOperationsRead());
        const shown = operationsRef.current[open.clientRequestId];
        operation?.onOperation?.(open.clientRequestId);
        throw new ActivityRecoveryRequiredError(open.clientRequestId, shown?.activityTitle ?? activityTitle, open.retryable);
      }
      if (outcome.kind === 'not-stored' && outcome.reason === 'offline') {
        // R18 (online-first): confirmed offline before dispatch -- nothing was stored or sent. A new activity is not
        // recorded; a Retry leaves its operation exactly as it was (still unresolved, same id and body).
        if (retryOf) putOperation(retryOf);
        else { setLogEntries((prev) => prev.filter((item) => item.id !== tempId)); dropOperation(clientRequestId); }
        throw new Error(OFFLINE_MESSAGE);
      }
      const status: OperationStatus = operationStatusOf(outcome);
      const dispatched = (retryOf?.dispatched ?? false) || outcome.kind === 'queued' || (outcome.kind === 'outcome-unknown' && outcome.reason === 'unverified-response');
      const serverLog = outcome.kind === 'confirmed' || outcome.kind === 'already-recorded' ? outcome.serverLog : undefined;
      putOperation({ ...opBase, status, dispatched, ...(serverLog ? { serverLog } : {}) });

      // R14/R15: the server holds this exact request (a validated receipt or a validated answer): a success.
      if (outcome.kind === 'already-recorded' || outcome.kind === 'confirmed') {
        setLogEntries((prev) =>
          prev.map((item) =>
            isMine(item)
              ? serverLog
                ? {
                    ...item,
                    id: serverLog.id,
                    loggedAt: new Date(serverLog.logTimestamp),
                    // Insights Correctness + Historical Integrity V1 / Insights Timezone Consistency V1 -- the server
                    // computes the authoritative window and minute-of-day for the actual logTimestamp.
                    activeWindow: serverLog.activeWindow ?? item.activeWindow,
                    logMinuteOfDay: serverLog.logMinuteOfDay ?? item.logMinuteOfDay,
                    syncStatus: undefined,
                  }
                : { ...item, syncStatus: 'pending', clientRequestId }
              : item
          )
        );
        if (outcome.kind === 'already-recorded') void loadUserDataAndLogs();
        // Your Day Ghost Activities + Logged Activity Requires Refresh V1 / New Aura Home V1 -- a confirmed log can
        // change today's agenda and guidance; refreshed only after a CONFIRMED success.
        loadMyDay();
        loadGuidance();
        return 'confirmed';
      }
      // R13/R15: queued, or unresolved -- keep the row pending under the SAME request id (it syncs if it was
      // queued; it is never released by a list) -- never invite a duplicate re-entry.
      if (status === 'pending' || status === 'unresolved') {
        // Pending Activity Reload Visibility V1 -- clientRequestId is stamped
        // so loadUserDataAndLogs's merge can tell this still-queued pending
        // row apart from one whose replay was permanently rejected.
        setLogEntries((prev) => prev.map((item) => (isMine(item) ? { ...item, syncStatus: 'pending', clientRequestId } : item)));
        if (status === 'unresolved') return 'unresolved';
        if (outcome.kind === 'account-changed') throw new AccountUnavailableError('stale');
        if (outcome.kind === 'upgrade-required') throw new Error(UPGRADE_MESSAGE);
        return 'pending';
      }

      // Good Right Now / Log Activity Failure State Correctness V1 -- a DEFINITIVE answer: roll the optimistic entry
      // back and reject so the caller's own catch path runs.
      setLogEntries((prev) => prev.filter((item) => !isMine(item)));
      if (outcome.kind === 'rejected') throw new Error(`Unable to log this activity (server responded ${outcome.status}).`);
      if (outcome.kind === 'not-stored' && outcome.reason === 'discarded') throw new Error("This activity was discarded on this device when you signed out, so it won't be sent.");
      if (outcome.kind === 'not-stored' && outcome.reason === 'not-committed') throw new Error("This activity wasn't saved. You can log it again.");
      if (outcome.kind === 'not-stored') throw new Error("This device couldn't keep this activity safely, so it wasn't sent. Try again in a moment.");
      // R9: storage could not be read, so the activity's eligibility was not established: nothing was stored or sent.
      if (outcome.kind === 'storage-unavailable') throw new Error("Aura couldn't safely read this device's storage, so this activity wasn't saved or sent. Try again in a moment.");
      // account-changed (not kept): the ORIGINAL account's operation.
      throw new AccountUnavailableError('stale');
    },
    [activeType, applyStoredOperations, beginOperationsRead, dropOperation, loadMyDay, loadGuidance, loadUserDataAndLogs, putOperation]
  );

  // R15 -- "Check again": re-establishes one operation's outcome from evidence (durable storage first, then the
  // authenticated GET bound by the same row rules). Without an id it re-reads the account's operations (e.g. after
  // an unreadable store blocked new operations).
  const handleCheckActivity = useCallback(
    async (clientRequestId?: string): Promise<OperationStatus> => {
      const binding = captureAccountBinding();
      const op = clientRequestId ? operationsRef.current[clientRequestId] : undefined;
      if (!op || !op.body) {
        const { stamp, stored } = await readOperationsFenced(binding.account);
        applyStoredOperations(binding.account, stored, stamp);
        void loadUserDataAndLogs();
        const again = clientRequestId ? operationsRef.current[clientRequestId] : undefined;
        return again ? again.status : stored === null ? 'unresolved' : 'confirmed';
      }
      // R18: READ-ONLY -- the decision's outcome plus the server's read; nothing is sent, persisted or removed.
      const result = await checkActivityOperation({ account: op.account, clientRequestId: op.clientRequestId, body: op.body }, undefined, binding, { dispatched: op.dispatched });
      const status = operationStatusOf(result);
      const serverLog = result.kind === 'already-recorded' || result.kind === 'confirmed' ? result.serverLog : undefined;
      const note = result.kind === 'outcome-unknown' && result.reason === 'server-has-it' && op.retryable !== false
        ? 'Aura found this activity on your account. Select Retry to finish — it won’t be saved twice.'
        : result.kind === 'outcome-unknown' && result.reason === 'conflict' ? 'This device holds conflicting copies of this entry, so Aura won’t send it.' : undefined;
      putOperation({ ...op, status, note, ...(serverLog ? { serverLog } : {}) });
      if (status === 'confirmed' && serverLog) {
        setLogEntries((prev) => prev.map((item) => (item.clientRequestId === op.clientRequestId ? { ...item, id: serverLog.id, activeWindow: serverLog.activeWindow ?? item.activeWindow, logMinuteOfDay: serverLog.logMinuteOfDay ?? item.logMinuteOfDay, syncStatus: undefined } : item)));
        loadMyDay();
      } else if (status === 'failed' || status === 'discarded') {
        setLogEntries((prev) => prev.filter((item) => item.clientRequestId !== op.clientRequestId));
      }
      return status;
    },
    [applyStoredOperations, loadMyDay, loadUserDataAndLogs, putOperation, readOperationsFenced]
  );

  // AUTH + Android convergence (39309): ONE sign-out path. lib/signOut.ts (Android) runs it under the cross-tab auth
  // lock as this tab's transition on the one session store: the logout is account-bound (X-Aura-Expected-Account) and
  // DURABLE on the server (POST /api/auth/logout revokes the session row before answering 200, AUTH D8). Signed out
  // ONLY on that acknowledgement, or when a fresh session check proves no session remains -- never locally on a
  // failure: a failed or unconfirmed attempt keeps the user signed in (or unverified), shows why, and re-checks.
  const handleLogout = useCallback(async () => {
    if (authFenceRef.current.signingOut) return;
    setSignOutError(null);
    setSigningOut(true);
    let result: SignOutResult;
    try {
      result = await performSignOut({
        fetch: (url, init) => fetch(url, init),
        confirm: (message) => window.confirm(message),
      });
    } finally {
      setSigningOut(false);
    }
    // Signed-out, unconfirmed and account-changed outcomes start a new session generation, which remounts this tree.
    const note = signOutOutcomeMessage(result);
    if (result.outcome === 'failed' || result.outcome === 'unverified') {
      // AUTH's presentation (D8): a failed sign-out says so in its own words; 'unverified' keeps Android's precise note.
      setSignOutError(result.outcome === 'failed' ? SIGN_OUT_FAILED_MESSAGE : note ?? SIGN_OUT_FAILED_MESSAGE);
      // I2-R5/R6: authenticated work stays paused until a definitive re-check (bounded retry below).
      setReverifyAfterSignOut(true);
      setSessionRetryTick(0);
      loadUserDataAndLogs();
      return;
    }
    // AURA-B5: signed out, unconfirmed or another account -- this account's alerts are cleared (never blocks sign-out).
    if (result.outcome === 'signed-out' || result.outcome === 'signed-out-unconfirmed' || result.outcome === 'account-changed') clearWindowNotifications();
    // R4: every other outcome states whether sign-out completed (lib/signOut.ts signOutOutcomeMessage).
    if (note) window.alert(note);
  }, [loadUserDataAndLogs]);

  // AURA-AUTH-SESSION-01-I2 (N7): while the first session check is unknown,
  // retry a bounded number of times (every 3 s, at most 10) without ever
  // showing the sign-in screen.
  useEffect(() => {
    // I2-R5: also after a failed sign-out whose re-check was unavailable (reverifyAfterSignOut).
    if (!sessionUnavailable || (user !== undefined && !reverifyAfterSignOut) || sessionRetryTick >= 10) return;
    const t = setTimeout(() => {
      setSessionRetryTick((n) => n + 1);
      loadUserDataAndLogs();
    }, 3000);
    return () => clearTimeout(t);
  }, [sessionUnavailable, user, reverifyAfterSignOut, sessionRetryTick, loadUserDataAndLogs]);

  // My Day Timing Location Change Refresh V1 -- LocationPicker only ever
  // calls onChanged (routed here) after PATCH /api/users/location has
  // already returned a real 2xx, i.e. the User row's cityName/latitude/
  // longitude/timezone are already committed (audited, not assumed -- see
  // updateUserLocation's own single UPDATE statement). GET /api/my-day and
  // GET /api/daily-assistant/* each independently re-read the User row
  // fresh (getUserById) on every request, so neither refresh below needs
  // to wait on this setUser's own render -- both are already guaranteed to
  // observe the new persisted location the moment they run. Client-side
  // Panchang (solar/windows/activeType/energyInsight, all derived via
  // useMemo from user.latitude/longitude/timezone) already recomputes
  // automatically once setUser lands; it never needed a fetch and isn't
  // touched here. Only the server-derived daily state that previously had
  // no location-change trigger at all -- My Day's agenda/story/reflection/
  // tomorrowPreview, and the daily-assistant briefing/insight/reflection
  // signals -- needed one.
  const handleLocationChanged = useCallback(async (city: { cityName: string; latitude: number; longitude: number; timezone: string; locationConfirmedAt: string | null }) => {
    setUser((prev) => (prev ? { ...prev, ...city } : prev));
    await Promise.all([loadMyDay(), loadAssistantSignals()]);
  }, [loadMyDay, loadAssistantSignals]);

  // Onboarding V1 PR 1 -- the global disclosure banner's one action:
  // reuses the EXISTING Location & Time editing experience (YouView ->
  // LocationPicker), never a new form. Setting activeTab directly (no
  // window.location.href reload) keeps this a normal in-SPA navigation,
  // same as every other setActiveTab call in this file.
  const handleConfirmLocationFromBanner = useCallback(() => {
    requestLeave(() => {
      setYouInitialPanel('location');
      setActiveTab('you');
    });
  }, []);

  // Onboarding V1 PR 2 -- the journey's own TRUE exit points, exactly three:
  // Welcome's "Skip for now", Recommendation's "Go to Home", and
  // Recommendation's "Plan my day" (the last via the onPlanMyDay callback
  // below, which also calls this). The Location step's OWN "Skip" is
  // deliberately NOT wired here -- it only advances to the Recommendation
  // step (OnboardingJourney.tsx's own onSkip={() => setStep('RECOMMENDATION')}),
  // which is not itself an exit (First-Run Reliability Correction's own
  // explicit rule: advancing between steps never resolves onboarding).
  //
  // First-Run Reliability Correction -- this is also the ONE place
  // onboarding resolution is persisted: fires PATCH /api/users/onboarding
  // best-effort (never awaited before letting the user proceed, same
  // fire-and-forget convention as loadAuraUpdates/trackEvent elsewhere in
  // this file) so a slow or failed request can never trap the user behind
  // onboarding or delay reaching Home. A failed request is never reported
  // as success to the user (there is no "saved!" UI here to lie in) and
  // naturally retries itself: if it didn't persist, the user's NEXT visit
  // still sees onboardingResolved false and will resolve it again the next
  // time they exit -- no client-side retry queue needed. Local state
  // (`setOnboardingActive(false)`) is never rolled back on failure, so the
  // user is never yanked back into onboarding within this same page load
  // regardless of the request's outcome.
  const handleExitOnboarding = useCallback(() => {
    setOnboardingActive(false);
    authFetch('/api/users/onboarding', { method: 'PATCH' }).catch(() => {});
  }, []);

  const handleTimingSearch = useCallback(async (request: {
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
  }): Promise<TimingSearchResponseWithDailyRhythm> => {
    const res = await authFetch('/api/timing-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, clientNow: new Date().toISOString() }),
    });
    if (!res.ok) throw new Error('Unable to run timing search.');
    return res.json();
  }, []);

  // Plan Log -> My Day Refresh Consistency V1 -- POST /api/plans/[planId]/log
  // (logPlannedActivity) is a single DB transaction: a 2xx response is
  // unconditional proof BOTH the HabitLog insert and the PlannedActivity
  // status update committed together (audited, not assumed -- see
  // logPlannedActivity's own BEGIN/COMMIT). loadUserDataAndLogs already
  // refreshes user/logEntries/habits/plannedActivities on that same
  // confirmed-success signal, but never touched myDay -- Your Day
  // Timeline, Daily Story, and the Next Best Moment selection all stayed
  // on their pre-log snapshot until an unrelated event (a tab switch, a
  // day-boundary check) happened to refetch it. One shared callback, used
  // at every confirmed Plan-log call site, closes that gap the same way
  // PR #86 already closed it for direct HabitLog logging: both refreshes
  // are independent GETs, run concurrently, and -- like every other
  // loadMyDay() call site in this file -- only ever invoked after a real
  // server confirmation, never from a catch/failure path.
  const refreshAfterPlanWrite = useCallback(async () => {
    // New Aura Home V1 -- loadGuidance() added alongside the existing two
    // refreshes; a logged Plan can change today's eligible-intent set.
    await Promise.all([loadUserDataAndLogs(), loadMyDay(), loadGuidance(), refreshGoalRhythmSuggestions()]);
  }, [loadUserDataAndLogs, loadMyDay, loadGuidance, refreshGoalRhythmSuggestions]);
  // AURA-PLAN-WRITE-01 (F6) -- the AUTH 40717 refresh rule for a CONFIRMED Plan write (Plan tab, Ask Aura,
  // Muhurtham), which may complete late (after the user moved on). The data it changes is shown by the
  // Home-data destinations: refreshed NOW only while one of them is the active view; otherwise marked stale
  // and loaded fresh ONCE when one becomes active. Bound to the originating session: this tree is keyed by
  // the session generation, and a late call from an ended session does nothing. Never navigates.
  const refreshAfterPlanWriteRef = useRef(refreshAfterPlanWrite);
  refreshAfterPlanWriteRef.current = refreshAfterPlanWrite;
  const planWriteRefresh = useRef<PlanWriteRefreshRule | null>(null);
  if (planWriteRefresh.current === null) {
    planWriteRefresh.current = createPlanWriteRefreshRule({
      isCurrent: () => sessionOp.isCurrent(),
      isDestinationActive: () => PLAN_WRITE_DESTINATION_TABS.has(activeTabRef.current),
      refresh: () => refreshAfterPlanWriteRef.current(),
    });
  }
  const handlePlanLogged = useCallback(async () => {
    await planWriteRefresh.current!.confirmedWrite();
  }, []);
  useEffect(() => {
    void planWriteRefresh.current!.destinationActivated();
  }, [activeTab]);

  // New Aura Home V1 -- passed to HomeDashboard as onMyDayChanged in
  // place of the bare loadMyDay reference, so both of its own existing
  // confirmed-success call sites (MyDayStoryCard's onCreated after a new
  // Plan is created, DayBuilderCard's onCreated after "Add") also refresh
  // guidance -- a newly-created Plan/intent is exactly what
  // GET /api/daily-assistant/guidance needs to see.
  // Daily Experience V1 PR B -- Home's own post-completion synchronization. NOT
  // handlePlanLogged: loadUserDataAndLogs clears the authenticated user on ANY
  // exception, so a transient refresh failure right after a durable completion
  // would render the sign-in screen. This path never touches `user`; each slice
  // keeps its last-known-good value on failure; a definitive 401 re-runs the
  // authoritative session check (loadUserDataAndLogs).
  const handleHomePlanCompleted = useCallback(
    () =>
      Promise.all([refreshAfterHomeCompletion({
        fetchImpl: authFetch,
        applyLogs: (json) => applyConfirmedLogs(json as any[]),
        applyHabits: (json) => setHabits(json as any),
        applyPlans: (json) => { if (isPlanList(json)) setPlannedActivities(json as any); }, // AURA-PLAN-WRITE-01 (F5)
        refreshMyDay: loadMyDay,
        refreshGuidance: loadGuidance,
        refreshAuraUpdates: loadAuraUpdates,
        reauthenticate: loadUserDataAndLogs,
      }), refreshGoalRhythmSuggestions()]).then(() => undefined),
    [applyConfirmedLogs, loadMyDay, loadGuidance, loadAuraUpdates, loadUserDataAndLogs, refreshGoalRhythmSuggestions]
  );

  const handleMyDayOrGuidanceChanged = useCallback(() => {
    loadMyDay();
    loadGuidance();
    refreshGoalRhythmSuggestions();
  }, [loadMyDay, loadGuidance, refreshGoalRhythmSuggestions]);

  // HPG1 -- activityId is optional; pass it only when the caller already
  // resolved a genuine catalog id (never derive one here from `activity`'s
  // text). Every existing caller that doesn't have one keeps working
  // exactly as before -- the title-only path is entirely unchanged.
  // AURA-MP-3 -- Home card / My People -> Plan. Pre-fills Find a Time with
  // the catalog activity, the person and (optionally) the dates; the user
  // still searches and explicitly saves a time there.
  const handlePlanWithPerson = useCallback((handoff: PersonPlanHandoff) => {
    requestLeave(() => {
      const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === handoff.activityId);
      if (!activity) return;
      const withDates = Boolean(handoff.startDate && handoff.endDate);
      setPlanPrefill({ activity: activity.title, activityId: activity.id, key: Date.now(), horizon: withDates ? 'CUSTOM' : undefined, personId: handoff.personId, startDate: handoff.startDate, endDate: handoff.endDate });
      setActiveTab('plan');
      showSectionFromTop();
    });
  }, []);

  const handleOpenPlan = useCallback((activity?: string, activityId?: string) => {
    requestLeave(() => {
      const cleanActivity = activity?.trim();
      if (cleanActivity) {
        setPlanPrefill({ activity: cleanActivity, activityId, key: Date.now() });
      }
      setActiveTab('plan');
      showSectionFromTop();
    });
  }, []);

  // HOME-INTENT-1 -- Home's new input only ever calls this with
  // already-validated (resolveHomeAskAuraSubmission), non-empty,
  // exactly-as-typed text; this function itself does no parsing/
  // classification of its own -- it only stamps a one-shot handoff key
  // and navigates, mirroring handleOpenPlan's own navigation-only role.
  const handleHomeAskAuraSubmit = useCallback((text: string) => {
    requestLeave(() => {
      askAuraHandoffKeyRef.current += 1;
      setPendingAskAuraHandoff(createAskAuraHandoff(text, () => askAuraHandoffKeyRef.current));
      setActiveTab('ask');
      showSectionFromTop();
    });
  }, []);

  const handleAskAuraHandoffConsumed = useCallback(() => {
    setPendingAskAuraHandoff(null);
  }, []);

  // Daily Reflection & Tomorrow Preview V1 (brief section 5) -- "Plan
  // tomorrow" (generic, or from a "Make room for..." suggestion) never
  // creates a Plan directly. It routes into the exact same Plan/Timing
  // Search screen handleOpenPlan already uses, just with the horizon
  // preset to TOMORROW and, when a suggestion carried one, an activity
  // preselected -- the actual search/creation happens in Plan itself.
  const handlePlanTomorrow = useCallback((activityTitle?: string) => {
    requestLeave(() => {
      const resolvedActivityId = activityTitle ? findActivityIntent(activityTitle)?.id : undefined;
      sessionOp.track('TOMORROW_PLAN_STARTED', resolvedActivityId ? { metadata: { activityId: resolvedActivityId } } : undefined);
      setPlanPrefill({ activity: activityTitle?.trim() ?? '', key: Date.now(), horizon: 'TOMORROW' });
      setActiveTab('plan');
      showSectionFromTop();
    });
  }, []);

  // AURA-PANCHANG-EXPLORE-01 PX-1 -- Panchang Selected Day -> Find a Time.
  // Same prefill path as MP-3 (CUSTOM horizon, start = end = the selected
  // date), with the Good-for activity when one was tapped. Location is the
  // profile location in both screens, so nothing else needs carrying over.
  const handleFindTimeFromPanchang = useCallback((handoff: PanchangFindTimeHandoff) => {
    requestLeave(() => {
      const activity = handoff.activityId ? FULL_ACTIVITY_CATALOG.find((a) => a.id === handoff.activityId) : undefined;
      setPlanPrefill({ activity: activity?.title ?? '', activityId: activity?.id, key: Date.now(), horizon: 'CUSTOM', startDate: handoff.date, endDate: handoff.date });
      setActiveTab('plan');
      showSectionFromTop();
    });
  }, []);

  const handleViewFullPanchang = useCallback((dateStr: string) => {
    requestLeave(() => {
      setPanchangDateJump({ date: dateStr, key: Date.now() });
      setActiveTab('panchang');
    });
  }, []);

  // Bug fix: a plain "open Panchang" entry point (Explore's card, Muhurtham
  // Finder's "Open Panchang Calendar") used to just setActiveTab('panchang')
  // directly, leaving whatever panchangDateJump handleViewFullPanchang had
  // set earlier in the session still in place -- PanchangCalendarView's own
  // initialSelectedDate effect re-applies it on every fresh mount, so
  // clicking Explore's "Today · <date>" card could silently land on a stale
  // date from an unrelated earlier "View full Panchang" click instead of
  // today. Clearing the jump here (only handleViewFullPanchang above should
  // ever set a real one) fixes every plain entry point at once.
  const handleOpenPanchang = useCallback(() => {
    requestLeave(() => {
      setPanchangDateJump(null);
      setActiveTab('panchang');
    });
  }, []);

  // Explore's Quick Explore shortcuts -- identical pattern to
  // handleViewFullPanchang above, just for Muhurtham Finder's activity
  // instead of Panchang's date.
  const handleOpenMuhurthamWithActivity = useCallback((activityId: string) => {
    requestLeave(() => {
      setMuhurthamActivityJump({ activityId, key: Date.now() });
      setActiveTab('muhurtham');
    });
  }, []);

  // AURA-UX-02-I3 -- the energy answer is the only one Insights uses, so only it refreshes the comparison.
  const refreshInsightAfterEnergy = useCallback(async () => {
    const insightRes = await authFetch('/api/daily-assistant/insights').catch(() => null);
    const insight = insightRes?.ok ? await insightRes.json().catch(() => null) : null;
    if (insight) setAssistantInsight(insight);
  }, []);
  const saveTodayReflection = useCallback(async (change: ReflectionChange) => {
    const result = await todayReflection.save(change);
    if (result.kind === 'saved' && change.outputLevel !== undefined) void refreshInsightAfterEnergy();
    return result;
  }, [todayReflection.save, refreshInsightAfterEnergy]);

  if (user === undefined) {
    return (
      <main style={{ minHeight: '100vh', background: 'var(--as-bg)', color: 'var(--as-text-muted)', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: sessionUnavailable ? 'center' : 'flex-start', padding: 'calc(env(safe-area-inset-top, 0px) + 16px) 16px 16px', textAlign: 'center' }}>
        {sessionUnavailable ? (
          <>
            <span>Aura can&apos;t confirm your sign-in right now. Retrying…</span>
            <button type="button" onClick={() => { setSessionRetryTick(0); loadUserDataAndLogs(); }} style={{ background: 'transparent', color: 'inherit', border: '1px solid currentColor', borderRadius: 8, padding: '6px 14px' }}>
              Try again
            </button>
          </>
        ) : (
          <div style={{ width: '100%', maxWidth: 560, display: 'grid', gap: 20, alignSelf: 'stretch', margin: '0 auto', paddingTop: 8 }}>
            <LoadingBlock label="Loading..." lines={1} />
            {/* Right Now: label, headline, time, guidance, the disclosure. */}
            <div aria-hidden="true" style={{ display: 'grid', gap: 10, padding: 20, borderRadius: 16, border: '1px solid var(--as-card-border)', background: 'var(--as-card-bg)' }}>
              <div className="as-skeleton" style={{ height: 12, width: '28%', borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 22, width: '62%', borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 12, width: '50%', borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 12, width: '92%', marginTop: 8, borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 12, width: '60%', borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 12, width: '34%', margin: '16px 0 4px', borderRadius: 6 }} />
            </div>
            {/* Your Day: heading, actions, rows. */}
            <div aria-hidden="true" style={{ display: 'grid', gap: 12 }}>
              <div className="as-skeleton" style={{ height: 18, width: '30%', borderRadius: 6 }} />
              <div className="as-skeleton" style={{ height: 44, width: '42%', borderRadius: 22 }} />
              <div style={{ padding: '0 16px', borderRadius: 16, border: '1px solid var(--as-card-border)', background: 'var(--as-card-bg)' }}>
                {['52%', '64%', '40%', '48%'].map((width) => (
                  <div key={width} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', height: 56 }}>
                    <div className="as-skeleton" style={{ height: 14, width, borderRadius: 6 }} />
                    <div className="as-skeleton" style={{ height: 12, width: 56, borderRadius: 6 }} />
                  </div>
                ))}
              </div>
            </div>
            {/* AURA-UX-02-I2 -- the dock's place is held while loading, so it does not appear late. */}
            <div aria-hidden="true" style={{ position: 'fixed', left: 0, right: 0, bottom: 0, height: 'calc(60px + env(safe-area-inset-bottom, 0px))', background: 'var(--as-dock-bg)', borderTop: '1px solid var(--as-dock-border)', display: 'flex', justifyContent: 'space-around', alignItems: 'center', boxSizing: 'border-box', paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
              {[0, 1, 2, 3, 4].map((slot) => <div key={slot} className="as-skeleton" style={{ width: 28, height: 28, borderRadius: 14 }} />)}
            </div>
          </div>
        )}
      </main>
    );
  }

  if (user === null) {
    return (
      <>
        {alertCancelFailed && (
          <div role="status" data-window-alert-cancel-failed style={{ margin: '12px auto 0', maxWidth: 560, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
            {ALERT_CANCEL_FAILED_TEXT}
          </div>
        )}
        <LoginScreen onLoggedInCheck={loadUserDataAndLogs} />
      </>
    );
  }

  const userNameDisplay = formatDisplayName(user.email);

  // Onboarding V1 PR 2 -- the Welcome journey renders INSTEAD OF the normal
  // tab UI below, never alongside it, and never blocks it: every exit path
  // (Skip, Go to Home, Plan my day) calls handleExitOnboarding, after which
  // this condition is permanently false for the rest of this page load, and
  // the exact same Home/tabs tree below renders as it always has.
  if (onboardingActive) {
    return (
      <OnboardingJourney
        userName={userNameDisplay}
        cityName={user.cityName}
        latitude={user.latitude}
        longitude={user.longitude}
        timezone={user.timezone}
        locationConfirmed={user.locationConfirmedAt != null}
        onLocationChanged={handleLocationChanged}
        recommendation={mounted ? onboardingRecommendation : undefined}
        hasRealRecommendation={mounted && windows.length > 0}
        onExit={handleExitOnboarding}
        onPlanMyDay={() => {
          handleExitOnboarding();
          sessionOp.navigate('/plan-day');
        }}
      />
    );
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--as-bg)',
        color: 'var(--as-text, #f8fafc)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        // AURA-ASK-FIX-01 -- clear the fixed dock including its safe-area inset.
        padding: 'calc(env(safe-area-inset-top, 16px) + 12px) 16px calc(90px + env(safe-area-inset-bottom, 0px))',
        boxSizing: 'border-box',
      }}
    >
      {alertCancelFailed && (
        <div role="status" data-window-alert-cancel-failed style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          {ALERT_CANCEL_FAILED_TEXT}
        </div>
      )}
      {queueUnavailable && (
        <div role="status" data-queue-state="unavailable" style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          Aura couldn&apos;t read this device&apos;s unsynced activity, so it may not be shown here. Nothing was removed and nothing is sent automatically; it will appear again once the device storage can be read.
        </div>
      )}
      {operationsUnreadable && (
        // AURA-ANDROID-REL-04 R15 -- whether an earlier activity operation is still unresolved cannot be established:
        // new activity logging is blocked (never a replacement id) until the operations can be read again.
        <div role="status" data-operation-state="unverified" style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          {UNVERIFIED_ACTIVITY_MESSAGE} New activity logging is paused on this device until Aura can check.{' '}
          <button type="button" onClick={() => { void handleCheckActivity().catch(() => undefined); }} style={{ marginLeft: 6, textDecoration: 'underline', background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, fontSize: 13 }}>
            Check again
          </button>
        </div>
      )}
      {unresolvedOperations(operations).filter((op) => op.account === user.id).length > 0 && (
        // AURA-ANDROID-REL-04 R16 (39258 G6) -- the shared recovery action, on EVERY surface and after any remount,
        // navigation or restart (the projection is read from durable storage): each unresolved operation keeps its
        // original id; Check again / Retry act on exactly that operation.
        <div role="status" data-operation-state="unresolved-list" style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          {UNVERIFIED_ACTIVITY_MESSAGE}
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {unresolvedOperations(operations).filter((op) => op.account === user.id).map((op) => (
              <li key={op.clientRequestId} data-operation-id={op.clientRequestId}>
                {op.activityTitle}{' '}{op.note ? <span data-operation-note="true">{op.note} </span> : null}
                <button type="button" onClick={() => { void handleCheckActivity(op.clientRequestId).catch(() => undefined); }} style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: 13 }}>Check again</button>
                {/* R17 (39260 G7): Retry only where the recovery decision established one payload for this id. */}
                {op.retryable === false ? (
                  <span data-operation-conflict="true"> · This device holds conflicting copies of this entry, so Aura won&apos;t send it.</span>
                ) : (
                  <>{' · '}<button type="button" onClick={() => { void handleLogActivity(op.activityTitle, undefined, undefined, undefined, undefined, undefined, undefined, op.activityId, { retryOf: op.clientRequestId }).catch(() => undefined); }} style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: 13 }}>Retry</button></>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {pausedCount > 0 && (
        // AURA-ANDROID-REL-04 (R8) -- this account's activity from a retired pre-release queue format (or an
        // entry that can't be reconciled): kept on this device, NOT pending sync, never sent automatically.
        <div role="status" data-queue-state="paused" style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          Sync paused — legacy activity could not be safely reconciled. {pausedCount === 1 ? '1 activity log' : `${pausedCount} activity logs`} for this account {pausedCount === 1 ? 'is' : 'are'} kept on this device but won&apos;t be sent automatically. Signing out lets you remove {pausedCount === 1 ? 'it' : 'them'}.
        </div>
      )}
      {legacyCount > 0 && (
        // AURA-ANDROID-REL-04 (R3/R4) -- pre-update offline logs have NO recorded
        // account. They stay quarantined: never synced, never assigned to any
        // account, and their contents are never shown. R4: no removal action --
        // the shared legacy array may still be written by an older Aura tab, so
        // destructive cleanup is deferred (lib/offlineHabitQueue.ts).
        <div role="status" style={{ width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-border)', background: 'var(--as-surface)', fontSize: 13 }}>
          <p style={{ margin: '0 0 8px' }}>
            This device holds {legacyCount === 1 ? '1 activity log' : `${legacyCount} activity logs`} from an earlier version of Aura that {legacyCount === 1 ? "isn't" : "aren't"} linked to any account, so {legacyCount === 1 ? 'it' : 'they'} can&apos;t be synced. {legacyCount === 1 ? 'It stays' : 'They stay'} on this device and {legacyCount === 1 ? 'is' : 'are'} never shown or sent.
          </p>
        </div>
      )}
      {/* Real-Time Solar Phase Shift Toast Banner */}
      <WindowShiftToast activeWindowName={activeType} />
      <UnsavedChangesDialog />
      {Object.keys(reflectionFailures).length > 0 && (
        <div role="alert" data-reflection-failure style={{ position: 'sticky', top: 'calc(env(safe-area-inset-top, 0px) + 8px)', zIndex: 30, boxSizing: 'border-box', width: '100%', maxWidth: 560, marginBottom: 12, padding: 12, borderRadius: 10, border: '1px solid var(--as-danger-outline)', background: 'var(--as-surface)', color: 'var(--as-text)', fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <span>{[...new Set(Object.values(reflectionFailures))].map((message) => <span key={message} style={{ display: 'block' }}>{message}</span>)}</span>
          <button type="button" onClick={() => setReflectionFailures({})} style={{ minHeight: 44, padding: '0 8px', border: 'none', background: 'transparent', color: 'inherit', fontWeight: 700, cursor: 'pointer', flexShrink: 0 }}>Close</button>
        </div>
      )}

      {/* Onboarding V1 PR 1 -- Location Trust Foundation: the ONE
          centralized disclosure, visible on every tab (rendered once,
          above all per-tab content), never a per-feature reimplementation. */}
      <div style={{ width: '100%', maxWidth: 760 }}>
        <LocationTrustBanner
          locationConfirmed={user.locationConfirmedAt != null}
          cityName={user.cityName}
          onConfirmLocation={handleConfirmLocationFromBanner}
        />
      </div>

      {activeTab === 'chart' && (
        <header
          style={{
            width: '100%',
            maxWidth: 760,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 16,
            padding: '0 4px',
          }}
        >
          <div>
            <h1 style={{ fontSize: 20, margin: 0, lineHeight: 1.15 }}>Birth Chart</h1>
            <p style={{ fontSize: 12, color: '#b6c2d1', margin: '4px 0 0' }}>
              Personal timing map and daily transit context.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('you')}
            aria-label="Back to You"
            style={{
              fontSize: 11,
              color: '#4ade80',
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid #4ade80',
              borderRadius: 14,
              padding: '6px 10px',
              cursor: 'pointer',
              minHeight: 32,
              flexShrink: 0,
            }}
          >
            Back to You
          </button>
        </header>
      )}

      {/* Aura UI Experience V2 (brief section 7/89) -- one shared content
       * max-width for every main screen. Was 760 for Home/Plan/Explore but
       * 420 for every other tab, a real "inconsistent screen widths" bug on
       * anything wider than a phone; harmless on mobile since the actual
       * rendered width is always min(100%, maxWidth). */}
      <div ref={mainContentRef} tabIndex={-1} data-main-content style={{ width: '100%', maxWidth: 760, outline: 'none' }}>
        {activeTab === 'home' && (
          <HomeDashboard
            onPlanWithPerson={handlePlanWithPerson}
            onOpenMyPeople={() => requestLeave(() => { setPeopleReturnTo('home'); setActiveTab('people'); })}
            userId={user?.id}
            userName={userNameDisplay}
            energyScore={energyInsight.score}
            themeText={energyInsight.themeText}
            nextShift={safeNextShift}
            currentWindow={currentWindowInfo}
            activeWindowName={activeType}
            dayWindows={mappedTimelineWindows}
            loggedActivitiesToday={loggedActivitiesToday}
            dailyBriefing={dailyBriefing}
            dailyBriefingStatus={dailyBriefingStatus}
            liveCommencementCaution={liveCommencementCaution}
            personalContext={personalContext}
            reflection={{ day: todayReflection.day, onSave: saveTodayReflection, onReload: loadTodayReflection, keep: todayReflection.keep, onUnseenFailure: reportReflectionFailure }}
            onOpenReflections={() => requestLeave(() => { setReflectionsReturnTo('home'); setActiveTab('reflections'); })}
            onLogActivity={handleLogActivity}
            operations={operations}
            onCheckActivity={handleCheckActivity}
            onNextShiftClick={() => setHomeTimelineFocusKey(Date.now())}
            focusTimelineKey={homeTimelineFocusKey}
            onPlanClick={handleOpenPlan}
            onAskAuraSubmit={handleHomeAskAuraSubmit}
            onPlanDay={() => { sessionOp.navigate('/plan-day'); }}
            onInsightsClick={() => requestLeave(() => { setInsightsReturnTo('home'); setActiveTab('insights'); })}
            onNotificationsClick={handleOpenUpdates}
            unreadUpdatesCount={auraUpdates?.unreadCount}
            onPanchangClick={() => setActiveTab('explore')}
            onExploreClick={() => setActiveTab('explore')}
            // Only surface something that still needs the owner's attention --
            // updates[0] alone could be an already-resolved/seen entry that's
            // merely the most recent, which read as a stale "Find another
            // time" prompt after the owner had already handled it.
            topMomentUpdate={auraUpdates?.updates?.find((update) => update.requiresAction || (update.type === 'MOMENT_ACCEPTED' && update.unread))}
            onViewMomentUpdate={handleViewMomentUpdate}
            onViewMomentInvitation={handleViewMomentInvitation}
            onFindAnotherTimeForMoment={handleFindAnotherTimeForMoment}
            startingSoonReminders={auraUpdates?.upcoming}
            onOpenReminder={handleOpenReminder}
            myDayAgenda={myDay?.agenda}
            myDayUnavailable={myDayUnavailable}
            myDayLoading={!myDay && !myDayUnavailable}
            // Known from the session before My Day answers (or if it fails), so Home never flips daypart after load.
            workHours={myDay ? myDay.workHours ?? null : workHoursFromUser(user)}
            onRetryMyDay={() => { setMyDayUnavailable(false); void loadMyDay(); }}
            myDayStory={myDay?.story}
            myDayReflection={myDay?.reflection}
            myDayTomorrowPreview={myDay?.tomorrowPreview}
            myDayPendingActivities={myDayPendingActivities}
            logEntries={logEntries}
            timezone={userTz}
            currentMinuteOfDay={currentMinuteOfDay}
            onMyDayChanged={handleMyDayOrGuidanceChanged}
            onGuidanceStale={refreshStaleGuidance}
            onPlanCompleted={handleHomePlanCompleted}
            guidance={guidance}
            onOpenBirthProfile={() => setActiveTab('chart')}
            onOpenAgendaItem={handleOpenAgendaItem}
            onPlanTomorrow={handlePlanTomorrow}
            onMuteDayBuilderGroup={(groupId) =>
              handleDayBuilderPrefsChange({
                dayBuilderMutedGroups: Array.from(new Set([...user.dayBuilderMutedGroups, groupId])),
              })
            }
            dayBuilderEnabled={user.dayBuilderEnabled}
            dayBuilderPriorities={user.dayBuilderPriorities}
            dayBuilderPrioritiesPromptDismissed={user.dayBuilderPrioritiesPromptDismissed}
            onDayBuilderPrefsChange={handleDayBuilderPrefsChange}
            onTimingSearch={handleTimingSearch}
          />
        )}

        {activeTab === 'timeline' && (
          <TimelineView
            currentWindow={currentWindowInfo}
            currentMinuteOfDay={currentMinuteOfDay}
            windows={mappedTimelineWindows}
            logEntries={logEntries}
            loggedActivitiesToday={loggedActivitiesToday}
            onLogActivity={handleLogActivity}
            operations={operations}
            onCheckActivity={handleCheckActivity}
            onPlanActivity={handleOpenPlan}
            onAskAuraClick={() => setActiveTab('ask')}
          />
        )}

        {activeTab === 'ask' && (
          <AskAuraView
            userName={userNameDisplay}
            activeWindow={activeType}
            cityName={user.cityName}
            onPlanLogged={handlePlanLogged}
            onViewTimeline={() => setActiveTab('timeline')}
            onViewHomeDay={() => requestLeave(() => { setHomeTimelineFocusKey(Date.now()); setActiveTab('home'); })}
            onOpenPlan={handleOpenPlan}
            onOpenPanchang={handleOpenPanchang}
            onOpenMuhurthamWithActivity={handleOpenMuhurthamWithActivity}
            onOpenPeople={() => requestLeave(() => { setPeopleReturnTo('you'); setActiveTab('people'); })}
            pendingHandoffRequest={pendingAskAuraHandoff}
            onHandoffConsumed={handleAskAuraHandoffConsumed}
            timezone={user.timezone}
            conversation={askConversation}
            setConversation={setAskConversation}
            saveIdentities={askSaveIdentitiesRef}
            onSignIn={loadUserDataAndLogs}
          />
        )}

        {activeTab === 'plan' && (
          <PlanWithAuraView
            onTimingSearch={handleTimingSearch}
            onViewDay={() => requestLeave(() => { setHomeTimelineFocusKey(Date.now()); setActiveTab('home'); })}
            onPlanLogged={handlePlanLogged}
            timezone={user.timezone}
            initialActivity={planPrefill?.activity}
            initialActivityId={planPrefill?.activityId}
            initialActivityKey={planPrefill?.key}
            initialHorizon={planPrefill?.horizon}
            initialPersonId={planPrefill?.personId}
            initialCustomStartDate={planPrefill?.startDate}
            initialCustomEndDate={planPrefill?.endDate}
            onOpenPeople={() => requestLeave(() => { setPeopleReturnTo('plan'); setActiveTab('people'); })}
            focusMomentsKey={momentsFocusKey}
            focusMomentToken={momentsFocusToken}
            onMomentSeen={loadAuraUpdates}
            focusPlansKey={planFocusKey}
            focusPlanId={planFocusId}
            focusPlansFilter={planFocusFilter}
          />
        )}

        {/* AURA-UX-02-I2 -- You -> My Rhythm ("Your rhythm this week", moved from Home). */}
        {activeTab === 'reflections' && (
          <MyReflectionsView
            today={getDatePartsInTimezone(user.timezone, new Date()).dateStr}
            backLabel={reflectionsReturnTo === 'home' ? 'Home' : 'You'}
            onBack={() => setActiveTab(reflectionsReturnTo)}
            onEnergySaved={refreshInsightAfterEnergy}
            onUnseenFailure={reportReflectionFailure}
            loggedToday={loggedActivitiesToday.length > 0}
          />
        )}
        {activeTab === 'rhythm' && (
          <MyRhythmView
            suggestions={goalRhythmSuggestions}
            pausedRhythms={pausedGoalRhythms}
            timezone={userTz}
            onBack={() => setActiveTab('you')}
            onWeeklyReviewClosed={handleMyDayOrGuidanceChanged}
            status={goalRhythmStatus}
            onRetry={() => { setGoalRhythmStatus('loading'); void loadGoalRhythmSuggestions(); }}
          />
        )}

        {activeTab === 'insights' && (
          <InsightsView
            backLabel={insightsReturnTo === 'home' ? 'Home' : 'You'}
            onBack={() => setActiveTab(insightsReturnTo)}
            userId={user?.id}
            onOpenBirthProfile={() => setActiveTab('chart')}
            timezone={user.timezone}
            logEntries={logEntries}
            assistantInsight={assistantInsight}
            goalReporting={goalReporting}
            goalReportingStatus={goalReportingStatus}
            onOpenPlanReview={(target) => {
              requestLeave(() => {
                // Insights V1 PR7 (finding F-4) -- carry the clicked
                // suggestion's own plan identity (if any) into the Plan tab
                // instead of always landing on the generic composer.
                // planFocusKey increments every click so the destination
                // effect re-fires even when the SAME plan is requested twice
                // in a row (same pattern momentsFocusKey already uses).
                setPlanFocusId(target?.planId ?? null);
                setPlanFocusFilter(target?.planFilter ?? null);
                setPlanFocusKey((key) => key + 1);
                setActiveTab('plan');
              });
            }}
          />
        )}

        {activeTab === 'you' && (
          <YouView
            userName={userNameDisplay}
            email={user.email}
            cityName={user.cityName}
            timezone={user.timezone}
            latitude={user.latitude}
            longitude={user.longitude}
            locationConfirmed={user.locationConfirmedAt != null}
            initialOpenPanel={youInitialPanel}
            notificationPrefs={notificationPrefs}
            onNotificationPrefsChange={(next) => {
              setNotificationPrefs(next);
              saveNotificationPrefs(user.id, next);
            }}
            alertPermission={alertPermission}
            alertsEnabled={alertConsent}
            onRequestAlertPermission={async () => {
              // Explicit user action only (AURA-B5). A denial leaves the app fully usable.
              const owner = user.id;
              const next = await requestWindowAlertPermission();
              setAlertPermission(next);
              // B5.1: the tap IS the consent, recorded only when the device allows alerts, for this account only.
              if (next === 'granted' && accountIdRef.current === owner && authFenceRef.current.isUsableIn(sessionGeneration)) {
                saveAlertConsent(owner, true);
                setAlertConsent(true);
              }
            }}
            onTurnOffAlerts={() => {
              saveAlertConsent(user.id, false);
              setAlertConsent(false);
              // Cancel now (the sync effect does not run when there are no windows).
              clearWindowNotifications();
            }}
            onLocationChanged={handleLocationChanged}
            onOpenHome={() => setActiveTab('home')}
            onOpenChart={() => setActiveTab('chart')}
            onOpenActivityLog={() => setActiveTab('activity')}
            onOpenInsights={() => requestLeave(() => { setInsightsReturnTo('you'); setActiveTab('insights'); })}
            onOpenMyRhythm={() => setActiveTab('rhythm')}
            onOpenReflections={() => requestLeave(() => { setReflectionsReturnTo('you'); setActiveTab('reflections'); })}
            onOpenPeople={() => requestLeave(() => { setPeopleReturnTo('you'); setActiveTab('people'); })}
            onOpenSharedMoments={handleOpenMomentsFromYou}
            onSignOut={() => requestLeave(() => { void handleLogout(); })}
            signingOut={signingOut}
            sessionLocked={sessionLifecycle !== 'active'}
            signOutError={signOutError}
            // Deliberately the MOMENT-only unread count, not the combined
            // Bell badge total (auraUpdates.unreadCount now also folds in
            // active reminders, brief section 18) -- this row is
            // specifically "Moments you've created and their responses", so
            // it should never show a count driven by an unrelated Plan
            // reminder.
            sharedMomentsUnreadCount={auraUpdates?.updates?.filter((update) => update.unread).length}
            remindersEnabled={user.remindersEnabled}
            onRemindersEnabledChange={handleRemindersEnabledChange}
            dayBuilderEnabled={user.dayBuilderEnabled}
            dayBuilderMutedGroups={user.dayBuilderMutedGroups}
            dayBuilderPriorities={user.dayBuilderPriorities}
            dayBuilderPriorityPersonIds={user.dayBuilderPriorityPersonIds}
            onDayBuilderPrefsChange={handleDayBuilderPrefsChange}
          />
        )}

        {activeTab === 'chart' && <BirthChartSection />}

        {activeTab === 'people' && <PeopleView onBack={() => setActiveTab(peopleReturnTo)} onPlanWithPerson={handlePlanWithPerson} />}

        {activeTab === 'activity' && (
          <CalendarViewSection
            logEntries={logEntries}
            userLocation={{ latitude: user.latitude, longitude: user.longitude, timezone: user.timezone }}
            onLogActivity={handleLogActivity}
            operations={operations}
            onCheckActivity={handleCheckActivity}
            onBack={() => setActiveTab('you')}
          />
        )}

        {activeTab === 'explore' && (
          <ExploreView
            timezone={user.timezone}
            onOpenPanchang={handleOpenPanchang}
            onOpenMuhurtham={() => setActiveTab('muhurtham')}
            onOpenMuhurthamWithActivity={handleOpenMuhurthamWithActivity}
            onOpenForwardPlanner={() => setActiveTab('planner')}
            onOpenPalmistry={palmistryAvailable ? () => setActiveTab('palmistry') : undefined}
            palmistryCard={PALMISTRY_EXPLORE_CARD}
            onOpenNumerology={numerologyAvailable ? () => setActiveTab('numerology') : undefined}
            numerologyCard={NUMEROLOGY_EXPLORE_CARD}
          />
        )}

        {activeTab === 'palmistry' && palmistryAvailable && <PalmistryView onBack={() => setActiveTab('explore')} />}

        {activeTab === 'numerology' && numerologyAvailable && <NumerologyView timezone={user.timezone} userId={user.id} onBack={() => setActiveTab('explore')} />}

        {activeTab === 'planner' && (
          <ForwardPlannerView timezone={user.timezone} onBack={() => setActiveTab('explore')} onOpenBirthProfile={() => setActiveTab('chart')} />
        )}

        {activeTab === 'panchang' && (
          <PanchangCalendarView
            timezone={user.timezone}
            onBack={() => setActiveTab('explore')}
            onViewTodayRhythm={() => setActiveTab('timeline')}
            onExploreActivities={() => setActiveTab('plan')}
            onOpenMuhurtham={() => setActiveTab('muhurtham')}
            initialSelectedDate={panchangDateJump?.date}
            initialSelectedDateKey={panchangDateJump?.key}
            onFindTime={handleFindTimeFromPanchang}
            onOpenBirthProfile={() => setActiveTab('chart')}
          />
        )}

        {activeTab === 'muhurtham' && (
          <MuhurthamFinderView
            timingLocation={{ cityName: user.cityName, latitude: user.latitude, longitude: user.longitude, timezone: user.timezone }}
            locationConfirmed={user.locationConfirmedAt != null}
            onBack={() => setActiveTab('explore')}
            onOpenPanchangCalendar={handleOpenPanchang}
            onViewFullPanchang={handleViewFullPanchang}
            onPlanLogged={handlePlanLogged}
            onOpenBirthProfile={() => setActiveTab('chart')}
            onOpenPeople={() => requestLeave(() => { setPeopleReturnTo('you'); setActiveTab('people'); })}
            initialActivityId={muhurthamActivityJump?.activityId}
            initialActivityIdKey={muhurthamActivityJump?.key}
          />
        )}

        {activeTab === 'updates' && (
          <UpdatesView
            updates={auraUpdates?.updates ?? []}
            upcoming={auraUpdates?.upcoming ?? []}
            onBack={() => setActiveTab('home')}
            onViewMomentUpdate={handleViewMomentUpdate}
            onViewMomentInvitation={handleViewMomentInvitation}
            onFindAnotherTimeForMoment={handleFindAnotherTimeForMoment}
            onOpenReminder={handleOpenReminder}
          />
        )}
      </div>

      {/* AURA-UX-02-I1 -- five-section dock (Home · Plan · Ask Aura · Explore · You); Insights lives under You. */}
      <NavDock current={navSectionForTab(activeTab, peopleReturnTo, insightsReturnTo, reflectionsReturnTo)} onSelect={handleNavSelect} />
    </main>
  );
}

