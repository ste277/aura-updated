'use client';

/**
 * Personal Style Guidance -- the single optional Home line, inside the
 * expanded Daily Briefing (never a separate card, never a push/reminder).
 * Weekday row only (A3): not personal, needs no birth date. Uses the
 * briefing's own `localDate` (already resolved in the user's time zone), so
 * the weekday changes at local midnight with no extra clock or fetch.
 *
 * Not shown when: the style review gate is closed; no userId or valid
 * localDate; the weekday has no sourced garment colour (Thursday); the user
 * dismissed it today; or the user hid it (restorable from Explore).
 */
import React, { useState } from 'react';
import { buildDailyStyleLine, isStyleGuidanceAvailable, parseIsoDate, varaNameForCivilDate, CIVIL_MIDNIGHT_NOTE } from '../../../packages/numerology/src';
import { dismissStyleLineFor, isStyleLineDismissedFor, isStyleLineHidden, setStyleLineHidden } from '../lib/styleLineViewState';
import * as theme from './theme';
import { typography } from './theme';

export function StyleDailyLine({ userId, localDate }: { userId?: string; localDate: string }) {
  const [closed, setClosed] = useState(false);
  if (!userId || closed || !isStyleGuidanceAvailable()) return null;
  let line: ReturnType<typeof buildDailyStyleLine> = null;
  try {
    line = buildDailyStyleLine(varaNameForCivilDate(parseIsoDate(localDate)));
  } catch {
    line = null;
  }
  if (!line || isStyleLineHidden(userId) || isStyleLineDismissedFor(userId, localDate)) return null;
  return (
    <div data-style-row={line.id} data-source-ids={line.sourceIds.join(' ')} style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${theme.colors.borderSubtle}`, display: 'flex', flexDirection: 'column', gap: 6, fontFamily: 'sans-serif' }}>
      <p style={{ ...typography.caption, margin: 0, minWidth: 0, overflowWrap: 'anywhere' }} title={CIVIL_MIDNIGHT_NOTE}>
        {line.text} · <span style={{ color: theme.colors.traditional, fontWeight: 800 }}>Tradition</span>
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button
          type="button"
          aria-label="Hide this line for today"
          onClick={() => {
            dismissStyleLineFor(userId, localDate);
            setClosed(true);
          }}
          style={iconButtonStyle}
        >
          ×
        </button>
        {/* Approved limitation, disclosed: the persistent hide is stored on this device only. */}
        <button
          type="button"
          onClick={() => {
            setStyleLineHidden(userId, true);
            setClosed(true);
          }}
          style={{ ...theme.linkButtonStyle, fontSize: 11, padding: 0, minHeight: 32 }}
        >
          Don’t show on this device
        </button>
      </div>
    </div>
  );
}

const iconButtonStyle: React.CSSProperties = {
  minWidth: 32,
  minHeight: 32,
  borderRadius: 16,
  border: `1px solid ${theme.colors.borderSubtle}`,
  background: 'transparent',
  color: theme.colors.textMuted,
  cursor: 'pointer',
  lineHeight: 1,
};
