/**
 * AURA-AUTH-DEV-01 -- the client session modules load in ANY order (no import cycle, no TDZ).
 *   npx ts-node test/authDevImportCycle.test.ts
 *
 * Defect: lib/apiTransport.ts imported lib/sessionClient.ts (for fetchSessionBootstrap) while
 * lib/sessionClient.ts imported lib/apiTransport.ts (for the boundary errors). When a page imported
 * apiTransport FIRST (app/page.tsx -> lib/sessionOperation.tsx -> lib/apiTransport.ts), `next dev`
 * evaluated sessionClient's `export const SessionFencedError = SessionOutcomeUnconfirmedError` while
 * apiTransport's class was still in its temporal dead zone:
 *   ReferenceError: Cannot access 'SessionOutcomeUnconfirmedError' before initialization  (HTTP 500 on /)
 * CommonJS (ts-node) does not reproduce it -- a cyclic require yields `undefined`, not a ReferenceError --
 * so this test transpiles the REAL modules to native ES modules (the semantics webpack's dev build keeps)
 * and imports them in a fresh Node process in every entry order.
 *
 * Checks:
 *   S1  the runtime import graph (type-only imports elided, as the bundler does) of the session modules
 *       has no cycle; lib/sessionBootstrap.ts imports nothing; apiTransport never imports sessionClient.
 *   R*  native-ESM load in each entry order succeeds, and the compatibility exports keep identity:
 *       SessionFencedError === SessionOutcomeUnconfirmedError, re-exported classes / guards / the
 *       bootstrap check are the same objects as their sources, instanceof holds across modules.
 *   N1  negative control: the same harness on a two-module fixture shaped like the original defect
 *       reports the exact ReferenceError (so a pass above is not the harness missing the failure).
 * No network, no database, no browser. Root deps only (typescript).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as ts from 'typescript';

let passes = 0;
let failures = 0;
const check = (label: string, ok: boolean, detail?: string) => {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail ? `\n       ${detail}` : ''}`);
  if (ok) passes++;
  else failures++;
};

const LIB = path.join(__dirname, '..', 'apps', 'web', 'lib');
const ENTRIES = ['apiTransport', 'sessionClient'];

/** Transpile a module to ESM exactly as a bundler would see it at runtime (type-only imports elided). */
function toEsm(source: string, fileName: string): string {
  return ts.transpileModule(source, {
    fileName,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, isolatedModules: true, verbatimModuleSyntax: false },
  }).outputText;
}
const RELATIVE = /(?:import|export)\s[^'";]*?from\s+['"](\.\/[^'"]+)['"]|import\s+['"](\.\/[^'"]+)['"]/g;
function runtimeImports(js: string): string[] {
  const out: string[] = [];
  for (const m of js.matchAll(RELATIVE)) out.push((m[1] ?? m[2]).slice(2));
  return out;
}
function resolveTs(dir: string, name: string): string {
  for (const ext of ['.ts', '.tsx']) {
    const p = path.join(dir, name + ext);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`cannot resolve ./${name} in ${dir}`);
}

/** Emits the runtime closure of `entries` (relative imports in `dir`) as .mjs into `outDir`; returns the graph. */
function emitClosure(dir: string, entries: string[], outDir: string, read: (p: string) => string): Map<string, string[]> {
  const graph = new Map<string, string[]>();
  const todo = [...entries];
  while (todo.length) {
    const name = todo.pop()!;
    if (graph.has(name)) continue;
    const file = resolveTs(dir, name);
    const js = toEsm(read(file), file);
    const deps = runtimeImports(js);
    graph.set(name, deps);
    fs.writeFileSync(path.join(outDir, `${name}.mjs`), js.replace(/(from\s+|import\s+)(['"])\.\/([^'"]+)\2/g, (_m, kw, q, n) => `${kw}${q}./${n}.mjs${q}`));
    todo.push(...deps);
  }
  return graph;
}
function findCycle(graph: Map<string, string[]>): string[] | null {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (n: string): string[] | null => {
    if (state.get(n) === 2) return null;
    if (state.get(n) === 1) return [...stack.slice(stack.indexOf(n)), n];
    state.set(n, 1);
    stack.push(n);
    for (const d of graph.get(n) ?? []) {
      const c = visit(d);
      if (c) return c;
    }
    stack.pop();
    state.set(n, 2);
    return null;
  };
  for (const n of graph.keys()) {
    const c = visit(n);
    if (c) return c;
  }
  return null;
}
/** Runs an ESM script in a fresh Node process (fresh module graph per entry order). */
function runEsm(dir: string, script: string): { ok: boolean; out: string } {
  const file = path.join(dir, `probe-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, script);
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-auth-dev-01-'));
try {
  // ---- S1: static runtime graph ------------------------------------------------------------------
  const graph = emitClosure(LIB, [...ENTRIES, 'sessionBootstrap'], tmp, (p) => fs.readFileSync(p, 'utf8'));
  const cycle = findCycle(graph);
  check('S1a the runtime import graph of the client session modules has no cycle', cycle === null, cycle ? `cycle: ${cycle.join(' -> ')}` : undefined);
  check('S1b lib/sessionBootstrap.ts is a leaf (imports nothing at runtime)', (graph.get('sessionBootstrap') ?? ['?']).length === 0, `imports: ${graph.get('sessionBootstrap')}`);
  check('S1c lib/apiTransport.ts does not import lib/sessionClient.ts', !(graph.get('apiTransport') ?? []).includes('sessionClient'), `imports: ${graph.get('apiTransport')}`);
  check('S1d lib/apiTransport.ts takes the session check from lib/sessionBootstrap.ts', (graph.get('apiTransport') ?? []).includes('sessionBootstrap'));

  // ---- R*: native ESM load in every entry order ----------------------------------------------------
  const identity = `
    const t = await import('./apiTransport.mjs');
    const c = await import('./sessionClient.mjs');
    const b = await import('./sessionBootstrap.mjs');
    const fail = [];
    const eq = (label, a, b) => { if (a !== b || a === undefined) fail.push(label); };
    eq('SessionFencedError alias', c.SessionFencedError, t.SessionOutcomeUnconfirmedError);
    eq('SessionOutcomeUnconfirmedError re-export', c.SessionOutcomeUnconfirmedError, t.SessionOutcomeUnconfirmedError);
    eq('SessionNotDispatchedError re-export', c.SessionNotDispatchedError, t.SessionNotDispatchedError);
    eq('isSessionFencedError re-export', c.isSessionFencedError, t.isSessionFencedError);
    eq('fetchSessionBootstrap via sessionClient', c.fetchSessionBootstrap, b.fetchSessionBootstrap);
    if (!(new c.SessionFencedError() instanceof t.SessionOutcomeUnconfirmedError)) fail.push('instanceof (alias -> class)');
    if (!(new t.SessionNotDispatchedError('view_ended') instanceof c.SessionNotDispatchedError)) fail.push('instanceof (re-export)');
    if (!c.isSessionFencedError(new c.SessionFencedError()) || !t.isUnconfirmedError(new c.SessionFencedError())) fail.push('fenced / unconfirmed classification');
    if (typeof c.createFencedFetch !== 'function' || typeof c.createAuthFence !== 'function') fail.push('createFencedFetch / createAuthFence');
    if (typeof t.apiFetch !== 'function' || t.apiFetch !== t.ambientApiFetch) fail.push('apiFetch alias');
    if (t.EXPECTED_ACCOUNT_HEADER_NAME !== 'X-Aura-Expected-Account') fail.push('expected-account header name');
    if (fail.length) { console.error('identity: ' + fail.join(', ')); process.exit(1); }
    console.log('identity ok');
  `;
  const orders: Array<[string, string[]]> = [
    ['R1 apiTransport first (the app/page.tsx -> sessionOperation order that failed in next dev)', ['apiTransport', 'sessionClient']],
    ['R2 sessionClient first', ['sessionClient', 'apiTransport']],
    ['R3 sessionBootstrap first', ['sessionBootstrap', 'apiTransport', 'sessionClient']],
  ];
  for (const [label, order] of orders) {
    const r = runEsm(tmp, `${order.map((n) => `await import('./${n}.mjs');`).join('\n')}\n${identity}`);
    check(`${label}: loads, and every compatibility export keeps identity / instanceof`, r.ok && /identity ok/.test(r.out), r.out);
  }

  // ---- N1: negative control -- the original shape must be caught by this harness --------------------
  const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-auth-dev-01-fixture-'));
  const fixture: Record<string, string> = {
    transport: `import { boot } from './client';\nexport class Unconfirmed extends Error {}\nexport const useBoot = () => boot;\n`,
    client: `import { Unconfirmed } from './transport';\nexport const boot = 1;\nexport const Fenced = Unconfirmed;\n`,
  };
  for (const n of Object.keys(fixture)) fs.writeFileSync(path.join(fx, `${n}.ts`), fixture[n]);
  const fxGraph = emitClosure(fx, ['transport'], fx, (p) => fs.readFileSync(p, 'utf8'));
  const fxRun = runEsm(fx, `await import('./transport.mjs');`);
  check(
    'N1 negative control: a defect-shaped cycle is detected statically AND fails natively with the TDZ ReferenceError',
    !!findCycle(fxGraph) && !fxRun.ok && /ReferenceError: Cannot access 'Unconfirmed' before initialization/.test(fxRun.out),
    `cycle=${JSON.stringify(findCycle(fxGraph))} out=${fxRun.out}`
  );
  fs.rmSync(fx, { recursive: true, force: true });
} catch (err) {
  check('harness ran', false, String((err as Error)?.stack ?? err));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
