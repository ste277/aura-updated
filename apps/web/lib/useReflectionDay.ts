'use client';

import { useCallback, useRef, type MutableRefObject } from 'react';
import { loadReflection, saveReflection, type ReflectionChange, type ReflectionSaveResult } from './reflectionClient';
import type { ReflectionRecord } from './reflectionRules';
import { useSessionFetch, useSessionState } from './sessionOperation';

export interface ReflectionDay {
  /** The calendar day shown, fixed when it was opened: passing midnight never moves what is being written. */
  date: string;
  status: 'loading' | 'loaded' | 'error';
  record: ReflectionRecord | null;
}

export interface ReflectionDayControl {
  day: ReflectionDay | null;
  /** Reads `date`. While `keep` is set, another day is not opened under what is being written or was just saved. */
  open: (date: string) => Promise<void>;
  save: (change: ReflectionChange) => Promise<ReflectionSaveResult>;
  /** Set by the screen's journal (useJournalDraft) while words are open, edited or not, or their saving is being confirmed. */
  keep: MutableRefObject<boolean>;
}

/** One day's check-in: what is stored, and saves in the order they were made. */
export function useReflectionDay(): ReflectionDayControl {
  const fetchImpl = useSessionFetch();
  const [day, setDayState] = useSessionState<ReflectionDay | null>(null);
  const dayRef = useRef<ReflectionDay | null>(null);
  const keep = useRef(false);
  const reads = useRef(0);
  const saves = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const setDay = useCallback((next: ReflectionDay) => {
    dayRef.current = next;
    setDayState(next);
  }, [setDayState]);

  const open = useCallback(async (date: string) => {
    const shown = dayRef.current;
    if (shown && shown.date !== date && keep.current) return;
    const read = ++reads.current;
    const savesBefore = saves.current;
    // A day already on screen stays there while it is read again.
    if (shown?.date !== date || shown.status === 'error') setDay({ date, status: 'loading', record: null });
    const outcome = await loadReflection(fetchImpl, date).then((record) => ({ record }), () => null);
    // A newer read, or a save finished meanwhile, knows better.
    if (read !== reads.current || (savesBefore !== saves.current && dayRef.current?.status === 'loaded')) return;
    if (outcome) setDay({ date, status: 'loaded', record: outcome.record });
    else if (dayRef.current?.status !== 'loaded') setDay({ date, status: 'error', record: null });
  }, [fetchImpl, setDay]);

  const save = useCallback((change: ReflectionChange) => {
    const date = dayRef.current?.date;
    if (!date) return Promise.resolve<ReflectionSaveResult>({ kind: 'ended' });
    const run = queue.current.then(async () => {
      // Whatever goes wrong, the screen gets an answer: a save that never ends would lock the words in.
      const result = await saveReflection(fetchImpl, date, change).catch((err): ReflectionSaveResult => ({ kind: 'failed', message: err instanceof Error && err.message ? err.message : 'This could not be saved. Try again.' }));
      if (result.kind === 'saved' || result.kind === 'conflict') {
        saves.current++;
        if (dayRef.current?.date === date) setDay({ date, status: 'loaded', record: result.kind === 'saved' ? result.record : result.current });
      }
      return result;
    });
    queue.current = run.catch(() => undefined);
    return run;
  }, [fetchImpl, setDay]);

  return { day, open, save, keep };
}
