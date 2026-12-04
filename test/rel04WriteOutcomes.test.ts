/**
 * AURA-ANDROID-REL-04 (#392; owner-approved focused correction, contract agreed with AUTH #407 2026-11-30) -- the
 * write-outcome contract of the My Groups and Moments write funnels, on the real mounted components (jsdom) with the
 * real account session and account-bound fetch.
 *
 * Eight write paths -- Groups POST (GroupForm ADD), PATCH (GroupForm EDIT), PUT (GroupDetailView remove member),
 * DELETE (GroupDetailView); Moments POST (MomentForm ADD), PATCH (MomentForm EDIT), PUT (MomentDetail change people),
 * DELETE (MomentDetail) -- each under:
 *   confirmed        2xx with a valid record (DELETE: a bodyless 204 too)        -> callback / state with the record
 *   invalid-2xx      2xx JSON that fails the record contract                     -> UNCONFIRMED, no callback, no null
 *   unreadable-2xx   2xx with an unreadable body                                  -> UNCONFIRMED, no callback, no null
 *   lost-response    the request reached the server; the response was lost       -> UNCONFIRMED (never "Nothing was changed")
 *   unreadable-502   a proxy error page                                           -> UNCONFIRMED
 *   rejected         409 with the server's JSON error; the pre-auth 503 refusal   -> that message, no callback
 *   gateway-json-*   JSON 502 / 504, a JSON 500, a non-Aura JSON 503              -> UNCONFIRMED (not a definitive rejection)
 *   nested-null / nested-field  a 2xx record with a null or malformed nested entry -> UNCONFIRMED, no callback, no null
 *   confirmed-nullable  a 2xx record with legitimately null fields / empty arrays    -> confirmed
 *   not-sent         no current verified account                                  -> NOT_SENT, ZERO requests
 *   switch-pending   the account changes while the response is pending           -> NO UI effect, no callback, no reload
 * Detail views reload server state only through the originating binding (the reload carries the operation's
 * account); nothing is retried (exactly one write per action).
 * Attestation (final AUTH #407 contract): REJECTED only for a route-attested non-mutation (X-Aura-Write-Outcome:
 * not-applied + a documented status); an unattested JSON 409, an attested 500 / 403 -> UNCONFIRMED. Detail reads
 * (GroupDetailView, MomentDetail, the post-write reload, useGroupMembers) validate the complete record: a malformed
 * record is a load error, never a render. #392's own guard refusals are attested; the shared contract module is
 * AUTH's, adopted byte-identical; the six /api/groups* and /api/moments* route files are untouched on #392.
 * Negative controls: the candidate e71fbd85 funnels reproduce the first two defects (onSaved(null) / null state, and
 * "Nothing was changed" after dispatch); the c5c496c5 funnels (first correction) reproduce the next two (a JSON
 * gateway error read as a definitive rejection; a record with a null nested entry accepted). Both vendored and checked.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04WriteOutcomes.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { React, mount, typeInto, click, act } from './jsdomReactHarness';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 500) : ''}`); }
/** git blob id of AUTH #407's lib/writeOutcomeContract.ts adopted by #392 (byte-identical; no competing copy). */
const AUTH_CONTRACT_BLOB = '576888b018709b9cd2d866f5de567cafa9911583'; // AUTH #407 commit e63d23a5 (R25: NFC invariants, collection validators, exact Moments preview count; imports PEOPLE_GROUP_KINDS)
const PEOPLE_GROUP_REQUEST_BLOB = '478aefb5cd618c977c7a9048f756e335d5e1c758'; // lib/peopleGroupRequest.ts, identical on main / #407
const fx: Record<string, string> = {};
for (const rev of ['e71fbd85', 'c5c496c5', 'a76888a1']) for (const [name, file] of [['MyGroups', 'apps/web/components/MyGroups.tsx'], ['MyMoments', 'apps/web/components/MyMoments.tsx']]) {
  fx[`${rev}/${name}`] = fs.readFileSync(path.join(__dirname, 'fixtures', `rel04-${rev}`, `${name}.tsx.txt`), 'utf8');
  try { execFileSync('git', ['cat-file', '-e', `${rev}^{commit}`], { stdio: 'ignore' }); check(`fixture rel04-${rev}/${name}.tsx.txt == ${rev} ${file}`, execFileSync('git', ['show', `${rev}:${file}`], { encoding: 'utf8' }) === fx[`${rev}/${name}`]); } catch { console.log(`SKIP fixture re-check: ${rev} not in this checkout (shallow clone)`); }
}
function compileTsx(source: string, fakeFile: string) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const m = new Module(fakeFile, module); m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile)); m._compile(js, fakeFile); return m.exports;
}
const acct = require(path.join(WEB, 'lib', 'accountSession'));
// 39310: the unified transport consults Android's cross-tab auth lock (Web Locks query) before its final synchronous
// dispatch step. The double lets a scenario report another tab's auth transition ('not-sent') or end this session
// while the request waits there ('ended-before-send').
let lockQueryHook: null | (() => { held: Array<{ name: string }> }) = null;
const fakeLocks = { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })), query: async () => (lockQueryHook ? lockQueryHook() : { held: [] }) };
for (const nav of [(globalThis as any).navigator, (globalThis as any).window?.navigator]) if (nav) Object.defineProperty(nav, 'locks', { configurable: true, value: fakeLocks });
const { NOT_SENT_MESSAGE, UNCONFIRMED_WRITE_MESSAGE } = require(path.join(WEB, 'lib', 'writeOutcomeMessages'));
const IMPL = {
  R: { MG: require(path.join(WEB, 'components', 'MyGroups')), MM: require(path.join(WEB, 'components', 'MyMoments')) },
  OLD: { MG: compileTsx(fx['e71fbd85/MyGroups'], path.join(WEB, 'components', 'MyGroups.e71fbd85.js')), MM: compileTsx(fx['e71fbd85/MyMoments'], path.join(WEB, 'components', 'MyMoments.e71fbd85.js')) },
  C2: { MG: compileTsx(fx['a76888a1/MyGroups'], path.join(WEB, 'components', 'MyGroups.a76888a1.js')), MM: compileTsx(fx['a76888a1/MyMoments'], path.join(WEB, 'components', 'MyMoments.a76888a1.js')) },
  C1: { MG: compileTsx(fx['c5c496c5/MyGroups'], path.join(WEB, 'components', 'MyGroups.c5c496c5.js')), MM: compileTsx(fx['c5c496c5/MyMoments'], path.join(WEB, 'components', 'MyMoments.c5c496c5.js')) },
};

const A = 'wo-account-a';
type Scenario = 'confirmed' | 'confirmed-204' | 'confirmed-nullable' | 'invalid-2xx' | 'unreadable-2xx' | 'lost-response' | 'unreadable-502' | 'rejected' | 'rejected-upgrade' | 'rejected-unattested' | 'attested-500' | 'attested-403' | 'gateway-json-502' | 'gateway-json-504' | 'json-500' | 'json-503-other' | 'nested-null' | 'nested-field' | 'not-sent' | 'ended-before-send' | 'switch-pending';
let scenario: Scenario = 'confirmed';
const log: Array<{ method: string; url: string; account: string | null; phase: 'before' | 'after' }> = [];
let switched = false;
let release: (() => void) | null = null;
const P1 = { id: 'p1', name: 'Person One' }, P2 = { id: 'p2', name: 'Person Two' };
const group = (name = 'Group One') => ({ id: 'g1', name, kind: 'OTHER', memberCount: 1, members: [{ id: 'p1', name: 'Person One', relationshipType: 'FRIEND' }] });
const moment = (title = 'Moment One') => ({ id: 'm1', title, description: null, activityId: null, participants: [{ id: 'mp1', personId: 'p1', name: 'Person One', removed: false }], groups: [] });
const json = (v: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...extra } });
/** The route's attestation that the mutation did not occur (lib/writeOutcomeContract.ts). */
const ATTESTED = { 'X-Aura-Write-Outcome': 'not-applied' };
/** Detail-read answers: 'ok', or a malformed record for the initial / every / post-write read. */
let getMode: 'ok' | 'nested-null' | 'after-write-nested-null' = 'ok';
let wroteOnce = false;
(global as any).fetch = async (url: string, init: any = {}) => {
  const method = String(init.method ?? 'GET').toUpperCase();
  if (url === '/api/auth/session') return json({ user: { id: A, email: 'a@example.invalid' } });
  const account = new Headers(init.headers ?? {}).get('X-Aura-Expected-Account');
  log.push({ method, url, account, phase: switched ? 'after' : 'before' });
  const isMoment = url.startsWith('/api/moments');
  if (method === 'GET') {
    const bad = getMode === 'nested-null' || (getMode === 'after-write-nested-null' && wroteOnce);
    const isGroupRead = url.startsWith('/api/groups');
    return json(bad ? (isGroupRead ? { ...group(), members: [null] } : { ...moment(), participants: [null] }) : (isGroupRead ? group() : moment()));
  }
  wroteOnce = true;
  // a write: the server receives (and commits) it
  if (scenario === 'switch-pending') { await new Promise<void>((r) => { release = r; }); }
  if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  if (scenario === 'lost-response') throw new TypeError('Failed to fetch');
  if (scenario === 'unreadable-502') return new Response('<html>502 Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } });
  if (scenario === 'unreadable-2xx') return new Response('<html>proxy page</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  if (scenario === 'invalid-2xx') return json({ ok: true });
  if (scenario === 'rejected') return json({ error: 'A server-specific rejection.' }, 409, ATTESTED);
  if (scenario === 'rejected-upgrade') return json({ error: 'A server-specific rejection.', code: 'client_upgrade_required' }, 503, ATTESTED);
  if (scenario === 'rejected-unattested') return json({ error: 'A server-specific rejection.' }, 409);
  if (scenario === 'attested-500') return json({ error: 'Could not save.' }, 500, ATTESTED);
  if (scenario === 'attested-403') return json({ error: 'Forbidden.' }, 403, ATTESTED);
  if (scenario === 'gateway-json-502') return json({ message: 'Bad gateway' }, 502);
  if (scenario === 'gateway-json-504') return json({ error: 'Gateway timeout' }, 504);
  if (scenario === 'json-500') return json({ error: 'Could not save. Nothing was changed.' }, 500);
  if (scenario === 'json-503-other') return json({ error: 'Service unavailable' }, 503);
  if (method !== 'DELETE' && scenario === 'nested-null') return json(isMoment ? { ...moment(), participants: [null] } : { ...group(), members: [null] });
  if (method !== 'DELETE' && scenario === 'nested-field') return json(isMoment ? { ...moment(), groups: [{ id: 'mg1', groupId: null, removed: false }] } : { ...group(), members: [{ id: 'p1', relationshipType: 'FRIEND' }] });
  if (method !== 'DELETE' && scenario === 'confirmed-nullable') return json(isMoment ? { ...moment(), description: null, activityId: null, participants: [{ id: 'mp9', personId: null, name: 'Removed person', removed: true }, ...moment().participants], groups: [{ id: 'mg9', groupId: null, name: 'Removed group', removed: true }] } : { ...group(), memberCount: 0, members: [] });
  if (method === 'DELETE') return scenario === 'confirmed-204' ? new Response(null, { status: 204 }) : json({ ok: true });
  const renamed = typeof init.body === 'string' && JSON.parse(init.body);
  return json(isMoment ? moment(renamed?.title ?? 'Moment One') : group(renamed?.name ?? 'Group One'));
};
const settle = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const alerts = (root: HTMLElement) => Array.from(root.querySelectorAll('[role="alert"]')).map((x) => x.textContent ?? '').join(' ');
const byText = (root: HTMLElement, re: RegExp) => Array.from(root.querySelectorAll('button')).find((b) => (re.test((b.getAttribute('aria-label') ?? '').trim()) || re.test((b.textContent ?? '').trim()))) as HTMLButtonElement | undefined;
const submit = async (root: HTMLElement) => { await act(async () => { root.querySelector('form')!.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); }); };

type Path = { name: string; method: string; start: (impl: any, cb: Callbacks) => Promise<HTMLElement & { unmount?: () => Promise<void> }>; act: (root: HTMLElement) => Promise<void>; shown: (root: HTMLElement) => string };
type Callbacks = { saved: unknown[]; deleted: number; changed: number };
const PATHS: Path[] = [
  { name: 'Groups POST', method: 'POST', start: async (I, cb) => mountEl(React.createElement(I.MG.GroupForm, { mode: 'ADD', onSaved: (g: unknown) => cb.saved.push(g), onCancel: () => {} })), act: async (r) => { await typeInto(r.querySelector('#group-name') as HTMLInputElement, 'Group One'); await submit(r); }, shown: () => '' },
  { name: 'Groups PATCH', method: 'PATCH', start: async (I, cb) => mountEl(React.createElement(I.MG.GroupForm, { mode: 'EDIT', group: group('Old name'), onSaved: (g: unknown) => cb.saved.push(g), onCancel: () => {} })), act: async (r) => { await typeInto(r.querySelector('#group-name') as HTMLInputElement, 'Group renamed'); await submit(r); }, shown: () => '' },
  { name: 'Groups PUT', method: 'PUT', start: async (I, cb) => mountEl(React.createElement(I.MG.GroupDetailView, { groupId: 'g1', people: [P1, P2], onEdit: () => {}, onDeleted: () => { cb.deleted++; }, onOpenPerson: () => {}, onChanged: () => { cb.changed++; }, onAddPeopleInMyPeople: () => {} })), act: async (r) => { await click(byText(r, /^Remove Person One from/)!); }, shown: (r) => /Loading…/.test(r.textContent ?? '') ? 'Loading…' : r.querySelector('h2')?.textContent ?? (r.querySelector('[data-testid="moment-person-option"], [data-testid="member-picker"]') ? '(picker open: the record is still loaded)' : '(no record)') },
  { name: 'Groups DELETE', method: 'DELETE', start: async (I, cb) => mountEl(React.createElement(I.MG.GroupDetailView, { groupId: 'g1', people: [P1, P2], onEdit: () => {}, onDeleted: () => { cb.deleted++; }, onOpenPerson: () => {}, onChanged: () => { cb.changed++; }, onAddPeopleInMyPeople: () => {} })), act: async (r) => { await click(byText(r, /Delete group/)!); await click(byText(r, /Yes, delete group/)!); }, shown: (r) => /Loading…/.test(r.textContent ?? '') ? 'Loading…' : r.querySelector('h2')?.textContent ?? (r.querySelector('[data-testid="moment-person-option"], [data-testid="member-picker"]') ? '(picker open: the record is still loaded)' : '(no record)') },
  { name: 'Moments POST', method: 'POST', start: async (I, cb) => mountEl(React.createElement(I.MM.MomentForm, { mode: 'ADD', people: [P1, P2], groups: [], onSaved: (m: unknown) => cb.saved.push(m), onCancel: () => {} })), act: async (r) => { await typeInto(r.querySelector('#moment-title') as HTMLInputElement, 'Moment One'); await click(r.querySelector('[data-testid="moment-person-option"] input') ?? r.querySelector('[data-testid="moment-person-option"]')!); await submit(r); }, shown: () => '' },
  { name: 'Moments PATCH', method: 'PATCH', start: async (I, cb) => mountEl(React.createElement(I.MM.MomentForm, { mode: 'EDIT', moment: moment('Old title'), people: [P1, P2], groups: [], onSaved: (m: unknown) => cb.saved.push(m), onCancel: () => {} })), act: async (r) => { await typeInto(r.querySelector('#moment-title') as HTMLInputElement, 'Moment renamed'); await submit(r); }, shown: () => '' },
  { name: 'Moments PUT', method: 'PUT', start: async (I, cb) => mountEl(React.createElement(I.MM.MomentDetail, { momentId: 'm1', people: [P1, P2], groups: [], onEdit: () => {}, onDeleted: () => { cb.deleted++; }, onChanged: () => { cb.changed++; }, onOpenPerson: () => {} })), act: async (r) => { await click(byText(r, /^Change people$/)!); const opt = Array.from(r.querySelectorAll('[data-testid="moment-person-option"]')).find((x) => /Person Two/.test(x.textContent ?? '')) as HTMLElement; await click(opt.querySelector('input') ?? opt); await click(byText(r, /^Save people$/)!); }, shown: (r) => /Loading…/.test(r.textContent ?? '') ? 'Loading…' : r.querySelector('h2')?.textContent ?? (r.querySelector('[data-testid="moment-person-option"], [data-testid="member-picker"]') ? '(picker open: the record is still loaded)' : '(no record)') },
  { name: 'Moments DELETE', method: 'DELETE', start: async (I, cb) => mountEl(React.createElement(I.MM.MomentDetail, { momentId: 'm1', people: [P1, P2], groups: [], onEdit: () => {}, onDeleted: () => { cb.deleted++; }, onChanged: () => { cb.changed++; }, onOpenPerson: () => {} })), act: async (r) => { await click(byText(r, /Delete Moment/)!); await click(byText(r, /Yes, delete Moment/)!); }, shown: (r) => /Loading…/.test(r.textContent ?? '') ? 'Loading…' : r.querySelector('h2')?.textContent ?? (r.querySelector('[data-testid="moment-person-option"], [data-testid="member-picker"]') ? '(picker open: the record is still loaded)' : '(no record)') },
];
let mounted: any = null;
async function mountEl(el: unknown) { mounted = await mount(el); await settle(); return mounted.container; }

async function runCase(implName: 'R' | 'OLD' | 'C1' | 'C2', p: Path, sc: Scenario) {
  scenario = sc; switched = false; release = null; log.length = 0; wroteOnce = false;
  await acct.fetchVerifiedSession();
  const cb: Callbacks = { saved: [], deleted: 0, changed: 0 };
  const root = await p.start(IMPL[implName], cb);
  const before = p.shown(root);
  // 39310 (unified contract): 'not-sent' = another tab holds the auth transition at the dispatch point -> never sent,
  // and the still-live view says so. 'ended-before-send' = this tab's session ends while the request waits at that
  // point -> never sent, and NOTHING is delivered to the ended view (the dashboard remounts on the new generation).
  lockQueryHook = sc === 'not-sent' ? () => ({ held: [{ name: acct.AUTH_LOCK_NAME }] })
    : sc === 'ended-before-send' ? () => { lockQueryHook = null; acct.invalidateAccount(); return { held: [] }; }
    : null;
  log.length = 0;
  let crashed = '';
  try { await p.act(root); } catch (e) { if (implName === 'R') { console.log('ACT-FAIL', implName, p.name, sc, (root.textContent ?? '').slice(0, 400)); throw e; } crashed = String((e as Error)?.message ?? e); } // the write itself runs fire-and-forget inside the component (single-flight run)
  if (sc === 'switch-pending') {
    for (let i = 0; i < 20 && !release; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    switched = true;
    await act(async () => { acct.invalidateAccount(); }); // another tab: a different account
    (release as any)?.();
  }
  try { await settle(); } catch (e) { if (implName === 'R') throw e; crashed = String((e as Error)?.message ?? e); } // a negative control may crash rendering an accepted malformed record
  lockQueryHook = null;
  const writes = log.filter((l) => l.method !== 'GET');
  const reloads = log.filter((l) => l.method === 'GET');
  const out = { crashed, impl: implName, path: p.name, sc, writes: writes.length, writeAccount: writes[0]?.account ?? null, reloads: reloads.map((r) => ({ account: r.account, phase: r.phase })), saved: cb.saved, deleted: cb.deleted, changed: cb.changed, alert: alerts(root).trim(), before, after: p.shown(root) };
  await mounted.unmount().catch(() => undefined);
  return out;
}

const isRec = (v: any, m: string) => v && typeof v === 'object' && typeof v.id === 'string' && (m.startsWith('Groups') ? typeof v.name === 'string' : typeof v.title === 'string');
function expectR(o: any, p: Path): boolean {
  const form = p.method === 'POST' || p.method === 'PATCH';
  const detail = !form;
  const noNull = o.saved.every((x: any) => x !== null) && o.after !== '(no record)' && !/Loading/.test(o.after);
  const boundReload = o.reloads.every((r: any) => r.account === A);
  switch (o.sc as Scenario) {
    case 'confirmed': case 'confirmed-204': case 'confirmed-nullable':
      // 40717 (R25): a confirmed write reaches the HOST through scope.persisted (refresh if active, else stale); the
      // detail's onChanged is only the unconfirmed-delete reconciliation -- standalone, nothing refreshes.
      // 39310 (unified components): the host learns of a confirmed detail write through onChanged (operation.deliver),
      // the equivalent of Android's scope.persisted -- exactly once, never a second write.
      if (p.method === 'DELETE') return o.writes === 1 && o.deleted === 1 && o.changed === 1 && o.alert === '';
      if (form) return o.writes === 1 && o.saved.length === 1 && isRec(o.saved[0], p.name) && o.alert === '';
      return o.writes === 1 && o.changed === 1 && noNull && o.alert === '';
    case 'invalid-2xx': case 'unreadable-2xx': case 'lost-response': case 'unreadable-502': case 'gateway-json-502': case 'gateway-json-504': case 'json-500': case 'json-503-other': case 'nested-null': case 'nested-field': case 'rejected-unattested': case 'attested-500': case 'attested-403':
      if (p.method === 'DELETE' && ['invalid-2xx', 'unreadable-2xx', 'nested-null', 'nested-field'].includes(o.sc)) return o.writes === 1 && o.deleted === 1 && o.alert === ''; // any 2xx confirms a delete
      return o.writes === 1 && o.saved.length === 0 && o.deleted === 0 && noNull && o.alert === UNCONFIRMED_WRITE_MESSAGE && !/Nothing was changed/.test(o.alert)
        && (!detail || (o.reloads.length >= 1 && boundReload)) && (p.method !== 'DELETE' || o.changed === 1);
    case 'rejected-upgrade': // the account boundary's definitive pre-auth refusal: a rejection (the per-action message), never UNCONFIRMED
      return o.writes === 1 && o.saved.length === 0 && o.deleted === 0 && noNull && o.alert !== '' && o.alert !== UNCONFIRMED_WRITE_MESSAGE && (p.method !== 'DELETE' || o.changed === 0);
    case 'rejected':
      return o.writes === 1 && o.saved.length === 0 && o.deleted === 0 && noNull && o.alert === 'A server-specific rejection.' && boundReload;
    case 'not-sent':
      return o.writes === 0 && o.saved.length === 0 && o.deleted === 0 && o.alert === NOT_SENT_MESSAGE;
    case 'ended-before-send':
      return o.writes === 0 && o.saved.length === 0 && o.deleted === 0 && o.changed === 0 && o.alert === '';
    case 'switch-pending':
      return o.writes === 1 && o.writeAccount === A && o.saved.length === 0 && o.deleted === 0 && o.changed === 0 && o.alert === '' && o.reloads.filter((r: any) => r.phase === 'after').length === 0;
  }
  return false;
}

async function main() {
  const scenarios: Scenario[] = ['confirmed', 'confirmed-nullable', 'invalid-2xx', 'unreadable-2xx', 'lost-response', 'unreadable-502', 'gateway-json-502', 'gateway-json-504', 'json-500', 'json-503-other', 'nested-null', 'nested-field', 'rejected', 'rejected-upgrade', 'rejected-unattested', 'attested-500', 'attested-403', 'not-sent', 'ended-before-send', 'switch-pending'];
  const all: any[] = [];
  for (const p of PATHS) {
    const scs = p.method === 'DELETE' ? [...scenarios, 'confirmed-204' as Scenario] : scenarios;
    const rows = [];
    for (const sc of scs) rows.push(await runCase('R', p, sc));
    all.push(...rows);
    const bad = rows.filter((o) => !expectR(o, p));
    check(`${p.name}: every scenario follows the agreed contract (${scs.join(', ')}); one write at most, bound to the originating account; no stale callback, no null record, no cross-account reload; "Nothing was changed" never follows a dispatched write`, bad.length === 0, bad);
  }
  console.log('R-MATRIX ' + JSON.stringify(all.map((o) => [o.path, o.sc, o.writes, o.saved.length, o.deleted, o.changed, o.alert.slice(0, 40), o.reloads.length])));
  // negative controls on the candidate e71fbd85 funnels
  const nulls: string[] = [], nothing: string[] = [];
  for (const p of PATHS) {
    if (p.method === 'DELETE') { const o = await runCase('OLD', p, 'lost-response'); if (/Nothing was changed/.test(o.alert)) nothing.push(p.name); continue; }
    const u = await runCase('OLD', p, 'unreadable-2xx');
    if (u.saved.some((x: any) => x === null) || u.after === '(no record)' || /Loading/.test(u.after)) nulls.push(p.name);
    const l = await runCase('OLD', p, 'lost-response');
    if (/Nothing was changed/.test(l.alert)) nothing.push(p.name);
  }
  console.log('NEG ' + JSON.stringify({ nulls, nothing }));
  check('negative control (candidate e71fbd85): an unreadable 2xx record answer becomes a null result on all six record writes (POST / PATCH callback, PUT state)', nulls.length === 6, nulls);
  check('negative control (candidate e71fbd85): a lost response after dispatch reports "Nothing was changed" on all eight writes', nothing.length === 8, nothing);
  // negative controls on the c5c496c5 funnels (the first correction)
  const gw: string[] = [], nn: string[] = [];
  for (const p of PATHS) {
    const o = await runCase('C1', p, 'gateway-json-502');
    if (o.alert !== UNCONFIRMED_WRITE_MESSAGE) gw.push(p.name);
    if (p.method === 'DELETE') continue;
    const n = await runCase('C1', p, 'nested-null');
    if (n.saved.length > 0 || (p.method === 'PUT' && n.changed > 0) || n.crashed) nn.push(p.name);
  }
  console.log('NEG-C1 ' + JSON.stringify({ gw, nn }));
  check('negative control (c5c496c5): a JSON gateway 502 is read as a definitive rejection (not UNCONFIRMED) on all eight writes', gw.length === 8, gw);
  check('negative control (c5c496c5): a record with a null nested entry is accepted as confirmed on all six record writes', nn.length === 6, nn);
  // ================================================================ detail reads validate the complete record
  const readCase = async (implName: 'R' | 'C2', label: string, el: any, after?: (r: HTMLElement) => Promise<void>) => {
    log.length = 0; wroteOnce = false; scenario = 'confirmed';
    await acct.fetchVerifiedSession();
    let crashed = '';
    let root: HTMLElement | null = null;
    try { root = await mountEl(el); if (after) await after(root!); await settle(); } catch (e) { crashed = String((e as Error)?.message ?? e); }
    const out = { label, crashed, alert: root ? alerts(root).trim() : '', note: root ? (root.querySelector('[data-testid="refresh-note"]')?.textContent ?? '').trim() : '', text: root ? (root.textContent ?? '').slice(0, 120) : '' };
    await mounted?.unmount().catch(() => undefined);
    return out;
  };
  const reads: any[] = [];
  for (const impl of ['R', 'C2'] as const) {
    const I = IMPL[impl];
    getMode = 'nested-null';
    reads.push({ impl, ...(await readCase(impl, 'GroupDetailView initial read', React.createElement(I.MG.GroupDetailView, { groupId: 'g1', people: [P1, P2], onEdit: () => {}, onDeleted: () => {}, onOpenPerson: () => {}, onChanged: () => {}, onAddPeopleInMyPeople: () => {} }))) });
    reads.push({ impl, ...(await readCase(impl, 'MomentDetail initial read', React.createElement(I.MM.MomentDetail, { momentId: 'm1', people: [P1, P2], groups: [], onEdit: () => {}, onDeleted: () => {}, onChanged: () => {}, onOpenPerson: () => {} }))) });
    reads.push({ impl, ...(await readCase(impl, 'useGroupMembers (MomentForm ADD, a group selected)', React.createElement(I.MM.MomentForm, { mode: 'ADD', people: [P1, P2], groups: [{ id: 'g1', name: 'Group One', kind: 'OTHER', memberCount: 1 }], onSaved: () => {}, onCancel: () => {} }),
      async (r) => { const chip = Array.from(r.querySelectorAll('button')).find((b) => /Group One/.test(b.textContent ?? '')) as HTMLElement; await click(chip); })) });
    getMode = 'after-write-nested-null'; scenario = 'lost-response';
    reads.push({ impl, ...(await (async () => { log.length = 0; wroteOnce = false; await acct.fetchVerifiedSession(); let crashed = ''; let root: HTMLElement | null = null;
      try { root = await mountEl(React.createElement(IMPL[impl].MM.MomentDetail, { momentId: 'm1', people: [P1, P2], groups: [], onEdit: () => {}, onDeleted: () => {}, onChanged: () => {}, onOpenPerson: () => {} })); await PATHS[6].act(root!); await settle(); } catch (e) { crashed = String((e as Error)?.message ?? e); }
      const o = { label: 'MomentDetail reload after an unconfirmed people change', crashed, alert: root ? alerts(root).trim() : '', note: root ? (root.querySelector('[data-testid="refresh-note"]')?.textContent ?? '').trim() : '', text: root ? (root.textContent ?? '').slice(0, 120) : '' }; await mounted?.unmount().catch(() => undefined); return o; })()) });
    getMode = 'ok'; scenario = 'confirmed';
  }
  console.log('READS ' + JSON.stringify(reads));
  const r = reads.filter((x) => x.impl === 'R'), c2 = reads.filter((x) => x.impl === 'C2');
  const initial = r.filter((x) => !/reload after/.test(x.label)), reload = r.filter((x) => /reload after/.test(x.label));
  check('detail reads: a malformed record (null nested entry) on a FIRST read (GroupDetailView, MomentDetail, useGroupMembers) is a load error -- no crash, no render of the record', initial.every((x) => !x.crashed && x.alert !== '' && !/offline|Nothing was changed/.test(x.alert)));
  check('detail reads (R24 F2): a malformed record on the RECONCILIATION read after an unconfirmed write is shown as a refresh failure beside the kept view -- no crash, the malformed record is never rendered, the UNCONFIRMED message stays', reload.every((x) => !x.crashed && /Aura couldn't refresh this, so what you see may be out of date\./.test(x.alert + ' ' + (x.note ?? '')) && /couldn't confirm whether this was saved/.test(x.alert)));
  check('negative control (a76888a1): a malformed detail record is rendered (crash or no load error) on at least the Moment / Group detail reads', c2.some((x) => x.crashed || x.alert === ''));
  // a76888a1 classified an UNATTESTED JSON 409 as a definitive rejection
  const un: string[] = [];
  for (const p of PATHS) { const o = await runCase('C2', p, 'rejected-unattested'); if (o.alert === 'A server-specific rejection.') un.push(p.name); }
  check('negative control (a76888a1): an UNATTESTED JSON 409 is read as a definitive rejection on all eight writes (status-plus-body inference)', un.length === 8, un);
  // ================================================================ attestation sources and ownership
  const { refuseUnboundWrite, refuseAccountMismatch } = require(path.join(WEB, 'lib', 'expectedAccount'));
  const contract = require(path.join(WEB, 'lib', 'writeOutcomeContract'));
  const fakeReq = (h: Record<string, string>) => ({ headers: new Headers(h) }) as any;
  const u = refuseUnboundWrite(fakeReq({})), mm = refuseAccountMismatch(fakeReq({ 'x-aura-expected-account': 'someone-else' }), 'me');
  check('#392 guard refusals are ATTESTED not-applied: 503 client_upgrade_required and 409 account_mismatch carry X-Aura-Write-Outcome: not-applied', !!u && !!mm && contract.isAttestedRejection(u) && contract.isAttestedRejection(mm));
  const mw = fs.readFileSync(path.join(WEB, 'middleware.ts'), 'utf8');
  check('middleware refusals (before any route runs) are attested through the shared module', /const deny = [^\n]*markNotApplied\(NextResponse\.json\(/.test(mw) && /from '\.\/lib\/writeOutcomeContract'/.test(mw));
  const blob = (b: Buffer) => require('crypto').createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest('hex');
  check(`the shared contract module is AUTH's, byte-identical (blob ${AUTH_CONTRACT_BLOB.slice(0, 8)}), and the module it imports (peopleGroupRequest, ${PEOPLE_GROUP_REQUEST_BLOB.slice(0, 8)}) matches`, blob(fs.readFileSync(path.join(WEB, 'lib', 'writeOutcomeContract.ts'))) === AUTH_CONTRACT_BLOB && blob(fs.readFileSync(path.join(WEB, 'lib', 'peopleGroupRequest.ts'))) === PEOPLE_GROUP_REQUEST_BLOB);
  // R24 F2 (AUTH re-verification): the corrected validators enforce the route invariants; the previous contract (7581907b) did not
  const oldContract = compileTsx(fs.readFileSync(path.join(__dirname, 'fixtures', 'rel04-contract-7581907b', 'writeOutcomeContract.ts.txt'), 'utf8'), path.join(WEB, 'lib', 'writeOutcomeContract.7581907b.js'));
  const g0 = { id: 'g1', name: 'Group One', kind: 'FAMILY', memberCount: 1, members: [{ id: 'p1', name: 'P', relationshipType: 'FRIEND' }] };
  const m0 = { id: 'm1', title: 'Moment', description: null, activityId: null, participants: [{ id: 'mp1', personId: 'p1', name: 'P', removed: false }], groups: [] };
  const badGroups = { 'unsupported kind': { ...g0, kind: 'TEAM' }, 'memberCount != members': { ...g0, memberCount: 2 }, 'duplicate member ids': { ...g0, memberCount: 2, members: [g0.members[0], g0.members[0]] }, 'blank name': { ...g0, name: '   ' } };
  const badMoments = { 'removed but linked': { ...m0, participants: [{ ...m0.participants[0], removed: true }] }, 'unlinked but not removed': { ...m0, participants: [{ ...m0.participants[0], personId: null }] }, 'no participants': { ...m0, participants: [] }, 'group removed but linked': { ...m0, groups: [{ id: 'mg', groupId: 'g1', name: 'G', removed: true }] }, 'blank title': { ...m0, title: ' ' } };
  const goodGroups = { 'valid': g0, 'empty group': { ...g0, memberCount: 0, members: [] } };
  const goodMoments = { 'valid': m0, 'removed history': { ...m0, participants: [...m0.participants, { id: 'mp2', personId: null, name: 'Gone', removed: true }], groups: [{ id: 'mg', groupId: null, name: 'Old group', removed: true }] } };
  const vNow = { g: contract.isGroupRecord, m: contract.isMomentRecord }, vOld = { g: oldContract.isGroupRecord, m: oldContract.isMomentRecord };
  check('R24 contract: the corrected validators REJECT unsupported kinds, memberCount != members, duplicate ids, removed/linked contradictions, empty participants and blank names; they ACCEPT valid records, empty groups and removed history', Object.values(badGroups).every((v) => !vNow.g(v)) && Object.values(badMoments).every((v) => !vNow.m(v)) && Object.values(goodGroups).every((v) => vNow.g(v)) && Object.values(goodMoments).every((v) => vNow.m(v)));
  check('R24 contract negative control (7581907b): the previous validators ACCEPT the unsupported kind and the removed/linked contradictions', vOld.g(badGroups['unsupported kind']) && vOld.m(badMoments['removed but linked']) && vOld.m(badMoments['unlinked but not removed']));
  // R25 (39299 / 40718 F2): isMomentList requires participantCount >= 0 and EXACTLY min(3, participantCount) previews
  const prevContract = compileTsx(fs.readFileSync(path.join(__dirname, 'fixtures', 'rel04-contract-646bedbe', 'writeOutcomeContract.ts.txt'), 'utf8'), path.join(WEB, 'lib', 'writeOutcomeContract.646bedbe.js'));
  const item = (count: number, names: number) => [{ id: 'm1', title: 'Dinner', activityId: null, participantCount: count, participantNames: ['A', 'B', 'C', 'D', 'E'].slice(0, names), groupNames: [] }];
  const exact = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 3], [7, 3]], wrong = [[1, 0], [2, 1], [3, 2], [5, 2], [0, 1], [1, 2], [2, 3], [4, 4], [-1, 0], [1.5, 1]];
  check('R25 contract (e63d23a5): a Moments list item is valid with EXACTLY min(3, participantCount) previews for counts 0, 1, 2, 3 and > 3; insufficient, excessive, negative and fractional counts are rejected', exact.every(([c, n]) => contract.isMomentList(item(c, n))) && wrong.every(([c, n]) => !contract.isMomentList(item(c, n))) && contract.isMomentList([]), { exact: exact.map(([c, n]) => contract.isMomentList(item(c, n))), wrong: wrong.map(([c, n]) => contract.isMomentList(item(c, n))) });
  check('R25 contract negative control (646bedbe): the previous validator ACCEPTS insufficient previews and REJECTS a zero-participant item', prevContract.isMomentList(item(2, 1)) && prevContract.isMomentList(item(3, 0) .map((x) => ({ ...x, participantCount: 1 }))) && !prevContract.isMomentList(item(0, 0)));
  const routes = ['groups/route.ts', 'groups/[groupId]/route.ts', 'groups/[groupId]/members/route.ts', 'moments/route.ts', 'moments/[momentId]/route.ts', 'moments/[momentId]/participants/route.ts'].map((f) => fs.readFileSync(path.join(WEB, 'app', 'api', f), 'utf8'));
  // 39310 (converged): AUTH owns the six route files; on the combined tree they are byte-identical to AUTH's accepted
  // standalone head (96e8d160) and attest their documented non-mutation rejections through the shared module.
  const routeFiles = ['groups/route.ts', 'groups/[groupId]/route.ts', 'groups/[groupId]/members/route.ts', 'moments/route.ts', 'moments/[momentId]/route.ts', 'moments/[momentId]/participants/route.ts'];
  let sameAsAuth: boolean | null = null;
  try { execFileSync('git', ['cat-file', '-e', '96e8d160^{commit}'], { stdio: 'ignore' }); sameAsAuth = routeFiles.every((f) => execFileSync('git', ['show', `96e8d160:apps/web/app/api/${f}`], { encoding: 'utf8' }) === fs.readFileSync(path.join(WEB, 'app', 'api', f), 'utf8')); } catch { console.log('SKIP AUTH route identity: 96e8d160 not in this checkout'); }
  check('the six /api/groups* and /api/moments* route files are AUTH\'s (byte-identical to 96e8d160) and attest not-applied rejections through the shared contract module', sameAsAuth !== false && routes.every((x) => /from '@\/lib\/writeOutcomeContract'|writeOutcomeContract'/.test(x) && /markNotApplied/.test(x)));
  const g = fs.readFileSync(path.join(WEB, 'components', 'MyGroups.tsx'), 'utf8'), m = fs.readFileSync(path.join(WEB, 'components', 'MyMoments.tsx'), 'utf8');
  check('source: no write funnel turns an unreadable body into a result (no `.json().catch(() => null)`), no automatic retry loop, one request call per funnel (through the operation-bound view fetch)', [g, m].every((s) => !/\.json\(\)\.catch\(\(\) => null\)/.test(s) && (s.match(/res = await fetchImpl\(url, \{ method/g) ?? []).length === 1 && !/boundFetch\(/.test(s) && !/retry\s*\(|for \(let attempt/.test(s)));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
