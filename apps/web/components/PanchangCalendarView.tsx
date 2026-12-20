'use client';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';


import React, { useEffect, useMemo, useState } from 'react';
import type { PanchangDay, PanchangDaySummary, PanchangWindowSpan } from '../../../packages/panchang/src/panchangDay';
import type { ObservancePeriodStatus, PanchangCalendarDay } from '../lib/panchangCalendarDay';
import { PANCHANG_EXPLANATIONS, type PanchangExplanationKey } from '../lib/panchangCalendarExplanations';
import { findWindowOverlaps, describeCautionOverlaps, formatCautionOverlapList, type CautionOverlap } from '../../../packages/panchang/src/windowOverlap';
import { isInauspiciousCommencementWindow } from '../../../packages/panchang/src/windows';
import { CANONICAL_WINDOW_LABEL } from '../lib/cautionOverlapText';
import { getGoodForDayCategories } from '../../../packages/recommendation/src/dayActivitySuggestions';
import { getDatePartsInTimezone } from '../lib/timezone';
import { ExploreModeToggle } from './ExploreModeToggle';
import { trackEvent } from '../lib/trackEvent';
import * as theme from './theme';
import { tokens, typography } from './theme';
import { BackLink, PageHeader } from './ui';
import { Icon } from './Icon';

interface PanchangCalendarViewProps {
  timezone: string;
  onBack: () => void;
  /** Only ever called for the current local date -- see section 12 of the
   * brief: a future/past date must never route into a "live" timeline that
   * assumes `now`. */
  onViewTodayRhythm?: () => void;
  onExploreActivities?: () => void;
  /** [Calendar][Muhurtham] toggle entry point (brief section 12). */
  onOpenMuhurtham?: () => void;
  /** External date-jump target, e.g. Muhurtham Finder's "View full Panchang
   * -> " (brief section 14) -- must land on THIS SAME calendar/day-detail
   * implementation, not a second one. Bump initialSelectedDateKey (e.g.
   * Date.now()) alongside a new initialSelectedDate to force re-navigation
   * even to a date that's already selected. */
  initialSelectedDate?: string;
  initialSelectedDateKey?: number;
  /** AURA-PANCHANG-EXPLORE-01 PX-1 -- Find a Time on the selected date
   * (optionally for one Good-for activity). Only offered for today or a
   * future date; Find a Time looks forward. */
  onFindTime?: (handoff: PanchangFindTimeHandoff) => void;
  /** Opens the Birth Profile so the "Your Personal Panchang" card can be filled in. */
  onOpenBirthProfile?: () => void;
}

export interface PanchangFindTimeHandoff {
  date: string;
  activityId?: string;
}

/** GET /api/panchang response: the unchanged PanchangDay plus the PX-1
 * display-only extras (null when they could not be built). */
export type PanchangDayResponse = PanchangDay & { calendar?: PanchangCalendarDay | null };

const WEEKDAY_HEADER = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FAVORABLE_WINDOW_TYPES = new Set(['BRAHMA', 'ABHIJIT']);
const CAUTION_WINDOW_TYPES = new Set(['RAHU_KALAM', 'YAMA', 'GULIKA']);
// AURA-HOME-FIX-02 (H2 item 7) -- the shared display names (lib/cautionOverlapText.ts,
// = the engine's windows.ts labels), so Explore says "Yama Gandam" like every other surface.
const CAUTION_LABEL: Record<string, string> = {
  RAHU_KALAM: CANONICAL_WINDOW_LABEL.RAHU_KALAM!,
  YAMA: CANONICAL_WINDOW_LABEL.YAMA!,
  GULIKA: CANONICAL_WINDOW_LABEL.GULIKA!,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toDateStr(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/** Monday-first grid offset: how many empty leading cells before the 1st. */
export function leadingOffsetForMonth(year: number, month: number): number {
  const jsWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  return (jsWeekday + 6) % 7; // 0=Mon..6=Sun
}

function formatClockTime(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
}

function formatFullDateLabel(dateStr: string, timezone: string): string {
  // Interpret dateStr as a local calendar date (not UTC midnight) by reading
  // it back through a noon instant in the target timezone -- consistent
  // with the day/month APIs' own local-date handling.
  const [y, m, d] = dateStr.split('-').map(Number);
  const approxNoonUTC = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return approxNoonUTC.toLocaleDateString('en-US', { timeZone: timezone, weekday: 'long', month: 'long', day: 'numeric' });
}

function formatShortDateLabel(dateStr: string, timezone: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString('en-US', { timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

/** Calendar-date arithmetic on "YYYY-MM-DD" (no timezone involved). */
export function shiftDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** "until 9:40 PM", or, when the change happens on a later local date
 * (overnight -- PX-0 decision 5), "until 3:12 AM · Sun, Nov 30". */
export function formatUntil(iso: string, selectedDate: string, timezone: string): string {
  const time = formatClockTime(iso, timezone);
  const localDate = getDatePartsInTimezone(timezone, new Date(iso)).dateStr;
  if (localDate === selectedDate) return `until ${time}`;
  const dateLabel = new Date(iso).toLocaleDateString('en-US', { timeZone: timezone, weekday: 'short', month: 'short', day: 'numeric' });
  return `until ${time} · ${dateLabel}`;
}

export function formatDayLength(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} h ${pad2(m)} min`;
}

export function PanchangCalendarView({ timezone, onBack, onViewTodayRhythm, onExploreActivities, onOpenMuhurtham, initialSelectedDate, initialSelectedDateKey, onFindTime, onOpenBirthProfile }: PanchangCalendarViewProps) {
  // I2-R9: this component's requests and effects are bound to its originating session operation.
  const apiFetch = useSessionFetch();
  const sessionOp = useSessionOperation();
  const todayParts = useMemo(() => getDatePartsInTimezone(timezone, new Date()), [timezone]);
  const [displayYear, setDisplayYear] = useSessionState(todayParts.year);
  const [displayMonth, setDisplayMonth] = useSessionState(todayParts.month);
  const [selectedDate, setSelectedDate] = useSessionState<string>(todayParts.dateStr);

  useEffect(() => {
    if (!initialSelectedDate) return;
    const [y, m] = initialSelectedDate.split('-').map(Number);
    if (!y || !m) return;
    setDisplayYear(y);
    setDisplayMonth(m);
    setSelectedDate(initialSelectedDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSelectedDateKey]);

  // The day comes first; the month grid opens on request and closes once a date is picked.
  const [monthOpen, setMonthOpen] = useSessionState(false);
  const [monthSummaries, setMonthSummaries] = useSessionState<PanchangDaySummary[] | null>(null);
  const [monthLoading, setMonthLoading] = useSessionState(true);
  const [monthError, setMonthError] = useSessionState('');

  const [dayDetail, setDayDetail] = useSessionState<PanchangDayResponse | null>(null);
  const [dayLoading, setDayLoading] = useSessionState(true);
  const [dayError, setDayError] = useSessionState('');

  useEffect(() => {
    let cancelled = false;
    setMonthLoading(true);
    setMonthError('');
    apiFetch(`/api/panchang/month?year=${displayYear}&month=${displayMonth}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Unable to load this month.');
        return res.json();
      })
      .then((data: { days: PanchangDaySummary[] }) => {
        if (cancelled) return;
        setMonthSummaries(data.days);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setMonthSummaries(null);
        setMonthError(err.message);
      })
      .finally(() => {
        if (!cancelled) setMonthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [displayYear, displayMonth]);

  useEffect(() => {
    let cancelled = false;
    setDayLoading(true);
    setDayError('');
    sessionOp.track('PANCHANG_DATE_VIEWED');
    apiFetch(`/api/panchang?date=${selectedDate}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Unable to load this date.');
        return res.json();
      })
      .then((data: PanchangDayResponse) => {
        if (cancelled) return;
        setDayDetail(data);
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setDayDetail(null);
        setDayError(err.message);
      })
      .finally(() => {
        if (!cancelled) setDayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedDate]);

  const handlePrevMonth = () => {
    if (displayMonth === 1) {
      setDisplayYear((y) => y - 1);
      setDisplayMonth(12);
    } else {
      setDisplayMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (displayMonth === 12) {
      setDisplayYear((y) => y + 1);
      setDisplayMonth(1);
    } else {
      setDisplayMonth((m) => m + 1);
    }
  };

  const handleToday = () => {
    setDisplayYear(todayParts.year);
    setDisplayMonth(todayParts.month);
    setSelectedDate(todayParts.dateStr);
  };

  // PX-1 previous/next day: keeps the month grid on the selected date's
  // month, so stepping across a month boundary also moves the grid.
  const selectDate = (dateStr: string) => {
    const [y, m] = dateStr.split('-').map(Number);
    setDisplayYear(y);
    setDisplayMonth(m);
    setSelectedDate(dateStr);
  };

  const daysInMonth = new Date(Date.UTC(displayYear, displayMonth, 0)).getUTCDate();
  const leadingOffset = leadingOffsetForMonth(displayYear, displayMonth);
  const summaryByDate = useMemo(() => {
    const map = new Map<string, PanchangDaySummary>();
    (monthSummaries ?? []).forEach((s) => map.set(s.date, s));
    return map;
  }, [monthSummaries]);

  const isSelectedDateToday = selectedDate === todayParts.dateStr;
  const isSelectedDatePast = selectedDate < todayParts.dateStr;

  const overlaps = useMemo(() => (dayDetail ? findWindowOverlaps(dayDetail.windows) : []), [dayDetail]);
  // AURA-HOME-FIX-02 (D3) -- see panchangWindowOverlaps below. `overlaps`
  // above still drives the existing symmetric presence check.
  const overlapsFor = (type: string): CautionOverlap[] =>
    dayDetail && (overlaps.find((o) => o.window.type === type)?.overlaps.length ?? 0) > 0 ? panchangWindowOverlaps(dayDetail.windows, type) : [];
  const goodForDay = useMemo(() => (dayDetail ? getGoodForDayCategories(dayDetail) : []), [dayDetail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 24, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary }}>
      <BackLink label="Explore" onClick={onBack} />
      <PageHeader title="Panchang Calendar" subtitle="What each day holds." />

      {onOpenMuhurtham && <ExploreModeToggle active="calendar" onSelectMuhurtham={onOpenMuhurtham} />}

      <DayNavigation
        selectedDate={selectedDate}
        timezone={timezone}
        isToday={isSelectedDateToday}
        onPrev={() => selectDate(shiftDateStr(selectedDate, -1))}
        onNext={() => selectDate(shiftDateStr(selectedDate, 1))}
        onToday={handleToday}
      />

      <details style={cardStyle} data-panchang-month open={monthOpen} onToggle={(e) => setMonthOpen((e.target as HTMLDetailsElement).open)}>
        <summary style={summaryStyle}>
          <span style={{ ...typography.bodyStrong, flex: 1 }}>Choose another date</span>
          <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
        </summary>
        <div style={{ marginTop: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
            <button type="button" onClick={handlePrevMonth} aria-label="Previous month" style={monthNavButtonStyle}><Icon name="chevronLeft" size={18} /></button>
            <span style={{ fontSize: 16, fontWeight: 700, minWidth: 150, textAlign: 'center' }}>{MONTH_NAMES[displayMonth - 1]} {displayYear}</span>
            <button type="button" onClick={handleNextMonth} aria-label="Next month" style={monthNavButtonStyle}><Icon name="chevronRight" size={18} /></button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', textAlign: 'center', fontSize: theme.rem(12), color: tokens.textMuted, fontWeight: 600, marginBottom: 8 }}>
          {WEEKDAY_HEADER.map((label) => <span key={label}>{label}</span>)}
        </div>

        {monthLoading ? (
          <CalendarSkeleton />
        ) : monthError ? (
          <div style={errorBoxStyle}>{monthError}</div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
            {Array.from({ length: leadingOffset }, (_, i) => <div key={`pad-${i}`} />)}
            {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
              const dateStr = toDateStr(displayYear, displayMonth, day);
              const summary = summaryByDate.get(dateStr);
              const isSelected = selectedDate === dateStr;
              const isToday = dateStr === todayParts.dateStr;
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => { setSelectedDate(dateStr); setMonthOpen(false); }}
                  aria-pressed={isSelected}
                  aria-label={`${dateStr}${summary ? `, ${summary.nakshatra.name}` : ''}${isToday ? ', today' : ''}`}
                  style={{
                    ...dayCellStyle,
                    background: isSelected ? tokens.accent : 'transparent',
                    color: isSelected ? tokens.onAccent : tokens.textPrimary,
                    border: isSelected ? `1px solid ${tokens.accent}` : isToday ? `2px solid ${tokens.accent}` : `1px solid ${tokens.borderSubtle}`,
                  }}
                >
                  <span style={{ fontWeight: 700, fontSize: theme.rem(14) }}>{day}</span>
                  {summary && (
                    <span style={{ fontSize: 10, marginTop: 2, color: isSelected ? tokens.onAccent : tokens.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                      {summary.nakshatra.name}
                    </span>
                  )}
                  {summary?.moonPhaseMarker && (
                    <span aria-hidden="true" style={{ position: 'absolute', top: 2, right: 3, fontSize: 8 }}>
                      {summary.moonPhaseMarker === 'FULL_MOON' ? '🌕' : '🌑'}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        </div>
      </details>

      {dayLoading ? (
        <section style={cardStyle}><DetailSkeleton /></section>
      ) : dayError ? (
        <section style={cardStyle}><div style={errorBoxStyle}>{dayError}</div></section>
      ) : dayDetail ? (
        <PanchangDayDetail
          day={dayDetail}
          timezone={timezone}
          isToday={isSelectedDateToday}
          overlapsFor={overlapsFor}
          goodForDay={goodForDay}
          onViewTodayRhythm={isSelectedDateToday ? onViewTodayRhythm : undefined}
          onExploreActivities={onExploreActivities}
          onFindTime={onFindTime && !isSelectedDatePast ? onFindTime : undefined}
          isPast={isSelectedDatePast}
          onOpenBirthProfile={onOpenBirthProfile}
        />
      ) : null}
    </div>
  );
}

function DayNavigation({ selectedDate, timezone, isToday, onPrev, onNext, onToday }: { selectedDate: string; timezone: string; isToday: boolean; onPrev: () => void; onNext: () => void; onToday: () => void }) {
  return (
    <nav aria-label="Selected day" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <button type="button" onClick={onPrev} aria-label="Previous day" style={monthNavButtonStyle}><Icon name="chevronLeft" size={18} /></button>
      <div style={{ ...typography.bodyStrong, flex: 1, minWidth: 0, textAlign: 'center' }} aria-live="polite">
        {formatShortDateLabel(selectedDate, timezone)}
      </div>
      <button type="button" onClick={onNext} aria-label="Next day" style={monthNavButtonStyle}><Icon name="chevronRight" size={18} /></button>
      <button type="button" onClick={onToday} disabled={isToday} aria-label="Go to today" style={{ ...todayButtonStyle, opacity: isToday ? 0.5 : 1 }}>
        Today
      </button>
    </nav>
  );
}

/** One card per part of the day. `glance` makes it a disclosure: the one-line
 * summary stays visible and the detail opens on request. "Learn more" reveals
 * short explanations for the items in the card. */
function DetailCard({ id, title, accent, explanations, glance, children }: { id: string; title: string; accent?: string; explanations?: PanchangExplanationKey[]; glance?: React.ReactNode; children: React.ReactNode }) {
  const [open, setOpen] = useSessionState(false);
  const panelId = `panchang-explain-${id}`;
  const heading = (
    <h2 id={`panchang-card-${id}`} style={{ ...typography.bodyStrong, fontSize: theme.rem(15), display: 'flex', alignItems: 'center', gap: 8 }}>
      {accent && <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: accent, flexShrink: 0 }} />}
      {title}
    </h2>
  );
  const body = (
    <>
      <div style={{ marginTop: 8 }}>{children}</div>
      {explanations && explanations.length > 0 && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={panelId} style={explainToggleStyle}>
          {open ? 'Hide' : 'Learn more'}
        </button>
      )}
      {open && explanations && (
        <div id={panelId} style={explainPanelStyle}>
          {explanations.map((key) => (
            <p key={key} style={{ ...typography.meta, margin: '0 0 8px', lineHeight: 1.5, color: tokens.textSecondary }}>
              {!PANCHANG_EXPLANATIONS[key].startsWith(EXPLANATION_TITLE[key]) && <strong style={{ color: tokens.textPrimary }}>{EXPLANATION_TITLE[key]}. </strong>}
              {PANCHANG_EXPLANATIONS[key]}
            </p>
          ))}
        </div>
      )}
    </>
  );
  if (glance === undefined) {
    return <section style={cardStyle} aria-labelledby={`panchang-card-${id}`} data-panchang-card={id}>{heading}{body}</section>;
  }
  return (
    <details style={cardStyle} data-panchang-card={id}>
      <summary style={summaryStyle}>
        <span style={{ minWidth: 0, flex: 1 }}>
          {heading}
          <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{glance}</span>
        </span>
        <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
      </summary>
      {body}
    </details>
  );
}

const EXPLANATION_TITLE: Record<PanchangExplanationKey, string> = {
  BASIS: 'How these values are taken',
  TITHI: 'Tithi and Paksha',
  NAKSHATRA: 'Nakshatra',
  YOGA: 'Yoga',
  KARANA: 'Karana',
  VARA: 'Vara',
  SUN_TIMES: 'Sun times',
  SURYA_RASHI: 'Surya Rashi',
  CHANDRA_RASHI: 'Chandra Rashi',
  SANKRANTI: 'Sankranti',
  BRAHMA: 'Brahma Muhurta',
  ABHIJIT: 'Abhijit Muhurta',
  RAHU_KALAM: 'Rahu Kalam',
  YAMA: CANONICAL_WINDOW_LABEL.YAMA!,
  GULIKA: 'Gulika Kalam',
  KHARMAS: 'Kharmas',
  ADHIKA_MASA: 'Adhika Masa',
  CHATURMAS: 'Chaturmas',
  TARA_BALA: 'Tara Balam',
  CHANDRA_BALA: 'Chandra Balam',
  JANMA_NAKSHATRA: 'Janma Nakshatra',
};

function InfoRow({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div style={infoRowStyle}>
      <div style={{ ...typography.meta, flexShrink: 0 }}>{label}</div>
      <div style={{ textAlign: 'right', minWidth: 0 }}>
        <div style={{ ...typography.bodyStrong, overflowWrap: 'anywhere' }}>{value}</div>
        {sub && <div style={{ ...typography.meta, marginTop: 2 }}>{sub}</div>}
      </div>
    </div>
  );
}

const OBSERVANCE_LABEL: Record<'kharmas' | 'adhikaMasa' | 'chaturmas', { label: string; key: PanchangExplanationKey }> = {
  kharmas: { label: 'Kharmas', key: 'KHARMAS' },
  adhikaMasa: { label: 'Adhika Masa', key: 'ADHIKA_MASA' },
  chaturmas: { label: 'Chaturmas', key: 'CHATURMAS' },
};

function PanchangDayDetail({
  day,
  timezone,
  isToday,
  overlapsFor,
  goodForDay,
  onViewTodayRhythm,
  onExploreActivities,
  onFindTime,
  isPast,
  onOpenBirthProfile,
}: {
  day: PanchangDayResponse;
  timezone: string;
  isToday: boolean;
  overlapsFor: (type: string) => CautionOverlap[];
  goodForDay: ReturnType<typeof getGoodForDayCategories>;
  onViewTodayRhythm?: () => void;
  onExploreActivities?: () => void;
  onFindTime?: (handoff: PanchangFindTimeHandoff) => void;
  isPast: boolean;
  onOpenBirthProfile?: () => void;
}) {
  const byStart = (a: PanchangWindowSpan, b: PanchangWindowSpan) => Date.parse(a.start) - Date.parse(b.start);
  const favorableWindows = day.windows.filter((w) => FAVORABLE_WINDOW_TYPES.has(w.type)).sort(byStart);
  const cautionWindows = day.windows.filter((w) => CAUTION_WINDOW_TYPES.has(w.type)).sort(byStart);
  const calendar = day.calendar ?? null;
  const until = (iso: string | null) => (iso ? formatUntil(iso, day.date, timezone) : undefined);
  const locationLabel = calendar?.location.cityName ? `${calendar.location.cityName} · ${day.location.timezone}` : day.location.timezone;
  const activeObservances = calendar
    ? (Object.keys(OBSERVANCE_LABEL) as Array<keyof typeof OBSERVANCE_LABEL>).filter((k) => calendar.observances[k] !== 'NOT_IN_EFFECT')
    : [];

  return (
    <>
      <section data-panchang-card="header">
        <h2 style={visuallyHidden}>{formatFullDateLabel(day.date, timezone)}</h2>
        <div style={{ ...typography.meta, marginTop: 4 }} data-panchang-location>{locationLabel}</div>
        <div style={{ ...typography.meta, marginTop: 2 }} data-panchang-basis>
          Values as at 12:00 local time · Lahiri. Uses your profile location.
        </div>
      </section>

      {onViewTodayRhythm && (
        <button type="button" onClick={onViewTodayRhythm} style={{ ...cardStyle, ...summaryStyle, width: '100%', textAlign: 'left', color: tokens.textPrimary }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ ...typography.bodyStrong, display: 'block' }}>Today’s Rhythm</span>
            <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>See these times on the Panchang dial</span>
          </span>
          <Icon name="chevronRight" size={18} />
        </button>
      )}

      <DetailCard id="limbs" title="Panchangam" explanations={['BASIS', 'VARA', 'TITHI', 'NAKSHATRA', 'YOGA', 'KARANA']}>
        <div>
          <InfoRow label="Vara" value={day.panchanga.vara} />
          {/* tithi.name already includes the paksha prefix where relevant
              (e.g. "Shukla Panchami"; "Purnima"/"Amavasya" have none). */}
          <InfoRow label="Tithi" value={day.panchanga.tithi.name} sub={until(day.panchanga.tithi.endsAt)} />
          <InfoRow label="Paksha" value={`${day.panchanga.tithi.paksha} Paksha`} />
          <InfoRow label="Nakshatra" value={day.panchanga.nakshatra.name} sub={until(day.panchanga.nakshatra.endsAt)} />
          <InfoRow label="Yoga" value={day.panchanga.yoga.name} sub={until(day.panchanga.yoga.endsAt)} />
          <InfoRow label="Karana" value={day.panchanga.karana.name} sub={until(day.panchanga.karana.endsAt)} />
        </div>
      </DetailCard>

      <DetailCard id="favorable" title="Supportive times" accent={tokens.positive} explanations={['BRAHMA', 'ABHIJIT']}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {favorableWindows.map((w) => (
            <WindowRow key={w.type} window={w} timezone={timezone} accent={tokens.positive} overlaps={overlapsFor(w.type)} />
          ))}
        </div>
      </DetailCard>

      <DetailCard id="caution" title="Times for care" accent={tokens.danger} explanations={['RAHU_KALAM', 'YAMA', 'GULIKA']}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {cautionWindows.map((w) => (
            <WindowRow key={w.type} window={w} timezone={timezone} accent={tokens.danger} label={CAUTION_LABEL[w.type]} overlaps={overlapsFor(w.type)} />
          ))}
        </div>
      </DetailCard>

      <section style={cardStyle} data-panchang-card="plan">
        <h2 style={{ ...typography.bodyStrong, fontSize: theme.rem(15) }}>Traditionally Suitable Activities</h2>
        {goodForDay.length > 0 ? (
          <>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              {goodForDay.map((category) =>
                onFindTime ? (
                  <button
                    key={category.activityId}
                    type="button"
                    onClick={() => onFindTime({ date: day.date, activityId: category.activityId })}
                    aria-label={`Find a time for ${category.label} on this day`}
                    style={{ ...goodForDayChipStyle, cursor: 'pointer' }}
                  >
                    {category.label}
                  </button>
                ) : (
                  <span key={category.activityId} style={goodForDayChipStyle}>
                    {category.label}
                  </span>
                )
              )}
            </div>
            {onFindTime && <div style={mutedNoteStyle}>Tap one to find a time for it on this day.</div>}
          </>
        ) : (
          <div style={mutedNoteStyle}>No broad category stands out on this day.</div>
        )}
        {onFindTime ? (
          <button type="button" onClick={() => onFindTime({ date: day.date })} style={{ ...findTimeButtonStyle, marginTop: 12 }}>
            Find a time on this day
          </button>
        ) : isPast ? (
          <div style={mutedNoteStyle}>Find a Time looks ahead from today, so it isn&apos;t offered for past dates.</div>
        ) : (
          onExploreActivities && (
            <button type="button" onClick={onExploreActivities} style={{ ...linkButtonStyle, marginTop: 12 }}>
              Explore activities →
            </button>
          )
        )}
      </section>

      <PersonalCard calendar={calendar} timezone={timezone} onOpenBirthProfile={onOpenBirthProfile} />

      <DetailCard id="sun-moon" title="Sun & Moon" glance={`Sunrise ${formatClockTime(day.solar.sunrise, timezone)} · Sunset ${formatClockTime(day.solar.sunset, timezone)}`} explanations={['SUN_TIMES', 'SURYA_RASHI', 'CHANDRA_RASHI', ...(calendar?.sankranti ? (['SANKRANTI'] as PanchangExplanationKey[]) : [])]}>
        <div>
          <InfoRow label="Sunrise" value={formatClockTime(day.solar.sunrise, timezone)} />
          <InfoRow label="Sunset" value={formatClockTime(day.solar.sunset, timezone)} />
          {calendar && <InfoRow label="Daylight midpoint" value={formatClockTime(calendar.solar.solarNoon, timezone)} />}
          {calendar && <InfoRow label="Day length" value={formatDayLength(calendar.solar.dayLengthMinutes)} />}
          {calendar && <InfoRow label="Surya Rashi" value={calendar.rashi.sun} />}
          {calendar && <InfoRow label="Chandra Rashi" value={calendar.rashi.moon} />}
          {calendar?.sankranti && (
            <InfoRow label="Sankranti" value={`Sun enters ${calendar.sankranti.rashi}`} sub={`at ${formatClockTime(calendar.sankranti.at, timezone)}`} />
          )}
        </div>
        {!calendar && <div style={mutedNoteStyle}>More Sun and Moon details aren&apos;t available for this date right now.</div>}
      </DetailCard>

      {activeObservances.length > 0 && calendar && (
        <DetailCard id="observances" title="Periods in effect" glance={activeObservances.map((k) => OBSERVANCE_LABEL[k].label).join(' · ')} explanations={activeObservances.map((k) => OBSERVANCE_LABEL[k].key)}>
          <div>
            {activeObservances.map((k) => (
              <InfoRow key={k} label={OBSERVANCE_LABEL[k].label} value={observanceValue(calendar.observances[k])} />
            ))}
          </div>
        </DetailCard>
      )}
    </>
  );
}

function observanceValue(status: ObservancePeriodStatus): string {
  if (status === 'IN_EFFECT') return 'In effect at noon';
  return 'Can’t be determined here';
}

function PersonalCard({ calendar, timezone, onOpenBirthProfile }: { calendar: PanchangCalendarDay | null; timezone: string; onOpenBirthProfile?: () => void }) {
  const personal = calendar?.personal;
  if (!personal) {
    return (
      <DetailCard id="personal" title="Your Personal Panchang">
        <div style={mutedNoteStyle}>Personal details aren&apos;t available right now.</div>
      </DetailCard>
    );
  }
  if (personal.status === 'NO_BIRTH_PROFILE' || personal.status === 'INVALID_BIRTH_PROFILE') {
    return (
      <DetailCard id="personal" title="Your Personal Panchang">
        <div style={{ ...typography.body, color: tokens.textSecondary }}>
          {personal.status === 'NO_BIRTH_PROFILE'
            ? 'Add your birth date, time and place to see Tara Balam, Chandra Balam and your Janma Nakshatra for this day.'
            : 'Your birth details couldn’t be read. Check your Birth Profile to see personal details for this day.'}
        </div>
        {onOpenBirthProfile && (
          <button type="button" onClick={onOpenBirthProfile} style={{ ...linkButtonStyle, marginTop: 10 }}>
            Open Birth Profile →
          </button>
        )}
      </DetailCard>
    );
  }
  if (personal.status === 'UNAVAILABLE') {
    return (
      <DetailCard id="personal" title="Your Personal Panchang">
        <div style={mutedNoteStyle}>Personal details aren&apos;t available for this date.</div>
      </DetailCard>
    );
  }
  return (
    <DetailCard id="personal" title="Your Personal Panchang" glance={`${personal.taraBala.name} Tara · ${personal.taraBala.favorable ? 'Supportive' : 'Traditionally less supportive'}`} explanations={['JANMA_NAKSHATRA', 'TARA_BALA', 'CHANDRA_BALA']}>
      {personal.isJanmaNakshatraDay && (
        <div style={janmaBadgeStyle} data-janma-day>The Moon is in your Janma Nakshatra at noon</div>
      )}
      <div>
        <InfoRow label="Janma Nakshatra" value={personal.janmaNakshatra} sub={`Moon sign ${personal.janmaRashi}`} />
        <InfoRow label="Tara Balam" value={`${personal.taraBala.name} Tara`} sub={personal.taraBala.favorable ? 'Supportive' : 'Traditionally less supportive'} />
        <InfoRow
          label="Chandra Balam"
          value={`House ${personal.chandraBala.houseFromNatalMoon} from your Moon`}
          sub={personal.chandraBala.favorable ? 'Traditionally favorable' : 'Calls for extra care'}
        />
      </div>
      {personal.nakshatraChangeLaterToday && (
        <div style={mutedNoteStyle}>
          The Moon moves into {personal.nakshatraChangeLaterToday.toNakshatra} at {formatClockTime(personal.nakshatraChangeLaterToday.at, timezone)}, so Tara Balam changes then.
        </div>
      )}
    </DetailCard>
  );
}

/** AURA-HOME-FIX-02 (D3) -- the same shared describeCautionOverlaps helper
 * (epoch-ms axis) every other surface uses: a favourable window lists the
 * cautions it overlaps, a caution window the favourable windows, each with
 * its overlap span and partial/full coverage. */
export function panchangWindowOverlaps(windows: readonly PanchangWindowSpan[], type: string): CautionOverlap[] {
  const target = windows.find((w) => w.type === type);
  if (!target) return [];
  const others = windows
    .filter((w) => w !== target)
    .map((w) => ({ type: w.type, label: windowDisplayLabel(w), start: Date.parse(w.start), end: Date.parse(w.end) }));
  return describeCautionOverlaps(
    Date.parse(target.start),
    Date.parse(target.end),
    others,
    isInauspiciousCommencementWindow(target.type) ? (t) => !isInauspiciousCommencementWindow(t) : undefined
  );
}

/** Display name for a window. AURA-HOME-FIX-02 (H2 item 7): the caution names
 * now use the shared display names (lib/cautionOverlapText.ts), which equal
 * the engine's windows.ts labels ("Yama Gandam") -- one spelling everywhere. */
function windowDisplayLabel(w: PanchangWindowSpan): string {
  return CAUTION_LABEL[w.type] ?? w.label;
}

export function WindowRow({ window, timezone, accent, label, overlaps }: { window: PanchangWindowSpan; timezone: string; accent: string; label?: string; overlaps: CautionOverlap[] }) {
  return (
    <div style={{ borderLeft: `3px solid ${accent}`, paddingLeft: 10 }}>
      <div style={typography.bodyStrong}>{label ?? window.label}</div>
      <div style={{ ...typography.meta, color: tokens.textSecondary, marginTop: 2 }}>
        {formatClockTime(window.start, timezone)} – {formatClockTime(window.end, timezone)}
      </div>
      {overlaps.length > 0 && (
        <div style={{ ...typography.meta, color: tokens.caution, marginTop: 4 }}>
          overlaps {formatCautionOverlapList(overlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapLength / 60000 })))}
          {' '}({overlaps.map((o) => `${formatClockTime(new Date(o.overlapStart).toISOString(), timezone)}–${formatClockTime(new Date(o.overlapEnd).toISOString(), timezone)}`).join(', ')})
        </div>
      )}
    </div>
  );
}

function CalendarSkeleton() {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 5 }}>
      {Array.from({ length: 35 }, (_, i) => (
        <div key={i} style={{ aspectRatio: '1', borderRadius: 8, background: 'var(--as-skeleton)' }} />
      ))}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ height: 20, width: '60%', borderRadius: 6, background: 'var(--as-skeleton)' }} />
      <div style={{ height: 60, borderRadius: 10, background: 'var(--as-skeleton)' }} />
      <div style={{ height: 60, borderRadius: 10, background: 'var(--as-skeleton)' }} />
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  background: tokens.cardBg,
  border: `1px solid ${tokens.cardBorder}`,
  borderRadius: theme.radius.lg,
  boxShadow: tokens.cardShadow,
  padding: theme.spacing.lg,
  boxSizing: 'border-box',
};

const visuallyHidden: React.CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 };

const summaryStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, minHeight: 32, cursor: 'pointer', listStyle: 'none' };

const monthNavButtonStyle: React.CSSProperties = {
  background: tokens.controlBg,
  border: `1px solid ${tokens.borderDefault}`,
  color: tokens.textPrimary,
  borderRadius: 12,
  width: 44,
  height: 44,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 18,
};

const todayButtonStyle: React.CSSProperties = {
  minHeight: 44,
  border: `1px solid ${tokens.accentBorder}`,
  borderRadius: 12,
  background: tokens.accentDim,
  color: tokens.accent,
  fontSize: theme.rem(13),
  fontWeight: 600,
  cursor: 'pointer',
  padding: '0 12px',
};

const dayCellStyle: React.CSSProperties = {
  minHeight: 48,
  borderRadius: 10,
  fontFamily: 'inherit',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  position: 'relative',
  padding: 2,
  minWidth: 0,
};

const infoRowStyle: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '8px 0', borderTop: `1px solid ${tokens.borderSubtle}` };

const explainToggleStyle: React.CSSProperties = { ...theme.linkButtonStyle, fontSize: theme.rem(13), fontWeight: 600, minHeight: 44, marginTop: 4 };

const explainPanelStyle: React.CSSProperties = { paddingTop: 10, borderTop: `1px solid ${tokens.borderSubtle}` };

const mutedNoteStyle: React.CSSProperties = { ...typography.meta, marginTop: 10, lineHeight: 1.45 };

const janmaBadgeStyle: React.CSSProperties = {
  ...typography.meta,
  borderRadius: 10,
  background: tokens.positiveSoft,
  color: tokens.textPrimary,
  padding: '8px 10px',
  fontWeight: 600,
  marginBottom: 8,
};

const findTimeButtonStyle: React.CSSProperties = { ...theme.outlineButtonStyle, width: '100%', minHeight: 44, fontSize: theme.rem(14), fontWeight: 600 };

const errorBoxStyle: React.CSSProperties = { ...theme.errorBoxStyle, fontSize: theme.rem(13), padding: '12px 4px', textAlign: 'center' };

const goodForDayChipStyle: React.CSSProperties = {
  border: `1px solid ${tokens.borderDefault}`,
  borderRadius: 999,
  background: tokens.controlBg,
  color: tokens.textPrimary,
  minHeight: 44,
  display: 'inline-flex',
  alignItems: 'center',
  boxSizing: 'border-box',
  padding: '6px 14px',
  fontSize: theme.rem(13),
  fontWeight: 600,
};

const linkButtonStyle: React.CSSProperties = { ...theme.linkButtonStyle, fontSize: theme.rem(14), minHeight: 44 };
