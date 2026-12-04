/**
 * AURA-ANDROID-REL-04 R19 (ticket 39267; verification 39266 NO-GO: G10/G11 partial, new G12/G13) -- COMPLETE evidence
 * discovery for the one authoritative recovery decision (online-first architecture unchanged).
 *
 *   G12  a retired v2 array with several unattributed entries: every entry is its own evidence (never collapsed per
 *        storage key, never overwritten); array order cannot change whether a matching Save is withheld
 *   G13  a terminal receipt / refusal / discard is a fact about its own bound identity and payload only: a surviving
 *        retired (or blocked, or differently-bodied) copy under the same id keeps the operation an open conflict --
 *        never concealed, never sent, never cleaned up; no fresh-id duplicate
 *
 * The witnesses run on the UNCHANGED R18 implementation (01ac601, vendored in test/fixtures/rel04-r18-head and checked
 * against git) -- the negative control -- and on R19. A generative matrix runs every supported active and retired
 * format (IndexedDB, v2 arrays incl. permuted multi-entry arrays, aura_q3, aura_q4) x terminal markers through the
 * decision and its consumers, with order-independence, complete-discovery, withholding and no-dispatch / no-cleanup
 * oracles and a positive control (an unrelated activity is always available for ordinary Save).
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R19RetiredEvidence.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { Device, WEB, addUser, check, clearQueueDb, closeAllTabs, finish, idbFault, logsOf, openTab, payload, queueDump, resetStore, storage } from './rel04AccountIsolationHarness';

const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
const FX = path.join(__dirname, 'fixtures', 'rel04-r18-head');
const fx = (n: string) => fs.readFileSync(path.join(FX, n), 'utf8');
const src = (n: string) => fs.readFileSync(path.join(WEB, 'lib', n), 'utf8');
const R18_HEAD = '01ac6019497497ec756f51f884627816e9243c65';
const gitHas = (c: string) => { try { execFileSync('git', ['cat-file', '-e', `${c}^{commit}`], { stdio: 'ignore' }); return true; } catch { return false; } };
(function provenance() {
  if (!gitHas(R18_HEAD)) { console.log(`SKIP fixture re-check: ${R18_HEAD.slice(0, 7)} not in this checkout (shallow clone); fixtures used as vendored`); return; }
  for (const f of ['offlineHabitQueue', 'activitySync', 'habitLogSyncPolicy', 'pendingReplayReconciliation']) {
    check(`fixture rel04-r18-head/${f}.ts.txt == ${R18_HEAD.slice(0, 7)} apps/web/lib/${f}.ts`, execFileSync('git', ['show', `${R18_HEAD}:apps/web/lib/${f}.ts`], { encoding: 'utf8', maxBuffer: 1 << 26 }) === fx(`${f}.ts.txt`));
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
const A = '3e7d6ac5-17e8-4045-8391-58eac4e9226d' /* r19-account-a */, B = '3a63aed7-20d9-461a-84d3-ddbb7e49c850' /* r19-account-b */;
addUser(A, 'r19a@example.invalid'); addUser(B, 'r19b@example.invalid');
const route = '/api/habit-logs';
const realNow = Date.now;
async function fresh() { Date.now = realNow; resetStore(); storage.clear(); storage.fail = { get: false, set: false, remove: false }; idbFault.open = false; idbFault.read = false; idbFault.write = false; closeAllTabs(); await clearQueueDb(); }
type Stack = { q: any; sync: any; acct: any };
type Impl = { name: string; tab: (id: string) => Stack };
const CUR: Impl = { name: 'R19', tab: (id) => { const t = openTab(id); return { q: t.q, sync: t.sync, acct: t.acct }; } };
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
const R18 = stackOf('R18', { q: fx('offlineHabitQueue.ts.txt'), sync: fx('activitySync.ts.txt'), policy: fx('habitLogSyncPolicy.ts.txt'), recon: fx('pendingReplayReconciliation.ts.txt') });
const current = { q: src('offlineHabitQueue.ts'), sync: src('activitySync.ts'), policy: src('habitLogSyncPolicy.ts'), recon: src('pendingReplayReconciliation.ts') };
const mutant = (name: string, part: keyof typeof current, edits: Array<[string, string]>) => stackOf(name, { ...current, [part]: patched(current[part], edits) });

const dev = new Device();
dev.extra['/api/plans'] = () => [];
dev.extra['/api/habits'] = () => [];
let n = 0;
async function tab(impl: Impl, owner = A) { dev.signIn(owner); const s = impl.tab(`${impl.name}-${owner}-${n++}`); await s.acct.fetchVerifiedSession(dev.fetch as any); return s; }
async function putStore(s: Stack, store: 'tombstones' | 'records', d: Record<string, unknown>) { const db: IDBDatabase = await s.q.__openQueueDbForTests(); const t = db.transaction(store, 'readwrite'); t.objectStore(store).put(d); await new Promise<void>((ok) => { t.oncomplete = () => ok(); }); }
const posts = () => dev.count('POST', route);
const rows = (owner: string, crid?: string) => logsOf(owner).filter((l: any) => crid === undefined || l.clientRequestId === crid);
const htmlAck: typeof fetch = (async (input: any, init: any = {}) => {
  const res = await dev.fetch(input, init);
  if (String(init.method ?? 'GET').toUpperCase() === 'POST' && String(input).endsWith(route)) return new Response('<html>Unreadable acknowledgement</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  return res;
}) as any;
const lsSnapshot = () => JSON.stringify([...Array(storage.length)].map((_, i) => storage.key(i)).filter(Boolean).sort().map((k) => [k, storage.getItem(k as string)]));
const idbKey = async () => { const d = await queueDump(); const norm = (xs: any[]) => JSON.stringify([...xs].sort((a, b) => String(a.recordId ?? a.key).localeCompare(String(b.recordId ?? b.key)))); return [norm(d.records), norm(d.tombstones), norm(d.claims)].join('|'); };
const canon = (s: Stack, b: Record<string, unknown>) => s.q.canonicalPayload({ ...b, tempId: 'x' });
const fullRow = (r: any) => ({ id: r.id, userId: A, clientRequestId: r.clientRequestId, activityTitle: r.activityTitle, activityId: r.activityId ?? null, activeWindow: r.activeWindow, logMinuteOfDay: r.logMinuteOfDay, logTimestamp: r.logTimestamp, durationMinutes: r.durationMinutes, notes: r.notes ?? null, logSource: r.logSource, activitySignificance: r.activitySignificance });
const TITLE = 'Review exact original';
const fresh1 = (s: Stack, title: string, id: string) => s.sync.submitActivityLog(payload(title, id) as any, 't-fresh', dev.fetch as any, undefined, { newOperation: { activityTitle: title } });
/** The reviewer's starting point: the route committed ID; the acknowledgement was unreadable; this device then lost its IndexedDB copy (a restored / fresh client). */
async function committedElsewhere(s: Stack, id: string) { await s.sync.submitActivityLog(payload(TITLE, id) as any, 't', htmlAck); await clearQueueDb(); }

async function main() {
  // ================================================================ G12 witness: two unattributed entries in ONE retired v2 array
  {
    const out: Record<string, any> = {};
    for (const impl of [R18, CUR]) for (const order of ['matching-first', 'matching-last'] as const) {
      await fresh();
      const s = await tab(impl);
      await committedElsewhere(s, 'g12-original');
      const { clientRequestId: _x, ...unattributed } = payload(TITLE, 'unused') as any;
      const other = { ...unattributed, activityTitle: 'Different retired control activity' };
      const arr = order === 'matching-first' ? [unattributed, other] : [other, unattributed];
      const raw = JSON.stringify(arr);
      storage.setItem(`offline_habit_queue_v2:${A}`, raw);
      const ops = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
      const p0 = posts();
      const r = await fresh1(s, TITLE, `g12-new-${impl.name}-${order}`);
      out[`${impl.name}-${order}`] = { intents: ops.flatMap((o) => o.intents.map((i: any) => i.activityTitle)).sort(), fresh: r.kind, posts: posts() - p0, rows: rows(A).length, bytesKept: storage.getItem(`offline_habit_queue_v2:${A}`) === raw };
    }
    console.log('W G12', JSON.stringify(out));
    check('W G12 -- R18 (negative control) reproduces: with the matching entry FIRST only the second entry\'s intent survives; an ordinary identical Save is sent under a NEW id (2 rows); reversed, it is withheld', out['R18-matching-first'].intents.length === 1 && out['R18-matching-first'].fresh === 'confirmed' && out['R18-matching-first'].rows === 2 && out['R18-matching-last'].fresh === 'recovery-required');
    const ok = ['matching-first', 'matching-last'].every((o) => { const x = out[`R19-${o}`]; return x.intents.length === 2 && x.intents.includes(TITLE) && x.intents.includes('Different retired control activity') && x.fresh === 'recovery-required' && x.posts === 0 && x.rows === 1 && x.bytesKept; });
    check('W G12 -- R19: BOTH unattributed entries are evidence in either order; the identical Save is withheld (0 POSTs, 1 row); the v2 bytes are unchanged', ok);
  }

  // ================================================================ G13 witnesses: a terminal marker beside a surviving retired copy
  {
    const out: Record<string, any> = {};
    for (const impl of [R18, CUR]) for (const kind of ['receipt', 'refusal', 'discard-exact', 'discard-null'] as const) {
      await fresh();
      const s = await tab(impl);
      const id = `g13-${kind}`;
      const b = payload(TITLE, id) as any;
      let marker: Record<string, unknown>;
      if (kind === 'receipt') {
        await committedElsewhere(s, id);
        const pl = canon(s, b); const row = rows(A, id)[0];
        marker = { recordId: s.q.decisionKey(A, id), ownerUserId: A, clientRequestId: id, payload: pl, decision: 'settled', fmt: 'r8', at: 1, serverOutcome: 'accepted', possiblySent: true, receipt: { v: 2, kind: 'accepted', owner: A, crid: id, payload: pl, serverRecordId: row.id, row: fullRow(row), at: 1 } };
      } else {
        const markerBody = { ...b, logTimestamp: kind === 'refusal' ? 'invalid' : b.logTimestamp, notes: 'Older represented payload' };
        const pl = canon(s, markerBody);
        marker = { recordId: s.q.decisionKey(A, id), ownerUserId: A, clientRequestId: id, fmt: 'r8', at: 1, payload: kind === 'discard-null' ? null : pl, decision: kind === 'refusal' ? 'settled' : 'discarded', ...(kind === 'refusal' ? { receipt: s.q.rejectedReceipt(A, id, pl, 400, 'invalid-timestamp') } : {}) };
      }
      await putStore(s, 'tombstones', marker);
      const retiredRaw = JSON.stringify({ ...b, ownerUserId: A, ...(kind === 'receipt' ? { notes: 'Distinct surviving retired representation' } : {}) });
      storage.setItem(`aura_q3:${A}:${id}`, retiredRaw);
      const op = (((await s.q.readRecoveryDecision(A)) ?? []) as any[]).find((o) => o.clientRequestId === id);
      const before = await idbKey();
      const p0 = posts();
      const retry = await s.sync.submitActivityLog(b, 'retry', dev.fetch as any, undefined, { explicitRetry: true });
      const r = await fresh1(s, TITLE, `g13-new-${impl.name}-${kind}`);
      out[`${impl.name}-${kind}`] = { status: op?.status, fact: op?.fact?.outcome, retry: retry.kind, fresh: r.kind, posts: posts() - p0, freshRows: rows(A).filter((x: any) => x.clientRequestId.startsWith('g13-new')).length, retiredKept: storage.getItem(`aura_q3:${A}:${id}`) === retiredRaw, idbUnchanged: before === (await idbKey()) };
    }
    console.log('W G13', JSON.stringify(out));
    check('W G13 -- R18 (negative control) reproduces: beside a valid receipt, a validated refusal, an exact-payload discard and a null-payload discard, the surviving retired q3 copy is concealed and an ordinary matching submission is sent under a fresh id (1 duplicate each)', ['receipt', 'refusal', 'discard-exact', 'discard-null'].every((k) => out[`R18-${k}`].fresh === 'confirmed' && out[`R18-${k}`].freshRows === 1));
    check('W G13 -- R19: for all four terminal markers the operation is an open CONFLICT (the fact is kept); Retry and the matching submission send NOTHING (0 POSTs, no fresh row); the retired bytes and IndexedDB are unchanged', ['receipt', 'refusal', 'discard-exact', 'discard-null'].every((k) => { const x = out[`R19-${k}`]; return x.status === 'conflict' && Boolean(x.fact) && x.fresh === 'recovery-required' && x.posts === 0 && x.freshRows === 0 && x.retiredKept && x.idbUnchanged; }));
  }

  // ================================================================ negative controls: restore each original defect
  {
    const collapse = mutant('N14-collapse-per-storage-key', 'q', [['      for (const x of pending) if (x.canon !== null) unattributed(`retired:${src.key}#${x.fp}.${buckets.get(x.fp)!.indexOf(x.canon)}`, x.intent, 0, x.candidates);', '      for (const x of pending) unattributed(`retired:${src.key}`, x.intent, 0, x.candidates);']] /* R20/R21: re-pointed */);
    await fresh();
    const s = await tab(collapse);
    await committedElsewhere(s, 'n14');
    const { clientRequestId: _x, ...unattributed } = payload(TITLE, 'unused') as any;
    storage.setItem(`offline_habit_queue_v2:${A}`, JSON.stringify([unattributed, { ...unattributed, activityTitle: 'Different retired control activity' }]));
    const r = await fresh1(s, TITLE, 'n14-new');
    check(`N14 collapsing retired evidence per storage key (the R18 rule) is detected: the matching-first array admits a fresh-id duplicate (${r.kind}; ${rows(A).length} rows)`, r.kind === 'confirmed' && rows(A).length === 2);

    const conceal = mutant('N15-terminal-conceals-retired', 'q', [["|| blockedRecords.length > 0 || retired.length > 0 || q.opaque;", '|| blockedRecords.length > 0 || q.opaque;']]);
    await fresh();
    const s2 = await tab(conceal);
    await committedElsewhere(s2, 'n15');
    const b = payload(TITLE, 'n15') as any; const pl = canon(s2, b); const row = rows(A, 'n15')[0];
    await putStore(s2, 'tombstones', { recordId: s2.q.decisionKey(A, 'n15'), ownerUserId: A, clientRequestId: 'n15', payload: pl, decision: 'settled', fmt: 'r8', at: 1, receipt: { v: 2, kind: 'accepted', owner: A, crid: 'n15', payload: pl, serverRecordId: row.id, row: fullRow(row), at: 1 } });
    storage.setItem(`aura_q3:${A}:n15`, JSON.stringify({ ...b, ownerUserId: A, notes: 'Distinct surviving retired representation' }));
    const r2 = await fresh1(s2, TITLE, 'n15-new');
    check(`N15 letting a terminal receipt conceal a surviving retired copy is detected: the matching submission is sent under a fresh id (${r2.kind}; ${rows(A).length} rows)`, r2.kind === 'confirmed' && rows(A).length === 2);
  }

  // ================================================================ every candidate of contradictory evidence stays fenced
  {
    const fenced = async (impl: Impl) => {
      await fresh();
      const s = await tab(impl);
      const b = payload('Fence check', 'fx-key') as any;
      await putStore(s, 'tombstones', { recordId: s.q.decisionKey(A, 'fx-key'), ownerUserId: A, clientRequestId: 'fx-key', payload: canon(s, b), decision: 'discarded', fmt: 'r8', at: 1 });
      storage.setItem(`aura_q3:${A}:fx-key`, JSON.stringify({ ...payload('Fence check', 'fx-nested'), ownerUserId: A })); // the key names fx-key, the value fx-nested
      const p0 = posts();
      const k = await s.q.enqueueOwned({ ...b, tempId: 't', ownerUserId: A });
      const nRes = await s.q.enqueueOwned({ ...payload('Fence check', 'fx-nested'), tempId: 't', ownerUserId: A });
      const sent = await s.sync.submitActivityLog(payload('Fence check', 'fx-nested') as any, 'r', dev.fetch as any, undefined, { explicitRetry: true });
      return { k: k.status, nested: nRes.status, sent: sent.kind, posts: posts() - p0, records: (await queueDump()).records.length };
    };
    const cur = await fenced(CUR);
    const loose = await fenced(mutant('N16-one-candidate-represents-all', 'q', [["(src.intents ?? []).filter((x) => !(x.crid !== null || (x.candidates.length > 0 && x.candidates.every((c) => crids.has(c)))));", "(src.intents ?? []).filter((x) => !(x.crid !== null || x.candidates.some((c) => crids.has(c))));"]] /* R20: re-pointed at the R20 line */));
    console.log('FENCE', JSON.stringify({ cur, loose }));
    check(`every candidate of a contradictory retired entry stays fenced: beside a discard of the key's id, neither the key's id (${cur.k}) nor the value's id (${cur.nested}) can be queued, and nothing is sent (${cur.sent}; 0 POSTs, 0 records)`, cur.k === 'conflict' && cur.nested === 'paused' && cur.posts === 0 && cur.records === 0);
    check(`N16 treating an entry as represented by ONE of its candidate ids is detected: the other id is queued (${loose.nested})`, loose.nested === 'stored');
  }

  // ================================================================ generative matrix: every active + retired format x terminal markers, all orders
  {
    const ID = 'gen-id';
    const bA = payload(TITLE, ID) as any;
    const { clientRequestId: _drop, ...noId } = bA;
    type Entry = 'sameA' | 'diffA' | 'noidA' | 'noidB' | 'otherC' | 'untitled';
    const ENTRY: Record<Entry, any> = {
      sameA: { ...bA, ownerUserId: A }, // identified, the same request and body
      diffA: { ...bA, ownerUserId: A, notes: 'retired notes' }, // identified, same id, a different body
      noidA: { ...noId }, // unattributable, the matching activity
      noidB: { ...noId, activityTitle: 'Beta retired activity' }, // unattributable, another activity
      otherC: { ...payload('Gamma retired activity', 'gen-other'), ownerUserId: A }, // an unrelated identified request
      untitled: { clientRequestId: undefined, logTimestamp: bA.logTimestamp }, // no readable intent, no id
    };
    const ALPHA_ENTRIES: Entry[] = ['sameA', 'diffA', 'noidA'];
    const perms = <T>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
    type Retired = { format: 'none' | 'v2' | 'q3' | 'q4'; entries: Entry[] };
    const sets: Entry[][] = [[], ['sameA'], ['diffA'], ['noidA'], ['noidB'], ['otherC'], ['untitled'], ['noidA', 'noidB'], ['noidB', 'otherC'], ['diffA', 'noidB'], ['noidA', 'noidB', 'otherC'], ['sameA', 'noidB', 'untitled']];
    const retiredCases: Retired[] = [{ format: 'none', entries: [] }];
    for (const set of sets.filter((x) => x.length)) for (const p of perms(set)) retiredCases.push({ format: 'v2', entries: p });
    for (const e of ['sameA', 'diffA', 'noidA', 'otherC'] as Entry[]) { retiredCases.push({ format: 'q3', entries: [e] }); retiredCases.push({ format: 'q4', entries: [e] }); }
    retiredCases.push({ format: 'q3', entries: ['noidB', 'diffA'] }, { format: 'q3', entries: ['diffA', 'noidB'] }); // two keys, both insertion orders
    type Mark = 'none' | 'receiptA' | 'refusalA' | 'discardA' | 'discardNull' | 'prooflessA';
    const MARKS: Mark[] = ['none', 'receiptA', 'refusalA', 'discardA', 'discardNull', 'prooflessA'];
    type Active = 'none' | 'liveA' | 'contradictory';
    const ACTIVES: Active[] = ['none', 'liveA', 'contradictory'];
    const writeRetired = (rc: Retired) => {
      if (rc.format === 'v2') storage.setItem(`offline_habit_queue_v2:${A}`, JSON.stringify(rc.entries.map((e) => ENTRY[e])));
      else if (rc.format !== 'none') rc.entries.forEach((e, i) => {
        const v = ENTRY[e];
        // an id-less value takes its key's id: the matching entry under ID (it names the operation), any other under its own key
        const crid = typeof v.clientRequestId === 'string' ? v.clientRequestId : e === 'noidA' ? ID : `gen-key-${e}`;
        storage.setItem(rc.format === 'q3' ? `aura_q3:${A}:${crid}` : `aura_q4:${A}:${crid}:r${i}`, JSON.stringify(v));
      });
    };
    const setup = async (s: Stack, active: Active, mark: Mark, rc: Retired) => {
      if (mark === 'receiptA') await committedElsewhere(s, ID); // the server holds Alpha under ID
      if (active === 'liveA') await putStore(s, 'records', { recordId: 'copy-a', ownerUserId: A, clientRequestId: ID, item: { ...bA, ownerUserId: A, tempId: 'x', recordId: 'copy-a' }, queuedAt: 1, fmt: 'r8' });
      if (active === 'contradictory') await putStore(s, 'records', { recordId: 'copy-x', ownerUserId: A, clientRequestId: ID, item: { ...bA, clientRequestId: `${ID}-nested`, ownerUserId: A, tempId: 'x', recordId: 'copy-x' }, queuedAt: 1, fmt: 'r8' });
      const pA = canon(s, bA);
      const rejectedBody = canon(s, { ...bA, logTimestamp: 'invalid' });
      const m: Record<Mark, Record<string, unknown> | null> = {
        none: null,
        receiptA: mark === 'receiptA' ? (() => { const row = rows(A, ID)[0]; return { recordId: s.q.decisionKey(A, ID), ownerUserId: A, clientRequestId: ID, payload: pA, decision: 'settled', fmt: 'r8', at: 1, serverOutcome: 'accepted', possiblySent: true, receipt: { v: 2, kind: 'accepted', owner: A, crid: ID, payload: pA, serverRecordId: row.id, row: fullRow(row), at: 1 } }; })() : null,
        refusalA: { recordId: s.q.decisionKey(A, ID), ownerUserId: A, clientRequestId: ID, payload: rejectedBody, decision: 'settled', fmt: 'r8', at: 1, receipt: s.q.rejectedReceipt(A, ID, rejectedBody, 400, 'invalid-timestamp') },
        discardA: { recordId: s.q.decisionKey(A, ID), ownerUserId: A, clientRequestId: ID, payload: pA, decision: 'discarded', fmt: 'r8', at: 1 },
        discardNull: { recordId: s.q.decisionKey(A, ID), ownerUserId: A, clientRequestId: ID, payload: null, decision: 'discarded', fmt: 'r8', at: 1 },
        prooflessA: { recordId: s.q.decisionKey(A, ID), ownerUserId: A, clientRequestId: ID, payload: pA, decision: 'settled', fmt: 'r8', at: 1 },
      };
      if (m[mark]) await putStore(s, 'tombstones', m[mark]!);
      writeRetired(rc);
    };
    const summary = (ops: any[]) => JSON.stringify({
      attributed: ops.filter((o) => o.attributable).map((o) => `${o.clientRequestId}:${o.status}:${o.dispatchPayload ? 'd' : '-'}:${o.intents.map((i: any) => i.activityTitle).sort().join('+')}`).sort(),
      unattributed: ops.filter((o) => !o.attributable).map((o) => `${o.status}:${o.intents.map((i: any) => i.activityTitle).sort().join('+')}`).sort(),
    });
    let combos = 0, agree = 0;
    const failures: string[] = [];
    const bySet = new Map<string, Set<string>>(); // order-independence: one decision summary per (active, mark, format, entry multiset)
    for (const active of ACTIVES) for (const mark of MARKS) for (const rc of retiredCases) {
      if (active === 'contradictory' && rc.entries.length > 2) continue; // bound the product; every dimension still crosses
      combos++;
      const label = `${active}/${mark}/${rc.format}[${rc.entries.join(',')}]`;
      const problems: string[] = [];
      const run = async () => { await fresh(); const s = await tab(CUR); await setup(s, active, mark, rc); return s; };
      let s = await run();
      const ops = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
      const key = `${active}/${mark}/${rc.format}/${[...rc.entries].sort().join(',')}`;
      (bySet.get(key) ?? bySet.set(key, new Set()).get(key)!).add(summary(ops));
      const d = ops.find((o) => o.clientRequestId === ID) ?? ops.find((o) => !o.attributable && (o.candidates ?? []).includes(ID));
      const allIntents = ops.flatMap((o) => o.intents.map((i: any) => i.activityTitle));
      // complete discovery: every entry with a readable intent is represented
      for (const e of rc.entries) { const t = ENTRY[e].activityTitle; if (t && !allIntents.includes(t)) problems.push(`missing-intent:${e}`); }
      const distinctUnattributed = new Set(rc.entries.filter((e) => e === 'noidA' || e === 'noidB' || e === 'untitled').map((e) => JSON.stringify(ENTRY[e]))).size;
      if (rc.format === 'v2' && ops.filter((o) => !o.attributable).length < distinctUnattributed) problems.push('unattributed-collapsed');
      // unattributed evidence never authorizes anything
      if (ops.some((o) => !o.attributable && (o.dispatchPayload !== null || o.status !== 'unresolved'))) problems.push('unattributed-authority');
      // conflicting / retired / blocked evidence for ID is never dispatchable
      if ((rc.entries.some((e) => e === 'sameA' || e === 'diffA') || (rc.format !== 'v2' && rc.entries.includes('noidA')) || active === 'contradictory') && d?.dispatchPayload) problems.push('retired-dispatchable');
      // terminal facts never conceal: retired / blocked evidence naming ID beside a terminal marker -> open
      const namesId = rc.entries.some((e) => e === 'sameA' || e === 'diffA') || (rc.format !== 'v2' && rc.entries.includes('noidA')) || active === 'contradictory';
      if (['receiptA', 'refusalA', 'discardA', 'discardNull'].includes(mark) && namesId && d && !['conflict', 'unresolved', 'pending'].includes(d.status)) problems.push(`terminal-concealed:${d.status}`);
      // withholding: a matching ordinary Save is refused iff the decision holds open evidence naming it; independent oracle
      const open = ops.some((o) => ['pending', 'unresolved', 'conflict'].includes(o.status) && o.intents.some((i: any) => i.activityTitle === TITLE));
      const terminalCovers = (mark === 'receiptA' || mark === 'discardA') && active === 'liveA';
      const oracle = rc.entries.some((e) => ALPHA_ENTRIES.includes(e)) || active === 'contradictory' || (active === 'liveA' && !terminalCovers) || (active === 'none' && mark === 'prooflessA')
        || (active === 'liveA' && terminalCovers && rc.entries.some((e) => ALPHA_ENTRIES.includes(e)));
      if (open !== oracle) problems.push(`oracle:${oracle}/open:${open}`);
      const lsBefore = lsSnapshot();
      let p0 = posts();
      const fr = await fresh1(s, TITLE, `gen-new-${combos}`);
      if ((fr.kind === 'recovery-required') !== open) problems.push(`fresh:${fr.kind}`);
      if (fr.kind === 'recovery-required' && posts() !== p0) problems.push('sent-while-refused');
      // positive control: an unrelated activity is always available for ordinary Save
      p0 = posts();
      const unrelated = await fresh1(s, 'Delta unrelated activity', `gen-delta-${combos}`);
      if (unrelated.kind !== 'confirmed' || posts() - p0 !== 1) problems.push(`unrelated:${unrelated.kind}`);
      if (lsSnapshot() !== lsBefore) problems.push('retired-modified');
      // explicit Retry under ID (Alpha body): sent iff it is the decision's dispatch payload of an open operation
      s = await run();
      const before = await idbKey(); const ls2 = lsSnapshot(); p0 = posts();
      const all2 = ((await s.q.readRecoveryDecision(A)) ?? []) as any[];
      const dd = all2.find((o) => o.clientRequestId === ID) ?? all2.find((o) => !o.attributable && (o.candidates ?? []).includes(ID));
      const retry = await s.sync.submitActivityLog(bA, 'retry', dev.fetch as any, undefined, { explicitRetry: true });
      const sent = posts() - p0;
      const may = dd ? dd.dispatchPayload === canon(s, bA) && ['pending', 'unresolved'].includes(dd.status) : true;
      if (sent !== (may ? 1 : 0)) problems.push(`retry-sent:${sent}/${retry.kind}`);
      if (sent === 0 && before !== (await idbKey())) problems.push('retry-wrote-without-send');
      if (lsSnapshot() !== ls2) problems.push('retry-touched-retired');
      // Check again: read-only, consistent
      s = await run();
      const before3 = await idbKey(); const ls3 = lsSnapshot(); p0 = posts();
      const ca = await s.sync.checkActivityOperation({ account: A, clientRequestId: ID, body: bA }, dev.fetch as any, undefined, { dispatched: true });
      if (before3 !== (await idbKey()) || ls3 !== lsSnapshot() || posts() !== p0) problems.push('check-again-wrote');
      const d3 = (((await s.q.readRecoveryDecision(A)) ?? []) as any[]).find((o) => o.clientRequestId === ID);
      if (d3?.status === 'conflict' && !(ca.kind === 'outcome-unknown' && ca.reason === 'conflict')) problems.push(`check-again:${ca.kind}/${ca.reason}`);
      if (d3?.status === 'confirmed' && ca.kind !== 'already-recorded') problems.push(`check-again-confirmed:${ca.kind}`);
      if (problems.length) failures.push(`${label}: ${problems.join(', ')} (decision ${d?.status})`); else agree++;
    }
    const orderDependent = [...bySet.entries()].filter(([, v]) => v.size > 1).map(([k]) => k);
    for (const f of failures.slice(0, 25)) console.log('  generative FAIL', f);
    for (const k of orderDependent.slice(0, 10)) console.log('  order-dependent', k);
    check(`generative matrix: ${agree}/${combos} combinations (active / blocked IndexedDB x terminal + proofless markers x retired v2 arrays incl. every permutation of multi-entry arrays, aura_q3, aura_q4) -- complete discovery, distinct unattributed intents, no authority from unattributed evidence, no terminal concealment, withholding iff open matching evidence (independent oracle), unrelated Save always available, Retry only with the dispatch payload, read-only Check again, retired bytes untouched`, agree === combos);
    check(`order independence: ${bySet.size} evidence sets, each decided identically in every array / key order (${orderDependent.length} order-dependent)`, orderDependent.length === 0 && bySet.size > 0);
  }

  // ================================================================ R18 guarantees unchanged at the same boundary
  {
    await fresh();
    const s = await tab(CUR);
    storage.setItem('offline_habit_queue', JSON.stringify([{ activityTitle: 'REL-05 legacy entry', activeWindow: 'NEUTRAL', logTimestamp: '2026-11-20T06:00:00.000Z', durationMinutes: 30, tempId: 'legacy-1', clientRequestId: 'legacy-crid-1' }]));
    const legacy = storage.getItem('offline_habit_queue');
    dev.fault('POST', route, 'network-before');
    await s.sync.submitActivityLog(payload('Stored unresolved', 'r18-g') as any, 't', dev.fetch as any);
    delete (globalThis as any).__AURA_TEST_ENABLE_DORMANT_REPLAY__;
    const p0 = posts();
    const rp = await s.sync.replayOfflineQueue(dev.fetch as any);
    (globalThis as any).__AURA_TEST_ENABLE_DORMANT_REPLAY__ = true;
    const unrelated = await fresh1(s, 'Legacy is not account evidence', 'r18-legacy-fresh');
    check(`R18 guarantees: no automatic dispatch (${rp.stoppedBecause}, 0 POSTs) with a stored unresolved activity; the REL-05 legacy queue is byte-identical and never sent; an unrelated Save goes through (${unrelated.kind})`, rp.stoppedBecause === 'disabled' && posts() - p0 === 1 && storage.getItem('offline_habit_queue') === legacy && !rows(A).some((r: any) => r.activityTitle === 'REL-05 legacy entry') && unrelated.kind === 'confirmed');
    // account isolation: another account's retired evidence never withholds this account's activity
    await fresh();
    const sa = await tab(CUR, A);
    const { clientRequestId: _y, ...noId } = payload(TITLE, 'x') as any;
    storage.setItem(`offline_habit_queue_v2:${B}`, JSON.stringify([noId]));
    const ra = await fresh1(sa, TITLE, 'iso-a');
    const sb = await tab(CUR, B);
    const rb = await fresh1(sb, TITLE, 'iso-b');
    check(`account isolation: B's retired array never withholds A's activity (${ra.kind}); it withholds B's own matching Save (${rb.kind})`, ra.kind === 'confirmed' && rb.kind === 'recovery-required');
  }

  // ================================================================ source: one per-entry key, no terminal concealment
  {
    const q = src('offlineHabitQueue.ts');
    const perEntry = /unattributed\(`retired:\$\{src\.key\}#\$\{x\.fp\}\.\$\{buckets\.get\(x\.fp\)!\.indexOf\(x\.canon\)\}`/.test(q) /* R20: per DISTINCT entry */ && !/unattributed\(`retired:\$\{src\.key\}`/.test(q);
    const noConceal = /const unaccounted = live\.some\(\(r\) => fact\.payload === null \|\| canonicalPayload\(r\.item\) !== fact\.payload\) \|\| blockedRecords\.length > 0 \|\| retired\.length > 0 \|\| q\.opaque;/.test(q) && !/concealed/.test(q);
    check(`source: retired evidence is keyed per entry (${perEntry}); a terminal fact accounts only for live copies with its exact payload (${noConceal})`, perEntry && noConceal);
  }
  finish();
}
main().catch((e) => { console.error(e); process.exit(1); });
