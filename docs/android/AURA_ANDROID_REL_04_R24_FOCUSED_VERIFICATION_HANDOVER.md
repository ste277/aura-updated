# AURA-ANDROID-REL-04 R24 — Focused Correction: Focused Independent Verification Handover

**Responds to:** the R23 independent verification at `f5a6e211`, which returned **FAIL** with three P2 findings (F1–F3). That verification **passed** the original 39283 scope, integration integrity and evidence verification. Those closures are carried forward unchanged: R23 handover `AURA_ANDROID_REL_04_R23_CONSOLIDATED_VERIFICATION_HANDOVER.md` and evidence `docs/android/evidence/rel04-r23/` are preserved, not recreated. This handover covers only the **R24 delta**.

No merge, Production deployment, migration or activation is authorized. Auto-merge and Auto-fix are off. Combined AUTH + Android isolation and 39243 remain OPEN.

## 1. Revisions

| | Commit | Notes |
|---|---|---|
| Reviewed R23 head | `f5a6e211` | Ancestor of the new head; the PR fast-forwards. |
| F1 / F2 / F3 corrections | `fba6919a` | |
| Merge main `38d1a377` (NUM-02 #422) | `7e2c3cd7` | Clean; only `ci.yml` merged automatically. |
| MG-2 source pin 6a follows the bound collection read | `81f3a389` | |
| Adopt AUTH's corrected contract (`ccf92b4b`); the session check is the single authority for account_mismatch | `4cc0bac3` | |
| Tests follow the session-check rule (`rel04BoundWritesJsdom` P5 / P10); the Chromium bundle includes the shared contract | `1624c96e` | Test-only; `apps/` identical to `4cc0bac3`. |
| **New pinned head** | see §5 | |

Runtime delta from `f5a6e211`:
- `apps/web/lib/accountBoundFetch.ts`: F3.
- `apps/web/components/PeopleView.tsx`, `MyGroups.tsx`, `MyMoments.tsx`: F1, F2.
- `apps/web/lib/writeOutcomeContract.ts`: AUTH's module, byte-identical.
- `apps/web/lib/writeOutcomeMessages.ts`: strings only.

There are no changes to the six `/api/groups*` / `/api/moments*` route files, AUTH's transaction helpers, Plan write handling, server routes or the schema.

## 2. Reproduction

The reviewer's exported probe bundle for this verdict was not available locally (no R23 disposition or probe files were found). Each finding was therefore reproduced with dedicated probes against the **real components**, with the **production global wrapper installed**, in `test/rel04R24Reconciliation.test.ts`.

The suite runs every probe on the **vendored `f5a6e211` code** (`test/fixtures/rel04-f5a6e211/`, checked against git) and on the current code. A fake Web Locks query hook switches account (A → B) or re-logs in to the same account at a controlled point of the lifecycle: the moment a write-originated reconciliation is dispatched.

Before any correction, the suite ran with the current code equal to `f5a6e211`. Every "reproduces" check passed and every "closed" check failed: `docs/android/evidence/rel04-r24/baseline-f5a6e211/rel04R24Reconciliation.on-f5a6e211-code.log`.

## 3. Corrections

### F1 — Account-bound collection reconciliation

**Defect.** After a write, PeopleView's collection refresh (`loadGroups` / `loadMoments`, called through `onChanged` / `onSaved`) and the detail view opened after a save used the global wrapper. That wrapper resolves whichever account is current at dispatch time. A refresh that originated from an earlier write could therefore be dispatched under another account, or after a same-account re-login, or after the view unmounted. Its answer was applied after a switch.

**Correction.** The originating write's binding is carried through the whole reconciliation chain:
- `onChanged(binding)` and `onSaved(record, binding)`;
- `loadGroups(binding)` and `loadMoments(binding)` through `readFor(url, binding)`;
- the detail view's first read after a save (`originBinding`), and its reload after a write (`reloadVia`).

A reconciliation read:
- **is not dispatched** once the originating operation is no longer valid: another account, a re-login (new epoch), a transition, or an unmounted view;
- **is sent with `boundFetch`**, never resolved to a new account through the global wrapper;
- **is not applied** if the operation became invalid while it was in flight.

Ordinary reads (no originating write) are unchanged.

**Equivalent paths inspected:**
- `useGroupMembers` and the detail first-load: not write-originated, unchanged.
- The My People person, occasion and rhythm writes in PeopleView: unbound plain writes with global-wrapper reloads. That is the pre-existing pattern already listed for the final AUTH + Android operation-origin audit (with the birth-profile and custom-city writes), so it is not changed here.

### F2 — Preserve picker state and write outcome

**Defect.** When the reconciliation read after an unconfirmed write failed, came back malformed or was unavailable, it set the view's load error. That replaced the whole detail view: the open member or participant picker, its unsaved selection and the "couldn't confirm" message were all lost.

**Correction.** A read made while the record is on screen is a **reconciliation**. Its failure sets a separate inline note with AUTH's wording ("Aura couldn't refresh this, so what you see may be out of date."). The view, any open picker, its selection and the UNCONFIRMED message are kept. Nothing is retried. A successful reconciliation behaves as before, and stale-account updates stay suppressed. A first load still uses the load error.

### F3 — Global wrapper and unattested account mismatch

**Defect.** The global wrapper called `invalidateAccount()` on any 409 or 503 whose body said `account_mismatch`, and raised the upgrade prompt for `client_upgrade_required`, attested or not. A gateway or route body could therefore invalidate the verified account. On a My Groups write, that turned the outcome into "stale", so no message was shown at all.

**Correction (rule agreed with AUTH #407):**
- The wrapper honours these codes **only on an attested refusal** (`isAttestedRejection`). Every genuine source is attested: the middleware denials and `expectedAccount`.
- An attested `account_mismatch` **at most triggers the designated session check** (`fetchVerifiedSession`). It never invalidates directly; the session check stays the single authority. If the session really belongs to another account, the check switches the account, the epoch advances and older bindings become stale.
- An unattested body triggers nothing, and the write funnel reports UNCONFIRMED.

AUTH's tree has no response-driven invalidation at all, so after convergence the same rule holds there.

**Changed assertions:** `rel04R3BoundaryJsdom` B4, `rel04BoundWritesJsdom` P5 and P10. A signed-out tab refused with an attested 409 now ends verified as the session's real account (B) through the check, rather than undefined. The intent ("the tab re-verifies") is unchanged.

### Shared AUTH dependency (adopted byte-identical)

- `apps/web/lib/writeOutcomeContract.ts` = AUTH #407 commit `ccf92b4b`, blob `b1d4a45e`.
- It imports `PEOPLE_GROUP_KINDS` from `apps/web/lib/peopleGroupRequest.ts`, which is identical on main, #407 and #392 (blob `478aefb5`).
- The validators now enforce:
  - supported group kinds;
  - `memberCount === members.length`;
  - unique ids;
  - `removed === true` exactly when `personId` / `groupId` is null;
  - at least one participant;
  - trimmed lengths.
- Both blobs are pinned by `rel04WriteOutcomes`, with a negative control on the previous contract (`7581907b`).
- AUTH owns the database-rollback correction and the route changes; neither is duplicated here.

## 4. Verification

**`test/rel04R24Reconciliation.test.ts`** (jsdom; real PeopleView, My Groups and Moments components; production global wrapper; two-account stub; lock hook): **19/19**. Each check is a "reproduces on `f5a6e211`" / "closed now" pair.
- **F1:**
  - A switch to B and a same-account re-login, at reconciliation dispatch, for Groups and Moments.
  - The same after the view unmounted.
  - An answer arriving after the switch.
  - **All eight write paths** (Groups and Moments POST, PATCH, PUT, DELETE) × {switch to B, same-account re-login}. On `f5a6e211` every one of the 16 dispatched reconciliation reads after the switch; now none does. Each write carried the originating account.
- **F2:** reconciliation read 500 / malformed / network, for the Groups member picker and the Moments participant picker. Picker, selection and UNCONFIRMED message are kept, the refresh failure is shown, and there is one write. A successful reconciliation is unchanged.
- **F3:**
  - unattested 409 account_mismatch on a read and on a write: no session effect, and the write reports UNCONFIRMED;
  - unattested 503 client_upgrade_required: no prompt;
  - attested mismatch with session A: the check runs, nothing changes;
  - attested mismatch with session B: the check switches to B;
  - attested upgrade: the prompt is raised;
  - attested mismatch on a write: a rejection with its message.

**`test/rel04WriteOutcomes.test.ts`** passes 29/29: blob pins, the new invariants with a negative control on 7581907b, and the F2 reconciliation wording.

**Other affected suites:**
- `rel04MyGroupsBinding` 12/12 (the stub Moment now has a participant);
- `rel04R3BoundaryJsdom` 29/29 (B4 as above);
- `rel04AccountIsolation` 50/50;
- `myGroupsMg2Ui` (pin 6a follows `readFor`), `myGroupsMg2UiDb`, `myMomentsUiDb`.

## 5. Results

### 5.1 Local sweeps (fresh UTF8 databases; PostgreSQL 16, Chromium 151, Node v26.5.0)

| Job sweep | Tree | Result |
|---|---|---|
| math-core | `1624c96e` | **292/292** (R24 19/19, rel04WriteOutcomes 29/29, rel04BoundWritesJsdom 22/22, rel04R3BoundaryJsdom 29/29, plus every earlier suite) |
| REL-04 Chromium multi-tab | `1624c96e` | 1/1 (30/30) |
| REL-04 Next.js app rendering | `4cc0bac3` (runtime identical) | **12/12 steps** (R15–R22 browser suites, cross-account 11/11, My Groups + Moments binding 8/8) |
| Day Constructor acceptance DB | `4cc0bac3` (runtime identical) | **96/96** |
| Database migration validation | `4cc0bac3` (runtime identical) | 12/12 |

**Superseded:** the first math-core and multi-tab sweeps on `4cc0bac3` (`superseded-4cc0bac3/`) failed in two places:
- `rel04BoundWritesJsdom` P5 / P10, which asserted the old direct invalidation;
- `rel04Chromium`, because its bundle lacked the newly imported shared contract.

Both are corrected in `1624c96e` (test-only).

### 5.2 Hosted CI

- **PR #392** was fast-forwarded from `f5a6e211`, with no force, to **`8131d06e`**. The final pinned head is the docs-only commit that adds this section; its own run is reported in the PR description.
- **Run 46410857898**, attempt 1, on `8131d06e`: **9/9 success**. Vercel and Preview Comments also pass, along with all 11 PR checks. Every job checked out integration **`d35a120a`** (main `38d1a377` + `8131d06e`), whose tree `8aedf503` equals the head tree.

  | Suite | Result |
  |---|---|
  | `rel04R24Reconciliation` | 15 passed (its 4 provenance checks skip in the shallow clone and pass locally) |
  | `rel04WriteOutcomes` | 23 |
  | `rel04BoundWritesJsdom` | 22 |
  | Chromium multi-tab | 30/30 |
  | `rel04MyGroupsBindingChromiumDb` | 8/8 |
  | cross-account | 11/11 |

  No reruns. Off-repo archive: `~/Desktop/Claude/AuraEvidence/REL-04-R24-CI-46410857898/`.

Evidence: `docs/android/evidence/rel04-r24/`, with `SHA256SUMS`:
- `baseline-f5a6e211/`: the probes run on the unchanged code;
- `local-*`: the job sweeps;
- `superseded-4cc0bac3/`: the superseded first sweeps.

The R23 evidence (`docs/android/evidence/rel04-r23/`) is preserved unchanged.
