/**
 * AURA-AUTH-SESSION-01-I2-R8 (39276) -- the unified client session
 * architecture: the per-tab session store (lib/sessionStore.ts), the explicit
 * authenticated transport (lib/apiTransport.ts), and Home's session-keyed
 * authenticated tree (app/page.tsx), on the ACTUAL mounted page.
 *
 * Hostile scheduling (real store + real transport; a transition is injected
 * after k = 0..12 microtasks around every await-able point):
 *   D1 dispatch: every dispatch happens with the store `active` in the captured generation;
 *   D2 a held request re-verified then signed out at any offset: dispatched only while active;
 *   D3 delivery: a `response` outcome is handed over only while usable; otherwise `unconfirmed`;
 *   D4 body consumption: a body settling after the session ended is unconfirmed; held while signing out;
 *   D5 a rejection settling after the session ended is `unconfirmed`, never the raw network error;
 *   D6 the generation's AbortSignal fires when it ends (client-side only);
 *   D8 generation boundary: session N's request never dispatches or delivers in session N+1;
 *   D7 ownerless verification: unknown -> not_dispatched('unverified'), signed_in -> dispatched,
 *      signed_out -> not_dispatched; an owned store holds instead.
 * Mounted Home (state-changing effects):
 *   M1 live write vs confirmed logout in every settle order: no queue entry, no stale Home state,
 *      never "not logged" for a dispatched write;
 *   M2 an already-mounted child (You > Location & time) with a held request: nothing reaches the
 *      next tree; a pending debounce is cleared with its tree (no request after the sign-out);
 *   M3 account switch A -> B in the same page: A's delayed responses and pending callbacks never
 *      reach B's tree, state or requests;
 *   M4 failed logout keeps the generation and the signed-in tree (no remount).
 * Source guards:
 *   G1 no raw fetch in any module reachable from app/page.tsx except the designated paths;
 *   G2 no fetch alias (window/globalThis/self .fetch, bracket access, `= fetch`, bind) outside the transport;
 *   G3 no window/globalThis fetch reassignment anywhere in apps/web source;
 *   G4 the page is the keyed shell; G5 queue writes only inside runIfCurrent; G6 no await in the dispatch path.
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/authSessionI2R8TransportJsdom.test.ts
 */
import { React, mount, click, typeInto, act } from './jsdomReactHarness';
import { freshDeviceStoreForTests } from './clientSessionTestSupport';
import { SessionStore, __resetSessionStoreForTests, sessionStore } from '../apps/web/lib/sessionStore';
import { createTransport, isSessionFencedError, isNotDispatchedError, type ApiOutcome } from '../apps/web/lib/apiTransport';

const mem = new Map<string, string>();
const ls = {
  getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
  setItem: (k: string, v: string) => void mem.set(k, String(v)),
  removeItem: (k: string) => void mem.delete(k),
  clear: () => mem.clear(),
  key: (i: number) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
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
setTimeout(() => {
  console.log('FAIL WATCHDOG the run did not finish within 480 s');
  console.log(`\n${passes} passed, ${failures + 1} failed`);
  process.exit(1);
}, 480000).unref();

const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};
/** Runs `fn` after exactly `k` microtasks. */
function atMicrotask(k: number, fn: () => void) {
  let p: Promise<void> = Promise.resolve();
  for (let i = 0; i < k; i++) p = p.then(() => undefined);
  void p.then(fn);
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const K = Array.from({ length: 13 }, (_, i) => i);

// ---- hostile scheduling ------------------------------------------------------------------------
async function hostile() {
  // D1: dispatch from active, sign-out injected at every offset.
  {
    const bad: unknown[] = [];
    for (const k of K) {
      const store = new SessionStore();
      store.confirmSignedIn();
      const gen = store.generation;
      const seen: string[] = [];
      const t = createTransport(store, (() => (seen.push(`${store.lifecycle}:${store.generation === gen}`), new Promise(() => undefined))) as any);
      atMicrotask(k, () => store.startSignOut());
      t.dispatch('/x', undefined, () => undefined);
      await flush();
      if (seen.length !== 1 || seen[0] !== 'active:true') bad.push({ k, seen });
    }
    check('D1 dispatch: every request is sent in the same synchronous step as an ACTIVE check of its own generation (all 13 offsets)', bad.length === 0, bad);
  }
  // D2: a held request, re-verified then signed out at every offset (and the reverse order).
  {
    const bad: unknown[] = [];
    for (const k of K) {
      for (const order of ['verify-then-signout', 'signout-then-verify'] as const) {
        const store = new SessionStore(); // unverified
        const seen: string[] = [];
        const t = createTransport(store, (() => (seen.push(store.lifecycle), new Promise(() => undefined))) as any);
        let outcome: ApiOutcome | null = null;
        t.dispatch('/x', undefined, (o) => (outcome = o));
        atMicrotask(k, () => {
          if (order === 'verify-then-signout') {
            store.confirmSignedIn();
            store.startSignOut();
          } else {
            store.startSignOut();
            store.confirmSignedIn(); // ignored while signing out
          }
        });
        await flush();
        store.endSignOut('signed_out');
        await flush();
        const ok = seen.every((s) => s === 'active') && (order === 'verify-then-signout' ? seen.length === 1 : seen.length === 0 && (outcome as any)?.kind === 'not_dispatched');
        if (!ok) bad.push({ k, order, seen, outcome });
      }
    }
    check('D2 a held request never dispatches unless active, whatever the interleaving of verification and a new sign-out (26 schedules)', bad.length === 0, bad);
  }
  // D3: delivery of a response, the session ending at offset j and the reply settling at offset k (both orders).
  {
    const bad: unknown[] = [];
    let endedFirst = 0;
    for (const j of K.slice(0, 7)) {
      for (const k of K.slice(0, 7)) {
        const store = new SessionStore();
        store.confirmSignedIn();
        const reply = deferred<Response>();
        const t = createTransport(store, (() => reply.promise) as any);
        let observed: { kind: string; usableAtHandOver: boolean } | null = null;
        t.dispatch('/x', undefined, (o) => (observed = { kind: o.kind, usableAtHandOver: store.isUsableIn(o.generation) }));
        atMicrotask(j, () => {
          store.startSignOut();
          store.endSignOut('signed_out');
        });
        atMicrotask(k, () => reply.resolve(new Response('{}', { status: 200 })));
        await flush();
        if (j <= k) endedFirst++;
        const o = observed as any;
        if (!o || (o.kind === 'response' && !o.usableAtHandOver) || (o.kind !== 'response' && o.kind !== 'unconfirmed')) bad.push({ j, k, o });
      }
    }
    check(`D3 delivery: a response is handed over only while its session is usable; otherwise it is unconfirmed (49 schedules, ${endedFirst} with the session ending first)`, bad.length === 0, bad);
  }
  // D4: body consumption.
  {
    const bad: unknown[] = [];
    for (const k of K) {
      const store = new SessionStore();
      store.confirmSignedIn();
      const body = deferred<unknown>();
      const res = new Response('{}', { status: 200 });
      (res as any).json = () => body.promise;
      const t = createTransport(store, (() => Promise.resolve(res)) as any);
      const r = await t.fetch('/x');
      let value: unknown = 'pending';
      let usableAtValue = false;
      r.json().then(
        (v) => ((value = v), (usableAtValue = store.isUsableIn(0))),
        (e) => (value = e)
      );
      atMicrotask(k, () => {
        store.startSignOut();
        store.endSignOut('signed_out');
      });
      atMicrotask(k + 1, () => body.resolve({ stale: true }));
      await flush(40);
      if (!(isSessionFencedError(value) || (value && (value as any).stale && usableAtValue))) bad.push({ k, value: String(value) });
    }
    const store = new SessionStore();
    store.confirmSignedIn();
    const body = deferred<unknown>();
    const res = new Response('{}', { status: 200 });
    (res as any).json = () => body.promise;
    const r = await createTransport(store, (() => Promise.resolve(res)) as any).fetch('/x');
    let v: unknown = 'pending';
    r.json().then((x) => (v = x), (e) => (v = e));
    store.startSignOut();
    body.resolve({ fresh: 1 });
    await flush();
    const heldWhileSigningOut = v === 'pending';
    store.endSignOut('failed');
    store.confirmSignedIn();
    await flush();
    check('D4 body consumption: a body settling after its session ended is unconfirmed, never the stale value (13 offsets)', bad.length === 0, bad);
    check('D4 ...a body settling while signing out is held, then delivered to the re-verified same session', heldWhileSigningOut && (v as any)?.fresh === 1, { heldWhileSigningOut, v });
  }
  // D5: late network rejection.
  {
    const bad: unknown[] = [];
    for (const k of K) {
      const store = new SessionStore();
      store.confirmSignedIn();
      const reply = deferred<Response>();
      const t = createTransport(store, (() => reply.promise) as any);
      let err: unknown = null;
      t.fetch('/x').catch((e) => (err = e));
      atMicrotask(k, () => {
        store.startSignOut();
        store.endSignOut('signed_out');
      });
      atMicrotask(k + 1, () => reply.reject(new TypeError('Failed to fetch')));
      await flush(40);
      if (!isSessionFencedError(err) || err instanceof TypeError) bad.push({ k, err: String(err) });
    }
    check('D5 a network rejection settling after the session ended is unconfirmed, never the raw TypeError (13 offsets)', bad.length === 0, bad);
  }
  // D6: abort.
  {
    const store = new SessionStore();
    store.confirmSignedIn();
    let signal: AbortSignal | undefined;
    const t = createTransport(store, ((_: unknown, init?: RequestInit) => ((signal = init?.signal ?? undefined), new Promise(() => undefined))) as any);
    t.dispatch('/x', undefined, () => undefined);
    const before = signal?.aborted;
    store.startSignOut();
    const duringSignOut = signal?.aborted;
    store.endSignOut('signed_out');
    check('D6 the generation AbortSignal is attached, survives a pending sign-out, and fires when the session ends', before === false && duringSignOut === false && signal?.aborted === true);
  }
  // D8: the generation boundary -- work of session N never dispatches or delivers in session N+1.
  {
    const store = new SessionStore();
    store.confirmSignedIn();
    const reply = deferred<Response>();
    let outcome: ApiOutcome | null = null;
    createTransport(store, (() => reply.promise) as any).dispatch('/x', undefined, (o) => (outcome = o));
    store.startSignOut();
    store.endSignOut('signed_out');
    store.confirmSignedIn(); // a NEW session is active
    reply.resolve(new Response('{}', { status: 200 }));
    await flush();
    const store2 = new SessionStore();
    store2.confirmSignedIn();
    store2.startSignOut();
    const sent: string[] = [];
    let outcome2: ApiOutcome | null = null;
    createTransport(store2, ((i: string) => (sent.push(i), Promise.resolve(new Response('{}')))) as any).dispatch('/y', undefined, (o) => (outcome2 = o));
    store2.endSignOut('signed_out');
    store2.confirmSignedIn();
    await flush();
    check('D8 generation boundary: a response of session N arriving while session N+1 is active is unconfirmed, never delivered', (outcome as any)?.kind === 'unconfirmed' && store.generation === 2, { outcome, generation: store.generation });
    check('D8 generation boundary: a request of session N held during its sign-out is never sent in session N+1', sent.length === 0 && (outcome2 as any)?.kind === 'not_dispatched', { sent, outcome2 });
  }
  // D7: ownerless verification.
  {
    const run = async (answer: 'unknown' | 'signed_in' | 'signed_out', owned: boolean) => {
      const store = new SessionStore();
      let checks = 0;
      store.setVerifier(async () => (checks++, answer));
      if (owned) store.attachOwner();
      const sent: string[] = [];
      let out: ApiOutcome | null = null;
      createTransport(store, ((i: string) => (sent.push(i), Promise.resolve(new Response('{}')))) as any).dispatch('/x', undefined, (o) => (out = o));
      await flush(40);
      return { checks, sent: sent.length, kind: (out as any)?.kind ?? 'held', reason: (out as any)?.reason };
    };
    const unknown = await run('unknown', false);
    const signedIn = await run('signed_in', false);
    const signedOut = await run('signed_out', false);
    const ownedUnknown = await run('unknown', true);
    check('D7 ownerless: one designated verification; unknown -> not_dispatched(unverified), nothing sent', unknown.checks === 1 && unknown.sent === 0 && unknown.kind === 'not_dispatched' && unknown.reason === 'unverified', unknown);
    check('D7 ownerless: signed in -> dispatched once; signed out -> not_dispatched', signedIn.sent === 1 && signedIn.kind === 'response' && signedOut.sent === 0 && signedOut.kind === 'not_dispatched', { signedIn, signedOut });
    check('D7 owned (Home): the transport never verifies on its own and holds the request', ownedUnknown.checks === 0 && ownedUnknown.sent === 0 && ownedUnknown.kind === 'held', ownedUnknown);
  }
}

// ---- mounted Home ---------------------------------------------------------------------------------
type Reply = { status: number; body: unknown };
type Handler = (body: any) => Reply | Promise<Reply>;
const calls: Array<{ method: string; url: string; at: number; lifecycle: string }> = [];
let seq = 0;
const handlers = new Map<string, Handler>();
const userA = { id: 'u-r8-a', email: 'r8a@example.test', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' };
const userB = { id: 'u-r8-b', email: 'r8b@example.test', cityName: 'Kochi', latitude: 9.93, longitude: 76.26, timezone: 'Asia/Kolkata' };
const session = (u: unknown): Reply => ({ status: 200, body: { user: u, onboardingResolved: true } });
function defaults() {
  handlers.clear();
  handlers.set('GET /api/auth/session', () => session(userA));
  for (const u of ['/api/plans', '/api/habit-logs', '/api/habits', '/api/people', '/api/cities/custom']) handlers.set(`GET ${u}`, () => ({ status: 200, body: [] }));
  handlers.set('GET /api/location/search', () => ({ status: 200, body: { results: [] } }));
  handlers.set('POST /api/habit-logs', () => ({ status: 201, body: {} }));
  handlers.set('POST /api/auth/logout', () => ({ status: 200, body: { loggedOut: true } })); // 39309: the real route's body
}
// 39310: like a browser, an aborted request rejects with AbortError (its server-side effect stays unknown).
const abortable = <T>(p: Promise<T>, signal?: AbortSignal | null): Promise<T> => !signal ? p : new Promise<T>((resolve, reject) => {
  const onAbort = () => { const e = new Error('The operation was aborted.'); e.name = 'AbortError'; reject(e); };
  if (signal.aborted) return onAbort();
  signal.addEventListener('abort', onAbort, { once: true });
  p.then(resolve, reject);
});
(global as any).fetch = async (input: string, init?: { method?: string; body?: string; signal?: AbortSignal | null }) => abortable(fetchAnswer(input, init), init?.signal);
const fetchAnswer = async (input: string, init?: { method?: string; body?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input);
  calls.push({ method, url, at: ++seq, lifecycle: sessionStore.lifecycle });
  let body: any;
  try {
    body = init?.body ? JSON.parse(init.body) : undefined;
  } catch {
    body = undefined;
  }
  const h = handlers.get(`${method} ${url.split('?')[0]}`);
  const r = h ? await h(body) : { status: 404, body: {} };
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};
function held() {
  const d = deferred<Reply>();
  let started = false;
  return { handler: () => ((started = true), d.promise), release: (r: Reply) => d.resolve(r), fail: (e: unknown) => d.reject(e), started: () => started };
}
async function settle(n = 25) {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}
async function until(cond: () => boolean, ms = 5000) {
  const t0 = Date.now();
  while (!cond() && Date.now() - t0 < ms) await settle(2);
  return cond();
}
const Page = require('../apps/web/app/page').default;
function walk(container: HTMLElement, visit: (f: any) => boolean | void) {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
  const hostRoot = key ? (container as any)[key] : null;
  const stack = [hostRoot?.stateNode?.current ?? hostRoot];
  while (stack.length) {
    const f = stack.pop();
    if (!f) continue;
    if (visit(f) === true) return f;
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return null;
}
const findFiber = (c: HTMLElement, pred: (f: any) => boolean) => walk(c, (f) => pred(f));
/** Every hook state of every mounted component, serialized (the whole live tree). */
function treeState(container: HTMLElement): string {
  const out: string[] = [];
  walk(container, (f) => {
    if (typeof f.type !== 'function') return;
    for (let h = f.memoizedState; h; h = h.next) {
      try {
        out.push(JSON.stringify(h?.memoizedState) ?? '');
      } catch {
        /* DOM refs */
      }
    }
  });
  return out.join('\n');
}
const text = (r: HTMLElement) => r.textContent ?? '';
const btn = (r: HTMLElement, t: string) => [...r.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === t) as HTMLButtonElement | undefined;
// AURA-UX-02-I1: a section of the five-section navigation dock (Home, Plan, Ask Aura, Explore, You), by its visible label.
const navButton = (r: HTMLElement, label: string) => [...r.querySelectorAll('nav[aria-label="Primary"] button')].find((b) => (b.textContent ?? '').trim() === label) as HTMLButtonElement | undefined;
const btnHas = (r: HTMLElement, t: string) => [...r.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(t)) as HTMLButtonElement | undefined;
const SIGN_IN = 'Sign in with your email';
const queue = () => {
  try {
    return JSON.parse(mem.get('offline_habit_queue') ?? '[]') as any[];
  } catch {
    return [];
  }
};
async function fresh() {
  await freshDeviceStoreForTests();
  defaults();
  calls.length = 0;
  mem.clear();
  __resetSessionStoreForTests();
  const h = await mount(React.createElement(Page));
  await settle(40);
  return { h, root: h.container as HTMLElement };
}
const dash = (root: HTMLElement) => findFiber(root, (f) => typeof f.memoizedProps?.onLogActivity === 'function' && typeof f.memoizedProps?.onPlanCompleted === 'function')?.memoizedProps;
async function signOutVia(root: HTMLElement) {
  await click(navButton(root, 'You')!);
  await settle();
  await click(btn(root, 'Sign out')!);
}

async function mounted() {
  // M1: live write vs confirmed logout, every settle order.
  for (const order of ['write-201-first', 'logout-first', 'write-neterr-first', 'logout-then-neterr'] as const) {
    const { h, root } = await fresh();
    const write = held();
    const logout = held();
    handlers.set('POST /api/habit-logs', write.handler);
    let outcome: unknown;
    let p: Promise<unknown> | undefined;
    await act(async () => {
      p = Promise.resolve(dash(root).onLogActivity(`R8 walk ${order}`)).then((v: unknown) => (outcome = v), (e: unknown) => (outcome = e));
    });
    await until(() => write.started());
    handlers.set('POST /api/auth/logout', logout.handler);
    // 39310: sign-out waits for the in-flight write (aborted at the transition: unconfirmed) and then asks before
    // discarding this account's unresolved activity; the user confirms.
    const asked: string[] = [];
    (window as any).confirm = (m: string) => { asked.push(m); return true; };
    await signOutVia(root);
    await until(() => logout.started());
    await act(async () => {
      const w = () => (order.includes('neterr') ? write.fail(new TypeError('Failed to fetch')) : write.release({ status: 201, body: {} }));
      if (order === 'write-201-first' || order === 'write-neterr-first') {
        w();
        logout.release({ status: 200, body: { loggedOut: true } });
      } else {
        logout.release({ status: 200, body: { loggedOut: true } });
        w();
      }
    });
    await act(async () => {
      await Promise.race([p, new Promise((r) => setTimeout(r, 5000))]);
    });
    await settle(20);
    const msg = outcome instanceof Error ? outcome.message : String(outcome);
    check(`M1 [${order}] no queue entry is created by the stale outcome`, !mem.has('offline_habit_queue'), queue());
    check(`M1 [${order}] the next (signed-out) tree holds nothing of it`, text(root).includes(SIGN_IN) && !treeState(root).includes(`R8 walk ${order}`));
    // 39310: the write was dispatched, so it is UNRESOLVED (kept for its own account, never retried automatically) --
    // never "not logged"; sign-out asked before discarding it.
    check(`M1 [${order}] the dispatched write is never reported as "not logged": it is unresolved, and sign-out asked before discarding it`, outcome === 'unresolved' && !/not logged/i.test(msg) && asked.length === 1, { msg, asked });
    await h.unmount();
  }

  // M2: already-mounted child with a held request, and a pending debounce, across a sign-out.
  {
    const { h, root } = await fresh();
    await click(navButton(root, 'You')!);
    await settle();
    const cities = held();
    handlers.set('GET /api/cities/custom', cities.handler);
    await click(btnHas(root, 'Location & time')!);
    await until(() => cities.started());
    const input = root.querySelector('#location-picker-search') as HTMLInputElement;
    await typeInto(input, 'Kollam'); // debounce pending (400 ms)
    await click(btn(root, 'Sign out')!);
    await settle(10);
    const mark = seq;
    await settle(60); // well past the debounce
    await act(async () => cities.release({ status: 200, body: [{ id: 'c1', cityName: 'R8-STALE-CITY' }] }));
    await settle(20);
    const after = calls.filter((c) => c.at > mark);
    check('M2 the pending debounce of the already-mounted Location Picker sends nothing after the sign-out (its tree was unmounted)', !after.some((c) => c.url.startsWith('/api/location/search')), after);
    check('M2 the already-mounted child\'s held response reaches no tree, state or DOM after the sign-out', text(root).includes(SIGN_IN) && !treeState(root).includes('R8-STALE-CITY') && !text(root).includes('R8-STALE-CITY'));
    check('M2 no authenticated request at all is sent by the old tree after the confirmed sign-out', after.every((c) => c.lifecycle !== 'signed_out' || c.url === '/api/auth/session'), after);
    await h.unmount();
  }

  // M3: account switch A -> B in the same page.
  {
    const { h, root } = await fresh();
    const plans = held();
    const myDay = held();
    handlers.set('GET /api/plans', plans.handler);
    handlers.set('GET /api/my-day', myDay.handler);
    await act(async () => {
      void Promise.resolve(dash(root).onPlanCompleted()).catch(() => undefined);
    });
    await until(() => plans.started() && myDay.started());
    await click(navButton(root, 'You')!);
    await settle();
    await click(btnHas(root, 'Location & time')!);
    await settle(5);
    await typeInto(root.querySelector('#location-picker-search') as HTMLInputElement, 'A-only query');
    await click(btn(root, 'Sign out')!);
    await settle(20);
    const generationAfterA = sessionStore.generation;
    // B signs in through the sign-in screen's own completion path.
    handlers.set('GET /api/auth/session', () => session(userB));
    handlers.set('GET /api/plans', () => ({ status: 200, body: [] }));
    handlers.set('GET /api/my-day', () => ({ status: 200, body: {} }));
    const login = findFiber(root, (f) => typeof f.memoizedProps?.onLoggedInCheck === 'function');
    await act(async () => {
      await login.memoizedProps.onLoggedInCheck();
    });
    await settle(40);
    const bMark = seq;
    await act(async () => {
      plans.release({ status: 200, body: [{ id: 'a-plan', title: 'R8-A-PRIVATE plan', status: 'UPCOMING', startAt: new Date().toISOString(), endAt: new Date(Date.now() + 36e5).toISOString() }] });
      myDay.release({ status: 200, body: { date: '2026-11-29', agenda: [{ id: 'a', title: 'R8-A-PRIVATE agenda' }], story: { headline: 'R8-A-PRIVATE story' } } });
    });
    await settle(60);
    const bState = treeState(root);
    check('M3 B is signed in on a NEW generation (A\'s tree was replaced)', sessionStore.generation > generationAfterA && bState.includes('u-r8-b') && !bState.includes('u-r8-a'), { gen: sessionStore.generation, generationAfterA });
    check('M3 A\'s delayed responses never reach B\'s tree, state or DOM', !bState.includes('R8-A-PRIVATE') && !text(root).includes('R8-A-PRIVATE'));
    check('M3 A\'s pending debounced callback sends nothing under B', !calls.filter((c) => c.at > bMark).some((c) => c.url.includes('A-only')), calls.filter((c) => c.at > bMark));
    await h.unmount();
  }

  // M4: failed logout keeps the generation and the signed-in tree.
  {
    const { h, root } = await fresh();
    const gen = sessionStore.generation;
    const homeBefore = findFiber(root, (f) => typeof f.type === 'function' && f.type.name === 'HomeApp');
    handlers.set('POST /api/auth/logout', () => ({ status: 503, body: {} }));
    await signOutVia(root);
    await until(() => text(root).includes("Couldn't sign out. Try again."), 6000);
    await settle(20);
    const homeAfter = findFiber(root, (f) => typeof f.type === 'function' && f.type.name === 'HomeApp');
    check('M4 a failed logout keeps the session generation and the same mounted tree (signed-in presentation)', sessionStore.generation === gen && !!homeAfter && homeAfter.stateNode === homeBefore.stateNode && (homeAfter === homeBefore || homeAfter.alternate === homeBefore) && !text(root).includes(SIGN_IN));
    await h.unmount();
  }
}

// ---- source guards --------------------------------------------------------------------------------
function guards() {
  const fs = require('fs');
  const path = require('path');
  const web = path.join(__dirname, '../apps/web');
  const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const graph = (entry: string) => {
    const seen = new Set<string>();
    (function walkFile(f: string) {
      if (seen.has(f)) return;
      seen.add(f);
      let s: string;
      try {
        s = fs.readFileSync(f, 'utf8');
      } catch {
        return;
      }
      for (const m of s.matchAll(/(?:from\s+|import\()\s*["'](\.[^"']+)["']/g)) {
        const p = path.resolve(path.dirname(f), m[1]);
        for (const e of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
          if (fs.existsSync(p + e) && fs.statSync(p + e).isFile()) {
            walkFile(p + e);
            break;
          }
        }
      }
    })(path.join(web, entry));
    return [...seen];
  };
  const home = graph('app/page.tsx').filter((f) => !f.includes('/packages/'));
  // Designated raw paths (exact): session check + logout in the page; the platform lookup in the transport
  // (and its ownerless verifier); sign-in (LoginScreen); telemetry (trackEvent).
  const allow: Record<string, RegExp[]> = {
    // 39309 (AUTH + Android convergence): the designated paths are the session check and the ONE sign-out path
    // (lib/signOut.ts performSignOut: account-bound logout + reconciling session read, both /api/auth/*); the facade's
    // designated session check (lib/accountSession.ts fetchVerifiedSession) and sign-in (lib/signInCode.ts, used by
    // LoginScreen) -- all on exempt /api/auth/* routes.
    'app/page.tsx': [/fetchSessionBootstrap<[^>]*>>?\(\(input, init\) => fetch\(input, init\)\)/, /fetch: \(url, init\) => fetch\(url, init\),/],
    'lib/apiTransport.ts': [/globalThis\.fetch\(input, init\)/],
    'lib/accountSession.ts': [/export async function fetchVerifiedSession\(fetchImpl: typeof fetch = \(i, n\) => fetch\(i, n\)/],
    'lib/signInCode.ts': [/export async function verifySignInCode\(.*fetchImpl: typeof fetch = \(i, n\) => fetch\(i, n\)/],
    'lib/trackEvent.ts': [/fetch\('\/api\/product-events'/],
  };
  const violations: string[] = [];
  const aliases: string[] = [];
  for (const f of home) {
    const rel = path.relative(web, f);
    const code = strip(fs.readFileSync(f, 'utf8'));
    code.split('\n').forEach((line: string, i: number) => {
      if (/(?<![\w.$])fetch\(/.test(line) || /globalThis\.fetch\(|window\.fetch\(|self\.fetch\(/.test(line)) {
        if (!(allow[rel] ?? []).some((re) => re.test(line))) violations.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
      }
      if (rel !== 'lib/apiTransport.ts' && (/\b(?:window|globalThis|self|global)\s*\.\s*fetch\b/.test(line) || /\[\s*['"`]fetch['"`]\s*\]/.test(line) || /=\s*fetch\s*[;,)]/.test(line) || /\bfetch\s*\.\s*(?:bind|call|apply)\b/.test(line)))
        aliases.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  check(`G1 no raw authenticated fetch in the ${home.length} modules reachable from Home (designated paths only)`, violations.length === 0, violations);
  check('G2 no fetch alias (window/globalThis/self .fetch, bracket access, `= fetch`, bind/call/apply) outside the transport', aliases.length === 0, aliases);
  const all: string[] = [];
  (function walkDir(d: string) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.next', 'android', 'ios', 'public'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walkDir(p);
      else if (/\.(ts|tsx)$/.test(e.name)) all.push(p);
    }
  })(web);
  // Pre-existing, separately approved exception (AURA-PALM-G5-I1): the MediaPipe cross-origin guard wraps fetch only
  // while a detector is alive, rejects third-party origins and passes same-origin requests through untouched.
  const reassignAllow = new Set(['lib/palm-analysis/networkGuard.ts']);
  const reassign = all
    .filter((f) => /\.\s*fetch\s*=(?!=)|defineProperty\([^)]*['"`]fetch['"`]/.test(strip(fs.readFileSync(f, 'utf8'))))
    .map((f) => path.relative(web, f))
    .filter((r) => !reassignAllow.has(r));
  check('G3 no window/globalThis fetch reassignment anywhere in apps/web source (only the pre-existing Palm cross-origin guard)', reassign.length === 0, reassign);
  const page = strip(fs.readFileSync(path.join(web, 'app/page.tsx'), 'utf8'));
  // I2-R9: the shell also provides that generation's session operation to the keyed tree.
  check('G4 the Home page is the session shell: the authenticated tree is keyed by the session generation', /export default function DashboardPage\(\) \{\s*const generation = useSyncExternalStore\(sessionStore\.subscribe, \(\) => sessionStore\.generation, \(\) => 0\);[\s\S]{0,400}<SessionOperationProvider operation=\{operation\}>\s*<HomeApp key=\{generation\} \/>/.test(page));
  const writes = page.split('\n').filter((l) => /localStorage\.(setItem|removeItem)\(\s*'offline_habit_queue'/.test(l)).length;
  // I2-R9: bound through the tree's session operation (sessionOp.run = runIfCurrent of its originating generation).
  const fenced = (page.match(/sessionOp\.run\(\(\) => \{[\s\S]*?\n\s*\}\);/g) ?? []).join('\n');
  const fencedWrites = fenced.split('\n').filter((l) => /localStorage\.(setItem|removeItem)\(\s*'offline_habit_queue'/.test(l)).length;
  // 39310 offline contract: Home never writes (or replays) the shared legacy queue; activity is an account-bound
  // operation (lib/activitySync.ts submitActivityLog, bound to the account the user acted under).
  check('G5 (39310) Home writes the shared legacy offline queue nowhere; activity goes through the account-bound operation path', writes === 0 && fencedWrites === 0 && /submitActivityLog\(/.test(page) && !/localStorage\.getItem\(\s*'offline_habit_queue'/.test(page), { writes, fencedWrites });
  const transport = strip(fs.readFileSync(path.join(web, 'lib/apiTransport.ts'), 'utf8'));
  const core = transport.slice(transport.indexOf('export function createTransport'), transport.indexOf('const shared ='));
  check('G6 the transport dispatch/delivery path contains no await (the final check and the fetch call are one synchronous step)', core.length > 500 && !/\bawait\b/.test(core) && !/\basync\b/.test(core));
}

(async () => {
  guards();
  await hostile();
  await mounted();
})()
  .catch((err) => {
    console.error(err);
    failures++;
  })
  .finally(() => {
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  });
