'use client';

import React, { useState, useEffect } from 'react';
import { getActionCards, getActivityDiscoveryCards, ActionCard } from '../../../packages/recommendation/src/actionCards';
import { describeCautionOverlaps, formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import { isInauspiciousCommencementWindow } from '../../../packages/panchang/src/windows';
import { CANONICAL_WINDOW_LABEL, toSolarWindowType } from '../lib/cautionOverlapText';

export { toSolarWindowType };
import { LoggedEntryItem } from './CalendarViewSection';
import { triggerHaptic } from '../lib/haptics';
import { BackLink, PageHeader, PrimaryButton, SecondaryButton, StatusBadge, SurfaceCard, TextButton } from './ui';
import { Icon } from './Icon';
import { Dial, DIAL_COLOR, type DialSegment } from './Dial';
import { rem, spacing, tokens, typography } from './theme';
import { isOpen, UNVERIFIED_ACTIVITY_MESSAGE, recoveryOperationOf, type ActivityLogResult, type ActivityOperationRequest, type ActivityOperations, type CheckActivity } from '../lib/pendingReplayReconciliation';

export interface TimelineWindowItem {
  name: string;
  actionTitle?: string;
  startTime?: string;
  endTime?: string;
  type?: string;
  color?: string;
  startMinute?: number;
  endMinute?: number;
}

export interface TimelineViewProps {
  currentWindow?: {
    name: string;
    actionTitle?: string;
    endTime: string;
    timeRemaining: string;
  };
  windows?: TimelineWindowItem[];
  currentMinuteOfDay?: number;
  logEntries?: LoggedEntryItem[];
  loggedActivitiesToday?: string[];
  onLogActivity?: (
    activityTitle: string,
    notes?: string,
    customTimestamp?: Date,
    overrideWindowType?: string,
    // Good Right Now / Log Activity Failure State Correctness V1 -- see
    // HomeDashboard.tsx's own copy of this comment.
    durationMinutes?: number,
    logSource?: 'AURA_PLANNED' | 'AURA_DO_NOW' | 'MANUAL' | 'OVERRIDE_CAUTION',
    activitySignificance?: 'LOW' | 'MEDIUM' | 'HIGH',
    activityId?: string,
    operation?: ActivityOperationRequest
  ) => Promise<ActivityLogResult>;
  /** R15: the ID-keyed operation projection (page.tsx) and "Check again". */
  operations?: ActivityOperations;
  onCheckActivity?: CheckActivity;
  // HPG1 -- activityId is optional; passed only when the caller (an
  // ActionCard from getActionCards/getActivityDiscoveryCards) already has
  // a genuine, resolved catalog id. Never inferred from the title text.
  onPlanActivity?: (activityTitle: string, activityId?: string) => void;
  onAskAuraClick?: () => void;
  /** AURA-UX-02 Explore -- Today's Rhythm is opened from Explore; the link back to it. */
  onBack?: () => void;
  /** Today's full Panchangam (Panchang Calendar on today's date). */
  onOpenPanchang?: () => void;
}

function getWindowMeta(typeStr: string) {
  const clean = (typeStr || '').replace('_', ' ').toUpperCase();
  // PA-3C-C1B-01: a legitimate solar no-event condition must display
  // honestly, never as 'Neutral Flow' (which implies a real computed
  // judgment -- "nothing special active" -- rather than "could not be
  // computed at all").
  if (clean.includes('UNAVAILABLE')) return { title: 'Solar Timing Unavailable', color: tokens.textMuted };
  if (clean.includes('BRAHMA')) return { title: 'Deep Focus (Brahma)', color: DIAL_COLOR.BRAHMA! };
  if (clean.includes('ABHIJIT')) return { title: 'Peak Productivity (Abhijit)', color: DIAL_COLOR.ABHIJIT! };
  if (clean.includes('RAHU')) return { title: 'Proceed Carefully (Rahu Kalam)', color: DIAL_COLOR.RAHU_KALAM! };
  if (clean.includes('GULIKA')) return { title: 'Steady Progress (Gulika)', color: DIAL_COLOR.GULIKA! };
  if (clean.includes('YAMA')) return { title: 'Slow Down (Yama)', color: DIAL_COLOR.YAMA! };
  return { title: 'Neutral Flow', color: tokens.textMuted };
}

function actionQueryForWindow(windowName: string): string {
  const clean = windowName.replace(/_/g, ' ').toUpperCase();
  // PA-3C-C1B-01: feeds directly into getActionCards() -- must resolve to
  // ACTION_CARDS.UNAVAILABLE (deliberately empty), never ACTION_CARDS.NEUTRAL.
  if (clean.includes('UNAVAILABLE')) return 'UNAVAILABLE';
  if (clean.includes('RAHU')) return 'RAHU';
  if (clean.includes('BRAHMA')) return 'BRAHMA';
  if (clean.includes('ABHIJIT')) return 'ABHIJIT';
  if (clean.includes('GULIKA')) return 'GULIKA';
  if (clean.includes('YAMA')) return 'YAMA';
  return 'NEUTRAL';
}

/** Short name people read first, e.g. "Peak Productivity". */
export const windowTitle = (name: string) => getWindowMeta(name).title.split(' (')[0]!;

/** The Panchang name, e.g. "Abhijit Muhurtham"; null for a steady stretch. */
function traditionalName(name: string): string | null {
  const type = toSolarWindowType(name);
  return (type && CANONICAL_WINDOW_LABEL[type]) ?? null;
}

const windowKey = (w: TimelineWindowItem) => `${w.name}-${w.startMinute ?? 0}`;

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
export function toDialSegments(windows: readonly TimelineWindowItem[], minute: number): DialSegment[] {
  return windows.map((w) => {
    const name = traditionalName(w.name);
    return {
      key: windowKey(w),
      type: name ? toSolarWindowType(w.name) : null,
      startMinute: w.startMinute ?? 0,
      endMinute: w.endMinute ?? 1440,
      label: `${name ?? windowTitle(w.name)}, ${timeRangeOf(w)}, ${STATUS_TEXT[windowStatus(w, minute)].toLowerCase()}`,
    };
  });
}

/** Activities shown before "Show more". */
const FIRST_ACTIVITIES = 3;

export function TimelineView({
  currentWindow,
  windows = [],
  currentMinuteOfDay,
  logEntries = [],
  loggedActivitiesToday = [],
  onLogActivity,
  operations,
  onCheckActivity,
  onPlanActivity,
  onAskAuraClick,
  onBack,
  onOpenPanchang,
}: TimelineViewProps) {
  const now = new Date();
  const todayStr = now.toDateString();
  const activeMinute = currentMinuteOfDay ?? (now.getHours() * 60 + now.getMinutes());

  // Interactive selection and logging state
  const [selectedWindowItem, setSelectedWindowItem] = useState<TimelineWindowItem | null>(null);
  const [showAllActivities, setShowAllActivities] = useState(false);
  const [loggingTitle, setLoggingTitle] = useState<string | null>(null);
  const [logError, setLogError] = useState('');
  const [optimisticLogged, setOptimisticLogged] = useState<string[]>([]);
  // Good Right Now / Log Activity Failure State Correctness V1 -- titles
  // whose log genuinely could not be confirmed (network failure, safely
  // queued for later replay). Still counted as "logged" for the disabled/
  // no-duplicate-submit button state (optimisticLogged/allLoggedNormalized
  // below), but rendered with distinct copy so a pending sync is never
  // shown identically to a confirmed one.
  const [pendingLogged, setPendingLogged] = useState<string[]>([]);

  // AURA-ANDROID-REL-04 R15 -- each quick log is ONE operation, tracked by its request id (title -> id). Its
  // pending / unresolved state is released ONLY by that operation's own evidence in the ID-keyed projection
  // (confirmed, a definitive failure or a durable discard) -- never by a title disappearing from a list.
  const [timelineOps, setTimelineOps] = useState<Record<string, string>>({});
  const [unverifiedTitle, setUnverifiedTitle] = useState<string | null>(null);
  useEffect(() => {
    if (!operations) return;
    const resolvedTitles: string[] = [];
    const failedTitles: string[] = [];
    for (const [title, crid] of Object.entries(timelineOps)) {
      const op = operations[crid];
      if (!op || isOpen(op)) continue;
      resolvedTitles.push(title);
      if (op.status !== 'confirmed') failedTitles.push(title);
    }
    if (resolvedTitles.length === 0) return;
    setPendingLogged((prev) => prev.filter((t) => !resolvedTitles.includes(t)));
    if (failedTitles.length) setOptimisticLogged((prev) => prev.filter((t) => !failedTitles.includes(t)));
    setTimelineOps((prev) => Object.fromEntries(Object.entries(prev).filter(([t]) => !resolvedTitles.includes(t))));
    setUnverifiedTitle((t) => (t && resolvedTitles.includes(t.trim().toLowerCase()) ? null : t));
  }, [operations, timelineOps]);
  // Titles with a still-open operation (after a remount the local lists are empty; the projection is not).
  const openOperationTitles = React.useMemo(() => new Set(Object.values(operations ?? {}).filter(isOpen).map((op) => op.activityTitle.trim().toLowerCase())), [operations]);

  const selectedWindowName = selectedWindowItem?.name || null;
  const currentRecommendedCards: ActionCard[] = React.useMemo(() => {
    const cards = getActionCards(actionQueryForWindow(currentWindow?.name || 'NEUTRAL'));
    return Array.isArray(cards) ? cards.slice(0, 3) : [];
  }, [currentWindow?.name]);

  // Chronologically sorted schedule windows
  const sortedWindows = React.useMemo(() => {
    return [...windows].sort((a, b) => (a.startMinute ?? 0) - (b.startMinute ?? 0));
  }, [windows]);

  const nextOpportunity = React.useMemo(() => {
    return sortedWindows
      .filter((window) => (window.startMinute ?? 0) > activeMinute)
      .filter((window) => /ABHIJIT|BRAHMA|VIJAYA/i.test(window.name))
      .sort((a, b) => (b.type?.includes('ABHIJIT') ? 1 : 0) - (a.type?.includes('ABHIJIT') ? 1 : 0) || (a.startMinute ?? 0) - (b.startMinute ?? 0))[0] ?? null;
  }, [sortedWindows, activeMinute]);

  // Derive recommended action cards safely
  const recommendedCards: ActionCard[] = React.useMemo(() => {
    if (!selectedWindowName) return [];
    const res = getActivityDiscoveryCards(selectedWindowName, 8);
    return Array.isArray(res) ? res : [];
  }, [selectedWindowName]);

  const handleQuickLog = async (title: string) => {
    const normTitle = title.trim().toLowerCase();
    if (!normTitle || loggingTitle || allLoggedNormalized.has(normTitle)) return;
    setLogError('');
    setLoggingTitle(title);
    setOptimisticLogged((prev) => [...prev, normTitle]);

    try {
      if (onLogActivity) {
        const outcome = await onLogActivity(title, undefined, undefined, selectedWindowItem?.name, undefined, undefined, undefined, undefined, { onOperation: (id) => setTimelineOps((prev) => ({ ...prev, [normTitle]: id })) });
        if (outcome === 'unresolved') {
          // R15: it may have been saved -- kept under its request id, never re-entered as a new activity.
          setPendingLogged((prev) => [...prev, normTitle]);
          setUnverifiedTitle(title);
        } else if (outcome === 'pending') {
          // Good Right Now / Log Activity Failure State Correctness V1 --
          // queued after a genuine network failure, not yet confirmed by
          // the server. No success haptic: that must mean confirmed
          // persistence, not "safely queued."
          setPendingLogged((prev) => [...prev, normTitle]);
        } else {
          // Trigger success haptic vibration upon successful quick log
          triggerHaptic('success');
        }
      }
    } catch (err) {
      // Good Right Now / Log Activity Failure State Correctness V1 --
      // onLogActivity now genuinely rejects on a definitive 4xx/5xx server
      // response (previously it never rejected for a real server failure),
      // so this rollback + visible error, already written here, is now
      // actually reachable.
      console.error('Error logging activity:', err);
      if (err instanceof Error && err.message === UNVERIFIED_ACTIVITY_MESSAGE) {
        // blocked: never a new id. R16: the shared recovery contract names the open operation -- follow it.
        const recovered = recoveryOperationOf(err);
        if (recovered) setTimelineOps((prev) => ({ ...prev, [normTitle]: recovered }));
        setUnverifiedTitle(title);
        return;
      }
      setOptimisticLogged((prev) => prev.filter((item) => item !== normTitle));
      setTimelineOps((prev) => { const { [normTitle]: _gone, ...rest } = prev; return rest; });
      setLogError(`Could not log ${title}. Try again.`);
    } finally {
      setLoggingTitle(null);
    }
  };

  const allLoggedNormalized = React.useMemo(() => {
    const fromProps = loggedActivitiesToday.map((t) => (t || '').trim().toLowerCase());
    return new Set([...fromProps, ...optimisticLogged]);
  }, [loggedActivitiesToday, optimisticLogged]);

  // A solar no-event day has no windows at all; the all-day filler row is not a computed "Neutral Flow".
  const timingUnavailable = /UNAVAILABLE/i.test(currentWindow?.name ?? '');

  // AURA-HOME-FIX-02 (D3) -- every overlap, via the shared describeCautionOverlaps helper. A favourable
  // window lists the cautions it overlaps; a caution window lists the favourable windows it overlaps;
  // each with partial/full coverage. Canonical names (windows.ts labels), as on every other surface.
  const overlapTextFor = (win: TimelineWindowItem): string => {
    const rowType = toSolarWindowType(win.name);
    if (rowType === null || rowType === 'NEUTRAL') return '';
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

  const dialSegments = toDialSegments(sortedWindows, activeMinute);

  const selectWindow = (win: TimelineWindowItem | null) => {
    setSelectedWindowItem(win && selectedWindowItem && windowKey(win) === windowKey(selectedWindowItem) ? null : win);
    setShowAllActivities(false);
    setLogError('');
  };

  // Helper to filter log entries for a given window
  const getWindowLogs = (winName: string, startMinute?: number, endMinute?: number) => {
    const cleanWinName = winName.toUpperCase().replace('_', ' ');
    return logEntries.filter((entry) => {
      const entryDate = new Date(entry.loggedAt).toDateString();
      if (entryDate !== todayStr) return false;

      const entryWin = entry.activeWindow ? entry.activeWindow.toUpperCase().replace('_', ' ') : '';
      if (entryWin && entryWin === cleanWinName) return true;

      if (startMinute !== undefined && endMinute !== undefined) {
        const entryMinute = entry.logMinuteOfDay ?? (new Date(entry.loggedAt).getHours() * 60 + new Date(entry.loggedAt).getMinutes());
        if (startMinute <= endMinute) {
          return entryMinute >= startMinute && entryMinute <= endMinute;
        }
        return entryMinute >= startMinute || entryMinute <= endMinute;
      }
      return false;
    });
  };

  // The window the panel under the dial describes: the one picked, else the one running now.
  const currentItem = sortedWindows.find((w) => windowStatus(w, activeMinute) === 'now' && toSolarWindowType(w.name) === toSolarWindowType(currentWindow?.name ?? ''))
    ?? sortedWindows.find((w) => windowStatus(w, activeMinute) === 'now')
    ?? null;
  const shownItem = selectedWindowItem ?? currentItem;
  const shownName = selectedWindowItem?.name ?? currentWindow?.name ?? currentItem?.name ?? 'NEUTRAL';
  const shownMeta = getWindowMeta(shownName);
  const shownTraditional = traditionalName(shownName);
  const shownStatus = shownItem ? windowStatus(shownItem, activeMinute) : null;
  const shownOverlap = shownItem ? overlapTextFor(shownItem) : '';
  const currentWindowLogs = shownItem ? getWindowLogs(shownItem.name, shownItem.startMinute, shownItem.endMinute) : [];
  // Nothing picked: the short "good for now" set. A picked window: its own activity list.
  const shownCards = selectedWindowItem ? recommendedCards : currentRecommendedCards;
  const visibleCards = showAllActivities ? shownCards : shownCards.slice(0, FIRST_ACTIVITIES);

  return (
    <div data-todays-rhythm style={{ display: 'flex', flexDirection: 'column', gap: spacing.lg, paddingBottom: spacing.xxl, color: tokens.textPrimary, fontFamily: 'var(--as-font-body)' }}>
      {onBack && <BackLink label="Explore" onClick={onBack} />}
      <PageHeader title="Today’s Rhythm" subtitle="Tap a period on the dial to see what suits it." />

      {timingUnavailable ? (
        <SurfaceCard role="status">
          <p style={typography.bodyStrong}>{getWindowMeta('UNAVAILABLE').title}</p>
          <p style={{ ...typography.body, marginTop: spacing.xs }}>Sunrise and sunset aren’t available for your location today, so these periods can’t be worked out.</p>
        </SurfaceCard>
      ) : (
        <>
          <section aria-label="Panchang dial">
            <Dial
              segments={dialSegments}
              nowMinute={activeMinute}
              selectedKey={selectedWindowItem ? windowKey(selectedWindowItem) : null}
              onSelect={(key) => selectWindow(sortedWindows.find((w) => windowKey(w) === key) ?? null)}
            >
              {/* Sized to the ring (the panel below repeats it at the reader's own text size). */}
              <span style={{ ...typography.caption, fontSize: `min(${rem(12)}, 3.6vw)` }}>{selectedWindowItem && shownStatus ? STATUS_TEXT[shownStatus] : 'Now'}</span>
              <span style={{ ...typography.sectionTitle, fontFamily: 'var(--as-title-font, inherit)', fontWeight: 700, fontSize: `min(${rem(18)}, 5.2vw)`, marginTop: 4 }}>{windowTitle(shownName)}</span>
              <span style={{ ...typography.meta, fontSize: `min(${rem(12)}, 3.6vw)`, marginTop: 4 }}>
                {selectedWindowItem ? timeRangeOf(selectedWindowItem) : `${currentWindow?.timeRemaining || '--'} remaining`}
              </span>
            </Dial>
            <p style={{ ...typography.caption, textAlign: 'center', marginTop: spacing.sm }}>Outer ring: supportive times · Inner ring: times for care</p>
          </section>

          {/* Selected Window Panel -- the current period, or the one picked on the dial or in the list. */}
          <SurfaceCard>
            <div aria-live="polite" data-rhythm-panel>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md }}>
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ ...typography.sectionTitle, display: 'flex', alignItems: 'center', gap: spacing.sm }}>
                    <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, background: shownMeta.color, flexShrink: 0 }} />
                    {windowTitle(shownName)}
                  </h2>
                  <p style={{ ...typography.meta, marginTop: 4 }}>
                    {[shownTraditional, shownItem ? timeRangeOf(shownItem) : null].filter(Boolean).join(' · ')}
                  </p>
                </div>
                {shownStatus && <StatusBadge label={STATUS_TEXT[shownStatus]} tone={shownStatus === 'now' ? 'positive' : 'neutral'} />}
              </div>
              {shownOverlap && <p data-rhythm-overlap style={{ ...typography.meta, color: tokens.caution, marginTop: spacing.sm }}>Overlaps {shownOverlap}</p>}
              <p style={{ ...typography.body, marginTop: spacing.sm }}>
                {shownMeta.title.startsWith('Neutral')
                  ? 'Flexible window · good for everyday activities, habits, and steady progress.'
                  : 'Activities that fit the qualities of this Panchang window.'}
              </p>
            </div>

            {/* Render Logged Badges inside Banner if Any exist */}
            {currentWindowLogs.length > 0 && (
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: spacing.sm }}>
                {currentWindowLogs.map((log) =>
                  // Pending Activity Visual Consistency V1 -- a not-yet-confirmed
                  // entry never shares the confirmed ✓ styling.
                  log.syncStatus === 'pending' ? (
                    <div key={log.id} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <StatusBadge label="Not confirmed" tone="caution" />
                      <span style={typography.meta}>{log.activityTitle}</span>
                    </div>
                  ) : (
                    <div key={log.id} style={{ ...typography.meta, background: tokens.positiveSoft, color: tokens.positive, padding: '2px 8px', borderRadius: 8, display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>
                      <span>✓</span>
                      <span>{log.activityTitle}</span>
                    </div>
                  )
                )}
              </div>
            )}

            {/* Activity Discovery Cards List */}
            {unverifiedTitle && (
              <div role="status" data-operation-state="unresolved" style={{ ...typography.meta, color: tokens.caution, background: tokens.cautionSoft, borderRadius: 10, padding: '9px 10px', marginTop: spacing.md }}>
                {UNVERIFIED_ACTIVITY_MESSAGE} ({unverifiedTitle}){' '}
                {onCheckActivity && (
                  <button type="button" onClick={() => { const crid = timelineOps[unverifiedTitle.trim().toLowerCase()]; void onCheckActivity(crid).catch(() => undefined); }} style={{ background: 'none', border: 'none', color: 'inherit', textDecoration: 'underline', cursor: 'pointer', padding: '12px 0', fontSize: 'inherit' }}>
                    Check again
                  </button>
                )}
              </div>
            )}
            {logError && (
              <div role="alert" style={{ ...typography.meta, color: tokens.danger, background: tokens.dangerSoft, borderRadius: 10, padding: '9px 10px', marginTop: spacing.md }}>
                {logError}
              </div>
            )}

            {visibleCards.length > 0 && (
              <div style={{ marginTop: spacing.lg }}>
                <h3 style={typography.sectionEyebrow}>{selectedWindowItem ? 'Good choices for this window' : 'Good for now'}</h3>
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {visibleCards.map((card, idx) => {
                    const cardTitleNorm = card.title.trim().toLowerCase();
                    const isAlreadyLogged = allLoggedNormalized.has(cardTitleNorm);
                    // Still counted as "logged" (no duplicate submission), but a pending
                    // log must read differently from a confirmed one.
                    const isPendingThis = pendingLogged.includes(cardTitleNorm) || openOperationTitles.has(cardTitleNorm);
                    const fitLabel = card.fit === 'BEST' ? 'Best fit' : card.fit === 'GOOD' ? 'Good fit' : card.fit === 'CAUTION' ? 'Use lightly' : card.fit ? 'Usable' : null;
                    return (
                      <li key={card.id || idx} style={{ padding: `${spacing.md}px 0`, borderTop: idx === 0 ? 'none' : `1px solid ${tokens.borderSubtle}` }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, flexWrap: 'wrap' }}>
                          <div style={{ minWidth: 0, flex: '1 1 160px' }}>
                            <div style={typography.bodyStrong}>{card.title}</div>
                            {selectedWindowItem && (
                              <p style={{ ...typography.meta, marginTop: 2 }}>
                                {fitLabel && <span style={{ color: card.fit === 'CAUTION' ? tokens.caution : tokens.positive, fontWeight: 600 }}>{fitLabel}</span>}
                                {/* The card copy speaks about "right now", so it is shown only while the window is running. */}
                                {shownStatus === 'now' && `${fitLabel ? ' · ' : ''}${card.description}`}
                              </p>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: spacing.sm, marginLeft: 'auto' }}>
                            {onPlanActivity && !isAlreadyLogged && (
                              <PrimaryButton ariaLabel={`Plan ${card.title}`} onClick={() => onPlanActivity(card.title, card.activityId)} style={{ padding: '0 16px' }}>Plan</PrimaryButton>
                            )}
                            <SecondaryButton ariaLabel={isAlreadyLogged ? undefined : `Log ${card.title}`} onClick={() => handleQuickLog(card.title)} disabled={isAlreadyLogged || !!loggingTitle} style={{ minHeight: 44, padding: '0 16px' }}>
                              {isAlreadyLogged ? (isPendingThis ? '⏳ Pending' : '✓ Logged') : loggingTitle === card.title ? 'Logging...' : 'Log'}
                            </SecondaryButton>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {shownCards.length > FIRST_ACTIVITIES && (
                  <TextButton onClick={() => setShowAllActivities((v) => !v)}>{showAllActivities ? 'Show fewer' : `Show ${shownCards.length - FIRST_ACTIVITIES} more`}</TextButton>
                )}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
              {onAskAuraClick && <TextButton onClick={onAskAuraClick}>Not sure? Ask Aura</TextButton>}
              {selectedWindowItem && <TextButton onClick={() => selectWindow(null)}>Back to now</TextButton>}
            </div>
          </SurfaceCard>

          {nextOpportunity && !selectedWindowItem && (
            <button type="button" data-next-opportunity onClick={() => selectWindow(nextOpportunity)} style={rowButtonStyle}>
              <span style={{ minWidth: 0, flex: 1 }}>
                <span style={{ ...typography.meta, display: 'block' }}>Next best opportunity</span>
                <span style={{ ...typography.bodyStrong, display: 'block', marginTop: 2 }}>{windowTitle(nextOpportunity.name)} · {timeRangeOf(nextOpportunity)}</span>
                <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>Best suited for high-focus or high-impact work.</span>
              </span>
              <Icon name="chevronRight" size={18} />
            </button>
          )}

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
                const status = windowStatus(win, activeMinute);
                const windowLogs = getWindowLogs(win.name, win.startMinute, win.endMinute);
                // Pending Activity Visual Consistency V1 -- a not-yet-confirmed entry is never counted as "logged".
                const windowPendingCount = windowLogs.filter((log) => log.syncStatus === 'pending').length;
                const windowConfirmedCount = windowLogs.length - windowPendingCount;
                const rowOverlapText = overlapTextFor(win);
                const name = traditionalName(win.name);
                const selected = Boolean(selectedWindowItem && windowKey(selectedWindowItem) === windowKey(win));
                return (
                  <li key={windowKey(win)} style={{ borderTop: `1px solid ${tokens.borderSubtle}` }}>
                    <button type="button" aria-pressed={selected} onClick={() => selectWindow(win)} style={{ display: 'flex', width: '100%', gap: spacing.md, alignItems: 'flex-start', textAlign: 'left', minHeight: 52, padding: `${spacing.md}px ${spacing.xs}px`, border: 'none', background: selected ? tokens.surfaceSelected : 'transparent', color: tokens.textPrimary, cursor: 'pointer' }}>
                      <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, marginTop: 5, background: getWindowMeta(win.name).color, flexShrink: 0 }} />
                      <span style={{ minWidth: 0, flex: 1 }}>
                        <span style={{ ...typography.bodyStrong, display: 'block' }}>{windowTitle(win.name)}{name && <span style={{ fontWeight: 400, color: tokens.textMuted }}> · {name}</span>}</span>
                        <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{timeRangeOf(win)}</span>
                        {rowOverlapText && <span data-timeline-overlap style={{ ...typography.meta, display: 'block', color: tokens.caution, marginTop: 2 }}>Overlaps {rowOverlapText}</span>}
                        {windowLogs.length > 0 && (
                          <span style={{ ...typography.meta, display: 'block', color: tokens.positive, marginTop: 2 }}>
                            {windowPendingCount > 0
                              ? `${windowConfirmedCount} logged · ${windowPendingCount} not confirmed`
                              : `${windowLogs.length} logged`}
                          </span>
                        )}
                      </span>
                      <span style={{ ...typography.meta, color: status === 'now' ? tokens.positive : tokens.textMuted, fontWeight: status === 'now' ? 600 : 400, flexShrink: 0 }}>{STATUS_TEXT[status]}</span>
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
            <span style={{ ...typography.bodyStrong, display: 'block' }}>Today’s full Panchang</span>
            <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>Tithi, Nakshatra, Yoga, Karana, Sun and Moon</span>
          </span>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
    </div>
  );
}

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
