#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * AURA-ACCOUNT-01 B6 -- production-build page render check.
 *
 * Starts the COMPILED `output: 'standalone'` server (isolated copy of
 * .next/standalone + .next/static, Docker defaults: NODE_ENV=production,
 * synthetic secret, 127.0.0.1 only, no database) and requests pages whose
 * failure modes only exist in a production build -- e.g. a server component
 * passing a function to a client component, which React Server Components
 * reject at REQUEST time (`next build` succeeds; the page answers 500).
 *
 * Each page must answer 200 with HTML, the body must not be Next's
 * server-component error page, and the server log must not contain the RSC
 * serialization error. Pages listed here must not need a database to render
 * their shell (account data is fetched client-side after verification).
 *
 *   node scripts/check-standalone-pages.js     (from apps/web, after `next build`)
 */
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const standaloneDir = path.resolve('.next/standalone');
const staticDir = path.resolve('.next/static');

const PAGES = [
  // ACCOUNT-01: the in-app deletion screen (You -> Settings -> Delete account, and the /delete-account hand-off).
  '/account/delete',
  // ACCOUNT-01: the public deletion page (no sign-in).
  '/delete-account',
  // Controls: existing account-scoped client pages built the same way.
  '/goals',
  '/captures',
];
const ERROR_MARKERS = [
  'Functions cannot be passed directly to Client Components',
  'An error occurred in the Server Components render',
  'Application error: a server-side exception has occurred',
];

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

(async () => {
  if (!fs.existsSync(path.join(standaloneDir, 'server.js'))) throw new Error('no .next/standalone/server.js -- run `next build` first');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aura-standalone-pages-'));
  fs.cpSync(standaloneDir, dir, { recursive: true, verbatimSymlinks: true });
  if (fs.existsSync(staticDir)) fs.cpSync(staticDir, path.join(dir, '.next', 'static'), { recursive: true });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const env = { PATH: process.env.PATH, HOME: os.tmpdir(), PORT: String(port), HOSTNAME: '127.0.0.1', NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production', AUTH_SECRET: 'standalone-pages-synthetic-secret-0123456789' };
  const logs = [];
  const child = spawn(process.execPath, ['server.js'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  const failures = [];
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`server exited early (code ${child.exitCode}): ${logs.join('').slice(-800)}`);
      try {
        await fetch(`${origin}/delete-account`, { signal: AbortSignal.timeout(5000) });
        break;
      } catch {
        if (Date.now() > deadline) throw new Error('server did not start within 60s');
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    for (const p of PAGES) {
      let res;
      let body;
      try {
        res = await fetch(origin + p, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
        body = await res.text();
      } catch (err) {
        failures.push(`${p} -> request failed (${err.message})`);
        continue;
      }
      const type = res.headers.get('content-type') ?? '';
      const marker = ERROR_MARKERS.find((m) => body.includes(m));
      if (res.status !== 200 || !type.startsWith('text/html') || marker) failures.push(`${p} -> ${res.status} ${type}${marker ? ` (body: "${marker}")` : ''}`);
      else if (p === '/account/delete' && !body.includes('data-account-gate="checking"')) failures.push(`${p} -> 200 but not the "checking your account" shell (the server HTML must hold no account data)`);
      else console.log(`OK   ${p} -> 200 text/html`);
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => (child.exitCode !== null ? r() : child.once('exit', r)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const log = logs.join('');
  for (const m of ERROR_MARKERS) if (log.includes(m)) failures.push(`server log contains "${m}"`);
  if (failures.length) {
    for (const f of failures) console.log(`FAIL ${f}`);
    console.log(`server log (tail):\n${log.slice(-1500)}`);
    console.error(`\nStandalone page check FAILED (${failures.length} problem(s)).`);
    process.exit(1);
  }
  console.log(`\nStandalone page check passed: ${PAGES.length} pages render in the compiled production server.`);
})().catch((err) => {
  console.error(`Standalone page check FAILED: ${err.message}`);
  process.exit(1);
});
