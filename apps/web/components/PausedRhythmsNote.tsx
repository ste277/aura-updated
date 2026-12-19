'use client';

import { useSessionOperation } from '../lib/sessionOperation';
import React from 'react';
import { rem, spacing, tokens, typography } from './theme';
import { SurfaceCard, TextButton } from './ui';
import { goalActivityRhythmHref } from '../lib/rhythmPreferencesDraft';
import { formatNextOccurrenceLabel, formatPausedRhythmLabel, type HomePausedGoalRhythm } from '../lib/homeGoalRhythmSuggestions';

/**
 * AURA-MR2 -- Home's paused-rhythm lines, shown under "Your rhythm this week".
 * A paused rhythm is displayed as paused and is never offered as a
 * suggestion; an already-confirmed session (a real plan) is still shown, and
 * labelled Confirmed.
 */
export function PausedRhythmsNote({ pausedRhythms, timezone }: { pausedRhythms: readonly HomePausedGoalRhythm[]; timezone: string }) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  return (
    <SurfaceCard style={{ marginTop: spacing.sm }}>
      {pausedRhythms.map((paused) => (
        <div key={paused.goalActivityId} style={{ ...typography.meta, color: tokens.textMuted, marginTop: 2 }}>
          {formatPausedRhythmLabel(paused)}
          {paused.nextOccurrence ? ` — ${formatNextOccurrenceLabel(paused.nextOccurrence, timezone)}` : ''}{' '}
          {/* AURA-MR3 -- Resume (and every other rhythm setting) lives on the goal activity. */}
          <TextButton onClick={() => { sessionOp.navigate(goalActivityRhythmHref(paused.goalId, paused.goalActivityId)); }} style={{ minHeight: 44, padding: '0 4px', fontSize: rem(13) }}>
            Resume or edit
          </TextButton>
        </div>
      ))}
      <div style={{ ...typography.meta, color: tokens.textMuted, marginTop: 2 }}>Paused rhythms aren&rsquo;t suggested. Sessions already planned stay as they are.</div>
    </SurfaceCard>
  );
}
