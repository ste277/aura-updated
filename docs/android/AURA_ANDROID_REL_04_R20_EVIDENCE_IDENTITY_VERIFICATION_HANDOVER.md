# AURA-ANDROID-REL-04 R20 / R21 / R22 — Retired Evidence Identity, Conservative and Bounded Recovery: Focused Verification Handover (39283)

This handover is updated for **R22** (ticket 39282, responding to 39278) in Part R22. **Part A** (R21, 39278) and **Part B** (R20, 39274) are unchanged and kept for traceability. 39278 found **G10 CLOSED**. Its accepted findings are carried forward, and unaffected investigations are not repeated.

# Part R22 — Bounded Recovery and Conservative Discard (39282 → 39283)

## R22.1 Revisions

| | Commit |
|---|---|
| Reviewed R21 head (39278) | `11626224057e998f4c7d49b9c3a3051ef005e27d` (runtime `dde6e70a`) |
| **R22 implementation** | `64499160` |
| Integration of main `300acadd` (MG-01-I1 My Groups, #414) | `be9252cb` (parents `64499160` + `300acadd`; no rebase) |
| Integration of main `3b6c5ecb` (MG-02-I1 My Groups UI, #415) | `03f17637` (parents `be9252cb` + `3b6c5ecb`; no rebase; only `ci.yml` auto-merged, `PeopleView.tsx` needed no resolution) |
| MG-2 write binding (owner requirement; #392 merges second) | `e4d84115` |
| R22 handover and evidence | `8930fb15` |

Runtime delta of the R22 correction: **`apps/web/lib/offlineHabitQueue.ts` only.** The integration adds `apps/web/components/MyGroups.tsx` write binding (R22.7). Neither touches a server, API, PostgreSQL schema, IndexedDB schema or service worker.

## R22.2 Findings, reproduced on unchanged R21

The 39278 manifest verified 30/30. The unchanged probes ran on `1162622`:
- **Limits:** a multibyte value of **1,200,007 UTF-8 bytes was accepted**, and a 25,000-element array returned `nodes` only after **25,000 child reads**.
- **Contradictory discard:** a contradictory retired candidate (both orders), a contradictory IndexedDB copy and an unreadable v2 value each left an **exact** payload. The comparable control was exact.

Logs: `docs/android/evidence/rel04-r22/baseline-r21-1162622/`. On R22, both probes exit 0 (`local-r22/review-39278-*.on-r22.log`).

## R22.3 Corrections

**Bounded recovery (`canonicalContent`):** no new machinery; the existing iterative walk now enforces its limits as work limits.

| Limit | R21 | R22 |
|---|---|---|
| 1 MiB | UTF-16 string length | **Actual UTF-8 bytes** (surrogate pair = 4, lone surrogate = 3) for every output piece, object key and unparseable raw text. A string or key longer than the remaining budget is rejected **before** it is serialized, since every UTF-16 unit is at least one byte. Constant renamed `bytes`. |
| 20,000 nodes | counted when each child was popped, after every child had been read and scheduled | Counted when **scheduled**. An array is checked by its `length` before any element is read. An object's own keys are counted with a loop that **stops at the remaining budget** before any value is read. The stack is therefore bounded by the node budget. |
| depth 64 | unchanged | unchanged |

Every limit returns an explicit failure (`size` / `nodes` / `depth`). The entry stays uncomparable: it is a separate item with its readable intent, its matching Save is withheld, and it is never merged (R21 rule).

**Conservative discard (`discardOwned`):** in addition to R21's rule, the marker payload is **unknown (null)** whenever relevant evidence cannot be safely associated:
- a retired entry naming this id only as a **candidate** (contradictory identity);
- an IndexedDB copy naming it only as a candidate;
- an **unreadable account-scoped source** (no per-entry evidence can be inspected);
- a retired entry or IndexedDB record naming **no id at all**;
- an unreadable record.

The same rule applies to retired data, IndexedDB and corrupt account-scoped records. Only the marker's payload is affected. What cleanup may delete and the account scope (`own(key)`, `relevantRecords`) are unchanged.

## R22.4 Verification

**`test/rel04R22BoundedRecovery.test.ts`** (jsdom; CI math-core): **22/22**. Its R21 fixtures (`test/fixtures/rel04-r21-head`) are provenance-checked against `1162622`.
- **UTF-8 boundary:** for 1-, 2-, 3- and 4-byte characters, the largest value that fits succeeds (output ≤ 1 MiB) and one more character fails with `size`. The 39278 multibyte value fails. Keys and raw text are counted in bytes. An 8 MiB string fails before serialization (0 ms).
- **Early termination:**
  - a 25,000-element array fails with **0 child reads** (39278 counted 25,000);
  - a 25,000-key object fails with **0 value reads**;
  - nested wide arrays (100 × 300) fail with fewer than 20,000 reads;
  - the node and depth boundaries are unchanged.
- **Limit failures stay uncertain:** entries over the byte or node limit remain separate items with their intents, in both orders. Matching Saves are withheld (0 POSTs, no row), the unrelated Save is confirmed, and bytes and IndexedDB are unchanged.
- **Discard:**
  - On vendored R21, contradictory retired (both orders), contradictory IndexedDB and unreadable v2 each give an exact payload (negative control).
  - On R22, all of those, plus an id-less retired entry and an unreadable IndexedDB record, give a request-level discard with an **unknown** payload. The comparable control is exact.
  - The unrelated IndexedDB operation is kept and gets no marker. Nothing is sent. The contradictory copy and the unreadable v2 bytes are kept.
- **Order independence:** known + contradictory candidate + an unrelated request, in all six orders: the target is always unknown, and the unrelated request always keeps its exact payload.
- **Negative controls:**
  - **N23** string-length size accounting accepts the multibyte value.
  - **N24** reading children before the node check gives child reads > 0.
  - **N25** ignoring contradictory candidates gives an exact payload.
  - **N26** ignoring unreadable sources gives an exact payload.

**`test/rel04R22BoundedRecoveryChromiumDb.test.ts`** (production build, Chromium, PostgreSQL; CI `rel04-next-app-rendering`). It uses the reviewer's restored-client schedule, with retired v2 entries over the limit only in UTF-8 bytes (multibyte notes), or over the node limit (25,000-element arrays), each in both orders. Each case keeps exactly **one** PostgreSQL row, and the unrelated Save saves. Results in R22.5.

**Adjusted tests:** `rel04R21ConservativeEvidence` reads the limit constant as `bytes`. 25/25.

## R22.5 Local results

On the integrated head `e4d84115` (fresh UTF8 databases; no leftover servers):

| Job sweep | Result |
|---|---|
| math-core | **284/284**, including R22 jsdom 22/22, My Groups binding (jsdom) 6/6, R21/R20/R19/R18 jsdom, the migration-list guards 11o (`availabilityPreferencesPref01`), S9 (`insightsAlignmentSafeguards`), G12 (`myRhythmPreferencesUi`), `myGroupsRequest` (0059 only, additive) and `myGroupsMg2Ui` |
| REL-04 Chromium multi-tab | 1/1 (30/30) |
| REL-04 Next.js app rendering | **12/12 steps**: R5 14/14, habit-log idempotency DB, Activity Operation Home 15/15, R16 15/15, R17 11/11, R18 7/7, R19 retired 7/7, cross-account 11/11, R20 7/7, R21 6/6, **R22 3/3**, **My Groups binding 6/6** |
| Day Constructor acceptance DB | **94/94**, including `myGroupsDb`, `myGroupsCollationDb`, `myGroupsMg2UiDb` and both weekly suites |
| Database migration validation | 12/12 |

The same sweeps also ran on `be9252cb` (R22 + `300acadd`, before `3b6c5ecb`): math-core 282/282, multi-tab 1/1, app rendering 11/11, DB 93/93, migration 12/12. See `local-*-be9252cb/`.

## R22.7 MG-2 integration (owner requirement; #392 merges after #415)

`components/MyGroups.tsx` routes every write through one helper, `groupsRequest`. R22 binds each write to the account captured **when the operation starts**:
- `POST /api/groups`, `PATCH` and `DELETE /api/groups/:id`, and `PUT /api/groups/:id/members` take a binding from `captureAccountBinding()` and are sent with `boundFetch`.
- With no current binding (signing in or out, or an unverified account), the write is **refused before dispatch** with "Your sign-in is changing, so nothing was saved."
- A dispatch that is refused, a request that is aborted, or a completion that arrives after the account changed produces **no UI result**: no saved callback, no error, no reload.
- Reads stay on the global wrapper. Per the owner, AUTH convergence later moves this protection onto the unified session authority, including fencing stale read results.

Verification:
- **`test/rel04MyGroupsBinding.test.ts`** (jsdom, real component and account session): **6/6**. A write carries the originating account; a stale completion shows no result; a stale dispatch is refused with no request. The **negative control** uses the unchanged #415 component, vendored from `3b6c5ecb` and provenance-checked: it sends the write without the account, reports the stale completion, and dispatches with no verified account. A source pin checks that all four write calls pass the binding.
- **`test/rel04MyGroupsBindingChromiumDb.test.ts`** (production build with the My People and My Groups flags on, Chromium, PostgreSQL; the last step of `rel04-next-app-rendering`): **6/6**.
  - Create, add member, rename and delete through the UI each land for the originating account, and all four write methods carry its `X-Aura-Expected-Account`.
  - A create held in flight while another tab announces a different account shows no result, and nothing is written for another account.
  - During another tab's sign-out the write is refused before dispatch: 0 requests, 0 rows.
  - Reads carry the account.
- **Adapted #415 tests:** `myGroupsMg2Ui` 6c allows exactly one plain `fetch` (reads) and one `boundFetch` (writes). `myGroupsMg2UiDb` verifies its session through the real `/api/auth/session` route. Both pass.

**Pending upstream overlaps (recorded; not part of this revision):**
- #416 (LOCATION-01) also changes `PeopleView.tsx`; reconcile again if it lands first.
- MG-3 draft #418 adds a second write helper, `momentsRequest` (`POST /api/moments`, `PATCH`/`DELETE /api/moments/:id`, `PUT /api/moments/:id/participants`), plus migration 0060 and `PeopleView` / `MyGroups` / `ci.yml` overlap. Whichever of #392 and #418 merges second applies the same binding and browser verification.

### R22.5.1 Hosted CI

**Run 46267469169, attempt 1, on head `8930fb15`: 9/9 success.** Vercel and Preview Comments also pass, along with all 11 PR checks. Every job checked out integration `1b57265e` (main `3b6c5ecb` + `8930fb15`), whose tree equals the head tree. Main is unchanged at `3b6c5ecb`.

| Job | Result |
|---|---|
| Ephemeris / panchang (math-core) | success. R22 jsdom 18 passed and My Groups binding 5 passed (the provenance checks skip in the shallow clone and pass locally); R21 21; migration-list guards and My Groups tests pass. |
| REL-04 Next.js app rendering | success. **R22 Chromium 3/3**, **My Groups binding Chromium 6/6** (flagged build, last step), cross-account 11/11, R18 7/7, R15–R21 suites. |
| Day Constructor acceptance DB | success. `myGroupsDb`, `myGroupsMg2UiDb` and both weekly suites pass. |
| REL-04 Chromium multi-tab, Database migration validation, Next.js production build, MCP Server, MCP Server (Node 20), Palmistry G5 | success |

No reruns. Off-repo archive: `~/Desktop/Claude/AuraEvidence/REL-04-R22-CI-46267469169/` (9 job logs, `run.json`, `SHA256SUMS`).

## R22.6 Preserved and carried forward

- **G10 (closed by 39278):** R21 25/25, R20 27/27 and R19 17/17 jsdom, and the R19–R21 browser suites.
- **G11:** R19 W G13 and the 39266 retired probe.
- **Online-first:** the R18 suites.
- **Standalone account isolation:** cross-account 11/11.
- **The REL-05 legacy queue** is untouched.
- **My Groups (`300acadd`) integration:** migration-list guards 11o / S9 / G12 and the My Groups tests (see R22.5).
- **MG-2 (#415) integration requirement, carried forward:** every authenticated MG-2 write (group create, edit, delete and membership replacement) must use `boundFetch(captureAccountBinding(), …)` and refuse stale completions. The global fetch wrapper is request-level protection only and does not replace operation-level session ownership during AUTH R9 convergence. Whichever of #392 and #415 merges second implements this and verifies it in the production browser suite.
- **AUTH convergence (Part A §A7):** unchanged. Combined AUTH + Android isolation and **39243** remain **OPEN**. No merge, deployment, migration or activation. Auto-merge and Auto-fix are off.

## AURA-ANDROID-REL-04 R20 / R21 — Retired Evidence Identity and Conservative Recovery: Focused Verification Handover (39278)

This handover is updated for **R21** (ticket 39277, responding to 39274) in Part A. **Part B** is the unchanged R20 handover (39274), kept for traceability.

# Part A — R21 Conservative Evidence Recovery (39277 → 39278), unchanged

**Responds to:** 39274 (R20 NO-GO: G10 open; the original R19 fingerprint collision independently resolved; G11 regression PASS). **Architecture:** online-first and the single authoritative decision, unchanged. There is no offline creation, no automatic replay and no new queue.

## A1. Revisions

| | Commit |
|---|---|
| Reviewed R20 head (39274) | `e823897e1ef0375c2fa729062248f59468ada82e` (runtime = `0f3b12d3`) |
| **R21 implementation** | `dde6e70a` |
| R21 handover Part A and evidence | `b5e2ca08` |
| Main | `3a5a571207927053f526bc95ec61911b28ceba31` (unchanged; no merge needed) |

Runtime delta: **`apps/web/lib/offlineHabitQueue.ts` only.** No server, API, PostgreSQL schema, IndexedDB schema, service-worker, page or component change.

## A2. Findings, reproduced on unchanged R20

The 39274 manifest verified 39/39. The probes ran unchanged on the `e823897` build against a fresh database.

| 39274 witness | R20 | R21 |
|---|---|---|
| `review-39274-canonical` | both 16,000-level entries canonicalize to `raw:[object Object]` (exit 1) | ported to the explicit outcome as R21 K (the probe calls the test seam expecting a string, so it no longer compiles; every check is kept) |
| `review-39274-deep-permutations` (8 orders) | one item in every order; Save sent in some (exit 1) | **exit 0** |
| `review-39274-deep-evidence` (production Chromium + PostgreSQL) | **FAIL** earlier-entry: fresh-id duplicate; last-entry control OK | **3/3** |
| `review-39274-discard` (4 modes) | damaged-second and damaged-first assert the complete body's exact payload (exit 1) | **exit 0** |

Logs: `docs/android/evidence/rel04-r21/baseline-r20-e823897/` and `…/reviewer-probes-on-r21/`.

## A3. Review of every evidence identity path

The rule throughout: **failure to establish equality never causes distinct evidence to be deduplicated.**

| # | Path | Finding | R21 |
|---|---|---|---|
| 1 | `canonicalContent` (retired entry identity) | It recursed, and on any exception fell back to `raw:` + raw text, or `String(v)` when the raw text was unknown. A deep value exhausted the stack and became `raw:[object Object]` (**39274**). | **Iterative and bounded:** an explicit stack, depth 64, 20,000 nodes, 1 MiB output. It returns `{ok:true, canon}` or `{ok:false, reason}` (`depth` / `nodes` / `size` / `type` / `unknown-raw`). An unparseable value is identified by `raw:` plus its own text only when that text is known and within the size limit. There is no generic string conversion. |
| 2 | Unattributed retired items (`decideOperations`) | They trusted `canon` equality. | Comparable entries work as in R20 (canonical equality inside a fingerprint bucket, ranked by sorted content). An **uncomparable** entry (`canon: null`) is never merged: **every occurrence is its own item**. Each is labelled by what the decision reads from it (intent, sorted candidate ids; small and exactly comparable) and numbered within equal labels, so the decision is the same in every order. Its readable intent is kept, so a matching Save is withheld. |
| 3 | Retired entry payload (`classify`) | `canonicalPayload` (`JSON.stringify`) on a deep identified entry threw. The whole retired read became `unavailable` and blocked unrelated activity. | `boundedPayload`: the payload exists only when canonical content is established; otherwise it is `null` (incomplete). The entry still identifies and fences its request id, and unrelated activity stays usable. |
| 4 | Discard aggregation (`discardOwned`) | Incomplete occurrences (`payload: null`) were excluded from the uniqueness decision, so the remaining complete body was asserted (**39274**). | **Exact only when every occurrence establishes the same complete payload.** "Every occurrence" means retired entries, IndexedDB copies (incomplete or uncomparable) and corrupt records. Otherwise the request-level discard is recorded with payload **unknown (`null`)**. The check is a set plus an incomplete flag, so it is order-independent. Unrelated requests keep their exact payloads. |
| 5 | `discardRecords` (one IndexedDB record) | It names the discarded record's own payload and removes only copies with exactly that payload. Survivors stay as G11 conflicts. | Unchanged; consistent with the rule. |
| 6 | Live IndexedDB payloads (`canonicalPayload` in `decideOperations`) | Unbounded `JSON.stringify`, but records are written by the app from validated, shallow bodies. In real Chromium a 16,000-level record cannot be stored at all: `put` throws `RangeError` in structured clone (R21 Chromium I). A value deep enough to defeat `JSON.stringify` but still storable would make the decision throw. That fails closed: no decision means nothing is dispatchable and Save is refused. | Unchanged; recorded as a residual fail-closed limitation. It never deduplicates. |
| 7 | Intent dedup, live payload sets, structured-id maps, request-id resolution | Compare full values or structured ids, and read top-level fields only. | Unchanged. |

## A4. Verification

**`test/rel04R21ConservativeEvidence.test.ts`** (jsdom; CI math-core): **25/25**. Its R20 fixtures (`test/fixtures/rel04-r20-head`) are provenance-checked against `e823897`.
- **K (canonicalization):**
  - The 39274 canonical checks hold: nested key order, array order, raw separation, string vs null, unicode, distinct content.
  - A 16,000-level value is an explicit `depth` failure, never equal to anything, including itself.
  - Depth below the limit succeeds. Over the depth, node or size limit fails explicitly. An unparseable value with unknown text fails.
  - A 200,000-level value fails at the depth limit without exhausting the stack.
  - Source pin: no `String(v)` and no recursion.
- **W1 (39274 deep permutations):**
  - On vendored R20, every order collapses to one item, and a matching Save is sent in some orders.
  - On R21, all 8 orders keep every deep entry with its intent. Both matching Saves are withheld (0 POSTs, no row), the unrelated Save is confirmed, and bytes and IndexedDB are unchanged. The decision is identical in every order.
- **W2 (39274 discard):**
  - On R20, damaged second and damaged first assert an exact payload.
  - On R21, complete conflict, damaged second and damaged first each give a request-level discard with a `null` payload. Complete identical gives the exact payload. Nothing is sent.
- **S (discard):**
  - A deep (uncomparable) occurrence beside a complete body gives `null`.
  - Complete + identical complete + incomplete, all six orders, gives `null`.
  - An unrelated request in the same array keeps its exact payload, in all six orders.
  - An incomplete IndexedDB copy beside a complete retired body gives `null`.
- **U (uncomparable evidence):**
  - Byte-identical deep entries are **not** deduplicated: two items, and the Save is withheld.
  - A deep and a shallow entry with the same title give two items.
  - Untitled deep entries stay distinct. With a titled deep entry the matching Save is withheld in both orders.
  - A deep **identified** entry keeps the queue readable. Its request is open evidence that is never dispatchable; Retry and the matching Save send nothing; an unrelated Save is confirmed.
- **Negative controls:**
  - **N20** restores a lossy `raw:` + `String(v)` identity: entries merge and a Save is sent.
  - **N21** ignores incomplete occurrences in discard: an exact payload is asserted.
  - **N22** merges uncomparable occurrences by label: one item instead of two.

**`test/rel04R21ConservativeEvidenceChromiumDb.test.ts`** (production build, Chromium, PostgreSQL; CI `rel04-next-app-rendering`): **6/6**. It uses the reviewer's schedule with 16,000-level retired entries. Each case keeps **exactly one** PostgreSQL row, leaves the v2 bytes unchanged, creates no copy and shows every intent, and an unrelated activity still saves.
- **W:** the 39274 pair, both orders.
- **T:** a deep triple, all six orders.
- **U:** byte-identical deep copies, and a shallow + deep copy of the same title.
- **I:** a 16,000-level IndexedDB record cannot be stored (`RangeError`). No automatic POST, and no second row for that activity.

**Adjusted tests (predicates unchanged):**
- `rel04R20EvidenceIdentity`: the collision helper reads the explicit outcome; N17 and N19 are re-pointed at the R21 lines; the source pins read the R21 forms. 27/27.
- `rel04R20EvidenceIdentityChromiumDb`: compiles the limits with the functions. 7/7 in the sweep.
- `rel04R19RetiredEvidence`: N14 re-pointed. 17/17.

**Reviewer probes on R21 (unchanged):**
- 39274 deep-evidence 3/3, deep-permutations exit 0, discard exit 0.
- 39268 content-key 3/3, permutations exit 0.
- 39266 retired 4/4 (G11), retry 4/4, postsubmit 2/2.

## A5. Local and hosted results

See A5.1 for hosted CI.

| Suite (clean tree `dde6e70a`, fresh databases) | Result |
|---|---|
| math-core job sweep | **280/280** (R21 25/25, R20 27/27, R19 17/17, R18 27/27) |
| Chromium multi-tab | 1/1 step (30/30) |
| REL-04 Next.js app rendering | 10/10 steps: R5 14/14, habit-log idempotency DB pass, Activity Operation Home 15/15, R16 15/15, R17 11/11, R18 7/7, R19 retired 7/7, R19 cross-account 11/11, R20 7/7, **R21 6/6** |
| Day Constructor acceptance DB | **91/91** |

### A5.1 Hosted CI

**Run 46246390728, attempt 1, on head `b5e2ca08`: 9/9 success.** Vercel and Preview Comments also pass, along with all 11 PR checks. Every job checked out integration `b12e1df2` (main `3a5a571` + `b5e2ca08`), whose tree equals the head tree.

| Job | Result |
|---|---|
| Ephemeris / panchang (math-core) | success. R21 jsdom 21 passed, R20 23, R19 13. In each, the 4 fixture-provenance checks skip in the shallow clone and pass locally. |
| REL-04 Next.js app rendering | success. **R21 Chromium + PostgreSQL 6/6**, R20 7/7, R19 cross-account 11/11, R18 7/7, plus the R15–R19 suites. |
| Day Constructor acceptance DB | success, including both weekly suites |
| REL-04 Chromium multi-tab, Database migration validation, Next.js production build, MCP Server, MCP Server (Node 20), Palmistry G5 | success |

No reruns. Off-repo archive: `~/Desktop/Claude/AuraEvidence/REL-04-R21-CI-46246390728/` (9 job logs, `run.json`, `SHA256SUMS`).

## A6. Preserved

- **G11:** receipt, refusal and exact or null discard with a surviving retired copy stay open conflicts; 39266 retired 4/4 and R19 W G13 pass.
- **R19 / R20 closures:** the original R19 fingerprint collision and the R20 collision cases pass.
- **Online-first:** zero automatic POSTs, offline refusal, read-only Check again, exact Retry and multi-tab claims.
- **Standalone cross-account isolation:** 11/11.
- **The REL-05 legacy queue** is untouched.

## A7. AUTH R8 convergence (unchanged, OPEN)

Part B §8 stands, with the 39274 ownership split:
- AUTH owns session storage and explicit authenticated transport.
- Android owns the original account binding, operation identity, recovery, online-first dispatch and local account cleanup.

The integration must keep legacy replay disabled and both server-side account guards in place, and must never supply a missing `X-Aura-Expected-Account` on the caller's behalf. Re-run the cross-account, R18 automatic-dispatch and R3 Q8 suites on the combined revision with fresh hosted CI. **Combined AUTH + Android isolation remains OPEN. 39243 remains OPEN.** No merge, deployment, migration or activation. Auto-merge and Auto-fix are off.

# Part B — R20 handover (39274), unchanged

## AURA-ANDROID-REL-04 R20 — Retired Evidence Identity Correction: Focused Verification Handover (39274)

**Ticket:** 39273. **Responds to:** 39268 (R19 NO-GO: G10 open, G11 closed). **Architecture:** online-first and the single authoritative decision, unchanged.

## 1. Revisions

| | Commit |
|---|---|
| Reviewed R19 head (39268) | `9b8fc4c9980971f395e0c191d3f106ae864a9544` (integration `b0011de`) |
| R19 implementation (vendored as the negative control) | `111cd4ef0789f30e50f3036e3a4e160d8eb7a5a5` |
| **R20 implementation** | `0f3b12d3` |
| Housekeeping | the R16 log removal is **in `0f3b12d3`** (the deletions were already staged when it was committed); `a928de1d` holds only the R19 handover's reused-DB correction. Both commit messages are kept as written (no rewrite). |
| R20 handover and evidence | `1751b566` |
| Main | `3a5a571207927053f526bc95ec61911b28ceba31` (unchanged since R19; no merge needed) |

Runtime delta: **`apps/web/lib/offlineHabitQueue.ts` only.** There is no server, API, PostgreSQL schema, IndexedDB schema, service-worker, page or component change.

## 2. Defect (39268 G10), reproduced on unchanged R19

R19 keyed each unattributed retired entry as `retired:<storage key>#<fingerprint>`, where the fingerprint is a 32-bit FNV-1a hash plus the length of the entry's JSON. It inserted the entry into the decision map under that key with no equality check, so the fingerprint acted as identity. Two distinct entries with the same fingerprint therefore overwrote each other: one intent disappeared, and which one depended on array order.

| Witness | R19 (`9b8fc4c` build / vendored `111cd4e`) | R20 |
|---|---|---|
| 39268 browser probe, earlier-entry (`Review jclgtsqbdtkd` committed, colliding `Review sxzufhisgdjn` after it) | **FAIL**: Save sent under a fresh id, 2 rows | **OK** |
| 39268 browser probe, last-entry control | OK | **OK** |
| 39268 permutation probe (both pair orders, six three-entry orders) | **exit 1**: one intent lost in all 8 orders | **exit 0**: all intents kept |
| R20 Chromium W case (same pair, restored client), forward order | sent 1, 2 rows (recorded on the stale R19 build, §6) | 0 sent, 1 row |

Logs: `docs/android/evidence/rel04-r20/baseline-r19-9b8fc4c/`, `…/local-r20/` and `…/reviewer-probes-on-r20/`.

## 3. Review of the discovery and deduplication path

The whole path from retired storage to `decideOperations` was reviewed before the change, along with every other content-keyed structure in the queue library.

| # | Where | Finding | R20 |
|---|---|---|---|
| 1 | Unattributed retired items (`decideOperations`) | The fingerprint was used as identity (the G10 defect). | **Identity = canonical content.** `canonicalContent(v)`: object keys sorted at every depth, arrays in order; an unparseable value is represented by its raw text. The fingerprint (FNV-1a over the canonical content) only selects a bucket. Inside a bucket, entries are the same evidence only when their canonical content is equal. Distinct contents are ranked by sorted canonical order, giving the id `retired:<key>#<fp>.<rank>`. The id depends only on the set of contents, so neither array order nor insertion order changes it. |
| 2 | `QuarantinedSource.payloads` (crid → payload), used by `discardOwned` | One payload per id: the last entry overwrote earlier bodies under the same id. A discard then wrote a marker naming one body although two bodies existed. | `discardOwned` collects **every** entry's own payload from the per-entry evidence. Two bodies under one id give a `null` marker payload; identical bodies keep the exact payload. `payloads` is kept only as a fallback for a source without per-entry evidence. |
| 3 | Attributable operations (`retiredFor(crid)`) | Every entry naming the id is collected as a list, with no deduplication. | No change. |
| 4 | Intent list of an attributable operation (`intents.some(title, activityId)`) | It deduplicates on the complete `RecoveryIntent` value (`activityTitle` + `activityId`), which is exactly what Save matching compares. This is equality, not a hash. | No change. |
| 5 | Live payload sets (`new Set(canonicalPayload(...))`) | Exact string equality of canonical payloads. | No change. |
| 6 | Other maps (claims, dispatches, markers, records) | Keyed by structured ids (`requestKey`, `decisionKey`, `recordId`), not by content. | No change. |

Every distinct intent is now evidence before any recovery, Save, Retry or settlement decision is made. Unattributed evidence still never authorizes dispatch or cleanup (`dispatchPayload: null`, status `unresolved`).

## 4. Verification

**`test/rel04R20EvidenceIdentity.test.ts`** (jsdom; CI math-core): **27/27**.
- **Provenance:** the R19 fixtures (`test/fixtures/rel04-r19-head`) equal `111cd4e`. They are checked when the commit is present and skipped in CI's shallow clone.
- **W (the 39268 witness):**
  - On vendored R19, a colliding intent disappears in every one of the 8 orders, and in some orders a matching Save is **sent** under a fresh id.
  - On R20, all 8 orders keep every intent as its own item. Both matching Saves are withheld (0 POSTs, no row), the unrelated Save is confirmed, and bytes and IndexedDB are unchanged. The decision is identical in every order.
- **C (deliberate collisions under R20's own fingerprint):** `test/rel04R20Collisions.ts` searches the title space deterministically using the library's own `canonicalContent` and `fingerprint`. It finds a colliding pair (found within 129 k candidates) and a colliding triple (8 M scanned). Cases: the pair in both orders, the triple in all six orders, and the pair plus an unrelated entry in all six orders. Every case keeps every distinct intent, withholds every matching Save, confirms the unrelated Save, changes nothing, and is decided identically in every order.
- **D (valid deduplication only on equal canonical content):**
  - Byte-identical entries give one item.
  - The same content with another key order gives one item.
  - The same title with different content gives two items.
  - Identical copies beside a colliding distinct entry give exactly two items in every order.
- **M (fail-closed):**
  - Two incomplete `aura_q4` keys with colliding values: both intents are kept and neither candidate id can be sent (`not-stored`). Neither matching Save is sent, the unrelated Save is confirmed, and storage is untouched by the refusals.
  - Colliding untitled entries stay two items.
- **S (discard):**
  - On R19, two bodies under one id are discarded with one body named (negative control).
  - On R20 the marker payload is `null`; identical bodies keep the exact payload; nothing is sent.
- **Negative controls:**
  - **N17** restores fingerprint-as-identity: an intent disappears and a Save is sent.
  - **N18** ranks by insertion order: the decision differs between orders.
  - **N19** restores the one-payload-per-id map: the discard names a single body.
- Source pins.

**`test/rel04R20EvidenceIdentityChromiumDb.test.ts`** (production build, Chromium, PostgreSQL; CI `rel04-next-app-rendering`): **7/7**. It follows the reviewer's schedule: commit with an unreadable acknowledgement, restore the client without IndexedDB, plant an account-scoped v2 array, then make an ordinary Calendar Save of the matching title. Every case must keep **exactly one** PostgreSQL row, leave the v2 bytes unchanged, create no copy, show every intent, and still let an unrelated activity save.
- **W:** the reviewer's exact pair, both orders. This is the real-path negative control: it failed on the R19 build (§6).
- **C:** the R20-colliding pair (both orders), the triple (all six orders), and the pair plus an unrelated entry (all six orders).
- **D:** identical copies beside a colliding entry (three orders).

**Adjusted tests:** `rel04R19RetiredEvidence` N14 and N16 mutants and its per-entry source pin now point at the R20 lines; its predicates are unchanged. It passes 17/17.

## 5. Preserved guarantees

- **G11** (receipt, refusal, exact and null discard beside a retired copy stays an open conflict) is unchanged; R19 W G13 passes.
- Online-first: zero automatic POSTs, offline refusal, read-only Check again, exact Retry, multi-tab claims.
- Stale-read and discard fencing; the REL-05 legacy queue is untouched.
- Standalone cross-account isolation (`rel04R19CrossAccountReplayChromiumDb`).
- R15–R19 regression suites (§6).

## 6. Local results

Local results are on `a928de1d` (clean tree; PostgreSQL 16 with a fresh database per job, Chromium 151, Node v26.5.0). See §6.1 for hosted CI.

| Suite | Result |
|---|---|
| R20 jsdom | 27/27 |
| R20 Chromium + PostgreSQL | 7/7 |
| R19 jsdom (17 incl. 4 fixture checks) / R18 jsdom | 17/17, 27/27 |
| math-core job sweep | **279/279** |
| Chromium multi-tab job | 1/1 step (30/30) |
| REL-04 Next.js app rendering job | 9/9 steps: R5 rendering 14/14, habit-log idempotency DB pass, Activity Operation Home 15/15, R16 15/15, R17 11/11, R18 7/7, R19 retired 7/7, R19 cross-account 11/11, **R20 7/7** |
| Day Constructor acceptance DB job | **91/91** (fresh database) |
| Reviewer probes on R20 (unchanged) | 39266 retired 4/4, terminal: all three cases refused with 0 POSTs and copies kept (identical to the 39268 R19 result), retry 4/4, postsubmit 2/2; 39268 content-key 3/3 (earlier-entry now OK) |

**Real-path baseline note.** The R20 Chromium suite was first run by mistake with `REL04_SKIP_BUILD=1` against the build left from the R19 baseline. In that run W failed in the forward order (sent 1, 2 rows) and passed in reverse; the C/D cases passed because R20's colliding titles do not collide under R19's fingerprint. After a rebuild on R20, all 7 checks pass. That run's full log was overwritten. The recorded W line is in `baseline-r19-9b8fc4c/README.md`, and the reviewer's unchanged browser probe on the same R19 build is preserved in full.

### 6.1 Hosted CI

**Run 46237659732, attempt 1, on head `1751b566`: 9/9 success.** Vercel and Preview Comments also pass. Every job checked out integration `b630a93` (main `3a5a571` + `1751b566`), whose tree equals the head tree. Main is unchanged at `3a5a571`.

| Job | Result |
|---|---|
| Ephemeris / panchang (math-core) | success. R20 jsdom: 23 checks passed (the 4 fixture-provenance checks skip in the shallow clone and pass locally). R19 jsdom: 13 passed (4 skipped likewise). |
| REL-04 Next.js app rendering | success. **R20 Chromium + PostgreSQL 7/7**, R19 cross-account 11/11, R19 retired 7/7, R18 7/7 and the R15–R17 suites. |
| Day Constructor acceptance DB | success, including both weekly suites |
| REL-04 Chromium multi-tab, Database migration validation, Next.js production build, MCP Server, MCP Server (Node 20), Palmistry G5 | success |

No reruns. Off-repo archive: `~/Desktop/Claude/AuraEvidence/REL-04-R20-CI-46237659732/` (9 job logs, `run.json`, `SHA256SUMS`).

## 7. Repository housekeeping (39268)

- `docs/android/evidence/rel04-r16/integration/local-db-e94a863/` (87 files) and `local-math-core-e94a863/` (273 files) were added by mistake in `9b8fc4c`. They were removed from the branch in `0f3b12d3` (see §1).
  - They are preserved byte-identically off-repo, with a checksum manifest, at `~/Desktop/Claude/AuraEvidence/REL-04-R16-local-e94a863/` (360 files).
  - The R16 manifest (`rel04-r16/SHA256SUMS`) still verifies. No other evidence was removed.
- **Reused-database sweep (R19 §6.1), corrected:**
  - The Day Constructor persistence and `SavedPerson_pkey` failures are attributable to database reuse; 39268 reproduced both.
  - The **recomposition failure's cause is unverified**: it did not recur, and the original log does not record its actual outcome.

## 8. AUTH #407 integration (unchanged, OPEN)

The cross-account conditions in R19 handover §8 stand:
1. Keep #392's side of the Home replay hunk; no app code touches `offline_habit_queue`.
2. Keep `refuseUnboundWrite` / `refuseAccountMismatch` beside I2's session handling, and never add the account header to a request that lacks one.
3. Re-run the cross-account, R18 automatic and R3 Q8 suites on the integrated revision with fresh hosted CI.

**Combined AUTH + Android isolation remains OPEN.**

## 9. Limitations and release conditions

- **39243 stays OPEN:** rollback allowlist, writer-free origin, account-scoped unreadable-v2 recovery, physical Android acceptance.
- No merge, deployment, migration or activation. Auto-merge and Auto-fix are off. Production remains REL-05 `dpl_x9NB8` (`a39f398`).
