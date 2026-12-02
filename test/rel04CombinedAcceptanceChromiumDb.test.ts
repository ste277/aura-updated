/**
 * AUTH + Android combined acceptance (39310 §6) -- the paths the other REL-04 browser suites do not drive, on the ACTUAL
 * product: a production build with My People + My Groups on (build and server flags), real Chromium, the real routes,
 * REAL AUTH I2 v2 sessions and a disposable, fully migrated PostgreSQL.
 *
 *   A1  custom-cities preload end to end: the person form's /api/cities/custom preload states the signed-in account, and
 *       the birthplace choices contain that account's custom city and never another account's
 *   A2  LOCATION-01 + My People lifecycle: add a person with that custom city as birthplace (row stores the custom
 *       city's name/coordinates/timezone), edit, then remove -- each write states the account and lands for it only
 *   A3  unverified reachability: while the session check is unavailable (503) the app shows the retry screen and
 *       sends NO account-scoped request; once the check answers, the account's view loads
 *   A4  sign-out failure (the logout never reaches the server): one attempt, no automatic retry; the bounded
 *       reconciliation finds the session still valid -> it is kept, the failure is shown, the session row is NOT revoked;
 *       a manual retry then signs out and revokes it
 *   A5  sign-out committed with the acknowledgement lost: the reconciliation finds the session ended -> signed out
 *       (login screen); the row is revoked; exactly one logout request was sent
 *
 * Groups/Moments writes in the browser: rel04MyGroupsBindingChromiumDb (B1/M1). Cross-tab: rel04Chromium (CH1-CH16).
 * Offline: rel04R18OnlineFirstChromiumDb. Builds apps/web with the flags unless REL04_MG_SKIP_BUILD=1 and a build exists
 * (in CI it runs right after rel04MyGroupsBindingChromiumDb, reusing its flagged build).
 * Requires DATABASE_URL. Synthetic accounts; 127.0.0.1.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { v2BrowserCookieFor, v2SessionToken } from './rel04V2BrowserSession';
import * as fs from 'fs';
import * as path from 'path';
import * as net from 'net';

const WEB = path.join(__dirname, '..', 'apps', 'web');
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.log('FAIL DATABASE_URL is required (a disposable database with migrations applied)'); process.exit(1); }
const AUTH_SECRET = 'rel04-r15-operation-contract-secret-not-for-production-0123456789'; // the shared synthetic secret of the REL-04 browser suites (one build)
const env = { ...process.env, DATABASE_URL, AUTH_SECRET, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_AURA_MY_PEOPLE: '1', NEXT_PUBLIC_AURA_MY_GROUPS: '1', AURA_MY_PEOPLE_ENABLED: '1', AURA_MY_GROUPS_ENABLED: '1' };
process.env.AUTH_SECRET = AUTH_SECRET;
let passed = 0, failed = 0;
function check(label: string, ok: boolean, detail?: unknown) { ok ? passed++ : failed++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 800) : ''}`); }
const freePort = () => new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
const FIXED = Date.parse('2026-11-27T06:35:00.000Z');
// Home presents a failed sign-out in AUTH's accepted wording (D8): lib/sessionClient SIGN_OUT_FAILED_MESSAGE.
const SIGN_OUT_FAILED = "Couldn't sign out. Try again.";
// Account-scoped = every /api request except the session/auth endpoints and health (classified by exclusion).
const isAccountScoped = (p: string) => p.startsWith('/api/') && !p.startsWith('/api/auth/') && p !== '/api/health';

async function main() {
  if (!(process.env.REL04_MG_SKIP_BUILD === '1' && fs.existsSync(path.join(WEB, '.next', 'BUILD_ID')))) {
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
  let browser: any = null;
  const users: string[] = [];
  try {
    server = spawn('npx', ['next', 'start', '-p', String(port), '-H', '127.0.0.1', '--keepAliveTimeout', '120000'], { cwd: WEB, env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const st of [server.stdout, server.stderr]) st?.on('data', () => undefined); // drain
    let ready = false;
    for (let i = 0; i < 200 && !ready; i++) { await new Promise((r) => setTimeout(r, 150)); try { ready = (await fetch(`${origin}/api/health`)).status < 500; } catch { /* not yet */ } }
    check('S0 the production build serves (next start)', ready);
    if (!ready) return;
    const { chromium } = require('@playwright/test');
    browser = await chromium.launch();
    console.log('versions', JSON.stringify({ chromium: browser.version(), node: process.version }));

    const until = async (p: any, f: () => Promise<boolean>, ms = 10000) => { for (let i = 0; i < ms / 100; i++) { if (await f()) return true; await p.waitForTimeout(100); } return false; };
    async function account(tag: string, city: string) {
      const email = `acc310-${tag}-${Date.now()}@example.invalid`;
      const user = await prisma.user.create({ data: { email, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', onboardingResolvedAt: new Date() } });
      users.push(user.id);
      await prisma.customCity.create({ data: { userId: user.id, cityName: city, latitude: tag === 'a' ? 8.8932 : 9.9252, longitude: tag === 'a' ? 76.6141 : 78.1198, timezone: 'Asia/Kolkata' } });
      return user;
    }
    async function contextFor(user: any) {
      const token = await v2SessionToken(user.id);
      const ctx = await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Asia/Kolkata' });
      await ctx.addCookies([v2BrowserCookieFor(token, origin)]);
      const reqs: Array<{ method: string; path: string; account: string | undefined }> = [];
      const watch = (p: any) => {
        p.on('request', (r: any) => { const u = new URL(r.url()); if (u.pathname.startsWith('/api/')) reqs.push({ method: r.method(), path: u.pathname, account: r.headers()['x-aura-expected-account'] }); });
        p.on('pageerror', (e: Error) => console.log('page error', e.message));
      };
      return { ctx, token, reqs, watch };
    }
    // The token's own AuthSession row (exact: by its id hash, lib/authSessionToken via the AUTH test helper).
    const sessionRow = async (token: string) => {
      const { testSessionIdHash } = require('./authSessionTestSupport') as typeof import('./authSessionTestSupport');
      const rows = (await pg.query('select "revokedAt" from "AuthSession" where "idHash" = $1', [testSessionIdHash(token)])).rows;
      return { count: rows.length, revoked: rows.filter((r: any) => r.revokedAt !== null).length };
    };
    const youNav = (p: any) => p.locator('nav').getByText('You', { exact: true }).last();
    async function openPeople(p: any) {
      await p.clock.setFixedTime(new Date(FIXED));
      await p.goto(origin);
      await youNav(p).waitFor({ timeout: 15000 });
      await youNav(p).click();
      await p.getByText('My People', { exact: true }).first().click();
    }

    const A = await account('a', 'Acceptance Town A');
    const B = await account('b', 'Acceptance Town B');
    await prisma.savedPerson.create({ data: { ownerUserId: B.id, name: 'B private person' } });

    // ================================================================ A1 + A2
    {
      const S = await contextFor(A);
      const p = await S.ctx.newPage(); S.watch(p);
      await openPeople(p);
      await p.getByRole('button', { name: '+ Add person' }).first().click({ timeout: 15000 });
      await p.locator('#person-name').waitFor({ timeout: 10000 });
      const preloaded = await until(p, async () => (await p.locator('#person-birth-city option').allTextContents()).includes('Acceptance Town A'));
      const options = await p.locator('#person-birth-city option').allTextContents();
      const preload = S.reqs.filter((r) => r.path === '/api/cities/custom');
      console.log('A1 ' + JSON.stringify({ options, preload: preload.map((r) => ({ ...r, account: r.account === A.id ? 'A' : r.account })) }));
      check('A1 custom-cities preload: the person form loads the signed-in account\'s custom city into the birthplace choices', preloaded);
      check('A1 the preload states the signed-in account (X-Aura-Expected-Account) and no other account\'s city or person is offered', preload.length >= 1 && preload.every((r) => r.account === A.id) && !options.includes('Acceptance Town B') && !(await p.content()).includes('B private person'));

      // A2 LOCATION-01: the custom city as birthplace
      await p.locator('#person-name').fill('Accepted Person');
      await p.locator('#person-birth-date').fill('1990-01-02');
      await p.locator('#person-birth-time').fill('06:30');
      await p.locator('#person-birth-city').selectOption('Acceptance Town A');
      await p.getByRole('button', { name: 'Save person' }).click();
      const rowOf = async () => (await pg.query('select id, name, "birthCityName", "birthLatitude", "birthLongitude", "birthTimezone", "ownerUserId" from "SavedPerson" where "ownerUserId" = $1 and name like $2', [A.id, 'Accepted Person%'])).rows;
      const added = await until(p, async () => (await rowOf()).length === 1);
      const r0 = (await rowOf())[0];
      console.log('A2-add ' + JSON.stringify({ ...r0, ownerUserId: r0?.ownerUserId === A.id ? 'A' : r0?.ownerUserId }));
      check('A2 LOCATION-01: a person saved with the custom city as birthplace stores that city\'s name, coordinates and time zone, for the signed-in account', added && r0.birthCityName === 'Acceptance Town A' && Math.abs(r0.birthLatitude - 8.8932) < 1e-6 && Math.abs(r0.birthLongitude - 76.6141) < 1e-6 && r0.birthTimezone === 'Asia/Kolkata');
      // edit (rename) from the person's detail
      await p.getByText('Accepted Person', { exact: true }).first().waitFor({ timeout: 10000 });
      const card = p.locator('button', { hasText: /^View$/ });
      const views = await card.count();
      for (let i = 0; i < views; i++) { const t = await card.nth(i).locator('xpath=ancestor::div[2]').textContent(); if (t?.includes('Accepted Person')) { await card.nth(i).click(); break; } }
      await p.getByRole('button', { name: 'Edit', exact: true }).click({ timeout: 10000 });
      await p.locator('#person-name').fill('Accepted Person Renamed');
      await p.getByRole('button', { name: 'Save person' }).click();
      const renamed = await until(p, async () => (await rowOf()).some((r: any) => r.name === 'Accepted Person Renamed'));
      const keptCity = (await rowOf())[0]?.birthCityName === 'Acceptance Town A';
      await p.getByRole('button', { name: /^Remove Accepted Person Renamed/ }).click({ timeout: 10000 });
      await p.getByRole('button', { name: 'Yes, remove' }).click();
      const removed = await until(p, async () => (await rowOf()).length === 0);
      const writes = S.reqs.filter((r) => r.method !== 'GET' && r.path.startsWith('/api/people'));
      console.log('A2-life ' + JSON.stringify({ renamed, keptCity, removed, writes: writes.map((w) => ({ ...w, path: w.path.replace(/[0-9a-f-]{36}/, ':id'), account: w.account === A.id ? 'A' : w.account })) }));
      check('A2 My People lifecycle through the UI: add, edit (birthplace kept) and remove each landed for the signed-in account', renamed && keptCity && removed);
      check('A2 every My People write (POST, PATCH, DELETE) stated the signed-in account', ['POST', 'PATCH', 'DELETE'].every((m) => writes.some((w) => w.method === m)) && writes.every((w) => w.account === A.id));
      const bRows = (await pg.query('select count(*)::int as n from "SavedPerson" where "ownerUserId" = $1', [B.id])).rows[0].n;
      check('A2 the other account\'s data is untouched (1 person)', bRows === 1);
      await S.ctx.close();
    }

    // ================================================================ A3 unverified reachability
    {
      const S = await contextFor(A);
      const p = await S.ctx.newPage(); S.watch(p);
      let unavailable = true;
      await p.route('**/api/auth/session', (r: any) => (unavailable ? r.fulfill({ status: 503, contentType: 'application/json', headers: { 'retry-after': '1' }, body: JSON.stringify({ error: 'temporarily_unavailable' }) }) : r.continue()));
      await p.clock.setFixedTime(new Date(FIXED));
      await p.goto(origin);
      const retryShown = await p.getByText("can't confirm your sign-in right now", { exact: false }).first().waitFor({ timeout: 15000 }).then(() => true, () => false);
      await p.waitForTimeout(1500);
      const scopedWhileUnverified = S.reqs.filter((r) => isAccountScoped(r.path));
      unavailable = false;
      await p.getByRole('button', { name: 'Try again' }).click().catch(() => undefined);
      const loaded = await youNav(p).waitFor({ timeout: 15000 }).then(() => true, () => false);
      await until(p, async () => S.reqs.some((r) => isAccountScoped(r.path)), 10000); // the view's first data request
      await p.waitForTimeout(1000);
      const scopedAfter = S.reqs.filter((r) => isAccountScoped(r.path));
      console.log('A3 ' + JSON.stringify({ retryShown, scopedWhileUnverified, after: scopedAfter.map((r) => r.path), unbound: scopedAfter.filter((r) => r.account !== A.id).map((r) => `${r.method} ${r.path} -> ${r.account ?? "none"}`), allBound: scopedAfter.every((r) => r.account === A.id) }));
      check('A3 while the session check is unavailable the app shows the retry screen and sends NO account-scoped request', retryShown && scopedWhileUnverified.length === 0);
      check('A3 once the check answers, the account\'s view loads and every account-scoped request states that account', loaded && scopedAfter.length > 0 && scopedAfter.every((r) => r.account === A.id));
      await S.ctx.close();
    }

    // ================================================================ A4 sign-out failure -> reconciliation keeps the session; manual retry
    {
      const S = await contextFor(A);
      const p = await S.ctx.newPage(); S.watch(p);
      let failLogout = true;
      await p.route('**/api/auth/logout', (r: any) => (failLogout ? r.abort('failed') : r.continue()));
      await p.clock.setFixedTime(new Date(FIXED));
      await p.goto(origin);
      await youNav(p).waitFor({ timeout: 15000 });
      await youNav(p).click();
      const before = await sessionRow(S.token);
      await p.getByRole('button', { name: 'Sign out', exact: true }).click({ timeout: 10000 });
      const failedShown = await p.getByText(SIGN_OUT_FAILED, { exact: false }).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      await p.waitForTimeout(1500);
      const logoutsFailed = S.reqs.filter((r) => r.path === '/api/auth/logout');
      const checks = S.reqs.filter((r) => r.path === '/api/auth/session').length;
      const mid = await sessionRow(S.token);
      const stillHome = await youNav(p).isVisible();
      const shownText = (await p.locator('body').innerText()).split('\n').filter((l: string) => /sign|signed|connection|confirm/i.test(l)).slice(0, 12);
      const generationTrail = await p.evaluate(() => (window as any).__auraGenerationTrail ?? null).catch(() => null);
      console.log('A4-shown ' + JSON.stringify({ shownText, generationTrail }));
      console.log('A4 ' + JSON.stringify({ before, mid, failedShown, logouts: logoutsFailed.length, logoutBound: logoutsFailed.every((r) => r.account === A.id), sessionChecks: checks, stillHome }));
      check('A4 a sign-out that never reaches the server: ONE account-bound attempt, no automatic retry; the failure is shown and the still-valid session is kept (row not revoked, still signed in)', failedShown && logoutsFailed.length === 1 && logoutsFailed[0].account === A.id && mid.revoked === 0 && stillHome);
      check('A4 the outcome was reconciled read-only (a session check after the failed attempt)', checks >= 1);
      failLogout = false;
      await p.getByRole('button', { name: 'Sign out', exact: true }).click({ timeout: 10000 });
      const signedOut = await p.locator('input[placeholder="you@example.com"]').waitFor({ timeout: 20000 }).then(() => true, () => false);
      const after = await sessionRow(S.token);
      console.log('A4-retry ' + JSON.stringify({ signedOut, after, logouts: S.reqs.filter((r) => r.path === '/api/auth/logout').length }));
      check('A4 a manual retry signs out (login screen) and revokes the session row', signedOut && after.count === 1 && after.revoked === 1);
      await S.ctx.close();
    }

    // ================================================================ A5 committed sign-out, acknowledgement lost
    {
      const S = await contextFor(A);
      const p = await S.ctx.newPage(); S.watch(p);
      await p.route('**/api/auth/logout', async (r: any) => { await r.fetch(); await r.abort('failed'); }); // the server commits; the browser never sees the answer
      await p.clock.setFixedTime(new Date(FIXED));
      await p.goto(origin);
      await youNav(p).waitFor({ timeout: 15000 });
      await youNav(p).click();
      await p.getByRole('button', { name: 'Sign out', exact: true }).click({ timeout: 10000 });
      const row = await until(p, async () => (await sessionRow(S.token)).revoked >= 1, 15000);
      const signedOut = await p.locator('input[placeholder="you@example.com"]').waitFor({ timeout: 20000 }).then(() => true, () => false);
      const logouts = S.reqs.filter((r) => r.path === '/api/auth/logout').length;
      console.log('A5 ' + JSON.stringify({ row, signedOut, logouts, sessionChecks: S.reqs.filter((r) => r.path === '/api/auth/session').length }));
      check('A5 a committed sign-out whose acknowledgement is lost: exactly one logout sent; the reconciliation finds the session ended -> signed out; the row is revoked', row && signedOut && logouts === 1);
      await S.ctx.close();
    }
  } catch (e) {
    console.log('FAIL unexpected error', e instanceof Error ? e.stack : e);
    failed++;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    if (server) server.kill('SIGTERM');
    if (users.length) await prisma.user.deleteMany({ where: { id: { in: users } } }).catch(() => undefined);
    await prisma.$disconnect(); await pg.end();
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
