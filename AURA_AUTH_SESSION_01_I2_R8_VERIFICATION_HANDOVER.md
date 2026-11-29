# AURA-AUTH-SESSION-01-I2-R8: unified client session architecture (39276)

This implements the 39275 architecture, which is approved, on draft PR #407. The base is R6 `8265e9b9` on main `3a5a5712`.
- **F5:** this round is the F5 correction. F2, frozen I1 and every earlier closed finding are unchanged.
- **Not changed:** no server session architecture, MCP consent, migration or credential change.
- **Android:** R20 (39273) continues on its own track. #392 merges first. Convergence comes after that and is **not** in this round (see the last section).

## Architecture

| Part | File | Contract |
|---|---|---|
| Session store, one per tab | `lib/sessionStore.ts` (new) | Lifecycle `unverified / active / signing_out / signed_out` and its generation. Transitions are synchronous and notify listeners synchronously. The generation's `AbortSignal` fires when the generation ends. `runIfCurrent(generation, effect)` guards effects outside React. Home owns verification; ownerless pages verify once through the designated session check. The R1 refresh tickets are unchanged. |
| Authenticated transport | `lib/apiTransport.ts` (new) | Explicit `apiFetch` and `apiRequest`; never installed on `window.fetch`. The final authorization and the `fetch` call are **one synchronous step**: inline, or inside the store's own transition listener. There is no `await` anywhere in the dispatch and delivery path. The response, every body read and every rejection are classified in the settle callback by the same synchronous check. |
| Outcome classes | `apiTransport.ts` | `not_dispatched` (never sent); `unconfirmed` (sent, outcome withheld or unknown, so the server may have committed it); `response` (a definitive answer: 2xx is confirmed success, anything else confirmed failure). In fetch form these are `SessionNotDispatchedError`, `SessionOutcomeUnconfirmedError`, a `Response`, or the original network error while the session is still current. |
| Session-scoped tree | `app/page.tsx` | `DashboardPage` is a shell: `<HomeApp key={generation} />`. When a session ends, the whole authenticated tree unmounts, taking its effects, timers, debounces, dialogs and child requests with it. A failed logout keeps the generation, so the signed-in presentation stays while requests are held. |
| Write outcomes | `app/page.tsx` | Never sent: rolled back, "not logged". Sent but unconfirmed: "It may have been logged", with no rollback claim and no queue write. Offline-queue writes and rewrites run only inside `runIfCurrent`. |
| Compatibility | `lib/sessionClient.ts` | `fetchSessionBootstrap` and `signOutDurably` are unchanged (the designated paths). `createAuthFence` and `createFencedFetch` now map to a new store and transport, which keeps the 39272 probes and the R1, R5 and R6 tests runnable. |

**Migration:** all Home-reachable call sites from the 39275 inventory are migrated (`inventory-reconciliation.txt`): 91 = 85 migrated + 4 designated or public + 2 that were not calls.
- **Designated or public:** the session check and logout in `page.tsx`; sign-in (`LoginScreen`); telemetry (`trackEvent`).
- **Not calls:** the old boundary's own fetch was removed; `findTimeErrors` mentions fetch only in a comment.
- **No new module** in the 224-module Home graph has a raw fetch.

**Kept as UX:** the R6 navigation lock and the inert You screen. Enforcement no longer depends on them.

## The four 39272 witnesses on R8

| 39272 witness | Unchanged R6 | R8 |
|---|---|---|
| `dispatch.ts` (verbatim) | Dispatched in `signing_out` | Dispatched only in `active`; the outcome after the confirmed sign-out is unconfirmed |
| `outcomes.ts` (verbatim) | Response and `TypeError` delivered after `signed_out` | Each delivered only to the re-verified session, before the probe's queued sign-out runs; never after `signed_out` |
| W3: a mounted Location Picker with its debounce pending | Search sent during sign-out | Nothing sent |
| W4: a server-committed write that was fenced | "not logged" | "It may have been logged" |

**Correction to my own 39275 criterion:** acceptance criterion 2 said the outcomes probe must never yield a response or `TypeError`. In that probe the failed sign-out is re-verified, so the session is legitimately current when delivery happens. The correct invariant, which these tests enforce, is "never delivered while not usable, or after the generation ended".

## Verification

**`test/authSessionI2R8TransportJsdom.test.ts`: 37/37.** It uses the real store, the real transport and the mounted Home page.
- **Hostile scheduling:** transitions injected at 0–12 microtask offsets.
  - D1, D2: dispatch, including the race against re-verification (26 schedules).
  - D3: delivery, with session end and reply in both orders (49 schedules).
  - D4: body consumption.
  - D5: late rejection.
  - D6: abort.
  - D7: ownerless verification.
  - D8: the generation boundary between sessions N and N+1.
- **Mounted page:**
  - M1: live write against a confirmed logout, in 4 settle orders.
  - M2: an already-mounted child's held request plus a pending debounce.
  - M3: account A to B in the same page; A's delayed responses and debounced callback never reach B.
  - M4: a failed logout keeps the tree.
- **Guards:**
  - G1: no raw fetch in the Home graph outside the designated paths.
  - G2: no aliases.
  - G3: no `fetch` reassignment. The one exception is the pre-existing Palm G5-I1 MediaPipe cross-origin guard, which passes same-origin requests through.
  - G4: the keyed shell.
  - G5: queue writes only inside `runIfCurrent`.
  - G6: no `await` or `async` in the transport core.

**Negative controls (`controls/mutations-r8.json`): 14/14.**
- They reintroduce the await gap, remove the delivery check or the body guard, add a raw fetch in the mounted child (G1 and the W3 witness), remove the tree key, report "not logged" for a write that is only unconfirmed, unbind the queue write, stop the abort, hold forever without an owner, add a `window.fetch` alias, bump the generation on a failed logout, ignore the generation, and unlock navigation.
- The first run caught 13 of 14 (`run-first-13of14.log`): D3 could not see a missing delivery check because the reply always settled first. D3 now covers both orders, and all 14 are caught. F2-C1 is still caught.

**Earlier suites:** R6 36/36, R5 19/19, R1 20/20, client 12/12, `tsc` clean.

**Existing tests adapted to the transport, keeping their intent:**
- 23 component tests that mount authenticated views directly now call `verifyClientSessionForTests()` (`test/clientSessionTestSupport.ts`), standing in for Home's verification.
- 6 structural checks now require `apiFetch(` with no raw `fetch(` (AskAura 7c, weekly review 14, Home Move 42, missed-activity 12 and HPG4-2, onboarding A1). The two "never calls fetch" negatives now also reject `apiFetch(`.

**Local CI replay:**
- Math-core 259/259 (`local/ci-replay-math-core-*`).
- DB and Day Constructor jobs on a fresh database: 105/108. The 3 failures are the steps hard-wired to CI's `aura_ci` role.
- The 52 steps of the 51 affected test files pass on a fresh database.

## Residual and convergence (next, after Android #392 merges)

- **Combined cross-account isolation is still an open release blocker.** The legacy unscoped offline queue can still replay A's items under B on the same browser. That belongs to the Android queue. R8 does not change it and duplicates no queue.
- **Convergence:** merge main with #392, then move `accountSession.ts`, `accountBoundFetch.ts` (remove its global `window.fetch` wrapper and keep its account binding as transport hooks), `signOut.ts` and `AccountScoped` onto this store and transport, against R20's actual code.
- **Then:** the combined A to B browser verification. Final combined readiness is declared only after that.
- **Cancellation:** server-side operations already dispatched are not cancelled. The client aborts only its own request.
