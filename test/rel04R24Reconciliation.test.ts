/**
 * AURA-ANDROID-REL-04 R24 (R23 independent verification at f5a6e211: FAIL, three P2 findings) -- the real PeopleView,
 * My Groups and Moments components (jsdom) with the PRODUCTION global account-bound fetch wrapper installed, a stub
 * server for two accounts, and a fake Web Locks manager whose query hook switches account (or re-logs in to the same
 * account) at a controlled moment of the request lifecycle.
 *
 *   F1  a reconciliation refresh that ORIGINATES FROM A WRITE (the collection reload after a confirmed or unconfirmed
 *       write; the detail opened after a save) is bound to the originating operation: it is never dispatched or
 *       applied for another account, after re-login to the same account, or after the view unmounted
 *   F2  a failed / malformed / unavailable reconciliation read keeps the open picker, its unsaved selections and the
 *       UNCONFIRMED message; it shows the reconciliation failure alongside; nothing is retried
 *   F3  the global wrapper honours the write-outcome contract: an UNATTESTED 409 account_mismatch (or 503
 *       client_upgrade_required) body never invalidates the verified account or raises the upgrade prompt; an
 *       ATTESTED one still does (genuine protection kept)
 *
 * Every probe runs on the CURRENT code and on the f5a6e211 code (vendored, checked against git): each finding
 * reproduces on f5a6e211 and is closed now.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R24Reconciliation.test.ts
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
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 600) : ''}`); }

const BASE = 'f5a6e211';
const FIX: Array<[string, string]> = [['MyGroups.tsx', 'apps/web/components/MyGroups.tsx'], ['MyMoments.tsx', 'apps/web/components/MyMoments.tsx'], ['PeopleView.tsx', 'apps/web/components/PeopleView.tsx'], ['accountBoundFetch.ts', 'apps/web/lib/accountBoundFetch.ts']];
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
const comp = (f: string) => path.join(WEB, 'components', f);
const OLD_MG = compile(fx['MyGroups.tsx'], comp('MyGroups.f5a6e211.js'));
const OLD_MM = compile(fx['MyMoments.tsx'], comp('MyMoments.f5a6e211.js'));
const IMPL = {
  CUR: { PV: require(comp('PeopleView')), MG: require(comp('MyGroups')), MM: require(comp('MyMoments')), WRAP: require(path.join(WEB, 'lib', 'accountBoundFetch')), API: require(path.join(WEB, 'lib', 'apiTransport')).sharedTransport.fetch as typeof fetch },
  OLD: { PV: compile(fx['PeopleView.tsx'], comp('PeopleView.f5a6e211.js'), { './MyGroups': OLD_MG, './MyMoments': OLD_MM }), MG: OLD_MG, MM: OLD_MM, WRAP: compile(fx['accountBoundFetch.ts'], path.join(WEB, 'lib', 'accountBoundFetch.f5a6e211.js')), API: null as unknown as typeof fetch },
};
type Impl = typeof IMPL.CUR;

// ---------------------------------------------------------------- stub server for two accounts
let serverAccount: 'acct-a' | 'acct-b' = 'acct-a';
const json = (v: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'x-aura-my-people': 'enabled', 'x-aura-my-groups': 'enabled', ...extra } });
const ATTESTED = { 'X-Aura-Write-Outcome': 'not-applied' };
const people = (a: string) => a === 'acct-a' ? [{ id: 'pa1', name: 'Alice A', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }, { id: 'pa2', name: 'Arun A', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }] : [{ id: 'pb1', name: 'Bala B', relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }];
let listVersion = 0;
const groupList = (a: string) => a === 'acct-a' ? [{ id: 'ga', name: listVersion ? 'A group (refreshed)' : 'A group', kind: 'FAMILY', memberCount: 1 }] : [{ id: 'gb', name: 'B group', kind: 'FAMILY', memberCount: 1 }];
const groupDetail = (a: string, members = ['pa1']) => ({ id: 'ga', name: 'A group', kind: 'FAMILY', memberCount: members.length, members: members.map((id) => ({ id, name: id === 'pa1' ? 'Alice A' : 'Arun A', relationshipType: 'FRIEND' })) });
const momentList = (a: string) => a === 'acct-a' ? [{ id: 'ma', title: listVersion ? 'A moment (refreshed)' : 'A moment', activityId: null, participantCount: 1, participantNames: ['Alice A'], groupNames: [] }] : [{ id: 'mb', title: 'B moment', activityId: null, participantCount: 1, participantNames: ['Bala B'], groupNames: [] }];
const momentDetail = (ids = ['pa1']) => ({ id: 'ma', title: 'A moment', description: null, activityId: null, participants: ids.map((p, i) => ({ id: `mp${i}`, personId: p, name: p === 'pa1' ? 'Alice A' : 'Arun A', removed: false })), groups: [] });
type Req = { method: string; path: string; account: string | null; at: number; epoch: number };
const log: Req[] = [];
let writeMode: 'confirmed' | 'lost' | 'unattested-409-mismatch' | 'attested-409-mismatch' = 'confirmed';
let reconcileMode: 'ok' | 'fail-500' | 'malformed' | 'network' = 'ok';
let holdWrite: Promise<void> | null = null;
let holdGet: { path: string; gate: Promise<void> } | null = null;
let wroteOnce = false;
let readOverride: ((p: string) => Response | null) | null = null;
const stub = async (input: any, init: any = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const p = new URL(url, 'http://localhost/').pathname;
  const method = String(init.method ?? 'GET').toUpperCase();
  const account = new Headers(init.headers ?? {}).get('X-Aura-Expected-Account');
  log.push({ method, path: p, account, at: Date.now(), epoch: acct.getAccountEpoch() });
  if (p === '/api/auth/session') return new Response(JSON.stringify({ user: { id: serverAccount } }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (method === 'GET') {
    if (readOverride) { const r = readOverride(p); if (r) return r; }
    if (holdGet && holdGet.path === p) { const g = holdGet.gate; holdGet = null; await g; }
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const a = serverAccount;
    if (p === '/api/people') return json(people(a));
    if (p.startsWith('/api/people/occasions')) return json([]);
    if (p === '/api/cities/custom') return json([]);
    if (p === '/api/groups') return json(groupList(a));
    if (p === '/api/moments') return json(momentList(a));
    if (wroteOnce && reconcileMode !== 'ok' && (p === '/api/groups/ga' || p === '/api/moments/ma')) {
      if (reconcileMode === 'network') throw new TypeError('Failed to fetch');
      if (reconcileMode === 'fail-500') return json({ error: 'boom' }, 500);
      return json(p === '/api/groups/ga' ? { ...groupDetail(a), members: [null] } : { ...momentDetail(), participants: [null] });
    }
    if (p === '/api/groups/ga') return json(groupDetail(a));
    if (p === '/api/moments/ma') return json(momentDetail());
    return json({ error: 'not found' }, 404);
  }
  // a write
  wroteOnce = true;
  if (holdWrite) { const g = holdWrite; holdWrite = null; await g; }
  if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  if (writeMode === 'lost') throw new TypeError('Failed to fetch');
  if (writeMode === 'unattested-409-mismatch') return json({ error: 'Mismatch', code: 'account_mismatch' }, 409);
  if (writeMode === 'attested-409-mismatch') return json({ error: 'Mismatch', code: 'account_mismatch' }, 409, ATTESTED);
  listVersion = 1;
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : {};
  if (p === '/api/groups/ga/members') return json(groupDetail('acct-a', body.memberIds ?? []));
  if (p === '/api/moments/ma/participants') return json(momentDetail(body.personIds ?? ['pa1']));
  if (method === 'DELETE') return json({ ok: true });
  return json(p.startsWith('/api/moments') ? momentDetail() : groupDetail('acct-a'));
};

// ---------------------------------------------------------------- fake Web Locks: the switch hook
type Switch = 'none' | 'to-b' | 'relogin-a';
let armed: { kind: Switch; afterWrite: boolean } | null = null;
async function doSwitch(kind: Switch) {
  if (kind === 'to-b') serverAccount = 'acct-b';
  acct.invalidateAccount();             // another tab announced a session change
  await acct.fetchVerifiedSession(stub); // this tab re-verifies (same account for 'relogin-a': a NEW epoch)
}
const fakeLocks = {
  request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })),
  query: async () => { if (armed && (!armed.afterWrite || wroteOnce)) { const k = armed.kind; armed = null; await doSwitch(k); } return { held: [] }; },
};
// the account session reads globalThis.navigator.locks (Node's own navigator is read-only as a binding, not per property)
for (const nav of [(globalThis as any).navigator, (window as any).navigator]) if (nav) Object.defineProperty(nav, 'locks', { configurable: true, value: fakeLocks });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const btn = (root: HTMLElement, re: RegExp) => Array.from(root.querySelectorAll('button')).find((b) => re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim())) as HTMLButtonElement | undefined;
const alerts = (root: HTMLElement) => Array.from(root.querySelectorAll('[role="alert"]')).map((x) => (x.textContent ?? '').trim()).filter(Boolean);
const UNCONFIRMED = "Aura couldn't confirm whether this was saved. Check before trying again.";

async function fresh(impl: Impl) {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  serverAccount = 'acct-a'; listVersion = 0; log.length = 0; armed = null; holdWrite = null; holdGet = null; wroteOnce = false; writeMode = 'confirmed'; reconcileMode = 'ok'; readOverride = null;
  (window as any).fetch = stub; (globalThis as any).fetch = stub;
  IMPL.CUR.WRAP.__resetAccountBoundFetchForTests(); IMPL.OLD.WRAP.__resetAccountBoundFetchForTests?.();
  impl.WRAP.installAccountBoundFetch(); // the PRODUCTION wrapper of that revision
  await acct.fetchVerifiedSession();
}
async function openPeople(impl: Impl) {
  const h = await mount(React.createElement(impl.PV.PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));
  await settle();
  return { h, root: h.container as HTMLElement };
}
async function tab(root: HTMLElement, name: 'Groups' | 'Moments') { const t = Array.from(root.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === name) as HTMLElement; await click(t); await settle(); }
async function openGroup(root: HTMLElement) { await tab(root, 'Groups'); await click(root.querySelector('[data-testid="group-row"]') as HTMLElement); await settle(); }
async function openMoment(root: HTMLElement) { await tab(root, 'Moments'); await click(root.querySelector('[data-testid="moment-row"]') as HTMLElement); await settle(); }
const after = (i: number) => log.slice(i);
const collectionReads = (rs: Req[]) => rs.filter((r) => r.method === 'GET' && (r.path === '/api/groups' || r.path === '/api/moments'));

// ---------------------------------------------------------------- F1
async function f1(impl: Impl, kind: 'groups' | 'moments', sw: Switch, unmountFirst = false) {
  await fresh(impl);
  const { h, root } = await openPeople(impl);
  if (kind === 'groups') await openGroup(root); else await openMoment(root);
  const epoch0 = acct.getAccountEpoch();
  const i = log.length;
  let release: () => void = () => {};
  if (unmountFirst) holdWrite = new Promise<void>((r) => { release = r; });
  armed = { kind: sw, afterWrite: true };
  if (kind === 'groups') await click(btn(root, /^Remove Alice A from/)!);
  else { await click(btn(root, /^Change people$/)!); const o = Array.from(root.querySelectorAll('[data-testid="moment-person-option"]')).find((x) => /Arun A/.test(x.textContent ?? '')) as HTMLElement; await click(o.querySelector('input') ?? o); await click(btn(root, /^Save people$/)!); }
  if (unmountFirst) { await settle(2); await h.unmount(); release(); }
  await settle();
  const text = unmountFirst ? '' : (root.textContent ?? '');
  const rs = after(i);
  const writes = rs.filter((r) => r.method !== 'GET');
  // reconciliation reads dispatched after the switch (the write's own completion was confirmed before it)
  const lateReads = rs.filter((r) => r.method === 'GET' && r.path !== '/api/auth/session' && r.epoch !== epoch0);
  const out = { kind, sw, unmountFirst, writes: writes.map((w) => `${w.method} ${w.path} ${w.account}`), lateReads: lateReads.map((r) => `${r.path} as ${r.account} (epoch ${r.epoch})`), showsB: /B group|B moment/.test(text) };
  if (!unmountFirst) await h.unmount().catch(() => undefined);
  return out;
}
// a refresh dispatched while the originating binding is current, whose answer arrives after a switch
async function f1InFlight(impl: Impl) {
  await fresh(impl);
  const { h, root } = await openPeople(impl);
  await openGroup(root);
  let release: () => void = () => {};
  holdGet = { path: '/api/groups', gate: new Promise<void>((r) => { release = r; }) };
  await click(btn(root, /^Remove Alice A from/)!);
  await settle(3);
  await act(async () => { await doSwitch('to-b'); });
  serverAccount = 'acct-a'; // the held answer is A's refreshed list
  release();
  await settle();
  // go back to the Groups list (no refetch on navigation) to see what the collection state now holds
  await click(btn(root, /^Back$/)!); await settle(3);
  const listText = root.textContent ?? '';
  await h.unmount().catch(() => undefined);
  return { appliedAfterSwitch: /A group \(refreshed\)/.test(listText) };
}

// all eight write paths: the account changes (or re-logs in) at the first lock query after the write was sent --
// i.e. while the write-originated reconciliation (collection refresh; detail read after a save) is being dispatched
type WritePath = { name: string; open: (root: HTMLElement) => Promise<void>; act: (root: HTMLElement) => Promise<void> };
const typeIn = async (root: HTMLElement, sel: string, v: string) => { const { typeInto } = require('./jsdomReactHarness'); await typeInto(root.querySelector(sel) as HTMLInputElement, v); };
const WRITE_PATHS: WritePath[] = [
  { name: 'Groups POST', open: async (r) => { await tab(r, 'Groups'); }, act: async (r) => { await click(btn(r, /^\+ New group$/)!); await settle(2); await typeIn(r, '#group-name', 'New A group'); await click(btn(r, /^Create group$/)!); } },
  { name: 'Groups PATCH', open: openGroup, act: async (r) => { await click(btn(r, /^Edit$/)!); await settle(2); await typeIn(r, '#group-name', 'Renamed A group'); await click(btn(r, /^Save changes$/)!); } },
  { name: 'Groups PUT', open: openGroup, act: async (r) => { await click(btn(r, /^Remove Alice A from/)!); } },
  { name: 'Groups DELETE', open: openGroup, act: async (r) => { await click(btn(r, /^Delete group/)!); await click(btn(r, /^Yes, delete group$/)!); } },
  { name: 'Moments POST', open: async (r) => { await tab(r, 'Moments'); }, act: async (r) => { await click(btn(r, /^\+ New Moment$/)!); await settle(2); await typeIn(r, '#moment-title', 'New A moment'); const o = r.querySelector('[data-testid="moment-person-option"]') as HTMLElement; await click(o.querySelector('input') ?? o); await click(btn(r, /^Save Moment$/)!); } },
  { name: 'Moments PATCH', open: openMoment, act: async (r) => { await click(btn(r, /^Edit$/)!); await settle(2); await typeIn(r, '#moment-title', 'Renamed A moment'); await click(btn(r, /^Save changes$/)!); } },
  { name: 'Moments PUT', open: openMoment, act: async (r) => { await click(btn(r, /^Change people$/)!); const o = Array.from(r.querySelectorAll('[data-testid="moment-person-option"]')).find((x) => /Arun A/.test(x.textContent ?? '')) as HTMLElement; await click(o.querySelector('input') ?? o); await click(btn(r, /^Save people$/)!); } },
  { name: 'Moments DELETE', open: openMoment, act: async (r) => { await click(btn(r, /^Delete Moment/)!); await click(btn(r, /^Yes, delete Moment$/)!); } },
];
async function f1Path(impl: Impl, wp: WritePath, sw: Switch) {
  await fresh(impl);
  const { h, root } = await openPeople(impl);
  await wp.open(root);
  const epoch0 = acct.getAccountEpoch();
  const i = log.length;
  armed = { kind: sw, afterWrite: true };
  await wp.act(root);
  await settle();
  const rs = after(i);
  const writes = rs.filter((r) => r.method !== 'GET');
  const lateReads = rs.filter((r) => r.method === 'GET' && r.path !== '/api/auth/session' && r.epoch !== epoch0);
  const text = root.textContent ?? '';
  await h.unmount().catch(() => undefined);
  return { path: wp.name, sw, writes: writes.map((w) => `${w.method} ${w.path} ${w.account}`), lateReads: lateReads.map((r) => `${r.method} ${r.path} as ${r.account}`), showsB: /B group|B moment|Bala B/.test(text) };
}

// ---------------------------------------------------------------- F2
async function f2(impl: Impl, kind: 'groups' | 'moments', mode: typeof reconcileMode) {
  await fresh(impl);
  const { h, root } = await openPeople(impl);
  if (kind === 'groups') await openGroup(root); else await openMoment(root);
  writeMode = 'lost'; reconcileMode = mode;
  const i = log.length;
  let picker = false, selected = false;
  if (kind === 'groups') {
    await click(btn(root, /^Add or remove people$/)!);
    const o = Array.from(root.querySelectorAll('[data-testid="member-option"]')).find((x) => /Arun A/.test(x.textContent ?? '')) as HTMLElement;
    await click(o.querySelector('input') ?? o);
    await click(btn(root, /^Save$/)!);
    await settle();
    picker = !!root.querySelector('[data-testid="member-picker"]');
    const arun = Array.from(root.querySelectorAll('[data-testid="member-option"]')).find((x) => /Arun A/.test(x.textContent ?? ''))?.querySelector('input') as HTMLInputElement | null;
    selected = !!arun?.checked;
  } else {
    await click(btn(root, /^Change people$/)!);
    const o = Array.from(root.querySelectorAll('[data-testid="moment-person-option"]')).find((x) => /Arun A/.test(x.textContent ?? '')) as HTMLElement;
    await click(o.querySelector('input') ?? o);
    await click(btn(root, /^Save people$/)!);
    await settle();
    picker = !!root.querySelector('[data-testid="participant-picker"]');
    const arun = Array.from(root.querySelectorAll('[data-testid="moment-person-option"]')).find((x) => /Arun A/.test(x.textContent ?? ''))?.querySelector('input') as HTMLInputElement | null;
    selected = !!arun?.checked;
  }
  const a = alerts(root);
  // 39310: the unified components show the reconciliation failure as a status note (data-testid="refresh-note",
  // REFRESH_FAILED_MESSAGE) ALONGSIDE the write's alert -- the same behaviour, a different live-region role.
  const note = (root.querySelector('[data-testid="refresh-note"]')?.textContent ?? '').trim();
  const writes = after(i).filter((r) => r.method !== 'GET').length;
  await h.unmount().catch(() => undefined);
  return { kind, mode, picker, selected, unconfirmed: a.includes(UNCONFIRMED), reconcileShown: a.some((x) => x !== UNCONFIRMED) || /may be out of date/.test(note), alerts: a, note, writes };
}

// ---------------------------------------------------------------- F3
async function f3(impl: Impl, where: 'read' | 'write', attested: boolean, code: 'account_mismatch' | 'client_upgrade_required', sessionIs: 'acct-a' | 'acct-b' = 'acct-a') {
  await fresh(impl);
  const status = code === 'account_mismatch' ? 409 : 503;
  if (where === 'read') {
    readOverride = (p) => (p === '/api/groups' ? json({ error: 'x', code }, status, attested ? ATTESTED : {}) : null);
    const before = acct.getVerifiedAccount(), e0 = acct.getAccountEpoch();
    serverAccount = sessionIs; // what the designated session check will answer
    const i = log.length;
    // 39310: the global wrapper is retired; on the unified tree every authenticated read goes through the shared
    // transport (its response observer is where the F3 rule lives). OLD keeps its own production wrapper.
    await (impl.API ?? (window as any).fetch)('/api/groups').catch(() => null);
    await settle(3);
    const sessionChecks = log.slice(i).filter((r) => r.path === '/api/auth/session').length;
    return { where, attested, code, sessionIs, invalidated: acct.getVerifiedAccount() !== before || acct.getAccountEpoch() !== e0, account: acct.getVerifiedAccount(), sessionChecks, upgrade: acct.isUpgradeRequired() };
  }
  // a My Groups write through the production wrapper: the PUT answers 409 account_mismatch
  const { h, root } = await openPeople(impl);
  await openGroup(root);
  writeMode = attested ? 'attested-409-mismatch' : 'unattested-409-mismatch';
  const e0 = acct.getAccountEpoch();
  await click(btn(root, /^Remove Alice A from/)!);
  await settle();
  const out = { where, attested, code, invalidated: acct.getAccountEpoch() !== e0 || acct.getVerifiedAccount() !== 'acct-a', upgrade: acct.isUpgradeRequired(), alerts: alerts(root) };
  await h.unmount().catch(() => undefined);
  return out;
}

async function main() {
  const res: Record<string, any> = {};
  for (const name of ['OLD', 'CUR'] as const) {
    const I = IMPL[name];
    res[name] = {
      f1: [await f1(I, 'groups', 'to-b'), await f1(I, 'groups', 'relogin-a'), await f1(I, 'moments', 'to-b'), await f1(I, 'moments', 'relogin-a'), await f1(I, 'groups', 'to-b', true)],
      f1inflight: await f1InFlight(I),
      f1paths: await (async () => { const o: any[] = []; for (const wp of WRITE_PATHS) for (const sw of ['to-b', 'relogin-a'] as Switch[]) o.push(await f1Path(I, wp, sw)); return o; })(),
      f2: [await f2(I, 'groups', 'fail-500'), await f2(I, 'groups', 'malformed'), await f2(I, 'groups', 'network'), await f2(I, 'moments', 'fail-500'), await f2(I, 'moments', 'malformed'), await f2(I, 'moments', 'network'), await f2(I, 'groups', 'ok'), await f2(I, 'moments', 'ok')],
      f3: [await f3(I, 'read', false, 'account_mismatch'), await f3(I, 'read', true, 'account_mismatch'), await f3(I, 'read', false, 'client_upgrade_required'), await f3(I, 'read', true, 'client_upgrade_required'), await f3(I, 'write', false, 'account_mismatch'), await f3(I, 'write', true, 'account_mismatch'), await f3(I, 'read', true, 'account_mismatch', 'acct-b'), await f3(I, 'read', false, 'account_mismatch', 'acct-b')],
    };
    console.log(`${name} ` + JSON.stringify(res[name]));
  }
  const { OLD, CUR } = res;
  // F1
  check('F1 reproduces on f5a6e211: a write-originated collection refresh is dispatched under the NEW account (switch to B) or the new session epoch (same-account re-login), including after the view unmounted', OLD.f1.every((o: any) => o.lateReads.length > 0) && OLD.f1.some((o: any) => o.lateReads.some((r: string) => / as acct-b /.test(r))));
  check('F1 closed: no write-originated refresh is dispatched after a switch to B, a same-account re-login, or after the view unmounted (Groups and Moments); the write itself carried the originating account', CUR.f1.every((o: any) => o.lateReads.length === 0 && !o.showsB && o.writes.length === 1 && / acct-a$/.test(o.writes[0])), CUR.f1);
  console.log('F1-PATHS ' + JSON.stringify({ OLD: OLD.f1paths.map((o: any) => [o.path, o.sw, o.lateReads.length]), CUR: CUR.f1paths.map((o: any) => [o.path, o.sw, o.lateReads.length]) }));
  check('F1 reproduces on f5a6e211 across the write paths: a write-originated reconciliation read is dispatched after the switch / re-login on every path that reconciles', OLD.f1paths.filter((o: any) => o.lateReads.length > 0).length >= 12, OLD.f1paths.map((o: any) => [o.path, o.sw, o.lateReads]));
  check('F1 closed on ALL EIGHT write paths (Groups / Moments POST, PATCH, PUT, DELETE): after a switch to B or a same-account re-login no write-originated reconciliation read (collection refresh, detail read after a save) is dispatched; each write carried the originating account; nothing of B is shown', CUR.f1paths.every((o: any) => o.lateReads.length === 0 && !o.showsB && o.writes.length === 1 && / acct-a$/.test(o.writes[0])), CUR.f1paths.filter((o: any) => o.lateReads.length || o.showsB || o.writes.length !== 1));
  check('F1 reproduces on f5a6e211: a refresh answer arriving after the switch is applied', OLD.f1inflight.appliedAfterSwitch === true);
  check('F1 closed: a refresh answer arriving after the originating operation became invalid is not applied', CUR.f1inflight.appliedAfterSwitch === false);
  // F2
  const bad = (rows: any[]) => rows.filter((o) => o.mode !== 'ok');
  check('F2 reproduces on f5a6e211: a failed / malformed / unavailable reconciliation read replaces the open picker (unsaved selection lost) and the UNCONFIRMED message', bad(OLD.f2).every((o: any) => !o.picker || !o.unconfirmed));
  check('F2 closed: after an unconfirmed write, a failed / malformed / unavailable reconciliation read keeps the picker and the unsaved selection, keeps the UNCONFIRMED message and shows the reconciliation failure alongside; one write, no retry (Groups and Moments)', bad(CUR.f2).every((o: any) => o.picker && o.selected && o.unconfirmed && o.reconcileShown && o.writes === 1), bad(CUR.f2));
  check('F2: a successful reconciliation keeps the normal behaviour (picker and selection kept, UNCONFIRMED shown, no extra failure message, one write)', CUR.f2.filter((o: any) => o.mode === 'ok').every((o: any) => o.picker && o.selected && o.unconfirmed && !o.reconcileShown && o.writes === 1), CUR.f2.filter((o: any) => o.mode === 'ok'));
  // F3
  const [ru, ra, uu, ua, wu, wa, rab, rub] = CUR.f3, [oru, , ouu, , owu] = OLD.f3;
  check('F3 reproduces on f5a6e211: an UNATTESTED 409 account_mismatch body invalidates the verified account (read and write), and an unattested 503 client_upgrade_required raises the upgrade prompt', oru.invalidated && owu.invalidated && ouu.upgrade);
  check('F3 closed: an UNATTESTED 409 account_mismatch never invalidates the verified account (read or write); the write reports UNCONFIRMED instead of disappearing', !ru.invalidated && !wu.invalidated && wu.alerts.includes(UNCONFIRMED));
  check('F3 closed: an UNATTESTED 503 client_upgrade_required does not raise the upgrade prompt', !uu.upgrade);
  check('F3 rule (agreed with AUTH #407): an UNATTESTED account_mismatch triggers no session check at all; an ATTESTED one triggers the designated session check but never invalidates by itself (session still A -> nothing changes)', ru.sessionChecks === 0 && rub.sessionChecks === 0 && !rub.invalidated && ra.sessionChecks >= 1 && !ra.invalidated && ra.account === 'acct-a');
  check('F3 genuine protection kept: when the session really belongs to another account, an ATTESTED 409 account_mismatch leads the session check to switch the account (epoch advances; older bindings stale); an ATTESTED 503 client_upgrade_required raises the upgrade prompt', rab.invalidated && rab.account === 'acct-b' && ua.upgrade);
  check('F3 write path: an ATTESTED account_mismatch on a My Groups write is a rejection (its message), the account stays A while the session check confirms A', !wa.invalidated && wa.alerts.some((x: string) => /Mismatch/.test(x)));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
