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

  const isCurrentMonthView = displayYear === todayParts.year && displayMonth === todayParts.month;
  const isSelectedDateToday = selectedDate === todayParts.dateStr;
  const isSelectedDatePast = selectedDate < todayParts.dateStr;

  const overlaps = useMemo(() => (dayDetail ? findWindowOverlaps(dayDetail.windows) : []), [dayDetail]);
  // AURA-HOME-FIX-02 (D3) -- see panchangWindowOverlaps below. `overlaps`
  // above still drives the existing symmetric presence check.
  const overlapsFor = (type: string): CautionOverlap[] =>
    dayDetail && (overlaps.find((o) => o.window.type === type)?.overlaps.length ?? 0) > 0 ? panchangWindowOverlaps(dayDetail.windows, type) : [];
  const goodForDay = useMemo(() => (dayDetail ? getGoodForDayCategories(dayDetail) : []), [dayDetail]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingBottom: 24, fontFamily: 'sans-serif', color: '#f8fafc' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <button type="button" onClick={onBack} aria-label="Back to Explore" style={backButtonStyle}>
          <span style={{ fontSize: 16, lineHeight: 1 }}>←</span>
          Explore
        </button>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0, lineHeight: 1.2 }}>Panchang Calendar</h1>
          <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 4 }}>What the day holds -- Tithi, Nakshatra, and solar timing windows.</p>
        </div>
      </div>

      {onOpenMuhurtham && <ExploreModeToggle active="calendar" onSelectMuhurtham={onOpenMuhurtham} />}

      <section style={cardStyle}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button type="button" onClick={handlePrevMonth} aria-label="Previous month" style={monthNavButtonStyle}>‹</button>
            <span style={{ fontSize: 16, fontWeight: 700, minWidth: 150, textAlign: 'center' }}>{MONTH_NAMES[displayMonth - 1]} {displayYear}</span>
            <button type="button" onClick={handleNextMonth} aria-label="Next month" style={monthNavButtonStyle}>›</button>
          </div>
          <button type="button" onClick={handleToday} disabled={isCurrentMonthView && isSelectedDateToday} style={{ ...todayButtonStyle, opacity: isCurrentMonthView && isSelectedDateToday ? 0.5 : 1 }}>
            Today
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', textAlign: 'center', fontSize: 10, fontFamily: 'var(--as-font-mono)', color: '#64748b', fontWeight: 700, marginBottom: 8 }}>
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
                  onClick={() => setSelectedDate(dateStr)}
                  aria-pressed={isSelected}
                  aria-label={`${dateStr}${summary ? `, ${summary.nakshatra.name}` : ''}${isToday ? ', today' : ''}`}
                  style={{
                    ...dayCellStyle,
                    background: isSelected ? '#4ade80' : 'transparent',
                    color: isSelected ? '#020617' : '#f8fafc',
                    border: isSelected ? 'none' : isToday ? '1px solid rgba(74, 222, 128, 0.55)' : '1px solid rgba(255, 255, 255, 0.05)',
                  }}
                >
                  <span style={{ fontWeight: 800, fontSize: 12 }}>{day}</span>
                  {summary && (
                    <span style={{ fontSize: 8, marginTop: 2, color: isSelected ? '#065f46' : '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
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
      </section>

      <DayNavigation
        selectedDate={selectedDate}
        timezone={timezone}
        isToday={isSelectedDateToday}
        onPrev={() => selectDate(shiftDateStr(selectedDate, -1))}
        onNext={() => selectDate(shiftDateStr(selectedDate, 1))}
        onToday={handleToday}
      />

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
      <button type="button" onClick={onPrev} aria-label="Previous day" style={dayNavButtonStyle}>‹ Prev</button>
      <div style={{ flex: 1, minWidth: 0, textAlign: 'center', fontSize: 13, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} aria-live="polite">
        {formatShortDateLabel(selectedDate, timezone)}
      </div>
      <button type="button" onClick={onNext} aria-label="Next day" style={dayNavButtonStyle}>Next ›</button>
      <button type="button" onClick={onToday} disabled={isToday} aria-label="Go to today" style={{ ...todayButtonStyle, opacity: isToday ? 0.5 : 1 }}>
        Today
      </button>
    </nav>
  );
}

/** An expandable card: the content is always visible; "Learn more"
 * reveals short explanations for the items in the card. */
function DetailCard({ id, title, accent, explanations, children }: { id: string; title: string; accent?: string; explanations?: PanchangExplanationKey[]; children: React.ReactNode }) {
  const [open, setOpen] = useSessionState(false);
  const panelId = `panchang-explain-${id}`;
  return (
    <section style={cardStyle} aria-labelledby={`panchang-card-${id}`} data-panchang-card={id}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <h2 id={`panchang-card-${id}`} style={{ ...sectionKickerStyle, margin: 0, color: accent ?? sectionKickerStyle.color }}>{title}</h2>
        {explanations && explanations.length > 0 && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={panelId} style={explainToggleStyle}>
            {open ? 'Hide' : 'Learn more'}
          </button>
        )}
      </div>
      <div style={{ marginTop: 10 }}>{children}</div>
      {open && explanations && (
        <div id={panelId} style={explainPanelStyle}>
          {explanations.map((key) => (
            <p key={key} style={{ margin: '0 0 8px', fontSize: 12, lineHeight: 1.5, color: '#cbd5e1' }}>
              {!PANCHANG_EXPLANATIONS[key].startsWith(EXPLANATION_TITLE[key]) && <strong style={{ color: '#f8fafc' }}>{EXPLANATION_TITLE[key]}. </strong>}
              {PANCHANG_EXPLANATIONS[key]}
            </p>
          ))}
        </div>
      )}
    </section>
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
      <div style={{ fontSize: 11, color: '#94a3b8', fontFamily: 'var(--as-font-mono)', textTransform: 'uppercase', letterSpacing: '0.03em', flexShrink: 0 }}>{label}</div>
      <div style={{ textAlign: 'right', minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 800, overflowWrap: 'anywhere' }}>{value}</div>
        {sub && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{sub}</div>}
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
  const favorableWindows = day.windows.filter((w) => FAVORABLE_WINDOW_TYPES.has(w.type));
  const cautionWindows = day.windows.filter((w) => CAUTION_WINDOW_TYPES.has(w.type));
  const calendar = day.calendar ?? null;
  const until = (iso: string | null) => (iso ? formatUntil(iso, day.date, timezone) : undefined);
  const locationLabel = calendar?.location.cityName ? `${calendar.location.cityName} · ${day.location.timezone}` : day.location.timezone;
  const activeObservances = calendar
    ? (Object.keys(OBSERVANCE_LABEL) as Array<keyof typeof OBSERVANCE_LABEL>).filter((k) => calendar.observances[k] !== 'NOT_IN_EFFECT')
    : [];

  return (
    <>
      <section style={cardStyle} data-panchang-card="header">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 17, fontWeight: 800 }}>{formatFullDateLabel(day.date, timezone)}</div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 3 }} data-panchang-location>📍 {locationLabel}</div>
          </div>
          {isToday && <span style={todayBadgeStyle}>Today</span>}
        </div>
        <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 8, lineHeight: 1.45 }} data-panchang-basis>
          Values as at 12:00 local time · Lahiri. Uses your profile location.
        </div>
      </section>

      <DetailCard id="limbs" title="Panchangam · five limbs" explanations={['BASIS', 'VARA', 'TITHI', 'NAKSHATRA', 'YOGA', 'KARANA']}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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

      <DetailCard id="sun-moon" title="☀ Sun & Moon" accent="#facc15" explanations={['SUN_TIMES', 'SURYA_RASHI', 'CHANDRA_RASHI', ...(calendar?.sankranti ? (['SANKRANTI'] as PanchangExplanationKey[]) : [])]}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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

      <DetailCard id="favorable" title="✨ Muhurtham" accent="#4ade80" explanations={['BRAHMA', 'ABHIJIT']}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {favorableWindows.map((w) => (
            <WindowRow key={w.type} window={w} timezone={timezone} accent="#4ade80" overlaps={overlapsFor(w.type)} />
          ))}
        </div>
      </DetailCard>

      <DetailCard id="caution" title="⚠ Caution periods" accent="#fb6b6b" explanations={['RAHU_KALAM', 'YAMA', 'GULIKA']}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {cautionWindows.map((w) => (
            <WindowRow key={w.type} window={w} timezone={timezone} accent="#fb6b6b" label={CAUTION_LABEL[w.type]} overlaps={overlapsFor(w.type)} />
          ))}
        </div>
      </DetailCard>

      {activeObservances.length > 0 && calendar && (
        <DetailCard id="observances" title="Periods in effect" accent="#f59e0b" explanations={activeObservances.map((k) => OBSERVANCE_LABEL[k].key)}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {activeObservances.map((k) => (
              <InfoRow key={k} label={OBSERVANCE_LABEL[k].label} value={observanceValue(calendar.observances[k])} />
            ))}
          </div>
        </DetailCard>
      )}

      <PersonalCard calendar={calendar} timezone={timezone} onOpenBirthProfile={onOpenBirthProfile} />

      <section style={cardStyle} data-panchang-card="plan">
        <h2 style={{ ...sectionKickerStyle, margin: 0, color: '#a78bfa' }}>✨ Traditionally Suitable Activities</h2>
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
                    {category.icon} {category.label} →
                  </button>
                ) : (
                  <span key={category.activityId} style={goodForDayChipStyle}>
                    {category.icon} {category.label}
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
            Find a time on this day →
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

      {onViewTodayRhythm && (
        <button type="button" onClick={onViewTodayRhythm} style={{ ...linkButtonStyle, alignSelf: 'center' }}>
          View today&apos;s rhythm →
        </button>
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
      <DetailCard id="personal" title="Your Personal Panchang" accent="#60a5fa">
        <div style={mutedNoteStyle}>Personal details aren&apos;t available right now.</div>
      </DetailCard>
    );
  }
  if (personal.status === 'NO_BIRTH_PROFILE' || personal.status === 'INVALID_BIRTH_PROFILE') {
    return (
      <DetailCard id="personal" title="Your Personal Panchang" accent="#60a5fa">
        <div style={{ fontSize: 13, color: '#dbe7f4', lineHeight: 1.45 }}>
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
      <DetailCard id="personal" title="Your Personal Panchang" accent="#60a5fa">
        <div style={mutedNoteStyle}>Personal details aren&apos;t available for this date.</div>
      </DetailCard>
    );
  }
  return (
    <DetailCard id="personal" title="Your Personal Panchang" accent="#60a5fa" explanations={['JANMA_NAKSHATRA', 'TARA_BALA', 'CHANDRA_BALA']}>
      {personal.isJanmaNakshatraDay && (
        <div style={janmaBadgeStyle} data-janma-day>The Moon is in your Janma Nakshatra at noon</div>
      )}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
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
      <div style={{ fontSize: 13, fontWeight: 800 }}>{label ?? window.label}</div>
      <div style={{ fontSize: 12, color: '#dbe7f4', marginTop: 2 }}>
        {formatClockTime(window.start, timezone)} – {formatClockTime(window.end, timezone)}
      </div>
      {overlaps.length > 0 && (
        <div style={{ fontSize: 11, color: '#facc15', marginTop: 4 }}>
          ⚠ overlaps {formatCautionOverlapList(overlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapLength / 60000 })))}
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
        <div key={i} style={{ aspectRatio: '1', borderRadius: 8, background: 'rgba(148, 163, 184, 0.08)' }} />
      ))}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ height: 20, width: '60%', borderRadius: 6, background: 'rgba(148, 163, 184, 0.1)' }} />
      <div style={{ height: 60, borderRadius: 10, background: 'rgba(148, 163, 184, 0.08)' }} />
      <div style={{ height: 60, borderRadius: 10, background: 'rgba(148, 163, 184, 0.08)' }} />
    </div>
  );
}

const cardStyle: React.CSSProperties = theme.panelStyle;
const backButtonStyle: React.CSSProperties = theme.backButtonStyle;

const monthNavButtonStyle: React.CSSProperties = {
  background: 'rgba(255, 255, 255, 0.06)',
  border: '1px solid rgba(255, 255, 255, 0.1)',
  color: '#fff',
  borderRadius: 8,
  width: 30,
  height: 30,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 16,
};

const todayButtonStyle: React.CSSProperties = {
  minHeight: 30,
  border: '1px solid rgba(74, 222, 128, 0.3)',
  borderRadius: 10,
  background: 'rgba(74, 222, 128, 0.1)',
  color: '#4ade80',
  fontSize: 12,
  fontWeight: 800,
  cursor: 'pointer',
  padding: '0 12px',
};

const dayCellStyle: React.CSSProperties = {
  aspectRatio: '1',
  borderRadius: 8,
  fontFamily: 'sans-serif',
  cursor: 'pointer',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  position: 'relative',
  padding: 2,
  minWidth: 0,
};

const sectionKickerStyle: React.CSSProperties = { ...theme.sectionKickerStyle, marginTop: 4 };

const infoRowStyle: React.CSSProperties = { ...theme.cellStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 };

const dayNavButtonStyle: React.CSSProperties = {
  ...monthNavButtonStyle,
  width: 'auto',
  minHeight: 36,
  padding: '0 10px',
  fontSize: 12,
  fontWeight: 800,
  flexShrink: 0,
};

const explainToggleStyle: React.CSSProperties = { ...theme.linkButtonStyle, fontSize: 12, minHeight: 32, flexShrink: 0 };

const explainPanelStyle: React.CSSProperties = {
  marginTop: 12,
  paddingTop: 10,
  borderTop: '1px solid rgba(148, 163, 184, 0.16)',
};

const mutedNoteStyle: React.CSSProperties = { fontSize: 12, color: '#94a3b8', marginTop: 10, lineHeight: 1.45 };

const janmaBadgeStyle: React.CSSProperties = {
  border: '1px solid rgba(96, 165, 250, 0.35)',
  borderRadius: 10,
  background: 'rgba(96, 165, 250, 0.1)',
  color: '#dbeafe',
  padding: '8px 10px',
  fontSize: 12,
  fontWeight: 750,
  marginBottom: 8,
};

const findTimeButtonStyle: React.CSSProperties = { ...theme.outlineButtonStyle, width: '100%', minHeight: 44, fontSize: 13 };

const errorBoxStyle: React.CSSProperties = { ...theme.errorBoxStyle, padding: '12px 4px', textAlign: 'center' };

const todayBadgeStyle: React.CSSProperties = {
  border: '1px solid rgba(74, 222, 128, 0.35)',
  borderRadius: 999,
  color: '#4ade80',
  background: 'rgba(74, 222, 128, 0.1)',
  padding: '2px 8px',
  fontSize: 10,
  fontWeight: 850,
};

const goodForDayChipStyle: React.CSSProperties = {
  border: '1px solid rgba(167, 139, 250, 0.35)',
  borderRadius: 999,
  background: 'rgba(167, 139, 250, 0.1)',
  color: '#e4defb',
  padding: '6px 11px',
  fontSize: 12,
  fontWeight: 750,
};

const linkButtonStyle: React.CSSProperties = { ...theme.linkButtonStyle, fontSize: 14 };
