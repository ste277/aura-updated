# REL-04 R19 evidence (39267 → 39268)

- `baseline-r18-01ac601/` — the reviewer's 39266 probes (retired, terminal), unmodified, on the unchanged R18 build: G12 (matching entry first) and G13 (receipt / refusal / discard beside a retired copy) reproduce; the last-entry control passes.
- `reviewer-probes-on-r19/` — retired, terminal, retry and postsubmit probes on the R19 build (`111cd4e`): all pass.
- `local-r19/` — R19 jsdom (17/17), R19 Chromium + PostgreSQL (7/7), R18 (7/7), R17 (11/11), R16 (15/15), R15 (15/15) browser suites on the R19 build.
- `local-math-core-111cd4e/` (278/278), `local-chromium-111cd4e/` (30/30), `local-db-111cd4e/` (89/91; the two failures are the CI-DEBT-13 IST-Sunday precondition).

- `cross-account-111cd4e/` — R19 cross-account replay test (AUTH #407 coordination), 11/11 locally on the R19 runtime.
- `integration-3a5a571/` — local DB job on merge 6e23d2f: fresh database 91/91; reused database 88/91 (kept).
