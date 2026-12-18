/**
 * AURA-ANDROID-REL-04 (#392 integration of MG-02-I1 #415 and MG-03-I1 #418; owner requirement) -- My Groups and Moments
 * writes are bound to their ORIGINATING account, on the ACTUAL product: a production build with My People and My Groups switched on (build and
 * server flags), real Chromium, the real routes and a disposable, fully migrated PostgreSQL.
 *
 *   B1  create, add members (PUT), rename (PATCH) and delete through the UI: every write carries the originating
 *       account's X-Aura-Expected-Account and lands for that account only
 *   M1  Moments: create, change people (PUT), edit (PATCH) and delete through the UI -- every write carries the
 *       originating account and lands for that account only
 *   B2  stale completion: a create held in flight while another tab announces a different account -- the screen shows
 *       NO result (no saved group, no error) and nothing is written for any other account
 *   B3  stale dispatch: while another tab is signing out (fresh transition marker), a write is refused before dispatch
 *       (no request sent)
 *   B4  reads (group list / detail) still carry the account through the global wrapper
 *
 * Builds apps/web WITH the My People / My Groups presentation flags (always; it must run last in its CI job).
 * Requires DATABASE_URL. Synthetic accounts; 127.0.0.1.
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
const env = { ...process.env, DATABASE_URL, AUTH_SECRET, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_AURA_MY_PEOPLE: '1', NEXT_PUBLIC_AURA_MY_GROUPS: '1', AURA_MY_PEOPLE_ENABLED: '1', AURA_MY_GROUPS_ENABLED: '1' };
process.env.AUTH_SECRET = AUTH_SECRET;
const auth = require(path.join(WEB, 'lib', 'auth'));
let passed = 0, failed = 0;
function check(label: string, ok: boolean) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`); }
const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const FIXED = Date.parse('2026-11-27T06:35:00.000Z'); // 12:05 IST: a favourable Chennai window with a "Start now" card
const UNVERIFIED = "Couldn't verify whether this activity was saved.";

async function main() {
  if (!(process.env.REL04_MG_SKIP_BUILD === '1' && fs.existsSync(path.join(WEB, '.next', 'BUILD_ID')))) { // the flagged build (REL04_SKIP_BUILD is ignored: other suites' builds have the flags off)
    console.log('building apps/web (next build, My People + My Groups flags on)…');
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
      const email = `mg-bind-${tag}-${Date.now()}@example.invalid`;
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
    const S = await session('a');
    const person = await prisma.savedPerson.create({ data: { ownerUserId: S.user.id, name: 'Bound person' } });
    await prisma.savedPerson.create({ data: { ownerUserId: S.user.id, name: 'Second person' } });
    const groupWrites: any[] = [], groupReads: any[] = [];
    const watchGroups = (p: any) => p.on('request', (r: any) => {
      const u = new URL(r.url()); if (!u.pathname.startsWith('/api/groups') && !u.pathname.startsWith('/api/moments')) return;
      (r.method() === 'GET' ? groupReads : groupWrites).push({ method: r.method(), path: u.pathname, account: r.headers()['x-aura-expected-account'], body: r.postData() });
    });
    const groups = async () => (await pg.query('select g.id, g.name, g."ownerUserId", (select count(*)::int from "PeopleGroupMember" m where m."groupId" = g.id) as members from "PeopleGroup" g where g."ownerUserId" = $1 order by g.name', [S.user.id])).rows;
    const allGroupsNamed = async (n: string) => (await pg.query('select "ownerUserId" from "PeopleGroup" where name = $1', [n])).rows;
    const until = async (p: any, f: () => Promise<boolean>, ms = 10000) => { for (let i = 0; i < ms / 100; i++) { if (await f()) return true; await p.waitForTimeout(100); } return false; };
    const p = await S.ctx.newPage(); S.watch(p); watchGroups(p);
    await p.clock.setFixedTime(new Date(FIXED));
    await p.goto(origin);
    await youNav(p).waitFor({ timeout: 15000 });
    await youNav(p).click();
    await p.getByText('My People', { exact: true }).first().click();
    await p.getByRole('tab', { name: 'Groups' }).click({ timeout: 15000 });
    // ================================================================ B1
    await p.getByRole('button', { name: '+ New group' }).first().click();
    await p.locator('#group-name').fill('Bound group');
    await p.getByRole('button', { name: 'Create group' }).click();
    const created = await until(p, async () => (await groups()).some((g: any) => g.name === 'Bound group'));
    await p.getByRole('button', { name: 'Add people' }).click({ timeout: 10000 });
    await p.locator('[data-testid="member-option"]').filter({ hasText: 'Bound person' }).click();
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    const added = await until(p, async () => (await groups()).some((g: any) => g.name === 'Bound group' && g.members === 1));
    await p.getByRole('button', { name: 'Edit', exact: true }).click();
    await p.locator('#group-name').fill('Bound group renamed');
    await p.getByRole('button', { name: 'Save changes' }).click();
    const renamed = await until(p, async () => (await groups()).some((g: any) => g.name === 'Bound group renamed'));
    await p.getByRole('button', { name: 'Delete group →' }).click({ timeout: 10000 });
    await p.getByRole('button', { name: 'Yes, delete group' }).click();
    const deleted = await until(p, async () => (await groups()).length === 0);
    const b1 = groupWrites.map((w) => ({ method: w.method, path: w.path.replace(/[0-9a-f-]{36}/, ':id'), account: w.account === S.user.id ? 'A' : w.account }));
    console.log('MG-B1 ' + JSON.stringify({ created, added, renamed, deleted, writes: b1, reads: groupReads.length, readsBound: groupReads.every((r) => r.account === S.user.id) }));
    check('B1 create, add member (PUT), rename (PATCH) and delete through the UI: each landed for the originating account', created && added && renamed && deleted);
    check('B1 every My Groups write carried the ORIGINATING account (X-Aura-Expected-Account) -- POST, PUT, PATCH, DELETE', ['POST', 'PUT', 'PATCH', 'DELETE'].every((m) => groupWrites.some((w) => w.method === m)) && groupWrites.every((w) => w.account === S.user.id));
    check('B4 group reads carried the account through the global wrapper', groupReads.length > 0 && groupReads.every((r) => r.account === S.user.id));

    // ================================================================ M1 Moments
    const moments = async () => (await pg.query('select m.id, m.title, (select count(*)::int from "PlannedMomentPerson" x where x."plannedMomentId" = m.id) as people from "PlannedMoment" m where m."ownerUserId" = $1 order by m.title', [S.user.id])).rows;
    const mw0 = groupWrites.length;
    await p.getByRole('tab', { name: 'Moments' }).click({ timeout: 15000 });
    await p.getByRole('button', { name: '+ New Moment' }).first().click();
    await p.locator('#moment-title').fill('Bound Moment');
    await p.locator('[data-testid="moment-person-option"]').filter({ hasText: 'Bound person' }).click();
    await p.getByRole('button', { name: 'Save Moment' }).click();
    const mCreated = await until(p, async () => (await moments()).some((m: any) => m.title === 'Bound Moment' && m.people === 1));
    await p.getByRole('button', { name: 'Change people' }).click({ timeout: 10000 });
    await p.locator('[data-testid="moment-person-option"]').filter({ hasText: 'Second person' }).click();
    await p.getByRole('button', { name: 'Save people' }).click();
    const mPeople = await until(p, async () => (await moments()).some((m: any) => m.title === 'Bound Moment' && m.people === 2));
    await p.getByRole('button', { name: 'Edit', exact: true }).click();
    await p.locator('#moment-title').fill('Bound Moment renamed');
    await p.getByRole('button', { name: 'Save changes' }).click();
    const mRenamed = await until(p, async () => (await moments()).some((m: any) => m.title === 'Bound Moment renamed'));
    await p.getByRole('button', { name: 'Delete Moment →' }).click({ timeout: 10000 });
    await p.getByRole('button', { name: 'Yes, delete Moment' }).click();
    const mDeleted = await until(p, async () => (await moments()).length === 0);
    const mw = groupWrites.slice(mw0).filter((w) => w.path.startsWith('/api/moments'));
    console.log('MG-M1 ' + JSON.stringify({ mCreated, mPeople, mRenamed, mDeleted, writes: mw.map((w) => ({ method: w.method, path: w.path.replace(/[0-9a-f-]{36}/, ':id'), account: w.account === S.user.id ? 'A' : w.account })) }));
    check('M1 Moments: create, change people (PUT), edit (PATCH) and delete through the UI each landed for the originating account', mCreated && mPeople && mRenamed && mDeleted);
    check('M1 every Moments write carried the ORIGINATING account (X-Aura-Expected-Account) -- POST, PUT, PATCH, DELETE', ['POST', 'PUT', 'PATCH', 'DELETE'].every((m) => mw.some((w) => w.method === m)) && mw.every((w) => w.account === S.user.id));
    await p.getByRole('tab', { name: 'Groups' }).click({ timeout: 15000 });

    // ================================================================ B2 stale completion
    let release: () => void = () => {};
    const held = new Promise<void>((r) => { release = r; });
    let seen = false;
    await p.route('**/api/groups', async (r: any) => { if (r.request().method() !== 'POST') return r.continue(); seen = true; await held; try { await r.continue(); } catch { /* aborted by the page */ } });
    await p.getByRole('button', { name: '+ New group' }).first().click();
    await p.locator('#group-name').fill('Stale group');
    const w0 = groupWrites.length;
    await p.getByRole('button', { name: 'Create group' }).click();
    await until(p, async () => seen);
    const other = await S.ctx.newPage();
    await other.goto(origin + '/api/health');
    await other.evaluate(() => localStorage.setItem('aura_account_announce_v2', JSON.stringify({ account: 'another-account', tab: 'other-tab', at: Date.now() })));
    await p.waitForTimeout(500);
    release();
    await p.waitForTimeout(2000);
    const alerts = (await p.locator('[role="alert"]').allTextContents()).join(' ');
    const shownSaved = await p.locator('h2', { hasText: 'Stale group' }).count();
    const staleRows = await allGroupsNamed('Stale group');
    console.log('MG-B2 ' + JSON.stringify({ seen, alerts, shownSaved, staleRows: staleRows.map((r: any) => r.ownerUserId === S.user.id ? 'A' : r.ownerUserId), write: groupWrites.slice(w0).map((w) => ({ method: w.method, account: w.account === S.user.id ? 'A' : w.account })) }));
    check('B2 a create whose account changed mid-flight shows NO result (no saved group, no error) and writes nothing for any other account', seen && shownSaved === 0 && alerts.trim() === '' && staleRows.every((r: any) => r.ownerUserId === S.user.id) && groupWrites.slice(w0).every((w) => w.account === S.user.id));
    await p.unroute('**/api/groups');

    // ================================================================ B3 stale dispatch
    await p.reload(); await youNav(p).waitFor({ timeout: 15000 });
    await youNav(p).click();
    await p.getByText('My People', { exact: true }).first().click();
    await p.getByRole('tab', { name: 'Groups' }).click({ timeout: 15000 });
    await p.getByRole('button', { name: '+ New group' }).first().click();
    await p.locator('#group-name').fill('Refused group');
    await other.evaluate(() => localStorage.setItem('aura_auth_transition_v2', JSON.stringify({ kind: 'signing-out', tx: 't', tab: 'other-tab', at: Date.now() })));
    await p.waitForTimeout(300);
    const w1 = groupWrites.length;
    await p.getByRole('button', { name: 'Create group' }).click();
    await p.waitForTimeout(1500);
    const refusedRows = await allGroupsNamed('Refused group');
    const refusedSent = groupWrites.slice(w1).length;
    console.log('MG-B3 ' + JSON.stringify({ refusedSent, refusedRows: refusedRows.length, alert: (await p.locator('[role="alert"]').allTextContents()).join(' ') }));
    check('B3 during another tab\'s sign-out a My Groups write is refused BEFORE dispatch: no request sent, no row', refusedSent === 0 && refusedRows.length === 0);
    await other.evaluate(() => localStorage.removeItem('aura_auth_transition_v2'));
    await S.ctx.close();
    await pg.query('delete from "PeopleGroup" where "ownerUserId" = $1', [S.user.id]).catch(() => undefined);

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
