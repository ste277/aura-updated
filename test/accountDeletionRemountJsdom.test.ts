/**
 * AURA-B9 (ACCOUNT-01) -- the confirmed deletion survives the transition's remount.
 *
 * The real /account/delete screen (AccountDeleteScreen = the real AccountScoped around the real
 * AccountDeleteClient), the real accountSession / sessionStore / transition, the real
 * lib/accountDeletionClient.ts and the device activity store in fake IndexedDB; only the network is
 * simulated (GET /api/auth/session, POST /api/users/delete-account, POST /api/account-deletion/status).
 *
 * Ending the deletion's transition "signed-out" makes AccountScoped unmount the screen of account A and
 * mount a NEW one for the signed-out account. Before B9 the new mount read the outcome before the old
 * one wrote it, so it showed "Sign in to delete your account" (scenarios 16/18) or stuck on "Checking"
 * (17). This test drives that real remount -- it does not hand the outcome to a second mount itself.
 *
 *   R1  confirmed 200 (16/18): the remounted screen shows "Account deleted", the done copy and the
 *       retention line; the screen really was remounted for the signed-out account.
 *   R2  confirmed 200 with local cleanup failing and storage refusing removals (17): the confirmation
 *       plus the "couldn't be removed automatically" notice -- not "Checking your deletion".
 *   R3  outcome unknown (503, probe unanswered): "Checking your deletion", never "Account deleted";
 *       the requestId is kept and no outcome is recorded.
 *   R4  "Check again" answered deleted (16U): "Account deleted"; the requestId is cleared only now.
 *   R5  no leak: the recorded outcome is never shown to another signed-in account (B), and is dropped.
 *   R6  it expires: a later signed-out visit past DELETION_DONE_TTL_MS gets the ordinary signed-out screen; and
 *       clearing it works even when storage refuses removals (17's storage).
 *
 * AURA-B10 -- the kept requestId of an unknown outcome is bound to its account (same tab, account switch):
 *   P1  A's outcome is unknown, then B signs in: B sees B's delete form, never A's "Checking"; A's record unchanged.
 *   P2  B deletes B's own account (confirmed): B's "Account deleted"; A's record still unchanged.
 *   P3  A signs in again: A sees "Checking your deletion"; "Check again" answered deleted recovers A's outcome.
 *   P4  signed out, "Check again" for A while another tab signed in B: B never sees A's confirmation or notice.
 *   P5  "Check again" called while B is verified never probes, shows or clears A's record.
 *   P6  a record in the pre-B10 single-object format: A sees it, B does not, and it is not rewritten for B.
 */
import * as path from 'path';
import { React, mount, act, typeInto } from './jsdomReactHarness';
import { freshDeviceStoreForTests } from './clientSessionTestSupport';

(global as any).sessionStorage = window.sessionStorage;
(global as any).localStorage = window.localStorage;
const WEB = path.join(__dirname, '..', 'apps', 'web');
const A = '4f62136c-30f9-478c-8318-3dbaffeb50b6' /* synthetic-user-a */;
const B = 'bd1e376c-c58e-421a-89b5-6874b55481ec' /* synthetic-user-b */;

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

// ------------------------------------------------------------- simulated network
const net = {
  user: A as string | null,
  deleteMode: 'ok' as 'ok' | 'unknown',
  probe: 'unanswered' as 'deleted' | 'not_deleted' | 'unanswered',
  posts: [] as string[],
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
(global as any).fetch = async (input: string, init: RequestInit = {}) => {
  const method = (init.method ?? 'GET').toUpperCase();
  const url = new URL(String(input), 'http://localhost/').pathname;
  if (method === 'GET' && url === '/api/auth/session') return json(net.user ? { user: { id: net.user } } : { user: null });
  if (method === 'POST') net.posts.push(url);
  if (method === 'POST' && url === '/api/users/delete-account') {
    const body = JSON.parse(String(init.body));
    if (body.confirm !== 'DELETE') return json({ code: 'confirmation_required' }, 400);
    net.user = null; // the deletion COMMITs: every session of A is gone
    if (net.deleteMode === 'unknown') return json({ code: 'deletion_status_unknown' }, 503);
    return json({ deleted: true });
  }
  if (method === 'POST' && url === '/api/account-deletion/status') {
    if (net.probe === 'unanswered') throw new TypeError('network');
    return json({ status: net.probe });
  }
  return json({ error: 'not found' }, 404);
};
(window as any).confirm = () => true;

const acct = require(path.join(WEB, 'lib', 'accountSession'));
const del = require(path.join(WEB, 'lib', 'accountDeletionClient'));
const { AccountDeleteScreen } = require(path.join(WEB, 'app', 'account', 'delete', 'AccountDeleteScreen'));

/*
 * The deletion and everything after it run OUTSIDE act(): act() queues React's work until its scope ends, which
 * would let the old screen record the outcome before the remount renders -- hiding exactly the race B9 is about.
 * Outside act(), as in the browser, the session store's change re-renders (and remounts) in a microtask, before the
 * promise chain of the deletion returns to the old screen.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 30) => { if ((global as any).IS_REACT_ACT_ENVIRONMENT) await act(async () => { await sleep(ms); }); else await sleep(ms); };
async function until(cond: () => boolean, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond() && Date.now() < end) await settle(20);
  return cond();
}
const actEnv = (on: boolean) => { (global as any).IS_REACT_ACT_ENVIRONMENT = on; };
function nativeClick(el: HTMLElement) {
  el.dispatchEvent(new (window as any).MouseEvent('click', { bubbles: true, cancelable: true }));
}
const text = (root: HTMLElement) => root.textContent ?? '';
const button = (root: HTMLElement, label: string) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function fresh(user: string | null) {
  acct.__resetAccountSessionForTests();
  del.__resetAccountDeletionForTests();
  await freshDeviceStoreForTests();
  sessionStorage.clear();
  localStorage.clear();
  net.user = user;
  net.deleteMode = 'ok';
  net.probe = 'unanswered';
  net.posts = [];
}

/** Mount the real page signed in as A, type DELETE and press the button; returns the mounted page. */
async function deleteFromScreen() {
  const h = await mount(React.createElement(AccountDeleteScreen));
  if (!(await until(() => !!h.container.querySelector('#delete-confirm')))) throw new Error('setup: the form for A never rendered: ' + text(h.container));
  // Mark the first mount's DOM: a remount replaces it.
  const firstMain = h.container.querySelector('main');
  await typeInto(h.container.querySelector('#delete-confirm') as HTMLInputElement, 'DELETE');
  await settle();
  actEnv(false);
  nativeClick(button(h.container, 'Permanently delete my account')!);
  return { h, firstMain };
}

async function main() {
  // R1 -- scenarios 16 / 18
  {
    await fresh(A);
    const { h, firstMain } = await deleteFromScreen();
    const shown = await until(() => /Account deleted/.test(text(h.container)) || /Sign in to delete your account/.test(text(h.container)));
    const t = text(h.container);
    check('R1 the delete request was sent once', net.posts.filter((p) => p === '/api/users/delete-account').length === 1, net.posts);
    check('R1 the screen was remounted for the signed-out account (the transition ended signed-out)', shown && acct.getVerifiedAccount() === null && h.container.querySelector('main') !== firstMain);
    check('R1 the remounted screen shows "Account deleted", the done copy and the retention line (not the sign-in screen)',
      /Account deleted/.test(t) && t.includes(del.DELETION_DONE_MESSAGE) && /encrypted backups/.test(t) && !/Sign in to delete your account/.test(t), t);
    check('R1 complete local cleanup shows no incomplete-cleanup notice', !/couldn.t be removed automatically/.test(t));
    await settle(100);
    check('R1 it stays on "Account deleted" (no later re-render back to sign-in)', /Account deleted/.test(text(h.container)));
    actEnv(true);
    await h.unmount();
  }

  // R2 -- scenario 17: local cleanup fails, storage refuses removals
  {
    await fresh(A);
    const proto = (window as any).Storage.prototype;
    const realRemove = proto.removeItem;
    proto.removeItem = function () { throw new DOMException('forced failure', 'SecurityError'); };
    try {
      const { h } = await deleteFromScreen();
      await until(() => /Account deleted|Sign in to delete|Checking your deletion/.test(text(h.container)));
      await settle(100);
      const t = text(h.container);
      check('R2 failed local cleanup: the remounted screen shows the confirmation and the incomplete-cleanup notice',
        /Account deleted/.test(t) && /couldn.t be removed automatically/.test(t) && !/Checking your deletion/.test(t) && !/Sign in to delete/.test(t), t);
      actEnv(true);
      await h.unmount();
    } finally {
      actEnv(true);
      proto.removeItem = realRemove;
    }
  }

  // R3 / R4 -- unknown outcome, then "Check again" (16U)
  {
    await fresh(A);
    net.deleteMode = 'unknown';
    net.probe = 'unanswered';
    const { h } = await deleteFromScreen();
    await until(() => /Checking your deletion|Account deleted/.test(text(h.container)), 8000);
    await settle(100);
    const t = text(h.container);
    check('R3 an unknown outcome shows "Checking your deletion" and never "Account deleted"', /Checking your deletion/.test(t) && !/Account deleted/.test(t), t);
    check('R3 the requestId is kept and no outcome is recorded', !!del.pendingDeletion(null) && del.deletionDone(null) === null);
    net.probe = 'deleted';
    nativeClick(button(h.container, 'Check again')!);
    await until(() => /Account deleted/.test(text(h.container)), 8000);
    await settle(100);
    const t2 = text(h.container);
    check('R4 "Check again" answered deleted shows "Account deleted" with the retention line', /Account deleted/.test(t2) && /encrypted backups/.test(t2), t2);
    check('R4 the requestId is cleared only now', del.pendingDeletion(null) === null);
    actEnv(true);
    await h.unmount();
  }

  // R5 -- the recorded outcome never reaches another signed-in account
  {
    await fresh(A);
    const { h } = await deleteFromScreen();
    await until(() => /Account deleted/.test(text(h.container)));
    actEnv(true);
    await h.unmount();
    check('R5 setup: the outcome is recorded for A', del.deletionDone(null)?.owner === A);
    // B signs in on this tab (a fresh page for B).
    acct.__resetAccountSessionForTests();
    net.user = B;
    const hb = await mount(React.createElement(AccountDeleteScreen));
    await until(() => /Delete your account|Account deleted/.test(text(hb.container)));
    const tb = text(hb.container);
    check('R5 B signed in on the same tab sees the delete form for B, never "Account deleted" for A', /Delete your account/.test(tb) && !/Account deleted/.test(tb), tb);
    check('R5 the recorded outcome was dropped', del.deletionDone(null) === null && sessionStorage.getItem(del.DELETION_DONE_KEY) === null);
    actEnv(true);
    await hb.unmount();
  }

  // R6 -- expiry, and clearing under storage that refuses removals
  {
    await fresh(null);
    sessionStorage.setItem(del.DELETION_DONE_KEY, JSON.stringify({ owner: A, incomplete: false, at: Date.now() - del.DELETION_DONE_TTL_MS - 1000 }));
    const h = await mount(React.createElement(AccountDeleteScreen));
    await until(() => /Sign in to delete your account|Account deleted/.test(text(h.container)));
    const t = text(h.container);
    check('R6 an expired outcome is not shown: a later signed-out visit gets the ordinary sign-in path', /Sign in to delete your account/.test(t) && !/Account deleted/.test(t), t);
    check('R6 the expired outcome was dropped', !sessionStorage.getItem(del.DELETION_DONE_KEY));
    await h.unmount();

    await fresh(null);
    sessionStorage.setItem(del.DELETION_DONE_KEY, JSON.stringify({ owner: A, incomplete: true, at: Date.now() }));
    check('R6 setup: a fresh outcome is shown to the signed-out tab', del.deletionDone(null)?.owner === A);
    const proto = (window as any).Storage.prototype;
    const realRemove = proto.removeItem;
    proto.removeItem = function () { throw new DOMException('forced failure', 'SecurityError'); };
    try {
      del.clearDeletionDone();
    } finally {
      proto.removeItem = realRemove;
    }
    check('R6 "Go to Aura" clears it even when storage refuses removals', del.deletionDone(null) === null);
  }

  // ---------------------------------------------------------------- B10: pending deletion owner binding
  /** A new page load in this tab for `user`: a fresh session, the tab's sessionStorage kept. */
  const reload = (user: string | null) => { acct.__resetAccountSessionForTests(); del.__resetAccountDeletionForTests(); net.user = user; net.posts = []; };
  const rawPending = () => sessionStorage.getItem(del.PENDING_DELETION_KEY);
  const pageFor = async (user: string | null, ready: RegExp) => {
    reload(user);
    actEnv(true);
    const h = await mount(React.createElement(AccountDeleteScreen));
    await until(() => ready.test(text(h.container)), 8000);
    return h;
  };

  // P1 -- A's outcome unknown, then B signs in on the same tab
  let aRecord: string | null = null;
  {
    await fresh(A);
    net.deleteMode = 'unknown';
    const { h } = await deleteFromScreen();
    await until(() => /Checking your deletion/.test(text(h.container)), 8000);
    actEnv(true);
    await h.unmount();
    aRecord = rawPending();
    check('P1 setup: A\'s requestId is kept', del.pendingDeletion(A)?.owner === A && !!aRecord);
    net.deleteMode = 'ok';
    const hb = await pageFor(B, /Delete your account|Checking your deletion|Account deleted/);
    const tb = text(hb.container);
    check('P1 B sees B\'s normal delete form, not A\'s "Checking your deletion"', /Delete your account/.test(tb) && !!hb.container.querySelector('#delete-confirm') && !/Checking your deletion|Account deleted/.test(tb), tb);
    check('P1 nothing was sent and A\'s record is unchanged', net.posts.length === 0 && rawPending() === aRecord && del.pendingDeletion(B) === null);

    // P2 -- B deletes B's own account
    await typeInto(hb.container.querySelector('#delete-confirm') as HTMLInputElement, 'DELETE');
    await settle();
    actEnv(false);
    nativeClick(button(hb.container, 'Permanently delete my account')!);
    await until(() => /Account deleted|Sign in to delete/.test(text(hb.container)), 8000);
    await settle(100);
    const t2 = text(hb.container);
    check('P2 B\'s confirmed deletion shows "Account deleted" for B', /Account deleted/.test(t2) && del.deletionDone(null)?.owner === B, t2);
    check('P2 A\'s record is still unchanged after B\'s deletion', rawPending() === aRecord && del.pendingDeletion(A)?.owner === A);
    actEnv(true);
    await hb.unmount();
    del.clearDeletionDone(); // B pressed "Go to Aura"
  }

  // P3 -- A signs in again and recovers A's outcome
  {
    const ha = await pageFor(A, /Checking your deletion|Delete your account|Account deleted/);
    const ta = text(ha.container);
    check('P3 A signed in again sees A\'s "Checking your deletion"', /Checking your deletion/.test(ta) && !/Account deleted/.test(ta), ta);
    net.probe = 'deleted';
    actEnv(false);
    nativeClick(button(ha.container, 'Check again')!);
    await until(() => /Account deleted/.test(text(ha.container)), 8000);
    await settle(100);
    const t3 = text(ha.container);
    check('P3 "Check again" answered deleted recovers A\'s outcome', /Account deleted/.test(t3) && /encrypted backups/.test(t3), t3);
    check('P3 A\'s requestId is cleared only now', rawPending() === null && del.pendingDeletion(null) === null);
    actEnv(true);
    await ha.unmount();
  }

  // P4 -- signed out, A's "Check again" resolves while another tab signed B in
  {
    await fresh(A);
    net.deleteMode = 'unknown';
    const { h } = await deleteFromScreen();
    await until(() => /Checking your deletion/.test(text(h.container)), 8000);
    actEnv(true);
    await h.unmount();
    const hs = await pageFor(null, /Checking your deletion|Sign in to delete/);
    check('P4 setup: signed out, the tab offers A\'s "Check again" (16U)', /Checking your deletion/.test(text(hs.container)), text(hs.container));
    net.probe = 'deleted';
    net.user = B; // another tab signed B in meanwhile
    actEnv(false);
    nativeClick(button(hs.container, 'Check again')!);
    await until(() => /Account deleted|Delete your account/.test(text(hs.container)) && acct.getVerifiedAccount() === B, 8000);
    await settle(150);
    const t4 = text(hs.container);
    check('P4 the tab now verified as B shows B\'s form, never A\'s confirmation or cleanup notice',
      acct.getVerifiedAccount() === B && /Delete your account/.test(t4) && !/Account deleted|couldn.t be removed automatically/.test(t4), t4);
    check('P4 A\'s outcome was resolved (record cleared) and not left for B', rawPending() === null && del.deletionDone(B) === null);
    actEnv(true);
    await hs.unmount();
  }

  // P5 -- "Check again" while B is verified never touches A's record
  {
    await fresh(B);
    sessionStorage.setItem(del.PENDING_DELETION_KEY, JSON.stringify([{ owner: A, requestId: 'synthetic-request-a' }]));
    const before = rawPending();
    await acct.ensureVerifiedAccount();
    check('P5 setup: B is verified', acct.getVerifiedAccount() === B);
    net.probe = 'deleted';
    const r = await del.checkPendingDeletion({ fetch: (i: any, n: any) => (global as any).fetch(i, n), confirm: () => true });
    check('P5 B\'s "Check again" finds nothing of B\'s: no probe, no outcome, A\'s record unchanged',
      r.outcome === 'no_pending' && net.posts.length === 0 && rawPending() === before && del.deletionDone(null) === null, { r, posts: net.posts });
  }

  // P6 -- a record written before B10 (single object)
  {
    await fresh(B);
    const legacy = JSON.stringify({ owner: A, requestId: 'synthetic-request-a' });
    sessionStorage.setItem(del.PENDING_DELETION_KEY, legacy);
    const hb = await pageFor(B, /Delete your account|Checking your deletion/);
    check('P6 B does not see A\'s pre-B10 record, and it is not rewritten', /Delete your account/.test(text(hb.container)) && rawPending() === legacy, text(hb.container));
    await hb.unmount();
    const ha = await pageFor(A, /Delete your account|Checking your deletion/);
    check('P6 A still sees A\'s pre-B10 record', /Checking your deletion/.test(text(ha.container)) && del.pendingDeletion(A)?.requestId === 'synthetic-request-a', text(ha.container));
    await ha.unmount();
  }

  console.log(allPassed ? '\nALL B9/B10 DELETION REMOUNT CHECKS PASSED' : '\nSome B9/B10 deletion remount checks FAILED.');
  process.exit(allPassed ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
