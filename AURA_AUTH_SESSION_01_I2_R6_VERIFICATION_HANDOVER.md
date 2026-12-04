# AURA-AUTH-SESSION-01-I2-R6: session lifecycle boundary correction (39271)

This corrects F5 on draft PR #407 after the 39270 NO-GO. The reviewed revision is R5 head `28132533` (R5 merged with main `3a5a5712`).
- **Unchanged:** F2, which is independently closed, and frozen I1. The 39257 closures, F3, F4 and F6, Option D, the MP-4 integration and migrations 0057 and 0058 are also unchanged.
- **Not added:** no migration and no new offline functionality. The queue architecture belongs to Android #392 R19.

**Disposition.** The 39270 disposition document was not available locally. The three findings were reconstructed from the 39271 requirements and reproduced on unchanged `28132533` before any change was made.

## Reproduced on unchanged R5 (`witness-28132533/`, 22 failures)

1. **Unresolved sign-out.** After a sign-out that could not be confirmed, with the re-check still pending, any view could be opened. Plan, Home and analytics requests were dispatched, and the You settings stayed interactive (N1, N3).
2. **Request dispatch.**
   - `signed_out` was treated as usable, so a fresh request after logout was dispatched (C1). The offline replay then posted while signed out and emptied the queue (S1).
   - After an asynchronous wait, only the generation was rechecked, so a re-verification followed by a new sign-out still dispatched (C2).
   - Requests were dispatched before the first definitive session check, including the replay at mount (C4, S2).
3. **Asynchronous outcomes.**
   - A network rejection was passed through unfenced. A live write whose rejection arrived after logout was queued offline as "pending" (C5, R1).
   - Responses arriving during a pending sign-out were delivered (C7).

The direct queue tests Q1 and Q2 passed on R5. They are kept as regression coverage.

## One lifecycle contract (`apps/web/lib/sessionClient.ts`)

| Lifecycle | When | Authenticated work |
|---|---|---|
| `unverified` | Initially, and after a sign-out the server did not confirm | Held until a definitive session check |
| `active` | A definitive check said signed in | Usable |
| `signing_out` | A sign-out is in flight | Held |
| `signed_out` | Confirmed sign-out, or a definitive "signed out" | Never usable: fenced |

- **Generation:** it advances when a session ends, or when a new one is confirmed after it. Work called in one generation never dispatches or delivers in another.
- **Dispatch:** `createFencedFetch` dispatches only while `active` in its generation. This is rechecked after every wait, in the same synchronous step as the send.
- **Outcomes:** the response, every body read and every rejection are delivered under the same rule.
  - While the sign-out is pending or unverified, the outcome is held.
  - Once the session has ended, it becomes `SessionFencedError`. A late network failure therefore never looks like "offline".
  - Already-dispatched server work is **not** cancelled.
- **Completing a sign-out:** `endSignOut(outcome)` requires the outcome. A missing or non-`signed_out` outcome leaves the session `unverified`, never signed out or verified.
- **Designated paths:** the session check (`fetchSessionBootstrap`) and logout (`signOutDurably`) are the only requests outside the boundary. They are what resolve the lifecycle.
- **Rendering:** `subscribe()` mirrors the lifecycle into page state.

## Home and Plan (`apps/web/app/page.tsx`, `apps/web/components/YouView.tsx`)

- **Navigation:** the only tab setter is locked to `fence.usable`. Plan, People, Ask, Insights, Explore and their sub-views cannot mount, and so cannot dispatch their own requests, until the session is verified. This also covers in-app links, the Android back button and service-worker navigation, which all go through the same setter.
- **You screen:** while not `active` it stays visible but inert. A disabled fieldset plus a capture-phase click and activation-key block covers settings panels, links and keyboard activation. Sign out stays live, and so does the re-check: the bounded retry, whose budget is reset on each failed sign-out.
- **Requests:** every authenticated Home request goes through `authFetch`, including the three loader requests that also keep the R1 ticket fence.
- **Live log write:** a fenced outcome rolls back and is never queued. A genuine network rejection while the session is valid still queues, as before.
- **Offline replay:** unchanged from R5. Because of the contract it now waits for verification, never sends while signed out, and treats a stale outcome as fenced, which keeps the entry. It rewrites the current queue and removes only the records it settled.

## Regression guards

**R1 F5-7, tightened:** it requires `endSignOut(outcome);` in the `finally`, and rejects any argument-free `endSignOut()` in the page. The R1 harness itself now passes its outcome.

**PA-3C D8, tightened:** the four calls must be `authFetch`, and the function contains no direct `fetch(`.

**New guards in R6:**
- **G1:** exactly three raw `fetch` uses in the page: the session check, logout, and the boundary itself. No `window`, `globalThis`, `self` or bracket alias.
- **G2:** the page has no argument-free completion, and the contract type has no optional or default outcome.
- **G3:** the only tab setter is the locked wrapper.
- **G4:** You is locked from the lifecycle.

## Verification

**`test/authSessionI2R6LifecycleJsdom.test.ts`: 36/36.** It mounts the real page and its real child views; the contract units use the real fence. On unchanged R5 it fails 22.
- **C1–C8:** the contract, including the dispatch race after a wait (C2), a fresh request while signed out (C1), late rejection (C5, C6) and argument-free completion (C8).
- **N1–N3:** unverified navigation, Plan dispatch, the You lock, recovery after a re-check, repeated 503s, and recovery through Sign out.
- **S1, S2:** replay while signed out and before the first check.
- **R1, R2:** a late rejection after logout, and the offline-fallback control.
- **Q1, Q2:** concurrent distinct records (a live offline write and another writer) preserved during a replay, and stale outcomes deleting nothing.

**On unchanged R5:** the final test fails 26 checks on a clean `28132533` checkout: 22 behavioural checks and the 4 new guards (`witness-28132533/`).

**Negative controls (`controls/mutations-r6.json`): 16/16 caught, one or more per corrected invariant.**
- **Navigation (N-C1–N-C3):** navigation locked only while signing out; You not locked; the capture block removed.
- **Dispatch (D-C1–D-C3):** `signed_out` treated as usable; no recheck after the wait; initial lifecycle `active`.
- **Outcomes (A-C1, A-C2):** rejection unfenced; response unfenced.
- **Completion (L-C1–L-C3):** an unsafe default in the contract; an argument-free completion in the page, caught by G2 and by R1 F5-7.
- **Bypasses (G-C1–G-C3):** a direct `fetch`, a direct `fetch` against PA-3C D8, and a `window.fetch` alias.
- **Queue (Q-C1, Q-C2):** the replay rewrites from its own snapshot; a stale outcome deletes its entry.

The first control run stalled on L-C2, because a sign-out that never settles hung the test (`run-first-hung.log`). The test now bounds that wait and has a whole-run watchdog, so a hang reports FAIL; all 16 were then rerun. The F2 control F2-C1 is still caught on R6.

**Other suites, local:**
- R5 Home 19/19, R1 client 20/20, PA-3C pass, `tsc` on apps/web clean.
- Math-core CI replay 258/258.
- DB and Day Constructor replay on a freshly migrated database: all pass except the 3 steps hard-wired to CI's `aura_ci` role. The 3 OAuth-database steps pass once that database is migrated locally.

## Home and Plan authenticated paths reviewed

| Path | Boundary |
|---|---|
| Session check, logout | Designated paths; they resolve the lifecycle |
| All Home requests (loader, refreshes, assistant signals, My Day, updates, moments, reminders, preferences, onboarding, timing search, reflection, live log, replay) | `authFetch` |
| Delayed callbacks (timers, focus, visibility, date boundary, `online`, session retry) | Call the loaders above, so `authFetch` |
| Bottom navigation, in-view links, Android back, service-worker navigation | `setActiveTab`, locked unless `active` |
| Plan, People, Ask, Insights, Explore, Timeline, Updates, Chart, Activity, Panchang, Muhurtham, Planner, Palmistry (their own requests) | Mount only while `active`; unmounted after logout |
| You settings (location, reminders, day builder, availability, rhythm, durations), Goals and Captures links, export and calendar links | Inert unless `active`; Sign out stays live |
| Analytics (`trackEvent`) | Fired by navigation, so locked with it |

## Residual items (unchanged)

- **Release blocker:** cross-account offline replay is still open. It is coordinated with Android #392 R19 under the conditions recorded in the R5 handover, and is not assumed to be covered for an AUTH-only release.
- **Cancellation:** dispatched requests are not cancelled server-side.
- **Recorded separately:** CI-DEBT-13 (closed by #413) and Plan Day 87c.
