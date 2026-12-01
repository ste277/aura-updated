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
import { classifyHabitLogSyncOutcome } from '../lib/habitLogSyncPolicy';
import { readOfflineHabitQueue, toPendingLoggedEntry, mergeConfirmedLogEntries, selectQueueItemsToReconstruct } from '../lib/offlineHabitQueue';
import { refreshAfterHomeCompletion } from '../lib/homeRefresh';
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
import { WindowShiftToast } from '../components/WindowShiftToast';
import { LocationTrustBanner } from '../components/LocationTrustBanner';
import { OnboardingJourney } from '../components/OnboardingJourney';
import { PlanWithAuraView } from '../components/PlanWithAuraView';
import { YouView } from '../components/YouView';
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
import { fetchSessionBootstrap, signOutDurably, SIGN_OUT_FAILED_MESSAGE } from '../lib/sessionClient';
import { sessionStore } from '../lib/sessionStore';

import { useAndroidBackButton } from '../lib/useAndroidBackButton';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import type { PersonPlanHandoff } from '../lib/myPeopleOccasionUi';
import {
  loadNotificationPrefs,
  saveNotificationPrefs,
  syncWindowNotifications,
  DEFAULT_NOTIFICATION_PREFS,
  NotificationPrefs,
} from '../lib/windowNotifications';

interface SessionUser {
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

interface DailyReflectionState {
  outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW';
  followedGuidance: boolean;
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
 */
export default function DashboardPage() {
  const generation = useSyncExternalStore(sessionStore.subscribe, () => sessionStore.generation, () => 0);
  // I2-R9 (39280): ONE session operation per generation; everything in the tree is bound to it.
  const operation = useMemo(() => createSessionOperation(sessionStore, sharedTransport, generation), [generation]);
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
  const [todayReflection, setTodayReflection] = useSessionState<DailyReflectionState | null>(null);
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
  const [myDay, setMyDay] = useSessionState<{ agenda: DailyAgenda; story: DailyStory; reflection: DailyReflection | null; tomorrowPreview: TomorrowPreview | null } | null>(null);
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
  // HOME-INTENT-1 -- Home's own "What would you like to do?" input hands a
  // free-text request off into the existing Ask Aura tab/pipeline exactly
  // once (see homeAskAuraHandoff.ts). `null` once consumed by AskAuraView
  // (its own callback clears this); a fresh `key` on every submission
  // ensures two consecutive, even textually identical, requests are both
  // honored, mirroring planPrefill/planFocusKey's own established pattern.
  const [pendingAskAuraHandoff, setPendingAskAuraHandoff] = useSessionState<AskAuraHandoffRequest | null>(null);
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

  type AppTab = 'home' | 'timeline' | 'ask' | 'plan' | 'insights' | 'you' | 'chart' | 'activity' | 'explore' | 'panchang' | 'muhurtham' | 'people' | 'updates' | 'planner' | 'palmistry' | 'numerology';
  // AURA-PALM-01-I1 launch gate: in a production build the Palmistry tab is
  // only reachable once its content has qualified human approval (see
  // isPalmistryAvailable in components/PalmistryView.tsx). AURA-PALM-01-P1:
  // production builds also swap that module for an empty stand-in until
  // approval (apps/web/palmistry-build-exclusion.js), so no content ships.
  const palmistryAvailable = isPalmistryAvailable();
  // AURA-NUM-03-I1: same launch-gate shape -- the numerology tab is refused in
  // a production build until packages/numerology/src/review-status.json is APPROVED.
  const numerologyAvailable = isNumerologyAvailable();
  const VALID_TABS: AppTab[] = (['home', 'timeline', 'ask', 'plan', 'insights', 'you', 'chart', 'activity', 'explore', 'panchang', 'muhurtham', 'people', 'updates', 'planner', 'palmistry'] as AppTab[]).filter((tab) => tab !== 'palmistry' || palmistryAvailable).concat(numerologyAvailable ? (['numerology'] as AppTab[]) : []);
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
  const setActiveTab = useCallback<React.Dispatch<React.SetStateAction<AppTab>>>((next) => {
    if (!authFenceRef.current.usable) return;
    setActiveTabState(next);
  }, []);
  // AURA-MOBILE-01-M2-B/AND-02 -- Android hardware back button: no-op on
  // web/iOS, see lib/useAndroidBackButton.ts for the full rationale.
  useAndroidBackButton(activeTab, setActiveTab, Boolean(user));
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
    setNotificationPrefs(loadNotificationPrefs());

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
    setLogEntries((prev) => {
      const queuedClientRequestIds = new Set(readOfflineHabitQueue().map((item) => item.clientRequestId));
      return mergeConfirmedLogEntries(confirmedEntries, prev, queuedClientRequestIds);
    });
  }, []);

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
      const boot = await fetchSessionBootstrap<{ user?: SessionUser; onboardingResolved?: boolean }>((input, init) => fetch(input, init));
      if (!current()) return;
      if (boot.kind === 'unknown') {
        setSessionUnavailable(true);
        return;
      }
      setSessionUnavailable(false);
      setReverifyAfterSignOut(false);
      if (boot.kind === 'signed_out') {
        if (!authFenceRef.current.completeVerification(verification, 'signed_out')) return;
        setUser(null);
        setPlannedActivities([]);
        return;
      }
      const sessionData = boot.data;

      // I2-R8: a NEW session (after a sign-out) remounts the tree keyed by its generation; that tree loads itself.
      const generationBefore = authFenceRef.current.generation;
      if (!authFenceRef.current.completeVerification(verification, 'signed_in')) return;
      if (authFenceRef.current.generation !== generationBefore) return;
      setUser(sessionData.user);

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
        setPlannedActivities(plans);
      }
    } catch {
      // AURA-AUTH-SESSION-01-I2 (N7): a failed refresh after the session check
      // keeps the last known state; only a definitive { user: null } signs out.
    }
  }, [applyConfirmedLogs]);

  useEffect(() => {
    // I2-R8: a tree mounted after a confirmed sign-out is signed out; it sends no session check of its own.
    if (sessionStore.lifecycle === 'signed_out') return;
    loadUserDataAndLogs();
  }, [loadUserDataAndLogs]);

  // Pending Activity Reload Visibility V1 -- a still-queued offline log
  // (localStorage['offline_habit_queue'], written by handleLogActivity's
  // own catch branch below) has no server row yet, so the confirmed fetch
  // above can never know about it. This is a pure, read-only
  // reconstruction into presentation state -- it never mutates the queue,
  // never POSTs, and is entirely separate from the Offline Log Sync
  // Listener effect further down (which does attempt to resync and IS
  // allowed to mutate the queue). Runs once on mount; order-independent
  // relative to the confirmed fetch above by construction (see that
  // effect's own setLogEntries merge comment) -- whichever of the two
  // resolves first, the other's setLogEntries call preserves it rather
  // than overwriting it.
  useEffect(() => {
    const queued = readOfflineHabitQueue();
    if (queued.length === 0) return;
    setLogEntries((prev) => {
      const reconstructed = selectQueueItemsToReconstruct(queued, prev).map(toPendingLoggedEntry);
      if (reconstructed.length === 0) return prev;
      return [...reconstructed, ...prev];
    });
  }, []);

  // My Day Timing Location Change Refresh V1 -- extracted from its
  // original inline form (previously only reachable via the user-id-gated
  // mount effect below) so it can ALSO be called directly from a confirmed
  // Timing Location save (handleLocationChanged below). Endpoints, response
  // handling, and state updates are unchanged; only the shape moved.
  const loadAssistantSignals = useCallback(async () => {
    const dailyBriefingRequestId = ++dailyBriefingRequestIdRef.current;
    lastBriefingFetchStartedAtRef.current = Date.now();
    try {
      const [briefingRes, insightRes, reflectionRes, goalReportingRes] = await Promise.all([
        authFetch('/api/daily-assistant/briefing'),
        authFetch('/api/daily-assistant/insights'),
        authFetch('/api/daily-assistant/reflection'),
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
      if (reflectionRes.ok) {
        const reflection = await reflectionRes.json();
        setTodayReflection(reflection ? {
          outputLevel: reflection.outputLevel,
          followedGuidance: Boolean(reflection.followedGuidance),
        } : null);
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
  const loadMyDay = useCallback(async () => {
    try {
      const res = await authFetch('/api/my-day');
      if (res.ok) {
        const data = await res.json();
        setMyDay({ agenda: data.agenda, story: data.story, reflection: data.reflection ?? null, tomorrowPreview: data.tomorrowPreview ?? null });
        lastLoadedMyDayDateKeyRef.current = data.agenda.localDate;
      }
    } catch {
      // Best-effort -- Home already degrades gracefully with myDay null.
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
    if (activeTab === 'home') loadMyDay();
  }, [activeTab, user?.id, loadAuraUpdates, loadMyDay]);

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
    setActiveTab('plan');
    // E2E Journey Coverage V1.1 stabilization -- this previously called
    // loadAuraUpdates() unchained, racing the seen POST instead of waiting
    // for it (handleOpenReminder below already gets this right). Matching
    // that convention: never blocks the navigation on the POST, but the
    // refetch now always happens after it settles.
    authFetch(`/api/aura-moments/${momentToken}/seen`, { method: 'POST' }).catch(() => {}).finally(() => loadAuraUpdates());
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
    setMomentsFocusToken(momentToken);
    setMomentsFocusKey(Date.now());
    setActiveTab('plan');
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
  }, [loadAuraUpdates]);

  // My Day V1 (brief section 36) -- same routing convention
  // handleOpenReminder already uses: a Moment target opens the owner's own
  // public /moment/[token] link (the same one Aura Updates' "View" and
  // reminders already use), everything else opens Plan (My Day items have
  // no per-row deep link into Plan/Timeline yet -- a reasonable V1 scope
  // limit, not a new navigation system).
  const handleOpenAgendaItem = useCallback((item: DailyAgendaItem) => {
    sessionOp.track('MY_DAY_ITEM_OPENED', { metadata: { itemType: item.type, dayPhase: myDay?.story.phase ?? 'MORNING' } });
    if (item.target.type === 'MOMENT') {
      sessionOp.openWindow(`${window.location.origin}/moment/${item.target.id}`, '_blank', 'noopener,noreferrer');
    } else {
      setActiveTab('plan');
    }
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
    setMomentsFocusKey(Date.now());
    setActiveTab('plan');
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
  useEffect(() => {
    const syncOfflineLogs = async () => {
      const rawQueue = localStorage.getItem('offline_habit_queue');
      if (!rawQueue) return;

      let queue: any[];
      try {
        queue = JSON.parse(rawQueue);
      } catch {
        return;
      }
      if (!Array.isArray(queue) || queue.length === 0) return;

      let anyConfirmed = false;
      // I2-R5 (39248 F5): ids this replay settled (confirmed or permanently rejected). Everything else stays queued.
      const settled = new Set<string>();
      const idOf = (item: any) => String(item?.clientRequestId ?? item?.tempId ?? '');
      let stoppedAtSessionBoundary = false;

      for (const queuedItem of queue) {
        const { tempId, ...payload } = queuedItem;
        try {
          // I2-R5: authFetch waits while a sign-out is pending / unverified and never sends after the
          // session ended -- the item (and every later one) then stays queued, untouched.
          const res = await authFetch('/api/habit-logs', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (res.status === 401) {
            // Not signed in: never a permanent failure of the item itself -- keep it and stop.
            stoppedAtSessionBoundary = true;
            break;
          }
          const outcome = classifyHabitLogSyncOutcome(res.status);
          if (outcome === 'confirmed') {
            anyConfirmed = true;
            settled.add(idOf(queuedItem));
          } else if (outcome === 'permanent-failure') {
            // 'permanent-failure' (a 4xx) -- removed so it stops being retried, but it was never
            // counted in anyConfirmed, so it's never treated as a success.
            settled.add(idOf(queuedItem));
          }
          // 'retry' (transient-looking server failure) -- kept for a later retry.
        } catch (err) {
          if (isSessionFencedError(err)) {
            stoppedAtSessionBoundary = true;
            break;
          }
          // Genuine network failure mid-replay -- still ambiguous, keep it.
        }
      }

      // Rewrite from the CURRENT queue (items may have been added meanwhile), removing only what was settled.
      let current: any[] = [];
      try {
        const latest = JSON.parse(localStorage.getItem('offline_habit_queue') ?? '[]');
        current = Array.isArray(latest) ? latest : [];
      } catch {
        current = queue;
      }
      const remaining = current.filter((item) => !settled.has(idOf(item)));
      // I2-R8: the queue is rewritten only while this tree's session is current (never by a stale outcome).
      const rewritten = sessionOp.run(() => {
        if (remaining.length > 0) {
          localStorage.setItem('offline_habit_queue', JSON.stringify(remaining));
        } else {
          localStorage.removeItem('offline_habit_queue');
        }
      });
      if (stoppedAtSessionBoundary || !rewritten) return;

      // Refresh whenever anything was attempted, not only on a confirmed
      // success -- a permanently-discarded 4xx entry still needs the stale
      // "pending" optimistic row cleared out of logEntries, which this
      // full refetch-and-replace already does as a side effect.
      loadUserDataAndLogs();
      if (anyConfirmed) loadMyDay();
    };

    // Mount-time reconciliation (brief section 11) -- a queued entry must
    // not depend indefinitely on a future offline -> online transition
    // that may never come (e.g. every attempt failed with 5xx while the
    // browser was online the whole time). This is a one-shot check on
    // mount, never a poll/interval.
    syncOfflineLogs();

    window.addEventListener('online', syncOfflineLogs);
    return () => window.removeEventListener('online', syncOfflineLogs);
  }, [loadUserDataAndLogs, loadMyDay]);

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
  useEffect(() => {
    if (!user || windows.length === 0) return;
    syncWindowNotifications(windows, minuteRef.current, notificationPrefs).catch((err) => {
      console.warn('Could not sync window notifications:', err);
    });
  }, [user?.id, windows, notificationPrefs]);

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

  // Safe Next Shift fallback computation
  const safeNextShift = useMemo(() => {
    if (!energyInsight?.nextShift) {
      return {
        windowName: 'Next Shift',
        startsIn: 'In 1h 20m',
        startTime: '04:30 AM',
        score: 7.8,
        themeText: 'Balanced and stable energy. Good for consistent, incremental execution.',
      };
    }

    const { windowName, startsIn, startTime, score, themeText } = energyInsight.nextShift;

    const validStartsIn = startsIn && !startsIn.includes('NaN') ? startsIn : 'In 45m';
    const validStartTime = startTime && !startTime.includes('NaN') ? startTime : '11:40 AM';

    return {
      windowName: windowName ? String(windowName).replace('_', ' ') : 'Next Shift',
      startsIn: validStartsIn,
      startTime: validStartTime,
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
      activityId?: string
    ): Promise<'confirmed' | 'pending'> => {
      const targetDate = customTimestamp ? new Date(customTimestamp) : new Date();
      const calculatedMinute = targetDate.getHours() * 60 + targetDate.getMinutes();
      const tempId = `temp-${Date.now()}`;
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

      const optimisticEntry: LoggedEntryItem = {
        id: tempId,
        activityTitle,
        activeWindow: activeWindowForLog,
        loggedAt: targetDate,
        logMinuteOfDay: calculatedMinute,
        durationMinutes,
        notes: notes ? String(notes).trim() : null,
        logSource: finalLogSource,
        activitySignificance: inferredSignificance,
      };

      // 1. Optimistic UI Update
      setLogEntries((prev) => [optimisticEntry, ...prev]);

      const payload = {
        activityTitle,
        // Prospective Canonical Activity Identity V1 -- only the value
        // explicitly propagated by the caller (e.g. a Good Right Now
        // ActionCard's own activityId), never derived/guessed here.
        // Omitted (undefined) for every non-catalog-backed caller, which
        // JSON.stringify drops from the request body entirely -- the
        // server then persists activityId = null, exactly as intended.
        activityId,
        activeWindow: optimisticEntry.activeWindow,
        logMinuteOfDay: calculatedMinute,
        logTimestamp: targetDate.toISOString(),
        notes: optimisticEntry.notes || undefined,
        durationMinutes,
        logSource: finalLogSource,
        activitySignificance: inferredSignificance,
        clientRequestId,
      };

      // Good Right Now / Log Activity Failure State Correctness V1 -- the
      // fetch call itself is the ONLY thing wrapped in try/catch. A thrown
      // exception here means no HTTP response was ever received (DNS
      // failure, connection reset, genuinely offline) -- the server's
      // outcome is truly ambiguous, which is the one legitimate case for
      // the offline queue. A non-2xx response, by contrast, IS a
      // definitive answer from the server and is handled below, outside
      // this catch, never queued as if it were a connectivity problem.
      let res: Response;
      try {
        res = await authFetch('/api/habit-logs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      } catch (err) {
        // I2-R5: the session ended around this write -- not an offline condition, never queued.
        // I2-R8 (39276): never sent -> definitely not logged; sent but unconfirmed -> it MAY have been logged.
        if (isNotDispatchedError(err)) {
          setLogEntries((prev) => prev.filter((item) => item.id !== tempId));
          throw new Error('Signed out before this was sent: this activity was not logged.');
        }
        if (isSessionFencedError(err)) {
          throw new Error(UNCONFIRMED_LOG_MESSAGE);
        }
        // Pending Activity Reload Visibility V1 -- clientRequestId is
        // stamped here (it already exists as a local variable, generated
        // above) so this live, in-session pending entry carries the same
        // identity a reload-reconstructed one does. loadUserDataAndLogs's
        // own merge needs this to tell a genuinely-still-queued pending
        // row apart from a stale one whose replay was permanently
        // rejected (4xx) and already removed from the queue -- without
        // it, a permanently-failed entry could never be told apart from
        // a real one and would linger here forever instead of being
        // correctly cleared, regressing PR #86's own invariant.
        // I2-R8: the offline fallback writes the queue only while this tree's session is current.
        const queued = sessionOp.run(() => {
          const rawQueue = localStorage.getItem('offline_habit_queue');
          const queue = rawQueue ? JSON.parse(rawQueue) : [];
          queue.push({ ...payload, tempId });
          localStorage.setItem('offline_habit_queue', JSON.stringify(queue));
        });
        if (!queued) throw new Error(UNCONFIRMED_LOG_MESSAGE);
        setLogEntries((prev) => prev.map((item) => (item.id === tempId ? { ...item, syncStatus: 'pending', clientRequestId } : item)));
        return 'pending';
      }

      if (!res.ok) {
        // Good Right Now / Log Activity Failure State Correctness V1 -- ANY
        // HTTP response, 4xx or 5xx alike, is a definitive server answer,
        // never an "offline" condition. Roll the optimistic entry back out
        // entirely (no lingering false-success state) and reject so the
        // caller's own catch path -- already written in every one of
        // GoodRightNowCard/Timeline/PastActivityModal, previously
        // unreachable because this function never used to reject --
        // actually runs. A 4xx would fail identically on every retry (bad
        // request/auth/unknown activity); a 5xx deserves a visible,
        // explicitly-retryable failure, not a silent invisible queue entry.
        setLogEntries((prev) => prev.filter((item) => item.id !== tempId));
        throw new Error(`Unable to log this activity (server responded ${res.status}).`);
      }

      // I2-R9: the write is CONFIRMED (2xx); if the session ends before its body is read, say so precisely.
      let serverLog: any;
      try {
        serverLog = await res.json();
      } catch (err) {
        if (isSessionFencedError(err)) throw new Error(CONFIRMED_LOG_SESSION_ENDED_MESSAGE);
        throw err;
      }
      setLogEntries((prev) =>
        prev.map((item) =>
          item.id === tempId
            ? {
                ...item,
                id: serverLog.id,
                loggedAt: new Date(serverLog.logTimestamp || serverLog.createdAt),
                // Insights Correctness + Historical Integrity V1 -- the
                // optimistic entry's own activeWindowForLog is at best a
                // same-day guess (today's live activeType for a
                // backdated log); the server now always computes the
                // real, historically-correct window for the actual
                // logTimestamp (apps/web/lib/historicalActivityWindow.ts).
                // Sync it here so a backdated entry's displayed window
                // (and everything InsightsView derives from it) reflects
                // the authoritative value, not the optimistic guess.
                activeWindow: serverLog.activeWindow ?? item.activeWindow,
                // Insights Timezone Consistency V1 -- same reasoning as
                // activeWindow above: the optimistic calculatedMinute is
                // browser-local, the server now always derives the real
                // Timing-Location minute-of-day for the actual
                // logTimestamp (apps/web/app/api/habit-logs/route.ts).
                logMinuteOfDay: serverLog.logMinuteOfDay ?? item.logMinuteOfDay,
                syncStatus: undefined,
              }
            : item
        )
      );
      // Your Day Ghost Activities + Logged Activity Requires Refresh V1 --
      // a confirmed server-side log can change today's agenda (a linked
      // Plan flips to COMPLETED, or a bare log becomes a new
      // COMPLETED_ACTIVITY row), but myDay state is a separate snapshot
      // from logEntries and was never re-fetched here. Reuses the exact
      // same onCreated -> onMyDayChanged -> loadMyDay() pattern Plan
      // creation (MyDayStoryCard) and Day Builder Add (DayBuilderCard)
      // already use, and only fires after a CONFIRMED success -- never on
      // the pending/failure paths above, so a failed or merely-queued log
      // never makes Your Day look like it succeeded.
      loadMyDay();
      // New Aura Home V1 -- a confirmed log can also change what Plans/
      // intent exist for today, which GET /api/daily-assistant/guidance
      // depends on; refreshed alongside loadMyDay() above, same
      // confirmed-success-only discipline.
      loadGuidance();
      return 'confirmed';
    },
    [activeType, loadMyDay, loadGuidance]
  );

  // AURA-AUTH-SESSION-01-I2 (D8): signed out ONLY after the server confirmed
  // the revocation (200). Otherwise one automatic retry, then
  // "Couldn't sign out. Try again." and the user stays signed in.
  // I2-R1 (39246-05): authenticated refreshes are paused for the duration, and
  // any refresh begun before or during it is fenced off, so a late result can
  // never restore the signed-in state after the logout was confirmed.
  const handleLogout = useCallback(async () => {
    if (authFenceRef.current.signingOut) return;
    setSignOutError(null);
    setSigningOut(true);
    authFenceRef.current.startSignOut();
    let outcome: 'signed_out' | 'failed' = 'failed';
    try {
      outcome = await signOutDurably((input, init) => fetch(input, init));
    } finally {
      authFenceRef.current.endSignOut(outcome);
      setSigningOut(false);
    }
    if (outcome === 'signed_out') {
      setUser(null);
      setPlannedActivities([]);
    } else {
      // Still signed in (the revocation was not confirmed): show the error and
      // re-check, so state refreshed during the attempt is current again.
      setSignOutError(SIGN_OUT_FAILED_MESSAGE);
      // I2-R5: authenticated work stays paused until this re-check is definitive (bounded retry below).
      // I2-R6: each failed sign-out gets the full bounded re-check budget.
      setReverifyAfterSignOut(true);
      setSessionRetryTick(0);
      loadUserDataAndLogs();
    }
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
    setYouInitialPanel('location');
    setActiveTab('you');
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
  const handlePlanLogged = useCallback(async () => {
    // New Aura Home V1 -- loadGuidance() added alongside the existing two
    // refreshes; a logged Plan can change today's eligible-intent set.
    await Promise.all([loadUserDataAndLogs(), loadMyDay(), loadGuidance(), refreshGoalRhythmSuggestions()]);
  }, [loadUserDataAndLogs, loadMyDay, loadGuidance, refreshGoalRhythmSuggestions]);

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
        applyPlans: (json) => setPlannedActivities(json as any),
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
    const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === handoff.activityId);
    if (!activity) return;
    const withDates = Boolean(handoff.startDate && handoff.endDate);
    setPlanPrefill({ activity: activity.title, activityId: activity.id, key: Date.now(), horizon: withDates ? 'CUSTOM' : undefined, personId: handoff.personId, startDate: handoff.startDate, endDate: handoff.endDate });
    setActiveTab('plan');
  }, []);

  const handleOpenPlan = useCallback((activity?: string, activityId?: string) => {
    const cleanActivity = activity?.trim();
    if (cleanActivity) {
      setPlanPrefill({ activity: cleanActivity, activityId, key: Date.now() });
    }
    setActiveTab('plan');
  }, []);

  // HOME-INTENT-1 -- Home's new input only ever calls this with
  // already-validated (resolveHomeAskAuraSubmission), non-empty,
  // exactly-as-typed text; this function itself does no parsing/
  // classification of its own -- it only stamps a one-shot handoff key
  // and navigates, mirroring handleOpenPlan's own navigation-only role.
  const handleHomeAskAuraSubmit = useCallback((text: string) => {
    askAuraHandoffKeyRef.current += 1;
    setPendingAskAuraHandoff(createAskAuraHandoff(text, () => askAuraHandoffKeyRef.current));
    setActiveTab('ask');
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
    const resolvedActivityId = activityTitle ? findActivityIntent(activityTitle)?.id : undefined;
    sessionOp.track('TOMORROW_PLAN_STARTED', resolvedActivityId ? { metadata: { activityId: resolvedActivityId } } : undefined);
    setPlanPrefill({ activity: activityTitle?.trim() ?? '', key: Date.now(), horizon: 'TOMORROW' });
    setActiveTab('plan');
  }, []);

  // AURA-PANCHANG-EXPLORE-01 PX-1 -- Panchang Selected Day -> Find a Time.
  // Same prefill path as MP-3 (CUSTOM horizon, start = end = the selected
  // date), with the Good-for activity when one was tapped. Location is the
  // profile location in both screens, so nothing else needs carrying over.
  const handleFindTimeFromPanchang = useCallback((handoff: PanchangFindTimeHandoff) => {
    const activity = handoff.activityId ? FULL_ACTIVITY_CATALOG.find((a) => a.id === handoff.activityId) : undefined;
    setPlanPrefill({ activity: activity?.title ?? '', activityId: activity?.id, key: Date.now(), horizon: 'CUSTOM', startDate: handoff.date, endDate: handoff.date });
    setActiveTab('plan');
  }, []);

  const handleViewFullPanchang = useCallback((dateStr: string) => {
    setPanchangDateJump({ date: dateStr, key: Date.now() });
    setActiveTab('panchang');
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
    setPanchangDateJump(null);
    setActiveTab('panchang');
  }, []);

  // Explore's Quick Explore shortcuts -- identical pattern to
  // handleViewFullPanchang above, just for Muhurtham Finder's activity
  // instead of Panchang's date.
  const handleOpenMuhurthamWithActivity = useCallback((activityId: string) => {
    setMuhurthamActivityJump({ activityId, key: Date.now() });
    setActiveTab('muhurtham');
  }, []);

  const handleSubmitReflection = useCallback(async (
    outputLevel: 'LOW' | 'MODERATE' | 'PEAK_FLOW',
    followedGuidance: boolean
  ) => {
    const res = await authFetch('/api/daily-assistant/reflection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outputLevel, followedGuidance }),
    });
    if (!res.ok) throw new Error('Unable to save reflection.');

    const insightRes = await authFetch('/api/daily-assistant/insights');
    if (insightRes.ok) setAssistantInsight(await insightRes.json());
    setTodayReflection({ outputLevel, followedGuidance });
  }, []);

  if (user === undefined) {
    return (
      <main style={{ minHeight: '100vh', background: 'var(--as-bg, #020617)', color: 'var(--as-text-muted)', display: 'flex', flexDirection: 'column', gap: 12, alignItems: 'center', justifyContent: 'center', padding: 16, textAlign: 'center' }}>
        {sessionUnavailable ? (
          <>
            <span>Aura can&apos;t confirm your sign-in right now. Retrying…</span>
            <button type="button" onClick={() => { setSessionRetryTick(0); loadUserDataAndLogs(); }} style={{ background: 'transparent', color: 'inherit', border: '1px solid currentColor', borderRadius: 8, padding: '6px 14px' }}>
              Try again
            </button>
          </>
        ) : (
          'Loading...'
        )}
      </main>
    );
  }

  if (user === null) {
    return <LoginScreen onLoggedInCheck={loadUserDataAndLogs} />;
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
        background: 'var(--as-bg, #020617)',
        color: 'var(--as-text, #f8fafc)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: 'calc(env(safe-area-inset-top, 16px) + 12px) 16px 90px',
        boxSizing: 'border-box',
      }}
    >
      {/* Real-Time Solar Phase Shift Toast Banner */}
      <WindowShiftToast activeWindowName={activeType} />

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
      <div style={{ width: '100%', maxWidth: 760 }}>
        {activeTab === 'home' && (
          <HomeDashboard
            onPlanWithPerson={handlePlanWithPerson}
            onOpenMyPeople={() => { setPeopleReturnTo('home'); setActiveTab('people'); }}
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
            todayReflection={todayReflection}
            onLogActivity={handleLogActivity}
            onSubmitReflection={handleSubmitReflection}
            onNextShiftClick={() => setHomeTimelineFocusKey(Date.now())}
            focusTimelineKey={homeTimelineFocusKey}
            onPlanClick={handleOpenPlan}
            onAskAuraSubmit={handleHomeAskAuraSubmit}
            onPlanDay={() => { sessionOp.navigate('/plan-day'); }}
            onInsightsClick={() => setActiveTab('insights')}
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
            myDayStory={myDay?.story}
            myDayReflection={myDay?.reflection}
            myDayTomorrowPreview={myDay?.tomorrowPreview}
            myDayPendingActivities={myDayPendingActivities}
            logEntries={logEntries}
            timezone={userTz}
            currentMinuteOfDay={currentMinuteOfDay}
            onMyDayChanged={handleMyDayOrGuidanceChanged}
            onPlanCompleted={handleHomePlanCompleted}
            guidance={guidance}
            goalRhythmSuggestions={goalRhythmSuggestions}
            pausedGoalRhythms={pausedGoalRhythms}
            onGoalRhythmChanged={handleMyDayOrGuidanceChanged}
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
            onViewHomeDay={() => { setHomeTimelineFocusKey(Date.now()); setActiveTab('home'); }}
            onOpenPlan={handleOpenPlan}
            onOpenPanchang={handleOpenPanchang}
            onOpenMuhurthamWithActivity={handleOpenMuhurthamWithActivity}
            pendingHandoffRequest={pendingAskAuraHandoff}
            onHandoffConsumed={handleAskAuraHandoffConsumed}
          />
        )}

        {activeTab === 'plan' && (
          <PlanWithAuraView
            onTimingSearch={handleTimingSearch}
            onViewDay={() => { setHomeTimelineFocusKey(Date.now()); setActiveTab('home'); }}
            onPlanLogged={handlePlanLogged}
            timezone={user.timezone}
            initialActivity={planPrefill?.activity}
            initialActivityId={planPrefill?.activityId}
            initialActivityKey={planPrefill?.key}
            initialHorizon={planPrefill?.horizon}
            initialPersonId={planPrefill?.personId}
            initialCustomStartDate={planPrefill?.startDate}
            initialCustomEndDate={planPrefill?.endDate}
            onOpenPeople={() => { setPeopleReturnTo('plan'); setActiveTab('people'); }}
            focusMomentsKey={momentsFocusKey}
            focusMomentToken={momentsFocusToken}
            onMomentSeen={loadAuraUpdates}
            focusPlansKey={planFocusKey}
            focusPlanId={planFocusId}
            focusPlansFilter={planFocusFilter}
          />
        )}

        {activeTab === 'insights' && (
          <InsightsView
            userId={user?.id}
            onOpenBirthProfile={() => setActiveTab('chart')}
            timezone={user.timezone}
            logEntries={logEntries}
            assistantInsight={assistantInsight}
            goalReporting={goalReporting}
            goalReportingStatus={goalReportingStatus}
            onOpenPlanReview={(target) => {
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
              saveNotificationPrefs(next);
            }}
            onLocationChanged={handleLocationChanged}
            onOpenHome={() => setActiveTab('home')}
            onOpenChart={() => setActiveTab('chart')}
            onOpenActivityLog={() => setActiveTab('activity')}
            onOpenPeople={() => { setPeopleReturnTo('you'); setActiveTab('people'); }}
            onOpenSharedMoments={handleOpenMomentsFromYou}
            onSignOut={handleLogout}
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

        {activeTab === 'numerology' && numerologyAvailable && <NumerologyView timezone={user.timezone} onBack={() => setActiveTab('explore')} />}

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
            onOpenPeople={() => { setPeopleReturnTo('you'); setActiveTab('people'); }}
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

      {/* Navigation Dock */}
      <nav
        style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          height: 60,
          background: 'rgba(15, 23, 42, 0.95)',
          backdropFilter: 'blur(16px)',
          borderTop: '1px solid rgba(255, 255, 255, 0.12)',
          display: 'grid',
          gridTemplateColumns: 'repeat(6, 1fr)',
          padding: '4px 8px calc(env(safe-area-inset-bottom, 0px) + 4px)',
          zIndex: 9999,
        }}
      >
        <NavButton label="Home" icon="🏠" active={activeTab === 'home' || (activeTab === 'people' && peopleReturnTo === 'home')} onClick={() => setActiveTab('home')} />
        <NavButton label="Plan" icon="✨" active={activeTab === 'plan' || (activeTab === 'people' && peopleReturnTo === 'plan')} onClick={() => setActiveTab('plan')} />
        <NavButton label="Explore" icon="🧭" active={activeTab === 'explore' || activeTab === 'panchang' || activeTab === 'muhurtham' || activeTab === 'planner' || activeTab === 'palmistry' || activeTab === 'numerology'} onClick={() => setActiveTab('explore')} />
        <NavButton label="Ask Aura" icon="🤖" active={activeTab === 'ask'} onClick={() => setActiveTab('ask')} />
        <NavButton label="Insights" icon="📊" active={activeTab === 'insights'} onClick={() => setActiveTab('insights')} />
        <NavButton label="You" icon="👤" active={activeTab === 'you' || activeTab === 'chart' || activeTab === 'activity' || (activeTab === 'people' && peopleReturnTo === 'you')} onClick={() => setActiveTab('you')} />
      </nav>
    </main>
  );
}

const NavButton = React.memo(function NavButton({ label, icon, active, onClick }: any) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        background: 'none',
        border: 'none',
        color: active ? 'var(--as-abhijit, #4ade80)' : 'var(--as-text-muted, #94a3b8)',
        fontSize: 10,
        fontFamily: 'var(--as-font-mono, monospace)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        cursor: 'pointer',
      }}
    >
      <span style={{ fontSize: 16 }}>{icon}</span>
      <span style={{ fontWeight: active ? 600 : 400 }}>{label}</span>
    </button>
  );
});
