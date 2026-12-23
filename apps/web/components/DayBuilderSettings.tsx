'use client';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';


import React, { useEffect, useState } from 'react';
import { INTENTION_GROUPS, DailyIntentionGroupId } from '../lib/dailyIntentions';
import { USER_PRIORITY_GROUPS, UserPriorityGroup } from '../lib/dayBuilder';
import { trackEvent } from '../lib/trackEvent';
import { themedColors as colors, tokens, typography } from './theme';

/**
 * Intentional Day Builder V1 (brief section 6/35) -- the minimal preference
 * surface: a single master toggle plus which real taxonomy groups are
 * muted from proactive suggestions. Same toggle-switch visual pattern as
 * ReminderSettings, reused rather than reinvented. LIFE is excluded from
 * the checklist -- it isn't a first-level Day Builder candidate group
 * either (see dailyIntentions.ts's own note: not surfaced as a broad
 * choice in V1), so there's nothing for muting it to actually do.
 *
 * Personalization Foundation V1 adds two more, both editable here (brief
 * section 5: "Preferences must also be editable under: You -> Planning"):
 * explicit priorities (max 3) and an optional "make more time for" person
 * list, reusing the user's own already-saved People (no new person model).
 */

const DISPLAY_GROUPS = INTENTION_GROUPS.filter((g) => g.id !== 'LIFE');
const MAX_PRIORITIES = 3;
const MAX_PRIORITY_PEOPLE = 3;

interface PersonOption {
  id: string;
  name: string;
}

export function DayBuilderSettings({
  enabled,
  mutedGroups,
  priorities,
  priorityPersonIds,
  onChange,
}: {
  enabled: boolean;
  mutedGroups: string[];
  priorities: string[];
  priorityPersonIds: string[];
  onChange: (
    next: Partial<{
      dayBuilderEnabled: boolean;
      dayBuilderMutedGroups: string[];
      dayBuilderPriorities: string[];
      dayBuilderPriorityPersonIds: string[];
    }>
  ) => void;
}) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  const mutedSet = new Set(mutedGroups);
  const prioritySet = new Set(priorities);
  const priorityPersonSet = new Set(priorityPersonIds);
  const [people, setPeople] = useSessionState<PersonOption[] | null>(null);

  useEffect(() => {
    if (!enabled || people !== null) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch('/api/people');
        const data = await res.json().catch(() => []);
        if (!cancelled) setPeople(res.ok && Array.isArray(data) ? data.map((p: { id: string; name: string }) => ({ id: p.id, name: p.name })) : []);
      } catch {
        if (!cancelled) setPeople([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, people]);

  const toggleGroup = (id: DailyIntentionGroupId) => {
    const next = new Set(mutedSet);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange({ dayBuilderMutedGroups: Array.from(next) });
  };

  const togglePriority = (id: UserPriorityGroup) => {
    const next = new Set(prioritySet);
    if (next.has(id)) {
      next.delete(id);
    } else if (next.size < MAX_PRIORITIES) {
      next.add(id);
    } else {
      return;
    }
    const nextArray = Array.from(next);
    sessionOp.track('PERSONALIZATION_PREFERENCES_UPDATED', { metadata: { priorityCount: nextArray.length, hasPriorityPerson: priorityPersonSet.size > 0 } });
    onChange({ dayBuilderPriorities: nextArray });
  };

  const togglePriorityPerson = (id: string) => {
    const next = new Set(priorityPersonSet);
    if (next.has(id)) {
      next.delete(id);
    } else if (next.size < MAX_PRIORITY_PEOPLE) {
      next.add(id);
    } else {
      return;
    }
    const nextArray = Array.from(next);
    sessionOp.track('PERSONALIZATION_PREFERENCES_UPDATED', { metadata: { priorityCount: prioritySet.size, hasPriorityPerson: nextArray.length > 0 } });
    onChange({ dayBuilderPriorityPersonIds: nextArray });
  };

  return (
    <div
      style={{ padding: '4px 0 12px' }}
    >
      <h3 style={typography.sectionEyebrow}>Day Builder</h3>
      <p style={{ ...typography.meta, margin: '6px 0 12px' }}>
        Aura can suggest up to 3 meaningful things for today, each with a real time already found -- only when your day genuinely has room.
      </p>

      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={() => onChange({ dayBuilderEnabled: !enabled })}
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', minHeight: 44, width: '100%' }}
      >
        <div>
          <div style={{ fontSize: 14, color: colors.textPrimary }}>Suggest what to make room for</div>
          <div style={{ fontSize: 12, color: colors.textMuted }}>Shown on Home, in your Daily Story</div>
        </div>
        <div style={{ width: 40, height: 22, borderRadius: 11, flexShrink: 0, background: enabled ? colors.surfaceSelected : tokens.trackBg, border: `1px solid ${enabled ? colors.positive : colors.borderDefault}`, position: 'relative', transition: 'background 0.15s' }}>
          <div style={{ position: 'absolute', top: 2, left: enabled ? 20 : 2, width: 16, height: 16, borderRadius: '50%', background: enabled ? colors.positive : colors.textMuted, transition: 'left 0.15s' }} />
        </div>
      </button>

      {enabled && (
        <>
          <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.borderSubtle}` }}>
            <div style={{ ...typography.meta, marginBottom: 8 }}>What matters most lately (up to 3)</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {USER_PRIORITY_GROUPS.map((group) => {
                const active = prioritySet.has(group.id);
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => togglePriority(group.id)}
                    aria-pressed={active}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 12px',
                      minHeight: 44,
                      boxSizing: 'border-box',
                      borderRadius: 999,
                      border: `1px solid ${active ? colors.accentBorder : colors.borderDefault}`,
                      background: active ? colors.positiveSoft : colors.surfaceSubtle,
                      color: active ? colors.positive : colors.textSecondary,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span>{group.icon}</span>
                    <span>{group.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {people && people.length > 0 && (
            <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.borderSubtle}` }}>
              <div style={{ ...typography.meta, marginBottom: 8 }}>Make more time for (optional)</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {people.map((person) => {
                  const active = priorityPersonSet.has(person.id);
                  return (
                    <button
                      key={person.id}
                      type="button"
                      onClick={() => togglePriorityPerson(person.id)}
                      aria-pressed={active}
                      style={{
                        padding: '6px 12px',
                      minHeight: 44,
                      boxSizing: 'border-box',
                        borderRadius: 999,
                        border: `1px solid ${active ? colors.accentBorder : colors.borderDefault}`,
                        background: active ? colors.positiveSoft : colors.surfaceSubtle,
                        color: active ? colors.positive : colors.textSecondary,
                        fontSize: 12,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {person.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${colors.borderSubtle}` }}>
            <div style={{ ...typography.meta, marginBottom: 8 }}>Never suggest</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {DISPLAY_GROUPS.map((group) => {
                const muted = mutedSet.has(group.id);
                return (
                  <button
                    key={group.id}
                    type="button"
                    onClick={() => toggleGroup(group.id)}
                    aria-pressed={muted}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '6px 12px',
                      minHeight: 44,
                      boxSizing: 'border-box',
                      borderRadius: 999,
                      border: `1px solid ${muted ? tokens.dangerOutline : colors.borderDefault}`,
                      background: muted ? colors.dangerSoft : colors.surfaceSubtle,
                      color: muted ? colors.dangerAlt : colors.textSecondary,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    <span>{group.icon}</span>
                    <span style={{ textDecoration: muted ? 'line-through' : 'none' }}>{group.broadLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
