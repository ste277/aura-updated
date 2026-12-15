/**
 * AUTH + Android session convergence (39309, P2 + offline replay) -- the ONE client session authority
 * (lib/sessionStore.ts) with Android's account layer as a facade (lib/accountSession.ts) and ONE request layer
 * (lib/apiTransport.ts). Real modules, jsdom, a scripted session endpoint and a Web Locks double whose query is the
 * dispatch preflight's wait.
 *
 *   C1  identity: A verified -> B verified = new generation (Android epoch = generation); B -> A again = new
 *       generation; same account with a NEW session reference (re-login) = new generation; same account + same ref =
 *       same generation; an unknown answer changes nothing
 *   C2  the transport states the dispatching generation's account on same-origin /api requests only; a caller's
 *       explicit statement wins; with no verified account nothing is stated
 *   C3  dispatch-time validation AFTER the cross-tab lock wait: a switch to B, a same-account re-login, a sign-out,
 *       or the view ending during the wait -> never sent; an eligible request -> sent exactly once
 *   C4  another tab's transition: a NEW request is refused before dispatch ('transition', Android's rule); a request
 *       already in flight has its result HELD (store external hold) -- the other tab ends 'resumed' -> delivered in
 *       the same session; it ends with another account -> the session ends and the result is 'unconfirmed' (sent,
 *       never reported as not sent)
 *   C5  boundFetch over the transport: switch during the wait -> AccountUnavailableError (never sent); view ended ->
 *       DispatchCanceledError (never sent); account changed AFTER dispatch -> StaleAccountCompletionError (sent,
 *       unconfirmed), and nothing is retried
 *   C6  rapid A -> B -> A: a request bound to the first A is never sent under the second A (different generation)
 *   C7  an ATTESTED 409 account_mismatch triggers the designated session check; an unattested 409 does not
 *   C8  there is no global fetch wrapper: window.fetch is the platform function
 *   C10 (39310) a sign-out started while an account-bound write is in flight completes (never "busy"): the write is
 *       aborted, reported unconfirmed (it may have been saved; sent exactly once, never retried), and the account-bound
 *       logout is acknowledged
 *   C9  offline replay is bound to its account: an A-owned queued activity is never sent under B -- Retry under A's
 *       binding after the switch is refused before dispatch; automatic replay stays disabled (online-first); with the
 *       dormant replay enabled for test, B's replay sends nothing of A's; A's entry is kept (not discarded)
 */
import './jsdomReactHarness';
import * as path from 'path';
const WEB = path.join(__dirname, '..', 'apps', 'web');
try { Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: (window as any).localStorage }); } catch { /* already present */ }
{ const fidb = require('fake-indexeddb'); (global as any).indexedDB = fidb.indexedDB; (global as any).IDBKeyRange = fidb.IDBKeyRange; }

let onQuery: null | (() => void | Promise<void>) = null;
const nav: any = (globalThis as any).navigator ?? {};
Object.defineProperty(nav, 'locks', { configurable: true, value: { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })), query: async () => { const h = onQuery; onQuery = null; if (h) await h(); return { held: [] }; } } });
const platformFetchMarker = Symbol('platform');

const store = require(path.join(WEB, 'lib', 'sessionStore'));
const acct = require(path.join(WEB, 'lib', 'accountSession'));
const T = require(path.join(WEB, 'lib', 'apiTransport'));
const ABF = require(path.join(WEB, 'lib', 'accountBoundFetch'));
const sync = require(path.join(WEB, 'lib', 'activitySync'));
const q = require(path.join(WEB, 'lib', 'offlineHabitQueue'));
const { markNotApplied } = require(path.join(WEB, 'lib', 'writeOutcomeContract'));

let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 700) : ''}`); }

// ---- the network: a scripted session endpoint + a request log --------------------------------------------------------
let session: { account: string | null; ref: string } = { account: 'acct-a', ref: 'r1' };
let sessionChecks = 0;
const sent: Array<{ method: string; url: string; expected: string | null }> = [];
let answer: (url: string) => Response | Promise<Response> = () => Response.json({ ok: true });
const platform = (async (input: any, init?: any) => {
  const url = String(typeof input === 'string' ? input : input?.url ?? input);
  if (url.split('?')[0].endsWith('/api/auth/session')) {
    sessionChecks++;
    return Response.json(session.account ? { user: { id: session.account }, session: { ref: session.ref } } : { user: null });
  }
  sent.push({ method: (init?.method ?? 'GET').toUpperCase(), url, expected: new Headers(init?.headers).get('X-Aura-Expected-Account') });
  // Like a browser: an aborted request rejects with AbortError (its server-side effect stays unknown).
  const signal: AbortSignal | undefined = init?.signal;
  if (!signal) return answer(url);
  return new Promise<Response>((resolve, reject) => {
    const onAbort = () => { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); };
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(answer(url)).then(resolve, reject);
  });
}) as any;
platform[platformFetchMarker] = true;
(window as any).fetch = platform; (globalThis as any).fetch = platform;

const tick = () => new Promise((r) => setTimeout(r, 0));
async function settle(n = 6) { for (let i = 0; i < n; i++) await tick(); }
async function fresh(account: string | null = 'acct-a', ref = 'r1') {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  session = { account, ref }; sent.length = 0; onQuery = null; sessionChecks = 0; answer = () => Response.json({ ok: true });
  try { localStorage.clear(); } catch { /* none */ }
  if (account) await acct.fetchVerifiedSession();
}
async function verifyAs(account: string | null, ref = 'r1') { session = { account, ref }; await acct.fetchVerifiedSession(); }
const errName = (e: any) => (e instanceof acct.AccountUnavailableError ? `AccountUnavailableError(${e.reason})` : e?.name ?? String(e));

async function main() {
  // C1
  await fresh();
  const g0 = store.sessionStore.generation;
  await verifyAs('acct-a', 'r1'); const gSame = store.sessionStore.generation;
  await verifyAs('acct-b', 'r2'); const gB = store.sessionStore.generation;
  await verifyAs('acct-a', 'r3'); const gA2 = store.sessionStore.generation;
  await verifyAs('acct-a', 'r4'); const gRelogin = store.sessionStore.generation;
  const before = store.sessionStore.generation;
  (window as any).fetch = (globalThis as any).fetch = async () => new Response('x', { status: 503 });
  await acct.fetchVerifiedSession();
  (window as any).fetch = (globalThis as any).fetch = platform;
  check('C1 same account + same session ref keeps the generation; another account, back to A, and a same-account re-login (new ref) each start a new one; an unknown answer changes nothing',
    gSame === g0 && gB > gSame && gA2 > gB && gRelogin > gA2 && store.sessionStore.generation === before && store.sessionStore.account === 'acct-a' && acct.getAccountEpoch() === store.sessionStore.generation,
    { g0, gSame, gB, gA2, gRelogin, after: store.sessionStore.generation });

  // C2
  await fresh();
  await T.apiFetch('/api/people');
  await T.apiFetch('/api/people', { headers: { 'X-Aura-Expected-Account': 'explicit' } });
  await T.apiFetch('https://elsewhere.example/api/people');
  const c2 = sent.map((s) => s.expected);
  await fresh(null);
  store.sessionStore.confirmSignedIn(); // a session without a verified identity (never produced by the app)
  await T.apiFetch('/api/people');
  check('C2 the transport states the generation\'s account on same-origin /api; an explicit statement wins; other origins and unknown identity get none', c2[0] === 'acct-a' && c2[1] === 'explicit' && c2[2] === null && sent[0]?.expected === null, { c2, unknown: sent[0] });

  // C3
  const c3: Record<string, unknown> = {};
  for (const [label, during] of [
    ['switch to B', () => verifyAs('acct-b', 'r9')],
    ['same-account re-login', () => verifyAs('acct-a', 'r9')],
    ['sign-out starts', () => { store.sessionStore.startSignOut(); }], // held, then signed out
  ] as const) {
    await fresh();
    const op = store.sessionStore.generation;
    onQuery = during as () => Promise<void>;
    const pending = T.sharedTransport.forGeneration(op).request('/api/groups', { method: 'POST' });
    // A sign-out in flight HOLDS the request (AUTH): it is decided when the sign-out completes.
    if (label === 'sign-out starts') { await settle(); store.sessionStore.endSignOut('signed_out'); }
    const o = await pending;
    c3[label] = { kind: o.kind, reason: (o as any).reason, sent: sent.length };
  }
  await fresh();
  let live = true; onQuery = () => { live = false; };
  const v = await T.sharedTransport.forGeneration(store.sessionStore.generation, () => live).request('/api/moments', { method: 'POST' });
  c3['view ended'] = { kind: v.kind, reason: (v as any).reason, sent: sent.length };
  await fresh();
  const ok = await T.sharedTransport.forGeneration(store.sessionStore.generation, () => true).request('/api/moments', { method: 'POST' });
  c3['eligible'] = { kind: ok.kind, sent: sent.length, expected: sent[0]?.expected };
  check('C3 after the lock wait: switch / re-login / sign-out -> never sent; view ended -> never sent (view_ended); eligible -> sent once with its account',
    Object.entries(c3).every(([k, x]: [string, any]) => (k === 'eligible' ? x.kind === 'response' && x.sent === 1 && x.expected === 'acct-a' : x.kind === 'not_dispatched' && x.sent === 0)) && (c3['view ended'] as any).reason === 'view_ended',
    c3);

  // C4
  await fresh();
  const otherTab = (kind: string, outcome?: string) => { const m = { kind, tx: 'other:1', tab: 'other-tab', at: Date.now(), ...(outcome ? { outcome } : {}) }; localStorage.setItem(acct.TRANSITION_STORAGE_KEY, JSON.stringify(m)); acct.__deliverStorageEventForTests({ key: acct.TRANSITION_STORAGE_KEY, newValue: JSON.stringify(m) }); };
  otherTab('signing-in');
  const refused = await T.sharedTransport.forGeneration(store.sessionStore.generation).request('/api/people', { method: 'POST' });
  const refusedSent = sent.length;
  otherTab('ended', 'resumed');
  // in flight when the other tab starts: its result is held, then delivered in the same session
  let release!: () => void;
  answer = () => new Promise<Response>((r) => { release = () => r(Response.json({ ok: true })); });
  const inflight = T.sharedTransport.forGeneration(store.sessionStore.generation).request('/api/people', { method: 'POST' });
  await settle(); otherTab('signing-in'); release(); await settle();
  let delivered: string | null = null; void inflight.then((o: any) => { delivered = o.kind; });
  await settle(); const heldWhileTransition = delivered === null;
  otherTab('ended', 'resumed'); store.sessionStore.poke();
  const o1 = await inflight;
  // in flight, the other tab switches the account: the session ends -> unconfirmed
  await fresh();
  answer = () => new Promise<Response>((r) => { release = () => r(Response.json({ ok: true })); });
  const inflight2 = T.sharedTransport.forGeneration(store.sessionStore.generation).request('/api/people', { method: 'POST' });
  await settle(); otherTab('signing-in'); release(); await settle();
  session = { account: 'acct-b', ref: 'rb' };
  otherTab('ended', 'switched');
  const o2 = await inflight2;
  check('C4 another tab\'s transition: a new request is refused before dispatch; an in-flight result is held, delivered after "resumed", and unconfirmed (never "not sent") after an account switch',
    refused.kind === 'not_dispatched' && (refused as any).reason === 'transition' && refusedSent === 0 && heldWhileTransition && o1.kind === 'response' && o2.kind === 'unconfirmed',
    { refused, refusedSent, heldWhileTransition, o1: o1.kind, o2 });

  // C5
  await fresh();
  let b = acct.captureAccountBinding();
  onQuery = () => verifyAs('acct-b', 'rb');
  let e1 = ''; try { await ABF.boundFetch(b, '/api/groups', { method: 'POST' }); } catch (e) { e1 = errName(e); }
  const s1 = sent.length;
  await fresh();
  b = acct.captureAccountBinding(); let liveV = true; onQuery = () => { liveV = false; };
  let e2 = ''; try { await ABF.boundFetch(b, '/api/groups', { method: 'POST' }, undefined, { eligible: () => liveV }); } catch (e) { e2 = errName(e); }
  const s2 = sent.length;
  await fresh();
  b = acct.captureAccountBinding();
  answer = async () => { await verifyAs('acct-b', 'rb'); return Response.json({ ok: true }); };
  let e3 = ''; try { await ABF.boundFetch(b, '/api/groups', { method: 'POST' }); await settle(); } catch (e) { e3 = errName(e); }
  await settle();
  const s3 = sent.filter((x) => x.url.includes('/api/groups')).length;
  check('C5 boundFetch: switch during the wait -> AccountUnavailableError, not sent; view ended -> DispatchCanceledError, not sent; account changed after dispatch -> StaleAccountCompletionError, sent exactly once (no retry)',
    /AccountUnavailableError/.test(e1) && s1 === 0 && e2 === 'DispatchCanceledError' && s2 === 0 && e3 === 'StaleAccountCompletionError' && s3 === 1, { e1, s1, e2, s2, e3, s3 });

  // C6
  await fresh();
  const firstA = acct.captureAccountBinding();
  await verifyAs('acct-b', 'rb'); await verifyAs('acct-a', 'ra2');
  let e6 = ''; try { await ABF.boundFetch(firstA, '/api/moments', { method: 'POST' }); } catch (e) { e6 = errName(e); }
  const firstGenReq = await T.sharedTransport.forGeneration(firstA.epoch).request('/api/moments', { method: 'POST' });
  check('C6 rapid A -> B -> A: work bound to the first A is never sent under the second A (binding and generation both refused)', /AccountUnavailableError\(stale\)/.test(e6) && firstGenReq.kind === 'not_dispatched' && sent.length === 0, { e6, firstGenReq, sent });

  // C7
  await fresh();
  answer = () => markNotApplied(Response.json({ code: 'account_mismatch' }, { status: 409 }));
  const checks0 = sessionChecks;
  await T.apiFetch('/api/people', { method: 'POST' }); await settle();
  const afterAttested = sessionChecks;
  answer = () => Response.json({ code: 'account_mismatch' }, { status: 409 });
  await T.apiFetch('/api/people', { method: 'POST' }); await settle();
  check('C7 an attested 409 account_mismatch triggers the designated session check; an unattested one does not', afterAttested === checks0 + 1 && sessionChecks === afterAttested, { checks0, afterAttested, now: sessionChecks });

  // C8
  ABF.installAccountBoundFetch();
  check('C8 no global fetch wrapper: installAccountBoundFetch leaves window.fetch as the platform function', (window as any).fetch === platform && (window as any).fetch[platformFetchMarker] === true);

  // C9
  await fresh();
  const A = 'acct-a', Bacct = 'acct-b';
  const bindingA = acct.captureAccountBinding();
  answer = () => { throw new TypeError('offline'); };
  const first = await sync.submitActivityLog({ activityTitle: 'Walk', clientRequestId: 'req-a-1', logTimestamp: new Date().toISOString() } as any, 'tmp-1', undefined, bindingA, { newOperation: { activityTitle: 'Walk' } });
  const owned = await q.readOwnedQueue(A);
  await verifyAs(Bacct, 'rb');
  answer = () => Response.json({ ok: true });
  sent.length = 0;
  const auto = await sync.replayOfflineQueue();
  let retryErr = ''; let retry: any = null;
  try { retry = await sync.submitActivityLog({ activityTitle: 'Walk', clientRequestId: 'req-a-1', logTimestamp: new Date().toISOString() } as any, 'tmp-1', undefined, bindingA, { explicitRetry: true }); } catch (e) { retryErr = errName(e); }
  (globalThis as any)[sync.DORMANT_REPLAY_TEST_FLAG] = true;
  const dormant = await sync.replayOfflineQueue();
  delete (globalThis as any)[sync.DORMANT_REPLAY_TEST_FLAG];
  const stillA = await q.readOwnedQueue(A);
  check('C9 offline replay is account-bound: A\'s unsent activity is never sent under B (automatic replay disabled; Retry under A\'s binding refused before dispatch; B\'s dormant replay sends none of A\'s); A\'s entry is kept for A',
    owned.ok && owned.total >= 1 && auto.stoppedBecause === 'disabled' && (/AccountUnavailableError/.test(retryErr) || retry?.kind === 'account-changed') && sent.filter((s) => s.url.includes('/api/habit-logs') && s.method === 'POST').length === 0 && stillA.ok && stillA.total === owned.total,
    { first: first?.kind, ownedTotal: owned.total, auto: auto.stoppedBecause, retryErr, retry: retry?.kind, dormant: dormant.stoppedBecause, sent, stillA: stillA.total });

  // C10
  await fresh();
  {
    const so = require(path.join(WEB, 'lib', 'signOut'));
    so.__resetSignOutForTests();
    let releaseWrite!: () => void;
    answer = (url) => url.includes('/api/auth/logout') ? Response.json({ loggedOut: true }) : new Promise<Response>((r) => { releaseWrite = () => r(Response.json({ ok: true })); });
    const b10 = acct.captureAccountBinding();
    let writeErr = '';
    const w = ABF.boundFetch(b10, '/api/groups', { method: 'POST' }).catch((e: any) => { writeErr = errName(e); });
    await settle();
    const out = await so.performSignOut({ fetch: (i: any, n: any) => (globalThis as any).fetch(i, n), confirm: () => true, settleTimeoutMs: 3000 });
    await w;
    releaseWrite?.();
    const writes = sent.filter((x) => x.url.includes('/api/groups')).length;
    const logouts = sent.filter((x) => x.url.includes('/api/auth/logout'));
    check('C10 sign-out with an account-bound write in flight completes (not busy); the write is unconfirmed and sent once; the logout is account-bound', out.outcome === 'signed-out' && writeErr === 'StaleAccountCompletionError' && writes === 1 && logouts.length === 1 && logouts[0].expected === 'acct-a', { out: out.outcome, writeErr, writes, logouts });
  }

  // ---- C11 (39310; rewritten 39311 after independent finding D2) no raw, unstated request to an account-scoped route --
  // With the global wrapper retired, a raw request carries no X-Aura-Expected-Account: the account boundary refuses it
  // (503) or -- for an "optional" route -- cannot refuse a stale page. 39310 found two (RhythmSettingsEditor, trackEvent).
  // 39311: the earlier line regex missed 14 of 16 request shapes and never scanned public/ (independent D2). This guard
  // walks the TypeScript AST of every browser/library module (app/ minus app/api, components/, lib/, public/, pages/
  // minus pages/api) and flags EVERY reference to the global fetch (call, alias, bind, ?.(), Reflect.apply, via
  // window / globalThis / self, across lines), XMLHttpRequest, EventSource, WebSocket, sendBeacon and /api form
  // actions. Each hit must be an allowlisted exempt, external, transport-internal or self-stating site, with a reason.
  {
    const fs = require('fs');
    const tsc = require(require.resolve('typescript', { paths: [WEB] }));
    // 39311 round 2 (independent): receivers unwrapped (as / ! / parentheses), top / parent / frames /
    // document.defaultView are global, element access (x['fetch']), destructuring from a global, global
    // XMLHttpRequest / EventSource / WebSocket members, and intrinsic-element / DOM form actions are all hits; each hit
    // is identified by its OWN call / declaration node text (not its line) and every allowlist entry has an exact count.
    const detect = (file: string, text: string) => {
      const kind = /\.tsx$/.test(file) ? tsc.ScriptKind.TSX : /\.jsx?$|\.mjs$/.test(file) ? tsc.ScriptKind.JS : tsc.ScriptKind.TS;
      const sf = tsc.createSourceFile(file, text, tsc.ScriptTarget.Latest, true, kind);
      const out: Array<{ line: number; kind: string; text: string }> = [];
      const GLOBALS = new Set(['window', 'globalThis', 'self', 'top', 'parent', 'frames']);
      const NET = new Set(['fetch', 'XMLHttpRequest', 'EventSource', 'WebSocket']);
      const unwrap = (e: any): any => { while (e && (tsc.isParenthesizedExpression(e) || tsc.isAsExpression(e) || tsc.isNonNullExpression(e) || tsc.isTypeAssertionExpression?.(e) || (tsc.isSatisfiesExpression && tsc.isSatisfiesExpression(e)))) e = e.expression; return e; };
      const isGlobal = (e: any): boolean => { e = unwrap(e); return (tsc.isIdentifier(e) && GLOBALS.has(e.text)) || (tsc.isPropertyAccessExpression(e) && e.name.text === 'defaultView') || (tsc.isPropertyAccessExpression(e) && isGlobal(e.expression) && GLOBALS.has(e.name.text)); };
      const ctx = (n: any) => { let c = n; while (c.parent && !tsc.isCallExpression(c) && !tsc.isNewExpression(c) && !tsc.isVariableDeclaration(c) && !tsc.isParameter(c) && !tsc.isJsxAttribute(c) && !tsc.isBinaryExpression(c) && !tsc.isExpressionStatement(c)) c = c.parent; return c.getText(sf).replace(/\s+/g, ' ').trim(); };
      const add = (n: any, k: string) => { const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf)); out.push({ line: line + 1, kind: k, text: ctx(n) }); };
      const apiStr = (e: any) => { e = unwrap(e); return e && (tsc.isStringLiteral(e) || tsc.isNoSubstitutionTemplateLiteral(e) || tsc.isTemplateExpression(e)) && /^['"`]\/api/.test(e.getText(sf)); };
      const visit = (n: any) => {
        if (tsc.isIdentifier(n)) {
          const t = n.text, p = n.parent;
          if (NET.has(t)) {
            const isPropName = p && tsc.isPropertyAccessExpression(p) && p.name === n;
            const isBindingKey = p && tsc.isBindingElement(p) && (p.propertyName === n || (!p.propertyName && p.name === n));
            const ownName = p && (tsc.isPropertyAssignment(p) || tsc.isPropertySignature(p) || tsc.isMethodDeclaration(p) || tsc.isParameter(p) || tsc.isVariableDeclaration(p) || tsc.isImportSpecifier(p)) && p.name === n;
            if (isPropName) { if (isGlobal(p.expression)) add(n, 'global-' + t); }
            else if (isBindingKey) { let d = p.parent; while (d && !tsc.isVariableDeclaration(d)) d = d.parent; if (d && d.initializer && isGlobal(d.initializer)) add(n, 'global-' + t); }
            else if (!ownName && !(p && tsc.isTypeQueryNode(p)) && !(p && tsc.isTypeReferenceNode(p)) && !(p && tsc.isQualifiedName(p))) add(n, 'global-' + t);
          } else if (t === 'sendBeacon' && !(p && (tsc.isPropertyAssignment(p) || tsc.isMethodDeclaration(p)) && p.name === n)) add(n, 'sendBeacon');
        }
        if (tsc.isElementAccessExpression(n) && n.argumentExpression && (tsc.isStringLiteral(n.argumentExpression) || tsc.isNoSubstitutionTemplateLiteral(n.argumentExpression)) && (NET.has(n.argumentExpression.text) || n.argumentExpression.text === 'sendBeacon')) add(n, 'element-' + n.argumentExpression.text);
        if (tsc.isJsxAttribute(n) && /^(action|formAction)$/.test(n.name.getText(sf)) && n.initializer && /^[a-z]/.test(n.parent.parent.tagName.getText(sf))) { const ini = n.initializer; const lit = tsc.isStringLiteral(ini) ? ini : (tsc.isJsxExpression(ini) && ini.expression && (tsc.isStringLiteral(ini.expression) || tsc.isNoSubstitutionTemplateLiteral(ini.expression)) ? ini.expression : null); if (!lit || /^\/api/.test(lit.text)) add(n, 'form-action'); }
        if (tsc.isBinaryExpression(n) && n.operatorToken.kind === tsc.SyntaxKind.EqualsToken && tsc.isPropertyAccessExpression(n.left) && /^(action|formAction)$/.test(n.left.name.text) && apiStr(n.right)) add(n, 'form-action');
        if (tsc.isCallExpression(n) && tsc.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'setAttribute' && n.arguments.length === 2 && /^['"](action|formaction)['"]$/i.test(n.arguments[0].getText(sf)) && apiStr(n.arguments[1])) add(n, 'form-action');
        if ((tsc.isStringLiteral(n) || tsc.isNoSubstitutionTemplateLiteral(n)) && /action\s*=\s*["']\/api/i.test(n.text)) add(n, 'form-action');
        tsc.forEachChild(n, visit);
      };
      visit(sf); return out;
    };
    const corpus: Array<[string, string]> = [
      ['raw global fetch', "fetch('/api/people', { method: 'POST' })"],
      ['template URL', 'fetch(`/api/groups/${id}`, { method: "DELETE" })'],
      ['window.fetch', "window.fetch('/api/people', { method: 'POST' })"],
      ['globalThis.fetch', "globalThis.fetch('/api/people', { method: 'POST' })"],
      ['self.fetch', "self.fetch('/api/people')"],
      ['whitespace before paren', "fetch ('/api/people', { method: 'POST' })"],
      ['call split over lines', "async function f() { await fetch\n  ('/api/people', { method: 'POST' }); }"],
      ['alias of fetch', "const send = fetch; send('/api/people')"],
      ['bound fetch', "const f = fetch.bind(window); f('/api/people')"],
      ['optional call', "fetch?.('/api/people')"],
      ['Reflect.apply', "Reflect.apply(fetch, window, ['/api/people'])"],
      ['XMLHttpRequest', "const x = new XMLHttpRequest(); x.open('POST', '/api/people')"],
      ['sendBeacon', "navigator.sendBeacon('/api/product-events', body)"],
      ['EventSource', "new EventSource('/api/aura-updates')"],
      ['form post (JSX)', 'const F = () => <form action="/api/people" method="post" />;'],
      ['"//" inside a string earlier on the line', "const site = 'https://aura.example'; fetch('/api/people', { method: 'POST' })"],
      ['(window as any).fetch', "(window as any).fetch('/api/people')"],
      ['(globalThis as any).fetch', "(globalThis as any).fetch('/api/people')"],
      ["window['fetch']", "window['fetch']('/api/people')"],
      ['destructured from window', "const { fetch: send } = window; send('/api/people')"],
      ['top.fetch', "top.fetch('/api/people')"],
      ['document.defaultView.fetch', "document.defaultView.fetch('/api/people')"],
      ['new window.XMLHttpRequest', "new window.XMLHttpRequest()"],
      ['new window.EventSource', "new window.EventSource('/api/aura-updates')"],
      ["navigator['sendBeacon']", "navigator['sendBeacon']('/api/product-events', b)"],
      ['JSX formAction', 'const F = () => <button formAction="/api/people" />;'],
      ['DOM form action', "f.action = '/api/people'; f.submit();"],
      ['JSX action={expr}', 'const F = () => <form action={URL} />;'],
      ['setAttribute action', "f.setAttribute('action', '/api/people')"],
    ];
    const missed = corpus.filter(([, code]) => detect('corpus.tsx', code).length === 0).map(([k]) => k);
    check(`C11 negative controls: the guard catches every planted unstated request shape (${corpus.length} shapes from both independent rounds)`, missed.length === 0, missed);
    const benign = ["const r = await viewFetch.fetch('/api/people');", "function f(fetchImpl: typeof fetch) { return fetchImpl('/x'); }", "const o = { fetch: apiFetch }; o.fetch('/api/x');", "const { fetch: f } = op;", "const E = () => <EmptyState action={<Button onClick={go}>Go</Button>} />;", "// fetch('/api/people')", "const s = \"fetch('/api/people')\";"];
    check('C11 the guard does not flag the bound request layer, custom-component action props, comments or strings', benign.every((c) => detect('benign.tsx', c).length === 0), benign.map((c) => detect('benign.tsx', c)));
    // Each entry: the hit's own node text must match `re`, and exactly `count` hits in `file` match it.
    const ALLOWED: Array<{ file: string; kind: string; re: RegExp; count: number; why: string }> = [
      { file: 'app/moment/[token]/AuraMomentClient.tsx', kind: 'global-fetch', re: /^fetch\(`\/api\/aura-moments\/\$\{token\}\/response`, \{/, count: 1, why: 'public Moment link (exempt route)' },
      { file: 'app/find/GuestFindClient.tsx', kind: 'global-fetch', re: /^fetch\((`\/api\/guest\/state\?token=|'\/api\/guest\/timing-search'|'\/api\/guest\/state')/, count: 3, why: 'guest routes (exempt)' },
      { file: 'app/find/GuestFindClient.tsx', kind: 'global-fetch', re: /^fetch\(i, \{ \.\.\.n, signal \}\)$/, count: 1, why: 'sign-in code request (auth, exempt)' },
      { file: 'app/page.tsx', kind: 'global-fetch', re: /^fetch\(input, init\)$/, count: 1, why: 'session bootstrap (/api/auth/session, exempt)' },
      { file: 'app/page.tsx', kind: 'global-fetch', re: /^fetch\(url, init\)$/, count: 1, why: 'performSignOut transport: it states its account itself (C10, R5)' },
      { file: 'app/account/delete/AccountDeleteClient.tsx', kind: 'global-fetch', re: /^fetch\(i, n\)$/, count: 1, why: 'ACCOUNT-01-I1 performAccountDeletion transport: the deletion states its account itself; the receipt probe and session read are exempt' },
      { file: 'lib/accountSession.ts', kind: 'global-fetch', re: /^fetch\(i, n\)$/, count: 1, why: 'the designated session check (/api/auth/session, exempt)' },
      { file: 'lib/signInCode.ts', kind: 'global-fetch', re: /^fetchImpl: typeof fetch = fetch$|^fetch\(i, n\)$/, count: 2, why: 'sign-in code request / verification (auth, exempt)' },
      { file: 'lib/apiTransport.ts', kind: 'global-fetch', re: /^globalThis\.fetch\(input, init\)$/, count: 2, why: 'the ONE request layer itself (it states the account) and its session check' },
      { file: 'lib/trackEvent.ts', kind: 'global-fetch', re: /^fetch\('\/api\/product-events', \{ method: 'POST', headers,/, count: 1, why: 'telemetry ("optional" route): states the verified account when there is one (39310)' },
      { file: 'lib/email.ts', kind: 'global-fetch', re: /^fetch\(url, \{|^fetch\('https:\/\/api\.resend\.com\/emails'/, count: 2, why: 'server-side email provider (external URL)' },
      { file: 'lib/geocoding.ts', kind: 'global-fetch', re: /^fetch\(url\.toString\(\), /, count: 1, why: 'server-side geocoding provider (external URL)' },
      { file: 'public/sw.js', kind: 'global-fetch', re: /^fetch\((request|event\.request)\)$/, count: 4, why: 'service worker pass-through of the PAGE\'s own request (already stated by the page\'s transport)' },
      { file: 'public/sw.js', kind: 'global-fetch', re: /^fetch\('\/api\/(reminders\/seen|product-events)', \{/, count: 2, why: 'notification click: "optional" routes by policy (reminders/seen verifies the reminder belongs to the session user); independent note N5' },
    ];
    const files: string[] = [];
    const walk = (d: string) => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!((d === path.join(WEB, 'app') || d === path.join(WEB, 'pages')) && e.name === 'api')) walk(f); } else if (/\.(ts|tsx|js|jsx|mjs)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) files.push(f); } };
    ['app', 'components', 'lib', 'public', 'pages'].forEach((r) => walk(path.join(WEB, r)));
    const unknown: string[] = [];
    const used = new Map<number, number>();
    let hits = 0;
    for (const f of files) {
      const rel = path.relative(WEB, f).split(path.sep).join('/');
      for (const h of detect(rel, fs.readFileSync(f, 'utf8'))) {
        hits++;
        const k = ALLOWED.findIndex((a) => a.file === rel && a.kind === h.kind && a.re.test(h.text));
        if (k < 0) unknown.push(`${rel}:${h.line} [${h.kind}] ${h.text.slice(0, 120)}`); else used.set(k, (used.get(k) ?? 0) + 1);
      }
    }
    const countMismatch = ALLOWED.map((a, k) => ({ file: a.file, re: String(a.re), expected: a.count, found: used.get(k) ?? 0 })).filter((x) => x.expected !== x.found);
    check(`C11 every raw request site in the web app's browser/library code (${files.length} files incl. public/; ${hits} sites) is an allowlisted exempt, external, transport-internal or self-stating site, matched by its own node text with an exact count -- account-scoped requests go through the ONE request layer`, unknown.length === 0 && countMismatch.length === 0 && files.some((f) => f.endsWith(path.join('public', 'sw.js'))), { unknown, countMismatch });
    // the line-level hole (independent R4): a second, unstated call beside an allowlisted one is NOT covered by it
    const r4 = detect('app/page.tsx', "const boot = await fetchSessionBootstrap((input, init) => fetch(input, init)); fetch('/api/people', { method: 'POST' });");
    check('C11 negative control (R4): an unstated call placed on the same line as an allowlisted call is still a hit outside the allowlist', r4.some((h) => !ALLOWED.some((a) => a.file === 'app/page.tsx' && a.re.test(h.text))));
    const hookRefs = files.filter((f) => /useHabitLogs/.test(fs.readFileSync(f, 'utf8')));
    check('C11 the removed raw-fetch hook (app/hooks/useHabitLogs.ts) stays removed and unreferenced', hookRefs.length === 0 && !fs.existsSync(path.join(WEB, 'app', 'hooks', 'useHabitLogs.ts')), hookRefs);
    // trackEvent states the verified account
    const sentTE: any[] = [];
    const prevFetch = (globalThis as any).fetch;
    (globalThis as any).fetch = async (u: any, init: any) => { sentTE.push({ u: String(u), expected: new Headers(init?.headers ?? {}).get('X-Aura-Expected-Account') }); return new Response('{}', { status: 200 }); };
    store.sessionStore.confirmSignedIn({ account: 'acct-telemetry' });
    require(path.join(WEB, 'lib', 'trackEvent')).trackEvent('home_viewed');
    await settle();
    (globalThis as any).fetch = prevFetch;
    check('C11 telemetry from a signed-in page states the verified account', sentTE.some((x) => x.u === '/api/product-events' && x.expected === 'acct-telemetry'), sentTE);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e?.stack ?? e); process.exit(1); });
