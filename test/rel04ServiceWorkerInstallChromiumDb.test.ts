/**
 * 39312 -- the service worker on the REAL production server (next start), in real Chromium WITH service workers
 * allowed, and a disposable, migrated PostgreSQL. Every earlier REL-04 browser suite either blocked service workers or
 * served /sw.js from a test server that answers EVERY path with 200 -- which is how a worker that could never install
 * in a real deployment (it precached the nonexistent /favicon.ico, so cache.addAll rejected) went unnoticed.
 *
 *   W0  every precached asset exists in public/ and is served 200; /favicon.ico is 404 on the real server
 *   W1  Home registers the worker; it installs, activates and controls the page; the static cache holds exactly ASSETS
 *   W1c negative control: Production's worker (REL-05, fixture rel04-prod-head) never activates on the same server
 *   W2  upgrade from that failed state: the current worker installs on the next Home load
 *   W3  upgrade from an (hypothetical) earlier WORKING install: the old cache is removed, the bridge state is kept,
 *       the page is re-asked and re-announces itself to the new worker
 *   W4  bridge A-1/A-2: an old-bundle page whose headerless request is refused (503 client_upgrade_required) is reloaded
 *       once into ?aura_reloaded=upgrade; a further refusal there is not reloaded again; the current page is untouched
 *   W5  bridge A-3: sign-out requests from controlled pages reach the server one at a time
 *   W6  privacy: after A and then B used the app, Cache Storage holds only ASSETS and the worker's state entry; nothing
 *       in it mentions either account; with the network failing, API requests, page navigations and the state URL
 *       are NOT answered from any cache (only the static assets are)
 *   W7  session lifecycle under the worker: sign-out goes through it and ends the session; the next account signs in
 *
 * Requires DATABASE_URL. Builds apps/web unless REL04_SKIP_BUILD=1 and a build exists. Synthetic accounts; 127.0.0.1.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as path from 'path';
import { v2BrowserCookie } from './rel04V2BrowserSession';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.log('FAIL DATABASE_URL is required (a disposable database with migrations applied)'); process.exit(1); }
const AUTH_SECRET = 'rel04-r15-operation-contract-secret-not-for-production-0123456789'; // same synthetic secret as the R15 suite (one shared build)
const env = { ...process.env, DATABASE_URL, AUTH_SECRET, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };
process.env.AUTH_SECRET = AUTH_SECRET;
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' ' + JSON.stringify(detail) : ''}`); }
const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CURRENT_SW = fs.readFileSync(path.join(WEB, 'public', 'sw.js'), 'utf8');
const PROD_SW = fs.readFileSync(path.join(__dirname, 'fixtures', 'rel04-prod-head', 'sw.js.txt'), 'utf8'); // Production (REL-05 serves the same worker)
const ASSETS: string[] = JSON.parse((CURRENT_SW.match(/const ASSETS = (\[[^\]]*\]);/)?.[1] ?? '[]').replace(/'/g, '"'));
const CACHE_NAME = CURRENT_SW.match(/const CACHE_NAME = '([^']+)'/)?.[1] ?? '';
const STATE_CACHE = CURRENT_SW.match(/const STATE_CACHE = '([^']+)'/)?.[1] ?? '';
const STATE_URL = CURRENT_SW.match(/const STATE_URL = '([^']+)'/)?.[1] ?? '';
// A hypothetical earlier worker that DID install (none ever did -- W3 covers the path anyway).
const EARLIER_WORKING_SW = CURRENT_SW.replace(`const CACHE_NAME = '${CACHE_NAME}';`, "const CACHE_NAME = 'aura-v2';").replace(/const ASSETS = \[[^\]]*\];/, "const ASSETS = ['/manifest.json'];") + '\n// earlier-working-install\n';

// A transparent proxy in front of next start: it can override /sw.js, serve an old-bundle page, hold a request, or
// fail chosen paths at the network level (socket destroyed) so the worker's offline fallbacks run.
const proxy = { sw: null as string | null, fail: new Set<string>(), holdLogoutMs: 0, log: [] as Array<{ path: string; method: string; start: number; end: number }> };
const LEGACY_PAGE = `<!doctype html><html><body><p id="legacy">old bundle</p><script>
navigator.serviceWorker.register('/sw.js');
window.legacyRequest = () => fetch('/api/goals?status=ACTIVE').then((r) => r.status, () => 'network');
window.legacyReady = true;
</script></body></html>`;

async function main() {
  if (!(process.env.REL04_SKIP_BUILD === '1' && fs.existsSync(path.join(WEB, '.next', 'BUILD_ID')))) {
    console.log('building apps/web (next build)…');
    const b = spawnSync('npm', ['run', 'build'], { cwd: WEB, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (b.status !== 0) { console.log((b.stdout ?? '') + (b.stderr ?? '')); console.log('FAIL next build'); process.exit(1); }
  }
  check('W0 the precache list is parsed from public/sw.js', ASSETS.length > 0 && !!CACHE_NAME && !!STATE_CACHE && !!STATE_URL, { ASSETS, CACHE_NAME });
  check('W0 every precached asset exists in public/', ASSETS.every((a) => fs.existsSync(path.join(WEB, 'public', a))), ASSETS);
  check('W0 the precache list names nothing account-specific (no /api/, no page)', ASSETS.every((a) => !a.startsWith('/api/') && /\.[a-z0-9]+$/.test(a)), ASSETS);

  const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [WEB] }));
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const nextPort = await freePort();
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let server: ChildProcess | null = null;
  let browser: any = null;
  const users: string[] = [];
  const front = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', origin);
    const entry = { path: url.pathname, method: (req.method ?? 'GET').toUpperCase(), start: Date.now(), end: 0 };
    proxy.log.push(entry);
    if (url.pathname === '/sw.js' && proxy.sw !== null) { res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-cache' }); res.end(proxy.sw); entry.end = Date.now(); return; }
    if (url.pathname === '/legacy-page') { res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }); res.end(LEGACY_PAGE); entry.end = Date.now(); return; }
    if (proxy.fail.has(url.pathname)) { req.socket.destroy(); return; }
    const hold = entry.method === 'POST' && url.pathname === '/api/auth/logout' ? proxy.holdLogoutMs : 0;
    const forward = () => {
      const up = http.request({ host: '127.0.0.1', port: nextPort, path: req.url, method: req.method, headers: req.headers, agent: false }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
        r.on('end', () => { entry.end = Date.now(); });
      });
      up.on('error', () => { try { res.writeHead(502); res.end(); } catch { /* closed */ } });
      req.pipe(up);
    };
    if (hold) setTimeout(forward, hold); else forward();
  });
  await new Promise<void>((r) => front.listen(port, '127.0.0.1', () => r()));
  try {
    server = spawn('npx', ['next', 'start', '-p', String(nextPort), '-H', '127.0.0.1', '--keepAliveTimeout', '120000'], { cwd: WEB, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { await sleep(150); try { ready = (await fetch(`${origin}/api/health`)).status < 500; } catch { /* not yet */ } }
    check('S0 the production build serves (next start, behind the test proxy)', ready);
    if (!ready) return;
    for (const a of ASSETS) { const r = await fetch(origin + a); check(`W0 the real server serves ${a} (200)`, r.status === 200, r.status); }
    const fav = await fetch(origin + '/favicon.ico');
    check('W0 the real server has no /favicon.ico (404) -- why Production\'s worker can never install', fav.status === 404, fav.status);

    const { chromium } = require('@playwright/test');
    browser = await chromium.launch();
    console.log('versions', JSON.stringify({ chromium: browser.version(), node: process.version, cache: CACHE_NAME, assets: ASSETS }));

    async function account(tag: string) {
      const email = `sw312-${tag}-${Date.now()}@example.invalid`;
      const user = await prisma.user.create({ data: { email, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', onboardingResolvedAt: new Date() } });
      users.push(user.id);
      return { id: user.id as string, email, cookie: await v2BrowserCookie(user.id, origin) }; // AUTH I2 v2 session (combined tree)
    }
    const newContext = async (acct: { cookie: any } | null) => {
      const ctx = await browser.newContext({ serviceWorkers: 'allow', timezoneId: 'Asia/Kolkata' });
      if (acct) await ctx.addCookies([acct.cookie]);
      return ctx;
    };
    const workerState = (p: any) => p.evaluate(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return { registered: !!r, active: r?.active?.state ?? null, installing: r?.installing?.state ?? null, waiting: r?.waiting?.state ?? null, controlled: !!navigator.serviceWorker.controller };
    });
    const waitActive = (p: any, ms = 20000) => p.waitForFunction(async () => {
      const r = await navigator.serviceWorker.getRegistration();
      return r?.active?.state === 'activated' && !!navigator.serviceWorker.controller;
    }, null, { timeout: ms, polling: 200 });
    const dumpCaches = (p: any) => p.evaluate(async () => {
      const out: Array<{ cache: string; url: string; type: string; body: string }> = [];
      for (const name of await caches.keys()) {
        const c = await caches.open(name);
        for (const req of await c.keys()) {
          const res = await c.match(req);
          const type = res?.headers.get('content-type') ?? '';
          const body = res && !/image\//.test(type) ? await res.clone().text() : '';
          out.push({ cache: name, url: new URL(req.url).pathname, type, body });
        }
      }
      return out;
    }) as Promise<Array<{ cache: string; url: string; type: string; body: string }>>;
    const homeLoaded = (p: any) => p.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => undefined);

    // ---- W1c (negative control) then W2: Production's worker never activates; the fix installs on the next load ----
    {
      const a = await account('ctl');
      const ctx = await newContext(a);
      const p = await ctx.newPage();
      proxy.sw = PROD_SW;
      await p.goto(origin + '/'); await homeLoaded(p);
      await sleep(4000);
      const st = await workerState(p);
      check('W1c negative control: Production\'s worker (precaches /favicon.ico) never activates on the real server', st.active === null && !st.controlled, st);
      proxy.sw = null; // the fixed worker is deployed
      await p.reload(); await homeLoaded(p);
      let ok = true;
      try { await waitActive(p); } catch { ok = false; }
      const after = await workerState(p);
      check('W2 upgrade from the failed state: the next Home load installs, activates and is controlled by the fixed worker', ok && after.active === 'activated' && after.controlled, after);
      await ctx.close();
    }

    // ---- W1, W4, W6, W7 in one profile ----
    const A = await account('a');
    const B = await account('b');
    const ctx = await newContext(A);
    const home = await ctx.newPage();
    let homeLoads = 0;
    home.on('load', () => { homeLoads++; });
    await home.goto(origin + '/'); await homeLoaded(home);
    let w1 = true;
    try { await waitActive(home); } catch { w1 = false; }
    const st1 = await workerState(home);
    check('W1 Home registers the worker; it installs, activates and controls the page (no reload needed)', w1 && st1.active === 'activated' && st1.controlled, st1);
    const c1 = await dumpCaches(home);
    const staticUrls = c1.filter((e) => e.cache === CACHE_NAME).map((e) => e.url).sort();
    check('W1 the static cache holds exactly the precache list', JSON.stringify(staticUrls) === JSON.stringify([...ASSETS].sort()), c1.map((e) => `${e.cache}:${e.url}`));
    await sleep(1500);
    const stateEntry = (await dumpCaches(home)).find((e) => e.cache === STATE_CACHE && e.url === STATE_URL);
    const boundary = stateEntry ? Object.keys(JSON.parse(stateEntry.body).boundary ?? {}) : [];
    check('W1 bridge messaging: the current Home page announced itself to the worker (persisted boundary entry)', boundary.length >= 1, stateEntry?.body);

    // W4 -- an old-bundle page in the same profile, controlled by the worker
    const legacy = await ctx.newPage();
    await legacy.goto(origin + '/legacy-page');
    await legacy.waitForFunction(() => (window as any).legacyReady === true && !!navigator.serviceWorker.controller, null, { timeout: 15000 });
    const homeLoadsBefore = homeLoads;
    const navigated = legacy.waitForURL(/aura_reloaded=upgrade/, { timeout: 15000 }).then(() => true, () => false);
    const status = await legacy.evaluate(() => (window as any).legacyRequest());
    check('W4 the old page\'s headerless account-scoped request is refused by the server (503)', status === 503, status);
    check('W4 the worker reloads that old page once, into ?aura_reloaded=upgrade', await navigated, legacy.url());
    await legacy.waitForFunction(() => (window as any).legacyReady === true, null, { timeout: 15000 });
    const urlAfter = legacy.url();
    const status2 = await legacy.evaluate(() => (window as any).legacyRequest());
    await sleep(3000);
    check('W4 a further refusal on the reloaded page is not reloaded again (loop guard)', status2 === 503 && legacy.url() === urlAfter, { status2, url: legacy.url() });
    check('W4 the current Home page was never reloaded by the worker', homeLoads === homeLoadsBefore && !/aura_reloaded/.test(home.url()), { homeLoads, homeLoadsBefore, url: home.url() });
    await legacy.close();

    // W6 -- account switch A -> B in the same profile, then inspect Cache Storage and the offline fallbacks
    await ctx.clearCookies();
    await ctx.addCookies([B.cookie]);
    await home.reload(); await homeLoaded(home);
    const sessionB = await home.evaluate(() => fetch('/api/auth/session').then((r) => r.json()));
    check('W6 after the switch the page runs as B', sessionB?.user?.id === B.id, sessionB);
    const c2 = await dumpCaches(home);
    const allowed = new Set([...ASSETS.map((a) => `${CACHE_NAME}:${a}`), `${STATE_CACHE}:${STATE_URL}`]);
    check('W6 Cache Storage holds only the static assets and the worker\'s state entry (no API response, no page)', c2.every((e) => allowed.has(`${e.cache}:${e.url}`)) && !c2.some((e) => e.url.startsWith('/api/') || /text\/html/.test(e.type)), c2.map((e) => `${e.cache}:${e.url}:${e.type}`));
    const blob = c2.map((e) => e.body).join('\n');
    check('W6 nothing in Cache Storage mentions either account (ids, emails)', ![A.id, A.email, B.id, B.email].some((s) => blob.includes(s)));
    proxy.fail = new Set(['/api/goals', '/api/auth/session', STATE_URL, '/', ...ASSETS]);
    const offline = await home.evaluate(async (args: { assets: string[]; state: string; account: string }) => {
      const tryFetch = (u: string, init?: RequestInit) => fetch(u, init).then((r) => r.status, () => 'network-error');
      return {
        goals: await tryFetch('/api/goals?status=ACTIVE', { headers: { 'X-Aura-Expected-Account': args.account } }),
        session: await tryFetch('/api/auth/session'),
        state: await tryFetch(args.state),
        assets: await Promise.all(args.assets.map((a) => tryFetch(a))),
      };
    }, { assets: ASSETS, state: STATE_URL, account: B.id });
    check('W6 network failing: an API request is NOT answered from any cache', offline.goals === 'network-error' && offline.session === 'network-error', offline);
    check('W6 network failing: the worker\'s state entry is never served to a page', offline.state === 'network-error', offline);
    check('W6 network failing: the static assets are served from the static cache', offline.assets.every((s: unknown) => s === 200), offline);
    const nav = await home.goto(origin + '/').then(() => 'loaded', () => 'navigation-error');
    check('W6 network failing: a page navigation is NOT answered from any cache', nav === 'navigation-error', nav);
    proxy.fail = new Set();
    await sleep(500);
    await home.goto('about:blank').catch(() => undefined);
    await home.goto(origin + '/'); await homeLoaded(home);

    // W7 -- sign-out through the worker, then the next account
    const out = await home.evaluate((acct: string) => fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Aura-Expected-Account': acct } }).then((r) => r.status), B.id);
    const afterOut = await home.evaluate(() => fetch('/api/auth/session').then((r) => r.json()));
    const viaWorker = (await workerState(home)).controlled;
    check('W7 sign-out from a controlled page completes and ends the session', out === 200 && !afterOut?.user && viaWorker, { out, afterOut, viaWorker });
    await ctx.addCookies([A.cookie]);
    await home.goto(origin + '/'); await homeLoaded(home);
    const sessionA = await home.evaluate(() => fetch('/api/auth/session').then((r) => r.json()));
    check('W7 the next account signs in under the same worker and sees only itself', sessionA?.user?.id === A.id, sessionA);
    await ctx.close();

    // ---- W5: sign-out requests from controlled pages reach the server one at a time ----
    {
      const S1 = await account('s1');
      const c = await newContext(S1);
      const p1 = await c.newPage();
      await p1.goto(origin + '/'); await homeLoaded(p1);
      try { await waitActive(p1); } catch { /* reported below */ }
      const p2 = await c.newPage();
      await p2.goto(origin + '/'); await homeLoaded(p2);
      proxy.log = [];
      proxy.holdLogoutMs = 1500;
      const send = (p: any) => p.evaluate((acct: string) => fetch('/api/auth/logout', { method: 'POST', headers: { 'X-Aura-Expected-Account': acct } }).then((r) => r.status, () => 'network'), S1.id);
      const r1 = send(p1);
      await sleep(100);
      const r2 = send(p2);
      const statuses = await Promise.all([r1, r2]);
      proxy.holdLogoutMs = 0;
      await sleep(300);
      const outs = proxy.log.filter((e) => e.method === 'POST' && e.path === '/api/auth/logout');
      const serial = outs.length === 2 && outs[1].start >= outs[0].end && outs[0].end > 0;
      check('W5 two sign-out requests from two controlled pages reach the server one at a time (second after the first settled)', serial, { outs, statuses });
      await c.close();
    }

    // ---- W3: upgrade from an earlier WORKING install ----
    {
      const a = await account('up');
      const c = await newContext(a);
      const p = await c.newPage();
      proxy.sw = EARLIER_WORKING_SW;
      await p.goto(origin + '/'); await homeLoaded(p);
      let ok = true;
      try { await waitActive(p); } catch { ok = false; }
      await sleep(1500);
      const before = await dumpCaches(p);
      check('W3 setup: an earlier working worker is installed (cache aura-v2) with bridge state', ok && before.some((e) => e.cache === 'aura-v2') && before.some((e) => e.cache === STATE_CACHE), before.map((e) => `${e.cache}:${e.url}`));
      const stateBefore = JSON.parse(before.find((e) => e.cache === STATE_CACHE)?.body ?? '{}');
      proxy.sw = null; // the fixed worker is deployed
      const changed = p.evaluate(() => new Promise<boolean>((resolve) => { navigator.serviceWorker.addEventListener('controllerchange', () => resolve(true)); setTimeout(() => resolve(false), 15000); }));
      await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r?.update(); });
      const swapped = await changed;
      await sleep(2000);
      const after = await dumpCaches(p);
      const names = [...new Set(after.map((e) => e.cache))].sort();
      check('W3 the update installs and takes control of the open page (controllerchange)', swapped);
      check('W3 the earlier cache is removed; the static cache and the bridge state remain', JSON.stringify(names) === JSON.stringify([CACHE_NAME, STATE_CACHE].sort()), names);
      const stateAfter = JSON.parse(after.find((e) => e.cache === STATE_CACHE)?.body ?? '{}');
      const reAnnounced = Object.entries(stateAfter.boundary ?? {}).some(([id, t]) => (t as number) > Math.max(0, ...Object.values(stateBefore.boundary ?? {}).map(Number)));
      check('W3 the new worker re-asked the open page and it re-announced itself (no reload of a current page)', reAnnounced && !/aura_reloaded/.test(p.url()), { stateBefore, stateAfter, url: p.url() });
      await c.close();
    }
  } catch (e) {
    check(`unexpected error (counted as a failure): ${(e as Error).message}`, false);
  } finally {
    try { await browser?.close(); } catch { /* closed */ }
    server?.kill('SIGTERM');
    front.close();
    if (users.length) {
      for (const t of ['VisitLog', 'AuthSession']) await prisma.$executeRawUnsafe(`delete from "${t}" where "userId" = any($1::text[])`, users).catch((e: Error) => console.log('cleanup note', e.message));
      await prisma.user.deleteMany({ where: { id: { in: users } } }).catch((e: Error) => console.log('cleanup note', e.message));
    }
    await prisma.$disconnect();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); console.log('FAIL unexpected error'); process.exit(1); });
