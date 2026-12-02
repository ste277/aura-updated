# AURA-AUTH-SESSION-01-I2-R5: sign-in deadline and Home sign-out fencing (39269)

This corrects the two remaining 39248 findings, F2 and F5, on PR #407 (reviewed head `e45317e`, integration `166546a1`, base `45e9cca9`).
- **Unchanged:** the 39257 closures, F3, F4, F6, Option D, migrations 0057 and 0058, and the MP-4 integration.
- **Not added:** no migration, no new offline functionality, no change to the queue architecture (Android PR #392 owns that).

## F2: COMMIT acknowledgement deadline (`apps/web/lib/authSessionStore.ts`)

**Reproduced on unchanged `e45317e`.** A COMMIT acknowledgement that arrived after the absolute deadline, while the deadline timer was still pending, was classified `committed` and received a `CommitAuthorization`. The sign-in path withheld the cookie only because the later read-back then hit the deadline, and it returned the connection to the pool instead of discarding it.

**Correction.**
- `commitAuthSessionTransaction` records the absolute instant the COMMIT must be acknowledged by (`startedAt + commitWaitMs`, the same shared deadline).
- After the acknowledgement and before creating the authorization, it rechecks that instant: `!(clock.now() < commitDeadlineAt)` → `ambiguous` / `deadline`.
- On that outcome the existing ambiguous path applies: the raw id is destroyed, no authorization is created, the caller discards the connection and no session or cookie is issued.

**Unchanged:** the shared deadline across checkout, transaction, COMMIT and read-back; the transaction binding; single-use release; the in-budget behaviour.

## F5: Home sign-out fencing (`apps/web/lib/sessionClient.ts`, `apps/web/app/page.tsx`)

**Reproduced on unchanged `e45317e`, on the actual mounted Home page.**
1. **Stale refresh after logout:** a post-completion refresh whose responses arrived after a successful logout wrote stale plans, My Day and updates into Home state.
2. **Replay during pending logout:** the offline replay started `POST /api/habit-logs` while logout was pending, then deleted the queue.

**Correction: one session boundary for every authenticated Home request.**
- **Lifecycle:** the existing fence gains a session lifecycle (`active`, `signing_out`, `unverified`, `signed_out`) and a generation that advances only when the session ends: a confirmed logout or a definitive "signed out".
- **`createFencedFetch`:** binds each request to the generation at call time.
  - The request does not start while a sign-out is pending or unverified; it waits and sends nothing.
  - It is never sent if the session ended meanwhile.
  - If a response or body arrives after the session ended, the result is discarded (`SessionFencedError`).
  - Already-dispatched server work is **not** cancelled; only its result is dropped.
- **`page.tsx` coverage:** all 18 authenticated request sites plus the post-completion refresh use it. The session bootstrap and logout stay direct; the R1 ticket fence in `loadUserDataAndLogs` is unchanged.
- **Failed logout:** signed-in state and the one bounded logout retry are kept. The session stays `unverified` until a definitive re-check; if that re-check is unavailable (503), the existing bounded session retry also covers this case.
- **Offline replay:**
  - It stops at the boundary, and on a 401, keeping every unsent item.
  - It rewrites the **current** queue and removes only the items it settled (it no longer overwrites items added meanwhile).
  - Nothing is deleted or reassigned.
- **Live log write:** if the session ends around it, it is rolled back and never queued.
- **Navigation:** while a sign-out is pending, no other view can be opened, so no child component can start a write.
- **Review:** the table below lists every path.

## Verification

**F2: `test/authSessionI2R5Db.test.ts`** (real PostgreSQL, CI DB job), **12/12**; 3 failures on `e45317e`. The clock's timers never fire, and its time jumps past the deadline exactly when the COMMIT reply arrives. Covered: the primitive (Y1), the sign-in path with connection discard (Y2), and in-budget controls with single-use release (Y3).

**F5: `test/authSessionI2R5HomeJsdom.test.ts`** mounts the **real** `app/page.tsx` and its real children against a scripted network, **19/19**; 9 failures on `e45317e`.
- **H1:** post-completion refresh responses arriving after logout.
- **H2:** offline replay while logout is pending, and after it succeeds.
- **H3:** failed logout (503, one retry); replay resumes only after the re-check confirms the session.
- **H4:** failed logout with an unavailable re-check, then recovery.
- **H5:** a successful logout clears state.
- **H6:** navigation is locked while sign-out is pending.

**Negative controls:** 6/6 caught (`controls/mutations-r5.json`), and the 17 R4 controls rerun on R5, 17/17.
- F2-C1 restores the race.
- F5-C1 and F5-C2 restore the two reported defects.
- F5-C3 resumes immediately after a failed logout.
- F5-C4 makes logout not end the generation.
- F5-C5 removes the navigation lock.

**Source guards widened, intent unchanged:**
- R1 F5-7 accepts `endSignOut(outcome)`.
- PA-3C D8 accepts the four calls through `authFetch` (same endpoints).

**Plan Day 87c (recorded separately, not weakened).** `planDayWiring` 87c fails identically on main `45e9cca9`, on `e45317e` and on R5. Since #281, `PlanDayClient.tsx` has a comment naming `EditProposedItemTimeModal.tsx`, and the `/Modal|Drawer|Dialog/` check matches it. The suite is not in CI.

## Home authenticated async paths reviewed

| Path | Boundary |
|---|---|
| Session bootstrap / logout | Direct (they define the boundary). Bootstrap result → `confirmSignedIn` / `confirmSignedOut`. |
| `loadUserDataAndLogs` logs / habits / plans | R1 ticket fence (unchanged) |
| Post-completion refresh (`refreshAfterHomeCompletion`) | `authFetch` |
| Daily assistant signals, guidance, goal rhythm, updates, My Day | `authFetch` |
| Delayed callbacks (briefing refresh timer, clock-skew retry, session retry, focus / visibility / date-boundary refreshes) | Call the loaders above → `authFetch` |
| Moment seen, reminders seen, reminder prefs, day-builder prefs, onboarding PATCH, timing search, reflection + insights | `authFetch` |
| Live activity log POST | `authFetch`; when fenced, rolled back, never queued |
| Offline replay (mount, `online`) | `authFetch` + stop at boundary / 401 + merge with the current queue |
| Child-view own requests (HomeDashboard, Plan, People, Ask) | Views are mounted per tab; sign-out happens on You (no requests) and navigation is locked while pending; every view unmounts after logout. Their callbacks into Home (`onPlanCompleted`, `onMyDayChanged`) go through the boundary. |

## Release blocker (owner decision, 39269 follow-up)

**Offline queue cross-account replay: RELEASE BLOCKER for I2, open.**
- **Problem:** a queued offline item carries no account. If a different account later signs in on the same browser, the mount-time replay sends the earlier account's items under the new session.
- **Status:** the behaviour pre-dates I2 and R5 does not change it (no unrelated corrections in R5).
- **Resolution:** to be coordinated with Android #392 (online-first). The #392 correction is **not** assumed to protect an AUTH-only release. The web queue must be resolved or explicitly re-dispositioned before I2 ships.
- **#392 coordination (reported by the Android session, not verified here):** #392 R19 disables automatic replay and adds server refusals: an unbound body gets `503 client_upgrade_required` and an account mismatch gets `409 account_mismatch`. It is tested by `rel04R19CrossAccountReplayChromiumDb`. A trial merge with R5 conflicts in 28 files, including the Home replay hunk. Conditions for whichever PR merges second:
  1. Take #392's Home replay side; no app code POSTs, rewrites or removes `offline_habit_queue`.
  2. Keep `refuseUnboundWrite` and `refuseAccountMismatch` in `api/habit-logs` together with the I2 session lookup and `SESSION_UNAVAILABLE`, and `authFetch` adds no `X-Aura-Expected-Account` header.
  3. Run the R19 test, R18 automatic and R3 Q8 on the integrated revision with fresh hosted CI.

## Recorded separately (not changed in R5)

- **CI-DEBT-13:** two Day Constructor DB suites fail their weekly precondition on IST Sundays. Hosted CI for R5 is run outside that window.
- **Plan Day 87c:** see Verification above; not weakened.
- **Cancellation:** dispatched requests are not cancelled server-side.
