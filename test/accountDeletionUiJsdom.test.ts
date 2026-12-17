/**
 * AURA-ACCOUNT-01-I1 (acceptance test 10, jsdom) -- the deletion screens.
 *   U1  You -> Settings: "Delete account" sits below Sign out and opens /account/delete (D1).
 *   U2  /account/delete: the button stays disabled until DELETE is typed exactly (D2),
 *       and reads "Permanently delete my account"; Export is offered.
 *   U3  a proven deletion shows the done screen (3.8 copy + retention + re-registration line),
 *       it survives the remount the end of the transition causes, and never reaches another account
 *       (the real transition's remount: test/accountDeletionRemountJsdom.test.ts, B9).
 *   U4  reauth_required -> the sign-in path, with the 10-minute explanation (D3).
 *   U5  unknown -> "Check again"; a lost requestId routes to /delete-account (R1).
 *   U6  signed out -> the sign-in path and the /delete-account link.
 *   U7  /delete-account (public): states what is deleted / retained and the steps; a
 *       verified "no account" answer shows the no-account message (R2).
 * The transition itself is tested in test/accountDeletionClient.test.ts; here it is replaced.
 */
import * as path from 'path';
import { React, mount, click, act, typeInto } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

verifyClientSessionForTests();
// CI runs Node 24, which has no global Web Storage: the components' bare `sessionStorage` is jsdom's window one.
(global as any).sessionStorage = window.sessionStorage;
const WEB = path.join(__dirname, '..', 'apps', 'web');

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

// --- replace the transition module (the screen's only dependency on it) -------------
const clientPath = require.resolve(path.join(WEB, 'lib', 'accountDeletionClient'));
const real = require(clientPath);
const fake = {
  next: { outcome: 'deleted', localCleanup: 'complete' } as Record<string, unknown>,
  check: { outcome: 'no_pending' } as Record<string, unknown>,
  pending: null as null | { owner: string; requestId: string },
  calls: 0,
};
require.cache[clientPath]!.exports = {
  ...real,
  // B9: the real transition records a confirmed outcome (owner-bound) BEFORE it ends signed out; the fake does the
  // same so U3's remount finds it. The real transition and its real remount: test/accountDeletionRemountJsdom.test.ts.
  performAccountDeletion: async () => {
    fake.calls += 1;
    if (fake.next.outcome === 'deleted') sessionStorage.setItem(real.DELETION_DONE_KEY, JSON.stringify({ owner: 'synthetic-test-user', incomplete: fake.next.localCleanup === 'incomplete', at: Date.now() }));
    return fake.next;
  },
  checkPendingDeletion: async () => fake.check,
  pendingDeletion: () => fake.pending,
};
const signInPath = require.resolve(path.join(WEB, 'lib', 'signInCode'));
const realSignIn = require(signInPath);
const signInFake = { verify: { kind: 'NO_ACCOUNT', message: realSignIn.NO_ACCOUNT_TO_DELETE_MESSAGE } as Record<string, unknown> };
require.cache[signInPath]!.exports = {
  ...realSignIn,
  requestSignInCode: async () => ({ kind: 'SENT', devLoginCode: null, devLoginUrl: null }),
  verifySignInCode: async () => signInFake.verify,
};

const { AccountDeleteClient } = require(path.join(WEB, 'app', 'account', 'delete', 'AccountDeleteClient'));
const { DeleteAccountPublicClient } = require(path.join(WEB, 'app', 'delete-account', 'DeleteAccountPublicClient'));
const assigned: string[] = [];
const navigate = (u: string) => { assigned.push(u); };
(window as any).confirm = () => true;

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const text = (root: HTMLElement) => root.textContent ?? '';
const button = (root: HTMLElement, label: string) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function main() {
  // U1 -- source check of the You screen entry point (rendering YouView is covered by its own suites).
  {
    const fs = require('fs');
    const you = fs.readFileSync(path.join(WEB, 'components', 'YouView.tsx'), 'utf8');
    const signOutAt = you.indexOf("'Sign out'");
    const deleteAt = you.indexOf('href="/account/delete"');
    check('U1 You: "Delete account" opens /account/delete and sits below Sign out', signOutAt > 0 && deleteAt > signOutAt && /Delete account\s*<\/a>/.test(you));
  }

  // U2 / U3
  {
    sessionStorage.clear();
    const h = await mount(React.createElement(AccountDeleteClient, { account: 'synthetic-test-user', navigate }));
    await settle();
    const go = () => button(h.container, 'Permanently delete my account');
    check('U2 the final button reads "Permanently delete my account" and is disabled before typing', !!go() && go()!.disabled === true);
    check('U2 Export is offered before deletion', !!button(h.container, 'Export your data'));
    const input = h.container.querySelector('#delete-confirm') as HTMLInputElement;
    await typeInto(input, 'delete');
    await settle();
    check('U2 a near-miss ("delete") keeps it disabled', go()!.disabled === true);
    await typeInto(input, 'DELETE');
    await settle();
    check('U2 typing DELETE enables it', go()!.disabled === false);
    await click(go()!);
    await settle();
    const t = text(h.container);
    check('U3 a proven deletion shows the done screen with the 3.8 copy, the retention line and the re-registration line', fake.calls === 1 && /Your Aura account and its data have been deleted\. You've been signed out\./.test(t) && /encrypted backups/.test(t) && /creates a new, empty account/.test(t));
    await h.unmount();
    const again = await mount(React.createElement(AccountDeleteClient, { account: null, navigate }));
    await settle();
    check('U3 the done screen survives the remount after the account becomes signed out', /Account deleted/.test(text(again.container)));
    await again.unmount();
    const other = await mount(React.createElement(AccountDeleteClient, { account: 'synthetic-other-user', navigate }));
    await settle();
    check('U3 another signed-in account never sees the recorded outcome (and it is dropped)', /Delete your account/.test(text(other.container)) && !/Account deleted/.test(text(other.container)) && sessionStorage.getItem(real.DELETION_DONE_KEY) === null);
    await other.unmount();
  }

  // U4
  {
    sessionStorage.clear();
    fake.next = { outcome: 'reauth_required' };
    const h = await mount(React.createElement(AccountDeleteClient, { account: 'synthetic-test-user', navigate }));
    await settle();
    await typeInto(h.container.querySelector('#delete-confirm') as HTMLInputElement, 'DELETE');
    await settle();
    await click(button(h.container, 'Permanently delete my account')!);
    await settle();
    check('U4 reauth_required shows "Sign in again to continue" with the 10-minute reason, via /delete-account (intent=delete), with no account-creating sign-in form', /Sign in again to continue/.test(text(h.container)) && /last 10 minutes/.test(text(h.container)) && !!h.container.querySelector('a[href="/delete-account"]') && !h.container.querySelector('input'));
    await h.unmount();
  }

  // U5
  {
    sessionStorage.clear();
    fake.pending = { owner: 'synthetic-test-user', requestId: 'x' };
    fake.check = { outcome: 'no_pending' };
    const h = await mount(React.createElement(AccountDeleteClient, { account: 'synthetic-test-user', navigate }));
    await settle();
    check('U5 an unknown outcome on this tab shows "Check again"', !!button(h.container, 'Check again') && /couldn't confirm yet/.test(text(h.container)));
    await click(button(h.container, 'Check again')!);
    await settle();
    check('U5 with no kept requestId, "Check again" routes to /delete-account', assigned.includes('/delete-account'));
    fake.pending = null;
    await h.unmount();
  }

  // U6
  {
    sessionStorage.clear();
    const h = await mount(React.createElement(AccountDeleteClient, { account: null, navigate }));
    await settle();
    const link = h.container.querySelector('a[href="/delete-account"]');
    check('U6 signed out: no account-creating sign-in form, only the /delete-account path (intent=delete never creates an account)', /Sign in to delete your account/.test(text(h.container)) && !!link && !h.container.querySelector('input'));
    await h.unmount();
  }

  // U7
  {
    const h = await mount(React.createElement(DeleteAccountPublicClient, { navigate }));
    await settle();
    const t = text(h.container);
    check('U7 /delete-account states what is deleted, what may remain and the steps, and offers a fallback contact', /What is deleted/.test(t) && /What may remain/.test(t) && /Steps/.test(t) && /Can't use your email\?/.test(t));
    await typeInto(h.container.querySelector('#delete-email') as HTMLInputElement, 'ghost@example.test');
    await click(button(h.container, 'Send code')!);
    await settle();
    await typeInto(h.container.querySelector('#delete-code') as HTMLInputElement, '123456');
    await click(button(h.container, 'Continue')!);
    await settle();
    check('U7 a verified "no account" answer shows the no-account message (nothing created)', /No Aura account uses this email address\. There is nothing to delete\./.test(text(h.container)));
    await h.unmount();
  }

  console.log(allPassed ? '\nALL ACCOUNT-01-I1 UI CHECKS PASSED' : '\nSome ACCOUNT-01-I1 UI checks FAILED.');
  process.exit(allPassed ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
