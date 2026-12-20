/**
 * AURA-UX-02-I3 -- unsaved private text on the client, with the real Home page, session store and dialog (jsdom).
 *
 *   L  every supported way out asks first: the dock, sub-screens, sign-out, the app's own page links, reload
 *   B  Android's back button, with its history intact after staying
 *   M  the text ends with the session (sign-out, another account) and is never written to the device
 *   H  Home: an answer sends only itself, reports each outcome truthfully, and never shows the private words unasked
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/ux02I3UnsavedChangesJsdom.test.ts
 */
import { React, mount, flush, act, click, typeInto } from './jsdomReactHarness';
import { Device, addUser, routes, storage } from './rel04AccountIsolationHarness';

// Android's hardware back button, before the hook loads Capacitor.
const native = { on: false, back: null as null | (() => void), exits: 0 };
const { Capacitor } = require('../apps/web/node_modules/@capacitor/core');
const capacitorApp = require('../apps/web/node_modules/@capacitor/app');
Capacitor.isNativePlatform = () => native.on;
Object.defineProperty(capacitorApp, 'App', { configurable: true, value: { addListener: async (_: string, f: () => void) => { native.back = f; return { remove: () => undefined }; }, exitApp: () => { native.exits++; } } });

let failed = 0;
let passed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 400)}` : ''}`);
}

const A = '4f62136c-30f9-478c-8318-3dbaffeb50b6' /* synthetic-user-a */;
const B = 'bd1e376c-c58e-421a-89b5-6874b55481ec' /* synthetic-user-b */;
addUser(A, 'alicesynth@example.invalid');
addUser(B, 'bobsynth@example.invalid');
const dev = new Device();
for (const path of ['/api/plans', '/api/moments', '/api/aura-moments', '/api/people', '/api/goals', '/api/captures', '/api/activity-preferences', '/api/custom-cities']) dev.extra[path] = () => [];
dev.extra['/api/habits'] = () => [];
(global as any).fetch = dev.fetch;
(window as any).fetch = dev.fetch;
(window as any).requestAnimationFrame = (global as any).requestAnimationFrame = (f: any) => setTimeout(f, 16);
(global as any).cancelAnimationFrame = (id: any) => clearTimeout(id);
(global as any).HTMLElement = (window as any).HTMLElement;
let browserQuestions = 0;
(window as any).confirm = () => { browserQuestions++; return true; };
(window as any).alert = () => undefined;
(window as any).scrollTo = () => undefined;

const Page = require('../apps/web/app/page').default;
const acct = require('../apps/web/lib/accountSession');
const { holdUnsavedChanges, hasUnsavedChanges, requestLeave } = require('../apps/web/lib/unsavedChanges');
const { useUnsavedChanges, UnsavedChangesDialog } = require('../apps/web/components/UnsavedChangesDialog');
const { createSessionOperation, SessionOperationProvider, useSessionState } = require('../apps/web/lib/sessionOperation');
const { sessionStore } = require('../apps/web/lib/sessionStore');

const settle = async (n = 14) => { for (let i = 0; i < n; i++) await flush(); };
const dock = (name: string) => document.querySelector(`[data-nav-section="${name}"]`) as HTMLButtonElement;
const current = () => document.querySelector('[data-nav-section][aria-current="page"]')?.getAttribute('data-nav-section');
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement | null;
const button = (text: string, root: ParentNode = document) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
const press = async (el: HTMLElement) => { await click(el); await settle(6); };

async function page(tab = 'home') {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  dev.signIn(A);
  window.history.replaceState(null, '', `/?tab=${tab}`);
  const h = await mount(React.createElement(Page));
  await settle(20);
  return h;
}

async function leaving() {
  const h = await page();
  await press(dock('explore'));
  check('L1. nothing unsaved: the dock opens another section at once', current() === 'explore' && !dialog());
  await press(dock('home'));

  let release = holdUnsavedChanges();
  (document.activeElement as HTMLElement).blur();
  await press(dock('home'));
  check('L2. the section already open asks nothing', current() === 'home' && !dialog());
  // The section's own focus move (next frame) is done before the next tap.
  for (let i = 0; i < 100 && document.activeElement?.tagName !== 'H1'; i++) await new Promise((r) => setTimeout(r, 5));
  await press(dock('plan'));
  check('L3. unsaved text: the question is shown and the section stays', current() === 'home' && /Leave without saving\?/.test(dialog()?.textContent ?? ''), dialog()?.textContent);
  const label = dialog() && document.getElementById(dialog()!.getAttribute('aria-labelledby') ?? '');
  await new Promise((r) => setTimeout(r, 20));
  check('L4. the question is a named dialog and the safe answer has focus', Boolean(label?.textContent) && document.activeElement?.textContent === 'Keep writing', document.activeElement?.textContent);
  await press(button('Keep writing'));
  check('L5. Keep writing stays, with the text still held', current() === 'home' && !dialog() && hasUnsavedChanges());
  await press(dock('plan'));
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
  check('L6. Escape stays too', current() === 'home' && !dialog());
  await press(dock('plan'));
  await press(button('Leave without saving'));
  check('L7. Leave without saving opens the chosen section', current() === 'plan' && !dialog());
  release();

  // Home's Ask box: declining leaves everything as it was, and nothing is sent later
  await press(dock('home'));
  release = holdUnsavedChanges();
  const asks = () => dev.count('POST', '/api/ask-aura');
  const box = document.querySelector('[data-home-ask] input, input[aria-label*="Ask"], input[placeholder*="Ask"]') as HTMLInputElement;
  await typeInto(box, 'find time for a walk');
  await act(async () => { box.form ? box.form.requestSubmit() : box.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await settle(6);
  // A browser moves focus on the next frame; the dialog must keep it.
  await new Promise((r) => setTimeout(r, 40));
  check('L15. the question keeps focus when the action would move it', Boolean(dialog()?.contains(document.activeElement)), document.activeElement?.textContent);
  await press(button('Keep writing'));
  check('L16. Keep writing: Home stays and the Ask box keeps its text', current() === 'home' && box.value === 'find time for a walk', box.value);
  release();
  await press(dock('ask'));
  await settle(10);
  check('L17. the declined question is not sent when Ask Aura is opened later', asks() === 0, asks());
  await press(dock('home'));

  // a sub-screen, not the dock
  await press(dock('you'));
  release = holdUnsavedChanges();
  const insights = Array.from(document.querySelectorAll('button')).find((b) => /^\W*Insights/.test(b.textContent ?? '')) as HTMLButtonElement;
  await press(insights);
  check('L8. a screen opened from another screen asks as well', Boolean(dialog()));
  await press(button('Keep writing'));

  const logouts = () => dev.count('POST', '/api/auth/logout');
  const signOut = Array.from(document.querySelectorAll('button')).find((b) => /^Sign out$|^Log out$/i.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
  await press(signOut);
  check('L9. sign-out asks before anything is sent', Boolean(dialog()) && logouts() === 0);
  await press(button('Leave without saving'));
  await settle(20);
  check('L10. then signs out', logouts() === 1 && dev.cookie === null && !dock('home'));
  release();
  await h.unmount();
}

/** Before any accepted question: accepting one lets the browser leave unasked for 2 s. */
async function closingThePage() {
  const unload = () => { const e = new window.Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
  check('L11. closing or reloading the page asks nothing without unsaved text', !unload());
  const one = holdUnsavedChanges();
  const two = holdUnsavedChanges();
  one(); one();
  check('L12. with unsaved text the browser asks, until the last editor lets go', unload() && (two(), !unload()));
  const held = holdUnsavedChanges();
  const before = browserQuestions;
  let ran = 0;
  requestLeave(() => { ran++; requestLeave(() => { ran++; }); });
  check('L14. leaving only a section does not switch off the browser question', unload());
  requestLeave(() => undefined, { toAnotherPage: true });
  check("L13. without the dialog the browser's question is asked, once for the whole way out; the page then leaves unasked", browserQuestions === before + 2 && ran === 2 && !unload());
  held();
}

async function androidBack() {
  native.on = true;
  const h = await page();
  await press(dock('explore'));
  await press(dock('you'));
  const back = async () => { await act(async () => { native.back!(); }); await settle(6); };
  const release = holdUnsavedChanges();
  await back();
  check("B1. Android's back asks before leaving", Boolean(dialog()) && current() === 'you', { current: current(), exits: native.exits, asked: browserQuestions, held: hasUnsavedChanges(), dialog: Boolean(dialog()) });
  await back();
  check('B2. back again closes the question and stays', !dialog() && current() === 'you');
  await back();
  await press(button('Leave without saving'));
  check('B3. after staying twice, back still leads to the previous section', current() === 'explore', current());
  release();
  await back();
  check('B4. and then to the one before it', current() === 'home', current());
  const again = holdUnsavedChanges();
  await back();
  check('B5. leaving the app asks too', native.exits === 0 && Boolean(dialog()));
  await press(button('Leave without saving'));
  check('B6. and then exits', native.exits === 1);
  again();
  native.on = false;
  await h.unmount();
}

const SECRET = 'a private sentence nobody else may read';
function Editor() {
  const [text, setText] = useSessionState('');
  useUnsavedChanges(text !== '');
  return React.createElement('input', { 'data-editor': true, value: text, onChange: (e: any) => setText(e.target.value) });
}
/** Keyed by the session generation, as Home is. */
function Shell() {
  const generation = React.useSyncExternalStore(sessionStore.subscribe, () => sessionStore.generation, () => sessionStore.generation);
  const operation = React.useMemo(() => createSessionOperation(undefined, undefined, generation), [generation]);
  return React.createElement(SessionOperationProvider, { operation }, React.createElement(React.Fragment, { key: generation }, React.createElement(Editor), React.createElement(UnsavedChangesDialog)));
}

async function memory() {
  const editor = () => document.querySelector('[data-editor]') as HTMLInputElement;
  const stored = async () => {
    const idb = await (global as any).indexedDB.databases?.() ?? [];
    return JSON.stringify([...storage.data.entries()]) + JSON.stringify(Object.entries(window.sessionStorage)) + JSON.stringify(Object.entries(window.localStorage)) + JSON.stringify(idb) + document.cookie + window.location.href;
  };
  sessionStore.confirmSignedIn({ account: A });
  const h = await mount(React.createElement(Shell));
  await typeInto(editor(), SECRET);
  check('M1. the editor holds the page while its text is unsaved', editor().value === SECRET && hasUnsavedChanges());
  check('M2. the draft is nowhere on the device: no storage, cookie or address', !(await stored()).includes(SECRET));
  // the app's own links to other pages
  const operation = createSessionOperation();
  const link = async () => { await act(async () => { operation.navigate('#goals'); }); await settle(4); };
  await link();
  check("M2b. the app's link to another page asks first", Boolean(dialog()) && window.location.hash === '');
  await press(button('Keep writing'));
  check('M2c. Keep writing does not follow it', window.location.hash === '' && editor().value === SECRET);
  await link();
  await press(button('Leave without saving'));
  check('M2d. Leave without saving does', window.location.hash === '#goals');
  let left = 0;
  await act(async () => { requestLeave(() => { left++; }); });
  check('M3. the question never shows the text', Boolean(dialog()) && !dialog()!.textContent!.includes(SECRET));
  await act(async () => { sessionStore.invalidate(); sessionStore.confirmSignedIn({ account: B }); });
  await settle(4);
  check('M4. another account: the text, the question and the hold are gone, and nothing was left behind', editor().value === '' && !dialog() && !hasUnsavedChanges() && left === 0, { v: editor().value, left });
  await typeInto(editor(), SECRET);
  await act(async () => { sessionStore.confirmSignedOut(); });
  await settle(4);
  check('M5. signed out: the text is gone', editor().value === '' && !hasUnsavedChanges());
  check('M6. nothing was written to the device on the way', !(await stored()).includes(SECRET));
  await h.unmount();
}

async function homeEnergy() {
  const sent: any[] = [];
  let answer: () => Response = () => Response.json({});
  const dayOf = (req: any) => new URL(req.url).searchParams.get('date');
  let today = '';
  routes['GET /api/daily-assistant/reflection'] = async (req) => Response.json({ date: (today = dayOf(req)!), mood: 'HEAVY', outputLevel: null, followedGuidance: false, notes: SECRET, notesRevision: 1, updatedAt: '' });
  routes['POST /api/daily-assistant/reflection'] = async (req) => { sent.push(await req.json()); return answer(); };
  const h = await page();
  const card = () => document.querySelector('[data-home-reflection]') as HTMLElement;
  const alert = () => card().querySelector('[role="alert"]')?.textContent ?? '';
  check('H1. the mood is shown, energy is not claimed, and the journal is not shown', card().querySelector('[aria-pressed="true"]')?.textContent === 'Heavy' && !card().querySelector('[data-reflection-energy]') && !document.body.textContent!.includes(SECRET));
  await press(button('Add energy', card()));

  answer = () => Response.json({ error: 'boom' }, { status: 500 });
  await press(button('Strong', card()));
  check('H2. an unconfirmed save is not called failed', /couldn't confirm/.test(alert()), alert());
  check('H3. only the energy answer is sent: no mood, no journal', JSON.stringify(Object.keys(sent[0]).sort()) === '["date","followedGuidance","outputLevel"]' && sent[0].date === today, sent[0]);
  answer = () => Response.json({ error: 'no' }, { status: 400, headers: { 'X-Aura-Write-Outcome': 'not-applied' } });
  await press(button('Strong', card()));
  check('H4. a refusal says it was not saved', alert() === 'no' && !card().querySelector('[data-reflection-energy] [aria-pressed="true"]'), alert());
  dev.fault('GET', '/api/daily-assistant/insights', 'network-before');
  answer = () => Response.json({ date: today, mood: 'HEAVY', outputLevel: 'PEAK_FLOW', followedGuidance: false, notes: SECRET, notesRevision: 1, updatedAt: '' });
  await press(button('Strong', card()));
  check('H5. saved is shown as saved, even when Insights could not refresh', card().querySelector('[data-reflection-energy] [aria-pressed="true"]')?.textContent === 'Strong' && /Saved/.test(card().textContent ?? '') && !alert(), card().textContent);
  await h.unmount();
}

(async () => {
  await closingThePage();
  await leaving();
  await androidBack();
  await memory();
  await homeEnergy();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL crashed', e); process.exit(1); });
setTimeout(() => { console.log('FAIL the run did not finish within 180 s'); process.exit(1); }, 180000).unref?.();
