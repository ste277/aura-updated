import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { WindowSpan } from '../../../packages/panchang/src/windows';
import {
  computeWindowNotificationSpecs,
  NotificationPrefs,
  DEFAULT_NOTIFICATION_PREFS,
} from './windowNotificationPlanner';
import {
  ALERT_PREFS_KEY_PREFIX,
  LEGACY_ALERT_PREFS_KEY,
  createWindowAlertScheduler,
  normalizePermission,
  type AlertPermission,
  type NativeAlerts,
  type SyncOutcome,
} from './windowAlertScheduler';

export { DEFAULT_NOTIFICATION_PREFS } from './windowNotificationPlanner';
export type { NotificationPrefs } from './windowNotificationPlanner';
export type { AlertPermission, SyncOutcome } from './windowAlertScheduler';

// AURA-B5 (NOTIFY-01): an account's alert choices are stored under its own
// key, so they never apply to another account on this device. The pre-B5
// device-wide key is not read (it may hold another account's choices).
export function loadNotificationPrefs(account: string): NotificationPrefs {
  try {
    localStorage.removeItem(LEGACY_ALERT_PREFS_KEY);
    const raw = localStorage.getItem(ALERT_PREFS_KEY_PREFIX + account);
    if (raw) return { ...DEFAULT_NOTIFICATION_PREFS, ...JSON.parse(raw) };
  } catch {
    // fall through to defaults
  }
  return { ...DEFAULT_NOTIFICATION_PREFS };
}

export function saveNotificationPrefs(account: string, prefs: NotificationPrefs): void {
  try {
    localStorage.setItem(ALERT_PREFS_KEY_PREFIX + account, JSON.stringify(prefs));
  } catch {
    // a full or blocked storage only loses the preference, never the app
  }
}

const capacitorAlerts: NativeAlerts = {
  // Native-only: scheduled web notifications aren't reliable without a push
  // service, so the web build schedules nothing (the in-app WindowShiftToast covers it).
  isNative: () => Capacitor.isNativePlatform(),
  checkPermission: async () => normalizePermission((await LocalNotifications.checkPermissions()).display),
  requestPermission: async () => normalizePermission((await LocalNotifications.requestPermissions()).display),
  pending: async () =>
    (await LocalNotifications.getPending()).notifications.map((n) => ({
      id: n.id,
      account: typeof (n.extra as { account?: unknown } | undefined)?.account === 'string' ? ((n.extra as { account: string }).account) : undefined,
    })),
  cancel: async (ids) => {
    await LocalNotifications.cancel({ notifications: ids.map((id) => ({ id })) });
  },
  schedule: async (alerts) => {
    await LocalNotifications.schedule({
      notifications: alerts.map((a) => ({
        id: a.id,
        title: a.title,
        body: a.body,
        schedule: { at: a.at },
        extra: { kind: 'aura-window-alert', account: a.account },
      })),
    });
  },
};

const scheduler = createWindowAlertScheduler(capacitorAlerts);

/** Current permission; never prompts. */
export function getWindowAlertPermission(): Promise<AlertPermission> {
  return scheduler.permission();
}

/** Call ONLY from an explicit user action ("Turn on window alerts"). */
export function requestWindowAlertPermission(): Promise<AlertPermission> {
  return scheduler.requestPermission();
}

/**
 * (Re)schedules today's remaining window alerts for `account`. Never asks for
 * permission: without it nothing is scheduled. Cancels previous pending
 * alerts first so re-opens/pref-changes never double-notify, and gives up
 * (scheduling nothing) once `isCurrent()` is false or a clear has started.
 */
export function syncWindowNotifications(
  account: string,
  windows: WindowSpan[],
  currentMinuteOfDay: number,
  prefs: NotificationPrefs,
  isCurrent: () => boolean
): Promise<SyncOutcome> {
  const specs = computeWindowNotificationSpecs(windows, currentMinuteOfDay, prefs);
  return scheduler.sync(account, specs, isCurrent);
}

/** Sign-out, account change, deletion: cancels every pending alert and makes earlier syncs stale. Never throws. */
export function clearWindowNotifications(): Promise<boolean> {
  return scheduler.clear();
}
