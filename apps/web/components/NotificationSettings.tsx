'use client';

import React, { useState } from 'react';
import type { SolarWindowType } from '../../../packages/panchang/src/windows';
import type { NotificationPrefs, AlertPermission } from '../lib/windowNotifications';
import { themedColors as colors, tokens, spacing, typography, radius } from './theme';

const WINDOW_OPTIONS: { type: SolarWindowType; label: string; hint: string }[] = [
  { type: 'ABHIJIT', label: 'Abhijit Muhurtham', hint: 'Peak productivity window' },
  { type: 'BRAHMA', label: 'Brahma Muhurtham', hint: 'Pre-dawn — early alert' },
  { type: 'GULIKA', label: 'Gulika Kalam', hint: 'Steady progress window' },
  { type: 'RAHU_KALAM', label: 'Rahu Kalam', hint: 'Caution window' },
  { type: 'YAMA', label: 'Yama Gandam', hint: 'Caution window' },
];

/**
 * Aura UI Experience V2 (brief section 60) -- collapsed by default. Before
 * this, all 5 toggles rendered permanently, making this the densest block
 * on the whole You screen. Now a single summary row ("Window alerts / N
 * enabled ›") expands into the exact same 5 toggles on tap -- no
 * functionality removed, just not shown until asked for.
 */
/** AURA-B5 -- what the device permission means for window alerts (native shells only). */
export const ALERTS_OFF_TEXT = 'Window alerts are off on this device. Turn them on to get notified before a window starts.';
export const ALERTS_ALLOW_AGAIN_TEXT = 'Window alerts are on for this account, but this device needs notification permission again.';
export const ALERTS_BLOCKED_TEXT = "Notifications are blocked for Aura in your device settings, so window alerts won't appear. Everything else works as usual.";

export function NotificationSettings({
  prefs,
  onChange,
  permission = 'unsupported',
  enabled = false,
  onRequestPermission,
  onTurnOff,
}: {
  prefs: NotificationPrefs;
  onChange: (next: NotificationPrefs) => void;
  /** 'unsupported' on the web (alerts are native-only); otherwise the device permission, never prompted for. */
  permission?: AlertPermission;
  /** AURA-B5.1: this account's explicit "Turn on window alerts" choice. An OS permission alone is not consent. */
  enabled?: boolean;
  /** The ONLY place alerts are turned on (and a permission request starts): an explicit tap. */
  onRequestPermission?: () => void;
  onTurnOff?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const enabledCount = WINDOW_OPTIONS.filter((opt) => prefs[opt.type]).length;
  const native = permission !== 'unsupported';
  const granted = permission === 'granted' && enabled;

  return (
    <div
      style={{ paddingTop: spacing.md, borderTop: `1px solid ${colors.borderSubtle}` }}
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
          background: 'transparent',
          border: 'none',
          padding: 0,
          cursor: 'pointer',
          textAlign: 'left',
          minHeight: 44,
        }}
      >
        <div>
          <span style={typography.sectionEyebrow}>Window Alerts</span>
          {!expanded && (
            <p style={{ fontSize: 12, color: colors.textFaint, margin: '6px 0 0', lineHeight: 1.4 }}>
              {native && !granted ? 'Off on this device' : `${enabledCount} enabled`}
            </p>
          )}
        </div>
        <span style={{ color: expanded ? colors.positive : colors.textMuted, fontSize: 16, transform: expanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 160ms ease, color 160ms ease' }}>
          ›
        </span>
      </button>

      {expanded && (
        <>
          <p style={{ fontSize: 12, color: colors.textFaint, margin: `${spacing.sm}px 0 ${spacing.md}px`, lineHeight: 1.4 }}>
            Get notified 10 minutes before a window starts. Alerts fire on this device.
          </p>
          {native && enabled && onTurnOff && (
            <div style={{ marginBottom: spacing.md }}>
              <button
                type="button"
                onClick={onTurnOff}
                style={{ minHeight: 44, padding: `0 ${spacing.lg}px`, borderRadius: radius.pill, border: `1px solid ${colors.borderSubtle}`, background: 'transparent', color: colors.textSecondary, fontWeight: 700, cursor: 'pointer' }}
              >
                Turn off window alerts
              </button>
            </div>
          )}
          {native && !granted && (
            <div data-window-alert-permission={permission} style={{ marginBottom: spacing.md }}>
              <p style={{ fontSize: 12, color: colors.textSecondary, margin: `0 0 ${spacing.sm}px`, lineHeight: 1.4 }}>
                {permission === 'denied' ? ALERTS_BLOCKED_TEXT : enabled ? ALERTS_ALLOW_AGAIN_TEXT : ALERTS_OFF_TEXT}
              </p>
              {permission !== 'denied' && onRequestPermission && (
                <button
                  type="button"
                  onClick={onRequestPermission}
                  style={{ minHeight: 44, padding: `0 ${spacing.lg}px`, borderRadius: radius.pill, border: `1px solid ${colors.positive}`, background: 'transparent', color: colors.positive, fontWeight: 700, cursor: 'pointer' }}
                >
                  {enabled ? 'Allow notifications' : 'Turn on window alerts'}
                </button>
              )}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.sm }}>
            {WINDOW_OPTIONS.map((opt) => {
              const enabled = prefs[opt.type];
              return (
                <button
                  type="button"
                  key={opt.type}
                  role="switch"
                  aria-checked={enabled}
                  onClick={() => onChange({ ...prefs, [opt.type]: !enabled })}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: spacing.md,
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    textAlign: 'left',
                    minHeight: 44,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, color: colors.textSecondary }}>{opt.label}</div>
                    <div style={{ fontSize: 11, color: colors.textMuted }}>{opt.hint}</div>
                  </div>
                  <div
                    style={{
                      width: 40,
                      height: 22,
                      borderRadius: radius.pill,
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
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
