/**
 * AURA-AUTH-SESSION-01-I2 (40725) -- the dispatch boundary: a request is sent only if, AT THE ACTUAL DISPATCH
 * POINT (after any session wait), its originating session is still the active one AND its originating view /
 * interaction is still current. Extends the 40724 reproductions (P2-1) on the real components.
 *
 * AUTH's transport waits only while the session is NOT active. Two suspensions are exercised:
 *   signout    -- a sign-out in flight, then it fails and the same session is re-confirmed;
 *   revalidate -- the session is being re-verified (ownerless check pending), then confirmed.
 *
 *   W   all eight Groups / Moments writes issued during a suspension:
 *         view ends (unmount)             -> never sent
 *         view still current              -> sent once after recovery (valid)
 *         account switch / same-account re-login -> never sent (session boundary, unchanged)
 *   B   Back (PeopleView) while a create waits -> never sent; the list is not refreshed by it
 *   R   ordinary detail reads (Moment, Group, My People) and the group-members read issued during a suspension:
 *         view ends -> never sent; view current -> sent once; StrictMode replay -> sent exactly once
 *   C   reconciliation: the detail reload after an unconfirmed write and the post-write list refresh, waiting
 *       while the view / destination ends -> never sent; the refused refresh only marks the list out of date
 *       and it loads once when revisited
 *   C3  a refused load of a list that had FAILED (its error cleared when the load began) is never left on
 *       "Loading..." without a request: the next visit loads it once (independent verification of 8d384ec3)
 *   E   My People edit form: its preload reads waiting when the form is left are never sent
 *   D   already-dispatched requests are unaffected (sent once; outcome classified as before); a confirmed
 *       write's refresh onto the still-active destination list is sent (40717)
 *   P   P2-2 (detail reads under a replacement session) and P3 (disabled-collection 404) stay protected
 */
import { React, mount, typeInto, act } from './jsdomReactHarness';
import { MomentForm, MomentDetail } from '../apps/web/components/MyMoments';
import { GroupForm, GroupDetailView } from '../apps/web/components/MyGroups';
import { SessionOperationProvider, createSessionOperation } from '../apps/web/lib/sessionOperation';
import { createTransport } from '../apps/web/lib/apiTransport';
import { SessionStore } from '../apps/web/lib/sessionStore';

for (const k of ['AURA_MY_PEOPLE_ENABLED', 'NEXT_PUBLIC_AURA_MY_PEOPLE', 'AURA_MY_GROUPS_ENABLED', 'NEXT_PUBLIC_AURA_MY_GROUPS']) process.env[k] = '1';
const { PeopleView } = require('../apps/web/components/PeopleView');
const h = React.createElement;

let failures = 0;
let passed = 0;
function check(cond: unknown, label: string, detail?: unknown) {
  if (cond) passed++;
  else {
    failures++;
    console.log(`FAIL ${label}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}
const unhandled: unknown[] = [];
process.on('unhandledRejection', (r) => { unhandled.push(r); });
const renderErrors: unknown[] = [];
window.addEventListener('error', (e) => { renderErrors.push((e as ErrorEvent).error); e.preventDefault(); });
const quiet = console.error;
console.error = () => {};

const tick = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body }) as unknown as Response;

const PEOPLE = [{ id: 'p1', name: 'Asha' }, { id: 'p2', name: 'Ben' }];
const PEOPLE_ROWS = [{ id: 'p1', name: 'Asha', relationshipType: 'FRIEND', relationshipLabel: 'Friend' }, { id: 'p2', name: 'Ben', relationshipType: 'FRIEND', relationshipLabel: 'Friend' }];
const PART = { id: 'mp1', personId: 'p1', name: 'Asha', removed: false };
const MOMENT = { id: 'm1', title: 'Dinner', description: null, activityId: null, participants: [PART], groups: [] as unknown[] };
const MEMBER = { id: 'p1', name: 'Asha', relationshipType: 'FRIEND' };
const GROUP = { id: 'g1', name: 'Family', kind: 'FAMILY', memberCount: 2, members: [MEMBER, { id: 'p2', name: 'Ben', relationshipType: 'FRIEND' }] };
const PERSON = { id: 'p1', name: 'Asha', relationshipType: 'FRIEND', relationshipLabel: 'Friend', natalContext: null, occasions: [] };
const MOMENT_ITEM = { id: 'm1', title: 'Dinner', activityId: null, participantCount: 1, participantNames: ['Asha'], groupNames: [] };
const GROUP_ITEM = { id: 'g1', name: 'Family', kind: 'FAMILY', memberCount: 2 };

// ---------------------------------------------------------------- harness
type Suspension = 'signout' | 'revalidate';
interface World {
  store: SessionStore;
  log: string[];
  fetchDouble: typeof fetch;
  op(): ReturnType<typeof createSessionOperation>;
  suspend(): Promise<void>;
  recover(): Promise<void>;
  replace(): Promise<void>;
}
function world(kind: Suspension, routes: (method: string, path: string) => Response | Promise<Response> | null = () => null): World {
  const store = new SessionStore();
  store.confirmSignedIn();
  const log: string[] = [];
  let resolveCheck: ((a: 'signed_in') => void) | null = null;
  const fetchDouble = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(input).split('?')[0];
    log.push(`${method} ${path}`);
    const custom = routes(method, path);
    if (custom) return custom;
    if (path === '/api/people') return reply(200, PEOPLE_ROWS, { 'x-aura-my-people': 'enabled' });
    if (path === '/api/people/p1') return reply(200, PERSON, { 'x-aura-my-people': 'enabled' });
    if (path.startsWith('/api/people/')) return reply(200, []);
    if (path === '/api/groups') return method === 'POST' ? reply(201, { ...GROUP, id: 'g2', name: 'Club', memberCount: 0, members: [] }) : reply(200, [GROUP_ITEM], { 'x-aura-my-groups': 'enabled' });
    if (path === '/api/moments') return method === 'POST' ? reply(201, { ...MOMENT, id: 'm2', title: 'New one' }) : reply(200, [MOMENT_ITEM]);
    if (path === '/api/moments/m1/participants') return reply(200, { ...MOMENT, participants: [PART, { id: 'mp2', personId: 'p2', name: 'Ben', removed: false }] });
    if (path === '/api/moments/m1') return method === 'DELETE' ? reply(200, { ok: true }) : method === 'PATCH' ? reply(200, { ...MOMENT, title: 'Dinner (moved)' }) : reply(200, MOMENT);
    if (path === '/api/groups/g1/members') return reply(200, { ...GROUP, memberCount: 1, members: [GROUP.members[1]] });
    if (path === '/api/groups/g1') return method === 'DELETE' ? reply(200, { ok: true }) : method === 'PATCH' ? reply(200, { ...GROUP, name: 'Whole family' }) : reply(200, GROUP);
    return reply(404, { error: 'unrouted' });
  }) as unknown as typeof fetch;
  return {
    store,
    log,
    fetchDouble,
    op: () => createSessionOperation(store, createTransport(store, fetchDouble)),
    async suspend() {
      if (kind === 'signout') {
        await act(async () => { store.startSignOut(); });
        return;
      }
      // Re-verification: the session is unverified while the designated check is pending (same generation).
      store.setVerifier(() => new Promise((r) => { resolveCheck = r as (a: 'signed_in') => void; }));
      await act(async () => { store.startSignOut(); store.endSignOut('failed'); });
    },
    async recover() {
      if (kind === 'signout') {
        store.setVerifier(async () => 'signed_in');
        await act(async () => { store.endSignOut('failed'); });
      } else {
        await act(async () => { resolveCheck?.('signed_in'); });
        if (!resolveCheck) {
          store.setVerifier(async () => 'signed_in');
          await act(async () => { store.ensureVerified(); });
        }
      }
      await settle();
    },
    async replace() {
      // The originating session ends; account B (or the same account, re-login) gets a NEW session.
      await act(async () => { if (store.signingOut) store.endSignOut('signed_out'); else store.confirmSignedOut(); });
      await act(async () => { store.confirmSignedIn(); });
      await settle();
    },
  };
}
const inProvider = (w: World, el: unknown, strict = false) => {
  const tree = h(SessionOperationProvider, { operation: w.op() }, el);
  return strict ? h(React.StrictMode, null, tree) : tree;
};
const byText = (c: HTMLElement, re: RegExp) => Array.from(c.querySelectorAll('button')).find((b) => re.test((b.textContent ?? '').trim()) || re.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement | undefined;
const clickEl = (el: HTMLElement | undefined, what: string) => act(async () => { if (!el) throw new Error('missing ' + what); el.click(); });
const submit = (c: HTMLElement) => act(async () => { c.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const count = (log: string[], req: string) => log.filter((l) => l === req).length;

// ---------------------------------------------------------------- the eight writes
interface WriteOp {
  name: string;
  req: string;
  element(): unknown;
  prepare(c: HTMLElement): Promise<void>;
  fire(c: HTMLElement): Promise<void>;
}
const noop = () => {};
const WRITES: WriteOp[] = [
  { name: 'Moment create', req: 'POST /api/moments', element: () => h(MomentForm, { mode: 'ADD', people: PEOPLE, groups: [], onSaved: noop, onCancel: noop }),
    async prepare(c) { await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'New one'); await clickEl(c.querySelector('[data-testid=moment-person-option] input') as HTMLElement, 'person'); }, fire: submit },
  { name: 'Moment update', req: 'PATCH /api/moments/m1', element: () => h(MomentForm, { mode: 'EDIT', moment: MOMENT, people: PEOPLE, groups: [], onSaved: noop, onCancel: noop }),
    async prepare(c) { await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Dinner (moved)'); }, fire: submit },
  { name: 'Moment participants', req: 'PUT /api/moments/m1/participants', element: () => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: noop, onDeleted: noop, onChanged: noop, onOpenPerson: noop }),
    async prepare(c) {
      await clickEl(byText(c, /Change people/), 'Change people');
      const ben = Array.from(c.querySelectorAll('[data-testid=moment-person-option]')).find((l) => (l.textContent ?? '').includes('Ben'));
      await clickEl(ben?.querySelector('input') as HTMLElement, 'Ben');
    }, fire: (c) => clickEl(byText(c, /Save people/), 'Save people') },
  { name: 'Moment delete', req: 'DELETE /api/moments/m1', element: () => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: noop, onDeleted: noop, onChanged: noop, onOpenPerson: noop }),
    async prepare(c) { await clickEl(byText(c, /Delete Moment/), 'Delete Moment'); }, fire: (c) => clickEl(byText(c, /Yes, delete Moment/), 'confirm') },
  { name: 'Group create', req: 'POST /api/groups', element: () => h(GroupForm, { mode: 'ADD', onSaved: noop, onCancel: noop }),
    async prepare(c) { await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Club'); }, fire: submit },
  { name: 'Group update', req: 'PATCH /api/groups/g1', element: () => h(GroupForm, { mode: 'EDIT', group: GROUP, onSaved: noop, onCancel: noop }),
    async prepare(c) { await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Whole family'); }, fire: submit },
  { name: 'Group members', req: 'PUT /api/groups/g1/members', element: () => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onChanged: noop }),
    async prepare() {}, fire: (c) => clickEl(byText(c, /^Remove Asha from Family$/), 'remove member') },
  { name: 'Group delete', req: 'DELETE /api/groups/g1', element: () => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onChanged: noop }),
    async prepare(c) { await clickEl(byText(c, /Delete group/), 'Delete group'); }, fire: (c) => clickEl(byText(c, /Yes, delete group/), 'confirm') },
];

type Ending = 'unmount' | 'current' | 'switch' | 'relogin';
async function writeCase(op: WriteOp, suspension: Suspension, ending: Ending) {
  const tag = `W ${op.name} / ${suspension} / ${ending}`;
  const w = world(suspension);
  const a = await mount(inProvider(w, op.element()));
  await settle();
  await op.prepare(a.container as HTMLElement);
  await w.suspend();
  await op.fire(a.container as HTMLElement);
  await settle();
  check(count(w.log, op.req) === 0, `${tag}: waits while the session is suspended`, w.log);
  if (ending === 'unmount') await a.unmount();
  if (ending === 'switch' || ending === 'relogin') await w.replace();
  else await w.recover();
  const sent = count(w.log, op.req);
  if (ending === 'current') check(sent === 1, `${tag}: VALID -- sent exactly once after recovery`, w.log);
  else check(sent === 0, `${tag}: never sent (${ending === 'unmount' ? 'view ended' : 'session replaced'})`, w.log);
  if (ending !== 'unmount') await a.unmount();
}

// ---------------------------------------------------------------- reads
interface ReadCase { name: string; req: string; element(): unknown }
const READS: ReadCase[] = [
  { name: 'Moment detail read', req: 'GET /api/moments/m1', element: () => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: noop, onDeleted: noop, onChanged: noop, onOpenPerson: noop }) },
  { name: 'Group detail read', req: 'GET /api/groups/g1', element: () => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onChanged: noop }) },
  { name: 'Group-members read (Moment form with a group)', req: 'GET /api/groups/g1', element: () => h(MomentForm, { mode: 'ADD', people: PEOPLE, groups: [{ id: 'g1', name: 'Family', kind: 'FAMILY', memberCount: 2 }], initialGroupId: 'g1', onSaved: noop, onCancel: noop }) },
];
async function readCase(r: ReadCase, suspension: Suspension, ending: Ending | 'strict') {
  const tag = `R ${r.name} / ${suspension} / ${ending}`;
  const w = world(suspension);
  await w.suspend();
  const a = await mount(inProvider(w, r.element(), ending === 'strict'));
  await settle();
  check(count(w.log, r.req) === 0, `${tag}: waits while the session is suspended`, w.log);
  if (ending === 'unmount') await a.unmount();
  if (ending === 'switch' || ending === 'relogin') await w.replace();
  else await w.recover();
  const sent = count(w.log, r.req);
  if (ending === 'current' || ending === 'strict') check(sent === 1, `${tag}: VALID -- sent exactly once after recovery${ending === 'strict' ? ' (the replayed effect run, not the abandoned one)' : ''}`, w.log);
  else check(sent === 0, `${tag}: never sent (${ending === 'unmount' ? 'view ended' : 'session replaced'})`, w.log);
  if (ending !== 'unmount') await a.unmount();
}

// ---------------------------------------------------------------- PeopleView flows
async function openPeople(w: World, strict = false) {
  const a = await mount(inProvider(w, h(PeopleView, { onBack: noop, onPlanWithPerson: noop }), strict));
  await settle();
  return { a, c: a.container as HTMLElement };
}
const tab = async (c: HTMLElement, name: string) => { await clickEl(byText(c, new RegExp(`^${name}$`)), name); await settle(); };

async function main() {
  // W: all eight writes x both suspensions x {view ends, view current, account switch, re-login}
  for (const op of WRITES) for (const s of ['signout', 'revalidate'] as Suspension[]) for (const e of ['unmount', 'current', 'switch', 'relogin'] as Ending[]) {
    try { await writeCase(op, s, e); } catch (err) { check(false, `W ${op.name} / ${s} / ${e}: ran`, (err as Error).message); }
  }

  // B: Back in PeopleView while a create waits
  for (const [label, tabName, open, field, value, req] of [
    ['Moment create', 'Moments', /New Moment/, '#moment-title', 'New one', 'POST /api/moments'],
    ['Group create', 'Groups', /New group/, '#group-name', 'Club', 'POST /api/groups'],
  ] as Array<[string, string, RegExp, string, string, string]>) {
    for (const s of ['signout', 'revalidate'] as Suspension[]) {
      const w = world(s);
      const { a, c } = await openPeople(w);
      await tab(c, tabName);
      await clickEl(byText(c, open), 'new');
      await settle();
      await typeInto(c.querySelector(field) as HTMLInputElement, value);
      if (label === 'Moment create') await clickEl(c.querySelector('[data-testid=moment-person-option] input') as HTMLElement, 'person');
      await w.suspend();
      await submit(c);
      await settle();
      await clickEl(byText(c, /^Back$/), 'Back');
      await settle();
      const mark = w.log.length;
      await w.recover();
      check(count(w.log, req) === 0, `B ${label} / ${s}: Back while waiting -> the write is never sent`, w.log.slice(mark));
      check(!w.log.slice(mark).some((l) => l.startsWith('GET /api/groups/') || l.startsWith('GET /api/moments/')), `B ${label} / ${s}: nothing opened`, w.log.slice(mark));
      await a.unmount();
    }
  }

  // R: ordinary detail reads x both suspensions x {view ends, view current, StrictMode, switch, re-login}
  for (const r of READS) for (const s of ['signout', 'revalidate'] as Suspension[]) for (const e of ['unmount', 'current', 'strict', 'switch', 'relogin'] as Array<Ending | 'strict'>) {
    try { await readCase(r, s, e); } catch (err) { check(false, `R ${r.name} / ${s} / ${e}: ran`, (err as Error).message); }
  }
  // R: My People detail read (PeopleView -> person), opened during a suspension, then Back (view ends) or kept.
  for (const s of ['signout', 'revalidate'] as Suspension[]) for (const keep of [false, true]) {
    const w = world(s);
    const { a, c } = await openPeople(w);
    await w.suspend();
    await clickEl(byText(c, /^View$/), 'View person');
    await settle();
    check(count(w.log, 'GET /api/people/p1') === 0, `R My People detail / ${s}: waits while suspended`);
    if (!keep) { await clickEl(byText(c, /^Back$/), 'Back'); await settle(); }
    await w.recover();
    const sent = count(w.log, 'GET /api/people/p1');
    check(keep ? sent === 1 : sent === 0, `R My People detail / ${s} / ${keep ? 'current' : 'Back'}: ${keep ? 'sent once' : 'never sent'}`, w.log);
    await a.unmount();
  }

  // C: reconciliation reads waiting while the view / destination ends
  for (const s of ['signout', 'revalidate'] as Suspension[]) {
    // C1 detail reconciliation after an unconfirmed delete. The reload is issued by the detail's own load
    // effect only AFTER the unconfirmed outcome is delivered -- which itself needs an active session -- so it
    // is sent at once and cannot be left waiting; its dispatch is the same effect-scoped read as R (whose
    // 'unmount' cases cover a waiting detail read). Here: the valid reconciliation is sent exactly once, and
    // a later suspension + unmount + recovery sends nothing more.
    for (const [label, el, delBtn, yesBtn, detailReq] of [
      ['Moment', () => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: noop, onDeleted: noop, onChanged: noop, onOpenPerson: noop }), /Delete Moment/, /Yes, delete Moment/, 'GET /api/moments/m1'],
      ['Group', () => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: noop, onDeleted: noop, onOpenPerson: noop, onChanged: noop }), /Delete group/, /Yes, delete group/, 'GET /api/groups/g1'],
    ] as Array<[string, () => unknown, RegExp, RegExp, string]>) {
      const w = world(s, (m) => (m === 'DELETE' ? reply(502, { error: 'Gateway' }) : null));
      const a = await mount(inProvider(w, el()));
      await settle();
      await clickEl(byText(a.container as HTMLElement, delBtn), 'delete');
      await clickEl(byText(a.container as HTMLElement, yesBtn), 'confirm');
      await settle();
      check(count(w.log, detailReq) === 2, `C ${label} detail reconciliation / ${s}: the read-only reload is sent once with the unconfirmed outcome (view current)`, w.log);
      await w.suspend();
      await a.unmount();
      await w.recover();
      check(count(w.log, detailReq) === 2, `C ${label} detail reconciliation / ${s}: nothing more is sent after the view ended`, w.log);
    }
    // C2 activation reconciliation: a confirmed write while the list is inactive marks it out of date (40717);
    // the user returns (its load waits in the suspended session) and leaves again before it can be sent.
    // (A post-write refresh onto the ACTIVE list is sent with the delivered outcome and cannot wait: delivery
    // itself waits for an active session -- see D.)
    for (const [label, listTab, other, open, yes, listReq] of [
      ['Moments', 'Moments', 'Groups', 'moment-row', /Yes, delete Moment/, 'GET /api/moments'],
      ['Groups', 'Groups', 'Moments', 'group-row', /Yes, delete group/, 'GET /api/groups'],
    ] as Array<[string, string, string, string, RegExp, string]>) {
      let hold: (() => void) | null = null;
      const w = world(s, (m) => (m === 'DELETE' ? new Promise<Response>((resolve) => { hold = () => resolve(reply(200, { ok: true })); }) : null));
      const { a, c } = await openPeople(w);
      await tab(c, listTab);
      await clickEl(c.querySelector(`[data-testid=${open}]`) as HTMLElement, 'open');
      await settle();
      await clickEl(byText(c, label === 'Moments' ? /Delete Moment/ : /Delete group/), 'delete');
      await clickEl(byText(c, yes), 'confirm');
      await settle();
      await clickEl(byText(c, /^Back$/), 'Back');
      await tab(c, other); // the destination list is inactive when the confirmation lands
      const mark = w.log.length;
      await act(async () => { (hold as unknown as () => void)(); });
      await settle();
      check(w.log.slice(mark).filter((l) => l === listReq).length === 0, `C ${label} / ${s}: confirmed write onto an inactive list -> no immediate refresh (40717)`, w.log.slice(mark));
      await w.suspend();
      await tab(c, listTab); // revisit: the out-of-date list's load waits in the suspended session
      check(w.log.slice(mark).filter((l) => l === listReq).length === 0, `C ${label} / ${s}: the revisit load waits while suspended`, w.log.slice(mark));
      await tab(c, other); // ... and the user leaves before it can be sent
      await w.recover();
      check(w.log.slice(mark).filter((l) => l === listReq).length === 0, `C ${label} / ${s}: refused at dispatch once its list is no longer active`, w.log.slice(mark));
      check(!/Could not load/.test(c.textContent ?? ''), `C ${label} / ${s}: a refused load is not shown as a failure`);
      const before = w.log.length;
      await tab(c, listTab);
      check(w.log.slice(before).filter((l) => l === listReq).length === 1, `C ${label} / ${s}: still out of date -> loads exactly once on the next visit`, w.log.slice(before));
      await a.unmount();
    }
  }

  // C3: a refused load of a FAILED list (independent verification finding on 8d384ec3)
  for (const s of ['signout', 'revalidate'] as Suspension[]) {
    let momentsGets = 0;
    const w = world(s, (m, p) => (m === 'GET' && p === '/api/moments' && ++momentsGets === 1 ? reply(500, { error: 'boom' }) : null));
    const { a, c } = await openPeople(w);
    await tab(c, 'Moments');
    check(/Try again/.test(c.textContent ?? ''), `C3 / ${s}: Moments failed -> error + Try again`);
    await tab(c, 'Groups');
    await clickEl(c.querySelector('[data-testid=group-row]') as HTMLElement, 'group row');
    await settle();
    await clickEl(byText(c, /Plan a Moment with Family/), 'Plan a Moment');
    await settle();
    await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Picnic');
    await submit(c); // confirmed while Moments is inactive -> Moments out of date
    await settle();
    await w.suspend();
    await clickEl(byText(c, /^Back$/), 'Back'); // Moments list active: its load waits
    await settle();
    const before = count(w.log, 'GET /api/moments');
    await tab(c, 'Groups'); // leave before it can be sent
    await w.recover();
    check(count(w.log, 'GET /api/moments') === before, `C3 / ${s}: the waiting load is refused once Moments is inactive`, w.log.slice(-6));
    await tab(c, 'Moments');
    const t = c.textContent ?? '';
    check(count(w.log, 'GET /api/moments') === before + 1 && !/Loading…/.test(t) && /Dinner/.test(t), `C3 / ${s}: the next visit loads once -- never stuck on "Loading..."`, { t: t.slice(0, 160), log: w.log.slice(-4) });
    await a.unmount();
  }

  // E: My People edit form preload reads (view-scoped): the form is left while they wait -> never sent
  for (const s of ['signout', 'revalidate'] as Suspension[]) {
    const w = world(s);
    const { a, c } = await openPeople(w);
    await clickEl(byText(c, /^View$/), 'View person');
    await settle();
    await w.suspend();
    await clickEl(byText(c, /^Edit$/), 'Edit person');
    await settle();
    const mark = w.log.length;
    await clickEl(byText(c, /^Back$/), 'Back to the person');
    await settle();
    await clickEl(byText(c, /^Back$/), 'Back to the list');
    await settle();
    await w.recover();
    const after = w.log.slice(mark);
    check(!after.includes('GET /api/cities/custom') && !after.includes('GET /api/people/p1'), `E My People edit preloads / ${s}: never sent after the form (and the detail) were left`, after);
    await a.unmount();
  }

  // D: already-dispatched requests are unaffected; a confirmed write's refresh onto the active list is sent
  for (const op of WRITES) {
    let release: (() => void) | null = null;
    const w = world('signout', (m, p) => {
      if (`${m} ${p}` !== op.req) return null;
      return new Promise<Response>((resolve) => { release = () => resolve(reply(502, { error: 'Gateway' })); });
    });
    const a = await mount(inProvider(w, op.element()));
    await settle();
    await op.prepare(a.container as HTMLElement);
    await op.fire(a.container as HTMLElement);
    await settle();
    check(count(w.log, op.req) === 1, `D ${op.name}: sent while the session is active`);
    await a.unmount(); // the view ends AFTER dispatch
    await act(async () => { (release as unknown as () => void)(); });
    await settle();
    check(count(w.log, op.req) === 1, `D ${op.name}: an already-dispatched write is not re-sent or retried`, w.log);
  }
  {
    const w = world('signout');
    const { a, c } = await openPeople(w);
    await tab(c, 'Moments');
    await clickEl(byText(c, /New Moment/), 'new');
    await settle();
    await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'New one');
    await clickEl(c.querySelector('[data-testid=moment-person-option] input') as HTMLElement, 'person');
    const mark = w.log.length;
    await submit(c);
    await settle();
    const after = w.log.slice(mark);
    check(after.includes('POST /api/moments') && (after.includes('GET /api/moments/m2') || after.includes('GET /api/moments')), 'D confirmed write in an active session: sent, and its destination is shown / refreshed (40717 unchanged)', after);
    await a.unmount();
  }

  // P: P2-2 and P3 remain protected
  for (const r of READS.slice(0, 2)) {
    const w = world('signout');
    await w.suspend();
    const a = await mount(inProvider(w, r.element()));
    await settle();
    await w.replace();
    check(count(w.log, r.req) === 0, `P2-2 ${r.name}: never dispatched under a replacement session`, w.log);
    await a.unmount();
  }
  {
    const w = world('signout', (m, p) => (m === 'GET' && p === '/api/moments' ? reply(404, { error: 'Not found.' }) : null));
    const { a, c } = await openPeople(w);
    await tab(c, 'Moments');
    check(!/Loading…/.test(c.textContent ?? '') && /Could not load your Moments/.test(c.textContent ?? ''), 'P3 initial Moments 404: failure state, not Loading');
    await a.unmount();
  }

  console.error = quiet;
  console.log(`Dispatch boundary: ${passed} passed, ${failures} failed (unhandled rejections: ${unhandled.length}, render errors: ${renderErrors.length})`);
  if (failures || unhandled.length || renderErrors.length) process.exitCode = 1;
}
main().catch((err) => { console.log(err); process.exitCode = 1; });
