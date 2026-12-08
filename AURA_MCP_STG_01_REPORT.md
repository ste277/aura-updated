# AURA-MCP-STG-01: Staging remote auth mode and CIMD client registration (disabled)

- **Base:** `main` 87ea49e1.
- **Decisions applied:**
  - D2: CIMD with allowlisted clients; static registration retained; DCR disabled.
  - D4: ID tokens stay disabled.
  - D5: `staging_remote` gate.
- **Scope:** code and tests only.
  - No deployment, environment change, secret, migration or activation.
  - The only tool is still `find_best_time`.

## 1. What changed

| Area | Change |
|---|---|
| Gate (`apps/web/lib/mcpAuthGate.ts`) | New mode `staging_remote`. It is selected only by `AURA_MCP_AUTH_MODE=staging-remote` and never yields `local`. The Production project is refused **before** any opt-in is read. The mode is granted only if all of the checks below hold. Any failure gives `reject_all`. |
| Build marker (`apps/web/mcpRemoteBuild.js`, `next.config.js`) | `AURA_MCP_REMOTE_BUILD` is inlined at build time. It is `staging-remote` only for a build of the pinned staging project's production target with the opt-in, and `''` for every other build. Routes test it next to the literal `NODE_ENV` check, so the authorization server stays **dead code in Production builds** (I2a-R1 F15 preserved, verified in §2). |
| Routes | `/api/mcp`, `/api/oauth/*`, `/api/mcp/connections`, `/connect/*` serve when the mode is `local` or `staging_remote` (`isMcpAuthEnabled`). |
| Staging instance (`lib/mcpLocalOAuth.ts` `getStagingRemoteMcpAuth`) | Configured keys only, durable Postgres store and limiter on the verified database, trusted proxy address header, non-loopback peers. Static and/or CIMD clients. Refresh tokens are off unless `AURA_MCP_OAUTH_REFRESH_DAYS` is set. |
| CIMD (`packages/mcp-tools/src/auth/cimd.ts`, AS wiring) | Uses `oidc-provider` 9.13.3's `clientIdMetadataDocument` feature (pinned, `ack: draft-02`), with Aura's own fetch and policy (below). It is enabled and advertised only when `AURA_MCP_OAUTH_CIMD_CLIENTS` lists at least one client. |
| Readiness | Accepts static and/or CIMD clients (at least one), and validates the CIMD allowlist. |
| Audit / connections | A CIMD `client_id` URL is a valid client identifier. Disconnect uses an exact match. |

**Checks for `staging_remote`** (all must hold):
- **S1:** `VERCEL_PROJECT_ID` is the pinned aura-staging ID.
- **S2:** `VERCEL_ENV=production` and `NODE_ENV=production`.
- **S3:** `AUTH_SECRET` is safe.
- **S4:** issuer and resource are https on exactly the pinned `https://aura-staging-aura-56a1.vercel.app`. The issuer is the origin.
- **S5:** the readiness preflight reports ready.
- **S6:** the reviewed DB guard `check-db-identity.js` returns `STAGING_VERIFIED`, which covers the pinned host digest, forbidden Production hosts and role. The OAuth store URL must be the same host, port and database.

**CIMD security controls** (all fail closed):
- **Identity:** only `client_id` URLs listed *exactly* are fetched (`allowFetch`). The fetch origin allowlist is the set of those URLs' origins. The document's `client_id` must equal the URL. The consent label is Aura's, never the document's `client_name`.
- **Client policy:** applied on every use, cached documents included.
  - `token_endpoint_auth_method: none`.
  - Code flow only; `refresh_token` only if the entry allows it.
  - 1–10 redirect URIs, each https, exact, and on the `client_id`'s own origin.
- **SSRF:**
  - https only, an exact origin, no IP literals, no userinfo, query or fragment;
  - a single DNS resolution, where **any** disallowed answer refuses the fetch. IPv4: the RFC 6890 special-use set. IPv6 (R3): only addresses inside an IANA RIR allocation are allowed, minus every IANA special-purpose block (§7);
  - the connection is **pinned** to the validated address (custom `lookup`, fresh agent), and the peer is re-checked after TLS, so DNS rebinding is closed.
- **Transport:**
  - TLS is verified for the hostname;
  - redirects are never followed (any non-200 refuses);
  - `application/json` is required;
  - the downloaded body is at most 5,120 bytes, the re-serialised document at most 5,632 bytes (R3, §7), and one 2 s deadline covers DNS, connect, TLS and body;
  - no proxy and no cookies.
- **Cache:** `oidc-provider` LRU, 100 entries, `max-age` clamped to 60–3600 s.
- **Other outbound fetches:** every other outbound fetch the provider could make (`jwks_uri`, `sector_identifier_uri`) is refused.

**Token endpoint authentication negotiation (R1).** `oidc-provider` reads only the singular `token_endpoint_auth_method`, and treats it as binding. Before R1, the live ChatGPT document was therefore refused (`token_endpoint_auth_method must be 'none'`).

`negotiateCimdAuthMethod` (cimd.ts) runs before the provider parses the document:
- **Plural `token_endpoint_auth_methods_supported` present:** Aura picks from its intersection with `['none']`. The singular field is only the client's legacy preference and is replaced. An empty, malformed or non-intersecting plural list is refused.
- **Plural absent (legacy):** the singular method must be `none`. A missing singular (RFC 7591 default `client_secret_basic`) or any other method is refused.
- **After negotiation:** the JWT-only fields (`token_endpoint_auth_signing_alg`, `jwks_uri`, `jwks`) are dropped.

PKCE S256 stays mandatory. The provider narrows grant types to the server's own set, so the document's `jwt-bearer` and `refresh_token` are unusable. This follows OpenAI's rule: *"accept any method in the intersection unless local security policy disallows that method"* (developers.openai.com/plugins/build/auth). Aura advertises only `none`, so ChatGPT selects `none`. No JWT assertion verification was added.

**RFC 9207.** `oidc-provider` adds `iss` (equal to the issuer) to every authorization response: success in `respond.js`, errors in `authorization_error_handler.js`. Aura's issuance guard keeps it intact. Tests confirm it for a success redirect and an `access_denied` redirect, so continuing to advertise `authorization_response_iss_parameter_supported` is correct. With it, ChatGPT uses its stable callback `https://chatgpt.com/connector_platform_oauth_redirect`.

## 2. Test results (local, Node 26.5; CI runs Node 24)

| Suite | Result |
|---|---|
| **mcpStg01 (new)** | **176/176**. R1 added 28 negotiation, PKCE and live-document checks; R2 added 8 for the review findings; R3 added 19 for IPv6 allocation and size boundaries |
| mcpRemoteTransport | 69/69 |
| mcpOAuthLocal | 119/119. Four F15 wiring regexes were updated to the new literal guard; the invariant is unchanged |
| mcpOAuthSecurityRegression | 34/34 |
| mcpOAuthI2b | 116/116 |
| mcpOAuthStagingBlockers | 52/52 |
| mcpOAuthS8 | 60/60 |
| mcpOAuthS10 | 137/137 |
| mcpOAuthS11 | 33/33 |
| mcpOAuthS12 | 86/86 |
| `apps/web` `tsc --noEmit` | 0 errors |
| `next build` (CI env) and `check-standalone-oauth.js` | **PASS.** 6 scenarios, including the two new STG-01 cases (Production project with every staging opt-in, and staging opt-ins on a non-staging build). All 15 OAuth paths return 404. The new bundle scan finds no authorization-server code. |
| Negative control: `next build` as a staging-remote build | Authorization-server code is present in 2 server files, and the scan flags it. At runtime all 6 scenarios still return 404, because the synthetic environment does not pass the reviewed DB pin. No module-resolution errors. |
| Mutation controls (7 + 5 in R1) | All caught. R1: negotiation skipped, `private_key_jwt` accepted, legacy singular not enforced, JWT fields kept, PKCE optional. Original 7: `allowFetch` always true, same-origin redirect rule removed, address policy removed, store-identity check removed, origin pin removed, label taken from the document, DB guard bypassed. |

The DB suites are unchanged and run in CI; they were not run locally. Main CI status is in the PR.

## 3. Client requirements, checked against official documents on 2026-12-05

**ChatGPT** (developers.openai.com/apps-sdk/build/auth; `https://chatgpt.com/oauth/client.json` fetched):
- It prefers CIMD, then DCR, then a "predefined OAuth client".
- PKCE S256, the `resource` parameter, and AS metadata through RFC 8414 or OIDC are all supported by Aura.
- Its CIMD document (live, verbatim in `test/mcpStg01.test.ts`) declares the legacy singular `"private_key_jwt"` and the plural `["none","private_key_jwt"]`.
- Per OpenAI, the plural list is authoritative and the AS should accept any method in the intersection. **R1 negotiates `none`**, and the live document completes the full flow (code, iss, PKCE exchange, token) in tests.
- Stable client_id `https://chatgpt.com/oauth/client.json`. Stable redirect `https://chatgpt.com/connector_platform_oauth_redirect`, used because Aura meets RFC 9207.

**Claude** (support.claude.com/en/articles/11175166; claude.com/docs/connectors/building/authentication.md):
- It supports CIMD by default, then DCR, then "Your own OAuth client". A user-entered client ID with a blank secret is a public client.
- Callback: `https://claude.ai/api/mcp/auth_callback`.
- The server must be reachable from the public internet on port 443.
- The CIMD `client_id` URL that claude.ai uses is **not stated** (only Claude Code's is). So no Claude CIMD origin is configured or assumed.

No origins are hard-coded. The allowlist is configuration only (STG-02).

## 4. Remaining limitations

1. **ChatGPT through CIMD:** resolved in R1 by negotiating `none` (the public-client policy is kept). Only a live ChatGPT connection in STG-03 confirms ChatGPT's own behaviour. `private_key_jwt` is a separate future security enhancement: trusted JWKS retrieval, algorithm restrictions, claim validation, expiry, replay prevention and key rotation. It is not in this PR.
2. **Claude** can connect today through a **static** client ("Your own OAuth client", public, callback above). Claude CIMD waits on a documented `client_id` URL.
3. The positive staging runtime path has not been run end to end, because the reviewed DB pin cannot be satisfied off staging. These are first exercised in STG-02/03:
   - the authorization server serving from a real staging-remote deployment;
   - `VERCEL_PROJECT_ID` being present at runtime (if it is absent, the gate fails closed).
4. Staging **deployment protection** (`ssoProtection: all`) still blocks external clients. Both vendors require public reachability. This is a separate owner decision (reconciliation B3); this PR does not change it.
5. **Pre-existing, not changed here** (recorded separately outside this PR): the `oidc-provider` *library* is bundled into `/api/internal/reminders/dispatch`, via `lib/mcpConsentFinalization` → `postgresAdapter` → `oauthStore` (runtime `errors` import, #407). Aura's authorization-server code is not (scan above). The F15 claim "no oidc-provider in Production bundles" is therefore stricter than what `main` delivers; the reachable authorization server is still absent.
6. **CIMD cache and DNS:**
   - The CIMD cache is per instance.
   - A revoked allowlist entry takes effect on the next request, because the policy is re-checked; a changed document takes up to `max-age` (≤ 1 h).
   - The first DNS answer is used and there is no fallback across addresses.
7. Live checks V1–V6 (edge headers, pooler, multi-instance, load, rotation, COMMIT after hand-off) are unchanged and still open.

## 5. Independent review (head 16922dae)

- **Reviewer:** a fresh Claude subagent, not a human or non-Anthropic reviewer. It read the code only, and ran the offline suites, 3 `next build` variants with the standalone check, bundle greps, and its own probes.
- **Verdict:** CONDITIONAL GO for a disabled merge.

| Area | Verdict |
|---|---|
| A. staging gate | PASS with notes |
| B. Production bundle exclusion | PASS. A Production project ID + staging opt-in build has no authorization-server code |
| C. CIMD fetch | PASS with notes |
| D. negotiation | PASS with notes |
| E. client policy | FAIL on P2-1 (fails closed); the rest PASS |
| F. preserved assertions | PASS. All 4 rewritten regexes still require the exact literal guards; the 4 original standalone scenarios are kept verbatim |
| G. reminders dependency | PASS. Pre-existing, unchanged, no Provider or endpoints |

| ID | Finding | Disposition (R2) |
|---|---|---|
| P2-1 | CIMD clients were not limited to `response_mode=query`. A form_post or fragment request reached consent and saved a finalized grant (a phantom connection); the S12 finish hook then scrubbed the code (503). | **Fixed.** Negotiation sets `response_modes: ['query']`, and refuses documents whose modes exclude it. `allowClient` requires exactly `['query']`. Tests: N4c/N4d, I18b, N13 (refused before consent, no grant). Reverting the fix fails 4 checks |
| P3-1 | The staging-remote build path did not re-check the runtime opt-in. | **Fixed.** `resolveStagingRemote` refuses without `AURA_MCP_AUTH_MODE=staging-remote`. Tests G13, G13b, G13c; reverting fails 2 |
| P3-2 | IPv6 denylist gaps (`::ffff:0:0:0/96`, space outside 2000::/3). | R2: required `2000::/3`. **R3: replaced by the IANA allocation allowlist** (§7). |
| P3-3 | The fetch hook matched on origin, not on the exact client_id. | **Fixed.** The hook refuses any input that is not an allowlisted client_id |
| P3-4 | Rewrite growth could exceed the provider's 5 KiB limit (fails closed). | R2: provider limit raised by 512 bytes. **R3: two explicit limits**, 5,120 for the external download and 5,632 for the rewritten document, each tested at its boundary (§7). |
| P3-5 | A failed CIMD fetch is not cached, so each request refetches (≤ 2 s, bounded by the pre-auth limiter). | **Accepted** by the owner for disabled merge and controlled staging. Monitor failed metadata fetches in STG-03. |
| P3-6 | Project pins rely on `VERCEL_PROJECT_ID`. | **Accepted** by the owner. Verify the Vercel project identity at runtime in STG-03. The DB digest (S6) and origin pin (S4) still block runtime. |

**After R2:** all 10 offline suites pass (mcpStg01 157/157), `tsc` reports 0 errors, and `next build` plus the standalone check pass 6/6 with the bundle scan clean. The R2 fixes have not been re-reviewed independently.

## 6. Codex verification and R3

The owner accepted Codex's independent verification of R2 and ordered R3, a set of focused corrections:
- P3-2 by the IANA registries;
- P3-4 as two separate size limits;
- P3-5 and P3-6 accepted;
- the shared CI failure kept out of this PR.

## 7. R3 changes (focused)

**IPv6 destination policy (P3-2).**
- An IPv6 address is allowed only inside a block that the IANA *IPv6 Global Unicast Address Assignments* registry lists as ALLOCATED to an RIR (34 blocks).
- All IANA special-purpose blocks are then subtracted.
- Everything else is refused, failing closed:
  - IANA-reserved space in `2000::/3` (`2d00::/8`, `2e00::/7`, `3000::/5` … `3ffe::/16`, `3fff::/20`);
  - unassigned gaps between allocations;
  - IANA's own `2001::/23`;
  - 6to4 `2002::/16`;
  - everything outside `2000::/3`;
  - every IPv4-mapped, translated, compatible or NAT64 form.
- Registry snapshots are committed under `packages/mcp-tools/fixtures/iana/` (retrieved 2026-12-08; sha256 `65d96c4f…` unicast, `bf56772a…` special). Test V1 fails on any drift between the code list and the snapshot; V2 checks both ends of every special-purpose block.
- **Negative control:** against the R2 code, 13 of 15 reserved or unallocated addresses were *accepted*, including `2d00::1`, `3000::1`, `3ffe::1`, `2004::1`, `2c10::` and `2610:200::`. R3 refuses all 15.
- DNS pinning, TLS verification, exact client_id matching and redirect rejection are unchanged; their tests still pass.

**Metadata size policy (P3-4).** `prepareCimdDocument` (cimd.ts) applies the limits in order:
1. **External download, 5,120 bytes:** the bytes received from the client's URL. It is enforced in the transport and the fetch, and again before parsing.
2. **Internal rewritten document, 5,632 bytes:** what Aura re-serialises after negotiation and hands to oidc-provider (whose body limit is set to it).

They differ because re-serialisation can grow a valid download: added fields, and `JSON.stringify` writes `9e20` as 21 digits. Neither limit was raised. Both boundaries are tested independently:
- download 5,120 accepted, 5,121 refused;
- a download of 5,120 bytes or less that rewrites to exactly 5,632 is accepted, and one that rewrites to 5,633 is refused;
- all of these are checked end to end through the authorization server.

**Mutation controls (R3):**
- allocation allowlist widened to `2000::/3`: 5 checks fail;
- internal limit check removed: 1 fails;
- provider limit set to 5,120: 2 fail;
- external re-check removed: 2 fail.

**Results on the R3 head (local):**
- all 10 MCP/OAuth suites pass (mcpStg01 176/176; the other nine unchanged);
- `tsc` reports 0 errors;
- `next build` plus the standalone check pass 6/6, and the bundle scan finds no authorization-server code.

**Hosted CI:**
- R2 head `8d7848ca`: 8 of 9 jobs passed. The failure was "Day Constructor acceptance DB tests", the Missed Recovery database test that also failed in PALM-SCAN-02.
- That failure is a shared CI-DEBT item. This PR does not touch it.

## 8. Merge recommendation

**HOLD.** The code is ready for a disabled merge once:
1. the shared Missed Recovery CI issue is resolved on `main`;
2. this branch is reconciled with the latest `main`, and fresh CI passes **9/9 on the exact candidate**;
3. Codex completes the focused R3 delta review.

Production remains reject-all by project pin, build marker and the runtime gate. The authorization server is absent from non-staging builds. ChatGPT and Claude connectivity are proven only in STG-03.
