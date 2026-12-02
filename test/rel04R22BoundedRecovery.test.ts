/**
 * AURA-ANDROID-REL-04 R22 (ticket 39282; verification 39278 NO-GO: bounded recovery + discard integrity; G10 CLOSED)
 *
 *   L   bounded recovery: the 1 MiB limit in actual UTF-8 bytes (2-, 3- and 4-byte characters at the exact boundary
 *       and one past it); the 20,000-node limit enforced BEFORE children are read (wide arrays, wide objects, nested
 *       wide arrays -- instrumented reads); depth 64 unchanged; a limit failure keeps the evidence uncertain
 *       (separate items, matching Save withheld)
 *   W   the exact 39278 witnesses: limits and contradictory-discard, on vendored R21 (1162622) and on R22
 *   D   conservative discard: contradictory retired candidate (both orders), contradictory IndexedDB copy,
 *       unreadable account-scoped v2 value, id-less retired entry, unreadable IndexedDB record -> payload UNKNOWN;
 *       comparable control exact; an unrelated request keeps its exact payload; order-independent; cleanup and
 *       account boundaries unchanged (ambiguous bytes / copies kept, no POST, no other request touched)
 *   N23 string-length size accounting; N24 reading children before the node check; N25 ignoring contradictory
 *       candidates; N26 ignoring unreadable sources -- each detected
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R22BoundedRecovery.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { Device, WEB, addUser, check, clearQueueDb, closeAllTabs, finish, idbFault, logsOf, openTab, payload, queueDump, resetStore, storage } from './rel04AccountIsolationHarness';
import { collidingTitles, canonOf as canonOfEntry } from './rel04R20Collisions';

const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const FX = path.join(__dirname, 'fixtures', 'rel04-r21-head');
const fx = (n: string) => fs.readFileSync(path.join(FX, n), 'utf8');
const src = (n: string) => fs.readFileSync(path.join(WEB, 'lib', n), 'utf8');
const R19_IMPL = '11626224057e998f4c7d49b9c3a3051ef005e27d'; // R21 head (runtime = dde6e70a)
const gitHas = (c: string) => { try { execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };
(function provenance() {
  if (!gitHas(R19_IMPL)) { console.log(`SKIP fixture re-check: ${R19_IMPL.slice(0, 7)} not in this checkout (shallow clone); fixtures used as vendored`); return; }
  for (const f of ['offlineHabitQueue', 'activitySync', 'habitLogSyncPolicy', 'pendingReplayReconciliation']) {
    check(`fixture rel04-r21-head/${f}.ts.txt == ${R19_IMPL.slice(0, 7)} apps/web/lib/${f}.ts`, execFileSync('git', ['show', `${R19_IMPL}:apps/web/lib/${f}.ts`], { encoding: 'utf8', maxBuffer: 1 << 26 }) === fx(`${f}.ts.txt`));
  }
})();

function compile(source: string, fakeFile: string, overrides: Record<string, unknown> = {}) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const m = new Module(fakeFile, module);
  m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile));
  const orig = m.require.bind(m);
  m.require = (id: string) => (id in overrides ? overrides[id] : orig(id));
  m._compile(js, fakeFile);
  return m.exports;
}
function patched(source: string, edits: Array<[string, string]>): string {
  let s = source;
  for (const [a, b] of edits) { if (!s.includes(a)) throw new Error(`negative-control patch does not apply: ${a.slice(0, 90)}`); s = s.split(a).join(b); }
  return s;
}
const lib = (n: string) => path.join(WEB, 'lib', n);
let seq = 0;
const A = 'b310e3ff-9d69-40fe-8972-29f4d51f93df' /* r22-account-a */;
addUser(A, 'r22a@example.invalid');
const route = '/api/habit-logs';
async function fresh() { resetStore(); storage.clear(); storage.fail = { get: false, set: false, remove: false }; idbFault.open = false; idbFault.read = false; idbFault.write = false; closeAllTabs(); await clearQueueDb(); }
type Stack = { q: any; sync: any; acct: any };
type Impl = { name: string; tab: (id: string) => Stack };
const CUR: Impl = { name: 'R22', tab: (id) => { const t = openTab(id); return { q: t.q, sync: t.sync, acct: t.acct }; } };
function stackOf(name: string, sources: { q: string; sync: string; policy: string; recon: string }): Impl {
  return {
    name,
    tab: (id) => {
      const t = openTab(id);
      const policy = compile(sources.policy, lib(`habitLogSyncPolicy.${name}.${seq++}.js`));
      const recon = compile(sources.recon, lib(`pendingReplayReconciliation.${name}.${seq++}.js`));
      const q = compile(sources.q, lib(`offlineHabitQueue.${name}.${seq++}.js`), { './habitLogSyncPolicy': policy, './pendingReplayReconciliation': recon });
      const sync = compile(sources.sync, lib(`activitySync.${name}.${seq++}.js`), { './offlineHabitQueue': q, './habitLogSyncPolicy': policy, './pendingReplayReconciliation': recon });
      return { q, sync, acct: t.acct };
    },
  };
}
const R21 = stackOf('R21', { q: fx('offlineHabitQueue.ts.txt'), sync: fx('activitySync.ts.txt'), policy: fx('habitLogSyncPolicy.ts.txt'), recon: fx('pendingReplayReconciliation.ts.txt') });
const current = { q: src('offlineHabitQueue.ts'), sync: src('activitySync.ts'), policy: src('habitLogSyncPolicy.ts'), recon: src('pendingReplayReconciliation.ts') };
const mutant = (name: string, edits: Array<[string, string]>) => stackOf(name, { ...current, q: patched(current.q, edits) });

const dev = new Device();
dev.extra['/api/plans'] = () => [];
dev.extra['/api/habits'] = () => [];
let n = 0;
async function tab(impl: Impl) { dev.signIn(A); const s = impl.tab(`${impl.name}-${n++}`); await s.acct.fetchVerifiedSession(dev.fetch as any); return s; }
const posts = () => dev.count('POST', route);
const lsSnapshot = () => JSON.stringify([...Array(storage.length)].map((_, i) => storage.key(i)).filter(Boolean).sort().map((k) => [k, storage.getItem(k as string)]));
const idbKey = async () => { const d = await queueDump(); const norm = (xs: any[]) => JSON.stringify([...xs].sort((a, b) => String(a.recordId ?? a.key).localeCompare(String(b.recordId ?? b.key)))); return [norm(d.records), norm(d.tombstones), norm(d.claims)].join('|'); };
const submitNew = (s: Stack, title: string, id: string) => s.sync.submitActivityLog(payload(title, id) as any, 't-new', dev.fetch as any, undefined, { newOperation: { activityTitle: title } });
const perms = <T,>(xs: T[]): T[][] => xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
const v2Key = `offline_habit_queue_v2:${A}`;
const identity = require(lib('offlineHabitQueue')).__retiredEvidenceIdentityForTests;
const title = (e: any) => (e && typeof e.activityTitle === 'string' ? e.activityTitle : null);

type Outcome = { items: Array<[string, string[]]>; withheld: Record<string, string>; unrelated: string; posts: number; rows: number; bytesKept: boolean; idbKept: boolean };
/** One retired v2 array (`entries`, in this order): the decision, then an ordinary Save of every title it holds and an unrelated Save. */
async function evaluate(impl: Impl, entries: unknown[] | { raw: string; titles: Array<string | null> }, tag: string, saveTitles?: string[]): Promise<Outcome> {
  await fresh();
  const s = await tab(impl);
  const raw = Array.isArray(entries) ? JSON.stringify(entries) : entries.raw;
  const titles = Array.isArray(entries) ? entries.map(title) : entries.titles;
  storage.setItem(v2Key, raw);
  const before = await idbKey();
  const decision = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
  const items = decision.filter((o) => !o.attributable).map((o) => [o.clientRequestId, (o.intents ?? []).map((i: any) => i.activityTitle).sort()] as [string, string[]]).sort((a, b) => a[0].localeCompare(b[0]));
  const p0 = posts();
  const withheld: Record<string, string> = {};
  for (const t of saveTitles ?? [...new Set(titles.filter((x): x is string => x !== null))]) withheld[t] = (await submitNew(s, t, `${tag}-${n++}`)).kind;
  const matchingPosts = posts() - p0;
  const bytesKept = storage.getItem(v2Key) === raw;
  const idbKept = (await idbKey()) === before;
  const unrelated = (await submitNew(s, 'Unrelated R22 activity', `${tag}-unrelated-${n++}`)).kind;
  return { items, withheld, unrelated, posts: matchingPosts, rows: logsOf(A).filter((l: any) => l.activityTitle !== 'Unrelated R22 activity').length, bytesKept, idbKept };
}
const allWithheld = (o: Outcome) => Object.values(o.withheld).length > 0 && Object.values(o.withheld).every((k) => k === 'recovery-required');
const intentsOf = (o: Outcome) => o.items.flatMap(([, t]) => t).sort();
const safe = (o: Outcome, distinctTitles: string[], distinctItems: number) =>
  o.items.length === distinctItems && JSON.stringify(intentsOf(o)) === JSON.stringify([...distinctTitles].sort()) && allWithheld(o) && o.posts === 0 && o.rows === 0 && o.unrelated === 'confirmed' && o.bytesKept && o.idbKept;
const sameDecision = (os: Outcome[]) => os.every((o) => JSON.stringify(o.items) === JSON.stringify(os[0].items));


const L = require(lib('offlineHabitQueue')).CANONICAL_LIMITS;
const counted = <T extends object>(target: T, box: { reads: number }) => new Proxy(target, { get(t, k, r) { if (typeof k === 'string' && (/^\d+$/.test(k) || !Array.isArray(t))) box.reads++; return Reflect.get(t, k, r); } });

async function main() {
  const c = identity.canonicalContent;
  const bytesOf = (o: any) => (o.ok ? Buffer.byteLength(o.canon, 'utf8') : -1);
  // ================================================================ L: UTF-8 byte boundary
  {
    const B = L.bytes, frame = 5 + 2; // 'json:' + the two quotes
    const rows: any[] = [];
    for (const [label, ch, w] of [['2-byte é', 'é', 2], ['3-byte 界', '界', 3], ['4-byte 😀', '\u{1F600}', 4], ['1-byte a', 'a', 1]] as Array<[string, string, number]>) {
      const n = Math.floor((B - frame) / w);
      const at = c(ch.repeat(n)), over = c(ch.repeat(n + 1));
      rows.push({ label, n, atOk: at.ok, atBytes: bytesOf(at), over: over.ok ? 'ok' : over.reason });
    }
    console.log('L-utf8 ' + JSON.stringify(rows));
    check('L the 1 MiB limit is measured in UTF-8 bytes: for 1-, 2-, 3- and 4-byte characters the largest value that fits succeeds (output <= 1 MiB) and one more character fails with `size`', rows.every((r) => r.atOk && r.atBytes <= B && r.over === 'size'));
    check('L the 39278 multibyte value (400,000 x 界, 1,200,007 UTF-8 bytes) fails with `size`', (c('界'.repeat(400_000)) as any).reason === 'size');
    const keyMb = c({ ['界'.repeat(349_600)]: 1 });
    const raw3 = c(undefined, '界'.repeat(349_600));
    check('L object keys and unparseable raw text are counted in UTF-8 bytes too', !keyMb.ok && (keyMb as any).reason === 'size' && !raw3.ok && (raw3 as any).reason === 'size');
    const huge = 'x'.repeat(8 * B);
    const t0 = Date.now(); const h = c(huge); const ms = Date.now() - t0;
    check(`L an 8 MiB string fails before it is serialized (${ms} ms)`, !h.ok && (h as any).reason === 'size' && ms < 200);
  }
  // ================================================================ L: node limit before reading children
  {
    const wideA = { reads: 0 }, wideO = { reads: 0 }, nested = { reads: 0 };
    const wa = c(counted(Array(25_000).fill(0), wideA));
    const obj: Record<string, number> = {}; for (let i = 0; i < 25_000; i++) obj['k' + i] = i;
    const wo = c(counted(obj, wideO));
    const outer = Array.from({ length: 100 }, () => counted(Array(300).fill(0), nested));
    const wn = c(outer);
    const atLimit = c(Array(L.nodes - 1).fill(0)), overLimit = c(Array(L.nodes).fill(0));
    console.log('L-nodes ' + JSON.stringify({ wa, wideArrayReads: wideA.reads, wo, wideObjectValueReads: wideO.reads, wn, nestedReads: nested.reads, atLimit: atLimit.ok, overLimit }));
    check('L a 25,000-element array fails with `nodes` after ZERO child reads (39278 counted 25,000)', !wa.ok && (wa as any).reason === 'nodes' && wideA.reads === 0);
    check('L a 25,000-key object fails with `nodes` without reading any value', !wo.ok && (wo as any).reason === 'nodes' && wideO.reads === 0);
    check('L nested wide arrays (100 x 300 = 30,100 values) fail with `nodes` after fewer than 20,000 child reads', !wn.ok && (wn as any).reason === 'nodes' && nested.reads < L.nodes);
    let d63: any = 0; for (let i = 0; i < L.depth; i++) d63 = [d63];
    check('L the node boundary (root + 19,999 children succeeds, + 20,000 fails) and depth 64 (64 levels succeed, 65 fail) are unchanged', atLimit.ok && !overLimit.ok && (overLimit as any).reason === 'nodes' && c(d63).ok && (c([d63]) as any).reason === 'depth');
  }
  // ================================================================ L: a limit failure keeps the evidence uncertain
  {
    const one = 'Review jclgtsqbdtkd', two = 'Review sxzufhisgdjn';
    const big = '界'.repeat(400_000);
    const os: Outcome[] = [];
    for (const p of perms([one, two])) os.push(await evaluate(CUR, p.map((t) => ({ activityTitle: t, notes: big })), 'l-size', [one, two]));
    const wide = Array(25_000).fill(0);
    for (const p of perms([one, two])) os.push(await evaluate(CUR, p.map((t) => ({ activityTitle: t, wide })), 'l-nodes', [one, two]));
    console.log('L-evidence ' + JSON.stringify(os.map((o) => ({ items: o.items, withheld: o.withheld, posts: o.posts }))));
    check('L entries failing the byte or node limit stay SEPARATE items with their readable intent in both orders; both matching Saves withheld (0 POSTs, no row); unrelated Save confirmed; bytes / IndexedDB unchanged', os.every((o) => safe(o, [one, two], 2)) && sameDecision(os.slice(0, 2)) && sameDecision(os.slice(2)));
  }

  // ================================================================ D: conservative discard
  const id = 'confirmed-id', alternate = 'ambiguous-id';
  const first = { ...payload('Known entry', id), ownerUserId: A, tempId: 'known' };
  const other = { ...first, activityTitle: 'Conflicting survivor', clientRequestId: alternate };
  const contradictory = { ...other, clientRequestId: id, ownerUserId: 'contradictory-owner' };
  const unrelated = { ...payload('Unrelated retired request', 'unrelated-id'), ownerUserId: A, tempId: 'u' };
  const v2 = `offline_habit_queue_v2:${A}`;
  type Mode = { name: string; v2?: string; q3?: boolean; idb?: (s: Stack) => Promise<void>; want: 'exact' | 'null' };
  const putRec = async (s: Stack, rec: any) => { const db: IDBDatabase = await s.q.__openQueueDbForTests(); await new Promise<void>((ok, err) => { const tx = db.transaction('records', 'readwrite'); tx.oncomplete = () => ok(); tx.onerror = () => err(tx.error); tx.objectStore('records').put(rec); }); };
  const discardRun = async (impl: Impl, m: Mode) => {
    await fresh();
    const s = await tab(impl);
    const enq = await s.q.enqueueOwned({ ...payload('Unrelated operation', 'other-op'), ownerUserId: A, tempId: 'other' });
    if (m.v2 !== undefined) storage.setItem(v2, m.v2);
    if (m.q3) storage.setItem(`aura_q3:${A}:${id}`, JSON.stringify(first));
    if (m.idb) await m.idb(s);
    const before = lsSnapshot();
    const snap = await s.q.readOwnedQueue(A);
    const p0 = posts();
    await s.q.discardOwned(A, { ...snap, records: [] }, { tab: 'disc' });
    const d = await queueDump();
    const mk = (x: string) => d.tombstones.find((t: any) => t.clientRequestId === x);
    return { name: m.name, stored: enq.status, decision: mk(id)?.decision, payload: mk(id) ? mk(id).payload : undefined, unrelatedPayload: mk('unrelated-id')?.payload, otherOpKept: d.records.some((r: any) => r.clientRequestId === 'other-op'), otherOpMarker: !!mk('other-op'), contradictoryKept: d.records.some((r: any) => r.recordId === 'contradictory'), posts: posts() - p0, lsBefore: before, lsAfter: lsSnapshot(), canon: s.q.canonicalPayload };
  };
  const modes: Mode[] = [
    { name: 'comparable-control', v2: JSON.stringify([first]), want: 'exact' },
    { name: 'retired-conflict-first', v2: JSON.stringify([contradictory, first]), want: 'null' },
    { name: 'retired-conflict-last', v2: JSON.stringify([first, contradictory]), want: 'null' },
    { name: 'idb-conflict', v2: JSON.stringify([first]), idb: (s) => putRec(s, { recordId: 'contradictory', ownerUserId: A, clientRequestId: id, fmt: 'r8', queuedAt: 1, item: { ...other, recordId: 'contradictory' } }), want: 'null' },
    { name: 'opaque-v2', v2: '[{"clientRequestId":', q3: true, want: 'null' },
    { name: 'id-less-retired-entry', v2: JSON.stringify([first, { activityTitle: 'Entry naming no request id' }]), want: 'null' },
    { name: 'unreadable-idb-record', v2: JSON.stringify([first]), idb: (s) => putRec(s, { recordId: 'unreadable', ownerUserId: A, fmt: 'r8', queuedAt: 1, item: 'not a body' }), want: 'null' },
  ];
  {
    const res: Record<string, any> = {};
    for (const impl of [R21, CUR]) for (const m of modes) res[`${impl.name}-${m.name}`] = await discardRun(impl, m);
    const exact = res['R22-comparable-control'].canon(first);
    console.log('D ' + JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { decision: v.decision, payload: v.payload === null ? null : v.payload === undefined ? undefined : 'exact', otherOpKept: v.otherOpKept, otherOpMarker: v.otherOpMarker, posts: v.posts }]))));
    check('D R21 (negative control) reproduces 39278: contradictory retired (both orders), contradictory IndexedDB and unreadable v2 each leave an EXACT payload', ['retired-conflict-first', 'retired-conflict-last', 'idb-conflict', 'opaque-v2'].every((n) => typeof res[`R21-${n}`].payload === 'string'));
    check('D R22: every uncertain case records a request-level discard with payload UNKNOWN (null); the comparable control keeps the exact payload', modes.every((m) => { const v = res[`R22-${m.name}`]; return v.decision === 'discarded' && (m.want === 'exact' ? v.payload === exact : v.payload === null); }));
    check('D R22: boundaries unchanged -- the unrelated IndexedDB operation is kept and gets no marker; nothing is sent; the contradictory IndexedDB copy is kept', modes.every((m) => { const v = res[`R22-${m.name}`]; return v.stored === 'stored' && v.otherOpKept && !v.otherOpMarker && v.posts === 0; }) && res['R22-idb-conflict'].contradictoryKept);
    const opq = res['R22-opaque-v2'];
    check('D R22: the unreadable v2 bytes are not removed', opq.lsAfter.includes('[{\\"clientRequestId\\":'));
  }
  {
    const os = [];
    for (const p of perms([first, contradictory, unrelated])) os.push(await discardRun(CUR, { name: 'perm', v2: JSON.stringify(p), want: 'null' }));
    const exactU = os[0].canon(unrelated);
    console.log('D-perm ' + JSON.stringify(os.map((v) => ({ payload: v.payload, unrelated: v.unrelatedPayload === exactU }))));
    check('D order independence: known + contradictory candidate + unrelated request, all six orders -> the target is always unknown (null) and the unrelated request always keeps its EXACT payload', os.every((v) => v.decision === 'discarded' && v.payload === null && v.unrelatedPayload === exactU));
  }

  // ================================================================ negative controls
  {
    const N23 = mutant('N23-string-length-size', [['    bytes += utf8Bytes(piece);', '    bytes += piece.length;']]);
    const n23 = (await tab(N23)).q.__retiredEvidenceIdentityForTests.canonicalContent('界'.repeat(400_000));
    check('N23 counting UTF-16 length instead of UTF-8 bytes is detected (the multibyte value is accepted)', n23.ok === true);
    const N24 = mutant('N24-read-before-node-check', [['          if (x.length > left) return { ok: false, reason: \'nodes\' }; // before any child is read\n', ''], ['          nodes += x.length;\n', '          for (let i = 0; i < x.length; i++) { void x[i]; if (++nodes > CANONICAL_LIMITS.nodes) return { ok: false, reason: \'nodes\' }; }\n']]);
    const box = { reads: 0 };
    const n24 = (await tab(N24)).q.__retiredEvidenceIdentityForTests.canonicalContent(counted(Array(25_000).fill(0), box));
    check('N24 reading children before the node check is detected (child reads > 0)', !n24.ok && box.reads > 0);
    const N25 = mutant('N25-ignore-contradictory-candidates', [['src.intents.some((x) => x.crid === null && (x.candidates.length === 0 || x.candidates.includes(crid)))', 'src.intents.some((x) => x.crid === null && x.candidates.length === 0)'], ['(id.candidates.includes(crid) || id.candidates.length === 0)', '(id.candidates.length === 0)']]);
    const n25 = await discardRun(N25, modes[1]);
    check('N25 ignoring contradictory candidates is detected (exact payload asserted)', typeof n25.payload === 'string');
    const N26 = mutant('N26-ignore-unreadable-sources', [['if (sources.some((src) => !src.intents || src.intents.some(', 'if (sources.some((src) => src.intents && src.intents.some(']]);
    const n26 = await discardRun(N26, modes[4]);
    check('N26 ignoring an unreadable account-scoped source is detected (exact payload asserted)', typeof n26.payload === 'string');
  }
  finish();
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
