# REL-04 R26 focused delta evidence

**39303 probes**
- `probes-39303/reviewer-originals/`: the five 39303 reviewer probes, unchanged. They are also run from `test/independent-r25-*.ts`, which is not committed.
- `probes-39303/*.on-98e2d459.log`: the same probes with the R26 runtime files swapped back to R25 `98e2d459` (negative control).

**Final code head**
- `probes-aa4bc4da/`, every log on `aa4bc4da`:
  - the 39303 probes;
  - `rel04R26DispatchGuard` and `rel04R25Lifecycle`;
  - the regression suites;
  - the 39296, 40718 and 40720 probes.
- `probes-aa4bc4da/probe-sources.sha256` holds the sha256 of each probe source.

**Local sweeps**
- `local-*-aa4bc4da/`: job sweeps on code head `aa4bc4da`, on fresh migrated databases.
- `merged-ef28c378/`: the R26 suites, the 39303 probes and NUM-03's tests on the merge with main `6d9a8e27`.

The R23–R25 packages are unchanged. The handover is `docs/android/AURA_ANDROID_REL_04_R26_FOCUSED_VERIFICATION_HANDOVER.md`.
