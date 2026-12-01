# AURA-ANDROID-REL-04 R26 — Transport Dispatch and Collection-State Correction: Focused Independent Verification Handover

**Responds to:** 39304, which accepted the 39303 FAIL of the R25 independent verification at `98e2d459`.

This handover covers only the **R26 delta**:
- The R15–R25 dispositions carry forward where they are unaffected.
- The R23–R25 handovers and evidence are preserved, not recreated.
- The 39303 reproduction bundle is the primary regression scope.

No merge, deployment, Production migration or activation is authorized. Auto-merge and Auto-fix are off. These gates remain open:
- combined AUTH + Android integration;
- combined isolation;
- browser verification;
- 39243.

## 1. Revisions

Every revision below fast-forwards from `98e2d459`.

| Commit | Change |
|---|---|
| `5eeccdcd` | F1, F2 and F3 corrections (runtime). |
| `aa4bc4da` | Tests: `rel04R26DispatchGuard` (in CI); `rel04R25Lifecycle` L9 updated, L11 added. |
| `ef28c378` | Merge main `6d9a8e27` (AURA-NUM-03-I1 #423). Clean; it adds only the gated numerology profile (`NumerologyView`, `ExploreView`, `packages/numerology`, its tests and `ci.yml` steps). No R26 file changes. |
| `c0900ede` | This handover and the first evidence package. Hosted CI 46713511998: 9/9, attempt 1 (superseded). |
| `34524c76` | Shared dispatch rule with AUTH (40725): a post-write refresh or an activation load is sent only while its list is active (§2.1). `PeopleView.tsx` and `rel04R25Lifecycle` L12. |
| `9323062d` | Merge main `ade5bece` (AURA-NUM-05-I1 #424). Clean; numerology only (`packages/numerology`, its test, `ci.yml` step). No R26 file changes. **Final code head.** |

**Runtime delta from `98e2d459`:**
- `lib/accountBoundFetch.ts`: the dispatch guard;
- the new `lib/sessionRead.ts`: session-bound reads, moved from PeopleView;
- `lib/operationScope.ts`: `'unavailable'` refresh result;
- `components/MyGroups.tsx`, `MyMoments.tsx`, `PeopleView.tsx`, `MyPeopleRhythms.tsx`.

**Unchanged:**
- the shared contract `writeOutcomeContract.ts`: blob `576888b0`, identical to AUTH's accepted baseline `35c406f9`;
- the six routes, AUTH's transaction helpers, Plan writes, server code and the schema.

## 2. F1 (P2): dispatch-time lifecycle validation

**Defect (39303).** `boundFetch` → `runActivityOperation` re-checked the account binding after its Web Locks wait, but not the operation's view or interaction. All 8 writes, and the reconciliation reads, were dispatched after Back or an unmount that happened during that wait.

**Correction: one shared, narrow guard.**
- `boundFetch(binding, url, init, fetchImpl, { eligible })` evaluates the operation's eligibility synchronously, **immediately before the transport call**.
- That point comes after the Web Locks check and every other asynchronous preparation. `runActivityOperation` re-checks the binding at the same point, and nothing awaits in between.
- An ineligible request raises `DispatchCanceledError`: **nothing was sent**.

**Callers.**
- The Groups and Moments funnels pass `scope.isLive`: account and session, PeopleView mounted, navigation position, originating view.
- Every session-bound read passes its scope (`lib/sessionRead.ts`): reconciliations, collection loads (latest of their kind, PeopleView mounted) and detail reads (their effect run).

**Outcomes.**
- A pre-dispatch cancel is the funnel outcome **`canceled`**: no UI effect, nothing reported to the host (no stale mark, no refresh).
- That is distinct from a **dispatched** write. A dispatched write keeps its contract outcome (confirmed, unconfirmed, rejected or stale) and is never reported as canceled or as "nothing changed".
- The confirmed-write destination refresh policy (40717) is unchanged. Nothing is retried.

### 2.1 Shared rule with AUTH (40725): a list refresh is sent only while its list is active

AUTH reported the same invariant for #407. In R26 (`34524c76`):
- a post-write destination refresh, a stale-list refresh on activation, and the first load on activation pass `whileActive`, so their dispatch guard also requires that the list is still the active one;
- if the user leaves the list during the Web Locks wait, nothing is sent; this is not a failure. The list keeps its state, is marked stale, and loads exactly once on the next visit.

`rel04R25Lifecycle` L12 covers all three cases. With PeopleView from `aa4bc4da` each case sends the request (`probes-39303/rel04R25Lifecycle.L12.on-aa4bc4da-PeopleView.log`); on R26 it sends none, then one load on the next visit.

## 3. F2 (P2): ordinary detail reads bound to their session

**Defect (39303).** An ordinary Group, Moment or My People detail read held inside the global wrapper during a switch, or a same-account re-login, was sent under the replacement session.

**Correction.** `lib/sessionRead.ts` holds R25's ordinary-read binding, now shared. A read binds to the session current when it starts, or, before the first verification, to the account first verified in the same epoch. It binds to its effect run as well, and is sent through `boundFetch` with that scope as its guard.

**Applied to:**
- `GroupDetailView` and `MomentDetail` first loads and reloads;
- `useGroupMembers` (the participant picker);
- My People `PersonDetail`;
- the `PersonForm` edit load (this also adds the cancellation that effect lacked);
- `MyPeopleRhythms`;
- PeopleView's collection and people loads.

**Defence in depth.** The dashboard rebuild on account change is still a safeguard, but it is no longer the only protection.

**Inspected, not changed** (out of scope; listed for the final AUTH + Android audit):
- the custom-city read (LOCATION-01 disposition);
- `/api/goals` in `MyPeopleRhythms`;
- My People writes (person, occasion and rhythm) and the birth-profile and custom-city writes.

## 4. F3 (P3): the feature-disabled collection response

**Defect (39303).**
- A Moments 404 left the tab on "Loading…" with no request.
- Any Groups 404 was read as "switched off".
- A refresh that answered 404 counted as success, so the couldn't-refresh warning was dropped.

**Correction.** Only the server's **actual** disabled answer (`notFoundWhileDisabled()`: 404 + `x-aura-my-groups: disabled`) counts as **unavailable**:

| Answer | Result |
|---|---|
| Moments disabled | "Moments aren't available right now." (not loading, not empty, not failed). |
| Groups disabled | Groups is hidden (the switched-off design). |
| Disabled, as a reconciliation | A refresh that could not complete: UNCONFIRMED and the couldn't-refresh warning both stay. |
| Any other 404 | A **load failure** with Try again; never empty or successful data. |

**Kept:** the per-list load state (`unloaded | loading | loaded | failed | unavailable`), and independent loading and recovery per list.

## 5. Verification

### 5.1 The 39303 bundle

The reviewer originals are in `evidence/rel04-r26/probes-39303/reviewer-originals/`, replayed unchanged.

| Probe | R25 `98e2d459` (negative control) | R26 `9323062d` |
|---|---|---|
| `independent-r25-dispatch` (8 writes × Back/unmount at the lock wait + 404) | 19 FAIL | **0 FAIL** (75 PASS) |
| `independent-r25-reconcile-dispatch` | 8 FAIL | **0 FAIL** (8 PASS) |
| `independent-r25-dashboard-detail` (Group/Moment/My People; switch, re-login, StrictMode) | 9 FAIL | **0 FAIL** (12 PASS) |
| `independent-r25-collection-404` | 3 FAIL | **0 FAIL** (3 PASS) |
| `independent-r25-late-confirmed` (already-dispatched writes) | 24 PASS | **24 PASS** (unchanged) |

Logs: `probes-39303/*.on-98e2d459.log` and `probes-9323062d/` (the earlier `aa4bc4da` run, same results, is in `superseded-aa4bc4da/probes-aa4bc4da/`).

### 5.2 Tests (CI)

**`rel04R26DispatchGuard`: 10/10.**
- G1: canceled before dispatch after the lock wait. R25's `boundFetch`, vendored from `98e2d459`, sends; that is the negative control.
- G2: a switch or same-account re-login during the wait is refused.
- G3: an eligible request is sent once.
- G4: eligibility lost **after** dispatch is not reported as canceled.
- G5: no async gap; checked at runtime and in source.
- The funnels and `sessionRead` use the guard.

**`rel04R25Lifecycle`: 47/47.**
- New L11 (F3): disabled against arbitrary 404, initial and reconciliation, with `e9d65bda` controls.
- New L12 (§2.1): a refresh or activation load is not sent once the user has left the list during the lock wait.
- L9 is stronger: under StrictMode the abandoned first initial load is now canceled before dispatch, so exactly **one** GET `/api/people` is sent (`e9d65bda` sent two).

### 5.3 Regression

All pass on `9323062d` (logs in `probes-9323062d/`):
- `rel04R25AccountSwitchDashboard` 11/11;
- `rel04R24Reconciliation` 19/19;
- `rel04WriteOutcomes` 31/31;
- `rel04MyGroupsBinding` 12/12;
- `rel04BoundWritesJsdom` 22/22;
- `rel04R3BoundaryJsdom` 29/29;
- `rel04AccountIsolation` 50/50;
- `rel04HomeFindTransitionJsdom` 15/15;
- `myGroupsMg2Ui`, `myMomentsRules`;
- the PeopleView jsdom suites (`myPeopleMp2LeapDayJsdom`, `peopleViewNullChartJsdom`, `location01BirthplaceFieldJsdom`);
- `rel04Chromium` 30/30, `num05`;
- the 39296 probes (0 FAIL);
- on fresh migrated databases, every DB suite in the five job sweeps (§6.1), including the ten that mount PeopleView and `rel04MyGroupsBindingChromiumDb`.

### 5.4 Reviewer probes made inapplicable by F1

The 40718 and 40720 copies of AUTH's lifecycle test each fail **L7** ("StrictMode replay, abandoned load answers last"; 2 checks).
- L7 holds the **first dispatched** `GET /api/people` and treats it as the abandoned load.
- Under R26 the abandoned load is canceled before dispatch, so the first, and only, dispatched request is the live one. The probe's stub then names the live answer "Abandoned Answer".
- The defect L7 guards against, an abandoned answer being applied, cannot occur: the abandoned request is never sent. `rel04R25Lifecycle` L9 shows the single request.
- The reviewer assertions are left verbatim. Every other check in those probes passes (91/91 → 89, 92 → 90, 123 → 121).

### 5.5 Notes for combined integration (AUTH #407)

**Dispatch rule.** AUTH 40724 reports the same dispatch gap on #407 and proposes this same rule. If #407 adopts it, its L7 needs the L9-style rewrite.

**Unconfirmed-delete reconciliation.** Android keeps the agreed reconciliation (39298): a bound collection refresh while the detail is live. So the disabled-404 reconciliation case exists on Android; #407 does not read the collection there. This is a pre-existing difference, to be listed for combined integration.

## 6. Results

### 6.1 Local sweeps

All sweeps ran on code head `9323062d`, with the code tree clean and no edits during the runs. Each used a fresh UTF8 database with `prisma migrate deploy` applied (PostgreSQL 16, Node v26.5.0).

| Job sweep | Result |
|---|---|
| math-core | **298/298** (295 before the merge; +3 NUM-05) |
| REL-04 Chromium multi-tab | 1/1 |
| REL-04 Next.js app rendering | **12/12** |
| Day Constructor acceptance DB | **96/96** |
| Database migration validation | **12/12** |

Evidence: `docs/android/evidence/rel04-r26/local-*-9323062d/`.

**Superseded.** The same sweeps on `aa4bc4da` (295/295, 1/1, 12/12, 96/96, 12/12) and the `ef28c378` merge checks are kept in `superseded-aa4bc4da/`.

### 6.2 Hosted CI

- `c0900ede` (superseded): run 46713511998, 9/9 on attempt 1.
- Final head: _filled in after the push._
