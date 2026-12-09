/**
 * UX-P1-A -- the Ask Aura conversation, held ABOVE the Ask view so it survives navigating to another tab and back.
 *
 * Ownership and isolation:
 * - page.tsx's HomeApp owns one AskConversation in useSessionState. HomeApp is keyed by the session generation, so
 *   a sign-out, an account change or a re-authentication discards the whole conversation (owner D-1: memory only,
 *   session-bound; never written to localStorage / sessionStorage; a page reload starts a new one).
 * - Every asynchronous result is applied through applyToConversation(id, ...): it lands only if the SAME
 *   conversation is still current. A response from before "New conversation" never populates the new one, and
 *   the session-guarded setter drops anything from an ended session.
 * - "New conversation" never cancels a write that was already sent: the request runs to its own outcome (Plan is
 *   refreshed as before). The new conversation only notes that a save from the previous one is still settling.
 *
 * Structured responses (intent, cards, actions) are kept as they arrive, so future card types render in the
 * thread without any change here. Framework-free so it is directly testable.
 */

export interface AskAuraResponseLike {
  intent: string;
  message: string;
  /** Structured cards and actions are kept exactly as received; only these fields are relied on here. */
  cards?: ReadonlyArray<{ type: string }>;
  actions?: ReadonlyArray<{ type: string; label: string }>;
  context?: Record<string, unknown>;
}

/** Why a question got no answer. Only read-only questions are ever retried (never a write). */
export type AskFailure = 'signed_out' | 'offline' | 'server' | 'busy' | 'rejected';

/**
 * Review R3 (#443): the longest question /api/ask-aura accepts (route.ts rejects a trimmed prompt longer than this
 * with 400). A longer question is never sent: the composer keeps it for editing and says why.
 */
export const ASK_MAX_QUESTION_LENGTH = 400;

export function questionTooLongMessage(length: number): string {
  return `Questions can be up to ${ASK_MAX_QUESTION_LENGTH} characters. This one has ${length}. Please shorten it and send it again.`;
}

export type AskMessage =
  | { sender: 'user'; text: string }
  | { sender: 'aura'; response: AskAuraResponseLike; failure?: AskFailure; retryText?: string };

export type AskActionState = 'saving' | 'done' | 'error' | 'unconfirmed';

export interface AskConversation {
  /** Conversation generation: bumped by "New conversation". */
  readonly id: number;
  readonly messages: readonly AskMessage[];
  readonly previousContext?: Record<string, unknown>;
  /** A question from THIS conversation is awaiting its answer. */
  readonly loading: boolean;
  readonly actionState: Readonly<Record<string, AskActionState>>;
  readonly actionNotice: Readonly<Record<string, string>>;
  /** Writes sent from this conversation that have not settled yet. */
  readonly pendingWrites: number;
  /** Unsettled writes from earlier conversations, by conversation id (shown as a note, never cancelled). */
  readonly carriedWrites: Readonly<Record<number, number>>;
  /** #443 review N3: a save from an earlier conversation settled without a confirmed success. */
  readonly carriedNotice?: string;
}

export const CARRIED_SAVE_NOT_CONFIRMED =
  'Something you saved in your previous conversation may not have been saved. Check Plan or your Moments before trying it again.';
export const CARRIED_SAVE_PENDING = 'Something you saved in your previous conversation is still being saved. It will appear once it’s confirmed.';

export function emptyAskConversation(id = 1): AskConversation {
  return { id, messages: [], loading: false, actionState: {}, actionNotice: {}, pendingWrites: 0, carriedWrites: {} };
}

/** "New conversation": a fresh thread with the next id. Unsettled writes are carried as a note, not cancelled. */
export function startNewAskConversation(prev: AskConversation): AskConversation {
  const carried: Record<number, number> = {};
  for (const [k, v] of Object.entries(prev.carriedWrites)) if (v > 0) carried[Number(k)] = v;
  if (prev.pendingWrites > 0) carried[prev.id] = prev.pendingWrites;
  return { ...emptyAskConversation(prev.id + 1), carriedWrites: carried };
}

/** Applies `update` only while conversation `id` is still the current one; otherwise returns `current` unchanged. */
export function applyToConversation(current: AskConversation, id: number, update: (c: AskConversation) => AskConversation): AskConversation {
  return current.id === id ? update(current) : current;
}

/**
 * A write from conversation `fromId` has settled. `confirmed` is true only for a confirmed success. In its own
 * conversation the outcome is already shown on the action; for a write carried from an earlier conversation, a
 * non-confirmed outcome leaves a note (#443 review N3) instead of silently clearing.
 */
export function settleWrite(current: AskConversation, fromId: number, confirmed = true): AskConversation {
  if (current.id === fromId) return { ...current, pendingWrites: Math.max(0, current.pendingWrites - 1) };
  const n = current.carriedWrites[fromId];
  if (!n) return current;
  return {
    ...current,
    carriedWrites: { ...current.carriedWrites, [fromId]: Math.max(0, n - 1) },
    ...(confirmed ? {} : { carriedNotice: CARRIED_SAVE_NOT_CONFIRMED }),
  };
}

export function carriedWriteCount(c: AskConversation): number {
  return Object.values(c.carriedWrites).reduce((a, b) => a + b, 0);
}

/**
 * Classifies a failed question. Duck-typed on the session layer's error names (lib/apiTransport.ts) so this module
 * stays framework-free:
 * - SessionNotDispatchedError 'session_ended'      -> signed_out (never sent; sign in again)
 * - SessionNotDispatchedError 'transition'         -> busy (signing in/out in progress; try again in a moment)
 * - SessionNotDispatchedError 'unverified'         -> offline (session could not be verified; usually connectivity)
 * - SessionOutcomeUnconfirmedError                 -> signed_out (the session ended while the question was out)
 * - anything else thrown (network)                 -> offline
 * An HTTP status is classified by classifyAskStatus.
 */
export function classifyAskError(err: unknown): AskFailure {
  const e = (err ?? {}) as { name?: unknown; reason?: unknown };
  if (e.name === 'SessionNotDispatchedError') {
    if (e.reason === 'session_ended') return 'signed_out';
    if (e.reason === 'transition') return 'busy';
    return 'offline';
  }
  if (e.name === 'SessionOutcomeUnconfirmedError' || e.name === 'SessionFencedError') return 'signed_out';
  return 'offline';
}

export function classifyAskStatus(status: number): AskFailure {
  if (status === 401 || status === 403) return 'signed_out';
  if (status === 429 || status === 503) return 'busy';
  // Review R3: the request itself was refused; asking again unchanged cannot succeed.
  if (status === 400 || status === 413 || status === 422) return 'rejected';
  return 'server';
}

export const ASK_FAILURE_MESSAGES: Readonly<Record<AskFailure, string>> = Object.freeze({
  signed_out: 'You’re signed out, so I couldn’t answer that. Sign in to continue.',
  offline: 'I couldn’t reach Aura. Check your connection; your question is still here.',
  server: 'Aura had a problem answering that. Nothing was changed.',
  busy: 'Aura is busy for a moment. Nothing was changed.',
  // R3 delta review F5: no promise about the message box (the question is restored only when that is safe).
  rejected: 'Aura couldn’t use that question as written. Please edit it and send it again.',
});

/** The thread entry for a question that got no answer. Asking again is offered only where it can help. */
export function failureMessage(failure: AskFailure, question: string): AskMessage {
  return {
    sender: 'aura',
    failure,
    response: { intent: 'UNKNOWN', message: ASK_FAILURE_MESSAGES[failure] },
    // Review R3: no retry where asking the same question again cannot help (signed out; refused as written).
    ...(failure === 'signed_out' || failure === 'rejected' ? {} : { retryText: question }),
  };
}

/** The basis line under a timing card ("For Chennai · Tue 8 Dec"). Empty when nothing reliable is known. */
export function timingBasisLine(cityName: string | undefined, startIso: unknown, timezone: string | undefined): string {
  const parts: string[] = [];
  if (cityName && cityName.trim()) parts.push(`For ${cityName.trim()}`);
  if (typeof startIso === 'string' && timezone) {
    const d = new Date(startIso);
    if (!Number.isNaN(d.getTime())) {
      try {
        parts.push(new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: timezone }).format(d));
      } catch {
        // An invalid timezone: show the city only.
      }
    }
  }
  return parts.join(' · ');
}
