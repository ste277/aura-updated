/**
 * AURA-PALM-D6-I1 / SCAN-03 -- negative controls for the reading integration (SCAN-03: the V1R reading; the app-level
 * controls run against the V1R suites that replaced the E1 ones) and DR-1 (in-memory source mutation through
 * test/palm04I5R1ControlPreload.cjs, real suites in subprocesses). A control is DETECTED only if the suite exits
 * non-zero AND the named checks fail (a crash is not a detection). Guard-amendment negatives (B2b one-module rule, F7
 * topic block) run inside test/palmG5I1PrivacyGate.test.ts (B2c / F7-neg).
 *
 *   npx ts-node test/palmD6I1Controls.test.ts
 */
import * as path from 'path';
import { spawnSync } from 'child_process';

const ROOT = path.join(__dirname, '..');
let passed = 0;
const failures: string[] = [];
const check = (name: string, cond: boolean, detail?: unknown) => {
  if (cond) { passed++; console.log(`OK   ${name}`); } else { failures.push(name); console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 400)}`}`); }
};
const TS_NODE = path.join(ROOT, 'node_modules/ts-node/dist/bin.js');
const PRELOAD = path.join(__dirname, 'palm04I5R1ControlPreload.cjs');
function runSuite(control: string, suite: string, jsdom: boolean, nodeTest = false): { code: number | null; failed: string[] } {
  // nodeTest: a node:test file (the G6 prototype guard), run from its package directory
  const args = nodeTest ? ['-r', PRELOAD, '--test', '--test-reporter=tap', path.basename(suite)] : ['-r', PRELOAD, TS_NODE, ...(jsdom ? ['--project', 'tsconfig.jsdom-tests.json'] : []), suite];
  const cwd = nodeTest ? path.join(ROOT, path.dirname(path.dirname(suite))) : ROOT;
  // node --test runs each file in a child process, so the preload travels in NODE_OPTIONS for that mode
  const env = { ...process.env, PALM_I5_CONTROL: control, ...(nodeTest ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require=${PRELOAD}`.trim() } : {}) };
  const r = spawnSync(process.execPath, nodeTest ? args.map((a) => (a === path.basename(suite) ? path.join('test', a) : a)) : args, { cwd, encoding: 'utf8', env, timeout: 280000 });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  if (/target not found|unknown control/.test(out)) throw new Error(`control ${control} did not apply: ${out.slice(0, 300)}`);
  const failed = nodeTest
    ? out.split('\n').map((l) => /^\s*not ok \d+ - (.*)$/.exec(l)?.[1]).filter((x): x is string => !!x)
    : out.split('\n').filter((l) => l.startsWith('FAIL ')).map((l) => l.slice(5));
  return { code: r.status, failed };
}
const CASES: Array<{ control: string; suite: string; jsdom?: boolean; nodeTest?: boolean; expect: RegExp[]; why: string }> = [
  { control: 'd6-app-interpretation', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^V6\./], why: 'app-authored interpretation text added to a V1R reading item' },
  { control: 'd6-stale-reading', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^W1\./], why: 'the reading outlives a changed confirmation' },
  { control: 'd6-keep-input', suite: 'test/palmScan03Reading.test.ts', expect: [/^S1\./], why: 'the V1R input (with landmarks) kept after confirmation (source rule)' },
  { control: 'd6-keep-input', suite: 'test/palmScan03RetentionJsdom.test.ts', jsdom: true, expect: [/^N1\./, /^N2\./], why: 'the V1R input (with landmarks) kept after confirmation (mounted state)' },
  { control: 's03-research-default', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^P1\./], why: 'SCAN-03: research preview on by default (not an explicit option)' },
  { control: 's03-dev-gate-dropped', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^S1\./], why: 'SCAN-03: the app asks for research preview outside a development build' },
  { control: 's03-dev-gate-dropped', suite: 'test/palmScan03Reading.test.ts', expect: [/^S4\./], why: 'SCAN-03: the development-build condition dropped (source rule)' },
  { control: 's03-research-fallback', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^P1\./, /^P4\./], why: 'SCAN-03: publication falls back to research content' },
  { control: 's03-option-not-in-key', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^W1\./], why: 'SCAN-03: changing the research option does not withdraw the confirmation' },
  { control: 's03-blocked-ignored', suite: 'test/palmScan03ReadingJsdom.test.ts', jsdom: true, expect: [/^P3\./], why: 'SCAN-03: publication without approval not shown as "Content not yet approved"' },
  { control: 'd6-gate-bypass', suite: 'test/palmD6I1Reading.test.ts', expect: [/^A6\. gate closed \(production build\)/], why: 'the confirmed-scanner entry without its development gate' },
  { control: 'd6-synthetic-provenance', suite: 'test/palmD6I1Reading.test.ts', expect: [/^A1\./], why: 'a confirmed-scanner reading mislabelled as synthetic' },
  { control: 'd6r1-retain-landmarks', suite: 'test/palmScan03RetentionJsdom.test.ts', jsdom: true, expect: [/^M5\./], why: 'R1 F1: the tracing panel keeps the 21 landmarks after confirmation' },
  { control: 'd6r1-textual-only-scan', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^B2c\. negative: F2 bypass/], why: 'R1 F2: the B2b scan reverted to the textual pattern that missed side-effect imports' },
  { control: 'd6r2-no-decoded-strings', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^B2c\. negative: R2: the 50372 escaped-quote fixture/, /^B2c\. negative: R2: a \\u escape spelling/], why: 'R2 F2: decoded string-literal values no longer scanned (the 50372 bypass returns)' },
  { control: 'd6r3-consumer-skips-decoded', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^B2m\. matrix/], why: 'R3 F2: the authorized consumer bypasses decoded-string inspection (privacy gate)' },
  { control: 'r4-binding-ignores-role', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-I\. impersonation: W1: a fixed template literal/, /^R4-W\. 50376 witness W1 /], why: 'R4: the executable exception accepts a template holding the approved bytes (impersonation)' },
  { control: 'r4-split-occurrence', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-S\. split occurrence: W2/, /^R4-S\. split occurrence: the real assertion plus a second copy/], why: 'R4: the raw approved bytes no longer have to be at the bound node (split occurrence; SCAN-03: the W2 tree itself stays rejected by the V1R target as a second layer)' },
  { control: 'r4-nested-one-level', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-N\. nested decoding: a test module, depth 3/], why: 'R4: only one level of static literals is re-parsed (nested decoding)' },
  { control: 'r4-limits-fail-open', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-FC\. fail closed: static literal nesting deeper/, /^R4-FC\. fail closed: escape decoding/], why: 'R4: reaching the nesting or decode limit silently accepts (fail open)' },
  { control: 'r4-coverage-drops-target', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-COV-b\./, /^R4-COV-d\. reference matrix/], why: 'R4: a G6 target token is missing from the authoritative targets (coverage)' },
  { control: 'r4-coverage-drops-json', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R4-COV-c\./], why: 'R4: JSON files of the G6 / E1 G2 scopes are missing from the scanner universe (coverage)' },
  { control: 'r4-scanner-throws', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [], why: 'R4: a scanner failure (thrown error) exits the suite non-zero' },
  { control: 'r5-test-enum-shallow', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R5-COV\. independent enumeration/, /^R5-T\. the real test scope includes nested/], why: 'R5: the test scope is enumerated one level deep (nested consumers unseen)' },
  { control: 'r5-collector-shallow', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R5-T\. enumeration: the scope collector/, /^R5-COV\. independent enumeration/], why: 'R5: the scope collector stops recursing (every nested scope unseen)' },
  { control: 'r5-size-by-chars', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R5-B\. 2-byte UTF-8 \(é\) at limit \+ 1/, /^R5-B\. 4-byte UTF-8 .* at limit \+ 1/, /^R5-B\. on disk/], why: 'R5: the file-size limit counts JavaScript characters, not bytes' },
  { control: 'r6-dir-symlink-skipped', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R7-L\. symlink policy/, /^R7-COV\. independent link verification/], why: 'R6: a directory symlink in a protected scope is silently skipped (the 50385 directory-link consumer unseen)' },
  { control: 'r6-unresolvable-symlink-skipped', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R7-L\. symlink policy/, /^R7-COV\. independent link verification/], why: 'R6: a dangling or cyclic symlink is silently skipped' },
  { control: 'r6-json-lenient', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R6-J\. malformed JSON/, /^R6-J\. comments are rejected/], why: 'R6: the scanner accepts malformed JSON (the 50385 public-manifest case)' },
  { control: 'r7-file-link-exception', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R7-L\. symlink policy/, /^R7-L\. positive: ordinary files/, /^R5-T\. enumeration/], why: 'R7: the R6 regular-file link exception is restored (the 50387 file-link witness)' },
  { control: 'r8-preflight-skipped', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R8-P\. the preflight ran on the real repository root/], why: 'R8: the preflight does not run first on the real root (the 50389 root-traversal ordering)' },
  { control: 'r8-root-link-followed', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R8-P\. a symlinked protected root/], why: 'R8: a protected root is resolved with stat (followed) instead of lstat' },
  { control: 'r8-tracked-excluded-ignored', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R8-X\. a Git-indexed application file inside node_modules/], why: 'R8: tracked files inside excluded directories are ignored again (the 50389 bridge)' },
  { control: 'r8-index-unavailable-accepted', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R8-X\. an unavailable Git index fails closed/], why: 'R8: an unavailable Git index is accepted (fail open)' },
  { control: 'r8-cov-drops-tracked', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R8-COV\./], why: 'R8: the independent enumeration drops tracked entries in excluded directories' },
  { control: 'r9-index-existence-unchecked', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R9-M\. the physically missing index/, /^R9-M\. GIT_INDEX_FILE pointing to a missing file/], why: 'R9: a missing Git index is accepted because git ls-files exits 0 (the 50391 witness)' },
  { control: 'r9-tree-ignored', suite: 'test/palmG5I1PrivacyGate.test.ts', expect: [/^R9-T\./], why: 'R9: the pinned commit tree is ignored as a source of tracked paths' },
  { control: 'g6r3-no-decode', suite: 'packages/palm-reading-engine/prototype/test/isolation.test.mjs', nodeTest: true, expect: [/D6-I1-R3: bounded matrix/], why: 'R3 F2: the G6 guard matches raw text only' },
  { control: 'g6r3-consumer-exempt', suite: 'packages/palm-reading-engine/prototype/test/isolation.test.mjs', nodeTest: true, expect: [/D6-I1-R3: bounded matrix/, /one-line exception is exact/], why: 'R3 F2: the G6 guard exempts the authorized consumer as a whole file' },
  { control: 'dr1-timeout-removed', suite: 'test/palm04I5CameraAdapter.test.ts', expect: [/^K2\./], why: 'DR-1 start-up timer never armed' },
  { control: 'dr1-timeout-unguarded', suite: 'test/palm04I5CameraAdapter.test.ts', expect: [/^K5\./], why: 'a stale start-up timer may stop a newer session' },
];
for (const k of CASES) {
  const r = runSuite(k.control, k.suite, !!k.jsdom, !!k.nodeTest);
  const hit = k.expect.every((re) => r.failed.some((f) => re.test(f)));
  check(`${k.control} -> ${path.basename(k.suite)}: DETECTED (${k.why}; expected failing ${k.expect.map(String).join(', ')})`, r.code !== 0 && r.code !== null && hit,{ code: r.code, failed: r.failed.slice(0, 6) });
}
console.log(`\nPALM-D6-I1 controls: ${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
