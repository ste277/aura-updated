# REL-04 R22 evidence (39282 → 39283)

- `baseline-r21-1162622/`: the unchanged 39278 probes on R21; see its README.
- `local-r22/`: R22 jsdom 22/22; R21/R20/R19/R18/R10/R5 jsdom regressions; the 39278 limits and contradictory-discard probes on R22 (both exit 0).
- `integration-3b6c5ecb/`: My Groups write binding (jsdom 6/6, production Chromium 6/6) and the adapted #415 tests (`myGroupsMg2Ui`, `myGroupsMg2UiDb`).
- `local-*-be9252cb/`: job sweeps on R22 + main `300acadd`.
- `local-*-e4d84115/`: job sweeps on the integrated head (R22 + `300acadd` + `3b6c5ecb` + MG-2 binding). Fresh UTF8 databases; each has a `manifest.json`.
