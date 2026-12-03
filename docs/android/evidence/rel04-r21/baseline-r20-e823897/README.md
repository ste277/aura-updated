# R20 baseline for R21 (39277)

Runtime: R20 (head `e823897`, runtime `0f3b12d3`). Production build, fresh database `aura_r21base`. These are the unchanged 39274 probes.

- `review-39274-canonical.log`: two distinct 16,000-level entries both canonicalize to `raw:[object Object]` (exit 1).
- `review-39274-deep-permutations.log`: one item in every order; a matching Save sent in some orders (exit 1).
- `review-39274-deep-evidence.log`: production Chromium. **earlier-entry FAIL** (fresh-id duplicate); last-entry control OK.
- `review-39274-discard.log`: damaged-second and damaged-first assert an exact payload (exit 1).
