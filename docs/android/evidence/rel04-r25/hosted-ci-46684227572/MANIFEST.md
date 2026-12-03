# REL-04 R25 hosted CI: run 46684227572, attempt 1

**Run**
- PR #392, branch `aura-android-rel04-app-readiness`.
- PR head `2134adac8757d28428e7226af47ad68b94f72192`; code head `fed580ab`.
- Integration tested: merge `6be09a1f13722d75c04645771fdb8d856778db14` = main `38d1a377fdd86819565ca27bf0e41b64e5ed95d1` + `2134adac`.
- Every job's checkout logs "HEAD is now at 6be09a1 Merge 2134adac… into 38d1a377…".
- Merge tree `67a34ebc` equals the head tree.

**Conclusion:** SUCCESS. All 9 jobs pass on attempt 1, with no reruns. All PR checks pass, including Vercel and Preview Comments.

**Shared contract**
- `apps/web/lib/writeOutcomeContract.ts` = blob `576888b0` in the merge, the head, the code head, AUTH's accepted baseline `35c406f9` and AUTH `e63d23a5`.
- `peopleGroupRequest.ts` = blob `478aefb5`.

**R25 results from the logs**

| Suite | Result |
|---|---|
| `rel04R25Lifecycle` | 37 passed (+4 provenance checks skipped in the shallow clone) |
| `rel04R25AccountSwitchDashboard` | 11/11 |
| `rel04R24Reconciliation` | 15 (+4 skipped) |
| `rel04WriteOutcomes` | 25 (+6 skipped) |
| `rel04BoundWritesJsdom` | 22 |
| `rel04HomeFindTransitionJsdom` | 15 |
| `rel04MyGroupsBindingChromiumDb` | 8/8 |
| cross-account | 11/11 |
| Chromium multi-tab | 30/30 |
| `myGroupsMg2UiDb` | pass |
| MG-03 Moments rules, DB and UI DB | pass |

`jobs/<id>.log` holds the raw job logs, and `run.json` the run metadata.
