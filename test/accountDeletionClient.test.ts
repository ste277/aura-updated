/**
 * AURA-ACCOUNT-01-I1 -- the client deletion transition (lib/accountDeletionClient.ts)
 * on the R19 account-isolation harness (real accountSession, offline queue in
 * fake IndexedDB, real middleware, real session route; the deletion and
 * receipt routes are simulated here -- their server behaviour is proven
 * against PostgreSQL by test/accountDeletionDb.test.ts).
 *
 * Acceptance tests 10 (logic), 12 (client), 13, 16, 17, 18 (client parts):
 *   D1  confirmed 200: asks about unsynced logs, discards exactly the account's
 *       records and its localStorage keys; another account's are kept;
 *       signing in as B afterwards replays and reassigns nothing (16);
 *   D2  Cancel at the question: nothing is sent, nothing removed;
 *   D3  503 deletion_status_unknown after a COMMIT -> probe deleted -> cleanup;
 *   D4  the response is lost after the COMMIT -> probe deleted -> cleanup;
 *   D5  no COMMIT -> probe not_deleted -> everything kept, still signed in;
 *   D6  outcome unknown -> local data AND the requestId kept, account
 *       UNVERIFIED; "check again" later answers definitively (12);
 *   D7  a session that disappears without a receipt never counts as deleted (12);
 *   D8  403 reauth_required -> nothing removed;
 *   D9  local cleanup fails -> reported incomplete; B still gets nothing (17);
 *   D10 the account's other session gets 401 after the deletion (18);
 *   D11 lost requestId -> checkPendingDeletion says no_pending (13: the UI
 *       routes to /delete-account).
 */
import { Device, addUser, check, finish, locks, logsOf, openTab, closeAllTabs, queueKeys, clearQueueDb, idbFault, resetStore, routes, sessionRows, storage, store, WEB, FaultyStorage } from './rel04AccountIsolationHarness';
import * as path from 'path';

const webLib = (n: string) => path.join(WEB, 'lib', n);
const { receiptHashOf } = require(webLib('accountDeletion')) as typeof import('../apps/web/lib/accountDeletion');
const { removeAccountLocalStorage } = require(webLib('accountDeletionLocalCleanup')) as typeof import('../apps/web/lib/accountDeletionLocalCleanup');
const tokenLib = require(webLib('authSessionToken'));
const auth = require(webLib('auth'));

const A = '4f62136c-30f9-478c-8318-3dbaffeb50b6' /* synthetic-user-a */;
const B = 'bd1e376c-c58e-421a-89b5-6874b55481ec' /* synthetic-user-b */;
const qA = async () => (await queueKeys(A)).length;

// ------------------------------------------------------------- simulated server (receipts + deletion)
type Mode = 'ok' | 'unknown-committed' | 'unknown-not-committed' | 'reauth' | 'unauthenticated';
const server = { mode: 'ok' as Mode, receipts: new Map<string, 'deletion' | 'probe'>(), deleted: new Set<string>() };
function sessionUserOf(req: any): string | null {
  const m = /as_sid=([^;]+)/.exec(req.headers.get('cookie') ?? '');
  if (!m) return null;
  const c = tokenLib.verifySessionTokenV2(tokenLib.deriveSessionKey(auth.getAuthSecret()), m[1]);
  const r = c ? sessionRows.get(tokenLib.hashSessionId(c.sid)) : undefined;
  return c && r && !r.revoked && r.userId === c.uid ? c.uid : null;
}
function commitDeletion(user: string, rh: string) {
  for (const r of sessionRows.values()) if (r.userId === user) r.revoked = true;
  store.users.delete(user);
  server.deleted.add(user);
  server.receipts.set(rh, 'deletion');
}
routes['POST /api/users/delete-account'] = async (req) => {
  const user = sessionUserOf(req);
  const body = await req.json();
  const rh = receiptHashOf(body.requestId);
  if (!user || server.mode === 'unauthenticated') return Response.json({ error: 'Not authenticated.' }, { status: 401 });
  if (!rh || body.confirm !== 'DELETE') return Response.json({ code: 'confirmation_required' }, { status: 400 });
  if (server.receipts.has(rh)) return Response.json({ code: 'request_reused' }, { status: 409 });
  if (server.mode === 'reauth') return Response.json({ code: 'reauth_required' }, { status: 403 });
  if (server.mode === 'unknown-not-committed') return Response.json({ code: 'deletion_status_unknown' }, { status: 503 });
  commitDeletion(user, rh);
  if (server.mode === 'unknown-committed') return Response.json({ code: 'deletion_status_unknown' }, { status: 503 });
  return Response.json({ deleted: true }, { status: 200, headers: { 'set-cookie': 'as_sid=; Path=/; Max-Age=0', 'Cache-Control': 'no-store' } });
};
routes['POST /api/account-deletion/status'] = async (req) => {
  const rh = receiptHashOf((await req.json()).requestId);
  if (!rh) return Response.json({ error: 'bad' }, { status: 400 });
  if (!server.receipts.has(rh)) server.receipts.set(rh, 'probe');
  return Response.json({ status: server.receipts.get(rh) === 'deletion' ? 'deleted' : 'not_deleted' }, { status: 200 });
};

// ------------------------------------------------------------- setup
async function fresh() {
  resetStore();
  storage.clear();
  storage.fail = { get: false, set: false, remove: false };
  idbFault.open = false; idbFault.read = false; idbFault.write = false;
  locks.enabled = true;
  closeAllTabs();
  await clearQueueDb();
  addUser(A, 'alicesynth@example.invalid');
  addUser(B, 'bobsynth@example.invalid');
  server.mode = 'ok';
  server.receipts.clear();
  server.deleted.clear();
}
/** A tab plus the deletion module bound to THIS tab's accountSession / queue instances. */
async function signedInTab(dev: Device, user: string, id = 'tab1') {
  dev.signIn(user);
  const tab = openTab(id);
  delete require.cache[require.resolve(webLib('accountDeletionClient'))];
  const del = require(webLib('accountDeletionClient')) as typeof import('../apps/web/lib/accountDeletionClient');
  tab.acct.subscribeAccount(() => {});
  const s = await tab.acct.fetchVerifiedSession(dev.fetch as any);
  if (s.status !== 'current') throw new Error('setup: session not verified');
  return { tab, del };
}
async function queueOffline(tab: ReturnType<typeof openTab>, dev: Device, title: string, crid: string) {
  dev.fault('POST', '/api/habit-logs', 'network-before');
  const { payload } = require('./rel04AccountIsolationHarness');
  const r = await tab.sync.submitActivityLog(payload(title, crid), `temp-${crid}`, dev.fetch as any);
  if (r.kind !== 'queued') throw new Error(`setup: expected queued, got ${r.kind}`);
}
const KEY_A = 'aura_daily_briefing_last_expanded_date_' + A;
const KEY_B = 'aura_daily_briefing_last_expanded_date_' + B;
let ids = 0;
const nextId = () => `${String(++ids).padStart(4, '0')}`.padEnd(43, 'x');

function deps(dev: Device, session: FaultyStorage, extra: Record<string, unknown> = {}) {
  return {
    fetch: dev.fetch as any,
    confirm: () => true,
    storage: session,
    newRequestId: nextId,
    cleanupLocal: async (owner: string) => removeAccountLocalStorage(owner, storage),
    probeTimeoutMs: 2000,
    requestTimeoutMs: 2000,
    ...extra,
  };
}

async function main() {
  // D1 / 16 ------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d1a');
    await queueOffline(tab, dev, 'A read', 'crid-d1b');
    storage.setItem(KEY_A, '2026-12-12');
    storage.setItem(KEY_B, '2026-12-12');
    const session = new FaultyStorage();
    let asked = '';
    const out = await del.performAccountDeletion(deps(dev, session, { confirm: (m: string) => { asked = m; return true; } }) as any);
    check('D1 asked about the 2 unsynced logs, then deleted: outcome deleted, local cleanup complete', out.outcome === 'deleted' && out.localCleanup === 'complete' && /2 activity logs/.test(asked));
    check("D1 exactly A's queued records and A's localStorage key are gone; B's key is kept; the pending requestId is cleared", (await qA()) === 0 && storage.getItem(KEY_A) === null && storage.getItem(KEY_B) === '2026-12-12' && session.getItem(del.PENDING_DELETION_KEY) === null);
    check('D1 the deletion request stated the account and the cookie is cleared', dev.calls.some((c) => c.key === 'POST /api/users/delete-account' && c.expected === A) && dev.cookie === null);
    dev.signIn(B);
    await tab.acct.fetchVerifiedSession(dev.fetch as any);
    const r = await tab.sync.replayOfflineQueue(dev.fetch as any);
    check('16 B signs in on the same browser: zero automatic POSTs, nothing reassigned to B', r.attempted === 0 && logsOf(B).length === 0 && dev.count('POST', '/api/habit-logs', (c) => c.sessionUser === B) === 0);
  }

  // D2 ---------------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d2');
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage(), { confirm: () => false }) as any);
    check('D2 Cancel at the question: nothing sent, the record kept, still A', out.outcome === 'cancelled' && dev.count('POST', '/api/users/delete-account') === 0 && (await qA()) === 1 && tab.acct.getVerifiedAccount() === A);
  }

  // D3 / D4 ----------------------------------------------------------------------
  for (const variant of ['503-unknown', 'response-lost'] as const) {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', `crid-d3-${variant}`);
    if (variant === '503-unknown') server.mode = 'unknown-committed';
    else dev.fault('POST', '/api/users/delete-account', 'network-after');
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage()) as any);
    check(`D3/D4 (${variant}) the commit happened but the answer was not a 200: the receipt probe answers deleted and the account's records are removed`, out.outcome === 'deleted' && dev.count('POST', '/api/account-deletion/status') >= 1 && (await qA()) === 0);
  }

  // D5 ---------------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d5');
    storage.setItem(KEY_A, 'x');
    server.mode = 'unknown-not-committed';
    const session = new FaultyStorage();
    const out = await del.performAccountDeletion(deps(dev, session) as any);
    check('D5 no COMMIT: the probe answers not_deleted; the record and the localStorage key are kept; still signed in as A', out.outcome === 'not_deleted' && (await qA()) === 1 && storage.getItem(KEY_A) === 'x' && tab.acct.getVerifiedAccount() === A && session.getItem(del.PENDING_DELETION_KEY) === null);
    server.mode = 'ok';
    const again = await del.performAccountDeletion(deps(dev, session) as any);
    check('D5 a retry uses a NEW requestId and succeeds (the old one is blocked by its probe row)', again.outcome === 'deleted');
  }

  // D6 ---------------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d6');
    dev.fault('POST', '/api/users/delete-account', 'network-after'); // committed; answer lost
    for (let i = 0; i < 3; i++) dev.fault('POST', '/api/account-deletion/status', 'json500');
    const session = new FaultyStorage();
    const out = await del.performAccountDeletion(deps(dev, session) as any);
    check('D6 outcome unknown: the record AND the requestId are kept; the account is UNVERIFIED (never "deleted")', out.outcome === 'unknown' && (await qA()) === 1 && session.getItem(del.PENDING_DELETION_KEY) !== null && tab.acct.getVerifiedAccount() === undefined);
    const later = await del.checkPendingDeletion(deps(dev, session) as any);
    check('12 "Check again" later: the probe answers deleted, and only now the records are removed and the requestId cleared', later.outcome === 'deleted' && (await qA()) === 0 && session.getItem(del.PENDING_DELETION_KEY) === null);
  }

  // D7 ---------------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d7');
    server.mode = 'unauthenticated'; // the session vanished (e.g. signed out elsewhere) -- no deletion, no receipt
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage()) as any);
    check('12 negative control: a session that disappears without a receipt never shows deleted, and nothing local is removed', out.outcome === 'not_deleted' && (await qA()) === 1 && server.deleted.size === 0);
  }

  // D8 ---------------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d8');
    server.mode = 'reauth';
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage()) as any);
    check('D8 403 reauth_required: nothing removed, still A', out.outcome === 'reauth_required' && (await qA()) === 1 && tab.acct.getVerifiedAccount() === A);
  }

  // D9 / 17 ----------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { tab, del } = await signedInTab(dev, A);
    await queueOffline(tab, dev, 'A walk', 'crid-d9');
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage(), { cleanupLocal: async () => false }) as any);
    check('17 a failed local cleanup step is reported (incomplete), the deletion itself stands', out.outcome === 'deleted' && out.localCleanup === 'incomplete');
    dev.signIn(B);
    await tab.acct.fetchVerifiedSession(dev.fetch as any);
    await tab.sync.replayOfflineQueue(dev.fetch as any);
    check('17 signing in as B afterwards still sends nothing of A as B', logsOf(B).length === 0 && dev.count('POST', '/api/habit-logs', (c) => c.sessionUser === B) === 0);
  }

  // D10 / 18 ---------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const other = new Device();
    other.signIn(A);
    const { del } = await signedInTab(dev, A);
    const out = await del.performAccountDeletion(deps(dev, new FaultyStorage()) as any);
    const res = await other.fetch('/api/auth/session', { headers: {} });
    const body = await res.json();
    check("18 the account's session on another device is unusable right after the deletion (session answer: signed out)", out.outcome === 'deleted' && body.user === null);
  }

  // D11 / 13 ---------------------------------------------------------------------
  {
    await fresh();
    const dev = new Device();
    const { del } = await signedInTab(dev, A);
    const r = await del.checkPendingDeletion(deps(dev, new FaultyStorage()) as any);
    check('13 lost requestId: "check again" finds none (the UI routes to /delete-account); no probe is sent', r.outcome === 'no_pending' && dev.count('POST', '/api/account-deletion/status') === 0);
  }

  finish();
}

main().catch((e) => { console.error(e); process.exit(1); });
