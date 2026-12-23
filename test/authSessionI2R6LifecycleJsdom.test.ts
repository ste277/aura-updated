/**
 * AURA-AUTH-SESSION-01-I2-R6 (39271) -- the client session lifecycle contract
 * (apps/web/lib/sessionClient.ts) and its use by the ACTUAL mounted Home page
 * (apps/web/app/page.tsx default export, real child views, real effects).
 *
 * Contract: authenticated work may DISPATCH, and its outcome (response OR
 * rejection) may be DELIVERED, only while the lifecycle is `active` in the
 * generation the work was called in. `unverified` (before the first
 * definitive session check, and after a sign-out that could not be confirmed)
 * and `signing_out` hold work; `signed_out` (or a newer generation) fences it.
 * Only the session check and logout use their own designated paths.
 *
 * Contract units (real fence + real createFencedFetch):
 *   C1 a fresh request while signed out is never dispatched;
 *   C2 the dispatch race after an asynchronous wait: re-verification followed by a
 *      new sign-out before the waiter resumes must not dispatch;
 *   C3 recovery: a request held while unverified is dispatched once the session is verified;
 *   C4 nothing dispatches before the first definitive session check;
 *   C5 a network rejection arriving during sign-out is held, and becomes
 *      SessionFencedError after a confirmed sign-out (never the raw network error);
 *   C6 ...and is delivered unchanged once a failed sign-out is re-verified;
 *   C7 a successful response arriving during sign-out is held, then fenced;
 *   C8 completing a sign-out without an outcome is never treated as signed out or verified.
 *
 * Mounted Home page:
 *   N1 after a sign-out that could not be confirmed, while the re-check is pending:
 *      Plan / Home / Ask / Insights / Explore cannot be opened, and Plan dispatches nothing;
 *      the You settings are inert; the signed-in presentation and error stay;
 *   N2 ...once the re-check is definitive, navigation works and Plan loads (recovery);
 *   N3 repeated unavailable re-checks keep the lock and the signed-in presentation;
 *      retrying Sign out still works (recovery through the designated logout path);
 *   S1 after a successful logout, a fresh offline replay dispatches nothing and keeps the queue;
 *   S2 before the first definitive session check the replay dispatches nothing,
 *      and a signed-out answer keeps the queue untouched;
 *   R1 a live log write whose network rejection arrives after the logout neither
 *      queues nor stays in Home state;
 *   R2 ...the same rejection while the session is still valid IS queued (offline fallback kept);
 *   Q1 distinct records added concurrently (a live offline write, and another writer) during a
 *      replay are all preserved; only the records the replay settled are removed;
 *   Q2 a replay outcome arriving after the logout deletes nothing.
 *
 * Source guards (cannot be satisfied by a direct authenticated fetch or an argument-free completion):
 *   G1 app/page.tsx has exactly two raw `fetch` uses -- the session check and logout (R8: the boundary
 *      moved to lib/apiTransport.ts) -- and no global/window fetch alias; every other request is authFetch;
 *   G2 no argument-free endSignOut() in the page, and the contract type requires the outcome;
 *   G3 the only tab setter is the lifecycle-locked wrapper (`.usable`);
 *   G4 You is locked from the lifecycle (sessionLocked={sessionLifecycle !== 'active'}).
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/authSessionI2R6LifecycleJsdom.test.ts
 */
import { React, mount, click, act } from './jsdomReactHarness';
// I2-R8: the session store is per tab (module singleton); each fresh mount below starts a fresh tab state.
import { __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';
import { createAuthFence, createFencedFetch, isSessionFencedError } from '../apps/web/lib/sessionClient';

const store = new Map<string, string>();
const ls = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
Object.defineProperty(global, 'localStorage', { value: ls, configurable: true });
Object.defineProperty((global as any).window, 'localStorage', { value: ls, configurable: true });

let passes = 0;
let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 400) : ''}`);
  if (ok) passes++;
  else failures++;
}
const tick = async (n = 5) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

// ---- contract units -----------------------------------------------------------------------------
type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function rawRecorder() {
  const sent: string[] = [];
  const pending: Array<Deferred<Response>> = [];
  const impl = ((input: RequestInfo | URL) => {
    sent.push(String(input));
    const d = deferred<Response>();
    pending.push(d);
    return d.promise;
  }) as typeof fetch;
  return { sent, pending, impl };
}
function settledState<T>(p: Promise<T>) {
  const s: { done: boolean; value?: T; error?: unknown } = { done: false };
  p.then(
    (v) => Object.assign(s, { done: true, value: v }),
    (e) => Object.assign(s, { done: true, error: e })
  );
  return s;
}
function verifiedFence() {
  const fence = createAuthFence();
  fence.confirmSignedIn();
  return fence;
}

async function contractUnits() {
  {
    const fence = verifiedFence();
    fence.confirmSignedOut();
    const raw = rawRecorder();
    const s = settledState(createFencedFetch(fence, raw.impl)('/api/plans'));
    await tick(20);
    check('C1 a fresh request while SIGNED OUT is never dispatched, and is fenced', raw.sent.length === 0 && s.done && isSessionFencedError(s.error), { sent: raw.sent, s });
  }
  {
    // I2-R8 (39276): the final authorization and the fetch call are ONE synchronous step. A held
    // request is re-checked inside the transition itself: re-verified -> dispatched while 'active'
    // (correct: the session was usable at that instant); a sign-out started right after can no
    // longer stop it, but its OUTCOME is then held and fenced. It is never dispatched in any other state.
    const fence = verifiedFence();
    fence.startSignOut();
    fence.endSignOut('failed'); // unverified
    const states: string[] = [];
    const raw = rawRecorder();
    const s = settledState(createFencedFetch(fence, ((input: RequestInfo | URL) => (states.push(fence.lifecycle), raw.impl(input))) as typeof fetch)('/api/plans'));
    await tick(10);
    const heldWhileUnverified = raw.sent.length === 0 && !s.done;
    fence.confirmSignedIn();
    fence.startSignOut();
    await tick(20);
    check('C2 dispatch race after an asynchronous wait: dispatched only in the same synchronous step as an ACTIVE check (never while unverified / signing out)', heldWhileUnverified && states.length === 1 && states[0] === 'active', { states, heldWhileUnverified });
    raw.pending[0].resolve(new Response('[]', { status: 200 }));
    await tick(10);
    const heldDuringSignOut = !s.done;
    fence.endSignOut('signed_out');
    await tick(20);
    check('C2 ...its outcome arriving during the new sign-out is held, and fenced (unconfirmed) once that sign-out is confirmed', heldDuringSignOut && s.done && isSessionFencedError(s.error), s);
  }
  {
    const fence = verifiedFence();
    fence.startSignOut();
    fence.endSignOut('failed');
    const raw = rawRecorder();
    createFencedFetch(fence, raw.impl)('/api/plans').catch(() => undefined);
    await tick(10);
    fence.confirmSignedIn();
    await tick(10);
    check('C3 recovery: a request held while unverified is dispatched exactly once after the session is verified', raw.sent.length === 1, raw.sent);
  }
  {
    const fence = createAuthFence();
    const raw = rawRecorder();
    createFencedFetch(fence, raw.impl)('/api/plans').catch(() => undefined);
    await tick(10);
    const before = raw.sent.length;
    fence.confirmSignedIn();
    await tick(10);
    check('C4 nothing is dispatched before the first definitive session check (then it is)', before === 0 && raw.sent.length === 1, { before, after: raw.sent.length, lifecycle: fence.lifecycle });
  }
  {
    const fence = verifiedFence();
    const raw = rawRecorder();
    const s = settledState(createFencedFetch(fence, raw.impl)('/api/habit-logs', { method: 'POST' }));
    await tick(5);
    fence.startSignOut();
    raw.pending[0].reject(new TypeError('Failed to fetch'));
    await tick(20);
    const heldDuringSignOut = !s.done;
    fence.endSignOut('signed_out');
    await tick(20);
    check('C5 a network rejection arriving DURING sign-out is not delivered while it is pending', heldDuringSignOut, s);
    check('C5 ...and after the confirmed sign-out it is SessionFencedError, never the raw network error', s.done && isSessionFencedError(s.error), s);
  }
  {
    const fence = verifiedFence();
    const raw = rawRecorder();
    const s = settledState(createFencedFetch(fence, raw.impl)('/api/habit-logs', { method: 'POST' }));
    await tick(5);
    fence.startSignOut();
    raw.pending[0].reject(new TypeError('Failed to fetch'));
    fence.endSignOut('failed');
    await tick(20);
    const heldWhileUnverified = !s.done;
    fence.confirmSignedIn();
    await tick(20);
    check('C6 a failed sign-out, then re-verified: the original network rejection is delivered unchanged (offline fallback kept)', heldWhileUnverified && s.done && s.error instanceof TypeError && !isSessionFencedError(s.error), s);
  }
  {
    const fence = verifiedFence();
    const raw = rawRecorder();
    const s = settledState(createFencedFetch(fence, raw.impl)('/api/plans'));
    await tick(5);
    fence.startSignOut();
    raw.pending[0].resolve(new Response('[]', { status: 200 }));
    await tick(20);
    const held = !s.done;
    fence.endSignOut('signed_out');
    await tick(20);
    check('C7 a successful response arriving during sign-out is held, then fenced after the confirmed sign-out', held && s.done && isSessionFencedError(s.error), s);
  }
  {
    const fence = verifiedFence();
    fence.startSignOut();
    (fence.endSignOut as (o?: unknown) => void)();
    check('C8 completing a sign-out WITHOUT an outcome is never "signed out" nor "verified" (stays unverified)', fence.lifecycle === 'unverified' && fence.generation === 0, { lifecycle: fence.lifecycle, generation: fence.generation });
  }
}

// ---- mounted page: scripted network -------------------------------------------------------------
type Reply = { status: number; body: unknown };
type Handler = (method: string, url: string, body: any) => Reply | Promise<Reply>;
const calls: Array<{ method: string; url: string; body: any; at: number }> = [];
let seq = 0;
const handlers = new Map<string, Handler>();
const USER = { id: 'u-r6', email: 'r6@example.test', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' };
const signedIn: Reply = { status: 200, body: { user: USER, onboardingResolved: true } };
function defaults(): void {
  handlers.clear();
  handlers.set('GET /api/auth/session', () => signedIn);
  for (const u of ['/api/plans', '/api/habit-logs', '/api/habits', '/api/goals', '/api/people']) handlers.set(`GET ${u}`, () => ({ status: 200, body: [] }));
  handlers.set('POST /api/habit-logs', () => ({ status: 201, body: { ok: true } }));
  handlers.set('POST /api/auth/logout', () => ({ status: 200, body: { loggedOut: true } })); // 39309: the real route's body
}
(global as any).fetch = async (input: string, init?: { method?: string; body?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input);
  let body: any = undefined;
  try {
    body = init?.body ? JSON.parse(init.body) : undefined;
  } catch {
    body = init?.body;
  }
  calls.push({ method, url, body, at: ++seq });
  const h = handlers.get(`${method} ${url.split('?')[0]}`);
  const r = h ? await h(method, url, body) : { status: 404, body: {} };
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};
function held(): { handler: Handler; release: (r: Reply) => void; fail: (e: unknown) => void; started: () => boolean } {
  const d = deferred<Reply>();
  let started = false;
  return {
    handler: () => {
      started = true;
      return d.promise;
    },
    release: (r) => d.resolve(r),
    fail: (e) => d.reject(e),
    started: () => started,
  };
}
const since = (at: number) => calls.filter((c) => c.at > at);
const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/habit-logs');
const queue = () => {
  try {
    return JSON.parse(store.get('offline_habit_queue') ?? '[]') as any[];
  } catch {
    return [];
  }
};
const queuedIds = () => queue().map((i) => i.clientRequestId ?? i.tempId).sort();

async function settle(n = 25) {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await settle(2);
  return cond();
}

const Page = require('../apps/web/app/page').default;
function rootFiber(container: HTMLElement): any {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
  const hostRoot = key ? (container as any)[key] : null;
  return hostRoot?.stateNode?.current ?? hostRoot;
}
function findFiber(container: HTMLElement, pred: (f: any) => boolean): any {
  const stack = [rootFiber(container)];
  while (stack.length) {
    const f = stack.pop();
    if (!f) continue;
    if (pred(f)) return f;
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return null;
}
function homeState(container: HTMLElement): string {
  // I2-R8: Home state lives in HomeApp, the tree keyed by the session generation (Page is its shell).
  const page = findFiber(container, (f) => typeof f.type === 'function' && f.type.name === 'HomeApp');
  const out: string[] = [];
  for (let h = page?.memoizedState; h; h = h.next) {
    try {
      out.push(JSON.stringify(h.memoizedState) ?? '');
    } catch {
      /* DOM refs */
    }
  }
  return out.join('\n');
}
const text = (root: HTMLElement) => root.textContent ?? '';
const buttonByText = (root: HTMLElement, t: string) =>
  [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === t) as HTMLButtonElement | undefined;
// AURA-UX-02-I1: a section of the five-section navigation dock (Home, Plan, Ask Aura, Explore, You), by its visible label.
const navButton = (r: HTMLElement, label: string) => [...r.querySelectorAll('nav[aria-label="Primary"] button')].find((b) => (b.textContent ?? '').trim() === label) as HTMLButtonElement | undefined;
const buttonContaining = (root: HTMLElement, t: string) =>
  [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(t)) as HTMLButtonElement | undefined;
const signOutButton = (root: HTMLElement) => buttonByText(root, 'Sign out') ?? buttonByText(root, 'Signing out…');
const onYou = (root: HTMLElement) => !!signOutButton(root) && text(root).includes('Your life, your preferences and your account.'); // re-baselined by AURA-UX-02 You
const SIGN_IN = 'Sign in with your email';
const FAILED = "Couldn't sign out. Try again.";
/** 39310: an inconclusive sign-out reconciliation (lib/signOut.ts SIGN_OUT_UNVERIFIED_MESSAGE). */
const UNVERIFIED = "Aura couldn't confirm whether you're signed out.";
const queueItem = (id: string) => ({ tempId: id, clientRequestId: id, activityTitle: `R6 queued ${id}`, loggedAt: new Date().toISOString(), source: 'MANUAL' });

async function freshHome(opts: { queue?: any[]; session?: Handler } = {}) {
  defaults();
  if (opts.session) handlers.set('GET /api/auth/session', opts.session);
  calls.length = 0;
  store.clear();
  __resetSessionStoreForTests();
  if (opts.queue) store.set('offline_habit_queue', JSON.stringify(opts.queue));
  const h = await mount(React.createElement(Page));
  await settle(40);
  return h;
}
async function openYou(root: HTMLElement) {
  await click(navButton(root, 'You')!);
  await settle();
}
const dashboardProps = (root: HTMLElement) => findFiber(root, (f) => typeof f.memoizedProps?.onLogActivity === 'function' && typeof f.memoizedProps?.onPlanCompleted === 'function')?.memoizedProps;

/**
 * 39310 sign-out contract: a failed sign-out is ONE account-bound attempt (503, no automatic retry) followed by a
 * bounded read-only reconciliation through `recheck`; the outcome is decided by that read.
 */
async function failSignOut(root: HTMLElement, recheck: Handler) {
  let attempts = 0;
  handlers.set('POST /api/auth/logout', () => (++attempts, { status: 503, body: {} }));
  handlers.set('GET /api/auth/session', recheck);
  await openYou(root);
  await click(signOutButton(root)!);
  await until(() => attempts === 1, 6000);
  await settle(10);
  return () => attempts;
}

async function mountedPage() {
  // ---- N1/N2 unresolved sign-out: navigation + Plan dispatch + You settings ---------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    const recheck = held();
    await failSignOut(root, recheck.handler);
    await until(() => recheck.started(), 4000);
    const mark = seq;
    // AURA-UX-02-I1 (D-2): Insights is no longer a dock section -- it opens from You, whose rows are inert while unverified (checked below).
    for (const nav of ['Plan', 'Home', 'Ask Aura', 'Explore']) {
      await click(navButton(root, nav)!);
      await settle(5);
    }
    // AURA-UX-02-I1 (review S4): Insights now opens from You's "My Life" row -- inert while unverified.
    const insightsRow = buttonContaining(root, 'Patterns from your journey');
    if (insightsRow) await click(insightsRow);
    await settle(5);
    check('N1 unverified after a failed sign-out: Plan / Home / Ask / Explore cannot be opened from the dock, nor Insights from You (still on You)', onYou(root) && !!insightsRow && !text(root).includes('Patterns from your journey.'), text(root).slice(0, 100));
    const planRequests = since(mark).filter((c) => c.url !== '/api/auth/session' && c.url !== '/api/auth/logout');
    check('N1 ...and no authenticated view dispatched any request before the session was verified', planRequests.length === 0, planRequests);
    const help = buttonContaining(root, 'Help');
    if (help) await click(help);
    await settle(5);
    check('N1 the You settings are inert while unverified (a settings panel does not open)', !!help && !text(root).includes('Do I need birth details?'), { help: !!help });
    check('N1 while the reconciliation is pending the signed-in presentation is kept (no sign-in screen) and no second sign-out can start', !text(root).includes(SIGN_IN) && (!buttonByText(root, 'Sign out') || buttonByText(root, 'Sign out')!.disabled));
    await act(async () => recheck.release(signedIn));
    handlers.set('GET /api/auth/session', () => signedIn);
    await until(() => text(root).includes(FAILED), 6000);
    await settle(20);
    check('N1 reconciled still-valid: the error is shown and the manual retry path is available (Sign out enabled); one attempt only', text(root).includes(FAILED) && !text(root).includes(SIGN_IN) && !!buttonByText(root, 'Sign out') && !buttonByText(root, 'Sign out')!.disabled);
    const mark2 = seq;
    await click(navButton(root, 'Plan')!);
    await settle(30);
    check('N2 recovery: once the re-check is definitive, Plan opens and loads (its own requests are dispatched)', !onYou(root) && since(mark2).some((c) => c.url === '/api/goals' || c.url === '/api/plans'), since(mark2).map((c) => c.url));
    await h.unmount();
  }

  // ---- N3 repeated unavailable re-checks; recovery through the logout path ----------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    const attemptsN3 = await failSignOut(root, () => ({ status: 503, body: {} }));
    await until(() => text(root).includes(UNVERIFIED), 15000);
    await settle(40);
    const mark = seq;
    await click(navButton(root, 'Plan')!);
    await settle(10);
    check('N3 repeated 503 re-checks: navigation stays locked and nothing is dispatched by a view', onYou(root) && since(mark).every((c) => c.url === '/api/auth/session'), since(mark).map((c) => c.url));
    check('N3 an INCONCLUSIVE reconciliation communicates the uncertainty (never the sign-in screen); one attempt, no automatic retry', text(root).includes(UNVERIFIED) && !text(root).includes(SIGN_IN) && attemptsN3() === 1, { attempts: attemptsN3() });
    handlers.set('POST /api/auth/logout', () => ({ status: 200, body: { loggedOut: true } })); // 39309: the real route's body
    const retry = buttonByText(root, 'Sign out');
    if (retry) await click(retry);
    await settle(40);
    check('N3 recovery through the designated logout path: a manual Sign out retry (bound to the last known account) completes the sign-out', text(root).includes(SIGN_IN));
    await h.unmount();
  }

  // ---- S1 fresh replay after a successful logout --------------------------------------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    await openYou(root);
    await click(signOutButton(root)!);
    await settle(40);
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-s1')]));
    await act(async () => {
      window.dispatchEvent(new (window as any).Event('online'));
    });
    await settle(30);
    check('S1 signed out: a fresh offline replay dispatches NO authenticated write', text(root).includes(SIGN_IN) && posts().length === 0, posts());
    check('S1 ...and the queue is kept intact', JSON.stringify(queuedIds()) === JSON.stringify(['q-s1']), queue());
    await h.unmount();
  }

  // ---- S2 replay before the first definitive session check ----------------------------------------
  {
    const boot = held();
    const h = await freshHome({ queue: [queueItem('q-s2')], session: boot.handler });
    const root = h.container as HTMLElement;
    await settle(20);
    check('S2 before the first definitive session check the replay dispatches nothing', boot.started() && posts().length === 0, posts());
    await act(async () => boot.release({ status: 200, body: { user: null } }));
    await settle(30);
    check('S2 a definitive "signed out": still no write, and the queue is untouched', text(root).includes(SIGN_IN) && posts().length === 0 && JSON.stringify(queuedIds()) === JSON.stringify(['q-s2']), { posts: posts(), q: queue() });
    await h.unmount();
  }

  // ---- R1 late network rejection of a live write after the logout ---------------------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    const write = held();
    handlers.set('POST /api/habit-logs', write.handler);
    const props = dashboardProps(root);
    let outcome: unknown;
    let logP: Promise<unknown> | undefined;
    await act(async () => {
      logP = Promise.resolve(props.onLogActivity('R6 late walk')).then((v: unknown) => (outcome = v), (e: unknown) => (outcome = e));
    });
    await until(() => write.started());
    await openYou(root);
    handlers.set('POST /api/habit-logs', () => ({ status: 201, body: {} }));
    // 39310: sign-out waits for the in-flight write, then -- because this account now holds an unresolved activity --
    // asks before discarding it (no silent data loss). The user confirms here.
    const asked: string[] = [];
    (window as any).confirm = (m: string) => { asked.push(m); return true; };
    await click(signOutButton(root)!);
    await settle(40);
    await act(async () => write.fail(new TypeError('Failed to fetch')));
    await act(async () => {
      await Promise.race([logP, new Promise((r) => setTimeout(r, 8000))]);
    });
    await settle(20);
    await until(() => text(root).includes(SIGN_IN), 8000);
    check('R1 sign-out asked before discarding the account\'s unresolved activity, then completed', asked.length === 1 && text(root).includes(SIGN_IN), asked);
    check('R1 a network rejection arriving AFTER the logout does not touch the shared legacy queue (39310 offline contract)', !store.has('offline_habit_queue'), queue());
    // 39310: the write was DISPATCHED, so its outcome is unconfirmed ('unresolved': kept for its own account, never
    // retried automatically) -- never "not logged" (it may have been saved) and never a legacy "pending" entry.
    check('R1 ...the dispatched write is unresolved (never "not logged", never "pending"), and nothing of it stays in the next tree\'s Home state', outcome === 'unresolved' && !homeState(root).includes('R6 late walk'), { outcome: String(outcome) });
    await h.unmount();
  }

  // ---- R2 the same rejection with the session still valid IS queued -----------------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    handlers.set('POST /api/habit-logs', () => Promise.reject(new TypeError('Failed to fetch')));
    const props = dashboardProps(root);
    let outcome: unknown;
    await act(async () => {
      outcome = await Promise.resolve(props.onLogActivity('R6 offline run')).catch((e: unknown) => e);
    });
    await settle(10);
    check('R2 control (39310 offline contract): a network rejection while signed in is an account-bound UNRESOLVED operation -- never the shared legacy queue', outcome === 'unresolved' && queue().length === 0, { outcome: String(outcome), q: queue() });
    await h.unmount();
  }

  // ---- Q1 (39310 offline contract) the shared legacy queue is never replayed or rewritten ---------
  {
    defaults();
    calls.length = 0;
    store.clear();
    __resetSessionStoreForTests();
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-a'), queueItem('q-b')]));
    handlers.set('POST /api/habit-logs', (_m, _u, body) => (body?.clientRequestId === 'q-a' || body?.clientRequestId === 'q-b' ? { status: 201, body: {} } : Promise.reject(new TypeError('Failed to fetch'))));
    const h = await mount(React.createElement(Page));
    const root = h.container as HTMLElement;
    await settle(40);
    const props = dashboardProps(root);
    await act(async () => {
      await Promise.resolve(props.onLogActivity('R6 concurrent live')).catch(() => undefined);
    });
    store.set('offline_habit_queue', JSON.stringify([...queue(), queueItem('q-other')]));
    await settle(40);
    const replayed = calls.filter((c) => c.method === 'POST' && c.url === '/api/habit-logs' && (c.body?.clientRequestId === 'q-a' || c.body?.clientRequestId === 'q-b'));
    check('Q1 the shared legacy queue is never replayed (no POST of its entries)', replayed.length === 0, replayed);
    check('Q1 ...every legacy entry, including another writer\'s, stays exactly as it was (no silent loss)', JSON.stringify(queuedIds()) === JSON.stringify(['q-a', 'q-b', 'q-other']), queuedIds());
    check('Q1 a live offline activity never enters the shared legacy queue (it is an account-bound operation)', !queue().some((i) => i.activityTitle === 'R6 concurrent live'), queue());
    await h.unmount();
  }

  // ---- Q2 a replay outcome arriving after the logout deletes nothing ------------------------------
  {
    const replay = held();
    defaults();
    calls.length = 0;
    store.clear();
    __resetSessionStoreForTests();
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-q2')]));
    handlers.set('POST /api/habit-logs', replay.handler);
    const h = await mount(React.createElement(Page));
    const root = h.container as HTMLElement;
    await settle(40);
    check('Q2 (39310) the legacy entry is never replayed', !replay.started());
    await openYou(root);
    await click(signOutButton(root)!);
    await settle(40);
    await act(async () => replay.release({ status: 201, body: {} }));
    await settle(30);
    check('Q2 a replay success arriving after the logout deletes no queue entry (stale outcome)', JSON.stringify(queuedIds()) === JSON.stringify(['q-q2']), queue());
    await h.unmount();
  }
}

function sourceGuards() {
  const fs = require('fs');
  const path = require('path');
  const page: string = fs.readFileSync(path.join(__dirname, '../apps/web/app/page.tsx'), 'utf8');
  const lib: string = fs.readFileSync(path.join(__dirname, '../apps/web/lib/sessionStore.ts'), 'utf8');
  const code = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  // I2-R9: a bare `fetch` identifier (not a property such as sessionOp.fetch).
  const raw = code.match(/(?<![\w.$])fetch\b[^\n]*/g) ?? [];
  // I2-R8: the boundary moved to lib/apiTransport.ts; page.tsx keeps only the two designated raw paths.
  const designated = [
    /fetchSessionBootstrap<[^>]*>>?\(\(input, init\) => fetch\(input, init\)\)/,
    // 39310: the ONE sign-out path (lib/signOut.ts performSignOut) -- account-bound logout + reconciling session read.
    /fetch: \(url, init\) => fetch\(url, init\),/,
  ];
  const lines = code.split('\n').filter((l) => /(?<![\w.$])fetch\b/.test(l));
  check('G1 page.tsx: exactly two raw fetch uses, each a designated path (session check, logout); every request is authFetch = the tree operation\'s fetch', raw.length === 2 && lines.length === 2 && designated.every((d) => lines.some((l) => d.test(l))) && /const authFetch = sessionOp\.fetch;/.test(code), lines.map((l) => l.trim().slice(0, 120)));
  check('G1 page.tsx: no window/globalThis/self fetch alias', !/\b(?:window|globalThis|self|global)\s*\.\s*fetch\b|\[\s*['"]fetch['"]\s*\]/.test(code));
  // 39310: the sign-out transition lives in lib/accountSession.ts beginTransition (performSignOut); page.tsx never ends it
  // itself, and every completion there passes an explicit outcome.
  const facade: string = fs.readFileSync(path.join(__dirname, '../apps/web/lib/accountSession.ts'), 'utf8');
  check('G2 no argument-free endSignOut() anywhere; page.tsx does not end the sign-out itself; the transition passes its outcome on every path', !/endSignOut\(\s*\)/.test(code) && !/endSignOut\(/.test(code) && !/endSignOut\(\s*\)/.test(facade) && ['resumed', 'signed_out', 'failed'].every((o) => facade.includes(`endSignOut('${o}')`)));
  check('G2 sessionStore.ts: the contract REQUIRES the outcome (no optional / default parameter)', /endSignOut\(outcome: SignOutOutcome\): void \{/.test(lib) && !/endSignOut\(outcome\?/.test(lib) && !/endSignOut\(outcome[^)]*=/.test(lib));
  const setterUses = (code.match(/\bsetActiveTabState\b/g) ?? []).length;
  check('G3 page.tsx: the only tab setter is the lifecycle-locked wrapper', setterUses === 2 && /if \(!authFenceRef\.current\.usable\) return;\s*setActiveTabState\(next\);/.test(code), { setterUses });
  check('G4 page.tsx: You is locked from the lifecycle', /sessionLocked=\{sessionLifecycle !== 'active'\}/.test(code));
}

// A hang (e.g. a sign-out that never settles) is a failure, never a stalled run.
setTimeout(() => {
  console.log('FAIL WATCHDOG the run did not finish within 480 s');
  console.log(`\n${passes} passed, ${failures + 1} failed`);
  process.exit(1);
}, 480000).unref();

(async () => {
  sourceGuards();
  await contractUnits();
  await mountedPage();
})()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  });
