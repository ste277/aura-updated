/**
 * AURA-ACCOUNT-01 acceptance scenarios 16-18 (R4) on the ACTUAL product: production build (next build / next start),
 * real Chromium, the real /account/delete screen, the real delete-account / account-deletion status / habit-logs routes
 * and a disposable, fully migrated PostgreSQL. The browser-level counterpart of the in-memory R19-harness checks in
 * test/accountDeletionClient.test.ts (D1/16, D6, D9/17, D10/18).
 *
 * Every account's unsynced activity is created through the real Calendar Save with an unreadable acknowledgement
 * (the server commits, the client keeps an unresolved, account-owned IndexedDB record -- the R19 "queued" state).
 * Every POST to an activity-log endpoint (/api/habit-logs, /api/habits/:id/log, /api/plans/:id/log) is counted.
 *
 *   16   A (1 unsynced record + a per-account localStorage key) deletes the account on /account/delete; B then signs in
 *        on the same browser profile: startup, offline->online, visibility and reload send ZERO activity POSTs; nothing
 *        is written for B; A's owned record and A's key are gone (B's key kept); A's user / sessions / rows are gone.
 *   16U  outcome unknown (the server COMMITS, the answer is lost, every receipt probe fails): A's record, A's key and
 *        A's pending requestId (exactly the one sent) are KEPT (no discard); B signs in on the same tab: zero activity
 *        POSTs, nothing reassigned, and (B10) B sees only B's own delete form -- no "Check again", no probe, never A's
 *        confirmation -- and A's pending record is unchanged. Signed out on that tab, the recovery works: "Check again"
 *        with the probe still failing stays "Checking" (never success); answered deleted, "Account deleted" and only
 *        then A's record, key and requestId go. (A was deleted on the server, so A cannot sign in again to recover.)
 *   17   local cleanup forced to fail after a confirmed deletion (IndexedDB record deletes and localStorage removals
 *        throw): the screen reports the device cleanup incomplete; A's record stays on the device; B signing in sends
 *        no replay; the same body bound to A under B's session is refused 409 account_mismatch (and unbound 503
 *        client_upgrade_required); no row is written.
 *   18   a second browser context signed in as A (with its own unsynced record): after A deletes the account from the
 *        first context, the second context's session is dead (bound activity POST -> 401, session answer: signed out);
 *        its queue is never replayed (startup, offline->online, visibility, reload); signing in as B there sends
 *        nothing and does not reassign the record.
 *   C    positive control for the zero-POST checks (the product sends no activity automatically: R18 online-first):
 *        a replay attempt fired on the "online" trigger IS counted by the activity-POST detector, and so is the real
 *        resend path (Retry on the recovery notice). Every trigger waits until the page has no request in flight.
 *
 * Requires DATABASE_URL. Builds apps/web unless REL04_SKIP_BUILD=1 and a build exists. Synthetic accounts; the server binds 127.0.0.1, the browser uses http://localhost:<port>.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { v2BrowserCookie } from './rel04V2BrowserSession';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.log('FAIL DATABASE_URL is required (a disposable database with migrations applied)'); process.exit(1); }
const AUTH_SECRET = 'rel04-r15-operation-contract-secret-not-for-production-0123456789'; // the shared synthetic secret of the REL-04 browser suites (one build)
const env = { ...process.env, DATABASE_URL, AUTH_SECRET, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' };
process.env.AUTH_SECRET = AUTH_SECRET;
let passed = 0, failed = 0;
function check(label: string, ok: boolean) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`); }
const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const FIXED = Date.parse('2026-11-27T06:35:00.000Z');
const UNVERIFIED = "Couldn't verify whether this activity was saved.";
const PENDING_KEY = 'aura_account_deletion_pending_v1';
const DONE_KEY = 'aura_account_deletion_done_v1';
const PROBE_ATTEMPTS = 3; // apps/web/lib/accountDeletionClient.ts PROBE_ATTEMPTS: one "Check again" = this many receipt probes
const DAILY = 'aura_daily_briefing_last_expanded_date_';
const ACTIVITY_POST = /^\/api\/(habit-logs|habits\/[^/]+\/log|plans\/[^/]+\/log)$/;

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
  // Next's NextURL reports 127.0.0.1 / ::1 as "localhost", so the same-origin guard (lib/sameOrigin.ts) compares a
  // browser Origin of http://127.0.0.1:<port> with http://localhost:<port> and refuses it (403 cross_site). The browser
  // therefore uses http://localhost:<port>, which Chromium maps to the 127.0.0.1-bound server; Node probes the IP.
  const serverOrigin = `http://127.0.0.1:${port}`;
  const origin = `http://localhost:${port}`;
  let server: ChildProcess | null = null;
  const serverLog: string[] = [];
  let browser: any = null;
  const users: string[] = [];
  const t0 = Date.now();
  try {
    server = spawn('npx', ['next', 'start', '-p', String(port), '-H', '127.0.0.1', '--keepAliveTimeout', '120000'], { cwd: WEB, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const st of [server.stdout, server.stderr]) st?.on('data', (c: Buffer) => { serverLog.push(c.toString()); if (serverLog.length > 400) serverLog.shift(); });
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { await new Promise((r) => setTimeout(r, 150)); try { ready = (await fetch(`${serverOrigin}/api/health`)).status < 500; } catch { /* not yet */ } }
    check('S0 the production build serves (next start)', ready);
    if (!ready) return;
    const { chromium } = require('@playwright/test');
    browser = await chromium.launch({ args: [`--host-resolver-rules=MAP localhost 127.0.0.1`] });
    console.log('versions', JSON.stringify({ chromium: browser.version(), node: process.version }));

    // ------------------------------------------------------------------ helpers
    const inflight = new WeakMap<any, number>();
    /** Waits until the page has had no request in flight for 500 ms (every request a trigger caused has completed). */
    async function settle(p: any, label: string) {
      let quietSince = 0;
      for (let i = 0; i < 200; i++) {
        if ((inflight.get(p) ?? 0) === 0) { if (!quietSince) quietSince = Date.now(); else if (Date.now() - quietSince >= 500) return; }
        else quietSince = 0;
        await p.waitForTimeout(50);
      }
      throw new Error(`${label}: requests still in flight after 10 s`);
    }
    async function newUser(tag: string) {
      const email = `acct1618-${tag}-${Date.now()}@example.invalid`;
      const user = await prisma.user.create({ data: { email, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', onboardingResolvedAt: new Date() } });
      users.push(user.id);
      return user.id as string;
    }
    const rowsOf = async (id: string) => (await pg.query('select id, "clientRequestId", "activityTitle" from "HabitLog" where "userId" = $1', [id])).rows;
    const userExists = async (id: string) => (await pg.query('select 1 from "User" where id = $1', [id])).rowCount > 0;
    const sessionsOf = async (id: string) => (await pg.query('select count(*)::int as n from "AuthSession" where "userId" = $1 and "revokedAt" is null', [id])).rows[0].n as number;
    /** One browser profile (context) with a counter for every POST it sends. */
    async function profile(tag: string) {
      const ctx = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Kolkata' });
      const posts: Array<{ path: string; account: string | undefined; body: any; status?: number; page: string }> = [];
      const watch = (p: any, label: string) => {
        p.on('request', (r: any) => {
          if (r.method() !== 'POST') return;
          const entry = { path: new URL(r.url()).pathname, account: r.headers()['x-aura-expected-account'], body: (() => { try { return r.postDataJSON(); } catch { return null; } })(), page: label } as any;
          posts.push(entry);
          r.response().then((res: any) => { entry.status = res?.status(); }).catch(() => undefined);
        });
        inflight.set(p, 0);
        p.on('request', () => inflight.set(p, (inflight.get(p) ?? 0) + 1));
        for (const ev of ['requestfinished', 'requestfailed']) p.on(ev, () => inflight.set(p, Math.max(0, (inflight.get(p) ?? 1) - 1)));
        p.on('pageerror', (e: Error) => console.log(`[${tag}/${label}] page error`, e.message));
        p.on('dialog', (d: any) => { dialogs.push(d.message()); d.accept().catch(() => undefined); });
      };
      const dialogs: string[] = [];
      const activity = (from = 0) => posts.slice(from).filter((x) => ACTIVITY_POST.test(x.path));
      const signIn = async (userId: string) => { await ctx.clearCookies(); await ctx.addCookies([await v2BrowserCookie(userId, origin)]); };
      return { ctx, posts, watch, dialogs, activity, signIn };
    }
    const inspect = (p: any) => p.evaluate(() => new Promise((resolve, reject) => {
      const req = indexedDB.open('aura-offline', 2);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('records')) { db.close(); resolve({ records: [], claims: [], tombstones: [] }); return; }
        const t = db.transaction(['records', 'claims', 'tombstones'], 'readonly');
        const pairs = ['records', 'claims', 'tombstones'].map((n) => [n, t.objectStore(n).getAll()] as const);
        Promise.all(pairs.map(([, r]) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }))).then(() => { const data = Object.fromEntries(pairs.map(([n, r]) => [n, r.result])); db.close(); resolve(data); }, (e) => { db.close(); reject(e); });
      };
    })) as Promise<{ records: any[]; claims: any[]; tombstones: any[] }>;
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
    /** The real route commits; its acknowledgement is unreadable -> one unresolved, account-owned record. */
    async function unsyncedRecord(P: Awaited<ReturnType<typeof profile>>, owner: string, title: string) {
      const p = await P.ctx.newPage(); P.watch(p, 'seed');
      await p.route('**/api/habit-logs', async (r: any) => {
        if (r.request().method() !== 'POST') return r.continue();
        await r.fetch();
        return r.fulfill({ status: 200, contentType: 'text/html', body: '<html>Unreadable acknowledgement</html>' });
      });
      await p.clock.setFixedTime(new Date(FIXED));
      await p.goto(origin);
      await youNav(p).waitFor({ timeout: 15000 });
      await openCalendarModal(p);
      await saveEntry(p, title);
      await p.getByText(UNVERIFIED, { exact: false }).first().waitFor({ timeout: 10000 });
      const st = await inspect(p);
      const mine = st.records.filter((r: any) => r.ownerUserId === owner);
      if (mine.length !== 1 || (await rowsOf(owner)).length !== 1) throw new Error(`setup: unsynced record for ${title}`);
      await p.unroute('**/api/habit-logs');
      await p.close();
      return mine[0];
    }
    async function openApp(P: Awaited<ReturnType<typeof profile>>, label: string, page?: any) {
      const p = page ?? await P.ctx.newPage();
      if (!page) { P.watch(p, label); await p.clock.setFixedTime(new Date(FIXED)); }
      await p.goto(origin);
      await youNav(p).waitFor({ timeout: 15000 });
      await p.waitForTimeout(1500);
      return p;
    }
    /** Every automatic replay trigger the app listens for. */
    async function triggers(p: any) {
      await p.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); }); await p.waitForTimeout(1200); await settle(p, 'online');
      await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForTimeout(500); await settle(p, 'visibility');
      await p.reload(); await p.waitForLoadState('load'); await p.waitForTimeout(2500); await settle(p, 'reload'); // signed out: no You nav
    }
    async function deleteOnScreen(p: any) {
      await p.goto(`${origin}/account/delete`);
      await p.locator('#delete-confirm').waitFor({ timeout: 15000 });
      await p.locator('#delete-confirm').fill('DELETE');
      await p.getByRole('button', { name: 'Permanently delete my account' }).click();
    }
    /** Wait for a screen heading (a recorded check); on timeout print what the page shows instead and go on. */
    async function heading(p: any, name: string, timeout = 20000, P?: { dialogs: string[]; posts: any[] }, label = '') {
      try { await p.getByRole('heading', { name }).waitFor({ timeout }); check(`${label} the screen shows "${name}"`, true); }
      catch {
        const text = await p.locator('body').innerText().catch(() => '(no body)');
        console.log(`DIAG waiting for "${name}" at ${p.url()}: ${String(text).replace(/\s+/g, ' ').slice(0, 600)}`);
        const ss = await p.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).map((k) => [k, sessionStorage.getItem(k)]))).catch(() => null);
        console.log('DIAG sessionStorage ' + JSON.stringify(ss));
        if (P) console.log('DIAG dialogs ' + JSON.stringify(P.dialogs) + ' posts ' + JSON.stringify(P.posts.slice(-6).map((x: any) => [x.path, x.status])));
        check(`${label} the screen shows "${name}"`, false);
      }
    }
    const setKey = (p: any, k: string, v: string) => p.evaluate(([a, b]: string[]) => localStorage.setItem(a, b), [k, v]);
    const getKey = (p: any, k: string) => p.evaluate((a: string) => localStorage.getItem(a), k);
    const sessionAnswer = async (p: any) => p.evaluate(async () => { const r = await fetch('/api/auth/session', { cache: 'no-store' }); return { status: r.status, body: await r.json().catch(() => null) }; });
    const ownersOf = (records: any[], names: Record<string, string>) => records.map((r) => names[r.ownerUserId] ?? r.ownerUserId);

    // ================================================================== C -- positive control for the zero-POST checks
    {
      const C = await newUser('ctl');
      const P = await profile('C');
      await P.signIn(C);
      const rec = await unsyncedRecord(P, C, 'Control C unsynced');
      const p = await openApp(P, 'c');
      // a replay attempt of the stored record, fired by the same "online" trigger the scenarios use
      const body = Object.fromEntries(Object.entries(rec.item).filter(([k]) => !['tempId', 'ownerUserId', 'recordId', 'queuedAt'].includes(k)));
      await p.evaluate(([bodyJson, a]: string[]) => { window.addEventListener('online', () => { void fetch('/api/habit-logs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aura-Expected-Account': a }, body: bodyJson }); }, { once: true }); }, [JSON.stringify(body), C]);
      const c0 = P.posts.length;
      await triggers(p);
      const caught = P.activity(c0);
      console.log('CTL-trigger ' + JSON.stringify(caught.map((x) => [x.path, x.status, x.body?.clientRequestId === rec.clientRequestId, x.account === C])));
      check('C positive control: a replay attempt fired on the "online" trigger is counted by the activity-POST detector (1 POST, the stored request id, bound to C, answered)', caught.length === 1 && caught[0].body?.clientRequestId === rec.clientRequestId && caught[0].account === C && typeof caught[0].status === 'number');
      // the product's real resend path: Retry on the recovery notice, synchronized on the request itself
      const item = p.locator(`[data-operation-id="${rec.clientRequestId}"]`);
      const c1 = P.posts.length;
      const sent = p.waitForRequest((r: any) => r.method() === 'POST' && ACTIVITY_POST.test(new URL(r.url()).pathname), { timeout: 15000 });
      await item.getByRole('button', { name: 'Retry', exact: true }).click();
      await sent; await settle(p, 'retry');
      const retried = P.activity(c1);
      const rows = (await pg.query('select "userId" from "HabitLog" where "clientRequestId" = $1', [rec.clientRequestId])).rows;
      console.log('CTL-retry ' + JSON.stringify({ posts: retried.map((x) => [x.path, x.status, x.body?.clientRequestId === rec.clientRequestId, x.account === C]), rows: rows.length }));
      check("C positive control: the real resend path (Retry on the notice) is counted (1 POST, the original request id, bound to C) and converges on exactly 1 row for C", retried.length === 1 && retried[0].body?.clientRequestId === rec.clientRequestId && retried[0].account === C && rows.length === 1 && rows[0].userId === C);
      await P.ctx.close();
    }

    // ================================================================== 16 -- account switch after a confirmed deletion
    {
      const A = await newUser('16a'), B = await newUser('16b');
      const P = await profile('16');
      await P.signIn(A);
      const rec = await unsyncedRecord(P, A, 'Scenario 16 A unsynced');
      const p = await openApp(P, 'a');
      await setKey(p, DAILY + A, '2026-12-12');
      await setKey(p, DAILY + B, '2026-12-12');
      const before = P.posts.length;
      await deleteOnScreen(p);
      await heading(p, 'Account deleted', 20000, P, '16');
      const st = await inspect(p);
      const deletePosts = P.posts.slice(before).filter((x) => x.path === '/api/users/delete-account');
      const incomplete = await p.getByText("couldn't be removed automatically", { exact: false }).count();
      const kA = await getKey(p, DAILY + A), kB = await getKey(p, DAILY + B);
      const pending = await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY);
      console.log('ACCT16-delete ' + JSON.stringify({ dialogs: P.dialogs, deletePosts: deletePosts.map((x) => [x.status, x.account === A ? 'A' : x.account]), records: ownersOf(st.records, { [A]: 'A', [B]: 'B' }), kA, kB, incomplete, aExists: await userExists(A), aRows: (await rowsOf(A)).length, aSessions: await sessionsOf(A) }));
      check('16 the deletion asks about the 1 unsynced activity log, then sends exactly one account-bound delete (200)', P.dialogs.length === 1 && /1 activity log that has not synced yet/.test(P.dialogs[0]) && deletePosts.length === 1 && deletePosts[0].account === A && deletePosts[0].status === 200);
      check("16 confirmed: A's owned record and A's per-account key are removed on this device; B's key is kept; cleanup complete; no pending requestId", st.records.filter((r: any) => r.ownerUserId === A || r.clientRequestId === rec.clientRequestId).length === 0 && kA === null && kB === '2026-12-12' && incomplete === 0 && pending === null);
      check("16 server: A's user, sessions and activity rows are gone", !(await userExists(A)) && (await rowsOf(A)).length === 0 && (await sessionsOf(A)) === 0);
      // B signs in on the same browser profile
      await P.signIn(B);
      const p0 = P.posts.length;
      const b = await openApp(P, 'b');
      await triggers(b);
      const auto = P.activity(p0);
      const stB = await inspect(b);
      const text = (await b.locator('body').innerText()).replace(/\s+/g, ' ');
      console.log('ACCT16-b ' + JSON.stringify({ activityPosts: auto.length, allPosts: P.posts.slice(p0).map((x) => x.path), records: ownersOf(stB.records, { [A]: 'A', [B]: 'B' }), bRows: (await rowsOf(B)).length }));
      check('16 B signs in on the same browser: startup, offline->online, visibility and reload send ZERO activity POSTs', auto.length === 0);
      check("16 nothing is reassigned to B: B has 0 rows, no record owned by B, A's activity never shown", (await rowsOf(B)).length === 0 && stB.records.length === 0 && !text.includes('Scenario 16 A unsynced'));
      await P.ctx.close();
    }

    // ================================================================== 16U -- deletion outcome unknown
    {
      const A = await newUser('16ua'), B = await newUser('16ub');
      const P = await profile('16U');
      await P.signIn(A);
      const rec = await unsyncedRecord(P, A, 'Scenario 16U A unsynced');
      const p = await openApp(P, 'a');
      await setKey(p, DAILY + A, '2026-12-12');
      const probe = { block: true, count: 0 };
      const sent: string[] = [];
      await p.route('**/api/users/delete-account', async (r: any) => { sent.push(String(r.request().postDataJSON()?.requestId ?? '')); await r.fetch(); return r.abort('failed'); }); // COMMITTED; answer lost
      await p.route('**/api/account-deletion/status', async (r: any) => { probe.count++; return probe.block ? r.abort('failed') : r.continue(); });
      await deleteOnScreen(p);
      await heading(p, 'Checking your deletion', 30000, P, '16U');
      const st = await inspect(p);
      // B10: the kept requestIds are a list of { owner, requestId }, one per account.
      const pendingRaw = await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY);
      const entries = (() => { try { const v = JSON.parse(pendingRaw ?? 'null'); return Array.isArray(v) ? v : null; } catch { return null; } })();
      const pendingIsA = !!entries && entries.length === 1 && entries[0].owner === A && sent.length === 1 && sent[0].length > 0 && entries[0].requestId === sent[0];
      console.log('ACCT16U-unknown ' + JSON.stringify({ probes: probe.count, records: ownersOf(st.records, { [A]: 'A', [B]: 'B' }), kA: await getKey(p, DAILY + A), pending: entries ? entries.map((e: any) => [e.owner === A ? 'A' : e.owner, e.requestId === sent[0] ? 'sent' : 'other']) : pendingRaw, aExists: await userExists(A) }));
      check('16U the server committed (A is gone in PostgreSQL), the answer was lost and every receipt probe failed: the screen shows "Checking your deletion"', !(await userExists(A)) && probe.count >= 3);
      check("16U outcome unknown: A's record (same id), A's key and A's pending requestId (exactly the one sent, owned by A, the only entry) are KEPT -- no discard", st.records.length === 1 && st.records[0].ownerUserId === A && st.records[0].clientRequestId === rec.clientRequestId && (await getKey(p, DAILY + A)) === '2026-12-12' && pendingIsA);
      // B signs in on the same tab (the pending requestId lives in this tab's sessionStorage)
      await p.unroute('**/api/users/delete-account');
      await P.signIn(B);
      const p0 = P.posts.length;
      await openApp(P, 'a', p);
      await triggers(p);
      const auto = P.activity(p0);
      const stB = await inspect(p);
      console.log('ACCT16U-b ' + JSON.stringify({ activityPosts: auto.length, allPosts: P.posts.slice(p0).map((x) => x.path), records: ownersOf(stB.records, { [A]: 'A', [B]: 'B' }), bRows: (await rowsOf(B)).length }));
      check("16U B signs in on the same tab: ZERO activity POSTs; B has 0 rows; A's record is still A's (never reassigned, never discarded)", auto.length === 0 && (await rowsOf(B)).length === 0 && stB.records.length === 1 && stB.records[0].ownerUserId === A && stB.records[0].clientRequestId === rec.clientRequestId);
      // B10: B opens /account/delete on that tab -- even with the receipt probe now answering, B gets only B's own form.
      probe.block = false;
      const probesBeforeB = probe.count;
      const isAsRecord = (records: any[]) => records.length === 1 && records[0].ownerUserId === A && records[0].clientRequestId === rec.clientRequestId;
      await p.goto(`${origin}/account/delete`);
      await heading(p, 'Delete your account', 20000, P, '16U-B');
      await p.waitForTimeout(500);
      const bText = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
      const bCheckAgain = await p.getByRole('button', { name: 'Check again' }).count();
      const bForm = await p.locator('#delete-confirm').count();
      const bHeading = await p.getByRole('heading', { name: 'Delete your account', exact: true }).count();
      const whoB = await sessionAnswer(p);
      const pendingAfterB = await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY);
      console.log('ACCT16U-b-screen ' + JSON.stringify({ session: whoB.body?.user?.id === B ? 'B' : whoB.body?.user, form: bForm, checkAgain: bCheckAgain, probes: probe.count - probesBeforeB, pendingUnchanged: pendingAfterB === pendingRaw }));
      check("16U B (signed in) sees only B's own delete form: no \"Check again\", no \"Checking your deletion\", never \"Account deleted\"", whoB.body?.user?.id === B && bHeading === 1 && bForm === 1 && bCheckAgain === 0 && !/Checking your deletion|Account deleted|couldn.t be removed automatically/.test(bText));
      check("16U B cannot resolve A's pending deletion: no receipt probe was sent, and A's pending record is byte-for-byte unchanged, with A's device record and key", probe.count === probesBeforeB && pendingAfterB === pendingRaw && isAsRecord((await inspect(p)).records) && (await getKey(p, DAILY + A)) === '2026-12-12' && P.activity(p0).length === 0 && (await rowsOf(B)).length === 0);
      // Recovery signed out on the same tab (A no longer exists, so A cannot sign in again).
      await P.ctx.clearCookies();
      probe.block = true;
      await p.goto(`${origin}/account/delete`);
      await heading(p, 'Checking your deletion', 20000, P, '16U-signed-out');
      const whoOut = await sessionAnswer(p);
      const probesBeforeRetry = probe.count;
      await p.getByRole('button', { name: 'Check again' }).click();
      for (let t = Date.now(); probe.count < probesBeforeRetry + PROBE_ATTEMPTS && Date.now() - t < 30000; ) await p.waitForTimeout(100); // every bounded probe attempt failed
      await p.waitForTimeout(500);
      const stillText = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
      check("16U signed out, the tab offers A's recovery; \"Check again\" with the probe still failing (every attempt) stays \"Checking\" and never shows success; A's record and requestId are kept", whoOut.body?.user == null && probe.count >= probesBeforeRetry + PROBE_ATTEMPTS && /Checking your deletion/.test(stillText) && !/Account deleted/.test(stillText) && (await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY)) === pendingRaw && isAsRecord((await inspect(p)).records));
      // "Check again": the probe now answers deleted -> only now A's record goes
      probe.block = false;
      await p.getByRole('button', { name: 'Check again' }).click();
      await heading(p, 'Account deleted', 20000, P, '16U');
      const st2 = await inspect(p);
      const who = await sessionAnswer(p);
      const doneText = (await p.locator('body').innerText()).replace(/\s+/g, ' ');
      console.log('ACCT16U-check-again ' + JSON.stringify({ records: ownersOf(st2.records, { [A]: 'A', [B]: 'B' }), kA: await getKey(p, DAILY + A), pending: await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY), session: who.body?.user ?? null, activityPosts: P.activity(p0).length }));
      check("16U \"Check again\" (probe: deleted) shows \"Account deleted\" with the retention disclosure, and only now removes A's record and key and clears the requestId; still zero activity POSTs; B is untouched", /encrypted backups/.test(doneText) && st2.records.length === 0 && (await getKey(p, DAILY + A)) === null && (await p.evaluate((k: string) => sessionStorage.getItem(k), PENDING_KEY)) === null && who.body?.user == null && P.activity(p0).length === 0 && (await rowsOf(B)).length === 0 && (await userExists(B)) && (await sessionsOf(B)) > 0);
      await P.ctx.close();
    }

    // ================================================================== 17 -- local cleanup fails after the deletion
    {
      const A = await newUser('17a'), B = await newUser('17b');
      const P = await profile('17');
      await P.signIn(A);
      const rec = await unsyncedRecord(P, A, 'Scenario 17 A unsynced');
      const p = await openApp(P, 'a');
      await setKey(p, DAILY + A, '2026-12-12');
      await p.goto(`${origin}/account/delete`);
      await p.locator('#delete-confirm').waitFor({ timeout: 15000 });
      // force every local cleanup step that touches storage to fail in this page (installed before the delete click; the server deletion itself does not touch them)
      await p.evaluate(() => {
        const del = IDBObjectStore.prototype.delete;
        IDBObjectStore.prototype.delete = function (this: IDBObjectStore, k: IDBValidKey | IDBKeyRange) { if (this.name === 'records') throw new DOMException('forced failure', 'UnknownError'); return del.call(this, k); };
        Storage.prototype.removeItem = function () { throw new DOMException('forced failure', 'SecurityError'); };
      });
      await p.locator('#delete-confirm').fill('DELETE');
      await p.getByRole('button', { name: 'Permanently delete my account' }).click();
      await heading(p, 'Account deleted', 20000, P, '17');
      const incomplete = await p.getByText("couldn't be removed automatically", { exact: false }).count();
      const st = await inspect(p);
      console.log('ACCT17-delete ' + JSON.stringify({ incomplete, records: ownersOf(st.records, { [A]: 'A', [B]: 'B' }), kA: await getKey(p, DAILY + A), aExists: await userExists(A) }));
      check('17 the deletion stands (A gone in PostgreSQL) and the screen reports the device cleanup as incomplete', !(await userExists(A)) && incomplete === 1);
      check("17 the forced failure left A's record on this device (still owned by A)", st.records.length === 1 && st.records[0].ownerUserId === A && st.records[0].clientRequestId === rec.clientRequestId);
      await p.close();
      await P.signIn(B);
      const p0 = P.posts.length;
      const b = await openApp(P, 'b');
      await triggers(b);
      const auto = P.activity(p0);
      const stB = await inspect(b);
      console.log('ACCT17-b ' + JSON.stringify({ activityPosts: auto.length, allPosts: P.posts.slice(p0).map((x) => x.path), records: ownersOf(stB.records, { [A]: 'A', [B]: 'B' }), bRows: (await rowsOf(B)).length }));
      check("17 B signs in: ZERO activity POSTs (no replay); B has 0 rows; A's leftover record is kept and not reassigned", auto.length === 0 && (await rowsOf(B)).length === 0 && stB.records.length === 1 && stB.records[0].ownerUserId === A && stB.records[0].clientRequestId === rec.clientRequestId);
      // the server boundary: A's leftover body sent under B's session
      const item = stB.records[0]?.item ?? rec.item;
      const body = Object.fromEntries(Object.entries(item).filter(([k]) => !['tempId', 'ownerUserId', 'recordId', 'queuedAt'].includes(k)));
      const bound = await b.evaluate(async ([bodyJson, a]: string[]) => { const r = await fetch('/api/habit-logs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aura-Expected-Account': a }, body: bodyJson }); return { status: r.status, body: await r.json().catch(() => null) }; }, [JSON.stringify(body), A]);
      const unbound = await b.evaluate(async (bodyJson: string) => { const r = await fetch('/api/habit-logs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: bodyJson }); return { status: r.status, body: await r.json().catch(() => null) }; }, JSON.stringify(body));
      const crRows = (await pg.query('select "userId" from "HabitLog" where "clientRequestId" = $1', [rec.clientRequestId])).rows;
      console.log('ACCT17-server ' + JSON.stringify({ bound: [bound.status, bound.body?.code], unbound: [unbound.status, unbound.body?.code], rowsForId: crRows.length, bRows: (await rowsOf(B)).length }));
      check("17 the server refuses A's leftover replayed under B's session: bound to A -> 409 account_mismatch; unbound -> 503 client_upgrade_required; no row written", bound.status === 409 && bound.body?.code === 'account_mismatch' && unbound.status === 503 && unbound.body?.code === 'client_upgrade_required' && crRows.length === 0 && (await rowsOf(B)).length === 0);
      await P.ctx.close();
    }

    // ================================================================== 18 -- the account's other device
    {
      const A = await newUser('18a'), B = await newUser('18b');
      const P1 = await profile('18-device1');
      const P2 = await profile('18-device2');
      await P1.signIn(A);
      await P2.signIn(A); // a second, independent session for A
      const rec2 = await unsyncedRecord(P2, A, 'Scenario 18 A unsynced on device 2');
      const d2 = await openApp(P2, 'd2');
      const q0 = P2.posts.length;
      const d1 = await openApp(P1, 'd1');
      await deleteOnScreen(d1);
      await heading(d1, 'Account deleted', 20000, P1, '18');
      check('18 A deleted the account from device 1 (A gone in PostgreSQL, no live session left)', !(await userExists(A)) && (await sessionsOf(A)) === 0);
      // device 2: still holding A's (now dead) session cookie
      const dead = await d2.evaluate(async (a: string) => { const r = await fetch('/api/habit-logs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Aura-Expected-Account': a }, body: JSON.stringify({ activityTitle: 'probe', activeWindow: 'NEUTRAL', logTimestamp: '2026-11-27T04:30:00.000Z', durationMinutes: 5, clientRequestId: 'acct18-dead-session-probe' }) }); return { status: r.status, body: await r.json().catch(() => null) }; }, A);
      const s2 = await sessionAnswer(d2);
      await triggers(d2);
      const auto2 = P2.activity(q0).filter((x) => x.body?.clientRequestId !== 'acct18-dead-session-probe');
      const st2 = await inspect(d2);
      console.log('ACCT18-device2 ' + JSON.stringify({ dead: [dead.status, dead.body?.code ?? dead.body?.error], session: [s2.status, s2.body?.user ?? null], activityPosts: auto2.length, records: ownersOf(st2.records, { [A]: 'A', [B]: 'B' }) }));
      check("18 device 2's session is dead: an account-bound activity POST gets 401; the session answer is signed out", dead.status === 401 && s2.status === 200 && (s2.body?.user ?? null) === null);
      check("18 device 2's queue is never replayed (startup, offline->online, visibility, reload: ZERO automatic activity POSTs)", auto2.length === 0 && (await pg.query('select 1 from "HabitLog" where "clientRequestId" = any($1)', [[rec2.clientRequestId, 'acct18-dead-session-probe']])).rowCount === 0);
      check("18 device 2's record is kept and never reassigned (exactly A's record, same request id)", st2.records.length === 1 && st2.records[0].ownerUserId === A && st2.records[0].clientRequestId === rec2.clientRequestId);
      // B signs in on device 2
      await P2.signIn(B);
      const q1 = P2.posts.length;
      await openApp(P2, 'd2', d2);
      await triggers(d2);
      const auto3 = P2.activity(q1);
      const st3 = await inspect(d2);
      console.log('ACCT18-device2-b ' + JSON.stringify({ activityPosts: auto3.length, allPosts: P2.posts.slice(q1).map((x) => x.path), records: ownersOf(st3.records, { [A]: 'A', [B]: 'B' }), bRows: (await rowsOf(B)).length }));
      check("18 B signs in on device 2: ZERO activity POSTs; B has 0 rows; A's record is kept and not reassigned to B", auto3.length === 0 && (await rowsOf(B)).length === 0 && st3.records.length === 1 && st3.records[0].ownerUserId === A && st3.records[0].clientRequestId === rec2.clientRequestId);
      await P1.ctx.close(); await P2.ctx.close();
    }

  } catch (e) {
    console.log('FAIL unexpected error', e instanceof Error ? e.stack : e);
    failed++;
    console.log(serverLog.slice(-30).join(''));
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) server.kill('SIGTERM');
    if (users.length) { await pg.query('delete from "HabitLog" where "userId" = any($1)', [users]).catch(() => undefined); await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined); }
    await prisma.$disconnect(); await pg.end();
  }
  console.log(`\n${passed} passed, ${failed} failed (${Math.round((Date.now() - t0) / 1000)} s)`);
  process.exit(failed ? 1 : 0);
}
main();
