'use client';

import React from 'react';
import { useSessionOperation, useSessionState } from '../lib/sessionOperation';
import { computeGoalRhythmHomeView, type HomeGoalRhythmSuggestion, type HomePausedGoalRhythm } from '../lib/homeGoalRhythmSuggestions';
import { LoadingBlock } from './Skeleton';
import { GoalRhythmSuggestionsCard } from './GoalRhythmSuggestionsCard';
import { spacing, typography } from './theme';
import { BackLink, EmptyState, PageHeader, SurfaceCard, PrimaryButton, TextButton, SectionHeader } from './ui';

/**
 * AURA-UX-02-I2 -- You -> My Rhythm. "Your rhythm this week" moved here from
 * Home, with the same data (page.tsx's goal-rhythm read model), the same card
 * (GoalRhythmSuggestionsCard: suggestions, paused rhythms, weekly review) and
 * the same session-scoped "Not now" dismissal. Home's de-duplication against
 * its own guidance feed is not applied here: that feed is not on this screen,
 * so nothing is shown twice.
 */
export function MyRhythmView({
  suggestions,
  pausedRhythms,
  timezone,
  onBack,
  backLabel = 'You',
  onWeeklyReviewClosed,
  status = 'loaded',
  onRetry,
}: {
  suggestions: readonly HomeGoalRhythmSuggestion[];
  pausedRhythms: readonly HomePausedGoalRhythm[];
  timezone: string;
  onBack: () => void;
  backLabel?: string;
  onWeeklyReviewClosed?: () => void;
  /** The rhythm read's own state: only a successful read may say "no rhythms". */
  status?: 'loading' | 'loaded' | 'error';
  onRetry?: () => void;
}) {
  // Same bare navigation You -> Goals already uses (never a new page.tsx tab).
  const sessionOp = useSessionOperation();
  // Session-scoped, never persisted, never an API call (HGR1 semantics).
  const [dismissedIds, setDismissedIds] = useSessionState<ReadonlySet<string>>(new Set());
  const hasRhythm = suggestions.length > 0 || pausedRhythms.length > 0;
  // "Not now" on everything hides the card entirely; say so and offer the way back.
  const allDismissed = suggestions.length > 0 && pausedRhythms.length === 0 && computeGoalRhythmHomeView(suggestions, dismissedIds).visible.length === 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl }}>
      <BackLink label={backLabel} onClick={onBack} />
      <PageHeader title="My Rhythm" />
      {allDismissed ? (
        <SurfaceCard>
          <EmptyState
            title="All set for now"
            description="You put this week's rhythms aside for this session."
            action={<TextButton onClick={() => setDismissedIds(new Set())} style={{ minHeight: 44 }}>Show them again</TextButton>}
          />
        </SurfaceCard>
      ) : !hasRhythm && status === 'loading' ? (
        <div><SectionHeader label="Your rhythm this week" /><div style={{ display: 'grid', gap: spacing.sm }}><SurfaceCard><LoadingBlock label="Loading your rhythms" lines={4} /></SurfaceCard><div aria-hidden="true"><SurfaceCard><LoadingBlock label="" lines={4} /></SurfaceCard></div></div></div>
      ) : !hasRhythm && status === 'error' ? (
        <SurfaceCard role="alert">
          <EmptyState
            title="Couldn't load your rhythms"
            description="Nothing has changed. Check your connection and try again."
            action={onRetry ? <TextButton onClick={onRetry} style={{ minHeight: 44 }}>Try again</TextButton> : undefined}
          />
        </SurfaceCard>
      ) : hasRhythm ? (
        <GoalRhythmSuggestionsCard
          suggestions={suggestions}
          dismissedIds={dismissedIds}
          onDismiss={(goalActivityId) => setDismissedIds((current) => new Set(current).add(goalActivityId))}
          timezone={timezone}
          onWeeklyReviewClosed={onWeeklyReviewClosed}
          pausedRhythms={pausedRhythms}
        />
      ) : (
        <SurfaceCard>
          <EmptyState
            title="No weekly rhythms yet"
            description="Add a rhythm to a goal, like a walk three times a week, and its progress shows here."
            action={<PrimaryButton onClick={() => { sessionOp.navigate('/goals'); }}>Open Goals</PrimaryButton>}
          />
        </SurfaceCard>
      )}
      <div style={{ ...typography.caption, display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: spacing.sm }}>{hasRhythm && <TextButton onClick={() => { sessionOp.navigate('/goals'); }} style={{ minHeight: 44, padding: 0 }}>Open Goals →</TextButton>}</div>
    </div>
  );
}
