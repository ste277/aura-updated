/**
 * AURA-ANDROID-REL-04 R21 (ticket 39277; verification 39274 NO-GO: G10 open) -- CONSERVATIVE evidence recovery.
 *
 * Invariant: failure to establish equality never causes distinct evidence to be deduplicated.
 * 39274 showed (1) R20's canonical walk recursed, exhausted the stack on a 16,000-level nested value and fell back to
 * `raw:[object Object]`, so DISTINCT entries compared equal (last-entry wins; a fresh-id duplicate); (2) a discard
 * asserted an exact payload although another occurrence of the same request was incomplete.
 *
 *   K   canonicalization: the 39274 canonical probe's checks (ported to the explicit outcome), bounded and
 *       ITERATIVE (depth / node / size limits), failures are explicit and never equal to anything
 *   W1  the 39274 deep-permutation witness on vendored R20 (e823897) and on R21, all 8 orders
 *   W2  the 39274 discard witness (complete conflict, complete identical, damaged second / first) on R20 and R21
 *   U   uncomparable evidence: byte-identical deep entries stay two items; deep + shallow same title; untitled deep
 *       entries; a deep IDENTIFIED entry fences its request id while unrelated activity stays usable; order-independent
 *   S   discard: exact only when every occurrence establishes the same complete payload (incl. uncomparable and
 *       IndexedDB copies), all orders; an unrelated request keeps its exact payload
 *   N20 restores the lossy fallback; N21 ignores incomplete occurrences in discard; N22 merges uncomparable
 *       occurrences by label -- each is detected
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R21ConservativeEvidence.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { Device, WEB, addUser, check, clearQueueDb, closeAllTabs, finish, idbFault, logsOf, openTab, payload, queueDump, resetStore, storage } from './rel04AccountIsolationHarness';
import { collidingTitles, canonOf as canonOfEntry } from './rel04R20Collisions';

const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const FX = path.join(__dirname, 'fixtures', 'rel04-r20-head');
const fx = (n: string) => fs.readFileSync(path.join(FX, n), 'utf8');
const src = (n: string) => fs.readFileSync(path.join(WEB, 'lib', n), 'utf8');
const R19_IMPL = 'e823897e1ef0375c2fa729062248f59468ada82e'; // R20 head (runtime = 0f3b12d3)
const gitHas = (c: string) => { try { execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };
(function provenance() {
  if (!gitHas(R19_IMPL)) { console.log(`SKIP fixture re-check: ${R19_IMPL.slice(0, 7)} not in this checkout (shallow clone); fixtures used as vendored`); return; }
  for (const f of ['offlineHabitQueue', 'activitySync', 'habitLogSyncPolicy', 'pendingReplayReconciliation']) {
    check(`fixture rel04-r20-head/${f}.ts.txt == ${R19_IMPL.slice(0, 7)} apps/web/lib/${f}.ts`, execFileSync('git', ['show', `${R19_IMPL}:apps/web/lib/${f}.ts`], { encoding: 'utf8', maxBuffer: 1 << 26 }) === fx(`${f}.ts.txt`));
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
const A = '23aedd84-838c-4073-8d76-c777e178c33a' /* r21-account-a */;
addUser(A, 'r21a@example.invalid');
const route = '/api/habit-logs';
async function fresh() { resetStore(); storage.clear(); storage.fail = { get: false, set: false, remove: false }; idbFault.open = false; idbFault.read = false; idbFault.write = false; closeAllTabs(); await clearQueueDb(); }
type Stack = { q: any; sync: any; acct: any };
type Impl = { name: string; tab: (id: string) => Stack };
const CUR: Impl = { name: 'R21', tab: (id) => { const t = openTab(id); return { q: t.q, sync: t.sync, acct: t.acct }; } };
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
const R20 = stackOf('R20', { q: fx('offlineHabitQueue.ts.txt'), sync: fx('activitySync.ts.txt'), policy: fx('habitLogSyncPolicy.ts.txt'), recon: fx('pendingReplayReconciliation.ts.txt') });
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
  const unrelated = (await submitNew(s, 'Unrelated R21 activity', `${tag}-unrelated-${n++}`)).kind;
  return { items, withheld, unrelated, posts: matchingPosts, rows: logsOf(A).filter((l: any) => l.activityTitle !== 'Unrelated R21 activity').length, bytesKept, idbKept };
}
const allWithheld = (o: Outcome) => Object.values(o.withheld).length > 0 && Object.values(o.withheld).every((k) => k === 'recovery-required');
const intentsOf = (o: Outcome) => o.items.flatMap(([, t]) => t).sort();
const safe = (o: Outcome, distinctTitles: string[], distinctItems: number) =>
  o.items.length === distinctItems && JSON.stringify(intentsOf(o)) === JSON.stringify([...distinctTitles].sort()) && allWithheld(o) && o.posts === 0 && o.rows === 0 && o.unrelated === 'confirmed' && o.bytesKept && o.idbKept;
const sameDecision = (os: Outcome[]) => os.every((o) => JSON.stringify(o.items) === JSON.stringify(os[0].items));

const NEST = 16000;
const nested = '['.repeat(NEST) + '0' + ']'.repeat(NEST);
const deepRaw = (titles: Array<string | null>) => '[' + titles.map((t) => '{' + (t === null ? '' : '"activityTitle":' + JSON.stringify(t) + ',') + '"nested":' + nested + '}').join(',') + ']';
const deep = (titles: Array<string | null>) => ({ raw: deepRaw(titles), titles });
const eq = (a: any, b: any) => a.ok && b.ok && a.canon === b.canon;

async function main() {
  const c = identity.canonicalContent;
  // ================================================================ K: canonicalization
  {
    const a = { activityTitle: 'A', outer: { b: { q: 2, p: 1 }, a: [{ y: 2, x: 1 }, null] } };
    const b = { outer: { a: [{ x: 1, y: 2 }, null], b: { p: 1, q: 2 } }, activityTitle: 'A' };
    const k = { nestedOrder: eq(c(a), c(b)), arrayOrder: !eq(c([1, 2]), c([2, 1])), rawSeparation: !eq(c(undefined, '{broken'), c(undefined, '[broken')) && !eq(c(undefined, 'null'), c(null)), stringNull: !eq(c('null'), c(null)), unicode: !eq(c('é'), c('é')), distinctComplete: !eq(c({ ...a, activityTitle: 'B' }), c(a)) };
    console.log('K-39274 ' + JSON.stringify(k));
    check('K the 39274 canonical probe checks hold (nested key order, array order, raw separation, string vs null, unicode, distinct content)', Object.values(k).every(Boolean));
    const left = JSON.parse('{"activityTitle":"Earlier","nested":' + nested + '}'), right = JSON.parse('{"activityTitle":"Later","nested":' + nested + '}');
    const cl = c(left), cr = c(right);
    console.log('K-deep ' + JSON.stringify({ cl, cr }));
    check('K a 16,000-level value is an explicit FAILURE (depth), not a lossy string; two such distinct entries are never equal', !cl.ok && cl.reason === 'depth' && !cr.ok && !eq(cl, cr) && !eq(cl, cl));
    const L = require(lib('offlineHabitQueue')).CANONICAL_LIMITS;
    let at = 0 as any; for (let i = 0; i < L.depth - 1; i++) at = [at];
    let over = 0 as any; for (let i = 0; i < L.depth + 1; i++) over = [over];
    const wide = Array.from({ length: L.nodes + 1 }, (_, i) => i);
    const big = 'x'.repeat(L.bytes);
    let veryDeep: any = 0; for (let i = 0; i < 200_000; i++) veryDeep = [veryDeep];
    const t0 = Date.now(); const vd = c(veryDeep); const ms = Date.now() - t0;
    console.log('K-limits ' + JSON.stringify({ limits: L, atLimit: c(at).ok, over: c(over), wide: c(wide), big: c(big), unknownRaw: c(undefined), rawTooBig: c(undefined, big), veryDeep: vd, veryDeepMs: ms }));
    check('K limits: depth below the limit succeeds; over the depth, node or size limit fails explicitly; an unparseable value with no known text fails (never `raw:undefined` / `[object Object]`)', c(at).ok && !c(over).ok && (c(over) as any).reason === 'depth' && !c(wide).ok && (c(wide) as any).reason === 'nodes' && !c(big).ok && (c(big) as any).reason === 'size' && !c(undefined).ok && !c(undefined, big).ok);
    check(`K the walk is iterative and bounded: a 200,000-level value fails at the depth limit without exhausting the stack (${ms} ms)`, !vd.ok && vd.reason === 'depth' && ms < 2000);
    const src = fs.readFileSync(lib('offlineHabitQueue.ts'), 'utf8');
    const fn = src.slice(src.indexOf('function canonicalContent('), src.indexOf('/** R21: a stored entry'));
    check('K source: no lossy fallback (no String(v), no `raw:` without known raw text) and no recursive call in canonicalContent', !/String\(v\)/.test(fn) && !/canonicalContent\(/.test(fn.slice(30)) && !/walk\(/.test(fn));
  }

  const one = 'Review jclgtsqbdtkd', two = 'Review sxzufhisgdjn', three = 'Unrelated synthetic retired entry';
  // ================================================================ W1: the 39274 deep-permutation witness
  {
    const sets = [...perms([one, two]), ...perms([one, two, three])];
    const out: Record<string, Outcome[]> = { R20: [], R21: [] };
    for (const impl of [R20, CUR]) for (const p of sets) out[impl.name].push(await evaluate(impl, deep(p), `w1-${impl.name}`, [one, two]));
    console.log('W1 ' + JSON.stringify({ R20: out.R20.map((o) => ({ items: o.items.length, intents: intentsOf(o), withheld: o.withheld, posts: o.posts })), R21: out.R21.map((o) => ({ items: o.items, withheld: o.withheld, posts: o.posts })) }));
    check('W1 R20 (negative control) reproduces 39274: deep distinct entries collapse to ONE item in every order and a matching Save is SENT in some orders', out.R20.every((o) => o.items.length === 1) && out.R20.some((o) => o.posts > 0));
    check('W1 R21: all 8 orders keep EVERY deep entry as its own item with its readable intent; both matching Saves withheld (0 POSTs, no row); unrelated Save confirmed; bytes / IndexedDB unchanged', out.R21.every((o, i) => safe(o, sets[i], sets[i].length)));
    check('W1 R21: the pair and the triple are each decided identically in every order', sameDecision(out.R21.slice(0, 2)) && sameDecision(out.R21.slice(2)));
  }

  // ================================================================ W2 + S: discard
  const discardMarker = async (impl: Impl, entries: unknown[] | string, crid: string, extra?: (s: Stack) => Promise<void>) => {
    await fresh();
    const s = await tab(impl);
    storage.setItem(v2Key, typeof entries === 'string' ? entries : JSON.stringify(entries));
    if (extra) await extra(s);
    const p0 = posts();
    const snap = await s.q.readOwnedQueue(A);
    const r = await s.q.discardOwned(A, snap, { tab: 'disc' });
    const d = await queueDump();
    const m = (x: string) => d.tombstones.find((t: any) => t.clientRequestId === x);
    return { decision: m(crid)?.decision, payload: m(crid) ? m(crid).payload : undefined, other: m('disc-r21-other')?.payload, removed: r.removed + r.cleanupPending, posts: posts() - p0, records: d.records.length, canon: s.q.canonicalPayload };
  };
  const id = 'disc-r21';
  const first = { ...payload('Original operation', id), ownerUserId: A, tempId: 'fixture' };
  const other = { ...first, activityTitle: 'Different retired intent' };
  const { logTimestamp: _lost, ...damaged } = other as any;
  {
    const modes: Array<[string, unknown[], 'null' | 'exact']> = [['complete-conflict', [first, other], 'null'], ['complete-identical', [first, first], 'exact'], ['damaged-second', [first, damaged], 'null'], ['damaged-first', [damaged, first], 'null']];
    const res: Record<string, any> = {};
    for (const impl of [R20, CUR]) for (const [mode, entries] of modes) res[`${impl.name}-${mode}`] = await discardMarker(impl, entries, id);
    const exact = res['R21-complete-identical'].canon(first);
    console.log('W2 ' + JSON.stringify(Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { decision: v.decision, payloadNull: v.payload === null, posts: v.posts }]))));
    check('W2 R20 (negative control) reproduces 39274: with one body lacking its timestamp, the discard asserts the complete body\'s EXACT payload in both orders', typeof res['R20-damaged-second'].payload === 'string' && typeof res['R20-damaged-first'].payload === 'string');
    check('W2 R21: complete conflict, damaged second and damaged first -> request-level discard with payload UNKNOWN (null); complete identical -> exact payload; nothing sent', modes.every(([mode, , want]) => { const v = res[`R21-${mode}`]; return v.decision === 'discarded' && (want === 'null' ? v.payload === null : v.payload === exact) && v.posts === 0; }));
  }
  {
    const deepSame = '[' + JSON.stringify(first) + ',' + JSON.stringify(first).replace(/}$/, ',"nested":' + nested + '}') + ']';
    const u = await discardMarker(CUR, deepSame, id);
    check('S an UNCOMPARABLE (deep) occurrence of the request beside a complete body: payload unknown (null); request-level discard kept', u.decision === 'discarded' && u.payload === null && u.posts === 0);
    const three3 = perms([first, { ...first }, damaged]);
    const r3 = [];
    for (const p of three3) r3.push(await discardMarker(CUR, p, id));
    check('S complete + identical complete + incomplete, all six orders: always unknown (null), never inferred from the complete pair', r3.every((v) => v.decision === 'discarded' && v.payload === null));
    const unrelated = { ...payload('Unrelated request', 'disc-r21-other'), ownerUserId: A, tempId: 'u' };
    const mixed = [];
    for (const p of perms([first, damaged, unrelated])) mixed.push(await discardMarker(CUR, p, id));
    const exactOther = mixed[0].canon(unrelated);
    check('S an unrelated complete request in the same array keeps its EXACT payload while the affected request is unknown, all six orders', mixed.every((v) => v.payload === null && v.other === exactOther));
    const idb = await discardMarker(CUR, [first], id, async (s) => {
      const db: IDBDatabase = await s.q.__openQueueDbForTests();
      const t = db.transaction('records', 'readwrite');
      const { logTimestamp: _x, ...noTs } = first as any;
      t.objectStore('records').put({ recordId: 'r21-damaged-idb', ownerUserId: A, clientRequestId: id, item: { ...noTs, recordId: 'r21-damaged-idb' }, queuedAt: 1, fmt: 'r8' });
      await new Promise<void>((ok) => { t.oncomplete = () => ok(); });
    });
    check('S an incomplete IndexedDB copy of the request beside a complete retired body: payload unknown (null)', idb.decision === 'discarded' && idb.payload === null);
  }

  // ================================================================ U: uncomparable evidence
  {
    const same = await evaluate(CUR, deep([one, one]), 'u1');
    check('U byte-identical DEEP entries are NOT deduplicated (equality not established): two items, intent kept, matching Save withheld', safe(same, [one, one], 2));
    const mixRaw = '[' + JSON.stringify({ activityTitle: one }) + ',{"activityTitle":' + JSON.stringify(one) + ',"nested":' + nested + '}]';
    const mix = await evaluate(CUR, { raw: mixRaw, titles: [one, one] }, 'u2');
    check('U a deep and a shallow entry with the same title: two items; matching Save withheld', safe(mix, [one, one], 2));
    const untitled = [await evaluate(CUR, deep([null, null]), 'u3', []), await evaluate(CUR, deep([null, one]), 'u3', [one]), await evaluate(CUR, deep([one, null]), 'u3', [one])];
    check('U untitled deep entries stay distinct items (2); with a titled deep entry the matching Save is withheld in both orders; unrelated Save usable', untitled[0].items.length === 2 && untitled[0].unrelated === 'confirmed' && untitled.slice(1).every((o) => o.items.length === 2 && allWithheld(o) && o.posts === 0) && sameDecision(untitled.slice(1)));
    // a deep IDENTIFIED entry: complete fields plus deep nested content
    await fresh();
    const s = await tab(CUR);
    const deepId = JSON.stringify({ ...payload('Deep identified activity', 'deep-r21'), ownerUserId: A, tempId: 't' }).replace(/}$/, ',"nested":' + nested + '}');
    storage.setItem(v2Key, '[' + deepId + ']');
    const q = await s.q.readOwnedQueue(A);
    const d = ((await s.q.readRecoveryDecision(A)) ?? null) as any[] | null;
    const p0 = posts();
    const retry = await s.sync.submitActivityLog(payload('Deep identified activity', 'deep-r21') as any, 'r', dev.fetch as any, undefined, { explicitRetry: true });
    const same2 = await submitNew(s, 'Deep identified activity', 'deep-r21-new');
    const sent = posts() - p0;
    const unrelated = (await submitNew(s, 'Unrelated R21 activity', 'deep-r21-unrelated')).kind;
    console.log('U-identified ' + JSON.stringify({ ok: q.ok, decision: d && d.map((o) => [o.clientRequestId, o.status, o.dispatchPayload === null]), retry: retry.kind, same: same2.kind, sent, unrelated }));
    check('U a deep IDENTIFIED retired entry: the queue stays readable (not "unavailable"); its request is open evidence, never dispatchable; Retry and a matching Save send nothing; an unrelated Save is confirmed', q.ok === true && Array.isArray(d) && d.some((o) => o.clientRequestId === 'deep-r21' && o.dispatchPayload === null) && retry.kind !== 'confirmed' && same2.kind === 'recovery-required' && sent === 0 && unrelated === 'confirmed');
  }

  // ================================================================ negative controls
  {
    const N20 = mutant('N20-lossy-fallback', [["return c.ok ? { ...e, canon: c.canon, fp: fingerprint(c.canon) } : { ...e, canon: null, fp: 'uncomparable' };", "const lossy = c.ok ? c.canon : 'raw:' + String(v); return { ...e, canon: lossy, fp: fingerprint(lossy) };"]]);
    const n20 = [await evaluate(N20, deep([one, two]), 'n20', [one, two]), await evaluate(N20, deep([two, one]), 'n20', [one, two])];
    console.log('N20 ' + JSON.stringify(n20.map((o) => ({ items: o.items.length, posts: o.posts }))));
    check('N20 restoring a lossy fallback identity (`raw:` + String(v)) is detected: distinct deep entries merge and a matching Save is sent in one order', n20.every((o) => o.items.length === 1) && n20.some((o) => o.posts > 0));
    const N21 = mutant('N21-ignore-incomplete', [["await writeDecision(st, owner, crid, !incomplete && payloads.size === 1 ? [...payloads][0] : null, 'discarded', now, sent);", "await writeDecision(st, owner, crid, payloads.size === 1 ? [...payloads][0] : null, 'discarded', now, sent);"]]);
    const n21 = await discardMarker(N21, [first, damaged], id);
    check('N21 inferring the exact payload from the remaining complete entries is detected (exact payload asserted)', typeof n21.payload === 'string');
    const N22 = mutant('N22-merge-uncomparable-by-label', [["unattributed(`retired:${src.key}#u${k}.${occ}`, x.intent, 0, x.candidates); }", "unattributed(`retired:${src.key}#u${k}`, x.intent, 0, x.candidates); }"]]);
    const n22 = await evaluate(N22, deep([one, one]), 'n22');
    check('N22 merging uncomparable occurrences with equal labels is detected (one item instead of two)', n22.items.length === 1);
  }
  finish();
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
