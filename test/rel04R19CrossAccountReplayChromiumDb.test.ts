/**
 * AURA-ANDROID-REL-04 R19 (39267 follow-up, AUTH #407 coordination) -- CROSS-ACCOUNT REPLAY on the ACTUAL product:
 * production build (next build / next start), real Chromium, the real habit-logs route and a disposable, fully
 * migrated PostgreSQL. One browser profile is used by account A and then by account B (the session cookie is replaced
 * WITHOUT a sign-out, the harder case: no sign-out cleanup runs).
 *
 *   X1  A leaves an unscoped REL-05 legacy queue (`offline_habit_queue`, no account) and an A-owned unresolved
 *       operation; B opens the app: startup, offline->online, visibility and reload send ZERO activity requests;
 *       nothing is stored for B; A's operation is not shown to B and is still A's; the legacy array is byte-identical
 *  X2  B's own Save is the only request: bound to B (X-Aura-Expected-Account), a fresh id, 1 row for B
 *  X3  switching back to A: A's operation is shown again, still owned by A, its original id, nothing re-sent
 *  X4  server boundary: a legacy body POSTed under B's session without an account binding (the shape of the
 *       pre-REL-04 / AUTH I2 mount-time replay) is refused 503 client_upgrade_required; bound to A while B's
 *       session is current is refused 409 account_mismatch; no row is written for either account
 *  N   negative control: a client that DOES replay the legacy array bound to the current account (B) succeeds --
 *       the row lands in B's history. The server cannot tell whose entry it was; the guarantee is the client's
 *       single disabled dispatch boundary, so any merge must keep it (no legacy-queue POST in app code).
 *  P   source pins: no app code reads `offline_habit_queue` for dispatch; the replay boundary is disabled.
 *
 * Requires DATABASE_URL. Builds apps/web unless REL04_SKIP_BUILD=1 and a build exists. Synthetic accounts; 127.0.0.1.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { revealRightNowOptions } from './ux02RightNowOptions';
import { v2BrowserCookie, v2CookieHeader, V2_PROD_COOKIE } from './rel04V2BrowserSession';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.log('FAIL DATABASE_URL is required (a disposable database with migrations applied)'); process.exit(1); }
const AUTH_SECRET = 'rel04-r15-operation-contract-secret-not-for-production-0123456789'; // the shared synthetic secret of the REL-04 browser suites (one build)
const env = { ...process.env, DATABASE_URL, AUTH_SECRET, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };
process.env.AUTH_SECRET = AUTH_SECRET;
const auth = require(path.join(WEB, 'lib', 'auth'));
let passed = 0, failed = 0;
function check(label: string, ok: boolean) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`); }
const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const FIXED = Date.parse('2026-11-27T06:35:00.000Z'); // 12:05 IST: a favourable Chennai window with a "Start now" card
const UNVERIFIED = "Couldn't verify whether this activity was saved.";

async function main() {
  if (!(process.env.REL04_SKIP_BUILD === '1' && fs.existsSync(path.join(WEB, '.next', 'BUILD_ID')))) {
    console.log('building apps/web (next build)…');
    const b = spawnSync('npm', ['run', 'build'], { cwd: WEB, env, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (b.status !== 0) { console.log((b.stdout ?? '') + (b.stderr ?? '')); console.log('FAIL next build'); process.exit(1); }
  }
  const { PrismaClient } = require(require.resolve('@prisma/client', { paths: [WEB] }));
  const prisma = new PrismaClient({ datasources: { db: { url: DATABASE_URL } } });
  const pg = new (require(require.resolve('pg', { paths: [WEB] })).Pool)({ connectionString: DATABASE_URL });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let server: ChildProcess | null = null;
  let serverLog: string[] = [];
  let browser: any = null;
  const users: string[] = [];
  try {
    server = spawn('npx', ['next', 'start', '-p', String(port), '-H', '127.0.0.1', '--keepAliveTimeout', '120000'] /* 39310: proxied route.fetch reuses idle sockets; Node's 5 s default races their reuse (R18 ECONNRESET evidence) */, { cwd: WEB, env, stdio: ['ignore', 'pipe', 'pipe'] });
    // drain the server's output: an unread pipe fills (~64 KB) and then blocks the server's writes -- and its requests
    serverLog = [];
    for (const st of [server.stdout, server.stderr]) st?.on('data', (c: Buffer) => { serverLog.push(c.toString()); if (serverLog.length > 400) serverLog.shift(); });
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { await new Promise((r) => setTimeout(r, 150)); try { ready = (await fetch(`${origin}/api/health`)).status < 500; } catch { /* not yet */ } }
    check('S0 the production build serves (next start)', ready);
    if (!ready) return;
    const { chromium } = require('@playwright/test');
    browser = await chromium.launch();
    console.log('versions', JSON.stringify({ chromium: browser.version(), node: process.version }));

    async function session(tag: string) {
      const email = `r19x-${tag}-${Date.now()}@example.invalid`;
      const user = await prisma.user.create({ data: { email, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', onboardingResolvedAt: new Date() } });
      users.push(user.id);
      const ctx = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Kolkata' });
      await revealRightNowOptions(ctx); // AURA-UX-02-I2: open Right Now's "Other options" (Good Right Now) as a user would
      await ctx.addCookies([await v2BrowserCookie(user.id, origin)]);
      const rows = async () => (await pg.query('select id, "clientRequestId", "activityTitle", "logTimestamp", "durationMinutes", "logSource" from "HabitLog" where "userId" = $1 order by "logTimestamp", id', [user.id])).rows;
      const posts: any[] = [];
      const watch = (p: any) => {
        p.on('request', (r: any) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/habit-logs') posts.push({ account: r.headers()['x-aura-expected-account'], body: r.postDataJSON() }); });
        p.on('pageerror', (e: Error) => console.log(`[${tag}] page error`, e.message));
      };
      return { user, ctx, rows, posts, watch };
    }
    const inspect = (p: any) => p.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('aura-offline', 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const t = db.transaction(['records', 'claims', 'tombstones'], 'readonly');
        const pairs = ['records', 'claims', 'tombstones'].map((n) => [n, t.objectStore(n).getAll()] as const);
        // read through the requests' own results (a held completion never blocks this inspection)
        Promise.all(pairs.map(([, r]) => new Promise((ok) => { r.onsuccess = () => ok(r.result); }))).then(() => { const data = Object.fromEntries(pairs.map(([n, r]) => [n, r.result])); db.close(); resolve(data); });
      };
    })) as Promise<{ records: any[]; claims: any[]; tombstones: any[] }>;
    const putMarker = (p: any, m: Record<string, unknown>) => p.evaluate((marker: any) => new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aura-offline', 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('tombstones', 'readwrite');
        tx.objectStore('tombstones').put(marker);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), m);
    const key = (owner: string, crid: string) => ['d', owner, crid].join(String.fromCharCode(0));
    const canonical = (b: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.keys(b).sort().filter((k) => b[k] !== undefined).map((k) => [k, b[k]])));
    const startButton = (p: any) => p.locator('button').filter({ hasText: /^Start now$/ }).first();
    const youNav = (p: any) => p.locator('nav').getByText('You', { exact: true }).last();
    async function openCalendarModal(p: any) {
      await youNav(p).click();
      await p.getByRole('button', { name: /Activity log/i }).first().click();
      await p.getByRole('button', { name: '+ Log Activity', exact: true }).click();
    }
    async function saveEntry(p: any, title: string) {
      await p.locator('#quick-log-activity').fill(title);
      await p.locator('input[type="time"]').fill('10:00');
      await p.getByRole('button', { name: /^Save "/ }).click();
    }
    const putRecord = (p: any, r: Record<string, unknown>) => p.evaluate((rec: any) => new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('aura-offline', 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => { const db = req.result; const tx = db.transaction('records', 'readwrite'); tx.objectStore('records').put(rec); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
    }), r);
    const state = async (p: any) => JSON.stringify(await inspect(p));
    /** The real route commits; the acknowledgement for the FIRST request id is unreadable while `unreadable.on`. */
    const ambiguous = (unreadable: { on: boolean; id: string }) => async (r: any) => {
      if (r.request().method() !== 'POST') return r.continue();
      const b = r.request().postDataJSON();
      const reply = await r.fetch();
      if (!unreadable.id) unreadable.id = b.clientRequestId;
      if (unreadable.on && b.clientRequestId === unreadable.id) return r.fulfill({ status: 200, contentType: 'text/html', body: '<html>Unreadable acknowledgement</html>' });
      return r.fulfill({ response: reply });
    };
    async function committedUnverified(S: any, title: string) {
      const u = { on: true, id: '' };
      const a = await S.ctx.newPage(); S.watch(a);
      await a.route('**/api/habit-logs', ambiguous(u));
      await a.clock.setFixedTime(new Date(FIXED));
      await a.goto(origin);
      await youNav(a).waitFor({ timeout: 15000 });
      await openCalendarModal(a);
      await saveEntry(a, title);
      await a.getByText(UNVERIFIED, { exact: false }).first().waitFor({ timeout: 10000 });
      const st = await inspect(a);
      if (st.records.length !== 1 || (await S.rows()).length !== 1 || !u.id) throw new Error('committed-unverified preconditions');
      return { a, u, record: st.records[0], original: u.id };
    }
    async function restart(S: any, u?: { on: boolean; id: string }) {
      const b = await S.ctx.newPage(); S.watch(b);
      if (u) await b.route('**/api/habit-logs', ambiguous(u));
      await b.clock.setFixedTime(new Date(FIXED));
      await b.goto(origin);
      await youNav(b).waitFor({ timeout: 15000 });
      await b.waitForTimeout(1500);
      return b;
    }
    const title = 'Account A unverified entry';
    const legacyEntries = [
      { activityTitle: 'REL-05 legacy entry one', activeWindow: 'NEUTRAL', logTimestamp: '2026-11-20T06:00:00.000Z', durationMinutes: 30, tempId: 'legacy-1', clientRequestId: 'r19x-legacy-crid-1' },
      { activityTitle: 'REL-05 legacy entry two', activeWindow: 'NEUTRAL', logTimestamp: '2026-11-21T06:00:00.000Z', durationMinutes: 20, tempId: 'legacy-2' },
    ];
    const legacy = JSON.stringify(legacyEntries);
    const legacyRows = async () => (await pg.query('select "userId", "clientRequestId", "activityTitle" from "HabitLog" where "activityTitle" like $1 or "clientRequestId" = $2', ['REL-05 legacy entry%', 'r19x-legacy-crid-1'])).rows;

    // ================================================================ source pins
    {
      const read = (rel: string) => fs.readFileSync(path.join(WEB, rel), 'utf8');
      const walk = (dir: string): string[] => fs.readdirSync(path.join(WEB, dir), { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : /\.(tsx?|jsx?)$/.test(d.name) ? [path.join(dir, d.name)] : []);
      const appFiles = [...walk('app'), ...walk('components')];
      const legacyReaders = appFiles.filter((f) => /offline_habit_queue/.test(read(f)) && !/^app\/page\.tsx$/.test(f));
      const page = read('app/page.tsx');
      const pageLegacyCode = page.split('\n').filter((l) => /offline_habit_queue/.test(l) && !/^\s*(\/\/|\*)/.test(l));
      const sync = read('lib/activitySync.ts');
      console.log('R19X-pins ' + JSON.stringify({ legacyReaders, pageLegacyCode }));
      check('P no app / component code reads the unscoped legacy queue key (comments only); Home never touches it in code', legacyReaders.length === 0 && pageLegacyCode.length === 0);
      check('P the single replay boundary is disabled outside the test harness flag', /__AURA_TEST_ENABLE_DORMANT_REPLAY__/.test(sync) && /EMPTY\('disabled'\)/.test(sync));
    }

    // ================================================================ X1-X4, N
    {
      const A = await session('a');
      const B = await session('b');
      const { a, u, record, original } = await committedUnverified(A, title);
      await a.evaluate((v: string) => localStorage.setItem('offline_habit_queue', v), legacy);
      await a.close();
      u.on = false;
      const bEmail = (await prisma.user.findUnique({ where: { id: B.user.id } })).email;
      const aEmail = (await prisma.user.findUnique({ where: { id: A.user.id } })).email;
      const asAccount = async (who: 'A' | 'B') => {
        await A.ctx.clearCookies();
        await A.ctx.addCookies([await v2BrowserCookie(who === 'A' ? A.user.id : B.user.id, origin)]);
      };
      // one browser profile (A's context): replace A's session with B's, no sign-out
      await asAccount('B');
      const p0 = A.posts.length;
      const b = await A.ctx.newPage(); A.watch(b);
      await b.clock.setFixedTime(new Date(FIXED));
      await b.goto(origin);
      await youNav(b).waitFor({ timeout: 15000 });
      await b.waitForTimeout(1500);
      await b.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); }); await b.waitForTimeout(1200);
      await b.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await b.reload(); await youNav(b).waitFor({ timeout: 15000 }); await b.waitForTimeout(1500);
      const automatic = A.posts.slice(p0);
      const shownToB = await b.locator(`[data-operation-id="${original}"]`).count();
      const pageText = (await b.locator('body').innerText()).replace(/\s+/g, ' ');
      const st1 = await inspect(b);
      const legacyKept1 = (await b.evaluate(() => localStorage.getItem('offline_habit_queue'))) === legacy;
      const aRows1 = await A.rows(), bRows1 = await B.rows();
      console.log('R19X-X1 ' + JSON.stringify({ automatic: automatic.length, shownToB, mentionsA: pageText.includes(title), records: st1.records.map((r: any) => ({ owner: r.ownerUserId === A.user.id ? 'A' : r.ownerUserId === B.user.id ? 'B' : r.ownerUserId, crid: r.clientRequestId })), legacyKept1, aRows: aRows1.length, bRows: bRows1.length }));
      check('X1 account B in the same browser: startup, offline->online, visibility and reload send ZERO activity requests', automatic.length === 0);
      check('X1 nothing is written for B; A keeps exactly its 1 row; no legacy entry reaches PostgreSQL', bRows1.length === 0 && aRows1.length === 1 && (await legacyRows()).length === 0);
      check('X1 A\'s unresolved operation is not shown to B and is still A\'s (owner, id, body unchanged); the legacy array is byte-identical', shownToB === 0 && !pageText.includes(title) && st1.records.length === 1 && st1.records[0].ownerUserId === A.user.id && st1.records[0].clientRequestId === original && JSON.stringify(st1.records[0].item) === JSON.stringify(record.item) && legacyKept1);

      // X2 B's own Save
      const p1 = A.posts.length;
      await openCalendarModal(b);
      await saveEntry(b, 'Account B own entry');
      for (let i = 0; i < 40 && (await B.rows()).length === 0; i++) await b.waitForTimeout(250);
      const sent2 = A.posts.slice(p1);
      const bRows2 = await B.rows();
      console.log('R19X-X2 ' + JSON.stringify({ sent: sent2.map((x: any) => ({ account: x.account === B.user.id ? 'B' : x.account, crid: x.body.clientRequestId, title: x.body.activityTitle })), bRows: bRows2.map((r: any) => r.activityTitle) }));
      const foreignIds = new Set([original, 'r19x-legacy-crid-1']);
      check('X2 B\'s own Save is the only request: bound to B, a fresh id (never A\'s or a legacy id); 1 row for B; A unchanged', sent2.length === 1 && sent2[0].account === B.user.id && sent2[0].body.activityTitle === 'Account B own entry' && !foreignIds.has(sent2[0].body.clientRequestId) && bRows2.length === 1 && bRows2[0].activityTitle === 'Account B own entry' && (await A.rows()).length === 1);
      await b.close();

      // X3 back to A
      await asAccount('A');
      const p3 = A.posts.length;
      const a2 = await A.ctx.newPage(); A.watch(a2);
      await a2.clock.setFixedTime(new Date(FIXED));
      await a2.goto(origin);
      await youNav(a2).waitFor({ timeout: 15000 });
      const itemA = a2.locator(`[data-operation-id="${original}"]`);
      await itemA.waitFor({ timeout: 12000 }).catch(() => undefined);
      const shownToA = await itemA.count();
      const st3 = await inspect(a2);
      console.log('R19X-X3 ' + JSON.stringify({ shownToA, sent: A.posts.length - p3, records: st3.records.map((r: any) => ({ owner: r.ownerUserId === A.user.id ? 'A' : r.ownerUserId, crid: r.clientRequestId })) }));
      check('X3 back to A: A\'s operation is shown again under its original id, still owned by A; nothing re-sent; legacy array byte-identical', shownToA === 1 && A.posts.length === p3 && st3.records.length === 1 && st3.records[0].ownerUserId === A.user.id && st3.records[0].clientRequestId === original && (await a2.evaluate(() => localStorage.getItem('offline_habit_queue'))) === legacy && (await A.rows()).length === 1);
      await a2.close();

      // X4 server boundary (B's session current)
      const bCookie = await v2CookieHeader(B.user.id);
      const { tempId: _t, ...legacyBody } = legacyEntries[0];
      const unbound = await fetch(`${origin}/api/habit-logs`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: bCookie }, body: JSON.stringify(legacyBody) });
      const unboundBody = await unbound.json().catch(() => ({}));
      const wrong = await fetch(`${origin}/api/habit-logs`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: bCookie, 'X-Aura-Expected-Account': A.user.id }, body: JSON.stringify(legacyBody) });
      const wrongBody = await wrong.json().catch(() => ({}));
      console.log('R19X-X4 ' + JSON.stringify({ unbound: [unbound.status, unboundBody.code], wrong: [wrong.status, wrongBody.code], legacyRows: (await legacyRows()).length }));
      check('X4 a legacy body POSTed under B\'s session without an account binding (the pre-REL-04 / AUTH I2 replay shape) is refused 503 client_upgrade_required', unbound.status === 503 && unboundBody.code === 'client_upgrade_required');
      check('X4 the same body bound to A while B\'s session is current is refused 409 account_mismatch; no legacy row for either account', wrong.status === 409 && wrongBody.code === 'account_mismatch' && (await legacyRows()).length === 0 && (await A.rows()).length === 1 && (await B.rows()).length === 1);

      // N negative control: a client that replays the legacy array bound to the CURRENT account
      await asAccount('B');
      const n = await A.ctx.newPage();
      await n.clock.setFixedTime(new Date(FIXED));
      await n.goto(origin);
      await youNav(n).waitFor({ timeout: 15000 });
      const statuses = await n.evaluate(async (bId: string) => {
        const q = JSON.parse(localStorage.getItem('offline_habit_queue') ?? '[]');
        const out: number[] = [];
        for (const { tempId, ...payload } of q) out.push((await fetch('/api/habit-logs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aura-Expected-Account': bId }, body: JSON.stringify(payload) })).status);
        return out;
      }, B.user.id);
      const leaked = (await legacyRows()).filter((r: any) => r.userId === B.user.id);
      console.log('R19X-N ' + JSON.stringify({ statuses, leaked: leaked.map((r: any) => r.activityTitle) }));
      check('N negative control: a client that replays the unscoped legacy array bound to the current account DOES reassign A\'s earlier entries to B (the harness detects it; the server cannot) -- the guarantee rests on the disabled client boundary', statuses.every((s: number) => s >= 200 && s < 300) && leaked.length === legacyEntries.length);
      await pg.query('delete from "HabitLog" where "userId" = $1 and "activityTitle" like $2', [B.user.id, 'REL-05 legacy entry%']);
      await n.close();
      await A.ctx.close(); await B.ctx.close();
    }

  } catch (e) {
    console.log('FAIL unexpected error', e instanceof Error ? e.stack : e);
    failed++;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) server.kill('SIGTERM');
    if (users.length) { await pg.query('delete from "HabitLog" where "userId" = any($1)', [users]).catch(() => undefined); await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined); }
    await prisma.$disconnect(); await pg.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
