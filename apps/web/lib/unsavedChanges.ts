/**
 * AURA-UX-02-I3 -- asks before text the user has not saved is discarded. Framework-free.
 *
 * An editor HOLDS the page while it has unsaved text; every supported way out goes through `requestLeave`: the
 * sections and sub-screens, Android's back button, sign-out and the app's own links to other pages. Closing or
 * reloading the page shows the browser's own question (iOS Safari has none).
 *
 * The text itself never comes here, and is never stored on the device: it lives in the editor's memory, which ends
 * with the session (Home is keyed by the session generation).
 */
export type LeavePrompter = (proceed: () => void) => void;

const holds = new Set<symbol>();
let prompter: LeavePrompter | null = null;
let leaving = false;
let unloadAccepted = false;

export const DISCARD_QUESTION = 'Leave without saving? What you wrote will be lost.';

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (unloadAccepted) return;
  event.preventDefault();
  event.returnValue = '';
}

/** Call while there is unsaved text; call the answer when it is saved, discarded or the editor is gone. */
export function holdUnsavedChanges(): () => void {
  const hold = Symbol('unsaved');
  if (holds.size === 0 && typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload);
  holds.add(hold);
  return () => {
    if (!holds.delete(hold) || holds.size > 0 || typeof window === 'undefined') return;
    window.removeEventListener('beforeunload', onBeforeUnload);
  };
}

export function hasUnsavedChanges(): boolean {
  return holds.size > 0;
}

/** The mounted question dialog. Without one, the browser's own question is used. */
export function setLeavePrompter(next: LeavePrompter): () => void {
  prompter = next;
  return () => {
    if (prompter === next) prompter = null;
  };
}

/** Runs `proceed` now, or after the user agrees to lose the unsaved text. Declining does nothing at all. */
export function requestLeave(proceed: () => void): void {
  if (leaving || !hasUnsavedChanges()) {
    proceed();
    return;
  }
  const accept = () => {
    leaving = true;
    // Already answered: the browser must not ask a second time if this leads to another page.
    unloadAccepted = true;
    setTimeout(() => { unloadAccepted = false; }, 2000);
    try {
      proceed();
    } finally {
      leaving = false;
    }
  };
  if (prompter) prompter(accept);
  else if (window.confirm(DISCARD_QUESTION)) accept();
}
