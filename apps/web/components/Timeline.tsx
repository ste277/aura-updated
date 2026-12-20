'use client';

import React, { useRef, useState } from 'react';
import { describeCautionOverlaps, formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import { isInauspiciousCommencementWindow, type SolarWindowType } from '../../../packages/panchang/src/windows';
import { CANONICAL_WINDOW_LABEL, toSolarWindowType } from '../lib/cautionOverlapText';
import { PANCHANG_EXPLANATIONS, PERIOD_SUITABILITY } from '../lib/panchangCalendarExplanations';
import { BackLink, PageHeader, StatusBadge, SurfaceCard, TextButton } from './ui';
import { Icon } from './Icon';
import { Dial, DIAL_COLOR, type DialSegment } from './Dial';
import { rem, spacing, tokens, typography } from './theme';

export { toSolarWindowType };

/**
 * AURA-UX-02 Explore -- Today's Rhythm: the Panchang Dial and what each
 * period means. Explore is for discovery and knowledge (Product decision,
 * 2026-12-20), so this screen suggests, plans and logs nothing; those stay in
 * Home, Plan and Ask Aura. It reads the windows page.tsx already computed and
 * the explanation text Panchang Calendar already shows -- no second
 * calculation and no second wording.
 */
export interface TimelineWindowItem {
  name: string;
  startTime?: string;
  endTime?: string;
  startMinute?: number;
  endMinute?: number;
}

export interface TimelineViewProps {
  currentWindow?: { name: string; endTime: string; timeRemaining: string };
  windows?: TimelineWindowItem[];
  currentMinuteOfDay?: number;
  /** Another date's dial (from Panchang Calendar): no current time, so nothing is "now", passed or upcoming. */
  day?: { date: string; cityName: string | null; timezone: string };
  backLabel?: string;
  onBack?: () => void;
  /** The same day's full Panchangam in Panchang Calendar. */
  onOpenPanchang?: () => void;
}

function getWindowMeta(typeStr: string) {
  const clean = (typeStr || '').replace('_', ' ').toUpperCase();
  // PA-3C-C1B-01: a legitimate solar no-event condition must display
  // honestly, never as 'Neutral Flow' (which implies a real computed
  // judgment -- "nothing special active" -- rather than "could not be
  // computed at all").
  if (clean.includes('UNAVAILABLE')) return { title: 'Solar Timing Unavailable', color: tokens.textMuted };
  if (clean.includes('BRAHMA')) return { title: 'Deep Focus', color: DIAL_COLOR.BRAHMA! };
  if (clean.includes('ABHIJIT')) return { title: 'Peak Productivity', color: DIAL_COLOR.ABHIJIT! };
  if (clean.includes('RAHU')) return { title: 'Proceed Carefully', color: DIAL_COLOR.RAHU_KALAM! };
  if (clean.includes('GULIKA')) return { title: 'Steady Progress', color: DIAL_COLOR.GULIKA! };
  if (clean.includes('YAMA')) return { title: 'Slow Down', color: DIAL_COLOR.YAMA! };
  return { title: 'Neutral Flow', color: tokens.textMuted };
}

/** Short name people read first, e.g. "Peak Productivity". */
export const windowTitle = (name: string) => getWindowMeta(name).title;

type NamedPeriod = Extract<SolarWindowType, 'BRAHMA' | 'ABHIJIT' | 'RAHU_KALAM' | 'GULIKA' | 'YAMA'>;

/** The Panchang period a window is; null for a steady stretch. */
function namedPeriod(name: string): NamedPeriod | null {
  const type = toSolarWindowType(name);
  return type && CANONICAL_WINDOW_LABEL[type] ? (type as NamedPeriod) : null;
}

/** The Panchang name, e.g. "Abhijit Muhurtham"; null for a steady stretch. */
function traditionalName(name: string): string | null {
  const type = namedPeriod(name);
  return type ? CANONICAL_WINDOW_LABEL[type]! : null;
}

const windowKey = (w: TimelineWindowItem) => `${w.name}-${w.startMinute ?? 0}-${w.endMinute ?? 1440}`;

function formatMinStr(m?: number): string {
  if (m === undefined || isNaN(m)) return '--:--';
  const total = ((Math.floor(m) % 1440) + 1440) % 1440;
  const hour = Math.floor(total / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${String(total % 60).padStart(2, '0')} ${hour >= 12 ? 'PM' : 'AM'}`;
}

const timeRangeOf = (w: TimelineWindowItem) =>
  w.startTime && w.endTime ? `${w.startTime} – ${w.endTime}` : `${formatMinStr(w.startMinute)} – ${formatMinStr(w.endMinute)}`;

type WindowStatus = 'now' | 'passed' | 'upcoming';

/** Strict time-range boundary check: only the window holding this minute is current. */
function windowStatus(w: TimelineWindowItem, minute: number): WindowStatus {
  const start = w.startMinute ?? 0;
  const end = w.endMinute ?? 1440;
  const active = start <= end ? minute >= start && minute < end : minute >= start || minute < end;
  if (active) return 'now';
  return end <= minute ? 'passed' : 'upcoming';
}

const STATUS_TEXT: Record<WindowStatus, string> = { now: 'Now', passed: 'Passed', upcoming: 'Upcoming' };

/** The day's windows as dial segments (also used by Explore's preview of the dial). */
export function toDialSegments(
  windows: readonly TimelineWindowItem[],
  minute: number | null,
  statusOf: (w: TimelineWindowItem) => WindowStatus | null = (w) => (minute === null ? null : windowStatus(w, minute))
): DialSegment[] {
  const statusText = (w: TimelineWindowItem) => {
    const status = statusOf(w);
    return status ? `, ${STATUS_TEXT[status].toLowerCase()}` : '';
  };
  return windows.map((w) => ({
    key: windowKey(w),
    type: namedPeriod(w.name),
    startMinute: w.startMinute ?? 0,
    endMinute: w.endMinute ?? 1440,
    label: `${traditionalName(w.name) ?? windowTitle(w.name)}, ${timeRangeOf(w)}${statusText(w)}`,
  }));
}

/**
 * The window running at this minute. The engine's getActiveWindow counts a
 * window's final minute as still inside it, so the item it named wins there;
 * name, times and status then always describe the same window.
 */
function currentItemOf(windows: readonly TimelineWindowItem[], currentName: string | undefined, minute: number): TimelineWindowItem | null {
  const type = currentName ? namedPeriod(currentName) : null;
  const named = type && windows.find((w) => namedPeriod(w.name) === type && (windowStatus(w, minute) === 'now' || w.endMinute === minute));
  return named || windows.find((w) => windowStatus(w, minute) === 'now' && namedPeriod(w.name) === type) || windows.find((w) => windowStatus(w, minute) === 'now') || null;
}

export function TimelineView({ currentWindow, windows = [], currentMinuteOfDay, day, backLabel = 'Explore', onBack, onOpenPanchang }: TimelineViewProps) {
  const now = new Date();
  const activeMinute = currentMinuteOfDay ?? now.getHours() * 60 + now.getMinutes();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const panelHeadingRef = useRef<HTMLHeadingElement>(null);

  // Chronologically sorted schedule windows
  const sortedWindows = React.useMemo(() => [...windows].sort((a, b) => (a.startMinute ?? 0) - (b.startMinute ?? 0)), [windows]);

  // A solar no-event day has no windows at all; the all-day filler row is not a computed "Neutral Flow".
  const timingUnavailable = day ? windows.length === 0 : /UNAVAILABLE/i.test(currentWindow?.name ?? '');

  // AURA-HOME-FIX-02 (D3) -- every overlap, via the shared describeCautionOverlaps helper. A favourable
  // window lists the cautions it overlaps; a caution window lists the favourable windows it overlaps;
  // each with partial/full coverage. Canonical names (windows.ts labels), as on every other surface.
  const overlapTextFor = (win: TimelineWindowItem): string => {
    const rowType = namedPeriod(win.name);
    if (rowType === null) return '';
    const overlaps = describeCautionOverlaps(
      win.startMinute ?? 0,
      win.endMinute ?? 1440,
      sortedWindows
        .filter((other) => other !== win)
        .map((other) => {
          const type = toSolarWindowType(other.name) ?? 'NEUTRAL';
          return { type, label: CANONICAL_WINDOW_LABEL[type] ?? windowTitle(other.name), start: other.startMinute ?? 0, end: other.endMinute ?? 0 };
        }),
      isInauspiciousCommencementWindow(rowType) ? (type) => type === 'ABHIJIT' || type === 'BRAHMA' : undefined
    );
    return formatCautionOverlapList(overlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapLength })));
  };

  // The picked window by key, so a new day's windows never show a stale one.
  const picked = selectedKey === null ? null : sortedWindows.find((w) => windowKey(w) === selectedKey) ?? null;
  const pick = (key: string) => setSelectedKey((current) => (current === key ? null : key));
  // From the list, or from a button that then disappears: continue at the panel, which shows the result.
  const showInPanel = (key: string | null) => {
    setSelectedKey(key);
    panelHeadingRef.current?.focus();
  };

  const currentItem = day ? null : currentItemOf(sortedWindows, currentWindow?.name, activeMinute);
  const shown = picked ?? currentItem;
  const shownType = shown ? namedPeriod(shown.name) : null;
  // In the engine's final minute of a window, the stretch starting that minute is not yet "Now".
  const statusOf = (w: TimelineWindowItem): WindowStatus | null => {
    if (day) return null;
    if (w === currentItem) return 'now';
    return currentItem?.endMinute === activeMinute && w.startMinute === activeMinute ? 'upcoming' : windowStatus(w, activeMinute);
  };
  const shownStatus = shown ? statusOf(shown) : null;
  const dayLabel = day ? formatDay(day.date) : null;
  const shownOverlap = shown ? overlapTextFor(shown) : '';

  return (
    <div data-todays-rhythm style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, paddingBottom: spacing.xxl, color: tokens.textPrimary, fontFamily: 'var(--as-font-body)' }}>
      {onBack && <BackLink label={backLabel} onClick={onBack} />}
      <PageHeader
        title={day ? 'The Day’s Rhythm' : 'Today’s Rhythm'}
        subtitle={day ? [dayLabel, day.cityName ?? day.timezone].join(' · ') : 'Tap a period on the dial to learn about it.'}
      />

      {timingUnavailable || sortedWindows.length === 0 ? (
        <SurfaceCard role="status">
          <p style={typography.bodyStrong}>{getWindowMeta('UNAVAILABLE').title}</p>
          <p style={{ ...typography.body, marginTop: spacing.xs }}>Sunrise and sunset aren’t available for this location and day, so these periods can’t be worked out.</p>
        </SurfaceCard>
      ) : (
        <>
          <section aria-label="Panchang dial">
            <Dial ariaLabel={`Panchang dial: supportive times and times for care, ${dayLabel ?? 'today'}`} segments={toDialSegments(sortedWindows, day ? null : activeMinute, statusOf)} nowMinute={day ? null : activeMinute} selectedKey={picked ? selectedKey : null} onSelect={pick}>
              {/* Sized to the ring (the panel below repeats it at the reader's own text size). */}
              {shown ? (
                <>
                  {shownStatus && <span style={{ ...typography.caption, fontSize: `min(${rem(12)}, 3.6vw)` }}>{STATUS_TEXT[shownStatus]}</span>}
                  <span style={dialTitleStyle}>{windowTitle(shown.name)}</span>
                  <span style={{ ...typography.meta, fontSize: `min(${rem(12)}, 3.6vw)`, marginTop: 4 }}>
                    {picked ? timeRangeOf(picked) : `${currentWindow?.timeRemaining || '--'} remaining`}
                  </span>
                </>
              ) : (
                <>
                  <span style={dialTitleStyle}>{dayLabel}</span>
                  <span style={{ ...typography.meta, fontSize: `min(${rem(12)}, 3.6vw)`, marginTop: 4 }}>Tap a period</span>
                </>
              )}
            </Dial>
            <p style={{ ...typography.caption, textAlign: 'center', marginTop: spacing.sm }}>Outer ring: supportive times · Inner ring: times for care</p>
          </section>

          {/* The period picked on the dial or in the list, else the one running now. */}
          <SurfaceCard>
            <div aria-live="polite" data-rhythm-panel>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md }}>
                <div style={{ minWidth: 0 }}>
                  {/* One heading for both states, so focus moved here survives the pick that fills it. */}
                  <h2 ref={panelHeadingRef} tabIndex={-1} style={{ ...typography.sectionTitle, display: 'flex', alignItems: 'center', gap: spacing.sm, outline: 'none' }}>
                    {shown && <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, background: getWindowMeta(shown.name).color, flexShrink: 0 }} />}
                    {shown ? windowTitle(shown.name) : 'Choose a period'}
                  </h2>
                  <p style={{ ...typography.meta, marginTop: 4 }}>{shown ? [traditionalName(shown.name), timeRangeOf(shown)].filter(Boolean).join(' · ') : 'Use the dial or the list to see its times and what it traditionally means.'}</p>
                </div>
                {shownStatus && <StatusBadge label={STATUS_TEXT[shownStatus]} tone={shownStatus === 'now' ? 'positive' : 'neutral'} />}
              </div>

              {shownOverlap && (
                <p data-rhythm-overlap style={{ ...typography.body, color: tokens.caution, background: tokens.cautionSoft, borderRadius: 10, padding: '8px 10px', marginTop: spacing.md }}>
                  Overlaps {shownOverlap}
                </p>
              )}

              {shown && (shownType ? (
                <>
                  <h3 style={{ ...typography.sectionEyebrow, marginTop: spacing.lg }}>Traditional suitability</h3>
                  <p style={{ ...typography.bodyStrong, marginTop: 4 }}>{PERIOD_SUITABILITY[shownType]}</p>
                  <h3 style={{ ...typography.sectionEyebrow, marginTop: spacing.lg }}>What it is</h3>
                  <p style={{ ...typography.body, marginTop: 4 }}>{PANCHANG_EXPLANATIONS[shownType]}</p>
                </>
              ) : (
                <p style={{ ...typography.body, marginTop: spacing.md }}>This stretch carries no special Panchang signal. It is flexible: good for everyday activities, habits, and steady progress.</p>
              ))}
            </div>
            {picked && <TextButton onClick={() => showInPanel(null)} style={{ minHeight: 44, marginTop: spacing.sm }}>{day ? 'Clear' : 'Back to now'}</TextButton>}
          </SurfaceCard>

          {/* The dial's accessible alternative: the same periods, in time order, as text. */}
          <details data-rhythm-list>
            <summary style={{ ...rowButtonStyle, listStyle: 'none' }}>
              <span style={{ flex: 1 }}>
                <span style={{ ...typography.bodyStrong, display: 'block' }}>View the day as a list</span>
                <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>Every period with its times</span>
              </span>
              <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
            </summary>
            <ol style={{ listStyle: 'none', margin: `${spacing.sm}px 0 0`, padding: 0 }}>
              {sortedWindows.map((win) => {
                const key = windowKey(win);
                const status = statusOf(win);
                const rowOverlapText = overlapTextFor(win);
                const name = traditionalName(win.name);
                return (
                  <li key={key} style={{ borderTop: `1px solid ${tokens.borderSubtle}` }}>
                    <button type="button" aria-pressed={selectedKey === key} onClick={() => showInPanel(key)} style={{ display: 'flex', width: '100%', gap: spacing.md, alignItems: 'flex-start', textAlign: 'left', minHeight: 52, padding: `${spacing.md}px ${spacing.xs}px`, border: 'none', background: selectedKey === key ? tokens.surfaceSelected : 'transparent', color: tokens.textPrimary, cursor: 'pointer' }}>
                      <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, marginTop: 5, background: getWindowMeta(win.name).color, flexShrink: 0 }} />
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ ...typography.bodyStrong, display: 'block' }}>{windowTitle(win.name)}{name && <span style={{ fontWeight: 400, color: tokens.textMuted }}> · {name}</span>}</span>
                        <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{timeRangeOf(win)}</span>
                        {rowOverlapText && <span data-timeline-overlap style={{ ...typography.meta, display: 'block', color: tokens.caution, marginTop: 2 }}>Overlaps {rowOverlapText}</span>}
                      </span>
                      <span style={{ ...typography.meta, color: status === 'now' ? tokens.positive : tokens.textMuted, fontWeight: status === 'now' ? 600 : 400, flexShrink: 0 }}>{status && STATUS_TEXT[status]}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </details>
        </>
      )}

      {onOpenPanchang && (
        <button type="button" onClick={onOpenPanchang} style={rowButtonStyle}>
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={{ ...typography.bodyStrong, display: 'block' }}>{day ? 'Full Panchang for this day' : 'Today’s full Panchang'}</span>
            <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>Tithi, Nakshatra, Yoga, Karana, Sun and Moon</span>
          </span>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
    </div>
  );
}

/** A calendar date ("2026-12-24") as "Thu, Dec 24" -- the date itself, whatever time zone this runs in. */
function formatDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!, 12)).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

const dialTitleStyle: React.CSSProperties = { ...typography.sectionTitle, fontFamily: 'var(--as-title-font, inherit)', fontWeight: 700, fontSize: `min(${rem(18)}, 5.2vw)`, marginTop: 4 };

const rowButtonStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: spacing.md,
  width: '100%',
  boxSizing: 'border-box',
  minHeight: 56,
  padding: `${spacing.md}px ${spacing.lg}px`,
  borderRadius: 16,
  border: `1px solid ${tokens.cardBorder}`,
  background: tokens.cardBg,
  boxShadow: tokens.cardShadow,
  color: tokens.textPrimary,
  textAlign: 'left',
  cursor: 'pointer',
  fontSize: rem(14),
};
