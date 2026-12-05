# REL-04 R25 focused delta evidence

**Baseline**
- `baseline-e9d65bda/`:
  - the 39296 reviewer probes (R24 lifecycle and normalization) on `e9d65bda`: 16 and 9 FAIL;
  - the final `rel04R25Lifecycle` with the current code equal to `e9d65bda`.

**Probe replays**
- `probes-fed580ab/`: the 39296 reviewer probes on the final code head (0 FAIL), with the sha256 of each probe source.
- `probes-39301/`: the real-dashboard account-switch test (`rel04R25AccountSwitchDashboard`):
  - on the final code head;
  - with PeopleView at `a9b26499` (negative control: D5 fails).
- `probes-40718/`: AUTH verification 40718 probes.
  - Reviewer originals (sha256-verified) and their logs on #407 `39f74afb`.
  - The harness-only adapter (`adapt.py`), its diffs, the adapted sources, and the Android logs.
- `probes-40720/`: AUTH verification 40720 probe (same adapter).
  - Reproduction on `7b8dd260` (2 FAIL).
  - Final code head (123/123).

**Local sweeps**
- `local-*-fed580ab/`: job sweeps on the final code head. Fresh UTF8 databases, `prisma migrate deploy` applied.
- Migration validation has two runs:
  - `local-migration-fed580ab/`: run 1, an environmental stall (see its `NOTE.md`);
  - `local-migration-fed580ab-run2/`: run 2, 12/12.

**Superseded runs** (kept unchanged; each has a `NOTE.md`)
- `superseded-0e5a1f22/`: INVALID runs (migration chain not applied), plus the intermediate probe replay.
- `superseded-84a8b17c/`: valid runs, superseded by 39298.
- `superseded-7b8dd260/`: valid runs, superseded by 40721.
- `superseded-a9b26499/`: superseded by 39301. The DB run is not evidence (it overlapped a code edit).

The R23 and R24 packages (`../rel04-r23/`, `../rel04-r24/`) are unchanged. The handover is `docs/android/AURA_ANDROID_REL_04_R25_FOCUSED_VERIFICATION_HANDOVER.md`.
