/**
 * AURA-AUTH-SESSION-01-I2-R9 (39280) -- session operation ownership, on the
 * R8 session authority (lib/sessionStore.ts), transport (lib/apiTransport.ts)
 * and the session operation context (lib/sessionOperation.tsx), including the
 * ACTUAL mounted Home and Plan.
 *
 *   V1-V5 verification ownership: logout invalidates earlier checks; a superseded
 *         or out-of-order answer never changes the session; an old check never
 *         reactivates a signed-out session; failed-logout recovery and a later
 *         sign-in still work (the 39279 stale-verification witness included).
 *   C1-C4 actual Promise consumers, logout between settlement and the consumer
 *         (the 39279 consumer witness ordering): state, storage/queue, navigation,
 *         telemetry and outcome delivery are refused at the point of effect.
 *   O1-O3 multi-step operations: a later request of an operation from A never
 *         dispatches under B, after awaits, timers and callbacks; the R8 ambient
 *         form would have (control).
 *   M1-M2 mounted: a component's guarded state after its session ended; Plan bulk
 *         skip across A -> B ends (W6), and Home's multi-step CHECK -> save (W5).
 *   W1-W4 Plan / Home write outcomes: never sent, sent but unconfirmed, confirmed
 *         success, confirmed failure -- never collapsed (W7, W8 included).
 *   G1-G7 AST source guards over every module reachable from Home.
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/authSessionI2R9OperationJsdom.test.ts
 */
import { React, mount, click, act } from './jsdomReactHarness';
import { freshDeviceStoreForTests } from './clientSessionTestSupport';
import { SessionStore, sessionStore, __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';
import { createTransport, ambientApiFetch } from '../apps/web/lib/apiTransport';
import { createSessionOperation, classifyFetchWrite, useSessionState } from '../apps/web/lib/sessionOperation';

const mem = new Map<string, string>();
const ls = { getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null), setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear(), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
Object.defineProperty(global, 'localStorage', { value: ls, configurable: true });
Object.defineProperty((global as any).window, 'localStorage', { value: ls, configurable: true });

let passes = 0;
let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 400) : ''}`);
  if (ok) passes++;
  else failures++;
}
setTimeout(() => { console.log('FAIL WATCHDOG the run did not finish within 480 s'); console.log(`\n${passes} passed, ${failures + 1} failed`); process.exit(1); }, 480000).unref();
const turn = () => new Promise((r) => setImmediate(r));
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

// ---- verification ownership ---------------------------------------------------------------------
async function verification() {
  {
    // The exact 39279 witness: begin verification, complete a logout, resolve the old verification.
    const store = new SessionStore();
    const v = deferred<'signed_in' | 'signed_out' | 'unknown'>();
    store.setVerifier(() => v.promise);
    store.ensureVerified();
    store.startSignOut();
    store.endSignOut('signed_out');
    v.resolve('signed_in');
    await turn();
    check('V1 [39279 witness] a verification started before a logout can never reactivate the signed-out session', store.lifecycle === 'signed_out' && store.generation === 1, { lifecycle: store.lifecycle, generation: store.generation });
  }
  {
    const store = new SessionStore();
    const t1 = store.beginVerification();
    const t2 = store.beginVerification();
    const appliedNewer = store.completeVerification(t2, 'signed_in');
    const appliedOlder = store.completeVerification(t1, 'signed_out');
    check('V2 out of order: a later-started check applied first makes the earlier one superseded (it cannot sign the session out)', appliedNewer && !appliedOlder && store.lifecycle === 'active', { appliedNewer, appliedOlder, lifecycle: store.lifecycle });
  }
  {
    const store = new SessionStore();
    const t1 = store.beginVerification();
    const t2 = store.beginVerification();
    const a1 = store.completeVerification(t1, 'signed_in');
    const a2 = store.completeVerification(t2, 'signed_in');
    check('V3 overlapping checks in order both apply (no false rejection)', a1 && a2 && store.lifecycle === 'active');
  }
  {
    const store = new SessionStore();
    store.completeVerification(store.beginVerification(), 'signed_in');
    const during = store.beginVerification();
    const before = store.beginVerification();
    store.startSignOut();
    const duringNull = store.beginVerification() === null;
    store.endSignOut('failed'); // unverified: legitimate recovery
    const stale = store.completeVerification(before, 'signed_in');
    const recovery = store.beginVerification();
    const recovered = store.completeVerification(recovery, 'signed_in');
    check('V4 a logout invalidates every earlier check; no check starts mid-logout; failed-logout recovery still verifies', !stale && duringNull && recovered && store.lifecycle === 'active' && !store.completeVerification(during, 'signed_out'), { stale, duringNull, recovered, lifecycle: store.lifecycle });
  }
  {
    const store = new SessionStore();
    store.completeVerification(store.beginVerification(), 'signed_in');
    const old = store.beginVerification();
    store.startSignOut();
    store.endSignOut('signed_out');
    const oldApplied = store.completeVerification(old, 'signed_in');
    const signIn = store.completeVerification(store.beginVerification(), 'signed_in');
    check('V5 after a confirmed logout an old check cannot reactivate; a NEW sign-in check does (new generation)', !oldApplied && signIn && store.lifecycle === 'active' && store.generation === 2, { oldApplied, signIn, lifecycle: store.lifecycle, generation: store.generation });
  }
}

// ---- actual Promise consumers ---------------------------------------------------------------------
async function consumers() {
  for (const kind of ['success', 'rejection'] as const) {
    const store = new SessionStore();
    store.confirmSignedIn();
    const wire = deferred<Response>();
    const transport = createTransport(store, (() => wire.promise) as any);
    const op = createSessionOperation(store, transport, store.generation);
    const effects: string[] = [];
    let mutated = false;
    const consumer = (async () => {
      try {
        await op.fetch('synthetic');
      } catch {
        /* the consumer resumes either way */
      }
      // The consumer resumes AFTER the logout (39279 ordering). Every effect is checked at its own point:
      if (op.deliver(() => (mutated = true))) effects.push('deliver');
      if (op.run(() => mem.set('r9-queue', 'stale'))) effects.push('storage');
      if (op.track('PLAN_RESULT_SELECTED')) effects.push('telemetry');
      if (op.navigate('/plan-day')) effects.push('navigation');
      return { lifecycle: store.lifecycle };
    })();
    if (kind === 'success') wire.resolve(new Response('ok'));
    else wire.reject(new TypeError('synthetic network error'));
    queueMicrotask(() => {
      store.startSignOut();
      store.endSignOut('signed_out');
    });
    const r = await consumer;
    check(`C1 [39279 witness ordering, ${kind}] a consumer resuming after the logout performs NO effect (state, storage, telemetry, navigation)`, r.lifecycle === 'signed_out' && effects.length === 0 && !mutated && !mem.has('r9-queue'), { effects, lifecycle: r.lifecycle });
  }
  {
    // Mounted: a component's guarded state, logout between settlement and the consumer.
    __resetSessionStoreForTests();
    sessionStore.confirmSignedIn();
    const wire = deferred<Response>();
    const platform = (global as any).fetch;
    (global as any).fetch = () => wire.promise;
    let setter: ((v: string) => void) | null = null;
    let fetchOf: typeof fetch | null = null;
    const { useSessionFetch } = require('../apps/web/lib/sessionOperation');
    function Probe() {
      const [value, setValue] = useSessionState('initial');
      setter = setValue;
      fetchOf = useSessionFetch();
      return React.createElement('span', { id: 'r9-probe' }, value);
    }
    const h = await mount(React.createElement(Probe));
    await act(async () => {
      const consumer = (async () => {
        const res = await fetchOf!('/api/plans');
        void res;
        setter!('stale-after-logout');
      })().catch(() => undefined);
      wire.resolve(new Response('[]'));
      queueMicrotask(() => {
        sessionStore.startSignOut();
        sessionStore.endSignOut('signed_out');
      });
      await consumer;
    });
    const shown = (h.container as HTMLElement).querySelector('#r9-probe')?.textContent;
    check('C2 mounted consumer: a guarded state setter called after the session ended changes nothing (still mounted)', shown === 'initial', shown);
    (global as any).fetch = platform;
    await h.unmount();
  }
  {
    // Telemetry through the real trackEvent (production path) after the logout.
    __resetSessionStoreForTests();
    sessionStore.confirmSignedIn();
    const sent: string[] = [];
    const platform = (global as any).fetch;
    const wire = deferred<Response>();
    (global as any).fetch = (u: string) => (String(u) === '/api/product-events' ? (sent.push(sessionStore.lifecycle), Promise.resolve(new Response('{}'))) : wire.promise);
    const op = createSessionOperation();
    const handler = (async () => {
      await op.fetch('/api/plans', { method: 'POST' }).catch(() => undefined);
      op.track('PLAN_RESULT_SELECTED', { metadata: { mode: 'R9' } });
    })();
    wire.resolve(new Response('{}', { status: 201 }));
    queueMicrotask(() => {
      sessionStore.startSignOut();
      sessionStore.endSignOut('signed_out');
    });
    await handler;
    await turn();
    (global as any).fetch = platform;
    check('C3 [W9 production path] deferred authenticated telemetry is not sent after the logout', sent.length === 0, sent);
  }
  {
    // Body consumption through the operation, logout between body settlement and the consumer.
    const store = new SessionStore();
    store.confirmSignedIn();
    const body = deferred<unknown>();
    const res = new Response('{}');
    (res as any).json = () => body.promise;
    const op = createSessionOperation(store, createTransport(store, (() => Promise.resolve(res)) as any), store.generation);
    const r = await op.fetch('/x');
    let applied = false;
    const consumer = (async () => {
      try {
        await r.json();
      } catch {
        /* fenced */
      }
      op.deliver(() => (applied = true));
    })();
    body.resolve({ v: 1 });
    queueMicrotask(() => {
      store.startSignOut();
      store.endSignOut('signed_out');
    });
    await consumer;
    check('C4 body consumption: a consumer resuming after the logout delivers nothing', !applied);
  }
}

// ---- multi-step operations --------------------------------------------------------------------------
async function multiStep() {
  for (const step of ['await', 'timer', 'callback'] as const) {
    const store = new SessionStore();
    store.confirmSignedIn(); // A, generation 0
    const sent: Array<{ url: string; generation: number }> = [];
    const transport = createTransport(store, ((u: string) => (sent.push({ url: String(u), generation: store.generation }), Promise.resolve(new Response('{}')))) as any);
    const op = createSessionOperation(store, transport, store.generation);
    const gate = deferred<void>();
    const second = (async () => {
      await op.fetch('/step-1');
      if (step === 'await') await gate.promise;
      if (step === 'timer') await new Promise<void>((r) => setTimeout(() => gate.promise.then(r), 0));
      if (step === 'callback') await new Promise<void>((r) => gate.promise.then(() => setTimeout(r, 0)));
      return op.fetch('/step-2').then(() => 'sent', (e) => e.name);
    })();
    await turn();
    store.startSignOut();
    store.endSignOut('signed_out');
    store.confirmSignedIn(); // B: a NEW active generation
    gate.resolve();
    const r = await second;
    const underB = sent.filter((x) => x.url === '/step-2');
    check(`O1 [${step}] an operation from A never dispatches its next request under B (it is not sent)`, underB.length === 0 && r === 'SessionNotDispatchedError', { underB, r, generation: store.generation });
  }
  {
    // The bulk-skip sequence helper itself ENDS when its originating session is no longer current.
    const { collectSkipAllOutcomes } = require('../apps/web/lib/homeMissedRecovery');
    let current = true;
    const attempted: string[] = [];
    const outcomes = await collectSkipAllOutcomes(['a', 'b', 'c'], () => false, async (id: string) => { attempted.push(id); current = false; return 'SKIPPED'; }, () => current);
    check('O4 the bulk sequence ends once its session is no longer current: remaining items NOT_SENT, never attempted', attempted.join() === 'a' && JSON.stringify(outcomes) === JSON.stringify(['SKIPPED', 'NOT_SENT', 'NOT_SENT']), { attempted, outcomes });
  }
  {
    // Control: the R8 AMBIENT form re-acquires the current session -- the defect the operation removes.
    const store = new SessionStore();
    store.confirmSignedIn();
    const sent: number[] = [];
    const t = createTransport(store, (() => (sent.push(store.generation), Promise.resolve(new Response('{}')))) as any);
    await t.fetch('/step-1');
    store.startSignOut();
    store.endSignOut('signed_out');
    store.confirmSignedIn();
    await t.fetch('/step-2');
    check('O2 control: the ambient (R8) transport WOULD send step 2 under the new session -- hence Home never uses it', sent.length === 2 && sent[1] === 2, sent);
  }
  {
    const store = new SessionStore();
    store.confirmSignedIn();
    const opA = createSessionOperation(store, createTransport(store, (() => Promise.resolve(new Response('{}'))) as any), store.generation);
    store.startSignOut();
    store.endSignOut('failed');
    store.confirmSignedIn(); // the SAME session re-verified (generation unchanged)
    const r = await opA.fetch('/after-recovery').then(() => 'sent', (e) => e.name);
    check('O3 a failed logout + definitive recovery keeps the operation usable (same generation)', r === 'sent' && opA.isCurrent(), r);
  }
}

// ---- mounted Home / Plan --------------------------------------------------------------------------
type Reply = { status: number; body: unknown };
const calls: Array<{ method: string; url: string; generation: number; lifecycle: string; body?: any }> = [];
const handlers = new Map<string, (body: any) => any>();
const A = { id: 'u-r9-a', email: 'r9a@example.test', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' };
const B = { id: 'u-r9-b', email: 'r9b@example.test', cityName: 'Kochi', latitude: 9.93, longitude: 76.26, timezone: 'Asia/Kolkata' };
const session = (u: unknown): Reply => ({ status: 200, body: { user: u, onboardingResolved: true } });
const past = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
const missed = (id: string) => ({ id, title: `R9 missed ${id}`, activityType: 'Walk', plannedStartAt: past(30), plannedEndAt: past(29), status: 'UPCOMING', durationMinutes: 60, windowType: 'NEUTRAL' });
function defaults() {
  handlers.clear();
  handlers.set('GET /api/auth/session', () => session(A));
  for (const u of ['/api/plans', '/api/habit-logs', '/api/habits', '/api/people', '/api/goals', '/api/aura-moments']) handlers.set(`GET ${u}`, () => ({ status: 200, body: [] }));
  handlers.set('POST /api/auth/logout', () => ({ status: 200, body: { loggedOut: true } })); // 39309: the real route's body
  handlers.set('POST /api/product-events', () => ({ status: 200, body: {} }));
}
const mockFetch = async (input: string, init?: { method?: string; body?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input);
  let body: any;
  try { body = init?.body ? JSON.parse(init.body) : undefined; } catch { body = undefined; }
  calls.push({ method, url, generation: sessionStore.generation, lifecycle: sessionStore.lifecycle, body });
  const key = `${method} ${url.split('?')[0]}`;
  const h = handlers.get(key) ?? (/^\/api\/plans\/[^/]+\/(skip|log)$/.test(url.split('?')[0]) ? handlers.get(`${method} /api/plans/:id/${url.split('/').pop()}`) : undefined);
  const r: any = h ? await h(body) : { status: 404, body: {} };
  if (r instanceof Response) return r;
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};
function held() { const d = deferred<Reply>(); let started = false; return { handler: () => ((started = true), d.promise), release: (r: Reply) => d.resolve(r), fail: (e: unknown) => d.reject(e), started: () => started }; }
async function settle(n = 25) { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
async function until(cond: () => boolean, ms = 5000) { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await settle(2); return cond(); }
const Page = require('../apps/web/app/page').default;
function findFiber(container: HTMLElement, pred: (f: any) => boolean): any {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
  const hostRoot = key ? (container as any)[key] : null;
  const stack = [hostRoot?.stateNode?.current ?? hostRoot];
  while (stack.length) { const f = stack.pop(); if (!f) continue; if (pred(f)) return f; if (f.sibling) stack.push(f.sibling); if (f.child) stack.push(f.child); }
  return null;
}
const text = (r: HTMLElement) => r.textContent ?? '';
const btn = (r: HTMLElement, t: string) => [...r.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === t) as HTMLButtonElement | undefined;
// AURA-UX-02-I1: a section of the five-section navigation dock (Home, Plan, Ask Aura, Explore, You), by its visible label.
const navButton = (r: HTMLElement, label: string) => [...r.querySelectorAll('nav[aria-label="Primary"] button')].find((b) => (b.textContent ?? '').trim() === label) as HTMLButtonElement | undefined;
const btnHas = (r: HTMLElement, t: string) => [...r.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(t)) as HTMLButtonElement | undefined;
async function freshPage(plans: unknown[] = []) {
  await freshDeviceStoreForTests(); // 39310: one scenario's account-bound activity never leaks into the next
  defaults();
  handlers.set('GET /api/plans', () => ({ status: 200, body: plans }));
  calls.length = 0;
  mem.clear();
  __resetSessionStoreForTests();
  (global as any).fetch = mockFetch;
  const h = await mount(React.createElement(Page));
  await settle(40);
  return { h, root: h.container as HTMLElement };
}
async function switchToB(root: HTMLElement) {
  if (!btn(root, 'Sign out')) { await click(navButton(root, 'You')!); await settle(); }
  await click(btn(root, 'Sign out')!);
  await settle(30);
  handlers.set('GET /api/auth/session', () => session(B));
  const login = findFiber(root, (f) => typeof f.memoizedProps?.onLoggedInCheck === 'function');
  await act(async () => { await login.memoizedProps.onLoggedInCheck(); });
  await settle(40);
}
function planNotice(root: HTMLElement): any {
  let tally: any = null;
  findFiber(root, (f) => {
    for (let hk = f.memoizedState; hk && typeof f.type === 'function'; hk = hk.next) {
      const v = hk?.memoizedState;
      if (v && typeof v === 'object' && 'succeeded' in v && 'failed' in v) { tally = v; return true; }
    }
    return false;
  });
  return tally;
}
const planError = (root: HTMLElement) => text(root).match(/(Not sent: you were signed out[^.]*\.|Aura couldn't confirm whether this was [a-z]+\. Check before trying again\.|Unable to skip this activity\.[^.]*\.)/)?.[0] ?? null;

async function mounted() {
  // M2 / W6: Plan bulk skip across A -> B ends with its session.
  {
    const { h, root } = await freshPage([missed('m1'), missed('m2')]);
    await click(navButton(root, 'Plan')!);
    await settle(40);
    const first = held();
    handlers.set('POST /api/plans/:id/skip', () => first.handler());
    await click(btnHas(root, 'Skip all missed')!);
    await until(() => first.started());
    handlers.set('POST /api/plans/:id/skip', () => ({ status: 200, body: { plan: { ...missed('x'), status: 'SKIPPED' } } }));
    await click(navButton(root, 'You')!);
    await settle();
    await switchToB(root);
    const mark = calls.length;
    await act(async () => first.release({ status: 200, body: { plan: { ...missed('m1'), status: 'SKIPPED' } } }));
    await settle(60);
    const later = calls.slice(mark).filter((c) => c.method === 'POST' && /\/skip$/.test(c.url));
    check('M2 [W6] Plan "Skip all missed" from A never continues under B (no later skip is sent)', later.length === 0, later);
    await h.unmount();
  }
  // W5: Home multi-step CHECK -> save, CHECK settling after A -> B.
  {
    const { h, root } = await freshPage();
    const check1 = held();
    handlers.set('POST /api/timing-search', check1.handler);
    handlers.set('POST /api/plans', () => ({ status: 201, body: {} }));
    const timeline = findFiber(root, (f) => typeof f.memoizedProps?.onPlanOpportunity === 'function');
    const start = new Date(Date.now() + 3 * 3600e3).toISOString();
    const item = { id: 'opp-1', title: 'R9 walk', start, end: new Date(Date.now() + 4 * 3600e3).toISOString(), kind: 'OPPORTUNITY', metadata: { activityId: 'walk', durationMinutes: 45 } };
    await act(async () => { void Promise.resolve(timeline.memoizedProps.onPlanOpportunity(item)).catch(() => undefined); });
    await until(() => check1.started());
    await switchToB(root);
    const mark = calls.length;
    const cand = { start, end: item.end, score: 80, label: 'Good', muhurtaScore: 80, reasons: [], metadata: {} };
    await act(async () => check1.release({ status: 200, body: { candidates: [cand], requestedCandidate: cand } }));
    await settle(60);
    const after = calls.slice(mark);
    check('M1 [W5] Home CHECK -> save started under A never saves or emits telemetry under B', !after.some((c) => (c.method === 'POST' && c.url === '/api/plans') || c.url === '/api/product-events'), after.map((c) => c.url));
    await h.unmount();
  }
  // W1-W3: Plan single-skip outcomes (live tree): confirmed failure, unconfirmed, confirmed success.
  for (const variant of ['confirmed_failure', 'unconfirmed', 'confirmed_success'] as const) {
    const { h, root } = await freshPage([missed('s1')]);
    await click(navButton(root, 'Plan')!);
    await settle(40);
    handlers.set('POST /api/plans/:id/skip', () => (variant === 'unconfirmed' ? Promise.reject(new TypeError('Failed to fetch')) : variant === 'confirmed_failure' ? new Response(JSON.stringify({ error: 'Plan cannot be skipped.' }), { status: 409, headers: { 'content-type': 'application/json', 'X-Aura-Write-Outcome': 'not-applied' } }) : { status: 200, body: { plan: { ...missed('s1'), status: 'SKIPPED', skippedAt: past(28) } } }) as any);
    // AURA-PLAN-WRITE-01-I1 (owner-approved F2): a DEFINITE Plan write failure is a route-ATTESTED refusal (the skip
    // route attests its 409); an unattested 500 is unconfirmed. A confirmed SKIPPED record carries skippedAt, as the
    // route returns it (lib/planWriteOutcome.ts validates the complete record).
    const skip = [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().startsWith('Skip') && !(b.textContent ?? '').includes('all')) as HTMLButtonElement | undefined;
    if (skip) await click(skip);
    await settle(40);
    const msg = planError(root);
    const sent = calls.filter((c) => c.method === 'POST' && /\/skip$/.test(c.url)).length;
    const expectation =
      variant === 'unconfirmed' ? !!msg && /couldn't confirm whether this was skipped/i.test(msg) :
      variant === 'confirmed_failure' ? !!msg && /^Unable to skip this activity/.test(msg) :
      msg === null;
    check(`W${variant === 'confirmed_failure' ? 1 : variant === 'unconfirmed' ? 2 : 3} Plan skip, ${variant}: ${variant === 'unconfirmed' ? 'reported as unconfirmed, never as a failure' : variant === 'confirmed_failure' ? 'reported as the definite failure' : 'no error'}`, !!skip && sent === 1 && expectation, { skip: !!skip, sent, msg });
    await h.unmount();
  }
  // W4 / W7: bulk tally with an unknown outcome while the session stays current.
  {
    const { h, root } = await freshPage([missed('n1'), missed('n2')]);
    await click(navButton(root, 'Plan')!);
    await settle(40);
    let n = 0;
    handlers.set('POST /api/plans/:id/skip', () => (++n === 1 ? Promise.reject(new TypeError('Failed to fetch')) : { status: 200, body: { plan: { ...missed('n2'), status: 'SKIPPED', skippedAt: past(28) } } }) as any); // AURA-PLAN-WRITE-01-I1: complete record
    await click(btnHas(root, 'Skip all missed')!);
    await settle(60);
    const tally = planNotice(root);
    check('W4 [W7] bulk skip tally keeps an unknown outcome as unconfirmed (not failed); the sequence continued only while current', !!tally && tally.succeeded === 1 && tally.failed === 0 && tally.unconfirmed === 1, tally);
    await h.unmount();
  }
  // W5-body / W8: Home habit-log confirmed write, body settling after the logout.
  {
    const { h, root } = await freshPage();
    const body = deferred<unknown>();
    handlers.set('POST /api/habit-logs', async () => { const r = new Response('{}', { status: 201 }); (r as any).json = () => body.promise; return r; });
    const dash = findFiber(root, (f) => typeof f.memoizedProps?.onLogActivity === 'function' && typeof f.memoizedProps?.onPlanCompleted === 'function');
    let outcome: unknown;
    let p: Promise<unknown> | undefined;
    await act(async () => { p = Promise.resolve(dash.memoizedProps.onLogActivity('R9 body walk')).then((v: unknown) => (outcome = v), (e: unknown) => (outcome = e)); });
    await settle(10);
    await click(navButton(root, 'You')!);
    await settle();
    const asked: string[] = [];
    (window as any).confirm = (m: string) => { asked.push(m); return true; };
    await click(btn(root, 'Sign out')!);
    await settle(30);
    await act(async () => body.resolve({ id: 'srv-1' }));
    await act(async () => { await Promise.race([p, new Promise((r) => setTimeout(r, 4000))]); });
    const msg = outcome instanceof Error ? outcome.message : String(outcome);
    // 39310 (Android R15 activity rule, selected contract): an activity write is confirmed only by a validated answer
    // for THIS request; a 201 whose body cannot be read in its session is UNRESOLVED -- never "not logged", never a raw
    // transport error, kept for an explicit Check again (which finds the server's row), never retried automatically.
    check('W5 [W8] a habit-log write whose 201 body settles after the logout is unresolved (classified; never "not logged", never a transport error)', outcome === 'unresolved' && !/not logged/i.test(msg) && !/Failed to fetch|TypeError/.test(msg), { msg, asked });
    await h.unmount();
  }
  // classifyFetchWrite unit: never-sent vs unconfirmed.
  {
    const store = new SessionStore();
    store.confirmSignedIn();
    store.startSignOut();
    store.endSignOut('signed_out');
    const op = createSessionOperation(store, createTransport(store, (() => Promise.resolve(new Response('{}'))) as any), 0);
    const notSent = await classifyFetchWrite(op.fetch, '/x', { method: 'POST' });
    const store2 = new SessionStore();
    store2.confirmSignedIn();
    const wire = deferred<Response>();
    const op2 = createSessionOperation(store2, createTransport(store2, (() => wire.promise) as any), 0);
    const p = classifyFetchWrite(op2.fetch, '/y', { method: 'POST' });
    store2.startSignOut();
    wire.resolve(new Response('{}', { status: 201 })); // the server committed
    store2.endSignOut('signed_out');
    const unconfirmed = await p;
    check('W6 classification: a write never sent is not_dispatched; a committed write whose answer was withheld is unconfirmed (never "not committed")', notSent.kind === 'not_dispatched' && unconfirmed.kind === 'unconfirmed', { notSent: notSent.kind, unconfirmed: unconfirmed.kind });
  }
}

// ---- AST source guards ---------------------------------------------------------------------------
function guards() {
  const fs = require('fs');
  const path = require('path');
  const ts = require(require.resolve('typescript', { paths: [path.join(__dirname, '../apps/web')] }));
  const web = path.join(__dirname, '../apps/web');
  const graph = (entry: string) => {
    const seen = new Set<string>();
    (function walkFile(f: string) {
      if (seen.has(f)) return;
      seen.add(f);
      let s: string;
      try { s = fs.readFileSync(f, 'utf8'); } catch { return; }
      for (const m of s.matchAll(/(?:from\s+|import\()\s*["'](\.[^"']+)["']/g)) {
        const p = path.resolve(path.dirname(f), m[1]);
        for (const e of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) if (fs.existsSync(p + e) && fs.statSync(p + e).isFile()) { walkFile(p + e); break; }
      }
    })(path.join(web, entry));
    return [...seen].filter((f) => !f.includes('/packages/'));
  };
  const home = graph('app/page.tsx');
  const rel = (f: string) => path.relative(web, f);
  const parse = (f: string) => ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true, f.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  // 39309: sign-in moved to lib/signInCode.ts (LoginScreen uses it); the facade's designated session check is lib/accountSession.ts.
  const designatedRaw: Record<string, number> = { 'app/page.tsx': 2, 'lib/signInCode.ts': 1, 'lib/accountSession.ts': 1, 'lib/trackEvent.ts': 1, 'lib/apiTransport.ts': 2 };
  const raw: string[] = [];
  const aliases: string[] = [];
  const ambient: string[] = [];
  const telemetry: string[] = [];
  const navigation: string[] = [];
  const plainState: string[] = [];
  const directConfirm: string[] = [];
  const isGlobalObj = (n: any) => ts.isIdentifier(n) && ['window', 'globalThis', 'self', 'global'].includes(n.text);
  for (const f of home) {
    const r = rel(f);
    const sf = parse(f);
    let rawCount = 0;
    let usesOperation = false;
    const plain: string[] = [];
    (function visit(n: any) {
      if (ts.isCallExpression(n)) {
        const c = n.expression;
        if (ts.isIdentifier(c) && c.text === 'fetch') rawCount++;
        if (ts.isPropertyAccessExpression(c) && c.name.text === 'fetch' && isGlobalObj(c.expression)) rawCount++;
        if (ts.isElementAccessExpression(c) && ts.isStringLiteralLike(c.argumentExpression) && c.argumentExpression.text === 'fetch') aliases.push(`${r}: element access fetch`);
        if (ts.isIdentifier(c) && c.text === 'trackEvent' && !['lib/sessionOperation.tsx', 'lib/trackEvent.ts', 'components/LoginScreen.tsx'].includes(r)) telemetry.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        if (ts.isPropertyAccessExpression(c) && c.name.text === 'open' && isGlobalObj(c.expression) && r !== 'lib/sessionOperation.tsx') navigation.push(`${r}: window.open`);
        if (ts.isPropertyAccessExpression(c) && ['assign', 'replace'].includes(c.name.text) && c.expression.getText(sf) === 'window.location' && r !== 'lib/sessionOperation.tsx') navigation.push(`${r}: location.${c.name.text}`);
        if (ts.isIdentifier(c) && (c.text === 'useSessionFetch' || c.text === 'useSessionOperation')) usesOperation = true;
        if ((ts.isIdentifier(c) && c.text === 'useState') || (ts.isPropertyAccessExpression(c) && c.name.text === 'useState')) plain.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
        if (ts.isPropertyAccessExpression(c) && ['confirmSignedIn', 'confirmSignedOut'].includes(c.name.text) && r !== 'lib/sessionStore.ts') directConfirm.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`);
      }
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const t = n.left.getText(sf);
        if (/^(window|globalThis|self|global)\.location(\.href)?$/.test(t) && r !== 'lib/sessionOperation.tsx') navigation.push(`${r}: ${t} =`);
        if (ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'fetch' && r !== 'lib/palm-analysis/networkGuard.ts') aliases.push(`${r}: assigns .fetch`);
      }
      if (ts.isVariableDeclaration(n) && n.initializer && ((ts.isIdentifier(n.initializer) && n.initializer.text === 'fetch') || (ts.isPropertyAccessExpression(n.initializer) && n.initializer.name.text === 'fetch' && isGlobalObj(n.initializer.expression)))) aliases.push(`${r}: aliases fetch`);
      if (ts.isImportDeclaration(n) && /apiTransport'?$/.test(n.moduleSpecifier.text) && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings)) {
        for (const el of n.importClause.namedBindings.elements) if (el.name.text === 'apiFetch' || el.name.text === 'apiRequest') ambient.push(`${r}: imports ${el.name.text}`);
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'require' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) && /apiTransport$/.test(n.arguments[0].text)) ambient.push(`${r}: require()s the transport`);
      if (ts.isPropertyAccessExpression(n) && ['apiFetch', 'ambientApiFetch', 'apiRequest'].includes(n.name.text) && r !== 'lib/apiTransport.ts') ambient.push(`${r}: .${n.name.text}`);
      if (ts.isIdentifier(n) && n.text === 'ambientApiFetch' && !ts.isImportSpecifier(n.parent) && r !== 'lib/apiTransport.ts') {
        // Allowed ONLY as a helper's default (parameter initializer, or `?? ambientApiFetch`).
        const p = n.parent;
        const ok = (ts.isParameter(p) && p.initializer === n) || (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && p.right === n);
        if (!ok) ambient.push(`${r}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ambientApiFetch used directly`);
      }
      ts.forEachChild(n, visit);
    })(sf);
    if (rawCount !== (designatedRaw[r] ?? 0)) raw.push(`${r}: ${rawCount} raw fetch calls (designated ${designatedRaw[r] ?? 0})`);
    // lib/sessionOperation.tsx defines useSessionState on top of useState.
    if (usesOperation && plain.length && r !== 'lib/sessionOperation.tsx') plainState.push(...plain);
  }
  check(`G1 (AST) raw fetch calls in the ${home.length} Home-reachable modules are exactly the designated ones`, raw.length === 0, raw);
  check('G2 (AST) no fetch alias, bracket access or .fetch reassignment (Palm cross-origin guard excepted)', aliases.length === 0, aliases);
  check('G3 (AST) no Home module imports the ambient transport; ambientApiFetch only as a helper default', ambient.length === 0, ambient);
  check('G4 (AST) authenticated telemetry only through the session operation (no raw trackEvent in Home)', telemetry.length === 0, telemetry);
  check('G5 (AST) navigation only through the session operation (no window.location / window.open in Home)', navigation.length === 0, navigation);
  check('G6 (AST) every authenticated component holds state through useSessionState (no plain useState)', plainState.length === 0, plainState);
  check('G7 (AST) session checks change the session only through completeVerification (no direct confirmSignedIn/Out)', directConfirm.length === 0, directConfirm);
  // Every Home call of a helper that takes a fetch passes the caller's bound fetch.
  const helperFetchIndex: Record<string, number> = { createPlanExecutor: 0, createQuickCaptureSubmitter: 0, fetchWeeklyRhythmProposal: 2, submitWeeklyAcceptance: 4, fetchAdjustmentAlternatives: 2, fetchAdjustmentCheck: 2, previewConstructedDay: 2, acceptConstructedDay: 4, updatePreviewItemTime: 4, submitLocationConfirmation: 1, getPushCapabilityState: 0, subscribeToPush: 1, unsubscribeFromPush: 0 };
  const unbound: string[] = [];
  for (const f of home) {
    const r = rel(f);
    if (r.startsWith('lib/')) continue;
    const sf = parse(f);
    (function visit(n: any) {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text;
        if (name in helperFetchIndex) {
          const a = n.arguments[helperFetchIndex[name]];
          if (!a || !ts.isIdentifier(a) || a.text !== 'apiFetch') unbound.push(`${r}: ${name}`);
        }
        if (name === 'saveUpcomingPlanFromCandidate') {
          const o = n.arguments[2];
          if (!o || !ts.isObjectLiteralExpression(o) || !o.properties.some((p: any) => p.name?.getText(sf) === 'fetchImpl')) unbound.push(`${r}: saveUpcomingPlanFromCandidate`);
        }
      }
      ts.forEachChild(n, visit);
    })(sf);
  }
  check('G8 (AST) every Home call of a fetch-taking helper passes the caller\'s bound operation fetch', unbound.length === 0, unbound);
}

(async () => {
  guards();
  await verification();
  await consumers();
  await multiStep();
  await mounted();
})()
  .catch((err) => { console.error(err); failures++; })
  .finally(() => { console.log(`\n${passes} passed, ${failures} failed`); process.exit(failures === 0 ? 0 : 1); });
