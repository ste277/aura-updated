# AURA-MCP-STG-03-FIX-01: OAuth browser compatibility (F-3, F-1)

- **Base:** `main` f65d2ae1.
- **Scope:** code and tests only. No deployment, staging change, access window, environment change, secrets, migrations or new MCP capabilities.

## F-3: consent submission in real browsers
- **Cause (STG-03):** consent pages were served with `Referrer-Policy: no-referrer`. Under the Fetch standard a browser then sends `Origin: null` on the consent form POST, so the strict Origin check refused every real consent (403).
- **Fix** (`authorizationServer.ts`):
  - consent and interaction pages now send `Referrer-Policy: same-origin`. The browser sends the real Origin (and Referer) only to Aura's own origin, and **no Referer to any other origin**, the client callback included;
  - the Origin check is now **exact**: `Origin` must equal the issuer, so a missing, `null` or foreign Origin is refused before the body is read. Previously a missing Origin was let through.
  - CSRF, session binding, account-switch reset, consent finalization and interaction binding are unchanged.
- **Tests:**
  - **New real-browser test `test/mcpOAuthConsentChromium.test.ts` (15 checks)** runs in CI in the Chromium job. Playwright Chromium submits the actual form and the test never sets Origin. It covers: success (browser Origin = issuer, code + `iss`, no Referer at the cross-origin callback, PKCE token), deny, foreign-origin 403, null-origin 403 (a no-referrer document), expired interaction, and replay (no second code).
  - `mcpOAuthLocal`: the two CSRF checks now send the issuer Origin, so they keep testing CSRF itself. New checks cover a missing Origin (403), `Origin: null` (403), and the `same-origin` policy header.
- **Negative control:** against the original `authorizationServer.ts`, the browser test fails 10 of 15 checks. The real browser sent `Origin: "null"` and got 403, with no code and no token.

## F-1: signing-key compatibility
- **Cause (STG-02):** oidc-provider defaults every client's ID-token algorithm to RS256. A JWKS without an RS256 key (EC-only, PS256-only) passed the per-key checks and the readiness preflight, but then every client was refused with `invalid_client_metadata`.
- **Fix:**
  - `validateSigningJwks` requires **at least one RS256 key**. It is used by `loadOAuthKeysFromEnv` and by readiness, so the `staging_remote` gate also refuses such a set.
  - `createAuraOAuthServer` refuses such key material at construction.
  - Rotation and mixed sets that include RS256 stay valid. No algorithms were added, and the staging RSA key is unaffected.
- **Tests:** new `test/mcpStg03Fix01.test.ts` (14 checks). Covers EC-only, PS256-only and PS256+ES256 refused; RS256 and mixed sets accepted; ES384/EdDSA still refused; the loader, readiness (no key material echoed) and construction; and a mixed set authorizing a real client.
- **Negative control:** against the original code, 6 of 14 checks fail.

## Results (local, Node 26.5)
| Suite | Result |
|---|---|
| mcpRemoteTransport | 69/69 |
| mcpOAuthLocal | **122/122** (+3) |
| mcpOAuthSecurityRegression | 34/34 |
| mcpOAuthI2b | 116/116 |
| mcpOAuthStagingBlockers | 52/52 |
| mcpOAuthS8 | 60/60 |
| mcpOAuthS10 | 137/137 |
| mcpOAuthS11 | 33/33 |
| mcpOAuthS12 | 86/86 |
| mcpStg01 | 176/176 |
| **mcpStg03Fix01 (new)** | **14/14** |
| **mcpOAuthConsentChromium (new)** | **15/15** |
| `tsc` (apps/web) | 0 errors |
| `next build` and `check-standalone-oauth.js` | 6/6 scenarios. The bundle scan finds no authorization-server code (Production exclusion intact) |

**Mutation:** restoring only the old lenient check (missing Origin allowed) is caught by `mcpOAuthLocal`: the request returns 303 instead of 403.

## Not in this PR
- Staging redeploy and the STG-03 re-run, which need separate authorization.
- **STG-03 stays BLOCKED** until the corrected deployment passes live validation. STG-04 stays on HOLD.
- Staging test accounts A and B are retained.

## Independent review (head 5ad9e7db)
- **Reviewer:** a fresh Claude subagent, not human or non-Anthropic. It read the code and ran the tests itself, including the Chromium test 6 times and the negative control (10/15 FAIL on base).
- **Verdict: GO for a disabled merge.** No P0, P1 or P2 findings.

| Area | Verdict |
|---|---|
| F-3 correctness and safety | PASS with notes. Real Origin under `same-origin`, per Fetch; no Referer leak along the redirect chain; CSRF, session, account-switch and uid binding unchanged |
| Every state-changing POST covered | PASS. One check covers `/confirm` and `/abort`; `/api/mcp/connections` already exact and unaffected |
| F-1 | PASS with notes. Only the ID-token alg default applies in this configuration; mixed sets sign with the first RS256 key; applied in the loader, readiness, gate and construction |
| Test quality | PASS with notes |
| Preserved assertions | PASS |
| Production exclusion | PASS |

| # | Finding | Disposition |
|---|---|---|
| 1 (P3) | Two S8 negative tests (alg/kty mismatch, bad EC point) could be masked by the new RS256 set rule | **Fixed in R1.** Each bad key now sits beside a valid RS256 key (also the no-alg test). Mutation check: removing the alg/kty check now fails the targeted S8 test |
| 2 (P3) | The "FIRST key signs / add new key FIRST" docs were inaccurate | **Fixed in R1.** `keys.ts` docs now say the first RS256 key signs, describe RS256 rotation, and note fail-closed when no RS256 key remains. The I2b label was corrected; assertion unchanged |
| 3 (P3) | Clients that send no Origin, or `null`, on a same-origin POST (very old browsers, hardened configs, sandboxed frames) can no longer consent | **Accepted** fail-closed trade-off. Optional future fallback: accept `Sec-Fetch-Site: same-origin` when Origin is absent |
| 4 (P3) | The browser test is Chromium-only and sits in the REL-04 Chromium job; `waitForURL` and `Date.now` stubbing considerations | Noted. All 9 hosted CI jobs must pass. Firefox and WebKit coverage is a possible follow-up |
| 5 (info) | `same-origin` sends the full Referer (with the interaction uid) to Aura's own links | Accepted. The uid is useless without the interaction cookie |
| 6 (info) | A CIMD client declaring a non-RS256 ID-token alg would still need a matching key | Not a regression |
