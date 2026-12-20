'use client';

import React, { useCallback, useEffect, useRef } from 'react';
import { useSessionState } from '../lib/sessionOperation';
import { holdUnsavedChanges, setLeavePrompter } from '../lib/unsavedChanges';
import { DestructiveButton, ModalShell, PrimaryButton, useModalA11y } from './ui';

/** For an editor: holds the page while `unsaved` is true (lib/unsavedChanges.ts). */
export function useUnsavedChanges(unsaved: boolean) {
  useEffect(() => (unsaved ? holdUnsavedChanges() : undefined), [unsaved]);
}

/** The one question asked before unsaved text is discarded. Mounted once, by Home's page. */
export function UnsavedChangesDialog() {
  const [pending, setPending] = useSessionState<{ proceed: () => void } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const keepRef = useRef<HTMLDivElement>(null);
  // Looked up when focus moves: the dialog's content appears one render after it opens.
  const firstButton = useRef({ get current() { return keepRef.current?.querySelector('button') ?? null; } }).current;
  const keep = useCallback(() => setPending(null), [setPending]);

  useEffect(() => setLeavePrompter((proceed) => setPending({ proceed })), [setPending]);
  useModalA11y({ isOpen: pending !== null, onClose: keep, dialogRef, initialFocusRef: firstButton });

  if (!pending) return null;
  return (
    <ModalShell
      dialogRef={dialogRef}
      labelledBy="unsaved-changes-title"
      describedBy="unsaved-changes-text"
      title="Leave without saving?"
      description="What you wrote isn't saved yet and will be lost."
    >
      <div ref={keepRef} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <PrimaryButton onClick={keep}>Keep writing</PrimaryButton>
        <DestructiveButton style={{ minHeight: 44 }} onClick={() => { setPending(null); pending.proceed(); }}>Leave without saving</DestructiveButton>
      </div>
    </ModalShell>
  );
}
