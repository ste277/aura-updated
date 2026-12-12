/**
 * AURA-MCP-PROD-OPTIN -- Production MCP opt-in (disabled by default), offline.
 *
 * Synthetic values only. No network, no database, no deployment, no secrets.
 *   B  build marker (apps/web/mcpRemoteBuild.js) and next.config: only the pinned Production project's
 *      production target WITH the explicit opt-in becomes a production-remote build
 *   G  runtime gate resolveProductionRemote: positive control with synthetic pins, then every
 *      missing / invalid / inconsistent configuration is refused (project, opt-in, target, session
 *      secret, origin, readiness, database identity, Production-only keys distinct from staging,
 *      pinned client / refresh / limit configuration)
 *   D  default: the reviewed pins are EMPTY, so no environment can enable Production MCP
 *   R  runtime wrapper (resolveRuntimeMcpAuthMode) and staging behaviour unchanged
 *   S  scripts/mcp-production-pins.js computes exactly the gate's pins and prints no secret
 *   W  every literal build guard admits production-remote and nothing else new
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { createHash, generateKeyPairSync } from 'crypto';
import { ephemeralOAuthKeys } from '../packages/mcp-tools/src/auth/keys';
import {
  isMcpAuthEnabled,
  jwkThumbprint,
  PRODUCTION_ACTIVATION_PINS,
  PRODUCTION_PROJECT_ID,
  PRODUCTION_REMOTE_ORIGIN,
  productionConfigDigest,
  productionKeyCommitment,
  resolveMcpAuthMode,
  resolveProductionRemote,
  resolveRuntimeMcpAuthMode,
  resolveStagingRemote,
  STAGING_PROJECT_IDS,
  STAGING_REMOTE_ORIGIN,
  type McpAuthMode,
  type ProductionActivationPins,
} from '../apps/web/lib/mcpAuthGate';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const buildFlag = require('../apps/web/mcpRemoteBuild') as { mcpRemoteBuildFlag(env: Record<string, string | undefined>): string; PRODUCTION_REMOTE: string };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const dbGuard = require('../apps/web/scripts/check-db-identity') as { evaluate(env: Record<string, string | undefined>, o?: { stagingDbHostSha256?: string[] }): { ok: boolean; code: string } };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pinTool = require('../apps/web/scripts/mcp-production-pins') as {
  pins(env: Record<string, string | undefined>): Pick<ProductionActivationPins, 'dbHostSha256' | 'signingKeyThumbprints' | 'secretCommitments' | 'configDigest'>;
  stagingLists(env: Record<string, string | undefined>): Pick<ProductionActivationPins, 'stagingThumbprints' | 'stagingCommitments'>;
};

let failed = 0;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  if (!ok) failed += 1;
}
const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
type Env = Record<string, string | undefined>;

const PROD_DB_HOST = 'ep-synthetic-production-111.us-east-1.aws.neon.tech';
const STAGING_DB_HOST = 'ep-synthetic-staging-000.us-east-1.aws.neon.tech';
const prodUrl = `postgresql://aura_prod:synthetic-pw@${PROD_DB_HOST}/aura_prod?sslmode=require`;
const prodPooledUrl = `postgresql://aura_prod:synthetic-pw@ep-synthetic-production-111-pooler.us-east-1.aws.neon.tech/aura_prod?sslmode=require`;
const stagingUrl = `postgresql://aura_staging:synthetic-pw@${STAGING_DB_HOST}/aura_staging?sslmode=require`;
const otherProdLikeUrl = 'postgresql://aura_prod:synthetic-pw@ep-synthetic-other-222.us-east-1.aws.neon.tech/aura_prod?sslmode=require';
/** The REAL database identity guard with a synthetic staging pin. */
const testDbIdentity = (env: Env) => dbGuard.evaluate(env, { stagingDbHostSha256: [sha(STAGING_DB_HOST)] });
const keys = ephemeralOAuthKeys();
const tagged = (s: string) => `base64url:${Buffer.from(s).toString('base64url')}`;

function prodEnv(over: Env = {}): Env {
  return {
    NODE_ENV: 'production',
    VERCEL: '1',
    VERCEL_ENV: 'production',
    VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID,
    AURA_MCP_AUTH_MODE: 'production-remote',
    AUTH_SECRET: 'synthetic-production-session-secret-0123456789abcdef',
    AURA_MCP_REMOTE_ENABLED: '1',
    AURA_MCP_RESOURCE_URL: `${PRODUCTION_REMOTE_ORIGIN}/api/mcp`,
    AURA_MCP_AUTHORIZATION_SERVER: PRODUCTION_REMOTE_ORIGIN,
    AURA_MCP_OAUTH_STORE: 'postgres',
    AURA_MCP_CLIENT_ADDRESS_SOURCE: 'header:x-vercel-forwarded-for',
    AURA_MCP_OAUTH_JWKS: JSON.stringify(keys.jwks),
    AURA_MCP_OAUTH_COOKIE_KEYS: tagged('synthetic-prod-cookie-key-0123456789abcdefgh'),
    AURA_MCP_OAUTH_PAIRWISE_SALT: tagged('synthetic-prod-pairwise-salt-0123456789abcdef'),
    AURA_MCP_AUDIT_KEY: tagged('synthetic-prod-audit-key-z-0123456789abcdefgh'),
    AURA_MCP_OAUTH_CIMD_CLIENTS: JSON.stringify([{ client_id: 'https://assistant.aura-test.example/oauth/client.json', label: 'Synthetic Assistant' }]),
    DATABASE_URL: prodUrl,
    AURA_DATABASE_URL: prodPooledUrl,
    ...over,
  };
}
/** Synthetic STAGING values (different keys and secrets), for the forbidden lists. */
const stagingKeys = ephemeralOAuthKeys();
const STG = {
  AURA_MCP_OAUTH_JWKS: JSON.stringify(stagingKeys.jwks),
  AURA_MCP_OAUTH_COOKIE_KEYS: tagged('synthetic-staging-cookie-key-0123456789abcdefgh'),
  AURA_MCP_OAUTH_PAIRWISE_SALT: tagged('synthetic-staging-pairwise-salt-0123456789abcd'),
  AURA_MCP_AUDIT_KEY: tagged('synthetic-staging-audit-key-0123456789abcdefgh'),
  AUTH_SECRET: 'synthetic-staging-session-secret-0123456789abcdef',
};
const cfg = (env: Env) => (env.AURA_MCP_REMOTE_ENABLED === '1' && env.AURA_MCP_RESOURCE_URL && env.AURA_MCP_AUTHORIZATION_SERVER ? { resourceUrl: env.AURA_MCP_RESOURCE_URL, authorizationServer: env.AURA_MCP_AUTHORIZATION_SERVER } : null);
const reason = (m: McpAuthMode) => (m.mode === 'reject_all' ? m.reason : m.mode);
/** Synthetic activation pins computed (by the operator tool) from the synthetic Production environment. */
const PINS: ProductionActivationPins = { ...pinTool.pins(prodEnv()), ...pinTool.stagingLists(STG) };
const gate = (env: Env, pins: ProductionActivationPins = PINS) => resolveProductionRemote(env, cfg(env), { evaluateDbIdentity: testDbIdentity, pins });

function buildTests() {
  const f = buildFlag.mcpRemoteBuildFlag;
  const P = { VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID, VERCEL_ENV: 'production', AURA_MCP_AUTH_MODE: 'production-remote' };
  check('B1 marker = production-remote only for the Production project production target with the explicit opt-in', f(P) === 'production-remote' && buildFlag.PRODUCTION_REMOTE === 'production-remote');
  const ordinary: Env[] = [
    { VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID, VERCEL_ENV: 'production' }, // every ordinary Production deployment
    { ...P, VERCEL_ENV: 'preview' }, // Production project Preview
    { ...P, VERCEL_ENV: undefined },
    { ...P, AURA_MCP_AUTH_MODE: 'staging-remote' }, // staging opt-in on Production
    { ...P, AURA_MCP_AUTH_MODE: 'local-dev' },
    { ...P, VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0] }, // Production opt-in on staging
    { ...P, VERCEL_PROJECT_ID: 'prj_someOtherProject000000000000' },
    { ...P, VERCEL_PROJECT_ID: undefined }, // CI / local build
    { AURA_MCP_AUTH_MODE: 'production-remote' },
    {},
  ];
  check('B2 marker empty for every ordinary build (no opt-in, Preview, other opt-in, other project, CI/local)', ordinary.every((e) => f(e) === ''), ordinary.map((e) => f(e)));
  check('B3 opt-in is exact (case / whitespace / underscore variants refused)', ['Production-Remote', ' production-remote', 'production_remote', 'production-remote ', 'production'].every((v) => f({ ...P, AURA_MCP_AUTH_MODE: v }) === ''));
  check('B4 staging marker unchanged', f({ VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0], VERCEL_ENV: 'production', AURA_MCP_AUTH_MODE: 'staging-remote' }) === 'staging-remote');

  const cfgPath = path.join(ROOT, 'apps/web/next.config.js');
  const loadCfg = (env: Env) => {
    const saved = process.env;
    process.env = { ...saved };
    for (const k of ['VERCEL_PROJECT_ID', 'VERCEL_ENV', 'AURA_MCP_AUTH_MODE']) delete process.env[k];
    Object.assign(process.env, env);
    delete require.cache[cfgPath];
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const c = require(cfgPath) as { env?: { AURA_MCP_REMOTE_BUILD?: string }; experimental?: { serverMinification?: boolean } };
    process.env = saved;
    delete require.cache[cfgPath];
    return c;
  };
  const prodRemote = loadCfg(P);
  const prodOrdinary = loadCfg({ VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID, VERCEL_ENV: 'production' });
  check('B5 production-remote build: marker inlined and server minification off (oidc-provider class names kept, F-4)', prodRemote.env?.AURA_MCP_REMOTE_BUILD === 'production-remote' && prodRemote.experimental?.serverMinification === false, prodRemote.experimental);
  check('B6 ordinary Production build: unchanged (empty marker, server minification on)', prodOrdinary.env?.AURA_MCP_REMOTE_BUILD === '' && prodOrdinary.experimental?.serverMinification === true, prodOrdinary.experimental);
}

function gateTests() {
  check('G0 positive control: complete Production env + matching synthetic pins -> production_remote', gate(prodEnv()).mode === 'production_remote', reason(gate(prodEnv())));
  check('G0b isMcpAuthEnabled(production_remote) is true; reject_all is false', isMcpAuthEnabled({ mode: 'production_remote' }) && !isMcpAuthEnabled({ mode: 'reject_all', reason: 'x' }));
  // P1 project and opt-in
  check('G1 staging project -> refused', reason(gate(prodEnv({ VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0] }))) === 'production_remote_project_not_pinned');
  check('G1b other / missing project -> refused', reason(gate(prodEnv({ VERCEL_PROJECT_ID: 'prj_someOtherProject000000000000' }))) === 'production_remote_project_not_pinned' && reason(gate(prodEnv({ VERCEL_PROJECT_ID: undefined }))) === 'production_remote_project_not_pinned');
  check('G2 runtime opt-in missing (the build alone is not consent) -> refused', reason(gate(prodEnv({ AURA_MCP_AUTH_MODE: undefined }))) === 'production_remote_opt_in_missing');
  check('G2b staging / local opt-in on Production -> refused', reason(gate(prodEnv({ AURA_MCP_AUTH_MODE: 'staging-remote' }))) === 'production_remote_opt_in_missing' && reason(gate(prodEnv({ AURA_MCP_AUTH_MODE: 'local-dev' }))) === 'production_remote_opt_in_missing');
  // P2 target
  check('G3 Preview target / development runtime -> refused', reason(gate(prodEnv({ VERCEL_ENV: 'preview' }))) === 'production_remote_not_deployment' && reason(gate(prodEnv({ NODE_ENV: 'development' }))) === 'production_remote_not_deployment');
  // P3 session secret
  check('G4 unsafe AUTH_SECRET -> refused', reason(gate(prodEnv({ AUTH_SECRET: 'short' }))) === 'unsafe_session_secret' && reason(gate(prodEnv({ AUTH_SECRET: 'dev-only-insecure-secret-change-me' }))) === 'unsafe_session_secret');
  const audit = prodEnv().AURA_MCP_AUDIT_KEY as string;
  check('G4b AUTH_SECRET equal to an MCP secret (audit key) -> refused', reason(gate(prodEnv({ AUTH_SECRET: audit }))) === 'production_remote_secret_reused', reason(gate(prodEnv({ AUTH_SECRET: audit }))));
  // P4 canonical URL
  check('G5 remote MCP disabled -> refused', reason(gate(prodEnv({ AURA_MCP_REMOTE_ENABLED: undefined }))) === 'remote_mcp_disabled');
  const originCases: Env[] = [
    { AURA_MCP_AUTHORIZATION_SERVER: STAGING_REMOTE_ORIGIN, AURA_MCP_RESOURCE_URL: `${STAGING_REMOTE_ORIGIN}/api/mcp` }, // staging origin
    { AURA_MCP_AUTHORIZATION_SERVER: 'https://aura-updated.evil.example', AURA_MCP_RESOURCE_URL: 'https://aura-updated.evil.example/api/mcp' },
    { AURA_MCP_AUTHORIZATION_SERVER: 'https://aura-updated-git-main-aura-56a1.vercel.app', AURA_MCP_RESOURCE_URL: 'https://aura-updated-git-main-aura-56a1.vercel.app/api/mcp' }, // branch alias
    { AURA_MCP_RESOURCE_URL: `${STAGING_REMOTE_ORIGIN}/api/mcp` }, // resource elsewhere
    { AURA_MCP_AUTHORIZATION_SERVER: `${PRODUCTION_REMOTE_ORIGIN}/oauth` }, // issuer with a path
    { AURA_MCP_AUTHORIZATION_SERVER: 'http://aura-updated.vercel.app', AURA_MCP_RESOURCE_URL: 'http://aura-updated.vercel.app/api/mcp' }, // http
  ];
  check('G6 issuer/resource not exactly the canonical Production origin -> refused', originCases.every((o) => reason(gate(prodEnv(o))) === 'production_remote_origin_mismatch'), originCases.map((o) => reason(gate(prodEnv(o)))));
  // P5 readiness
  const notReady: Env[] = [{ AURA_MCP_OAUTH_JWKS: undefined }, { AURA_MCP_OAUTH_STORE: 'memory' }, { AURA_MCP_CLIENT_ADDRESS_SOURCE: undefined }, { AURA_MCP_OAUTH_CIMD_CLIENTS: undefined }, { AURA_MCP_AUDIT_KEY: undefined }];
  check('G7 readiness incomplete (keys, durable store, proxy header, clients) -> refused', notReady.every((o) => reason(gate(prodEnv(o))) === 'production_remote_not_ready'), notReady.map((o) => reason(gate(prodEnv(o)))));
  // P6 database identity
  check('G8 DATABASE_URL = staging database -> refused by the reviewed guard', reason(gate(prodEnv({ DATABASE_URL: stagingUrl, AURA_DATABASE_URL: undefined }))) === 'production_remote_db_unverified', reason(gate(prodEnv({ DATABASE_URL: stagingUrl, AURA_DATABASE_URL: undefined }))));
  check('G8b runtime URL = staging database -> refused', reason(gate(prodEnv({ AURA_DATABASE_URL: stagingUrl }))) === 'production_remote_db_unverified');
  check('G8c database host not the pinned Production host -> refused', reason(gate(prodEnv({ DATABASE_URL: otherProdLikeUrl, AURA_DATABASE_URL: undefined }))) === 'production_remote_db_not_pinned');
  check('G8d OAuth store on another database -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_DATABASE_URL: otherProdLikeUrl }))) === 'production_remote_store_not_production_db');
  check('G8e runtime URL on another database -> refused', reason(gate(prodEnv({ AURA_DATABASE_URL: otherProdLikeUrl }))) === 'production_remote_store_not_production_db');
  check('G8f OAuth store on the pooled endpoint of the same database -> allowed', gate(prodEnv({ AURA_MCP_OAUTH_DATABASE_URL: prodPooledUrl })).mode === 'production_remote');
  check('G8g database URL unparsable -> refused by the identity guard', reason(gate(prodEnv({ DATABASE_URL: 'not a url', AURA_DATABASE_URL: undefined }))) === 'production_remote_db_unverified', reason(gate(prodEnv({ DATABASE_URL: 'not a url', AURA_DATABASE_URL: undefined }))));
  check('G8h identity guard throws -> refused (fail closed)', reason(resolveProductionRemote(prodEnv(), cfg(prodEnv()), { pins: PINS, evaluateDbIdentity: () => { throw new Error('x'); } })) === 'production_remote_db_unverified');
  // P7 Production-only keys
  const otherJwk = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const foreignJwks = JSON.stringify({ keys: [{ ...otherJwk, kid: 'staging-key-1', alg: 'RS256', use: 'sig' }] });
  check('G9 signing key not a pinned Production key (e.g. the staging key) -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_JWKS: foreignJwks }))) === 'production_remote_keys_not_pinned', reason(gate(prodEnv({ AURA_MCP_OAUTH_JWKS: foreignJwks }))));
  check('G9b an extra unpinned signing key alongside the pinned one -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_JWKS: JSON.stringify({ keys: [...keys.jwks.keys, { ...otherJwk, kid: 'extra-key-2', alg: 'RS256', use: 'sig' }] }) }))) === 'production_remote_keys_not_pinned');
  check('G9c audit key not committed -> refused', reason(gate(prodEnv({ AURA_MCP_AUDIT_KEY: tagged('synthetic-uncommitted-audit-key-0123456789abcd') }))) === 'production_remote_keys_not_pinned');
  check('G9d pairwise salt / cookie key not committed -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_PAIRWISE_SALT: tagged('synthetic-other-pairwise-salt-0123456789abcd') }))) === 'production_remote_keys_not_pinned' && reason(gate(prodEnv({ AURA_MCP_OAUTH_COOKIE_KEYS: tagged('synthetic-other-cookie-key-0123456789abcdefg') }))) === 'production_remote_keys_not_pinned');
  check('G9e an unpinned RETAINED cookie key -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_COOKIE_KEYS: `${prodEnv().AURA_MCP_OAUTH_COOKIE_KEYS},${tagged('synthetic-retained-cookie-key-0123456789abcd')}` }))) === 'production_remote_keys_not_pinned');
  check('G9f commitments are role-bound: the audit key committed only as a cookie key -> refused', reason(gate(prodEnv(), { ...PINS, secretCommitments: PINS.secretCommitments.map((c) => (c === productionKeyCommitment('audit', audit) ? productionKeyCommitment('cookie', audit) : c)) })) === 'production_remote_keys_not_pinned');
  // Separate from staging (review SF-1): even when an operator PINNED the staging values, they are refused.
  const pinnedToo = (env: Env): ProductionActivationPins => ({ ...PINS, ...pinTool.pins(env) });
  const withStaging = (o: Env) => { const e = prodEnv(o); return reason(gate(e, pinnedToo(e))); };
  check('G11 the staging signing key, even pinned, -> refused (secret_reused)', withStaging({ AURA_MCP_OAUTH_JWKS: STG.AURA_MCP_OAUTH_JWKS }) === 'production_remote_secret_reused');
  check('G11b the staging audit key / cookie key / pairwise salt, even pinned, -> refused', withStaging({ AURA_MCP_AUDIT_KEY: STG.AURA_MCP_AUDIT_KEY }) === 'production_remote_secret_reused' && withStaging({ AURA_MCP_OAUTH_COOKIE_KEYS: STG.AURA_MCP_OAUTH_COOKIE_KEYS }) === 'production_remote_secret_reused' && withStaging({ AURA_MCP_OAUTH_PAIRWISE_SALT: STG.AURA_MCP_OAUTH_PAIRWISE_SALT }) === 'production_remote_secret_reused');
  check('G11c a staging secret moved to another role (staging audit key as Production pairwise salt) -> refused', withStaging({ AURA_MCP_OAUTH_PAIRWISE_SALT: STG.AURA_MCP_AUDIT_KEY }) === 'production_remote_secret_reused');
  check('G11d the staging AUTH_SECRET, even pinned, -> refused', withStaging({ AUTH_SECRET: STG.AUTH_SECRET }) === 'production_remote_secret_reused');
  check('G11e an unpinned AUTH_SECRET (session role) -> refused', reason(gate(prodEnv({ AUTH_SECRET: 'another-production-session-secret-0123456789ab' }))) === 'production_remote_keys_not_pinned');
  // Who may connect and how (review SF-2)
  const configEdits: Env[] = [
    { AURA_MCP_OAUTH_CIMD_CLIENTS: JSON.stringify([{ client_id: 'https://assistant.aura-test.example/oauth/client.json', label: 'Synthetic Assistant' }, { client_id: 'https://other.aura-test.example/c.json', label: 'Other' }]) },
    { AURA_MCP_OAUTH_REFRESH_DAYS: '90' },
    { AURA_MCP_PREAUTH_PER_ADDRESS: '6000' },
    { AURA_MCP_CLIENT_ADDRESS_SOURCE: 'header:x-real-ip' },
    { AURA_MCP_OAUTH_CLIENTS: JSON.stringify([{ client_id: 'static-1', label: 'Static', redirect_uris: ['https://static.aura-test.example/cb'] }]) },
  ];
  check('G12 an environment-only change to clients, refresh tokens, address source or limit -> refused (config not pinned)', configEdits.every((o) => reason(gate(prodEnv(o))) === 'production_remote_config_not_pinned'), configEdits.map((o) => reason(gate(prodEnv(o)))));
  check('G12b the config digest covers exactly the pinned keys (unrelated values do not change it)', productionConfigDigest(prodEnv()) === productionConfigDigest(prodEnv({ AURA_UNRELATED_SETTING: 'x' })) && productionConfigDigest(prodEnv()) !== productionConfigDigest(prodEnv({ AURA_MCP_OAUTH_REFRESH_DAYS: '1' })));
  // Review N8: database URL edge cases
  check('G13 store URL on the same host but another port -> refused', reason(gate(prodEnv({ AURA_MCP_OAUTH_DATABASE_URL: `postgresql://aura_prod:synthetic-pw@${PROD_DB_HOST}:6543/aura_prod?sslmode=require` }))) === 'production_remote_store_not_production_db');
  check('G13b empty AURA_DATABASE_URL falls back to DATABASE_URL -> allowed', gate(prodEnv({ AURA_DATABASE_URL: '' })).mode === 'production_remote', reason(gate(prodEnv({ AURA_DATABASE_URL: '' }))));
  check('G13c whitespace-only OAuth store URL -> refused (fail closed)', gate(prodEnv({ AURA_MCP_OAUTH_DATABASE_URL: '   ' })).mode === 'reject_all');
  // Partially filled pins
  const lists: Array<keyof ProductionActivationPins> = ['dbHostSha256', 'signingKeyThumbprints', 'secretCommitments', 'configDigest', 'stagingThumbprints', 'stagingCommitments'];
  check('G10 any pin list empty (including the staging lists) -> not activated', lists.every((k) => reason(gate(prodEnv(), { ...PINS, [k]: [] })) === 'production_remote_not_activated'));
}

function defaultTests() {
  const all = Object.values(PRODUCTION_ACTIVATION_PINS) as string[][];
  check('D1 the reviewed activation pins are EMPTY (disabled by default)', all.length === 6 && all.every((l) => l.length === 0));
  check('D2 the pins are frozen (cannot be filled at runtime)', Object.isFrozen(PRODUCTION_ACTIVATION_PINS) && all.every((l) => Object.isFrozen(l)));
  const real = resolveProductionRemote(prodEnv(), cfg(prodEnv()), { evaluateDbIdentity: testDbIdentity });
  check('D3 a COMPLETE, correct Production environment is still refused with the reviewed (empty) pins', reason(real) === 'production_remote_not_activated', reason(real));
}

function runtimeTests() {
  const saved = { ...process.env };
  const reset = (env: Env) => {
    for (const k of Object.keys(process.env)) if (k.startsWith('AURA_') || k.startsWith('VERCEL') || k === 'AUTH_SECRET' || k === 'DATABASE_URL' || k === 'NODE_ENV') delete process.env[k];
    Object.assign(process.env, env);
  };
  try {
    reset(prodEnv());
    delete process.env.AURA_MCP_REMOTE_BUILD;
    check('R1 ordinary Production build (no marker) + every runtime opt-in -> production_build', reason(resolveRuntimeMcpAuthMode(cfg(prodEnv()))) === 'production_build');
    process.env.AURA_MCP_REMOTE_BUILD = 'production-remote';
    check('R2 production-remote build + complete env -> refused: not activated (reviewed pins empty)', reason(resolveRuntimeMcpAuthMode(cfg(prodEnv()))) === 'production_remote_not_activated', reason(resolveRuntimeMcpAuthMode(cfg(prodEnv()))));
    const again = reason(resolveRuntimeMcpAuthMode(cfg(prodEnv())));
    process.env.AURA_MCP_AUTH_MODE = 'staging-remote';
    const changed = reason(resolveRuntimeMcpAuthMode(cfg(prodEnv())));
    process.env.AURA_MCP_AUTH_MODE = 'production-remote';
    check('R2b the cached Production decision is stable and follows any input change (no stale grant)', again === 'production_remote_not_activated' && changed === 'production_remote_opt_in_missing', { again, changed });
    process.env.AURA_MCP_REMOTE_BUILD = 'staging-remote';
    check('R3 staging-remote marker with the Production project -> production_project (staging path never serves Production)', reason(resolveRuntimeMcpAuthMode(cfg(prodEnv()))) === 'production_project');
    reset(prodEnv({ NODE_ENV: 'development' }));
    delete process.env.AURA_MCP_REMOTE_BUILD;
    check('R4 development runtime with the Production project + production opt-in -> production_project (never local)', reason(resolveMcpAuthMode(prodEnv({ NODE_ENV: 'development' }), cfg(prodEnv()))) === 'production_project');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
  const stagingEnv = prodEnv({ VERCEL_PROJECT_ID: STAGING_PROJECT_IDS[0], AURA_MCP_AUTH_MODE: 'production-remote' });
  check('R5 Production opt-in on the staging project never grants staging_remote', resolveStagingRemote(stagingEnv, cfg(stagingEnv)).mode === 'reject_all');
}

function scriptTests() {
  const env = prodEnv();
  const ts = {
    dbHostSha256: [sha(PROD_DB_HOST)],
    signingKeyThumbprints: keys.jwks.keys.map(jwkThumbprint),
    secretCommitments: [productionKeyCommitment('cookie', env.AURA_MCP_OAUTH_COOKIE_KEYS as string), productionKeyCommitment('pairwise', env.AURA_MCP_OAUTH_PAIRWISE_SALT as string), productionKeyCommitment('audit', env.AURA_MCP_AUDIT_KEY as string), productionKeyCommitment('session', env.AUTH_SECRET as string)],
    configDigest: [productionConfigDigest(env)],
  };
  const stagingSecrets = [STG.AURA_MCP_OAUTH_COOKIE_KEYS, STG.AURA_MCP_OAUTH_PAIRWISE_SALT, STG.AURA_MCP_AUDIT_KEY, STG.AUTH_SECRET];
  const tsStaging = { stagingThumbprints: stagingKeys.jwks.keys.map(jwkThumbprint), stagingCommitments: stagingSecrets.flatMap((v) => (['cookie', 'pairwise', 'audit', 'session'] as const).map((r) => productionKeyCommitment(r, v))) };
  check('S1 the operator tool computes exactly the gate pins (host digest, thumbprints, role-bound commitments, config digest) and staging lists', JSON.stringify(pinTool.pins(env)) === JSON.stringify(ts) && JSON.stringify(pinTool.stagingLists(STG)) === JSON.stringify(tsStaging), { ts });
  const run = (args: string[], e: Env) => execFileSync(process.execPath, [path.join(ROOT, 'apps/web/scripts/mcp-production-pins.js'), ...args], { env: { PATH: process.env.PATH, ...e } as NodeJS.ProcessEnv, encoding: 'utf8' });
  const out = run([], env);
  const outStaging = run(['--staging'], { ...env, ...STG });
  const secrets = [env.AURA_MCP_OAUTH_COOKIE_KEYS, env.AURA_MCP_OAUTH_PAIRWISE_SALT, env.AURA_MCP_AUDIT_KEY, env.AUTH_SECRET, ...stagingSecrets, 'synthetic-pw', PROD_DB_HOST, ...keys.jwks.keys.map((k) => String(k.d)), ...stagingKeys.jwks.keys.map((k) => String(k.d))] as string[];
  check('S2 the tool prints only pins (both modes): no secret, password, host or private key material', JSON.stringify(JSON.parse(out)) === JSON.stringify(ts) && JSON.stringify(JSON.parse(outStaging)) === JSON.stringify(tsStaging) && secrets.every((x) => !out.includes(x) && !outStaging.includes(x)));
  check('S3 RFC 7638 thumbprint matches the specification example', jwkThumbprint({ kty: 'RSA', e: 'AQAB', n: '0vx7agoebGcQSuuPiLJXZptN9nndrQmbXEps2aiAFbWhM78LhWx4cbbfAAtVT86zwu1RK7aPFFxuhDR1L6tSoc_BJECPebWKRXjBZCiFV4n3oknjhMstn64tZ_2W-5JsGY4Hc5n9yBXArwl93lqt7_RN5w6Cf0h4QyQ5v-65YGjQR0_FDW2QvzqY368QQMicAtaSqzs8KJZgnYb9c7d0zgdAZHzu6qMQvRL5hajrn1n91CbOpbISD08qNLyrdkt-bFTWhAI4vMQFh6WeZu0fM4lFd2NcRwr3XPksINHaQ-G_xBniIqbw0Ls1jF44-csFCur-kEgU8awapJzKnqDKgw' }) === 'NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs');
}

function wiringTests() {
  const guard = "if (process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') {";
  for (const rel of ['apps/web/app/api/mcp/route.ts', 'apps/web/pages/api/oauth/[...oidc].ts', 'apps/web/app/api/mcp/connections/route.ts', 'apps/web/lib/dailyCleanup.ts']) {
    const src = read(rel);
    check(`W1 ${rel}: one literal remote guard; the AS import stays inside it`, src.split(guard).length === 2 && src.indexOf(guard) < src.indexOf('await import(') && !/^import[^\n]*mcp(LocalOAuth|DailyCleanup)/m.test(src));
  }
  for (const rel of ['apps/web/app/connect/apps/page.tsx', 'apps/web/app/connect/sign-in/page.tsx']) {
    check(`W2 ${rel}: 404 in every production build that is not a remote build`, read(rel).includes("if (process.env.NODE_ENV === 'production' && process.env.AURA_MCP_REMOTE_BUILD !== 'staging-remote' && process.env.AURA_MCP_REMOTE_BUILD !== 'production-remote') notFound();"));
  }
  check('W3 You-screen sign-out note: same literal guard', read('apps/web/components/YouView.tsx').includes("(process.env.NODE_ENV !== 'production' || process.env.AURA_MCP_REMOTE_BUILD === 'staging-remote' || process.env.AURA_MCP_REMOTE_BUILD === 'production-remote') && <AssistantSignOutNotice"));
  const all = ['apps/web/app', 'apps/web/pages', 'apps/web/lib', 'apps/web/components'].flatMap((d) => listFiles(path.join(ROOT, d)));
  const offenders = all.filter((f) => /AURA_MCP_REMOTE_BUILD\s*(===|!==)\s*'(?!staging-remote'|production-remote')/.test(fs.readFileSync(f, 'utf8')));
  check('W4 no other build-marker value is tested anywhere in the app', offenders.length === 0, offenders);
  check('W5 standalone check: production sentinels and the ordinary-build Production opt-in scenario', /production_remote_not_activated/.test(read('apps/web/scripts/check-standalone-oauth.js')) && /PROD-OPTIN: Production project \+ every production-remote opt-in, ordinary build/.test(read('apps/web/scripts/check-standalone-oauth.js')));
}
function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : listFiles(path.join(dir, e.name))) : /\.(ts|tsx|js)$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

buildTests();
gateTests();
defaultTests();
runtimeTests();
scriptTests();
wiringTests();
console.log(failed === 0 ? `All ${count} MCP Production opt-in checks passed.` : `${failed} of ${count} MCP Production opt-in checks FAILED.`);
process.exit(failed === 0 ? 0 : 1);
