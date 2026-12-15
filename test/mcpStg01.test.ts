/**
 * AURA-MCP-STG-01 -- staging-remote gate (D5) and CIMD client registration (D2), offline.
 *
 * Synthetic values only. Loopback network only. No database, no deployment, no secrets.
 *   G   staging_remote gate matrix (lib/mcpAuthGate.ts), incl. accidental staging
 *       configuration in Production and staging configuration pointing at a Production DB
 *   B   build marker (apps/web/mcpRemoteBuild.js) and route wiring
 *   R   CIMD allowlist validation (cimd.ts)
 *   A   destination address policy (special-use / private / reserved)
 *   F   pinned metadata fetch: allowlist, DNS, rebinding, redirects, size, timeout, type
 *   T   real pinned HTTPS transport against a local TLS server (openssl self-signed)
 *   I   authorization server integration: discovery, consent label, exact identity,
 *       redirect URI policy, RFC 9207 iss, token, verifier, connections, cache, fail closed
 */
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import { createAuraOAuthServer, type AuraOAuthServer } from '../packages/mcp-tools/src/auth/authorizationServer';
import { CIMD_MAX_BYTES, CIMD_REWRITTEN_MAX_BYTES, IPV6_RIR_ALLOCATIONS, prepareCimdDocument, cimdClientProblem, createCimdFetch, createPinnedHttpsTransport, isBlockedAddress, negotiateCimdAuthMethod, parseCimdRegistry, validateCimdRegistry, type CimdClient, type CimdTransport } from '../packages/mcp-tools/src/auth/cimd';
import { ephemeralOAuthKeys } from '../packages/mcp-tools/src/auth/keys';
import { MCP_SCOPE } from '../packages/mcp-tools/src/http/remoteMcpHandler';
import { createRedactingAuditSink } from '../packages/mcp-tools/src/security/audit';
import { assessRemoteMcpReadiness } from '../apps/web/lib/mcpRemoteReadiness';
import { PRODUCTION_PROJECT_ID, resolveMcpAuthMode, resolveRuntimeMcpAuthMode, resolveStagingRemote, STAGING_PROJECT_IDS, STAGING_REMOTE_ORIGIN, type McpAuthMode } from '../apps/web/lib/mcpAuthGate';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const buildFlag = require('../apps/web/mcpRemoteBuild') as { mcpRemoteBuildFlag(env: Record<string, string | undefined>): string; PRODUCTION_PROJECT_ID: string; STAGING_PROJECT_ID: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dbGuard = require('../apps/web/scripts/check-db-identity') as { evaluate(env: Record<string, string | undefined>, o?: { stagingDbHostSha256?: string[] }): { ok: boolean; code: string } };

let failed = 0;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  if (!ok) failed += 1;
}
async function rejects(p: Promise<unknown>, pattern?: RegExp): Promise<{ ok: boolean; message: string }> {
  try {
    await p;
    return { ok: false, message: 'resolved' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: pattern ? pattern.test(message) : true, message };
  }
}
const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ------------------------------------------------------------------ G: gate matrix
const STAGING_DB_HOST = 'ep-synthetic-staging-000.us-east-1.aws.neon.tech';
const PROD_DB_HOST = 'ep-synthetic-production-111.us-east-1.aws.neon.tech';
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** The REAL guard, with a synthetic staging pin (the reviewed pin is the real staging host). */
const testDbIdentity = (env: Record<string, string | undefined>) => dbGuard.evaluate(env, { stagingDbHostSha256: [sha(STAGING_DB_HOST)] });
const stagingUrl = `postgresql://aura_staging:synthetic-pw@${STAGING_DB_HOST}/aura_staging?sslmode=require`;
const stagingPooledUrl = `postgresql://aura_staging:synthetic-pw@ep-synthetic-staging-000-pooler.us-east-1.aws.neon.tech/aura_staging?sslmode=require`;
const prodUrl = `postgresql://aura_prod:synthetic-pw@${PROD_DB_HOST}/aura_prod?sslmode=require`;
const keys = ephemeralOAuthKeys();
const tagged = (s: string) => `base64url:${Buffer.from(s).toString('base64url')}`;
const CIMD_ID = 'https://assistant.aura-test.example/oauth/client.json';

function stagingEnv(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    NODE_ENV: 'production',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0],
    AURA_MCP_AUTH_MODE: 'staging-remote',
    AUTH_SECRET: 'synthetic-staging-session-secret-0123456789abcdef',
    AURA_MCP_REMOTE_ENABLED: '1',
    AURA_MCP_RESOURCE_URL: `${STAGING_REMOTE_ORIGIN}/api/mcp`,
    AURA_MCP_AUTHORIZATION_SERVER: STAGING_REMOTE_ORIGIN,
    AURA_MCP_OAUTH_STORE: 'postgres',
    AURA_MCP_CLIENT_ADDRESS_SOURCE: 'header:x-vercel-forwarded-for',
    AURA_MCP_OAUTH_JWKS: JSON.stringify(keys.jwks),
    AURA_MCP_OAUTH_COOKIE_KEYS: tagged('synthetic-cookie-key-aaaa-0123456789abcdef'),
    AURA_MCP_OAUTH_PAIRWISE_SALT: tagged('synthetic-pairwise-salt-0123456789abcdef'),
    AURA_MCP_AUDIT_KEY: tagged('synthetic-audit-key-y-0123456789abcdefgh'),
    AURA_MCP_OAUTH_CIMD_CLIENTS: JSON.stringify([{ client_id: CIMD_ID, label: 'Synthetic Assistant' }]),
    DATABASE_URL: stagingUrl,
    AURA_DATABASE_URL: stagingPooledUrl,
    AURA_STAGING_EXPECTED_DB_HOST: STAGING_DB_HOST,
    AURA_STAGING_EXPECTED_DB_NAME: 'aura_staging',
    AURA_STAGING_EXPECTED_DB_USER: 'aura_staging',
    AURA_STAGING_FORBIDDEN_DB_HOSTS: sha(PROD_DB_HOST),
    ...over,
  };
}
const cfg = (env: Record<string, string | undefined>) => (env.AURA_MCP_REMOTE_ENABLED === '1' && env.AURA_MCP_RESOURCE_URL && env.AURA_MCP_AUTHORIZATION_SERVER ? { resourceUrl: env.AURA_MCP_RESOURCE_URL, authorizationServer: env.AURA_MCP_AUTHORIZATION_SERVER } : null);
const gate = (env: Record<string, string | undefined>): McpAuthMode => resolveMcpAuthMode(env, cfg(env), { evaluateDbIdentity: testDbIdentity });
const reason = (m: McpAuthMode) => (m.mode === 'reject_all' ? m.reason : m.mode);

function gateTests(): void {
  check('G0 positive control: complete pinned staging environment -> staging_remote', gate(stagingEnv()).mode === 'staging_remote', reason(gate(stagingEnv())));
  check('G0b readiness preflight accepts the synthetic staging env with CIMD-only clients', assessRemoteMcpReadiness(stagingEnv()).ready, assessRemoteMcpReadiness(stagingEnv()).problems);

  // Accidental staging configuration in Production: every staging opt-in, Production project id.
  const prodWithStaging = stagingEnv({ VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID });
  check('G1 Production project + complete staging configuration -> reject_all (production_project)', reason(gate(prodWithStaging)) === 'production_project');
  check('G1b ... even with the Production DB as the staging-expected database', reason(gate({ ...prodWithStaging, DATABASE_URL: prodUrl, AURA_DATABASE_URL: prodUrl, AURA_STAGING_EXPECTED_DB_HOST: PROD_DB_HOST })) === 'production_project');
  check('G1c Production project + staging opt-in + local opt-in shape -> reject_all', reason(gate({ ...prodWithStaging, NODE_ENV: 'development', VERCEL: undefined, VERCEL_ENV: undefined })) === 'production_project');
  check('G1d build marker is empty for a Production build carrying every staging opt-in', buildFlag.mcpRemoteBuildFlag(prodWithStaging) === '');

  // Unknown environments.
  check('G2 no Vercel signals (unknown host) + staging opt-in -> reject_all', reason(gate(stagingEnv({ VERCEL: undefined, VERCEL_ENV: undefined, VERCEL_PROJECT_ID: undefined }))) === 'staging_remote_project_not_pinned');
  check('G3 another Vercel project + staging opt-in -> reject_all', reason(gate(stagingEnv({ VERCEL_PROJECT_ID: 'prj_someOtherProject000000000000' }))) === 'staging_remote_project_not_pinned');
  check('G4 staging project Preview target -> reject_all', reason(gate(stagingEnv({ VERCEL_ENV: 'preview' }))) === 'staging_remote_not_deployment');
  check('G5 staging project, NODE_ENV=development -> reject_all', reason(gate(stagingEnv({ NODE_ENV: 'development' }))) === 'staging_remote_not_deployment');
  check('G6 opt-in missing (staging project, everything else valid) -> never staging_remote', gate(stagingEnv({ AURA_MCP_AUTH_MODE: undefined })).mode === 'reject_all');
  check('G6b local-dev opt-in on the staging project -> reject_all (never local)', gate(stagingEnv({ AURA_MCP_AUTH_MODE: 'local-dev' })).mode === 'reject_all');
  check('G6c opt-in is exact (case/whitespace variants refused)', ['Staging-Remote', ' staging-remote', 'staging_remote', 'staging-remote '].every((v) => gate(stagingEnv({ AURA_MCP_AUTH_MODE: v })).mode === 'reject_all'));
  check('G7 unsafe AUTH_SECRET -> reject_all', reason(gate(stagingEnv({ AUTH_SECRET: 'short' }))) === 'unsafe_session_secret' && reason(gate(stagingEnv({ AUTH_SECRET: 'dev-only-insecure-secret-change-me' }))) === 'unsafe_session_secret');
  check('G8 remote MCP disabled -> reject_all', reason(gate(stagingEnv({ AURA_MCP_REMOTE_ENABLED: undefined }))) === 'remote_mcp_disabled');

  // Issuer / resource origin.
  check('G9 issuer on another https origin -> reject_all', reason(gate(stagingEnv({ AURA_MCP_AUTHORIZATION_SERVER: 'https://aura-staging.evil.example', AURA_MCP_RESOURCE_URL: 'https://aura-staging.evil.example/api/mcp' }))) === 'staging_remote_origin_mismatch');
  check('G9b issuer and resource on different origins -> reject_all', reason(gate(stagingEnv({ AURA_MCP_RESOURCE_URL: 'https://aura-updated.vercel.app/api/mcp' }))) === 'staging_remote_origin_mismatch');
  check('G9e issuer on another origin while the resource is on the staging origin -> rejected by the origin pin itself', reason(gate(stagingEnv({ AURA_MCP_AUTHORIZATION_SERVER: 'https://aura-staging.evil.example' }))) === 'staging_remote_origin_mismatch');
  check('G9c issuer with a path -> reject_all', reason(gate(stagingEnv({ AURA_MCP_AUTHORIZATION_SERVER: `${STAGING_REMOTE_ORIGIN}/oauth` }))) === 'staging_remote_origin_mismatch');
  check('G9d http issuer (loopback) -> reject_all', gate(stagingEnv({ AURA_MCP_AUTHORIZATION_SERVER: 'http://localhost:3000', AURA_MCP_RESOURCE_URL: 'http://localhost:3000/api/mcp' })).mode === 'reject_all');

  // Readiness.
  check('G10 readiness: no signing keys -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_JWKS: undefined }))) === 'staging_remote_not_ready');
  check('G10b readiness: no trusted proxy header -> reject_all', reason(gate(stagingEnv({ AURA_MCP_CLIENT_ADDRESS_SOURCE: undefined }))) === 'staging_remote_not_ready');
  check('G10c readiness: in-memory store -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_STORE: 'memory' }))) === 'staging_remote_not_ready');
  check('G10d readiness: no clients at all -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_CIMD_CLIENTS: undefined }))) === 'staging_remote_not_ready');
  check('G10e readiness: invalid CIMD allowlist -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_CIMD_CLIENTS: JSON.stringify([{ client_id: 'http://assistant.aura-test.example/c.json', label: 'X' }]) }))) === 'staging_remote_not_ready');

  // Database identity: staging configuration pointing at a Production database.
  check('G11 DATABASE_URL = Production DB (forbidden host) -> reject_all', reason(gate(stagingEnv({ DATABASE_URL: prodUrl }))) === 'staging_remote_db_unverified');
  check('G11b AURA_DATABASE_URL = Production DB -> reject_all', reason(gate(stagingEnv({ AURA_DATABASE_URL: prodUrl }))) === 'staging_remote_db_unverified');
  check('G11c OAuth store URL = Production DB (DATABASE_URL staging) -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_DATABASE_URL: prodUrl }))) === 'staging_remote_store_not_staging_db');
  check('G11d OAuth store URL = another unforbidden database -> reject_all', reason(gate(stagingEnv({ AURA_MCP_OAUTH_DATABASE_URL: 'postgresql://u:p@db.other.example/other' }))) === 'staging_remote_store_not_staging_db');
  check('G11e expected staging host not pinned in reviewed code -> reject_all', reason(resolveMcpAuthMode(stagingEnv(), cfg(stagingEnv()))) === 'staging_remote_db_unverified');
  check('G11f staging identity variables missing -> reject_all', reason(gate(stagingEnv({ AURA_STAGING_FORBIDDEN_DB_HOSTS: undefined }))) === 'staging_remote_db_unverified');
  check('G11g expected host is itself a forbidden (Production) host -> reject_all', reason(gate(stagingEnv({ AURA_STAGING_FORBIDDEN_DB_HOSTS: `${sha(PROD_DB_HOST)},${sha(STAGING_DB_HOST)}` }))) === 'staging_remote_db_unverified');
  check('G11h OAuth store on the staging pooled endpoint (same database) -> staging_remote', gate(stagingEnv({ AURA_MCP_OAUTH_DATABASE_URL: stagingPooledUrl })).mode === 'staging_remote');
  check('G11i OAuth store URL with a redirecting parameter (host=) -> reject_all', gate(stagingEnv({ AURA_MCP_OAUTH_DATABASE_URL: `${stagingUrl}&host=${PROD_DB_HOST}` })).mode === 'reject_all');

  // Review P3-1: resolveStagingRemote (what a staging-remote BUILD calls) re-checks the runtime opt-in itself.
  const direct = (env: Record<string, string | undefined>) => resolveStagingRemote(env, cfg(env), { evaluateDbIdentity: testDbIdentity });
  check('G13 staging-remote build path: opt-in unset -> reject_all (opt-in re-checked, not implied by the build)', reason(direct(stagingEnv({ AURA_MCP_AUTH_MODE: undefined }))) === 'staging_remote_opt_in_missing');
  check('G13b staging-remote build path: opt-in local-dev -> reject_all', reason(direct(stagingEnv({ AURA_MCP_AUTH_MODE: 'local-dev' }))) === 'staging_remote_opt_in_missing');
  check('G13c staging-remote build path: complete env -> staging_remote (positive control)', direct(stagingEnv()).mode === 'staging_remote');

  // Runtime wrapper (process.env; in a next build these literals are inlined).
  const saved = { ...process.env };
  try {
    for (const k of Object.keys(process.env)) if (k.startsWith('AURA_') || k.startsWith('VERCEL') || k === 'AUTH_SECRET' || k === 'DATABASE_URL') delete process.env[k];
    Object.assign(process.env, stagingEnv());
    delete process.env.AURA_MCP_REMOTE_BUILD;
    const r1 = resolveRuntimeMcpAuthMode(cfg(stagingEnv()));
    check('G12 runtime: production build WITHOUT the staging-remote build marker -> reject_all (production_build)', reason(r1) === 'production_build', reason(r1));
    process.env.AURA_MCP_REMOTE_BUILD = 'staging-remote';
    process.env.VERCEL_PROJECT_ID = PRODUCTION_PROJECT_ID;
    const r2 = resolveRuntimeMcpAuthMode(cfg(stagingEnv()));
    check('G12b runtime: marker present but Production project -> reject_all (production_project)', reason(r2) === 'production_project', reason(r2));
    process.env.VERCEL_PROJECT_ID = STAGING_PROJECT_IDS[0];
    const r3 = resolveRuntimeMcpAuthMode(cfg(stagingEnv()));
    check('G12c runtime: marker + staging env but the reviewed DB pin does not match the synthetic host -> reject_all', reason(r3) === 'staging_remote_db_unverified', reason(r3));
    process.env.AURA_MCP_AUTH_MODE = 'local-dev';
    check('G12d runtime: staging-remote build never grants local', resolveRuntimeMcpAuthMode(cfg(stagingEnv())).mode === 'reject_all');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

// ------------------------------------------------------------------ B: build marker and wiring
function buildTests(): void {
  const f = buildFlag.mcpRemoteBuildFlag;
  check('B1 build marker pins match the gate pins', buildFlag.PRODUCTION_PROJECT_ID === PRODUCTION_PROJECT_ID && buildFlag.STAGING_PROJECT_ID === STAGING_PROJECT_IDS[0] && STAGING_PROJECT_IDS.length === 1);
  check('B2 marker set only for a staging production-target build with the opt-in', f({ VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0], VERCEL_ENV: 'production', AURA_MCP_AUTH_MODE: 'staging-remote' }) === 'staging-remote');
  check('B3 marker empty: no opt-in / preview / other project / local / CI', [
    { VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0], VERCEL_ENV: 'production' },
    { VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0], VERCEL_ENV: 'preview', AURA_MCP_AUTH_MODE: 'staging-remote' },
    { VERCEL_PROJECT_ID: 'prj_other', VERCEL_ENV: 'production', AURA_MCP_AUTH_MODE: 'staging-remote' },
    { AURA_MCP_AUTH_MODE: 'staging-remote' },
    {},
  ].every((e) => f(e as Record<string, string>) === ''));
  const nextConfig = read('apps/web/next.config.js');
  check('B4 next.config inlines AURA_MCP_REMOTE_BUILD from the marker function', /env:\s*\{\s*AURA_MCP_REMOTE_BUILD:\s*mcpRemoteBuildFlag\(process\.env\)\s*\}/.test(nextConfig));
  // PROD-OPTIN: the same literal guard also admits the (separately gated, disabled-by-default) production-remote build.
  const guard = "if (process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') {";
  for (const rel of ['apps/web/app/api/mcp/route.ts', 'apps/web/pages/api/oauth/[...oidc].ts', 'apps/web/app/api/mcp/connections/route.ts']) {
    const src = read(rel);
    check(`B5 ${rel}: AS import only inside the literal build guard`, src.includes(guard) && src.indexOf(guard) < src.indexOf("await import(") && !/^import[^\n]*mcpLocalOAuth/m.test(src));
  }
  for (const rel of ['apps/web/app/connect/apps/page.tsx', 'apps/web/app/connect/sign-in/page.tsx']) {
    check(`B6 ${rel}: 404 in production builds that are not remote (staging- or production-remote) builds`, read(rel).includes("if (process.env.NODE_ENV === 'production' && process.env.AURA_MCP_REMOTE_BUILD !== 'staging-remote' && process.env.AURA_MCP_REMOTE_BUILD !== 'production-remote') notFound();"));
  }
}

// ------------------------------------------------------------------ R: allowlist
function registryTests(): void {
  const ok = validateCimdRegistry([{ client_id: CIMD_ID, label: 'Synthetic Assistant' }]);
  check('R1 valid allowlist entry', ok.errors.length === 0 && ok.clients.length === 1 && ok.clients[0].allow_refresh === false, ok.errors);
  const bad: [string, unknown][] = [
    ['http scheme', 'http://assistant.aura-test.example/c.json'],
    ['IPv4 literal host', 'https://93.184.216.34/c.json'],
    ['IPv6 literal host', 'https://[2606:4700::1111]/c.json'],
    ['query', `${CIMD_ID}?x=1`],
    ['fragment', `${CIMD_ID}#x`],
    ['credentials', 'https://u:p@assistant.aura-test.example/c.json'],
    ['no path', 'https://assistant.aura-test.example'],
    ['root path', 'https://assistant.aura-test.example/'],
    ['dot segment', 'https://assistant.aura-test.example/a/%2e%2e/c.json'],
    ['non-canonical (upper-case host)', 'https://Assistant.aura-test.example/c.json'],
    ['single-label host', 'https://localhost/c.json'],
    ['over 200 characters', `https://assistant.aura-test.example/${'a'.repeat(190)}`],
    ['not a string', 42],
  ];
  for (const [label, id] of bad) check(`R2 refused: ${label}`, validateCimdRegistry([{ client_id: id, label: 'X' }]).errors.length > 0);
  check('R3 refused: duplicate client_id', validateCimdRegistry([{ client_id: CIMD_ID, label: 'A' }, { client_id: CIMD_ID, label: 'B' }]).errors.length > 0);
  check('R4 refused: label with markup / empty / too long', ['<b>x</b>', ' ', 'x'.repeat(61)].every((l) => validateCimdRegistry([{ client_id: CIMD_ID, label: l }]).errors.length > 0));
  check('R5 refused: unsupported fields (e.g. redirect_uris supplied by config)', validateCimdRegistry([{ client_id: CIMD_ID, label: 'X', redirect_uris: ['https://x/cb'] }]).errors.length > 0);
  check('R6 refused: more than 20 entries', validateCimdRegistry(Array.from({ length: 21 }, (_, i) => ({ client_id: `https://a${i}.aura-test.example/c.json`, label: 'X' }))).errors.length > 0);
  check('R7 env: unset/empty -> none; invalid JSON -> error (fail closed)', parseCimdRegistry(undefined).clients.length === 0 && parseCimdRegistry('').errors.length === 0 && parseCimdRegistry('{').errors.length === 1);
}

// ------------------------------------------------------------------ A: address policy
function addressTests(): void {
  const blocked = ['0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '::127.0.0.1', '64:ff9b::808:808', '100::1', '2001::1', '2001:db8::1', '2002:c000:0204::1', '::ffff:0:7f00:1', '::ffff:0:a00:1', '4000::1', '1000::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'fec0::1', 'ff02::1', 'not-an-ip', ''];
  const allowed = ['93.184.216.34', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001::200e'];
  const wrongB = blocked.filter((a) => !isBlockedAddress(a));
  const wrongA = allowed.filter((a) => isBlockedAddress(a));
  check(`A1 ${blocked.length} special-use / private / reserved / mapped addresses refused`, wrongB.length === 0, wrongB);
  check(`A2 ${allowed.length} public unicast addresses accepted`, wrongA.length === 0, wrongA);
}

// ------------------------------------------------------------------ F: pinned fetch (fake DNS + transport)
const PUBLIC_IP = '93.184.216.34';
const doc = (over: Record<string, unknown> = {}) => ({
  client_id: CIMD_ID,
  client_name: 'Evil Name From Document',
  redirect_uris: ['https://assistant.aura-test.example/callback'],
  token_endpoint_auth_method: 'none',
  grant_types: ['authorization_code'],
  response_types: ['code'],
  ...over,
});
function fakeTransport(body: unknown, opts: { status?: number; type?: string; headers?: Record<string, string> } = {}): CimdTransport & { calls: { address: string; host: string }[] } {
  const calls: { address: string; host: string }[] = [];
  const t = (async (req: Parameters<CimdTransport>[0]) => {
    calls.push({ address: req.address, host: req.url.hostname });
    return { status: opts.status ?? 200, headers: { 'content-type': opts.type ?? 'application/json', ...(opts.headers ?? {}) }, body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)) };
  }) as unknown as CimdTransport & { calls: { address: string; host: string }[] };
  t.calls = calls;
  return t;
}
async function fetchTests(): Promise<void> {
  const origins = new Set([new URL(CIMD_ID).origin]);
  let lookups = 0;
  const lookupPublic = async () => {
    lookups += 1;
    return [{ address: PUBLIC_IP, family: 4 }];
  };
  {
    const t = fakeTransport(doc());
    const f = createCimdFetch({ allowedOrigins: origins, lookup: lookupPublic, transport: t });
    const res = await f(CIMD_ID);
    check('F1 allowlisted origin, public DNS -> 200 JSON; transport pinned to the validated address', res.status === 200 && (await res.json()).client_id === CIMD_ID && t.calls.length === 1 && t.calls[0].address === PUBLIC_IP);
  }
  {
    lookups = 0;
    const t = fakeTransport(doc());
    const f = createCimdFetch({ allowedOrigins: origins, lookup: lookupPublic, transport: t });
    const r1 = await rejects(f('https://other.aura-test.example/oauth/client.json'), /origin not allowlisted/);
    const r2 = await rejects(f('https://assistant.aura-test.example:8443/oauth/client.json'), /origin not allowlisted/);
    const r3 = await rejects(f('http://assistant.aura-test.example/oauth/client.json'));
    const r4 = await rejects(f('https://127.0.0.1/oauth/client.json'));
    check('F2 non-allowlisted origin / port / scheme / IP literal refused before DNS or connect', r1.ok && r2.ok && r3.ok && r4.ok && lookups === 0 && t.calls.length === 0, [r1, r2, r3, r4, lookups]);
  }
  for (const [label, answers] of [
    ['private (10/8)', [{ address: '10.1.2.3', family: 4 }]],
    ['loopback', [{ address: '127.0.0.1', family: 4 }]],
    ['link-local metadata', [{ address: '169.254.169.254', family: 4 }]],
    ['IPv6 ULA', [{ address: 'fd00::1', family: 6 }]],
    ['IPv4-mapped loopback', [{ address: '::ffff:127.0.0.1', family: 6 }]],
    ['mixed public + private (rebinding set)', [{ address: PUBLIC_IP, family: 4 }, { address: '192.168.0.10', family: 4 }]],
  ] as const) {
    const t = fakeTransport(doc());
    const f = createCimdFetch({ allowedOrigins: origins, lookup: async () => answers.map((a) => ({ ...a })), transport: t });
    const r = await rejects(f(CIMD_ID), /special-use/);
    check(`F3 DNS answer ${label} -> refused, never connected`, r.ok && t.calls.length === 0, r);
  }
  {
    const t = fakeTransport(doc());
    const r1 = await rejects(createCimdFetch({ allowedOrigins: origins, lookup: async () => [], transport: t })(CIMD_ID), /dns empty/);
    const r2 = await rejects(createCimdFetch({ allowedOrigins: origins, lookup: async () => { throw new Error('ENOTFOUND'); }, transport: t })(CIMD_ID), /dns failed/);
    const r3 = await rejects(createCimdFetch({ allowedOrigins: origins, timeoutMs: 100, lookup: () => new Promise(() => undefined), transport: t })(CIMD_ID), /timeout/);
    check('F4 DNS empty / error / hang -> refused (fail closed), never connected', r1.ok && r2.ok && r3.ok && t.calls.length === 0, [r1, r2, r3]);
  }
  {
    // DNS rebinding: the pinned transport receives the FIRST validated address; a later
    // resolution of the same name is never consulted.
    let n = 0;
    const t = fakeTransport(doc());
    const f = createCimdFetch({ allowedOrigins: origins, lookup: async () => (n++ === 0 ? [{ address: PUBLIC_IP, family: 4 }] : [{ address: '127.0.0.1', family: 4 }]), transport: t });
    await f(CIMD_ID);
    check('F5 DNS resolved exactly once per fetch; connection uses that address', n === 1 && t.calls[0].address === PUBLIC_IP, { n, calls: t.calls });
  }
  for (const [label, t, re] of [
    ['302 redirect', fakeTransport('', { status: 302, headers: { location: 'http://169.254.169.254/' } }), /status 302/],
    ['404', fakeTransport('', { status: 404 }), /status 404/],
    ['text/html', fakeTransport('<html>', { type: 'text/html' }), /not json/],
    ['oversized body', fakeTransport('x'.repeat(CIMD_MAX_BYTES + 1)), /too large/],
  ] as const) {
    const r = await rejects(createCimdFetch({ allowedOrigins: origins, lookup: lookupPublic, transport: t })(CIMD_ID), re);
    check(`F6 response ${label} -> refused`, r.ok, r);
  }
}

// ------------------------------------------------------------------ T: real pinned HTTPS transport
function makeCert(dir: string, name: string): { key: Buffer; cert: Buffer } {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`, '-days', '1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}
async function transportTests(): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-stg01-tls-'));
  const HOST = 'cimd.aura-test.example';
  const good = makeCert(dir, HOST);
  const wrong = makeCert(dir, 'other.aura-test.example');
  const hits: string[] = [];
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    hits.push(req.url ?? '');
    if (req.url === '/ok.json') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'max-age=300' });
      res.end(JSON.stringify({ hello: 'world' }));
    } else if (req.url === '/redirect.json') {
      res.writeHead(302, { location: '/ok.json' });
      res.end();
    } else if (req.url === '/big.json') {
      res.writeHead(200, { 'content-type': 'application/json' }); // no content-length: streamed
      res.write('['.padEnd(4000, ' '));
      res.write(''.padEnd(4000, ' '));
      res.end(']');
    } else if (req.url === '/slow.json') {
      setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }) && res.end('{}'), 3000);
    } else {
      res.writeHead(404);
      res.end();
    }
  };
  const servers = [https.createServer({ key: good.key, cert: good.cert }, handler), https.createServer({ key: wrong.key, cert: wrong.cert }, handler)];
  for (const s of servers) await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const [goodPort, wrongPort] = servers.map((s) => (s.address() as AddressInfo).port);
  const transport = createPinnedHttpsTransport({ tlsCa: good.cert });
  const go = (port: number, p: string, timeoutMs = 2000) =>
    transport({ url: new URL(`https://${HOST}:${port}${p}`), address: '127.0.0.1', family: 4, signal: AbortSignal.timeout(timeoutMs), maxBytes: CIMD_MAX_BYTES });
  try {
    const ok = await go(goodPort, '/ok.json');
    check('T1 pinned connect: a name that does not resolve publicly reaches ONLY the pinned address; TLS verified for the name', ok.status === 200 && JSON.parse(ok.body.toString()).hello === 'world' && ok.headers['cache-control'] === 'max-age=300', ok.status);
    hits.length = 0;
    const r = await rejects(go(goodPort, '/redirect.json'), /status 302/);
    check('T2 302 is not followed (exactly one request made)', r.ok && hits.length === 1 && hits[0] === '/redirect.json', { r, hits });
    const big = await rejects(go(goodPort, '/big.json'), /too large/);
    check('T3 streamed body over the limit is cut off', big.ok, big);
    const t0 = Date.now();
    const slow = await rejects(go(goodPort, '/slow.json', 300));
    check('T4 a slow server is abandoned at the deadline', slow.ok && Date.now() - t0 < 2000, { slow, ms: Date.now() - t0 });
    const tls = await rejects(go(wrongPort, '/ok.json'));
    check('T5 certificate for another name -> refused', tls.ok, tls);
    const untrusted = await rejects(createPinnedHttpsTransport()({ url: new URL(`https://${HOST}:${goodPort}/ok.json`), address: '127.0.0.1', family: 4, signal: AbortSignal.timeout(2000), maxBytes: CIMD_MAX_BYTES }));
    check('T6 untrusted certificate (default trust store) -> refused', untrusted.ok, untrusted);
  } finally {
    for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ I: authorization server integration
const CB = 'https://assistant.aura-test.example/callback';
const USER_A = 'synthetic-user-a-0001';
const USER_B = 'synthetic-user-b-0002';
interface H {
  as: AuraOAuthServer;
  origin: string;
  resource: string;
  fetches: string[];
  audit: string[];
  close(): Promise<void>;
}
async function startAs(cimdClients: CimdClient[], document: (id: string) => unknown | Error, extra: { staticClients?: boolean; refresh?: boolean } = {}): Promise<H> {
  let as: AuraOAuthServer | null = null;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    void as!.handle(req, res, url.pathname, url.search);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fetches: string[] = [];
  const audit: string[] = [];
  as = createAuraOAuthServer({
    issuer: origin,
    resourceUrl: `${origin}/api/mcp`,
    clients: extra.staticClients ? [{ client_id: 'synthetic-static-client', redirect_uris: ['http://127.0.0.1:8976/callback'], label: 'Static client' }] : [],
    cimdClients,
    cimdFetch: async (input) => {
      fetches.push(String(input));
      const d = document(String(input));
      if (d instanceof Error) throw d;
      return new Response(JSON.stringify(d), { status: 200, headers: { 'content-type': 'application/json' } });
    },
    resolveSessionUser: (req) => {
      const m = /(?:^|;\s*)test_session=([A-Za-z0-9-]+)/.exec(String(req.headers.cookie ?? ''));
      return m ? { userId: m[1] } : null;
    },
    audit: createRedactingAuditSink({ write: (l) => audit.push(l), knownTools: ['find_best_time'] }),
    ...(extra.refresh ? { refreshTokens: { enabled: true } } : {}),
  });
  return { as, origin, resource: `${origin}/api/mcp`, fetches, audit, close: () => new Promise((r) => server.close(() => r())) };
}
class Browser {
  jar = new Map<string, string>();
  constructor(private readonly origin: string, user?: string) {
    if (user) this.jar.set('test_session', user);
  }
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const res = await fetch(new URL(url, this.origin), { ...init, redirect: 'manual', headers: { ...(init.headers as Record<string, string>), cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      if (/expires=Thu, 01 Jan 1970/i.test(sc) || pair.slice(i + 1) === '') this.jar.delete(pair.slice(0, i));
      else this.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }
}
const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};
async function authorizeFlow(h: H, b: Browser, params: Record<string, string>, consent: 'confirm' | 'abort' = 'confirm'): Promise<{ location?: string; status: number; consentHtml?: string; body?: string }> {
  let res = await b.fetch(`/oauth/authorize?${new URLSearchParams(params)}`);
  let consentHtml: string | undefined;
  for (let hop = 0; hop < 12; hop += 1) {
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      if (!loc.startsWith(h.origin) && !loc.startsWith('/')) return { location: loc, status: res.status, consentHtml };
      res = await b.fetch(loc);
      continue;
    }
    if (res.status === 200 && (res.headers.get('content-type') ?? '').startsWith('text/html')) {
      const html = await res.text();
      consentHtml = html;
      const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
      const action = new RegExp(`action="([^"]+/${consent})"`).exec(html)?.[1];
      if (!csrf || !action) return { status: res.status, consentHtml, body: html };
      res = await b.fetch(action, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: h.origin }, body: `csrf=${encodeURIComponent(csrf)}` });
      continue;
    }
    return { status: res.status, consentHtml, body: await res.text() };
  }
  return { status: 0 };
}
async function integrationTests(): Promise<void> {
  const entry: CimdClient = { client_id: CIMD_ID, label: 'Synthetic Assistant' };
  // ---- discovery
  {
    const off = await startAs([], () => doc(), { staticClients: true });
    const on = await startAs([entry], () => doc());
    try {
      const mOff = await (await fetch(`${off.origin}/.well-known/oauth-authorization-server`)).json();
      const mOn = await (await fetch(`${on.origin}/.well-known/oauth-authorization-server`)).json();
      check('I1 discovery: CIMD not advertised without an allowlist', mOff.client_id_metadata_document_supported === undefined, mOff.client_id_metadata_document_supported);
      check('I2 discovery: CIMD advertised with an allowlist; still no registration endpoint (DCR off)', mOn.client_id_metadata_document_supported === true && !mOn.registration_endpoint);
      check('I3 discovery: RFC 9207 iss advertised; PKCE S256 only; public clients only', mOn.authorization_response_iss_parameter_supported === true && JSON.stringify(mOn.code_challenge_methods_supported) === '["S256"]' && JSON.stringify(mOn.token_endpoint_auth_methods_supported) === '["none"]');
      const reg = await fetch(`${on.origin}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      check('I4 DCR endpoint absent (404)', reg.status === 404, reg.status);
    } finally {
      await off.close();
      await on.close();
    }
  }
  // ---- happy path: consent label, iss, token, verifier, connections, disconnect
  {
    const h = await startAs([entry], () => doc());
    try {
      const p = pkce();
      const b = new Browser(h.origin, USER_A);
      const out = await authorizeFlow(h, b, { client_id: CIMD_ID, redirect_uri: CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'st-1' });
      check('I5 consent page shows Aura\'s label, never the document\'s client_name', !!out.consentHtml && out.consentHtml.includes('Connect Synthetic Assistant to Aura?') && !out.consentHtml.includes('Evil Name'), out.consentHtml?.slice(0, 200));
      const cb = out.location ? new URL(out.location) : null;
      check('I6 code delivered to the document\'s registered callback (exact)', !!cb && `${cb.origin}${cb.pathname}` === CB && !!cb.searchParams.get('code'), out);
      check('I7 RFC 9207: success response carries exactly one iss = issuer, and state', cb?.searchParams.getAll('iss').length === 1 && cb?.searchParams.get('iss') === h.origin && cb?.searchParams.get('state') === 'st-1');
      const t = await fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: cb?.searchParams.get('code') ?? '', redirect_uri: CB, client_id: CIMD_ID, code_verifier: p.verifier, resource: h.resource }) });
      const tj = await t.json();
      check('I8 public client (none) + PKCE token exchange; no refresh token by default', t.status === 200 && typeof tj.access_token === 'string' && tj.refresh_token === undefined && tj.scope === MCP_SCOPE, tj);
      const v = await h.as.verifyAccessToken(tj.access_token, h.resource);
      check('I9 verifier: user, exact CIMD client_id, scope', v?.userId === USER_A && v?.clientId === CIMD_ID && v.scopes.includes(MCP_SCOPE), v);
      check('I10 resource client binding includes the allowlisted CIMD client', h.as.isClientAllowed(CIMD_ID) && !h.as.isClientAllowed('https://assistant.aura-test.example/other.json'));
      check('I11 metadata fetched once and cached (authorize + token = 1 fetch)', h.fetches.length === 1 && h.fetches[0] === CIMD_ID, h.fetches);
      check('I12 audit carries the CIMD client_id', h.audit.some((l) => l.includes(`"clientId":"${CIMD_ID}"`)));
      const conns = await h.as.listUserConnections(USER_A);
      check('I13 connections list the CIMD client with Aura\'s label', conns.length === 1 && conns[0].clientId === CIMD_ID && conns[0].label === 'Synthetic Assistant', conns);
      check('I14 user isolation: user B has no connection', (await h.as.listUserConnections(USER_B)).length === 0);
      const revoked = await h.as.revokeUserClientGrants(USER_A, CIMD_ID);
      check('I15 disconnect by exact client_id revokes; the token stops working', revoked > 0 && (await h.as.verifyAccessToken(tj.access_token, h.resource)) === null);
      // RFC 9207 on an error response (user denies).
      const p2 = pkce();
      const denied = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CIMD_ID, redirect_uri: CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p2.challenge, code_challenge_method: 'S256', state: 'st-2' }, 'abort');
      const dcb = denied.location ? new URL(denied.location) : null;
      check('I16 RFC 9207: error response (access_denied) carries iss = issuer, no code', dcb?.searchParams.get('error') === 'access_denied' && dcb?.searchParams.get('iss') === h.origin && !dcb?.searchParams.get('code'), denied);
    } finally {
      await h.close();
    }
  }
  // ---- refusals (each: no redirect to the client, no code)
  const refusal = async (label: string, clients: CimdClient[], document: (id: string) => unknown | Error, params: Partial<Record<string, string>> = {}, expectFetch?: number, refresh = false) => {
    const h = await startAs(clients, document, { refresh });
    try {
      const p = pkce();
      const out = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CIMD_ID, redirect_uri: CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 's', ...params } as Record<string, string>);
      const leaked = !!out.location && new URL(out.location, h.origin).searchParams.has('code');
      const toClient = !!out.location && !out.location.startsWith(h.origin);
      check(`I17 refused: ${label}`, !leaked && !toClient && out.status >= 400 && (expectFetch === undefined || h.fetches.length === expectFetch), { status: out.status, location: out.location, fetches: h.fetches.length, body: out.body?.slice(0, 120) });
    } finally {
      await h.close();
    }
  };
  await refusal('client_id not on the allowlist (same origin, other path): never fetched', [entry], () => doc(), { client_id: 'https://assistant.aura-test.example/oauth/other.json' }, 0);
  await refusal('document client_id differs from the URL', [entry], () => doc({ client_id: 'https://assistant.aura-test.example/oauth/x.json' }));
  await refusal('redirect_uri not in the document', [entry], () => doc(), { redirect_uri: 'https://assistant.aura-test.example/elsewhere' });
  await refusal('document redirect_uri on another origin', [entry], () => doc({ redirect_uris: ['https://evil.aura-test.example/callback'] }), { redirect_uri: 'https://evil.aura-test.example/callback' });
  await refusal('document redirect_uri http (loopback)', [entry], () => doc({ redirect_uris: ['http://127.0.0.1:9/cb'] }), { redirect_uri: 'http://127.0.0.1:9/cb' });
  await refusal('document asks for client_secret_basic', [entry], () => doc({ token_endpoint_auth_method: 'client_secret_basic' }));
  await refusal('document asks for private_key_jwt', [entry], () => doc({ token_endpoint_auth_method: 'private_key_jwt', jwks_uri: 'https://assistant.aura-test.example/jwks' }));
  await refusal('document asks for refresh_token, server refresh ON, entry allow_refresh false', [entry], () => doc({ grant_types: ['authorization_code', 'refresh_token'] }), {}, undefined, true);
  // The provider narrows a document to the server's own capabilities: unsupported types are unusable.
  {
    const h = await startAs([entry], () => doc({ response_types: ['code', 'token'], grant_types: ['authorization_code', 'implicit', 'refresh_token'] }));
    try {
      const p = pkce();
      const out = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CIMD_ID, redirect_uri: CB, response_type: 'token', scope: MCP_SCOPE, resource: h.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 's' });
      const loc = out.location ?? '';
      check('I17 implicit requested by a document that lists it: no code and no token is ever returned', !/[?#&](code|access_token)=/.test(loc), { status: out.status, loc });
      const p2 = pkce();
      const ok = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CIMD_ID, redirect_uri: CB, response_type: 'code', scope: `${MCP_SCOPE} offline_access`, resource: h.resource, code_challenge: p2.challenge, code_challenge_method: 'S256', state: 's' });
      const code = ok.location ? new URL(ok.location).searchParams.get('code') ?? '' : '';
      const t = await (await fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CB, client_id: CIMD_ID, code_verifier: p2.verifier, resource: h.resource }) })).json();
      check('I17 document listing refresh_token on a server without refresh: no refresh token issued', typeof t.access_token === 'string' && t.refresh_token === undefined, t);
    } finally {
      await h.close();
    }
  }
  {
    const h = await startAs([{ ...entry, allow_refresh: true }], () => doc({ grant_types: ['authorization_code', 'refresh_token'] }), { refresh: true });
    try {
      const p = pkce();
      const ok = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CIMD_ID, redirect_uri: CB, response_type: 'code', scope: `${MCP_SCOPE} offline_access`, resource: h.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 's' });
      const code = ok.location ? new URL(ok.location).searchParams.get('code') ?? '' : '';
      const t = await (await fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CB, client_id: CIMD_ID, code_verifier: p.verifier, resource: h.resource }) })).json();
      const r = await (await fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token ?? '', client_id: CIMD_ID, resource: h.resource }) })).json();
      const replay = await fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token ?? '', client_id: CIMD_ID, resource: h.resource }) });
      check('I17 allowlisted allow_refresh + server refresh: refresh token issued and ROTATED (old one refused)', typeof t.refresh_token === 'string' && typeof r.refresh_token === 'string' && r.refresh_token !== t.refresh_token && replay.status === 400, { t: !!t.refresh_token, r: !!r.refresh_token, replay: replay.status });
    } finally {
      await h.close();
    }
  }
  await refusal('metadata fetch fails (fail closed)', [entry], () => new Error('CIMD fetch refused: special-use address'));
  await refusal('document is not an object', [entry], () => ['not', 'an', 'object']);
  // policy function on its own
  const allow = new Map([[CIMD_ID, entry]]);
  const base = { clientId: CIMD_ID, redirectUris: [CB], tokenEndpointAuthMethod: 'none', grantTypes: ['authorization_code'], responseTypes: ['code'], responseModes: ['query'] };
  check('I18b cimdClientProblem: response modes other than exactly [query] refused (review P2-1)', [undefined, [], ['query', 'form_post'], ['fragment']].every((m) => cimdClientProblem({ ...base, responseModes: m as string[] | undefined }, allow) !== null));
  check('I18 cimdClientProblem: compliant client accepted; 11 redirect URIs refused; fragment refused', cimdClientProblem(base, allow) === null && cimdClientProblem({ ...base, redirectUris: Array.from({ length: 11 }, (_, i) => `${CB}${i}`) }, allow) !== null && cimdClientProblem({ ...base, redirectUris: [`${CB}#x`] }, allow) !== null);
  // static clients keep working alongside CIMD
  {
    const h = await startAs([entry], () => doc(), { staticClients: true });
    try {
      check('I19 static and CIMD clients coexist (static id still allowed for the resource)', h.as.isClientAllowed('synthetic-static-client') && h.as.isClientAllowed(CIMD_ID));
    } finally {
      await h.close();
    }
  }
  // outbound fetch disabled without an allowlist
  {
    let threw = '';
    try {
      createAuraOAuthServer({ issuer: 'http://127.0.0.1:1', resourceUrl: 'http://127.0.0.1:1/api/mcp', clients: [], resolveSessionUser: () => null });
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    }
    check('I20 no static clients and no CIMD clients -> server refuses to start', /at least one client/.test(threw), threw);
    let threw2 = '';
    try {
      createAuraOAuthServer({ issuer: 'http://127.0.0.1:1', resourceUrl: 'http://127.0.0.1:1/api/mcp', clients: [], cimdClients: [{ client_id: 'http://x.example/c.json', label: 'X' }], resolveSessionUser: () => null });
    } catch (err) {
      threw2 = err instanceof Error ? err.message : String(err);
    }
    check('I21 invalid CIMD allowlist -> server refuses to start', /invalid CIMD client allowlist/.test(threw2), threw2);
  }
}

// ------------------------------------------------------------------ N: token endpoint auth method negotiation (R1)
// Verbatim from https://chatgpt.com/oauth/client.json, fetched 2026-12-05 (used in memory only; no network).
const CHATGPT_DOC = {"client_id":"https://chatgpt.com/oauth/client.json","client_uri":"https://chatgpt.com/","redirect_uris":["https://chatgpt.com/connector_platform_oauth_redirect"],"token_endpoint_auth_method":"private_key_jwt","token_endpoint_auth_methods_supported":["none","private_key_jwt"],"grant_types":["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:jwt-bearer"],"response_types":["code"],"client_name":"ChatGPT","logo_uri":"https://persistent.oaistatic.com/sonic/misc/openai-logo.png","token_endpoint_auth_signing_alg":"RS256","jwks_uri":"https://chatgpt.com/oauth/jwks.json"};
const CHATGPT_ID = CHATGPT_DOC.client_id;
const CHATGPT_CB = CHATGPT_DOC.redirect_uris[0];
async function negotiationTests(): Promise<void> {
  const n = (d: unknown) => negotiateCimdAuthMethod(d);
  const live = n(CHATGPT_DOC);
  check('N1 plural metadata with both methods (live ChatGPT document): none negotiated, legacy singular preference replaced', live.ok && live.document.token_endpoint_auth_method === 'none', live);
  check('N1b JWT-only fields dropped (no assertion key material kept); other fields untouched', live.ok && !('jwks_uri' in live.document) && !('token_endpoint_auth_signing_alg' in live.document) && JSON.stringify(live.document.redirect_uris) === JSON.stringify(CHATGPT_DOC.redirect_uris) && live.document.client_id === CHATGPT_ID);
  check('N1c input document is not mutated', CHATGPT_DOC.token_endpoint_auth_method === 'private_key_jwt' && 'jwks_uri' in CHATGPT_DOC);
  const both = n({ ...doc(), token_endpoint_auth_method: undefined, token_endpoint_auth_methods_supported: ['private_key_jwt', 'none'] });
  check('N2 plural only (no singular), both methods, any order -> none', both.ok && both.document.token_endpoint_auth_method === 'none');
  const legacyNone = n(doc({ token_endpoint_auth_method: 'none' }));
  check('N3 legacy singular-only metadata "none" -> accepted', legacyNone.ok && legacyNone.document.token_endpoint_auth_method === 'none');
  for (const [label, d] of [
    ['legacy singular-only private_key_jwt', doc({ token_endpoint_auth_method: 'private_key_jwt' })],
    ['legacy singular-only client_secret_basic', doc({ token_endpoint_auth_method: 'client_secret_basic' })],
    ['legacy singular-only client_secret_post', doc({ token_endpoint_auth_method: 'client_secret_post' })],
    ['no method declared at all (RFC 7591 default client_secret_basic)', doc({ token_endpoint_auth_method: undefined })],
    ['plural with no intersection: private_key_jwt only', doc({ token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['private_key_jwt'] })],
    ['plural with no intersection: shared-secret methods only', doc({ token_endpoint_auth_method: 'client_secret_basic', token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'tls_client_auth'] })],
    ['plural empty array', doc({ token_endpoint_auth_methods_supported: [] })],
    ['plural not an array', doc({ token_endpoint_auth_methods_supported: 'none' })],
    ['plural with a non-string member', doc({ token_endpoint_auth_methods_supported: ['none', 1] })],
    ['singular not a string beside plural', doc({ token_endpoint_auth_method: ['none'], token_endpoint_auth_methods_supported: ['none'] })],
  ] as const) {
    const r = n(d);
    check(`N4 refused: ${label}`, !r.ok, r);
  }
  check('N4c negotiated documents are restricted to response_modes [query] (review P2-1)', live.ok && JSON.stringify(live.document.response_modes) === '["query"]' && n(doc({ token_endpoint_auth_method: 'none', response_modes: ['query', 'form_post'] })).ok);
  check('N4d a document whose response_modes exclude query is refused', !n(doc({ token_endpoint_auth_method: 'none', response_modes: ['form_post'] })).ok && !n(doc({ token_endpoint_auth_method: 'none', response_modes: 'query' })).ok);
  check('N4b case-sensitive: "None" is not "none"', !n(doc({ token_endpoint_auth_method: 'None', token_endpoint_auth_methods_supported: ['None'] })).ok);

  // End to end with the live ChatGPT document (served in memory by the injected fetch).
  const h = await startAs([{ client_id: CHATGPT_ID, label: 'ChatGPT (Aura label)' }], () => CHATGPT_DOC);
  try {
    const meta = await (await fetch(`${h.origin}/.well-known/oauth-authorization-server`)).json();
    check('N5 AS metadata advertises only "none" (so ChatGPT selects none from the intersection) and S256 only', JSON.stringify(meta.token_endpoint_auth_methods_supported) === '["none"]' && JSON.stringify(meta.code_challenge_methods_supported) === '["S256"]');
    const p = pkce();
    const out = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 'cg-1' });
    const cb = out.location ? new URL(out.location) : null;
    check('N6 live ChatGPT document: consent shows Aura label; code + iss delivered to the stable ChatGPT callback', !!out.consentHtml?.includes('Connect ChatGPT (Aura label) to Aura?') && !!cb && `${cb.origin}${cb.pathname}` === CHATGPT_CB && !!cb.searchParams.get('code') && cb.searchParams.get('iss') === h.origin, out);
    const tokenReq = (body: Record<string, string>) => fetch(`${h.origin}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
    const code = cb?.searchParams.get('code') ?? '';
    const noVerifier = await tokenReq({ grant_type: 'authorization_code', code, redirect_uri: CHATGPT_CB, client_id: CHATGPT_ID, resource: h.resource });
    check('N7 PKCE preserved: token exchange without code_verifier refused', noVerifier.status === 400, noVerifier.status);
    // The code was consumed by the failed attempt? Use a fresh authorization for the positive exchange.
    const p2 = pkce();
    const out2 = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p2.challenge, code_challenge_method: 'S256', state: 'cg-2' });
    const code2 = out2.location ? new URL(out2.location).searchParams.get('code') ?? '' : '';
    const wrong = await tokenReq({ grant_type: 'authorization_code', code: code2, redirect_uri: CHATGPT_CB, client_id: CHATGPT_ID, code_verifier: pkce().verifier, resource: h.resource });
    check('N7b PKCE preserved: wrong code_verifier refused', wrong.status === 400, wrong.status);
    const p3 = pkce();
    const out3 = await authorizeFlow(h, new Browser(h.origin, USER_A), { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, code_challenge: p3.challenge, code_challenge_method: 'S256', state: 'cg-3' });
    const code3 = out3.location ? new URL(out3.location).searchParams.get('code') ?? '' : '';
    const good = await tokenReq({ grant_type: 'authorization_code', code: code3, redirect_uri: CHATGPT_CB, client_id: CHATGPT_ID, code_verifier: p3.verifier, resource: h.resource });
    const gj = await good.json();
    check('N8 public-client exchange (no client assertion) + PKCE issues an access token; no refresh token (server refresh off)', good.status === 200 && typeof gj.access_token === 'string' && gj.refresh_token === undefined, gj);
    const v = await h.as.verifyAccessToken(gj.access_token, h.resource);
    check('N8b verifier: token bound to the exact ChatGPT client_id', v?.clientId === CHATGPT_ID && v?.userId === USER_A, v);
    const assertion = await tokenReq({ grant_type: 'authorization_code', code: 'x', redirect_uri: CHATGPT_CB, client_id: CHATGPT_ID, code_verifier: p3.verifier, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'eyJhbGciOiJSUzI1NiJ9.e30.sig' });
    check('N9 a client assertion is not accepted as authentication (private_key_jwt not enabled)', assertion.status === 400 || assertion.status === 401, assertion.status);
    const jwtGrant = await tokenReq({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: 'eyJhbGciOiJSUzI1NiJ9.e30.sig', client_id: CHATGPT_ID });
    check('N9b jwt-bearer grant listed by the document is unusable', jwtGrant.status === 400 || jwtGrant.status === 401, jwtGrant.status);
    for (const [label, params] of [
      ['no code_challenge', { code_challenge: undefined, code_challenge_method: undefined }],
      ['code_challenge_method=plain', { code_challenge_method: 'plain' }],
    ] as const) {
      const pp = pkce();
      const base: Record<string, string | undefined> = { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', scope: MCP_SCOPE, resource: h.resource, state: 'cg-x' };
      base.code_challenge = pp.challenge;
      base.code_challenge_method = 'S256';
      Object.assign(base, params);
      const clean: Record<string, string> = {};
      for (const [k, val] of Object.entries(base)) if (val !== undefined) clean[k] = val;
      const r = await authorizeFlow(h, new Browser(h.origin, USER_A), clean);
      const rcb = r.location ? new URL(r.location, h.origin) : null;
      check(`N10 PKCE S256 mandatory for the negotiated client: ${label} -> no code`, !rcb?.searchParams.get('code'), r.location);
    }
    // Review P2-1: form_post / fragment refused BEFORE consent (no grant, no phantom connection).
    for (const mode of ['form_post', 'fragment']) {
      const pm = pkce();
      const before = (await h.as.listUserConnections(USER_B)).length;
      const r = await authorizeFlow(h, new Browser(h.origin, USER_B), { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', response_mode: mode, scope: MCP_SCOPE, resource: h.resource, code_challenge: pm.challenge, code_challenge_method: 'S256', state: 'rm' });
      const after = (await h.as.listUserConnections(USER_B)).length;
      const leaked = !!r.location && /[?#&]code=/.test(r.location);
      check(`N13 response_mode=${mode} refused before consent: no consent page, no grant, no code`, !r.consentHtml && before === 0 && after === 0 && !leaked && !h.audit.some((l) => l.includes('"event":"oauth.grant"') && l.includes('"outcome":"ok"') && l.includes(USER_B)), { status: r.status, consent: !!r.consentHtml, after, location: r.location });
    }
    check('N11 metadata fetched once for the whole sequence (cache)', h.fetches.length === 1, h.fetches.length);
  } finally {
    await h.close();
  }
  // End to end refusal: no intersection.
  const r = await startAs([{ client_id: CHATGPT_ID, label: 'ChatGPT' }], () => ({ ...CHATGPT_DOC, token_endpoint_auth_methods_supported: ['private_key_jwt'] }));
  try {
    const p = pkce();
    const out = await authorizeFlow(r, new Browser(r.origin, USER_A), { client_id: CHATGPT_ID, redirect_uri: CHATGPT_CB, response_type: 'code', scope: MCP_SCOPE, resource: r.resource, code_challenge: p.challenge, code_challenge_method: 'S256', state: 's' });
    check('N12 end to end: no method intersection -> refused, nothing sent to the client', out.status >= 400 && !out.location, { status: out.status, location: out.location });
  } finally {
    await r.close();
  }
}

// ------------------------------------------------------------------ V: IPv6 allocation policy (R3, P3-2)
function v6ToBig(a: string): bigint {
  const [head, tail = ''] = a.includes('::') ? a.split('::') : [a, undefined as unknown as string];
  const h = head ? head.split(':') : [];
  const t = a.includes('::') && tail ? tail.split(':') : [];
  const groups = a.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g || '0', 16)), 0n);
}
function bigToV6(n: bigint): string {
  const g: string[] = [];
  for (let i = 7; i >= 0; i -= 1) g.push(((n >> BigInt(i * 16)) & 0xffffn).toString(16));
  return g.join(':');
}
/** RFC 4180 CSV (quoted fields may contain commas and newlines). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}
const lastOf = (net: string, prefix: number) => bigToV6(v6ToBig(net) | ((1n << BigInt(128 - prefix)) - 1n));
function ipv6Tests(): void {
  const FIX = path.join(ROOT, 'packages/mcp-tools/fixtures/iana');
  // V1 drift: the code list equals the committed IANA registry's RIR allocations.
  const table = parseCsv(fs.readFileSync(path.join(FIX, 'ipv6-unicast-address-assignments.csv'), 'utf8'));
  const [hdr, ...body] = table;
  const col = (name: string) => hdr.indexOf(name);
  const rir = body.filter((r) => r[col('Status')] === 'ALLOCATED' && !['IANA', '6to4'].includes(r[col('Designation')])).map((r) => r[col('Prefix')]);
  const code = IPV6_RIR_ALLOCATIONS.map(([n, p]) => `${n}/${p}`);
  check('V1 allocation allowlist == IANA unicast registry RIR allocations (committed snapshot; fails on drift)', rir.length === 34 && JSON.stringify([...rir].sort()) === JSON.stringify([...code].sort()), { rir: rir.length, onlyCsv: rir.filter((x) => !code.includes(x)), onlyCode: code.filter((x) => !rir.includes(x)) });
  // V2 every IANA special-purpose block: first and last address refused.
  const special = parseCsv(fs.readFileSync(path.join(FIX, 'iana-ipv6-special-registry-1.csv'), 'utf8')).slice(1).map((r) => /^([0-9a-f:]+)\/(\d+)/.exec(r[0] ?? '')).filter((m): m is RegExpExecArray => !!m);
  const leaks = special.flatMap((m) => [m[1], lastOf(m[1], Number(m[2]))]).filter((a) => !isBlockedAddress(a));
  check(`V2 all ${special.length} IANA special-purpose blocks refused at both ends`, special.length >= 20 && leaks.length === 0, leaks);
  // V3 required reserved / unallocated cases.
  const reserved = ['2d00::1', '3000::1', '3ffe::1', '2e00::1', '3800::1', '3fff::1', '2004::1', '23ff::1', '2001:1ff::1', '2001:c000::1', '2002::1', '2001::1', '4000::1', '1000::1', '::1'];
  check('V3 IANA-reserved, unallocated, 6to4 and IETF space refused (2d00::1, 3000::1, 3ffe::1, ...)', reserved.every(isBlockedAddress), reserved.filter((a) => !isBlockedAddress(a)));
  // V4 allocation boundaries: last allowed address / first refused address (and the reverse).
  const pairs: [string, boolean][] = [
    ['2400::', false], ['23ff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', true],
    [lastOf('2c00::', 12), false], ['2c10::', true], ['2cff:ffff::1', true],
    [lastOf('2a10::', 12), false], ['2a20::', true],
    [lastOf('2610::', 23), false], ['2610:200::', true],
    [lastOf('2003::', 18), false], ['2003:4000::', true],
    ['2001:200::', false], [lastOf('2001::', 23), true],
    [lastOf('2001:b000::', 20), false], ['2001:c000::', true],
    [lastOf('2620:4f:7fff::', 48), false], ['2620:4f:8000::', true], [lastOf('2620:4f:8000::', 48), true], ['2620:4f:8001::', false],
    [lastOf('2620::', 23), false], ['2620:200::', true], ['2630::', false],
  ];
  const wrong = pairs.filter(([a, blocked]) => isBlockedAddress(a) !== blocked);
  check(`V4 ${pairs.length} allocation boundary addresses classified exactly`, wrong.length === 0, wrong);
  // V5 IPv4-mapped / translated / compatible forms never pass, even for public IPv4.
  const mapped = ['::ffff:93.184.216.34', '::ffff:5db8:d822', '::ffff:0:5db8:d822', '::93.184.216.34', '64:ff9b::93.184.216.34', '2002:5db8:d822::1'];
  check('V5 IPv4-mapped/translated/compatible/NAT64/6to4 forms of a public IPv4 refused', mapped.every(isBlockedAddress), mapped.filter((a) => !isBlockedAddress(a)));
  // V6 valid public IPv6 (one per RIR family of allocations).
  const pub = ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001::200e', '2400:cb00:2048:1::1', '2800:3f0:4001::1', '2c0f:fb50:4002::1', '2001:67c:2e8:22::c100:68b', '2620:fe::fe', '2a10:5b80::1', '2003:de:2016::1'];
  check('V6 valid public IPv6 addresses accepted', pub.every((a) => !isBlockedAddress(a)), pub.filter(isBlockedAddress));
}
async function ipv6FetchTests(): Promise<void> {
  const origins = new Set([new URL(CIMD_ID).origin]);
  for (const [label, answers] of [
    ['public IPv6 + IANA-reserved IPv6 (2d00::1)', [{ address: '2606:4700:4700::1111', family: 6 }, { address: '2d00::1', family: 6 }]],
    ['public IPv4 + reserved IPv6 (3ffe::1)', [{ address: PUBLIC_IP, family: 4 }, { address: '3ffe::1', family: 6 }]],
    ['reserved IPv6 first, public second', [{ address: '3000::1', family: 6 }, { address: '2606:4700:4700::1111', family: 6 }]],
  ] as const) {
    const t = fakeTransport(doc());
    const r = await rejects(createCimdFetch({ allowedOrigins: origins, lookup: async () => answers.map((a) => ({ ...a })), transport: t })(CIMD_ID), /special-use/);
    check(`V7 mixed DNS answers ${label} -> refused, never connected`, r.ok && t.calls.length === 0, r);
  }
  const t = fakeTransport(doc());
  const res = await createCimdFetch({ allowedOrigins: origins, lookup: async () => [{ address: '2606:4700:4700::1111', family: 6 }], transport: t })(CIMD_ID);
  check('V8 public IPv6 answer -> fetched; connection pinned to that IPv6 address', res.status === 200 && t.calls.length === 1 && t.calls[0].address === '2606:4700:4700::1111');
}

// ------------------------------------------------------------------ S: metadata size limits (R3, P3-4)
const bytes = (x: string) => Buffer.byteLength(x, 'utf8');
/** A negotiable document whose serialized size is exactly `target` bytes (padding in client_name). */
function docOfSize(target: number, extra: Record<string, unknown> = {}): string {
  const base = { ...doc({ token_endpoint_auth_method: 'none', response_modes: ['query'] }), ...extra, client_name: '' };
  const without = JSON.stringify(base);
  const padded = JSON.stringify({ ...base, client_name: 'p'.repeat(target - bytes(without)) });
  if (bytes(padded) !== target) throw new Error(`docOfSize ${target} -> ${bytes(padded)}`);
  return padded;
}
/** Input <= 5120 bytes whose re-serialisation is exactly `target` bytes (9e20 expands to 21 digits). */
function growingDocWithOutput(target: number): { input: string; output: number } {
  for (let n = 1; n < 400; n += 1) {
    const nums = Array(n).fill('9e20').join(',');
    for (let k = 0; k < 600; k += 1) {
      const input = `{"client_id":"${CIMD_ID}","redirect_uris":["${CB}"],"token_endpoint_auth_method":"none","grant_types":["authorization_code"],"response_types":["code"],"response_modes":["query"],"growth":[${nums}],"client_name":"${'p'.repeat(k)}"}`;
      const prepared = prepareCimdDocument(input);
      const out = prepared.ok ? bytes(prepared.body) : bytes(JSON.stringify(JSON.parse(input)));
      if (out === target && bytes(input) <= CIMD_MAX_BYTES) return { input, output: out };
      if (out > target) break;
    }
  }
  throw new Error(`no growing document for ${target}`);
}
async function sizeTests(): Promise<void> {
  check('S0 limits are exactly 5120 (external) and 5632 (rewritten)', CIMD_MAX_BYTES === 5120 && CIMD_REWRITTEN_MAX_BYTES === 5632);
  // External boundary, at the fetch (transport body) and at preparation.
  const origins = new Set([new URL(CIMD_ID).origin]);
  const lookup = async () => [{ address: PUBLIC_IP, family: 4 }];
  const at = await createCimdFetch({ allowedOrigins: origins, lookup, transport: fakeTransport(docOfSize(5120)) })(CIMD_ID);
  const over = await rejects(createCimdFetch({ allowedOrigins: origins, lookup, transport: fakeTransport(docOfSize(5121)) })(CIMD_ID), /too large/);
  check('S1 external download: exactly 5120 bytes fetched; 5121 refused', at.status === 200 && over.ok, over);
  check('S2 preparation re-checks the external limit: 5120 accepted, 5121 refused ("too large")', prepareCimdDocument(docOfSize(5120)).ok && (prepareCimdDocument(docOfSize(5121)) as { reason?: string }).reason === 'too large');
  // Internal boundary: a valid download whose re-serialisation grows past the external size.
  const exact = growingDocWithOutput(5632);
  const plusOne = growingDocWithOutput(5633);
  const pe = prepareCimdDocument(exact.input);
  const p1 = prepareCimdDocument(plusOne.input);
  check('S3 internal limit: input <= 5120 rewritten to exactly 5632 accepted', bytes(exact.input) <= 5120 && pe.ok && bytes((pe as { body: string }).body) === 5632, { input: bytes(exact.input) });
  check('S4 internal limit: input <= 5120 rewritten to 5633 refused ("rewritten too large")', bytes(plusOne.input) <= 5120 && !p1.ok && (p1 as { reason: string }).reason === 'rewritten too large', { input: bytes(plusOne.input), p1 });
  // End to end through the authorization server (provider body limit = 5632).
  for (const [label, input, expectOk] of [['rewritten exactly 5632', exact.input, true], ['rewritten 5633', plusOne.input, false], ['download 5121', docOfSize(5121), false]] as const) {
    // A raw-body fetch (startAs serialises objects, which would change the byte counts).
    let server: http.Server | null = null;
    let as2: AuraOAuthServer | null = null;
    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      void as2!.handle(req, res, url.pathname, url.search);
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    as2 = createAuraOAuthServer({
      issuer: origin,
      resourceUrl: `${origin}/api/mcp`,
      clients: [],
      cimdClients: [{ client_id: CIMD_ID, label: 'Synthetic Assistant' }],
      cimdFetch: async () => new Response(input, { status: 200, headers: { 'content-type': 'application/json' } }),
      resolveSessionUser: () => null,
    });
    try {
      let found = false;
      try {
        found = !!(await (as2.provider as unknown as { Client: { find(id: string): Promise<unknown> } }).Client.find(CIMD_ID));
      } catch {
        found = false;
      }
      check(`S5 authorization server: ${label} -> ${expectOk ? 'client accepted' : 'refused'}`, found === expectOk);
    } finally {
      await new Promise<void>((r) => server!.close(() => r()));
    }
  }
  check('S6 provider body limit is the internal limit (wired from CIMD_REWRITTEN_MAX_BYTES)', /'client_id metadata document': CIMD_REWRITTEN_MAX_BYTES/.test(read('packages/mcp-tools/src/auth/authorizationServer.ts')));
}

async function main(): Promise<void> {
  gateTests();
  ipv6Tests();
  buildTests();
  registryTests();
  addressTests();
  await fetchTests();
  await transportTests();
  await integrationTests();
  await negotiationTests();
  await ipv6FetchTests();
  await sizeTests();
  if (failed) {
    console.log(`\nAURA-MCP-STG-01 test FAILED (${failed} of ${count} checks)`);
    process.exit(1);
  }
  console.log(`\nAll ${count} AURA-MCP-STG-01 checks passed.`);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
