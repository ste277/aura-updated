# REL-04 R24 focused delta evidence

- `baseline-f5a6e211/`: `rel04R24Reconciliation` run before any correction, with the current code equal to `f5a6e211`. Every finding reproduces, and every "closed" check fails.
- `local-math-core-tests-1624c96e/`, `local-rel04-chromium-multitab-1624c96e/`: job sweeps on the final code tree.
- `local-rel04-next-app-rendering-4cc0bac3/`, `local-db-4cc0bac3/`, `local-migration-4cc0bac3/`: job sweeps on `4cc0bac3`. Its runtime is identical to `1624c96e`, which changes tests only.
- `superseded-4cc0bac3/`: the first math-core and multi-tab sweeps. They failed `rel04BoundWritesJsdom` P5 / P10 (old invalidation assertion) and `rel04Chromium` (bundle lacked the shared contract); both are fixed in `1624c96e`.

The R23 package (`../rel04-r23/`) is unchanged. The handover is `docs/android/AURA_ANDROID_REL_04_R24_FOCUSED_VERIFICATION_HANDOVER.md`.
