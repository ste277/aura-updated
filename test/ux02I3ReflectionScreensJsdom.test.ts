/**
 * AURA-UX-02-I3 PR 2 -- the Daily Reflection and My Reflections screens (jsdom), over an in-memory server that applies
 * the real request rules (lib/reflectionRules.ts). The database behaviour itself is in ux02I3ReflectionDb.
 *
 *   M  mood first: none chosen by default, enough alone, the last choice wins, failures told truthfully
 *   E  energy: no longer asked; answers given before are kept, shown with their day and can be cleared
 *   J  the private words: saved, unsaved, failed, too long, conflicting, deleted; never lost
 *   H  Home: the evening beginning, or midnight passing, never takes away what is being written
 *   L  late answers: a save that ends after its words were left touches nothing else
 *   R  My Reflections: history, editing, clearing, earlier days, another day, empty and error states
 *   W  the Wisdom integration point: unused by the app, and never given the private words
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/ux02I3ReflectionScreensJsdom.test.ts
 */
import { React, mount, act, click } from './jsdomReactHarness';
import { pinClock } from './rel04PinnedClock';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import { MOODS, checkReflectionPatch, type ReflectionRecord } from '../apps/web/lib/reflectionRules';
(global as any).HTMLElement = (window as any).HTMLElement;
(window as any).scrollTo = () => undefined;
Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
const { HomeDashboard } = require('../apps/web/components/HomeDashboard');
const { MyReflectionsView } = require('../apps/web/components/MyReflectionsView');
const { ReflectionEditor } = require('../apps/web/components/ReflectionEditor');
const { UnsavedChangesDialog } = require('../apps/web/components/UnsavedChangesDialog');
const { useReflectionDay } = require('../apps/web/lib/useReflectionDay');
const { hasUnsavedChanges } = require('../apps/web/lib/unsavedChanges');
const { buildDailyAgenda } = require('../apps/web/lib/dailyAgenda');
verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 400)}` : ''}`);
}

// ---------------------------------------------------------------- the server
const TODAY = '2026-12-21';
const empty = (date: string): ReflectionRecord => ({ date, mood: null, outputLevel: null, followedGuidance: false, notes: null, notesRevision: 0, updatedAt: '' });
class Server {
  days = new Map<string, ReflectionRecord>();
  sent: any[] = [];
  /** What the next requests meet instead of the server: 'lost' = saved, but the answer never arrives. */
  next: Array<'offline' | 'lost' | 'refused' | '500'> = [];
  gate: Promise<void> | null = null;
  put(date: string, over: Partial<ReflectionRecord>) { this.days.set(date, { ...empty(date), ...over }); }
  fetch = async (input: any, init: any = {}): Promise<Response> => {
    const url = new URL(String(input), 'http://localhost');
    const mode = /daily-assistant\/reflection/.test(url.pathname) ? this.next.shift() : undefined;
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    if (mode === '500') return Response.json({ error: 'x' }, { status: 500 });
    const refuse = (status: number, body: unknown) => Response.json(body, { status, headers: { 'X-Aura-Write-Outcome': 'not-applied' } });
    if (url.pathname.endsWith('/history')) {
      const before = url.searchParams.get('before');
      const rows = [...this.days.values()].filter((r) => (r.mood ?? r.outputLevel ?? r.notes) !== null && (!before || r.date < before)).sort((a, b) => (a.date < b.date ? 1 : -1));
      return Response.json({ reflections: rows.slice(0, 30), nextBefore: rows.length > 30 ? rows[29].date : null });
    }
    if (!url.pathname.endsWith('/reflection')) return Response.json({});
    if ((init.method ?? 'GET') === 'GET') return Response.json(this.days.get(url.searchParams.get('date')!) ?? null);
    const body = JSON.parse(init.body);
    this.sent.push(body);
    if (this.gate) await this.gate;
    if (mode === 'refused') return refuse(400, { error: 'Not today.', code: 'X' });
    const patch = checkReflectionPatch(body);
    if (!patch.ok) return refuse(400, { error: patch.error, code: patch.code });
    const stored = this.days.get(body.date) ?? empty(body.date);
    const { notes } = patch.value;
    if (notes && notes.expectedRevision !== stored.notesRevision && notes.text !== stored.notes) return refuse(409, { code: 'NOTES_CHANGED', error: 'x', current: this.days.get(body.date) ?? null });
    const next = { ...stored };
    if (patch.value.mood !== undefined) next.mood = patch.value.mood;
    if (patch.value.outputLevel !== undefined) next.outputLevel = patch.value.outputLevel;
    if (notes && notes.text !== stored.notes) Object.assign(next, { notes: notes.text, notesRevision: stored.notesRevision + 1 });
    this.days.set(body.date, next);
    if (mode === 'lost') throw new TypeError('Failed to fetch');
    return Response.json(next);
  };
}
let server = new Server();
(global as any).fetch = (...args: [any, any]) => server.fetch(...args);

// ---------------------------------------------------------------- the page
const all = (s: string) => [...document.querySelectorAll<HTMLElement>(s)];
const one = (s: string) => document.querySelector<HTMLElement>(s);
const text = (s = 'body') => (one(s)?.textContent ?? '').replace(/\s+/g, ' ');
const button = (label: RegExp) => all('button').find((b) => label.test((b.textContent ?? '').trim())) as HTMLButtonElement | undefined;
const until = async (what: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (!what() && Date.now() < end) await act(async () => { await new Promise((r) => setTimeout(r, 2)); }); return Boolean(what()); };
const press = async (label: RegExp) => { const b = button(label); if (!b) throw new Error(`no button ${label} in: ${text().slice(0, 300)}`); await click(b); };
const mood = (m: string) => one(`[data-mood="${m}"]`)!;
const chosen = () => all('[data-mood][aria-pressed="true"]').map((b) => b.dataset.mood).join();
const area = () => one('[data-reflection-journal] textarea') as HTMLTextAreaElement | null;
const type = async (value: string) => { await act(async () => { const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!; area()!.focus(); set.call(area()!, value); area()!.dispatchEvent(new window.Event('input', { bubbles: true })); }); };
const status = (field: 'mood' | 'energy' = 'mood') => one(`[data-field="${field}"]`)?.dataset.reflectionStatus;
const announced = () => text('[data-reflection-announcer]');
const focused = () => (document.activeElement?.textContent ?? '').trim();

let backs = 0;
async function reflections(prepare: (s: Server) => void) {
  server = new Server();
  prepare(server);
  backs = 0;
  return mount(React.createElement(React.Fragment, null, React.createElement(MyReflectionsView, { today: TODAY, onBack: () => { backs++; } }), React.createElement(UnsavedChangesDialog)));
}
/** My Reflections opened on one day: the same editor Home uses. */
async function openDay(date: string, prepare: (s: Server) => void = () => undefined) {
  const h = await reflections((s) => { s.put(date, { mood: 'OKAY', outputLevel: 'LOW', notes: 'Old words', notesRevision: 3 }); prepare(s); });
  await until(() => one(`[data-reflection-day="${date}"]`));
  await click(one(`[data-reflection-day="${date}"]`)!);
  await until(() => one('[data-reflection-moods]'));
  return h;
}
async function openToday(prepare: (s: Server) => void = () => undefined) {
  const h = await reflections(prepare);
  await until(() => button(/^Reflect on today$/));
  await press(/^Reflect on today$/);
  await until(() => one('[data-reflection-moods]'));
  return h;
}

async function moods() {
  let h = await openToday();
  check('M1. five moods, in words, and none chosen', all('[data-mood]').map((b) => b.textContent).join() === 'Heavy,Low,Okay,Good,Bright' && chosen() === '' && server.sent.length === 0);
  check('M2. nothing asks for words', Boolean(button(/^Write a few words$/)) && !area());
  mood('BRIGHT').focus();
  await click(mood('BRIGHT'));
  await until(() => status() === 'saved');
  check('M3. one tap is a complete check-in: only the mood and its day are sent', JSON.stringify(server.sent) === JSON.stringify([{ date: TODAY, mood: 'BRIGHT' }]) && chosen() === 'BRIGHT' && /Saved/.test(text('[data-reflection-status]')), server.sent);
  check('M3b. only the chosen mood has a ground behind its icon', all('[data-mood-ground]').length === 1 && mood('BRIGHT').contains(one('[data-mood-ground]')));
  check('M3c. it is announced through a region that was already there', announced() === 'Mood: Saved', announced());
  check('M4. focus stays on the chosen mood', document.activeElement === mood('BRIGHT'));
  await click(mood('BRIGHT'));
  check('M5. tapping the chosen mood again changes nothing', chosen() === 'BRIGHT' && server.sent.length === 1);

  let release!: () => void;
  server.gate = new Promise((r) => { release = r; });
  await click(mood('LOW'));
  await click(mood('HEAVY'));
  check('M6. the latest choice shows at once', chosen() === 'HEAVY' && status() === 'saving');
  release();
  server.gate = null;
  await until(() => status() === 'saved');
  check('M7. quick second thoughts are saved in order: the last one stays', server.days.get(TODAY)!.mood === 'HEAVY' && chosen() === 'HEAVY');

  server.next = ['offline'];
  await click(mood('GOOD'));
  await until(() => status() === 'failed');
  check('M8. without a connection: not called saved or failed, and the stored mood shows', /couldn't confirm/.test(text('[role="alert"]')) && chosen() === 'HEAVY', text('[data-reflection-status]'));
  server.next = ['refused'];
  await click(mood('GOOD'));
  await until(() => /Not today/.test(text('[role="alert"]')));
  check('M9. a refusal is told in its own words', chosen() === 'HEAVY');
  await press(/^Clear mood$/);
  await until(() => status() === 'saved');
  check('M10. the mood can be cleared, and focus moves to the question', chosen() === '' && server.days.get(TODAY)!.mood === null && focused() === 'How does today feel?', focused());
  await h.unmount();

  h = await reflections((s) => { s.put('2026-12-10', { mood: 'GOOD' }); });
  await until(() => one('[data-reflection-day]'));
  server.next = ['500'];
  await click(one('[data-reflection-day]')!);
  await until(() => one('[role="alert"]'));
  check('M11. a day that could not be read shows no moods, so nothing is mistaken for empty', /Couldn't open your reflection/.test(text('[role="alert"]')) && !one('[data-mood]'));
  await press(/^Try again$/);
  await until(() => chosen() === 'GOOD');
  check('M12. trying again opens it', chosen() === 'GOOD');
  await h.unmount();
}

async function energy() {
  let h = await openToday();
  await click(mood('GOOD'));
  await until(() => status() === 'saved');
  check('E1. energy is never asked, and none is worked out from the mood', !/energy/i.test(text()) && server.days.get(TODAY)!.outputLevel === null && server.sent.every((b) => !('outputLevel' in b)));
  await h.unmount();

  const day = '2026-12-15';
  h = await openDay(day);
  check('E2. an answer given before stays with its day', /Low energy/.test(text('[data-reflection-past-energy]')) && !one('[data-reflection-past-energy] [aria-pressed]'));
  await click(mood('HEAVY'));
  await until(() => status() === 'saved');
  check('E3. a new mood leaves it as it was', server.days.get(day)!.outputLevel === 'LOW' && /Low energy/.test(text('[data-reflection-past-energy]')));
  await press(/^Delete energy$/);
  await until(() => /can't be brought back/.test(document.activeElement?.textContent ?? ''));
  check('E3b. deleting asks first, since it cannot be entered again', server.days.get(day)!.outputLevel === 'LOW' && /can't be brought back/.test(document.activeElement?.textContent ?? ''));
  await press(/^Keep it$/);
  check('E3c. and Keep it keeps it', server.days.get(day)!.outputLevel === 'LOW' && Boolean(button(/^Delete energy$/)));
  server.next = ['refused'];
  await press(/^Delete energy$/);
  await press(/^Delete$/);
  await until(() => status('energy') === 'failed');
  check('E4. a failed clearing is told, and the answer is still there', /Not today/.test(text('[data-reflection-past-energy]')) && Boolean(button(/^Delete energy$/)) && server.days.get(day)!.outputLevel === 'LOW');
  await press(/^Delete energy$/);
  await press(/^Delete$/);
  await until(() => server.days.get(day)!.outputLevel === null);
  await until(() => status('energy') === 'saved');
  check('E5. its owner can clear it; mood and words stay, focus is kept', /Cleared/.test(text('[data-field="energy"]')) && server.days.get(day)!.mood === 'HEAVY' && server.days.get(day)!.notes === 'Old words' && focused() === 'How did this day feel?', focused());
  await h.unmount();
}

async function journal() {
  const day = '2026-12-15';
  let h = await openDay(day);
  check('J1. on a past day the saved words are there to read', text('[data-journal-words]') === 'Old words');
  await press(/^Edit your words$/);
  await until(() => document.activeElement === area());
  check('J2. the field is named, holds the words and is not remembered by the browser', area()!.value === 'Old words' && area()!.autocomplete === 'off' && /A few words about Tuesday, December 15/.test(document.querySelector(`label[for="${area()!.id}"]`)!.textContent!) && button(/^Save$/)!.disabled && !hasUnsavedChanges());
  await type('New words');
  check('J3. it says the words are not saved yet', /Not saved yet/.test(text('[data-journal-status]')) && hasUnsavedChanges());
  await click(mood('BRIGHT'));
  await until(() => status() === 'saved');
  check('J4. choosing a mood meanwhile keeps the words being written', area()!.value === 'New words' && server.days.get(day)!.notes === 'Old words');
  server.next = ['offline'];
  await press(/^Save$/);
  await until(() => one('[data-reflection-journal] [role="alert"]'));
  check('J5. a save that could not be confirmed keeps them, and says so', area()!.value === 'New words' && /still here/.test(text('[data-reflection-journal] [role="alert"]')) && hasUnsavedChanges());
  server.next = ['lost'];
  await press(/^Save$/);
  await until(() => !one('[data-reflection-journal] [role="alert"]') && false, 30);
  await until(() => one('[data-reflection-journal] [role="alert"]'));
  await press(/^Save$/);
  await until(() => one('[data-journal-status="saved"]'));
  check('J6. saving again after a lost answer succeeds without a false conflict', text('[data-journal-words]') === 'New words' && server.days.get(day)!.notesRevision === 4 && !hasUnsavedChanges());
  check('J7. mood and energy were not touched, and focus is on the way back in', server.days.get(day)!.mood === 'BRIGHT' && server.days.get(day)!.outputLevel === 'LOW' && focused() === 'Edit your words', focused());

  await press(/^Edit your words$/);
  await type('x'.repeat(2001));
  check('J8. too long: said plainly, counted, and not sendable', /Shorten it by 1 /.test(text('[data-reflection-journal]')) && /2,001 of 2,000/.test(text()) && button(/^Save$/)!.disabled && area()!.getAttribute('aria-invalid') === 'true');
  await type('🙂'.repeat(2000));
  check('J9. an emoji counts once', !button(/^Save$/)!.disabled);

  await type('From this phone');
  server.put(day, { ...server.days.get(day)!, notes: 'From the laptop', notesRevision: 5 });
  await press(/^Save$/);
  await until(() => one('[data-journal-conflict]'));
  check('J10. changed somewhere else: both versions are shown, nothing is replaced', /From this phone/.test(text('[data-journal-conflict]')) && /From the laptop/.test(text('[data-journal-conflict]')) && server.days.get(day)!.notes === 'From the laptop' && hasUnsavedChanges());
  await until(() => document.activeElement === one('[data-journal-conflict]'));
  check('J11. focus moves to the question', document.activeElement === one('[data-journal-conflict]'));
  await press(/^Keep writing$/);
  check('J12. Keep writing returns to the same words', area()!.value === 'From this phone' && hasUnsavedChanges());
  server.put(day, { ...server.days.get(day)!, notes: 'Changed again', notesRevision: 6 });
  await press(/^Save$/);
  await until(() => /Changed again/.test(text('[data-journal-conflict]')));
  check('J13. a second change elsewhere is caught as well', server.days.get(day)!.notes === 'Changed again');
  await press(/^Keep mine$/);
  await until(() => one('[data-journal-status="saved"]'));
  check('J14. Keep mine saves mine', server.days.get(day)!.notes === 'From this phone' && server.days.get(day)!.mood === 'BRIGHT');

  await press(/^Edit your words$/);
  await type('Second thoughts');
  server.put(day, { ...server.days.get(day)!, notes: null, notesRevision: 8 });
  await press(/^Save$/);
  await until(() => one('[data-journal-conflict]'));
  check('J15. words deleted somewhere else are shown as cleared', /Saved somewhere elseCleared/.test(text('[data-journal-conflict]')));
  await press(/^Keep the other$/);
  check('J16. Keep the other keeps it', server.days.get(day)!.notes === null && !one('[data-journal-words]') && !hasUnsavedChanges());

  await press(/^Write a few words$/);
  await type('Not sure about this');
  await press(/^Cancel$/);
  await until(() => one('[role="dialog"]'));
  check('J17. Cancel asks before dropping unsaved words', /Leave without saving/.test(text('[role="dialog"]')) && area()!.value === 'Not sure about this');
  await press(/^Keep writing$/);
  check('J18. and keeps them', area()!.value === 'Not sure about this');
  await press(/^Save$/);
  await until(() => one('[data-journal-words]'));
  await press(/^Edit your words$/);
  await type('');
  check('J22. an emptied field is not a dead end', !button(/^Save$/)!.disabled);
  await press(/^Save$/);
  check('J23. saving it asks whether to delete the words', /can't be brought back/.test(text('[data-reflection-journal]')) && server.days.get(day)!.notes !== null);
  await press(/^Keep them$/);
  check('J23b. Keep them brings them back', area()!.value === 'Not sure about this' && !hasUnsavedChanges());
  await press(/^Delete words$/);
  check('J19. deleting asks first', /can't be brought back/.test(text('[data-reflection-journal]')) && server.days.get(day)!.notes !== null);
  await press(/^Keep them$/);
  await press(/^Delete words$/);
  await press(/^Delete$/);
  await until(() => one('[data-journal-status="saved"]'));
  check('J20. only the words are deleted', server.days.get(day)!.notes === null && server.days.get(day)!.mood === 'BRIGHT' && server.days.get(day)!.outputLevel === 'LOW');
  await h.unmount();

  // Only being read, while another device changes the words.
  h = await openDay(day);
  await press(/^Edit your words$/);
  server.put(day, { ...server.days.get(day)!, notes: 'Changed elsewhere', notesRevision: 9 });
  await click(mood('GOOD'));
  await until(() => status() === 'saved');
  check('J24. words only being read never turn into unsaved ones', !hasUnsavedChanges() && button(/^Save$/)!.disabled);
  const wasReading = area()!.value;
  await type('');
  await press(/^Save$/);
  await press(/^Keep them$/);
  check('J24b. Keep them brings back the words that were open, not another device\'s', area()!.value === wasReading && !hasUnsavedChanges(), area()!.value);
  // A save that fails in an unexpected way.
  await type('Mine');
  const realFetch = server.fetch;
  server.fetch = async () => { throw Object.assign(new Error('Signed in to another account.'), { name: 'AccountUnavailableError' }); };
  await press(/^Save$/);
  await until(() => one('[data-reflection-journal] [role="alert"]'));
  check('J25. an unexpected failure never locks the words in', !area()!.readOnly && !button(/^Save$/)!.disabled && /another account/.test(text('[data-reflection-journal]')));
  server.fetch = realFetch;
  await h.unmount();

  h = await openToday();
  await press(/^Write a few words$/);
  await type('Words without a mood');
  await press(/^Save$/);
  await until(() => one('[data-journal-words]'));
  check('J21. words alone are enough: no mood is required', server.days.get(TODAY)!.mood === null && server.days.get(TODAY)!.notes === 'Words without a mood');
  await h.unmount();
}

const TZ = 'Asia/Kolkata';
const ist = (hm: string, day = TODAY) => new Date(`${day}T${hm}:00+05:30`);
async function home() {
  server = new Server();
  let opened = 0;
  const unseen: string[] = [];
  let reload: () => Promise<void> = async () => undefined;
  function Page({ now }: { now: Date }) {
    const reflection = useReflectionDay();
    const load = React.useCallback(() => { void reflection.open(new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)); }, [reflection.open]);
    React.useEffect(() => { load(); }, [load]);
    // As page.tsx does on its own timers, on resume and after a location change.
    reload = async () => { load(); for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
    const agenda = buildDailyAgenda({ now, localDate: TODAY, timezone: TZ, plans: [], moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] });
    return React.createElement(React.Fragment, null, React.createElement(HomeDashboard, {
      userName: 'Meera', energyScore: 70, themeText: 'N', timezone: TZ, activeWindowName: 'ABHIJIT', currentMinuteOfDay: 600, nextShift: { windowName: 'N', startsIn: 'Soon', startTime: '--', score: 70, themeText: 'N' },
      dailyBriefingStatus: 'error', dailyBriefing: null, myDayAgenda: agenda, onPlanClick() {}, onPlanTomorrow() {}, onPlanDay() {}, onInsightsClick() {}, onLogActivity: async () => ({}), onTimingSearch: async () => ({ mode: 'CHECK', candidates: [] }),
      reflection: { day: reflection.day, onSave: reflection.save, onReload: load, keep: reflection.keep, onUnseenFailure: (_: string, m: string | null) => { if (m) unseen.push(m); } }, onOpenReflections: () => { opened++; },
    }), React.createElement(UnsavedChangesDialog));
  }
  let clock = pinClock(ist('16:50').getTime());
  const go = async (hm: string, day = TODAY) => { clock.restore(); clock = pinClock(ist(hm, day).getTime()); await h.rerender(React.createElement(Page, { now: ist(hm, day) })); };
  // Waiting must not depend on the pinned clock.
  const settle = async (what: () => unknown) => { const end = performance.now() + 4000; while (!what() && performance.now() < end) await act(async () => { await new Promise((r) => setImmediate(r)); }); return Boolean(what()); };
  // The timer that ends "Your words are saved", run by the test instead of waited for.
  const realSetTimeout = global.setTimeout;
  const timers: Array<{ id: unknown; run: () => void }> = [];
  const realClear = global.clearTimeout;
  (global as any).setTimeout = (run: () => void, ms?: number, ...rest: unknown[]) => { if (ms !== 30_000) return (realSetTimeout as any)(run, ms, ...rest); const id = {}; timers.push({ id, run }); return id; };
  (global as any).clearTimeout = (id: unknown) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); else realClear(id as any); };
  const savedTimer = () => timers[timers.length - 1]?.run;
  const h = await mount(React.createElement(Page, { now: ist('16:50') }));
  await settle(() => one('[data-reflection-moods]'));
  const row = () => one('details[data-home-reflection-compact]') as HTMLDetailsElement | null;
  check('H1. before the evening it is one closed, unhurried row', Boolean(row()) && !row()!.open && /Whenever you like/.test(row()!.querySelector('summary')!.textContent!) && /How does today feel so far\?/.test(text('[data-home-reflection]')));
  await click(mood('GOOD'));
  await settle(() => status() === 'saved');
  check('H2. the row says how today feels', /Feeling good/.test(row()!.querySelector('summary')!.textContent!));
  await press(/^Write a few words$/);
  check('H2b. the closed row tells of unsaved words only when there are some', /Feeling good/.test(row()!.querySelector('summary')!.textContent!));
  await type('Halfway through a senten');
  check('H2c. it says they are not saved yet', /Not saved yet/.test(row()!.querySelector('summary')!.textContent!));
  const field = area();
  await go('17:01');
  check('H3. the evening beginning does not rebuild the card under someone writing: same field, same words, focus kept', area() === field && field!.value === 'Halfway through a senten' && document.activeElement === field && Boolean(row()));
  await go('00:01', '2026-12-22');
  check('H4. midnight passing keeps the words on the day they were started, and names it', area()!.value === 'Halfway through a senten' && /Monday, December 21/.test(text('[data-home-reflection]')), text('[data-home-reflection]').slice(0, 200));
  await press(/^Save$/);
  await settle(() => server.days.get(TODAY)?.notes);
  check('H5. they are saved to that day, not the new one', server.days.get(TODAY)!.notes === 'Halfway through a senten' && !server.days.has('2026-12-22') && server.sent.every((b) => b.date === TODAY));
  await settle(() => one('[data-journal-status="saved"]'));
  await reload();
  await settle(() => focused() === 'Read or edit your words' && savedTimer());
  const waiting = savedTimer();
  check('H6. "saved" stays to be read, on that day, even through a refresh, with focus kept', /Your words are saved/.test(text('[data-journal-status="saved"]')) && Boolean(one(`[data-reflection-editor="${TODAY}"]`)) && Boolean(row()) && focused() === 'Read or edit your words', focused());
  check('H6a. it is given time to be read', waiting !== undefined);
  await press(/^Reflect on today$/);
  await settle(() => one('[data-reflection-editor="2026-12-22"]'));
  check('H6b. then the card turns to the new day, empty', Boolean(one('[data-reflection-editor="2026-12-22"]')) && chosen() === '' && !one('[data-journal-status="saved"]'));
  await go('19:00', '2026-12-22');
  check('H7. in the evening it is open, as "How did today feel?"', !row() && /How did today feel\?/.test(text('[data-home-reflection]')));
  await press(/^Write a few words$/);
  await type('Private');
  await press(/^Save$/);
  await settle(() => button(/^Read or edit your words$/));
  check('H8. Home keeps saved words out of sight until asked', !/Private\b/.test(text('[data-home-reflection]').replace('Only you can see', '')) && Boolean(button(/^Read or edit your words$/)));
  // The app stays open for hours after a save: the notice ends, and Home follows the day again.
  await press(/^Read or edit your words$/);
  await type('Private, twice');
  await press(/^Save$/);
  await settle(() => one('[data-journal-status="saved"]'));
  await go('10:00', '2026-12-22');
  check('H7b. Home holds still only while "saved" is being read', !row());
  await act(async () => { savedTimer()!(); await new Promise((r) => setImmediate(r)); });
  await settle(() => row()?.contains(document.activeElement));
  check('H7c. afterwards it follows the time of day, and focus is not lost', Boolean(row()) && !one('[data-journal-status="saved"]') && row()!.contains(document.activeElement));
  await go('19:00', '2026-12-22');
  // Saved while the app was in the background: coming back must still show it.
  await press(/^Read or edit your words$/);
  await type('Private');
  const visibility = async (state: 'visible' | 'hidden') => { Object.defineProperty(document, 'visibilityState', { configurable: true, value: state }); await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); }); };
  await visibility('hidden');
  await press(/^Save$/);
  await settle(() => one('[data-journal-status="saved"]'));
  await visibility('visible');
  check('H7d. "saved" that nobody has seen yet is still there on returning', Boolean(one('[data-journal-status="saved"]')));

  await press(/^Read or edit your words$/);
  await go('08:00', '2026-12-23');
  await reload();
  check('H8b. words opened only to read never move to the next day', Boolean(one('[data-reflection-editor="2026-12-22"]')) && area()!.value === 'Private' && !hasUnsavedChanges());
  await press(/^Close$/);
  await settle(() => one('[data-reflection-editor="2026-12-23"]'));
  check('H8c. once closed, the new day comes, with nothing carried over', Boolean(one('[data-reflection-editor="2026-12-23"]')) && !server.days.has('2026-12-23') && !area());
  server.next = ['refused'];
  let release!: () => void;
  server.gate = new Promise((r) => { release = r; });
  await click(mood('LOW'));
  await h.rerender(React.createElement('p', null, 'Another section'));
  release();
  server.gate = null;
  await settle(() => unseen.length > 0);
  check('H11. a choice that fails after leaving is still told, without naming the mood', unseen.length === 1 && /Your reflection for Wednesday, December 23, 2026 wasn't updated/.test(unseen[0]) && !/low/i.test(unseen[0]), unseen);
  await h.rerender(React.createElement(Page, { now: ist('08:00', '2026-12-23') }));
  await settle(() => one('[data-reflection-moods]'));
  await press(/^My Reflections →$/);
  check('H9. My Reflections is one tap away', opened === 1);
  check('H10. nothing counts, scores or urges', !/streak|score|average|in a row|days? logged|goal|keep it up|well done|don't forget|should/i.test(text('[data-home-reflection]')), text('[data-home-reflection]'));
  await act(async () => { await h.unmount(); });
  (global as any).setTimeout = realSetTimeout;
  (global as any).clearTimeout = realClear;
  clock.restore();
}

async function late() {
  const slow = () => { let release!: () => void; server.gate = new Promise((r) => { release = r; }); return () => { release(); server.gate = null; }; };
  const leaveMidSave = async (words: string) => {
    await press(/^Edit your words$/);
    await type(words);
    await press(/^Save$/);
    await press(/^My Reflections$/);
    await until(() => one('[role="dialog"]'));
    await press(/^Leave without saving$/);
    await until(() => one('[data-reflection-day="2026-12-10"]'));
    await click(one('[data-reflection-day="2026-12-10"]')!);
    await until(() => one('[data-reflection-editor="2026-12-10"]'));
    await press(/^Edit your words$/);
    await type('Being written for the tenth');
  };
  for (const outcome of ['saved', 'conflicting'] as const) {
    const h = await openDay('2026-12-15', (s) => { s.put('2026-12-10', { mood: 'LOW', notes: 'The tenth', notesRevision: 1 }); });
    const finish = slow();
    await leaveMidSave('For the fifteenth');
    if (outcome === 'conflicting') server.put('2026-12-15', { mood: 'OKAY', notes: 'Elsewhere', notesRevision: 7 });
    const before = server.sent.length;
    finish();
    await until(() => outcome === 'conflicting' || server.days.get('2026-12-15')!.notes === 'For the fifteenth');
    await until(() => false, 40);
    check(`L1. a ${outcome} save for another day leaves the words being written here alone`, area()?.value === 'Being written for the tenth' && !one('[data-journal-conflict]') && !one('[data-journal-status="saved"]') && hasUnsavedChanges() && server.sent.length === before, text('[data-reflection-editor]').slice(0, 200));
    await press(/^Save$/);
    await until(() => one('[data-journal-status="saved"]'));
    check('L2. and they are saved to their own day', server.days.get('2026-12-10')!.notes === 'Being written for the tenth' && server.days.get('2026-12-15')!.notes === (outcome === 'saved' ? 'For the fifteenth' : 'Elsewhere'));
    await h.unmount();
  }

  // Home left in the middle of a save: the day must not stay held.
  server = new Server();
  let control: any;
  function Holder({ show }: { show: boolean }) {
    control = useReflectionDay();
    React.useEffect(() => { void control.open(TODAY); }, []);
    return show && control.day ? React.createElement(Card) : null;
  }
  const { useJournalDraft } = require('../apps/web/components/ReflectionEditor');
  function Card() {
    const journalControl = useJournalDraft(control.keep);
    return React.createElement(ReflectionEditor, { day: control.day, question: 'Q', dayName: 'today', journal: journalControl, showKept: true, onSave: control.save, onRetryLoad: () => undefined, onUnseenFailure: (answer: string, m: string | null) => { unseen.push(m); if (m) told.set(answer, m); else told.delete(answer); } });
  }
  const unseen: Array<string | null> = [];
  const told = new Map<string, string>();
  const h = await mount(React.createElement(Holder, { show: true }));
  await until(() => one('[data-reflection-moods]'));
  await press(/^Write a few words$/);
  check('L3. open words keep their day at once', control.keep.current === true);
  await type('Leaving soon');
  let finish = slow();
  await press(/^Save$/);
  await h.rerender(React.createElement(Holder, { show: false }));
  finish();
  await until(() => server.days.get(TODAY)?.notes);
  await until(() => false, 40);
  check('L4. after leaving, a save that ends late does not hold the day', control.keep.current === false);
  await act(async () => { await control.open('2026-12-22'); });
  check('L5. so the next day can open', control.day.date === '2026-12-22');

  await h.rerender(React.createElement(Holder, { show: true }));
  await until(() => one('[data-reflection-moods]'));
  finish = slow();
  server.next = ['refused'];
  await click(mood('LOW'));
  await click(mood('BRIGHT'));
  await h.rerender(React.createElement(Holder, { show: false }));
  finish();
  await until(() => server.days.get('2026-12-22')?.mood === 'BRIGHT');
  await until(() => unseen.includes(null));
  check('L6. a failed first choice is not reported when the later one was saved', unseen.every((m) => m === null) && server.days.get('2026-12-22')!.mood === 'BRIGHT', unseen);

  // The mood is refused and the clearing of a past energy answer behind it saved, both after leaving.
  server.put('2026-12-22', { ...server.days.get('2026-12-22')!, outputLevel: 'LOW' });
  await act(async () => { await control.open('2026-12-22'); });
  await h.rerender(React.createElement(Holder, { show: true }));
  await until(() => button(/^Delete energy$/));
  finish = slow();
  server.next = ['refused'];
  await click(mood('HEAVY'));
  await press(/^Delete energy$/);
  await press(/^Delete$/);
  await h.rerender(React.createElement(Holder, { show: false }));
  finish();
  await until(() => server.days.get('2026-12-22')?.outputLevel === null);
  await until(() => false, 40);
  check('L7. another answer being saved does not withdraw what was told about the mood', [...told.keys()].join() === '2026-12-22 mood' && /Tuesday, December 22, 2026/.test([...told.values()][0]), [...told]);
  await act(async () => { await control.open('2026-12-10'); });
  await h.rerender(React.createElement(Holder, { show: true }));
  await until(() => one('[data-reflection-editor="2026-12-10"]'));
  await click(mood('GOOD'));
  await until(() => status() === 'saved');
  check('L8. nor does a mood saved for another day', told.has('2026-12-22 mood'));
  await act(async () => { await control.open('2026-12-22'); });
  await until(() => one('[data-reflection-editor="2026-12-22"]'));
  await click(mood('HEAVY'));
  await until(() => status() === 'saved');
  check('L9. saving that same answer does', told.size === 0);
  await h.unmount();
}

async function history() {
  const date = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
  const listed = () => all('[data-reflection-day]').map((r) => r.dataset.reflectionDay!);
  let h = await reflections((s) => { for (let i = 0; i < 45; i++) s.put(date(i), { mood: MOODS[i % 5], notes: i % 2 ? `Words ${i}` : null, notesRevision: i % 2 }); s.put(date(50), {}); });
  await until(() => listed().length > 0);
  check('R1. newest first, by month, 30 at a time', listed().length === 30 && listed()[0] === TODAY && listed().join() === [...listed()].sort().reverse().join() && all('h2').map((x) => x.textContent).join() === 'December 2026,November 2026');
  server.next = ['500'];
  await press(/^Earlier days$/);
  await until(() => /Couldn't open earlier days/.test(text()));
  check('R2. a failed page keeps the list and offers it again', listed().length === 30);
  await press(/^Try again$/);
  await until(() => listed().length > 30);
  check('R3. earlier days follow once each; a day cleared of everything is not listed', listed().length === 45 && new Set(listed()).size === 45 && !button(/^Earlier days$/));
  check('R4. no counts, streaks, scores or judgements', !/streak|score|average|in a row|total|missed|%/i.test(text()), text().slice(0, 200));

  await click(one(`[data-reflection-day="${date(1)}"]`)!);
  await until(() => one('[data-reflection-moods]'));
  await press(/^Edit your words$/);
  await type('Edited later');
  await press(/^My Reflections$/);
  await until(() => one('[role="dialog"]'));
  check('R5. going back with unsaved words asks first', Boolean(area()));
  await press(/^Keep writing$/);
  await press(/^Save$/);
  await until(() => one('[data-journal-status="saved"]'));
  await press(/^My Reflections$/);
  await until(() => listed().length > 0 && document.activeElement === one(`[data-reflection-day="${date(1)}"]`));
  check('R6. the list shows the edit, and focus returns to that day', /Edited later/.test(text(`[data-reflection-day="${date(1)}"]`)) && document.activeElement === one(`[data-reflection-day="${date(1)}"]`));

  await click(one(`[data-reflection-day="${date(2)}"]`)!);
  await until(() => button(/^Clear mood$/));
  await press(/^Clear mood$/);
  await until(() => status() === 'saved');
  await press(/^My Reflections$/);
  await until(() => listed().length > 0);
  check('R7. a day with nothing left leaves the list', !listed().includes(date(2)) && listed().length === 44);

  await press(/^Reflect on another day$/);
  const pick = () => one('#reflection-pick') as HTMLInputElement;
  const choose = async (v: string) => act(async () => { Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(pick(), v); pick().dispatchEvent(new window.Event('input', { bubbles: true })); });
  await choose('2026-12-22');
  check('R8. a future day cannot be opened', pick().max === TODAY && button(/^Open$/)!.disabled && /hasn't come yet/.test(text()));
  await choose('2025-03-08');
  await press(/^Open$/);
  await act(async () => { one('form')?.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  await until(() => one('[data-reflection-moods]'));
  check('R9. an older day opens empty, with its year', chosen() === '' && /Saturday, March 8, 2025/.test(text('h1')), text('h1'));
  await click(mood('OKAY'));
  await until(() => status() === 'saved');
  await press(/^My Reflections$/);
  await until(() => listed().length > 0);
  check('R10. and joins the list in its place', listed()[listed().length - 1] === '2025-03-08');
  await press(/^You$/);
  check('R11. back leads to You', backs === 1);
  await h.unmount();

  h = await reflections(() => undefined);
  await until(() => button(/^Reflect on today$/));
  check('R12. nothing yet: an invitation, no obligation', /no need to do it every day/.test(text()));
  await h.unmount();
  h = await reflections((s) => { s.put(TODAY, { mood: 'LOW' }); s.next = ['offline']; });
  await until(() => one('[role="alert"]'));
  check('R13. a failed load is not shown as empty', /Couldn't open your reflections/.test(text('[role="alert"]')) && !/Nothing here yet/.test(text()));
  await press(/^Try again$/);
  await until(() => listed().length === 1);
  check('R14. trying again loads it', listed().length === 1);
  await h.unmount();
}

async function companion() {
  const day = { date: TODAY, status: 'loaded', record: { ...empty(TODAY), mood: 'LOW', notes: 'a secret' } };
  const journalControl = { draft: null, set: () => undefined, settle: () => false, unsaved: false, notice: null, setNotice: () => undefined };
  const seen: unknown[] = [];
  const base = { day, question: 'Q', dayName: 'today', journal: journalControl, onSave: async () => ({ kind: 'ended' }), onRetryLoad: () => undefined };
  let h = await mount(React.createElement(ReflectionEditor, { ...base, renderCompanion: (c: unknown) => { seen.push(c); return React.createElement('p', { id: 'companion' }, 'A thought'); } }));
  check('W1. contextual content has a place, and is told only the day and the mood', text('#companion') === 'A thought' && seen.length > 0 && seen.every((c) => JSON.stringify(c) === JSON.stringify({ date: TODAY, mood: 'LOW' })), seen[0]);
  await h.unmount();
  seen.length = 0;
  h = await mount(React.createElement(ReflectionEditor, { ...base, day: { ...day, record: { ...day.record, mood: null } }, renderCompanion: (c: unknown) => { seen.push(c); return null; } }));
  check('W2. without a mood it is not asked', seen.length === 0);
  await h.unmount();
  const fs = require('fs');
  check('W3. nothing in the app uses it yet', ['app/page.tsx', 'components/HomeDashboard.tsx', 'components/MyReflectionsView.tsx'].every((f) => !/renderCompanion/.test(fs.readFileSync(`apps/web/${f}`, 'utf8'))) && !/[wW]isdom/.test(fs.readFileSync('apps/web/components/MyReflectionsView.tsx', 'utf8') + fs.readFileSync('apps/web/components/ReflectionEditor.tsx', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')));
}

(async () => {
  for (const part of [moods, energy, journal, home, late, history, companion]) await part();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL crashed', e); process.exit(1); });
