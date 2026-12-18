'use client';

import React from 'react';
import { useSessionOperation, useSessionState } from '../lib/sessionOperation';
import type { HomeGoalRhythmSuggestion, HomePausedGoalRhythm } from '../lib/homeGoalRhythmSuggestions';
import { GoalRhythmSuggestionsCard } from './GoalRhythmSuggestionsCard';
import { spacing, typography } from './theme';
import { BackLink, EmptyState, PageHeader, SurfaceCard, TextButton } from './ui';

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
  onWeeklyReviewClosed,
}: {
  suggestions: readonly HomeGoalRhythmSuggestion[];
  pausedRhythms: readonly HomePausedGoalRhythm[];
  timezone: string;
  onBack: () => void;
  onWeeklyReviewClosed?: () => void;
}) {
  // Same bare navigation You -> Goals already uses (never a new page.tsx tab).
  const sessionOp = useSessionOperation();
  // Session-scoped, never persisted, never an API call (HGR1 semantics).
  const [dismissedIds, setDismissedIds] = useSessionState<ReadonlySet<string>>(new Set());
  const hasRhythm = suggestions.length > 0 || pausedRhythms.length > 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl }}>
      <BackLink label="You" onClick={onBack} />
      <PageHeader title="My Rhythm" subtitle="Your weekly rhythms and how this week is going." />
      {hasRhythm ? (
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
            action={<TextButton onClick={() => { sessionOp.navigate('/goals'); }}>Open Goals →</TextButton>}
          />
        </SurfaceCard>
      )}
      <p style={{ ...typography.caption }}>Rhythms come from your goals. Change or pause them in Goals.</p>
    </div>
  );
}
