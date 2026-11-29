# AURA-AUTH-SESSION-01-I2-R9: session operation ownership (39280)

This round follows the 39279 NO-GO, in which F5 remained open.
- **Kept from R8:** the session store, the explicit transport and the generation-keyed tree. R9 adds no second authority and no global patch.
- **Integrated:** main `300acadd` (My Groups #414, migration 0059).
- **Unchanged:** F2, frozen I1 and every earlier closed finding. The R8 section below still describes the base architecture.

## 39279 reproduced on unchanged R8, then replayed on R9

The 39279 manifest verifies 75/75. Every witness was reproduced on the pinned trees (R6 `8265e9b9`, R8 `b21d22a`). All ten reproduction logs are identical to the reviewer's (`witness-r8-9e5a4008/`).

| Witness | R8 | R9 |
|---|---|---|
| Stale ownerless verification (independent stub) | `signed_out` generation 1 → `active` generation 2 | Stays `signed_out` generation 1 |
| Promise consumer (independent stub) | Response and `TypeError` reach a raw consumer in `signed_out` | Unchanged for a **raw** consumer, as designed (see below). Every effect is refused at its own point (C1–C4). |
| 39272 dispatch and outcomes probes | Correct | Correct |
| W3 and W4 (adapted mounted harness) | 3/3 | 3/3 |
| W6: Plan bulk skip across A → B (new mounted witness) | A's item 2 sent under B | Never sent |
| W7: an unknown bulk-skip outcome | Tallied `failed: 1` | `unconfirmed: 1` |
| W8: a confirmed Home write whose body settles after logout | Raw `SessionOutcomeUnconfirmedError` | "Logged. You were signed out before Aura could show it." |
| W9: deferred telemetry after logout (raw `trackEvent`) | Sent in `signed_out` | The raw helper still would. Home can no longer use it (G4). The operation path (C3) sends nothing. |

**Why raw consumers are unchanged.** As the ticket requires, the Promise-consumer gap is closed at the point of effect, not by more checks before the Promise resolves. A raw consumer can still *observe* a value, but in Home it cannot *act* on it: every request, state change, storage or queue write, navigation, telemetry event and outcome goes through the tree's operation, and the AST guards make that mandatory.

## Changes

- **Verification ownership** (`sessionStore.ts`):
  - `beginVerification()` and `completeVerification(ticket, answer)` bind each check to the epoch, generation and sequence it started in.
  - A logout invalidates every earlier check. A superseded or out-of-order answer never applies, and an old check cannot reactivate a signed-out session.
  - Home's loader and the ownerless verifier both use the tickets. Failed-logout recovery and a later sign-in still work.
- **Operation ownership** (`sessionOperation.tsx`, new): one operation per session-keyed tree, provided through React context and bound to its *originating* generation. It offers:
  - `fetch` and `request`, which never re-acquire a newer session;
  - `useSessionState`, a guarded setter;
  - `run` for storage and queue writes;
  - `navigate` and `openWindow`;
  - `track` for authenticated telemetry;
  - `deliver` for user-facing outcomes.

  Each is checked synchronously at the effect itself.
- **Transport** (`apiTransport.ts`):
  - `forGeneration(g)` binds requests to a given generation.
  - The ambient form is renamed `ambientApiFetch`, for standalone pages and helper defaults only.
- **Migration:**
  - The Home page and the authenticated components in its tree use the operation (`useSessionFetch`, `useSessionOperation`, `useSessionState`).
  - 15 helpers take an explicit fetch, and every Home caller passes its bound one (G8).
  - All Home telemetry and navigation goes through the operation.
- **Write outcomes:**
  - Plan's log, remove, skip, bulk skip, save and reschedule are classified as never sent, unconfirmed, confirmed success or confirmed failure.
  - An unconfirmed write is never reported as failed, and is not retried automatically.
  - Bulk skip ends once its session is no longer current; remaining items are "not sent".
  - Home's body read for a confirmed write is classified.
- **AST guards** (`authSessionI2R9OperationJsdom` G1–G8) over the 225 Home modules:
  - G1: raw `fetch` only on the designated paths.
  - G2: no fetch aliases or `.fetch` reassignment.
  - G3: no ambient transport, whether imported, `require`d or reached by property access.
  - G4: telemetry only through the operation.
  - G5: navigation only through the operation.
  - G6: no plain `useState` in authenticated components.
  - G7: session changes only through `completeVerification`.
  - G8: every helper call passes its bound fetch.

## Main 300acadd integration (merge `981f72fc`)

- **Schema:** the union of both sides' models and relations. Valid, with no line lost from either side.
- **0057:** byte-identical (sha256 `5c258600…`).
- **Guards 11o, S9, G12:** allow 0054–0059, including 0057 and 0059.
- **`/api/groups` routes:** moved to the I2 database-backed session (awaited, 503 on outage). The My Groups DB tests use v2 test sessions.

## Verification

- **R9 suite:** 32/32. It covers:
  - V1–V5: verification ownership, including the 39279 witness;
  - C1–C4: actual Promise consumers, with logout between settlement and consumer;
  - O1–O4: multi-step operations across A → B, after awaits, timers and callbacks, plus an ambient-transport control;
  - M1 and M2: mounted Home and Plan across A → B;
  - W1–W6: write outcomes;
  - G1–G8: the AST guards.
- **Earlier suites:** R8 37/37, R6 36/36, R5 19/19, R1 20/20, client 12/12. F2-C1 is still caught.
- **Negative controls:** 17/17 (`controls/mutations-r9.json`).
  - The first run caught 13 of 16 (kept).
  - The bulk-skip control was redundant with the operation binding, so it now removes both layers, with a separate sequence control (C7b, O4).
  - G3 and G6 were extended to catch `require`, property-access and `React.useState` bypasses.
- **Local CI replay:**
  - Math-core: all steps pass.
  - DB and Day Constructor on fresh UTF-8 databases: all pass except the 3 steps hard-wired to CI's `aura_ci` role. My Groups needs a UTF-8 database, as CI's is.
- **Adapted checks:** 12 existing checks that pinned R8 source shapes now require the R9 form, with their intent unchanged.

## Still open

- **Combined AUTH + Android isolation: OPEN (release blocker).** It converges with the independently accepted Android revision (R21, 39277) under the convergence section below, preserving expected-account checks, disabled automatic legacy replay and account-bound explicit operations.
- **Cancellation:** server operations already dispatched are not cancelled.

---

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
