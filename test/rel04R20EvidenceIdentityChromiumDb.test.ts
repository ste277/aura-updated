/**
 * AURA-ANDROID-REL-04 R20 (ticket 39273; verification 39268 G10) -- retired evidence IDENTITY on the ACTUAL product:
 * production build (next build / next start), real Chromium, the real habit-logs route and a disposable, fully
 * migrated PostgreSQL. The reviewer's schedule: an activity is committed (the acknowledgement unreadable), the client
 * is restored without its IndexedDB copy, and an account-scoped retired v2 array holds the matching title beside
 * DISTINCT entries that share one evidence fingerprint. The ordinary Calendar Save of the matching title must be
 * withheld in every order, keeping exactly ONE PostgreSQL row; an unrelated activity must still save.
 *
 *   W  the reviewer's exact pair (colliding under R19's fingerprint), both orders
 *   C  a pair and a triple colliding under R20's OWN fingerprint (deterministic search), every order; the pair with
 *      an unrelated entry in all six orders
 *   D  byte-identical copies of the matching entry beside a colliding distinct entry (valid deduplication)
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
/** The implementation's OWN identity functions, compiled from lib/offlineHabitQueue.ts (the library imports UI code). */
const identity = (() => {
  const ts = require(require.resolve('typescript', { paths: [WEB] }));
  const lib = fs.readFileSync(path.join(WEB, 'lib', 'offlineHabitQueue.ts'), 'utf8');
  const from = lib.indexOf('export const CANONICAL_LIMITS'), to = lib.indexOf('/** R20: test seam'); /* R21: incl. the limits */
  if (from < 0 || to < from) throw new Error('R20 identity functions not found in lib/offlineHabitQueue.ts');
  const js = ts.transpileModule(lib.slice(from, to).replace(/^export /gm, '') + '\nmodule.exports = { canonicalContent, fingerprint };', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const m: any = { exports: {} }; new Function('module', 'exports', js)(m, m.exports); return m.exports;
})();
const { collidingTitles, canonOf } = require('./rel04R20Collisions');
const perms = <T,>(xs: T[]): T[][] => xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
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
      const email = `r20-${tag}-${Date.now()}@example.invalid`;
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
    const make = (t: string) => ({ activityTitle: t });
    const pair: string[] = collidingTitles(identity, make, 2).titles;
    const triple: string[] = collidingTitles(identity, make, 3).titles;
    const fpOf = (t: string) => identity.fingerprint(canonOf(identity, make(t)));
    console.log('R20-collisions ' + JSON.stringify({ pair, pairFp: pair.map(fpOf), triple, tripleFp: triple.map(fpOf) }));
    check('C setup: the pair and the triple are distinct entries sharing one R20 fingerprint each', new Set(pair.map(fpOf)).size === 1 && new Set(triple.map(fpOf)).size === 1 && new Set(pair).size === 2 && new Set(triple).size === 3);

    /** Commit `matching` (unreadable acknowledgement), restore the client without IndexedDB, plant `entries` as the account's v2 array, Save `matching` again, then save an unrelated activity. */
    async function schedule(tag: string, matching: string, entries: unknown[]) {
      const S = await session(tag);
      const { a } = await committedUnverified(S, matching);
      const cookies = await S.ctx.cookies();
      await a.close();
      const context = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Kolkata' });
      await revealRightNowOptions(context); // AURA-UX-02-I2: open Right Now's "Other options" (Good Right Now) as a user would
      await context.addCookies(cookies);
      const b = await context.newPage(); S.watch(b);
      await b.clock.setFixedTime(new Date(FIXED));
      const keyName = 'offline_habit_queue_v2:' + S.user.id;
      const raw = JSON.stringify(entries);
      await b.addInitScript(({ keyName, raw }: any) => { if (localStorage.getItem(keyName) === null) localStorage.setItem(keyName, raw); }, { keyName, raw });
      const loaded = b.waitForRequest((r: any) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/habit-logs');
      await b.goto(origin);
      await loaded;
      await youNav(b).waitFor({ timeout: 15000 });
      await b.waitForTimeout(800);
      const shown = (await b.locator('[data-operation-state="unresolved-list"]').allTextContents()).join(' ');
      const p0 = S.posts.length;
      await openCalendarModal(b);
      await saveEntry(b, matching);
      for (let i = 0; i < 35 && S.posts.length === p0 && !(await b.getByRole('button', { name: 'Save as a separate activity', exact: true }).count()); i++) await b.waitForTimeout(100);
      if (S.posts.length > p0) for (let i = 0; i < 35 && (await S.rows()).length < 2; i++) await b.waitForTimeout(100);
      const sent = S.posts.length - p0;
      const rowsAfterMatching = (await S.rows()).length;
      const kept = await b.evaluate(({ keyName, raw }: any) => localStorage.getItem(keyName) === raw, { keyName, raw });
      const records = (await inspect(b)).records.length;
      // positive control: an unrelated activity saves normally
      await b.reload(); await youNav(b).waitFor({ timeout: 15000 }); await b.waitForTimeout(600);
      const p1 = S.posts.length;
      await openCalendarModal(b);
      await saveEntry(b, 'Unrelated browser activity');
      for (let i = 0; i < 60 && (await S.rows()).length < rowsAfterMatching + 1; i++) await b.waitForTimeout(100);
      const unrelatedSent = S.posts.slice(p1).map((x: any) => x.body.activityTitle);
      const finalRows = await S.rows();
      await context.close(); await S.ctx.close();
      const titles = (entries as any[]).map((e) => e.activityTitle).filter(Boolean);
      return { tag, sent, rowsAfterMatching, kept, records, allShown: [...new Set(titles)].every((t) => shown.includes(t)), unrelatedSent, finalRows: finalRows.map((r: any) => r.activityTitle) };
    }
    const safe = (r: any) => r.sent === 0 && r.rowsAfterMatching === 1 && r.kept && r.records === 0 && r.allShown && r.unrelatedSent.length === 1 && r.unrelatedSent[0] === 'Unrelated browser activity' && r.finalRows.length === 2;
    const run = async (label: string, matching: string, orders: string[][]) => {
      const out = [];
      for (const [i, o] of orders.entries()) out.push(await schedule(`${label}-${i}`, matching, o.map(make)));
      console.log('R20-' + label + ' ' + JSON.stringify(out));
      return out;
    };

    const w = await run('w-reviewer-pair', 'Review jclgtsqbdtkd', perms(['Review jclgtsqbdtkd', 'Review sxzufhisgdjn']));
    check('W the reviewer\'s exact pair, both orders: every intent shown; the matching Calendar Save sends NOTHING (exactly 1 PostgreSQL row); v2 bytes unchanged; no copy created; the unrelated Save is the only request and saves', w.every(safe));
    const c2 = await run('c-pair', pair[0], perms(pair));
    check('C R20-colliding pair, both orders: the matching Save is withheld (1 row), both intents shown, bytes unchanged; unrelated Save saves', c2.every(safe));
    const c3 = await run('c-triple', triple[0], perms(triple));
    check('C R20-colliding triple, all six orders: the matching Save is withheld (1 row), all three intents shown, bytes unchanged; unrelated Save saves', c3.every(safe));
    const cu = await run('c-pair-unrelated', pair[1], perms([...pair, 'Unrelated retired browser entry']));
    check('C colliding pair + an unrelated retired entry, all six orders: the matching Save is withheld (1 row); unrelated Save saves', cu.every(safe));
    const d = await run('d-identical', pair[0], [[pair[0], pair[1], pair[0]], [pair[0], pair[0], pair[1]], [pair[1], pair[0], pair[0]]]);
    check('D identical copies of the matching entry beside a colliding distinct entry, three orders: withheld (1 row); unrelated Save saves', d.every(safe));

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
