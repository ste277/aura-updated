'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FULL_ACTIVITY_CATALOG } from '../../../../packages/recommendation/src/personalizedTasks';
import { getActivityDefinition } from '../../../../packages/recommendation/src/activityDefinitions';
import { formatMuhurtaReason } from '../../../../packages/muhurta/src/muhurtaReasonFormat';
import type { TimingCandidate, TimingTimePreference } from '../../../../packages/recommendation/src/timingSearch';
import type { PlanningHorizon } from '../../../../packages/recommendation/src/dailyAssistant';
import { RESULT_LABEL_TEXT, saveUpcomingPlanFromCandidate } from '../../components/PlanWithAuraView';
import { CITY_OPTIONS } from '../../lib/cities';
import { trackEvent } from '../../lib/trackEvent';
import { fetchVerifiedSession, subscribeAccount, getAccountEpoch, getVerifiedAccount, startForegroundReverification } from '../../lib/accountSession';
import { captureAccountBinding, installAccountBoundFetch, StaleAccountCompletionError, type AccountBinding } from '../../lib/accountBoundFetch';
import { requestSignInCode, verifySignInCode } from '../../lib/signInCode';
import { SignInCodeActions } from '../../components/SignInCodeActions';
import { colors, spacing, radius, typography } from '../../components/theme';
import { PrimaryButton, SecondaryButton, TextButton, ActivityChip, DurationChip, StatusBadge, EmptyState, TextInput, SelectInput, FieldLabel, type StatusTone } from '../../components/ui';
import { useAndroidBackToHome } from '../../lib/useAndroidBackToHome';
import {
  POPULAR_ACTIVITY_IDS,
  ACTIVITY_DISCOVERY_CATEGORIES,
  GUEST_ACTIVITY_SEARCH_PLACEHOLDER,
  getGuestPlannableActivities,
  resolveDiscoveryActivities,
  searchGuestActivities,
} from '../../lib/guestActivityDiscovery';

/**
 * Recipient Conversion V1 -- the guest conversion loop's UI: activity ->
 * when/duration -> location -> result -> save (inline signup if needed).
 * Public, unauthenticated by default. See lib/guestTimingSearchRequest.ts /
 * app/api/guest/timing-search/route.ts for the engine call this drives
 * (GENERAL scope only, the exact same runTimingSearch() the authenticated
 * Plan flow uses) and lib/guestState.ts for how a chosen result survives
 * the magic-link auth round trip.
 */

type FindAuthState = 'unknown' | 'signed_in' | 'signed_out';

type Phase =
  | 'CHECKING_SESSION'
  | 'ACTIVITY'
  | 'DETAILS'
  | 'LOCATION'
  | 'SEARCHING'
  | 'RESULT'
  | 'NO_RESULT'
  | 'SEARCH_ERROR'
  | 'SIGNUP'
  | 'SAVING'
  | 'SAVED'
  | 'SAVE_ERROR'
  | 'EXPIRED';

/** Recipient Conversion V1 Hardening (brief section 8) -- an already-
 * signed-in visitor still picks WHAT they're planning (the same lightweight
 * picker a guest sees), but skips guest search/signup entirely: choosing an
 * activity routes straight into the authenticated Plan flow with that
 * activity prefilled (reusing PlanWithAuraView's existing initialActivity
 * mechanism), preserving their acquisition intent instead of dropping them
 * on a blank Plan tab.
 */
function routeExistingUserToPlan(activityTitle?: string) {
  const params = new URLSearchParams({ tab: 'plan' });
  if (activityTitle) params.set('activity', activityTitle);
  window.location.href = `/?${params.toString()}`;
}

const HORIZON_OPTIONS: Array<{ value: PlanningHorizon; label: string }> = [
  { value: 'TODAY', label: 'Today' },
  { value: 'TOMORROW', label: 'Tomorrow' },
  { value: 'WEEKEND', label: 'Weekend' },
  { value: 'SEVEN_DAYS', label: 'Next 7 days' },
];

const TIME_PREFERENCE_OPTIONS: Array<{ value: TimingTimePreference; label: string }> = [
  { value: 'ANY', label: 'Anytime' },
  { value: 'MORNING', label: 'Morning' },
  { value: 'AFTERNOON', label: 'Afternoon' },
  { value: 'EVENING', label: 'Evening' },
  { value: 'NIGHT', label: 'Night' },
];

const LABEL_TONE: Record<string, StatusTone> = {
  EXCELLENT: 'positive',
  VERY_GOOD: 'positive',
  GOOD: 'info',
  USABLE: 'neutral',
  CAUTION: 'caution',
};

function formatCandidateWhen(startIso: string, endIso: string, timezone: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: timezone, weekday: 'long' });
  const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeFmt = (d: Date) => d.toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const startKey = keyFmt.format(start);
  let dayLabel = dayFmt.format(start);
  if (startKey === keyFmt.format(now)) dayLabel = 'Today';
  else if (startKey === keyFmt.format(tomorrow)) dayLabel = 'Tomorrow';
  return `${dayLabel} · ${timeFmt(start)}–${timeFmt(end)}`;
}

// AURA-ANDROID-REL-04 (R2) -- same account-bound fetch as Home.
if (typeof window !== 'undefined') installAccountBoundFetch();

export function GuestFindClient({ initialSource, initialRestoreToken }: { initialSource: 'AURA_MOMENT' | 'DIRECT'; initialRestoreToken: string | null }) {
  useAndroidBackToHome();
  const [phase, setPhase] = useState<Phase>('CHECKING_SESSION');
  // AURA-AUTH-SESSION-01-I2-R1 (39246-05/N7): 'unknown' after a session-store
  // 503 or no network -- never read as signed out. Every decision that depends
  // on it (guest search / signup vs. the signed-in Plan flow) re-checks first.
  const [authState, setAuthState] = useState<FindAuthState>('unknown');
  const [authNotice, setAuthNotice] = useState(false);
  const setIsAuthenticated = (authed: boolean) => setAuthState(authed ? 'signed_in' : 'signed_out');

  /** The known state, or a fresh check while it is unknown (null = still unknown). */
  async function resolveAuthState(): Promise<'signed_in' | 'signed_out' | null> {
    if (authState !== 'unknown') return authState;
    // 39309: through the designated check, so the one session store holds the verified identity the save binds to.
    const check = await fetchVerifiedSession();
    if (check.status === 'error' || check.status === 'stale') {
      setAuthNotice(true);
      return null;
    }
    const next = check.status === 'current' ? 'signed_in' : 'signed_out';
    setAuthState(next);
    setAuthNotice(false);
    return next;
  }
  const [error, setError] = useState('');
  // AURA-ANDROID-REL-04 IR-01 (R2) -- the account-sensitive flow (candidate,
  // guest token, sign-in step, save) belongs to one account. `flowGenRef`
  // retires it when the account changes; `ownSignInRef` marks this page's own
  // sign-in, so the account change it causes doesn't reset the flow it is
  // completing.
  const flowGenRef = useRef(0);
  const ownSignInRef = useRef(false);
  // R3 -- account changes observed while this page's own sign-in runs. Its own
  // confirmed sign-in causes exactly one; any other is a competing change.
  const ownSignInChangesRef = useRef(0);
  // R3 -- aborts every in-flight request of the current flow when it is retired.
  const flowAbortRef = useRef<AbortController>(new AbortController());
  const retireFlow = () => {
    flowGenRef.current++;
    flowAbortRef.current.abort();
    flowAbortRef.current = new AbortController();
  };

  const [activityQuery, setActivityQuery] = useState('');
  const [activityId, setActivityId] = useState<string | null>(null);
  const [horizon, setHorizon] = useState<PlanningHorizon>('TODAY');
  const [timePreference, setTimePreference] = useState<TimingTimePreference>('ANY');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [cityName, setCityName] = useState(CITY_OPTIONS[0]?.cityName ?? '');

  const [candidates, setCandidates] = useState<TimingCandidate[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [showOthers, setShowOthers] = useState(false);
  /** Recipient Conversion V1 Hardening (brief section 9) -- true when a
   * restored search's exact original candidate is no longer available and
   * we silently substituted the freshest top result instead. Surfaced as a
   * notice on the result, never hidden. */
  const [restoredTimeChanged, setRestoredTimeChanged] = useState(false);

  /** Recipient Conversion V1 Hardening (brief section 10) -- the guest-
   * state token to send back to POST /api/plans as an idempotency key.
   * Either the restore token from the URL (magic-link-click path) or the
   * one freshly minted in handleSaveClick (same-tab code-entry path). */
  const [guestStateToken, setGuestStateToken] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [signupStep, setSignupStep] = useState<'EMAIL' | 'CODE'>('EMAIL');
  const [code, setCode] = useState('');
  const [signupBusy, setSignupBusy] = useState(false);
  const [devLoginUrl, setDevLoginUrl] = useState<string | null>(null);
  const [devLoginCode, setDevLoginCode] = useState<string | null>(null);
  // AURA-READY-03-F2 -- the address the pending code was sent to; verification
  // always uses it, and Change email clears it.
  const [sentTo, setSentTo] = useState<string | null>(null);

  const activity = activityId ? FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId) : undefined;
  const activityDefinition = activity ? getActivityDefinition(activity) : undefined;

  // AURA-DISC-01 -- Popular, categories and search all resolve against the
  // same guest-plannable (EVERYDAY) catalog pool; see guestActivityDiscovery.ts.
  const everydayActivities = useMemo(() => getGuestPlannableActivities(), []);
  const popularActivities = useMemo(() => resolveDiscoveryActivities(POPULAR_ACTIVITY_IDS), []);
  const discoveryCategories = useMemo(
    () => ACTIVITY_DISCOVERY_CATEGORIES.map((c) => ({ ...c, activities: resolveDiscoveryActivities(c.activityIds) })).filter((c) => c.activities.length > 0),
    []
  );
  const [openCategoryId, setOpenCategoryId] = useState<string | null>(null);
  const openCategory = discoveryCategories.find((c) => c.id === openCategoryId);
  const searchResults = useMemo(() => searchGuestActivities(activityQuery, everydayActivities), [activityQuery, everydayActivities]);

  // Section 16/33: an already-signed-in visitor never sees the guest
  // wizard -- straight to the authenticated Plan flow. Section 24/25:
  // restoring a guest search reuses the SAME session check to know whether
  // the magic-link click already authenticated this visitor.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // AURA-ANDROID-REL-04 IR-03 + AUTH I2-R1 (39309): the designated session check (lib/accountSession.ts, applied
        // to the one session store). 'error' / 'stale' = unknown -- never read as signed out.
        const check = await fetchVerifiedSession();
        if (cancelled) return;
        if (check.status === 'error' || check.status === 'stale') throw new Error('session check unavailable');
        const authed = check.status === 'current';
        setIsAuthenticated(authed);

        if (initialRestoreToken) {
          await restoreGuestState(initialRestoreToken, authed);
          return;
        }
        // Section 8: whether or not `authed`, there's nothing saved to
        // hand back yet without a restore token -- show the activity
        // picker either way. An authenticated visitor still skips guest
        // search/signup entirely: see handleSelectActivity below, which
        // routes them straight into Plan instead of continuing this wizard.
        setPhase('ACTIVITY');
      } catch {
        if (!cancelled) setPhase('ACTIVITY');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // AURA-ANDROID-REL-04 IR-01 / IR-03 (R2) -- an account change made
  // elsewhere (sign-out, another sign-in, switch, expiry, another tab)
  // re-verifies the session and RESETS the account-sensitive flow: no pending
  // candidate, guest token, code step or save result carries over to the next
  // account. This page's own sign-in is excluded (ownSignInRef).
  useEffect(() => {
    let active = true;
    let seenEpoch = getAccountEpoch();
    // 39309: the session store's FIRST definitive answer is not an account change. 39314-R1: "first" means no answer
    // was EVER seen -- a sign-in transition passes through `unverified` (account undefined), and the account it then
    // confirms is a real change (this page's own sign-in, counted below), not a first answer.
    let answered = getVerifiedAccount() !== undefined;
    const unsubscribe = subscribeAccount(() => {
      const epoch = getAccountEpoch();
      const account = getVerifiedAccount();
      const firstVerification = !answered;
      if (account !== undefined) answered = true;
      if (epoch === seenEpoch) return;
      seenEpoch = epoch;
      if (firstVerification) return;
      if (ownSignInRef.current) { ownSignInChangesRef.current++; return; }
      retireFlow();
      setPhase((p) => (p === 'SAVING' || p === 'SAVED' || p === 'SAVE_ERROR' || p === 'SIGNUP' ? 'ACTIVITY' : p));
      setGuestStateToken(null);
      setSignupStep('EMAIL');
      setSentTo(null);
      setCode('');
      setError('');
      fetchVerifiedSession().then((check) => {
        if (!active || check.status === 'stale') return;
        setIsAuthenticated(check.status === 'current');
      });
    });
    const stopForeground = startForegroundReverification();
    return () => {
      active = false;
      unsubscribe();
      stopForeground();
    };
  }, []);

  async function restoreGuestState(token: string, authed: boolean) {
    const flowGen = flowGenRef.current;
    const signal = flowAbortRef.current.signal;
    const live = () => flowGen === flowGenRef.current;
    try {
      const res = await fetch(`/api/guest/state?token=${encodeURIComponent(token)}`, { signal });
      if (!live()) return;
      if (!res.ok) {
        setPhase('EXPIRED');
        return;
      }
      const restored = await res.json();
      if (!live()) return;
      setActivityId(restored.activityId);
      setHorizon(restored.horizon);
      setTimePreference(restored.timePreference);
      setDurationMinutes(restored.durationMinutes);
      setCityName(restored.cityName);
      // Recipient Conversion V1 Hardening (brief section 10) -- this IS the
      // idempotency key for the eventual save, whether the user got here
      // authenticated already (magic-link click) or not yet (shouldn't
      // happen for a restore, but stored regardless of `authed`).
      setGuestStateToken(token);

      // Re-run the same GENERAL search rather than trusting a stale
      // candidate list -- the guest-state token only carries the search
      // inputs plus which instant they chose, never the full computed
      // result (brief section 25's "expired" fallback below covers the
      // rare case that exact instant no longer appears).
      const searchRes = await runGuestSearch({
        activityId: restored.activityId,
        horizon: restored.horizon,
        timePreference: restored.timePreference,
        durationMinutes: restored.durationMinutes,
        cityName: restored.cityName,
      }, signal);
      if (!live()) return;
      if (!searchRes || searchRes.candidates.length === 0) {
        setPhase('EXPIRED');
        return;
      }
      const matchIndex = searchRes.candidates.findIndex((c) => c.start === restored.candidateStart);
      setCandidates(searchRes.candidates);
      setSelectedIndex(matchIndex >= 0 ? matchIndex : 0);
      // Section 9: never silently swap the suggested time without saying
      // so -- a distinct notice on the result, not a different EmptyState
      // (we DO still have a good result to show, just not the exact one
      // they picked before).
      setRestoredTimeChanged(matchIndex < 0);
      trackEvent('GUEST_RESULT_RESTORED', { metadata: { activityId: restored.activityId, source: restored.source } });
      setPhase('RESULT');
    } catch {
      if (live()) setPhase('EXPIRED');
    }
  }

  async function runGuestSearch(params: {
    activityId: string;
    horizon: PlanningHorizon;
    timePreference: TimingTimePreference;
    durationMinutes: number;
    cityName: string;
  }, signal?: AbortSignal): Promise<{ candidates: TimingCandidate[] } | null> {
    const res = await fetch('/api/guest/timing-search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal,
    });
    if (!res.ok) return null;
    return res.json();
  }

  const handleSelectActivity = async (id: string) => {
    const found = FULL_ACTIVITY_CATALOG.find((a) => a.id === id);
    // I2-R1: never take the guest path on an unknown session.
    const auth = await resolveAuthState();
    if (auth === null) return;
    // Section 8: an already-signed-in visitor never enters guest search --
    // straight into the authenticated Plan flow, activity prefilled, their
    // acquisition intent preserved instead of thrown away.
    if (auth === 'signed_in') {
      routeExistingUserToPlan(found?.title ?? id);
      return;
    }
    setActivityId(id);
    setActivityQuery('');
    const def = getActivityDefinition(id);
    setDurationMinutes(def?.experience.defaultDurationMinutes ?? def?.experience.suggestedDurations?.[0] ?? found?.defaultDurationMinutes ?? 60);
    setPhase('DETAILS');
  };

  const handleSearch = async () => {
    if (!activityId) return;
    setPhase('SEARCHING');
    setError('');
    trackEvent('GUEST_TIMING_SEARCH_STARTED', { metadata: { activityId, horizon, timePreference, source: initialSource } });
    const flowGen = flowGenRef.current;
    try {
      const result = await runGuestSearch({ activityId, horizon, timePreference, durationMinutes, cityName }, flowAbortRef.current.signal);
      if (flowGen !== flowGenRef.current) return;
      if (!result) {
        setPhase('SEARCH_ERROR');
        return;
      }
      setCandidates(result.candidates);
      setSelectedIndex(0);
      setShowOthers(false);
      if (result.candidates.length === 0) {
        setPhase('NO_RESULT');
        return;
      }
      trackEvent('GUEST_TIMING_RESULT_VIEWED', { metadata: { activityId, resultCount: result.candidates.length, source: initialSource } });
      setPhase('RESULT');
    } catch {
      if (flowGen === flowGenRef.current) setPhase('SEARCH_ERROR');
    }
  };

  const selectedCandidate = candidates[selectedIndex];

  const handleSaveClick = async () => {
    if (!selectedCandidate || !activityId) return;

    // I2-R1: never offer guest signup on an unknown session.
    const auth = await resolveAuthState();
    if (auth === null) return;
    if (auth === 'signed_in') {
      // AURA-ANDROID-REL-04 IR-01 (R2): bound to the account the user is acting under, at this tap.
      let binding: AccountBinding;
      try {
        binding = captureAccountBinding();
      } catch {
        setPhase('SAVE_ERROR');
        return;
      }
      await performSave(binding);
      return;
    }

    setPhase('SIGNUP');
  };

  const performSave = async (binding: AccountBinding) => {
    if (!selectedCandidate || !activityId) return;
    const flowGen = flowGenRef.current;
    setPhase('SAVING');
    try {
      // Recipient Conversion V1 Hardening (brief section 10) -- the same
      // token used to restore this candidate (or the one just minted for
      // signup below) doubles as the idempotency key: a refresh, a double
      // verification, or a re-visited magic link all resolve to the SAME
      // token, so POST /api/plans returns the already-created Plan instead
      // of creating a second one.
      // AURA-ANDROID-REL-04 IR-01 (R2) -- saved only for `binding` (the
      // account the user acted under / the code verified): refused once that
      // account is no longer current; the lease's abort reaches the actual
      // request; the server refuses it under any other session.
      await saveUpcomingPlanFromCandidate(selectedCandidate, durationMinutes, {
        guestConversionToken: guestStateToken ?? undefined,
        binding,
      });
      // A completion for a retired flow (the account changed meanwhile) must
      // not show its success here.
      if (flowGen !== flowGenRef.current) return;
      trackEvent('GUEST_RESULT_SAVED', { metadata: { activityId, source: initialSource } });
      trackEvent('ONBOARDING_HANDOFF_VIEWED', { metadata: { activityId, source: initialSource } });
      setPhase('SAVED');
    } catch (err) {
      if (flowGen !== flowGenRef.current || err instanceof StaleAccountCompletionError) return;
      setPhase('SAVE_ERROR');
    }
  };

  const handleSeeMyDay = () => {
    trackEvent('MY_DAY_OPENED_FROM_HANDOFF', { metadata: { source: initialSource } });
    // Section 4: enters the canonical My Day experience -- no guest-
    // specific version. The Plan just created already exists in the DB by
    // this point, so it appears in My Day's own agenda exactly like any
    // other Plan (no special-casing needed to make that true).
    window.location.href = '/?tab=home';
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignupBusy(true);
    setError('');
    trackEvent('GUEST_SIGNUP_STARTED', { metadata: { source: initialSource } });
    const flowGen = flowGenRef.current;
    const signal = flowAbortRef.current.signal;
    const live = () => flowGen === flowGenRef.current;
    try {
      // ONE token, minted once, reused for both the magic-link-click path
      // (embedded in the email) and the same-tab code-entry path below
      // (kept in state for performSave) -- previously two separate tokens
      // were minted for the same flow, which would have defeated the
      // idempotency key's whole purpose (brief section 10).
      const guestStateRes = await fetch('/api/guest/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          activityId,
          horizon,
          timePreference,
          durationMinutes,
          cityName,
          candidateStart: selectedCandidate?.start,
          candidateEnd: selectedCandidate?.end,
          source: initialSource,
        }),
        signal,
      });
      const guestStateData = await guestStateRes.json().catch(() => ({}));
      if (!live()) return;
      if (guestStateData?.token) setGuestStateToken(guestStateData.token);

      const target = email.trim();
      const result = await requestSignInCode({ email: target, guestStateToken: guestStateData?.token }, (i, n) => fetch(i, { ...n, signal }));
      if (!live()) return;
      if (result.kind !== 'SENT') {
        setError(result.message);
        return;
      }
      setSentTo(target);
      setCode('');
      setDevLoginUrl(result.devLoginUrl);
      setDevLoginCode(result.devLoginCode);
      setSignupStep('CODE');
    } catch {
      if (live()) setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      setSignupBusy(false);
    }
  };

  // AURA-READY-03-F2 -- back to email entry with no pending verification.
  const handleChangeEmail = () => {
    setSentTo(null);
    setCode('');
    setDevLoginUrl(null);
    setDevLoginCode(null);
    setError('');
    setSignupStep('EMAIL');
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sentTo) return;
    setSignupBusy(true);
    setError('');
    const flowGen = flowGenRef.current;
    ownSignInRef.current = true;
    ownSignInChangesRef.current = 0;
    try {
      // AURA-ANDROID-REL-04 IR-01 / IR-03 (R2) -- coordinated sign-in that
      // names the account THIS code signed in and confirms it with a fresh
      // session answer (lib/signInCode.ts). A competing sign-in elsewhere
      // makes it UNCONFIRMED instead of rebinding the pending save.
      const result = await verifySignInCode({ email: sentTo, code });
      if (flowGen !== flowGenRef.current) return;
      if (result.kind !== 'VERIFIED') {
        setError(result.message);
        return;
      }
      let binding: AccountBinding;
      try {
        binding = captureAccountBinding();
      } catch {
        setError("Signed in, but Aura couldn't confirm your account. Try again.");
        return;
      }
      // Exactly one account change (this sign-in's own) may have happened.
      if (binding.account !== result.userId || ownSignInChangesRef.current !== 1) {
        ownSignInRef.current = false;
        retireFlow();
        setError('Another sign-in happened on this device. Nothing was saved. Try again.');
        return;
      }
      trackEvent('GUEST_SIGNUP_COMPLETED', { metadata: { source: initialSource } });
      setIsAuthenticated(true);
      ownSignInRef.current = false;
      await performSave(binding);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    } finally {
      ownSignInRef.current = false;
      setSignupBusy(false);
    }
  };

  if (phase === 'CHECKING_SESSION') return null;

  return (
    <div style={{ minHeight: '100vh', background: 'var(--as-bg)', color: colors.textPrimary, fontFamily: 'var(--as-font-body)', display: 'flex', justifyContent: 'center', padding: `${spacing.xxxl}px ${spacing.lg}px` }}>
      <div style={{ width: '100%', maxWidth: 420 }}>
        {authNotice && (
          <p role="status" data-testid="find-session-unknown" style={{ ...typography.body, color: colors.textSecondary, textAlign: 'center', marginBottom: spacing.lg }}>
            We couldn't check whether you're signed in just now. Try again in a moment.
          </p>
        )}
        {phase === 'EXPIRED' && (
          <EmptyState
            title="Your previous search expired."
            description="Guest searches only stay available for a little while."
            action={<PrimaryButton onClick={() => setPhase('ACTIVITY')}>Find a new moment</PrimaryButton>}
          />
        )}

        {phase === 'ACTIVITY' && (
          <>
            <h1 style={{ ...typography.pageTitle, fontSize: 22, textAlign: 'center' }}>What are you planning?</h1>
            <div style={{ marginTop: spacing.xl }}>
              <FieldLabel>Popular</FieldLabel>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
                {popularActivities.map((a) => (
                  <ActivityChip key={a.id} label={a.title} icon={a.icon} onClick={() => handleSelectActivity(a.id)} />
                ))}
              </div>
            </div>
            <div style={{ marginTop: spacing.xl }}>
              <FieldLabel>Browse by category</FieldLabel>
              <div role="group" aria-label="Activity categories" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: spacing.sm, marginTop: spacing.sm }}>
                {discoveryCategories.map((c) => {
                  const expanded = openCategoryId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      aria-expanded={expanded}
                      aria-controls={expanded ? 'guest-activity-category-panel' : undefined}
                      onClick={() => setOpenCategoryId(expanded ? null : c.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        minHeight: 44,
                        minWidth: 0,
                        padding: '0 12px',
                        borderRadius: radius.md,
                        border: `1px solid ${expanded ? colors.accentBorder : colors.borderSubtle}`,
                        background: expanded ? colors.positiveSoft : 'rgba(15, 23, 42, 0.6)',
                        color: expanded ? colors.positive : colors.textSecondary,
                        fontSize: 13,
                        fontWeight: 750,
                        textAlign: 'left',
                        cursor: 'pointer',
                      }}
                    >
                      <span aria-hidden="true">{c.icon}</span>
                      <span style={{ flex: 1, minWidth: 0, lineHeight: 1.2 }}>{c.label}</span>
                      <span aria-hidden="true" style={{ fontSize: 11, opacity: 0.8 }}>{expanded ? '▴' : '▾'}</span>
                    </button>
                  );
                })}
              </div>
              {openCategory && (
                <div
                  id="guest-activity-category-panel"
                  role="region"
                  aria-label={`${openCategory.label} activities`}
                  style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}
                >
                  {openCategory.activities.map((a) => (
                    <ActivityChip key={a.id} label={a.title} icon={a.icon} onClick={() => handleSelectActivity(a.id)} />
                  ))}
                </div>
              )}
            </div>
            <div style={{ marginTop: spacing.xl }}>
              <FieldLabel htmlFor="guest-activity-search">Search activities</FieldLabel>
              <TextInput id="guest-activity-search" placeholder={GUEST_ACTIVITY_SEARCH_PLACEHOLDER} value={activityQuery} onChange={(e) => setActivityQuery(e.target.value)} />
              {searchResults.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
                  {searchResults.map((a) => (
                    <ActivityChip key={a.id} label={a.title} icon={a.icon} onClick={() => handleSelectActivity(a.id)} />
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {phase === 'DETAILS' && activity && (
          <>
            <BackRow onBack={() => setPhase('ACTIVITY')} />
            <h1 style={{ ...typography.pageTitle, fontSize: 22, textAlign: 'center', marginTop: spacing.md }}>
              {activity.icon} {activity.title}
            </h1>
            <div style={{ marginTop: spacing.xl }}>
              <FieldLabel>When</FieldLabel>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
                {HORIZON_OPTIONS.map((opt) => (
                  <ActivityChip key={opt.value} label={opt.label} selected={horizon === opt.value} onClick={() => setHorizon(opt.value)} />
                ))}
              </div>
            </div>
            <div style={{ marginTop: spacing.lg }}>
              <FieldLabel>Time of day (optional)</FieldLabel>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
                {TIME_PREFERENCE_OPTIONS.map((opt) => (
                  <ActivityChip key={opt.value} label={opt.label} selected={timePreference === opt.value} onClick={() => setTimePreference(opt.value)} />
                ))}
              </div>
            </div>
            {activityDefinition?.experience.durationMode === 'USER_SELECTED' && (
              <div style={{ marginTop: spacing.lg }}>
                <FieldLabel>How long?</FieldLabel>
                <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.sm }}>
                  {(activityDefinition.experience.suggestedDurations ?? [30, 60, 90]).map((minutes) => (
                    <DurationChip key={minutes} label={minutes >= 60 ? `${minutes / 60} hr` : `${minutes} min`} selected={durationMinutes === minutes} onClick={() => setDurationMinutes(minutes)} />
                  ))}
                </div>
              </div>
            )}
            <PrimaryButton onClick={() => setPhase('LOCATION')} style={{ width: '100%', marginTop: spacing.xxl }}>
              Continue
            </PrimaryButton>
          </>
        )}

        {phase === 'LOCATION' && (
          <>
            <BackRow onBack={() => setPhase('DETAILS')} />
            <h1 style={{ ...typography.pageTitle, fontSize: 22, textAlign: 'center', marginTop: spacing.md }}>Where are you?</h1>
            <p style={{ ...typography.body, textAlign: 'center', marginTop: spacing.sm }}>Aura's timing is based on your location.</p>
            <div style={{ marginTop: spacing.xl }}>
              <FieldLabel htmlFor="guest-city">City</FieldLabel>
              <SelectInput id="guest-city" value={cityName} onChange={(e) => setCityName(e.target.value)}>
                {CITY_OPTIONS.map((c) => (
                  <option key={c.cityName} value={c.cityName}>{c.cityName}</option>
                ))}
              </SelectInput>
            </div>
            <PrimaryButton onClick={handleSearch} style={{ width: '100%', marginTop: spacing.xxl }}>
              Find my moment
            </PrimaryButton>
          </>
        )}

        {phase === 'SEARCHING' && <div style={{ textAlign: 'center', ...typography.body, padding: `${spacing.xxxl}px 0` }}>Finding your best moment…</div>}

        {phase === 'SEARCH_ERROR' && (
          <EmptyState title="Search unavailable" description="Couldn't find your moment right now." action={<SecondaryButton onClick={handleSearch}>Try again</SecondaryButton>} />
        )}

        {phase === 'NO_RESULT' && (
          <EmptyState title="No strong times found" description="Aura couldn't find a strong match within this window." action={<SecondaryButton onClick={() => setPhase('DETAILS')}>Try another day</SecondaryButton>} />
        )}

        {(phase === 'RESULT' || phase === 'SAVING' || phase === 'SAVE_ERROR') && selectedCandidate && activity && (
          <>
            <div style={{ ...typography.sectionEyebrow, textAlign: 'center' }}>Your best moment</div>
            {restoredTimeChanged && (
              <div style={{ marginTop: spacing.md, padding: spacing.md, borderRadius: radius.md, background: colors.cautionSoft, border: `1px solid ${colors.caution}40`, color: colors.caution, fontSize: 12, textAlign: 'center', lineHeight: 1.4 }}>
                That suggested time has expired, but we found another good option.
              </div>
            )}
            <div style={{ background: colors.surfaceSubtle, border: `1px solid ${colors.borderSubtle}`, borderRadius: radius.lg, padding: spacing.xxl, marginTop: spacing.md, textAlign: 'center' }}>
              <div style={{ fontSize: 34 }}>{activity.icon}</div>
              <h2 style={{ ...typography.pageTitle, fontSize: 20, marginTop: spacing.sm }}>{activity.title}</h2>
              <div style={{ ...typography.bodyStrong, marginTop: spacing.sm }}>{formatCandidateWhen(selectedCandidate.start, selectedCandidate.end, CITY_OPTIONS.find((c) => c.cityName === cityName)?.timezone ?? 'UTC')}</div>
              <div style={{ marginTop: spacing.md }}>
                <StatusBadge label={RESULT_LABEL_TEXT[selectedCandidate.label]} tone={LABEL_TONE[selectedCandidate.label] ?? 'neutral'} />
              </div>
              <p style={{ ...typography.body, marginTop: spacing.lg }}>
                {selectedCandidate.reasons.length > 0 ? formatMuhurtaReason(selectedCandidate.reasons[0]) : 'A comfortable window with no major timing conflict.'}
              </p>

              {phase === 'SAVE_ERROR' && <div style={{ color: colors.danger, fontSize: 12, marginTop: spacing.md }}>Couldn't save this moment. Try again.</div>}

              <PrimaryButton onClick={handleSaveClick} disabled={phase === 'SAVING'} style={{ width: '100%', marginTop: spacing.xl }}>
                {phase === 'SAVING' ? 'Saving…' : 'Save this moment'}
              </PrimaryButton>
            </div>

            {candidates.length > 1 && (
              <div style={{ textAlign: 'center', marginTop: spacing.lg }}>
                <TextButton onClick={() => setShowOthers((v) => !v)}>{showOthers ? 'Hide other times' : 'Other good times →'}</TextButton>
                {showOthers && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm, marginTop: spacing.md }}>
                    {candidates.map((c, i) =>
                      i === selectedIndex ? null : (
                        <button
                          key={c.start}
                          type="button"
                          onClick={() => setSelectedIndex(i)}
                          style={{ textAlign: 'left', padding: spacing.md, borderRadius: radius.md, border: `1px solid ${colors.borderSubtle}`, background: 'transparent', color: colors.textSecondary, cursor: 'pointer' }}
                        >
                          {formatCandidateWhen(c.start, c.end, CITY_OPTIONS.find((ct) => ct.cityName === cityName)?.timezone ?? 'UTC')} · {RESULT_LABEL_TEXT[c.label]}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {phase === 'SIGNUP' && (
          <>
            <h1 style={{ ...typography.pageTitle, fontSize: 20, textAlign: 'center' }}>Save this moment</h1>
            <p style={{ ...typography.body, textAlign: 'center', marginTop: spacing.sm }}>Create your Aura profile to:</p>
            <ul style={{ ...typography.body, margin: `${spacing.md}px 0`, paddingLeft: 18 }}>
              <li>Save this time</li>
              <li>Personalize future recommendations</li>
              <li>Share moments with people you care about</li>
              <li>Receive reminders</li>
            </ul>

            {signupStep === 'EMAIL' || !sentTo ? (
              <form onSubmit={handleSignupSubmit}>
                <TextInput type="email" required placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
                <PrimaryButton type="submit" disabled={signupBusy} style={{ width: '100%', marginTop: spacing.md }}>
                  {signupBusy ? 'Sending…' : 'Continue with email'}
                </PrimaryButton>
              </form>
            ) : (
              <form onSubmit={handleVerifyCode}>
                <p style={{ ...typography.meta, marginBottom: spacing.sm }}>We emailed you a 6-digit sign-in code.</p>
                <TextInput
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  placeholder="123456"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  style={{ textAlign: 'center', letterSpacing: 6, fontFamily: 'var(--as-font-mono)' }}
                />
                <PrimaryButton type="submit" disabled={signupBusy || code.length !== 6} style={{ width: '100%', marginTop: spacing.md }}>
                  {signupBusy ? 'Checking…' : 'Sign in and save'}
                </PrimaryButton>
                <SignInCodeActions
                  sentTo={sentTo}
                  disabled={signupBusy}
                  requestCode={() => requestSignInCode({ email: sentTo, guestStateToken })}
                  onResent={(result) => {
                    setCode('');
                    setError('');
                    setDevLoginUrl(result.devLoginUrl);
                    setDevLoginCode(result.devLoginCode);
                  }}
                  onChangeEmail={handleChangeEmail}
                />
                {(devLoginUrl || devLoginCode) && (
                  <div style={{ marginTop: spacing.md, padding: spacing.md, borderRadius: radius.md, background: colors.surfaceSubtle, border: `1px dashed ${colors.borderDefault}`, fontSize: 12, color: colors.textMuted }}>
                    Dev mode — no email provider configured:
                    {devLoginCode && <div>Code: {devLoginCode}</div>}
                    {devLoginUrl && <a href={devLoginUrl} style={{ color: colors.info, wordBreak: 'break-all' }}>{devLoginUrl}</a>}
                  </div>
                )}
              </form>
            )}
            {error && <div style={{ color: colors.danger, fontSize: 12, marginTop: spacing.md, textAlign: 'center' }}>{error}</div>}
          </>
        )}

        {/* Recipient Conversion V1 Hardening (brief section 3/5/6/18) -- a
         * short handoff, not a wizard. Contextual ("your first plan is
         * ready"), never "Welcome to Aura, let's get started" -- they
         * already got value before signing up. One primary action (See my
         * day), two lightweight secondary ones, no feature tour/carousel/
         * forced personalization. */}
        {phase === 'SAVED' && activity && selectedCandidate && (
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 34, color: colors.positive }}>✓</div>
            <h1 style={{ ...typography.pageTitle, fontSize: 20, marginTop: spacing.sm }}>Your {activity.title} is saved</h1>
            <div style={{ ...typography.bodyStrong, marginTop: spacing.sm }}>
              {formatCandidateWhen(selectedCandidate.start, selectedCandidate.end, CITY_OPTIONS.find((c) => c.cityName === cityName)?.timezone ?? 'UTC')}
            </div>
            <p style={{ ...typography.body, marginTop: spacing.lg }}>Aura can now help you shape the rest of your day around the things that matter.</p>
            <PrimaryButton onClick={handleSeeMyDay} style={{ width: '100%', marginTop: spacing.xl }}>
              See my day →
            </PrimaryButton>
            <div style={{ display: 'flex', justifyContent: 'center', gap: spacing.xl, marginTop: spacing.lg }}>
              {/* Brief section 6: "prefer routing into existing [My Day]
               * discovery flows rather than creating new ones here" -- My
               * Day's own Daily Story card already has this exact prompt
               * ("What would make today feel well spent?"), so this reuses
               * that instead of looping back into /find's own picker now
               * that the user is authenticated. */}
              <TextButton onClick={() => { window.location.href = '/?tab=home'; }} color={colors.textMuted}>Plan something else</TextButton>
              <TextButton onClick={() => { window.location.href = '/?tab=ask'; }} color={colors.textMuted}>Ask Aura</TextButton>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function BackRow({ onBack }: { onBack: () => void }) {
  return (
    <div>
      <TextButton onClick={onBack} color={colors.textMuted}>← Back</TextButton>
    </div>
  );
}
