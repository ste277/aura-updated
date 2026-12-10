/**
 * AURA-MCP-CI-STAGING-BUILD (from MCP-STG-03-FIX-02, F-4): checks a BUILT apps/web server bundle.
 *
 *   ts-node test/mcpStagingBuildCheck.ts <mode> <apps/web/.next/server>
 *
 * Modes:
 *   staging     -- a staging-remote build (AURA_MCP_REMOTE_BUILD = 'staging-remote'). The authorization
 *                  server compiled into the /api/mcp route must start (assertProviderModelNames passes),
 *                  every oidc-provider model class must keep its name, and it must ACCEPT a session-bound
 *                  access token that the node_modules oidc-provider issued (as the Pages /oauth route does)
 *                  through one shared store. That cross-copy acceptance is exactly what F-4 broke.
 *   negative    -- the same staging-remote build with server minification forced on (the F-4 configuration).
 *                  The check must DETECT the defect: anonymous model classes in the bundle and the compiled
 *                  server refusing to start. Exits non-zero if the defect would go unnoticed.
 *
 * Production exclusion is NOT repeated here: the same CI job's scripts/check-standalone-oauth.js already scans the
 * Production server bundle for the authorization server's sentinels and checks the OAuth routes answer 404.
 *
 * Synthetic and loopback only: an in-memory store (keyed by model name, like the Postgres store), synthetic
 * keys, users and clients. No database, network service, credential or deployment is used.
 */
import * as fs from 'fs';
import * as path from 'path';
import { createMemoryAdapterStore } from '../packages/mcp-tools/src/auth/memoryAdapter';
import { PROVIDER_STORE_MODELS } from '../packages/mcp-tools/src/auth/authorizationServer';
import { startCluster, sharedKeys, connect, check, summary, USER_A, CLIENT_NR, REDIRECT } from './mcpOAuthI2bHarness';

const [mode, dirArg] = process.argv.slice(2);
if (!['staging', 'negative'].includes(mode ?? '') || !dirArg) {
  console.error('usage: mcpStagingBuildCheck.ts <staging|negative> <apps/web/.next/server>');
  process.exit(2);
}
const dir = path.resolve(dirArg);
const NAME = `MCP staging-build check (${mode})`;

// Source-text markers of the authorization server module (authorizationServer.ts) and of the guard. They are
// string literals, so they survive minification.
const AS_MARKER = 'consent produced no bindable authorization';
const GUARD_MARKER = 'model class names were altered';

function walk(d: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const filesWith = (needle: string) => walk(dir).filter((f) => fs.readFileSync(f, 'utf8').includes(needle));

/** Counts anonymous oidc-provider token-model classes (`class extends X.BaseToken`) -- the F-4 signature. */
function anonymousModelClasses(): number {
  let n = 0;
  for (const f of walk(path.join(dir, 'chunks'))) n += (fs.readFileSync(f, 'utf8').match(/\bclass\s+extends\s+[\w$]+\.BaseToken\b/g) ?? []).length;
  return n;
}

/**
 * Loads the authorization server module that the /api/mcp ROUTE pulls in, through Next's own webpack runtime,
 * and returns its createAuraOAuthServer export. The route reaches it by dynamic import, so its chunk must be
 * one the route file references.
 */
function loadCompiledServerFactory(): { factory: (o: unknown) => any; chunk: string } {
  const routeFile = path.join(dir, 'app/api/mcp/route.js');
  const route = fs.readFileSync(routeFile, 'utf8');
  const req = require(path.join(dir, 'webpack-runtime.js'));
  // Register every server chunk with the runtime (the module's dependencies -- oidc-provider among them -- live
  // in other chunks), then load the route entry itself.
  for (const f of fs.readdirSync(path.join(dir, 'chunks'))) if (f.endsWith('.js')) req.C(require(path.join(dir, 'chunks', f)));
  require(routeFile);
  for (const f of fs.readdirSync(path.join(dir, 'chunks'))) {
    if (!f.endsWith('.js')) continue;
    const id = f.replace(/\.js$/, '');
    if (!fs.readFileSync(path.join(dir, 'chunks', f), 'utf8').includes(AS_MARKER)) continue;
    if (!new RegExp(`\\.e\\(${id}\\)|[\\[,]\\s*${id}\\s*[,\\]]`).test(route)) continue; // not in the /api/mcp graph
    const chunkModules: Record<string, unknown> = require(path.join(dir, 'chunks', f)).modules ?? {};
    const modId = Object.keys(chunkModules).find((k) => String(chunkModules[k]).includes(AS_MARKER));
    if (!modId) continue;
    const mod = req(modId);
    const fns = Object.values(mod).filter((v): v is (o: unknown) => any => typeof v === 'function');
    // Minified builds mangle export names: fall back to the export whose own source carries the server-only marker
    // (never the guard text -- a separately exported guard would "refuse" without any server being built).
    const factory = fns.find((fn) => fn.name === 'createAuraOAuthServer') ?? fns.find((fn) => String(fn).includes(AS_MARKER));
    if (factory) return { factory, chunk: f };
  }
  throw new Error('the authorization server module was not found in the /api/mcp route graph');
}

async function stagingOrNegative(): Promise<void> {
  const anonymous = anonymousModelClasses();
  const guardFiles = filesWith(GUARD_MARKER).length;
  let built: ReturnType<typeof loadCompiledServerFactory> | undefined;
  try {
    built = loadCompiledServerFactory();
  } catch (e) {
    check('the authorization server is compiled into the /api/mcp route', false, (e as Error).message);
  }
  if (!built) return;
  check('the authorization server is compiled into the /api/mcp route', true, { chunk: built.chunk });
  check('the model-name guard is in the bundle', guardFiles > 0, { files: guardFiles });

  // The issuing side: the node_modules oidc-provider (as Pages /oauth imports it), refresh disabled like staging.
  const keys = sharedKeys();
  const store = createMemoryAdapterStore();
  const c = await startCluster(1, { keys, adapterStore: store });
  try {
    const conn = await connect(c, USER_A, { clientId: CLIENT_NR });
    const at = String(conn.token?.json.access_token ?? '');
    check('node_modules copy issued an access token without a refresh token', conn.token?.status === 200 && at.length > 0 && conn.token?.json.refresh_token === undefined, { status: conn.token?.status });
    const stored = (await new store.factory('AccessToken').find(at)) as Record<string, unknown> | undefined;
    check('the issued token is session-bound (expiresWithSession + sessionUid), so verification runs the Session lookup', stored?.expiresWithSession === true && typeof stored?.sessionUid === 'string' && (stored.sessionUid as string).length > 0, { expiresWithSession: stored?.expiresWithSession, hasSessionUid: typeof stored?.sessionUid === 'string' });
    const own = await c.instances[0].verifyAccessTokenDetailed(at, c.resource);
    check('control: the issuing copy accepts its own token', own.ok, own.ok ? undefined : own.reason);

    let server: any;
    let refusal = '';
    try {
      server = built.factory({ issuer: c.origin, resourceUrl: c.resource, clients: [{ client_id: CLIENT_NR, redirect_uris: [REDIRECT], label: 'Synthetic no-refresh client' }], resolveSessionUser: () => null, keys, adapterStore: store });
    } catch (e) {
      refusal = (e as Error).message;
    }

    if (mode === 'staging') {
      check('no anonymous oidc-provider model classes in the bundle', anonymous === 0, { anonymous });
      check('the compiled authorization server starts (model-name guard passes)', !!server, refusal || undefined);
      if (!server) return;
      const nodeModulesProvider = (await import('oidc-provider')).default;
      check('the checked oidc-provider is the copy compiled into the bundle, not node_modules', server.provider.constructor !== nodeModulesProvider && server.provider instanceof nodeModulesProvider === false);
      for (const m of PROVIDER_STORE_MODELS) check(`compiled oidc-provider ${m} keeps its class name`, server.provider[m]?.name === m, { name: server.provider[m]?.name });
      const v = await server.verifyAccessTokenDetailed(at, c.resource);
      check('the compiled /api/mcp server ACCEPTS the token issued by the node_modules copy (F-4)', v.ok, v.ok ? undefined : v.reason);
      check('the accepted token resolves to the issuing user', v.ok && v.access.userId === USER_A);
      const junk = await server.verifyAccessTokenDetailed('not-a-real-token', c.resource);
      check('the compiled server still refuses an unknown token', !junk.ok && junk.reason === 'token_not_found', junk.ok ? 'accepted' : junk.reason);
    } else {
      // Negative control: the minified build must be caught by this check.
      check('negative control: the minified bundle has anonymous oidc-provider model classes', anonymous > 0, { anonymous });
      // The guard must refuse naming the altered models (proves the real factory ran and found renamed classes).
      const detected = !server ? refusal.includes(GUARD_MARKER) && /AccessToken.*Session/.test(refusal) : !(await server.verifyAccessTokenDetailed(at, c.resource)).ok;
      check('negative control: the defect is detected (the compiled server refuses to start or refuses the token)', detected, refusal || 'server started');
    }
  } finally {
    await c.close();
  }
}

(async () => {
  if (!fs.existsSync(path.join(dir, 'app/api/mcp/route.js'))) {
    check('the /api/mcp route is in the build', false, dir);
  } else await stagingOrNegative();
  summary(NAME);
})().catch((e) => {
  console.error(`${NAME}: unexpected error`, e);
  process.exit(1);
});
