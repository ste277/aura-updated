/**
 * AURA-UX-02 You -- the modernized You screen (real YouView, real settings panels, scripted fetch).
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/youUx02Jsdom.test.ts
 *
 *   G1  three groups in order -- My Life, My Preferences, My Account -- each a labelled section with an h2
 *   G2  My Life: the existing destinations, in order, each opening its own existing screen once
 *   G3  no empty placeholder: a destination whose screen is not provided has no row; nothing restricted is listed
 *   G4  My People keeps its presentation flag ("People" without it)
 *   P1  My Preferences rows open in place (aria-expanded / aria-controls), one at a time
 *   P2  the preference panels load once with the screen and are not asked again when opened or closed
 *   P3  `?section=work-hours` opens "Work hours & availability" and its anchor exists (AURA-PREF-01 deep links), once;
 *       the location banner's panel wins
 *   P4  initialOpenPanel='location' opens Location & time; "Not yet confirmed" only when unconfirmed
 *   P5  on/off controls are switches (role="switch", aria-checked) and still call their handlers
 *   A1  My Account: export, calendar file, help, about; then Sign out, then Delete account (/account/delete)
 *   A2  session locked: the groups are inert, Sign out stays live
 *   X1  every control on You, in every panel (Day Builder on, Window Alerts expanded), is at least 44 px tall
 *   X2  You and its settings panels are on the calm theme: no hard-coded colour, You's text sizes follow the text-size setting
 *   X3  You asks for no reflection, journal or mood data
 */
import { React, mount, click, flush, act } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import * as fs from 'fs';
import * as path from 'path';
import { calmThemeForTab } from '../apps/web/lib/uxThemeScope';
import { PREFERENCE_SECTION_IDS } from '../apps/web/lib/preferenceLinks';

verifyClientSessionForTests();
const { YouView } = require('../apps/web/components/YouView');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
}

const requests: string[] = [];
(global as any).fetch = async (url: string, init?: { method?: string }) => {
  requests.push(`${init?.method ?? 'GET'} ${url}`);
  const body = url.includes('availability-preferences') ? { configured: false, periods: [], timezone: 'Asia/Kolkata' }
    : url.includes('daily-rhythm-preferences') ? { configured: false, timezone: 'Asia/Kolkata' }
    : url.includes('activity-preferences') ? []
    : url.includes('/api/people') ? []
    : url.includes('/api/cities/custom') ? []
    : {};
  return { ok: true, status: 200, headers: new Headers(), json: async () => body };
};
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

const calls: Record<string, number> = {};
const count = (name: string) => () => { calls[name] = (calls[name] ?? 0) + 1; };
let dayBuilderChanges: unknown[] = [];
let reminderChanges: unknown[] = [];
const props = (extra: Record<string, unknown> = {}) => ({
  userName: 'Asha', email: 'asha@example.test', cityName: 'Chennai', timezone: 'Asia/Kolkata', latitude: 13.08, longitude: 80.27, locationConfirmed: true,
  notificationPrefs: { enabled: false, leadMinutes: 15 }, onNotificationPrefsChange: () => undefined, alertPermission: 'unsupported',
  remindersEnabled: false, onRemindersEnabledChange: (next: boolean) => { reminderChanges.push(next); },
  dayBuilderEnabled: false, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [],
  onDayBuilderPrefsChange: (next: unknown) => { dayBuilderChanges.push(next); },
  onLocationChanged: () => undefined,
  onOpenChart: count('chart'), onOpenActivityLog: count('activity'), onOpenInsights: count('insights'), onOpenMyRhythm: count('rhythm'),
  onOpenReflections: count('reflections'), onOpenPeople: count('people'), onOpenSharedMoments: count('moments'),
  onSignOut: count('signOut'), sharedMomentsUnreadCount: 3,
  ...extra,
});

const rows = (root: HTMLElement) => Array.from(root.querySelectorAll('[data-you-row]')) as HTMLButtonElement[];
const row = (root: HTMLElement, title: string) => rows(root).find((b) => b.getAttribute('data-you-row') === title);
const section = (root: HTMLElement, id: string) => root.querySelector(`section[aria-labelledby="${id}"]`) as HTMLElement | null;
const titlesIn = (el: HTMLElement | null) => (el ? rows(el).map((b) => b.getAttribute('data-you-row')) : []);
const panelOf = (root: HTMLElement, b: HTMLElement | undefined) => (b ? root.querySelector(`#${b.getAttribute('aria-controls')}`) : null) as HTMLElement | null;

async function main() {
  // ---- G1-G3 structure -------------------------------------------------------------------------------------------
  {
    const h = await mount(React.createElement(YouView, props()));
    await settle();
    const root = h.container as HTMLElement;
    const h2s = Array.from(root.querySelectorAll('h2')).map((e) => e.textContent);
    check('G1 three groups in order, each a labelled section with an h2', JSON.stringify(h2s) === JSON.stringify(['My Life', 'My Preferences', 'My Account']) && ['you-my-life', 'you-my-preferences', 'you-my-account'].every((id) => !!section(root, id)) && root.querySelector('h1')?.textContent === 'You', h2s);

    const life = titlesIn(section(root, 'you-my-life'));
    check('G2 My Life lists the existing destinations in order', JSON.stringify(life) === JSON.stringify(['My Goals', 'Things you want to do', 'My Rhythm', 'People', 'My Reflections', 'Insights', 'Your Moments', 'Activity log', 'Birth chart']), life);
    for (const [title, name] of [['My Rhythm', 'rhythm'], ['People', 'people'], ['My Reflections', 'reflections'], ['Insights', 'insights'], ['Your Moments', 'moments'], ['Activity log', 'activity'], ['Birth chart', 'chart']] as const) {
      await click(row(root, title)!);
    }
    check('G2b each My Life row opens its own existing screen exactly once', ['rhythm', 'people', 'reflections', 'insights', 'moments', 'activity', 'chart'].every((n) => calls[n] === 1), calls);
    const badge = row(root, 'Your Moments')!.querySelector('[data-you-badge]');
    check('G2c "Your Moments" carries its unread count, read out as "3 unread" (text, not a prohibited aria-label)', badge?.textContent === '3 unread' && !badge.hasAttribute('aria-label') && /3 unread/.test(row(root, 'Your Moments')!.textContent ?? ''), badge?.outerHTML);
    check('G2d My Life rows are links to screens, not disclosures', rows(section(root, 'you-my-life')!).every((b) => !b.hasAttribute('aria-expanded')));

    const prefs = titlesIn(section(root, 'you-my-preferences'));
    check('P0 My Preferences: daily rhythm, work hours & availability, location & time, notifications', JSON.stringify(prefs) === JSON.stringify(['Daily rhythm', 'Work hours & availability', 'Location & time', 'Notifications']), prefs);
    const account = titlesIn(section(root, 'you-my-account'));
    check('A1 My Account: export, calendar file, help, about', JSON.stringify(account) === JSON.stringify(['Export your data', 'Calendar file', 'Help & FAQ', 'About Aura']), account);
    const text = root.textContent ?? '';
    check('G3 nothing restricted or empty is listed (no Wisdom, Palmistry, Numerology, Memory, Ownership or "coming soon")', !/Wisdom|Palmistry|Numerology|Aura Memory|Ownership|coming soon/i.test(text));

    // ---- P1 / P2 disclosures ------------------------------------------------------------------------------------------
    const mountRequests = [...requests];
    const daily = row(root, 'Daily rhythm')!;
    const hours = row(root, 'Work hours & availability')!;
    check('P1 preference rows start closed, each controlling its own hidden panel', [daily, hours, row(root, 'Notifications')!].every((b) => b.getAttribute('aria-expanded') === 'false' && panelOf(root, b)?.hidden === true));
    await click(daily);
    check('P1b opening "Daily rhythm" shows Day Builder and Preferred durations', daily.getAttribute('aria-expanded') === 'true' && panelOf(root, daily)?.hidden === false && /Day Builder/.test(panelOf(root, daily)!.textContent ?? '') && /Preferred durations/.test(panelOf(root, daily)!.textContent ?? ''));
    await click(hours);
    check('P1c one panel at a time: opening another closes the first', hours.getAttribute('aria-expanded') === 'true' && daily.getAttribute('aria-expanded') === 'false' && panelOf(root, daily)?.hidden === true && panelOf(root, hours)?.hidden === false);
    await click(hours);
    await settle();
    check('P1d opening again closes it', hours.getAttribute('aria-expanded') === 'false' && panelOf(root, hours)?.hidden === true);
    const loads = (u: string) => mountRequests.filter((r) => r === `GET ${u}`).length;
    check('P2 work hours, availability and durations each load once with the screen', loads('/api/users/daily-rhythm-preferences') === 1 && loads('/api/users/availability-preferences') === 1 && loads('/api/activity-preferences') === 1, mountRequests);
    check('P2b opening and closing panels asks for nothing more', requests.length === mountRequests.length, requests.slice(mountRequests.length));

    // ---- P5 switches -----------------------------------------------------------------------------------------------
    const switches = Array.from(root.querySelectorAll('[role="switch"]')) as HTMLButtonElement[];
    const dayBuilderSwitch = switches.find((s) => /Suggest what to make room for/.test(s.textContent ?? ''));
    const reminderSwitch = switches.find((s) => /Upcoming reminders/.test(s.textContent ?? ''));
    check('P5 Day Builder and reminders are switches with their state', dayBuilderSwitch?.getAttribute('aria-checked') === 'false' && reminderSwitch?.getAttribute('aria-checked') === 'false');
    await click(daily);
    await click(dayBuilderSwitch!);
    await click(row(root, 'Notifications')!);
    await click(reminderSwitch!);
    check('P5b the switches still call the existing handlers', JSON.stringify(dayBuilderChanges) === JSON.stringify([{ dayBuilderEnabled: true }]) && JSON.stringify(reminderChanges) === JSON.stringify([true]), { dayBuilderChanges, reminderChanges });

    // ---- A1 account order ------------------------------------------------------------------------------------------
    const signOut = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign out')!;
    const del = Array.from(root.querySelectorAll('a')).find((a) => a.textContent?.trim() === 'Delete account') as HTMLAnchorElement | undefined;
    check('A1b Sign out follows My Account, Delete account follows Sign out and opens /account/delete', !!signOut && !!del && (section(root, 'you-my-account')!.compareDocumentPosition(signOut) & 4) !== 0 && (signOut.compareDocumentPosition(del) & 4) !== 0 && del.getAttribute('href') === '/account/delete');
    await click(row(root, 'Help & FAQ')!);
    check('A1c Help & FAQ opens in place with its answers', /How does Aura choose a moment\?/.test(panelOf(root, row(root, 'Help & FAQ'))?.textContent ?? ''));

    await h.unmount();
  }

  // ---- X1 targets: each panel opened on its own, with Day Builder on and Window Alerts expanded ----------------------
  {
    const h = await mount(React.createElement(YouView, props({ dayBuilderEnabled: true })));
    await settle();
    const root = h.container as HTMLElement;
    const tooSmall = (scope: HTMLElement) => (Array.from(scope.querySelectorAll('button, a, [role="switch"]')) as HTMLElement[])
      .filter((el) => !el.closest('[hidden]'))
      .filter((el) => { const m = parseFloat(el.style.minHeight || el.style.height || '0'); return !(m >= 44); })
      .map((el) => (el.textContent ?? '').trim().slice(0, 40));
    const small: string[] = tooSmall(root).map((t) => `closed: ${t}`);
    const seen: string[] = [];
    for (const title of ['Daily rhythm', 'Work hours & availability', 'Location & time', 'Notifications', 'Calendar file', 'Help & FAQ', 'About Aura']) {
      await click(row(root, title)!);
      await settle();
      const panel = panelOf(root, row(root, title));
      if (title === 'Notifications') {
        const alerts = Array.from(panel?.querySelectorAll('button[aria-expanded="false"]') ?? []).find((b) => /Window Alerts/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
        if (alerts) await click(alerts);
      }
      if (panel && !panel.hidden) seen.push(title);
      small.push(...(panel ? tooSmall(panel).map((t) => `${title}: ${t}`) : [`${title}: no panel`]));
      await click(row(root, title)!);
    }
    const chips = root.querySelectorAll('#you-panel-rhythm button[aria-pressed]').length;
    const windowSwitches = root.querySelectorAll('#you-panel-notifications [role="switch"]').length;
    check('X1 every control on You, in every panel, is at least 44 px tall', small.length === 0 && seen.length === 7 && chips > 0 && windowSwitches > 1, { small, seen, chips, windowSwitches });
    await h.unmount();
  }

  // ---- G3b/G4 no placeholder, presentation flag ---------------------------------------------------------------------
  {
    const prior = process.env.NEXT_PUBLIC_AURA_MY_PEOPLE;
    process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';
    const h = await mount(React.createElement(YouView, props({ onOpenInsights: undefined, onOpenMyRhythm: undefined, onOpenReflections: undefined })));
    const life = titlesIn(section(h.container as HTMLElement, 'you-my-life'));
    check('G3b a destination whose screen is not provided has no row', !life.includes('Insights') && !life.includes('My Rhythm') && !life.includes('My Reflections'), life);
    check('G4 with the My People presentation flag the row reads "My People"', life.includes('My People') && !life.includes('People'), life);
    await h.unmount();
    if (prior === undefined) delete process.env.NEXT_PUBLIC_AURA_MY_PEOPLE; else process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = prior;
  }

  // ---- P3 deep link ----------------------------------------------------------------------------------------------
  {
    window.history.replaceState(null, '', '/?tab=you&section=work-hours');
    const h = await mount(React.createElement(YouView, props()));
    await settle();
    const root = h.container as HTMLElement;
    const hours = row(root, 'Work hours & availability')!;
    const anchor = root.querySelector(`#${PREFERENCE_SECTION_IDS.workHours}`) as HTMLElement | null;
    check('P3 ?section=work-hours opens "Work hours & availability" with its anchor visible', hours.getAttribute('aria-expanded') === 'true' && !!anchor && !anchor.closest('[hidden]') && !!root.querySelector(`#${PREFERENCE_SECTION_IDS.availability}`));
    check('P3b the deep link is used once: `section` is removed from the address, `tab` is kept', window.location.search === '?tab=you', window.location.search);
    await h.unmount();
    const again = await mount(React.createElement(YouView, props()));
    await settle();
    check('P3c a later visit to You opens nothing by itself', row(again.container as HTMLElement, 'Work hours & availability')!.getAttribute('aria-expanded') === 'false');
    await again.unmount();
    window.history.replaceState(null, '', '/?tab=you&section=availability');
    const banner = await mount(React.createElement(YouView, props({ initialOpenPanel: 'location' })));
    await settle();
    check('P3d the location banner wins over a leftover deep link', row(banner.container as HTMLElement, 'Location & time')!.getAttribute('aria-expanded') === 'true' && row(banner.container as HTMLElement, 'Work hours & availability')!.getAttribute('aria-expanded') === 'false' && window.location.search === '?tab=you');
    await banner.unmount();
    window.history.replaceState(null, '', '/?tab=you');
  }

  // ---- P4 location ----------------------------------------------------------------------------------------------
  {
    const h = await mount(React.createElement(YouView, props({ initialOpenPanel: 'location', locationConfirmed: false })));
    await settle();
    const root = h.container as HTMLElement;
    const loc = row(root, 'Location & time')!;
    check('P4 initialOpenPanel opens Location & time; the row says "Not yet confirmed"', loc.getAttribute('aria-expanded') === 'true' && !!panelOf(root, loc) && /Not yet confirmed/.test(loc.textContent ?? '') && /determines Panchang windows/.test(panelOf(root, loc)!.textContent ?? ''));
    await h.unmount();
    const h2 = await mount(React.createElement(YouView, props()));
    check('P4b a confirmed location has no "Not yet confirmed" and starts closed', !/Not yet confirmed/.test(row(h2.container as HTMLElement, 'Location & time')!.textContent ?? '') && row(h2.container as HTMLElement, 'Location & time')!.getAttribute('aria-expanded') === 'false');
    await h2.unmount();
  }

  // ---- A2 session locked -------------------------------------------------------------------------------------------
  {
    for (const k of Object.keys(calls)) delete calls[k];
    const h = await mount(React.createElement(YouView, props({ sessionLocked: true })));
    const root = h.container as HTMLElement;
    await click(row(root, 'Insights')!);
    await click(row(root, 'Daily rhythm')!);
    const signOut = Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign out') as HTMLButtonElement;
    await click(signOut);
    check('A2 locked: rows are inert (inside the disabled fieldset), Sign out still works', !calls.insights && row(root, 'Daily rhythm')!.getAttribute('aria-expanded') === 'false' && !!row(root, 'Insights')!.closest('fieldset[disabled]') && !signOut.disabled && calls.signOut === 1, calls);
    await h.unmount();
  }

  // ---- X2 / X3 theme, text size, privacy ---------------------------------------------------------------------------------
  const WEB = path.join(__dirname, '../apps/web/components');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const files = ['YouView', 'AssistantSignOutNotice', 'LocationPicker', 'DayBuilderSettings', 'ReminderSettings', 'DeviceNotificationSettings', 'NotificationSettings', 'DailyRhythmSettings', 'AvailabilitySettings', 'ActivityDurationPreferences'];
  // A literal is allowed only as the fallback inside var(--as-..., fallback), which follows the theme.
  const literal = files.filter((n) => /#[0-9a-fA-F]{3,6}\b|rgba?\(/.test(strip(fs.readFileSync(path.join(WEB, `${n}.tsx`), 'utf8')).replace(/var\(--as-[a-z-]+,\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))\)/g, '')));
  const legacyImport = files.filter((n) => /import \{ colors\b/.test(fs.readFileSync(path.join(WEB, `${n}.tsx`), 'utf8')));
  check('X2 You is on the calm theme and it and its settings panels use theme tokens only', calmThemeForTab('you') && literal.length === 0 && legacyImport.length === 0, { literal, legacyImport });
  const you = strip(fs.readFileSync(path.join(WEB, 'YouView.tsx'), 'utf8'));
  check('X2b You\'s own text sizes follow the text-size setting (rem or typography, no fixed px font sizes)', !/fontSize: \d/.test(you));
  check('X3 You asks for no reflection, journal or mood data', !requests.some((r) => /reflection|journal|mood/i.test(r)), requests.filter((r) => /reflection|journal|mood/i.test(r)));

  await flush();
  console.log(`\n${failed === 0 ? 'ALL' : 'SOME'} YOU UX-02 CHECKS ${failed === 0 ? 'PASSED' : 'FAILED'} (${passed} passed, ${failed} failed)`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
