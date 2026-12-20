'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionState } from '../lib/sessionOperation';
import { JOURNAL_MAX_CHARACTERS, MOODS, MOOD_LABEL, OUTPUT_LEVELS, journalLength, normalizeJournal, type Mood, type OutputLevel, type ReflectionRecord } from '../lib/reflectionRules';
import type { ReflectionChange, ReflectionSaveResult } from '../lib/reflectionClient';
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
  text: string;
  /** The stored version this text was started from. */
  revision: number;
  /** The stored day, when it was changed somewhere else meanwhile. */
  conflict?: { current: ReflectionRecord | null };
}
export interface JournalDraftControl {
  draft: JournalDraft | null;
  set: (next: JournalDraft | null) => void;
  unsaved: boolean;
}

/**
 * The text being written, in memory only. The screen that shows the editor owns it, so the text survives the editor
 * being laid out again (Home does so when the evening begins). Unsaved text holds the page (lib/unsavedChanges.ts).
 */
export function useJournalDraft(day: ReflectionDay | null): JournalDraftControl {
  const [draft, set] = useSessionState<JournalDraft | null>(null);
  const unsaved = draft !== null && normalizeJournal(draft.text) !== (day?.record?.notes ?? null);
  useUnsavedChanges(unsaved);
  return { draft, set, unsaved };
}

// ============================================================ the check-in

const QUIET: React.CSSProperties = { minHeight: 44, fontSize: rem(14) };
const ROW: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.lg };

export interface ReflectionEditorProps {
  day: ReflectionDay;
  /** The question above the moods, e.g. "How did today feel?" */
  question: string;
  /** How the day is named inside a sentence: "today", "Friday, December 18". */
  dayName: string;
  journal: JournalDraftControl;
  onSave: (change: ReflectionChange) => Promise<ReflectionSaveResult>;
  onRetryLoad: () => void;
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
export function ReflectionEditor({ day, question, dayName, journal, onSave, onRetryLoad, followedGuidance, showWords = false, renderCompanion }: ReflectionEditorProps) {
  const { record } = day;
  // The choice just made shows at once; the stored one takes over when its save ends.
  const [chosen, setChosen] = useSessionState<{ mood?: Mood | null; outputLevel?: OutputLevel | null }>({});
  const [status, setStatus] = useSessionState<{ kind: 'saving' | 'saved' | 'failed'; text: string } | null>(null);
  const [energyOpen, setEnergyOpen] = useSessionState(false);
  const latest = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const mood = chosen.mood !== undefined ? chosen.mood : record?.mood ?? null;
  const energy = chosen.outputLevel !== undefined ? chosen.outputLevel : record?.outputLevel ?? null;

  const choose = async (change: { mood?: Mood | null; outputLevel?: OutputLevel | null }) => {
    const turn = ++latest.current;
    setChosen((current) => ({ ...current, ...change }));
    setStatus({ kind: 'saving', text: 'Saving…' });
    const result = await onSave(change.outputLevel && followedGuidance !== undefined ? { ...change, followedGuidance } : change);
    if (turn !== latest.current) return; // a later choice speaks for the card
    setChosen({});
    if (result.kind === 'saved') setStatus({ kind: 'saved', text: 'Saved' });
    else if (result.kind === 'failed') setStatus({ kind: 'failed', text: result.message });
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

  const energyShown = energyOpen || energy !== null;
  return (
    <div ref={root} data-reflection-editor={day.date}>
      <h3 id={`reflection-question-${day.date}`} data-reflection-question tabIndex={-1} style={{ ...typography.sectionTitle, fontFamily: 'var(--as-title-font, inherit)', fontWeight: 'var(--as-title-weight, 800)' as unknown as number, outline: 'none' }}>{question}</h3>
      <div role="group" aria-labelledby={`reflection-question-${day.date}`} data-reflection-moods style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', marginTop: spacing.md }}>
        {MOODS.map((value) => <MoodButton key={value} mood={value} selected={mood === value} onClick={() => { if (mood !== value) void choose({ mood: value }); }} />)}
      </div>

      <div style={{ ...ROW, minHeight: 44, justifyContent: 'space-between' }}>
        <span role={status?.kind === 'failed' ? 'alert' : 'status'} data-reflection-status={status?.kind ?? 'none'} style={{ ...typography.body, color: status?.kind === 'failed' ? tokens.danger : tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          {status?.kind === 'saved' && <Icon name="check" size={16} />}
          {status ? status.text : mood === null ? 'Choose what fits, if you like.' : null}
        </span>
        {mood !== null && <TextButton onClick={() => { focusQuestion(); void choose({ mood: null }); }} color={tokens.textMuted} style={QUIET} ariaLabel={`Clear mood, ${MOOD_LABEL[mood]}`}>Clear mood</TextButton>}
      </div>

      {mood !== null && record?.mood === mood && renderCompanion?.({ date: day.date, mood })}

      {energyShown && (
        <EnergyChoice
          value={energy}
          onChoose={(value) => void choose({ outputLevel: value })}
          onClear={() => { focusQuestion(); setEnergyOpen(false); if (energy !== null) void choose({ outputLevel: null }); }}
        />
      )}
      {/* Offered, never asked for. */}
      <Journal dayName={dayName} record={record} journal={journal} onSave={onSave} showWords={showWords} aside={
        !energyShown && mood !== null && <TextButton onClick={() => { setEnergyOpen(true); setTimeout(() => root.current?.querySelector<HTMLElement>('[data-reflection-energy] button')?.focus(), 0); }} style={QUIET}>Add energy</TextButton>
      } />
      <p style={{ ...typography.caption, display: 'flex', alignItems: 'center', gap: 6, marginTop: spacing.sm }}>
        <Icon name="lock" size={14} /> Only you can see your reflections.
      </p>
    </div>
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
function EnergyChoice({ value, onChoose, onClear }: { value: OutputLevel | null; onChoose: (value: OutputLevel) => void; onClear: () => void }) {
  return (
    <div data-reflection-energy style={{ borderTop: `1px solid ${tokens.borderSubtle}`, padding: `${spacing.sm}px 0 ${spacing.md}px` }}>
      <div style={{ ...ROW, justifyContent: 'space-between' }}>
        <span id="reflection-energy-label" style={{ ...typography.bodyStrong, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="energy" size={18} /> Your energy</span>
        <TextButton onClick={onClear} color={tokens.textMuted} style={QUIET} ariaLabel={value ? `Clear energy, ${ENERGY_LABEL[value]}` : 'Close energy'}>{value ? 'Clear energy' : 'Not now'}</TextButton>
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
      <p style={{ ...typography.caption, marginTop: spacing.sm }}>Insights can compare your energy with the activities you log. Your mood and your words are not used.</p>
    </div>
  );
}

// ============================================================ a few private words

function Journal({ dayName, record, journal, onSave, showWords, aside }: { aside?: React.ReactNode; showWords: boolean; dayName: string; record: ReflectionRecord | null; journal: JournalDraftControl; onSave: ReflectionEditorProps['onSave'] }) {
  const { draft, set, unsaved } = journal;
  const stored = record?.notes ?? null;
  const [saving, setSaving] = useSessionState(false);
  const [message, setMessage] = useSessionState<{ kind: 'saved' | 'failed'; text: string } | null>(null);
  const [confirmClear, setConfirmClear] = useSessionState(false);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusSoon = useCallback((selector: string) => setTimeout(() => box.current?.querySelector<HTMLElement>(selector)?.focus(), 0), []);
  const conflict = draft?.conflict;
  useEffect(() => { if (conflict) focusSoon('[data-journal-conflict]'); }, [conflict, focusSoon]);

  const write = () => {
    setMessage(null);
    set({ text: stored ?? '', revision: record?.notesRevision ?? 0 });
    setTimeout(() => field.current?.focus(), 0);
  };
  const close = (text: string | null) => {
    set(null);
    setMessage(text ? { kind: 'saved', text } : null);
    focusSoon('button');
  };
  const send = async (notes: string | null, notesRevision: number, done: string) => {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    const result = await onSave({ notes, notesRevision });
    setSaving(false);
    setConfirmClear(false);
    if (result.kind === 'saved') close(done);
    else if (result.kind === 'conflict') set({ text: notes ?? '', revision: notesRevision, conflict: { current: result.current } });
    else if (result.kind === 'failed') setMessage({ kind: 'failed', text: result.message });
  };

  if (!draft) {
    return (
      <div ref={box} style={ROW}>
        {showWords && stored !== null && <p data-journal-words style={{ ...typography.body, flexBasis: '100%', margin: `${spacing.sm}px 0 0`, fontSize: rem(16), lineHeight: 1.6, color: tokens.textPrimary, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{stored}</p>}
        <TextButton onClick={write} style={QUIET}>{stored === null ? 'Write a few words' : showWords ? 'Edit your words' : 'Read or edit your words'}</TextButton>
        {aside}
        {message && <span role="status" data-journal-status={message.kind} style={{ ...typography.body, color: tokens.textSecondary, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="check" size={16} /> {message.text}</span>}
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
          {message?.kind === 'failed' && <div role="alert"><FieldError>{message.text}</FieldError></div>}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            <PrimaryButton disabled={saving} onClick={() => void send(blank ? null : draft.text, conflict.current?.notesRevision ?? 0, 'Yours is saved')}>{saving ? 'Saving…' : 'Keep mine'}</PrimaryButton>
            <SecondaryButton disabled={saving} style={{ minHeight: 44 }} onClick={() => close('Kept the other version')}>Keep the other</SecondaryButton>
            <TextButton disabled={saving} style={QUIET} onClick={() => { set({ text: draft.text, revision: conflict.current?.notesRevision ?? 0 }); setTimeout(() => field.current?.focus(), 0); }}>Keep writing</TextButton>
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
        onChange={(event) => { setMessage(null); set({ ...draft, text: event.target.value }); }}
        style={{ marginTop: spacing.sm, fontSize: rem(16), lineHeight: 1.5 }}
      />
      <div id={`${id}-state`} style={{ ...ROW, justifyContent: 'space-between', minHeight: 24, marginTop: 4 }}>
        <span role="status" data-journal-status={unsaved ? 'unsaved' : 'unchanged'} style={{ ...typography.caption, color: tokens.textSecondary }}>{saving ? 'Saving…' : unsaved ? 'Not saved yet' : stored !== null ? 'Saved' : ''}</span>
        {length > JOURNAL_MAX_CHARACTERS * 0.9 && <span style={{ ...typography.caption, color: tooLong ? tokens.danger : tokens.textSecondary }}>{length.toLocaleString('en-US')} of {JOURNAL_MAX_CHARACTERS.toLocaleString('en-US')}</span>}
      </div>
      {tooLong && <div role="alert"><FieldError>That&apos;s a little long. Shorten it by {(length - JOURNAL_MAX_CHARACTERS).toLocaleString('en-US')} to save.</FieldError></div>}
      {message?.kind === 'failed' && <div role="alert"><FieldError>{message.text} Your words are still here.</FieldError></div>}
      {confirmClear ? (
        <div role="group" aria-labelledby={`${id}-clear`} style={{ marginTop: spacing.sm }}>
          <p id={`${id}-clear`} data-journal-clear-question tabIndex={-1} style={{ ...typography.body, color: tokens.textPrimary, outline: 'none' }}>Delete your words for {dayName}? They can&apos;t be brought back.</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm }}>
            <SecondaryButton disabled={saving} style={{ minHeight: 44 }} onClick={() => { setConfirmClear(false); setTimeout(() => field.current?.focus(), 0); }}>Keep them</SecondaryButton>
            <DestructiveButton disabled={saving} style={{ minHeight: 44 }} onClick={() => void send(null, draft.revision, 'Your words were deleted')}>Delete</DestructiveButton>
          </div>
        </div>
      ) : (
        <div style={{ ...ROW, marginTop: spacing.sm }}>
          <PrimaryButton disabled={saving || !unsaved || tooLong || blank} onClick={() => void send(draft.text, draft.revision, 'Your words are saved')}>{saving ? 'Saving…' : 'Save'}</PrimaryButton>
          {/* With unsaved text this asks first. */}
          <TextButton disabled={saving} style={QUIET} onClick={() => requestLeave(() => close(null))}>{unsaved ? 'Cancel' : 'Close'}</TextButton>
          {stored !== null && <TextButton disabled={saving} color={tokens.danger} style={{ ...QUIET, marginLeft: 'auto' }} onClick={() => { setConfirmClear(true); focusSoon('[data-journal-clear-question]'); }}>Delete words</TextButton>}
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
