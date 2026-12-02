/**
 * AURA-ANDROID-REL-04 R25 (39297; independent R24 verification at e9d65bda) -- the operation lifecycle of the eight
 * Groups and Moments write paths, on the real PeopleView, My Groups and Moments components (jsdom) with the PRODUCTION
 * global account-bound wrapper, a two-account stub server and a fake Web Locks hook (as rel04R24Reconciliation).
 *
 *   L1  a write held in flight while the screen UNMOUNTS (all eight paths): once it completes, nothing follows -- no
 *       reconciliation read, no callback, no navigation, no state update; the write itself was neither aborted nor
 *       reversed (the server completed it)
 *   L2  Back while a write is in flight (all eight paths; both creates): a late answer never reopens a detail page,
 *       navigates or shows anything; the screen the user went to stays. 40717 (39298, = AUTH #407 39f74afb): when Back
 *       landed on the affected list (the active view), a CONFIRMED late write refreshes it once, read-only and bound to
 *       the originating account; when Back landed elsewhere (an edit form returns to the detail), nothing is read
 *   L6  40717 (AUTH L3 / L4): Back, then the OTHER tab: no refresh of the inactive list, the chosen tab stays; exactly
 *       one fresh load when the user returns to it
 *   L7  40717 (AUTH L11): another screen opened while the write is pending: nothing reopens, no refresh while the list
 *       is not shown; exactly one fresh load on returning to it
 *       (AUTH L1 / L2 / L5 = L2's create and participants paths; AUTH L10 = L1)
 *   L8  39299 / 40718 F1: a Groups refresh loads ONLY /api/groups -- after a confirmed Groups write onto the active
 *       Groups list and on returning to a stale Groups list -- never the (inactive) Moments list; a Moments refresh
 *       never loads Groups; the initial load reads both exactly once
 *   L10 40721 (verification 40720; = AUTH #407): per-list load state. A list never loaded (initial failure of the other
 *       list, or of its own) loads on its first visit and recovers through Try again; no duplicates while a load is
 *       pending; loaded empty lists are not reloaded; StrictMode; unmount and account switch during recovery.
 *       (Reproduced on the earlier R25 head 7b8dd260 by the 40720 reviewer probe: probes-40720/on-7b8dd260.log.)
 *   L11 R26 (39304 F3): the ACTUAL feature-disabled answer (404 + x-aura-my-groups: disabled) vs an arbitrary 404:
 *       Moments disabled -> shown as unavailable (never "Loading..." without a request); an arbitrary 404 -> a load
 *       failure with Try again (Moments) / Groups kept visible with its error -- never empty or successful data; as a
 *       reconciliation after an unconfirmed delete, the disabled answer keeps UNCONFIRMED and the couldn't-refresh warning
 *   L12 R26 (shared dispatch invariant with AUTH #407): a post-write refresh or an activation load whose destination
 *       list stops being the active view while it waits at the dispatch point (the Web Locks check) is NEVER SENT; not a
 *       failure -- the list keeps its prior state, is out of date, and loads exactly once on the next visit
 *   L13 (AUTH 40725 follow-up) a FAILED list whose refresh is refused at the dispatch point is never left on
 *       "Loading...": nothing is sent, and the next visit loads it exactly once
 *   L9  StrictMode PeopleView mount (= AUTH L6 / L7): the replay abandons the first initial load -- it never cascades
 *       (one dependent load each) and, answering LAST, is never applied. R26 (39304 F1): stronger -- the abandoned load
 *       is canceled before dispatch, so exactly one GET /api/people is sent
 *   L3  React StrictMode: Groups and Moments detail load normally (in PeopleView, after a save, directly, and after an
 *       unmount / remount); an originating binding that is STALE (another account, a same-account re-login) reads
 *       nothing -- it never falls back to the current account, also not on the effect replay
 *   L5  NFC (0059 / 0060 CHECKs, AUTH #407 contract 3edf90a4): a write answer whose group name / Moment title /
 *       description is not NFC is UNCONFIRMED on all six record-returning paths (Groups and Moments POST, PATCH, PUT):
 *       no save, no navigation, nothing rendered from it; a non-NFC collection is a failed refresh
 *   L4  a failed (500), malformed (unreadable 200), non-NFC or unreachable collection refresh after an UNCONFIRMED
 *       delete: the UNCONFIRMED message stays, the separate couldn't-refresh warning is shown, the detail stays, one
 *       write (no retry), and NO unhandled promise rejection. A CONFIRMED change on the detail (40717: the list is not
 *       the active view) reads no collection at all and shows "Saved."; the stale list loads once on return, and a
 *       failure there is a contained load error -- never an unhandled rejection
 *
 * Every probe runs on the CURRENT code and on the e9d65bda code (vendored, checked against git): each defect
 * reproduces on e9d65bda and is closed now. The accepted R24 behaviour (F1-F3, picker state, account switch and
 * same-account re-login) stays covered by rel04R24Reconciliation.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R25Lifecycle.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';
process.env.NEXT_PUBLIC_AURA_MY_GROUPS = '1';
import { React, mount, click, act } from './jsdomReactHarness';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 900) : ''}`); }

const BASE = 'e9d65bda';
const FIX: Array<[string, string]> = [['MyGroups.tsx', 'apps/web/components/MyGroups.tsx'], ['MyMoments.tsx', 'apps/web/components/MyMoments.tsx'], ['PeopleView.tsx', 'apps/web/components/PeopleView.tsx']];
const fx: Record<string, string> = {};
for (const [name, file] of FIX) {
  fx[name] = fs.readFileSync(path.join(__dirname, 'fixtures', `rel04-${BASE}`, `${name}.txt`), 'utf8');
  try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { stdio: 'ignore' }); check(`fixture rel04-${BASE}/${name}.txt == ${BASE} ${file}`, execFileSync('git', ['show', `${BASE}:${file}`], { encoding: 'utf8' }) === fx[name]); } catch { console.log(`SKIP fixture re-check: ${BASE} not in this checkout (shallow clone)`); }
}
function compile(source: string, fakeFile: string, overrides: Record<string, unknown> = {}) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const m = new Module(fakeFile, module); m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile));
  const orig = m.require.bind(m); m.require = (id: string) => (id in overrides ? overrides[id] : orig(id));
  m._compile(js, fakeFile); return m.exports;
}
const acct = require(path.join(WEB, 'lib', 'accountSession'));
const WRAP = require(path.join(WEB, 'lib', 'accountBoundFetch')); // unchanged since e9d65bda
const comp = (f: string) => path.join(WEB, 'components', f);
// e9d65bda shipped AUTH's contract blob b1d4a45e (before the NFC invariants): the vendored components use it.
const OLD_CONTRACT_SRC = fs.readFileSync(path.join(__dirname, 'fixtures', 'rel04-contract-b1d4a45e', 'writeOutcomeContract.ts.txt'), 'utf8');
try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { stdio: 'ignore' }); check(`fixture rel04-contract-b1d4a45e == ${BASE} apps/web/lib/writeOutcomeContract.ts`, execFileSync('git', ['show', `${BASE}:apps/web/lib/writeOutcomeContract.ts`], { encoding: 'utf8' }) === OLD_CONTRACT_SRC); } catch { console.log(`SKIP fixture re-check: ${BASE} not in this checkout (shallow clone)`); }
const OLD_CONTRACT = compile(OLD_CONTRACT_SRC, path.join(WEB, 'lib', 'writeOutcomeContract.b1d4a45e.js'));
const OLD_MG = compile(fx['MyGroups.tsx'], comp(`MyGroups.${BASE}.js`), { '../lib/writeOutcomeContract': OLD_CONTRACT });
const OLD_MM = compile(fx['MyMoments.tsx'], comp(`MyMoments.${BASE}.js`), { '../lib/writeOutcomeContract': OLD_CONTRACT });
const IMPL = {
  CUR: { PV: require(comp('PeopleView')), MG: require(comp('MyGroups')), MM: require(comp('MyMoments')) },
  OLD: { PV: compile(fx['PeopleView.tsx'], comp(`PeopleView.${BASE}.js`), { './MyGroups': OLD_MG, './MyMoments': OLD_MM }), MG: OLD_MG, MM: OLD_MM },
};
type Impl = typeof IMPL.CUR;

// ---------------------------------------------------------------- unhandled rejections
const unhandled: string[] = [];
process.on('unhandledRejection', (r) => { unhandled.push(r instanceof Error ? `${r.name}: ${r.message}` : String(r)); });

// ---------------------------------------------------------------- stub server for two accounts
let serverAccount: 'acct-a' | 'acct-b' = 'acct-a';
const H = { 'content-type': 'application/json', 'x-aura-my-people': 'enabled', 'x-aura-my-groups': 'enabled' };
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: H });
const people = (a: string) => a === 'acct-a' ? [{ id: 'pa1', name: 'Alice A', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }, { id: 'pa2', name: 'Arun A', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }] : [{ id: 'pb1', name: 'Bala B', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }];
const groupList = (a: string) => a === 'acct-a' ? [{ id: 'ga', name: 'A group', kind: 'FAMILY', memberCount: 1 }] : [{ id: 'gb', name: 'B group', kind: 'FAMILY', memberCount: 1 }];
const groupDetail = (members = ['pa1']) => ({ id: 'ga', name: 'A group', kind: 'FAMILY', memberCount: members.length, members: members.map((id) => ({ id, name: id === 'pa1' ? 'Alice A' : 'Arun A', relationshipType: 'FRIEND' })) });
const momentList = (a: string) => a === 'acct-a' ? [{ id: 'ma', title: 'A moment', activityId: null, participantCount: 1, participantNames: ['Alice A'], groupNames: [] }] : [{ id: 'mb', title: 'B moment', activityId: null, participantCount: 1, participantNames: ['Bala B'], groupNames: [] }];
const momentDetail = (ids = ['pa1']) => ({ id: 'ma', title: 'A moment', description: null, activityId: null, participants: ids.map((p, i) => ({ id: `mp${i}`, personId: p, name: p === 'pa1' ? 'Alice A' : 'Arun A', removed: false })), groups: [] });
type Req = { method: string; path: string; account: string | null; epoch: number };
const log: Req[] = [];
const completedWrites: Array<{ method: string; path: string; aborted: boolean }> = [];
let writeMode: 'confirmed' | 'lost' = 'confirmed';
let collectionMode: 'ok' | 'fail-500' | 'malformed' | 'network' | 'non-nfc' = 'ok';
let nfcWrites = false;
const DECOMPOSED = 'Cafe\u0301 night'; // "Café night", not NFC
let holdWrite: Promise<void> | null = null;
let wroteOnce = false;
let failGets: Record<string, number> = {}; let answer404: Record<string, 'disabled' | 'plain' | undefined> = {}; let holdGets: Record<string, Promise<void> | undefined> = {}; let emptyLists = false;
let holdFirstPeople: { gate: Promise<void>; name: string } | null = null; let peopleCalls = 0;
const stub = async (input: any, init: any = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const p = new URL(url, 'http://localhost/').pathname;
  const method = String(init.method ?? 'GET').toUpperCase();
  const account = new Headers(init.headers ?? {}).get('X-Aura-Expected-Account');
  log.push({ method, path: p, account, epoch: acct.getAccountEpoch() });
  if (p === '/api/auth/session') return new Response(JSON.stringify({ user: { id: serverAccount } }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (method === 'GET') {
    const a = serverAccount; // the account the request was dispatched under (a held answer is that account's)
    if (holdGets[p]) { const g = holdGets[p]; delete holdGets[p]; await g; }
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (failGets[p] > 0) { failGets[p]--; return json({ error: 'boom' }, 500); }
    if (answer404[p] && (p === '/api/groups' || p === '/api/moments')) { // R26 L11
      const kind404 = answer404[p];
      if (kind404 === 'disabled') return new Response(JSON.stringify({ error: 'Not found.' }), { status: 404, headers: { 'content-type': 'application/json', 'x-aura-my-people': 'enabled', 'x-aura-my-groups': 'disabled' } });
      return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }
    if (emptyLists && (p === '/api/groups' || p === '/api/moments')) return json([]);
    if (wroteOnce && collectionMode !== 'ok' && (p === '/api/groups' || p === '/api/moments')) {
      if (collectionMode === 'network') throw new TypeError('Failed to fetch');
      if (collectionMode === 'fail-500') return json({ error: 'boom' }, 500);
      if (collectionMode === 'non-nfc') return json(p === '/api/groups' ? groupList(a).map((g) => ({ ...g, name: DECOMPOSED })) : momentList(a).map((m) => ({ ...m, title: DECOMPOSED })));
      return new Response('<html>gateway</html>', { status: 200, headers: H }); // malformed: an unreadable 200
    }
    if (p === '/api/people') {
      const n = ++peopleCalls;
      if (n === 1 && holdFirstPeople) { const hp = holdFirstPeople; await hp.gate; return json([{ ...people(a)[0], id: 'pOld', name: hp.name }]); }
      return json(people(a));
    }
    if (p.startsWith('/api/people/occasions')) return json([]);
    if (p === '/api/cities/custom') return json([]);
    if (p === '/api/groups') return json(groupList(a));
    if (p === '/api/moments') return json(momentList(a));
    if (p === '/api/groups/ga') return json(groupDetail());
    if (p === '/api/moments/ma') return json(momentDetail());
    return json({ error: 'not found' }, 404);
  }
  // a write
  wroteOnce = true;
  if (holdWrite) { const g = holdWrite; holdWrite = null; await g; }
  completedWrites.push({ method, path: p, aborted: !!init.signal?.aborted });
  if (writeMode === 'lost') throw new TypeError('Failed to fetch');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
  const g = (x: any) => (nfcWrites ? { ...x, name: DECOMPOSED } : x), m = (x: any) => (nfcWrites ? { ...x, title: DECOMPOSED, description: DECOMPOSED } : x);
  if (p === '/api/groups/ga/members') return json(g(groupDetail(body.memberIds ?? [])));
  if (p === '/api/moments/ma/participants') return json(m(momentDetail(body.personIds ?? ['pa1'])));
  if (method === 'DELETE') return json({ ok: true });
  return json(p.startsWith('/api/moments') ? m(momentDetail()) : g(groupDetail()));
};

/** R26 L12: runs (once) inside the next Web Locks query -- the dispatch path's last await. */
let onLockQuery: null | (() => void | Promise<void>) = null;
const fakeLocks = { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })), query: async () => { const f = onLockQuery; onLockQuery = null; if (f) await f(); return { held: [] }; } };
for (const nav of [(globalThis as any).navigator, (window as any).navigator]) if (nav) Object.defineProperty(nav, 'locks', { configurable: true, value: fakeLocks });
async function doSwitch(kind: 'to-b' | 'relogin-a') {
  if (kind === 'to-b') serverAccount = 'acct-b';
  acct.invalidateAccount();
  await acct.fetchVerifiedSession(stub); // same account for 'relogin-a': a NEW epoch
}

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const btn = (root: HTMLElement, re: RegExp) => Array.from(root.querySelectorAll('button')).find((b) => re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim())) as HTMLButtonElement | undefined;
const alerts = (root: HTMLElement) => Array.from(root.querySelectorAll('[role="alert"]')).map((x) => (x.textContent ?? '').trim()).filter(Boolean);
const UNCONFIRMED = "Aura couldn't confirm whether this was saved. Check before trying again.";
const REFRESH_FAILED = "Aura couldn't refresh this, so what you see may be out of date.";
const strict = (el: unknown) => React.createElement(React.StrictMode, null, el as any);

async function fresh() {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  serverAccount = 'acct-a'; log.length = 0; completedWrites.length = 0; holdWrite = null; wroteOnce = false; holdFirstPeople = null; peopleCalls = 0; failGets = {}; holdGets = {}; emptyLists = false; answer404 = {}; onLockQuery = null; writeMode = 'confirmed'; collectionMode = 'ok'; nfcWrites = false; unhandled.length = 0;
  (window as any).fetch = stub; (globalThis as any).fetch = stub;
  WRAP.__resetAccountBoundFetchForTests();
  WRAP.installAccountBoundFetch();
  await acct.fetchVerifiedSession();
}
/** As the dashboard (apps/web/app/page.tsx DashboardPage): the tree is keyed on the account epoch, so any account change remounts it. */
function EpochKeyed({ impl }: { impl: Impl }) {
  const epoch = React.useSyncExternalStore(acct.subscribeAccount, acct.getAccountEpoch, () => 0);
  return React.createElement(impl.PV.PeopleView, { key: epoch, onBack: () => {}, onPlanWithPerson: () => {} });
}
async function openPeople(impl: Impl, strictMode = false, epochKeyed = false) {
  const el = epochKeyed ? React.createElement(EpochKeyed, { impl }) : React.createElement(impl.PV.PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} });
  const h = await mount(strictMode ? strict(el) : el);
  await settle();
  return { h, root: h.container as HTMLElement };
}
async function tab(root: HTMLElement, name: 'Groups' | 'Moments') { const t = Array.from(root.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === name) as HTMLElement; await click(t); await settle(); }
async function openGroup(root: HTMLElement) { await tab(root, 'Groups'); await click(root.querySelector('[data-testid="group-row"]') as HTMLElement); await settle(); }
async function openMoment(root: HTMLElement) { await tab(root, 'Moments'); await click(root.querySelector('[data-testid="moment-row"]') as HTMLElement); await settle(); }
const typeIn = async (root: HTMLElement, sel: string, v: string) => { const { typeInto } = require('./jsdomReactHarness'); await typeInto(root.querySelector(sel) as HTMLInputElement, v); };
const pickArun = async (r: HTMLElement, testid: string) => { const o = Array.from(r.querySelectorAll(`[data-testid="${testid}"]`)).find((x) => /Arun A/.test(x.textContent ?? '')) as HTMLElement; await click(o.querySelector('input') ?? o); };

type WritePath = { name: string; open: (root: HTMLElement) => Promise<void>; act: (root: HTMLElement) => Promise<void> };
const WRITE_PATHS: WritePath[] = [
  { name: 'Groups POST', open: async (r) => { await tab(r, 'Groups'); }, act: async (r) => { await click(btn(r, /^\+ New group$/)!); await settle(2); await typeIn(r, '#group-name', 'New A group'); await click(btn(r, /^Create group$/)!); } },
  { name: 'Groups PATCH', open: openGroup, act: async (r) => { await click(btn(r, /^Edit$/)!); await settle(2); await typeIn(r, '#group-name', 'Renamed A group'); await click(btn(r, /^Save changes$/)!); } },
  { name: 'Groups PUT', open: openGroup, act: async (r) => { await click(btn(r, /^Remove Alice A from/)!); } },
  { name: 'Groups DELETE', open: openGroup, act: async (r) => { await click(btn(r, /^Delete group/)!); await click(btn(r, /^Yes, delete group$/)!); } },
  { name: 'Moments POST', open: async (r) => { await tab(r, 'Moments'); }, act: async (r) => { await click(btn(r, /^\+ New Moment$/)!); await settle(2); await typeIn(r, '#moment-title', 'New A moment'); const o = r.querySelector('[data-testid="moment-person-option"]') as HTMLElement; await click(o.querySelector('input') ?? o); await click(btn(r, /^Save Moment$/)!); } },
  { name: 'Moments PATCH', open: openMoment, act: async (r) => { await click(btn(r, /^Edit$/)!); await settle(2); await typeIn(r, '#moment-title', 'Renamed A moment'); await click(btn(r, /^Save changes$/)!); } },
  { name: 'Moments PUT', open: openMoment, act: async (r) => { await click(btn(r, /^Change people$/)!); await pickArun(r, 'moment-person-option'); await click(btn(r, /^Save people$/)!); } },
  { name: 'Moments DELETE', open: openMoment, act: async (r) => { await click(btn(r, /^Delete Moment/)!); await click(btn(r, /^Yes, delete Moment$/)!); } },
];
const reads = (rs: Req[]) => rs.filter((r) => r.method === 'GET' && r.path !== '/api/auth/session');
/** A short description of what is on screen (to see navigation after a late answer). */
function screen(root: HTMLElement): string {
  if (root.querySelector('[data-testid="group-form"]')) return 'group-form';
  if (root.querySelector('[data-testid="moment-form"]')) return 'moment-form';
  if (root.querySelector('[data-testid="member-picker"]')) return 'group-picker-detail'; // the picker is part of the detail
  if (root.querySelector('[data-testid="participant-picker"]')) return 'moment-picker-detail';
  if (root.querySelector('[data-testid="group-row"]')) return 'groups-list';
  if (root.querySelector('[data-testid="moment-row"]')) return 'moments-list';
  if (btn(root, /^Delete group/) || btn(root, /^Add or remove people$/) || btn(root, /^Add people$/)) return 'group-detail';
  if (btn(root, /^Delete Moment/) || btn(root, /^Change people$/)) return 'moment-detail';
  return 'other';
}

// ---------------------------------------------------------------- L1 held write + unmount
async function l1(impl: Impl, wp: WritePath) {
  await fresh();
  const { h, root } = await openPeople(impl);
  await wp.open(root);
  let release: () => void = () => {};
  holdWrite = new Promise<void>((r) => { release = r; });
  await wp.act(root);
  await settle(2);
  const sent = log.filter((r) => r.method !== 'GET').length;
  await h.unmount();
  const i = log.length;
  release();
  await settle();
  return { path: wp.name, sent, completed: completedWrites.map((w) => `${w.method} ${w.path}${w.aborted ? ' ABORTED' : ''}`), afterRelease: reads(log.slice(i)).map((r) => `${r.path} as ${r.account}`), anyRequest: log.slice(i).map((r) => `${r.method} ${r.path}`), unhandled: [...unhandled] };
}

// ---------------------------------------------------------------- L2 Back while a write is in flight
async function l2(impl: Impl, wp: WritePath) {
  await fresh();
  const { h, root } = await openPeople(impl);
  await wp.open(root);
  let release: () => void = () => {};
  holdWrite = new Promise<void>((r) => { release = r; });
  await wp.act(root);
  await settle(2);
  await click(btn(root, /^Back$/)!);
  await settle(2);
  const wentTo = screen(root);
  const i = log.length;
  release();
  await settle();
  const out = { path: wp.name, wentTo, after: screen(root), afterRelease: reads(log.slice(i)).map((r) => `${r.path} as ${r.account}`), alerts: alerts(root), completed: completedWrites.length, unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L6 / L7 (40717): inactive list, other screen
async function l6(impl: Impl, kind: 'groups' | 'moments') {
  await fresh();
  const { h, root } = await openPeople(impl);
  if (kind === 'groups') await openGroup(root); else await openMoment(root);
  let release: () => void = () => {};
  holdWrite = new Promise<void>((r) => { release = r; });
  await click(btn(root, kind === 'groups' ? /^Delete group/ : /^Delete Moment/)!);
  await click(btn(root, kind === 'groups' ? /^Yes, delete group$/ : /^Yes, delete Moment$/)!);
  await settle(2);
  await click(btn(root, /^Back$/)!); await settle(2);
  const other = kind === 'groups' ? 'Moments' : 'Groups', own = kind === 'groups' ? 'Groups' : 'Moments';
  await tab(root, other);
  const i = log.length;
  release();
  await settle();
  const list = kind === 'groups' ? '/api/groups' : '/api/moments';
  const shownAfter = screen(root), whileInactive = reads(log.slice(i)).filter((r) => r.path === list).length;
  const j = log.length;
  await tab(root, own);
  const onReturn = reads(log.slice(j)).filter((r) => r.path === list).length;
  const out = { kind, shownAfter, expected: other === 'Groups' ? 'groups-list' : 'moments-list', whileInactive, onReturn, returnReads: reads(log.slice(j)).map((r) => `${r.path} as ${r.account}`), releaseReads: reads(log.slice(i, j)).map((r) => `${r.path} as ${r.account}`), unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}
async function l7(impl: Impl) {
  await fresh();
  const { h, root } = await openPeople(impl);
  await openMoment(root);
  let release: () => void = () => {};
  holdWrite = new Promise<void>((r) => { release = r; });
  await click(btn(root, /^Delete Moment/)!);
  await click(btn(root, /^Yes, delete Moment$/)!);
  await settle(2);
  await click(btn(root, /^Back$/)!); await settle(2);
  await tab(root, 'Groups');
  await click(root.querySelector('[data-testid="group-row"]') as HTMLElement); await settle();
  const i = log.length;
  release();
  await settle();
  const shownAfter = screen(root), whileAway = reads(log.slice(i)).filter((r) => r.path === '/api/moments').length;
  await click(btn(root, /^Back$/)!); await settle(2);
  await tab(root, 'Moments');
  const onReturn = reads(log.slice(i)).filter((r) => r.path === '/api/moments').length;
  const out = { shownAfter, whileAway, onReturn, unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}

async function l8Initial(impl: Impl) {
  await fresh();
  const { h } = await openPeople(impl);
  const counts = { groups: log.filter((r) => r.method === 'GET' && r.path === '/api/groups').length, moments: log.filter((r) => r.method === 'GET' && r.path === '/api/moments').length };
  await h.unmount().catch(() => undefined);
  return counts;
}

async function l9(impl: Impl, abandonedLast: boolean) {
  await fresh();
  let release: () => void = () => {};
  if (abandonedLast) holdFirstPeople = { gate: new Promise<void>((r) => { release = r; }), name: 'Abandoned Answer' };
  const { h, root } = await openPeople(impl, true);
  const count = (path: string) => log.filter((r) => r.method === 'GET' && r.path.split('?')[0] === path).length;
  const counts = { upcoming: count('/api/people/occasions/upcoming'), groups: count('/api/groups'), moments: count('/api/moments') };
  const liveShown = /Alice A/.test(root.textContent ?? '');
  release();
  await settle();
  const out = { abandonedLast, counts, peopleSent: count('/api/people'), peopleCallsAtServer: peopleCalls, liveShown, abandonedShown: /Abandoned Answer/.test(root.textContent ?? ''), stillLive: /Alice A/.test(root.textContent ?? '') };
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L10 (40721): per-list load state
const getsOf = (rs: Req[], path: string) => rs.filter((r) => r.method === 'GET' && r.path === path).length;
const tryAgain = async (root: HTMLElement) => { await click(btn(root, /^Try again$/)!); await settle(); };
async function l10(impl: Impl, kind: 'groups-recovers' | 'groups-retries-fail' | 'moments-recovers' | 'pending-tabs' | 'empty' | 'strict' | 'unmount' | 'switch') {
  await fresh();
  if (kind === 'groups-recovers' || kind === 'strict' || kind === 'unmount' || kind === 'switch') failGets['/api/groups'] = 1;
  if (kind === 'groups-retries-fail') failGets['/api/groups'] = 3;
  if (kind === 'moments-recovers') failGets['/api/moments'] = 1;
  if (kind === 'empty') emptyLists = true;
  let release: () => void = () => {};
  if (kind === 'pending-tabs') holdGets['/api/moments'] = new Promise<void>((r) => { release = r; });
  const { h, root } = await openPeople(impl, kind === 'strict', kind === 'switch');
  const out: any = { kind };
  const initial = log.slice();
  out.initial = { groups: getsOf(initial, '/api/groups'), moments: getsOf(initial, '/api/moments') };
  if (kind === 'groups-recovers' || kind === 'groups-retries-fail' || kind === 'strict') {
    await tab(root, 'Groups');
    out.groupsError = alerts(root).length > 0;
    const retries = kind === 'groups-retries-fail' ? 3 : 1;
    for (let n = 0; n < retries; n++) await tryAgain(root);
    out.groupsShown = /A group/.test(root.textContent ?? '');
    const i = log.length;
    await tab(root, 'Moments');
    out.onMoments = reads(log.slice(i)).map((r) => r.path);
    out.momentsShown = /A moment/.test(root.textContent ?? '') && !/Loading…/.test(root.textContent ?? '');
    const j = log.length; await tab(root, 'Groups'); await tab(root, 'Moments');
    out.revisit = reads(log.slice(j)).map((r) => r.path);
  } else if (kind === 'moments-recovers') {
    const i = log.length;
    await tab(root, 'Moments');
    out.onMoments = reads(log.slice(i)).map((r) => r.path); // failed: kept, no automatic reload
    out.momentsError = alerts(root).length > 0;
    const j = log.length;
    await tryAgain(root);
    out.retry = reads(log.slice(j)).map((r) => r.path);
    out.momentsShown = /A moment/.test(root.textContent ?? '') && !/Loading…/.test(root.textContent ?? '');
  } else if (kind === 'pending-tabs') {
    await tab(root, 'Moments'); await tab(root, 'Groups'); await tab(root, 'Moments');
    out.whilePending = getsOf(log, '/api/moments');
    release(); await settle();
    out.momentsShown = /A moment/.test(root.textContent ?? '') && !/Loading…/.test(root.textContent ?? '');
    out.total = getsOf(log, '/api/moments');
  } else if (kind === 'empty') {
    await tab(root, 'Groups'); await tab(root, 'Moments'); await tab(root, 'Groups'); await tab(root, 'Moments');
    out.total = { groups: getsOf(log, '/api/groups'), moments: getsOf(log, '/api/moments') };
    out.loadingShown = /Loading…/.test(root.textContent ?? '');
  } else if (kind === 'unmount') {
    await tab(root, 'Groups');
    holdGets['/api/groups'] = new Promise<void>((r) => { release = r; });
    await click(btn(root, /^Try again$/)!); await settle(2);
    await h.unmount();
    const i = log.length; release(); await settle();
    out.afterUnmount = log.slice(i).map((r) => `${r.method} ${r.path}`);
    out.unhandled = [...unhandled];
    return out;
  } else if (kind === 'switch') {
    await tab(root, 'Groups');
    holdGets['/api/groups'] = new Promise<void>((r) => { release = r; });
    await click(btn(root, /^Try again$/)!); await settle(2);
    await act(async () => { await doSwitch('to-b'); });
    release(); await settle();
    out.showsAAfterRelease = /A group|Alice A/.test(root.textContent ?? '');
    await tab(root, 'Groups');
    out.groupsTabShowsA = /A group/.test(root.textContent ?? '');
    out.groupsTabShowsB = /B group/.test(root.textContent ?? '');
    out.stuckLoading = /Loading…/.test(root.textContent ?? '');
  }
  out.unhandled = [...unhandled];
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L11 (R26 F3): disabled vs arbitrary 404
async function l11(impl: Impl, list: 'groups' | 'moments', kind404: 'disabled' | 'plain', during: 'initial' | 'reconciliation') {
  await fresh();
  const path = list === 'groups' ? '/api/groups' : '/api/moments';
  if (during === 'initial') answer404[path] = kind404;
  const { h, root } = await openPeople(impl);
  let out: any = { list, kind404, during };
  if (during === 'initial') {
    const t = Array.from(root.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === (list === 'groups' ? 'Groups' : 'Moments')) as HTMLElement | undefined;
    out.tabShown = !!t;
    if (t) { await click(t); await settle(); }
    const text = root.textContent ?? '';
    out.loading = /Loading…/.test(text); out.unavailable = /aren't available right now/.test(text); out.tryAgain = !!btn(root, /^Try again$/); out.error = alerts(root);
    out.emptyState = /Plan something together|Group the people you spend time with/.test(text);
  } else {
    if (list === 'groups') await openGroup(root); else await openMoment(root);
    answer404[path] = kind404; writeMode = 'lost';
    await click(btn(root, list === 'groups' ? /^Delete group/ : /^Delete Moment/)!);
    await click(btn(root, list === 'groups' ? /^Yes, delete group$/ : /^Yes, delete Moment$/)!);
    await settle();
    out.alerts = alerts(root); out.view = screen(root);
    // 39310: where the collection is shown (back on the list) the disabled / failed answer is visible
    const back = btn(root, /^Back$/);
    if (back) { await click(back); await settle(); }
    const text = root.textContent ?? '';
    out.onReturn = { view: screen(root), unavailable: /aren't available right now/.test(text), groupsTab: !!Array.from(root.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === 'Groups'), tryAgain: !!btn(root, /^Try again$/), loading: /Loading…/.test(text) };
  }
  out.unhandled = [...unhandled];
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L12 (R26): destination list left at the dispatch point
const tabEl = (root: HTMLElement, name: string) => Array.from(root.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === name) as HTMLElement;
async function l12(impl: Impl, kind: 'post-write' | 'stale-activation' | 'first-activation') {
  await fresh();
  if (kind === 'first-activation') failGets['/api/groups'] = 1; // the initial Groups failure leaves Moments never loaded (40721)
  const { h, root } = await openPeople(impl);
  const leave = () => { onLockQuery = () => { tabEl(root, 'Groups').click(); }; }; // the user leaves Moments while it waits
  let release: () => void = () => {};
  if (kind === 'post-write') {
    await openMoment(root);
    holdWrite = new Promise<void>((r) => { release = r; });
    await click(btn(root, /^Delete Moment/)!); await click(btn(root, /^Yes, delete Moment$/)!);
    await settle(2);
    await click(btn(root, /^Back$/)!); await settle(2); // onto the (active) Moments list
    leave();
    const i = log.length; release(); await settle();
    var sentWhileWaiting = getsOf(log.slice(i), '/api/moments');
  } else if (kind === 'stale-activation') {
    await openMoment(root);
    holdWrite = new Promise<void>((r) => { release = r; });
    await click(btn(root, /^Delete Moment/)!); await click(btn(root, /^Yes, delete Moment$/)!);
    await settle(2);
    await click(btn(root, /^Back$/)!); await settle(2); await tab(root, 'Groups');
    release(); await settle(); // Moments is now out of date (inactive)
    leave();
    const i = log.length; await click(tabEl(root, 'Moments')); await settle();
    var sentWhileWaiting = getsOf(log.slice(i), '/api/moments');
  } else {
    await tab(root, 'Groups'); // the failed initial Groups load; Moments never loaded
    leave();
    const i = log.length; await click(tabEl(root, 'Moments')); await settle();
    var sentWhileWaiting = getsOf(log.slice(i), '/api/moments');
  }
  const leftTo = tabEl(root, 'Groups')?.getAttribute('aria-selected') === 'true' ? 'groups-tab' : screen(root); // the chosen tab stays
  const j = log.length;
  await tab(root, 'Moments');
  const out = { kind, sentWhileWaiting, leftTo, onNextVisit: getsOf(log.slice(j), '/api/moments'), shown: /A moment/.test(root.textContent ?? '') && !/Loading…/.test(root.textContent ?? ''), unhandled: [...unhandled] };
  onLockQuery = null;
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L13 (AUTH 40725 follow-up): a FAILED list refused at dispatch
/** The Moments list FAILED (its refresh after a change answered 500, error + Try again shown); a later write's refresh onto
 * it is refused at the dispatch point (the user left for Groups). Refused is not a result: the failed list must not be
 * left half-cleared (error gone, still "failed") -- on the next visit it loads exactly once and is shown. */
async function l13(impl: Impl) {
  await fresh();
  const { h, root } = await openPeople(impl);
  await openMoment(root);
  collectionMode = 'fail-500';
  await click(btn(root, /^Change people$/)!); await pickArun(root, 'moment-person-option'); await click(btn(root, /^Save people$/)!); await settle();
  let release: () => void = () => {};
  holdWrite = new Promise<void>((r) => { release = r; });
  await click(btn(root, /^Change people$/)!); await pickArun(root, 'moment-person-option'); await click(btn(root, /^Save people$/)!); await settle(2);
  await click(btn(root, /^Back$/)!); await settle(); // onto the Moments list: its stale load answers 500
  const failedShown = { error: alerts(root).length > 0, tryAgain: !!btn(root, /^Try again$/) };
  collectionMode = 'ok';
  onLockQuery = () => { tabEl(root, 'Groups').click(); }; // the user leaves Moments while the refresh waits
  const i = log.length; release(); await settle();
  const sentWhileWaiting = getsOf(log.slice(i), '/api/moments');
  const j = log.length;
  await tab(root, 'Moments'); await settle();
  const text = root.textContent ?? '';
  const out = { failedShown, sentWhileWaiting, onNextVisit: getsOf(log.slice(j), '/api/moments'), shown: /A moment/.test(text) && !/Loading…/.test(text), stuckLoading: /Loading…/.test(text) && !btn(root, /^Try again$/), unhandled: [...unhandled] };
  onLockQuery = null;
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L3 StrictMode
async function l3InPeople(impl: Impl, kind: 'groups' | 'moments') {
  await fresh();
  const { h, root } = await openPeople(impl, true);
  if (kind === 'groups') await openGroup(root); else await openMoment(root);
  const opened = screen(root), text = root.textContent ?? '';
  // a save in StrictMode: the detail opened after it loads too (on e9d65bda the detail never loads: no Edit button)
  const edit = btn(root, /^Edit$/);
  if (!edit) { await h.unmount().catch(() => undefined); return { kind, opened, loading: /Loading…/.test(text), named: false, afterSave: 'not-reached', loadingAfterSave: true }; }
  await click(edit); await settle(2);
  await typeIn(root, kind === 'groups' ? '#group-name' : '#moment-title', kind === 'groups' ? 'A group' : 'A moment');
  await click(btn(root, /^Save changes$/)!);
  await settle();
  const afterSave = screen(root), loadingAfterSave = /Loading…/.test(root.textContent ?? '');
  await h.unmount().catch(() => undefined);
  return { kind, opened, loading: /Loading…/.test(text), named: kind === 'groups' ? /A group/.test(text) : /A moment/.test(text), afterSave, loadingAfterSave };
}
function detailEl(impl: Impl, kind: 'groups' | 'moments', originBinding?: unknown) {
  const noop = () => {};
  // 39310 (unified architecture): the ORIGINATING session is the session operation the view runs in -- Home provides
  // one per session generation (lib/sessionOperation.tsx). With an origin, the detail runs inside the operation of the
  // generation that binding was captured in, so a stale origin can never read under a newer session.
  const origin = originBinding as { epoch: number } | undefined;
  const wrap = (el: unknown) => origin && impl === CUR_IMPL_REF.current
    ? React.createElement(require('../apps/web/lib/sessionOperation').SessionOperationProvider, { operation: require('../apps/web/lib/sessionOperation').createSessionOperation(require('../apps/web/lib/sessionStore').sessionStore, require('../apps/web/lib/apiTransport').sharedTransport, origin.epoch) }, el)
    : el;
  return wrap(kind === 'groups'
    ? React.createElement(impl.MG.GroupDetailView, { groupId: 'ga', originBinding, people: [], onChanged: noop, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onAddPeopleInMyPeople: noop, onPlanMoment: noop })
    : React.createElement(impl.MM.MomentDetail, { momentId: 'ma', originBinding, people: [], groups: [], onChanged: noop, onEdit: noop, onDeleted: noop, onOpenPerson: noop }));
}
const CUR_IMPL_REF: { current: unknown } = { current: null };
async function l3Direct(impl: Impl, kind: 'groups' | 'moments', origin: 'none' | 'current' | 'stale-to-b' | 'stale-relogin', remount = false) {
  await fresh();
  let originBinding: unknown;
  if (origin !== 'none') originBinding = acct.captureAccountBinding();
  if (origin === 'stale-to-b') await doSwitch('to-b');
  if (origin === 'stale-relogin') await doSwitch('relogin-a');
  const i = log.length;
  let h = await mount(strict(detailEl(impl, kind, originBinding)));
  await settle();
  if (remount) { await h.unmount(); h = await mount(strict(detailEl(impl, kind, originBinding))); await settle(); }
  const root = h.container as HTMLElement, text = root.textContent ?? '';
  const detailReads = reads(log.slice(i)).filter((r) => r.path === (kind === 'groups' ? '/api/groups/ga' : '/api/moments/ma'));
  await h.unmount().catch(() => undefined);
  return { kind, origin, remount, loaded: kind === 'groups' ? /A group/.test(text) : /A moment/.test(text), loading: /Loading…/.test(text), reads: detailReads.map((r) => `as ${r.account} epoch ${r.epoch}`) };
}

// ---------------------------------------------------------------- L5 NFC on the six record-returning paths
async function l5(impl: Impl, wp: WritePath) {
  await fresh();
  const { h, root } = await openPeople(impl);
  await wp.open(root);
  const before = screen(root);
  nfcWrites = true;
  const i = log.length;
  await wp.act(root);
  await settle();
  const out = { path: wp.name, before, after: screen(root), alerts: alerts(root), shown: (root.textContent ?? '').includes(DECOMPOSED), writes: log.slice(i).filter((r) => r.method !== 'GET').length, unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------- L4 collection refresh failure
async function l4(impl: Impl, kind: 'groups' | 'moments', op: 'unconfirmed-delete' | 'confirmed-change', mode: typeof collectionMode) {
  await fresh();
  const { h, root } = await openPeople(impl);
  if (kind === 'groups') await openGroup(root); else await openMoment(root);
  collectionMode = mode;
  const i = log.length;
  if (op === 'unconfirmed-delete') {
    writeMode = 'lost';
    await click(btn(root, kind === 'groups' ? /^Delete group/ : /^Delete Moment/)!);
    await click(btn(root, kind === 'groups' ? /^Yes, delete group$/ : /^Yes, delete Moment$/)!);
  } else if (kind === 'groups') {
    await click(btn(root, /^Add or remove people$/)!); await pickArun(root, 'member-option'); await click(btn(root, /^Save$/)!);
  } else {
    await click(btn(root, /^Change people$/)!); await pickArun(root, 'moment-person-option'); await click(btn(root, /^Save people$/)!);
  }
  await settle();
  await new Promise((r) => setTimeout(r, 30)); // let any unhandled rejection surface
  const a = alerts(root), status = Array.from(root.querySelectorAll('[role="status"]')).map((x) => (x.textContent ?? '').trim());
  const listPath = kind === 'groups' ? '/api/groups' : '/api/moments';
  const onDetailListReads = reads(log.slice(i)).filter((r) => r.path === listPath).length;
  const view = screen(root);
  let revisitListReads = -1;
  let onReturn: any = null;
  if (op === 'unconfirmed-delete' && impl === CUR_IMPL_REF.current) { // 39310: the collection's state where it is shown
    const j = log.length;
    await click(btn(root, /^Back$/)!); await settle();
    await new Promise((r) => setTimeout(r, 30));
    const text = root.textContent ?? '';
    onReturn = { reads: reads(log.slice(j)).filter((r) => r.path === listPath).length, tryAgain: !!btn(root, /^Try again$/), error: alerts(root), loading: /Loading…/.test(text), view: screen(root) };
  }
  if (op === 'confirmed-change') { // 40717: the stale list loads once when the user returns to it
    const j = log.length;
    await click(btn(root, /^Back$/)!); await settle();
    await new Promise((r) => setTimeout(r, 30));
    revisitListReads = reads(log.slice(j)).filter((r) => r.path === listPath).length;
  }
  const out = { kind, op, mode, view, alerts: a, status, onDetailListReads, revisitListReads, onReturn, writes: log.slice(i).filter((r) => r.method !== 'GET').length, unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}

async function main() {
  const res: Record<string, any> = {};
  CUR_IMPL_REF.current = IMPL.CUR;
  for (const name of ['OLD', 'CUR'] as const) {
    const I = IMPL[name];
    const r: any = { l1: [], l2: [], l3p: [], l3d: [], l4: [], l5: [], l6: [], l7: [] };
    for (const wp of WRITE_PATHS) r.l1.push(await l1(I, wp));
    for (const wp of WRITE_PATHS) r.l2.push(await l2(I, wp));
    for (const k of ['groups', 'moments'] as const) r.l6.push(await l6(I, k));
    r.l7.push(await l7(I));
    r.l8 = await l8Initial(I);
    r.l9 = [await l9(I, false), await l9(I, true)];
    r.l11 = [await l11(I, 'moments', 'disabled', 'initial'), await l11(I, 'moments', 'plain', 'initial'), await l11(I, 'groups', 'disabled', 'initial'), await l11(I, 'groups', 'plain', 'initial'), await l11(I, 'groups', 'disabled', 'reconciliation'), await l11(I, 'moments', 'disabled', 'reconciliation')];
    r.l10 = name === 'CUR' ? [] : null;
    r.l12 = name === 'CUR' ? [await l12(I, 'post-write'), await l12(I, 'stale-activation'), await l12(I, 'first-activation')] : null;
    r.l13 = name === 'CUR' ? await l13(I) : null;
    if (name === 'CUR') for (const k of ['groups-recovers', 'groups-retries-fail', 'moments-recovers', 'pending-tabs', 'empty', 'strict', 'unmount', 'switch'] as const) r.l10.push(await l10(I, k));
    for (const k of ['groups', 'moments'] as const) r.l3p.push(await l3InPeople(I, k));
    for (const k of ['groups', 'moments'] as const) for (const o of ['none', 'current', 'stale-to-b', 'stale-relogin'] as const) r.l3d.push(await l3Direct(I, k, o));
    for (const k of ['groups', 'moments'] as const) r.l3d.push(await l3Direct(I, k, 'none', true));
    for (const k of ['groups', 'moments'] as const) for (const op of ['unconfirmed-delete', 'confirmed-change'] as const) for (const m of ['fail-500', 'malformed', 'network', 'non-nfc', 'ok'] as const) r.l4.push(await l4(I, k, op, m));
    for (const wp of WRITE_PATHS.filter((w) => !/DELETE$/.test(w.name))) r.l5.push(await l5(I, wp));
    res[name] = r;
    console.log(`${name} ` + JSON.stringify(r));
  }
  const { OLD, CUR } = res;
  const createPaths = (rows: any[]) => rows.filter((o) => / POST$/.test(o.path));

  // L1
  check('L1 reproduces on e9d65bda: after the screen unmounted, a held write\'s completion still dispatches reconciliation reads on every one of the eight paths', OLD.l1.every((o: any) => o.afterRelease.length > 0), OLD.l1.map((o: any) => [o.path, o.afterRelease]));
  check('L1 closed on ALL EIGHT paths (= AUTH L10): a write that completes after PeopleView unmounted is followed by NO request of any kind (and no callback / navigation / state update)', CUR.l1.every((o: any) => o.afterRelease.length === 0 && o.anyRequest.length === 0), CUR.l1.filter((o: any) => o.anyRequest.length));
  check('L1: the unmount neither aborted nor reversed the dispatched write -- each was sent once and completed at the server (the client only stops following it)', CUR.l1.every((o: any) => o.sent === 1 && o.completed.length === 1 && !/ABORTED/.test(o.completed[0])), CUR.l1.map((o: any) => [o.path, o.sent, o.completed]));
  check('L1: no unhandled promise rejection', CUR.l1.every((o: any) => o.unhandled.length === 0), CUR.l1.filter((o: any) => o.unhandled.length));

  // L2
  check('L2 reproduces on e9d65bda: Back during either create, then the late answer REOPENS the new detail page', createPaths(OLD.l2).every((o: any) => o.after !== o.wentTo && /detail/.test(o.after)), createPaths(OLD.l2));
  const affected = (o: any) => (/^Groups/.test(o.path) ? '/api/groups' : '/api/moments');
  const landedOnAffected = (o: any) => o.wentTo === (/^Groups/.test(o.path) ? 'groups-list' : 'moments-list');
  check('L2 closed for both creates (= AUTH L1 / L2): after Back the list stays and the new record is NOT opened; the active list is refreshed once, read-only, bound to the originating account', createPaths(CUR.l2).every((o: any) => landedOnAffected(o) && o.after === o.wentTo && o.afterRelease.filter((x: string) => x.startsWith(affected(o) + ' ')).length === 1 && o.afterRelease.every((x: string) => / as acct-a$/.test(x) && !/^\/api\/(groups|moments)\/[^ ]/.test(x)) && o.alerts.length === 0), createPaths(CUR.l2));
  check('L2 reproduces on e9d65bda across the write paths: after Back the late answer still navigates or dispatches reads', OLD.l2.filter((o: any) => o.afterRelease.length > 0 || o.after !== o.wentTo).length >= 6, OLD.l2.map((o: any) => [o.path, o.wentTo, o.after, o.afterRelease.length]));
  check('L2 closed on ALL EIGHT paths (40717; participants path = AUTH L5): after Back a late answer never navigates, reopens or shows a message (no late "Saved."); it refreshes the affected list once -- bound to the originating account, no detail read -- exactly when Back landed on that list, and reads nothing otherwise; the write completed once', CUR.l2.every((o: any) => o.after === o.wentTo && o.alerts.length === 0 && o.completed === 1 && o.unhandled.length === 0 && (landedOnAffected(o) ? o.afterRelease.filter((x: string) => x.startsWith(affected(o) + ' ')).length === 1 && o.afterRelease.every((x: string) => / as acct-a$/.test(x) && !/^\/api\/(groups|moments)\/[^ ]/.test(x)) : o.afterRelease.length === 0)), CUR.l2.map((o: any) => [o.path, o.wentTo, o.after, o.afterRelease, o.alerts]));
  check('L2 covers both kinds of landing: Back reached the affected list on six paths (creates, PUTs, DELETEs) and the detail on the two edit forms (PATCH)', CUR.l2.filter(landedOnAffected).length === 6 && CUR.l2.filter((o: any) => / PATCH$/.test(o.path)).every((o: any) => /detail$/.test(o.wentTo)), CUR.l2.map((o: any) => [o.path, o.wentTo]));

  // L8 (39299 / 40718 F1)
  const gPaths = (rows: any[]) => rows.filter((o) => /^Groups/.test(o.path));
  check('L8 reproduces on e9d65bda: a Groups refresh cascades into the Moments list (GET /api/moments after every Groups write)', gPaths(OLD.l1).every((o: any) => o.afterRelease.includes('/api/moments as acct-a')), gPaths(OLD.l1).map((o: any) => [o.path, o.afterRelease]));
  check('L8 closed: a confirmed Groups write onto the active Groups list reads exactly GET /api/groups (bound to the originating account) -- no GET /api/moments; a Moments refresh reads exactly GET /api/moments', CUR.l2.filter(landedOnAffected).every((o: any) => JSON.stringify(o.afterRelease) === JSON.stringify([`${affected(o)} as acct-a`])), CUR.l2.filter(landedOnAffected).map((o: any) => [o.path, o.afterRelease]));
  check('L8 closed: returning to a stale list reads exactly that list (Groups: only GET /api/groups; Moments: only GET /api/moments), and the inactive list is not read on release', CUR.l6.every((o: any) => JSON.stringify(o.returnReads) === JSON.stringify([`${o.kind === 'groups' ? '/api/groups' : '/api/moments'} as acct-a`]) && o.releaseReads.length === 0), CUR.l6);
  check('L8: the initial PeopleView load reads Groups and Moments exactly once each', CUR.l8.groups === 1 && CUR.l8.moments === 1, CUR.l8);

  // L9 (StrictMode initial load)
  check('L9 reproduces on e9d65bda: under StrictMode the replayed initial load cascades twice, and an abandoned first answer arriving LAST is applied', OLD.l9[0].counts.groups === 2 && OLD.l9[1].abandonedShown, OLD.l9);
  check('L9 closed (= AUTH L6 / L7; R26 39304 F1): under StrictMode the abandoned first initial load is CANCELED BEFORE DISPATCH (its effect run ended while it awaited the dispatch checks) -- exactly one GET /api/people is sent, its dependents (upcoming, Groups, Moments) load once each; holding that single (live) request, its answer is the one applied', CUR.l9[0].peopleSent === 1 && CUR.l9[0].counts.upcoming === 1 && CUR.l9[0].counts.groups === 1 && CUR.l9[0].counts.moments === 1 && CUR.l9[1].peopleSent === 1 && CUR.l9[1].abandonedShown, CUR.l9);

  // L12 (R26 dispatch invariant)
  console.log('L12 ' + JSON.stringify(CUR.l12));
  check('L12 closed (post-write refresh, stale activation, first activation): the destination list left while the load waited at the dispatch point -> GET /api/moments NEVER SENT, the chosen Groups tab stays; on the next visit exactly one GET /api/moments and the list is shown', CUR.l12.every((o: any) => o.sentWhileWaiting === 0 && o.leftTo === 'groups-tab' && o.onNextVisit === 1 && o.shown && o.unhandled.length === 0), CUR.l12);

  // L13 (AUTH 40725 follow-up)
  console.log('L13 ' + JSON.stringify(CUR.l13));
  check('L13: a FAILED Moments list (error + Try again shown) whose refresh is refused at the dispatch point is never left on "Loading..." -- nothing sent while waiting; on the next visit exactly one GET /api/moments and the list is shown', CUR.l13.failedShown.error && CUR.l13.failedShown.tryAgain && CUR.l13.sentWhileWaiting === 0 && CUR.l13.onNextVisit === 1 && CUR.l13.shown && !CUR.l13.stuckLoading && CUR.l13.unhandled.length === 0, CUR.l13);

  // L11 (R26 F3)
  const [md, mp, gd, gp, rg, rm] = CUR.l11, [omd, omp, , ogp, org, orm] = OLD.l11;
  console.log('L11 ' + JSON.stringify({ CUR: CUR.l11, OLD: OLD.l11 }));
  check('L11 reproduces on e9d65bda: a Moments 404 (disabled or not) leaves the tab on "Loading..." with no request; an arbitrary Groups 404 hides Groups as if switched off; a disabled refresh after an unconfirmed delete shows no couldn\'t-refresh warning', omd.loading && omp.loading && !ogp.tabShown && !org.alerts.includes(REFRESH_FAILED) && !orm.alerts.includes(REFRESH_FAILED), OLD.l11);
  check('L11 closed: Moments disabled (404 + x-aura-my-groups: disabled) is shown as UNAVAILABLE -- not loading, not empty, not an error', md.tabShown && md.unavailable && !md.loading && !md.emptyState && md.error.length === 0, md);
  check('L11 closed: an ARBITRARY 404 is a load failure, never empty / successful data -- Moments shows its error and Try again; Groups stays visible with its error and Try again', mp.tabShown && !mp.loading && !mp.unavailable && !mp.emptyState && mp.tryAgain && mp.error.length > 0 && gp.tabShown && gp.tryAgain && gp.error.length > 0 && !gp.emptyState, { mp, gp });
  check('L11: Groups disabled keeps the switched-off design (Groups and Moments tabs hidden)', !gd.tabShown, gd);
  // 39310 (unified components): the collection is reconciled where it is SHOWN. On the detail the disabled answer never
  // confirms or hides anything; back on the list it is visible -- Groups switched off (tab hidden), Moments "unavailable".
  check('L11 closed: as a reconciliation after an unconfirmed delete, the disabled answer never confirms or hides anything on the detail (UNCONFIRMED stays, detail kept, no unhandled rejection) and is shown where the collection is shown (Groups hidden as switched off; Moments unavailable; never Loading)', [rg, rm].every((o: any) => o.alerts.includes(UNCONFIRMED) && /detail$/.test(o.view) && o.unhandled.length === 0 && !o.onReturn.loading) && !rg.onReturn.groupsTab && rm.onReturn.unavailable, { rg, rm });

  // L10 (40721)
  const L10 = (k: string) => CUR.l10.find((o: any) => o.kind === k);
  console.log('L10 ' + JSON.stringify(CUR.l10));
  for (const k of ['groups-recovers', 'groups-retries-fail', 'strict'] as const) {
    const o = L10(k);
    check(`L10 ${k}: initial Groups failure (no Moments load: ${o.initial.moments === 0}); after Groups recovers through Try again, the FIRST Moments visit sends exactly GET /api/moments and shows the list; revisits send nothing`, o.groupsError && o.groupsShown && o.initial.moments === 0 && JSON.stringify(o.onMoments) === '["/api/moments"]' && o.momentsShown && o.revisit.length === 0 && o.unhandled.length === 0, o);
  }
  { const o = L10('moments-recovers'); check('L10 moments-recovers: an initial Moments failure keeps its error on the visit (no automatic reload); Try again sends exactly GET /api/moments and shows the list', o.initial.moments === 1 && o.onMoments.length === 0 && o.momentsError && JSON.stringify(o.retry) === '["/api/moments"]' && o.momentsShown, o); }
  { const o = L10('pending-tabs'); check('L10 pending-tabs: tab switches while the initial Moments load is pending add no request; after it answers the list shows; one GET /api/moments in all', o.whilePending === 1 && o.total === 1 && o.momentsShown, o); }
  { const o = L10('empty'); check('L10 empty: lists loaded EMPTY are loaded -- revisiting the tabs reloads nothing (one GET each) and nothing shows "Loading…"', o.total.groups === 1 && o.total.moments === 1 && !o.loadingShown, o); }
  { const o = L10('switch'); check('L10 account switch during recovery (dashboard keyed on the account epoch, as page.tsx): the Groups retry dispatched for A and answering after the switch to B is never applied; the remounted view shows only B, nothing stuck on "Loading…"', !o.showsAAfterRelease && !o.groupsTabShowsA && o.groupsTabShowsB && !o.stuckLoading && o.unhandled.length === 0, o); }
  { const o = L10('unmount'); check('L10 unmount during recovery: after PeopleView unmounted, the Groups retry answering sends no further request; no unhandled rejection', o.afterUnmount.length === 0 && o.unhandled.length === 0, o); }

  // L6 / L7 (40717)
  check('L6 closed (= AUTH L3 / L4; Groups and Moments delete): Back, then the other tab -- the late confirmed write does not refresh the inactive list and the chosen tab stays; exactly one fresh load when the user returns to it', CUR.l6.every((o: any) => o.shownAfter === o.expected && o.whileInactive === 0 && o.onReturn === 1 && o.unhandled.length === 0), CUR.l6);
  check('L7 closed (= AUTH L11): another screen opened while the delete was pending -- it stays open, no Moments refresh while the list is not shown; exactly one fresh load on returning to the Moments list', CUR.l7.every((o: any) => o.shownAfter === 'group-detail' && o.whileAway === 0 && o.onReturn === 1 && o.unhandled.length === 0), CUR.l7);

  // L3
  check('L3 reproduces on e9d65bda: under StrictMode a successful detail GET never resolves loading (Groups and Moments)', OLD.l3d.filter((o: any) => o.origin === 'none' && !o.remount).every((o: any) => o.loading && !o.loaded), OLD.l3d);
  check('L3 closed: under StrictMode Groups and Moments detail load normally -- in PeopleView, after a save, directly (with and without a current origin), and after unmount / remount', CUR.l3p.every((o: any) => /detail$/.test(o.opened) && o.named && !o.loading && /detail$/.test(o.afterSave) && !o.loadingAfterSave) && CUR.l3d.filter((o: any) => o.origin === 'none' || o.origin === 'current').every((o: any) => o.loaded && !o.loading && o.reads.length >= 1 && o.reads.every((x: string) => !/acct-b/.test(x))), { p: CUR.l3p, d: CUR.l3d.filter((o: any) => o.origin === 'none' || o.origin === 'current') });
  check('L3 reproduces on e9d65bda: with a STALE originating binding the StrictMode effect replay falls back to a read under the CURRENT account (another account, or the same account after re-login)', OLD.l3d.filter((o: any) => /^stale/.test(o.origin)).every((o: any) => o.reads.length > 0), OLD.l3d.filter((o: any) => /^stale/.test(o.origin)));
  check('L3 closed: a STALE originating binding (switch to B; same-account re-login) reads NOTHING, also across the StrictMode effect replay -- never the current account', CUR.l3d.filter((o: any) => /^stale/.test(o.origin)).every((o: any) => o.reads.length === 0 && !o.loaded), CUR.l3d.filter((o: any) => /^stale/.test(o.origin)));

  // L4
  const failing = (rows: any[]) => rows.filter((o) => o.mode !== 'ok' && o.mode !== 'non-nfc');
  check('L4 reproduces on e9d65bda: a failed / malformed / unreachable collection refresh after a write shows NO couldn\'t-refresh warning, and a malformed Groups collection is an UNHANDLED promise rejection (loadGroups parsed it outside its try; loadMoments did not)', failing(OLD.l4).every((o: any) => !o.alerts.includes(REFRESH_FAILED)) && failing(OLD.l4).filter((o: any) => o.mode === 'malformed').every((o: any) => (o.unhandled.length > 0) === (o.kind === 'groups')), failing(OLD.l4).map((o: any) => [o.kind, o.op, o.mode, o.alerts, o.unhandled]));
  // 39310 (unified AUTH components): after an unconfirmed delete the detail reconciles ITSELF (its reload; a failure shows
  // the couldn't-refresh note -- rel04R24Reconciliation F2 / rel04WriteOutcomes) and the collection is marked out of date
  // and reconciled where it is shown. Equivalent of Android's warning: on return the failed collection says so with
  // Try again (never empty, never Loading, never "Nothing was changed"), loaded exactly once.
  check('L4 closed (unconfirmed delete; Groups and Moments; 500 / malformed / unreachable): the UNCONFIRMED message stays, the detail stays, one write, no unhandled rejection; on return the failed collection shows its error with Try again (one load; never "Nothing was changed")', failing(CUR.l4).filter((o: any) => o.op === 'unconfirmed-delete').every((o: any) => o.alerts.includes(UNCONFIRMED) && /detail$/.test(o.view) && o.writes === 1 && o.unhandled.length === 0 && o.onReturn && o.onReturn.reads === 1 && o.onReturn.tryAgain && o.onReturn.error.length > 0 && !o.onReturn.loading && !o.onReturn.error.some((e: string) => /Nothing was changed/.test(e))), failing(CUR.l4).filter((o: any) => o.op === 'unconfirmed-delete'));
  check('L4 (40717, confirmed change on the detail; Groups and Moments; every collection mode): no collection read while the detail is the active view, "Saved." shown, no warning, one write; the stale list loads exactly once on return, and its failure (500 / malformed / non-NFC / unreachable) is contained -- no unhandled rejection', CUR.l4.filter((o: any) => o.op === 'confirmed-change').every((o: any) => o.onDetailListReads === 0 && o.status.some((x: string) => /Saved\./.test(x)) && !o.alerts.includes(REFRESH_FAILED) && /detail$/.test(o.view) && o.writes === 1 && o.revisitListReads === 1 && o.unhandled.length === 0), CUR.l4.filter((o: any) => o.op === 'confirmed-change'));
  check('L4: a successful collection refresh shows no warning (unconfirmed delete keeps only UNCONFIRMED; a confirmed change shows only "Saved.")', CUR.l4.filter((o: any) => o.mode === 'ok').every((o: any) => !o.alerts.includes(REFRESH_FAILED) && o.unhandled.length === 0 && (o.op === 'unconfirmed-delete' ? o.alerts.includes(UNCONFIRMED) : o.alerts.length === 0)), CUR.l4.filter((o: any) => o.mode === 'ok'));

  const nonNfc = (rows: any[]) => rows.filter((o) => o.mode === 'non-nfc');
  check('L4 NFC reproduces on e9d65bda: a non-NFC collection refresh is accepted (no warning)', nonNfc(OLD.l4).every((o: any) => !o.alerts.includes(REFRESH_FAILED)), nonNfc(OLD.l4));
  check('L4 NFC closed (unconfirmed delete): a non-NFC collection refresh is a failed refresh (AUTH isGroupList / isMomentList) that never confirms anything: UNCONFIRMED and the detail stay, no unhandled rejection; on return the collection shows its error with Try again (one load; never Loading; never "Nothing was changed")', nonNfc(CUR.l4).filter((o: any) => o.op === 'unconfirmed-delete').every((o: any) => o.alerts.includes(UNCONFIRMED) && /detail$/.test(o.view) && o.unhandled.length === 0 && o.onReturn?.tryAgain && o.onReturn.error.length > 0 && o.onReturn.reads === 1 && !o.onReturn.loading && !o.onReturn.error.some((e: string) => /Nothing was changed/.test(e))), nonNfc(CUR.l4)); // 39311: same on-return bar as L4

  // L5
  check('L5 reproduces on e9d65bda: on all six record-returning paths a non-NFC answer is CONFIRMED (no UNCONFIRMED message; the text is saved / rendered)', OLD.l5.length === 6 && OLD.l5.every((o: any) => !o.alerts.includes(UNCONFIRMED)), OLD.l5);
  check('L5 closed on all six paths (Groups / Moments POST, PATCH, PUT): a non-NFC group name / Moment title / description makes the write UNCONFIRMED -- the message is shown, nothing navigates, the non-NFC text is never rendered, one write, no retry', CUR.l5.length === 6 && CUR.l5.every((o: any) => o.alerts.includes(UNCONFIRMED) && !o.shown && o.writes === 1 && o.unhandled.length === 0 && (/ PUT$/.test(o.path) ? /detail$/.test(o.after) : /-form$/.test(o.after))), CUR.l5);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
