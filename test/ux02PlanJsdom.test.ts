/**
 * AURA-UX-02 Plan -- the redesigned Plan tab (real PlanWithAuraView, scripted fetch, real timing search).
 *
 *   G1  My plans groups by the plan's LOCAL day (a 5 AM plan in Kolkata is tomorrow, not today, the evening before)
 *   V1  one view shows at a time; a search, its results and the inputs survive a visit to My plans
 *   V2  hand-offs choose the view: an activity opens Find a time, "my plans" opens My plans
 *   V3  When, Duration and Preferred time keep every option; a locked duration while moving
 *   O1  More options holds the goal link and, closed, still says what is set
 *   R1  an option says when, how suitable and why once; the score is behind "Why this time?"
 *   D1  an option that overlaps the user's own plan says so before it is saved
 *   U1  Done -> Undo sends the server's undo once, and the plan is back
 *   U2  Skip -> Undo returns the links the skip answered with
 *   U3  Move -> confirmed in My plans, Undo names the successor
 *   U4  a refused undo says why: an overlap offers "Undo anyway" (allowOverlap), a final one offers nothing
 *   U5  an unconfirmed undo is never claimed either way, and is not retried by itself
 *   E1  a failed action is reported in My plans, beside the list, whatever mode Find a time is in
 *   C1  history opens with five, "Show more" reaches the rest
 *   F1  Check a Time and Compare ask before overlapping a plan, as Find a time does: Choose another time saves
 *       nothing; Save anyway re-sends the same plan with an explicit overlap allowance
 *   H1  one h1; every control has a name; the hidden view is not reachable
 */
import { React, mount, click, flush, act, typeInto } from './jsdomReactHarness';
import { runTimingSearch, type TimingSearchRequest } from '../packages/recommendation/src/timingSearch';
import { resolveTzOffsetMinutes } from '../apps/web/lib/timezone';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import { guardSuite } from './suiteIntegrity';
import { planRecord } from './planRecordFixtures';
import { groupPlansByDay, planDayOf } from '../apps/web/lib/planDayGroups';
import { WRITE_NOT_APPLIED, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';
import { planUndoRefusal } from '../apps/web/lib/planUndoMessages';

const { PlanWithAuraView } = require('../apps/web/components/PlanWithAuraView');
verifyClientSessionForTests();

const I = guardSuite('ux02PlanJsdom', ['G1', 'V1', 'V2', 'V3', 'O1', 'R1', 'D1', 'U1', 'U2', 'U3', 'U4', 'U5', 'E1', 'C1', 'H1', 'F1', 'ALL'], { timeoutMs: 300_000 });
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

type Reply = { status: number; body: unknown; raw?: boolean; refused?: boolean };
const mk = (r: Reply) => ({ ok: r.status >= 200 && r.status < 300, status: r.status, headers: new Headers(r.refused ? { [WRITE_OUTCOME_HEADER]: WRITE_NOT_APPLIED } : {}), json: async () => { if (r.raw) throw new SyntaxError('Unexpected token <'); return r.body; } });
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

const DAY = 86400000;
const el = (props: Record<string, unknown> = {}) => React.createElement(PlanWithAuraView, { onTimingSearch, timezone: TZ, ...props });
async function open(list: unknown[], props: Record<string, unknown> = {}) {
  calls = [];
  let rows = list;
  routes = { 'GET /api/plans': () => ({ status: 200, body: rows }) };
  const h = await mount(el(props));
  await settle();
  return { h, root: h.container as HTMLElement, setRows: (next: unknown[]) => { rows = next; } };
}
const view = (root: HTMLElement) => (Array.from(root.querySelectorAll('[data-plan-view]')) as HTMLElement[]).filter((v) => v.style.display !== 'none').map((v) => v.dataset.planView).join();
const tab = (root: HTMLElement, name: string) => byText(root, '[role="tab"]', name)[0];
const select = (root: HTMLElement, name: string) => root.querySelector(`select[aria-label="${name}"]`) as HTMLSelectElement;
const options = (s: HTMLSelectElement) => Array.from(s.options).map((o) => o.textContent).join('|');
const planRow = (root: HTMLElement, id: string) => root.querySelector(`[data-plan-row="${id}"]`) as HTMLElement | null;
const notice = (root: HTMLElement) => (root.querySelector('[data-plans-notice]')?.textContent ?? '').trim();
const button = (root: HTMLElement | null, text: string) => (root ? byText(root, 'button', text)[0] : undefined) as HTMLElement;
const posts = (end: string) => calls.filter((c) => c.method === 'POST' && c.url.endsWith(end));
async function act1(root: HTMLElement, id: string, action: string) {
  await click(planRow(root, id)!.querySelector('button[aria-expanded]') as HTMLElement);
  await click(button(planRow(root, id), action));
  await settle();
}
async function search(root: HTMLElement, title: string) {
  await typeInto(root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement, title);
  await settle();
  await click(byIncl(root, 'button', 'Find My Best Time')[0]);
  await settle();
}
const as = (status: string, plan: any, over: Record<string, unknown> = {}) => planRecord(plan.id, status as never, { title: plan.title, activityType: plan.title, plannedStartAt: plan.plannedStartAt, plannedEndAt: plan.plannedEndAt, durationMinutes: 30, ...over });
const LINKS = { goalActivityId: 'ga-1', captureId: null };
const A = row('p-a', 'Evening walk', 5 * 3600000);
const B = row('p-b', 'Dentist', 2 * DAY);

async function main() {
  {
    const evening = new Date('2026-12-20T16:00:00Z'); // 9:30 PM in Kolkata
    const plans = [{ id: 1, plannedStartAt: '2026-12-20T17:00:00Z' }, { id: 2, plannedStartAt: '2026-12-20T23:30:00Z' }, { id: 3, plannedStartAt: '2026-12-21T10:30:00Z' }, { id: 4, plannedStartAt: '2026-12-25T01:30:00Z' }, { id: 5, plannedStartAt: '2027-01-02T01:30:00Z' }];
    const groups = groupPlansByDay(plans, TZ, evening).map((g) => `${g.label}:${g.plans.map((p) => p.id).join('+')}`).join(' ');
    check('G1 plans are grouped by local day', groups === 'Today:1 Tomorrow:2+3 Fri, Dec 25:4 Sat, Jan 2, 2027:5', groups);
    check('G1 a plan at an event location uses that place\'s day', planDayOf({ plannedStartAt: '2026-12-21T01:00:00Z', eventTimezone: 'America/New_York' }, TZ, evening) === 'Today');
    const cross = groupPlansByDay([{ plannedStartAt: '2026-12-20T23:30:00Z', eventTimezone: TZ }, { plannedStartAt: '2026-12-21T02:00:00Z' }], 'America/New_York', new Date('2026-12-20T20:00:00Z')).map((g) => g.label).join();
    check('G1 days stay in order when plans are in different places', cross === 'Today,Tomorrow', cross);
    check('G1 the day before reads Yesterday', planDayOf({ plannedStartAt: '2026-12-19T12:00:00Z' }, 'Pacific/Kiritimati', new Date('2026-12-20T12:00:00Z')) === 'Yesterday');
  }
  {
    const { h, root } = await open([A, B]);
    check('V1 Plan opens on Find a time', view(root) === 'find' && tab(root, 'Find a time').getAttribute('aria-selected') === 'true');
    await search(root, 'Study');
    const found = root.querySelectorAll('[data-timing-option]').length;
    await click(tab(root, 'My plans'));
    await settle();
    check('V1 My plans shows the plans and not the search', view(root) === 'plans' && !!planRow(root, 'p-a'));
    await click(tab(root, 'Find a time'));
    await settle();
    check('V1 the search and its results are still there', found > 0 && root.querySelectorAll('[data-timing-option]').length === found && (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value === 'Study');

    const first = root.querySelector('[data-timing-option]') as HTMLElement;
    const why = first.querySelector('details') as HTMLDetailsElement;
    const outside = (first.textContent ?? '').replace(why.textContent ?? '', '');
    check('R1 time, suitability and one action are on the option; the score is only under "Why this time?"', /\d:\d\d (AM|PM) - \d/.test(outside) && !/Aura Fit/.test(outside) && /Aura Fit \d/.test(why.textContent ?? '') && !why.open);
    check('R1 only the first option is called the best match', byText(root, '*', 'Best match').length === 1 && (first.textContent ?? '').startsWith('Best match'));
    await h.unmount();
  }
  {
    const { h, root } = await open([A], { initialActivity: 'Study', initialActivityKey: 1 });
    check('V2 an activity hand-off opens Find a time, filled in', view(root) === 'find' && (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value === 'Study');
    await h.unmount();
    const p = await open([A], { focusPlansKey: 1 });
    check('V2 a "my plans" hand-off opens My plans', view(p.root) === 'plans');
    await p.h.unmount();
    const done = planRecord('p-old', 'LOGGED', { title: 'Old walk', activityType: 'Walk', plannedStartAt: at(-DAY), plannedEndAt: at(-DAY + 1800000), durationMinutes: 30, loggedAt: at(-DAY), habitLogId: 'h' });
    const d = await open([A, done], { focusPlansKey: 1, focusPlanId: 'p-old' });
    check('V2 a hand-off to a plan that is already done opens Completed at it', (d.root.querySelector('[data-plans-completed]') as HTMLDetailsElement).open && planRow(d.root, 'p-old')?.querySelector('button')?.getAttribute('aria-expanded') === 'true');
    await d.h.unmount();
  }
  {
    const { h, root } = await open([A]);
    check('V3 When keeps all five', options(select(root, 'When')) === 'Today|Tomorrow|This weekend|Next 7 days|Pick dates', options(select(root, 'When')));
    check('V3 Preferred time keeps all five', options(select(root, 'Preferred time')) === 'Anytime|Morning|Afternoon|Evening|Night');
    check('V3 Duration keeps its presets', /15 min\|30 min\|60 min\|90 min/.test(options(select(root, 'Duration'))), options(select(root, 'Duration')));
    const more = root.querySelector('details[data-plan-more]') as HTMLDetailsElement;
    check('O1 More options starts closed and holds the goal link', !!more && !more.open && /Link to a Goal/.test(more.textContent ?? ''));
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    check('V3 moving keeps the plan\'s own length (locked), with no goal control and both ways to choose', view(root) === 'find' && select(root, 'Duration').disabled && !root.querySelector('[data-plan-more]') && !!tab(root, 'Find a Better Time') && !!tab(root, 'Choose My Own Time'));
    await click(button(root, 'Keep the original time'));
    await settle();
    check('V3 "Keep the original time" writes nothing and returns to My plans', view(root) === 'plans' && calls.every((c) => c.method === 'GET') && !select(root, 'Duration').disabled);
    // Finishing the plan elsewhere ends the move.
    await act1(root, 'p-a', 'Move');
    await click(tab(root, 'My plans'));
    const logged = as('LOGGED', A, { loggedAt: at(0), habitLogId: 'h1' });
    routes['POST /api/plans/p-a/log'] = () => ({ status: 200, body: { plan: logged, habitLog: { id: 'h1' } } });
    await act1(root, 'p-a', 'Done');
    await click(tab(root, 'Find a time'));
    check('V3 finishing the plan being moved ends the move', !tab(root, 'Find a Better Time') && !select(root, 'Duration').disabled && !/Moving “/.test(root.textContent ?? ''));
    await h.unmount();
  }
  {
    const all = planRecord('p-all', 'UPCOMING', { title: 'Retreat', activityType: 'Retreat', plannedStartAt: at(-3600000), plannedEndAt: at(3 * DAY), durationMinutes: 4380 });
    const { h, root } = await open([all]);
    await search(root, 'Study');
    const notes = Array.from(root.querySelectorAll('[data-timing-plan-overlap]'));
    check('D1 every option inside the user\'s own plan says so', notes.length > 0 && notes.length === root.querySelectorAll('[data-timing-option]').length && notes.every((n) => /Overlaps your plan “Retreat”/.test(n.textContent ?? '')));
    await h.unmount();
    const free = await open([B]);
    await search(free.root, 'Study');
    check('D1 ...and nothing is said when nothing overlaps', free.root.querySelectorAll('[data-timing-option]').length > 0 && !free.root.querySelector('[data-timing-plan-overlap]'));
    await free.h.unmount();
  }
  {
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    const logged = { ...A, status: 'LOGGED', loggedAt: at(0), habitLogId: 'h1' };
    routes['POST /api/plans/p-a/log'] = () => { setRows([logged, B]); return { status: 200, body: { plan: logged, habitLog: { id: 'h1' } } }; };
    routes['POST /api/plans/p-a/undo'] = () => { setRows([A, B]); return { status: 200, body: { plan: A } }; };
    await act1(root, 'p-a', 'Done');
    check('U1 Done is confirmed with its Undo; the plan is in Completed, not Upcoming', notice(root).startsWith('Evening walk marked done.') && !!button(root, 'Undo') && !root.querySelector('section [data-plan-row="p-a"]') && !!root.querySelector('[data-plans-completed] [data-plan-row="p-a"]'), notice(root));
    await click(button(root, 'Undo'));
    await settle();
    check('U1 one undo is sent for that outcome', posts('/undo').length === 1 && JSON.stringify(posts('/undo')[0].body) === '{"outcome":"DONE"}', posts('/undo'));
    check('U1 the plan is back, from the re-read list', notice(root).startsWith('Evening walk is back in your plans.') && !!button(root, 'Dismiss') && !!root.querySelector('section [data-plan-row="p-a"]') && !button(root, 'Undo'), notice(root));
    await h.unmount();
  }
  {
    // Undo of A is still in flight when B is marked done: B keeps its own Undo.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    const doneA = as('LOGGED', A, { loggedAt: at(0), habitLogId: 'h1' });
    const doneB = as('LOGGED', B, { loggedAt: at(0), habitLogId: 'h2' });
    routes['POST /api/plans/p-a/log'] = () => { setRows([doneA, B]); return { status: 200, body: { plan: doneA, habitLog: { id: 'h1' } } }; };
    routes['POST /api/plans/p-b/log'] = () => ({ status: 200, body: { plan: doneB, habitLog: { id: 'h2' } } });
    let answer: (r: Reply) => void = () => {};
    routes['POST /api/plans/p-a/undo'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await act1(root, 'p-a', 'Done');
    const undo = button(root, 'Undo');
    await act(async () => { undo.click(); undo.click(); });
    await settle();
    check('U1 a double tap sends one undo', posts('/undo').length === 1);
    await act1(root, 'p-b', 'Done');
    setRows([A, doneB]);
    await act(async () => { answer({ status: 200, body: { plan: A } }); });
    await settle();
    check('U1 finishing one undo leaves another plan\'s Undo in place', /Dentist marked done\./.test(notice(root)) && /Evening walk is back in your plans\./.test(notice(root)) && !!button(root, 'Undo'), notice(root));
    await h.unmount();
  }
  {
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    const skipped = as('SKIPPED', A);
    routes['POST /api/plans/p-a/skip'] = () => { setRows([skipped, B]); return { status: 200, body: { plan: skipped, links: LINKS } }; };
    const other = { planId: 'p-b', title: 'Dentist', plannedStartAt: B.plannedStartAt, plannedEndAt: B.plannedEndAt };
    routes['POST /api/plans/p-a/undo'] = (body) => (body.allowOverlap ? (setRows([A, B]), { status: 200, body: { plan: A } }) : { status: 409, refused: true, body: { error: 'x', code: 'SLOT_TAKEN', other } });
    await act1(root, 'p-a', 'Skip');
    check('U2 Skip is confirmed with its Undo', notice(root).startsWith('Evening walk skipped.') && !!button(root, 'Undo'), { n: notice(root), a: alerts(root), c: calls.map((c) => c.method + ' ' + c.url) });
    await click(button(root, 'Undo'));
    await settle();
    check('U2 Undo after Skip returns the links the server gave', JSON.stringify(posts('/undo')[0]?.body) === JSON.stringify({ outcome: 'SKIPPED', links: LINKS }), posts('/undo'));
    const sent = posts('/undo').length;
    if (button(root, 'Undo anyway')) {
      check('U4 an overlap names the other plan and asks', /now overlaps “Dentist”/.test(notice(root)), notice(root));
      await click(button(root, 'Undo anyway'));
      await settle();
      check('U4 "Undo anyway" accepts the overlap explicitly', posts('/undo').length === sent + 1 && posts('/undo')[sent].body.allowOverlap === true && !!planRow(root, 'p-a'));
    } else check('U4 an overlap names the other plan and asks', false, notice(root));
    await h.unmount();
    const final = planUndoRefusal('Walk', 'REPLANNED', other, TZ);
    check('U4 a plan planned again since cannot be undone', final.final === true && /planned again since: “Dentist”/.test(final.text));
  }
  {
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    routes['POST /api/plans/p-a/move'] = () => ({ status: 400, refused: true, body: { error: 'newStartAt must be in the future.', code: 'INVALID_DESTINATION' } });
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    check('U3 a time that has just passed is refused in plain words, still on Find a time', view(root) === 'find' && alerts(root).join() === 'Choose a time later than now.', alerts(root));
    routes['POST /api/plans/p-a/move'] = (body) => {
      const end = new Date(new Date(body.newStartAt).getTime() + 30 * 60000).toISOString();
      const moved = planRecord('p-a2', 'UPCOMING', { title: 'Evening walk', activityType: 'Evening walk', plannedStartAt: body.newStartAt, plannedEndAt: end, durationMinutes: 30, rescheduledFromPlanId: 'p-a' });
      setRows([moved, B]);
      return { status: 200, body: { from: as('MOVED', A), plan: moved } };
    };
    routes['POST /api/plans/p-a/undo'] = () => ({ status: 504, body: '<html/>', raw: true });
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    check('U3 the move is confirmed in My plans with its new day and time', view(root) === 'plans' && /^Evening walk moved to .+, \d+:\d\d (AM|PM)\./.test(notice(root)) && !!planRow(root, 'p-a2') && !planRow(root, 'p-a'), { v: view(root), n: notice(root), a: alerts(root) });
    if (button(root, 'Undo')) { await click(button(root, 'Undo')); await settle(); }
    check('U3 Undo names the plan the move made', JSON.stringify(posts('/undo')[0]?.body) === '{"outcome":"MOVED","successorId":"p-a2"}', posts('/undo'));
    check('U5 an unanswered undo is "couldn\'t confirm", sent once, and can be tried again', /couldn't confirm whether this was undone/.test(notice(root)) && posts('/undo').length === 1 && !!button(root, 'Try undo again'), notice(root));
    await h.unmount();
  }
  {
    // The move happened but its answer was lost: the re-read list says so, and nothing invites planning it twice.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    const moved = planRecord('p-a3', 'UPCOMING', { title: 'Evening walk', activityType: 'Evening walk', plannedStartAt: at(DAY), plannedEndAt: at(DAY + 1800000), durationMinutes: 30, rescheduledFromPlanId: 'p-a' });
    routes['POST /api/plans/p-a/move'] = () => { setRows([moved, B]); /* as the server: moved plans are left out */ return { status: 504, body: '<html/>', raw: true }; };
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    check('U3 a move whose answer was lost but which happened is shown in My plans, not left as a new search', view(root) === 'plans' && /^Evening walk moved\./.test(notice(root)) && alerts(root).length === 0 && !!planRow(root, 'p-a3') && (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value === '', { v: view(root), n: notice(root), a: alerts(root) });
    await h.unmount();
  }
  {
    // The same, with the user already on My plans when the lost answer arrives.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    const moved = planRecord('p-a4', 'UPCOMING', { title: 'Evening walk', activityType: 'Evening walk', plannedStartAt: at(DAY), plannedEndAt: at(DAY + 1800000), durationMinutes: 30, rescheduledFromPlanId: 'p-a' });
    let answer: (r: Reply) => void = () => {};
    routes['POST /api/plans/p-a/move'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await click(byText(root, 'button', 'Use this time')[0]);
    await click(tab(root, 'My plans'));
    setRows([moved, B]);
    await act(async () => { answer({ status: 504, body: '<html/>', raw: true }); });
    await settle();
    check('U3 ...also when My plans is already showing', view(root) === 'plans' && /^Evening walk moved\./.test(notice(root)) && alerts(root).length === 0, { n: notice(root), a: alerts(root) });
    await click(tab(root, 'Find a time'));
    check('U3 ...and Find a time is left empty, not set up to plan it again', (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value === '' && !tab(root, 'Find a Better Time'));
    await h.unmount();
  }
  {
    // Cancelled elsewhere while a move's answer was lost: said, and never called a move.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    await click(byIncl(root, 'button', 'Find My Best Time')[0]);
    await settle();
    routes['POST /api/plans/p-a/move'] = () => { setRows([B]); return { status: 504, body: '<html/>', raw: true }; };
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    check('U3 a plan that went elsewhere is never called moved, and the move\'s own "couldn\'t confirm" stays', view(root) === 'plans' && !/moved\./.test(notice(root)) && /couldn't confirm whether this was rescheduled/.test(notice(root)) && (root.querySelector('input[placeholder^="e.g. Workout"]') as HTMLInputElement).value === '', { n: notice(root), a: alerts(root) });
    await h.unmount();
  }
  {
    // Another plan's unconfirmed answer is never replaced when the plan being moved settles elsewhere.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    await act1(root, 'p-a', 'Move');
    await click(tab(root, 'My plans'));
    routes['POST /api/plans/p-b/skip'] = () => { setRows([B]); return { status: 504, body: '<html/>', raw: true }; };
    await act1(root, 'p-b', 'Skip');
    check('U3 another plan\'s "couldn\'t confirm" stays when the plan being moved settles elsewhere', /couldn't confirm whether this was skipped/.test(notice(root)) && !/upcoming|moved\./.test(notice(root)), notice(root));
    await h.unmount();
  }
  {
    // Undo of A is refused after B was marked done: both are said.
    const { h, root, setRows } = await open([A, B]);
    await click(tab(root, 'My plans'));
    const doneA = as('LOGGED', A, { loggedAt: at(0), habitLogId: 'h1' });
    const doneB = as('LOGGED', B, { loggedAt: at(0), habitLogId: 'h2' });
    routes['POST /api/plans/p-a/log'] = () => { setRows([doneA, B]); return { status: 200, body: { plan: doneA, habitLog: { id: 'h1' } } }; };
    routes['POST /api/plans/p-b/log'] = () => { setRows([doneA, doneB]); return { status: 200, body: { plan: doneB, habitLog: { id: 'h2' } } }; };
    let answer: (r: Reply) => void = () => {};
    routes['POST /api/plans/p-a/undo'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await act1(root, 'p-a', 'Done');
    await click(button(root, 'Undo'));
    await act1(root, 'p-b', 'Done');
    await act(async () => { answer({ status: 409, refused: true, body: { error: 'x', code: 'TOO_OLD' } }); });
    await settle();
    check('U4 a refusal is never silent, even when another Undo is showing by then', /Dentist marked done\./.test(notice(root)) && /Evening walk was changed too long ago to undo\./.test(notice(root)) && !!button(root, 'Undo'), notice(root));
    await h.unmount();
  }
  {
    const { h, root } = await open([A]);
    await click(button(root, 'Compare'));
    await click(tab(root, 'My plans'));
    routes['POST /api/plans/p-a/skip'] = () => ({ status: 504, body: '<html/>', raw: true });
    await act1(root, 'p-a', 'Skip');
    check('E1 the failure is beside the list and said once', /couldn't confirm whether this was skipped/.test(notice(root)) && alerts(root).filter((a) => /skipped/.test(a)).length === 1, alerts(root));
    await h.unmount();
  }
  {
    // A refused Compare save is explained where it happened, with the way to the plans.
    const { h, root } = await open([A]);
    await click(button(root, 'Compare'));
    const inputs = Array.from(root.querySelectorAll('section[aria-label="Compare two times"] input')) as HTMLInputElement[];
    const day = at(2 * DAY).slice(0, 10);
    for (const [i, v] of ['Study', day, '10:00', day, '15:00'].entries()) await typeInto(inputs[i], v);
    await click(button(root, 'Compare Times'));
    await settle();
    const uses = byText(root, 'button', 'Use this time');
    check('E1 Compare offers a save on each option', uses.length === 2, uses.length);
    routes['POST /api/plans'] = () => ({ status: 409, refused: true, body: { error: 'x', code: 'CAPACITY_EXCEEDED' } });
    if (uses[1]) { await click(uses[1]); await settle(); }
    check('E1 a refused Compare save says why, once', alerts(root).length === 1 && !!button(root, 'View your plans'), alerts(root));
    routes['POST /api/plans'] = (b) => ({ status: 200, body: planRecord('p-new', 'UPCOMING', { title: b.title, activityType: b.title, plannedStartAt: b.plannedStartAt, plannedEndAt: b.plannedEndAt, durationMinutes: b.durationMinutes }) });
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    check('E1 saving the other option clears that refusal', byText(root, 'button', 'Planned').length === 1 && alerts(root).length === 0, alerts(root));
    await h.unmount();
  }
  {
    const history = Array.from({ length: 12 }, (_, i) => planRecord(`d-${i}`, 'LOGGED', { title: `Walk ${i}`, activityType: 'Walk', plannedStartAt: at(-(i + 1) * DAY), plannedEndAt: at(-(i + 1) * DAY + 1800000), durationMinutes: 30, loggedAt: at(-(i + 1) * DAY), habitLogId: `h${i}` }));
    const { h, root } = await open([A, ...history]);
    const done = root.querySelector('[data-plans-completed]') as HTMLDetailsElement;
    const count = () => done.querySelectorAll('article').length;
    check('C1 history is closed and starts with five', !done.open && count() === 5 && /Completed · 12/.test(done.textContent ?? ''));
    await click(button(done, 'Show more'));
    check('C1 Show more reaches the rest', count() === 12 && !button(done, 'Show more'));
    check('H1 exactly one page heading', root.querySelectorAll('h1').length === 1);
    const unnamed = Array.from(root.querySelectorAll('button, select, input')).filter((c) => !(c.textContent ?? '').trim() && !c.getAttribute('aria-label') && !c.closest('label'));
    check('H1 every control has a name', unnamed.length === 0, unnamed.map((u) => u.outerHTML.slice(0, 120)));
    check('H1 the other view is display:none, so it is out of the tab order', (root.querySelector('[data-plan-view="plans"]') as HTMLElement).style.display === 'none');
    await h.unmount();
  }
  for (const mode of ['Check a Time', 'Compare'] as const) {
    const { h, root } = await open([A]);
    await click(button(root, mode));
    const day = at(2 * DAY).slice(0, 10);
    const section = root.querySelector(mode === 'Compare' ? 'section[aria-label="Compare two times"]' : 'section[aria-label="Check a time"]') as HTMLElement;
    const inputs = Array.from(section.querySelectorAll('input')) as HTMLInputElement[];
    for (const [i, v] of (mode === 'Compare' ? ['Study', day, '10:00', day, '15:00'] : ['Study', day, '10:00']).entries()) await typeInto(inputs[i], v);
    await click(button(root, mode === 'Compare' ? 'Compare Times' : 'Check This Time'));
    await settle();
    const conflict = { error: 'That time overlaps another plan.', code: 'PLAN_OVERLAP', conflict: { title: 'Team call', plannedStartAt: at(2 * DAY), plannedEndAt: at(2 * DAY + 1800000) } };
    routes['POST /api/plans'] = (b) => (b.overlapPolicy === 'ALLOW'
      ? { status: 200, body: planRecord('p-ok', 'UPCOMING', { title: b.title, activityType: b.title, plannedStartAt: b.plannedStartAt, plannedEndAt: b.plannedEndAt, durationMinutes: b.durationMinutes }) }
      : { status: 409, refused: true, body: conflict });
    const panel = () => root.querySelector('[role="alert"][aria-labelledby="plan-overlap-heading"]') as HTMLElement | null;
    const plansPosts = () => calls.filter((c) => c.method === 'POST' && c.url === '/api/plans');
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    const first = plansPosts()[0]?.body;
    check(`F1 ${mode}: a save that would overlap is refused first and asks`, first?.overlapPolicy === 'REJECT_ACTIVE_OVERLAP' && !!panel() && /Team call/.test(panel()!.textContent ?? '') && byText(root, 'button', 'Planned').length === 0, first);
    const card = panel()?.previousElementSibling as HTMLElement | null;
    check(`F1 ${mode}: the question sits directly under the option it is about`, !!card && card.hasAttribute('data-timing-option') && byText(card, 'button', 'Use this time').length === 1);
    const before = calls.length;
    await click(byText(panel()!, 'button', 'Choose another time')[0]);
    await settle();
    check(`F1 ${mode}: Choose another time closes it and writes nothing`, !panel() && calls.slice(before).every((c) => c.method === 'GET') && plansPosts().length === 1 && byText(root, 'button', 'Planned').length === 0);
    await click(byText(root, 'button', 'Use this time')[0]);
    await settle();
    await click(byIncl(panel()!, 'button', 'Save anyway')[0]);
    await settle();
    const posts = plansPosts();
    const { overlapPolicy: p2, ...again } = posts[2]?.body ?? {};
    const { overlapPolicy: p1, ...refused } = posts[1]?.body ?? {};
    check(`F1 ${mode}: Save anyway sends that same plan once more, explicitly allowing the overlap, and it is Planned`, posts.length === 3 && p1 === 'REJECT_ACTIVE_OVERLAP' && p2 === 'ALLOW' && JSON.stringify(again) === JSON.stringify(refused) && !panel() && byText(root, 'button', 'Planned').length === 1, posts.map((c) => c.body?.overlapPolicy));
    // The other option (Better nearby, or Compare's second time) asks the same way, under itself.
    if (mode === 'Compare') {
      const second = () => byText(root, 'button', 'Use this time')[0];
      await click(second());
      await settle();
      const under = panel()?.previousElementSibling as HTMLElement | null;
      check(`F1 ${mode}: the second option asks under itself`, !!panel() && !!under && byText(under, 'button', 'Use this time').length === 1 && plansPosts().length === 4 && plansPosts()[3].body.overlapPolicy === 'REJECT_ACTIVE_OVERLAP');
      await click(tab(root, 'My plans'));
      await click(tab(root, 'Find a time'));
      await click(button(root, 'Compare Times'));
      await settle();
      check(`F1 ${mode}: a new comparison clears the question`, !panel());
    } else {
      const nearby = byText(root, 'button', 'Use better time')[0];
      if (nearby) {
        await click(nearby);
        await settle();
        const under = panel()?.previousElementSibling as HTMLElement | null;
        check(`F1 ${mode}: Better nearby asks under itself`, !!panel() && !!under && byText(under, 'button', 'Use better time').length === 1 && plansPosts()[3]?.body.overlapPolicy === 'REJECT_ACTIVE_OVERLAP');
        await click(button(root, 'Find a time instead'));
        check(`F1 ${mode}: leaving Check a Time clears the question`, !panel());
      } else check(`F1 ${mode}: (no better nearby time for this slot)`, true);
    }
    await h.unmount();
  }
  check('ALL no unhandled rejection or window error', unhandled.length === 0 && windowErrors.length === 0, { unhandled: unhandled.map(String), windowErrors: windowErrors.map(String) });
}
main()
  .catch((err) => { failed++; console.log(`FAIL exception ${err instanceof Error ? err.stack : String(err)}`); })
  .finally(() => {
    I.complete(() => {
      console.log(`\n${passed} passed, ${failed} failed`);
      process.exit(failed === 0 ? 0 : 1);
    }, (label) => { failed++; console.log(`FAIL ${label}`); });
  });
