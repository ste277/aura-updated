/**
 * AURA-PLAN-WRITE-01-I1 -- the REAL mounted Plan tab (PlanWithAuraView), scripted fetch (no network, no DB).
 * Every audit reproduction (AURA_PLAN_WRITE_01_LIFECYCLE_AUDIT_EVIDENCE/planWriteAuditPlanTabJsdom.test.ts, run on
 * the accepted baseline ff29dbde) is asserted here INVERTED, plus the I1 save-identity, list and lifecycle cases.
 *
 *   P1  Log answered by a gateway 502: "couldn't confirm", never "Unable to log"; one read-only reconciliation
 *   P2  Log CONFIRMED with a malformed record: never a definite failure; reconciled from a valid list
 *   P3  Skip 504 / malformed 200: never "Unable to skip"
 *   P4  Cancel 502: the unconfirmed message (was silent); the plan is reconciled, never assumed
 *   P4r Remove on a LOGGED plan sends the explicit intent=remove; Cancel on an upcoming plan sends none
 *   P5  a malformed list is a LOAD FAILURE (never "Nothing planned yet."), Try again recovers; an empty valid list
 *       IS "Nothing planned yet."; a failed reconciliation keeps the last valid list
 *   P6  Find a Time save 502: "couldn't confirm" (never "Unable to save"); the save carries a clientRequestId; the
 *       manual retry re-sends the SAME identity; a superseded answer explains itself and the NEXT tap is a NEW identity
 *   P7  a Log answering after the Plan tab unmounted: the parent is told once (it applies the 40717 rule), no
 *       error, nothing thrown
 *   P8  StrictMode: the abandoned first load never applies, even when it answers last
 *   all no unhandled rejection / window error in the run
 */
import { React, mount, click, flush, act, typeInto } from './jsdomReactHarness';
import { runTimingSearch, type TimingSearchRequest } from '../packages/recommendation/src/timingSearch';
import { resolveTzOffsetMinutes } from '../apps/web/lib/timezone';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import { guardSuite } from './suiteIntegrity';
import { planRecord } from './planRecordFixtures';

const { PlanWithAuraView } = require('../apps/web/components/PlanWithAuraView');
verifyClientSessionForTests();

const I = guardSuite('planWriteLifecyclePlanTabJsdom', ['P1', 'P2', 'P3', 'P4', 'P4r', 'P5', 'P6', 'P7', 'P8', 'ALL'], { timeoutMs: 300_000 });
let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  I.ran(label.split(/\s+/, 1)[0]);
  I.checked(label);
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
}
const unhandled: unknown[] = [];
process.on('unhandledRejection', (r) => { unhandled.push(r); });
const windowErrors: unknown[] = [];
window.addEventListener('error', (e) => { windowErrors.push((e as ErrorEvent).error); e.preventDefault(); });
console.error = () => {};
(global as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
(window as any).scrollTo = () => {};

const TZ = 'Asia/Kolkata';
const now = new Date();
const at = (msFromNow: number) => { const d = new Date(now.getTime() + msFromNow); d.setUTCSeconds(0, 0); return d.toISOString(); };
const row = (id: string, title: string, startMs: number, over: Record<string, unknown> = {}) => planRecord(id, 'UPCOMING', { title, activityType: title, plannedStartAt: at(startMs), plannedEndAt: at(startMs + 30 * 60000), durationMinutes: 30, ...over });
const UPCOMING = row('p-up', 'Evening walk', 5 * 3600000);
const MISSED = row('p-miss', 'Morning stretch', -5 * 3600000);
const LOGGED = planRecord('p-done', 'LOGGED', { title: 'Done reading', activityType: 'Done reading', plannedStartAt: at(-3 * 3600000), plannedEndAt: at(-3 * 3600000 + 30 * 60000), durationMinutes: 30, loggedAt: at(-2 * 3600000), habitLogId: 'h1' });

type Reply = { status: number; body: unknown; raw?: boolean };
const mk = (r: Reply) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, headers: new Headers(), json: async () => { if (r.raw) throw new SyntaxError('Unexpected token <'); return r.body; } });
let routes: Record<string, (body: any) => Reply | Promise<Reply>> = {};
let calls: Array<{ method: string; url: string; body?: any }> = [];
(global as any).fetch = (url: string, opts?: any) => {
  const method = (opts?.method ?? 'GET').toUpperCase();
  const body = opts?.body ? JSON.parse(opts.body) : undefined;
  calls.push({ method, url, body });
  const handler = routes[`${method} ${url}`];
  if (handler) return Promise.resolve(handler(body)).then(mk);
  return new Promise(() => {});
};
const onTimingSearch = async (request: any) => {
  const context = { now, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: resolveTzOffsetMinutes(TZ, now) };
  if (request.mode === 'CHECK') return runTimingSearch({ ...request, context } as TimingSearchRequest);
  return { ...runTimingSearch({ ...request, horizon: 'TOMORROW', context } as TimingSearchRequest), constraintsApplied: { availability: 'UNCONFIGURED', blockedPlanCount: 0 } };
};

const byText = (root: HTMLElement, sel: string, text: string) => Array.from(root.querySelectorAll(sel)).filter((el) => (el.textContent ?? '').trim() === text) as HTMLElement[];
const byIncl = (root: HTMLElement, sel: string, text: string) => Array.from(root.querySelectorAll(sel)).filter((el) => (el.textContent ?? '').includes(text)) as HTMLElement[];
const alerts = (root: HTMLElement) => Array.from(root.querySelectorAll('[role="alert"]')).map((a) => (a.textContent ?? '').trim()).filter(Boolean);
const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };
const gets = (from = 0) => calls.slice(from).filter((c) => c.method === 'GET' && c.url === '/api/plans').length;

async function open(list: () => Reply = () => ({ status: 200, body: [UPCOMING, MISSED] }), strict = false) {
  calls = [];
  routes = { 'GET /api/plans': list };
  let planLogged = 0;
  const el = React.createElement(PlanWithAuraView, { onTimingSearch, timezone: TZ, onPlanLogged: () => { planLogged++; } });
  const h = await mount(strict ? React.createElement(React.StrictMode, null, el) : el);
  await settle();
  return { h, root: h.container as HTMLElement, planLogged: () => planLogged };
}
async function expand(root: HTMLElement, title: string) {
  await click(byIncl(root, 'article button', title)[0]);
  await settle();
}
const logBtn = (root: HTMLElement) => byText(root, 'button', 'Done').find((b) => b.closest('article')?.textContent?.includes('Evening walk')) as HTMLElement;

async function main() {
  // ---- P1 ----
  {
    const { h, root } = await open();
    routes['POST /api/plans/p-up/log'] = () => ({ status: 502, body: '<html>Bad gateway</html>', raw: true });
    await expand(root, 'Evening walk');
    const mark = calls.length;
    await click(logBtn(root));
    await settle();
    check('P1 Log 502: "couldn\'t confirm whether this was logged", never "Unable to log"', alerts(root).some((t) => t.includes("couldn't confirm whether this was logged")) && !alerts(root).some((t) => t.startsWith('Unable to log')), alerts(root));
    check('P1 ... one read-only reconciliation GET, and exactly one log POST (no automatic retry)', gets(mark) === 1 && calls.slice(mark).filter((c) => c.method === 'POST').length === 1);
    await h.unmount();
  }
  // ---- P2 ----
  {
    const { h, root, planLogged } = await open();
    routes['POST /api/plans/p-up/log'] = () => { routes['GET /api/plans'] = () => ({ status: 200, body: [{ ...UPCOMING, status: 'LOGGED', loggedAt: at(0), habitLogId: 'h9' }, MISSED] }); return { status: 200, body: { plan: null, habitLog: { id: 'h9' } } }; };
    await expand(root, 'Evening walk');
    const mark = calls.length;
    await click(logBtn(root));
    await settle();
    check('P2 Log CONFIRMED with a malformed record: never a definite failure', !alerts(root).some((t) => t.startsWith('Unable to log')), alerts(root));
    check('P2 ... reconciled from a valid list: the logged plan leaves Upcoming (no Log action left)', gets(mark) === 1 && !logBtn(root) && planLogged() === 0, { gets: gets(mark), logBtn: !!logBtn(root) });
    await h.unmount();
  }
  // ---- P3 ----
  for (const [label, reply] of [['504', { status: 504, body: '<html/>', raw: true }], ['malformed 200', { status: 200, body: {} }]] as const) {
    const { h, root } = await open();
    routes['POST /api/plans/p-miss/skip'] = () => reply as Reply;
    await click(byText(root, 'button', 'Skip')[0]);
    await settle();
    check(`P3 Skip ${label}: "couldn't confirm whether this was skipped", never "Unable to skip"`, alerts(root).some((t) => t.includes("couldn't confirm whether this was skipped")) && !alerts(root).some((t) => t.startsWith('Unable to skip')), alerts(root));
    await h.unmount();
  }
  // ---- P4 ----
  {
    const { h, root } = await open();
    routes['DELETE /api/plans/p-up'] = () => ({ status: 502, body: '<html/>', raw: true });
    await expand(root, 'Evening walk');
    await click(byText(root, 'button', 'Cancel plan')[0]);
    await settle();
    const mark = calls.length;
    await click(byText(root, 'button', 'Confirm cancel')[0]);
    await settle();
    check('P4 Cancel 502: "couldn\'t confirm whether this was removed" (was silent)', alerts(root).some((t) => t.includes("couldn't confirm whether this was removed")), alerts(root));
    check('P4 ... a read-only reconciliation, and the cancel was sent WITHOUT a remove intent', gets(mark) === 1 && calls.slice(mark).some((c) => c.method === 'DELETE' && c.url === '/api/plans/p-up'));
    await h.unmount();
  }
  // ---- P4r ----
  {
    const { h, root } = await open(() => ({ status: 200, body: [UPCOMING, LOGGED] }));
    routes['DELETE /api/plans/p-done?intent=remove'] = () => ({ status: 204, body: null });
    check('P4r ... history is one disclosure away (AURA-UX-02)', !!root.querySelector('details[data-plans-completed] article'));
    const card = byIncl(root, 'article button', 'Done reading')[0];
    if (card) { await click(card); await settle(); }
    const removeBtn = byText(root, 'button', 'Remove')[0];
    if (removeBtn) { await click(removeBtn); await settle(); await click(byText(root, 'button', 'Confirm remove')[0]); await settle(); }
    const sent = calls.filter((c) => c.method === 'DELETE');
    check('P4r Remove on a LOGGED plan sends the explicit intent=remove', sent.length === 1 && sent[0].url === '/api/plans/p-done?intent=remove', sent);
    check('P4r ... confirmed (204): the logged plan leaves the list', byIncl(root, 'article', 'Done reading').length === 0);
    await h.unmount();
  }
  // ---- P5 ----
  {
    let list: () => Reply = () => ({ status: 200, body: [UPCOMING, { id: 'broken' }] });
    const { h, root } = await open(() => list());
    check('P5 a malformed list is a load failure: the failure notice, never "Nothing planned yet."', !!root.querySelector('[data-testid="plans-load-failed"]') && byIncl(root, '*', 'Nothing planned yet.').length === 0, alerts(root));
    list = () => ({ status: 200, body: [UPCOMING] });
    await click(byText(root.querySelector('[data-testid="plans-load-failed"]') as HTMLElement, 'button', 'Try again')[0]);
    await settle();
    check('P5 Try again loads the valid list', byIncl(root, 'article', 'Evening walk').length > 0 && !root.querySelector('[data-testid="plans-load-failed"]'));
    list = () => ({ status: 500, body: {} });
    routes['POST /api/plans/p-up/log'] = () => ({ status: 503, body: {} });
    await expand(root, 'Evening walk');
    await click(logBtn(root));
    await settle();
    check('P5 a failed reconciliation keeps the last valid list and says it may be out of date', byIncl(root, 'article', 'Evening walk').length > 0 && !!root.querySelector('[data-testid="plans-load-failed"]'));
    await h.unmount();
    const empty = await open(() => ({ status: 200, body: [] }));
    check('P5 an empty VALID list is "Nothing planned yet."', byIncl(empty.root, '*', 'Nothing planned yet.').length > 0 && !empty.root.querySelector('[data-testid="plans-load-failed"]'));
    await empty.h.unmount();
    const failed0 = await open(() => ({ status: 200, body: '<html>', raw: true }));
    check('P5 an unreadable first load never shows "Nothing planned yet."', byIncl(failed0.root, '*', 'Nothing planned yet.').length === 0 && !!failed0.root.querySelector('[data-testid="plans-load-failed"]'));
    await failed0.h.unmount();
  }
  // ---- P6 ----
  {
    const { h, root } = await open(() => ({ status: 200, body: [] }));
    await typeInto(root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement, 'Study');
    await settle();
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    const use = () => byText(root, 'button', 'Use this time');
    const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/plans');
    routes['POST /api/plans'] = () => ({ status: 502, body: '<html/>', raw: true });
    await click(use()[0]);
    await settle();
    const first = posts()[0]?.body;
    check('P6 save 502: "couldn\'t confirm whether this was saved", never "Unable to save"', alerts(root).some((t) => t.includes("couldn't confirm whether this was saved")) && !alerts(root).some((t) => t.startsWith('Unable to save')), alerts(root));
    check('P6 ... the save carries a request identity', typeof first?.clientRequestId === 'string' && first.clientRequestId.startsWith('plan-tab:'), first);
    routes['POST /api/plans'] = (b) => ({ status: 200, body: planRecord('p-saved', 'UPCOMING', { title: b.title, activityType: b.title, plannedStartAt: b.plannedStartAt, plannedEndAt: b.plannedEndAt, durationMinutes: b.durationMinutes }) });
    await click(use()[0]);
    await settle();
    check('P6 the manual retry re-sends the SAME identity (the server replays it, no second plan)', posts().length === 2 && posts()[1].body.clientRequestId === first.clientRequestId);
    check('P6 ... the replayed save is confirmed: the card is Planned and no error remains', byText(root, 'button', 'Planned').length === 1 && !alerts(root).some((t) => t.includes("couldn't confirm")), { planned: byText(root, 'button', 'Planned').length, alerts: alerts(root) });
    // A later save of the same time after the plan was cancelled elsewhere: a NEW identity (explicit re-plan).
    await h.unmount();
  }
  {
    // Superseded: a replay answered 200 with the plan as it is now (CANCELLED since) explains itself -- never
    // "Planned" -- and the next tap is a new identity.
    const { h, root } = await open(() => ({ status: 200, body: [] }));
    await typeInto(root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement, 'Study');
    await settle();
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    const use = () => byText(root, 'button', 'Use this time');
    const posts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/plans');
    routes['POST /api/plans'] = () => ({ status: 502, body: {} });
    await click(use()[0]);
    await settle();
    (global as any).fetch = ((orig) => (url: string, opts?: any) => {
      if (url === '/api/plans' && opts?.method === 'POST' && posts().length === 1) {
        calls.push({ method: 'POST', url, body: JSON.parse(opts.body) });
        const sent = JSON.parse(opts.body);
        const replayed = planRecord('p-replayed', 'CANCELLED', { title: sent.title, activityType: sent.title, plannedStartAt: sent.plannedStartAt, plannedEndAt: sent.plannedEndAt, durationMinutes: sent.durationMinutes });
        return Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => replayed });
      }
      return orig(url, opts);
    })((global as any).fetch);
    await click(use()[0]);
    await settle();
    check('P6 a 200 replay of a since-cancelled plan is explained (already planned, cancelled since; nothing new saved), never Planned', byText(root, 'button', 'Planned').length === 0 && alerts(root).some((t) => /already planned this and it was cancelled since/.test(t) && /Nothing new was saved/.test(t)), alerts(root));
    routes['POST /api/plans'] = () => ({ status: 502, body: {} });
    await click(use()[0]);
    await settle();
    check('P6 the next tap after it is a NEW identity (an explicit re-plan)', posts().length === 3 && posts()[1].body.clientRequestId === posts()[0].body.clientRequestId && posts()[2].body.clientRequestId !== posts()[1].body.clientRequestId, posts().map((p) => p.body.clientRequestId));
    await h.unmount();
  }
  // ---- P7 ----
  {
    const { h, root, planLogged } = await open();
    let release!: () => void;
    routes['POST /api/plans/p-up/log'] = () => new Promise<Reply>((r) => { release = () => r({ status: 200, body: { plan: { ...UPCOMING, status: 'LOGGED', loggedAt: at(0), habitLogId: 'h1' }, habitLog: { id: 'h1' } } }); });
    await expand(root, 'Evening walk');
    await click(logBtn(root));
    await settle();
    await act(async () => { await h.unmount(); });
    const mark = calls.length;
    await act(async () => { release(); });
    await settle();
    check('P7 a Log answering after unmount: the parent is told ONCE (it applies the refresh rule), no request from the unmounted view', planLogged() === 1 && calls.length === mark, { planLogged: planLogged(), extra: calls.slice(mark) });
  }
  // ---- P8 ----
  {
    const holds: Array<() => void> = [];
    let n = 0;
    const { h, root } = await open(() => {
      n++;
      const mine = n;
      return new Promise<Reply>((r) => holds.push(() => r({ status: 200, body: mine === 1 ? [row('p-old', 'Stale abandoned', 3600000)] : [row('p-new', 'Fresh current', 3600000)] })));
    }, true);
    check('P8 StrictMode: the effect replay issued two loads', holds.length === 2, holds.length);
    await act(async () => { holds[1](); });
    await settle();
    await act(async () => { holds[0](); });
    await settle();
    check('P8 the abandoned first load never applies, even answering last', byIncl(root, 'article', 'Fresh current').length === 1 && byIncl(root, 'article', 'Stale abandoned').length === 0);
    await h.unmount();
  }

  check('ALL no unhandled rejection and no window error', unhandled.length === 0 && windowErrors.length === 0, { unhandled: unhandled.map(String).slice(0, 3), windowErrors: windowErrors.map(String).slice(0, 3) });
}
main()
  .catch((err) => { failed++; console.log(`FAIL exception ${err instanceof Error ? err.stack : String(err)}`); })
  .finally(() => {
    I.complete(() => {
      console.log(`\n${passed} passed, ${failed} failed`);
      process.exit(failed === 0 ? 0 : 1);
    }, (label) => { failed++; console.log(`FAIL ${label}`); });
  });
