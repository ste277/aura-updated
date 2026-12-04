/**
 * AURA 39314-R1 (M-39314-1) -- negative controls for test execution integrity: the CI wrapper
 * (test/runCompleteSuite.sh) around a suite guarded by test/suiteIntegrity.ts must FAIL the step when
 *   K1 an assertion fails;
 *   K2 an awaited operation never resolves and the event loop drains (the original silent exit 0);
 *   K3 an awaited operation never resolves while other timers keep the process alive (bounded watchdog);
 *   K4 the suite exits 0 prematurely (process.exit(0) mid-suite);
 *   K5 the suite bypasses the guard entirely and exits 0 after printing a clean-looking summary (the wrapper's
 *      independent sentinel check);
 *   K6 a declared case never runs;
 *   K7 an unhandled rejection occurs;
 *   K8 a declared case starts but runs no check (its body was skipped -- independent finding F-1);
 * and PASS for the clean positive control K0. Each fixture is a tiny suite written to a temporary directory.
 */
import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';

const ROOT = path.join(__dirname, '..');
const WRAPPER = path.join(__dirname, 'runCompleteSuite.sh');
const GUARD = path.join(__dirname, 'suiteIntegrity').replace(/\\/g, '/');
// Inside the repository so the fixtures compile exactly like every other suite; always removed (see the end and 'exit').
const dir = fs.mkdtempSync(path.join(__dirname, '.suite-integrity-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
let passed = 0, failed = 0;
const check = (label: string, ok: boolean, detail?: string) => { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail ? '\n' + detail : ''}`); };

function fixture(name: string, body: string, { guarded = true, timeoutMs = 4000 } = {}): string {
  const src = `
let passed = 0, failed = 0;
const check = (l: string, ok: boolean) => { I.checked(l); ok ? passed++ : failed++; console.log(\`\${ok ? 'OK  ' : 'FAIL'} \${l}\`); };
const finish = () => { console.log(\`\\n\${passed} passed, \${failed} failed\`); process.exit(failed ? 1 : 0); };
${guarded ? `import { guardSuite } from '${GUARD}';\nconst I = guardSuite('ctl', ['C1', 'C2'], { timeoutMs: ${timeoutMs} });` : `const I = { ran(_: string) {}, checked(_: string) {}, complete(f: () => void) { f(); } };`}
async function main() {
  I.ran('C1'); check('C1 first', true);
${body}
  I.ran('C2'); if (!(globalThis as any).skipC2Checks) check('C2 second', true);
  I.complete(finish, (l: string) => check(l, false));
}
main().catch((e) => { console.error(e); process.exit(1); });
`;
  const file = path.join(dir, `${name}.ts`);
  fs.writeFileSync(file, src);
  return file;
}

function viaWrapper(file: string) {
  const r = spawnSync('bash', [WRAPPER, 'ctl', 'npx', 'ts-node', '--transpile-only', file], { cwd: ROOT, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const cases: Array<[string, string, string, { guarded?: boolean; timeoutMs?: number } | undefined, boolean, RegExp]> = [
  ['K0', 'clean suite (positive control)', '', undefined, true, /COMPLETE \(2\/2 cases\)/],
  ['K1', 'an assertion fails', "  check('C1 b', false);", undefined, false, /command exited 1/],
  ['K2', 'an awaited operation never resolves (event loop drains)', '  await new Promise<void>(() => undefined);', undefined, false, /never resolved/],
  ['K3', 'an awaited operation never resolves while a timer keeps the process alive', '  setInterval(() => undefined, 200);\n  await new Promise<void>(() => undefined);', { timeoutMs: 1500 }, false, /did not complete within 1500 ms/],
  ['K4', 'the suite exits 0 prematurely', '  process.exit(0);', undefined, false, /exited 0 before completion/],
  ['K5', 'a suite that bypasses the guard prints a clean summary and exits 0 early', "  console.log('\\n1 passed, 0 failed'); process.exit(0);", { guarded: false }, false, /completion sentinel missing/],
  ['K6', 'a declared case never runs', '  I.ran = ((orig) => (id: string) => (id === "C2" ? undefined : orig(id)))(I.ran);', undefined, false, /missing: C2/],
  ['K8', 'a declared case starts but runs no check', '  (globalThis as any).skipC2Checks = true;', undefined, false, /ran at least one check \(none: C2\)/],
  ['K7', 'an unhandled rejection occurs', "  void Promise.reject(new Error('stray'));\n  await new Promise((r) => setTimeout(r, 50));", undefined, false, /unhandled rejection/],
];

for (const [id, what, body, opts, shouldPass, evidence] of cases) {
  const r = viaWrapper(fixture(id, body, opts));
  const ok = shouldPass ? r.status === 0 && evidence.test(r.out) : r.status !== 0 && evidence.test(r.out);
  check(`${id} ${what}: the CI step ${shouldPass ? 'PASSES' : 'FAILS'}`, ok, `status=${r.status}\n${r.out.slice(-1500)}`);
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
