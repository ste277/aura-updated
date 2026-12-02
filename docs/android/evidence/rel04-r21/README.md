# REL-04 R21 evidence (39277 → 39278)

- `baseline-r20-e823897/`: the unchanged 39274 probes on R20 (fresh database); see its README.
- `local-r21/`: R21 jsdom 25/25, R21 Chromium + PostgreSQL 6/6, R20 jsdom 27/27, R19 jsdom 17/17.
- `reviewer-probes-on-r21/`: the unchanged 39274 (deep-evidence, deep-permutations, discard), 39268 (content-key, permutations) and 39266 (retired, retry, postsubmit) probes on the R21 build. `review-39274-canonical.log` is a compile error by design: the probe calls the test seam expecting a string, and R21 returns an explicit outcome. Its checks are ported as R21 K.
- `local-{math-core-tests,rel04-chromium-multitab,rel04-next-app-rendering,db}-dde6e70a/`: CI-job sweeps on the clean tree `dde6e70a`, each with `manifest.json`. Fresh databases.
