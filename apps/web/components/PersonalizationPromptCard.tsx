'use client';

import { useSessionOperation, useSessionState } from '../lib/sessionOperation';
import React, { useEffect, useRef, useState } from 'react';
import { USER_PRIORITY_GROUPS, UserPriorityGroup } from '../lib/dayBuilder';
import { Icon, type IconName } from './Icon';

// AURA-UX-02-I2 (D) -- shared line icons for the priority groups (the groups' own data is unchanged).
const PRIORITY_ICON: Partial<Record<UserPriorityGroup, IconName>> = {
  RELATIONSHIPS: 'reflection',
  WORK: 'briefcase',
  WELLBEING: 'dumbbell',
  PERSONAL_GROWTH: 'leaf',
  ENJOYMENT: 'sun',
  ROUTINE: 'cup',
};
import { trackEvent } from '../lib/trackEvent';
import { radius, spacing, tokens, typography } from './theme';
import { PrimaryButton, TextButton, ActivityChip } from './ui';

/**
 * Personalization Foundation V1 -- the one-time "What matters most
 * lately?" nudge (brief section 5). Deliberately NOT a questionnaire:
 * one screen, multi-select (max 3), Save or Maybe later. Once configured
 * (dayBuilderPriorities non-empty) or explicitly dismissed
 * (dayBuilderPrioritiesPromptDismissed), this renders nothing at all --
 * never shown "prominently every day" (brief section 5). Editing later
 * always remains available under You -> Day Builder (DayBuilderSettings.tsx).
 */

const MAX_PRIORITIES = 3;

export function PersonalizationPromptCard({
  dayBuilderEnabled,
  dayBuilderPriorities,
  dayBuilderPrioritiesPromptDismissed,
  onChange,
}: {
  dayBuilderEnabled: boolean;
  dayBuilderPriorities: string[];
  dayBuilderPrioritiesPromptDismissed: boolean;
  onChange: (next: Partial<{ dayBuilderPriorities: string[]; dayBuilderPrioritiesPromptDismissed: boolean }>) => void;
}) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const sessionOp = useSessionOperation();
  const [selected, setSelected] = useSessionState<Set<UserPriorityGroup>>(new Set());
  const [saving, setSaving] = useSessionState(false);
  const viewedTracked = useRef(false);

  const shouldShow = dayBuilderEnabled && dayBuilderPriorities.length === 0 && !dayBuilderPrioritiesPromptDismissed;

  useEffect(() => {
    if (shouldShow && !viewedTracked.current) {
      sessionOp.track('PERSONALIZATION_PROMPT_VIEWED', {});
      viewedTracked.current = true;
    }
  }, [shouldShow]);

  if (!shouldShow) return null;

  const toggle = (id: UserPriorityGroup) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_PRIORITIES) next.add(id);
      return next;
    });
  };

  const handleSave = async () => {
    if (selected.size === 0 || saving) return;
    setSaving(true);
    const priorities = Array.from(selected);
    sessionOp.track('PERSONALIZATION_PREFERENCES_SAVED', { metadata: { priorityCount: priorities.length, hasPriorityPerson: false } });
    onChange({ dayBuilderPriorities: priorities, dayBuilderPrioritiesPromptDismissed: true });
  };

  const handleMaybeLater = () => {
    onChange({ dayBuilderPrioritiesPromptDismissed: true });
  };

  return (
    // AURA-UX-02-I2 -- optional, so it is one row until the user opens it.
    <details style={{ background: tokens.surfaceSubtle, border: `1px solid ${tokens.borderSubtle}`, borderRadius: radius.lg, padding: `0 ${spacing.lg}px` }}>
      <summary style={{ minHeight: 52, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, cursor: 'pointer', listStyle: 'none' }}>
        <span style={{ ...typography.bodyStrong }}>What matters most lately?</span>
        <span style={{ ...typography.caption, color: tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}>Pick up to 3 <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={16} /></span></span>
      </summary>
      <p style={{ ...typography.caption, color: tokens.textFaint, marginTop: 4, lineHeight: 1.4 }}>
        Aura will lean toward these when suggesting what to make room for.
      </p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
        {USER_PRIORITY_GROUPS.map((g) => (
          <ActivityChip key={g.id} label={g.label} icon={<Icon name={PRIORITY_ICON[g.id] ?? 'ask'} size={16} />} selected={selected.has(g.id)} onClick={() => toggle(g.id)} />
        ))}
      </div>
      <div style={{ display: 'flex', gap: spacing.sm, marginTop: spacing.md, marginBottom: spacing.lg, alignItems: 'center' }}>
        <PrimaryButton onClick={handleSave} disabled={saving || selected.size === 0}>
          {saving ? 'Saving…' : 'Save preferences'}
        </PrimaryButton>
        <TextButton onClick={handleMaybeLater} color={tokens.textMuted}>
          Maybe later
        </TextButton>
      </div>
    </details>
  );
}
