# R19 baseline for R20 (39273)

Runtime: R19 (`111cd4e`, PR head `9b8fc4c`). Production build, fresh database `aura_r20base`.

- `rel04R19RetiredEvidenceChromiumDb.log`: the committed R19 suite, 7/7 (the original G12 witness is closed).
- `review-39268-content-key.log`: the reviewer's unchanged browser probe. **earlier-entry FAIL** (a fresh-id duplicate); last-entry control OK.
- `review-39268-permutations.log`: the reviewer's unchanged permutation probe. Exit 1: one distinct intent is lost in all 8 orders.
- Stale-build run of `rel04R20EvidenceIdentityChromiumDb` on this R19 build. Its full log was overwritten; only the W result line was kept:
  `R20-w-reviewer-pair [{"tag":"w-reviewer-pair-0","sent":1,"rowsAfterMatching":2,...},{"tag":"w-reviewer-pair-1","sent":0,"rowsAfterMatching":1,...}]`. W FAILED in the forward order and passed in reverse.
