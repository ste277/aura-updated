'use client';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';


import React, { useEffect, useMemo, useRef } from 'react';
import { rem, spacing, tokens, typography, radius } from './theme';
import { PageHeader, TextButton, PrimaryButton, SecondaryButton, StatusBadge, SurfaceCard } from './ui';
import { Icon } from './Icon';
import { getMinuteOfDayInTimezone } from '../lib/timezone';
import { trackEvent } from '../lib/trackEvent';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { saveUpcomingPlanFromCandidate, RESULT_LABEL_TONE } from './PlanWithAuraView';
import { planSaveErrorMessage, PlanSaveIdentities, PlanWriteOutcomeError, sendPlanSave } from '../lib/planWriteOutcome';
import { RESULT_LABEL_TEXT } from '../lib/planFormatting';
import type { TimingCandidateLabel, TimingSearchResponse } from '../../../packages/recommendation/src/timingSearch';
import { shouldConsumeAskAuraHandoff, type AskAuraHandoffRequest } from '../lib/homeAskAuraHandoff';
import {
  applyToConversation,
  carriedWriteCount,
  CARRIED_SAVE_PENDING,
  classifyAskError,
  classifyAskStatus,
  emptyAskConversation,
  ASK_MAX_QUESTION_LENGTH,
  failureMessage,
  questionTooLongMessage,
  settleWrite,
  startNewAskConversation,
  timingBasisLine,
  type AskActionState,
  type AskConversation,
  type AskFailure,
  type AskMessage,
} from '../lib/askAuraConversation';
import { StyleGuidanceBlocks } from './StyleGuidanceBlocks';
import type { StyleGuidance } from '../../../packages/numerology/src';

/**
 * Ask Aura Orchestration V1 -- this view no longer parses intent or streams
 * an LLM response itself; it sends the raw prompt to POST /api/ask-aura and
 * renders whatever structured AskAuraResponse comes back (brief section 27:
 * "Wire the new structured responses into the existing/new UI primitives.
 * Do not redesign Ask again."). The empty-state / conversation-mode shell,
 * suggestions, and input bar are UNCHANGED from the UI Experience V2 pass --
 * only what fills the Aura message bubble is new.
 */

// Mirrors apps/web/lib/askAuraOrchestrator.ts's own response shape --
// duplicated (not imported) because that module pulls in server-only code
// (db.ts) that must never end up in a client bundle.
interface AskAuraCard {
  type: 'ACTIVITY_OPTIONS' | 'TIMING_RESULT' | 'PANCHANG_SUMMARY' | 'MUHURTHAM_RESULTS' | 'CLARIFICATION' | 'FORWARD_PLAN_RESULT' | 'STYLE_GUIDANCE';
  [key: string]: unknown;
}
interface AskAuraAction {
  type: 'PLAN_THIS' | 'CREATE_MOMENT' | 'OPEN_PLAN' | 'OPEN_TIMELINE' | 'OPEN_HOME_TIMELINE' | 'OPEN_PANCHANG' | 'OPEN_MUHURTHAM' | 'SCHEDULE_FORWARD_PLAN' | 'OPEN_PEOPLE';
  label: string;
  planPayload?: Record<string, unknown>;
  momentPayload?: { activityId: string; startAt: string; endAt: string; savedPersonId?: string };
  // Ask Aura FORWARD_PLAN V1 -- see askAuraOrchestrator.ts's own
  // AskAuraAction.forwardPlanPayload doc comment: runAction below re-runs
  // the EXACT SAME CHECK-before-save sequence the retired Plan Ahead screen's
  // handleSchedule already established, never a direct/stale save.
  forwardPlanPayload?: { activityId: string; durationMinutes: number; candidateStart: string };
  activityId?: string;
}
interface AskAuraResponse {
  intent: string;
  message: string;
  cards?: AskAuraCard[];
  actions?: AskAuraAction[];
  context?: Record<string, unknown>;
}


export interface UserChartContext {
  lagnaSign?: string;
  moonSign?: string;
}

interface AskAuraProps {
  userName: string;
  activeWindow?: string;
  cityName?: string;
  userChart?: UserChartContext;
  onQuickPromptClick?: (promptText: string) => void;
  onPlanLogged?: () => void;
  onViewTimeline?: () => void;
  /** TODAY_GUIDANCE's OPEN_HOME_TIMELINE -- distinct from onViewTimeline
   * (OPEN_TIMELINE's Panchang arc dial): this "See all activities" is about
   * the user's own prioritized plan for today, so it routes to the real
   * Home timeline instead. */
  onViewHomeDay?: () => void;
  /** brief section 26 -- OPEN_PLAN/OPEN_MUHURTHAM navigation actions reuse
   * the exact same callbacks Home/Explore already use (page.tsx's
   * handleOpenPlan / handleOpenMuhurthamWithActivity), never a new
   * navigation mechanism. */
  // HPG1 -- activityId is optional; passed only when the orchestrator's
  // own OPEN_PLAN action already carries a resolved action.activityId.
  // Never re-derived from the reconstructed title text.
  onOpenPlan?: (activityTitle?: string, activityId?: string) => void;
  onOpenPanchang?: () => void;
  onOpenMuhurthamWithActivity?: (activityId: string) => void;
  /** AURA-ASK-FIX-01 -- "Add this person" when a named person isn't saved. */
  onOpenPeople?: () => void;
  // HOME-INTENT-1 -- Home's own "What would you like to do?" entry point
  // hands a free-text request off into this exact existing pipeline
  // (never a second classifier/chat UI/API call site). `pendingHandoffRequest`
  // is a one-shot, key-stamped payload (see homeAskAuraHandoff.ts); the
  // effect below consumes it by calling the SAME handleSend() a manually
  // typed request already uses, then immediately reports consumption so
  // page.tsx clears its own pending state.
  pendingHandoffRequest?: AskAuraHandoffRequest | null;
  onHandoffConsumed?: () => void;
  /** UX-P1-A -- the user's timezone, for the basis line under timing results ("For Chennai · Tue 8 Dec"). */
  timezone?: string;
  /** UX-P1-A -- the conversation owned by page.tsx (survives tab switches; discarded with the session). */
  conversation?: AskConversation;
  setConversation?: React.Dispatch<React.SetStateAction<AskConversation>>;
  /** UX-P1-A -- save identities per conversation, owned beside the conversation. */
  saveIdentities?: React.MutableRefObject<Map<number, PlanSaveIdentities>>;
  /** UX-P1-A -- sign-in recovery for a signed-out question: page.tsx re-checks the session (signed out -> sign-in screen). */
  onSignIn?: () => void;
}

function activityTitleFor(activityId?: string): string | undefined {
  if (!activityId) return undefined;
  return FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId)?.title;
}

export function AskAuraView({
  userName,
  activeWindow = 'NEUTRAL',
  cityName = 'Chennai',
  timezone,
  onQuickPromptClick,
  onPlanLogged,
  onViewTimeline,
  onViewHomeDay,
  onOpenPlan,
  onOpenPanchang,
  onOpenMuhurthamWithActivity,
  onOpenPeople,
  pendingHandoffRequest,
  onHandoffConsumed,
  conversation: conversationProp,
  setConversation: setConversationProp,
  saveIdentities: saveIdentitiesProp,
  onSignIn,
}: AskAuraProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  const [input, setInput] = useSessionState('');
  // Review R3 (#443): why the question in the composer was not sent (too long); cleared once it is editable-valid.
  const [inputError, setInputError] = useSessionState<string | null>(null);
  // AURA-ASK-FIX-01 -- the transcript scrolls itself; the page never does.
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const keyboardInset = useKeyboardInset();
  // UX-P1-A -- the conversation is owned by page.tsx (HomeApp, keyed by the session generation) so it survives
  // switching tabs. Standalone mounts (tests) fall back to an identical local, session-bound conversation.
  const localConversation = useSessionState<AskConversation>(() => emptyAskConversation(1));
  const [conversation, setConversation] =
    conversationProp && setConversationProp ? ([conversationProp, setConversationProp] as const) : localConversation;
  // One save-identity set per conversation (a new conversation never inherits an identity); kept beside the
  // conversation so a write that is still in flight after "New conversation" settles with its own identities.
  const localIdentities = useRef(new Map<number, PlanSaveIdentities>());
  const identities = saveIdentitiesProp ?? localIdentities;
  const identitiesFor = (id: number) => {
    let set = identities.current.get(id);
    if (!set) {
      set = new PlanSaveIdentities('ask-aura');
      identities.current.set(id, set);
    }
    return set;
  };
  const { messages, loading, actionState, actionNotice, previousContext } = conversation;
  /** Applies a result only while conversation `id` is still the current one (never into a new conversation). */
  const applyTo = (id: number, update: (c: AskConversation) => AskConversation) => setConversation((c) => applyToConversation(c, id, update));
  const conversationIdRef = useRef(conversation.id);
  conversationIdRef.current = conversation.id;
  // HOME-INTENT-1 -- the one-shot guard itself: records the last handoff
  // `key` this component instance has already consumed. A ref, not
  // state, so a rerender (or React 18 strict-mode double-invoke of the
  // effect below) can never cause a second consumption of the same key.
  const lastConsumedHandoffKeyRef = useRef<number | null>(null);
  // AURA-UX-02 Ask Aura -- the welcome follows the user's time of day (their own zone, not the device's).
  const minuteNow = useMemo(() => getMinuteOfDayInTimezone(timezone || 'UTC', new Date()), [timezone]);
  const daypart = dayPartAt(minuteNow);
  const greeting = `Good ${daypart}, ${userName}.`;
  const [showAllPrompts, setShowAllPrompts] = useSessionState(false);
  const [isInputFocused, setIsInputFocused] = useSessionState(false);
  // Brief section 45: the conversation becomes primary the moment the user
  // has actually asked something -- the initial greeting alone still counts
  // as the calm empty state, not a "conversation in progress".
  const hasConversationStarted = messages.length > 0;
  const carriedWrites = carriedWriteCount(conversation);

  // Conversation starters: questions Ask Aura already answers (askAuraUx02Jsdom checks each one is understood),
  // chosen for the current Panchang window and the time of day.
  const promptChips = useMemo(() => {
    const windowName = activeWindow.replace(/_/g, ' ').toLowerCase();
    if (windowName.includes('rahu') || windowName.includes('yama')) return CAUTION_STARTERS;
    // After midnight "tomorrow" means the next calendar day, so the late-night starters are about today.
    return STARTERS_BY_DAYPART[minuteNow < 4 * 60 ? 'morning' : daypart];
  }, [activeWindow, daypart, minuteNow]);

  const recentQuestions = messages
    .filter((m): m is AskMessage & { sender: 'user' } => m.sender === 'user')
    .slice(-3)
    .reverse();
  const canSendInput = Boolean(input.trim()) && !loading;
  // AURA-ASK-FIX-01 -- a quick reply is answered against the LATEST
  // context, so only the most recent Aura answer's quick replies are
  // tappable; an older card's reply could otherwise act on a later request.
  // The local request-failure reply (UNKNOWN with no context -- every server
  // answer carries one) leaves the context unchanged, so it does not count.
  // UX-P1-A (review N3): a failed question (`failure`) is not an answer either -- the previous answer's quick
  // replies stay usable.
  const lastAuraIndex = messages.reduce((last, m, i) => (m.sender === 'aura' && !m.failure && !(m.response.intent === 'UNKNOWN' && !m.response.context) ? i : last), -1);

  // AURA-ASK-FIX-01 -- scrollIntoView() also scrolled the PAGE so the last
  // message sat at the bottom of the viewport, pushing the composer below
  // the fold (behind the fixed navigation dock) on mobile. Only the
  // transcript's own scroll position moves now.
  //
  // AURA-ASK-FIX-02 (F1) -- on phones and short landscape screens the
  // transcript is NOT a second scroll area (tokens.css): the page is the one
  // scroll, the composer stays sticky above the dock, and the newest entry
  // is brought into view above it (an answer from its top, so it reads from
  // the start; the user's own message or "thinking" from its end). Wider
  // screens keep the bounded transcript that scrolls itself.
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    if (askUsesSinglePageScroll()) {
      if (messages.length === 0 && !loading) return;
      const latest = el.lastElementChild as HTMLElement | null;
      const answerShown = !loading && messages[messages.length - 1]?.sender === 'aura';
      latest?.scrollIntoView?.({ block: answerShown ? 'start' : 'end' });
      return;
    }
    if (el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  /**
   * Sends a question. `retryIndex` re-asks a question whose answer failed (read-only; the failed entry is replaced).
   * UX-P1-A -- the answer is bound to this conversation (applyTo) and, through the session-guarded setter, to this
   * session: it lands even if the user has switched tabs, never in a newer conversation, never after sign-out.
   */
  const handleSend = async (textToSend?: string, retryIndex?: number) => {
    const query = (textToSend ?? input).trim();
    if (!query || loading) return;
    // Review R3 (#443): a question over the supported length is never sent (the server would refuse it, and asking
    // again unchanged could never succeed). It stays in -- or, from a handoff, is placed in -- the composer, unchanged,
    // for editing, with the reason shown.
    if (query.length > ASK_MAX_QUESTION_LENGTH) {
      // A Home handoff arrives as this view mounts (it remounts on every tab switch), so the composer is empty here.
      if (textToSend !== undefined) setInput(textToSend);
      setInputError(questionTooLongMessage(query.length));
      return;
    }
    setInputError(null);
    const conversationId = conversation.id;
    const contextForRequest = previousContext;
    // #443 review B1: a retry only ever replaces the LAST entry (the failed one), so no earlier message -- and no
    // action state or save identity keyed on its position -- can shift. Anything else is ignored.
    if (retryIndex !== undefined && retryIndex !== messages.length - 1) return;
    applyTo(conversationId, (c) => ({
      ...c,
      loading: true,
      messages: retryIndex === undefined ? [...c.messages, { sender: 'user', text: query }] : c.messages.slice(0, -1),
    }));
    if (retryIndex === undefined) setInput('');

    let data: AskAuraResponse | null = null;
    let failure: AskFailure | null = null;
    try {
      const res = await apiFetch('/api/ask-aura', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: query, activeWindow, previousContext: contextForRequest }),
      });
      if (!res.ok) failure = classifyAskStatus(res.status);
      else data = await res.json();
    } catch (err) {
      failure = classifyAskError(err);
    }
    const answer = data;
    // Review R3: a question refused as written goes back into the composer for editing (only while this
    // conversation is still the current one, and never over something the user has typed since).
    if (failure === 'rejected' && retryIndex === undefined && conversationIdRef.current === conversationId) {
      setInput((current) => (current.trim() ? current : query));
    }
    applyTo(conversationId, (c) =>
      answer
        ? { ...c, loading: false, messages: [...c.messages, { sender: 'aura', response: answer }], previousContext: answer.context }
        : { ...c, loading: false, messages: [...c.messages, failureMessage(failure ?? 'server', query)] }
    );
  };

  // HOME-INTENT-1 -- consumes a Home-originated handoff exactly once by
  // calling the SAME handleSend() a manually typed request already uses.
  // No second fetch/classifier call site exists anywhere in this file.
  //
  // P2-2 -- only mark the handoff consumed (update the ref, tell page.tsx
  // to clear it) once handleSend can actually ACCEPT it. handleSend's own
  // `if (!query || loading) return` would otherwise let this effect mark
  // a handoff "consumed forever" the instant a manual request happens to
  // already be in flight, silently dropping it with no retry and no
  // feedback. Returning early here WITHOUT touching the ref/callback
  // keeps the handoff pending -- `loading` is in this effect's own deps,
  // so the moment the in-flight request finishes and `loading` flips back
  // to false, this effect re-evaluates against the SAME still-unconsumed
  // handoff and processes it then. A one-time, state-driven retry, never
  // a timer loop. UX-P1-A: the handed-off question joins the current conversation.
  useEffect(() => {
    if (!shouldConsumeAskAuraHandoff(pendingHandoffRequest, lastConsumedHandoffKeyRef.current)) return;
    if (loading) return;
    lastConsumedHandoffKeyRef.current = pendingHandoffRequest!.key;
    onHandoffConsumed?.();
    handleSend(pendingHandoffRequest!.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingHandoffRequest, loading]);

  const startNewConversation = () => {
    // Never cancels a write that was already sent: it settles on its own and Plan refreshes as before.
    setConversation((c) => startNewAskConversation(c));
    setInput('');
    setInputError(null);
  };

  const setAction = (conversationId: number, key: string, state: AskActionState) =>
    applyTo(conversationId, (c) => ({ ...c, actionState: { ...c.actionState, [key]: state } }));
  const setNotice = (conversationId: number, key: string, notice: string | null) =>
    applyTo(conversationId, (c) => {
      const next = { ...c.actionNotice };
      if (notice === null) delete next[key];
      else next[key] = notice;
      return { ...c, actionNotice: next };
    });

  const runAction = async (action: AskAuraAction, key: string) => {
    if (action.type === 'OPEN_TIMELINE') return onViewTimeline?.();
    if (action.type === 'OPEN_HOME_TIMELINE') return onViewHomeDay?.();
    if (action.type === 'OPEN_PANCHANG') return onOpenPanchang?.();
    if (action.type === 'OPEN_MUHURTHAM') return onOpenMuhurthamWithActivity?.(action.activityId ?? '');
    if (action.type === 'OPEN_PLAN') return onOpenPlan?.(activityTitleFor(action.activityId), action.activityId);
    if (action.type === 'OPEN_PEOPLE') return onOpenPeople?.();

    sessionOp.track('ASK_AURA_RESULT_ACTION', { metadata: { action: action.type } });
    const conversationId = conversation.id;
    const saveIdentities = identitiesFor(conversationId);
    setAction(conversationId, key, 'saving');
    // UX-P1-A -- counted until it settles, so "New conversation" can say a save is still finishing (never cancelled).
    applyTo(conversationId, (c) => ({ ...c, pendingWrites: c.pendingWrites + 1 }));
    // The save ACTION: this button and exactly what it saves (a new conversation never inherits an identity).
    const saveAction = `${key}|${JSON.stringify(action.planPayload ?? action.forwardPlanPayload ?? null)}`;
    let confirmed = false;
    try {
      if (action.type === 'PLAN_THIS' && action.planPayload) {
        // AURA-PLAN-WRITE-01 -- the same classification and record validation as every other Plan save.
        const outcome = await sendPlanSave(apiFetch, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // AURA-PLAN-WRITE-01 (F3) -- this action's save identity: a manual retry is recognised as a replay.
          body: JSON.stringify({ ...action.planPayload, clientRequestId: saveIdentities.keyFor(saveAction) }),
        });
        if (outcome.kind === 'rejected') throw new PlanWriteOutcomeError('rejected', outcome.error ?? 'Unable to save plan.', outcome.code, outcome.status, outcome.body);
        if (outcome.kind !== 'success') throw new PlanWriteOutcomeError(outcome.kind, '');
        onPlanLogged?.();
      } else if (action.type === 'CREATE_MOMENT' && action.momentPayload) {
        const res = await apiFetch('/api/aura-moments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scope: action.momentPayload.savedPersonId ? 'SHARED' : 'GENERAL',
            source: 'PLAN',
            activityId: action.momentPayload.activityId,
            startAt: action.momentPayload.startAt,
            endAt: action.momentPayload.endAt,
            savedPersonId: action.momentPayload.savedPersonId,
          }),
        });
        if (!res.ok) throw new Error('Unable to create Moment.');
      } else if (action.type === 'SCHEDULE_FORWARD_PLAN' && action.forwardPlanPayload) {
        // Ask Aura FORWARD_PLAN V1 -- the EXACT SAME CHECK-before-save
        // sequence the retired Plan Ahead screen's handleSchedule
        // established: re-resolve a fresh, exact-instant TimingCandidate
        // via CHECK immediately before saving, never a stale/direct save
        // of the ForwardPlannerOption computed earlier in the conversation.
        const { activityId, durationMinutes, candidateStart } = action.forwardPlanPayload;
        const checkRes = await apiFetch('/api/timing-search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: 'CHECK', activityId, durationMinutes, candidateStart, checkNearbyWindowMinutes: 0 }),
        });
        if (!checkRes.ok) throw new Error('Unable to verify this time.');
        const checkBody: TimingSearchResponse = await checkRes.json();
        const candidate = checkBody.requestedCandidate;
        if (!candidate) throw new Error('Unable to verify this time.');
        await saveUpcomingPlanFromCandidate(candidate, durationMinutes, { activityId, fetchImpl: apiFetch, clientRequestId: saveIdentities.keyFor(saveAction) });
        onPlanLogged?.();
      }
      saveIdentities.settle(saveAction, 'success');
      confirmed = true;
      setAction(conversationId, key, 'done');
      setNotice(conversationId, key, null);
    } catch (err) {
      saveIdentities.settleFromError(saveAction, err);
      // AURA-PLAN-WRITE-01 -- a sent-but-unconfirmed save is never shown as failed; the read-only refresh shows
      // what was saved. A manual retry carries the SAME identity (a replay, never a second plan). Stale: nothing.
      const isPlanSave = action.type === 'PLAN_THIS' || action.type === 'SCHEDULE_FORWARD_PLAN';
      if (isPlanSave && err instanceof PlanWriteOutcomeError && (err.outcome === 'stale' || err.outcome === 'confirmed_not_shown')) return;
      if (isPlanSave && err instanceof PlanWriteOutcomeError && err.outcome === 'unconfirmed') {
        setAction(conversationId, key, 'unconfirmed');
        setNotice(conversationId, key, planSaveErrorMessage(err, '') ?? '');
        onPlanLogged?.();
        return;
      }
      setAction(conversationId, key, 'error');
      if (isPlanSave) {
        const message = planSaveErrorMessage(err, 'Unable to save this plan.');
        if (message) setNotice(conversationId, key, message);
      }
    } finally {
      setConversation((c) => settleWrite(c, conversationId, confirmed));
    }
  };

  const hasNotices = carriedWrites > 0 || Boolean(conversation.carriedNotice);
  const windowLabel = titleCaseWindow(activeWindow);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body, sans-serif)', color: tokens.textPrimary }}>
      <PageHeader
        title="Ask Aura"
        subtitle={hasConversationStarted ? undefined : 'Ask about timing, plans or your day.'}
        rightAction={hasConversationStarted ? (
          <TextButton onClick={startNewConversation} style={{ minHeight: 44 }}>
            New conversation
          </TextButton>
        ) : undefined}
      />
      {hasConversationStarted && (
        <p data-ask-now style={{ ...typography.meta, margin: 0 }}>Now: {windowLabel} window{cityName ? ` · ${cityName}` : ''}</p>
      )}
      {hasNotices && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          {carriedWrites > 0 && (
            <div role="status" style={typography.meta}>
              {CARRIED_SAVE_PENDING}
            </div>
          )}
          {carriedWrites === 0 && conversation.carriedNotice && (
            <div role="status" style={typography.meta}>
              {conversation.carriedNotice}
            </div>
          )}
        </div>
      )}

      {!hasConversationStarted && (
        <section aria-label="Welcome" style={{ display: 'flex', flexDirection: 'column', gap: spacing.md }}>
          <div>
            <h2 style={{ ...typography.sectionTitle, margin: 0 }}>{greeting}</h2>
            <p style={{ ...typography.body, color: tokens.textSecondary, marginTop: spacing.xs }}>
              I can help you decide what to do now, find a good time for something, or look at your day.
            </p>
          </div>
          <p data-ask-now style={{ ...typography.meta, margin: 0 }}>
            Now: {windowLabel} window{cityName ? ` · ${cityName}` : ''}
          </p>
          <div role="group" aria-label="Conversation starters" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            {(showAllPrompts ? [...promptChips, ...MORE_STARTERS.filter((q) => !promptChips.includes(q))] : promptChips).map((chip) => (
              <button
                type="button"
                key={chip}
                disabled={loading}
                onClick={() => {
                  if (onQuickPromptClick) onQuickPromptClick(chip);
                  handleSend(chip);
                }}
                style={chipStyle(loading)}
              >
                {chip}
              </button>
            ))}
            {!showAllPrompts && (
              <TextButton onClick={() => setShowAllPrompts(true)} style={{ minHeight: 44, padding: '0 8px' }}>
                More ideas
              </TextButton>
            )}
          </div>
          {recentQuestions.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <h3 style={typography.sectionEyebrow}>Recent</h3>
              {recentQuestions.map((question, index) => (
                <button key={`${question.text}-${index}`} type="button" disabled={loading} onClick={() => handleSend(question.text)} style={recentStyle(loading)}>
                  {question.text}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <div
        ref={transcriptRef}
        data-ask-transcript=""
        role={hasConversationStarted ? 'region' : undefined}
        aria-label={hasConversationStarted ? 'Conversation' : undefined}
        className={hasConversationStarted ? 'as-ask-transcript' : undefined}
        style={
          hasConversationStarted
            ? {
                // No box of its own: the page is the surface. On wide screens the class bounds it (tokens.css).
                overflowY: 'auto', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', gap: spacing.lg, padding: `${spacing.xs}px 2px`,
                // AURA-ASK-FIX-02 (review N8) -- with the keyboard open the composer sits just above it, so a
                // scrolled-in entry must clear the keyboard plus the composer (tokens.css scroll-margin-bottom).
                ...(keyboardInset > 0 ? ({ '--ask-bottom-clear': `${keyboardInset + 8 + 76}px` } as React.CSSProperties) : {}),
              }
            : { display: 'contents' }
        }
      >
        {messages.map((msg, index) =>
          msg.sender === 'user' ? (
            <div key={index} data-ask-message="user" style={userBubbleStyle}>
              {msg.text}
            </div>
          ) : (
            <article key={index} data-ask-message="aura" aria-label="Aura" style={auraMessageStyle}>
              <div style={{ whiteSpace: 'pre-line' }} role={msg.failure ? 'status' : undefined}>{msg.response.message}</div>
              {msg.failure && (
                <div style={actionRowStyle}>
                  {/* UX-P1-A -- asking again is offered only for a QUESTION (read-only), never for a save. */}
                  {msg.retryText && index === messages.length - 1 && (
                    <SecondaryButton disabled={loading} onClick={() => handleSend(msg.retryText, index)} style={actionButtonStyle}>
                      Try again
                    </SecondaryButton>
                  )}
                  {msg.failure === 'signed_out' && onSignIn && (
                    <SecondaryButton onClick={() => onSignIn()} style={actionButtonStyle}>
                      Sign in
                    </SecondaryButton>
                  )}
                </div>
              )}
              {msg.response.cards?.map((card, cardIndex) => (
                <AskAuraCardView
                  key={cardIndex}
                  card={card as AskAuraCard}
                  basis={{ cityName, timezone }}
                  // AURA-ASK-FIX-01 (review F5): an older answer's quick replies would act on the LATEST context,
                  // so only the most recent answer's are tappable.
                  onQuickReply={index === lastAuraIndex ? (text) => handleSend(text) : undefined}
                />
              ))}
              {msg.response.actions?.map((_, actionIndex) => {
                const notice = actionNotice[`${index}-${actionIndex}`];
                return notice ? <div key={`notice-${actionIndex}`} role="status" style={{ ...typography.meta, marginTop: spacing.sm }}>{notice}</div> : null;
              })}
              {msg.response.actions && msg.response.actions.length > 0 && (
                <div style={actionRowStyle}>
                  {(msg.response.actions as AskAuraAction[]).map((action, actionIndex) => {
                    const key = `${index}-${actionIndex}`;
                    const state = actionState[key];
                    // The first action is the answer's main step; the rest are alternatives. When the answer asks a
                    // question, its choices come first and no action outranks them.
                    const asks = msg.response.cards?.some((c) => (c as AskAuraCard).type === 'CLARIFICATION');
                    const Button = actionIndex === 0 && !asks && state !== 'done' ? PrimaryButton : SecondaryButton;
                    return (
                      <Button
                        key={key}
                        disabled={state === 'saving' || state === 'done'}
                        onClick={() => runAction(action, key)}
                        style={actionButtonStyle}
                      >
                        {state === 'saving' ? 'Saving…' : state === 'done' ? 'Done ✓' : action.label}
                      </Button>
                    );
                  })}
                </div>
              )}
            </article>
          )
        )}
        {loading && (
          <div role="status" aria-live="polite" data-ask-thinking style={{ ...typography.meta, alignSelf: 'flex-start' }}>
            Aura is thinking…
          </div>
        )}
      </div>

      {/* AURA-ASK-FIX-01 -- the composer stays on screen on mobile: sticky
        * above the fixed navigation dock (and its safe-area inset), or above
        * the on-screen keyboard while it is open. */}
      <div
        data-ask-composer=""
        style={{
          position: 'sticky',
          bottom: keyboardInset > 0 ? keyboardInset + 8 : 'calc(76px + env(safe-area-inset-bottom, 0px))',
          zIndex: 2,
          boxShadow: '0 0 0 8px var(--as-bg)',
          display: 'flex',
          alignItems: 'center',
          gap: spacing.sm,
          minHeight: 56,
          // Opaque, so the conversation never shows through the sticky composer.
          background: 'var(--as-surface-raised)',
          border: `1px solid ${isInputFocused ? tokens.borderFocus : tokens.borderDefault}`,
          borderRadius: radius.pill,
          padding: '6px 6px 6px 18px',
          marginTop: spacing.xs,
          boxSizing: 'border-box',
        }}
      >
        {/* Review R3 (#443): pinned to the sticky composer, so it stays on screen with it (dock or keyboard). */}
        {inputError && (
          <div
            id="ask-input-error"
            role="alert"
            style={{
              position: 'absolute',
              left: 8,
              right: 8,
              bottom: 'calc(100% + 12px)',
              padding: '8px 12px',
              borderRadius: radius.md,
              background: 'var(--as-surface-raised)',
              border: '1px solid var(--as-danger-border)',
              color: tokens.textPrimary,
              fontSize: rem(13),
              lineHeight: 1.4,
            }}
          >
            {inputError}
          </div>
        )}
        <input
          type="text"
          placeholder={hasConversationStarted ? 'Ask a follow-up…' : 'Ask Aura anything…'}
          value={input}
          disabled={loading}
          onFocus={() => setIsInputFocused(true)}
          onBlur={() => setIsInputFocused(false)}
          onChange={(e) => {
            setInput(e.target.value);
            if (inputError) {
              const length = e.target.value.trim().length;
              setInputError(length > ASK_MAX_QUESTION_LENGTH ? questionTooLongMessage(length) : null);
            }
          }}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && handleSend()}
          enterKeyHint="send"
          aria-label="Message Ask Aura"
          aria-invalid={inputError ? true : undefined}
          aria-describedby={inputError ? 'ask-input-error' : undefined}
          // 16px: iOS Safari/Chrome zoom the page on focus for smaller inputs.
          style={{ background: 'none', border: 'none', color: tokens.textPrimary, fontSize: 16, fontFamily: 'inherit', outline: 'none', flex: 1, minWidth: 0, minHeight: 44 }}
        />
        <button
          type="button"
          onClick={() => handleSend()}
          disabled={!canSendInput}
          aria-label="Send message"
          style={{
            background: canSendInput ? tokens.accent : 'var(--as-control-bg)',
            border: 'none',
            borderRadius: radius.pill,
            width: 44,
            height: 44,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: canSendInput ? 'pointer' : 'default',
            color: canSendInput ? tokens.onAccent : tokens.textMuted,
          }}
        >
          <Icon name="arrowRight" size={20} style={{ transform: 'rotate(-90deg)' }} />
        </button>
      </div>
    </div>
  );
}

/** AURA-ASK-FIX-02 (F1) -- must match the media query in tokens.css that
 * turns the bounded transcript into part of the page. */
export const ASK_SINGLE_PAGE_SCROLL_QUERY = '(max-width: 767px), (max-height: 500px)';

function askUsesSinglePageScroll(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(ASK_SINGLE_PAGE_SCROLL_QUERY).matches;
}

/** AURA-ASK-FIX-01 -- how far the on-screen keyboard covers the layout
 * viewport (iOS Safari/Chrome keep the layout viewport full height and
 * overlay the keyboard). 0 when closed or when visualViewport is absent. */
function useKeyboardInset(): number {
  const [inset, setInset] = useSessionState(0);
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;
    const update = () => {
      const covered = window.innerHeight - vv.height - vv.offsetTop;
      setInset(covered > 80 ? Math.round(covered) : 0);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);
  return inset;
}

type DayPart = 'morning' | 'afternoon' | 'evening';
function dayPartAt(minuteOfDay: number): DayPart {
  return minuteOfDay < 12 * 60 && minuteOfDay >= 4 * 60 ? 'morning' : minuteOfDay < 17 * 60 && minuteOfDay >= 12 * 60 ? 'afternoon' : 'evening';
}

/** "RAHU_KALAM" -> "Rahu Kalam". */
function titleCaseWindow(window: string): string {
  return window.toLowerCase().split('_').filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** During Rahu Kalam or Yamagandam: what to do instead, and when the next good window is. */
export const CAUTION_STARTERS: readonly string[] = [
  'What should I do with the rest of my time?',
  'Should I avoid anything right now?',
  'When is my next good window?',
  'What can I do to prepare?',
];
export const STARTERS_BY_DAYPART: Record<DayPart, readonly string[]> = {
  morning: ['What should I do right now?', 'When is the best time for deep work?', 'When should I work out today?', "What's my best window today?"],
  afternoon: ['What should I do right now?', 'Can I start an important task now?', 'When should I work out today?', "What's my best window today?"],
  evening: ['What should I do right now?', 'Is this a good time to work out?', 'When should I work out tomorrow?', 'When should I meditate tomorrow?'],
};
/** "More ideas": the remaining starters, then a few that reach Panchang and planning. */
export const MORE_STARTERS: readonly string[] = [
  'What should I do right now?',
  'Is this a good time to work out?',
  'Can I start an important task now?',
  'When is the best time for deep work?',
  'Should I avoid anything right now?',
  "What's my best window today?",
  'When is Rahu Kalam today?',
  'When should I work out tomorrow?',
];

const userBubbleStyle: React.CSSProperties = {
  alignSelf: 'flex-end',
  maxWidth: '85%',
  background: 'var(--as-surface-selected)',
  padding: '10px 14px',
  borderRadius: '18px 18px 4px 18px',
  ...typography.body,
  color: tokens.textPrimary,
  overflowWrap: 'anywhere',
};

// Aura's answers are text on the page, like a reply in a conversation; result details sit in one card under them.
const auraMessageStyle: React.CSSProperties = {
  alignSelf: 'stretch',
  ...typography.body,
  color: tokens.textPrimary,
  lineHeight: 1.5,
  overflowWrap: 'anywhere',
};

const actionRowStyle: React.CSSProperties = { display: 'flex', gap: spacing.sm, flexWrap: 'wrap', marginTop: spacing.md };
const actionButtonStyle: React.CSSProperties = { minHeight: 44, padding: '0 16px' };

const chipStyle = (disabled: boolean): React.CSSProperties => ({
  minHeight: 44,
  maxWidth: '100%',
  padding: '0 16px',
  borderRadius: 999,
  border: `1px solid ${tokens.borderDefault}`,
  background: tokens.controlBg,
  color: tokens.textPrimary,
  fontSize: rem(14),
  fontWeight: 600,
  fontFamily: 'inherit',
  textAlign: 'left',
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.6 : 1,
});

const recentStyle = (disabled: boolean): React.CSSProperties => ({
  minHeight: 44,
  background: 'transparent',
  border: 'none',
  borderBottom: `1px solid ${tokens.borderSubtle}`,
  color: tokens.textSecondary,
  fontSize: rem(14),
  fontFamily: 'inherit',
  textAlign: 'left',
  padding: '0',
  cursor: disabled ? 'default' : 'pointer',
});

const cardTextStyle: React.CSSProperties = { ...typography.meta, color: tokens.textSecondary, marginTop: spacing.xs };

/** A raw engine label ("VERY_GOOD") is never shown as is. */
function labelBadge(label: string) {
  const known = label as TimingCandidateLabel;
  return <StatusBadge label={RESULT_LABEL_TEXT[known] ?? label} tone={RESULT_LABEL_TONE[known] ?? 'neutral'} />;
}

// ============================================================
// Card renderers -- one small function per AskAuraCardType (brief section
// 17). Each answer's details are one card under its text (never a card in a card).
// ============================================================

/** One detail card under an answer. Defined once, so a card keeps its DOM (and a reader's place) across renders. */
function Card({ children }: { children: React.ReactNode }) {
  return <SurfaceCard padding={0} style={{ padding: `${spacing.md}px ${spacing.lg}px`, marginTop: spacing.md }}>{children}</SurfaceCard>;
}

function AskAuraCardView({ card, onQuickReply, basis }: { card: AskAuraCard; onQuickReply?: (text: string) => void; basis?: { cityName?: string; timezone?: string } }) {
  if (card.type === 'ACTIVITY_OPTIONS') {
    const options = (card.options as Array<{ id: string; icon?: string; title: string; description?: string }>) ?? [];
    return (
      <Card>
        {options.map((opt, i) => (
          <div key={opt.id} style={{ padding: `${spacing.sm}px 0`, borderTop: i ? `1px solid ${tokens.borderSubtle}` : 'none' }}>
            <div style={typography.bodyStrong}>
              {opt.icon ? `${opt.icon} ` : ''}{opt.title}
            </div>
            {/* Ask Aura GOOD_RIGHT_NOW Personalized Hybrid V1 -- the
              * canonical description text (general Panchang summary, plus
              * the owner's own personalSummary when a discovery candidate
              * is personalized -- buildActivityDiscoveryDescription() in
              * actionCards.ts). Rendered exactly as the server already
              * generates it; never a fabricated explanation, never
              * fitScore/internal scoring details. */}
            {opt.description && <div style={cardTextStyle}>{opt.description}</div>}
          </div>
        ))}
      </Card>
    );
  }

  if (card.type === 'TIMING_RESULT') {
    const requested = card.requested as { startLabel: string; endLabel: string; score: number; label: string; windowLabel: string; reasons: string[]; overlapNote?: string } | undefined;
    const best = card.best as typeof requested;
    const betterNearby = card.betterNearby as typeof requested;
    const results = card.results as Array<{ startLabel: string; endLabel: string; sharedScore?: number; rating?: string }> | undefined;
    const primary = best ?? requested;
    // UX-P1-A -- what this answer is based on, from data already in the card and the view (no API change).
    const basisLine = timingBasisLine(basis?.cityName, (primary as { start?: unknown } | undefined)?.start, basis?.timezone);
    return (
      <Card>
        {basisLine && <div data-testid="timing-basis" style={{ ...typography.meta, marginBottom: spacing.xs }}>{basisLine}</div>}
        {primary && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
            <strong style={{ ...typography.bodyStrong, fontSize: rem(17) }}>{primary.startLabel} – {primary.endLabel}</strong>
            {labelBadge(primary.label)}
          </div>
        )}
        {primary?.reasons?.[0] && <div style={cardTextStyle}>{primary.reasons[0]}</div>}
        {/* AURA-HOME-FIX-02 (D3) -- the same overlap wording as Find a Time and Home. */}
        {primary?.overlapNote && <div data-ask-aura-overlap style={{ ...cardTextStyle, color: tokens.caution }}>⚠ {primary.overlapNote}</div>}
        {betterNearby && <div style={cardTextStyle}>Better nearby: {betterNearby.startLabel}</div>}
        {results && results.length > 1 && (
          <div style={cardTextStyle}>
            {results.slice(1).map((r, i) => (
              <div key={i}>{r.startLabel} – {r.endLabel}</div>
            ))}
          </div>
        )}
      </Card>
    );
  }

  if (card.type === 'FORWARD_PLAN_RESULT') {
    const best = card.best as { localDate: string; dateLabel: string; startLabel: string; endLabel: string; timingLabel: string } | undefined;
    const others = (card.others as Array<{ dateLabel: string; startLabel: string; endLabel: string; timingLabel: string }>) ?? [];
    return (
      <Card>
        {best && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
            <strong style={{ ...typography.bodyStrong, fontSize: rem(17) }}>{best.dateLabel}, {best.startLabel} – {best.endLabel}</strong>
            {labelBadge(best.timingLabel)}
          </div>
        )}
        {others.length > 0 && (
          <div style={cardTextStyle}>
            {others.map((o, i) => (
              <div key={i}>{o.dateLabel}, {o.startLabel} – {o.endLabel} · {RESULT_LABEL_TEXT[o.timingLabel as TimingCandidateLabel] ?? o.timingLabel}</div>
            ))}
          </div>
        )}
      </Card>
    );
  }

  if (card.type === 'PANCHANG_SUMMARY') {
    const panchanga = card.panchanga as { vara: string; tithi: { name: string }; nakshatra: { name: string }; yoga: { name: string }; karana: { name: string } };
    const rows: Array<[string, string]> = [['Vara', panchanga.vara], ['Tithi', panchanga.tithi.name], ['Nakshatra', panchanga.nakshatra.name], ['Yoga', panchanga.yoga.name], ['Karana', panchanga.karana.name]];
    return (
      <Card>
        <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: `${spacing.xs}px ${spacing.md}px` }}>
          {rows.map(([term, value]) => (
            <React.Fragment key={term}>
              <dt style={typography.meta}>{term}</dt>
              <dd style={{ ...typography.body, margin: 0 }}>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      </Card>
    );
  }

  if (card.type === 'MUHURTHAM_RESULTS') {
    const dates = (card.dates as Array<{ date: string; rating: string; startLabel: string; endLabel: string }>) ?? [];
    return (
      <Card>
        {dates.map((d, i) => (
          <div key={i} style={{ padding: `${spacing.xs}px 0`, borderTop: i ? `1px solid ${tokens.borderSubtle}` : 'none', ...typography.body }}>
            <strong>{d.date}</strong> · {d.startLabel}–{d.endLabel} · {d.rating}
          </div>
        ))}
      </Card>
    );
  }

  // Personal Style Guidance -- three labelled layers; never a timing window or Plan action.
  if (card.type === 'STYLE_GUIDANCE') {
    const guidance = card.guidance as StyleGuidance | undefined;
    if (!guidance) return null;
    return (
      <div style={{ marginTop: spacing.md }}>
        <StyleGuidanceBlocks guidance={guidance} />
      </div>
    );
  }

  // A clarification's choices are answers the user can tap, one tap each.
  if (card.type === 'CLARIFICATION') {
    const options = (card.options as string[]) ?? [];
    if (options.length === 0) return null;
    return (
      <div role="group" aria-label="Choose an answer" style={actionRowStyle}>
        {options.map((opt, i) => (
          <button key={`${i}-${opt}`} type="button" disabled={!onQuickReply} onClick={() => onQuickReply?.(opt)} style={chipStyle(!onQuickReply)}>
            {opt}
          </button>
        ))}
      </div>
    );
  }

  return null;
}
