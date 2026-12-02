# REL-04 R23 consolidated candidate evidence

- `local-{math-core-tests,rel04-chromium-multitab,rel04-next-app-rendering,db,migration}-a0353a8f/`: CI-job sweeps on the candidate's code tree (`a0353a8f`, clean; fresh UTF8 databases). Each has a `manifest.json`. All green.
- `superseded-acfaa1e3/`: the first sweep on `acfaa1e3`, kept as a record. It had `myGroupsMg2UiDb` 2f / 2g / 4c (expected: unattested rejections are UNCONFIRMED; fixed in `a0353a8f`), plus app-rendering steps 7–11 timing out mid-sweep (cause unverified; the direct rerun passed 7/7).
- The handover is `docs/android/AURA_ANDROID_REL_04_R23_CONSOLIDATED_VERIFICATION_HANDOVER.md`.
