# AURA-ANDROID-REL-04 R25 — Lifecycle and Reconciliation Correction: Focused Independent Verification Handover

**Responds to:**
- **39297:** the independent R24 verification at `e9d65bda`.
- **39298:** the approved 40717 lifecycle alignment.
- **39299:** the collection addendum from AUTH verification 40718.
- **40721:** AUTH verification 40720 of the shared 40719 change (coordinated with AUTH under 39299).
- **39301:** account-switch recovery verification of the dashboard dependency (§4a).

This handover covers only the **R25 delta**. The R23 and R24 handovers and evidence (`docs/android/evidence/rel04-r23/`, `rel04-r24/`) are preserved and not recreated.

No merge, Production deployment, Production migration or activation is authorized. Auto-merge and Auto-fix are off. The combined AUTH + Android isolation gate and 39243 remain open.

## 1. Revisions

Every revision below fast-forwards from the reviewed R24 head `e9d65bda`.

| Commit | Change |
|---|---|
| `ea82921a` | One operation lifecycle (`lib/operationScope.ts`) for all eight Groups and Moments write paths. |
| `2fabd1dc` | `rel04R25Lifecycle` test with negative controls on `e9d65bda`; wired into CI. |
| `0e5a1f22` | Adopt AUTH's NFC contract (`3edf90a4`, blob `646bedbe`). |
| `84a8b17c` | MG-3 source pin 6c follows the operation scope (same invariant). |
| `34733db3` | 40717 refresh-after-write rule (39298; same rule as AUTH #407 `39f74afb`). |
| `601f55a8`, `8cee2d58` | Collection loads without cascade (39299 / 40718 F1); the stale mark stays bound to its session. |
| `2c67dafe` | PeopleView loads apply only while they are the latest; a StrictMode mount abandons in-flight loads. |
| `7b8dd260` | Adopt AUTH's corrected contract (`e63d23a5`, blob `576888b0`; 40718 F2). |
| `a9b26499` | Per-list load state: a never-loaded list loads on its first visit (40721). |
| `fed580ab` | PeopleView ordinary reads bound to their session (39301); `rel04R25AccountSwitchDashboard` wired into CI. **Final code head.** |

**Runtime delta from `e9d65bda`:**
- `components/MyGroups.tsx`, `components/MyMoments.tsx`, `components/PeopleView.tsx`;
- the new `lib/operationScope.ts`;
- `lib/writeOutcomeContract.ts`, AUTH's module, byte-identical.

There are no changes to:
- the six `/api/groups*` and `/api/moments*` routes;
- AUTH's transaction helpers;
- `accountBoundFetch.ts` (identical to `e9d65bda`);
- Plan writes, server code or the schema.

## 2. Lifecycle mechanism (39297)

**The operation scope.** An `OperationScope` is captured when a write starts, before any await. It is **live** only while all of these hold:
- its account binding is current (same account and session epoch, no auth transition);
- PeopleView is mounted;
- the user has not navigated since. This is mode identity: the write's own navigation moves the scope with it, but a user's navigation does not;
- the originating form or detail is mounted.

**What it controls.** Both write funnels, all reconciliation reads, callbacks, state updates and navigation consult this scope. A scope that is no longer live suppresses all of them.

**What it does not do.** Ending a scope never cancels or reverses a dispatched write. Only an account change aborts the request, through the binding's own lease. L1 shows each write still completing at the server.

**StrictMode.**
- Liveness is set in the effect body, so a replayed view is live and loads normally.
- Detail views never consume their origin scope on effect replay.
- A stale origin reads nothing. It never falls back to the current account.

**Collection reconciliation (unconfirmed delete).**
- The loads never reject.
- A failed, malformed, non-NFC or unreachable refresh shows the separate couldn't-refresh warning while the view is live.
- The UNCONFIRMED message, the detail and the picker state are kept.
- Nothing is retried.

## 3. Refresh after a confirmed write (39298 / 40717; same rule as AUTH #407 `39f74afb`)

A confirmed write reports its affected list (`scope.persisted`) while its account and session are valid, even after its view is gone. PeopleView then:
- **refreshes immediately** only while it is mounted and that list is the active view (mode LIST, its tab shown). The refresh is read-only and bound to the originating session;
- otherwise **marks the list stale**, and loads it once when the user returns to it;
- **does nothing** when it is unmounted.

The stale mark keeps the originating binding. The load on return is bound to that session and dropped once the session has ended. This keeps R24 F1 closed; AUTH confirmed it is equivalent to #407.

The refresh never navigates, reopens an editor or changes the tab, and never retries a write. Unconfirmed writes keep the agreed reconciliation (§2).

## 4. Collection addendum (39299 / 40718)

**F1, no cascade.**
- `loadGroups` loads only `/api/groups`, and `loadMoments` loads only `/api/moments`.
- The initial load reads Moments explicitly, and only while My Groups is effective.
- No Group write marks Moments stale, and no Moments write marks Groups stale. AUTH checked `listPlannedMoments`: the Moments list data is snapshot-based.

**F2, preview count.** This is AUTH's validator, adopted byte-identical as blob `576888b0`:
- `participantCount` is an integer ≥ 0;
- exactly `min(3, participantCount)` name previews are required.

**Found while replaying the 40718 probes.** The base L6/L7 cases showed the StrictMode initial load cascading twice and an abandoned answer being applied last. Fixed as on #407 (`3edf90a4`): a load applies only while it is the latest of its kind, and the mount cleanup abandons in-flight loads.

**40721, per-list load state** (verification 40720; same rule as AUTH #407).

*Defect, introduced by the F1 change above.* After an initial Groups failure and a successful Groups retry, Moments was never loaded. Its tab stayed on "Loading…" and no request was sent. The 40720 probe reproduced this on Android `7b8dd260` (`probes-40720/on-7b8dd260.log`).

*Fix.* GROUPS and MOMENTS each keep a load state: `unloaded`, `loading`, `loaded` or `failed` (an empty list counts as `loaded`).
- Only the latest load of a kind sets the state.
- An abandoned or suppressed load restores the previous state, so nothing shows "Loading…" without a live request.

When a list becomes active:

| List state | What happens |
|---|---|
| `loading` | Nothing. |
| stale | One load, bound to the write's session. |
| `unloaded` | Its first load. |
| `failed` | The error and Try again stay. |
| `loaded` | Nothing. |

The initial path loads Moments only after Groups has loaded, and only while Moments is still `unloaded`.

**Shared contract.**
- `apps/web/lib/writeOutcomeContract.ts` = AUTH #407 `e63d23a5`, blob `576888b0`.
- It imports only `PEOPLE_GROUP_KINDS` (`peopleGroupRequest.ts`, blob `478aefb5`).
- Both blobs are pinned in `rel04WriteOutcomes`, which also has a negative control on `646bedbe`.

## 4a. Account-switch recovery on the real dashboard (39301)

### The verified dependency

PeopleView is reconstructed on every account transition:
- **One mount path.** `<PeopleView>` appears only in `DashboardPageInner` (`apps/web/app/page.tsx`).
- **Epoch key.** `DashboardPage` renders `<DashboardPageInner key={epoch} />` from `getAccountEpoch()`.
- **The epoch advances on every account change** (`bumpEpoch`): invalidation, cross-tab announce and transition end, the end of a transition (switch, sign-out, unknown, and same-account re-login, which ends in a new session), and the verified session changing between known values.
- **The one exception** is the first verification of an UNKNOWN account. No view held another account at that point.
- **Auth transitions in progress** (this tab or a foreign marker) leave the view mounted until they end. During that time the global wrapper refuses its reads (`AccountUnavailableError('transition')`), and nothing is sent across.

These source facts are pinned by S1–S3 in `test/rel04R25AccountSwitchDashboard.test.ts`.

### The probe

The test mounts the REAL `app/page.tsx` at `?tab=people` over `rel04AccountIsolationHarness`:
- the real middleware and session route;
- cookies from `lib/auth`;
- a per-request record of the session cookie sent and the expected account;
- per-session People, Groups and Moments routes, each name tagged with the serving session token.

| Case | What it does |
|---|---|
| D1 / D2 | Initial GET held (the server answered for A), then a switch to B / a same-account re-login, then release. |
| D3 / D4 | Initial Groups failure, then a held Try again, then the switch / re-login. |
| D5 | The switch happens inside the global wrapper's dispatch of the recovery GET (at its Web Locks query). |
| D6 | Rapid A → B → A. |
| D7 | D1 and D4 under StrictMode. |

Every case checks:
- nothing of the earlier session on screen: data, loading state, error, navigation;
- every request sent under its own expected account;
- the new view loads each path once (StrictMode: the abandoned replayed `/api/people`).

### Found and corrected (smallest change, existing mechanism)

**D5 on `a9b26499`.** A recovery GET started under A was waiting inside the global wrapper (`ensureVerifiedAccount`) when the account changed. It was then **sent under B's session**: an extra `/api/groups` under B. Its answer reached only the unmounted view.

**Correction.** `readFor` binds an ORDINARY read to the session current when it starts (`boundFetch` through an `OperationScope`):
- before this view's first verification, it binds to the account first verified in the same epoch, and is dropped if the epoch moved;
- with no verifiable account, the read is sent exactly as before through the global wrapper, which refuses it.

The bare-PeopleView test harnesses (My People jsdom and DB suites) are therefore unchanged.

### Results

| Code | Result | Log |
|---|---|---|
| `fed580ab` | 11/11 | `probes-39301/rel04R25AccountSwitchDashboard.on-fed580ab.log` |
| PeopleView at `a9b26499` | Only D5 fails | `probes-39301/rel04R25AccountSwitchDashboard.on-a9b26499-PeopleView.log` |

Also passing on `fed580ab`:
- `rel04HomeFindTransitionJsdom` 15/15;
- the nine DB suites that mount PeopleView (`myGroupsMg2UiDb`, `myMomentsUiDb`, `myPeopleMp2Db`, `myPeopleMp3Db`, `myPeopleMp4UiDb`, `myPeopleR2Db`, `myPeopleR3Db`, `myPeopleR4Db`, `peopleViewLegacyEditorDb`);
- the PeopleView jsdom suites.

## 5. Verification

### 5.1 `test/rel04R25Lifecycle.test.ts`: 41/41

The test runs on jsdom, with the real PeopleView, Groups and Moments components and the production global wrapper. It checks every case on the current code and on vendored `e9d65bda` code (`test/fixtures/rel04-e9d65bda/` with its contract `b1d4a45e`, both checked against git).

| Case | Covers | Mirrors AUTH |
|---|---|---|
| L1 | Held write + PeopleView unmount, all 8 paths: no request of any kind; the write is neither aborted nor reversed. | L10 |
| L2 | Back during a write, all 8 paths: nothing reopens or navigates, no late message. When Back lands on the affected list, one bound refresh; after an edit form (lands on the detail), no read. | L1, L2, L5 |
| L3 | StrictMode detail: loads in PeopleView, after a save, directly, and after unmount/remount. Stale origin (switch to B; same-account re-login): zero reads. | — |
| L4 | Unconfirmed delete with a 500 / malformed / non-NFC / unreachable collection: warning and UNCONFIRMED shown, detail kept, one write, no unhandled rejection. Confirmed change: no collection read on the detail, one load on return. | — |
| L5 | NFC: a non-NFC answer is UNCONFIRMED on all six record-returning paths. | — |
| L6 | Back, then the other tab. | L3, L4 |
| L7 | Another screen opened. | L11 |
| L8 | No cascade. | — |
| L9 | StrictMode initial load. | L6, L7 |
| L10 | Per-list load state (40721): Groups recovery and the first Moments visit; repeated failures; a Moments failure, then Try again; tab switches while a load is pending; empty lists; StrictMode; unmount and account switch during recovery. | 40721 scenarios |

**L10 account switch.** This case mounts PeopleView keyed on the account epoch, as the dashboard does (`apps/web/app/page.tsx` `DashboardPage`). A's Groups retry, answering after the switch to B, is never applied, and the remounted view shows only B.
- A bare PeopleView without that key *would* apply it, because ordinary reads (no originating write) use the global wrapper, unchanged since R24.
- That is not a production path on Android: the epoch remount is the protection there.

**Baseline.** `baseline-e9d65bda/rel04R25Lifecycle.on-e9d65bda-code.log` is the final suite run with the current code equal to `e9d65bda`:
- all 10 "reproduces" checks pass;
- every "closed" check fails;
- the invariant checks hold there too.
- Most L10 checks also hold on `e9d65bda`. The 40720 defect arrived with the 39299 change, so L10 is a regression guard; its reproduction is the 40720 probe log on `7b8dd260`.

### 5.2 Independent probes (replayed on the final code head)

| Probe | `e9d65bda` | R25 |
|---|---|---|
| 39296 `independent-r24-lifecycle` | 16 FAIL | **0 FAIL** |
| 39296 `independent-r24-normalization` | 9 FAIL | **0 FAIL** |
| 40718 `review-active-destination-only` (cascade) | — | **91/91** |
| 40718 `review-collection-count` (preview count) | — | **92/92** |
| 40720 `review-retry-moments-bootstrap` | `7b8dd260`: 2 FAIL | **123/123** |
| 39301 `rel04R25AccountSwitchDashboard` (real dashboard) | `a9b26499` PeopleView: D5 FAIL | **11/11** |

The 40718 and 40720 probes were written for #407's session harness. A mechanical harness-only adapter swaps in Android's account session and production wrapper; every scenario and assertion is byte-identical. The adapter, its diffs, the reviewer originals (sha256-verified) and the logs are in `probes-40718/` and `probes-40720/`. AUTH reports the same 40718 counts on `e63d23a5`.

### 5.3 Regression suites

| Suite | Result |
|---|---|
| `rel04R24Reconciliation` | 19/19 |
| `rel04WriteOutcomes` | 31/31 |
| `rel04MyGroupsBinding` | 12/12 |
| `rel04BoundWritesJsdom` | 22/22 |
| `rel04R3BoundaryJsdom` | 29/29 |
| `rel04AccountIsolation` | 50/50 |
| `myGroupsMg2Ui` | pass |
| `myMomentsRules` | pass |

The accepted F3, picker, account-switch and same-account re-login behaviour is unchanged.

**Assertions that changed:** source pins `myGroupsMg2Ui` 6a/6c, `myMomentsRules` 6c, `rel04MyGroupsBinding` and `rel04WriteOutcomes`. They now follow the scope form; the invariants are the same. `rel04WriteOutcomes` also checks that a confirmed PUT or DELETE no longer calls `onChanged`, because 40717 routes it through the host.

## 6. Results

### 6.1 Local sweeps

Fresh UTF8 PostgreSQL 16 databases, with `prisma migrate deploy` applied and `migrate status` reporting up to date; Node v26.5.0.

All sweeps ran on code head `fed580ab`, with the code tree clean and no edits during the runs.

| Job sweep | Result |
|---|---|
| math-core | **294/294** |
| REL-04 Chromium multi-tab | 1/1 |
| REL-04 Next.js app rendering | **12/12** |
| Day Constructor acceptance DB | **96/96** |
| Database migration validation | **12/12** (run 2) |

**Migration validation, run 1: 9/12.** Three MCP I2b OAuth DB tests (S2, S10, S11) stalled on the local PostgreSQL, for example "timeout exceeded when trying to connect" and a 959 s request. R25 does not touch that code. The rerun on the same head and a fresh database passed 12/12 with normal timings. Both runs are kept; see `local-migration-fed580ab/NOTE.md`.

**Superseded runs (kept unchanged):**
- `superseded-0e5a1f22/` is **INVALID**. The migration chain was not applied (operator error; see its `NOTE.md`).
- `superseded-84a8b17c/` is a valid run, superseded by 39298. Its DB sweep was stopped deliberately.
- `superseded-7b8dd260/` is a valid run (math-core 293/293, multi-tab 1/1), superseded by 40721. Its rendering sweep was stopped deliberately.
- `superseded-a9b26499/` contains complete runs (math-core 293/293, multi-tab 1/1, rendering 12/12), superseded by 39301. Its DB sweep overlapped a code edit (operator error) and was stopped; it is not evidence. See its `NOTE.md`.

### 6.2 Hosted CI

**PR #392** was fast-forwarded from `e9d65bda`, with no force, to **`2134adac`**: code head `fed580ab` plus the docs commit with this handover's first version. This section is added by a later docs-only commit; that commit's own run is reported in the PR description.

**Run 46684227572**, attempt 1: **SUCCESS**.
- All 9 jobs pass, with no reruns. All PR checks pass, including Vercel and Preview Comments, and so do the required status checks.
- Every job checked out integration merge **`6be09a1f`**, which is main **`38d1a377`** + **`2134adac`**. The merge tree `67a34ebc` equals the head tree.
- **Shared contract:** blob **`576888b0`** in the merge, the PR head, the code head and AUTH's accepted baseline (`35c406f9`, closed under 40723), importing `peopleGroupRequest.ts` `478aefb5`.

| Suite | Result |
|---|---|
| `rel04R25Lifecycle` | 37 (+4 provenance checks skipped in the shallow clone) |
| `rel04R25AccountSwitchDashboard` | **11/11** |
| `rel04R24Reconciliation` | 15 (+4 skipped) |
| `rel04WriteOutcomes` | 25 (+6 skipped) |
| `rel04BoundWritesJsdom` | 22 |
| `rel04HomeFindTransitionJsdom` | 15 |
| `rel04MyGroupsBindingChromiumDb` | 8/8 |
| cross-account | 11/11 |
| Chromium multi-tab | 30/30 |
| MG-02 / MG-03 UI DB | pass |

**Evidence**
- `docs/android/evidence/rel04-r25/hosted-ci-46684227572/`: manifest, run metadata, and the checksums of the off-repo archive.
- The raw job logs are off-repo in `~/Desktop/Claude/AuraEvidence/REL-04-R25-CI-46684227572/`.

## 7. Independent verification scope

Focus on the R25 delta (§2–§4a). Reviewers can replay:
- `rel04R25Lifecycle`, with its `e9d65bda` negative controls and baseline;
- `rel04R25AccountSwitchDashboard` (39301), with its negative control: PeopleView at `a9b26499` fails D5 only;
- the 39296, 40718 and 40720 reviewer probes. The adapter is in `probes-40718/adapt.py`.

**Mandatory gates still open** (not part of this verification):
- combined AUTH + Android integration;
- account isolation;
- browser verification;
- 39243.

No merge, deployment, Production migration or activation is authorized.
