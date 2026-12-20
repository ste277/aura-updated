'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionState } from '../lib/sessionOperation';
import { JOURNAL_MAX_CHARACTERS, MOODS, MOOD_LABEL, OUTPUT_LEVELS, journalLength, normalizeJournal, type Mood, type OutputLevel, type ReflectionRecord } from '../lib/reflectionRules';
import { reflectionDayName, type ReflectionChange, type ReflectionSaveResult } from '../lib/reflectionClient';
import { requestLeave } from '../lib/unsavedChanges';
import type { ReflectionDay } from '../lib/useReflectionDay';
import { Icon, type IconName } from './Icon';
import { LoadingBlock } from './Skeleton';
import { radius, rem, spacing, tokens, typography } from './theme';
import { DestructiveButton, FieldError, PrimaryButton, SecondaryButton, TextAreaInput, TextButton } from './ui';
import { useUnsavedChanges } from './UnsavedChangesDialog';

export const MOOD_ICON: Record<Mood, IconName> = { HEAVY: 'moodHeavy', LOW: 'moodLow', OKAY: 'moodOkay', GOOD: 'moodGood', BRIGHT: 'moodBright' };
export const ENERGY_LABEL: Record<OutputLevel, string> = { LOW: 'Low', MODERATE: 'Balanced', PEAK_FLOW: 'Strong' };

// ============================================================ the text being written

export interface JournalDraft {
  /** Which writing this is: a save that ends late must not touch a later one, or another day's. */
  id: number;
  text: string;
  /** The stored words this text was started from, and their version. */
  from: string | null;
  revision: number;
  /** The stored day, when it was changed somewhere else meanwhile. */
  conflict?: { current: ReflectionRecord | null };
}
export interface JournalDraftControl {
  draft: JournalDraft | null;
  set: (next: Omit<JournalDraft, 'id'> | null) => void;
  /** The outcome of saving draft `id`: applied only while that same draft is open. */
  settle: (id: number, next: Omit<JournalDraft, 'id'> | null, notice: string | null) => boolean;
  unsaved: boolean;
  /** What became of the words, e.g. "Your words are saved". It outlives the editor being laid out again. */
  notice: string | null;
  setNotice: (text: string | null) => void;
}

/**
 * The text being written, in memory only. The screen that shows the editor owns it, so the text survives the editor
 * being laid out again (Home does so when the evening begins). Unsaved text holds the page (lib/unsavedChanges.ts).
 *
 * `keepDay` (useReflectionDay): words open on one day, even only being read, never end up on another.
 */
export function useJournalDraft(keepDay: React.MutableRefObject<boolean> | undefined): JournalDraftControl {
  const [draft, setDraft] = useSessionState<JournalDraft | null>(null);
  const [notice, setNoticeState] = useSessionState<string | null>(null);
  const now = useRef<{ draft: JournalDraft | null; notice: string | null }>({ draft: null, notice: null });
  const alive = useRef(false);
  const ids = useRef(0);
  const keep = useCallback(() => { if (keepDay) keepDay.current = now.current.draft !== null || now.current.notice !== null; }, [keepDay]);
  // Set at once, not at the next render: a refresh may arrive in between.
  const put = useCallback((draftNow: JournalDraft | null, noticeNow: string | null) => {
    if (!alive.current) return; // the screen is gone: nothing to show, and no day to keep
    now.current = { draft: draftNow, notice: noticeNow };
    keep();
    setDraft(draftNow);
    setNoticeState(noticeNow);
  }, [keep, setDraft, setNoticeState]);
  // An edit keeps its id; anything opened after a close is a new writing.
  const set = useCallback<JournalDraftControl['set']>((next) => put(next && { ...next, id: now.current.draft?.id ?? ++ids.current }, now.current.notice), [put]);
  const setNotice = useCallback((text: string | null) => put(now.current.draft, text), [put]);
  const settle = useCallback<JournalDraftControl['settle']>((id, next, text) => {
    if (!alive.current || now.current.draft?.id !== id) return false;
    put(next && { ...next, id }, text);
    return true;
  }, [put]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (keepDay) keepDay.current = false;
    };
  }, [keepDay]);
  const unsaved = draft !== null && normalizeJournal(draft.text) !== draft.from;
  useUnsavedChanges(unsaved);
  return { draft, set, settle, unsaved, notice, setNotice };
}

// ============================================================ the check-in

const QUIET: React.CSSProperties = { minHeight: 44, fontSize: rem(14) };
const ROW: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.lg };

/** `answer` names one answer of one day. `null`: that same answer was saved after all. */
export type ReportUnseenFailure = (answer: string, message: string | null) => void;

export interface ReflectionEditorProps {
  day: ReflectionDay;
  /** The question above the moods, e.g. "How did today feel?" */
  question: string;
  /** How the day is named inside a sentence: "today", "Friday, December 18". */
  dayName: string;
  journal: JournalDraftControl;
  onSave: (change: ReflectionChange) => Promise<ReflectionSaveResult>;
  onRetryLoad: () => void;
  /** A mood or energy answer that could not be saved after the editor was left: told somewhere still on screen. */
  onUnseenFailure?: ReportUnseenFailure;
  /** Sent with an energy answer for today: whether activities were logged (Insights' comparison uses it). */
  followedGuidance?: boolean;
  /** My Reflections shows the saved words; Home keeps them out of sight until asked. */
  showWords?: boolean;
  /**
   * Integration point for contextual content after a check-in (Wisdom, later). It is given the day and the mood,
   * never the journal text. Nothing uses it yet, and the check-in is complete without it.
   */
  renderCompanion?: (context: { date: string; mood: Mood }) => React.ReactNode;
}

/** One day's check-in: a mood is enough; energy and a few private words are there for whoever wants them. */
export function ReflectionEditor({ day, question, dayName, journal, onSave, onRetryLoad, onUnseenFailure, followedGuidance, showWords = false, renderCompanion }: ReflectionEditorProps) {
  const { record } = day;
  // Each answer has its own progress, so one being saved never hides that the other was not.
  const [progress, setProgress] = useSessionState<{ mood?: Progress<Mood>; outputLevel?: Progress<OutputLevel> }>({});
  const [energyOpen, setEnergyOpen] = useSessionState(false);
  const latest = useRef({ mood: 0, outputLevel: 0 });
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const root = useRef<HTMLDivElement>(null);
  // The choice just made shows at once; the stored one takes over when its save ends.
  const mood = progress.mood?.phase === 'saving' ? progress.mood.value : record?.mood ?? null;
  const energy = progress.outputLevel?.phase === 'saving' ? progress.outputLevel.value : record?.outputLevel ?? null;

  const choose = async (field: 'mood' | 'outputLevel', value: Mood | OutputLevel | null) => {
    const turn = ++latest.current[field];
    const show = (next: Progress<never>) => setProgress((current) => ({ ...current, [field]: next }));
    show({ phase: 'saving', value: value as never });
    const result = await onSave({ [field]: value, ...(field === 'outputLevel' && value && followedGuidance !== undefined ? { followedGuidance } : {}) });
    if (turn !== latest.current[field]) return; // a later choice speaks for this answer
    const answer = `${day.date} ${field}`;
    if (result.kind === 'saved') onUnseenFailure?.(answer, null);
    else if (result.kind === 'failed' && !mounted.current) onUnseenFailure?.(answer, `Your reflection for ${reflectionDayName(day.date, '')} wasn't updated. ${result.message}`);
    if (result.kind === 'saved') show({ phase: 'saved', text: value === null ? 'Cleared' : 'Saved' });
    else if (result.kind === 'failed') show({ phase: 'failed', text: result.message });
  };
  // Removing an answer removes its button: focus goes to the question instead of being lost.
  const focusQuestion = () => root.current?.querySelector<HTMLElement>('[data-reflection-question]')?.focus();

  if (day.status === 'loading') return <div data-reflection-loading><LoadingBlock label="Opening your reflection" lines={3} /></div>;
  if (day.status === 'error') {
    return (
      <div role="alert">
        <p style={{ ...typography.body, color: tokens.textSecondary }}>Couldn&apos;t open your reflection. Nothing has changed.</p>
        <TextButton onClick={onRetryLoad} style={QUIET}>Try again</TextButton>
      </div>
    );
  }

  // Once used, the energy row stays: clearing it does not pull it from under the finger.
  const energyShown = energyOpen || energy !== null || progress.outputLevel !== undefined;
  return (
    <div ref={root} data-reflection-editor={day.date}>
      <h3 id={`reflection-question-${day.date}`} data-reflection-question tabIndex={-1} style={{ ...typography.sectionTitle, fontFamily: 'var(--as-title-font, inherit)', fontWeight: 'var(--as-title-weight, 800)' as unknown as number, outline: 'none' }}>{question}</h3>
      <div role="group" aria-labelledby={`reflection-question-${day.date}`} data-reflection-moods style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', marginTop: spacing.md }}>
        {MOODS.map((value) => <MoodButton key={value} mood={value} selected={mood === value} onClick={() => { if (mood !== value) void choose('mood', value); }} />)}
      </div>

      <div style={{ ...ROW, minHeight: 44, justifyContent: 'space-between' }}>
        <ProgressLine field="mood" progress={progress.mood} idle={mood === null ? 'Choose what fits, if you like.' : null} />
        {mood !== null && <TextButton onClick={() => { focusQuestion(); void choose('mood', null); }} color={tokens.textMuted} style={QUIET} ariaLabel={`Clear mood, ${MOOD_LABEL[mood]}`}>Clear mood</TextButton>}
      </div>

      {mood !== null && record?.mood === mood && renderCompanion?.({ date: day.date, mood })}

      {energyShown && (
        <EnergyChoice
          value={energy}
          progress={progress.outputLevel}
          onChoose={(value) => void choose('outputLevel', value)}
          onClear={() => {
            if (energy !== null) { void choose('outputLevel', null); return; }
            focusQuestion();
            setEnergyOpen(false);
            setProgress((current) => ({ mood: current.mood }));
          }}
        />
      )}
      {/* Offered, never asked for. */}
      <Journal dayName={dayName} record={record} journal={journal} onSave={onSave} showWords={showWords} aside={
        !energyShown && mood !== null && <TextButton onClick={() => { setEnergyOpen(true); setTimeout(() => root.current?.querySelector<HTMLElement>('[data-reflection-energy] button')?.focus(), 0); }} style={QUIET}>Add energy</TextButton>
      } />
      <p style={{ ...typography.caption, display: 'flex', alignItems: 'center', gap: 6, marginTop: spacing.sm }}>
        <Icon name="lock" size={14} /> Only you can see your reflections.
      </p>
      {/* Always there, so assistive technology hears every change; the same words are on screen where they belong. */}
      <div data-reflection-announcer style={VISUALLY_HIDDEN}>
        <span role="status">{spoken('Mood', progress.mood)}</span>
        <span role="status">{spoken('Energy', progress.outputLevel)}</span>
        <span role="status">{journal.notice ?? (journal.unsaved ? 'Not saved yet' : null)}</span>
      </div>
    </div>
  );
}

type Progress<T> = { phase: 'saving'; value: T | null } | { phase: 'saved' | 'failed'; text: string };
const spoken = (name: string, p: Progress<unknown> | undefined) => (p?.phase === 'saved' ? `${name}: ${p.text}` : null);
const VISUALLY_HIDDEN: React.CSSProperties = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 };

/** What became of the last mood or energy choice. Only a failure interrupts; the rest is spoken by the announcer. */
function ProgressLine({ field, progress, idle }: { field: string; progress: Progress<unknown> | undefined; idle: string | null }) {
  const base: React.CSSProperties = { ...typography.body, color: tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 };
  if (progress?.phase === 'failed') return <span key="failed" role="alert" data-reflection-status="failed" data-field={field} style={{ ...base, color: tokens.danger }}>{progress.text}</span>;
  return (
    <span key="quiet" data-reflection-status={progress?.phase ?? 'none'} data-field={field} style={base}>
      {progress?.phase === 'saved' && <Icon name="check" size={16} />}
      {progress ? (progress.phase === 'saving' ? 'Saving…' : progress.text) : idle}
    </span>
  );
}

/** Open icons, no tiles: only the chosen mood has a ground of its own, with a bolder icon and name. */
function MoodButton({ mood, selected, onClick }: { mood: Mood; selected: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-mood={mood}
      onClick={onClick}
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4,
        minWidth: 0, minHeight: 76, padding: '4px 0', border: 'none', borderRadius: radius.md, background: 'transparent', cursor: 'pointer',
        color: selected ? tokens.accent : tokens.textSecondary,
        fontFamily: 'inherit', fontSize: 'min(0.8125rem, 4.2vw)', fontWeight: selected ? 700 : 500,
      }}
    >
      <span data-mood-ground={selected || undefined} style={{ width: 48, height: 48, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: selected ? tokens.surfaceSelected : 'transparent', color: selected ? tokens.accent : tokens.traditional }}>
        <Icon name={MOOD_ICON[mood]} size={30} strokeWidth={selected ? 2.2 : 1.75} />
      </span>
      {MOOD_LABEL[mood]}
    </button>
  );
}

/** Deliberately unlike the moods: words in a quiet row, under its own name. */
function EnergyChoice({ value, progress, onChoose, onClear }: { progress: Progress<OutputLevel> | undefined; value: OutputLevel | null; onChoose: (value: OutputLevel) => void; onClear: () => void }) {
  return (
    <div data-reflection-energy style={{ borderTop: `1px solid ${tokens.borderSubtle}`, padding: `${spacing.sm}px 0 ${spacing.md}px` }}>
      <div style={{ ...ROW, justifyContent: 'space-between' }}>
        <span id="reflection-energy-label" style={{ ...typography.bodyStrong, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="energy" size={18} /> Your energy</span>
        <TextButton onClick={() => { if (value !== null || progress?.phase !== 'saving') onClear(); }} color={tokens.textMuted} style={QUIET} ariaLabel={value ? `Clear energy, ${ENERGY_LABEL[value]}` : 'Close energy'}>{value ? 'Clear energy' : 'Close'}</TextButton>
      </div>
      <div role="group" aria-labelledby="reflection-energy-label" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
        {OUTPUT_LEVELS.map((level) => (
          <button
            key={level}
            type="button"
            aria-pressed={value === level}
            aria-label={`${ENERGY_LABEL[level]} energy`}
            onClick={() => { if (value !== level) onChoose(level); }}
            style={{ flex: '1 1 auto', minHeight: 44, padding: '0 14px', borderRadius: radius.pill, cursor: 'pointer', border: `1px solid ${value === level ? tokens.accent : tokens.borderDefault}`, background: value === level ? tokens.surfaceSelected : 'transparent', color: tokens.textPrimary, fontFamily: 'inherit', fontSize: rem(14), fontWeight: value === level ? 700 : 500 }}
          >
            {ENERGY_LABEL[level]}
          </button>
        ))}
      </div>
      {progress && <div style={{ marginTop: spacing.sm }}><ProgressLine field="energy" progress={progress} idle={null} /></div>}
      <p style={{ ...typography.caption, marginTop: spacing.sm }}>Insights can compare your energy with the activities you log. Your mood and your words are not used.</p>
    </div>
  );
}

// ============================================================ a few private words

function Journal({ dayName, record, journal, onSave, showWords, aside }: { aside?: React.ReactNode; showWords: boolean; dayName: string; record: ReflectionRecord | null; journal: JournalDraftControl; onSave: ReflectionEditorProps['onSave'] }) {
  const { draft, set, settle, unsaved, notice, setNotice } = journal;
  const stored = record?.notes ?? null;
  const [saving, setSaving] = useSessionState(false);
  const [failure, setFailure] = useSessionState<string | null>(null);
  const [confirmClear, setConfirmClear] = useSessionState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusSoon = useCallback((selector: string) => setTimeout(() => box.current?.querySelector<HTMLElement>(selector)?.focus(), 0), []);
  const conflict = draft?.conflict;
  useEffect(() => { if (conflict) focusSoon('[data-journal-conflict]'); }, [conflict, focusSoon]);

  const write = () => {
    setNotice(null);
    set({ text: stored ?? '', from: stored, revision: record?.notesRevision ?? 0 });
    setTimeout(() => field.current?.focus(), 0);
  };
  const close = (text: string | null) => {
    setNotice(text); // before the text goes, so the day stays while this is read
    set(null);
    setFailure(null);
    focusSoon('button');
  };
  const askToDelete = () => { setConfirmClear(true); focusSoon('[data-journal-clear-question]'); };
  const send = async (notes: string | null, notesRevision: number, done: string) => {
    if (saving || !draft) return;
    setSaving(true);
    setFailure(null);
    const result = await onSave({ notes, notesRevision });
    setSaving(false);
    setConfirmClear(false);
    if (result.kind === 'saved') { if (settle(draft.id, null, done)) focusSoon('button'); }
    else if (result.kind === 'conflict') settle(draft.id, { ...draft, text: notes ?? '', conflict: { current: result.current } }, null);
    else if (result.kind === 'failed') setFailure(result.message);
  };

  if (!draft) {
    return (
      <div ref={box} style={ROW}>
        {showWords && stored !== null && <p data-journal-words style={{ ...typography.body, flexBasis: '100%', margin: `${spacing.sm}px 0 0`, fontSize: rem(16), lineHeight: 1.6, color: tokens.textPrimary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{stored}</p>}
        <TextButton onClick={write} style={QUIET}>{stored === null ? 'Write a few words' : showWords ? 'Edit your words' : 'Read or edit your words'}</TextButton>
        {aside}
        {notice && <span data-journal-status="saved" style={{ ...typography.body, color: tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="check" size={16} /> {notice}</span>}
      </div>
    );
  }

  const length = journalLength(normalizeJournal(draft.text) ?? '');
  const tooLong = length > JOURNAL_MAX_CHARACTERS;
  const blank = normalizeJournal(draft.text) === null;
  const id = `journal-${record?.date ?? 'day'}`;

  if (conflict) {
    const theirs = conflict.current?.notes ?? null;
    return (
      <div ref={box} style={{ borderTop: `1px solid ${tokens.borderSubtle}`, paddingTop: spacing.md }}>
        <div data-journal-conflict tabIndex={-1} role="group" aria-labelledby={`${id}-conflict`} style={{ display: 'grid', gap: spacing.md, outline: 'none' }}>
          <div>
            <p id={`${id}-conflict`} style={typography.bodyStrong}>These words were changed somewhere else</p>
            <p style={{ ...typography.body, marginTop: 4 }}>Perhaps on another device or tab. Nothing has been replaced: choose which to keep.</p>
          </div>
          <Version title="Yours, not saved yet" text={blank ? null : draft.text} empty="Cleared" />
          <Version title="Saved somewhere else" text={theirs} empty="Cleared" />
          {failure && <div role="alert"><FieldError>{failure}</FieldError></div>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            <PrimaryButton disabled={saving} onClick={() => void send(blank ? null : draft.text, conflict.current?.notesRevision ?? 0, 'Yours is saved')}>{saving ? 'Saving…' : 'Keep mine'}</PrimaryButton>
            <SecondaryButton disabled={saving} style={{ minHeight: 44 }} onClick={() => close('Kept the other version')}>Keep the other</SecondaryButton>
            <TextButton disabled={saving} style={QUIET} onClick={() => { set({ text: draft.text, from: theirs, revision: conflict.current?.notesRevision ?? 0 }); setTimeout(() => field.current?.focus(), 0); }}>Keep writing</TextButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={box} data-reflection-journal style={{ borderTop: `1px solid ${tokens.borderSubtle}`, paddingTop: spacing.md }}>
      <label htmlFor={id} style={{ ...typography.bodyStrong, display: 'block' }}>A few words about {dayName}</label>
      {/* autoComplete off: the browser must not keep the text for the next visit. */}
      <TextAreaInput
        ref={field}
        id={id}
        value={draft.text}
        rows={5}
        autoComplete="off"
        readOnly={saving}
        hasError={tooLong}
        aria-invalid={tooLong || undefined}
        aria-describedby={`${id}-state`}
        placeholder="Whatever comes to mind."
        onChange={(event) => { setFailure(null); set({ ...draft, text: event.target.value }); }}
        style={{ marginTop: spacing.sm, fontSize: rem(16), lineHeight: 1.5 }}
      />
      <div id={`${id}-state`} style={{ ...ROW, justifyContent: 'space-between', minHeight: 24, marginTop: 4 }}>
        <span data-journal-status={unsaved ? 'unsaved' : 'unchanged'} style={{ ...typography.caption, color: tokens.textSecondary }}>{saving ? 'Saving…' : unsaved ? 'Not saved yet' : stored !== null ? 'Saved' : ''}</span>
        {length > JOURNAL_MAX_CHARACTERS * 0.9 && <span style={{ ...typography.caption, color: tooLong ? tokens.danger : tokens.textSecondary }}>{length.toLocaleString('en-US')} of {JOURNAL_MAX_CHARACTERS.toLocaleString('en-US')}</span>}
      </div>
      {tooLong && <div role="alert"><FieldError>That&apos;s a little long. Shorten it by {(length - JOURNAL_MAX_CHARACTERS).toLocaleString('en-US')} to save.</FieldError></div>}
      {failure && <div role="alert"><FieldError>{failure} Your words are still here.</FieldError></div>}
      {confirmClear ? (
        <div role="group" aria-labelledby={`${id}-clear`} style={{ marginTop: spacing.sm }}>
          <p id={`${id}-clear`} data-journal-clear-question tabIndex={-1} style={{ ...typography.body, color: tokens.textPrimary, outline: 'none' }}>Delete your words for {dayName}? They can&apos;t be brought back.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
            <SecondaryButton disabled={saving} style={{ minHeight: 44 }} onClick={() => { setConfirmClear(false); if (blank) set({ ...draft, text: draft.from ?? '' }); setTimeout(() => field.current?.focus(), 0); }}>Keep them</SecondaryButton>
            <DestructiveButton disabled={saving} style={{ minHeight: 44 }} onClick={() => void send(null, draft.revision, 'Your words were deleted')}>Delete</DestructiveButton>
          </div>
        </div>
      ) : (
        <div style={{ ...ROW, marginTop: spacing.sm }}>
          {/* Saving an emptied field means deleting the words, so it asks the same question. */}
          <PrimaryButton disabled={saving || !unsaved || tooLong} onClick={() => (blank ? askToDelete() : void send(draft.text, draft.revision, 'Your words are saved'))}>{saving ? 'Saving…' : 'Save'}</PrimaryButton>
          {/* With unsaved text this asks first. */}
          <TextButton disabled={saving} style={QUIET} onClick={() => requestLeave(() => close(null))}>{unsaved ? 'Cancel' : 'Close'}</TextButton>
          {stored !== null && <TextButton disabled={saving} color={tokens.danger} style={{ ...QUIET, marginLeft: 'auto' }} onClick={askToDelete}>Delete words</TextButton>}
        </div>
      )}
    </div>
  );
}

function Version({ title, text, empty }: { title: string; text: string | null; empty: string }) {
  return (
    <div style={{ background: tokens.cellBg, borderRadius: radius.md, padding: spacing.md }}>
      <div style={typography.caption}>{title}</div>
      <p style={{ ...typography.body, color: tokens.textPrimary, marginTop: 4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflowY: 'auto' }}>{text ?? <em>{empty}</em>}</p>
    </div>
  );
}
