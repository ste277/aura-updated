/**
 * AURA-MCP-STG-03-FIX-02 (F-4) -- unit regression for the confirmed root cause
 * and the internal verifier diagnostics. No database, no network.
 *
 * Root cause: oidc-provider keys its storage adapter by model CLASS NAME. The
 * App Router server bundle (/api/mcp) bundled and minified oidc-provider, so
 * its models became anonymous classes (name ""), and every token issued by the
 * Pages /oauth route (node_modules oidc-provider, names intact) was looked up
 * under the wrong model name and refused as invalid_token.
 *
 *   npx ts-node test/mcpStg03Fix02.test.ts
 */
import * as path from 'path';
import { createAuraOAuthServer, assertProviderModelNames, PROVIDER_STORE_MODELS } from '../packages/mcp-tools/src/auth/authorizationServer';
import { sanitizeAuditEvent, TOKEN_REJECT_REASONS, createRedactingAuditSink } from '../packages/mcp-tools/src/security/audit';
import { handleRemoteMcpRequest, rejectAllAccessTokens, type RemoteMcpDeps } from '../packages/mcp-tools/src/http/remoteMcpHandler';
import { check, sharedKeys, summary } from './mcpOAuthI2bHarness';

const ISS = 'http://127.0.0.1:65530';
const RES = `${ISS}/api/mcp`;

function threw(fn: () => void): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

async function main() {
  // ---------------------------------------------------------------- root cause: model class names
  const real = createAuraOAuthServer({ issuer: ISS, resourceUrl: RES, clients: [{ client_id: 'fix02-unit', redirect_uris: ['http://127.0.0.1:8976/callback'], label: 'u' }], resolveSessionUser: () => null, keys: sharedKeys() });
  const p = real.provider as unknown as Record<string, { name: string }>;
  check('N1 node_modules oidc-provider: every store model keeps its class name', PROVIDER_STORE_MODELS.every((m) => p[m]?.name === m), PROVIDER_STORE_MODELS.map((m) => p[m]?.name));
  check('N2 guard accepts the intact provider', threw(() => assertProviderModelNames(real.provider)) === null);

  // Fail-before simulation: what the minified App Router bundle produced.
  const anonymous = () => [class {}][0]; // a class expression with no inferred name: name === ""
  check('N3 sanity: the simulated bundled class really is anonymous', anonymous().name === '');
  const bundled = Object.fromEntries(PROVIDER_STORE_MODELS.map((m) => [m, anonymous()]));
  const msg = threw(() => assertProviderModelNames(bundled));
  check('N4 guard refuses a provider whose model classes are anonymous (the F-4 bundle)', msg !== null && PROVIDER_STORE_MODELS.every((m) => msg.includes(m)), msg);
  const mangled = { ...Object.fromEntries(PROVIDER_STORE_MODELS.map((m) => [m, { name: m }])), AccessToken: { name: 'o' } };
  const msg2 = threw(() => assertProviderModelNames(mangled));
  check('N5 guard refuses a single mangled model name and names it', msg2 !== null && msg2.includes('AccessToken') && !msg2.includes('Session'), msg2);
  check('N6 guard message carries no secret-shaped value', msg !== null && !/[A-Za-z0-9_-]{32,}/.test(msg));

  // The fix: a staging-remote build (the only build that runs the authorization server) skips
  // server minification; every other build keeps Next's default (true), Production included.
  const cfgPath = path.join(__dirname, '../apps/web/next.config.js');
  const loadCfg = (env: Record<string, string | undefined>) => {
    const saved = { ...process.env };
    for (const k of ['AURA_MCP_AUTH_MODE', 'VERCEL_PROJECT_ID', 'VERCEL_ENV']) delete process.env[k];
    Object.assign(process.env, env);
    delete require.cache[cfgPath];
    const cfg = require(cfgPath) as { env?: { AURA_MCP_REMOTE_BUILD?: string }; experimental?: { serverMinification?: boolean; serverComponentsExternalPackages?: string[] } };
    process.env = saved;
    delete require.cache[cfgPath];
    return cfg;
  };
  const STG = { AURA_MCP_AUTH_MODE: 'staging-remote', VERCEL_PROJECT_ID: 'prj_0wR8cnuX0dphdd3ExRGOT0AqcuEa', VERCEL_ENV: 'production' };
  const stg = loadCfg(STG);
  check('N7 staging-remote build: server minification off (oidc-provider class names kept)', stg.env?.AURA_MCP_REMOTE_BUILD === 'staging-remote' && stg.experimental?.serverMinification === false, stg.experimental);
  const prod = loadCfg({ ...STG, VERCEL_PROJECT_ID: 'prj_iY4xteQOWUNsV85NnbyIylBAba6t' });
  check('N8 Production project build: unchanged (no marker, server minification on)', prod.env?.AURA_MCP_REMOTE_BUILD === '' && prod.experimental?.serverMinification === true, prod.experimental);
  const other = loadCfg({});
  check('N9 CI / local / Preview build: unchanged (no marker, server minification on)', other.env?.AURA_MCP_REMOTE_BUILD === '' && other.experimental?.serverMinification === true, other.experimental);
  check('N10 no externalized oidc-provider (it would be missing from the traced standalone artifact)', !stg.experimental?.serverComponentsExternalPackages?.includes('oidc-provider') && !other.experimental?.serverComponentsExternalPackages?.includes('oidc-provider'));

  // ---------------------------------------------------------------- diagnostics: bounded, internal only
  check('D1 every bounded reason code passes the audit sanitizer', TOKEN_REJECT_REASONS.every((r) => sanitizeAuditEvent({ event: 'mcp.request', outcome: 'invalid_token', reason: r }).reason === r));
  const tokenLike = 'Abcdefghijklmnopqrstuvwxyz0123456789_-ABCDEFG';
  check('D2 a free-text / token-shaped reason is dropped', ['not_a_reason', tokenLike, 'session_grant_mismatch ', ''].every((r) => sanitizeAuditEvent({ event: 'mcp.request', outcome: 'invalid_token', reason: r }).reason === undefined));

  const lines: string[] = [];
  const config = { resourceUrl: 'https://aura.example/api/mcp', authorizationServer: 'https://aura.example' };
  const req = (authorization: string) =>
    new Request(config.resourceUrl, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  const deps = (reason: (typeof TOKEN_REJECT_REASONS)[number]): RemoteMcpDeps => ({
    config,
    verifyAccessToken: async () => null,
    verifyAccessTokenDetailed: async () => ({ ok: false, reason }),
    audit: createRedactingAuditSink({ write: (l) => lines.push(l) }),
  });
  const bodies = new Set<string>();
  const challenges = new Set<string>();
  for (const r of ['token_not_found', 'session_grant_mismatch', 'grant_unfinalized', 'audience_mismatch'] as const) {
    const res = await handleRemoteMcpRequest(req(`Bearer ${tokenLike}`), deps(r));
    bodies.add(`${res.status} ${await res.text()}`);
    challenges.add(res.headers.get('www-authenticate') ?? '');
    const a = JSON.parse(lines[lines.length - 1]).aura_mcp_audit;
    check(`D3 ${r}: audit outcome invalid_token with reason ${r}`, a.outcome === 'invalid_token' && a.reason === r, a);
  }
  check('D4 the response (status, body, WWW-Authenticate) is identical for every reason', bodies.size === 1 && challenges.size === 1 && [...bodies][0].startsWith('401 '), [...bodies]);
  check('D5 no audit line contains the presented token', lines.every((l) => !l.includes(tokenLike)));
  const malformed = await handleRemoteMcpRequest(req(`Bearer ${tokenLike} trailing`), deps('token_not_found'));
  const am = JSON.parse(lines[lines.length - 1]).aura_mcp_audit;
  check('D6 malformed bearer header: 401 invalid_token, reason bearer_malformed', malformed.status === 401 && am.reason === 'bearer_malformed', am);
  const plain = await handleRemoteMcpRequest(req(`Bearer ${tokenLike}`), { config, verifyAccessToken: async () => null, audit: createRedactingAuditSink({ write: (l) => lines.push(l) }) });
  const ap = JSON.parse(lines[lines.length - 1]).aura_mcp_audit;
  check('D7 without the detailed verifier: unchanged behaviour (401, no reason)', plain.status === 401 && ap.outcome === 'invalid_token' && ap.reason === undefined, ap);
  const before = lines.length;
  const prodLike = await handleRemoteMcpRequest(req(`Bearer ${tokenLike}`), { config, verifyAccessToken: rejectAllAccessTokens });
  check('D8 Production path (reject-all, no audit wired, as in route.ts): 401 and nothing logged', prodLike.status === 401 && lines.length === before);
  const off = await handleRemoteMcpRequest(req(`Bearer ${tokenLike}`), { config: null, verifyAccessToken: rejectAllAccessTokens });
  check('D9 MCP disabled (Production default): 404, no diagnostics', off.status === 404 && lines.length === before);

  summary('MCP-STG-03-FIX-02 unit');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
