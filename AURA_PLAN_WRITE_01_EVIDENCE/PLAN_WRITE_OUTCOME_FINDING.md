# Plan writes: write-outcome finding (not corrected; report only)

Found during the #407 boundary review (2026-11-30). This is the same defect class as the corrected Moments/Groups F1 and F2. Per the owner, Plan write handling is **unchanged**.

## Defects
1. **Status-only certainty.** `classifyFetchWrite` / `classifyWrite` (`apps/web/lib/sessionOperation.tsx`, I2-R9) return `confirmed_failure` for any non-2xx answer. The same is true of the Plan routes' own handlers and of the Home executor (`lib/homeCompletion.ts`, `!res.ok → 'FAILED'`).
   - Gateway and platform errors (500, 502, 503, 504) are therefore presented as definite failures.
   - None of the Plan routes attest non-mutation. `[planId]` DELETE handles **any** error from `cancelPlannedActivity` by trying `deletePlannedActivity`, and answers **400 for any error** from that. Neither result rules out a committed change. Whether a transient cancel failure can reach a hard delete of an UPCOMING plan is not verified here.
2. **Unvalidated records.** Confirmed successes go straight into state via `mapPlanRow(result.plan)`, unvalidated:
   - log, skip, bulk skip and move in `PlanWithAuraView.tsx`;
   - save via `saveUpcomingPlanFromCandidate`;
   - the Ask Aura plan save, which does not read the record at all.

## Affected operations
| Operation | Client | Route |
|---|---|---|
| Log (Done) | PlanWithAuraView `classifyFetchWrite`; Home `createPlanExecutor().complete` | `POST /api/plans/:id/log` |
| Skip, bulk skip | PlanWithAuraView `classifyFetchWrite` (×2); Home executor `.skip` | `POST /api/plans/:id/skip` |
| Remove / cancel | PlanWithAuraView `classifyFetchWrite` | `DELETE /api/plans/:id` |
| Move / reschedule | PlanWithAuraView `handleReschedulePlanViaMove`; Home executor `.move` | `POST /api/plans/:id/move` |
| Save | `saveUpcomingPlanFromCandidate` (Find a Time, Forward Planner); AskAuraView PLAN_THIS | `POST /api/plans` |

Adjacent and out of scope: AskAuraView `CREATE_MOMENT` (`POST /api/aura-moments`) has the same `!res.ok → failure` shape.

## Reproducibility
- **Deterministic, client-only.** `plan-outcome-probe.ts` (log in `plan-outcome-probe.log`) shows:
  - JSON 502, JSON 504 and JSON 500 → `classifyFetchWrite = confirmed_failure` and Home `complete = FAILED`;
  - a malformed 2xx plan row → `confirmed_success` (delivered to `mapPlanRow` unvalidated).
- **In production** this needs a gateway or platform error, or a route failure, after the server may already have committed. For example: a Vercel function timeout or 502 after the database write, or a Neon connection drop during the response.
- A **network loss** or **session end** is already classified correctly as unconfirmed (I2-R9).

## Potential user impact
- **Wrong certainty in the message.**
  - Log and skip say "Unable to log/skip this activity. Please check your connection and try again."
  - Move says "Unable to reschedule…".
  - The server may in fact have logged, skipped or moved the plan.
- **Duplicates on retry.** "Try again" invites a second attempt:
  - log and skip are idempotent server-side, so the impact is mainly wrong messaging;
  - a retried **save** can create a **duplicate plan**, unless the caller sent a `clientRequestId`;
  - a retried **move** after a committed move fails or moves the successor.
- **Remove.** Remove says nothing specific on a confirmed failure, so the plan stays shown while it may already be cancelled. It reconciles on the next Home refresh.
- **Malformed records.** A malformed success record could put an invalid plan row in local state until the next refresh. A crash is possible where `mapPlanRow` dereferences missing fields.
- **Severity: moderate.** It needs an infrastructure-side failure, causes no data loss, and the worst case is a duplicate plan or a misleading failure message.

## Suggested correction (not started)
1. Attest the documented Plan rejections with the same `markNotApplied` contract.
2. Make `classifyFetchWrite` / `classifyWrite` and the Home executor use `isAttestedRejection`.
3. Add a complete plan-row validator before `mapPlanRow`.
4. Cover all of it with a mounted matrix.

This needs its own ticket. It touches `app/api/plans/route.ts` (474 lines) and the Home completion flows.
