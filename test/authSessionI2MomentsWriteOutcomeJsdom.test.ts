/**
 * AURA-AUTH-SESSION-01-I2 -- Moments / Groups write-outcome contract (focused correction).
 *
 * Mounted components (MomentForm ADD/EDIT, MomentDetail participants/delete, GroupForm ADD/EDIT,
 * GroupDetailView members/delete) inside a SessionOperationProvider, over the one session store and
 * transport, with a scripted fetch double. Extends the independent reviewer's MomentForm reproduction
 * (stale body read -> onSaved(null); lost response -> "Nothing was changed.") to every write:
 *
 *   1  never dispatched (live view: verification unknown; ended view: signed out first)
 *   2  session ends during a pending response-body read  -> withheld: no callback, no message
 *   3  network rejection after dispatch                    -> "couldn't confirm", no retry
 *   3b unreadable 2xx body (non-DELETE)                    -> "couldn't confirm", no callback
 *   3c 2xx body that is not the operation's record (non-DELETE), or a non-2xx with no readable
 *      answer (502 proxy page)                             -> "couldn't confirm", no callback; DELETE: any 2xx confirms
 *   4  confirmed success under the originating session     -> callback with the server result
 *   5  confirmed server rejection                          -> server message, no callback
 *   6  session replaced (A -> signed out -> B) before completion -> nothing reaches A or B
 */
import { React, mount, typeInto, act } from './jsdomReactHarness';
import { MomentForm, MomentDetail } from '../apps/web/components/MyMoments';
import { GroupForm, GroupDetailView } from '../apps/web/components/MyGroups';
import {
  CONFIRMED_NOT_SHOWN_MESSAGE,
  NOT_SENT_MESSAGE,
  SessionOperationProvider,
  UNCONFIRMED_WRITE_MESSAGE,
  createSessionOperation,
} from '../apps/web/lib/sessionOperation';
import { createTransport } from '../apps/web/lib/apiTransport';
import { SessionStore } from '../apps/web/lib/sessionStore';

const h = React.createElement;
const failures: string[] = [];
let passed = 0;
function check(cond: unknown, label: string) {
  if (cond) passed++;
  else failures.push(label);
}
const tick = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const PEOPLE = [{ id: 'p1', name: 'Asha' }, { id: 'p2', name: 'Ben' }];
const MOMENT = { id: 'm1', title: 'Dinner', description: null, activityId: null, participants: [{ id: 'mp1', personId: 'p1', name: 'Asha', removed: false }], groups: [] };
const GROUP = { id: 'g1', name: 'Family', kind: 'OTHER', memberCount: 2, members: [{ id: 'p1', name: 'Asha', relationshipType: 'FRIEND' }, { id: 'p2', name: 'Ben', relationshipType: 'FRIEND' }] };
const OUTCOME_TEXTS = [NOT_SENT_MESSAGE, UNCONFIRMED_WRITE_MESSAGE, CONFIRMED_NOT_SHOWN_MESSAGE, 'Nothing was changed', 'Saved.', 'Server said no.', 'was removed from'];

type Calls = { saved: unknown[]; changed: number; deleted: number };
interface WriteOp {
  name: string;
  isDelete?: boolean;
  /** Detail views reload server state after an unconfirmed write. */
  reloadsOnUnconfirmed?: boolean;
  getUrl?: string;
  getBody?: unknown;
  successBody: unknown;
  element(calls: Calls): unknown;
  /** UI steps up to the write (run while the session is still active). */
  prepare(c: HTMLElement): Promise<void>;
  /** The action that sends the write. */
  fire(c: HTMLElement): Promise<void>;
}

const byText = (c: HTMLElement, sel: string, text: string) =>
  Array.from(c.querySelectorAll(sel)).find((el) => (el.textContent ?? '').includes(text) || el.getAttribute('aria-label') === text) as HTMLElement | undefined;
const clickEl = (el: HTMLElement | undefined, what: string) => act(async () => {
  if (!el) throw new Error('missing ' + what);
  el.click();
});
const submit = (c: HTMLElement) => act(async () => {
  c.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});

const OPS: WriteOp[] = [
  {
    name: 'Moment create (POST)',
    successBody: { ...MOMENT, id: 'm-new', title: 'Synthetic Moment' },
    element: (k) => h(MomentForm, { mode: 'ADD', people: PEOPLE, groups: [], onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Synthetic Moment');
      await clickEl(c.querySelector('[data-testid=moment-person-option] input') as HTMLElement, 'person option');
    },
    fire: submit,
  },
  {
    name: 'Moment update (PATCH)',
    successBody: { ...MOMENT, title: 'Dinner (moved)' },
    element: (k) => h(MomentForm, { mode: 'EDIT', moment: MOMENT, people: PEOPLE, groups: [], onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Dinner (moved)');
    },
    fire: submit,
  },
  {
    name: 'Moment participants (PUT)',
    reloadsOnUnconfirmed: true,
    getUrl: '/api/moments/m1',
    getBody: MOMENT,
    successBody: { ...MOMENT, participants: [...MOMENT.participants, { id: 'mp2', personId: 'p2', name: 'Ben', removed: false }] },
    element: (k) => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: () => {}, onDeleted: () => k.deleted++, onChanged: () => k.changed++, onOpenPerson: () => {} }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Change people'), 'Change people');
      const ben = Array.from(c.querySelectorAll('[data-testid=moment-person-option]')).find((l) => (l.textContent ?? '').includes('Ben'));
      await clickEl(ben?.querySelector('input') as HTMLElement, 'Ben option');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Save people'), 'Save people'),
  },
  {
    name: 'Moment delete (DELETE)',
    isDelete: true,
    reloadsOnUnconfirmed: true,
    getUrl: '/api/moments/m1',
    getBody: MOMENT,
    successBody: { ok: true },
    element: (k) => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: () => {}, onDeleted: () => k.deleted++, onChanged: () => k.changed++, onOpenPerson: () => {} }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Delete Moment'), 'Delete Moment');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Yes, delete Moment'), 'confirm delete'),
  },
  {
    name: 'Group create (POST)',
    successBody: { ...GROUP, id: 'g-new', name: 'Book club', memberCount: 0, members: [] },
    element: (k) => h(GroupForm, { mode: 'ADD', onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Book club');
    },
    fire: submit,
  },
  {
    name: 'Group update (PATCH)',
    successBody: { ...GROUP, name: 'Whole family' },
    element: (k) => h(GroupForm, { mode: 'EDIT', group: GROUP, onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Whole family');
    },
    fire: submit,
  },
  {
    name: 'Group members (PUT)',
    reloadsOnUnconfirmed: true,
    getUrl: '/api/groups/g1',
    getBody: GROUP,
    successBody: { ...GROUP, memberCount: 1, members: [GROUP.members[1]] },
    element: (k) => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: () => {}, onDeleted: () => k.deleted++, onOpenPerson: () => {}, onChanged: () => k.changed++ }),
    async prepare() {},
    fire: (c) => clickEl(byText(c, 'button', 'Remove Asha from Family'), 'remove member'),
  },
  {
    name: 'Group delete (DELETE)',
    isDelete: true,
    reloadsOnUnconfirmed: true,
    getUrl: '/api/groups/g1',
    getBody: GROUP,
    successBody: { ok: true },
    element: (k) => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: () => {}, onDeleted: () => k.deleted++, onOpenPerson: () => {}, onChanged: () => k.changed++ }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Delete group'), 'Delete group');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Yes, delete group'), 'confirm delete'),
  },
];

type Scenario = 'not_dispatched_live' | 'not_dispatched_ended' | 'stale_body' | 'network' | 'unreadable_2xx' | 'invalid_2xx' | 'unreadable_502' | 'success' | 'rejection' | 'replaced';

async function run(op: WriteOp, scenario: Scenario) {
  const tag = `${op.name} / ${scenario}`;
  const store = new SessionStore();
  store.confirmSignedIn();
  const calls: Calls = { saved: [], changed: 0, deleted: 0 };
  let writes = 0;
  let gets = 0;
  const bodyStarted = deferred<null>();
  const body = deferred<unknown>();
  const response = deferred<unknown>();
  const fetchDouble = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      gets++;
      return { ok: true, status: 200, json: async () => op.getBody };
    }
    writes++;
    switch (scenario) {
      case 'network': throw new TypeError('Synthetic lost response');
      case 'rejection': return { ok: false, status: 409, json: async () => ({ error: 'Server said no.' }) };
      case 'unreadable_2xx': return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      case 'invalid_2xx': return { ok: true, status: 200, json: async () => ({ ok: true }) };
      case 'unreadable_502': return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      case 'stale_body': return { ok: true, status: 201, json: () => { bodyStarted.resolve(null); return body.promise; } };
      case 'replaced': return response.promise;
      default: return { ok: true, status: 200, json: async () => op.successBody };
    }
  }) as unknown as typeof fetch;
  const transport = createTransport(store, fetchDouble);
  const a = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, transport) }, op.element(calls)));
  await tick();
  if (op.getUrl) check(gets === 1 && (a.container.textContent ?? '').length > 0, `${tag}: detail loaded`);
  await op.prepare(a.container);
  const getsBefore = gets;

  if (scenario === 'not_dispatched_live') {
    // Same generation, but the session is no longer verified and its check answers "unknown".
    store.startSignOut();
    store.endSignOut('failed');
    store.setVerifier(async () => 'unknown');
  }
  if (scenario === 'not_dispatched_ended') store.confirmSignedOut();
  const textBefore = a.container.textContent ?? '';

  await op.fire(a.container);
  await tick();

  let b: Awaited<ReturnType<typeof mount>> | null = null;
  const bCalls: Calls = { saved: [], changed: 0, deleted: 0 };
  if (scenario === 'stale_body') {
    await bodyStarted.promise;
    await act(async () => {
      store.confirmSignedOut();
      body.resolve(op.successBody);
    });
    await tick();
  }
  if (scenario === 'replaced') {
    check(writes === 1, `${tag}: dispatched once before replacement`);
    await act(async () => {
      store.confirmSignedOut();
      store.confirmSignedIn(); // account B
    });
    b = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, transport) }, h(MomentForm, { mode: 'ADD', people: [{ id: 'pb', name: 'Bea' }], groups: [], onSaved: (v: unknown) => bCalls.saved.push(v), onCancel: () => {} })));
    const bTextBefore = b.container.textContent ?? '';
    await act(async () => { response.resolve({ ok: true, status: 201, json: async () => op.successBody }); });
    await tick(20);
    check(bCalls.saved.length === 0 && bCalls.changed === 0 && bCalls.deleted === 0, `${tag}: no callback reached account B`);
    check((b.container.textContent ?? '') === bTextBefore, `${tag}: account B UI unchanged`);
    check(!OUTCOME_TEXTS.some((t) => (b!.container.textContent ?? '').includes(t)), `${tag}: no outcome text in account B UI`);
  }
  await tick(30); // room for any (forbidden) automatic retry
  const text = a.container.textContent ?? '';
  const noCallbacks = calls.saved.length === 0 && calls.changed === 0 && calls.deleted === 0;

  switch (scenario) {
    case 'not_dispatched_live':
      check(writes === 0, `${tag}: nothing dispatched`);
      check(noCallbacks, `${tag}: no callback`);
      check(text.includes(NOT_SENT_MESSAGE), `${tag}: "not sent" shown`);
      break;
    case 'not_dispatched_ended':
      check(writes === 0, `${tag}: nothing dispatched`);
      check(noCallbacks, `${tag}: no callback`);
      check(text === textBefore, `${tag}: ended view not mutated`);
      break;
    case 'stale_body':
    case 'replaced':
      check(writes === 1, `${tag}: exactly one dispatch`);
      check(noCallbacks, `${tag}: stale completion withheld (no callback)`);
      check(!calls.saved.includes(null), `${tag}: never a null success`);
      check(!OUTCOME_TEXTS.some((t) => text.includes(t)), `${tag}: no outcome text in the ended view`);
      break;
    case 'network':
    case 'unreadable_2xx':
    case 'invalid_2xx':
    case 'unreadable_502':
      if ((scenario === 'unreadable_2xx' || scenario === 'invalid_2xx') && op.isDelete) {
        // DELETE needs no body: any 2xx is a confirmed success.
        check(calls.deleted === 1 && calls.changed === 1, `${tag}: confirmed delete delivered`);
        break;
      }
      check(writes === 1, `${tag}: exactly one dispatch (no automatic retry)`);
      check(calls.saved.length === 0 && calls.deleted === 0, `${tag}: no success callback`);
      check(text.includes(UNCONFIRMED_WRITE_MESSAGE), `${tag}: "couldn't confirm" shown`);
      check(!text.includes('Nothing was changed'), `${tag}: never claims nothing changed`);
      check(!text.includes('Saved.') && !text.includes('was removed from'), `${tag}: no success notice`);
      if (op.reloadsOnUnconfirmed) check(gets > getsBefore, `${tag}: server state reloaded`);
      break;
    case 'success':
      check(writes === 1, `${tag}: exactly one dispatch`);
      if (op.isDelete) check(calls.deleted === 1 && calls.changed === 1, `${tag}: onChanged + onDeleted`);
      else if (op.getUrl) check(calls.changed === 1 && (text.includes('Saved.') || text.includes('was removed from')), `${tag}: updated view + onChanged`);
      else check(calls.saved.length === 1 && JSON.stringify(calls.saved[0]) === JSON.stringify(op.successBody), `${tag}: onSaved(server result)`);
      check(!text.includes(UNCONFIRMED_WRITE_MESSAGE) && !text.includes(NOT_SENT_MESSAGE), `${tag}: no failure text`);
      break;
    case 'rejection':
      check(writes === 1, `${tag}: exactly one dispatch`);
      check(calls.saved.length === 0 && calls.deleted === 0, `${tag}: no success callback`);
      check(text.includes('Server said no.'), `${tag}: server message shown`);
      check(!text.includes(UNCONFIRMED_WRITE_MESSAGE), `${tag}: not reported as unconfirmed`);
      break;
  }
  await a.unmount();
  if (b) await b.unmount();
}

async function main() {
  const scenarios: Scenario[] = ['not_dispatched_live', 'not_dispatched_ended', 'stale_body', 'network', 'unreadable_2xx', 'invalid_2xx', 'unreadable_502', 'success', 'rejection', 'replaced'];
  for (const op of OPS) for (const s of scenarios) {
    try {
      await run(op, s);
    } catch (err) {
      failures.push(`${op.name} / ${s}: threw ${(err as Error).message}`);
    }
  }
  console.log(`Moments/Groups write-outcome contract: ${passed} passed, ${failures.length} failed (${OPS.length} writes x ${scenarios.length} scenarios)`);
  for (const f of failures) console.error('FAIL ' + f);
  if (failures.length) process.exitCode = 1;
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
