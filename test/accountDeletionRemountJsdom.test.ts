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
    check('R3 the requestId is kept and no outcome is recorded', !!del.pendingDeletion() && del.deletionDone(null) === null);
    net.probe = 'deleted';
    nativeClick(button(h.container, 'Check again')!);
    await until(() => /Account deleted/.test(text(h.container)), 8000);
    await settle(100);
    const t2 = text(h.container);
    check('R4 "Check again" answered deleted shows "Account deleted" with the retention line', /Account deleted/.test(t2) && /encrypted backups/.test(t2), t2);
    check('R4 the requestId is cleared only now', del.pendingDeletion() === null);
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

  console.log(allPassed ? '\nALL B9 DELETION REMOUNT CHECKS PASSED' : '\nSome B9 deletion remount checks FAILED.');
  process.exit(allPassed ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
