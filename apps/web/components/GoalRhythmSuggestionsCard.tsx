'use client';

import { useSessionOperation, useSessionState } from '../lib/sessionOperation';
import React, { useState } from 'react';
import { spacing, tokens, typography, rem } from './theme';
import { Icon } from './Icon';
import { SectionHeader, SurfaceCard, TextButton, SecondaryButton } from './ui';
import { computeGoalRhythmHomeView, resolveGoalRhythmCardActions, formatNextOccurrenceLabel, type HomeGoalRhythmSuggestion, type HomePausedGoalRhythm } from '../lib/homeGoalRhythmSuggestions';
import { goalActivityRhythmHref } from '../lib/rhythmPreferencesDraft';
import { PausedRhythmsNote } from './PausedRhythmsNote';
import { shouldOfferWeeklyReview } from '../lib/weeklyPlanReviewClient';
import { WeeklyPlanReviewModal } from './WeeklyPlanReviewModal';

/**
 * HGR1 -- Home Goal-Rhythm Integration.
 * HGR2 -- Home Goal-Rhythm Prioritization and Overflow.
 *
 * A small, clearly SEPARATE card -- never woven into the astrology-ranked
 * `HomeTimeline`/"Best For You" guidance feed, and never rendered in place
 * of it. This is a factual weekly-progress nudge, not a competing
 * recommendation engine: it carries no priority/urgency score of its own
 * and cannot displace anything already ranked by `buildPersonalDailyGuidance`.
 * Cross-surface duplicate suppression against that feed happens one level
 * up, in HomeDashboard.tsx (HGR2 section 6) -- `suggestions` here is
 * already deduplicated by the time it reaches this component.
 *
 * HGR2 caps the default view at `GOAL_RHYTHM_VISIBLE_CAP` (3) cards via
 * `computeGoalRhythmHomeView` (homeGoalRhythmSuggestions.ts -- see its own
 * module doc comment for the deterministic, non-urgency prioritization
 * rule). The underlying eligible set is never truncated: "View all"
 * expands to show every remaining eligible suggestion in full, and
 * "Show less" collapses back -- purely local UI state, never persisted.
 *
 * Tapping "Plan it" hands off to the EXISTING Plan My Day flow via the
 * SAME `?fromGoal=&activities=` query contract `GoalDetailClient.tsx`'s
 * own `handlePlanWithAura` already uses -- never a new scheduling or
 * acceptance path, and the user still explicitly confirms inside Plan My
 * Day (this component commits nothing on its own). This is identical for
 * a visible-by-default card and an overflow ("View all") card -- the same
 * render path, same `planHandoff`, no identity weakening either way.
 *
 * "Not now" is a NON-DESTRUCTIVE, purely local/client-side dismissal
 * (parent-held `dismissedIds`) -- it never calls any API, never touches
 * the weekly target, and never marks anything completed/skipped. It
 * lasts ONLY for the current mounted Home view: HomeDashboard.tsx resets
 * it on a local-day rollover, but in practice it also resets on any
 * ordinary remount (a tab switch, a refresh, navigating to Plan My Day
 * and back) -- this is a SESSION/mount-scoped convenience, never a
 * day-persistent guarantee, and must never be described as the latter.
 * Dismissing a visible card automatically promotes the next-ranked
 * overflow suggestion into its place (computeGoalRhythmHomeView's own
 * filter-then-split order makes this automatic, not a separate feature).
 * True "skip this occurrence" or "skip the remaining weekly target"
 * semantics do not yet exist for a GoalActivity that has no
 * PlannedActivity at all (homeMissedRecovery.ts's own Skip only ever
 * targets an already-missed, already-scheduled plan) -- deliberately
 * deferred, not built here; see this PR's own delivery report for the
 * exact product decision needed.
 *
 * HGR3-C2 -- for a GoalActivity with MORE than one remaining session this
 * week (`shouldOfferWeeklyReview`, weeklyPlanReviewClient.ts), the single
 * "Plan it" action above is replaced by a primary "Plan remaining N" (opens
 * `WeeklyPlanReviewModal`, the new weekly review/accept flow) and a
 * secondary "Just today" that preserves the EXACT pre-existing
 * `navigateToPlanDay` behavior and identity, byte-for-byte unchanged. With
 * exactly ONE remaining session, this card deliberately keeps the
 * single-action "Plan it" exactly as it already was -- a one-row weekly
 * review would be barely distinguishable from today's single-day flow and
 * would only add a tap, not remove one.
 */
/** One primary action with "More" beside it (below it when narrow); the other actions open underneath. */
function RhythmActions({ title, primary, children }: { title: string; primary: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useSessionState(false);
  return (
    <div data-rhythm-more style={{ width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.md }}>
        {primary}
        <TextButton onClick={() => setOpen((value) => !value)} aria-expanded={open} ariaLabel={`More for ${title}`} color={tokens.textSecondary} style={{ minHeight: 44, padding: '0 4px' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>More<span aria-hidden="true" style={{ display: 'inline-flex', transform: open ? 'rotate(180deg)' : undefined }}><Icon name="chevronDown" size={16} /></span></span>
        </TextButton>
      </div>
      <div hidden={!open} style={{ display: open ? 'flex' : 'none', flexWrap: 'wrap', columnGap: spacing.lg }}>{children}</div>
    </div>
  );
}

export function GoalRhythmSuggestionsCard({
  suggestions,
  dismissedIds,
  onDismiss,
  timezone,
  onWeeklyReviewClosed,
  pausedRhythms = [],
}: {
  suggestions: readonly HomeGoalRhythmSuggestion[];
  dismissedIds: ReadonlySet<string>;
  onDismiss: (goalActivityId: string) => void;
  timezone: string;
  /** AURA-HPG-FIX-01 (V1-09) -- lets Home refresh counts after the review. */
  onWeeklyReviewClosed?: () => void;
  /** AURA-MR2 -- paused rhythms, shown as paused (never suggested). */
  pausedRhythms?: readonly HomePausedGoalRhythm[];
}) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  const [expanded, setExpanded] = useSessionState(false);
  const [reviewing, setReviewing] = useSessionState<{ goalActivityId: string; week: 'CURRENT' | 'NEXT' } | null>(null);
  const reviewingGoalActivityId = reviewing?.goalActivityId ?? null;
  const { visible, overflow } = computeGoalRhythmHomeView(suggestions, dismissedIds);
  if (visible.length === 0 && pausedRhythms.length === 0) return null;
  const shown = expanded ? [...visible, ...overflow] : visible;
  const reviewingSuggestion = shown.find((s) => s.goalActivityId === reviewingGoalActivityId) ?? suggestions.find((s) => s.goalActivityId === reviewingGoalActivityId);

  return (
    <div style={{ marginBottom: spacing.lg }}>
      <SectionHeader label="Your rhythm this week" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
        {shown.map((suggestion) => {
          // Mirrors GoalDetailClient.tsx's own handlePlanWithAura verbatim:
          // same two query params, same plain navigation, no new transport.
          // Identical for a visible-by-default and an overflow suggestion.
          const navigateToPlanDay = () => {
            const params = new URLSearchParams({ fromGoal: suggestion.planHandoff.fromGoal, activities: suggestion.planHandoff.activities });
            sessionOp.navigate(`/plan-day?${params.toString()}`);
          };
          // AURA-HPG-FIX-01 (V1-05) -- withhold the today handoff when today's
          // once-per-day session already exists (it would only be refused).
          const actions = resolveGoalRhythmCardActions(suggestion, shouldOfferWeeklyReview(suggestion.remainingThisWeek));
          return (
            <SurfaceCard key={suggestion.goalActivityId}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' }}>
                <div style={{ width: '100%' }}>
                  <h3 style={{ ...typography.bodyStrong, fontSize: rem(16), color: tokens.textPrimary }}>{suggestion.title}</h3>
                  <div style={{ ...typography.meta, fontSize: rem(13), color: tokens.textSecondary, marginTop: 2 }}>{suggestion.progressLabel}</div>
                  {/* The same fact as the line above: how much of this week's target is already done or planned. */}
                  <div aria-hidden="true" data-rhythm-progress style={{ height: 4, margin: `${spacing.sm}px 0`, borderRadius: 2, background: tokens.neutralSoft, overflow: 'hidden' }}>
                    <div style={{ width: `${Math.round(Math.max(0, Math.min(1, (suggestion.targetPerWeek - suggestion.remainingThisWeek) / Math.max(1, suggestion.targetPerWeek))) * 100)}%`, height: '100%', background: tokens.accent }} />
                  </div>
                  {actions.scheduledTodayNote && (
                    <div style={{ ...typography.meta, fontSize: rem(13), color: tokens.textMuted, marginTop: 2 }}>{actions.scheduledTodayNote}</div>
                  )}
                  {suggestion.nextOccurrence && (
                    <div style={{ ...typography.meta, fontSize: rem(13), color: tokens.textSecondary, marginTop: 2 }}>{formatNextOccurrenceLabel(suggestion.nextOccurrence, timezone)}</div>
                  )}
                </div>
                {/* AURA-UX-02-I2 -- one primary action; everything else is one tap away. */}
                <RhythmActions
                  title={suggestion.title}
                  primary={(
                    <SecondaryButton
                      onClick={actions.weeklyReview ? () => setReviewing({ goalActivityId: suggestion.goalActivityId, week: actions.primaryWeek ?? 'CURRENT' }) : navigateToPlanDay}
                      style={{ minHeight: 44, padding: '0 14px' }}
                    >
                      {actions.primaryLabel}
                    </SecondaryButton>
                  )}
                >
                    {actions.todayHandoff === 'JUST_TODAY' && (
                      <TextButton onClick={navigateToPlanDay} style={{ minHeight: 44, padding: 0 }}>Plan one today</TextButton>
                    )}
                    {actions.offerNextWeek && (
                      <TextButton onClick={() => setReviewing({ goalActivityId: suggestion.goalActivityId, week: 'NEXT' })} style={{ minHeight: 44, padding: 0 }}>
                        Plan next week
                      </TextButton>
                    )}
                    {/* AURA-MR3 -- days, time, length and pause live on the goal activity. */}
                    <TextButton onClick={() => { sessionOp.navigate(goalActivityRhythmHref(suggestion.goalId, suggestion.goalActivityId)); }} style={{ minHeight: 44, padding: 0 }}>
                      Edit rhythm
                    </TextButton>
                    <TextButton onClick={() => onDismiss(suggestion.goalActivityId)} color={tokens.textMuted} style={{ minHeight: 44, padding: 0 }}>
                      Not now
                    </TextButton>
                </RhythmActions>
              </div>
            </SurfaceCard>
          );
        })}
      </div>
      {overflow.length > 0 && (
        <TextButton
          onClick={() => setExpanded((current) => !current)}
          aria-expanded={expanded}
          style={{ minHeight: 44, padding: '0 8px', marginTop: spacing.xs }}
        >
          {expanded ? 'Show less' : `View all (+${overflow.length} more)`}
        </TextButton>
      )}
      {pausedRhythms.length > 0 && <PausedRhythmsNote pausedRhythms={pausedRhythms} timezone={timezone} />}
      {reviewingSuggestion && reviewing && (
        <WeeklyPlanReviewModal
          week={reviewing.week}
          goalActivityId={reviewingSuggestion.goalActivityId}
          activityTitleFallback={reviewingSuggestion.title}
          timezone={timezone}
          onClose={() => {
            setReviewing(null);
            // The review may have accepted sessions; refresh so the counts
            // and actions reflect the new planning state immediately.
            onWeeklyReviewClosed?.();
          }}
        />
      )}
    </div>
  );
}
