/**
 * AURA-ANDROID-REL-04 R26 (39304 F1) -- the shared dispatch guard in boundFetch (lib/accountBoundFetch.ts).
 *
 *   G1  the operation ends WHILE the request awaits its Web Locks check -> canceled before dispatch
 *       (DispatchCanceledError), the transport is never invoked
 *   G2  the account changes / the same account re-logs in during that wait -> refused before dispatch (binding check
 *       at the same point), the transport is never invoked
 *   G3  an eligible operation is sent once, with its account as the expected account
 *   G4  eligibility lost AFTER dispatch is NOT reported as canceled: the request was sent and its response returned
 *       (the caller classifies it -- a dispatched write is never "nothing was sent")
 *   G5  no asynchronous gap: the eligibility check and the transport call happen in the same synchronous turn
 *
 * The R25 boundFetch (vendored from 98e2d459, checked against git) is the negative control for G1: it sends.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R26DispatchGuard.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const ts = require(require.resolve('typescript', { paths: [WEB] }));
const Module = require('module');
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 600) : ''}`); }

const BASE = '98e2d459';
const oldSrc = fs.readFileSync(path.join(__dirname, 'fixtures', `rel04-${BASE}`, 'accountBoundFetch.ts.txt'), 'utf8');
try { execFileSync('git', ['cat-file', '-e', `${BASE}^{commit}`], { stdio: 'ignore' }); check(`fixture rel04-${BASE}/accountBoundFetch.ts.txt == ${BASE} apps/web/lib/accountBoundFetch.ts`, execFileSync('git', ['show', `${BASE}:apps/web/lib/accountBoundFetch.ts`], { encoding: 'utf8' }) === oldSrc); } catch { console.log(`SKIP fixture re-check: ${BASE} not in this checkout (shallow clone)`); }
function compile(source: string, fakeFile: string) {
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const m = new Module(fakeFile, module); m.filename = fakeFile; m.paths = Module._nodeModulePaths(path.dirname(fakeFile)); m._compile(js, fakeFile); return m.exports;
}
const acct = require(path.join(WEB, 'lib', 'accountSession'));
const CUR = require(path.join(WEB, 'lib', 'accountBoundFetch'));
const OLD = compile(oldSrc, path.join(WEB, 'lib', `accountBoundFetch.${BASE}.js`));

// Web Locks double: the query (the boundFetch's last await) runs a hook
let onQuery: null | (() => void | Promise<void>) = null;
const nav: any = (globalThis as any).navigator ?? {};
Object.defineProperty(nav, 'locks', { configurable: true, value: { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({}) : b({})), query: async () => { const h = onQuery; onQuery = null; if (h) await h(); return { held: [] }; } } });
if (!(globalThis as any).navigator) Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true });

let serverAccount = 'acct-a';
const sessionFetch = async () => new Response(JSON.stringify({ user: { id: serverAccount } }), { status: 200, headers: { 'content-type': 'application/json' } });
async function fresh() { acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2)); serverAccount = 'acct-a'; await acct.fetchVerifiedSession(sessionFetch); }
async function switchTo(account: string) { serverAccount = account; acct.invalidateAccount(); await acct.fetchVerifiedSession(sessionFetch); }

async function run(impl: any, opts: { endDuringWait?: 'view' | 'to-b' | 'relogin'; endAfterDispatch?: boolean }) {
  await fresh();
  const binding = acct.captureAccountBinding();
  let live = true, sent = 0, sameTurn: boolean | null = null, expected: string | null = null;
  let checkedAt = -1;
  const eligible = () => { checkedAt = performance.now(); return live; };
  const transport = async (_u: any, init: any) => {
    sent++; expected = new Headers(init.headers).get('X-Aura-Expected-Account');
    sameTurn = checkedAt >= 0; // set by the synchronous check just before (reset below if a turn passed)
    if (opts.endAfterDispatch) live = false;
    return new Response('{}', { status: 200 });
  };
  if (opts.endDuringWait) onQuery = async () => {
    if (opts.endDuringWait === 'view') live = false;
    if (opts.endDuringWait === 'to-b') await switchTo('acct-b');
    if (opts.endDuringWait === 'relogin') await switchTo('acct-a'); // the same account in a NEW session (epoch)
  };
  // G5: a microtask scheduled right after the check would reset `checkedAt` before an awaited transport call
  const orig = eligible;
  const probeEligible = () => { const r = orig(); queueMicrotask(() => { checkedAt = -1; }); return r; };
  let error: string | null = null, status: number | null = null;
  try {
    const res = await impl.boundFetch(binding, '/api/groups', { method: 'POST' }, transport, { eligible: probeEligible });
    status = res.status;
  } catch (e: any) { error = e?.name === 'Error' ? e.constructor?.name ?? e.name : e?.name ?? String(e); if (e instanceof acct.AccountUnavailableError) error = `AccountUnavailableError(${e.reason})`; }
  return { sent, sameTurn, expected, error, status };
}

async function main() {
  const g1 = await run(CUR, { endDuringWait: 'view' });
  const g1old = await run(OLD, { endDuringWait: 'view' });
  check('G1 reproduces on R25 (98e2d459): a request whose operation ended while it awaited the Web Locks check is still SENT', g1old.sent === 1, g1old);
  check('G1 closed: the operation ended during the Web Locks wait -> canceled before dispatch (DispatchCanceledError), the transport is never invoked', g1.sent === 0 && g1.error === 'DispatchCanceledError', g1);
  const g2b = await run(CUR, { endDuringWait: 'to-b' });
  const g2r = await run(CUR, { endDuringWait: 'relogin' });
  check('G2: a switch to B / a same-account re-login during the wait is refused before dispatch (binding re-checked at the same point); nothing is sent', g2b.sent === 0 && /AccountUnavailableError\(stale|transition\)/.test(String(g2b.error)) && g2r.sent === 0 && /AccountUnavailableError/.test(String(g2r.error)), { g2b, g2r });
  const g3 = await run(CUR, {});
  check('G3: an eligible operation is sent exactly once, stating its account', g3.sent === 1 && g3.expected === 'acct-a' && g3.status === 200 && g3.error === null, g3);
  const g4 = await run(CUR, { endAfterDispatch: true });
  check('G4: eligibility lost AFTER dispatch is not "canceled" -- the request was sent and its response returned to the caller (which classifies it)', g4.sent === 1 && g4.status === 200 && g4.error === null, g4);
  check('G5: no asynchronous gap -- the final eligibility check and the transport call happen in the same synchronous turn', g3.sameTurn === true, g3);
  const src = fs.readFileSync(path.join(WEB, 'lib', 'accountBoundFetch.ts'), 'utf8');
  check('G5 (source): in boundFetch the eligibility check is immediately followed by the transport call, with no await between', /if \(options\.eligible && !options\.eligible\(\)\) throw new DispatchCanceledError\(\);\s*const res = await fetchImpl\(/.test(src));
  const funnels = ['MyGroups.tsx', 'MyMoments.tsx'].map((f) => fs.readFileSync(path.join(WEB, 'components', f), 'utf8'));
  check('the Groups and Moments funnels pass their operation scope as the dispatch guard and classify a pre-dispatch cancel as `canceled` (never sent), distinct from stale / unconfirmed', funnels.every((s) => /boundFetch\(scope\.binding, url, init, undefined, \{ eligible: \(\) => scope\.isLive\(\) \}\)/.test(s) && /if \(e instanceof DispatchCanceledError\) throw outcome\('canceled'\);/.test(s)));
  const sr = fs.readFileSync(path.join(WEB, 'lib', 'sessionRead.ts'), 'utf8');
  check('session-bound reads (lib/sessionRead.ts) pass their scope as the dispatch guard', /boundFetch\(s\.binding, url, \{\}, undefined, \{ eligible: \(\) => s\.isLive\(\) \}\)/.test(sr));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
