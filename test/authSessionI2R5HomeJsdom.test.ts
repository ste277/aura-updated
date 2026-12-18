/**
 * AURA-AUTH-SESSION-01-I2-R5 (39269) F5 -- Home sign-out fencing on the
 * ACTUAL mounted Home page (apps/web/app/page.tsx default export, real child
 * components, real effects), with a scripted network: every request is
 * recorded and any response can be held and released in a chosen order.
 *
 *   H1  post-completion refresh (the page's own onPlanCompleted, invoked the
 *       way HomeDashboard does after a confirmed completion) whose responses
 *       arrive AFTER a successful logout applies nothing: no stale plan,
 *       My Day or update reaches any Home state or the DOM;
 *   H2  offline replay while logout is pending starts NO write; after the
 *       successful logout it still starts none, and the queued item is kept
 *       (not deleted, not replayed under the signed-out state);
 *   H3  39310 sign-out contract: a failed logout (503) is ONE account-bound
 *       attempt (no automatic retry); its bounded read-only reconciliation
 *       confirms the session is still valid, so the signed-in state and the
 *       error are kept and Sign out can be retried manually. 39310 offline
 *       contract: the shared legacy queue is never replayed -- before or after
 *       the re-check -- and the item stays on the device (no silent loss);
 *   H4  failed logout whose reconciliation is INCONCLUSIVE (503): uncertainty
 *       is communicated, nothing writes while the session is unverified, and a
 *       later definitive re-check restores the session -- still without any
 *       replay of the legacy queue;
 *   H5  a successful logout clears the authenticated state (sign-in screen);
 *   H6  while a logout is pending no other view can be opened (so none of its
 *       own writes can start); navigation works again once it settles.
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/authSessionI2R5HomeJsdom.test.ts
 */
import { React, mount, click, act } from './jsdomReactHarness';
// I2-R8: the session store is per tab (module singleton); each fresh mount below starts a fresh tab state.
import { __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';

// jsdom here has no URL, hence no Web Storage: an in-memory Storage for the offline queue.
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

// ---- scripted network ---------------------------------------------------------------------------
type Reply = { status: number; body: unknown };
type Handler = (method: string, url: string) => Reply | Promise<Reply>;
const calls: Array<{ method: string; url: string; at: number }> = [];
let seq = 0;
const handlers = new Map<string, Handler>();
const USER = { id: 'u-r5', email: 'r5@example.test', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' };
const signedIn: Reply = { status: 200, body: { user: USER, onboardingResolved: true } };
function defaults(): void {
  handlers.clear();
  handlers.set('GET /api/auth/session', () => signedIn);
  for (const u of ['/api/plans', '/api/habit-logs', '/api/habits']) handlers.set(`GET ${u}`, () => ({ status: 200, body: [] }));
  handlers.set('POST /api/habit-logs', () => ({ status: 201, body: { ok: true } }));
  handlers.set('POST /api/auth/logout', () => ({ status: 200, body: { loggedOut: true } })); // 39309: the real route's body
}
(global as any).fetch = async (input: string, init?: { method?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input);
  calls.push({ method, url, at: ++seq });
  const h = handlers.get(`${method} ${url.split('?')[0]}`);
  const r = h ? await h(method, url) : { status: 404, body: {} };
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};
/** A response the test releases later. */
function held(): { handler: Handler; release: (r: Reply) => void; started: () => boolean } {
  let release!: (r: Reply) => void;
  let started = false;
  const p = new Promise<Reply>((r) => (release = r));
  return {
    handler: () => {
      started = true;
      return p;
    },
    release: (r) => release(r),
    started: () => started,
  };
}
const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/habit-logs');

async function settle(n = 25) {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await settle(2);
  return cond();
}

// ---- reading the mounted page -------------------------------------------------------------------
const Page = require('../apps/web/app/page').default;
function rootFiber(container: HTMLElement): any {
  // The container keeps the HostRoot fiber created at mount, which alternates with its work-in-progress
  // twin; the FiberRoot (its stateNode) always points at the CURRENT tree.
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
/** Every hook state of the mounted Home page component, serialized. */
function homeState(container: HTMLElement): string {
  // I2-R8: Home state lives in HomeApp, the tree keyed by the session generation (Page is its shell).
  const page = findFiber(container, (f) => typeof f.type === 'function' && f.type.name === 'HomeApp');
  const out: string[] = [];
  for (let h = page?.memoizedState; h; h = h.next) {
    try {
      out.push(JSON.stringify(h.memoizedState) ?? '');
    } catch {
      /* refs to DOM nodes etc. */
    }
  }
  return out.join('\n');
}
const buttonByText = (root: HTMLElement, text: string) =>
  [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === text) as HTMLButtonElement | undefined;
// AURA-UX-02-I1: a section of the five-section navigation dock (Home, Plan, Ask Aura, Explore, You), by its visible label.
const navButton = (r: HTMLElement, label: string) => [...r.querySelectorAll('nav[aria-label="Primary"] button')].find((b) => (b.textContent ?? '').trim() === label) as HTMLButtonElement | undefined;
async function openYou(root: HTMLElement) {
  await click(navButton(root, 'You')!);
  await settle();
}
const signOutButton = (root: HTMLElement) => buttonByText(root, 'Sign out') ?? buttonByText(root, 'Signing out…');
const queueItem = (id: string) => ({ tempId: id, clientRequestId: id, activityTitle: `R5 queued ${id}`, loggedAt: new Date().toISOString(), source: 'MANUAL' });

async function freshHome() {
  defaults();
  calls.length = 0;
  store.clear();
  __resetSessionStoreForTests();
  const h = await mount(React.createElement(Page));
  await settle(40);
  return h;
}

async function main() {
  // ---- H1 + H5 post-completion refresh vs successful logout -------------------------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    check('H1 setup: the real Home page mounted signed in', (root.textContent ?? '').includes('Good') && !!navButton(root, 'You'));
    const dash = findFiber(root, (f) => typeof f.memoizedProps?.onPlanCompleted === 'function');
    check('H1 setup: HomeDashboard received the page\'s onPlanCompleted', !!dash);
    const plans = held();
    const myDay = held();
    const updates = held();
    handlers.set('GET /api/plans', plans.handler);
    handlers.set('GET /api/my-day', myDay.handler);
    handlers.set('GET /api/aura-updates', updates.handler);
    let refresh: Promise<unknown> | undefined;
    await act(async () => {
      refresh = Promise.resolve(dash.memoizedProps.onPlanCompleted());
    });
    await until(() => plans.started() && myDay.started());
    check('H1 setup: the post-completion refresh is in flight (plans + My Day requested)', plans.started() && myDay.started());
    await openYou(root);
    await click(signOutButton(root)!);
    await settle(40);
    const signedOutView = (root.textContent ?? '').includes('Sign in with your email');
    check('H5 a successful logout shows the signed-out (sign-in) screen', signedOutView);
    const MARK = 'R5-STALE-MARKER';
    await act(async () => {
      plans.release({ status: 200, body: [{ id: 'stale-plan', title: `${MARK} plan`, status: 'UPCOMING', startAt: new Date().toISOString(), endAt: new Date(Date.now() + 3600e3).toISOString() }] });
      myDay.release({ status: 200, body: { date: '2026-11-29', agenda: [{ id: 'x', title: `${MARK} agenda` }], story: { headline: `${MARK} story` } } });
      updates.release({ status: 200, body: { items: [{ id: 'u', title: `${MARK} update` }], unreadCount: 1 } });
      await refresh?.catch(() => undefined);
    });
    await settle(40);
    const state = homeState(root);
    check('H1 stale post-completion results arriving after the logout reach NO Home state (plans, My Day, updates)', !state.includes(MARK), state.split('\n').filter((l) => l.includes(MARK)).map((l) => l.slice(0, 120)));
    check('H1 ...and nothing stale is rendered: the signed-out screen stays', !(root.textContent ?? '').includes(MARK) && (root.textContent ?? '').includes('Sign in with your email'));
    check('H5 the authenticated user state was cleared (no signed-in user in Home state)', !state.includes('"u-r5"'));
    await h.unmount();
  }

  // ---- H2 offline replay while logout is pending, then a successful logout -----------------------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    const logout = held();
    handlers.set('POST /api/auth/logout', logout.handler);
    await openYou(root);
    await click(signOutButton(root)!);
    await until(() => logout.started());
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-h2')]));
    await act(async () => {
      window.dispatchEvent(new (window as any).Event('online'));
    });
    await settle(30);
    check('H2 while logout is pending, the offline replay starts NO authenticated write', posts().length === 0, posts());
    await act(async () => logout.release({ status: 200, body: { loggedOut: true } }));
    await settle(40);
    check('H2 after the successful logout no replay write was started under the signed-out state', posts().length === 0, posts());
    const q = JSON.parse(store.get('offline_habit_queue') ?? '[]');
    check('H2 the queued item is kept intact (not deleted, not reassigned)', Array.isArray(q) && q.length === 1 && q[0].clientRequestId === 'q-h2', q);
    await h.unmount();
  }

  // ---- H3 failed logout: signed-in state kept; replay resumes only after the definitive re-check --
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    handlers.set('POST /api/auth/logout', () => ({ status: 503, body: {} }));
    const firstAttempt = held();
    let attempts = 0;
    handlers.set('POST /api/auth/logout', (m, u) => (++attempts === 1 ? firstAttempt.handler(m, u) : { status: 503, body: {} }));
    await openYou(root);
    await click(signOutButton(root)!);
    await until(() => firstAttempt.started());
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-h3')]));
    await act(async () => {
      window.dispatchEvent(new (window as any).Event('online'));
    });
    await settle(20);
    check('H3 while the (failing) logout is pending, the replay starts no write', posts().length === 0, posts());
    await click(navButton(root, 'Plan')!);
    await settle(10);
    check('H6 while the logout is pending no other view (and none of its own writes) can be opened: still on the sign-out screen', !!signOutButton(root), (root.textContent ?? '').slice(0, 80));
    const recheck = held();
    handlers.set('GET /api/auth/session', recheck.handler);
    await act(async () => firstAttempt.release({ status: 503, body: {} }));
    await until(() => (root.textContent ?? '').includes("Couldn't sign out. Try again."), 6000);
    await until(() => recheck.started(), 4000);
    await settle(20);
    await act(async () => recheck.release(signedIn));
    handlers.set('GET /api/auth/session', () => signedIn);
    await settle(30);
    check('H3 a failed logout is ONE account-bound attempt (no automatic retry); reconciled still-valid: signed-in state and the error kept', (root.textContent ?? '').includes("Couldn't sign out. Try again.") && !(root.textContent ?? '').includes('Sign in with your email') && attempts === 1, { attempts });
    const replayed = await until(() => posts().length > 0, 2000);
    check('H3 the shared legacy queue is never replayed (39310 offline contract), before or after the definitive re-check', !replayed && posts().length === 0, posts());
    const q3 = JSON.parse(store.get('offline_habit_queue') ?? '[]');
    check('H3 ...and the legacy item stays on the device, untouched (no silent loss)', Array.isArray(q3) && q3.length === 1 && q3[0].clientRequestId === 'q-h3', q3);
    await click(navButton(root, 'Home')!);
    await settle(10);
    check('H6 after the sign-out settled (failed), navigation works again', !signOutButton(root) && (root.textContent ?? '').includes('Good'));
    await h.unmount();
  }

  // ---- H4 failed logout + unavailable re-check (503) -> no write until a definitive re-check -------
  {
    const h = await freshHome();
    const root = h.container as HTMLElement;
    handlers.set('POST /api/auth/logout', () => ({ status: 503, body: {} }));
    const logoutHeld = held();
    let attempts = 0;
    handlers.set('POST /api/auth/logout', (m, u) => (++attempts === 1 ? logoutHeld.handler(m, u) : { status: 503, body: {} }));
    await openYou(root);
    await click(signOutButton(root)!);
    await until(() => logoutHeld.started());
    store.set('offline_habit_queue', JSON.stringify([queueItem('q-h4')]));
    await act(async () => {
      window.dispatchEvent(new (window as any).Event('online'));
    });
    handlers.set('GET /api/auth/session', () => ({ status: 503, body: {} }));
    await act(async () => logoutHeld.release({ status: 503, body: {} }));
    const uncertain = await until(() => /couldn.t confirm whether you.re signed out/i.test(root.textContent ?? ''), 6000);
    await settle(40);
    check('H4 an INCONCLUSIVE reconciliation communicates the uncertainty; never the sign-in screen; one attempt; no write', uncertain && attempts === 1 && posts().length === 0 && !(root.textContent ?? '').includes('Sign in with your email'), { attempts, posts: posts(), text: (root.textContent ?? '').slice(0, 160) });
    handlers.set('GET /api/auth/session', () => signedIn);
    await until(() => !!navButton(root, 'Home'), 8000);
    await settle(40);
    check('H4 recovery: a later definitive re-check restores the session; the legacy queue is still never replayed and stays intact', posts().length === 0 && JSON.parse(store.get('offline_habit_queue') ?? '[]').length === 1, posts());
    await h.unmount();
  }
}

main()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  });
