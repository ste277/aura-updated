/**
 * AURA-MCP-STG-03-FIX-01 (F-3) -- REAL-BROWSER consent regression test.
 *
 * Real Chromium (Playwright) drives the real Aura authorization server
 * (packages/mcp-tools/src/auth/authorizationServer.ts) over loopback HTTP. The
 * browser submits the actual consent form; NO request header is injected or
 * overridden by the test -- the server only RECORDS the Origin / Referer the
 * browser chose to send.
 *
 * STG-03 found that consent pages served with `Referrer-Policy: no-referrer`
 * make browsers send `Origin: null` on the consent POST, which the strict
 * Origin check refuses (403): no client could ever be authorized. Header-
 * injecting tests could not see it.
 *
 * Cases:
 *   C1 successful consent: code + iss at the client callback, browser Origin = issuer,
 *      NO Referer sent to the (cross-origin) client callback, token exchange works
 *   C2 denied consent: access_denied, no code
 *   C3 foreign-origin POST (real cross-origin form, valid CSRF + session): 403, no code
 *   C4 null-origin POST (no-referrer document, valid CSRF + session): 403, no code
 *   C5 expired interaction: refused, no code
 *   C6 replay of a completed consent (same interaction, same CSRF): refused, no second code
 *
 *   npx ts-node test/mcpOAuthConsentChromium.test.ts   (needs `npx playwright install chromium`)
 * Synthetic users and clients only; 127.0.0.1 only; no database.
 */
import * as http from 'http';
import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';
import { createAuraOAuthServer, type AuraOAuthServer } from '../packages/mcp-tools/src/auth/authorizationServer';
import { MCP_SCOPE } from '../packages/mcp-tools/src/http/remoteMcpHandler';

let failed = 0;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  if (!ok) failed += 1;
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const listen = (s: http.Server) => new Promise<number>((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));

interface Seen { method: string; path: string; origin?: string; referer?: string; status?: number }

async function main(): Promise<void> {
  // ---- client / foreign origin server (127.0.0.1:Q): the registered callback and a hostile page
  const callbacks: { query: URLSearchParams; referer?: string }[] = [];
  const foreign = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname === '/cb') {
      callbacks.push({ query: u.searchParams, referer: req.headers.referer });
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<title>client callback</title><p>callback</p>');
    }
    if (u.pathname === '/post') {
      // A real cross-origin form that auto-submits a (valid) CSRF token to Aura's confirm endpoint.
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end(`<form id="f" method="post" action="${esc(u.searchParams.get('action') ?? '')}"><input type="hidden" name="csrf" value="${esc(u.searchParams.get('csrf') ?? '')}"></form><script>document.getElementById('f').submit()</script>`);
    }
    res.writeHead(404);
    res.end();
  });
  const fport = await listen(foreign);
  const CB = `http://127.0.0.1:${fport}/cb`;

  // ---- Aura authorization server (127.0.0.1:P), plus same-origin test helper pages under /__test/
  const seen: Seen[] = [];
  let as: AuraOAuthServer | null = null;
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname === '/__test/login') {
      // Stand-in for Aura sign-in: the session cookie names the user (resolveSessionUser below).
      res.writeHead(302, { 'set-cookie': `test_session=${u.searchParams.get('user')}; Path=/; HttpOnly; SameSite=Lax`, location: `/oauth/authorize?${u.searchParams.get('q')}` });
      return res.end();
    }
    if (u.pathname === '/__test/post') {
      // A SAME-ORIGIN document that auto-submits the consent form. `policy` sets its Referrer-Policy:
      // no-referrer reproduces the pre-fix condition (browser sends Origin: null); none = browser default.
      const policy = u.searchParams.get('policy');
      res.writeHead(200, { 'content-type': 'text/html', ...(policy ? { 'referrer-policy': policy } : {}) });
      return res.end(`<form id="f" method="post" action="${esc(u.searchParams.get('action') ?? '')}"><input type="hidden" name="csrf" value="${esc(u.searchParams.get('csrf') ?? '')}"></form><script>document.getElementById('f').submit()</script>`);
    }
    const rec: Seen = { method: req.method ?? '', path: u.pathname, origin: req.headers.origin, referer: req.headers.referer };
    seen.push(rec);
    res.on('finish', () => (rec.status = res.statusCode));
    void as!.handle(req, res, u.pathname, u.search);
  });
  const port = await listen(server);
  const ISS = `http://127.0.0.1:${port}`;
  as = createAuraOAuthServer({
    issuer: ISS,
    resourceUrl: `${ISS}/api/mcp`,
    clients: [{ client_id: 'chromium-consent-client', label: 'Chromium consent client', redirect_uris: [CB] }],
    resolveSessionUser: (req) => {
      const m = /(?:^|;\s*)test_session=([a-z0-9-]+)/.exec(String(req.headers.cookie ?? ''));
      return m ? { userId: m[1] } : null;
    },
  });

  const { chromium } = require('@playwright/test');
  const browser = await chromium.launch();
  const realNow = Date.now;
  try {
    const flow = async (state: string) => {
      const verifier = randomBytes(32).toString('base64url');
      const q = new URLSearchParams({ client_id: 'chromium-consent-client', redirect_uri: CB, response_type: 'code', scope: MCP_SCOPE, resource: `${ISS}/api/mcp`, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state });
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      let policy = '';
      page.on('response', (r: { url(): string; request(): { method(): string }; headers(): Record<string, string> }) => {
        if (r.request().method() === 'GET' && /\/oauth\/interaction\/[^/]+$/.test(new URL(r.url()).pathname)) policy = r.headers()['referrer-policy'] ?? '';
      });
      await page.goto(`${ISS}/__test/login?user=user-a&q=${encodeURIComponent(q.toString())}`);
      await page.waitForSelector('text=Connect Chromium consent client to Aura?');
      const csrf: string = await page.getAttribute('form[action$="/confirm"] input[name="csrf"]', 'value');
      const action: string = new URL(await page.getAttribute('form[action$="/confirm"]', 'action'), ISS).href;
      return { ctx, page, csrf, action, verifier, policy };
    };
    const confirms = () => seen.filter((s) => s.method === 'POST' && /\/confirm$/.test(s.path));
    const codesFor = (state: string) => callbacks.filter((c) => c.query.get('state') === state && c.query.get('code'));

    // ---------------- C1 successful consent
    {
      const f = await flow('c1');
      check('C1 consent document policy is same-origin', f.policy === 'same-origin', f.policy);
      // Click Allow, then wait for the resulting document (the client callback on success; Aura's error page otherwise).
      await Promise.all([f.page.waitForNavigation({ waitUntil: 'load' }).catch(() => undefined), f.page.click('form[action$="/confirm"] button')]);
      await f.page.waitForURL(`${CB}**`, { timeout: 3000 }).catch(() => undefined);
      const post = confirms().slice(-1)[0];
      check('C1 the browser sent the consent POST with Origin = issuer (not null)', post?.origin === ISS && post?.status === 303, post);
      const cb = codesFor('c1')[0];
      check('C1 code + iss delivered to the registered callback', !!cb && cb.query.get('iss') === ISS && !!cb.query.get('code'), cb && Object.fromEntries(cb.query));
      check('C1 no Referer sent to the cross-origin client callback', !!cb && cb.referer === undefined, cb?.referer);
      const t = await fetch(`${ISS}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: cb?.query.get('code') ?? '', redirect_uri: CB, client_id: 'chromium-consent-client', code_verifier: f.verifier, resource: `${ISS}/api/mcp` }) });
      const tj = await t.json();
      check('C1 authorization code + PKCE exchange issues an access token', t.status === 200 && typeof tj.access_token === 'string', tj);
      const v = await as.verifyAccessToken(tj.access_token, `${ISS}/api/mcp`);
      check('C1 token bound to the consenting user and client', v?.userId === 'user-a' && v?.clientId === 'chromium-consent-client', v);

      // ---------------- C6 replay of the completed consent (same interaction, same CSRF, same-origin document)
      const before = callbacks.length;
      const rp = await f.ctx.newPage();
      const resp = await rp.goto(`${ISS}/__test/post?action=${encodeURIComponent(f.action)}&csrf=${encodeURIComponent(f.csrf)}`).then(() => rp.waitForLoadState('load')).then(() => null);
      void resp;
      const replay = confirms().slice(-1)[0];
      check('C6 replayed consent POST (real Origin) is refused: interaction no longer valid', !!replay && replay.origin === ISS && replay.status !== undefined && replay.status >= 400, replay);
      check('C6 replay issued no second code', callbacks.length === before);
      await f.ctx.close();
    }

    // ---------------- C2 denied consent
    {
      const f = await flow('c2');
      await Promise.all([f.page.waitForNavigation({ waitUntil: 'load' }).catch(() => undefined), f.page.click('form[action$="/abort"] button')]);
      await f.page.waitForURL(`${CB}**`, { timeout: 3000 }).catch(() => undefined);
      const cb = callbacks.filter((c) => c.query.get('state') === 'c2').slice(-1)[0];
      check('C2 Deny returns access_denied with iss and no code', !!cb && cb.query.get('error') === 'access_denied' && cb.query.get('iss') === ISS && !cb.query.get('code'), cb && Object.fromEntries(cb.query));
      await f.ctx.close();
    }

    // ---------------- C3 foreign-origin POST (valid CSRF, valid session cookie)
    {
      const f = await flow('c3');
      await f.page.goto(`http://127.0.0.1:${fport}/post?action=${encodeURIComponent(f.action)}&csrf=${encodeURIComponent(f.csrf)}`);
      await f.page.waitForLoadState('load');
      const post = confirms().slice(-1)[0];
      check('C3 cross-origin consent POST carries the foreign Origin and is refused (403)', post?.origin === `http://127.0.0.1:${fport}` && post?.status === 403, post);
      check('C3 no code issued', codesFor('c3').length === 0);
      await f.ctx.close();
    }

    // ---------------- C4 null-origin POST (pre-fix condition reproduced on purpose)
    {
      const f = await flow('c4');
      await f.page.goto(`${ISS}/__test/post?policy=no-referrer&action=${encodeURIComponent(f.action)}&csrf=${encodeURIComponent(f.csrf)}`);
      await f.page.waitForLoadState('load');
      const post = confirms().slice(-1)[0];
      check('C4 a no-referrer document makes the browser send Origin: null, which is refused (403)', post?.origin === 'null' && post?.status === 403, post);
      check('C4 no code issued', codesFor('c4').length === 0);
      await f.ctx.close();
    }

    // ---------------- C5 expired interaction (server clock moved past the 600 s interaction TTL)
    {
      const f = await flow('c5');
      Date.now = () => realNow() + 11 * 60 * 1000;
      try {
        await f.page.click('form[action$="/confirm"] button');
        await f.page.waitForLoadState('load');
      } finally {
        Date.now = realNow;
      }
      const post = confirms().slice(-1)[0];
      const text = await f.page.textContent('body');
      check('C5 consent on an expired interaction is refused (4xx, "expired"), Origin was the issuer', post?.origin === ISS && (post?.status ?? 0) >= 400 && /expired|no longer valid/i.test(text ?? ''), { post, text: text?.slice(0, 120) });
      check('C5 no code issued', codesFor('c5').length === 0);
      await f.ctx.close();
    }
  } finally {
    Date.now = realNow;
    await browser.close();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => foreign.close(() => r()));
  }
  if (failed) {
    console.log(`\nAURA-MCP-STG-03-FIX-01 Chromium consent test FAILED (${failed} of ${count} checks)`);
    process.exit(1);
  }
  console.log(`\nAll ${count} AURA-MCP-STG-03-FIX-01 Chromium consent checks passed.`);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
