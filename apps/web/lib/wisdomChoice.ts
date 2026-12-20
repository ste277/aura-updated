/**
 * AURA-WISDOM-05 -- what a reader chose: one tradition, and whether Home may offer an evening reading (off until they
 * turn it on). Kept on this device, per account, and removed at sign-out, when a session has ended, and at account deletion. It can hint at what
 * someone believes, so it is never sent to the server, to analytics or to Ask Aura, and never inferred.
 */
import type { ReadingPassage } from './wisdomReading';

export type WisdomTradition = ReadingPassage['tradition'];
export interface WisdomChoice { tradition: WisdomTradition; evening: boolean }

export const TRADITION_NAME: Record<WisdomTradition, string> = { gita: 'Bhagavad Gita', kural: 'Thirukkural' };
/** Also listed in lib/accountDeletionLocalCleanup.ts. */
export const WISDOM_CHOICE_PREFIX = 'aura_wisdom_choice_';

export function readWisdomChoice(account: string): WisdomChoice | null {
  try {
    const stored = JSON.parse(localStorage.getItem(WISDOM_CHOICE_PREFIX + account) ?? 'null') as Partial<WisdomChoice> | null;
    return stored && (stored.tradition === 'gita' || stored.tradition === 'kural') ? { tradition: stored.tradition, evening: stored.evening === true } : null;
  } catch {
    return null;
  }
}
/** Without storage (private mode) the choice simply lasts as long as the screen. */
export function saveWisdomChoice(account: string, choice: WisdomChoice): void {
  try { localStorage.setItem(WISDOM_CHOICE_PREFIX + account, JSON.stringify(choice)); } catch { /* see above */ }
}
/** One account's choice; without an account (the session ended and nobody is signed in), every choice on the device. */
export function clearWisdomChoice(account: string | null): void {
  try {
    if (account) { localStorage.removeItem(WISDOM_CHOICE_PREFIX + account); return; }
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(WISDOM_CHOICE_PREFIX)) localStorage.removeItem(key);
    }
  } catch { /* nothing was stored */ }
}

/** The evening passage of a day: the next one in a fixed order, the same all evening. Only the date decides. */
export function eveningPassage(passages: readonly ReadingPassage[], tradition: WisdomTradition, date: string): ReadingPassage | null {
  const offered = passages.filter((p) => p.tradition === tradition && p.evening);
  const day = Math.floor(Date.parse(`${date}T00:00:00Z`) / 86_400_000);
  return offered.length > 0 && Number.isFinite(day) ? offered[((day % offered.length) + offered.length) % offered.length] : null;
}
