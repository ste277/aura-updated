/**
 * AURA-B5 (NOTIFY-01) -- local window alerts are account-safe and never
 * prompted for automatically.
 *
 * Run with: TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node test/b5WindowAlertsAccountSafety.test.ts
 * (renders components/NotificationSettings.tsx with react-dom/server).
 */
import * as fs from 'fs';
import * as path from 'path';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const React = require('../apps/web/node_modules/react');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { renderToStaticMarkup } = require('../apps/web/node_modules/react-dom/server');
import { createWindowAlertScheduler, resolveAccountAlertPrefs, readAlertConsent, writeAlertConsent, type AlertPermission, type NativeAlerts, ALERT_PREFS_KEY_PREFIX, ALERT_CONSENT_KEY_PREFIX, LEGACY_ALERT_PREFS_KEY, ALERT_CANCEL_FAILED_TEXT } from '../apps/web/lib/windowAlertScheduler';
import { removeAccountLocalStorage, cleanupAccountLocalState } from '../apps/web/lib/accountDeletionLocalCleanup';
import { NotificationSettings, ALERTS_OFF_TEXT, ALERTS_BLOCKED_TEXT, ALERTS_ALLOW_AGAIN_TEXT } from '../apps/web/components/NotificationSettings';
import { DEFAULT_NOTIFICATION_PREFS } from '../apps/web/lib/windowNotificationPlanner';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 400) : ''}`);
  if (!ok) failures++;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Deferred<T> { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** A fake device: pending alerts, a permission state, and optional hooks to delay or fail each call. */
function fakeDevice(init: { native?: boolean; permission?: AlertPermission; askAnswer?: AlertPermission } = {}) {
  const state = {
    native: init.native ?? true,
    permission: init.permission ?? ('prompt' as AlertPermission),
    askAnswer: init.askAnswer ?? ('granted' as AlertPermission),
    pending: new Map<number, { account: string; title: string }>(),
    requests: 0,
    scheduleCalls: 0,
    hooks: {} as Partial<Record<'check' | 'pending' | 'cancel' | 'schedule', () => Promise<void>>>,
  };
  const hook = async (k: keyof typeof state.hooks) => { const h = state.hooks[k]; if (h) await h(); };
  const native: NativeAlerts = {
    isNative: () => state.native,
    checkPermission: async () => { await hook('check'); return state.permission; },
    requestPermission: async () => { state.requests++; state.permission = state.askAnswer; return state.permission; },
    pending: async () => { await hook('pending'); return [...state.pending.entries()].map(([id, p]) => ({ id, account: p.account })); },
    cancel: async (ids) => { await hook('cancel'); for (const id of ids) state.pending.delete(id); },
    schedule: async (alerts) => { state.scheduleCalls++; await hook('schedule'); for (const a of alerts) state.pending.set(a.id, { account: a.account, title: a.title }); },
  };
  return { state, native };
}
const SPECS = [{ title: 'Abhijit starts soon', body: 'in 10 min', minutesFromNow: 30 }, { title: 'Rahu Kalam starts soon', body: 'in 10 min', minutesFromNow: 90 }];
const accountsOf = (s: ReturnType<typeof fakeDevice>['state']) => [...new Set([...s.pending.values()].map((p) => p.account))];

async function main() {
  // ---------------- Permission ----------------
  {
    const d = fakeDevice({ permission: 'prompt' });
    d.state.pending.set(7, { account: 'legacy', title: 'old alert' });
    const s = createWindowAlertScheduler(d.native);
    const r = await s.sync('A', SPECS, () => true, true);
    check('P1 sync never asks for permission (no automatic prompt from Home or launch)', d.state.requests === 0 && r === 'not-permitted', { r, requests: d.state.requests });
    check('P2 without permission nothing is scheduled, and leftover alerts (incl. pre-B5 untagged ones) are removed', d.state.scheduleCalls === 0 && d.state.pending.size === 0);
    check('P3 reading the permission never prompts', (await s.permission()) === 'prompt' && d.state.requests === 0);
    const asked = await s.requestPermission();
    check('P4 permission is requested only through the explicit request call', asked === 'granted' && d.state.requests === 1);
    check('P5 after the explicit grant, sync schedules this account\'s alerts', (await s.sync('A', SPECS, () => true, true)) === 'scheduled' && d.state.pending.size === 2 && accountsOf(d.state).join() === 'A');
  }
  {
    const d = fakeDevice({ permission: 'prompt', askAnswer: 'denied' });
    const s = createWindowAlertScheduler(d.native);
    const asked = await s.requestPermission();
    const r = await s.sync('A', SPECS, () => true, true);
    check('P6 a denial is reported, never thrown, and later syncs schedule nothing without re-prompting', asked === 'denied' && r === 'not-permitted' && d.state.requests === 1 && d.state.pending.size === 0);
    const d2 = fakeDevice({ permission: 'granted' });
    d2.native.requestPermission = async () => { throw new Error('plugin crashed'); };
    d2.state.permission = 'prompt';
    check('P7 a failing permission request resolves to "prompt" (not "blocked"), and the app carries on', (await createWindowAlertScheduler(d2.native).requestPermission()) === 'prompt');
    const d3 = fakeDevice({ permission: 'granted' });
    let asks = 0;
    d3.native.requestPermission = async () => { asks++; return 'granted'; };
    check('P8 an already-granted permission is not asked again', (await createWindowAlertScheduler(d3.native).requestPermission()) === 'granted' && asks === 0);
  }
  {
    const d = fakeDevice({ native: false });
    const s = createWindowAlertScheduler(d.native);
    check('P9 web build: nothing is scheduled, nothing is asked, clear is a no-op success', (await s.sync('A', SPECS, () => true, true)) === 'unsupported' && (await s.requestPermission()) === 'unsupported' && (await s.clear()) === true && d.state.requests === 0);
  }

  // ---------------- Replacement and cancellation ----------------
  {
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    await s.sync('A', SPECS, () => true, true);
    await s.sync('A', SPECS.slice(0, 1), () => true, true);
    check('C1 a re-sync replaces, never doubles, the pending alerts', d.state.pending.size === 1);
    check('C2 clear() cancels every pending alert', (await s.clear()) === true && d.state.pending.size === 0);
    d.state.hooks.cancel = async () => { throw new Error('native cancel failed'); };
    await (async () => { d.state.hooks.cancel = undefined; await s.sync('A', SPECS, () => true, true); d.state.hooks.cancel = async () => { throw new Error('native cancel failed'); }; })();
    const ok = await s.clear();
    check('C3 a failing cancellation resolves false and never throws (fail safe)', ok === false);
    d.state.hooks.cancel = undefined;
    check('C4 the next clear retries and succeeds', (await s.clear()) === true && d.state.pending.size === 0);
  }
  {
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native, { timeoutMs: 30 });
    d.state.hooks.pending = () => new Promise(() => undefined); // the device never answers
    const t0 = Date.now();
    const ok = await s.clear();
    check('C5 a hung device call is bounded: clear resolves false within the timeout', ok === false && Date.now() - t0 < 1000);
    d.state.hooks.pending = undefined;
    check('C6 the queue is not blocked afterwards: the next operation runs', (await s.sync('A', SPECS, () => true, true)) === 'scheduled');
  }

  // ---------------- Account isolation and concurrency ----------------
  {
    // A sync in flight when the user signs out: the clear waits for it, then nothing of A remains.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    const gate = deferred<void>();
    d.state.hooks.schedule = () => gate.promise;
    const syncA = s.sync('A', SPECS, () => true, true);
    await tick(); await tick();
    const cleared = s.clear(); // sign-out while A's schedule is still running
    gate.resolve();
    const [ra, rc] = await Promise.all([syncA, cleared]);
    check('I1 sign-out during an in-flight schedule: nothing of the old account remains', ra === 'stale' && rc === true && d.state.pending.size === 0, { ra, rc, pending: [...d.state.pending.values()] });
  }
  {
    // A sync queued behind other work when the account changes: it never schedules.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    const gate = deferred<void>();
    d.state.hooks.check = () => gate.promise;
    const first = s.sync('A', SPECS, () => true, true);
    const second = s.sync('A', SPECS, () => true, true); // superseded by the clear below
    s.clear();
    d.state.hooks.check = undefined;
    gate.resolve();
    const [r1, r2] = await Promise.all([first, second]);
    await tick();
    check('I2 syncs started before a clear are stale and schedule nothing', r1 === 'stale' && r2 === 'stale' && d.state.scheduleCalls === 0 && d.state.pending.size === 0, { r1, r2, calls: d.state.scheduleCalls });
  }
  {
    // Account switch A -> B: A's sync (isCurrent false by the time it runs) leaves nothing; B's alerts only.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    let current = 'A';
    const gate = deferred<void>();
    d.state.hooks.schedule = () => gate.promise;
    const syncA = s.sync('A', SPECS, () => current === 'A', true);
    await tick(); await tick();
    current = 'B'; // the account changed while A was scheduling
    gate.resolve();
    const ra = await syncA;
    d.state.hooks.schedule = undefined;
    const rb = await s.sync('B', SPECS.slice(0, 1), () => current === 'B', true);
    check('I3 account switch mid-schedule: A\'s alerts are taken back out', ra === 'stale');
    check('I4 only the current account\'s alerts are pending afterwards', rb === 'scheduled' && accountsOf(d.state).join() === 'B' && d.state.pending.size === 1, accountsOf(d.state));
  }
  {
    // Two rapid syncs (preference toggles): only the latest schedules.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    const r = await Promise.all([s.sync('A', SPECS, () => true, true), s.sync('A', SPECS.slice(0, 1), () => true, true)]);
    check('I5 overlapping syncs: the earlier one is superseded, the latest one wins', r[0] === 'stale' && r[1] === 'scheduled' && d.state.pending.size === 1 && d.state.scheduleCalls === 1, r);
  }
  {
    // A schedule that only lands after its timeout is cleared by the next account change.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native, { timeoutMs: 30 });
    const gate = deferred<void>();
    d.state.hooks.schedule = () => gate.promise;
    const r = await s.sync('A', SPECS, () => true, true);
    gate.resolve(); // the device finishes late
    await tick(); await tick();
    d.state.hooks.schedule = undefined;
    const ok = await s.clear();
    check('I6 a late-landing schedule (after its timeout) is removed by the next clear', r === 'failed' && ok === true && d.state.pending.size === 0, { r, pending: d.state.pending.size });
  }

  {
    // Review N-1: a schedule that only lands AFTER its timeout, after a successful sign-out clear, removes itself.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native, { timeoutMs: 30 });
    const gate = deferred<void>();
    d.state.hooks.schedule = () => gate.promise;
    const r = await s.sync('A', SPECS, () => true, true);
    const ok = await s.clear(); // sign-out succeeds while A's schedule is still outstanding
    gate.resolve(); // ...then the device finishes A's schedule
    for (let i = 0; i < 6; i++) await tick();
    check('I7 a schedule landing after its timeout AND after sign-out takes its own alerts back out', r === 'failed' && ok === true && d.state.pending.size === 0, { r, ok, pending: [...d.state.pending.values()] });
  }
  {
    // ...and it never removes the next account's alerts (ids are unique per sync).
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native, { timeoutMs: 30 });
    const gate = deferred<void>();
    d.state.hooks.schedule = () => gate.promise;
    let current = 'A';
    const ra = await s.sync('A', SPECS, () => current === 'A', true);
    current = 'B';
    d.state.hooks.schedule = undefined;
    const rb = await s.sync('B', SPECS.slice(0, 1), () => current === 'B', true);
    gate.resolve();
    for (let i = 0; i < 6; i++) await tick();
    check('I8 a late-landing stale schedule removes only its own alerts; the current account\'s stay', ra === 'failed' && rb === 'scheduled' && accountsOf(d.state).join() === 'B' && d.state.pending.size === 1, { ra, rb, accounts: accountsOf(d.state), n: d.state.pending.size });
  }
  {
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    await s.sync('A', SPECS, () => true, true);
    const first = [...d.state.pending.keys()];
    await s.sync('A', SPECS, () => true, true);
    const second = [...d.state.pending.keys()];
    check('I9 each sync uses its own notification ids', first.every((id) => !second.includes(id)) && second.length === 2);
  }
  {
    // Review B-1: account deletion must not report a complete cleanup when the alerts were not cancelled.
    const failed = await cleanupAccountLocalState('A', { clearAlerts: async () => false });
    const okClear = await cleanupAccountLocalState('A', { clearAlerts: async () => true });
    check('D0 account deletion cleanup reports failure when the alerts were not confirmed cancelled', failed === false && okClear === true, { failed, okClear });
  }

  // ---------------- B5.1: explicit consent, never inferred from OS permission ----------------
  {
    const d = fakeDevice({ permission: 'granted' }); // e.g. granted to the pre-B5 automatic prompt
    d.state.pending.set(5, { account: 'legacy', title: 'old alert' });
    const s = createWindowAlertScheduler(d.native);
    const r = await s.sync('A', SPECS, () => true); // no explicit "Turn on" for this account
    check('K1 an existing OS permission is not consent: nothing is scheduled, leftovers are removed', r === 'not-enabled' && d.state.scheduleCalls === 0 && d.state.pending.size === 0 && d.state.requests === 0, r);
    check('K2 after the explicit "Turn on" (consent) the same account schedules', (await s.sync('A', SPECS, () => true, true)) === 'scheduled');
    const m = new Map<string, string>();
    const st = { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
    check('K3 consent defaults to off', readAlertConsent(st, 'A') === false);
    writeAlertConsent(st, 'A', true);
    check('K4 consent is per account: A\'s "Turn on" never applies to B', readAlertConsent(st, 'A') === true && readAlertConsent(st, 'B') === false);
    writeAlertConsent(st, 'A', false);
    check('K5 "Turn off" removes the consent', readAlertConsent(st, 'A') === false && !m.has(ALERT_CONSENT_KEY_PREFIX + 'A'));
    check('K6 unreadable storage reads as no consent', readAlertConsent({ getItem: () => { throw new Error('x'); } }, 'A') === false && readAlertConsent(null, 'A') === false);
    // Multiple accounts on one device: A had alerts on; B signs in and has never turned them on.
    const d2 = fakeDevice({ permission: 'granted' });
    const s2 = createWindowAlertScheduler(d2.native);
    await s2.sync('A', SPECS, () => true, true);
    await s2.clear(); // A signs out
    const rb = await s2.sync('B', SPECS, () => true, readAlertConsent(st, 'B'));
    check('K7 a second account on the device gets no alerts until it turns them on itself', rb === 'not-enabled' && d2.state.pending.size === 0, rb);
  }
  {
    // Cancellation failure: warning state set, sign-out still completes, retries clear it.
    const d = fakeDevice({ permission: 'granted' });
    const s = createWindowAlertScheduler(d.native);
    let notified = 0;
    s.subscribeCancelFailed(() => { notified++; });
    await s.sync('A', SPECS, () => true, true);
    d.state.hooks.cancel = async () => { throw new Error('native cancel failed'); };
    const signedOut = await s.clear();
    check('W1 a failed cancellation at sign-out resolves (sign-out completes) and raises the warning', signedOut === false && s.cancelFailed() === true && notified === 1);
    const rb = await s.sync('B', SPECS, () => true, true);
    check('W2 while cancellation keeps failing, nothing is scheduled for anyone and the warning stays', rb === 'failed' && s.cancelFailed() === true && accountsOf(d.state).join() === 'A');
    d.state.hooks.cancel = undefined;
    const rb2 = await s.sync('B', SPECS, () => true, true);
    check('W3 the existing retry (next sync) removes the old alerts, schedules only B and clears the warning', rb2 === 'scheduled' && accountsOf(d.state).join() === 'B' && s.cancelFailed() === false && notified === 2, { rb2, acc: accountsOf(d.state) });
    {
      // A late-landing stale schedule whose own cleanup cancel fails also raises the warning.
      const d3 = fakeDevice({ permission: 'granted' });
      const s3 = createWindowAlertScheduler(d3.native, { timeoutMs: 30 });
      const gate = deferred<void>();
      d3.state.hooks.schedule = () => gate.promise;
      await s3.sync('A', SPECS, () => true, true);
      await s3.clear();
      d3.state.hooks.cancel = async () => { throw new Error('native cancel failed'); };
      gate.resolve();
      for (let i = 0; i < 8; i++) await tick();
      check('W5 a failed cleanup of a late-landing stale schedule raises the warning (never silent)', s3.cancelFailed() === true);
    }
    check('W4 the warning text is concise and says alerts may still appear today', ALERT_CANCEL_FAILED_TEXT.length < 160 && /may still appear on this device today/.test(ALERT_CANCEL_FAILED_TEXT) && !/previous sign-in/.test(ALERT_CANCEL_FAILED_TEXT));
  }
  {
    // Repeated sign-ins and existing account preferences.
    const m = new Map<string, string>([[LEGACY_ALERT_PREFS_KEY, JSON.stringify({ ...DEFAULT_NOTIFICATION_PREFS, ABHIJIT: false })]]);
    const st = { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
    const first = resolveAccountAlertPrefs(st, 'A', DEFAULT_NOTIFICATION_PREFS);
    m.set(ALERT_PREFS_KEY_PREFIX + 'A', JSON.stringify({ ...first, ABHIJIT: true })); // A later turns Abhijit back on itself
    const again = resolveAccountAlertPrefs(st, 'A', DEFAULT_NOTIFICATION_PREFS);
    check('R1 migration is one-time: a later sign-in keeps the account\'s own (changed) choices', first.ABHIJIT === false && again.ABHIJIT === true);
    const other = resolveAccountAlertPrefs(st, 'B', DEFAULT_NOTIFICATION_PREFS);
    check('R2 a later account on the device never receives the migrated device-wide choices again (key removed)', JSON.stringify(other) === JSON.stringify(DEFAULT_NOTIFICATION_PREFS) && !m.has(LEGACY_ALERT_PREFS_KEY));
    m.set(LEGACY_ALERT_PREFS_KEY, JSON.stringify({ ...DEFAULT_NOTIFICATION_PREFS })); // a stale legacy value reappears
    const kept = resolveAccountAlertPrefs(st, 'A', DEFAULT_NOTIFICATION_PREFS);
    check('R3 existing account-specific preferences are never overwritten by a migration', kept.ABHIJIT === true && m.get(ALERT_PREFS_KEY_PREFIX + 'A') === JSON.stringify({ ...first, ABHIJIT: true }));
  }

  // ---------------- Account deletion and stored choices ----------------
  {
    const store = new Map<string, string>([[ALERT_PREFS_KEY_PREFIX + 'A', '{}'], [ALERT_PREFS_KEY_PREFIX + 'B', '{}'], [LEGACY_ALERT_PREFS_KEY, '{}'], [ALERT_CONSENT_KEY_PREFIX + 'A', '1'], [ALERT_CONSENT_KEY_PREFIX + 'B', '1']]);
    const ok = removeAccountLocalStorage('A', { removeItem: (k: string) => { store.delete(k); } });
    check('D1 account deletion removes that account\'s alert choices and the pre-B5 device-wide key, not another account\'s', ok && !store.has(ALERT_PREFS_KEY_PREFIX + 'A') && !store.has(LEGACY_ALERT_PREFS_KEY) && store.has(ALERT_PREFS_KEY_PREFIX + 'B'));
    check('D2 account deletion removes that account\'s explicit consent, not another account\'s', !store.has(ALERT_CONSENT_KEY_PREFIX + 'A') && store.has(ALERT_CONSENT_KEY_PREFIX + 'B'));
  }

  // ---------------- B5.1: preference migration never re-enables a disabled alert ----------------
  {
    const mem = (init: Record<string, string>) => {
      const m = new Map(Object.entries(init));
      return { m, s: { getItem: (k: string) => (m.has(k) ? m.get(k)! : null), setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } } };
    };
    const D = DEFAULT_NOTIFICATION_PREFS;
    const offBefore = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify({ ...D, ABHIJIT: false, RAHU_KALAM: false }) });
    const a = resolveAccountAlertPrefs(offBefore.s, 'A', D);
    check('M1 alerts switched off before the update stay off after it (no silent re-enable)', a.ABHIJIT === false && a.RAHU_KALAM === false, a);
    check('M2 the migrated choices are saved for this account and the device-wide key is removed', offBefore.m.has(ALERT_PREFS_KEY_PREFIX + 'A') && !offBefore.m.has(LEGACY_ALERT_PREFS_KEY));
    const extraBefore = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify({ ...D, BRAHMA: true, GULIKA: true }) });
    const b = resolveAccountAlertPrefs(extraBefore.s, 'A', D);
    check('M3 migration never enables an alert the defaults keep off (a device-wide choice may be another account\'s)', b.BRAHMA === false && b.GULIKA === false && b.ABHIJIT === true, b);
    const junk = mem({ [LEGACY_ALERT_PREFS_KEY]: '{not json' });
    const c = resolveAccountAlertPrefs(junk.s, 'A', D);
    check('M4 an unreadable pre-B5 value migrates to everything off', Object.values(c).every((v) => v === false), c);
    const fresh = mem({});
    check('M5 a new account with no pre-B5 value gets the defaults', JSON.stringify(resolveAccountAlertPrefs(fresh.s, 'A', D)) === JSON.stringify(D));
    const own = mem({ [ALERT_PREFS_KEY_PREFIX + 'A']: JSON.stringify({ ...D, ABHIJIT: false }), [LEGACY_ALERT_PREFS_KEY]: JSON.stringify(D) });
    check('M6 an account\'s own saved choices win over anything else', resolveAccountAlertPrefs(own.s, 'A', D).ABHIJIT === false);
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => {}, removeItem: () => {} };
    check('M7 blocked storage falls back to the defaults (never throws)', JSON.stringify(resolveAccountAlertPrefs(broken, 'A', D)) === JSON.stringify(D));
    const failWrite = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify({ ...D, ABHIJIT: false }) });
    failWrite.s.setItem = () => { throw new Error('quota'); };
    check('M8 a storage failure while saving the migration still returns the conservative result (no re-enable this session)', resolveAccountAlertPrefs(failWrite.s, 'A', D).ABHIJIT === false);
    const failRemove = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify({ ...D, ABHIJIT: false }) });
    failRemove.s.removeItem = () => { throw new Error('blocked'); };
    const fa = resolveAccountAlertPrefs(failRemove.s, 'A', D);
    const fb = resolveAccountAlertPrefs(failRemove.s, 'B', D);
    check('M9 if the device-wide key cannot be removed, every account that migrates it still gets the conservative result', fa.ABHIJIT === false && fb.ABHIJIT === false);
    const odd = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify({ ABHIJIT: 0, RAHU_KALAM: 'false' }) });
    const o1 = resolveAccountAlertPrefs(odd.s, 'A', D);
    const arr = mem({ [LEGACY_ALERT_PREFS_KEY]: JSON.stringify([]) });
    const o2 = resolveAccountAlertPrefs(arr.s, 'A', D);
    check('M10 non-boolean legacy values count as off, and a non-object legacy value as unreadable (all off)', o1.ABHIJIT === false && o1.RAHU_KALAM === false && Object.values(o2).every((v) => v === false), { o1, o2 });
  }

  // ---------------- UI: the explicit action and honest states ----------------
  {
    const html = (permission?: AlertPermission, withHandler = true, enabled = true) => {
      // Rendered expanded by mounting with the summary open is not possible statically; check the collapsed summary and the expanded body separately.
      return renderToStaticMarkup(React.createElement(NotificationSettings, { prefs: DEFAULT_NOTIFICATION_PREFS, onChange: () => {}, permission, enabled, onRequestPermission: withHandler ? () => {} : undefined }));
    };
    check('U5 B5.1: an OS permission without this account\'s explicit "Turn on" still reads as off', html('granted', true, false).includes('Off on this device'));
    check('U1 collapsed summary says alerts are off on a device without permission', html('prompt').includes('Off on this device') && html('denied').includes('Off on this device'));
    check('U2 with permission, the summary shows the enabled count', html('granted').includes('2 enabled'));
    check('U3 the web build is unchanged (no device-permission wording)', html('unsupported').includes('2 enabled') && !html('unsupported').includes('Off on this device'));
    check('U6 B5.1: a consented account whose device permission reset is asked to allow again, not to "turn on"', /needs notification permission again/.test(ALERTS_ALLOW_AGAIN_TEXT) && /setting|permission/.test(ALERTS_ALLOW_AGAIN_TEXT));
    check('U4 the permission copy is specific and says the app keeps working when blocked', /Turn them on/.test(ALERTS_OFF_TEXT) && /Everything else works as usual/.test(ALERTS_BLOCKED_TEXT));
  }

  // ---------------- Source guards: where permission can be requested and alerts cleared ----------------
  {
    const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
    // Whole-line comments only: a '/*' inside a line comment (e.g. '/api/x/*') must never swallow code.
    const strip = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');
    const appFiles = ['apps/web/app/page.tsx', 'apps/web/components/YouView.tsx', 'apps/web/components/NotificationSettings.tsx', 'apps/web/lib/windowNotifications.ts', 'apps/web/lib/accountDeletionLocalCleanup.ts'];
    const requestSites = appFiles.flatMap((f) => (strip(read(f)).match(/LocalNotifications\.requestPermissions\(/g) ?? []).map(() => f));
    check('G1 LocalNotifications.requestPermissions is called only inside the adapter in lib/windowNotifications.ts', requestSites.length === 1 && requestSites[0] === 'apps/web/lib/windowNotifications.ts', requestSites);
    const page = strip(read('apps/web/app/page.tsx'));
    const requestCalls = page.match(/requestWindowAlertPermission\(/g) ?? [];
    check('G2 Home calls requestWindowAlertPermission only from the explicit "Turn on" handler', requestCalls.length === 1 && /onRequestAlertPermission=\{async \(\) => \{[\s\S]{0,200}requestWindowAlertPermission\(\)/.test(page));
    check('G3 sign-out clears alerts only when the account actually changed', /result\.outcome === 'signed-out' \|\| result\.outcome === 'signed-out-unconfirmed' \|\| result\.outcome === 'account-changed'\) clearWindowNotifications\(\)/.test(page));
    check('G4 Home syncs per account, bound to the account and this tree\'s session generation', /syncWindowNotifications\(owner, [\s\S]{0,120}accountIdRef\.current === owner && getAccountEpoch\(\) === epoch && authFenceRef\.current\.isUsableIn\(sessionGeneration\)/.test(page));
    check('G9 permission is re-checked (never requested) when the app returns to the foreground', /visibilitychange[\s\S]{0,40}onVisible/.test(page) && /const onVisible = \(\) => \{[\s\S]{0,120}getWindowAlertPermission\(\)/.test(page));
    check('G5 a confirmed signed-out state clears alerts', /if \(user === null\) clearWindowNotifications\(\)/.test(page));
    check('G6 another tab or window changing the account clears alerts', /subscribeAccount\(\(\) => \{[\s\S]{0,400}clearWindowNotifications\(\)/.test(page));
    check('G7 preferences are stored per account (no carry-over between accounts)', /loadNotificationPrefs\(user\.id\)/.test(page) && /saveNotificationPrefs\(user\.id, next\)/.test(page));
    check('G10 B5.1: Home schedules only with this account\'s explicit consent', /syncWindowNotifications\([\s\S]{0,260}, alertConsent\)/.test(page));
    check('G11 B5.1: consent is saved only after an explicit request that the device granted, for the same account', /const next = await requestWindowAlertPermission\(\);[\s\S]{0,260}if \(next === 'granted' && accountIdRef\.current === owner[^)]*\)\) \{\s*saveAlertConsent\(owner, true\)/.test(page) && (page.match(/saveAlertConsent\([^)]*true\)/g) ?? []).length === 1);
    check('G12 B5.1: the cancellation-failure warning is shown signed in and signed out', (page.match(/alertCancelFailed && \(/g) ?? []).length === 2);
    check('G16 B5.1: each retry cancels first (also with no windows), then re-syncs when signed in', /const retry = \(\) => \{\s*clearWindowNotifications\(\);\s*if \(accountIdRef\.current !== null\) setAlertRetryTick/.test(page));
    check('G13 B5.1: "Turn off" cancels at once (not only via the sync effect)', /onTurnOffAlerts=\{\(\) => \{[\s\S]{0,240}clearWindowNotifications\(\)/.test(page));
    check('G14 B5.1: while a cancellation is unconfirmed it is retried on return and every minute', /if \(!alertCancelFailed\) return;[\s\S]{0,500}visibilitychange[\s\S]{0,200}setInterval\(retry, 60_000\)/.test(page) && /alertConsent, alertRetryTick\]/.test(page));
    check('G15 B5.1: consent is written only while this tree\'s session is still usable', /next === 'granted' && accountIdRef\.current === owner && authFenceRef\.current\.isUsableIn\(sessionGeneration\)/.test(page));
    check('G8 account deletion clears alerts through the shared scheduler queue', /clearWindowNotifications/.test(strip(read('apps/web/lib/accountDeletionLocalCleanup.ts'))));
  }

  console.log(failures === 0 ? '\nALL B5 CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
