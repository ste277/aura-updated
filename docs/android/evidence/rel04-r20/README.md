# REL-04 R20 evidence (39273 → 39274)

- `baseline-r19-9b8fc4c/`: the 39268 witnesses on unchanged R19 (fresh database); see its README.
- `local-r20/`: R20 jsdom 27/27, R20 Chromium + PostgreSQL 7/7, R19 jsdom 17/17, the 39268 permutation probe on R20 (exit 0).
- `reviewer-probes-on-r20/`: the unchanged 39266 (retired, terminal, retry, postsubmit) and 39268 content-key probes on the R20 build.
- `local-math-core-tests-a928de1d/`, `local-rel04-chromium-multitab-a928de1d/`, `local-rel04-next-app-rendering-a928de1d/`, `local-db-a928de1d/`: CI-job sweeps on a clean tree, each with `manifest.json` (head, tree-clean flag, commands, exit codes). Fresh databases.
- Off-repo: the R16 `e94a863` sweep logs removed from the branch, at `~/Desktop/Claude/AuraEvidence/REL-04-R16-local-e94a863/` (360 files + SHA256SUMS).
