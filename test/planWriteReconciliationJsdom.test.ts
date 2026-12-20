/**
 * AURA-PLAN-WRITE-01 -- mounted Plan write outcomes across the entry points (the real page over the one
 * session store and transport, and Ask Aura), with a scripted fetch double. Harness follows
 * test/authSessionI2R9OperationJsdom.test.ts (AUTH); no new session authority is introduced.
 *
 *   P1  Plan skip, gateway 502: "couldn't confirm", and ONE read-only reconciliation GET /api/plans sent by the
 *       ORIGINATING generation, applied to the list
 *   P2  Plan skip held, A -> B: after release nothing is delivered and no reconciliation request is sent
 *   P3  failed reconciliation (500, malformed rows, network): the unconfirmed message stays and the list is kept
 *   P4  readable JSON 500 / unreadable 504 page / malformed 2xx record: never "Unable to skip"
 *   P5  attested 409: the definite failure copy; no reconciliation
 *   G1  an UNATTESTED 401 / 403 write answer is not an account signal: no sign-out, no new generation,
 *       no session re-verification, the tree stays mounted
 *   H1  Home Done, gateway 504: "couldn't confirm whether this was marked done", the plan stays actionable,
 *       the reconciliation refresh runs in the originating generation; its failure keeps the message
 *   K1  Ask Aura "Plan this": 502 -> unconfirmed notice, no automatic retry; a MANUAL retry re-sends the SAME identity
 *       retry; attested 400 -> the button is offered again with a definite message; complete record -> Done
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/planWriteReconciliationJsdom.test.ts
 */
import { React, mount, click, act } from './jsdomReactHarness';
import { freshDeviceStoreForTests } from './clientSessionTestSupport';
import { guardSuite } from './suiteIntegrity';
import { sessionStore, __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';
import { attested, logBody, planRecord } from './planRecordFixtures';
import { buildDailyAgenda } from '../apps/web/lib/dailyAgenda';
import { getDatePartsInTimezone } from '../apps/web/lib/timezone';

const mem = new Map<string, string>();
const ls = { getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null), setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear(), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
Object.defineProperty(global, 'localStorage', { value: ls, configurable: true });
Object.defineProperty((global as any).window, 'localStorage', { value: ls, configurable: true });

let passes = 0;
let failures = 0;
// 39314-R1 suite integrity: every declared case must run and check; a drained event loop or early exit fails.
const I = guardSuite('planWriteReconciliationJsdom', ['S1', 'P1', 'P2', 'P3', 'P4', 'P5', 'G1', 'H1', 'H2', 'K1', 'L1', 'N1'], { timeoutMs: 480_000 });
function check(label: string, ok: boolean, note: unknown = '') {
  I.ran(label.split(/\s+/, 1)[0]);
  I.checked(label);
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 400) : ''}`);
  if (ok) passes++;
  else failures++;
}
setTimeout(() => { console.log('FAIL WATCHDOG the run did not finish within 480 s'); console.log(`\n${passes} passed, ${failures + 1} failed`); process.exit(1); }, 480000).unref();
function deferred<T>() { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }

type Reply = { status: number; body: unknown } | Response;
const calls: Array<{ method: string; url: string; generation: number; lifecycle: string; body?: any }> = [];
const handlers = new Map<string, (body: any) => any>();
const A = { id: 'u-pw-a', email: 'pwa@example.test', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' };
const B = { id: 'u-pw-b', email: 'pwb@example.test', cityName: 'Kochi', latitude: 9.93, longitude: 76.26, timezone: 'Asia/Kolkata' };
const session = (u: unknown) => ({ status: 200, body: { user: u, onboardingResolved: true } });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
/** A MISSED plan (persisted UPCOMING, ended yesterday): a complete record. */
const missed = (id: string) => planRecord(id, 'UPCOMING', { title: `PW missed ${id}`, plannedStartAt: hoursAgo(30), plannedEndAt: hoursAgo(29), durationMinutes: 60 });
const skippedOf = (id: string) => ({ plan: planRecord(id, 'SKIPPED', { title: `PW missed ${id}`, plannedStartAt: hoursAgo(30), plannedEndAt: hoursAgo(29), durationMinutes: 60 }) });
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
  const path = url.split('?')[0];
  const h = handlers.get(`${method} ${path}`) ?? (/^\/api\/plans\/[^/]+\/(skip|log|move)$/.test(path) ? handlers.get(`${method} /api/plans/:id/${path.split('/').pop()}`) : undefined);
  const r: any = h ? await h(body) : { status: 404, body: {} };
  if (r instanceof Response) return r;
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
};
const raw = (status: number, text: string) => new Response(text, { status, headers: { 'content-type': 'text/html' } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function settle(n = 25) { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); }
async function until(cond: () => boolean, ms = 5000) { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await settle(2); return cond(); }
(global as any).requestAnimationFrame ??= (cb: () => void) => setTimeout(cb, 0);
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
const skipBtn = (r: HTMLElement) => [...r.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim().startsWith('Skip') && !(b.textContent ?? '').includes('all')) as HTMLButtonElement | undefined;
async function freshPage(plans: () => Reply) {
  await freshDeviceStoreForTests(); // 39310: one scenario's account-bound activity never leaks into the next
  defaults();
  handlers.set('GET /api/plans', plans);
  calls.length = 0;
  mem.clear();
  __resetSessionStoreForTests();
  (global as any).fetch = mockFetch;
  const h = await mount(React.createElement(Page));
  await settle(40);
  return { h, root: h.container as HTMLElement };
}
async function freshPageWith(extra: Record<string, () => Reply>) {
  defaults();
  for (const [k, v] of Object.entries(extra)) handlers.set(k, v);
  calls.length = 0;
  mem.clear();
  __resetSessionStoreForTests();
  (global as any).fetch = mockFetch;
  const h = await mount(React.createElement(Page));
  await settle(40);
  return { h, root: h.container as HTMLElement };
}
async function openPlan(root: HTMLElement) { await click(navButton(root, 'Plan')!); await settle(40); }
async function switchToB(root: HTMLElement) {
  if (!btn(root, 'Sign out')) { await click(navButton(root, 'You')!); await settle(); }
  await click(btn(root, 'Sign out')!);
  await settle(30);
  handlers.set('GET /api/auth/session', () => session(B));
  const login = findFiber(root, (f) => typeof f.memoizedProps?.onLoggedInCheck === 'function');
  await act(async () => { await login.memoizedProps.onLoggedInCheck(); });
  await settle(40);
}
const UNCONFIRMED_SKIP = "Aura couldn't confirm whether this was skipped. Check before trying again.";
const planGets = (from: number) => calls.slice(from).filter((c) => c.method === 'GET' && c.url === '/api/plans');

async function planTab() {
  // P1 -- 502 -> unconfirmed + one reconciliation in the originating generation, applied.
  {
    let listed = [missed('p1')];
    const { h, root } = await freshPage(() => ({ status: 200, body: listed }));
    await openPlan(root);
    const gen = sessionStore.generation;
    handlers.set('POST /api/plans/:id/skip', () => { listed = []; return json(502, { error: 'Bad gateway' }); }); // the server DID skip it
    const mark = calls.length;
    await click(skipBtn(root)!);
    await settle(40);
    const gets = planGets(mark);
    check('P1 gateway 502: "couldn\'t confirm whether this was skipped", never "Unable to skip"', text(root).includes(UNCONFIRMED_SKIP) && !text(root).includes('Unable to skip'), text(root).slice(0, 300));
    check('P1 one read-only reconciliation GET /api/plans, sent by the ORIGINATING generation', gets.length >= 1 && gets.every((c) => c.generation === gen), gets);
    check('P1 the reconciled list is applied (the plan the server skipped leaves the missed list)', !text(root).includes('PW missed p1'));
    check('P1 exactly one skip POST (no automatic retry)', calls.slice(mark).filter((c) => c.method === 'POST' && /\/skip$/.test(c.url)).length === 1);
    await h.unmount();
  }
  // P2 -- held skip, A -> B: nothing delivered, no reconciliation request.
  {
    const { h, root } = await freshPage(() => ({ status: 200, body: [missed('p2')] }));
    await openPlan(root);
    const wire = deferred<Response>();
    let started = false;
    handlers.set('POST /api/plans/:id/skip', () => { started = true; return wire.promise; });
    await click(skipBtn(root)!);
    await until(() => started);
    await click(navButton(root, 'You')!);
    await settle();
    await switchToB(root);
    const mark = calls.length;
    await act(async () => wire.resolve(json(502, { error: 'x' })));
    await settle(40);
    check('P2 after A -> B the old write delivers nothing (no unconfirmed message in B\'s tree)', !text(root).includes(UNCONFIRMED_SKIP));
    check('P2 after A -> B no reconciliation request is sent for the old write', planGets(mark).length === 0, planGets(mark));
    await h.unmount();
  }
  // P3 -- failed reconciliation keeps the outcome and the list.
  for (const [label, reply] of [
    ['500', () => json(500, { error: 'x' })],
    ['malformed rows', () => json(200, [{ id: 'junk' }])],
    ['network loss', () => Promise.reject(new TypeError('Failed to fetch'))],
  ] as Array<[string, () => any]>) {
    let sent = false;
    const { h, root } = await freshPage(() => (sent ? reply() : { status: 200, body: [missed('p3')] }));
    await openPlan(root);
    handlers.set('POST /api/plans/:id/skip', () => { sent = true; return json(504, { error: 'Timeout' }); });
    const mark = calls.length;
    await click(skipBtn(root)!);
    await settle(40);
    check(`P3 reconciliation ${label}: it was attempted`, planGets(mark).length >= 1);
    check(`P3 reconciliation ${label}: the unconfirmed message stays`, text(root).includes(UNCONFIRMED_SKIP));
    check(`P3 reconciliation ${label}: the list is kept (the plan is still shown, Skip still offered)`, text(root).includes('PW missed p3') && !!skipBtn(root));
    await h.unmount();
  }
  // P4 -- other unconfirmed shapes.
  for (const [label, reply] of [
    ['readable JSON 500', () => json(500, { error: 'Could not skip plan.' })],
    ['unreadable 504 page', () => raw(504, '<html>timeout</html>')],
    ['malformed 2xx record', () => json(200, { plan: { id: 'p4', status: 'SKIPPED' } })],
    ['unattested 409', () => json(409, { error: 'Plan cannot be skipped.' })],
  ] as Array<[string, () => any]>) {
    const { h, root } = await freshPage(() => ({ status: 200, body: [missed('p4')] }));
    await openPlan(root);
    handlers.set('POST /api/plans/:id/skip', reply);
    await click(skipBtn(root)!);
    await settle(40);
    check(`P4 ${label}: unconfirmed, never "Unable to skip"`, text(root).includes(UNCONFIRMED_SKIP) && !text(root).includes('Unable to skip'));
    await h.unmount();
  }
  // P5 -- attested 409: definite failure, no reconciliation.
  {
    const { h, root } = await freshPage(() => ({ status: 200, body: [missed('p5')] }));
    await openPlan(root);
    handlers.set('POST /api/plans/:id/skip', () => attested(409, { error: 'Plan cannot be skipped.' }));
    const mark = calls.length;
    await click(skipBtn(root)!);
    await settle(40);
    check('P5 attested 409: the route\'s definite message, not "couldn\'t confirm"', text(root).includes('Plan cannot be skipped.') && !text(root).includes(UNCONFIRMED_SKIP));
    check('P5 attested 409: no reconciliation request', planGets(mark).length === 0);
    await h.unmount();
  }
  // G1 -- an unattested 401 / 403 write answer is not an account-mismatch signal.
  for (const status of [401, 403]) {
    const { h, root } = await freshPage(() => ({ status: 200, body: [missed('g1')] }));
    await openPlan(root);
    const gen = sessionStore.generation;
    handlers.set('POST /api/plans/:id/skip', () => json(status, { error: 'Not authenticated.' }));
    const mark = calls.length;
    await click(skipBtn(root)!);
    await settle(40);
    const after = calls.slice(mark);
    check(`G1 unattested ${status} write: the session stays active in the same generation (no sign-out, no account switch)`, sessionStore.lifecycle === 'active' && sessionStore.generation === gen, { lifecycle: sessionStore.lifecycle, generation: sessionStore.generation, gen });
    check(`G1 unattested ${status} write: no logout and no session re-verification request`, !after.some((c) => c.url === '/api/auth/logout' || c.url === '/api/auth/session'), after.map((c) => c.url));
    check(`G1 unattested ${status} write: reported as unconfirmed, the Plan tree stays mounted`, text(root).includes(UNCONFIRMED_SKIP) && !!navButton(root, 'Plan'));
    await h.unmount();
  }
}

async function home() {
  // H1 -- Home Done: gateway 504.
  const active = () => planRecord('h1', 'UPCOMING', { title: 'PW active h1', plannedStartAt: hoursAgo(0.25), plannedEndAt: new Date(Date.now() + 45 * 60e3).toISOString(), durationMinutes: 60 });
  for (const refresh of ['ok', 'fails'] as const) {
    let sent = false;
    const agenda = () => {
      const p = active();
      const now = new Date();
      return buildDailyAgenda({ now, localDate: getDatePartsInTimezone('Asia/Kolkata', now).dateStr, timezone: 'Asia/Kolkata', plans: [{ ...p, plannedStartAt: new Date(p.plannedStartAt as string), plannedEndAt: new Date(p.plannedEndAt as string) }] as any, moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] });
    };
    defaults();
    const myDay = () => (sent && refresh === 'fails' ? json(500, {}) : { status: 200, body: { agenda: agenda(), story: null, reflection: null, tomorrowPreview: null } });
    const plansReply = () => (sent && refresh === 'fails' ? json(500, {}) : { status: 200, body: [active()] });
    const { h, root } = await freshPageWith({ 'GET /api/plans': plansReply, 'GET /api/my-day': myDay });
    const gen = sessionStore.generation;
    // Home's Right Now comes from GET /api/my-day (the server's DailyAgenda): the same pure builder the route uses.
    void gen;
    const done = [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Done' || (b.getAttribute('aria-label') ?? '').startsWith('Mark "PW active h1" done')) as HTMLButtonElement | undefined;
    check(`H1 (${refresh}) Home shows Done for the active plan`, !!done);
    if (!done) { await h.unmount(); continue; }
    handlers.set('POST /api/plans/:id/log', () => { sent = true; return json(504, { error: 'Timeout' }); });
    const mark = calls.length;
    await click(done);
    await settle(50);
    const reconciles = planGets(mark);
    check(`H1 (${refresh}) gateway 504: "couldn't confirm whether this was marked done", never "Couldn't mark that done"`, text(root).includes("couldn't confirm whether this was marked done") && !text(root).includes("Couldn't mark that done"), text(root).slice(0, 400));
    check(`H1 (${refresh}) the reconciliation refresh runs in the originating generation`, reconciles.length >= 1 && reconciles.every((c) => c.generation === gen), reconciles);
    check(`H1 (${refresh}) exactly one log POST (no automatic retry)`, calls.slice(mark).filter((c) => c.method === 'POST' && /\/log$/.test(c.url)).length === 1);
    if (refresh === 'fails') check('H1 (fails) a failed refresh keeps the unconfirmed message and the plan actionable', text(root).includes("couldn't confirm whether this was marked done") && text(root).includes('PW active h1'));
    await h.unmount();
  }  // H2 -- Home "Skip all missed", gateway 502 on every item: the tally says "couldn't confirm" (shared copy with the
  // Plan tab), never "Couldn't skip those" / "Skipped 0 missed activities."; the read-only refresh reconciles.
  {
    const missedToday = (id: string, h0: number) => planRecord(id, 'UPCOMING', { title: `PW today missed ${id}`, plannedStartAt: hoursAgo(h0), plannedEndAt: hoursAgo(h0 - 0.5), durationMinutes: 30 });
    const plans = () => [missedToday('m1', 3), missedToday('m2', 2)];
    const agenda = () => {
      const now = new Date();
      return buildDailyAgenda({ now, localDate: getDatePartsInTimezone('Asia/Kolkata', now).dateStr, timezone: 'Asia/Kolkata', plans: plans().map((p) => ({ ...p, plannedStartAt: new Date(p.plannedStartAt as string), plannedEndAt: new Date(p.plannedEndAt as string) })) as any, moments: [], momentIdsWithSuccessor: new Set(), habitLogs: [] });
    };
    defaults();
    const { h, root } = await freshPageWith({ 'GET /api/plans': () => ({ status: 200, body: plans() }), 'GET /api/my-day': () => ({ status: 200, body: { agenda: agenda(), story: null, reflection: null, tomorrowPreview: null } }) });
    // AURA-UX-02-I2: Skip all sits with the plans it affects, one tap into the review.
    await click(btn(root, 'Review 2 missed')!);
    const skipAll = btn(root, 'Skip all missed');
    check('H2 setup: Home offers Skip all missed for two missed plans', !!skipAll);
    if (skipAll) {
      handlers.set('POST /api/plans/:id/skip', () => json(502, { error: 'Bad gateway' }));
      const mark = calls.length;
      await click(skipAll);
      check('H2 Skip all asks first: nothing is sent yet', calls.length === mark && /Skip 2 missed activities\?/.test(root.textContent ?? ''));
      await click(btn(root, 'Skip 2')!);
      await settle(60);
      const notice = (root.querySelector('[data-testid="home-skip-all-notice"]')?.textContent ?? '').trim();
      check('H2 gateway 502 on every item: "Couldn\'t confirm 2; check before trying again", never a failure or "Skipped 0 missed"', /Couldn't confirm 2; check before trying again\./.test(notice) && !/Couldn't skip those|Skipped 0 missed/.test(notice), notice);
      check('H2 the read-only reconciliation refresh ran; exactly two skip POSTs (no automatic retry)', planGets(mark).length >= 1 && calls.slice(mark).filter((c) => c.method === 'POST' && /\/skip$/.test(c.url)).length === 2);
    }
    await h.unmount();
  }
}

async function askAura() {
  const { AskAuraView } = require('../apps/web/components/AskAuraView');
  const planPayload = { title: 'Walk', activityType: 'Walk', plannedStartAt: '2031-01-01T04:00:00.000Z', plannedEndAt: '2031-01-01T05:00:00.000Z', durationMinutes: 60, windowType: 'NEUTRAL' };
  defaults();
  handlers.set('POST /api/ask-aura', () => ({ status: 200, body: { intent: 'TIMING', message: 'A good time is tomorrow morning.', actions: [{ type: 'PLAN_THIS', label: 'Plan this', planPayload }] } }));
  calls.length = 0;
  __resetSessionStoreForTests();
  sessionStore.confirmSignedIn();
  (global as any).fetch = mockFetch;
  let logged = 0;
  const h = await mount(React.createElement(AskAuraView, { userName: 'Pat', pendingHandoffRequest: { key: 'k1', text: 'when should I walk?' }, onHandoffConsumed: () => {}, onPlanLogged: () => { logged++; } }));
  await settle(40);
  const planBtn = () => [...h.container.querySelectorAll('button')].find((b) => ['Plan this', 'Not confirmed', 'Done ✓', 'Saving…'].includes((b.textContent ?? '').trim())) as HTMLButtonElement | undefined;
  check('K1 Ask Aura shows the Plan this action', !!planBtn() && planBtn()!.textContent!.trim() === 'Plan this');
  // attested 400 first: definite, the action stays available
  handlers.set('POST /api/plans', () => attested(400, { error: 'Unknown activity.' }));
  await click(planBtn()!);
  await settle(30);
  check('K1 attested 400: a definite message and the action is offered again', text(h.container).includes('Unable to save this plan.') && planBtn()!.textContent!.trim() === 'Plan this' && !planBtn()!.disabled);
  // gateway 502: unconfirmed, not offered again, reconciliation callback
  handlers.set('POST /api/plans', () => json(502, { error: 'Bad gateway' }));
  const mark = calls.length;
  await click(planBtn()!);
  await settle(30);
  const firstKey = calls.slice(mark).find((c) => c.method === 'POST' && c.url === '/api/plans')?.body?.clientRequestId;
  check('K1 gateway 502: the action is offered again (a retry is a REPLAY of the same identity, never a second plan)', planBtn()!.textContent!.trim() === 'Plan this' && !planBtn()!.disabled);
  check('K1 gateway 502: the notice says it could not be confirmed, never "Unable to save"', text(h.container).includes("couldn't confirm whether this was saved") && !/Unable to save this plan/.test(text(h.container).split("couldn't confirm")[1] ?? ''));
  check('K1 gateway 502: exactly one POST (no automatic retry) and the read-only refresh callback ran', calls.slice(mark).filter((c) => c.method === 'POST' && c.url === '/api/plans').length === 1 && logged === 1);
  handlers.set('POST /api/plans', () => json(200, planRecord('k1')));
  await click(planBtn()!);
  await settle(30);
  const retry = calls.slice(mark).filter((c) => c.method === 'POST' && c.url === '/api/plans');
  check('K1 the manual retry carries the SAME clientRequestId as the unconfirmed attempt', typeof firstKey === 'string' && firstKey.startsWith('ask-aura:') && retry.length === 2 && retry[1].body?.clientRequestId === firstKey, retry.map((c) => c.body?.clientRequestId));
  check('K1 the replayed save is confirmed: Done', planBtn()!.textContent!.trim() === 'Done ✓');
  await h.unmount();
  // complete record -> Done
  defaults();
  handlers.set('POST /api/ask-aura', () => ({ status: 200, body: { intent: 'TIMING', message: 'Tomorrow.', actions: [{ type: 'PLAN_THIS', label: 'Plan this', planPayload }] } }));
  handlers.set('POST /api/plans', () => json(200, planRecord('k1')));
  __resetSessionStoreForTests();
  sessionStore.confirmSignedIn();
  const h2 = await mount(React.createElement(AskAuraView, { userName: 'Pat', pendingHandoffRequest: { key: 'k2', text: 'walk?' }, onHandoffConsumed: () => {} }));
  await settle(40);
  const b2 = [...h2.container.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Plan this') as HTMLButtonElement;
  await click(b2);
  await settle(30);
  check('K1 a complete saved record: Done', [...h2.container.querySelectorAll('button')].some((b) => (b.textContent ?? '').trim() === 'Done ✓'));
  handlers.set('POST /api/plans', () => json(200, { id: 'k1', status: 'UPCOMING' }));
  await h2.unmount();
}

// N1 -- AURA-UX-02: on the real page, each way into Plan opens the view it means, whatever was opened before.
async function planViews() {
  const soon = planRecord('n1', 'UPCOMING', { title: 'PW soon n1', plannedStartAt: hoursAgo(-30), plannedEndAt: hoursAgo(-31), durationMinutes: 60 });
  const { h, root } = await freshPage(() => ({ status: 200, body: [soon, missed('n2')] }));
  const view = () => ([...root.querySelectorAll('[data-plan-view]')] as HTMLElement[]).filter((v) => v.style.display !== 'none').map((v) => v.dataset.planView).join();
  const home = () => findFiber(root, (f) => typeof f.memoizedProps?.onOpenAgendaItem === 'function').memoizedProps;
  const from = async (go: () => void) => { await click(navButton(root, 'Home')!); await settle(20); await act(async () => { go(); }); await settle(20); return view(); };
  const open = (id: string) => root.querySelector(`[data-plan-row="${id}"] button[aria-expanded="true"]`);
  check('N1 a plan tapped on Home opens My plans at that plan', (await from(() => home().onOpenAgendaItem({ type: 'PLAN', target: { type: 'PLAN', id: 'n1' } }))) === 'plans' && !!open('n1'), view());
  check('N1 ...and an ordinary visit afterwards opens Find a time', (await from(() => navButton(root, 'Plan')!.click())) === 'find', view());
  check('N1 a plan reminder opens My plans at that plan', (await from(() => home().onOpenReminder({ scheduledItemType: 'PLANNED_ACTIVITY', scheduledItemId: 'n1', startAt: soon.plannedStartAt, reminderAt: soon.plannedStartAt, target: { type: 'PLAN', planId: 'n1' } }))) === 'plans' && !!open('n1'), view());
  check('N1 a Moment update opens My plans, where Moments are', (await from(() => home().onViewMomentUpdate('tok'))) === 'plans', view());
  const input = () => (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value;
  check('N1 an activity handed over after those opens Find a time, filled in', (await from(() => home().onPlanClick('Study'))) === 'find' && input() === 'Study', view());
  check('N1 "Plan tomorrow" opens Find a time too', (await from(() => home().onPlanTomorrow())) === 'find' && (root.querySelector('select[aria-label="When"]') as HTMLSelectElement).value === 'TOMORROW', view());
  await h.unmount();
}

async function lifecycle() {
  // L1 -- AUTH 40717 rule (F6): a confirmed Plan write made on the Plan tab refreshes NO Home data while Home is
  // inactive; returning to Home loads it ONCE (compared with a no-write control); a later return loads nothing more.
  const homeDataReads = (from: number) => calls.slice(from).filter((c) => c.method === 'GET' && (c.url === '/api/habit-logs' || c.url === '/api/daily-assistant/guidance')).length;
  const run = async (write: boolean) => {
    let listed = [missed('l1')];
    const { h, root } = await freshPage(() => ({ status: 200, body: listed }));
    await openPlan(root);
    const fields = { title: 'PW missed l1', plannedStartAt: hoursAgo(30), plannedEndAt: hoursAgo(29), durationMinutes: 60 };
    handlers.set('POST /api/plans/:id/log', () => { listed = []; return new Response(logBody('l1', fields), { status: 200, headers: { 'content-type': 'application/json' } }); });
    const mark = calls.length;
    if (write) {
      await click([...root.querySelectorAll('[data-missed-plan] button')].find((b) => (b.textContent ?? '').trim() === 'Done')!);
      await settle(40);
    }
    const whileOnPlan = homeDataReads(mark);
    const beforeHome = calls.length;
    await click(navButton(root, 'Home')!);
    await settle(40);
    const onReturn = homeDataReads(beforeHome);
    await openPlan(root);
    const beforeSecond = calls.length;
    await click(navButton(root, 'Home')!);
    await settle(40);
    const secondReturn = homeDataReads(beforeSecond);
    const logged = calls.slice(mark).filter((c) => c.method === 'POST' && /\/log$/.test(c.url)).length;
    await h.unmount();
    return { whileOnPlan, onReturn, secondReturn, logged };
  };
  const control = await run(false);
  const wrote = await run(true);
  check('L1 setup: the Plan-tab Log was sent once and confirmed', wrote.logged === 1, wrote);
  check('L1 a confirmed Plan write refreshes no Home data while Home is inactive', wrote.whileOnPlan === 0, wrote);
  check('L1 returning to Home loads the stale Home data ONCE (beyond the no-write control)', wrote.onReturn === control.onReturn + 2, { control, wrote });
  check('L1 a second return loads nothing more than the control', wrote.secondReturn === control.secondReturn, { control, wrote });
}

async function sharedClassifiers() {
  // AURA-PLAN-WRITE-01-I1: the shared AUTH classifiers keep their accepted semantics (no AUTH change), and no Plan
  // write uses them any more -- Plan writes classify through lib/planWriteOutcome.ts (attestation-aware).
  const { classifyFetchWrite, classifyWrite } = require('../apps/web/lib/sessionOperation');
  const f = (res: Response) => (async () => res) as unknown as typeof fetch;
  check('S1 AUTH classifyFetchWrite unchanged: non-2xx -> confirmed_failure', (await classifyFetchWrite(f(json(502, { error: 'x' })), '/x', { method: 'POST' })).kind === 'confirmed_failure');
  check('S1 AUTH classifyWrite unchanged: 2xx -> confirmed_success', classifyWrite({ kind: 'response', generation: 1, response: json(200, {}) }).kind === 'confirmed_success');
  const { readFileSync } = require('fs');
  const { join } = require('path');
  const planCallers = ['components/PlanWithAuraView.tsx', 'components/HomeDashboard.tsx', 'components/AskAuraView.tsx', 'lib/homeCompletion.ts'].filter((f) => /classifyFetchWrite|classifyWrite\(/.test(readFileSync(join(__dirname, '../apps/web', f), 'utf8')));
  check('S1 no Plan write uses the status-only AUTH classifiers', planCallers.length === 0, planCallers);
}

(async () => {
  try {
    await sharedClassifiers();
    await planTab();
    await home();
    await askAura();
    await lifecycle();
    await planViews();
  } catch (err) {
    console.log('FAIL EXCEPTION', err);
    failures++;
  }
  I.complete(() => {
    console.log(`\n${passes} passed, ${failures} failed`);
    process.exit(failures === 0 ? 0 : 1);
  }, (label) => { failures++; console.log(`FAIL ${label}`); });
})();
