'use client';

import React from 'react';
import { DeviceNotificationSettings } from './DeviceNotificationSettings';
import { themedColors as colors, tokens, typography } from './theme';

/**
 * Aura Reminders V1 (brief section 14/15) -- the minimal reminder
 * preference surface: a single "Upcoming reminders" toggle, default ON,
 * fixed at 15 minutes before start (not a picker -- see this feature's own
 * completion report for why a richer per-lead-time UI was deferred). Same
 * toggle-switch visual pattern as NotificationSettings' Window Alerts,
 * reused rather than reinvented, and rendered directly above it under one
 * shared "Notifications & Alerts" heading in YouView (section 15: evolve
 * toward that grouping without destroying Window Alerts' own behavior).
 */
export function ReminderSettings({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div
      style={{ padding: '4px 0 12px' }}
    >
      <h3 style={typography.sectionEyebrow}>Reminders</h3>
      <p style={{ ...typography.meta, margin: '6px 0 12px' }}>
        Get a reminder 15 minutes before a planned activity or Aura Moment starts.
      </p>

      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        onClick={() => onChange(!enabled)}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          minHeight: 44,
          width: '100%',
        }}
      >
        <div>
          <div style={{ fontSize: 14, color: colors.textPrimary }}>Upcoming reminders</div>
          <div style={{ fontSize: 12, color: colors.textMuted }}>15 minutes before start</div>
        </div>
        <div
          style={{
            width: 40,
            height: 22,
            borderRadius: 11,
            flexShrink: 0,
            background: enabled ? colors.surfaceSelected : tokens.trackBg,
            border: `1px solid ${enabled ? colors.positive : colors.borderDefault}`,
            position: 'relative',
            transition: 'background 0.15s',
          }}
        >
          <div
            style={{
              position: 'absolute',
              top: 2,
              left: enabled ? 20 : 2,
              width: 16,
              height: 16,
              borderRadius: '50%',
              background: enabled ? colors.positive : colors.textMuted,
              transition: 'left 0.15s',
            }}
          />
        </div>
      </button>

      <DeviceNotificationSettings />
    </div>
  );
}
