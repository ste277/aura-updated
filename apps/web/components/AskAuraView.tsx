'use client';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';


import React, { useEffect, useMemo, useRef } from 'react';
import { colors, spacing, typography, radius } from './theme';
import { PageHeader, TextButton, SecondaryButton, StatusBadge } from './ui';
import { trackEvent } from '../lib/trackEvent';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { saveUpcomingPlanFromCandidate } from './PlanWithAuraView';
import { planSaveErrorMessage, PlanSaveIdentities, PlanWriteOutcomeError, sendPlanSave } from '../lib/planWriteOutcome';
import { RESULT_LABEL_TEXT } from '../lib/planFormatting';
import type { TimingCandidateLabel, TimingSearchResponse } from '../../../packages/recommendation/src/timingSearch';
import { shouldConsumeAskAuraHandoff, isResponseCurrent, type AskAuraHandoffRequest } from '../lib/homeAskAuraHandoff';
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
  // the EXACT SAME CHECK-before-save sequence ForwardPlannerView.tsx's own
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

type Message = { sender: 'user'; text: string } | { sender: 'aura'; response: AskAuraResponse };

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
}

function activityTitleFor(activityId?: string): string | undefined {
  if (!activityId) return undefined;
  return FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId)?.title;
}

export function AskAuraView({
  userName,
  activeWindow = 'NEUTRAL',
  cityName = 'Chennai',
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
}: AskAuraProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  const [input, setInput] = useSessionState('');
  const [loading, setLoading] = useSessionState(false);
  const [actionState, setActionState] = useSessionState<Record<string, AskAuraActionState>>({});
  // AURA-PLAN-WRITE-01 -- the outcome text for a plan save that is not a confirmed success, per action key.
  const [actionNotice, setActionNotice] = useSessionState<Record<string, string>>({});
  // AURA-ASK-FIX-01 -- the transcript scrolls itself; the page never does.
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  const keyboardInset = useKeyboardInset();
  const saveIdentities = useRef(new PlanSaveIdentities('ask-aura'));
  // HOME-INTENT-1 -- this surface had no request-generation/staleness
  // guard at all before (handleSend's own `loading` check already
  // prevents two requests from being in flight at once, but nothing
  // stopped a late-resolving response from writing into component state
  // AFTER this component had unmounted). mountedRef is the minimal
  // version of this session's established guard pattern, added here
  // specifically because the new auto-submit handoff below is the first
  // caller that can trigger a request right as a tab switch is in
  // flight.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // HOME-INTENT-1 -- the one-shot guard itself: records the last handoff
  // `key` this component instance has already consumed. A ref, not
  // state, so a rerender (or React 18 strict-mode double-invoke of the
  // effect below) can never cause a second consumption of the same key.
  const lastConsumedHandoffKeyRef = useRef<number | null>(null);
  // HOME-INTENT-1 P2-3 -- a monotonic generation counter guarding every
  // post-await setState in handleSend below. mountedRef (above) only
  // protects against writes after a FULL unmount; it says nothing about
  // the order two in-flight requests resolve in. If an older request's
  // response somehow resolved after a newer one's, this stops the older,
  // now-stale response from overwriting the newer response's messages/
  // loading state. Each call to handleSend captures the ref's value at
  // its own start; a response is only applied if that captured value is
  // still the CURRENT generation when the response arrives.
  const requestGenerationRef = useRef(0);
  const [messages, setMessages] = useSessionState<Message[]>([]);
  const [greeting] = useSessionState(`Hi ${userName} — I can help you decide what to do now, when to plan something, or what your day looks like.`);
  const [previousContext, setPreviousContext] = useSessionState<Record<string, unknown> | undefined>(undefined);
  const [showAllPrompts, setShowAllPrompts] = useSessionState(false);
  const [isInputFocused, setIsInputFocused] = useSessionState(false);
  // Brief section 45: the conversation becomes primary the moment the user
  // has actually asked something -- the initial greeting alone still counts
  // as the calm empty state, not a "conversation in progress".
  const hasConversationStarted = messages.length > 0;

  const promptChips = useMemo(() => {
    const windowName = activeWindow.replace(/_/g, ' ').toLowerCase();
    if (windowName.includes('rahu') || windowName.includes('yama')) {
      return [
        'What should I do with the rest of my time?',
        'Should I avoid anything right now?',
        'When is my next good window?',
        'What can I do to prepare?',
      ];
    }
    return [
      'What should I do right now?',
      'Is this a good time to work out?',
      'Can I start an important task now?',
      'When is the best time for deep work?',
      'Should I avoid anything right now?',
      "What's my best window today?",
    ];
  }, [activeWindow]);

  // AURA-ASK-FIX-01 -- a quick reply is answered against the LATEST
  // context, so only the most recent Aura answer's quick replies are
  // tappable; an older card's reply could otherwise act on a later request.
  // The local request-failure reply (UNKNOWN with no context -- every server
  // answer carries one) leaves the context unchanged, so it does not count.
  const lastAuraIndex = messages.reduce((last, m, i) => (m.sender === 'aura' && !(m.response.intent === 'UNKNOWN' && !m.response.context) ? i : last), -1);
  const recentQuestions = messages
    .filter((m): m is Message & { sender: 'user' } => m.sender === 'user')
    .slice(-3)
    .reverse();
  const canSendInput = Boolean(input.trim()) && !loading;

  // AURA-ASK-FIX-01 -- scrollIntoView() also scrolled the PAGE so the last
  // message sat at the bottom of the viewport, pushing the composer below
  // the fold (behind the fixed navigation dock) on mobile. Only the
  // transcript's own scroll position moves now.
  useEffect(() => {
    const el = transcriptRef.current;
    if (el && el.scrollHeight > el.clientHeight) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  const handleSend = async (textToSend?: string) => {
    const query = (textToSend ?? input).trim();
    if (!query || loading) return;

    // HOME-INTENT-1 P2-3 -- this call's own generation, captured before
    // the first await; see requestGenerationRef's declaration above.
    const requestGeneration = ++requestGenerationRef.current;
    const isCurrent = () => isResponseCurrent(requestGeneration, requestGenerationRef.current, mountedRef.current);

    setMessages((prev) => [...prev, { sender: 'user', text: query }]);
    setInput('');
    setLoading(true);

    try {
      const res = await apiFetch('/api/ask-aura', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: query, activeWindow, previousContext }),
      });
      // HOME-INTENT-1 -- guard every state update after an await against
      // this component having unmounted in the meantime (e.g. the user
      // navigated away right as a handed-off request was in flight), AND
      // against a newer request having since superseded this one.
      if (!isCurrent()) return;
      if (!res.ok) throw new Error('Ask Aura request failed.');
      const data: AskAuraResponse = await res.json();
      if (!isCurrent()) return;
      setMessages((prev) => [...prev, { sender: 'aura', response: data }]);
      setPreviousContext(data.context);
    } catch {
      if (isCurrent()) {
        setMessages((prev) => [
          ...prev,
          { sender: 'aura', response: { intent: 'UNKNOWN', message: 'Sorry, I hit a snag. Please try again.' } },
        ]);
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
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
  // a timer loop.
  useEffect(() => {
    if (!shouldConsumeAskAuraHandoff(pendingHandoffRequest, lastConsumedHandoffKeyRef.current)) return;
    if (loading) return;
    lastConsumedHandoffKeyRef.current = pendingHandoffRequest!.key;
    onHandoffConsumed?.();
    handleSend(pendingHandoffRequest!.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingHandoffRequest, loading]);

  const runAction = async (action: AskAuraAction, key: string) => {
    if (action.type === 'OPEN_TIMELINE') return onViewTimeline?.();
    if (action.type === 'OPEN_HOME_TIMELINE') return onViewHomeDay?.();
    if (action.type === 'OPEN_PANCHANG') return onOpenPanchang?.();
    if (action.type === 'OPEN_MUHURTHAM') return onOpenMuhurthamWithActivity?.(action.activityId ?? '');
    if (action.type === 'OPEN_PLAN') return onOpenPlan?.(activityTitleFor(action.activityId), action.activityId);
    if (action.type === 'OPEN_PEOPLE') return onOpenPeople?.();

    sessionOp.track('ASK_AURA_RESULT_ACTION', { metadata: { action: action.type } });
    setActionState((prev) => ({ ...prev, [key]: 'saving' }));
    // The save ACTION: this button and exactly what it saves (a new conversation never inherits an identity).
    const saveAction = `${key}|${JSON.stringify(action.planPayload ?? action.forwardPlanPayload ?? null)}`;
    try {
      if (action.type === 'PLAN_THIS' && action.planPayload) {
        // AURA-PLAN-WRITE-01 -- the same classification and record validation as every other Plan save.
        const outcome = await sendPlanSave(apiFetch, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // AURA-PLAN-WRITE-01 (F3) -- this action's save identity: a manual retry is recognised as a replay.
          body: JSON.stringify({ ...action.planPayload, clientRequestId: saveIdentities.current.keyFor(saveAction) }),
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
        // sequence ForwardPlannerView.tsx's own handleSchedule already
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
        await saveUpcomingPlanFromCandidate(candidate, durationMinutes, { activityId, fetchImpl: apiFetch, clientRequestId: saveIdentities.current.keyFor(saveAction) });
        onPlanLogged?.();
      }
      saveIdentities.current.settle(saveAction, 'success');
      setActionState((prev) => ({ ...prev, [key]: 'done' }));
      setActionNotice((prev) => { const next = { ...prev }; delete next[key]; return next; });
    } catch (err) {
      saveIdentities.current.settleFromError(saveAction, err);
      // AURA-PLAN-WRITE-01 -- a sent-but-unconfirmed save is never shown as failed; the read-only refresh shows
      // what was saved. A manual retry carries the SAME identity (a replay, never a second plan). Stale: nothing.
      const isPlanSave = action.type === 'PLAN_THIS' || action.type === 'SCHEDULE_FORWARD_PLAN';
      if (isPlanSave && err instanceof PlanWriteOutcomeError && (err.outcome === 'stale' || err.outcome === 'confirmed_not_shown')) return;
      if (isPlanSave && err instanceof PlanWriteOutcomeError && err.outcome === 'unconfirmed') {
        setActionState((prev) => ({ ...prev, [key]: 'unconfirmed' }));
        setActionNotice((prev) => ({ ...prev, [key]: planSaveErrorMessage(err, '') ?? '' }));
        onPlanLogged?.();
        return;
      }
      setActionState((prev) => ({ ...prev, [key]: 'error' }));
      if (isPlanSave) {
        const message = planSaveErrorMessage(err, 'Unable to save this plan.');
        if (message) setActionNotice((prev) => ({ ...prev, [key]: message }));
      }
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 24, fontFamily: 'sans-serif', color: '#f8fafc' }}>
      <PageHeader title="Ask Aura ✨" subtitle="Your personal timing guide" />

      <div style={{ display: 'flex', alignItems: 'baseline', gap: spacing.sm, flexWrap: 'wrap' }}>
        <span style={typography.sectionEyebrow}>Now</span>
        <strong style={{ fontSize: 13, color: colors.textSecondary }}>{activeWindow.replace(/_/g, ' ')}</strong>
        {!hasConversationStarted && <span style={{ fontSize: 12, color: colors.textMuted }}>· Current Panchang window in {cityName}</span>}
      </div>

      <div
        ref={transcriptRef}
        data-ask-transcript=""
        className={hasConversationStarted ? 'as-ask-transcript' : undefined}
        style={
          hasConversationStarted
            ? { background: colors.surfaceSubtle, border: `1px solid ${colors.borderSubtle}`, borderRadius: radius.lg, padding: spacing.lg, overflowY: 'auto', overscrollBehavior: 'contain', display: 'flex', flexDirection: 'column', gap: spacing.md }
            : { display: 'flex', flexDirection: 'column', gap: spacing.md }
        }
      >
        {!hasConversationStarted && (
          <div style={bubbleStyle('aura')}>
            <div style={{ whiteSpace: 'pre-line' }}>{greeting}</div>
          </div>
        )}
        {messages.map((msg, index) =>
          msg.sender === 'user' ? (
            <div key={index} style={bubbleStyle('user')}>
              {msg.text}
            </div>
          ) : (
            <div key={index} style={bubbleStyle('aura')}>
              <div style={{ whiteSpace: 'pre-line' }}>{msg.response.message}</div>
              {msg.response.cards?.map((card, cardIndex) => (
                <AskAuraCardView key={cardIndex} card={card} onQuickReply={index === lastAuraIndex ? (text) => handleSend(text) : undefined} />
              ))}
              {msg.response.actions?.map((_, actionIndex) => {
                const notice = actionNotice[`${index}-${actionIndex}`];
                return notice ? <div key={`notice-${actionIndex}`} role="status" style={{ fontSize: 12, color: colors.textMuted, marginTop: 6 }}>{notice}</div> : null;
              })}
              {msg.response.actions && msg.response.actions.length > 0 && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 9 }}>
                  {msg.response.actions.map((action, actionIndex) => {
                    const key = `${index}-${actionIndex}`;
                    const state = actionState[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        disabled={state === 'saving' || state === 'done'}
                        onClick={() => runAction(action, key)}
                        style={actionButtonStyle(state)}
                      >
                        {state === 'saving' ? 'Saving…' : state === 'done' ? 'Done ✓' : action.label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )
        )}
        {loading && (
          <div style={{ alignSelf: 'flex-start', fontSize: 11, color: colors.textMuted, fontFamily: 'var(--as-font-mono)' }}>
            Aura is thinking...
          </div>
        )}
      </div>

      {!hasConversationStarted && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
          <span style={typography.sectionEyebrow}>What would you like help with?</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
            {(showAllPrompts ? promptChips : promptChips.slice(0, 4)).map((chip) => (
              <button
                type="button"
                key={chip}
                disabled={loading}
                onClick={() => {
                  if (onQuickPromptClick) onQuickPromptClick(chip);
                  handleSend(chip);
                }}
                style={{
                  background: colors.surfaceSubtle,
                  border: `1px solid ${colors.borderSubtle}`,
                  borderRadius: radius.md,
                  padding: '12px 14px',
                  textAlign: 'left',
                  color: colors.textSecondary,
                  fontSize: 13,
                  fontWeight: 650,
                  fontFamily: 'sans-serif',
                  cursor: loading ? 'default' : 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  opacity: loading ? 0.6 : 1,
                }}
              >
                <span>{chip}</span>
                <span style={{ color: colors.textMuted, fontSize: 14 }}>›</span>
              </button>
            ))}
          </div>
          {!showAllPrompts && promptChips.length > 4 && (
            <TextButton onClick={() => setShowAllPrompts(true)} color={colors.textMuted} style={{ alignSelf: 'flex-start' }}>
              Show more →
            </TextButton>
          )}
        </div>
      )}

      {!hasConversationStarted && recentQuestions.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xs }}>
          <span style={typography.sectionEyebrow}>Recent</span>
          {recentQuestions.map((question, index) => (
            <button key={`${question.text}-${index}`} type="button" disabled={loading} onClick={() => handleSend(question.text)} style={{ background: 'transparent', border: 'none', color: colors.textFaint, fontSize: 12, textAlign: 'left', padding: '2px 0', cursor: loading ? 'default' : 'pointer' }}>
              {question.text}
            </button>
          ))}
        </div>
      )}

      {/* AURA-ASK-FIX-01 -- the composer stays on screen on mobile: sticky
        * above the fixed navigation dock (and its safe-area inset), or above
        * the on-screen keyboard while it is open. */}
      <div
        data-ask-composer=""
        style={{
          position: 'sticky',
          bottom: keyboardInset > 0 ? keyboardInset + 8 : 'calc(76px + env(safe-area-inset-bottom, 0px))',
          zIndex: 2,
          boxShadow: '0 0 0 8px var(--as-bg, #0b0f2e)',
          display: 'flex',
          alignItems: 'center',
          minHeight: 52,
          // Opaque: the same subtle tint over the page background, so the
          // transcript never shows through the sticky composer.
          background: `linear-gradient(${colors.surfaceSubtle}, ${colors.surfaceSubtle}), var(--as-bg, #0b0f2e)`,
          border: `1px solid ${isInputFocused ? colors.borderFocus : colors.borderSubtle}`,
          borderRadius: radius.pill,
          padding: '6px 6px 6px 16px',
          marginTop: spacing.xs,
          boxSizing: 'border-box',
        }}
      >
        <input
          type="text"
          placeholder="Ask Aura anything..."
          value={input}
          disabled={loading}
          onFocus={() => setIsInputFocused(true)}
          onBlur={() => setIsInputFocused(false)}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && handleSend()}
          enterKeyHint="send"
          aria-label="Message Ask Aura"
          // 16px: iOS Safari/Chrome zoom the page on focus for smaller inputs.
          style={{ background: 'none', border: 'none', color: colors.textPrimary, fontSize: 16, fontFamily: 'sans-serif', outline: 'none', flex: 1, minWidth: 0 }}
        />
        <button
          type="button"
          onClick={() => handleSend()}
          disabled={!canSendInput}
          aria-label="Send message"
          style={{
            background: colors.positive,
            border: 'none',
            borderRadius: radius.pill,
            width: 38,
            height: 38,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: canSendInput ? 'pointer' : 'default',
            color: colors.textInverse,
            fontWeight: 700,
            fontSize: 16,
            opacity: canSendInput ? 1 : 0.5,
          }}
        >
          ↑
        </button>
      </div>
    </div>
  );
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

function bubbleStyle(sender: 'user' | 'aura'): React.CSSProperties {
  return {
    alignSelf: sender === 'user' ? 'flex-end' : 'flex-start',
    background: sender === 'user' ? colors.positive : 'rgba(30, 41, 59, 0.7)',
    color: sender === 'user' ? colors.textInverse : colors.textPrimary,
    padding: '10px 14px',
    borderRadius: 12,
    fontSize: 13,
    maxWidth: '90%',
    lineHeight: 1.4,
    fontWeight: sender === 'user' ? 650 : 400,
    border: sender === 'aura' ? '1px solid rgba(255, 255, 255, 0.05)' : 'none',
  };
}

type AskAuraActionState = 'saving' | 'done' | 'error' | 'unconfirmed';

function actionButtonStyle(state: AskAuraActionState | undefined): React.CSSProperties {
  return {
    border: `1px solid ${state === 'done' ? 'rgba(74, 222, 128, 0.4)' : 'rgba(56, 189, 248, 0.3)'}`,
    borderRadius: radius.pill,
    background: state === 'done' ? colors.positiveSoft : 'transparent',
    color: state === 'done' ? colors.positive : colors.info,
    fontSize: 11,
    fontWeight: 800,
    padding: '5px 10px',
    cursor: state === 'saving' || state === 'done' ? 'default' : 'pointer',
    opacity: state === 'saving' ? 0.65 : 1,
  };
}

// ============================================================
// Card renderers -- one small function per AskAuraCardType (brief section
// 17). Restrained styling matching the existing bubble aesthetic; no new
// visual language introduced.
// ============================================================

function AskAuraCardView({ card, onQuickReply }: { card: AskAuraCard; onQuickReply?: (text: string) => void }) {
  if (card.type === 'ACTIVITY_OPTIONS') {
    const options = (card.options as Array<{ id: string; icon?: string; title: string; description?: string }>) ?? [];
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 9 }}>
        {options.map((opt) => (
          <div key={opt.id}>
            <div style={{ fontSize: 12, color: colors.textSecondary }}>
              {opt.icon ? `${opt.icon} ` : ''}{opt.title}
            </div>
            {/* Ask Aura GOOD_RIGHT_NOW Personalized Hybrid V1 -- the
              * canonical description text (general Panchang summary, plus
              * the owner's own personalSummary when a discovery candidate
              * is personalized -- buildActivityDiscoveryDescription() in
              * actionCards.ts). Rendered exactly as the server already
              * generates it; never a fabricated explanation, never
              * fitScore/internal scoring details. */}
            {opt.description && (
              <div style={{ marginTop: 2, fontSize: 11, color: colors.textFaint }}>{opt.description}</div>
            )}
          </div>
        ))}
      </div>
    );
  }

  if (card.type === 'TIMING_RESULT') {
    const requested = card.requested as { startLabel: string; endLabel: string; score: number; label: string; windowLabel: string; reasons: string[] } | undefined;
    const best = card.best as typeof requested;
    const betterNearby = card.betterNearby as typeof requested;
    const results = card.results as Array<{ startLabel: string; endLabel: string; sharedScore?: number; rating?: string }> | undefined;
    const primary = best ?? requested;
    return (
      <div style={{ marginTop: 9, fontSize: 12, color: colors.textSecondary }}>
        {primary && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ color: colors.textPrimary }}>{primary.startLabel} – {primary.endLabel}</strong>
            <StatusBadge label={RESULT_LABEL_TEXT[primary.label as TimingCandidateLabel] ?? primary.label} tone={primary.label === 'CAUTION' ? 'caution' : 'positive'} />
          </div>
        )}
        {primary?.reasons?.[0] && <div style={{ marginTop: 4, fontSize: 11, color: colors.textFaint }}>{primary.reasons[0]}</div>}
        {betterNearby && (
          <div style={{ marginTop: 6, fontSize: 11, color: colors.textFaint }}>
            Better nearby: {betterNearby.startLabel}
          </div>
        )}
        {results && results.length > 1 && (
          <div style={{ marginTop: 6, fontSize: 11, color: colors.textFaint }}>
            {results.slice(1).map((r, i) => (
              <div key={i}>{r.startLabel} – {r.endLabel}</div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (card.type === 'FORWARD_PLAN_RESULT') {
    const best = card.best as { localDate: string; dateLabel: string; startLabel: string; endLabel: string; timingLabel: string } | undefined;
    const others = (card.others as Array<{ dateLabel: string; startLabel: string; endLabel: string; timingLabel: string }>) ?? [];
    return (
      <div style={{ marginTop: 9, fontSize: 12, color: colors.textSecondary }}>
        {best && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ color: colors.textPrimary }}>{best.dateLabel}, {best.startLabel} – {best.endLabel}</strong>
            <StatusBadge label={best.timingLabel} tone={best.timingLabel === 'CAUTION' ? 'caution' : 'positive'} />
          </div>
        )}
        {others.length > 0 && (
          <div style={{ marginTop: 6, fontSize: 11, color: colors.textFaint }}>
            {others.map((o, i) => (
              <div key={i}>{o.dateLabel}, {o.startLabel} – {o.endLabel} · {o.timingLabel}</div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (card.type === 'PANCHANG_SUMMARY') {
    const panchanga = card.panchanga as { vara: string; tithi: { name: string }; nakshatra: { name: string }; yoga: { name: string }; karana: { name: string } };
    return (
      <div style={{ marginTop: 9, fontSize: 12, color: colors.textSecondary, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 12px' }}>
        <div>Vara: {panchanga.vara}</div>
        <div>Tithi: {panchanga.tithi.name}</div>
        <div>Nakshatra: {panchanga.nakshatra.name}</div>
        <div>Yoga: {panchanga.yoga.name}</div>
        <div>Karana: {panchanga.karana.name}</div>
      </div>
    );
  }

  if (card.type === 'MUHURTHAM_RESULTS') {
    const dates = (card.dates as Array<{ date: string; rating: string; startLabel: string; endLabel: string }>) ?? [];
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 9 }}>
        {dates.map((d, i) => (
          <div key={i} style={{ fontSize: 12, color: colors.textSecondary }}>
            <strong style={{ color: colors.textPrimary }}>{d.date}</strong> · {d.startLabel}–{d.endLabel} · {d.rating}
          </div>
        ))}
      </div>
    );
  }

  // Personal Style Guidance -- three labelled layers; never a timing window or Plan action.
  if (card.type === 'STYLE_GUIDANCE') {
    const guidance = card.guidance as StyleGuidance | undefined;
    if (!guidance) return null;
    return (
      <div style={{ marginTop: 9 }}>
        <StyleGuidanceBlocks guidance={guidance} />
      </div>
    );
  }

  if (card.type === 'CLARIFICATION') {
    const options = (card.options as string[]) ?? [];
    if (options.length === 0) return null;
    return (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 9 }}>
        {options.map((opt, i) => (
          <SecondaryButton key={`${i}-${opt}`} disabled={!onQuickReply} onClick={() => onQuickReply?.(opt)} style={{ minHeight: 32, padding: '0 12px', fontSize: 11 }}>
            {opt}
          </SecondaryButton>
        ))}
      </div>
    );
  }

  return null;
}
