/**
 * AURA-MCP-STG-03-FIX-01 -- offline checks for F-1 (signing-key compatibility) and the F-3 server rules.
 *
 * F-1: oidc-provider defaults client id_token_signed_response_alg to RS256. A JWKS without an RS256 key
 * passed every per-key check but made every client fail with invalid_client_metadata at authorization
 * time (seen on staging). Key validation, the readiness preflight and server construction now all
 * require at least one RS256 key; mixed / rotation sets that include one stay valid.
 * Synthetic keys only; loopback only; no database.
 */
import * as http from 'http';
import { generateKeyPairSync, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import { createAuraOAuthServer } from '../packages/mcp-tools/src/auth/authorizationServer';
import { ephemeralOAuthKeys, loadOAuthKeysFromEnv, validateSigningJwks, type OAuthKeyMaterial } from '../packages/mcp-tools/src/auth/keys';
import { MCP_SCOPE } from '../packages/mcp-tools/src/http/remoteMcpHandler';
import { assessRemoteMcpReadiness } from '../apps/web/lib/mcpRemoteReadiness';

let failed = 0;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  if (!ok) failed += 1;
}
const error = (fn: () => unknown): string => {
  try {
    fn();
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};
const jwk = (kind: 'rsa' | 'ec', kid: string, alg: string): Record<string, unknown> => ({ ...((kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'prime256v1' })).privateKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg, use: 'sig' });
const jwks = (...keys: Record<string, unknown>[]) => JSON.stringify({ keys });
const tagged = () => `base64url:${randomBytes(32).toString('base64url')}`;
const keyEnv = (raw: string) => ({ AURA_MCP_OAUTH_JWKS: raw, AURA_MCP_OAUTH_COOKIE_KEYS: tagged(), AURA_MCP_OAUTH_PAIRWISE_SALT: tagged(), AURA_MCP_AUDIT_KEY: tagged() });

async function authorizeStatus(keys: OAuthKeyMaterial): Promise<{ status: number; location: string }> {
  let as: ReturnType<typeof createAuraOAuthServer> | null = null;
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    void as!.handle(req, res, u.pathname, u.search);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const iss = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    as = createAuraOAuthServer({ issuer: iss, resourceUrl: `${iss}/api/mcp`, keys, clients: [{ client_id: 'f1-client', label: 'F-1 client', redirect_uris: ['http://127.0.0.1:8976/cb'] }], resolveSessionUser: () => null });
    const q = new URLSearchParams({ client_id: 'f1-client', redirect_uri: 'http://127.0.0.1:8976/cb', response_type: 'code', scope: MCP_SCOPE, resource: `${iss}/api/mcp`, code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', state: 's' });
    const r = await fetch(`${iss}/oauth/authorize?${q}`, { redirect: 'manual' });
    await r.text();
    return { status: r.status, location: r.headers.get('location') ?? '' };
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
}

async function main(): Promise<void> {
  const rs = jwk('rsa', 'rs256-key-1', 'RS256');
  const ps = jwk('rsa', 'ps256-key-1', 'PS256');
  const ec = jwk('ec', 'es256-key-1', 'ES256');

  // ---- key validation
  check('F1-1 EC-only JWKS refused, naming RS256', /RS256/.test(error(() => validateSigningJwks(jwks(ec)))), error(() => validateSigningJwks(jwks(ec))));
  check('F1-2 PS256-only JWKS refused', /RS256/.test(error(() => validateSigningJwks(jwks(ps)))));
  check('F1-3 PS256 + ES256 (no RS256) refused', /RS256/.test(error(() => validateSigningJwks(jwks(ps, ec)))));
  check('F1-4 RS256-only accepted', error(() => validateSigningJwks(jwks(rs))) === '');
  check('F1-5 rotation sets that include RS256 accepted (RS256+ES256, ES256+RS256, RS256+PS256+ES256)', [jwks(rs, ec), jwks(ec, rs), jwks(rs, ps, ec)].every((raw) => error(() => validateSigningJwks(raw)) === ''));
  check('F1-6 ephemeral (local) keys still RS256 and valid', error(() => validateSigningJwks(JSON.stringify(ephemeralOAuthKeys().jwks))) === '');
  check('F1-7 no new algorithms: ES384 / EdDSA still refused', error(() => validateSigningJwks(jwks({ ...ec, alg: 'ES384' }))) !== '' && error(() => validateSigningJwks(jwks({ ...rs, alg: 'EdDSA' }))) !== '');

  // ---- loader and readiness preflight
  check('F1-8 loadOAuthKeysFromEnv refuses an EC-only set', /RS256/.test(error(() => loadOAuthKeysFromEnv(keyEnv(jwks(ec))))));
  const base = {
    AURA_MCP_REMOTE_ENABLED: '1',
    AURA_MCP_RESOURCE_URL: 'https://aura-staging-aura-56a1.vercel.app/api/mcp',
    AURA_MCP_AUTHORIZATION_SERVER: 'https://aura-staging-aura-56a1.vercel.app',
    AURA_MCP_OAUTH_STORE: 'postgres',
    AURA_DATABASE_URL: 'postgresql://synthetic@db.invalid/x',
    AURA_MCP_CLIENT_ADDRESS_SOURCE: 'header:x-vercel-forwarded-for',
    AURA_MCP_OAUTH_CLIENTS: JSON.stringify([{ client_id: 'aura-claude-staging', label: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }]),
  };
  const ecReady = assessRemoteMcpReadiness({ ...base, ...keyEnv(jwks(ec)) });
  check('F1-9 readiness preflight is NOT ready for an EC-only JWKS (the staging_remote gate then refuses)', !ecReady.ready && ecReady.problems.some((p) => /RS256/.test(p)), ecReady.problems);
  const rsReady = assessRemoteMcpReadiness({ ...base, ...keyEnv(jwks(rs)) });
  check('F1-10 readiness preflight is ready for an RS256 JWKS', rsReady.ready, rsReady.problems);
  check('F1-11 readiness problems never echo key material', !JSON.stringify(ecReady).includes(String(ec.d)));

  // ---- provider alignment
  const ecKeys: OAuthKeyMaterial = { ...loadOAuthKeysFromEnv(keyEnv(jwks(rs))), jwks: { keys: [ec] } };
  check('F1-12 createAuraOAuthServer refuses EC-only key material at construction', /RS256/.test(error(() => createAuraOAuthServer({ issuer: 'http://127.0.0.1:1', resourceUrl: 'http://127.0.0.1:1/api/mcp', keys: ecKeys, clients: [{ client_id: 'x-client', label: 'X', redirect_uris: ['http://127.0.0.1:8976/cb'] }], resolveSessionUser: () => null }))));
  const mixed = await authorizeStatus(loadOAuthKeysFromEnv(keyEnv(jwks(ec, rs))));
  check('F1-13 accepted mixed set (ES256 first, RS256 second) authorizes a client (303 to interaction, no invalid_client_metadata)', mixed.status === 303 && /\/oauth\/interaction\//.test(mixed.location), mixed);
  const rsOnly = await authorizeStatus(loadOAuthKeysFromEnv(keyEnv(jwks(rs))));
  check('F1-14 RS256 set authorizes a client (303 to interaction)', rsOnly.status === 303 && /\/oauth\/interaction\//.test(rsOnly.location), rsOnly);

  if (failed) {
    console.log(`\nAURA-MCP-STG-03-FIX-01 offline test FAILED (${failed} of ${count} checks)`);
    process.exit(1);
  }
  console.log(`\nAll ${count} AURA-MCP-STG-03-FIX-01 offline checks passed.`);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
