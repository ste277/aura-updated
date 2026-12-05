# AURA-PLAN-WRITE-01: Reliable Plan write outcomes (implementation readiness)

- **Date:** 2026-11-30
- **Branch:** `feature/aura-plan-write-01`
  - local only, never pushed, no PR
  - worktree `.claude/worktrees/plan-write-01`
- **Base:** AUTH #407 pinned head `ee9717a8`
  - #407 and Android #392 (`f5a6e211`) are unmodified.
- **Authorization:** no merge, no deployment, no migration and no activation. None was performed.

## Verdict

**IMPLEMENTED ON THE PINNED AUTH CONTRACT. NOT READY FOR INTEGRATION.** Two dependencies are open:

1. The rollback-gated transaction helper must be adopted from AUTH `c27ee670` or later. Until then:
   - move refusals and POST /api/plans in-transaction refusals (409 overlap, scheduling eligibility) stay unattested;
   - they therefore read as UNCONFIRMED;
   - see "Interim behaviour".
2. `REFRESH_FAILED_MESSAGE` (AUTH `c27ee670`) must be adopted for failed reconciliation reads.

## Defects corrected (source: `PLAN_WRITE_OUTCOME_FINDING.md`)

| Defect | Before (`ee9717a8`) | Now |
|---|---|---|
| Status-only certainty | Any non-2xx was a definite failure, in classifyFetchWrite/classifyWrite, the Home executor and every save caller | A definite failure must be a route-ATTESTED rejection (`isAttestedRejection`). Any other non-2xx, no answer, or an unreadable/invalid 2xx is UNCONFIRMED. |
| Unattested Plan routes | No Plan route attested anything | See "Server attestation" below. |
| DELETE fall-through | Any cancel error fell through to a hard delete. A cancel committed with its answer lost could delete the now-CANCELLED plan. | Delete runs only after `PlanNotChangedError` (cancel matched no row). Other errors are an unattested 500. Fault test F covers it. |
| Log route leaked driver errors | Any error became a 400 carrying `err.message` | A refusal is an attested 400 with the same message. Anything else is an unattested 500 with no driver text. |
| Unvalidated records | `mapPlanRow(result.plan)` ran unvalidated. Ask Aura never read the record. | Each operation validates the complete record before any state change (see "Record validation"). |
| Ask Aura PLAN_THIS | `!res.ok` was "error", so the button invited a retry and a possible duplicate plan | The same classification as other saves. An unconfirmed save shows "Not confirmed", is disabled, has a notice and triggers a read-only refresh. |

### Server attestation

Attestation is only on guaranteed non-mutation:

- 401;
- pre-write 400/404 on save, before any idempotency claim is written by this request;
- skip 404/409;
- remove 400, when both conditional statements matched no row;
- log refusals.

The session-outage 503 stays unattested; the AUTH guard pins its form.

### Record validation

Before mapping or applying a record, each operation validates it in full: types **and** documented value invariants.

- status, Panchang window type;
- end > start, and `durationMinutes` within 1 minute of the times;
- score is an integer 0..100; matchLabel is in the documented set;
- loggedAt is present iff LOGGED, skippedAt iff SKIPPED; movedAt never appears on UPCOMING/LOGGED/SKIPPED;
- the event-location pair is complete;
- id matches the request;
- log: `habitLogId === habitLog.id`;
- move: the successor is UPCOMING with `rescheduledFromPlanId` equal to the original.

## Requirements matrix

| Requirement | Where | Evidence |
|---|---|---|
| Reuse AUTH #407 contract | `isAttestedRejection` / `markNotApplied` and the session transport errors. No new attestation, transport, rollback or session code; a draft local rollback helper was reverted. | Source review; `planWriteAttestationDb` C |
| Five outcome classes | `lib/planWriteOutcome.ts` `sendPlanWrite`: not_dispatched, stale, unconfirmed, rejected, confirmed_not_shown, success | `planWriteOutcome.test` (237 checks) |
| Attest only guaranteed non-mutation | Plan routes, as listed under "Server attestation" | `planWriteAttestationDb` A, D, F (80 checks) |
| No attestation after failed/unconfirmed rollback (AUTH review) | Log: a failed ROLLBACK replaces the refusal, giving a 500. Move/POST in-transaction refusals are not attested until AUTH's helper is used. | DB F: synthetic failed ROLLBACK gives an unattested 500 and leaves the DB unchanged. DB D: those refusals are not attested. |
| Validators enforce value invariants (AUTH review) | `isPlanRecord` and the per-operation `accept*` functions | `planWriteOutcome.test`: 29 save, 7 log, 5 skip, 4 remove and 8 move invariant violations, each UNCONFIRMED. DB B: real route records pass. |
| Originating session/account binding | All writes and reconciliations use the operation's bound fetch, applied through session-guarded setters. | Mounted P2: after A→B nothing is delivered and no reconciliation is sent. |
| No stale callbacks / cross-account reloads | Stale outcomes deliver nothing. Reconciliation runs through the originating generation only. | P1, P2, H1 (generation recorded per request) |
| Every reconciliation retains binding, collection refreshes included | Plan tab `reconcilePlans` uses bound `apiFetch`. Home uses the page refresh through the session-keyed tree's `authFetch`. | P1, H1 |
| Failed reconciliation keeps input and the unconfirmed outcome | `reconcilePlans` replaces the list only with a complete valid answer and never touches message, search or selections. Home's refresh keeps the last valid state. | P3 (500, malformed rows, network loss), H1 (refresh fails), findATimeConflict T24 (results still shown) |
| Unattested write errors are not account-mismatch signals | Transport does not inspect statuses. Plan classifies an unattested 401/403 as unconfirmed. | Mounted G1: no sign-out, no new generation, no session re-check, tree mounted |
| Preserve user input | Save/move failures keep the search, results, Goal/person selection and reschedule mode. Home move keeps the picker and time. Ask Aura keeps the action and notice. | T24, hpg5I3, K1 |
| No automatic retry | One request per user action | Matrix "one request only"; P1, H1, K1 |
| Read-only reconciliation | Plan GET /api/plans; Home refresh (GETs); Ask Aura `onPlanLogged` refresh | P1, H1, K1 |
| All operations and entry points | Save (Plan tab, shared helper for Find a Time, Forward Planner, Day Builder, Home opportunity, My Day), Ask Aura PLAN_THIS / SCHEDULE_FORWARD_PLAN, log/skip/bulk skip/remove/move (Plan tab), Done/Skip/Move/bulk skip (Home) | Matrix + mounted + migrated suites |
| Shared classifiers made safe | `classifyFetchWrite` / `classifyWrite` are attestation-aware, as requested by AUTH; Plan was the last caller. | Mounted S1 (corrected finding probe); AUTH R9 32/32 |

## Negative controls (base `ee9717a8`)

- `baseline/probe-ee9717a8.log` is the finding's probe:
  - JSON 502, 504 and 500 gave `confirmed_failure` and Home `FAILED`;
  - a malformed 2xx gave `confirmed_success`.
- `baseline/mounted-reconciliation-on-ee9717a8.log`: the new mounted suite run on the base. **25 of 42 checks fail** there; all pass on this branch.
- DB F: a cancel that committed and then lost its answer used to fall through to a hard delete. It now stays CANCELLED with an unattested 500.

## Interim behaviour on this branch (integration-gated)

Until the AUTH rollback-gated helper is adopted, these real refusals read as UNCONFIRMED ("couldn't confirm"), not as their specific panels:

- move CONFLICT / HAS_LINKED_MOMENT / capacity / ALREADY_MOVED;
- the save 409 overlap ("Save anyway" panel);
- the save scheduling-eligibility codes.

This is safe (never a false "not applied") but degrades UX. Real-route suites that pin those panels fail here on purpose and must pass after integration:

- `homeMoveDb`;
- `hpg5I3HomeSaveDb`, plus any other DB suite listed in "Local test results".

Client-side suites already script the attested form, which is the post-integration contract.

## Integration plan (after #407 independent re-verification and owner go-ahead)

Agreed with the AUTH session on 2026-11-30. #407 stays frozen; PLAN-WRITE-01 carries the export.

1. Rebase or merge onto the verified AUTH head (`c27ee670` or later). The merge-tree check against `c27ee670` is clean.
2. In `lib/db.ts`, extract `rollbackOrDiscard(client, err): Promise<never>` from AUTH's `inReadCommitted` catch and export it. Keep:
   - `TransactionRollbackError`;
   - `errorTag` logging;
   - `release(discard)`.

   `inReadCommitted` then calls it. This is an extraction, not a second implementation.
3. Use it in `logPlannedActivity`, `movePlannedActivity` and POST /api/plans. Then attest:
   - MovePlanError;
   - PlanOverlapRejection;
   - SchedulingEligibilityError.

   Each only after a confirmed ROLLBACK; `TransactionRollbackError` gives an unattested 500. Add fault tests modelled on `authSessionI2TransactionFaultJsdom`.
4. Adopt `REFRESH_FAILED_MESSAGE` for failed reconciliation reads on the Plan tab, Home and Ask Aura.
5. Re-run the full affected suite; `homeMoveDb` and `hpg5I3HomeSaveDb` must pass.
6. Integrate with Android #392 after its own verification. #392 owns boundFetch integration; PLAN-WRITE-01 uses only the operation-bound fetch the components already receive.

## Remaining blockers and notes

- **B1 (integration):** the AUTH rollback helper and `REFRESH_FAILED_MESSAGE` (above).
- **B2 (verification):** no hosted CI. The branch is not pushed, so there is no hosted run; the local runs are below.
- **B3 (process):** new tests are not wired into `.github/workflows/ci.yml` yet; do it at integration. Commands are in each file's header.
- **N1:** `MyDayStoryCard` calls `saveUpcomingPlanFromCandidate` without `fetchImpl` (ambient transport). Pre-existing; #392 owns boundFetch integration.
- **N2:** idempotency keys (`clientRequestId`) for Plan-tab and Ask Aura saves would make a user retry after UNCONFIRMED safe. Not added (behaviour change); recommended follow-up.
- **N3:** a stray empty database `aura_ci` was created by mistake on another session's disposable Postgres (127.0.0.1:55491). Dropping it was blocked; it is left for the owner.
- **N4:** AskAuraView `CREATE_MOMENT` (adjacent, out of scope) keeps `!res.ok` → failure.

## Local test results (2026-11-30, local disposable Postgres 16, migrations applied with `prisma migrate deploy`)

**New suites (all pass)**

| Suite | Result |
|---|---|
| `test/planWriteOutcome.test.ts` (matrix) | 237/237 |
| `test/planWriteAttestationDb.test.ts` (real routes, fault injection, source guard) | 80/80 |
| `test/planWriteReconciliationJsdom.test.ts` (mounted) | 54/54 on this branch; 25 of the first 42 fail on the base |
| `apps/web` `tsc --noEmit` | 0 errors |

**Existing affected suites**

- **Scope:** 186 files reference the changed code. 97 of them are CI steps and were run with the CI commands.
- **Branch:** 91 pass. **Base `ee9717a8`:** 92 pass.
- **Failing on both (environment, identical on base):**
  - `goalAwareRecompositionPresentation`, `homeRecomposition`, `planWithAuraViewLogic`: `.tsx` resolution with the plain CI command locally.
  - `hpg5I2MyDaySaveDb`, `hpg5I3HomeSaveDb`: same environment failure. With the JSX flags they pass on the base (0 failures) and fail on the branch, as shown in the next item.
- **Failing on the branch only, all interim-gated:**
  - `homeMoveDb`: 3 checks (13/49 CONFLICT, 14 HAS_LINKED_MOMENT, 50 ALREADY_MOVED);
  - `hpg5I2MyDaySaveDb`: 4 checks (PLAN_OVERLAP);
  - `hpg5I3HomeSaveDb`: 4 checks (PLAN_OVERLAP).

  Each is a real-route refusal that stays unattested until the AUTH rollback-gated helper is adopted. None is a false success or a lost write.

**Fixtures migrated:** 14 existing suites changed to complete records, attested rejections and FAILED→UNCONFIRMED only where unattested. No check was deleted. These all pass:

- homeSkip, homeMove, missedRecovery, reminderConsistency, missedActivityPresentation;
- skipPlannedActivity, homeIntent1AskAuraHandoff, homeSkipDb;
- authSessionI2R9OperationJsdom, findATimeConflictJsdom, hpg5I2ConflictPanelJsdom, hpg5I3HomeSaveJsdom.

`homeMoveDb` was also migrated; its interim checks are listed under the branch-only failures.

Summaries are in `run-branch-summary.txt` and `run-base-ee9717a8-summary.txt`. Lines marked NOTCI are suites without their own CI step; they were not run by the runner.
