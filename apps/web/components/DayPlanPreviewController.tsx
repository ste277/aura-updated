'use client';

import { useSessionFetch, useSessionState } from '../lib/sessionOperation';
import React, { useRef, useState } from 'react';
import type { ConstructDayPreview } from '../lib/dayConstructorOrchestrator';
import type { ProposedItem } from '../lib/dayConstructor';
import { acceptConstructedDay, type PersistedPlanSummary, type GoalActivityLink, type CaptureLink } from '../lib/acceptConstructedDay';
import { classifyAcceptanceUiState, resolveClientRequestId, computePreviewIdentityKey, shouldSubmitAcceptance, hasSubmittableProposal, type ClientRequestIdCache, type DayPlanAcceptanceUiState } from '../lib/dayPlanAcceptancePresentation';
import { applyUpdatedProposedItem } from '../lib/dayPlanPreviewItemEditing';
import { generateClientRequestId } from '../lib/clientId';
import type { UpdatedPreviewItem } from '../lib/dayConstructorPreviewItemClient';
import { DayPlanPreview } from './DayPlanPreview';
import { EditProposedItemTimeModal } from './EditProposedItemTimeModal';

/**
 * Day Constructor V1 -- PR E3. The OWNING controller for a reviewed
 * `ConstructDayPreview`'s confirmation/save lifecycle (this ticket's own
 * section 21). `DayPlanPreview` itself stays a plain presentational
 * component (PR D, unmodified in spirit -- only extended with the
 * optional `actionState`/`onRetry`/`onReviewAgain` props this controller
 * drives); this file owns everything PR D deliberately left inert:
 *
 *   - the acceptance-level `clientRequestId`'s own lifecycle
 *   - the actual `POST /api/day-constructor/accept` network call
 *   - loading/result state
 *   - double-submission guarding
 *   - retry (same id) vs. review-again (fresh preview) semantics
 *
 * CORE INVARIANT (this ticket's own section 1): the UI requests the
 * change; the server decides whether the reviewed change is still safe.
 * This file never reconstructs the proposal, never re-runs timing
 * search, never reaches any other plan-creation route, and never
 * persists anything itself -- `acceptConstructedDay` (acceptConstructedDay.ts)
 * is the only network call this file ever makes.
 *
 * No live mount point exists yet for this experience (confirmed by
 * audit: no route anywhere calls `orchestrateConstructDay`, and
 * `DayPlanPreview` itself had zero existing callers before this PR) --
 * this component is deliberately self-contained and reusable, exposing
 * `onSaved`/`onDiscard`/`onRefreshRequested` for whichever future
 * experience actually produces a preview to show. Wiring THAT entry
 * point is out of this PR's own scope (this ticket's own section 32: "No
 * Home IA redesign").
 */
export interface DayPlanPreviewControllerProps {
  preview: ConstructDayPreview;
  onDiscard?: () => void;
  /** Fires after a genuine SAVED or an ALREADY_ACCEPTED replay (this
   * ticket's own section 12: identical UI treatment) -- the owning
   * experience's own hook to refresh whatever Plan-backed view it shows
   * next (this repository's own established convention, e.g.
   * `DayBuilderCard`'s own `onCreated`/`refreshAfterCreate` -- never a
   * `router.refresh()`, which nothing in this codebase currently uses). */
  onSaved?: (plans: PersistedPlanSummary[]) => void;
  /** Fires when the reviewed proposal is no longer safe to save
   * (REJECTED or IDEMPOTENCY_CONFLICT) and the user asks to see an
   * updated one ("Review again"). This file never reconstructs the day
   * itself (this ticket's own section 20) -- the owning experience is
   * responsible for calling the existing Day Constructor orchestration
   * entry point and handing this controller a NEW preview. */
  onRefreshRequested?: () => void;
  /** Goals -> Planning Integration V1 PR C -- an opaque pass-through to
   * `acceptConstructedDay`'s own optional third argument (this ticket's
   * own section 20/26). This controller does not compute/inspect this
   * array itself -- it never knows which rows carry Goal provenance,
   * matching its own established boundary of "never reconstructs the
   * proposal." The owning experience (PlanDayClient.tsx) is the only
   * place that has both `rows` and `preview` in scope to build it. */
  goalActivityLinks?: readonly GoalActivityLink[];
  /** Quick Capture V1 PR B -- same opaque pass-through, for Capture provenance. */
  captureLinks?: readonly CaptureLink[];
  /** Plan My Day -- single-item time editing. This controller's own
   * network-call/state-ownership boundary (this file's own doc comment
   * above) extends to the preview-item re-sign call, but NOT to `preview`
   * itself -- `preview` is owned by whichever experience actually holds
   * the `useState` (today, PlanDayClient.tsx). When a re-sign succeeds,
   * this controller computes the replacement preview
   * (`applyUpdatedProposedItem`) and hands it up through this callback
   * rather than holding its own shadow copy of `preview` that could drift
   * from the parent's. Omitted, the time-editing UI simply never renders
   * (the "tap time" affordance itself is gated on this prop, see below). */
  onPreviewReplaced?: (nextPreview: ConstructDayPreview) => void;
  /** P0 fix -- Preview Lifecycle and Async Race. A monotonic counter owned
   * by `PlanDayClient.tsx` (the actual owner of `preview` state), bumped
   * on EVERY preview-replacing transition: Discard (-> null), Review
   * again/Regenerate (-> a fresh preview), and a successful item-time edit
   * itself. Reading `.current` at apply-time (never a snapshotted number)
   * is what lets this controller detect that the preview it captured this
   * generation against, when the edit STARTED, has since been superseded
   * by one of those other transitions -- even though the modal's own
   * dismissal is now correctly guarded (EditProposedItemTimeModal.tsx),
   * per this ticket's own "do not rely on the modal-dismissal fix alone."
   * Reuses the exact `requestGenerationRef`/`bumpRequestGeneration()`
   * shape already shipped for the SAME class of problem in
   * PlanWithAuraView.tsx -- not a new invention. */
  previewGenerationRef?: React.RefObject<number>;
}

export function DayPlanPreviewController({ preview, onDiscard, onSaved, onRefreshRequested, goalActivityLinks, captureLinks, onPreviewReplaced, previewGenerationRef }: DayPlanPreviewControllerProps) {
  // I2-R9: requests bound to this component's originating session operation.
  const apiFetch = useSessionFetch();
  const [actionState, setActionState] = useSessionState<DayPlanAcceptanceUiState>({ kind: 'IDLE' });
  // Plan My Day -- single-item time editing. At most ONE item is ever
  // being edited at a time (the modal is exclusive -- this ticket's own
  // section 6 "handle multiple edits safely" is satisfied by the modal's
  // own full-screen overlay: Discard/Continue/Review-again/every other
  // ProposedItemRow's own time are all behind it and unreachable while
  // `editingItem` is set, so no second edit or acceptance submission can
  // ever start concurrently with this one).
  //
  // P0 fix -- the generation this edit's request was captured against
  // (`previewGenerationRef.current` AT THE MOMENT the modal opens) travels
  // alongside the item being edited, so `onApply` below can tell whether
  // the preview has since been replaced out from under this in-flight
  // request -- without that pairing, `onApply`'s own closure would only
  // ever see the `preview`/generation values from the render that created
  // it, which is exactly the stale-closure bug this ticket fixes.
  const [editing, setEditing] = useSessionState<{ item: ProposedItem; generation: number } | null>(null);
  // Preview IDENTITY, not object reference (pre-commit review hardening --
  // see dayPlanAcceptancePresentation.ts's own doc comment on
  // `computePreviewIdentityKey` for the full rationale/field selection).
  // A deep-equal preview rebuilt as a new object (e.g. a retry that
  // happens to re-run the same orchestration) resolves to the SAME
  // identity key, so it reuses the same `clientRequestId` and keeps
  // whatever result state is already showing -- only an ACCEPTANCE-
  // RELEVANT change (a different window, a moved/retitled/re-typed item,
  // an added/removed item) counts as "genuinely new."
  const identityKey = computePreviewIdentityKey(preview);
  // Derived-during-render cache (React's own documented pattern for
  // adjusting state from a changed input without an extra Effect-driven
  // render) -- `resolveClientRequestId` is the pure decision; this ref
  // only holds its own last result.
  const requestIdCacheRef = useRef<ClientRequestIdCache | null>(null);
  requestIdCacheRef.current = resolveClientRequestId(requestIdCacheRef.current, identityKey, generateClientRequestId);
  const clientRequestId = requestIdCacheRef.current.clientRequestId;
  // A genuinely new identity also resets any STALE/FAILED/SAVED state left
  // over from a previous proposal -- never shows "Your day is planned"
  // (or a stale rejection message) for a proposal the user hasn't acted
  // on yet.
  const lastIdentityKeyRef = useRef(identityKey);
  if (lastIdentityKeyRef.current !== identityKey) {
    lastIdentityKeyRef.current = identityKey;
    if (actionState.kind !== 'IDLE') setActionState({ kind: 'IDLE' });
  }

  const submit = async () => {
    if (!shouldSubmitAcceptance(actionState)) return; // double-submit guard (this ticket's own section 9) -- ignored, not queued.
    if (!hasSubmittableProposal(preview)) return; // this ticket's own section 23 -- zero proposed items never POSTs, defense-in-depth alongside DayPlanPreview's own disabled Continue button.
    setActionState({ kind: 'SAVING' });
    const result = await acceptConstructedDay(preview, clientRequestId, goalActivityLinks, captureLinks, apiFetch);
    const nextState = classifyAcceptanceUiState(result);
    setActionState(nextState);
    if (nextState.kind === 'SAVED') {
      const plans = result.status === 'SAVED' || result.status === 'ALREADY_ACCEPTED' ? result.plans : [];
      onSaved?.(plans);
    }
  };

  // Plan My Day -- single-item time editing. Never offered while a save
  // is in flight or already complete (this ticket's own section 8,
  // "preserve existing controls" -- mutating a proposed item's time after
  // SAVING has started, or after SAVED, would be meaningless and
  // confusing: SAVING's request is already in flight against the OLD
  // items, and SAVED has nothing left to edit). STALE/FAILED are
  // deliberately NOT blocked here -- editing the conflicting item's own
  // time is itself a targeted way to resolve exactly that state, and
  // doing so naturally resets `actionState` back to IDLE via the
  // identity-key check above, the same way "Review again" already does.
  const editingAllowed = onPreviewReplaced && actionState.kind !== 'SAVING' && actionState.kind !== 'SAVED';

  return (
    <>
      <DayPlanPreview
        preview={preview}
        onContinue={submit}
        onDiscard={onDiscard}
        actionState={actionState}
        onRetry={submit}
        onReviewAgain={onRefreshRequested}
        onEditItem={editingAllowed ? (item) => setEditing({ item, generation: previewGenerationRef?.current ?? 0 }) : undefined}
      />
      {editing && onPreviewReplaced && (
        <EditProposedItemTimeModal
          item={editing.item}
          window={preview.constructionWindow}
          timezone={preview.timezone}
          onApply={(updatedItem: UpdatedPreviewItem) => {
            setEditing(null);
            // P0 fix -- discard silently (never surface an error; the
            // user already moved on from this specific edit) if ANYTHING
            // has replaced the preview since this edit's request started:
            // Discard (-> null), Review again/Regenerate (-> a fresh
            // preview), or another edit's own apply. Checked against the
            // LIVE ref, not a value this closure captured, which is
            // exactly what makes this guard immune to the stale-closure
            // problem (this closure itself, and the `preview` it closes
            // over, can be arbitrarily stale by the time this fires --
            // that's the whole bug this fix closes).
            if (!previewGenerationRef || previewGenerationRef.current !== editing.generation) return;
            // Generation unchanged implies `preview` (this closure's own
            // capture) is still the SAME object PlanDayClient currently
            // holds -- nothing that would have changed it could happen
            // without also bumping the generation (every setPreview call
            // in PlanDayClient is paired with a bump). So the targeted
            // item is still exactly where this edit found it;
            // applyUpdatedProposedItem's own defensive intentId lookup
            // covers the (should-never-happen) alternative.
            onPreviewReplaced(applyUpdatedProposedItem(preview, updatedItem));
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}
