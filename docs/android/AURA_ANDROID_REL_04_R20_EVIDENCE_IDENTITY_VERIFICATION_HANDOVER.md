# AURA-ANDROID-REL-04 R20 — Retired Evidence Identity Correction: Focused Verification Handover (39274)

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
