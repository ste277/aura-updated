/**
 * AURA-ACCOUNT-01-I1 (3.6) -- device state of a DELETED account beyond its
 * activity queue (which lib/accountDeletionClient.ts discards through R19's
 * discardOwned). Run only after a PROVEN deletion. Every step is best effort
 * and bounded; the result says whether all of them succeeded. On a device
 * where this fails, R19's server-side account binding still refuses any replay
 * into another account.
 */

/** Per-account localStorage prefixes (`<prefix><userId>`). */
export const ACCOUNT_LOCAL_STORAGE_PREFIXES = Object.freeze([
  'aura_daily_briefing_last_expanded_date_', // lib/dailyBriefingViewState.ts
  'aura_style_line_dismissed_date_', // lib/styleLineViewState.ts
  'aura_style_line_hidden_', // lib/styleLineViewState.ts
  'window_notification_prefs_', // lib/windowNotifications.ts (AURA-B5: per account)
  'window_alerts_on_', // lib/windowNotifications.ts (AURA-B5.1: per-account explicit consent)
  'aura_wisdom_choice_', // lib/wisdomChoice.ts (AURA-WISDOM-05: the chosen tradition)
]);
/** Device-wide keys that hold the signed-in account's choices. */
export const ACCOUNT_LOCAL_STORAGE_KEYS = Object.freeze([
  'window_notification_prefs', // lib/windowNotifications.ts (pre-B5 device-wide key)
]);

const STEP_TIMEOUT_MS = 5000;

async function bounded(p: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([p.then(() => true, () => false), new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), STEP_TIMEOUT_MS); })]);
    return r;
  } finally {
    clearTimeout(timer);
  }
}

export function removeAccountLocalStorage(owner: string, storage: Pick<Storage, 'removeItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null): boolean {
  if (!storage) return true;
  try {
    for (const p of ACCOUNT_LOCAL_STORAGE_PREFIXES) storage.removeItem(p + owner);
    for (const k of ACCOUNT_LOCAL_STORAGE_KEYS) storage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

async function clearAlertsThroughScheduler(): Promise<boolean> {
  // AURA-B5: the shared window-alert scheduler -- the same queue as every sync,
  // so a sync still in flight for the deleted account cannot schedule again.
  const { clearWindowNotifications } = await import('./windowNotifications');
  return clearWindowNotifications();
}

/** A clear that did not confirm (resolved false) is a failed cleanup step, never "complete". */
export async function cancelNativeNotifications(clear: () => Promise<boolean> = clearAlertsThroughScheduler): Promise<boolean> {
  if (!(await clear())) throw new Error('window alerts were not confirmed cancelled');
  return true;
}

/** The browser's push subscription only: the server row was deleted with the account. */
async function unsubscribeWebPush(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return true;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager?.getSubscription();
  if (subscription) await subscription.unsubscribe();
  return true;
}

export async function cleanupAccountLocalState(owner: string, deps: { clearAlerts?: () => Promise<boolean> } = {}): Promise<boolean> {
  const storageOk = removeAccountLocalStorage(owner);
  const notificationsOk = await bounded(cancelNativeNotifications(deps.clearAlerts));
  const pushOk = await bounded(unsubscribeWebPush());
  return storageOk && notificationsOk && pushOk;
}
