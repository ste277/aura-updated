/**
 * AURA-ANDROID-REL-04 (#392 integration of MG-02-I1 #415 and MG-03-I1 #418; owner requirement) -- My Groups and Moments
 * writes are bound to the account captured when the operation starts (jsdom, the real components/MyGroups.tsx,
 * components/MyMoments.tsx and lib/accountSession.ts). Every case runs for both components.
 *
 *   H   a write carries the ORIGINATING account (X-Aura-Expected-Account) from boundFetch
 *   C   stale completion: the account changes while a create is in flight -> no onSaved, no error shown
 *   D   stale dispatch: no verified account (just invalidated) -> the write is refused before dispatch (no request)
 *   N   negative control: the unchanged #415 MyGroups.tsx (3b6c5ecb) and #418 MyMoments.tsx (4f6c8642), vendored and
 *       checked against git, send the write without the binding, report the stale completion as a result, and
 *       dispatch without an account
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04MyGroupsBinding.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { React, mount, typeInto, act } from './jsdomReactHarness';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 400) : ''}`); }
const FIX: Array<[string, string, string]> = [['3b6c5ecb', 'mg02-head/MyGroups.tsx.txt', 'apps/web/components/MyGroups.tsx'], ['4f6c8642', 'mg03-head/MyMoments.tsx.txt', 'apps/web/components/MyMoments.tsx']];
const fixtures: Record<string, string> = {};
for (const [rev, fx, file] of FIX) {
  fixtures[fx] = fs.readFileSync(path.join(__dirname, 'fixtures', fx), 'utf8');
  try { execFileSync('git', ['cat-file', '-e', `${rev}^{commit}`], { stdio: 'ignore' }); } catch { console.log(`SKIP fixture re-check: ${rev} not in this checkout (shallow clone)`); continue; }
  check(`fixture ${fx} == ${rev} ${file}`, execFileSync('git', ['show', `${rev}:${file}`], { encoding: 'utf8' }) === fixtures[fx]);
}
function compileTsx(source: string, fakeFile: string) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const m = new Module(fakeFile, module); m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile)); m._compile(js, fakeFile); return m.exports;
}
const acct = require(path.join(WEB, 'lib', 'accountSession'));
const CUR = require(path.join(WEB, 'components', 'MyGroups'));
const OLD = compileTsx(fixtures['mg02-head/MyGroups.tsx.txt'], path.join(WEB, 'components', 'MyGroups.mg02-head.js'));
const CURM = require(path.join(WEB, 'components', 'MyMoments'));
const OLDM = compileTsx(fixtures['mg03-head/MyMoments.tsx.txt'], path.join(WEB, 'components', 'MyMoments.mg03-head.js'));

const A = 'mg-bind-account-a';
const writes: Array<{ method: string; url: string; account: string | null }> = [];
let hold: Promise<void> | null = null;
let sessionFails = false;
let sessionAs: string | null = null; // 39311 D3: the session check answers a DIFFERENT account
const order: string[] = [];
(global as any).fetch = async (url: string, init: any = {}) => {
  const method = String(init.method ?? 'GET').toUpperCase();
  order.push(`${method} ${url}`);
  if (url === '/api/auth/session') return sessionFails ? new Response('x', { status: 503 }) : new Response(JSON.stringify({ user: { id: sessionAs ?? A, email: 'a@example.invalid' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const h = new Headers(init.headers ?? {});
  if (method !== 'GET') writes.push({ method, url, account: h.get('X-Aura-Expected-Account') });
  if (hold) await hold;
  if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const bodyOut = url.startsWith('/api/moments') ? { id: 'm1', title: 'Renamed Moment', description: null, activityId: null, participants: [{ id: 'mp1', personId: 'p1', name: 'P1', removed: false }], groups: [] } : { id: 'g1', name: 'Group', kind: 'OTHER', memberCount: 0, members: [] };
  return new Response(JSON.stringify(bodyOut), { status: 201, headers: { 'content-type': 'application/json' } });
};
const settle = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const submit = async (form: HTMLFormElement) => { await act(async () => { form.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); }); };
const alerts = (root: HTMLElement) => Array.from(root.querySelectorAll('[role="alert"]')).map((x) => x.textContent ?? '').join(' ');

async function form(impl: any) {
  let saved = 0;
  const moments = !!impl.MomentForm;
  const el = moments
    ? React.createElement(impl.MomentForm, { mode: 'EDIT', moment: { id: 'm1', title: 'Old Moment', description: null, activityId: null, participants: [], groups: [] }, people: [], groups: [], onSaved: () => { saved++; }, onCancel: () => {} })
    : React.createElement(impl.GroupForm, { mode: 'ADD', onSaved: () => { saved++; }, onCancel: () => {} });
  const h = await mount(el);
  const root = h.container as HTMLElement;
  await typeInto(root.querySelector(moments ? '#moment-title' : '#group-name') as HTMLInputElement, moments ? 'Renamed Moment' : 'Bound group');
  return { h, root, saved: () => saved };
}
async function verify() { await acct.fetchVerifiedSession(); }

async function scenario(impl: any) {
  // H: a bound write
  await verify();
  writes.length = 0;
  let f = await form(impl);
  await submit(f.root.querySelector('form')!); await settle();
  const h = { sent: writes.slice(), saved: f.saved() };
  await f.h.unmount();
  // C: stale completion
  await verify();
  writes.length = 0;
  let release: () => void = () => {};
  hold = new Promise<void>((r) => { release = r; });
  f = await form(impl);
  await submit(f.root.querySelector('form')!);
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  await act(async () => { acct.invalidateAccount(); }); // another tab announced a different account
  release(); hold = null;
  await settle();
  const c = { sent: writes.length, saved: f.saved(), alert: alerts(f.root) };
  await f.h.unmount();
  // D: stale dispatch (account invalidated, not yet re-verified). 39310 (unified transport): the write is HELD until the
  // designated session check; it is sent only after that check, stating the VERIFIED account -- never under the old
  // binding. D2: when the check cannot verify the session, nothing is sent.
  writes.length = 0; order.length = 0;
  f = await form(impl);
  await submit(f.root.querySelector('form')!); await settle();
  const writeAt = order.findIndex((x) => !x.startsWith('GET '));
  const d = { sent: writes.length, saved: f.saved(), alert: alerts(f.root), account: writes[0]?.account ?? null, checkedFirst: writeAt > 0 && order.slice(0, writeAt).includes('GET /api/auth/session') };
  await f.h.unmount();
  acct.invalidateAccount();
  writes.length = 0; sessionFails = true;
  f = await form(impl);
  await submit(f.root.querySelector('form')!); await settle();
  const d2 = { sent: writes.length, saved: f.saved(), alert: alerts(f.root) };
  await f.h.unmount();
  sessionFails = false;
  // D3 (39311, independent finding): A was verified, the tab's account becomes UNKNOWN (another tab announced a change)
  // and the designated check then verifies a DIFFERENT account B -- the write started while unknown is never sent as B.
  acct.invalidateAccount();
  writes.length = 0; sessionAs = 'mg-bind-account-b';
  f = await form(impl);
  await submit(f.root.querySelector('form')!); await settle();
  const d3 = { sent: writes.length, saved: f.saved(), alert: alerts(f.root), accounts: writes.map((w: any) => w.account) };
  await f.h.unmount();
  sessionAs = null; acct.invalidateAccount();
  return { h, c, d, d2, d3 };
}

async function main() {
  for (const [label, cur0, old0, method, file, helper] of [['My Groups', CUR, OLD, 'POST', 'MyGroups.tsx', 'groupsRequest'], ['Moments', CURM, OLDM, 'PATCH', 'MyMoments.tsx', 'momentsRequest']] as const) {
    const cur = await scenario(cur0);
    const old = await scenario(old0);
    console.log(`BIND ${label} ` + JSON.stringify({ cur, old }));
    check(`H ${label}: a write carries the ORIGINATING account (X-Aura-Expected-Account) and completes`, cur.h.sent.length === 1 && cur.h.sent[0].method === method && cur.h.sent[0].account === A && cur.h.saved === 1);
    check(`C ${label}: stale completion -- the account changed while the write was in flight -> NO result (no onSaved, no error shown)`, cur.c.sent === 1 && cur.c.saved === 0 && cur.c.alert.trim() === '');
    check(`D ${label}: stale dispatch (39310 unified transport) -- after an invalidation the write waits for the designated session check and is sent once, stating the VERIFIED account (never the old binding)`, cur.d.sent === 1 && cur.d.checkedFirst && cur.d.account === A && cur.d.saved === 1, cur.d);
    check(`D2 ${label}: when that session check cannot verify the session, the write is NOT sent and nothing is saved`, cur.d2.sent === 0 && cur.d2.saved === 0, cur.d2);
    check(`D3 ${label}: when that session check verifies a DIFFERENT account (A -> unknown -> B), the write is NOT sent (never under B) and nothing is saved`, cur.d3.sent === 0 && cur.d3.saved === 0, cur.d3);
    check(`N ${label} negative control (unchanged component): the write is sent WITHOUT the originating account; a stale completion is reported as a result; it dispatches with no verified account`, old.h.sent[0]?.account === null && (old.c.saved > 0 || old.c.alert.trim() !== '') && old.d.sent > 0);
    const src = fs.readFileSync(path.join(WEB, 'components', file), 'utf8');
    const calls = [...src.matchAll(new RegExp(helper + "<?[^(]*\\((?:apiFetch,\\s*)?'(POST|PATCH|PUT|DELETE)'[^;]*;", 'g'))].map((m) => m[0]);
    // 39310 (unified components): every write goes through the view's OPERATION-bound fetch (useViewFetch: the session
    // generation it originated in + the view still mounted, both re-checked at the transport's dispatch point).
    check(`source ${label}: every write call passes the view's operation-bound fetch (useViewFetch -> apiFetch) (POST, PATCH, PUT, DELETE)`, calls.length === 4 && calls.every((x) => new RegExp(helper + "<?[^(]*\\(apiFetch,").test(x)) && /const apiFetch = viewFetch\.fetch;/.test(src) && /useViewFetch\(\)/.test(src), calls);
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
