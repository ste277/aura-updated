/**
 * AURA-ACCOUNT-01-I1 -- account deletion, server side, against a real
 * (disposable, loopback) PostgreSQL with the complete migration chain.
 *
 * Covers acceptance tests 1-9, 12 (server part), 14 (server part) and 15 of
 * AURA_ACCOUNT_01_DELETION_ASSESSMENT.md section 7:
 *   1  FK coverage: every FK to User cascades (catalog), and after a deletion
 *      no row in ANY table with an FK column to User still holds the id;
 *   2  isolation: another account's rows are unchanged, table by table;
 *   3  migration: with the pre-0062 RESTRICT key the delete fails 23503;
 *   4  every session of the account is gone (401) right after the commit;
 *   5  recent authentication, confirmation, cross-site, unbound requests;
 *   6  MCP: finalizations cascade (grants unusable at the commit) and the
 *      store purge removes every account row, orphans and provider sessions
 *      included, plus the limiter window and the audit events;
 *   7  atomicity: a failure before COMMIT deletes nothing;
 *   8  concurrency: a write racing the delete leaves no orphan rows;
 *   9  re-registration creates a new, empty user id;
 *   12 the receipt probe: deleted / not_deleted, waits for an open deletion,
 *      and a probe blocks a late deletion with the same requestId;
 *   15 the bounded purge retry: 5 attempts, abandoned, id cleared; done on a
 *      retry; not_needed stores no id; expired terminal receipts removed.
 *
 * Run: DATABASE_URL=postgresql://...loopback... AUTH_SECRET=... npx ts-node test/accountDeletionDb.test.ts
 */
import { randomBytes, randomUUID } from 'crypto';
import { NextRequest } from '../apps/web/node_modules/next/server';
import { Pool } from 'pg';
import { closeSessionPool, getSessionFromRequest, getSessionPool, SESSION_UNAVAILABLE } from '../apps/web/lib/session';
import { createTestSessionToken, testSessionIdHash, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import {
  cleanupExpiredReceipts,
  deleteAccountTransaction,
  MCP_PURGE_MAX_ATTEMPTS,
  probeDeletion,
  receiptHashOf,
  runDueMcpPurges,
} from '../apps/web/lib/accountDeletion';
import { POST as deleteRoute } from '../apps/web/app/api/users/delete-account/route';
import { POST as statusRoute } from '../apps/web/app/api/account-deletion/status/route';
import { POST as requestLinkRoute } from '../apps/web/app/api/auth/request-link/route';
import { POST as verifyCodeRoute } from '../apps/web/app/api/auth/verify-code/route';
import { createPostgresAdapterStore } from '../packages/mcp-tools/src/auth/postgresAdapter';
import { ephemeralOAuthKeys } from '../packages/mcp-tools/src/auth/keys';
import { auditUserRef } from '../packages/mcp-tools/src/security/audit';
import { grantAuthorizationItems, withConsentFinalization } from '../packages/mcp-tools/src/auth/consentFinalization';
import { finalizeConsent } from '../apps/web/lib/mcpConsentFinalization';
import { createAuthCode } from '../apps/web/lib/db';
import { hashAuthCode } from '../apps/web/lib/auth';

const URL_ = process.env.DATABASE_URL!;
if (!URL_ || !['127.0.0.1', 'localhost', '::1'].includes(new URL(URL_).hostname)) {
  console.error('Refusing: DATABASE_URL must be a disposable loopback database.');
  process.exit(2);
}
const admin = new Pool({ connectionString: URL_, max: 4 });
const q = async (text: string, params: unknown[] = []) => (await admin.query(text, params)).rows;

let passes = 0;
let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${note !== '' && !ok ? ' -- ' + JSON.stringify(note) : ''}`);
  if (ok) passes++;
  else failures++;
}

const BASE = 'http://localhost:3000';
const newRequestId = () => randomBytes(32).toString('base64url');
function req(path: string, o: { token?: string; account?: string | null; body?: unknown; headers?: Record<string, string> } = {}): NextRequest {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...(o.headers ?? {}) };
  if (o.token) headers.cookie = `${TEST_SESSION_COOKIE}=${o.token}`;
  if (o.account) headers['x-aura-expected-account'] = o.account;
  return new NextRequest(`${BASE}${path}`, { method: 'POST', headers, body: JSON.stringify(o.body ?? {}) });
}
const del = (token: string, userId: string, body: unknown, headers: Record<string, string> = {}) =>
  deleteRoute(req('/api/users/delete-account', { token, account: userId, body, headers }));

/** Every (table, column) with a foreign key to "User". */
async function userFkColumns(): Promise<{ table: string; column: string; action: string }[]> {
  return (await q(
    `SELECT c.conrelid::regclass::text AS "table", a.attname AS "column", c.confdeltype::text AS action
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.confrelid = '"User"'::regclass ORDER BY 1`
  )) as { table: string; column: string; action: string }[];
}

async function rowsReferencing(userId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const { table, column } of await userFkColumns()) {
    const [{ n }] = await q(`SELECT count(*)::int AS n FROM ${table} WHERE "${column}" = $1`, [userId]);
    out[table] = n;
  }
  return out;
}

/** A user with rows in the formerly RESTRICT tables, an AuthCode, two sessions and an MCP finalization. */
async function seedUser(label: string): Promise<{ id: string; email: string; token: string; token2: string }> {
  const id = randomUUID();
  const email = `acct01-${label}-${id.slice(0, 8)}@example.test`;
  await q(`INSERT INTO "User" ("id","email","cityName","latitude","longitude") VALUES ($1,$2,'Kochi',9.93,76.26)`, [id, email]);
  const habitId = randomUUID();
  await q(`INSERT INTO "Habit" ("id","userId","title","category","targetWindowType") VALUES ($1,$2,'Walk','WORKOUT','BRAHMA')`, [habitId, id]);
  await q(`INSERT INTO "HabitLog" ("id","userId","habitId","activityTitle","activeWindow","logMinuteOfDay") VALUES ($1,$2,$3,'Walk','BRAHMA',300)`, [randomUUID(), id, habitId]);
  await q(`INSERT INTO "VisitLog" ("id","userId") VALUES ($1,$2)`, [randomUUID(), id]);
  await q(`INSERT INTO "AuthCode" ("id","email","codeHash","expiresAt") VALUES ($1,$2,'x',now() + interval '10 minutes')`, [randomUUID(), email]);
  // AURA-UX-02-I3: a private check-in with journal text goes with the account.
  await q(`INSERT INTO "DailyReflection" ("id","userId","reflectionDate","mood",notes) VALUES ($1,$2,'2026-01-01','HEAVY','private words')`, [randomUUID(), id]);
  const token = await createTestSessionToken(id);
  const token2 = await createTestSessionToken(id);
  await q(
    `INSERT INTO "McpConsentFinalization" ("grantKey","userId","clientId","authorization","authSessionIdHash","expiresAt") VALUES ($1,$2,'client-a','auth',$3,now() + interval '1 day')`,
    [randomBytes(32).toString('hex'), id, testSessionIdHash(token)]
  );
  return { id, email, token, token2 };
}

async function counts(userId: string) {
  return JSON.stringify(await rowsReferencing(userId));
}

(async () => {
  // --- 1 catalog: every FK to User cascades --------------------------------------
  const fks = await userFkColumns();
  const notCascading = fks.filter((f) => f.action !== 'c');
  check(`1a. every foreign key to "User" is ON DELETE CASCADE (${fks.length} keys)`, fks.length >= 25 && notCascading.length === 0, notCascading);
  const personFks = (await q(
    `SELECT c.conrelid::regclass::text AS "table", c.confdeltype::text AS action FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid = '"SavedPerson"'::regclass`
  )) as { table: string; action: string }[];
  const cascadingTables = new Set(fks.map((f) => f.table));
  const unsafePerson = personFks.filter((f) => !(f.action === 'c' || f.action === 'n' || cascadingTables.has(f.table)));
  check('1b. every foreign key to "SavedPerson" cascades, sets null, or is on a table that itself cascades from "User" (same statement)', unsafePerson.length === 0, unsafePerson);

  // --- 3 migration control: the pre-0062 RESTRICT key blocks the delete ------------
  {
    const u = await seedUser('control');
    const c = await admin.connect();
    let code: string | undefined;
    try {
      await c.query('BEGIN');
      await c.query(`ALTER TABLE "HabitLog" DROP CONSTRAINT "HabitLog_userId_fkey"`);
      await c.query(`ALTER TABLE "HabitLog" ADD CONSTRAINT "HabitLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE`);
      await c.query(`DELETE FROM "User" WHERE "id" = $1`, [u.id]);
    } catch (err) {
      code = (err as { code?: string }).code;
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    const [fk] = await q(`SELECT confdeltype::text AS a FROM pg_constraint WHERE conname = 'HabitLog_userId_fkey'`);
    check('3. control: with the pre-0062 RESTRICT key on HabitLog the delete fails 23503; 0062 is in effect afterwards', code === '23503' && fk.a === 'c', { code, fk });
  }

  // --- 5 request checks (nothing deleted) -------------------------------------------
  const a = await seedUser('a');
  const b = await seedUser('b');
  const bBefore = await counts(b.id);
  {
    const before = await counts(a.id);
    const [{ n: receiptsBefore }] = await q(`SELECT count(*)::int AS n FROM "AccountDeletion"`);
    const r400 = await del(a.token, a.id, { confirm: 'delete', requestId: newRequestId() });
    const r400b = await del(a.token, a.id, { confirm: 'DELETE', requestId: 'short' });
    const r401 = await deleteRoute(req('/api/users/delete-account', { account: a.id, body: { confirm: 'DELETE', requestId: newRequestId() } }));
    const rCross = await del(a.token, a.id, { confirm: 'DELETE', requestId: newRequestId() }, { 'sec-fetch-site': 'cross-site' });
    const rOrigin = await del(a.token, a.id, { confirm: 'DELETE', requestId: newRequestId() }, { origin: 'https://evil.example' });
    const rUnbound = await deleteRoute(req('/api/users/delete-account', { token: a.token, body: { confirm: 'DELETE', requestId: newRequestId() } }));
    const rOther = await deleteRoute(req('/api/users/delete-account', { token: a.token, account: b.id, body: { confirm: 'DELETE', requestId: newRequestId() } }));
    // An old session (signed in 11 minutes ago by the database clock).
    await q(`UPDATE "AuthSession" SET "createdAt" = now() - interval '11 minutes' WHERE "idHash" = $1`, [testSessionIdHash(a.token2)]);
    const r403 = await del(a.token2, a.id, { confirm: 'DELETE', requestId: newRequestId() });
    const body403 = await r403.json();
    check('5a. wrong confirmation -> 400 confirmation_required; malformed requestId -> 400', r400.status === 400 && r400b.status === 400);
    check('5b. no session -> 401', r401.status === 401);
    check('5c. cross-site (Sec-Fetch-Site or foreign Origin) -> 403', rCross.status === 403 && rOrigin.status === 403);
    check('5d. unbound request (no X-Aura-Expected-Account) -> 503 client_upgrade_required; another account stated -> refused', rUnbound.status === 503 && rOther.status !== 200);
    check('5e. a session signed in more than 10 minutes ago -> 403 reauth_required', r403.status === 403 && body403.code === 'reauth_required');
    check('5f. none of these deleted or changed anything', (await counts(a.id)) === before && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [a.id])).length === 1);
    const [{ n: receiptsAfter }] = await q(`SELECT count(*)::int AS n FROM "AccountDeletion"`);
    check('5g. a refused or rolled-back deletion leaves no receipt', receiptsAfter === receiptsBefore, { receiptsBefore, receiptsAfter });
  }

  // --- 7 atomicity: a failure injected before COMMIT deletes nothing ----------------
  {
    const before = await counts(a.id);
    const session = await getSessionFromRequest(req('/', { token: a.token }));
    if (!session || session === SESSION_UNAVAILABLE) throw new Error('no session for A');
    const rh = receiptHashOf(newRequestId())!;
    const r = await deleteAccountTransaction(
      { userId: a.id, idHash: session.idHash, receiptHash: rh },
      { purgeNeeded: false, inTransactionHook: async () => { throw new Error('injected failure before COMMIT'); } }
    );
    const after = await counts(a.id);
    const probe = await probeDeletion(rh);
    check('7a. failure injected before COMMIT -> unavailable; every row is still there; no receipt was committed', r.kind === 'unavailable' && after === before, { r, before, after });
    check('7b. the probe for that requestId answers not_deleted', probe === 'not_deleted', probe);
  }

  // --- 12 receipt probe waits for an open deletion transaction -----------------------
  {
    const rh = receiptHashOf(newRequestId())!;
    const c = await admin.connect();
    await c.query('BEGIN');
    await c.query(`INSERT INTO "AccountDeletion" ("receiptHash","kind","expiresAt","mcpPurgeState") VALUES ($1,'deletion',now() + interval '7 days','not_needed')`, [rh]);
    let settled = false;
    const probing = probeDeletion(rh).then((v) => { settled = true; return v; });
    await new Promise((r) => setTimeout(r, 300));
    const waited = !settled;
    await c.query('COMMIT');
    c.release();
    const answer = await probing;
    check('12a. a probe issued while the deletion transaction is open waits, then answers deleted after its COMMIT', waited && answer === 'deleted', { waited, answer });
    const rh2 = receiptHashOf(newRequestId())!;
    const c2 = await admin.connect();
    await c2.query('BEGIN');
    await c2.query(`INSERT INTO "AccountDeletion" ("receiptHash","kind","expiresAt","mcpPurgeState") VALUES ($1,'deletion',now() + interval '7 days','not_needed')`, [rh2]);
    const probing2 = probeDeletion(rh2);
    await new Promise((r) => setTimeout(r, 200));
    await c2.query('ROLLBACK');
    c2.release();
    check('12b. ... and answers not_deleted after a ROLLBACK', (await probing2) === 'not_deleted');
  }

  // --- the deletion itself (with MCP enabled locally, Postgres store) ---------------
  const saved = { ...process.env };
  Object.assign(process.env, {
    AURA_MCP_AUTH_MODE: 'local-dev',
    AURA_MCP_OAUTH_STORE: 'postgres',
    AURA_MCP_REMOTE_ENABLED: '1',
    AURA_MCP_RESOURCE_URL: 'http://127.0.0.1:9/api/mcp',
    AURA_MCP_AUTHORIZATION_SERVER: 'http://127.0.0.1:9',
    AURA_MCP_OAUTH_DATABASE_URL: URL_,
    NODE_ENV: 'test', // the local MCP mode runs only in development / test
  });
  // MCP store rows for A (and one for B that must survive).
  const grantA = `grant-a-${randomUUID()}`;
  const orphanGrant = `grant-gone-${randomUUID()}`;
  const ins = (model: string, id: string, accountId: string | null, grantId: string | null) =>
    q(`INSERT INTO "McpOAuthPayload" ("model","id","payload","accountId","grantId","clientId","expiresAt") VALUES ($1,$2,'{}',$3,$4,'client-a',now() + interval '1 day')`, [model, id, accountId, grantId]);
  await ins('Grant', grantA, a.id, grantA);
  await ins('AccessToken', `at-${randomUUID()}`, a.id, grantA);
  await ins('RefreshToken', `rt-${randomUUID()}`, a.id, grantA);
  await ins('AccessToken', `at-noaccount-${randomUUID()}`, null, grantA); // linked only by grant
  await ins('RefreshToken', `rt-orphan-${randomUUID()}`, a.id, orphanGrant); // its grant row is already gone (#458)
  await ins('Session', `sess-${randomUUID()}`, a.id, null); // provider browser session
  await ins('Grant', `grant-b-${randomUUID()}`, b.id, null);
  await q(`INSERT INTO "McpRateLimitWindow" ("key","windowStart","count","expiresAt") VALUES ($1, now(), 1, now() + interval '2 minutes'), ($2, now(), 1, now() + interval '2 minutes')`, [`user:${a.id}`, `user:${b.id}`]);
  const { getMcpAuthState } = await import('../apps/web/lib/mcpLocalOAuth');
  const { remoteMcpConfigFromEnv } = await import('../apps/web/lib/mcpRemoteConfig');
  const config = remoteMcpConfigFromEnv()!;
  getMcpAuthState(config); // builds the local Postgres-backed instance
  await q(`INSERT INTO "McpAuditEvent" ("ts","event","outcome","userRef") VALUES (now(),'mcp.request','ok',$1),(now(),'mcp.request','ok',$2)`, [auditUserRef(a.id), auditUserRef(b.id)]);

  const requestId = newRequestId();
  // 8 concurrency: a write racing the delete either commits first (and is cascaded) or fails on the FK.
  const racingWrite = q(`INSERT INTO "VisitLog" ("id","userId") VALUES ($1,$2)`, [randomUUID(), a.id]).then(() => 'ok', (e) => (e as { code?: string }).code);
  const res = await del(a.token, a.id, { confirm: 'DELETE', requestId });
  const resBody = await res.json();
  const raceOutcome = await racingWrite;
  const setCookie = (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie().join(';');
  check('3/4. POST /api/users/delete-account -> 200 {deleted:true} and the session cookie is cleared', res.status === 200 && resBody.deleted === true && setCookie.includes(`${TEST_SESSION_COOKIE}=;`) , { status: res.status, resBody, setCookie });
  const leftover = Object.entries(await rowsReferencing(a.id)).filter(([, n]) => n > 0);
  check('1c. after the deletion, NO table with a foreign key to "User" holds a row for the account (formerly RESTRICT tables included)', leftover.length === 0, leftover);
  check('1d. the User row is gone and the AuthCode rows for its email are deleted (D4)', (await q(`SELECT 1 FROM "User" WHERE id = $1`, [a.id])).length === 0 && (await q(`SELECT 1 FROM "AuthCode" WHERE email = $1`, [a.email])).length === 0);
  check('2. isolation: the other account\'s rows are unchanged, table by table', (await counts(b.id)) === bBefore && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [b.id])).length === 1);
  const s1 = await getSessionFromRequest(req('/', { token: a.token }));
  const s2 = await getSessionFromRequest(req('/', { token: a.token2 }));
  check('4. every session of the account is unusable right after the commit (both cookies -> not authenticated)', s1 === null && s2 === null);
  check('8. a write racing the delete left no orphan row (it committed first and cascaded, or failed on the foreign key)', raceOutcome === 'ok' || raceOutcome === '23503', raceOutcome);
  check('6a. MCP consent finalizations cascaded: every grant of the account is unusable at the commit', (await q(`SELECT 1 FROM "McpConsentFinalization" WHERE "userId" = $1`, [a.id])).length === 0);
  const mcpLeft = await q(`SELECT "model" FROM "McpOAuthPayload" WHERE "accountId" = $1 OR "grantId" IN ($2,$3)`, [a.id, grantA, orphanGrant]);
  const bGrant = await q(`SELECT 1 FROM "McpOAuthPayload" WHERE "accountId" = $1`, [b.id]);
  check('6b. the inline purge removed every OAuth-store row of the account (grant, tokens, grant-only token, orphaned token, provider session); B kept', mcpLeft.length === 0 && bGrant.length === 1, { mcpLeft, bGrant });
  const win = await q(`SELECT "key" FROM "McpRateLimitWindow" WHERE "key" IN ($1,$2)`, [`user:${a.id}`, `user:${b.id}`]);
  const ev = await q(`SELECT "userRef" FROM "McpAuditEvent" WHERE "userRef" IN ($1,$2)`, [auditUserRef(a.id), auditUserRef(b.id)]);
  check('6c. the per-user limiter window and the audit events under the account\'s pseudonym are removed; B\'s kept', win.length === 1 && win[0].key === `user:${b.id}` && ev.length === 1 && ev[0].userRef === auditUserRef(b.id), { win, ev });
  const receipt = await q(`SELECT "kind","mcpPurgeState","mcpPurgeUserId","mcpPurgeAttempts" FROM "AccountDeletion" WHERE "receiptHash" = $1`, [receiptHashOf(requestId)]);
  check('15a. the receipt records a done purge after 1 attempt, and no longer holds the account id', receipt.length === 1 && receipt[0].kind === 'deletion' && receipt[0].mcpPurgeState === 'done' && receipt[0].mcpPurgeUserId === null && receipt[0].mcpPurgeAttempts === 1, receipt);
  const rows = await q(`SELECT * FROM "AccountDeletion" WHERE "receiptHash" = $1`, [receiptHashOf(requestId)]);
  check('15b. the receipt row holds no email and no raw requestId', !JSON.stringify(rows).includes(a.email) && !JSON.stringify(rows).includes(requestId));

  // --- 12 status route + reuse ---------------------------------------------------------
  {
    const st = await statusRoute(req('/api/account-deletion/status', { body: { requestId } }));
    const stBody = await st.json();
    check('12c. POST /api/account-deletion/status for the committed requestId -> deleted (no session needed)', st.status === 200 && stBody.status === 'deleted', stBody);
    const unknownId = newRequestId();
    const st2 = await (await statusRoute(req('/api/account-deletion/status', { body: { requestId: unknownId } }))).json();
    check('12d. a requestId with no deletion -> not_deleted', st2.status === 'not_deleted', st2);
    const [probeRow] = await q(`SELECT EXTRACT(EPOCH FROM ("expiresAt" - "createdAt"))::int AS ttl FROM "AccountDeletion" WHERE "receiptHash" = $1`, [receiptHashOf(unknownId)]);
    const staleProbe = receiptHashOf(newRequestId())!;
    await q(`INSERT INTO "AccountDeletion" ("receiptHash","kind","createdAt","expiresAt") VALUES ($1,'probe',now() - interval '2 hours',now() - interval '1 hour')`, [staleProbe]);
    await probeDeletion(receiptHashOf(newRequestId())!);
    const staleLeft = (await q(`SELECT 1 FROM "AccountDeletion" WHERE "receiptHash" = $1`, [staleProbe])).length;
    check('12g. a probe row lives one hour (not 7 days), and each new probe removes expired probe rows: probe storage stays bounded by recent traffic', probeRow.ttl === 3600 && staleLeft === 0, { probeRow, staleLeft });
    const c = await seedUser('c');
    const late = await del(c.token, c.id, { confirm: 'DELETE', requestId: unknownId });
    check('12e. after a not_deleted probe, a late deletion with that requestId aborts (409 request_reused) and deletes nothing', late.status === 409 && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [c.id])).length === 1, late.status);
    const bad = await statusRoute(req('/api/account-deletion/status', { body: { requestId: 'x' } }));
    check('12f. a malformed requestId -> 400', bad.status === 400);
  }

  // --- 9 re-registration ----------------------------------------------------------------
  {
    const { getOrCreateUserForAuth } = await import('../apps/web/lib/db');
    const again = await getOrCreateUserForAuth(a.email);
    const left = Object.entries(await rowsReferencing(again.id)).filter(([, n]) => n > 0);
    check('9. signing in again with the same email creates a new, empty user id', again.id !== a.id && left.length === 0, { left });
  }

  // --- 14 public path: intent=delete never creates a user and does not reveal accounts --------------
  {
    const ghost = `acct01-ghost-${randomUUID().slice(0, 8)}@example.test`;
    const real = await seedUser('public');
    const ask = async (email: string, intent?: string) => {
      const r = await requestLinkRoute(req('/api/auth/request-link', { body: intent ? { email, intent } : { email }, headers: { 'x-real-ip': `198.51.100.${Math.floor(Math.random() * 200)}` } }));
      return { status: r.status, body: await r.json() };
    };
    const g = await ask(ghost, 'delete');
    const e = await ask(real.email, 'delete');
    const sameShape = g.status === e.status && JSON.stringify(Object.keys(g.body).sort()) === JSON.stringify(Object.keys(e.body).sort());
    check('14a. request-link with intent=delete answers the same way whether or not an account exists', g.status === 200 && sameShape, { g: Object.keys(g.body), e: Object.keys(e.body) });
    // With the local magic-link gate OPEN, an ordinary request gets a link; intent=delete never does (the link's GET would create an account).
    const { LOCAL_MAGIC_LINK_FLAG } = await import('../apps/web/lib/magicLinkGate');
    const prev = { flag: process.env[LOCAL_MAGIC_LINK_FLAG], node: process.env.NODE_ENV };
    Object.assign(process.env, { [LOCAL_MAGIC_LINK_FLAG]: 'true', NODE_ENV: 'development' });
    const withLink = await ask(`acct01-link-${randomUUID().slice(0, 8)}@example.test`);
    const deleteNoLink = await ask(`acct01-link-${randomUUID().slice(0, 8)}@example.test`, 'delete');
    if (prev.flag === undefined) delete process.env[LOCAL_MAGIC_LINK_FLAG]; else process.env[LOCAL_MAGIC_LINK_FLAG] = prev.flag;
    (process.env as Record<string, string | undefined>).NODE_ENV = prev.node;
    check('14a2. control: with the local magic-link gate open an ordinary request gets a link; intent=delete gets the code only', typeof withLink.body.devLoginUrl === 'string' && !('devLoginUrl' in deleteNoLink.body) && typeof deleteNoLink.body.devLoginCode === 'string', { withLink: Object.keys(withLink.body), deleteNoLink: Object.keys(deleteNoLink.body) });
    const vg = await verifyCodeRoute(req('/api/auth/verify-code', { body: { email: ghost, code: g.body.devLoginCode, intent: 'delete' } }));
    const vgBody = await vg.json();
    const vgCookie = (vg.headers as unknown as { getSetCookie(): string[] }).getSetCookie().join(';');
    check('14b. verify-code with intent=delete and NO account: "no account", no User row created, no session cookie, the code is spent', vg.status === 200 && vgBody.account === false && (await q(`SELECT 1 FROM "User" WHERE email = $1`, [ghost])).length === 0 && !vgCookie.includes(TEST_SESSION_COOKIE) && (await q(`SELECT 1 FROM "AuthCode" WHERE email = $1 AND "consumedAt" IS NULL`, [ghost])).length === 0, { vgBody, vgCookie });
    const ve = await verifyCodeRoute(req('/api/auth/verify-code', { body: { email: real.email, code: e.body.devLoginCode, intent: 'delete' } }));
    const veBody = await ve.json();
    const m = /=([^;]+)/.exec((ve.headers as unknown as { getSetCookie(): string[] }).getSetCookie().find((c) => c.startsWith(TEST_SESSION_COOKIE + '=')) ?? '');
    check('14c. verify-code with intent=delete for an existing account: a fresh session for that account', ve.status === 200 && veBody.account === true && veBody.userId === real.id && !!m);
    const fresh = await del(m![1], real.id, { confirm: 'DELETE', requestId: newRequestId() });
    check('14d. that fresh session satisfies recent authentication: the web-path deletion succeeds and removes every row (tests 1 and 4)', fresh.status === 200 && Object.values(await rowsReferencing(real.id)).every((n) => n === 0) && (await getSessionFromRequest(req('/', { token: real.token }))) === null);
  }

  // --- PM review: credentials, id-free backstop, races, uncertain outcomes -------------------------
  {
    const { getMcpAuthState: state } = await import('../apps/web/lib/mcpLocalOAuth');
    const storePool = new Pool({ connectionString: URL_, max: 2 });
    const wrapped = withConsentFinalization(createPostgresAdapterStore({ db: storePool, fieldKeys: ephemeralOAuthKeys().cookieKeys }), (await import('../apps/web/lib/mcpLocalOAuth')).mcpConsentFinalizationHooks);
    const Grant = new wrapped.factory('Grant');
    const resource = 'http://127.0.0.1:9/api/mcp';
    const g = await seedUser('grant');
    const sg = await getSessionFromRequest(req('/', { token: g.token }));
    if (!sg || sg === SESSION_UNAVAILABLE) throw new Error('no session for G');
    const grantId = `grant-${randomUUID()}`;
    const payload = { kind: 'Grant', accountId: g.id, clientId: 'client-g', resources: { [resource]: 'mcp:tools' }, iat: Math.floor(Date.now() / 1000) };
    await Grant.upsert(grantId, payload as never, 3600);
    const fin = await finalizeConsent(getSessionPool(), { grantId, userId: g.id, clientId: 'client-g', authorization: grantAuthorizationItems(payload)!, grantLifetimeSeconds: 3600, session: { idHash: sg.idHash, userId: g.id, expiresAt: sg.expiresAt }, deadlineAt: performance.now() + 3000 });
    const usableBefore = !!(await Grant.find(grantId));
    // Deletion with the physical purge NOT run (as if every purge attempt failed).
    const r = await deleteAccountTransaction({ userId: g.id, idHash: sg.idHash, receiptHash: receiptHashOf(newRequestId())! }, { purgeNeeded: true });
    const stillStored = (await q(`SELECT 1 FROM "McpOAuthPayload" WHERE "model" = 'Grant' AND "accountId" = $1`, [g.id])).length === 1;
    const usableAfter = !!(await Grant.find(grantId));
    check('R1. assistant credentials are unusable at the deletion COMMIT even when the physical purge never ran: the grant row is still stored, but Grant.find (consent resume, code redemption, refresh and the /api/mcp token check all load the grant through it) returns nothing', fin === 'finalized' && usableBefore && r.kind === 'deleted' && stillStored && !usableAfter, { fin, usableBefore, r, stillStored, usableAfter });

    // R2 id-free backstop: rows of deleted accounts are removed by the daily MCP sweep without any stored id.
    const ghostId = randomUUID();
    await q(`INSERT INTO "McpOAuthPayload" ("model","id","payload","accountId","grantId","clientId","expiresAt","createdAt") VALUES ('RefreshToken',$1,'{}',$2,'gx','c',now() + interval '1 day',now() - interval '20 minutes'),('Session',$3,'{}',$2,NULL,'c',now() + interval '1 hour',now() - interval '20 minutes'),('RefreshToken',$4,'{}',$2,'gx','c',now() + interval '1 day',now())`, [`old-${randomUUID()}`, ghostId, `sess-${randomUUID()}`, `fresh-${randomUUID()}`]);
    await q(`UPDATE "McpOAuthPayload" SET "createdAt" = now() - interval '20 minutes' WHERE "accountId" IN ($1, $2)`, [b.id, g.id]);
    const sweep = state(config).deletedAccountSweep;
    let swept = 0;
    for (let i = 0; i < 20 && sweep; i++) { const n = await sweep(500); swept += n; if (n < 500) break; }
    const ghostLeft = (await q(`SELECT "id" FROM "McpOAuthPayload" WHERE "accountId" = $1`, [ghostId])).map((x) => String(x.id));
    const gLeft = (await q(`SELECT 1 FROM "McpOAuthPayload" WHERE "accountId" = $1`, [g.id])).length;
    const bKept = (await q(`SELECT 1 FROM "McpOAuthPayload" WHERE "accountId" = $1`, [b.id])).length;
    check('R2. the id-free daily sweep removes OAuth-store rows of deleted accounts older than 10 minutes (incl. the unpurged grant of R1), keeps a fresh one and every row of an existing account', !!sweep && swept >= 2 && ghostLeft.length === 1 && ghostLeft[0].startsWith('fresh-') && gLeft === 0 && bKept === 1, { swept, ghostLeft, gLeft, bKept });
    const { runDailyCleanup } = await import('../apps/web/lib/dailyCleanup');
    const report = await runDailyCleanup();
    const mcpPart = report.mcpStoreCleanup as Record<string, { deleted?: number }>;
    check('R2b. the daily cleanup runs the sweep and reports it (deletedAccounts), alongside the purge retry and receipt counts', typeof mcpPart.deletedAccounts?.deleted === 'number' && 'accountDeletionPurge' in report && 'accountDeletionReceipts' in report, report);

    // R3 concurrent token issuance: a consent finalization racing the deletion can never leave a usable grant.
    const h = await seedUser('race-consent');
    const sh = await getSessionFromRequest(req('/', { token: h.token }));
    if (!sh || sh === SESSION_UNAVAILABLE) throw new Error('no session for H');
    let release!: () => void;
    const held = new Promise<void>((r2) => { release = r2; });
    const deleting = deleteAccountTransaction({ userId: h.id, idHash: sh.idHash, receiptHash: receiptHashOf(newRequestId())! }, { purgeNeeded: false, inTransactionHook: () => held });
    await new Promise((r2) => setTimeout(r2, 150));
    const raceGrant = `grant-${randomUUID()}`;
    const finalizing = finalizeConsent(getSessionPool(), { grantId: raceGrant, userId: h.id, clientId: 'client-h', authorization: ['res:x mcp:tools'], grantLifetimeSeconds: 3600, session: { idHash: sh.idHash, userId: h.id, expiresAt: sh.expiresAt }, deadlineAt: performance.now() + 4000 }).then((v) => v, (e) => `error:${(e as Error).name}`);
    await new Promise((r2) => setTimeout(r2, 150));
    release();
    const [delR, finR] = await Promise.all([deleting, finalizing]);
    const finRows = (await q(`SELECT 1 FROM "McpConsentFinalization" WHERE "userId" = $1`, [h.id])).length;
    check('R3. a consent finalization (token issuance) racing an open deletion waits, then is refused or fails; no finalization -> no usable grant', delR.kind === 'deleted' && finR !== 'finalized' && finRows === 0, { delR, finR, finRows });

    // R4 sign-in race: a code verification racing the deletion never yields a session for the deleted account.
    const k = await seedUser('race-signin');
    const sk = await getSessionFromRequest(req('/', { token: k.token }));
    if (!sk || sk === SESSION_UNAVAILABLE) throw new Error('no session for K');
    const code = '246810';
    await createAuthCode({ email: k.email, codeHash: hashAuthCode(k.email, code), expiresAt: new Date(Date.now() + 600_000), requestIp: null } as never);
    let release2!: () => void;
    const held2 = new Promise<void>((r2) => { release2 = r2; });
    const deleting2 = deleteAccountTransaction({ userId: k.id, idHash: sk.idHash, receiptHash: receiptHashOf(newRequestId())! }, { purgeNeeded: false, inTransactionHook: () => held2 });
    await new Promise((r2) => setTimeout(r2, 150));
    const signing = verifyCodeRoute(req('/api/auth/verify-code', { body: { email: k.email, code } }));
    await new Promise((r2) => setTimeout(r2, 150));
    release2();
    const [delK, signRes] = await Promise.all([deleting2, signing]);
    const signBody = await signRes.json().catch(() => ({}));
    const liveOld = (await q(`SELECT 1 FROM "AuthSession" WHERE "userId" = $1`, [k.id])).length;
    check('R4. a sign-in racing the deletion never yields a live session for the deleted account (refused, or a NEW empty account if it ran after)', delK.kind === 'deleted' && liveOld === 0 && (signRes.status !== 200 || signBody.userId !== k.id) && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [k.id])).length === 0, { delK, status: signRes.status, signBody, liveOld });

    // R5 repeated deletion: two concurrent deletions of one account -> exactly one commits; repeating it after is refused.
    const m = await seedUser('repeat');
    const [d1, d2] = await Promise.all([
      del(m.token, m.id, { confirm: 'DELETE', requestId: newRequestId() }),
      del(m.token, m.id, { confirm: 'DELETE', requestId: newRequestId() }),
    ]);
    const statuses = [d1.status, d2.status].sort();
    const d3 = await del(m.token, m.id, { confirm: 'DELETE', requestId: newRequestId() });
    check('R5. two concurrent deletions: exactly one 200, the other refused (401, its receipt rolled back); a later repeat is 401', statuses[0] === 200 && statuses[1] === 401 && d3.status === 401, { statuses, d3: d3.status });

    // R6 uncertain outcome: the COMMIT happened but its acknowledgement was lost -> status_unknown, then the probe answers deleted.
    const n = await seedUser('lost-ack');
    const sn = await getSessionFromRequest(req('/', { token: n.token }));
    if (!sn || sn === SESSION_UNAVAILABLE) throw new Error('no session for N');
    const rhN = receiptHashOf(newRequestId())!;
    const lost = await deleteAccountTransaction({ userId: n.id, idHash: sn.idHash, receiptHash: rhN }, { purgeNeeded: false, commitHook: async (c) => { await c.query('COMMIT'); const e = new Error('Connection terminated unexpectedly'); throw e; } });
    check('R6. a COMMIT whose acknowledgement is lost is status_unknown (never deleted, never not-deleted); the receipt probe then answers deleted', lost.kind === 'status_unknown' && (await probeDeletion(rhN)) === 'deleted' && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [n.id])).length === 0, lost);
    const o = await seedUser('rejected-commit');
    const so = await getSessionFromRequest(req('/', { token: o.token }));
    if (!so || so === SESSION_UNAVAILABLE) throw new Error('no session for O');
    const rhO = receiptHashOf(newRequestId())!;
    const rej = await deleteAccountTransaction({ userId: o.id, idHash: so.idHash, receiptHash: rhO }, { purgeNeeded: false, commitHook: async (c) => { await c.query('ROLLBACK'); const e = new Error('serialization failure') as Error & { code: string }; e.code = '40001'; throw e; } });
    check('R6b. a COMMIT PostgreSQL rejects (SQLSTATE 40) is a confirmed rollback (unavailable): the account and every row remain, the probe answers not_deleted', rej.kind === 'unavailable' && (await q(`SELECT 1 FROM "User" WHERE id = $1`, [o.id])).length === 1 && (await probeDeletion(rhO)) === 'not_deleted', rej);
    await storePool.end();
  }

  // --- 15 bounded retry ------------------------------------------------------------------
  {
    const d = await seedUser('d');
    const rid = newRequestId();
    const sd = await getSessionFromRequest(req('/', { token: d.token }));
    if (!sd || sd === SESSION_UNAVAILABLE) throw new Error('no session for D');
    const r = await deleteAccountTransaction({ userId: d.id, idHash: sd.idHash, receiptHash: receiptHashOf(rid)! }, { purgeNeeded: true });
    check('15c. a deletion with MCP enabled records a pending purge with the account id', r.kind === 'deleted' && r.purge === 'pending');
    const rh = receiptHashOf(rid)!;
    const failing = async () => { throw new Error('store down'); };
    let attempts = 0;
    for (let i = 0; i < MCP_PURGE_MAX_ATTEMPTS + 2; i++) {
      await q(`UPDATE "AccountDeletion" SET "mcpPurgeNextAt" = now() - interval '1 second' WHERE "receiptHash" = $1 AND "mcpPurgeState" = 'pending'`, [rh]);
      const rep = await runDueMcpPurges({ receiptHash: rh, runner: failing });
      attempts += rep.attempted;
    }
    const [row] = await q(`SELECT "mcpPurgeState","mcpPurgeUserId","mcpPurgeAttempts","mcpPurgeNextAt" FROM "AccountDeletion" WHERE "receiptHash" = $1`, [rh]);
    check(`15d. a purge that always fails runs exactly ${MCP_PURGE_MAX_ATTEMPTS} attempts, ends abandoned, clears the account id, and runs no more`, attempts === MCP_PURGE_MAX_ATTEMPTS && row.mcpPurgeState === 'abandoned' && row.mcpPurgeUserId === null && row.mcpPurgeAttempts === MCP_PURGE_MAX_ATTEMPTS && row.mcpPurgeNextAt === null, { attempts, row });
    const e = await seedUser('e');
    const se = await getSessionFromRequest(req('/', { token: e.token }));
    if (!se || se === SESSION_UNAVAILABLE) throw new Error('no session for E');
    const rhE = receiptHashOf(newRequestId())!;
    await deleteAccountTransaction({ userId: e.id, idHash: se.idHash, receiptHash: rhE }, { purgeNeeded: true });
    await runDueMcpPurges({ receiptHash: rhE, runner: failing });
    const notDue = await runDueMcpPurges({ receiptHash: rhE, runner: async () => undefined });
    await q(`UPDATE "AccountDeletion" SET "mcpPurgeNextAt" = now() - interval '1 second' WHERE "receiptHash" = $1`, [rhE]);
    const retried = await runDueMcpPurges({ receiptHash: rhE, runner: async () => undefined });
    const [rowE] = await q(`SELECT "mcpPurgeState","mcpPurgeUserId","mcpPurgeAttempts" FROM "AccountDeletion" WHERE "receiptHash" = $1`, [rhE]);
    check('15e. a retry is not run before it is due; when it succeeds the state is done and the id cleared', notDue.attempted === 0 && retried.done === 1 && rowE.mcpPurgeState === 'done' && rowE.mcpPurgeUserId === null && rowE.mcpPurgeAttempts === 2, { notDue, retried, rowE });
    const f = await seedUser('f');
    const sf = await getSessionFromRequest(req('/', { token: f.token }));
    if (!sf || sf === SESSION_UNAVAILABLE) throw new Error('no session for F');
    const rhF = receiptHashOf(newRequestId())!;
    const rf = await deleteAccountTransaction({ userId: f.id, idHash: sf.idHash, receiptHash: rhF }, { purgeNeeded: false });
    const [rowF] = await q(`SELECT "mcpPurgeState","mcpPurgeUserId" FROM "AccountDeletion" WHERE "receiptHash" = $1`, [rhF]);
    check('15f. with no OAuth store configured the state is not_needed and no account id is stored', rf.kind === 'deleted' && rowF.mcpPurgeState === 'not_needed' && rowF.mcpPurgeUserId === null, rowF);
    let checkRejected = false;
    try {
      await q(`UPDATE "AccountDeletion" SET "mcpPurgeUserId" = $2 WHERE "receiptHash" = $1`, [rhF, f.id]);
    } catch (err) {
      checkRejected = (err as { code?: string }).code === '23514';
    }
    check('15g. the database refuses to store an account id outside a pending purge (CHECK)', checkRejected);
    await q(`UPDATE "AccountDeletion" SET "expiresAt" = now() - interval '1 second' WHERE "receiptHash" IN ($1,$2)`, [rhF, rh]);
    const pendingRh = receiptHashOf(newRequestId())!;
    await q(`INSERT INTO "AccountDeletion" ("receiptHash","kind","expiresAt","mcpPurgeState","mcpPurgeUserId","mcpPurgeNextAt") VALUES ($1,'deletion',now() - interval '1 second','pending',$2,now() + interval '1 hour')`, [pendingRh, randomUUID()]);
    // Review SF-1: the final attempt was claimed but never finished (process frozen after the claim).
    const stuckRh = receiptHashOf(newRequestId())!;
    await q(`INSERT INTO "AccountDeletion" ("receiptHash","kind","expiresAt","mcpPurgeState","mcpPurgeUserId","mcpPurgeAttempts","mcpPurgeNextAt") VALUES ($1,'deletion',now() + interval '7 days','pending',$2,${MCP_PURGE_MAX_ATTEMPTS},now() - interval '1 second')`, [stuckRh, randomUUID()]);
    const sweep = await runDueMcpPurges({ receiptHash: stuckRh, runner: async () => undefined });
    const [stuckRow] = await q(`SELECT "mcpPurgeState","mcpPurgeUserId" FROM "AccountDeletion" WHERE "receiptHash" = $1`, [stuckRh]);
    check('15i. a pending row whose final attempt never finished is abandoned once due, and its account id cleared (no 6th attempt)', sweep.abandoned === 1 && sweep.attempted === 0 && stuckRow.mcpPurgeState === 'abandoned' && stuckRow.mcpPurgeUserId === null, { sweep, stuckRow });
    const removed = await cleanupExpiredReceipts();
    const remaining = await q(`SELECT "receiptHash" FROM "AccountDeletion" WHERE "receiptHash" IN ($1,$2,$3)`, [rhF, rh, pendingRh]);
    check('15h. expired receipts with a terminal purge state are removed; an expired but still pending one is kept', removed >= 2 && remaining.length === 1 && remaining[0].receiptHash === pendingRh, { removed, remaining });
  }

  Object.keys(process.env).forEach((k) => { if (!(k in saved)) delete process.env[k]; });
  Object.assign(process.env, saved);
  await closeSessionPool();
  await admin.end();
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
})().catch(async (err) => {
  console.error('FATAL', err);
  process.exit(1);
});
