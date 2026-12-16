/**
 * AURA-B5 (NOTIFY-01) -- the device's local Panchang window alerts, made
 * account-safe. No Capacitor or browser import: lib/windowNotifications.ts
 * supplies the native adapter, tests supply a fake one.
 *
 * Rules:
 *  - Permission is never requested here except through
 *    requestPermission(), which only an explicit user action calls. sync()
 *    only CHECKS it; without it nothing is scheduled and the app carries on.
 *  - Every native operation runs one at a time (a single queue), each bounded
 *    by a timeout, so a clear can never be overtaken by an older sync.
 *  - sync() belongs to one account: it re-checks `isCurrent()` after every
 *    await, and a clear() (sign-out, account change, deletion) makes every
 *    sync started before it stale, so a pending sync can never recreate the
 *    previous account's alerts. A schedule that completes after it went
 *    stale is cancelled again at once.
 *  - Aura schedules no other local notifications, so "Aura's alerts" are all
 *    pending local notifications (this also removes alerts scheduled by older
 *    app versions, which carried no account tag).
 *  - Failures never throw into the UI: each call reports what happened.
 */

export type AlertPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface AlertSpec {
  title: string;
  body: string;
  minutesFromNow: number;
}

export interface NativeAlerts {
  isNative(): boolean;
  checkPermission(): Promise<AlertPermission>;
  requestPermission(): Promise<AlertPermission>;
  /** Pending local notifications; `account` is the tag Aura scheduled them with (absent on pre-B5 ones). */
  pending(): Promise<Array<{ id: number; account?: string }>>;
  cancel(ids: number[]): Promise<void>;
  schedule(alerts: Array<{ id: number; title: string; body: string; at: Date; account: string }>): Promise<void>;
}

export type SyncOutcome = 'scheduled' | 'nothing-to-schedule' | 'not-enabled' | 'not-permitted' | 'stale' | 'unsupported' | 'failed';

export const ALERT_OP_TIMEOUT_MS = 5000;

class OpTimeout extends Error {}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new OpTimeout('window alert operation timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Maps a native permission answer onto the four states the UI shows. */
export function normalizePermission(display: string | undefined): AlertPermission {
  if (display === 'granted') return 'granted';
  if (display === 'denied') return 'denied';
  return 'prompt';
}

export function createWindowAlertScheduler(native: NativeAlerts, opts: { timeoutMs?: number; now?: () => number } = {}) {
  const timeoutMs = opts.timeoutMs ?? ALERT_OP_TIMEOUT_MS;
  const now = opts.now ?? (() => Date.now());
  // Bumped by every clear() and every new sync(): an operation started under an older value is stale.
  let generation = 0;
  // AURA-B5.1: true while a cancellation could not be confirmed (alerts may still be on the device).
  // Cleared by the next confirmed cancellation -- every sync and clear retries it.
  let cancelFailed = false;
  const listeners = new Set<() => void>();
  const setCancelFailed = (value: boolean) => {
    if (cancelFailed === value) return;
    cancelFailed = value;
    for (const l of [...listeners]) l();
  };
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  async function cancelWhere(match: (p: { id: number; account?: string }) => boolean): Promise<void> {
    const ids = (await withTimeout(native.pending(), timeoutMs)).filter(match).map((p) => p.id);
    if (ids.length > 0) await withTimeout(native.cancel(ids), timeoutMs);
  }
  const cancelAll = () => cancelWhere(() => true);
  // Ids are unique per sync, so a late-landing older schedule never replaces a newer one's alerts.
  let idBase = 0;

  return {
    /** Current permission, without ever prompting. */
    async permission(): Promise<AlertPermission> {
      if (!native.isNative()) return 'unsupported';
      try {
        return await withTimeout(native.checkPermission(), timeoutMs);
      } catch {
        return 'prompt';
      }
    },

    /** ONLY for an explicit user action (e.g. "Turn on window alerts"). A denial is reported, never thrown. */
    async requestPermission(): Promise<AlertPermission> {
      if (!native.isNative()) return 'unsupported';
      try {
        const current = await withTimeout(native.checkPermission(), timeoutMs);
        if (current === 'granted') return current;
        // The OS dialog waits for the user: no timeout on the request itself.
        return await native.requestPermission();
      } catch {
        // A plugin error is not a user's denial: report "not yet allowed", never "blocked in settings".
        return 'prompt';
      }
    },

    /**
     * Replaces the pending alerts with this account's alerts for the rest of today.
     * Never prompts. Stale (another sync or a clear started since, or the
     * account is no longer current) -> nothing is left scheduled by this call.
     * B5.1: `enabled` is the account's own explicit "Turn on window alerts"
     * choice; an OS permission alone (e.g. from the pre-B5 automatic prompt)
     * is never treated as consent, so without it nothing is scheduled.
     */
    sync(account: string, specs: readonly AlertSpec[], isCurrent: () => boolean, enabled = false): Promise<SyncOutcome> {
      if (!native.isNative()) return Promise.resolve('unsupported');
      const mine = ++generation;
      const live = () => mine === generation && isCurrent();
      return enqueue(async (): Promise<SyncOutcome> => {
        if (!live()) return 'stale';
        try {
          const permission = await withTimeout(native.checkPermission(), timeoutMs);
          if (!live()) return 'stale';
          // Remove any leftovers first (this also retries a cancellation that failed earlier).
          try {
            await cancelAll();
            setCancelFailed(false);
          } catch (err) {
            setCancelFailed(true);
            throw err;
          }
          if (!live()) return 'stale';
          if (!enabled) return 'not-enabled';
          if (permission !== 'granted') return 'not-permitted';
          if (specs.length === 0) return 'nothing-to-schedule';
          const base = now();
          idBase = (idBase + 1) % 20000;
          const firstId = idBase * 100 + 1;
          const alerts = specs.map((spec, i) => ({
            id: firstId + i,
            title: spec.title,
            body: spec.body,
            at: new Date(base + spec.minutesFromNow * 60_000),
            account,
          }));
          const scheduling = native.schedule(alerts);
          try {
            await withTimeout(scheduling, timeoutMs);
          } catch (err) {
            if (err instanceof OpTimeout) {
              // The device may still finish later: if this sync is stale by then, take exactly its alerts back out.
              const mineIds = new Set(alerts.map((a) => a.id));
              scheduling.then(
                () => {
                  if (!live()) void enqueue(() => cancelWhere((p) => mineIds.has(p.id)).catch(() => setCancelFailed(true)));
                },
                () => undefined
              );
            }
            throw err;
          }
          if (!live()) {
            // Went stale while scheduling: take this call's alerts back out.
            await cancelAll().catch(() => setCancelFailed(true));
            return 'stale';
          }
          return 'scheduled';
        } catch {
          return 'failed';
        }
      });
    },

    /**
     * Sign-out, account change or deletion: every earlier sync becomes stale,
     * then all pending alerts are cancelled. Resolves false (never throws) if
     * the device could not confirm it; the next sync or clear tries again.
     */
    clear(): Promise<boolean> {
      generation++;
      if (!native.isNative()) return Promise.resolve(true);
      return enqueue(async () => {
        try {
          await cancelAll();
          setCancelFailed(false);
          return true;
        } catch {
          setCancelFailed(true);
          return false;
        }
      });
    },

    /** AURA-B5.1: whether alerts may still be on the device because a cancellation failed. */
    cancelFailed: () => cancelFailed,
    subscribeCancelFailed(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Test-only: the current generation. */
    __generation: () => generation,
  };
}

export type WindowAlertScheduler = ReturnType<typeof createWindowAlertScheduler>;

/** Per-account preference key (an account's choices never carry over to another account). */
export const ALERT_PREFS_KEY_PREFIX = 'window_notification_prefs_';
/** AURA-B5.1: per-account explicit consent ("Turn on window alerts"). Absent = off. */
export const ALERT_CONSENT_KEY_PREFIX = 'window_alerts_on_';

/** Never inferred from OS permission or pre-B5 settings: only an explicit "Turn on" stores it. */
export function readAlertConsent(storage: Pick<Storage, 'getItem'> | null, account: string): boolean {
  try {
    return storage?.getItem(ALERT_CONSENT_KEY_PREFIX + account) === '1';
  } catch {
    return false;
  }
}
export function writeAlertConsent(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, account: string, on: boolean): boolean {
  try {
    if (!storage) return false;
    if (on) storage.setItem(ALERT_CONSENT_KEY_PREFIX + account, '1');
    else storage.removeItem(ALERT_CONSENT_KEY_PREFIX + account);
    return true;
  } catch {
    return false;
  }
}

export const ALERT_CANCEL_FAILED_TEXT = "Some window alerts may still appear on this device today because Aura couldn't remove them. It will try again.";
/** Pre-B5 device-wide key: read once (see resolveAccountAlertPrefs), then removed. */
export const LEGACY_ALERT_PREFS_KEY = 'window_notification_prefs';

/**
 * AURA-B5.1 -- an account's alert choices. Stored per account. The first
 * account to load after the B5 update inherits the pre-B5 device-wide
 * choices CONSERVATIVELY: an alert stays on only if it is on by default AND
 * was not turned off before, so the update never silently re-enables an
 * alert someone switched off (and never enables one the defaults keep off).
 * An unreadable pre-B5 value counts as "everything off". The device-wide key
 * is then removed. Storage failures fall back to the defaults.
 */
export function resolveAccountAlertPrefs<P extends Record<string, boolean>>(
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  account: string,
  defaults: P
): P {
  try {
    const own = storage.getItem(ALERT_PREFS_KEY_PREFIX + account);
    if (own) return { ...defaults, ...JSON.parse(own) };
    const legacyRaw = storage.getItem(LEGACY_ALERT_PREFS_KEY);
    if (legacyRaw === null) return { ...defaults };
    let legacy: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse(legacyRaw);
      // Only a plain object is a readable pre-B5 value; anything else counts as unreadable (all off).
      legacy = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      legacy = null;
    }
    // On only if on by default AND the pre-B5 value was absent or exactly true (pre-B5 wrote booleans).
    const migrated = Object.fromEntries(
      Object.entries(defaults).map(([k, on]) => [k, Boolean(on) && legacy !== null && (legacy[k] === undefined || legacy[k] === true)])
    ) as P;
    // Storage failures never undo the migration for this session: the conservative result is returned regardless.
    try {
      storage.setItem(ALERT_PREFS_KEY_PREFIX + account, JSON.stringify(migrated));
      storage.removeItem(LEGACY_ALERT_PREFS_KEY);
    } catch {
      // The device-wide key may survive; a later account migrates it again -- conservatively (it can only turn alerts off).
    }
    return migrated;
  } catch {
    return { ...defaults };
  }
}
