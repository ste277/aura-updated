# AURA-ANDROID-REL-04 R19 — Complete Retired Evidence Discovery: Focused Verification Handover (39268)

**Ticket:** 39267. **Responds to:** 39266 (R18 NO-GO: G10 / G11 partial, new G12 / G13). **Architecture:** online-first and the single authoritative decision, unchanged.

## 1. Revisions

| | Commit | Tree |
|---|---|---|
| Reviewed R18 head (39266) | `01ac6019497497ec756f51f884627816e9243c65` | `3e8f168` |
| **R19 implementation** | `111cd4ef0789f30e50f3036e3a4e160d8eb7a5a5` | `50ec492` |
| Main | `45e9cca9e1ea01f583313fbf6e5960c8433ad9af` (unchanged since R18; no merge needed) | |

Runtime delta: **`apps/web/lib/offlineHabitQueue.ts` only.** No server, API, PostgreSQL schema, IndexedDB schema, service-worker, page or component change.

## 2. Discovery and aggregation boundary — review

The whole boundary between stored evidence and `decideOperations` was reviewed before any change. It covers IndexedDB records, decision markers, and the retired v2 / aura_q3 / aura_q4 localStorage sources read by `inspectQuarantine`. Places where evidence could be lost or concealed:

| # | Where | Defect | R19 correction |
|---|---|---|---|
| 1 | Retired unattributed evidence | All entries of one storage key shared one projection id (`retired:<key>`); each insertion overwrote the previous intent (39266 **G12**). | One item per entry: `retired:<key>#<fingerprint>` (FNV-1a over the entry's JSON). Identical entries are the same evidence; distinct entries never collide; order is irrelevant. |
| 2 | Terminal branch | A receipt / refusal / discard compared only active IndexedDB copies, so retired copies under the same id were ignored (39266 **G13** and the supplemental refusal / discard findings). | A terminal **fact** accounts only for live copies carrying exactly its payload. Any other surviving copy naming the id keeps the operation an open **conflict**: a live copy with another body, a blocked (damaged / contradictory / incomplete) IndexedDB copy, a retired entry of any format, anything beside a null-payload discard. The fact is retained. |
| 3 | R18 "concealed" path | Blocked IndexedDB copies beside a terminal decision were surfaced by a separate mechanism. | Removed; covered by rule 2 (one rule for every copy type). |
| 4 | Unattributable evidence naming several ids | Treated as represented when **one** candidate id was discovered, so the other ids lost their fence (found by `rel04R5QueueLifecycle` T2 during R19). | Represented only when **every** candidate id is a discovered operation; otherwise it also stays its own item and fences each remaining candidate. |
| 5 | Retired entry metadata | Entries without a resolved id inherited the whole source's candidate list; entries without a readable intent were not evidence items. | Each entry carries its own candidates, intent (or none), payload and fingerprint (`RetiredEvidence`). |
| 6 | Settlement of the claimed record | A definitive refusal of a body whose stored value fails full validation (invalid timestamp) left the claimed record behind as a "damaged" copy; under rule 2 that surviving copy would read as a conflict. | Settlement also removes the record the claim was taken on, only while it still resolves to the same identity (valid or merely damaged, never contradictory), names the same account and carries exactly the claimed payload. |
| 7 | Withheld-operation match | Tie-break among equally recent open operations depended on iteration order. | Deterministic (most recent, then request id). |

Unattributed evidence still never authorizes dispatch or cleanup (`dispatchPayload: null`, status `unresolved`). Every consumer (ordinary Save inside the claiming transaction, Retry, Check again, enqueue recovery, settlement, UI) reads the same `decideOperations` result through `stateForPayload`.

## 3. Witnesses

| Probe (unmodified) | R18 `01ac601` | R19 `111cd4e` |
|---|---|---|
| review-39266-retired: earlier-entry (G12) | **FAIL** — fresh id, 2 rows | **OK** |
| review-39266-retired: last-entry control | OK | **OK** |
| review-39266-retired: terminal-retired (G13) | **FAIL** — fresh id, 2 rows | **OK** |
| review-39266-terminal: refusal / discard-exact / discard-null | fresh submission **confirmed** (duplicate) for all three | fresh submission **refused**, 0 POSTs, for all three |
| review-39266-retry, -postsubmit (R18 guarantees) | OK | **OK** (all checks) |

Logs: `docs/android/evidence/rel04-r19/baseline-r18-01ac601/`, `…/reviewer-probes-on-r19/`.

## 4. Verification

**`test/rel04R19RetiredEvidence.test.ts`** (jsdom; CI math-core): 17/17.
- **W G12**: on R18, with the matching entry first, only the second intent survives and an identical Save is sent under a new id (2 rows); reversed, it is withheld. On R19 both intents are evidence in both orders; the Save is withheld; 0 POSTs; v2 bytes unchanged.
- **W G13**: on R18 a receipt, a validated refusal, an exact-payload discard and a null-payload discard each conceal a surviving retired q3 copy, and a matching fresh submission duplicates. On R19 all four are open conflicts with the fact kept; Retry and the fresh submission send nothing; retired bytes and IndexedDB unchanged.
- **Every candidate fenced**: a contradictory retired entry beside a discard of its key's id — neither id can be queued, nothing is sent.
- Negative controls:
  - **N14** restores the per-key collapse → duplicate.
  - **N15** lets a receipt conceal the retired copy → duplicate.
  - **N16** treats one candidate as representing all → the other id is queued.
- **Generative cross-format matrix: 558/558** combinations. Active state (none / live Alpha / contradictory IndexedDB copy) × marker (none / receipt / refusal / exact discard / null discard / proofless) × retired source (none; v2 arrays of 1–3 entries in **every permutation**; aura_q3; aura_q4; two q3 keys in both insertion orders). Entries: same request same body, same request other body, unattributable matching, unattributable other activity, unrelated identified request, untitled. Oracles:
  - complete discovery (every readable intent represented; distinct unattributed entries stay distinct);
  - unattributed evidence never authorizes;
  - retired / blocked / conflicting evidence never dispatchable;
  - no terminal concealment;
  - a matching ordinary Save is withheld if and only if open matching evidence exists (with an independent oracle);
  - **positive control**: an unrelated activity is always saved normally;
  - explicit Retry sends only the decision's dispatch payload;
  - Check again is read-only;
  - retired bytes are untouched.
- **Order independence: 366 evidence sets**, each decided identically in every array / key order.
- R18 guarantees at the same boundary: no automatic dispatch, the REL-05 legacy queue byte-identical and never sent, unrelated Save available, account isolation (another account's retired array never withholds).

**`test/rel04R19RetiredEvidenceChromiumDb.test.ts`** (production build, Chromium, PostgreSQL; CI `rel04-next-app-rendering`). The reported duplicate schedules must keep **exactly one** committed activity:
- G12, restored client with an account-scoped v2 array: two entries both ways and three entries in all six orders. The matching entry is shown and the Save withheld in every order; 1 row; v2 bytes unchanged.
- G13, a real validated receipt (explicit Retry) followed by a retired q3 copy with another body: conflict shown, Save withheld, 1 row, receipt and retired bytes kept.
- G13, exact-payload discard beside a surviving retired copy: Save withheld, 1 row.
- Positive control in every state: an unrelated activity saves normally (1 request, 1 new row).

**Existing tests adjusted** (only where the new rule applies; no-send / no-deletion / preserved-copy predicates kept):
1. `rel04ActivityOperationContract` C: a null-payload discard beside a copy is refused as an open conflict, not `not-stored:discarded`.
2. `rel04R12QueueConcurrency` N3: the answer settles the claimed payload, but the surviving contradictory copy keeps the operation unresolved (`outcome-unknown`, not `confirmed`); copy preserved, 1 row.
3. `rel04R5QueueLifecycle` T2: the discard cannot conceal the surviving retired entry, so the key's id is refused as a conflict (was `settled`); the value's id stays paused.
4. `rel04R17RecoveryDecision` matrix: null-payload discard + live copy → conflict.
5. `rel04R18OnlineFirst`: the N10 / N11 mutants patch the R19 lines; the generative oracle treats a null-payload discard beside a copy as open.
6. `rel04R18OnlineFirstChromiumDb` two-tab case polls for convergence instead of a fixed 2.5 s wait. 39266 recorded a first local run at 6/7 where the fixed wait ended before the Retry POST (repeat 7/7); that observation is preserved in the reviewer's evidence.

## 5. Preserved R18 guarantees

Zero automatic POSTs (single disabled replay boundary). Offline Save refusal. Read-only Check again. Explicit Retry with exact identity and payload. Multi-tab claims. Account isolation. Stale-read and discard fencing. The REL-05 legacy queue stays untouched. All are exercised again: §4 above, the R18 suites and the reviewer's retry / postsubmit probes.

## 6. CI and local results

Local on `111cd4e` (clean tree; PostgreSQL 16, Chromium 151.0.7922.34, Node v26.5.0):

| Suite | Result |
|---|---|
| math-core job sweep | **278/278** |
| Chromium multi-tab job | 30/30 |
| DB job sweep | 89/91 — the two failures are **CI-DEBT-13** (IST Sunday, 2026-11-29): `goalRhythmWeeklyAcceptanceDb` and `weeklyPlanReviewClientDb` refuse to run on the last day of the local week ("re-run on a non-Sunday"). Both are clock preconditions, unrelated to R19 (neither touches the queue). |
| R19 jsdom | 17/17 (558/558 generative; 366 order-independent sets) |
| R19 Chromium + PostgreSQL | **7/7** |
| R18 / R17 / R16 / R15 browser regressions | 7/7, 11/11, 15/15, 15/15 |
| Reviewer probes (retired, terminal, retry, postsubmit) | all pass |

Logs: `docs/android/evidence/rel04-r19/local-*-111cd4e/`, `local-r19/`, `reviewer-probes-on-r19/`.

Hosted CI: see §6.1.

### 6.1 Integration of main `3a5a571` and hosted CI

**Integration delta.** Main moved from `45e9cca` to `3a5a5712`, which is CI-DEBT-13 #413 ("deterministic weekly acceptance DB tests"; main CI 46223561063 green). The merge `6e23d2f` (parents `0b33602` + `3a5a571`) is clean, with no rebase. The delta is two test files, `goalRhythmWeeklyAcceptanceDb` and `weeklyPlanReviewClientDb` (+184/−38), with **no `apps/` change**. Neither file calls `/api/plans` over HTTP, so no account-binding adjustment is needed. R19 `111cd4e` and `4d51055` are preserved as ancestors, and the runtime is identical to `111cd4e`.

**Local DB job on `6e23d2f`:**
- **91/91 on a freshly migrated database.** Both weekly suites now pass on an IST Sunday.
- A first sweep on the long-reused local database gave 88/91 and is preserved (`integration-3a5a571/local-db-6e23d2f-reused-db-88of91/`). Its three failures were Day Constructor acceptance persistence, manual goal provenance parity (`SavedPerson_pkey` duplicate) and recomposition error propagation.
- All three passed on the fresh database, both individually and in the full sweep. **Correction (R20, 39268):** two of them are attributable to database reuse. 39268 reproduced the Day Constructor fixture-state failure and the fixed-id `SavedPerson_pkey` collision by repeating them on the same database. The recomposition failure (`remainingDayRecompositionErrorPropagationDb`, checks 1 and 2/3) did **not** recur, and the original log does not record the actual outcome. Its cause is **unverified**; it is not claimed to be the reuse limitation.

**Hosted CI: run 46226378885, attempt 1, on head `6e23d2f`: 9/9 success.** Vercel and Preview Comments also pass. Every job checked out integration `74706b9` (main `3a5a571` + `6e23d2f`), whose tree `c94e4b0` equals the head tree.

| Job | Result |
|---|---|
| Math-core (Ephemeris / panchang) | success. R19 jsdom: 13 behavioural checks passed (558/558 generative, 366 order-independent sets). The 4 fixture-equality checks skip in the shallow clone, as in earlier rounds, and pass locally. |
| REL-04 Next.js app rendering | success. R19 retired evidence Chromium 7/7, **R19 cross-account replay 11/11**, R18 7/7 and the earlier suites. |
| REL-04 Chromium multi-tab | success |
| Day Constructor acceptance DB | success. **`goalRhythmWeeklyAcceptanceDb` and `weeklyPlanReviewClientDb` both PASSED** (run at 10:19 IST on Sunday 2026-11-29); no Sunday precondition line. |
| Database migration validation, Next.js production build, MCP Server, MCP Server (Node 20), Palmistry G5 | success |

No reruns were made. The earlier failed runs (46143039406, 46163965630, 46163945253) and their evidence are kept. The off-repo archive is `~/Desktop/Claude/AuraEvidence/REL-04-R19-CI-46226378885/` (9 job logs, `run.json`, `SHA256SUMS`).

## 7. Limitations and release conditions

- A conflicting or unattributed operation is never sent and is not resolved by Check again (read-only). The user can log a separate activity or discard at sign-out. Retired-format entries remain quarantined and discard-only.
- **39243 stays OPEN**: rollback allowlist, writer-free origin, account-scoped unreadable-v2 recovery, physical Android acceptance.
- No merge, deployment, migration or activation. Auto-merge and Auto-fix are off. Production remains REL-05 `dpl_x9NB8` (`a39f398`).

## 8. AUTH #407 coordination — unscoped offline queue, cross-account replay

**Risk, as AUTH I2-R5 records it (owner-approved release blocker):** an entry in the pre-REL-04 unscoped queue (`localStorage['offline_habit_queue']`) carries no account. On `main` and on the I2-R5 head (`b318861a`, local, not pushed), Home's mount-time `syncOfflineLogs` POSTs every entry under whichever session is current. If another account later signs in on the same browser, the first account's entries are written to the second account. I2-R5 hardens session boundaries (`authFetch`, a 401 stops the replay, the current queue is merged) but keeps this replay.

**#392 (R19 `111cd4e`)**: verified by `test/rel04R19CrossAccountReplayChromiumDb.test.ts` (production build, Chromium, PostgreSQL; CI `rel04-next-app-rendering`), **11/11 locally**. The test uses one browser profile: account A leaves an unscoped legacy queue and an A-owned unresolved operation, and then B's session replaces A's with no sign-out.

| Guarantee | Evidence |
|---|---|
| Legacy unscoped entries are never sent under another account | X1: startup, offline→online, visibility and reload send **0** activity requests; no legacy entry reaches PostgreSQL; the array stays byte-identical. P: no app or component code reads the key (comments only). |
| Account switching cannot reassign earlier activity | X1: A's operation is not shown to B and remains A's (same owner, id and body). X2: B's own Save is the only request, bound to B with a fresh id. X3: back on A, the operation is shown again under its original id and nothing is re-sent. |
| Online-first boundary stops automatic replay | P: `replayOfflineQueue` returns `disabled` unless the test-harness flag is set. Also covered by R18 *automatic* and R3 Q8. |
| Server second barrier | X4: under B's session, a legacy body with no account binding (the shape of the main / I2 replay) gets **503** `client_upgrade_required`. The same body bound to A gets **409** `account_mismatch`. No row is written for either account. |
| Oracle sensitivity (negative control) | N: a client that *does* replay the array bound to the **current** account succeeds, and both of A's legacy entries land in B's history. The server cannot tell whose entry it was. The guarantee therefore rests on the client's single disabled dispatch boundary. |

Log: `docs/android/evidence/rel04-r19/cross-account-111cd4e/`.

**Combined AUTH + Android: not verifiable yet.** No integrated revision exists. A trial merge of I2-R5 `b318861a` into `4d51055` was done locally (discarded, nothing committed). Both share the base `45e9cca`, and the merge conflicts in **28 files**:
- the auth routes (logout, session, verify-code);
- `api/habit-logs` and `api/plans`;
- Home (7 hunks), Plan Day, Goals, Captures and Find;
- 17 DB tests.

One Home hunk is exactly this replay: #392 has no replay, and I2 has the hardened `syncOfflineLogs`. **Integration conditions, whichever PR merges second:**
1. Keep #392's side of the Home replay hunk. No app code may POST, rewrite or remove `offline_habit_queue`. I2's F5 replay changes do not carry over. `authFetch` may wrap #392's operation dispatch only if the dispatch keeps its exact owner, id and payload.
2. Keep both server barriers in `api/habit-logs` (and every bound route): `refuseUnboundWrite` before authentication and `refuseAccountMismatch` after it, joined with I2's `getSessionWithUserFromRequest` and its `SESSION_UNAVAILABLE` handling. `authFetch` must not add `X-Aura-Expected-Account` to a request that does not already carry it (the negative control shows a bound replay is accepted).
3. Run this test, the R18 *automatic* case, R3 Q8 and I2's session-boundary suites on the integrated revision, with fresh full hosted CI.

**Release dependency:**
- I2 must not ship on its own while its legacy replay exists, as AUTH already records.
- #392 does not protect an AUTH-only release.
- The combined revision needs its own focused verification.
