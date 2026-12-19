'use client';

import React from 'react';
import { panchangDisplayName } from '../lib/panchangDisplayName';
import { Icon } from './Icon';
import type { HomeTimelineItem, HomeTimelineStatus } from '../lib/homeTimelineTypes';
import type { PendingActivityPresentationItem } from '../lib/myDayPendingOverlay';
import { formatActivityDuration } from '../lib/activityDuration';
import { radius, spacing, tokens, typography, rem } from './theme';
import { SectionHeader, TextButton, PrimaryButton, EmptyState, StatusBadge, type StatusTone } from './ui';

/**
 * Home UI V2 -- the canonical Home timeline. Evolved from
 * `YourDayTimeline.tsx` (renders a superset of what that component
 * rendered: real agenda rows, PLUS unscheduled opportunities and Panchang
 * context bands). Reuses that file's own established row/marker/
 * subdued-styling/empty-state conventions.
 *
 * MERGE-CRITICAL: `items` is rendered in EXACTLY the order
 * `buildHomeTimeline()` (apps/web/lib/homeTimelineComposer.ts) already
 * produced. This component never sorts, reorders, dedupes, caps, or
 * re-derives current/past classification -- all of that is the composer's
 * job, already done before this component ever sees the array.
 */

const isDisplayableIcon = (icon: string) => !/^[a-zA-Z]+$/.test(icon);

function statusTone(status: HomeTimelineStatus): StatusTone {
  if (status === 'Best') return 'positive';
  if (status === 'Good') return 'info';
  if (status === 'Workable') return 'neutral';
  return 'caution'; // 'Caution'
}

/** Marker, content, time; ROW_INDENT lines secondary content up with the title. */
const ROW_GRID = '20px minmax(0, 1fr) auto';
const ROW_INDENT = 20 + spacing.sm;

function formatItemTime(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
}

function markerFor(item: HomeTimelineItem): string {
  if (item.kind === 'OPPORTUNITY') return '○';
  if (item.metadata?.agendaStatus === 'COMPLETED') return '✓';
  // A calm, plain fact -- never a warning glyph (matches YourDayTimeline's own convention).
  if (item.metadata?.agendaStatus === 'MISSED' || item.metadata?.agendaStatus === 'SKIPPED' || item.metadata?.agendaStatus === 'MOVED') return '–';
  if (item.metadata?.isCurrent) return '●';
  if (item.metadata?.agendaStatus === 'WAITING') return '◌';
  if (item.icon && isDisplayableIcon(item.icon)) return item.icon;
  return item.kind === 'MOMENT' ? '❤️' : '•';
}

function markerColor(item: HomeTimelineItem, isSpotlighted: boolean): string {
  if (item.kind === 'OPPORTUNITY') return tokens.textMuted;
  if (item.metadata?.agendaStatus === 'COMPLETED') return tokens.positive;
  if (item.metadata?.agendaStatus === 'MISSED' || item.metadata?.agendaStatus === 'SKIPPED' || item.metadata?.agendaStatus === 'MOVED') return tokens.textMuted;
  // HOME-RHYTHM-01-I1-F1 -- only the row that IS the Right Now hero's own
  // spotlight (HomeDashboard.tsx's spotlightItem, compared by stable id,
  // never by the generic isCurrent flag) is a genuine duplicate of content
  // already shown above, so only that row is muted. A current item that is
  // NOT the spotlighted item (e.g. a shared Moment -- selectRightNowState
  // only ever spotlights a PLAN-sourced item, never a Moment) is not shown
  // anywhere else on screen, so it keeps its original accent-color cue --
  // de-emphasizing it would remove its only remaining visibility, not
  // reduce a duplicate.
  if (item.metadata?.isCurrent) return isSpotlighted ? tokens.textMuted : tokens.info;
  if (item.metadata?.agendaStatus === 'WAITING') return tokens.caution;
  return tokens.textMuted;
}

/** Matches YourDayTimeline.tsx's own statusLabel wording exactly -- 'Confirmed' (never 'Planned') for an accepted shared Moment, since "Planned" is ambiguous with a Plan. */
function lifecycleLabel(item: HomeTimelineItem): string | null {
  if (item.metadata?.agendaStatus === 'WAITING') return 'Waiting for response';
  if (item.metadata?.agendaStatus === 'CONFIRMED') return 'Confirmed';
  if (item.metadata?.agendaStatus === 'SKIPPED') return 'Skipped';
  if (item.metadata?.agendaStatus === 'MOVED') return 'Moved';
  // Calm, plain fact (never 'Failed'): the scheduled time passed without a recorded outcome.
  if (item.metadata?.agendaStatus === 'MISSED') return 'Missed';
  return null;
}

export interface HomeTimelineProps {
  /** Already-composed, already-ordered output of `buildHomeTimeline()`. */
  items: HomeTimelineItem[];
  timezone: string;
  /** Pending Activity My Day Visibility V1 -- a still-unconfirmed,
   * client-only logged entry. Deliberately NOT merged into `items`/the
   * composer (a pending log was never confirmed by the server); rendered
   * in its own clearly-separated section above, exactly as
   * `YourDayTimeline.tsx` already did. */
  pendingActivities?: PendingActivityPresentationItem[];
  /** Real Why-Aura lines already resolved by the caller (HomeDashboard),
   * keyed by `HomeTimelineItem.id` -- this component never calls
   * `buildWhyAuraExplanation` itself, it only renders lines already handed
   * to it. Absent/empty for an item with no real explanation (fails
   * closed, never a placeholder). */
  explanationsById: Record<string, string[]>;
  expandedId: string | null;
  onToggleExpand: (id: string) => void;
  onOpenItem?: (item: HomeTimelineItem) => void;
  /** Fired when the user taps "Plan" on an OPPORTUNITY row. Loading state
   * for the specific item being planned is owned by the caller
   * (`planningId`), never invented locally. */
  onPlanOpportunity?: (item: HomeTimelineItem) => void;
  planningId?: string | null;
  onAddSomething?: () => void;
  /** Quick Capture V1 PR C -- opens the Home capture composer. When provided,
   * the "+ Add something" header action opens capture (the previous Day
   * Builder / Explore behavior stays reachable from inside the composer via
   * `onAddSomething`, which the empty state's "Plan your day" also keeps). */
  onQuickCapture?: () => void;
  /** The composer (or its confirmation), rendered directly beneath the header. */
  quickCaptureSlot?: React.ReactNode;
  /** Rendered inside the empty state (Day Builder's own intent-setting UI,
   * reused unchanged) -- this component owns no intent-setting logic of
   * its own. */
  emptyStateExtra?: React.ReactNode;
  /** AURA-UX-02-I2 (C) -- rows to keep in the page but not show (collapsed missed plans). */
  hiddenItemIds?: ReadonlySet<string>;
  /** AURA-UX-02-I2 -- replaces the "Your day is open" empty state (e.g. when My Day failed to load). */
  emptyStateOverride?: React.ReactNode;
  /** AURA-UX-02-I2 -- evening wording for an open day. */
  isEvening?: boolean;
  /** Extra facts shown beside a row (e.g. its caution overlap), spoken as part of the row's own name. */
  describeItem?: (item: HomeTimelineItem) => string;
  /** The same canonical "what's next" id `DailyAgenda.nextItem` already
   * computes (`YourDayTimeline.tsx`'s own `nextItemId`, carried over
   * unchanged) -- never recomputed here, only used to flag which row gets
   * the NEXT eyebrow. */
  nextItemId?: string;
  /** Daily Experience V1 PR E -- Missed Recovery. The caller (HomeDashboard) decides which rows are recoverable and renders the actions; this component only places what it returns directly beneath the row and owns no lifecycle logic. */
  recoverySlot?: (item: HomeTimelineItem) => React.ReactNode;
  /** HOME-RHYTHM-01-I1-F1 -- the stable id of HomeDashboard's own
   * `spotlightItem` (rightNowState.item, from selectRightNowState), the
   * SAME id `explanationsById`/`expandedTimelineId` already key off above.
   * Used to de-emphasize ONLY the row that is a genuine duplicate of the
   * Right Now hero's spotlight -- never a generic "is this item current"
   * check, which would also catch a current item the spotlight never
   * shows (e.g. a shared Moment; selectRightNowState only ever spotlights
   * a PLAN-sourced item). Absent/undefined (no spotlight exists) means no
   * row is ever treated as spotlighted -- the conservative default that
   * preserves every row's existing emphasis. */
  spotlightItemId?: string;
}

export function HomeTimeline({
  items,
  timezone,
  explanationsById,
  expandedId,
  onToggleExpand,
  onOpenItem,
  onPlanOpportunity,
  planningId,
  onAddSomething,
  onQuickCapture,
  quickCaptureSlot,
  emptyStateExtra,
  emptyStateOverride,
  isEvening = false,
  describeItem,
  hiddenItemIds,
  pendingActivities = [],
  nextItemId,
  recoverySlot,
  spotlightItemId,
}: HomeTimelineProps) {
  const addSomethingAction = onQuickCapture ? (
    <span data-home-add-something>
      <TextButton onClick={onQuickCapture} style={{ minHeight: 44, margin: '-12px 0' }}>+ Add something</TextButton>
    </span>
  ) : onAddSomething ? (
    <TextButton onClick={onAddSomething} style={{ minHeight: 44, margin: '-12px 0' }}>+ Add something</TextButton>
  ) : undefined;

  // AURA-UX-02-I2 -- Panchang context bands alone (no plans) read as an empty day, not a
  // list of dividers; the windows themselves stay on Right Now and Explore.
  const hasOwnItems = items.some((item) => item.kind !== 'CONTEXT_WINDOW');
  if (!hasOwnItems && pendingActivities.length === 0) {
    return (
      <section data-home-timeline-region tabIndex={-1}>
        <SectionHeader label="Your Day" right={addSomethingAction} />
        {quickCaptureSlot}
        {emptyStateOverride ?? (
        emptyStateExtra ? (
          // Ideas follow directly below, so the open day is one line, not another invitation.
          <p style={{ ...typography.body, color: tokens.textSecondary, margin: `0 0 ${spacing.md}px` }}>{isEvening ? 'Your evening is open.' : 'Your day is open.'}</p>
        ) : (
        <EmptyState
          title={isEvening ? 'Your evening is open' : 'Your day is open'}
          description="Aura can help you make room for something meaningful."
          action={onAddSomething ? <TextButton onClick={onAddSomething}>Plan your day →</TextButton> : undefined}
        />
        )
        )}
        {emptyStateExtra}
      </section>
    );
  }

  return (
    <section data-home-timeline-region tabIndex={-1}>
      <SectionHeader label="Your Day" right={addSomethingAction} />
      {quickCaptureSlot}
      {/* Hidden (not empty) when every row is a collapsed missed plan. */}
      <div hidden={(pendingActivities.length === 0 && items.every((item) => hiddenItemIds?.has(item.id))) || undefined} style={{ background: tokens.surfaceSubtle, border: `1px solid ${tokens.borderSubtle}`, borderRadius: radius.lg, padding: `0 ${spacing.lg}px`, overflow: 'hidden', ...timelinePanelTheme }}>
        {/* The last row's divider is clipped at the card's edge. */}
        <div style={{ marginBottom: -1 }}>
        {/* Pending Activity My Day Visibility V1 -- its own clearly-separated
         * section, never interleaved into the composer's own ordering. */}
        {pendingActivities.map((item) => (
          <PendingActivityRow key={item.id} item={item} timezone={timezone} />
        ))}
        {items.map((item) =>
          item.kind === 'CONTEXT_WINDOW' ? (
            <ContextBand key={item.id} item={item} timezone={timezone} />
          ) : (
            <TimelineRow
              key={item.id}
              item={item}
              timezone={timezone}
              isExpanded={expandedId === item.id}
              onToggleExpand={() => onToggleExpand(item.id)}
              explanationLines={explanationsById[item.id] ?? []}
              onOpen={onOpenItem}
              onPlan={onPlanOpportunity}
              isPlanning={planningId === item.id}
              isNext={item.id === nextItemId}
              isSpotlighted={spotlightItemId !== undefined && item.id === spotlightItemId}
              recovery={recoverySlot?.(item)}
              hidden={hiddenItemIds?.has(item.id) ?? false}
              details={describeItem?.(item)}
            />
          )
        )}
        </div>
      </div>
      {emptyStateExtra}
    </section>
  );
}

/** Carried over verbatim from `YourDayTimeline.tsx`'s own `PendingActivityRow`. */
function PendingActivityRow({ item, timezone }: { item: PendingActivityPresentationItem; timezone: string }) {
  const time = item.loggedAt.toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  return (
    <div style={{ display: 'grid', gridTemplateColumns: ROW_GRID, alignItems: 'center', gap: spacing.sm, width: '100%', padding: `${spacing.sm}px 0`, borderBottom: `1px solid ${tokens.borderSubtle}`, minHeight: 44 }}>
      <span aria-hidden="true" style={{ fontSize: rem(15), textAlign: 'center' }}>⏳</span>
      <span style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' }}>
        <span style={{ ...typography.bodyStrong, fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{item.activityTitle}</span>
        <StatusBadge label="Not confirmed" tone="caution" />
      </span>
      <span style={{ textAlign: 'right', flexShrink: 0 }}>
        <div style={{ ...typography.meta, color: tokens.textMuted }}>{time}</div>
      </span>
    </div>
  );
}

function ContextBand({ item, timezone }: { item: HomeTimelineItem; timezone: string }) {
  return (
    // AURA-UX-02-I2: one quiet line on the rows' own grid (name, then time).
    <div style={{ display: 'grid', gridTemplateColumns: '20px minmax(0, 1fr)', alignItems: 'center', gap: spacing.sm, minHeight: 36, padding: '2px 0', marginLeft: 2, borderBottom: `1px solid ${tokens.borderSubtle}` }}>
      <span aria-hidden="true" style={{ justifySelf: 'center', width: 3, height: 18, borderRadius: 2, background: item.status === 'Caution' ? tokens.caution : tokens.borderDefault }} />
      <span style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: spacing.sm }}>
      <span style={{ ...typography.meta, fontWeight: 600, color: item.status === 'Caution' ? tokens.caution : tokens.textSecondary }}>{panchangDisplayName(item.title)}{item.status === 'Caution' && <span style={{ fontWeight: 400 }}> · Caution</span>}</span>
      <span style={{ ...typography.meta, color: tokens.textMuted, whiteSpace: 'nowrap' }}>
        {formatItemTime(item.start, timezone)}
        {item.end ? ` – ${formatItemTime(item.end, timezone)}` : ''}
      </span>
      </span>
    </div>
  );
}

function TimelineRow({
  item,
  timezone,
  isExpanded,
  onToggleExpand,
  explanationLines,
  onOpen,
  onPlan,
  isPlanning,
  isNext,
  isSpotlighted,
  recovery,
  hidden = false,
  details,
}: {
  item: HomeTimelineItem;
  timezone: string;
  isExpanded: boolean;
  onToggleExpand: () => void;
  explanationLines: string[];
  onOpen?: (item: HomeTimelineItem) => void;
  onPlan?: (item: HomeTimelineItem) => void;
  isPlanning: boolean;
  isNext?: boolean;
  isSpotlighted?: boolean;
  recovery?: React.ReactNode;
  hidden?: boolean;
  details?: string;
}) {
  const isOpportunity = item.kind === 'OPPORTUNITY';
  const subdued = item.metadata?.agendaStatus === 'COMPLETED' || item.metadata?.agendaStatus === 'MISSED' || item.metadata?.agendaStatus === 'SKIPPED' || item.metadata?.agendaStatus === 'MOVED';
  // HOME-RHYTHM-01-I1-F1 -- D1/I1-B found the current item duplicated, with
  // EXTRA visual weight, what the Right Now hero above already spotlights
  // in full -- but only when it's genuinely the SAME item. `isCurrent` no
  // longer earns the bold title treatment BY ITSELF; only a current row
  // that is also the actual spotlighted item (compared by stable id, see
  // `isSpotlighted` above) loses emphasis, since that's the only row that
  // duplicates content already shown above. A current row that is NOT the
  // spotlighted item (e.g. a shared Moment -- selectRightNowState never
  // spotlights one) is not shown anywhere else, so it keeps its emphasis --
  // de-emphasizing it would remove information, not reduce a duplicate.
  // `isNext` (a distinct, not-yet-shown-elsewhere upcoming item) is
  // unaffected and keeps its emphasis exactly as before.
  const emphasized = isNext || (Boolean(item.metadata?.isCurrent) && !isSpotlighted);
  const hasExplanation = explanationLines.length > 0;
  const label = lifecycleLabel(item);
  const panelId = `home-timeline-why-${item.id}`;
  // Goal Continuity on Home V1 (DR4-C) -- pure passthrough render of
  // metadata.goalContext, which homeTimelineComposer.ts's own
  // projectAgendaItem already attaches to EVERY agenda item regardless of
  // status (never re-derived or re-queried here; see that function's own
  // "Goals V2 G3.1 -- pure passthrough" comment). The data has always
  // reached this row, for completed items too -- it was simply never
  // rendered here before, the Right Now spotlight's own goalContext
  // display (HomeDashboard.tsx) being the only consumer, and that
  // spotlight structurally excludes completed/missed/skipped/moved items
  // (rightNowSelection.ts's own isResolved()). This is the fix: a
  // completed goal-linked activity keeps its "why it mattered" context
  // visible in the one place every item -- planned or completed -- is
  // always listed.
  const goalContext = item.metadata?.goalContext;
  const isCompleted = item.metadata?.agendaStatus === 'COMPLETED';
  // Only a short last word is kept unbroken, so a very long word can still wrap.
  const lastSpace = item.title.lastIndexOf(' ');
  const splitAt = lastSpace > 0 && item.title.length - lastSpace <= 16 ? lastSpace + 1 : item.title.length;
  const titleHead = item.title.slice(0, splitAt);
  const titleTail = item.title.slice(splitAt);

  return (
    <div
      data-timeline-item-id={item.id}
      tabIndex={-1}
      hidden={hidden || undefined}
      style={{
        // The next commitment is its own soft block; the rest are compact rows.
        padding: isNext ? `${spacing.md}px ${spacing.sm}px ${spacing.md}px` : `${spacing.sm}px 0 ${recovery ? spacing.sm : 2}px 2px`,
        margin: isNext ? `6px -${spacing.sm}px` : undefined,
        background: isNext ? tokens.positiveSoft : undefined,
        borderRadius: isNext ? radius.md : undefined,
        borderBottom: isNext ? undefined : `1px solid ${tokens.borderSubtle}`,
        position: 'relative',
        // AURA-UX-02-I2: past rows recede by colour/weight (AA contrast), not by fading the whole row.
        opacity: isOpportunity ? 0.85 : 1,
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: ROW_GRID, alignItems: 'start', gap: spacing.sm, minHeight: isNext ? 0 : 44 }}>
        <span aria-hidden="true" style={{ height: rem(20), display: 'flex', alignItems: 'center', justifyContent: 'center', color: markerColor(item, Boolean(isSpotlighted)), fontSize: item.metadata?.isCurrent || item.metadata?.agendaStatus === 'WAITING' ? 10 : 15 }}>
          {item.metadata?.agendaStatus === 'COMPLETED' ? <Icon name="check" size={18} /> : markerFor(item)}
        </span>
        <button
          type="button"
          onClick={() => (isOpportunity || item.rank !== undefined ? onToggleExpand() : onOpen?.(item))}
          style={{ background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', padding: 0, minWidth: 0, minHeight: 44, display: 'flex', flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start' }}
        >
          <div
            style={{
              ...typography.bodyStrong,
              ...(isNext ? { fontSize: rem(16) } : {}),
              fontWeight: emphasized ? 600 : subdued ? 400 : 500,
              textDecoration: item.metadata?.agendaStatus === 'COMPLETED' ? 'line-through' : 'none',
              textDecorationColor: tokens.borderDefault,
              overflowWrap: 'anywhere',
              color: isOpportunity || subdued ? tokens.textSecondary : tokens.textPrimary,
            }}
          >
            {/* The chevron stays with the title's last word when the title wraps. */}
            {titleHead}
            <span style={{ whiteSpace: 'nowrap' }}>
              {titleTail}
              {isCompleted && <span style={VISUALLY_HIDDEN}> (done)</span>}
              {!isOpportunity && item.rank === undefined && onOpen && <span aria-hidden="true" style={{ display: 'inline-flex', verticalAlign: '-3px', marginLeft: 4, color: tokens.textMuted }}><Icon name="chevronRight" size={16} /></span>}
            </span>
          </div>
          {/* AURA-UX-02-I2 -- duration sits under the title (one compact row). */}
          {item.metadata?.durationMinutes !== undefined && (
            <span style={{ display: 'block', ...typography.caption, color: tokens.textMuted, marginTop: 2 }}>{formatActivityDuration({ durationMinutes: item.metadata.durationMinutes })}</span>
          )}
          {/* The time, state and overlap shown beside the row belong to its name too. */}
          <span style={VISUALLY_HIDDEN}>{[` ${formatItemTime(item.start, timezone)}`, isNext ? 'next' : '', label ?? '', details ?? ''].filter(Boolean).join(', ')}</span>
        </button>
        <span style={{ textAlign: 'right', flexShrink: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
          <div aria-hidden="true" style={{ ...typography.meta, color: emphasized ? tokens.accent : tokens.textMuted, whiteSpace: 'nowrap' }}>{formatItemTime(item.start, timezone)}</div>
          {isNext && <div aria-hidden="true" style={{ ...typography.caption, color: tokens.accent, fontWeight: 600, letterSpacing: 0.4, marginTop: 2 }}>NEXT</div>}
          {label && <div aria-hidden="true" style={{ ...typography.caption, color: item.metadata?.agendaStatus === 'WAITING' ? tokens.caution : item.metadata?.agendaStatus === 'CONFIRMED' ? tokens.positive : tokens.textMuted, marginTop: 2 }}>{label}</div>}
          {/* AURA-UX-02-I2 -- where tapping the title already opens the plan, a chevron replaces the repeated "View". */}
          {!isOpportunity && item.primaryAction && onOpen && item.rank !== undefined && (
            <TextButton onClick={() => onOpen(item)} style={{ minHeight: 32, fontSize: rem(13), padding: 0 }}>
              {item.primaryAction.label}
            </TextButton>
          )}
        </span>
      </div>
      {(item.status || hasExplanation) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: spacing.md, paddingLeft: ROW_INDENT, marginTop: 2 }}>
          {item.status && <StatusBadge label={item.status} tone={statusTone(item.status)} />}
          {hasExplanation && (
            <button type="button" onClick={onToggleExpand} aria-expanded={isExpanded} aria-controls={panelId} style={WHY_BUTTON_STYLE}>
              Why?
            </button>
          )}
        </div>
      )}
      {/* Goal Continuity on Home V1 (DR4-C) -- secondary to the title and
          status above (own row, caption-sized, muted), present for every
          lifecycle state that carries a real goalContext, including
          COMPLETED -- never fabricated when no association exists. */}
      {goalContext && (
        <div style={{ paddingLeft: ROW_INDENT, marginTop: 2, ...typography.caption, color: tokens.textMuted }}>
          {isCompleted ? `Completed · Supports ${goalContext.goal.title}` : `Supports ${goalContext.goal.title}`}
        </div>
      )}
      {recovery && <div style={{ paddingLeft: ROW_INDENT, marginTop: spacing.xs }}>{recovery}</div>}
      {isOpportunity && (
        <div style={{ paddingLeft: ROW_INDENT, marginTop: spacing.sm }}>
          <PrimaryButton onClick={() => onPlan?.(item)} disabled={isPlanning} style={{ padding: '6px 16px', fontSize: rem(13) }}>
            {isPlanning ? 'Planning…' : 'Plan'}
          </PrimaryButton>
        </div>
      )}
      {isExpanded && hasExplanation && (
        <div id={panelId} style={{ paddingLeft: ROW_INDENT, marginTop: spacing.sm, display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ ...typography.caption, color: tokens.textMuted, fontWeight: 600 }}>Why this time?</div>
          {explanationLines.map((line, index) => (
            <div key={index} style={{ ...typography.caption, color: tokens.textSecondary }}>
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** AURA-UX-02-I2 -- the timeline panel reads as one card (the quiet card's
 * fill, edge and shadow; legacy values are identical to the previous panel). */
const timelinePanelTheme: React.CSSProperties = {
  background: tokens.cardBg,
  border: `1px solid ${tokens.cardBorder}`,
  boxShadow: tokens.cardShadow,
};

const WHY_BUTTON_STYLE: React.CSSProperties = { ...typography.caption, color: 'var(--as-gulika)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 };

const VISUALLY_HIDDEN: React.CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 };
