/**
 * AURA-ANDROID-REL-04 R19 (ticket 39267; verification 39266 G12/G13) -- complete retired evidence discovery on the
 * ACTUAL product: production build (next build / next start), real Chromium, the real habit-logs route and a
 * disposable, fully migrated PostgreSQL. Each reported duplicate schedule must keep EXACTLY ONE committed activity.
 *
 *   G12  the route commits; the acknowledgement is unreadable; a fresh client is restored with an account-scoped
 *        retired v2 array holding the matching unattributed entry and another one -- in every order (2 entries both
 *        ways; 3 entries all six permutations): the identical Calendar Save is withheld; 1 row; v2 bytes unchanged
 *   G13  the same commit recovered to a REAL validated receipt (explicit Retry), then a retired aura_q3 copy under the
 *        same id with a different body: the identical Save is withheld; 1 row; the receipt and retired bytes kept
 *   G13  a real sign-out-style discard (exact payload) beside a surviving retired copy: the identical Save is withheld
 *   positive control  an unrelated activity is saved normally in each of these states (its own id and row)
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
      const email = `r19-${tag}-${Date.now()}@example.invalid`;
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
    const title = 'Review exact original';
    const otherTitle = 'Different retired control activity';
    /** A fresh client of the same account (no IndexedDB), restored with `raw` under `keyName` before the app loads. */
    async function restoredClient(S: any, keyName: string, raw: string) {
      const cookies = await S.ctx.cookies();
      const ctx = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Kolkata' });
      await revealRightNowOptions(ctx); // AURA-UX-02-I2: open Right Now's "Other options" (Good Right Now) as a user would
      await ctx.addCookies(cookies);
      const b = await ctx.newPage(); S.watch(b);
      await b.clock.setFixedTime(new Date(FIXED));
      await b.addInitScript(({ keyName, raw }: any) => { if (localStorage.getItem(keyName) === null) localStorage.setItem(keyName, raw); }, { keyName, raw });
      const loaded = b.waitForRequest((r: any) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/habit-logs');
      await b.goto(origin);
      await loaded;
      await youNav(b).waitFor({ timeout: 15000 });
      await b.waitForTimeout(800);
      return { b, ctx };
    }
    /** The ordinary identical Calendar Save; returns what was sent and whether the app withheld it. */
    async function identicalSave(S: any, b: any) {
      const p0 = S.posts.length;
      await openCalendarModal(b);
      await saveEntry(b, title);
      for (let i = 0; i < 40 && S.posts.length === p0 && !(await b.getByRole('button', { name: 'Save as a separate activity', exact: true }).count()); i++) await b.waitForTimeout(125);
      if (S.posts.length > p0) for (let i = 0; i < 40 && (await S.rows()).length < 2; i++) await b.waitForTimeout(125);
      const withheld = (await b.getByRole('button', { name: 'Save as a separate activity', exact: true }).count()) > 0;
      await b.getByRole('button', { name: 'Cancel', exact: true }).click().catch(() => undefined);
      return { sent: S.posts.slice(p0).map((x: any) => x.body.clientRequestId), withheld };
    }
    /** Positive control: an unrelated activity is saved normally (its own request, its own row). */
    async function unrelatedSave(S: any, b: any, label: string) {
      const p0 = S.posts.length, r0 = (await S.rows()).length;
      await openCalendarModal(b);
      await saveEntry(b, `Unrelated ${label}`);
      for (let i = 0; i < 40 && (await S.rows()).length === r0; i++) await b.waitForTimeout(125);
      await b.getByRole('button', { name: 'Cancel', exact: true }).click().catch(() => undefined);
      return S.posts.length - p0 === 1 && (await S.rows()).length === r0 + 1;
    }
    const perms = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

    // ================================================================ G12: retired v2 arrays in every order
    {
      const orders: Array<{ name: string; entries: string[] }> = [
        { name: 'matching-first', entries: ['match', 'other'] },
        { name: 'matching-last', entries: ['other', 'match'] },
        ...perms(['match', 'other', 'third']).map((p) => ({ name: `three:${p.join('>')}`, entries: p })),
      ];
      const results: any[] = [];
      for (const o of orders) {
        const S = await session('g12-' + o.name.replace(/[^a-z0-9]/g, ''));
        const { a, record, original } = await committedUnverified(S, title);
        const { clientRequestId: _id, tempId: _t, recordId: _r, ...unattributed } = record.item;
        const byName: Record<string, any> = { match: unattributed, other: { ...unattributed, activityTitle: otherTitle }, third: { ...unattributed, activityTitle: 'Third retired activity' } };
        const keyName = 'offline_habit_queue_v2:' + S.user.id;
        const raw = JSON.stringify(o.entries.map((e) => byName[e]));
        await a.close();
        const { b, ctx } = await restoredClient(S, keyName, raw);
        const shown = (await b.locator('[data-operation-state="unresolved-list"]').allTextContents()).join(' ');
        const save = await identicalSave(S, b);
        const rows = await S.rows();
        const kept = await b.evaluate(({ keyName, raw }: any) => localStorage.getItem(keyName) === raw, { keyName, raw });
        const control = await unrelatedSave(S, b, o.name);
        results.push({ order: o.name, original, shown, ...save, rows: rows.length, rowIds: rows.map((r: any) => r.clientRequestId), kept, control });
        await ctx.close(); await S.ctx.close();
      }
      console.log('R19-G12 ' + JSON.stringify(results));
      check(`G12 retired v2 array, ${results.length} orders (2 entries both ways, 3 entries all six permutations): every matching entry is shown and the identical Calendar Save is WITHHELD in every order -- exactly 1 committed row, no fresh id sent; the v2 bytes are unchanged`, results.every((r) => r.shown.includes(title) && r.withheld && r.sent.length === 0 && r.rows === 1 && r.rowIds[0] === r.original && r.kept));
      check('G12 positive control: in every order an UNRELATED activity is saved normally (1 request, 1 new row)', results.every((r) => r.control));
    }

    // ================================================================ G13: a real receipt beside a surviving retired copy
    {
      const S = await session('g13-receipt');
      const { a, u, record, original } = await committedUnverified(S, title);
      u.on = false;
      await a.close();
      const b = await restart(S, u);
      await b.unroute('**/api/habit-logs');
      await b.locator(`[data-operation-id="${original}"]`).getByRole('button', { name: 'Retry', exact: true }).click();
      let settled = false;
      for (let i = 0; i < 80 && !settled; i++) { const x = await inspect(b); settled = x.records.length === 0 && x.tombstones.some((m: any) => m.receipt?.kind === 'accepted'); if (!settled) await b.waitForTimeout(250); }
      const keyName = 'aura_q3:' + S.user.id + ':' + original;
      const raw = JSON.stringify({ ...record.item, notes: 'Distinct surviving retired representation' });
      await b.evaluate(({ keyName, raw }: any) => localStorage.setItem(keyName, raw), { keyName, raw });
      await b.reload(); await youNav(b).waitFor({ timeout: 15000 }); await b.waitForTimeout(1200);
      const shown = (await b.locator(`[data-operation-id="${original}"]`).innerText().catch(() => '')).replace(/\s+/g, ' ');
      const save = await identicalSave(S, b);
      const rows = await S.rows();
      const st = await inspect(b);
      const kept = await b.evaluate(({ keyName, raw }: any) => localStorage.getItem(keyName) === raw, { keyName, raw });
      const control = await unrelatedSave(S, b, 'receipt');
      console.log('R19-G13-receipt ' + JSON.stringify({ original, settled, shown, ...save, rows: rows.map((r: any) => r.clientRequestId), receipt: st.tombstones.find((t: any) => t.clientRequestId === original)?.receipt?.kind, kept, control }));
      check('G13 a REAL validated receipt beside a surviving retired q3 copy with another body: the conflict is shown (no Retry); the identical Save is WITHHELD -- exactly 1 committed row, no fresh id; the receipt and the retired bytes are kept', settled && shown.includes('conflicting copies') && save.withheld && save.sent.length === 0 && rows.length === 1 && rows[0].clientRequestId === original && st.tombstones.some((t: any) => t.clientRequestId === original && t.receipt?.kind === 'accepted') && kept);
      check('G13 positive control (receipt state): an unrelated activity is saved normally', control);
      await S.ctx.close();
    }

    // ================================================================ G13: a discard beside a surviving retired copy
    {
      const S = await session('g13-discard');
      const { a, record, original } = await committedUnverified(S, title);
      const pl = canonical(Object.fromEntries(Object.entries(record.item).filter(([k]) => !['tempId', 'ownerUserId', 'recordId', 'queuedAt'].includes(k))));
      // the sign-out discard's durable result: the decision written and the active copy removed -- a retired copy survives
      await a.evaluate(({ owner, crid, pl, recordId }: any) => new Promise<void>((resolve, reject) => {
        const req = indexedDB.open('aura-offline', 2);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => { const db = req.result; const tx = db.transaction(['tombstones', 'records'], 'readwrite'); tx.objectStore('tombstones').put({ recordId: ['d', owner, crid].join(String.fromCharCode(0)), ownerUserId: owner, clientRequestId: crid, payload: pl, decision: 'discarded', fmt: 'r8', at: Date.now(), possiblySent: true }); tx.objectStore('records').delete(recordId); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
      }), { owner: S.user.id, crid: original, pl, recordId: record.recordId });
      const keyName = 'aura_q3:' + S.user.id + ':' + original;
      const raw = JSON.stringify({ ...record.item });
      await a.evaluate(({ keyName, raw }: any) => localStorage.setItem(keyName, raw), { keyName, raw });
      await a.close();
      const b = await restart(S);
      const save = await identicalSave(S, b);
      const rows = await S.rows();
      const kept = await b.evaluate(({ keyName, raw }: any) => localStorage.getItem(keyName) === raw, { keyName, raw });
      const control = await unrelatedSave(S, b, 'discard');
      console.log('R19-G13-discard ' + JSON.stringify({ original, ...save, rows: rows.map((r: any) => r.clientRequestId), kept, control }));
      check('G13 an exact-payload discard beside a surviving retired copy: the identical Save is WITHHELD -- exactly 1 committed row, no fresh id; the retired bytes are kept', save.withheld && save.sent.length === 0 && rows.length === 1 && kept);
      check('G13 positive control (discard state): an unrelated activity is saved normally', control);
      await S.ctx.close();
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
