/**
 * AURA-ANDROID-REL-04 R20 (ticket 39273; verification 39268 NO-GO: G10 open) -- retired evidence IDENTITY.
 *
 * 39268 showed that R19 used a 32-bit fingerprint (FNV-1a + length) as the identity of a retired entry: two DISTINCT
 * entries with the same fingerprint overwrote one another, one intent disappeared and, depending on array order, an
 * ordinary matching Save was sent under a fresh id. R20 keeps the fingerprint only as an index; two entries are the
 * same evidence only when their canonical content is equal, and distinct contents in one bucket are ranked by their
 * sorted canonical order (never by position).
 *
 *   W   the reviewer's exact witness (two titles colliding under R19's fingerprint) on the UNCHANGED R19
 *       implementation (vendored from 111cd4e, checked against git) and on R20, in both pair orders and all six
 *       three-entry orders
 *   C   deliberate collisions under R20's OWN fingerprint (found by deterministic search): a colliding pair in both
 *       orders, a colliding triple in all six orders, a pair plus an unrelated entry in all six orders
 *   D   valid deduplication only on equal canonical content: byte-identical entries, the same content with another
 *       key order, and identical copies mixed with a colliding distinct entry
 *   M   incomplete / malformed evidence stays fail-closed: colliding incomplete aura_q4 keys fence every candidate id,
 *       colliding untitled entries stay distinct
 *   S   discard: two different retired bodies under one id never read as one (marker payload null); identical
 *       bodies keep the exact payload
 *   N17 restores fingerprint-as-identity; N18 ranks by insertion order; N19 restores the one-payload-per-id map --
 *       each is detected
 *
 * Every case checks: every distinct intent is evidence; a matching ordinary Save is withheld (0 POSTs, no row); an
 * unrelated Save is confirmed; retired bytes and IndexedDB are unchanged (no send, deletion or settlement); the
 * decision is identical in every order.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R20EvidenceIdentity.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { Device, WEB, addUser, check, clearQueueDb, closeAllTabs, finish, idbFault, logsOf, openTab, payload, queueDump, resetStore, storage } from './rel04AccountIsolationHarness';
import { collidingTitles, canonOf as canonOfEntry } from './rel04R20Collisions';

const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const FX = path.join(__dirname, 'fixtures', 'rel04-r19-head');
const fx = (n: string) => fs.readFileSync(path.join(FX, n), 'utf8');
const src = (n: string) => fs.readFileSync(path.join(WEB, 'lib', n), 'utf8');
const R19_IMPL = '111cd4ef0789f30e50f3036e3a4e160d8eb7a5a5';
const gitHas = (c: string) => { try { execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };
(function provenance() {
  if (!gitHas(R19_IMPL)) { console.log(`SKIP fixture re-check: ${R19_IMPL.slice(0, 7)} not in this checkout (shallow clone); fixtures used as vendored`); return; }
  for (const f of ['offlineHabitQueue', 'activitySync', 'habitLogSyncPolicy', 'pendingReplayReconciliation']) {
    check(`fixture rel04-r19-head/${f}.ts.txt == ${R19_IMPL.slice(0, 7)} apps/web/lib/${f}.ts`, execFileSync('git', ['show', `${R19_IMPL}:apps/web/lib/${f}.ts`], { encoding: 'utf8', maxBuffer: 1 << 26 }) === fx(`${f}.ts.txt`));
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
const A = '29eefcf3-4fb5-4de2-8bb5-8c1bf1fe2f76' /* r20-account-a */;
addUser(A, 'r20a@example.invalid');
const route = '/api/habit-logs';
async function fresh() { resetStore(); storage.clear(); storage.fail = { get: false, set: false, remove: false }; idbFault.open = false; idbFault.read = false; idbFault.write = false; closeAllTabs(); await clearQueueDb(); }
type Stack = { q: any; sync: any; acct: any };
type Impl = { name: string; tab: (id: string) => Stack };
const CUR: Impl = { name: 'R20', tab: (id) => { const t = openTab(id); return { q: t.q, sync: t.sync, acct: t.acct }; } };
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
const R19 = stackOf('R19', { q: fx('offlineHabitQueue.ts.txt'), sync: fx('activitySync.ts.txt'), policy: fx('habitLogSyncPolicy.ts.txt'), recon: fx('pendingReplayReconciliation.ts.txt') });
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
async function evaluate(impl: Impl, entries: unknown[], tag: string, saveTitles?: string[]): Promise<Outcome> {
  await fresh();
  const s = await tab(impl);
  const raw = JSON.stringify(entries);
  storage.setItem(v2Key, raw);
  const before = await idbKey();
  const decision = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
  const items = decision.filter((o) => !o.attributable).map((o) => [o.clientRequestId, (o.intents ?? []).map((i: any) => i.activityTitle).sort()] as [string, string[]]).sort((a, b) => a[0].localeCompare(b[0]));
  const p0 = posts();
  const withheld: Record<string, string> = {};
  for (const t of saveTitles ?? [...new Set(entries.map(title).filter((x): x is string => x !== null))]) withheld[t] = (await submitNew(s, t, `${tag}-${n++}`)).kind;
  const matchingPosts = posts() - p0;
  const bytesKept = storage.getItem(v2Key) === raw;
  const idbKept = (await idbKey()) === before;
  const unrelated = (await submitNew(s, 'Unrelated R20 activity', `${tag}-unrelated-${n++}`)).kind;
  return { items, withheld, unrelated, posts: matchingPosts, rows: logsOf(A).filter((l: any) => l.activityTitle !== 'Unrelated R20 activity').length, bytesKept, idbKept };
}
const allWithheld = (o: Outcome) => Object.values(o.withheld).length > 0 && Object.values(o.withheld).every((k) => k === 'recovery-required');
const intentsOf = (o: Outcome) => o.items.flatMap(([, t]) => t).sort();
const safe = (o: Outcome, distinctTitles: string[], distinctItems: number) =>
  o.items.length === distinctItems && JSON.stringify(intentsOf(o)) === JSON.stringify([...distinctTitles].sort()) && allWithheld(o) && o.posts === 0 && o.rows === 0 && o.unrelated === 'confirmed' && o.bytesKept && o.idbKept;
const sameDecision = (os: Outcome[]) => os.every((o) => JSON.stringify(o.items) === JSON.stringify(os[0].items));

async function main() {
  // ================================================================ W: the reviewer's exact witness (39268)
  {
    const one = 'Review jclgtsqbdtkd', two = 'Review sxzufhisgdjn', three = 'Unrelated synthetic retired entry';
    const sets = [...perms([one, two]), ...perms([one, two, three])];
    const out: Record<string, Outcome[]> = { R19: [], R20: [] };
    for (const impl of [R19, CUR]) for (const p of sets) out[impl.name].push(await evaluate(impl, p.map((activityTitle) => ({ activityTitle })), `w-${impl.name}`, [one, two]));
    console.log('W ' + JSON.stringify({ R19: out.R19.map((o) => ({ items: o.items.length, intents: intentsOf(o), withheld: o.withheld, posts: o.posts })), R20: out.R20.map((o) => ({ items: o.items.length, withheld: o.withheld, posts: o.posts })) }));
    check('W R19 (negative control) reproduces 39268: in every one of the 8 orders a distinct colliding intent disappears, and in some orders a matching ordinary Save is SENT under a fresh id', out.R19.every((o, i) => intentsOf(o).length === sets[i].length - 1) && out.R19.some((o) => o.posts > 0));
    check('W R20: all 8 orders keep every distinct intent as its own item, withhold both matching Saves (0 POSTs, no row), keep the unrelated Save usable and leave bytes / IndexedDB unchanged', out.R20.every((o, i) => safe(o, sets[i].filter((t) => t !== three).concat(sets[i].includes(three) ? [three] : []), sets[i].length)));
    check('W R20: the pair and the triple are each decided identically in every order', sameDecision(out.R20.slice(0, 2)) && sameDecision(out.R20.slice(2)));
  }

  // ================================================================ C: deliberate collisions under R20's own fingerprint
  const make = (t: string) => ({ activityTitle: t });
  const pair = collidingTitles(identity, make, 2);
  const triple = collidingTitles(identity, make, 3);
  const canonOf = (t: string) => canonOfEntry(identity, make(t));
  console.log('COLLISIONS ' + JSON.stringify({ pair, triple: { titles: triple.titles, fp: triple.fp } }));
  check('C the search found DISTINCT canonical entries sharing one R20 fingerprint (a pair and a triple)', new Set(pair.titles.map(canonOf)).size === 2 && new Set(pair.titles.map((t) => identity.fingerprint(canonOf(t)))).size === 1 && new Set(triple.titles.map(canonOf)).size === 3 && new Set(triple.titles.map((t) => identity.fingerprint(canonOf(t)))).size === 1);
  {
    const unrelated = 'Unrelated retired R20 entry';
    const cases: Array<{ label: string; sets: string[][]; distinct: (p: string[]) => string[] }> = [
      { label: 'colliding pair, both orders', sets: perms(pair.titles), distinct: (p) => p },
      { label: 'colliding triple, all six orders', sets: perms(triple.titles), distinct: (p) => p },
      { label: 'colliding pair + an unrelated entry, all six orders', sets: perms([...pair.titles, unrelated]), distinct: (p) => p },
    ];
    for (const c of cases) {
      const os: Outcome[] = [];
      for (const p of c.sets) os.push(await evaluate(CUR, p.map(make), 'c', p.filter((t) => t !== unrelated)));
      console.log('C ' + c.label + ' ' + JSON.stringify(os.map((o) => ({ items: o.items, withheld: o.withheld, posts: o.posts }))));
      check(`C ${c.label}: every distinct intent is its own item; every matching Save withheld (0 POSTs, no row); unrelated Save confirmed; bytes / IndexedDB unchanged`, os.every((o, i) => safe(o, c.distinct(c.sets[i]), c.sets[i].length)));
      check(`C ${c.label}: decided identically in every order`, sameDecision(os));
    }
  }

  // ================================================================ D: valid deduplication only on equal canonical content
  {
    const [x, y] = pair.titles;
    const same = await evaluate(CUR, [make(x), make(x)], 'd1');
    check('D byte-identical entries are the same evidence: ONE item, its intent kept, the matching Save withheld', safe(same, [x], 1));
    const keyOrder = await evaluate(CUR, [{ activityTitle: x, activityId: 'act-r20' }, { activityId: 'act-r20', activityTitle: x }], 'd2');
    check('D the same content with another key order is the same evidence: ONE item', safe(keyOrder, [x], 1));
    const differs = await evaluate(CUR, [{ activityTitle: x, notes: 'first body' }, { activityTitle: x, notes: 'second body' }], 'd3');
    check('D the same title with different content is NOT merged: TWO items, matching Save withheld', differs.items.length === 2 && allWithheld(differs) && differs.posts === 0 && differs.unrelated === 'confirmed');
    const mixed: Outcome[] = [];
    for (const p of [[x, y, x], [x, x, y], [y, x, x]]) mixed.push(await evaluate(CUR, p.map(make), 'd4'));
    check('D identical copies beside a COLLIDING distinct entry: exactly TWO items in every order (one per distinct content), both intents kept, decided identically', mixed.every((o) => safe(o, [x, y], 2)) && sameDecision(mixed));
  }

  // ================================================================ M: incomplete / malformed evidence stays fail-closed
  {
    const [x, y] = pair.titles;
    await fresh();
    const s = await tab(CUR);
    // incomplete aura_q4 keys (no record part) whose values collide: each fences the ids it may stand for
    storage.setItem(`aura_q4:${A}:inc-r20-a`, JSON.stringify(make(x)));
    storage.setItem(`aura_q4:${A}:inc-r20-b`, JSON.stringify(make(y)));
    const before = lsSnapshot(), idb0 = await idbKey();
    const d = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
    const p0 = posts();
    const ra = await s.sync.submitActivityLog(payload('Other activity A', 'inc-r20-a') as any, 't', dev.fetch as any);
    const rb = await s.sync.submitActivityLog(payload('Other activity B', 'inc-r20-b') as any, 't', dev.fetch as any);
    const rx = await submitNew(s, x, 'm-new-x'), ry = await submitNew(s, y, 'm-new-y');
    const sent = posts() - p0;
    const untouched = lsSnapshot() === before && (await idbKey()) === idb0;
    const unrelated = (await submitNew(s, 'Unrelated R20 activity', 'm-unrelated')).kind;
    console.log('M ' + JSON.stringify({ items: d.map((o) => [o.clientRequestId, o.status, o.candidates, (o.intents ?? []).map((i: any) => i.activityTitle)]), ra: ra.kind, rb: rb.kind, rx: rx.kind, ry: ry.kind, sent, unrelated }));
    check('M colliding incomplete aura_q4 entries: both intents kept; NEITHER candidate id can be sent; neither matching Save is sent; unrelated Save confirmed; bytes / IndexedDB untouched by the refusals', d.length >= 2 && ra.kind !== 'confirmed' && rb.kind !== 'confirmed' && rx.kind === 'recovery-required' && ry.kind === 'recovery-required' && sent === 0 && unrelated === 'confirmed' && untouched);
    const untitled = await evaluate(CUR, [{ notes: x }, { notes: y }].map((e) => e), 'm2', []);
    const untitledPair = collidingTitles(identity, (t) => ({ notes: t }), 2);
    const untitled2 = await evaluate(CUR, untitledPair.titles.map((t) => ({ notes: t })), 'm3', []);
    check('M colliding UNTITLED entries (no readable intent) stay two distinct items; the unrelated Save is still usable', untitled.items.length === 2 && untitled2.items.length === 2 && untitled2.unrelated === 'confirmed' && untitled2.bytesKept);
  }

  // ================================================================ S: discard never collapses two retired bodies under one id
  {
    const discardMarker = async (impl: Impl, entries: unknown[]) => {
      await fresh();
      const s = await tab(impl);
      storage.setItem(v2Key, JSON.stringify(entries));
      const snap = await s.q.readOwnedQueue(A);
      const r = await s.q.discardOwned(A, snap, { tab: 'disc' });
      const d = await queueDump();
      const m = d.tombstones.find((t: any) => t.clientRequestId === 'disc-r20');
      return { removed: r.removed + r.cleanupPending, payload: m ? m.payload : undefined, posts: posts() };
    };
    const b1 = { ...payload('Discard body one', 'disc-r20'), ownerUserId: A, tempId: 't1' };
    const b2 = { ...b1, activityTitle: 'Discard body two' };
    const p0 = posts();
    const r19 = await discardMarker(R19, [b1, b2]);
    const r20 = await discardMarker(CUR, [b1, b2]);
    const r20same = await discardMarker(CUR, [b1, { ...b1 }]);
    const exact = identity && (await (async () => { await fresh(); const s = await tab(CUR); return s.q.canonicalPayload(b1); })());
    console.log('S ' + JSON.stringify({ r19, r20, r20same }));
    check('S R19 (negative control): two different retired bodies under one id are discarded with ONE body named (the last one overwrote the other)', typeof r19.payload === 'string' && r19.payload.includes('Discard body two'));
    check('S R20: two different retired bodies under one id are discarded with NO single payload (null); identical bodies keep the exact payload; nothing sent', r20.payload === null && r20same.payload === exact && posts() === p0);
  }

  // ================================================================ negative controls
  {
    const [x, y] = pair.titles;
    const N17 = mutant('N17-fingerprint-identity', [['      for (const x of pending) if (x.canon !== null) unattributed(`retired:${src.key}#${x.fp}.${buckets.get(x.fp)!.indexOf(x.canon)}`, x.intent, 0, x.candidates);', '      for (const x of pending) if (x.canon !== null) unattributed(`retired:${src.key}#${x.fp}`, x.intent, 0, x.candidates);']]);
    const n17 = [await evaluate(N17, [make(x), make(y)], 'n17', [x, y]), await evaluate(N17, [make(y), make(x)], 'n17', [x, y])];
    console.log('N17 ' + JSON.stringify(n17.map((o) => ({ items: o.items, withheld: o.withheld, posts: o.posts }))));
    check('N17 treating the fingerprint as identity (the R19 rule) is detected: a colliding intent disappears and a matching Save is sent in one order', n17.every((o) => o.items.length === 1) && n17.some((o) => o.posts > 0));
    const N18 = mutant('N18-insertion-rank', [['      for (const b of buckets.values()) b.sort();\n', '']]);
    const n18 = [await evaluate(N18, [make(x), make(y)], 'n18'), await evaluate(N18, [make(y), make(x)], 'n18')];
    check('N18 ranking colliding entries by insertion order is detected: the decision differs between orders', !sameDecision(n18));
    const N19 = mutant('N19-one-payload-per-id', [['          for (const x of src.intents) if (x.crid === crid) { if (x.payload === null) incomplete = true; else payloads.add(x.payload); }', '          if (src.payloads?.[crid]) payloads.add(src.payloads[crid]);']] /* R21: re-pointed */);
    await fresh();
    const s = await tab(N19);
    const b1 = { ...payload('Discard body one', 'disc-r20'), ownerUserId: A, tempId: 't1' };
    storage.setItem(v2Key, JSON.stringify([b1, { ...b1, activityTitle: 'Discard body two' }]));
    await s.q.discardOwned(A, await s.q.readOwnedQueue(A), { tab: 'disc' });
    const m = (await queueDump()).tombstones.find((t: any) => t.clientRequestId === 'disc-r20');
    check('N19 restoring the one-payload-per-id map is detected: the discard names a single body', typeof m?.payload === 'string');
  }

  // ================================================================ source pins
  {
    const q = src('offlineHabitQueue.ts');
    check('source: evidence identity is canonical content; the fingerprint only indexes a bucket; distinct contents are ranked by sorted canonical order', /canon: string \| null/.test(q) && /buckets\.get\(x\.fp\)!\.indexOf\(x\.canon\)/.test(q) && /for \(const b of buckets\.values\(\)\) b\.sort\(\);/.test(q) && !/#\$\{x\.fp\}`/.test(q));
    check('source: discard collects every entry\'s own payload (never one per id)', /for \(const x of src\.intents\) if \(x\.crid === crid\) \{ if \(x\.payload === null\) incomplete = true; else payloads\.add\(x\.payload\); \}/.test(q) /* R21 */);
  }
  finish();
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
