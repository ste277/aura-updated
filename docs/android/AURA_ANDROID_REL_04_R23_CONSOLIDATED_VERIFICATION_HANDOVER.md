# AURA-ANDROID-REL-04 R23 — Consolidated Independent Verification Handover (original 39283 scope + correction delta)

**Why consolidated:** the 39283 independent review session of R22 (`ac565b1a`) cannot be located, and the owner directed us to stop waiting for its verdict (2026-11-30). **The 39283 review requirements are not waived.** This handover carries them forward (Part 1), adds the correction and integration delta since `ac565b1a` (Part 2), and asks for one verification of the new pinned head (Part 3). No merge, Production deployment, migration or activation is authorized. Auto-merge and Auto-fix are off.

## 0. Revisions

| | Commit | Notes |
|---|---|---|
| **Review baseline (R22, pinned for 39283)** | `ac565b1a8c304e4e9b221f680d89de5ad5b490d3` | Unchanged and preserved. It is an ancestor of the new head and also kept as the local ref `baseline/rel04-r22-ac565b1`. Its R22 evidence is in `docs/android/evidence/rel04-r22/`, and its handover is Part R22 of `AURA_ANDROID_REL_04_R20_EVIDENCE_IDENTITY_VERIFICATION_HANDOVER.md`. |
| Merge main `24e364c1` (LOCATION-01, #416) | `5295d359` | Tree equals the owner-accepted trial `987cab39`. |
| Merge main `4f6c8642` (Panchang PX-1 #417, MG-03 Moments #418) | `92bf1df3` | Tree equals the trial `dff051ed`. |
| Moments write binding (owner requirement; #392 merges after #418) | `6fad3061` | Cherry-pick of trial `e71fbd85`. |
| Write-outcome contract for My Groups and Moments (owner-approved; agreed with AUTH #407) | `c5c496c5` | Cherry-pick of `f9df4305`. |
| Merge main `fdaeff9d` (CI-DEBT S7 #421, test-only) | `f80ba752` | Tree equals the tested `463ac18e`. |
| AUTH re-verification fix: conservative failure classification, complete records (interim rules) | `a76888a1` | Superseded by the next row. |
| Adopt AUTH's attested write-outcome contract (final; owner-approved) | `acfaa1e3` | |
| Adopt AUTH's committed module (`ee9717a8`, blob `7581907b`); duplicate-name checks follow attestation | `a0353a8f` | |
| **New pinned head** | see §3.1 (handover commit on top of `f80ba752`) | |
| Main | `fdaeff9d` | |

The trial merges were rebuilt with proper merge messages, and every step's tree equals the tree that was tested. The integration rebuild therefore changes history only, not content. There is no rebase and no force-push: the PR branch fast-forwards from `ac565b1a`.

## Part 1 — Original 39283 scope (carried forward, unchanged)

R22 (ticket 39282, responding to 39278), as handed over for 39283. Verify on the new head:
1. **Bounded recovery (`canonicalContent`).**
   - 1 MiB counted in actual UTF-8 bytes, with strings and keys rejected before serialization.
   - 20,000 nodes enforced before any child is read (arrays by length; objects by a key count stopped at the budget).
   - Depth 64.
   - Explicit failures; limit failures stay uncertain evidence (separate items, matching Save withheld).
   - Witnesses: the 39278 `review-39278-limits` probe; `rel04R22BoundedRecovery` L checks, N23 and N24; `rel04R22BoundedRecoveryChromiumDb`.
2. **Conservative discard (`discardOwned`).** The payload is unknown (null) when evidence cannot be safely associated:
   - contradictory retired candidates (both orders);
   - contradictory IndexedDB copies;
   - unreadable account-scoped sources;
   - id-less entries;
   - unreadable records.

   Cleanup scope and account boundaries are unchanged. Witnesses: the 39278 `review-39278-contradictory-discard` probe; `rel04R22BoundedRecovery` D checks, N25 and N26.
3. **MG-2 integration (`e4d84115`).** Every My Groups write is bound to the account captured when the operation starts (`boundFetch` with `captureAccountBinding`). A stale dispatch is refused, a stale completion has no UI effect, and reads stay on the global wrapper. Witnesses: `rel04MyGroupsBinding`; `rel04MyGroupsBindingChromiumDb`.
4. **Integration of main `300acadd` / `3b6c5ecb`.** The migration-list guards (11o / S9 / G12) and the My Groups suites.
5. **Carried closures.**
   - G10 (closed by 39278), G11.
   - Online-first: zero automatic POSTs, offline refusal, read-only Check again, exact Retry, multi-tab claims.
   - Standalone cross-account isolation (`rel04R19CrossAccountReplayChromiumDb` 11/11).
   - REL-05 legacy queue untouched.
   - R15–R21 regression suites.

## Part 2 — Correction and integration delta since `ac565b1a`

### 2.1 Delta review (unintended-change check)

#392's own diff relative to current main (at `a0353a8f`) was compared, file by file, with its diff relative to `3b6c5ecb` at `ac565b1a`. Files whose #392 delta changed (vendored test fixtures excluded):

| File | Why |
|---|---|
| `.github/workflows/ci.yml` | only the added `rel04WriteOutcomes` step |
| `apps/web/components/MyGroups.tsx` | write-outcome contract (2.4, 2.5) |
| `apps/web/components/MyMoments.tsx` | Moments binding (2.3) and write-outcome contract (2.4, 2.5) |
| `apps/web/lib/writeOutcomeMessages.ts` | new, strings only (AUTH's names and wording) |
| `apps/web/lib/writeOutcomeContract.ts` | new: AUTH's module, byte-identical (2.5) |
| `apps/web/middleware.ts`, `apps/web/lib/expectedAccount.ts` | #392's own pre-route refusals marked not-applied (2.5); nothing else changed |
| `test/myGroupsMg2UiDb.test.ts`, `test/myMomentsRules.test.ts`, `test/myMomentsUiDb.test.ts` | adapted #415 / #418 tests |
| `test/rel04MyGroupsBinding.test.ts`, `test/rel04MyGroupsBindingChromiumDb.test.ts`, `test/rel04WriteOutcomes.test.ts` | binding and outcome witnesses |

**No other #392 change moved.** Every #392 change present at `ac565b1a` is still present. There are zero diff lines from main in the six `/api/groups*` and `/api/moments*` route files and in the Prisma schema / migrations. Location, `page.tsx`, the offline queue, `accountSession`, `accountBoundFetch` and `accountRoutePolicy` carry exactly the same #392 delta as at `ac565b1a`. Plan write handling is unchanged.

### 2.2 LOCATION-01 (#416) and Panchang PX-1 (#417)

- **Merges:** both are clean. `ci.yml`, `BirthChartSection.tsx` and `LocationPicker.tsx` merged automatically, as did `page.tsx` and `PlanWithAuraView.tsx`.
- **New requests:**
  - #416 adds no write. Its only new client request, `GET /api/location/search`, is exempt in #392's route policy (public geocoding data); the owner says it may remain exempt.
  - Custom-city reads stay account-bound (global wrapper).
- **Audit item:** per the owner, the existing birth-profile and custom-city writes go into the final AUTH + Android operation-origin binding audit. They are not in this scope, and no new session authority is introduced.
- **Panchang:** #417 is display-only and touches no binding, fetch or queue code.
- **Evidence:** `Product Onboarding/AURA_ANDROID_REL_04_R22_INTEGRATION_EVIDENCE_LOCATION01_987cab39/`.

### 2.3 Moments write binding (#418; owner requirement)

- **Bound writes:** all four writes in `momentsRequest` use `boundFetch` with the binding captured at operation initiation, before any await: `POST /api/moments`, `PATCH` and `DELETE /api/moments/:id`, and `PUT /api/moments/:id/participants`.
- **Stale handling:** a stale dispatch is refused, and a stale success or error has no UI effect.
- **Reads:** reads stay on the global wrapper.
- **Migrations:** 0060 is allowed by the migration-list guards.
- **Adapted #418 tests:** `myMomentsRules` 6c allows exactly one plain fetch (reads) and one `boundFetch` (writes). `myMomentsUiDb` verifies its session through the real session route.
- **Evidence:** `Product Onboarding/AURA_ANDROID_REL_04_R22_INTEGRATION_EVIDENCE_MG03_e71fbd85/`.

### 2.4 Write-outcome contract for My Groups and Moments (first correction; agreed with AUTH #407 at `cc6e5613`; rejection rule and validators superseded by 2.5)

**Defects corrected** (found by AUTH's delta verification and present in both funnels):
1. An unreadable or invalid 2xx record answer became a successful `null` (`onSaved(null)`, `setGroup` / `setMoment(null)`).
2. A failure after dispatch reported "Nothing was changed".

**Contract** (classified inside `groupsRequest` / `momentsRequest` only; the classes and wording are identical to AUTH I2-R9):

| Outcome | When | UI |
|---|---|---|
| not-sent | refused before dispatch while the operation's account is current | "Not sent: you were signed out. Nothing was changed." |
| rejected | **superseded by 2.5:** only a route-attested non-mutation (originally: any non-2xx with a readable body) | the server-specific message. A PUT reloads; a rejected DELETE does not. |
| confirmed | 2xx and the contract holds. POST / PATCH / PUT need a record (Group: id, name, members, memberCount; Moment: id, title, participants, groups). DELETE: any 2xx, with or without a body. | callbacks and state with the record |
| unconfirmed | failure after dispatch; unreadable or invalid 2xx; non-2xx with no readable body | "Aura couldn't confirm whether this was saved. Check before trying again." No callback, no null, no retry. Detail views reload through the **originating** binding (`boundFetch`, applied only while it is current). An unconfirmed delete also refreshes the list. |
| stale | the operation's account is no longer current | no UI effect |

The strings live in `lib/writeOutcomeMessages.ts` under AUTH's export names; on convergence, switch the import to AUTH's `lib/sessionOperation.tsx`. The existing account binding is reused, with no new session authority or transport.

**Witness:** `test/rel04WriteOutcomes.test.ts` runs the mounted components on 8 write paths × (confirmed, invalid 2xx, unreadable 2xx, lost response, unreadable 502, rejected, not-sent, account switch pending), plus a bodyless 204 delete. The negative controls on the `e71fbd85` funnels (vendored and provenance-checked) reproduce both defects: null on all 6 record writes, and "Nothing was changed" after dispatch on all 8. Evidence: `Product Onboarding/AURA_ANDROID_REL_04_WRITE_OUTCOME_FIX_EVIDENCE_f9df4305/`.

### 2.5 Final write-outcome contract: attestation and complete records (owner-approved AUTH #407 contract)

AUTH's re-verification at `cc6e5613` found two further defects, also present on #392:
1. Readable JSON gateway errors were classified as confirmed rejections.
2. The record validators accepted malformed nested entries (for example `null` members or participants).

The owner approved AUTH's revised contract, and #392 aligns with it:
- **Shared module.** `apps/web/lib/writeOutcomeContract.ts` is **AUTH's module, adopted byte-identical**: commit `ee9717a8`, blob `7581907b`, pinned by `rel04WriteOutcomes`. It is one implementation with no competing copy; the identical addition merges cleanly with #407.
- **REJECTED only when the route attests it** (`isAttestedRejection`: `X-Aura-Write-Outcome: not-applied` and a status in {400, 401, 404, 409, 503}). Every other non-2xx write is **UNCONFIRMED**: gateway and proxy answers even as JSON, any 5xx, unattested 4xx, and attested statuses outside the set.
- **Complete-record validation** (`recordValidatorFor` → `isGroupRecord` / `isMomentRecord`, nested entries included; nullable fields, empty collections and bodyless deletes stay valid). It applies to write results **and detail reads**: `GroupDetailView`, `MomentDetail`, the reload after an unconfirmed write, and `useGroupMembers`. A malformed detail record is a load error with the per-action text, never a render.
- **#392's own refusals are attested**, because each is returned before any data read or write:
  - `middleware.ts` `deny`, before any route: 503 client_upgrade_required, 503 account_check_unavailable, 409 account_mismatch;
  - `expectedAccount.ts` `refuseUnboundWrite` (503) and `refuseAccountMismatch` (409).
- **Ownership.** The six `/api/groups*` and `/api/moments*` route files are **not modified** on #392 (AUTH owns them). Until AUTH's route changes converge, their rejections therefore read as **UNCONFIRMED** on #392, the safe direction. #415's `myGroupsMg2UiDb` duplicate-name checks (2f, 2g, 4c) now follow the route's own answer: the message when attested, otherwise UNCONFIRMED, with nothing created either way.
- **Plan write handling is unchanged.**

**Witness:** `test/rel04WriteOutcomes.test.ts` passes 26/26:
- 8 write paths × 19 scenarios, including attested and unattested 409, attested 500 / 403, the attested pre-auth 503, JSON 502 / 504 / 500 / non-attested 503, null and malformed nested entries, and valid nullable records;
- malformed detail reads (initial, post-write reload, useGroupMembers);
- attestation of the #392 guard refusals, module provenance, and route ownership;
- negative controls:
  - `e71fbd85`: null result; "Nothing was changed" after dispatch.
  - `c5c496c5`: gateway JSON read as a rejection; null nested entry accepted.
  - `a76888a1`: unattested JSON 409 read as a rejection on all 8 writes; malformed detail records rendered and crashing.

### 2.6 Pending upstream and release gates (unchanged, OPEN)

- **Combined AUTH + Android isolation** stays OPEN. #407 is pinned at `cc6e5613`. The combined operation-origin audit covers:
  - My Groups and Moments writes (aligned);
  - the birth-profile and custom-city writes;
  - the R18 automatic-dispatch, R3 Q8 and cross-account suites on the combined revision.

  Conditions (R20 handover §8 / Part A §A7): legacy replay stays disabled; both server guards stay; never supply a missing `X-Aura-Expected-Account`.
- **39243** stays OPEN: rollback allowlist, writer-free origin, unreadable-v2 recovery, physical Android acceptance.

## Part 3 — Results on the new head

### 3.1 Pinned head, integration and CI

- **PR #392** was fast-forwarded from `ac565b1a`, with no force, to **`da07df73`** (handover and evidence). The final pinned head is the docs-only commit that adds this section; its own run is reported in the PR description.
- **Hosted CI run 46387808916**, attempt 1, on head `da07df73`: **9/9 success**. Vercel and Preview Comments also pass, along with all 11 PR checks. Every job checked out integration **`c1434b7b`** (main `fdaeff9d` + `da07df73`), whose tree `37e4bc0f` equals the head tree.

  | Suite | Result |
  |---|---|
  | `rel04WriteOutcomes` | 20 passed (its 6 provenance checks skip in the shallow clone and pass locally) |
  | `rel04MyGroupsBinding` | 10 |
  | `rel04MyGroupsBindingChromiumDb` | 8/8 |
  | `rel04R22BoundedRecovery` | 18 |
  | `rel04R22BoundedRecoveryChromiumDb` | 3/3 |
  | cross-account | 11/11 |
  | R18 | 7/7 |
  | `myGroupsDb`, `myGroupsMg2UiDb`, `myMomentsDb`, `myMomentsUiDb` | all pass |

  No reruns. Off-repo archive: `~/Desktop/Claude/AuraEvidence/REL-04-R23-CI-46387808916/` (9 job logs, `run.json`, `SHA256SUMS`).

### 3.2 Local sweeps on `a0353a8f` (clean tree; fresh UTF8 databases; PostgreSQL 16, Chromium 151, Node v26.5.0)

| Job sweep | Result |
|---|---|
| math-core | **290/290**. Includes `rel04WriteOutcomes` 26/26, `rel04R22BoundedRecovery` 22/22, `rel04MyGroupsBinding` 12/12, `rel04R21`/`R20`/`R19`/`R18` jsdom, the migration-list guards 11o / S9 / G12 (0059 + 0060), `myGroupsRequest`, `myGroupsMg2Ui`, `myMomentsRules` and `location01BirthplaceFieldJsdom`. |
| REL-04 Chromium multi-tab | 1/1 (30/30) |
| REL-04 Next.js app rendering | **12/12 steps**: R5 14/14, habit-log idempotency DB, Activity Operation Home 15/15, R16 15/15, R17 11/11, R18 7/7, R19 retired 7/7, cross-account 11/11, R20 7/7, R21 6/6, R22 3/3, and My Groups + Moments binding 8/8 (flagged build, last step) |
| Day Constructor acceptance DB | **96/96**. Includes `myGroupsDb`, `myGroupsCollationDb`, `myGroupsMg2UiDb`, `myMomentsDb`, `myMomentsUiDb`, both weekly suites and `myRhythmSchedulingDb` S7. |
| Database migration validation | 12/12 |

**Recorded but superseded:** the first sweep on `acfaa1e3` (`superseded-acfaa1e3/`) had two failures.
- **`myGroupsMg2UiDb` 2f / 2g / 4c.** This is the expected consequence of unattested route rejections, and the fix is in `a0353a8f`.
- **App-rendering steps 7–11.** Each timed out waiting for the page in the middle of the sweep. The same suite passed 7/7 when run on its own (`rel04R19RetiredEvidenceChromiumDb.direct-rerun.log`). This matches an earlier, likewise unexplained, local occurrence. The full rerun above is green, and the cause is **unverified**.

Evidence: `docs/android/evidence/rel04-r23/`, with `SHA256SUMS`. Off-repo integration evidence lives in Product Onboarding: `AURA_ANDROID_REL_04_R22_INTEGRATION_EVIDENCE_LOCATION01_987cab39/`, `…_MG03_e71fbd85/` and `AURA_ANDROID_REL_04_WRITE_OUTCOME_FIX_EVIDENCE_f9df4305/`.
