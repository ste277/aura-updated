/**
 * AURA-ANDROID-REL-04 IR-01 / IR-03 (R2) -- account-bound plan creation and
 * mutations through the REAL client callers, plus the REAL mounted /find
 * sign-in-and-save flow, against the in-process routes and middleware of
 * rel04AccountIsolationHarness (synthetic accounts A and B).
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04BoundWritesJsdom.test.ts
 *
 * POST /api/plans persistence here is the harness `planStore`, which runs the
 * REAL refuseUnboundWrite -> session -> refuseAccountMismatch sequence before
 * storing (the real route's ordering and zero-db-call refusals are asserted in
 * rel04AccountIsolation SB5). Deterministic simulation, one process.
 *
 * 39314-R1 (M-39314-1): on every combined AUTH+Android candidate since 39309 this suite printed FAIL for P7-P10 and
 * F4b and then exited 0 without its summary (an awaited save never happened, the event loop drained), so F5-F7 never
 * ran. Corrections:
 *   - P7-P10 assert the same invariants on the request layer the app uses since 39309 (lib/apiTransport.ts; the global
 *     window.fetch wrapper was retired by design), plus server refusal of raw unstated requests (P9r, P10r). Mapping:
 *       P7  raw window.fetch states A        -> P7  apiFetch states A
 *       P8  sign-out aborts in-flight write  -> P8a account-bound write (boundFetch): aborted BEFORE the logout
 *           before the logout                   P8b ambient transport write: fenced -- outcome UNCONFIRMED, never
 *                                                    retried, nothing sent during the sign-out, one bound logout
 *       P9  raw mutation refused during      -> P9  apiFetch refused client-side ('transition', never sent)
 *           another tab's sign-out              P9r raw unstated mutation refused by the server (503)
 *       P10 raw read after unrecognized      -> P10 apiFetch read: attested 409, re-verify (now B)
 *           cookie change refused               P10r raw unstated read refused by the server (503)
 *   - F4b/F5-F7 failed because of a RUNTIME defect, now fixed: a guest's own code sign-in on /find was always
 *     refused ("Another sign-in happened ... Nothing was saved") -- (1) lib/sessionStore.ts kept the signed-out
 *     generation when the sign-in transition passed through `unverified`, and (2) GuestFindClient treated that
 *     transient `unverified` as "no answer yet" and did not count its own sign-in. F0 is the plain happy path.
 *   - Execution integrity (test/suiteIntegrity.ts): every declared case must run, a drained event loop / timeout /
 *     unhandled rejection fails, and CI (test/runCompleteSuite.sh) requires the completion sentinel and summary.
 */
import { React, mount, flush, act, click, typeInto } from './jsdomReactHarness';
import { Device, addUser, check as harnessCheck, finish, planStore, plansOf, registerCurrentModulesAsTab, routes, storage, store } from './rel04AccountIsolationHarness';
import { guardSuite } from './suiteIntegrity';

const I = guardSuite('rel04BoundWritesJsdom', ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8b', 'P8a', 'P9', 'P9r', 'P10', 'P10r', 'F0', 'F4', 'F4b', 'F4c', 'F5', 'F6', 'F7']);
/** Every check is attributed to the case named by its label's first word (each declared case needs >= 1 check). */
const check = (label: string, ok: boolean) => { I.checked(label); harnessCheck(label, ok); };

const A = '4f62136c-30f9-478c-8318-3dbaffeb50b6' /* synthetic-user-a */;
const B = 'bd1e376c-c58e-421a-89b5-6874b55481ec' /* synthetic-user-b */;
addUser(A, 'alicesynth@example.invalid');
addUser(B, 'bobsynth@example.invalid');
routes['POST /api/plans'] = planStore.handler;

const dev = new Device();
const later = new Date(Date.now() + 3 * 3600_000);
const candidate = {
  start: later.toISOString(), end: new Date(later.getTime() + 3600_000).toISOString(), score: 8, label: 'VERY_GOOD', muhurtaScore: 5, reasons: [],
  metadata: { windowType: 'NEUTRAL', windowLabel: 'Steady', activityType: 'Workout', dateLabel: 'Today' },
};
dev.extra['/api/guest/timing-search'] = () => ({ candidates: [candidate] });
dev.extra['/api/guest/state'] = () => ({ token: 'guest-token-1' });
dev.extra['/api/auth/request-link'] = () => ({ sent: true });
(global as any).fetch = dev.fetch;
(window as any).fetch = dev.fetch;
(window as any).confirm = () => true;
(window as any).alert = () => {};

const acct = require('../apps/web/lib/accountSession');
const bf = require('../apps/web/lib/accountBoundFetch');
const { performSignOut } = require('../apps/web/lib/signOut');
const { apiFetch } = require('../apps/web/lib/apiTransport');
const { sessionStore } = require('../apps/web/lib/sessionStore');
const { saveUpcomingPlanFromCandidate, PlanOverlapSaveError } = require('../apps/web/components/PlanWithAuraView');
const { GuestFindClient } = require('../apps/web/app/find/GuestFindClient'); // installs the account-bound fetch wrapper
registerCurrentModulesAsTab('this-tab');

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await flush(); };
const text = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ');
const btn = (el: HTMLElement, re: RegExp) => [...el.querySelectorAll('button')].find((b) => re.test((b.textContent ?? '').trim())) as HTMLButtonElement | undefined;
const postsTo = (path: string) => dev.calls.filter((c) => c.key === `POST ${path}`);
async function verifyAs(user: string) { dev.signIn(user); await act(async () => { await acct.fetchVerifiedSession(); }); }

async function main() {
  // ---------------------------------------------------------------- P1-P4 plan creation through the shared helper
  I.ran('P1');
  await verifyAs(A);
  const bindingA = acct.captureAccountBinding();
  const ok = await saveUpcomingPlanFromCandidate(candidate, 60, { binding: bindingA });
  check('P1 ordinary plan creation, bound to A at the action -> stored for A, request stated A', ok && plansOf(A).length === 1 && postsTo('/api/plans').slice(-1)[0]?.expected === A);

  // Delayed confirmation after a RECOGNIZED switch: the client refuses to send.
  I.ran('P2');
  const delayed = acct.captureAccountBinding();
  await verifyAs(B);
  const before = postsTo('/api/plans').length;
  let refused = '';
  try { await saveUpcomingPlanFromCandidate(candidate, 60, { binding: delayed }); } catch (e: any) { refused = e?.reason; }
  check('P2 delayed plan confirmation bound to A after a recognized switch to B: refused, nothing sent, nothing for B', refused === 'stale' && postsTo('/api/plans').length === before && plansOf(B).length === 0);

  // Overlap override after an UNRECOGNIZED switch: the stored binding is reused; the server refuses.
  I.ran('P3');
  await verifyAs(A);
  planStore.overlapNext = true;
  let overlap: any = null;
  try { await saveUpcomingPlanFromCandidate(candidate, 60, { overlapPolicy: 'REJECT_ACTIVE_OVERLAP' }); } catch (e) { overlap = e; }
  check('P3 overlap refusal carries the binding of the original action (A)', overlap instanceof PlanOverlapSaveError && overlap.binding?.account === A);
  I.ran('P4');
  dev.signIn(B); // another tab signed in as B; this tab has not heard yet
  let overrideErr: any = null;
  try { await saveUpcomingPlanFromCandidate(candidate, 60, { overlapPolicy: 'ALLOW', binding: overlap.binding }); } catch (e) { overrideErr = e; }
  check('P4 "Save anyway" re-sent with A\'s binding under B\'s cookie -> refused by the server (409), nothing for B', overrideErr && postsTo('/api/plans').slice(-1)[0]?.status === 409 && plansOf(B).length === 0);
  await settle(2);
  // R24 (F3; rule agreed with AUTH #407): the ATTESTED 409 triggers the designated session check (not a direct
  // invalidation); the session check alone switches the account -- here to B, whose session this device now holds.
  I.ran('P5');
  check('P5 the attested 409 account_mismatch answer makes this tab re-verify through the session check (now B)', acct.getVerifiedAccount() === B);

  // ---------------------------------------------------------------- P6 unbound plan creation
  I.ran('P6');
  await verifyAs(A);
  const raw = await dev.fetch('/api/plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'old client' }) });
  check('P6 plan creation without an account binding (out-of-date client) -> 503 upgrade, nothing stored', raw.status === 503 && plansOf(A).length === 1);

  // ---------------------------------------------------------------- P7-P10 existing mutations and reads (39314-R1)
  // 39309 retired the global window.fetch wrapper: the ONE account-scoped request layer is lib/apiTransport.ts
  // (`apiFetch`, used by PlanWithAuraView's skip via classifyFetchWrite, PastActivityModal, Home). The same invariants
  // are asserted on that path; each "r" case asserts what a raw, unstated window.fetch now gets: the server refuses
  // it (503 client_upgrade_required) and changes nothing (the client inventory of raw requests is AuthConvergence C11).
  I.ran('P7');
  const gate = dev.hold('POST', '/api/plans/p-1/skip', 'before');
  const mutation = apiFetch('/api/plans/p-1/skip', { method: 'POST' }).then(() => 'response', (e: any) => String(e?.name ?? e));
  await gate.arrived;
  check('P7 an existing plan mutation (the transport path) states the account (A)', postsTo('/api/plans/p-1/skip').slice(-1)[0]?.expected === A);

  // P8b -- sign-out while that AMBIENT transport write is in flight. AUTH contract (lib/sessionStore.ts): the write is
  // fenced, not cancelled before the logout -- its outcome is held during the sign-out and becomes UNCONFIRMED when the
  // session ends (the server may have committed it, for A only: it carries A's cookie and states A). Nothing new is sent
  // during the sign-out; nothing is retried; the logout is ONE account-bound attempt.
  I.ran('P8b');
  let signOutDone = false;
  const logoutsBefore = postsTo('/api/auth/logout').length;
  const so = performSignOut({ fetch: dev.fetch, confirm: () => true }).then((r: any) => { signOutDone = true; return r; });
  await settle(2);
  const lateWrite = apiFetch('/api/habits/h-2/complete', { method: 'POST' }).then(() => 'response', (e: any) => `${e?.name}:${e?.reason ?? ''}`);
  await settle(4);
  gate.release();
  const r = await so;
  const mutationOutcome = await mutation;
  const lateOutcome = await lateWrite;
  const logouts = postsTo('/api/auth/logout').slice(logoutsBefore);
  check('P8b sign-out with an ambient write in flight: ONE logout, stating A', logouts.length === 1 && logouts[0].expected === A);
  check('P8b the in-flight write is reported UNCONFIRMED (never a success), sent exactly once, never retried', mutationOutcome === 'SessionOutcomeUnconfirmedError' && postsTo('/api/plans/p-1/skip').length === 1);
  check('P8b the in-flight write was processed for NO account (fenced and aborted before the server handled it)', postsTo('/api/plans/p-1/skip').every((c) => !c.processed));
  check('P8b a write issued DURING the sign-out is never sent', lateOutcome.startsWith('SessionNotDispatchedError') && postsTo('/api/habits/h-2/complete').length === 0);
  check('P8 then signs out', signOutDone && r.outcome === 'signed-out');

  // P8a -- the ORIGINAL ordering, for account-bound work (boundFetch / runActivityOperation: the save helpers): the
  // sign-out first aborts the in-flight write, and only then sends the logout.
  I.ran('P8a');
  await verifyAs(A);
  const bindA8 = acct.captureAccountBinding();
  const gateW = dev.hold('POST', '/api/plans/p-2/skip', 'before');
  const bound = bf.boundFetch(bindA8, '/api/plans/p-2/skip', { method: 'POST' }).then(() => 'response', (e: any) => String(e?.name ?? e));
  await gateW.arrived;
  const gateL = dev.hold('POST', '/api/auth/logout', 'before');
  const so8 = performSignOut({ fetch: dev.fetch, confirm: () => true });
  await gateL.arrived;
  const writeAtLogout = dev.calls.find((c) => c.key === 'POST /api/plans/p-2/skip')?.status;
  gateL.release();
  const r8 = await so8;
  gateW.release();
  const boundOutcome = await bound;
  check('P8a sign-out first ABORTS the in-flight account-bound write, then sends the logout', writeAtLogout === 'aborted');
  check('P8a the aborted write is not reported as saved, was sent once and processed for nobody; sign-out completes', boundOutcome !== 'response' && postsTo('/api/plans/p-2/skip').length === 1 && postsTo('/api/plans/p-2/skip').every((c) => !c.processed) && r8.outcome === 'signed-out');

  I.ran('P9');
  await verifyAs(A);
  storage.setItem('aura_auth_transition_v2', JSON.stringify({ kind: 'signing-out', tx: 'x', tab: 'other-tab', at: Date.now() }));
  let blocked = '';
  try { await apiFetch('/api/habits/h-1/complete', { method: 'POST' }); } catch (e: any) { blocked = e?.reason; }
  check('P9 during another tab\'s sign-out, existing mutations are refused client-side (never sent)', blocked === 'transition' && postsTo('/api/habits/h-1/complete').length === 0);
  I.ran('P9r');
  const raw9 = await window.fetch('/api/habits/h-1/complete', { method: 'POST' });
  check('P9r a raw unstated mutation (no transport) is refused by the server (503 upgrade) and changes nothing', raw9.status === 503 && (await raw9.json()).code === 'client_upgrade_required');
  storage.removeItem('aura_auth_transition_v2'); // the other tab's transition ended -> this tab re-verifies

  I.ran('P10');
  await verifyAs(A);
  dev.signIn(B); // unrecognized cookie change: this tab still believes A
  const read = await apiFetch('/api/habit-logs');
  const readBody = await read.text().catch(() => '');
  await settle(2);
  check('P10 an account-sensitive read after an unrecognized cookie change is refused (attested 409, no B data) and the tab re-verifies through the session check (now B)', read.status === 409 && !readBody.includes(B) && acct.getVerifiedAccount() === B);
  I.ran('P10r');
  const raw10 = await window.fetch('/api/habit-logs');
  check('P10r a raw unstated read (no transport) is refused by the server (503 upgrade): no account data', raw10.status === 503 && (await raw10.json()).code === 'client_upgrade_required');

  // ---------------------------------------------------------------- F4 mounted /find: competing sign-in during verification
  dev.cookie = null;
  await act(async () => { await acct.fetchVerifiedSession(); });
  dev.verifyAs['alicesynth@example.invalid'] = A;
  async function driveToCode(): Promise<HTMLElement> {
    const h = await mount(React.createElement(GuestFindClient, { initialSource: 'DIRECT', initialRestoreToken: null }));
    await settle();
    const c = h.container as HTMLElement;
    await click(btn(c, /Workout/)!); await settle(3);
    await click(btn(c, /^Continue$/)!); await settle(3);
    await click(btn(c, /Find my moment/)!); await settle(6);
    await click(btn(c, /Save this moment/)!); await settle(3);
    await typeInto(c.querySelector('input[type=email]') as HTMLInputElement, 'alicesynth@example.invalid');
    await act(async () => { (c.querySelector('form') as HTMLFormElement).dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
    await settle(6);
    await typeInto(c.querySelector('input[placeholder="123456"]') as HTMLInputElement, '123456');
    (driveToCode as any).unmount = h.unmount;
    return c;
  }
  const submitCode = async (c: HTMLElement) => act(async () => { (c.querySelector('form') as HTMLFormElement).dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });

  // ---------------------------------------------------------------- F0 (39314-R1) the plain guest sign-in and save
  {
    I.ran('F0');
    const c = await driveToCode();
    const plansA = plansOf(A).length;
    const posts = postsTo('/api/plans').length;
    await submitCode(c); await settle(8);
    check('F0 a guest\'s own code sign-in on /find saves the moment for that account (one save, stating A)', postsTo('/api/plans').length === posts + 1 && postsTo('/api/plans').slice(-1)[0]?.expected === A && plansOf(A).length === plansA + 1 && plansOf(B).length === 0);
    check('F0 the page confirms the save and does not claim another sign-in happened', /is saved/.test(text(c)) && !/Another sign-in happened/.test(text(c)));
    await (driveToCode as any).unmount();
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
  }

  {
    I.ran('F4');
    const c = await driveToCode();
    check('F4 precondition: /find reached the code step as a guest', /6-digit sign-in code/.test(text(c)));
    const plansBefore = store.plans.length;
    const planPostsBefore = postsTo('/api/plans').length;
    // verify-code signs in A (its Set-Cookie applied); a competing sign-in as B
    // lands right after it, before the confirming session read is sent.
    const gateV = dev.hold('POST', '/api/auth/verify-code', 'after');
    const submit = submitCode(c);
    await gateV.arrived;
    dev.signIn(B);
    gateV.release();
    await submit; await settle(6);
    check('F4 competing sign-in after verification: not confirmed and the user is told', /confirm which account|Another sign-in/i.test(text(c)));
    check('F4 no plan request sent at all, nothing stored', postsTo('/api/plans').length === planPostsBefore && store.plans.length === plansBefore);
    await (driveToCode as any).unmount();
  }
  {
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    I.ran('F4b');
    const c = await driveToCode();
    const plansBefore = store.plans.length;
    // The competing sign-in lands after the confirming read was SENT (it saw A):
    // the save goes out bound to A and the server refuses it under B.
    const gateS = dev.hold('GET', '/api/auth/session', 'before');
    const submit = submitCode(c);
    await gateS.arrived;
    dev.signIn(B);
    gateS.release();
    await submit; await settle(6);
    check('F4b competing sign-in after the confirming read: the A-bound save is refused by the server (409); nothing stored', postsTo('/api/plans').slice(-1)[0]?.status === 409 && store.plans.length === plansBefore && plansOf(B).length === 0);
    check('F4b and the page does not claim success', !/is saved/.test(text(c)));
    await (driveToCode as any).unmount();
  }

  // ---------------------------------------------------------------- F4c (39314-R1) exactly ONE account change: the page's own
  // Right after this page's own sign-in is confirmed, another tab signs out and back in as A (a replacement session for
  // the same account): more than one account change during the code step. The page must not save under either -- it cannot
  // tell which session its save would land in. (Negative control for GuestFindClient's "exactly one change" rule.)
  {
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    I.ran('F4c');
    const c = await driveToCode();
    const posts = postsTo('/api/plans').length;
    const plansBefore = store.plans.length;
    let armed = true;
    const off = sessionStore.subscribe(() => {
      // its own turn (a microtask -- still before the page's continuation captures its binding), as a real change would
      if (armed && sessionStore.lifecycle === 'active' && sessionStore.account === A) { armed = false; queueMicrotask(() => { sessionStore.confirmSignedOut(); sessionStore.confirmSignedIn({ account: A, ref: 'replacement-session' }); }); }
    });
    await submitCode(c); await settle(8);
    off();
    check('F4c more than one account change during the code step (another tab signed out and back in as A): nothing is sent or stored, the user is told', !armed && postsTo('/api/plans').length === posts && store.plans.length === plansBefore && /Another sign-in happened/.test(text(c)));
    await (driveToCode as any).unmount();
  }

  // ---------------------------------------------------------------- F5 mounted /find: late save completion after an account change
  {
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    I.ran('F5');
    const c = await driveToCode();
    const gateP = dev.hold('POST', '/api/plans', 'after'); // stored for A, answer delayed
    const submit = submitCode(c);
    await gateP.arrived;
    check('F5 the save request stated the account the code verified (A)', postsTo('/api/plans').slice(-1)[0]?.expected === A);
    // Another tab signs in as B and announces it.
    dev.signIn(B);
    await act(async () => { acct.__deliverStorageEventForTests({ key: 'aura_account_announce_v2', newValue: JSON.stringify({ account: B, tab: 'other-tab', at: Date.now() }) }); });
    await settle(4);
    gateP.release();
    await submit; await settle(8);
    check('F5 the late completion is not shown in the new context (no "is saved", flow reset)', !/is saved/.test(text(c)));
    check('F5 the plan exists for A only (the server bound it to A), never B', plansOf(B).length === 0 && plansOf(A).some((p) => p.title));
    await (driveToCode as any).unmount();
  }

  // ---------------------------------------------------------------- F6 request-code continuation retired by an account change
  {
    I.ran('F6');
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    const h = await mount(React.createElement(GuestFindClient, { initialSource: 'DIRECT', initialRestoreToken: null }));
    await settle();
    const c = h.container as HTMLElement;
    await click(btn(c, /Workout/)!); await settle(3);
    await click(btn(c, /^Continue$/)!); await settle(3);
    await click(btn(c, /Find my moment/)!); await settle(6);
    await click(btn(c, /Save this moment/)!); await settle(3);
    await typeInto(c.querySelector('input[type=email]') as HTMLInputElement, 'alicesynth@example.invalid');
    const gateRL = dev.hold('POST', '/api/auth/request-link', 'after');
    const submit = act(async () => { (c.querySelector('form') as HTMLFormElement).dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
    await gateRL.arrived;
    dev.signIn(B);
    await act(async () => { acct.__deliverStorageEventForTests({ key: 'aura_account_announce_v2', newValue: JSON.stringify({ account: B, tab: 'other-tab', at: Date.now() }) }); });
    await settle(4);
    gateRL.release();
    await submit; await settle(6);
    check('F6 a request-code that completes after an account change does not revive the retired flow (no code step)', !c.querySelector('input[placeholder="123456"]'));
    // Back to sign-up for the new state: the retired request's result must not reappear.
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    const chip = btn(c, /Workout/);
    if (chip) { await click(chip); await settle(3); await click(btn(c, /^Continue$/)!); await settle(3); await click(btn(c, /Find my moment/)!); await settle(6); }
    const save = btn(c, /Save this moment/);
    if (save) { await click(save); await settle(3); }
    check('F6 re-entering sign-up shows the EMAIL step, not the retired flow\'s code step', !!c.querySelector('input[type=email]') && !c.querySelector('input[placeholder="123456"]'));
    await h.unmount();
  }

  // ---------------------------------------------------------------- F7 restore continuation retired by an account change
  {
    dev.cookie = null;
    await act(async () => { await acct.fetchVerifiedSession(); });
    dev.extra['/api/guest/state'] = () => ({ token: 'guest-token-1', activityId: 'workout', horizon: 'TODAY', timePreference: 'ANY', durationMinutes: 60, cityName: 'Chennai', candidateStart: candidate.start, source: 'DIRECT' });
    I.ran('F7');
    const gateGS = dev.hold('GET', '/api/guest/state', 'after');
    const h = await mount(React.createElement(GuestFindClient, { initialSource: 'DIRECT', initialRestoreToken: 'restore-token-1' }));
    await gateGS.arrived;
    dev.signIn(B);
    await act(async () => { acct.__deliverStorageEventForTests({ key: 'aura_account_announce_v2', newValue: JSON.stringify({ account: B, tab: 'other-tab', at: Date.now() }) }); });
    await settle(4);
    gateGS.release();
    await settle(8);
    const c = h.container as HTMLElement;
    check('F7 a restore that completes after an account change does not show the restored result', !/Save this moment/.test(text(c)));
    await h.unmount();
  }

  I.complete(finish, (label) => check(label, false));
}

main().catch((e) => { console.error(e); console.log('FAIL unexpected error'); process.exit(1); });
