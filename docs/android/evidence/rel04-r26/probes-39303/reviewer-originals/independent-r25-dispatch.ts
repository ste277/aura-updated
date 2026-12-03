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
 *   L9  StrictMode PeopleView mount (= AUTH L6 / L7): the replay abandons the first initial load -- it never cascades
 *       (one dependent load each) and, answering LAST, is never applied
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
let failGets: Record<string, number> = {}; let holdGets: Record<string, Promise<void> | undefined> = {}; let emptyLists = false;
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

const fakeLocks = { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })), query: async () => ({ held: [] }) };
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
  serverAccount = 'acct-a'; log.length = 0; completedWrites.length = 0; holdWrite = null; wroteOnce = false; holdFirstPeople = null; peopleCalls = 0; failGets = {}; holdGets = {}; emptyLists = false; writeMode = 'confirmed'; collectionMode = 'ok'; nfcWrites = false; unhandled.length = 0;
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
  const out = { abandonedLast, counts, liveShown, abandonedShown: /Abandoned Answer/.test(root.textContent ?? ''), stillLive: /Alice A/.test(root.textContent ?? '') };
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
  return kind === 'groups'
    ? React.createElement(impl.MG.GroupDetailView, { groupId: 'ga', originBinding, people: [], onChanged: noop, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onAddPeopleInMyPeople: noop, onPlanMoment: noop })
    : React.createElement(impl.MM.MomentDetail, { momentId: 'ma', originBinding, people: [], groups: [], onChanged: noop, onEdit: noop, onDeleted: noop, onOpenPerson: noop });
}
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
  if (op === 'confirmed-change') { // 40717: the stale list loads once when the user returns to it
    const j = log.length;
    await click(btn(root, /^Back$/)!); await settle();
    await new Promise((r) => setTimeout(r, 30));
    revisitListReads = reads(log.slice(j)).filter((r) => r.path === listPath).length;
  }
  const out = { kind, op, mode, view, alerts: a, status, onDetailListReads, revisitListReads, writes: log.slice(i).filter((r) => r.method !== 'GET').length, unhandled: [...unhandled] };
  await h.unmount().catch(() => undefined);
  return out;
}


async function waitUntil(test: () => boolean) {
  for (let i = 0; i < 30 && !test(); i++) await settle(1);
  if (!test()) throw new Error('Probe checkpoint did not occur');
}
const noHeld = async () => ({held: []});
async function beforeDispatch(wp: WritePath, invalidated: 'unmount' | 'back' | 'to-b' | 'relogin-a' | 'live') {
  fakeLocks.query = noHeld;
  await fresh();
  const {h, root} = await openPeople(IMPL.CUR);
  await wp.open(root);
  let entered = false;
  let release: () => void = () => {};
  const gate = new Promise<void>(r => { release = r; });
  fakeLocks.query = async () => {
    if (!entered) {
      entered = true;
      await gate;
    }
    return {held: []};
  };
  const from = log.length;
  await wp.act(root);
  await waitUntil(() => entered);
  if (log.slice(from).some(r => r.method !== 'GET')) throw new Error('Transport already dispatched at the checkpoint');
  if (invalidated === 'unmount') await h.unmount();
  if (invalidated === 'back') await click(btn(root, /^Back$/)!);
  if (invalidated === 'to-b' || invalidated === 'relogin-a') await act(async () => { await doSwitch(invalidated); });
  await settle(2);
  const position = screen(root);
  release();
  await settle();
  const rs = log.slice(from).filter(r => r.path !== '/api/auth/session');
  const writes = rs.filter(r => r.method !== 'GET');
  const pass = invalidated === 'live' ? writes.length === 1 : writes.length === 0 && position === screen(root);
  console.log(pass ? 'PASS' : 'FAIL', 'write awaiting the account lock check', JSON.stringify({path: wp.name, invalidated, writes, reads: reads(rs), position, after: screen(root), unhandled: [...unhandled]}));
  if (invalidated !== 'unmount') await h.unmount();
  return pass;
}
async function lateUnconfirmed(wp: WritePath, invalidated: 'unmount' | 'back' | 'to-b' | 'relogin-a') {
  fakeLocks.query = noHeld;
  await fresh();
  const {h, root} = await openPeople(IMPL.CUR);
  await wp.open(root);
  let release: () => void = () => {};
  holdWrite = new Promise<void>(r => { release = r; });
  writeMode = 'lost';
  const from = log.length;
  await wp.act(root);
  await waitUntil(() => log.slice(from).some(r => r.method !== 'GET'));
  if (invalidated === 'unmount') await h.unmount();
  if (invalidated === 'back') await click(btn(root, /^Back$/)!);
  if (invalidated === 'to-b' || invalidated === 'relogin-a') await act(async () => { await doSwitch(invalidated); });
  await settle(2);
  const at = log.length;
  const position = screen(root);
  release();
  await settle();
  const pass = log.length === at && position === screen(root) && alerts(root).length === 0 && completedWrites.length === 1 && unhandled.length === 0;
  console.log(pass ? 'PASS' : 'FAIL', 'already-dispatched write with late lost response', JSON.stringify({path: wp.name, invalidated, after: log.slice(at), alerts: alerts(root), completedWrites, unhandled: [...unhandled]}));
  if (invalidated !== 'unmount') await h.unmount();
  return pass;
}
async function collection404(kind: 'Groups' | 'Moments', during: 'initial' | 'reconciliation') {
  fakeLocks.query = noHeld;
  await fresh();
  const wrapped = WRAP;
  const fetch404 = async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const p = new URL(url, 'http://localhost/').pathname;
    if (p === '/api/' + kind.toLowerCase() && (init.method ?? 'GET') === 'GET' && (during === 'initial' || wroteOnce)) {
      log.push({method: 'GET', path: p, account: new Headers(init.headers).get('X-Aura-Expected-Account'), epoch: acct.getAccountEpoch()});
      return json({error: 'Unavailable'}, 404);
    }
    return stub(input, init);
  };
  (window as any).fetch = fetch404; (globalThis as any).fetch = fetch404;
  wrapped.__resetAccountBoundFetchForTests(); wrapped.installAccountBoundFetch();
  const {h, root} = await openPeople(IMPL.CUR);
  if (during === 'initial') {
    await tab(root, kind);
  } else {
    const wp = WRITE_PATHS[kind === 'Groups' ? 3 : 7];
    await wp.open(root);
    writeMode = 'lost';
    await wp.act(root);
    await settle();
  }
  const a = alerts(root);
  const pass = during === 'initial' ? !/Loading…/.test(root.textContent ?? '') : a.includes(UNCONFIRMED) && a.includes(REFRESH_FAILED);
  console.log(pass ? 'PASS' : 'FAIL', 'collection 404', JSON.stringify({kind, during, text: root.textContent, alerts: a, unhandled: [...unhandled]}));
  await h.unmount();
  return pass;
}
async function independent() {
  let ok = true;
  for (const wp of WRITE_PATHS) for (const invalidated of ['live', 'unmount', 'back', 'to-b', 'relogin-a'] as const) ok = await beforeDispatch(wp, invalidated) && ok;
  for (const wp of WRITE_PATHS) for (const invalidated of ['unmount', 'back', 'to-b', 'relogin-a'] as const) ok = await lateUnconfirmed(wp, invalidated) && ok;
  ok = await collection404('Moments', 'initial') && ok;
  for (const kind of ['Groups', 'Moments'] as const) ok = await collection404(kind, 'reconciliation') && ok;
  process.exitCode = ok ? 0 : 1;
}
independent().catch(e => { console.error(e); process.exitCode = 2; });
