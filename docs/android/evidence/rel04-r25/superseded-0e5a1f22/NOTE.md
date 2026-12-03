# Superseded and INVALID: sweeps on 0e5a1f22

These runs are kept as they were produced, but they are not valid evidence.

**Cause: missing migration setup (operator error).** `test/evidence-tools/runSweep.mjs` runs only a job's `npx ts-node` steps. It skips each job's setup step, "Apply the complete migration chain to a fresh database" (`npx prisma migrate deploy`). The databases were created empty, and the migration chain was not applied by hand before the sweeps.

As a result, every database-backed test failed on missing relations (`parserOpenTable`). That covers:
- the Day Constructor acceptance DB sweep;
- the migration-validation sweep;
- the Next.js app-rendering sweep.

The one non-database failure here, `myMomentsRules` 6c, was a real source-pin mismatch: it expected the pre-R25 `boundFetch(binding` form. It was fixed in 84a8b17c.

**Remedy.** Every later sweep runs on fresh UTF8 databases with `prisma migrate deploy` applied, and `prisma migrate status` reports "Database schema is up to date!". See `superseded-84a8b17c/` and the final `local-*` sweeps.
