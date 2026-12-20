'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionFetch, useSessionState } from '../lib/sessionOperation';
import { hasContent, loadReflectionHistory } from '../lib/reflectionClient';
import { MOOD_LABEL, type ReflectionRecord } from '../lib/reflectionRules';
import { requestLeave } from '../lib/unsavedChanges';
import { useReflectionDay } from '../lib/useReflectionDay';
import { Icon } from './Icon';
import { ENERGY_LABEL, MOOD_ICON, ReflectionEditor, useJournalDraft } from './ReflectionEditor';
import { LoadingBlock } from './Skeleton';
import { radius, rem, spacing, tokens, typography } from './theme';
import { BackLink, EmptyState, PageHeader, PrimaryButton, SecondaryButton, SectionHeader, SurfaceCard, TextButton, TextInput } from './ui';

const format = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options }).format(new Date(`${date}T00:00:00.000Z`));
/** "Friday, December 18"; with the year when it is not `today`'s. */
export function reflectionDayName(date: string, today: string): string {
  return format(date, { weekday: 'long', month: 'long', day: 'numeric', ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}

interface History {
  status: 'loading' | 'loaded' | 'error';
  days: ReflectionRecord[];
  nextBefore: string | null;
  more: 'idle' | 'loading' | 'error';
}

/**
 * AURA-UX-02-I3 -- You -> My Reflections: the days the user wrote something about, newest first, each open to reading
 * and editing. A quiet record, not a tracker: no counts, streaks, averages or gaps.
 */
export function MyReflectionsView({ today, backLabel = 'You', onBack, onEnergySaved, onUnseenFailure, loggedToday }: { today: string; backLabel?: 'You' | 'Home'; onBack: () => void; onEnergySaved?: () => void; onUnseenFailure?: (message: string) => void; /** Whether activities were logged today, sent with today's energy exactly as Home does. */ loggedToday?: boolean }) {
  const fetchImpl = useSessionFetch();
  const [history, setHistory] = useSessionState<History>({ status: 'loading', days: [], nextBefore: null, more: 'idle' });
  const [openDate, setOpenDate] = useSessionState<string | null>(null);
  const [picking, setPicking] = useSessionState(false);
  const [picked, setPicked] = useSessionState('');
  const { day, open, save, keep } = useReflectionDay();
  const journal = useJournalDraft(keep);
  const root = useRef<HTMLDivElement>(null);
  const scrollBack = useRef(0);

  const load = useCallback(async () => {
    setHistory((current) => ({ ...current, status: 'loading' }));
    const page = await loadReflectionHistory(fetchImpl, null).catch(() => null);
    setHistory(page ? { status: 'loaded', days: page.reflections, nextBefore: page.nextBefore, more: 'idle' } : { status: 'error', days: [], nextBefore: null, more: 'idle' });
  }, [fetchImpl, setHistory]);
  useEffect(() => { void load(); }, [load]);

  const loadMore = async () => {
    const before = history.nextBefore;
    if (!before || history.more === 'loading') return;
    setHistory((current) => ({ ...current, more: 'loading' }));
    const page = await loadReflectionHistory(fetchImpl, before).catch(() => null);
    setHistory((current) => {
      if (!page) return { ...current, more: 'error' };
      const known = new Set(current.days.map((d) => d.date));
      return { ...current, days: [...current.days, ...page.reflections.filter((d) => !known.has(d.date))], nextBefore: page.nextBefore, more: 'idle' };
    });
  };

  const openDay = (date: string) => {
    scrollBack.current = window.scrollY;
    journal.set(null);
    journal.setNotice(null);
    setPicking(false);
    setOpenDate(date);
    void open(date);
    setTimeout(() => { window.scrollTo?.(0, 0); root.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true }); }, 0);
  };
  const closeDay = () => requestLeave(() => {
    const date = openDate;
    journal.set(null);
    journal.setNotice(null);
    setOpenDate(null);
    setTimeout(() => {
      window.scrollTo?.(0, scrollBack.current);
      const row = root.current?.querySelector<HTMLElement>(`[data-reflection-day="${date}"]`) ?? root.current?.querySelector<HTMLElement>('h1');
      row?.focus({ preventScroll: true });
    }, 0);
  });

  if (openDate && day) {
    const name = openDate === today ? 'today' : reflectionDayName(openDate, today);
    return (
      <div ref={root} style={PAGE}>
        <BackLink label="My Reflections" onClick={closeDay} />
        <FocusableHeader title={openDate === today ? 'Today' : name} />
        <SurfaceCard>
          <ReflectionEditor
            key={openDate}
            day={day}
            question={openDate === today ? 'How does today feel?' : 'How did this day feel?'}
            dayName={name}
            journal={journal}
            showWords
            onUnseenFailure={onUnseenFailure}
            followedGuidance={openDate === today ? loggedToday : undefined}
            onSave={async (change) => {
              const result = await save(change);
              if (result.kind === 'saved') {
                // The list follows what was saved; an emptied day leaves it.
                const { record } = result;
                setHistory((current) => {
                  const others = current.days.filter((d) => d.date !== openDate);
                  const beyond = current.nextBefore !== null && openDate < current.nextBefore;
                  return hasContent(record) && !beyond ? { ...current, days: [...others, record].sort((a, b) => (a.date < b.date ? 1 : -1)) } : { ...current, days: others };
                });
                if (change.outputLevel !== undefined) onEnergySaved?.();
              }
              return result;
            }}
            onRetryLoad={() => void open(openDate)}
          />
        </SurfaceCard>
      </div>
    );
  }

  const months = new Map<string, ReflectionRecord[]>();
  for (const d of history.days) months.set(d.date.slice(0, 7), [...(months.get(d.date.slice(0, 7)) ?? []), d]);
  const validPick = /^\d{4}-\d{2}-\d{2}$/.test(picked) && picked <= today && picked >= '1900-01-01';
  return (
    <div ref={root} style={PAGE}>
      <BackLink label={backLabel} onClick={onBack} />
      <FocusableHeader title="My Reflections" subtitle="Your days, in your own words. Only you can see them." />

      {history.status === 'loading' && history.days.length === 0 && <SurfaceCard><LoadingBlock label="Opening your reflections" lines={4} /></SurfaceCard>}
      {history.status === 'error' && (
        <SurfaceCard role="alert">
          <EmptyState title="Couldn't open your reflections" description="Nothing has changed. Check your connection and try again." action={<TextButton onClick={() => void load()} style={{ minHeight: 44 }}>Try again</TextButton>} />
        </SurfaceCard>
      )}
      {history.status === 'loaded' && history.days.length === 0 && (
        <SurfaceCard>
          <EmptyState title="Nothing here yet" description="When you note how a day felt, it's kept here for you to come back to. There's no need to do it every day." action={<PrimaryButton onClick={() => openDay(today)}>Reflect on today</PrimaryButton>} />
        </SurfaceCard>
      )}

      {[...months].map(([month, days]) => (
        <section key={month}>
          <SectionHeader label={format(`${month}-01`, { month: 'long', year: 'numeric' })} />
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: spacing.sm }}>
            {days.map((d) => <li key={d.date}><DayRow record={d} today={today} onOpen={() => openDay(d.date)} /></li>)}
          </ul>
        </section>
      ))}

      {history.nextBefore && (
        <div>
          {history.more === 'error' && <p role="alert" style={{ ...typography.body, color: tokens.danger }}>Couldn&apos;t open earlier days.</p>}
          <SecondaryButton disabled={history.more === 'loading'} style={{ minHeight: 44 }} onClick={() => void loadMore()}>{history.more === 'loading' ? 'Opening…' : history.more === 'error' ? 'Try again' : 'Earlier days'}</SecondaryButton>
        </div>
      )}

      {history.status === 'loaded' && (picking ? (
        <SurfaceCard>
          <form onSubmit={(event) => { event.preventDefault(); if (validPick) openDay(picked); }}>
            <label htmlFor="reflection-pick" style={typography.bodyStrong}>Which day?</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
              <TextInput id="reflection-pick" type="date" autoComplete="off" max={today} min="1900-01-01" value={picked} onChange={(event) => setPicked(event.target.value)} style={{ flex: '1 1 11rem', minWidth: 0, minHeight: 44, fontSize: rem(16) }} />
              <PrimaryButton type="submit" disabled={!validPick}>Open</PrimaryButton>
              <TextButton onClick={() => { setPicking(false); setTimeout(() => root.current?.querySelector<HTMLElement>('#reflection-another-day')?.focus(), 0); }} style={{ minHeight: 44, padding: '0 8px' }}>Cancel</TextButton>
            </div>
            {picked > today && <p role="alert" style={{ ...typography.body, color: tokens.danger, marginTop: spacing.sm }}>That day hasn&apos;t come yet.</p>}
          </form>
        </SurfaceCard>
      ) : (
        <div><TextButton id="reflection-another-day" onClick={() => { setPicked(''); setPicking(true); setTimeout(() => root.current?.querySelector<HTMLElement>('#reflection-pick')?.focus(), 0); }} style={{ minHeight: 44 }}>Reflect on another day</TextButton></div>
      ))}
    </div>
  );
}

const PAGE: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: spacing.xl, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary };

/** PageHeader whose heading can take focus when the view inside this screen changes. */
function FocusableHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.querySelector('h1')?.setAttribute('tabindex', '-1'); }, []);
  return <div ref={ref}><PageHeader title={title} subtitle={subtitle} /></div>;
}

function DayRow({ record, today, onOpen }: { record: ReflectionRecord; today: string; onOpen: () => void }) {
  const facts = [record.mood && MOOD_LABEL[record.mood], record.outputLevel && `${ENERGY_LABEL[record.outputLevel]} energy`].filter(Boolean).join(' · ');
  return (
    <button
      type="button"
      data-reflection-day={record.date}
      onClick={onOpen}
      style={{ width: '100%', display: 'flex', alignItems: 'flex-start', gap: spacing.md, textAlign: 'left', minHeight: 64, padding: spacing.lg, borderRadius: radius.lg, border: `1px solid ${tokens.cardBorder}`, background: tokens.cardBg, boxShadow: tokens.cardShadow, color: tokens.textPrimary, fontFamily: 'inherit', cursor: 'pointer' }}
    >
      <span style={{ color: tokens.traditional, marginTop: 1 }}><Icon name={record.mood ? MOOD_ICON[record.mood] : record.notes ? 'journal' : 'energy'} size={24} /></span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ ...typography.bodyStrong, display: 'block' }}>{record.date === today ? 'Today' : format(record.date, { weekday: 'long', month: 'short', day: 'numeric' })}</span>
        {facts && <span style={{ ...typography.body, display: 'block', color: tokens.textSecondary }}>{facts}</span>}
        {record.notes && <span style={{ ...typography.body, color: tokens.textPrimary, marginTop: 4, display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', whiteSpace: 'pre-line' }}>{record.notes}</span>}
      </span>
      <span style={{ color: tokens.textMuted, alignSelf: 'center' }}><Icon name="chevronRight" size={18} /></span>
    </button>
  );
}
