# REL-04 R26 focused delta evidence

**39303 probes**
- `probes-39303/reviewer-originals/`: the five 39303 reviewer probes, unchanged. They are also run from `test/independent-r25-*.ts`, which is not committed.
- `probes-39303/*.on-98e2d459.log`: the same probes with the R26 runtime files swapped back to R25 `98e2d459` (negative control).

**Final code head `9323062d`**
- `probes-9323062d/`, every log on `9323062d`:
  - the 39303 probes;
  - `rel04R26DispatchGuard` and `rel04R25Lifecycle` (47/47, with L12);
  - the regression suites;
  - the 39296, 40718 and 40720 probes.
- `probes-9323062d/probe-sources.sha256` holds the sha256 of each probe source.
- `probes-39303/rel04R25Lifecycle.L12.on-aa4bc4da-PeopleView.log`: L12 negative control.

**Local sweeps**
- `local-*-9323062d/`: job sweeps on `9323062d`, on fresh migrated databases.

**Superseded**
- `superseded-aa4bc4da/`: the earlier `aa4bc4da` probes and sweeps, and the `merged-ef28c378/` checks.

The R23–R25 packages are unchanged. The handover is `docs/android/AURA_ANDROID_REL_04_R26_FOCUSED_VERIFICATION_HANDOVER.md`.
