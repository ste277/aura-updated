/**
 * AURA 39314-R1 (M-39314-1) -- execution integrity for a check()/finish() suite.
 *
 * A suite that awaits something that never resolves lets Node's event loop drain, and Node then exits 0 without ever
 * reaching finish(): the CI step passed although cases failed and later cases never ran. This guard makes such a run
 * FAIL (exit 1) when:
 *   - any expected case did not run (each case is declared up front and marked with `ran(id)`), or ran no check
 *     (each check is attributed with `checked(label)` to the case named by the label's first word);
 *   - the event loop drains before `complete()` (an unresolved wait) -- `beforeExit`;
 *   - the suite has not completed within a bounded time (a wait kept alive by other timers) -- watchdog;
 *   - an unexpected exception or unhandled rejection occurs;
 *   - the process exits with code 0 by any other route before `complete()`.
 * `complete()` prints the sentinel `SUITE-COMPLETE <name> cases=<n>/<n>` ONLY when every declared case ran; the CI
 * wrapper (test/runCompleteSuite.sh) independently requires that sentinel and a "N passed, 0 failed" summary,
 * so a premature exit 0 fails the step even if it bypasses this guard.
 */
export interface SuiteIntegrity {
  /** Marks a declared case as executed (call when the case starts). */
  ran(id: string): void;
  /** Attributes a check to the case named by the first word of its label. */
  checked(label: string): void;
  /** Verifies every declared case ran; prints the sentinel; then hands over to the suite's own finish(). */
  complete(finish: () => void, fail: (label: string) => void): void;
}

export function guardSuite(name: string, cases: readonly string[], { timeoutMs = 180_000 } = {}): SuiteIntegrity {
  const expected = new Set(cases);
  const executed = new Set<string>();
  const checkedCases = new Set<string>();
  let current = '(none)';
  let completed = false;
  const abort = (why: string) => {
    if (completed) return;
    completed = true;
    console.log(`FAIL integrity: ${name} ${why} (last case started: ${current}; ran ${executed.size}/${expected.size})`);
    process.exit(1);
  };
  const watchdog = setTimeout(() => abort(`did not complete within ${timeoutMs} ms`), timeoutMs);
  watchdog.unref();
  process.on('beforeExit', () => abort('ended before completion: an awaited operation never resolved'));
  process.on('unhandledRejection', (e) => abort(`unhandled rejection: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
  process.on('uncaughtException', (e) => abort(`uncaught exception: ${e instanceof Error ? e.stack ?? e.message : String(e)}`));
  process.on('exit', (code) => {
    if (!completed && code === 0) {
      console.log(`FAIL integrity: ${name} exited 0 before completion (last case started: ${current})`);
      process.exitCode = 1;
    }
  });
  return {
    ran(id) {
      if (!expected.has(id)) abort(`ran an undeclared case ${id}`);
      executed.add(id);
      current = id;
    },
    checked(label) {
      checkedCases.add(label.split(/\s+/, 1)[0]);
    },
    complete(finish, fail) {
      const missing = cases.filter((c) => !executed.has(c));
      const unchecked = cases.filter((c) => executed.has(c) && !checkedCases.has(c));
      if (missing.length) fail(`integrity: every declared case ran (missing: ${missing.join(', ')})`);
      else if (unchecked.length) fail(`integrity: every declared case ran at least one check (none: ${unchecked.join(', ')})`);
      else console.log(`SUITE-COMPLETE ${name} cases=${executed.size}/${expected.size}`);
      completed = true;
      clearTimeout(watchdog);
      finish();
    },
  };
}
