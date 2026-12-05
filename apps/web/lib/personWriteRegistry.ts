/**
 * AURA-MP-SAVE-01 -- person edits still in flight in this tab, keyed by account AND person.
 *
 * The person editor builds its PATCH as a diff against the row it loaded. If that row is loaded while an earlier
 * edit to the same person is still in flight (the user left My People mid-save -- e.g. switched app tab, which
 * unmounts the view -- and came straight back), the editor shows the PRE-save values and a second save re-sends them,
 * silently reverting the first edit (the API is last-write-wins). The editor therefore waits for an unresolved write
 * to the same person, in the same account, to settle before it loads -- nothing else is blocked: navigation, other
 * people and other accounts are unaffected.
 *
 * Settles on ANY outcome of the request (answered, refused, unconfirmed, aborted by the session ending); the editor
 * then loads whatever the server actually holds. The account key changes on sign-out / account switch, so a
 * different session never waits on the previous one.
 */
import { sessionStore } from './sessionStore';

const pending = new Map<string, Promise<void>>();
const keyFor = (personId: string) => `${sessionStore.account ?? ''}\u0000${personId}`;

/** Record an edit request for this person in the current account until it settles. */
export function trackPersonWrite(personId: string, request: Promise<unknown>): void {
  const key = keyFor(personId);
  const settled: Promise<void> = request.then(
    () => undefined,
    () => undefined
  ).then(() => {
    if (pending.get(key) === settled) pending.delete(key);
  });
  pending.set(key, settled);
}

/** The unresolved edit to this person in the current account, if any (resolves when it settles; never rejects). */
export function unresolvedPersonWrite(personId: string): Promise<void> | null {
  return pending.get(keyFor(personId)) ?? null;
}
