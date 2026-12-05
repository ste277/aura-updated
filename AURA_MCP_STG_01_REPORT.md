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
  - a single DNS resolution, where **any** special-use answer refuses (IPv4 RFC 6890 set, ULA, link-local, multicast, NAT64, 6to4, Teredo, mapped/compatible IPv6);
  - the connection is **pinned** to the validated address (custom `lookup`, fresh agent), and the peer is re-checked after TLS, so DNS rebinding is closed.
- **Transport:**
  - TLS is verified for the hostname;
  - redirects are never followed (any non-200 refuses);
  - `application/json` is required;
  - the body is at most 5 KiB and one 2 s deadline covers DNS, connect, TLS and body;
  - no proxy and no cookies.
- **Cache:** `oidc-provider` LRU, 100 entries, `max-age` clamped to 60–3600 s.
- **Other outbound fetches:** every other outbound fetch the provider could make (`jwks_uri`, `sector_identifier_uri`) is refused.

**RFC 9207.** `oidc-provider` adds `iss` (equal to the issuer) to every authorization response: success in `respond.js`, errors in `authorization_error_handler.js`. Aura's issuance guard keeps it intact. Tests confirm it for a success redirect and an `access_denied` redirect, so continuing to advertise `authorization_response_iss_parameter_supported` is correct. With it, ChatGPT uses its stable callback `https://chatgpt.com/connector_platform_oauth_redirect`.

## 2. Test results (local, Node 26.5; CI runs Node 24)

| Suite | Result |
|---|---|
| **mcpStg01 (new)** | **121/121** |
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
| Mutation controls (7) | All caught: `allowFetch` always true, same-origin redirect rule removed, address policy removed, store-identity check removed, origin pin removed, label taken from the document, DB guard bypassed. |

The DB suites are unchanged and run in CI; they were not run locally. Main CI status is in the PR.

## 3. Client requirements, checked against official documents on 2026-12-05

**ChatGPT** (developers.openai.com/apps-sdk/build/auth; `https://chatgpt.com/oauth/client.json` fetched):
- It prefers CIMD, then DCR, then a "predefined OAuth client".
- PKCE S256, the `resource` parameter, and AS metadata through RFC 8414 or OIDC are all supported by Aura.
- **Its CIMD document declares `token_endpoint_auth_method: "private_key_jwt"`** (RS256, `jwks_uri: https://chatgpt.com/oauth/jwks.json`). It also lists `none` in `token_endpoint_auth_methods_supported`.

**Claude** (support.claude.com/en/articles/11175166; claude.com/docs/connectors/building/authentication.md):
- It supports CIMD by default, then DCR, then "Your own OAuth client". A user-entered client ID with a blank secret is a public client.
- Callback: `https://claude.ai/api/mcp/auth_callback`.
- The server must be reachable from the public internet on port 443.
- The CIMD `client_id` URL that claude.ai uses is **not stated** (only Claude Code's is). So no Claude CIMD origin is configured or assumed.

No origins are hard-coded. The allowlist is configuration only (STG-02).

## 4. Remaining limitations

1. **ChatGPT through CIMD will be refused as built.** Its document requires `private_key_jwt`; Aura's CIMD policy (D2 as approved) accepts public clients only. Options needing an owner decision:
   - **(a)** support `private_key_jwt` for CIMD clients, which means fetching `jwks_uri` through the same pinned fetch and validating client assertions;
   - **(b)** confirm and use ChatGPT's "predefined OAuth client" with a static registration.

   Not implemented, because it widens the authentication surface.
2. **Claude** can connect today through a **static** client ("Your own OAuth client", public, callback above). Claude CIMD waits on a documented `client_id` URL.
3. The positive staging runtime path has not been run end to end, because the reviewed DB pin cannot be satisfied off staging. These are first exercised in STG-02/03:
   - the authorization server serving from a real staging-remote deployment;
   - `VERCEL_PROJECT_ID` being present at runtime (if it is absent, the gate fails closed).
4. Staging **deployment protection** (`ssoProtection: all`) still blocks external clients. Both vendors require public reachability. This is a separate owner decision (reconciliation B3); this PR does not change it.
5. **Pre-existing, not changed here:** the `oidc-provider` *library* is bundled into `/api/internal/reminders/dispatch`, via `lib/mcpConsentFinalization` → `postgresAdapter` → `oauthStore` (runtime `errors` import, #407). Aura's authorization-server code is not (scan above). The F15 claim "no oidc-provider in Production bundles" is therefore stricter than what `main` delivers; the reachable authorization server is still absent.
6. **CIMD cache and DNS:**
   - The CIMD cache is per instance.
   - A revoked allowlist entry takes effect on the next request, because the policy is re-checked; a changed document takes up to `max-age` (≤ 1 h).
   - The first DNS answer is used and there is no fallback across addresses.
7. Live checks V1–V6 (edge headers, pooler, multi-instance, load, rotation, COMMIT after hand-off) are unchanged and still open.

## 5. Merge recommendation

**GO for a controlled, disabled merge, once required CI passes and an independent review is done.**
- Production remains reject-all by project pin, build marker and the runtime gate.
- The authorization server is absent from non-staging builds.
- Every new boundary has tests and mutation controls.

The merge does **not** make ChatGPT connectable: limitation 1 needs a decision before STG-03.
