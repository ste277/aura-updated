'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionFetch, useSessionOperation, useSessionState } from '../lib/sessionOperation';
import { formatGoalActivityRhythmWeeklyProgressLabel, type GoalActivityRhythmView } from '../lib/goalsPresentation';
import { calendarWeeks, confirmedLogs, countOf, countWeekActivities, DAY_PART_WORDS, summarizeRecentActivities } from '../lib/insightsPage';
import { todayDateKey } from '../lib/insightsTimezone';
import { formatDay, MOOD_ICON } from '../lib/dayPresentation';
import { MOOD_LABEL, MOODS, type Mood } from '../lib/reflectionRules';
import type { LoggedEntryItem } from './CalendarViewSection';
import { Icon } from './Icon';
import { LoadingBlock } from './Skeleton';
import { radius, rem, spacing, tokens, typography } from './theme';
import { BackLink, EmptyState, PageHeader, PrimaryButton, SectionHeader, SurfaceCard, TextButton } from './ui';

// The parts of GET /api/insights/reporting this page shows.
export interface SuggestionView {
  id: string;
  signal: 'AWAITING_CONFIRMATION' | 'PLANNING_OVERLOAD' | 'REPEATED_RESCHEDULING' | 'WEEKLY_GOAL_OPPORTUNITY';
  message: string;
  cta: { label: string; action: 'OPEN_PLAN_REVIEW' | 'OPEN_GOAL'; goalId?: string; planId?: string; planFilter?: 'AWAITING_CONFIRMATION' };
}
export interface GoalView {
  id: string;
  title: string;
  kind: 'RHYTHM' | 'FINITE' | 'MIXED' | 'EMPTY';
  activities: { id: string; title: string; derivedState: string; paused: boolean; rhythm: GoalActivityRhythmView }[];
}
export interface InsightsReport {
  week: { startDate: string; endDate: string; plans: { ahead: number; skipped: number; moved: number } };
  goals: GoalView[];
  awaitingConfirmation: { count: number };
  suggestions?: { primary: SuggestionView | null; secondary: SuggestionView[] } | null;
}
type Loaded<T> = { status: 'loading' } | { status: 'error' } | { status: 'loaded'; value: T };

function isReport(v: unknown): v is InsightsReport {
  const r = v as InsightsReport | null;
  return Boolean(r?.week?.plans && typeof r.week.startDate === 'string' && Array.isArray(r.goals) && r.awaitingConfirmation);
}
function isMoods(v: unknown): v is { moods: { date: string; mood: Mood }[] } {
  const moods = (v as { moods?: unknown } | null)?.moods;
  return Array.isArray(moods) && moods.every((m) => typeof m?.date === 'string' && MOODS.includes(m.mood));
}

const MAX_WORTH_NOTICING = 2;
const MAX_GOALS = 4;
const LINK: React.CSSProperties = { minHeight: 44, fontSize: rem(14) };

export interface InsightsViewProps {
  onBack: () => void;
  backLabel?: string;
  timezone: string;
  logEntries: LoggedEntryItem[];
  /** Whether `logEntries` is the whole list: without it nothing is said about activities, least of all that there are none. */
  logsStatus: 'loading' | 'loaded' | 'error';
  onReloadLogs: () => Promise<void>;
  onOpenPlan: () => void;
  onOpenPlanReview: (target?: { planId?: string; planFilter?: 'AWAITING_CONFIRMATION' }) => void;
  onOpenActivityLog: () => void;
  onOpenMyRhythm: () => void;
  onOpenReflections: () => void;
}

/**
 * AURA-UX-02 Insights -- one short page about the user's own week: what they did and planned, at most two things worth
 * a look, their goals, the last 30 days and their moods as they noted them. Facts only: no scores, streaks, averages or
 * comparisons, and nothing that links moods, activities and timing. A section with nothing to say is not shown.
 */
export function InsightsView({ onBack, backLabel = 'You', timezone, logEntries, logsStatus, onReloadLogs, onOpenPlan, onOpenPlanReview, onOpenActivityLog, onOpenMyRhythm, onOpenReflections }: InsightsViewProps) {
  const fetchImpl = useSessionFetch();
  const [report, setReport] = useSessionState<Loaded<InsightsReport>>({ status: 'loading' });
  const [moods, setMoods] = useSessionState<Loaded<{ date: string; mood: Mood }[]>>({ status: 'loading' });
  const [retrying, setRetrying] = useSessionState(false);
  const turn = useRef(0);

  const read = useCallback(async (url: string): Promise<unknown> => {
    try {
      const res = await fetchImpl(url);
      return res.ok ? await res.json() : null;
    } catch { return null; }
  }, [fetchImpl]);
  const loadReport = useCallback(async () => {
    const mine = turn.current;
    const body = await read('/api/insights/reporting');
    if (mine === turn.current) setReport(isReport(body) ? { status: 'loaded', value: body } : { status: 'error' });
  }, [read, setReport]);
  const loadMoods = useCallback(async () => {
    const mine = turn.current;
    const body = await read('/api/daily-assistant/reflection/moods');
    if (mine === turn.current) setMoods(isMoods(body) ? { status: 'loaded', value: body.moods } : { status: 'error' });
  }, [read, setMoods]);
  // Read each time the page is opened, so it agrees with what was just done elsewhere.
  useEffect(() => {
    void loadReport();
    void loadMoods();
    return () => { turn.current++; };
  }, [loadReport, loadMoods]);

  const failed = [logsStatus === 'error' && 'your activities', moods.status === 'error' && 'your moods', report.status === 'error' && 'your plans and goals'].filter((x): x is string => Boolean(x));
  // Only what is missing is read again; the rest of the page stays as it is.
  const retry = async () => {
    if (retrying) return;
    const mine = turn.current;
    setRetrying(true);
    await Promise.all([logsStatus === 'error' && onReloadLogs(), moods.status === 'error' && loadMoods(), report.status === 'error' && loadReport()]);
    if (mine === turn.current) setRetrying(false);
  };
  const hadFailure = useRef(false);
  useEffect(() => {
    // "Try again" worked and its button is gone: the keyboard goes to the title, not to nowhere.
    if (hadFailure.current && failed.length === 0 && document.activeElement === document.body) focusTitle();
    hadFailure.current = failed.length > 0;
  }, [failed.length]);

  const now = new Date();
  const recent = summarizeRecentActivities(logEntries, timezone, now);
  const everLogged = confirmedLogs(logEntries).length > 0;
  const logged = logsStatus === 'loaded';
  // Shown together, so nothing jumps and nothing half-ready is read as a fact.
  const loading = report.status === 'loading' || moods.status === 'loading' || logsStatus === 'loading';
  const goals = goalFacts(report.status === 'loaded' ? report.value.goals : []);
  const hasGoals = goals.lines.length + goals.quiet > 0;
  const week = report.status === 'loaded' ? report.value.week : null;
  const weekPlans = week ? week.plans.ahead + week.plans.moved + week.plans.skipped : 0;
  const noted = moods.status === 'loaded' ? moods.value : [];
  const nothingYet = failed.length === 0 && !loading && !everLogged && weekPlans === 0 && !hasGoals && noted.length === 0 && !(report.status === 'loaded' && suggestionsOf(report.value).length > 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xxl, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary }}>
      <BackLink label={backLabel} onClick={onBack} />
      <PageHeader title="Insights" />
      {loading ? (
        <SurfaceCard><LoadingBlock label="Gathering your week" lines={6} /></SurfaceCard>
      ) : nothingYet ? (
        <SurfaceCard>
          <EmptyState title="Your week will show here" description="Plan something, or log what you do, and you'll find it gathered on this page." action={<PrimaryButton onClick={onOpenPlan}>Plan something</PrimaryButton>} />
        </SurfaceCard>
      ) : (
        <>
          {failed.length > 0 && (
            <div role="alert">
              <p style={{ ...typography.body, color: tokens.textSecondary }}>Couldn&apos;t load {listed(failed)}. Nothing has changed.</p>
              <TextButton onClick={() => void retry()} style={LINK}>{retrying ? 'Trying again…' : 'Try again'}</TextButton>
            </div>
          )}
          {week && (logged || weekPlans > 0) && <WeekAtAGlance week={week} activities={logged ? countWeekActivities(logEntries, week, timezone) : null} />}
          {report.status === 'loaded' && <WorthNoticing report={report.value} onOpenPlanReview={onOpenPlanReview} />}
          {hasGoals && <Goals goals={goals} onOpenMyRhythm={onOpenMyRhythm} />}
          {logged && everLogged && <Activities recent={recent} today={todayDateKey(timezone, now)} onOpenActivityLog={onOpenActivityLog} />}
          {noted.length > 0 && <Moods moods={noted} onOpenReflections={onOpenReflections} />}
          {logged && recent.total > 0 && <TimingDetails periods={recent.periods} />}
        </>
      )}
    </div>
  );
}

function focusTitle() {
  const title = document.querySelector<HTMLElement>('h1');
  title?.setAttribute('tabindex', '-1');
  title?.focus();
}
function listed(parts: string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

// ============================================================ 1. the week

function WeekAtAGlance({ week, activities }: { week: InsightsReport['week']; activities: { total: number; planned: number } | null }) {
  const { ahead, moved, skipped } = week.plans;
  const plans = [
    ahead > 0 && `${countOf(ahead, 'plan', 'plans')} still ahead`,
    moved > 0 && `${countOf(moved, 'plan', 'plans')} moved`,
    skipped > 0 && `${countOf(skipped, 'plan', 'plans')} skipped`,
  ].filter(Boolean).join(' · ');
  return (
    <section data-insights="week">
      <SectionHeader label="Your week at a glance" />
      {activities && (
        <p style={{ margin: 0, fontFamily: 'var(--as-title-font, inherit)', fontSize: rem(20), lineHeight: 1.35, fontWeight: 600 }}>
          {activities.total === 0 ? 'No activities yet this week.' : `${countOf(activities.total, 'activity', 'activities')} this week${fromPlans(activities)}.`}
        </p>
      )}
      {plans && <p style={{ ...typography.body, fontSize: rem(15), color: tokens.textSecondary, marginTop: spacing.sm }}>{plans}</p>}
      <p style={{ ...typography.caption, marginTop: spacing.sm }}>{weekDays(week)}</p>
    </section>
  );
}
function fromPlans({ total, planned }: { total: number; planned: number }): string {
  if (planned === 0) return '';
  if (planned === total) return total === 1 ? ', from your plans' : ', all from your plans';
  return `, ${planned} from your plans`;
}
function weekDays({ startDate, endDate }: { startDate: string; endDate: string }): string {
  const day = (date: string) => formatDay(date, { weekday: 'short', month: 'short', day: 'numeric' });
  return `${day(startDate)} to ${day(endDate)}`;
}

// ============================================================ 2. worth noticing

function suggestionsOf(report: InsightsReport): SuggestionView[] {
  return [report.suggestions?.primary, ...(report.suggestions?.secondary ?? [])].filter((s): s is SuggestionView => Boolean(s));
}
/** The server's own finding, with the number or name that makes it specific where the report has it. */
function wordingOf(suggestion: SuggestionView, report: InsightsReport): string {
  if (suggestion.signal === 'AWAITING_CONFIRMATION' && report.awaitingConfirmation.count > 0) {
    const { count } = report.awaitingConfirmation;
    return `${countOf(count, 'plan', 'plans')} from the last 30 days ${count === 1 ? 'is' : 'are'} still open. Did ${count === 1 ? 'it' : 'they'} happen?`;
  }
  const goal = suggestion.signal === 'WEEKLY_GOAL_OPPORTUNITY' ? report.goals.find((g) => g.id === suggestion.cta.goalId) : undefined;
  return goal ? `There’s room this week for more of “${goal.title}”.` : suggestion.message;
}

function WorthNoticing({ report, onOpenPlanReview }: { report: InsightsReport; onOpenPlanReview: InsightsViewProps['onOpenPlanReview'] }) {
  const sessionOp = useSessionOperation();
  const [putAside, setPutAside] = useSessionState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLElement>(null);
  const shown = suggestionsOf(report).filter((s) => !putAside.has(s.id)).slice(0, MAX_WORTH_NOTICING);
  const aside = (id: string) => {
    setPutAside((current) => new Set(current).add(id));
    // Its button is gone: focus goes to the next one, or to the page title when this was the last.
    setTimeout(() => {
      const next = box.current?.querySelector<HTMLElement>('button');
      if (next) next.focus();
      else focusTitle();
    }, 0);
  };
  if (shown.length === 0) return null;
  return (
    <section ref={box} data-insights="noticing">
      <SectionHeader label="Worth noticing" />
      <SurfaceCard>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {shown.map((s, i) => (
            <li key={s.id} data-suggestion={s.signal} style={i > 0 ? { borderTop: `1px solid ${tokens.borderSubtle}`, marginTop: spacing.sm, paddingTop: spacing.md } : undefined}>
              <p style={{ ...typography.body, fontSize: rem(15), color: tokens.textPrimary }}>{wordingOf(s, report)}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: spacing.lg }}>
                <TextButton style={LINK} onClick={() => { if (s.cta.action === 'OPEN_GOAL' && s.cta.goalId) sessionOp.navigate(`/goals/${s.cta.goalId}`); else onOpenPlanReview({ planId: s.cta.planId, planFilter: s.cta.planFilter }); }}>{s.cta.label}</TextButton>
                <TextButton style={LINK} color={tokens.textMuted} ariaLabel={`Not now: ${wordingOf(s, report)}`} onClick={() => aside(s.id)}>Not now</TextButton>
              </div>
            </li>
          ))}
        </ul>
      </SurfaceCard>
    </section>
  );
}

// ============================================================ 3. goals

interface GoalLine { id: string; title: string; text: string; weekly: boolean; routine: boolean }
interface GoalFacts {
  lines: GoalLine[];
  /** Weekly goals with nothing done or planned yet: told together, once, instead of one after another. */
  quiet: number;
}
/** One line per goal that has something to say, weekly routines first. */
function goalFacts(goals: readonly GoalView[]): GoalFacts {
  const lines: GoalLine[] = [];
  const quiet: GoalLine[] = [];
  for (const goal of goals) {
    const rhythms = goal.activities.flatMap((a) => (a.rhythm.kind === 'N_PER_WEEK' ? [a.rhythm] : []));
    // What was set aside or paused is not waiting to be done (My Rhythm leaves it out too), but what was done of it was done.
    const current = goal.activities.filter((a) => a.derivedState !== 'DISMISSED');
    const routine = current.some((a) => a.rhythm.kind === 'N_PER_WEEK' && !a.paused);
    const once = current.filter((a) => a.rhythm.kind === 'NONE');
    const onceDone = once.filter((a) => a.derivedState === 'COMPLETED').length;
    const sum = (key: 'completedThisWeek' | 'committedThisWeek') => rhythms.reduce((n, r) => n + r[key], 0);
    const done = sum('completedThisWeek');
    const planned = sum('committedThisWeek');
    const weekly = done + planned > 0;
    if (!weekly && once.length === 0) {
      if (routine) quiet.push({ id: goal.id, title: goal.title, text: 'Nothing done or planned yet this week', weekly: true, routine });
      continue;
    }
    const parts = [
      weekly && formatGoalActivityRhythmWeeklyProgressLabel({ ...rhythms[0], completedThisWeek: done, committedThisWeek: planned }),
      once.length > 0 && `${onceDone} of ${rhythms.length > 0 ? countOf(once.length, 'one-time activity', 'one-time activities') : once.length} completed`,
    ];
    lines.push({ id: goal.id, title: goal.title, text: parts.filter(Boolean).join(' · '), weekly, routine: routine || weekly });
  }
  lines.sort((a, b) => Number(b.weekly) - Number(a.weekly));
  return quiet.length === 1 ? { lines: [...lines, quiet[0]], quiet: 0 } : { lines, quiet: quiet.length };
}

function Goals({ goals: { lines, quiet }, onOpenMyRhythm }: { goals: GoalFacts; onOpenMyRhythm: () => void }) {
  const sessionOp = useSessionOperation();
  const more = lines.length - MAX_GOALS;
  return (
    <section data-insights="goals">
      <SectionHeader label="Making time for what matters" />
      {lines.length > 0 && <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: spacing.md }}>
        {lines.slice(0, MAX_GOALS).map((goal) => (
          <li key={goal.id}>
            <span style={{ ...typography.bodyStrong, fontSize: rem(15), display: 'block', overflowWrap: 'anywhere' }}>{goal.title}</span>
            <span style={{ ...typography.body, color: tokens.textSecondary }}>{goal.text}</span>
          </li>
        ))}
      </ul>}
      {quiet > 0 && <p style={{ ...typography.body, color: tokens.textSecondary, marginTop: lines.length > 0 ? spacing.md : 0 }}>{lines.length > 0 ? `${quiet} other goals have` : `${quiet} goals have`} nothing done or planned yet this week.</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: spacing.lg }}>
        {(quiet > 0 || lines.some((g) => g.routine)) && <TextButton style={LINK} onClick={onOpenMyRhythm}>My Rhythm →</TextButton>}
        <TextButton style={LINK} onClick={() => { sessionOp.navigate('/goals'); }}>{more > 0 ? `Goals, ${more} more →` : 'Goals →'}</TextButton>
      </div>
    </section>
  );
}

// ============================================================ 4. activities

function Activities({ recent, today, onOpenActivityLog }: { recent: ReturnType<typeof summarizeRecentActivities>; today: string; onOpenActivityLog: () => void }) {
  return (
    <section data-insights="activities">
      <SectionHeader label="Your activities" />
      <p style={{ ...typography.body, fontSize: rem(15), color: tokens.textPrimary }}>
        {recent.total === 0 ? 'No activities in the last 30 days.' : `${countOf(recent.total, 'activity', 'activities')} in the last 30 days${recent.mostly ? `, most with a time ${DAY_PART_WORDS[recent.mostly]}` : ''}.`}
      </p>
      {recent.total > 0 && <ActivityCalendar days={recent.days} today={today} />}
      <TextButton style={LINK} onClick={onOpenActivityLog}>Activity Log →</TextButton>
    </section>
  );
}

function ActivityCalendar({ days, today }: { days: { date: string; count: number }[]; today: string }) {
  const spoken = days.filter((d) => d.count > 0).map((d) => `${formatDay(d.date, { month: 'long', day: 'numeric' })}: ${d.count}`).join(', ');
  const cell: React.CSSProperties = { width: '100%', maxWidth: 40, aspectRatio: '1', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', justifySelf: 'center', fontSize: 'min(0.8125rem, 4vw)' };
  return (
    <div style={{ marginTop: spacing.md, maxWidth: 360 }}>
      <div role="img" aria-label={`Activities per day. ${spoken}.`} data-activity-calendar style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((letter, i) => <span key={i} style={{ ...typography.caption, textAlign: 'center' }}>{letter}</span>)}
        {calendarWeeks(days).flat().map((d, i) => (d === null ? <span key={`pad-${i}`} /> : (
          <span key={d.date} data-date={d.date} data-count={d.count} style={{ ...cell, background: d.count >= 3 ? tokens.accent : d.count > 0 ? tokens.surfaceSelected : 'transparent', color: d.count >= 3 ? tokens.onAccent : d.count > 0 ? tokens.textPrimary : tokens.textMuted, fontWeight: d.date === today ? 700 : 500, boxShadow: d.date === today ? `inset 0 0 0 1.5px ${tokens.accent}` : undefined }}>
            {Number(d.date.slice(8))}
          </span>
        )))}
      </div>
      <p aria-hidden="true" style={{ ...typography.caption, marginTop: spacing.sm }}>Light: 1 or 2 activities. Dark: 3 or more.</p>
    </div>
  );
}

// ============================================================ 5. moods

const MAX_MOODS = 14;

function Moods({ moods, onOpenReflections }: { moods: { date: string; mood: Mood }[]; onOpenReflections: () => void }) {
  return (
    <section data-insights="moods">
      <SectionHeader label="How your days felt" />
      <p style={{ ...typography.caption, margin: `0 0 ${spacing.md}px` }}>{moods.length > MAX_MOODS ? `Your latest ${MAX_MOODS}` : 'The last 30 days'}</p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(max(44px, 3.4rem), 1fr))', rowGap: spacing.md }}>
        {moods.slice(-MAX_MOODS).map(({ date, mood }) => (
          <li key={date} data-mood-day={date} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, textAlign: 'center' }}>
            <span style={{ color: tokens.traditional }}><Icon name={MOOD_ICON[mood]} size={26} /></span>
            <span style={{ fontSize: rem(13), color: tokens.textPrimary }}>{MOOD_LABEL[mood]}</span>
            <span style={typography.caption}>{formatDay(date, { month: 'short', day: 'numeric' })}</span>
          </li>
        ))}
      </ul>
      <TextButton style={LINK} onClick={onOpenReflections}>My Reflections →</TextButton>
    </section>
  );
}

// ============================================================ 6. timing details

function TimingDetails({ periods }: { periods: { name: string; count: number }[] }) {
  return (
    <details data-insights="timing" style={{ borderTop: `1px solid ${tokens.borderSubtle}` }}>
      <summary style={{ ...typography.bodyStrong, minHeight: 52, display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer', listStyle: 'none', borderRadius: radius.sm }}>
        <h2 style={{ margin: 0, fontSize: 'inherit', fontWeight: 'inherit' }}>Timing details</h2>
        <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={16} /></span>
      </summary>
      <p style={{ ...typography.body, color: tokens.textSecondary }}>The Panchang period at the time recorded for each activity of the last 30 days. For a plan, that is when you marked it done. Each is counted once, also where periods overlap. It says when, not how it went.</p>
      <dl style={{ margin: `${spacing.md}px 0 0`, display: 'grid', gridTemplateColumns: '1fr auto', rowGap: spacing.sm, columnGap: spacing.lg, maxWidth: 360 }}>
        {periods.map(({ name, count }) => (
          <React.Fragment key={name}>
            <dt style={{ ...typography.body, color: tokens.textPrimary }}>{name}</dt>
            <dd style={{ ...typography.body, margin: 0, color: tokens.textPrimary, textAlign: 'right' }}>{count}</dd>
          </React.Fragment>
        ))}
      </dl>
    </details>
  );
}
