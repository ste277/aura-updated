/**
 * AURA-AUTH-SESSION-01-I2 -- Moments / Groups write-outcome contract (focused corrections).
 *
 * Mounted components (MomentForm ADD/EDIT, MomentDetail participants/delete, GroupForm ADD/EDIT,
 * GroupDetailView members/delete) inside a SessionOperationProvider, over the one session store and
 * transport, with a scripted fetch double. Extends the independent reviewers' reproductions to every
 * write path:
 *
 * Session cases
 *   never dispatched (live view: verification unknown; ended view: signed out first)
 *   session ends during a pending response-body read            -> withheld: no callback, no message
 *   session replaced (A -> B) / same account re-login, response pending -> nothing reaches either view
 *
 * Response variants (lib/writeOutcomeContract.ts)
 *   confirmed rejection: ONLY a route-attested (X-Aura-Write-Outcome: not-applied) documented status
 *   unconfirmed: network loss; readable or unreadable 500/502/503/504/408/429; an unattested 409;
 *                an attested but undocumented status; an unreadable 2xx record; any malformed record
 *                (null entries, wrong types, missing fields, malformed nested entries)
 *   confirmed success: the complete record, incl. legitimate nullable / optional fields;
 *                DELETE: any 2xx, including a real bodyless 204
 *
 * Detail reads deliver only complete records. An initial load failure shows the load error; a failed
 * RECONCILIATION read keeps the view, any open picker and its selection, and the write's outcome, adding
 * only a "couldn't refresh" note. No write response (any status / body code, e.g. an unattested 409
 * account_mismatch or 401) changes the session.
 *
 * Unconfirmed never says "Nothing was changed", never retries, keeps form input, and detail screens
 * (deletes included) reconcile read-only through the originating session.
 */
import { React, mount, typeInto, act } from './jsdomReactHarness';
import { MomentForm, MomentDetail } from '../apps/web/components/MyMoments';
import { GroupForm, GroupDetailView } from '../apps/web/components/MyGroups';
import {
  CONFIRMED_NOT_SHOWN_MESSAGE,
  NOT_SENT_MESSAGE,
  SessionOperationProvider,
  REFRESH_FAILED_MESSAGE,
  UNCONFIRMED_WRITE_MESSAGE,
  createSessionOperation,
} from '../apps/web/lib/sessionOperation';
import { createTransport } from '../apps/web/lib/apiTransport';
import { SessionStore } from '../apps/web/lib/sessionStore';
import { WRITE_NOT_APPLIED, WRITE_OUTCOME_HEADER } from '../apps/web/lib/writeOutcomeContract';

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
const PART = { id: 'mp1', personId: 'p1', name: 'Asha', removed: false };
const MOMENT = { id: 'm1', title: 'Dinner', description: null, activityId: null, participants: [PART], groups: [] as unknown[] };
const MEMBER = { id: 'p1', name: 'Asha', relationshipType: 'FRIEND' };
const GROUP = { id: 'g1', name: 'Family', kind: 'OTHER', memberCount: 2, members: [MEMBER, { id: 'p2', name: 'Ben', relationshipType: 'FRIEND' }] };
const UNCONFIRMED_SIGNS = ["couldn't confirm"];
const OUTCOME_TEXTS = [NOT_SENT_MESSAGE, UNCONFIRMED_WRITE_MESSAGE, CONFIRMED_NOT_SHOWN_MESSAGE, 'Nothing was changed', 'Saved.', 'Server said no.', 'was removed from', 'Please sign in again.'];

type Calls = { saved: unknown[]; changed: number; deleted: number };
type Family = 'moment' | 'group';
interface WriteOp {
  name: string;
  family: Family;
  isDelete?: boolean;
  getUrl?: string;
  getBody?: unknown;
  successBody: Record<string, unknown>;
  element(calls: Calls): unknown;
  /** UI steps up to the write (run while the session is still active). */
  prepare(c: HTMLElement): Promise<void>;
  /** The action that sends the write. */
  fire(c: HTMLElement): Promise<void>;
  /** A form field whose typed value must survive an unconfirmed outcome. */
  inputSel?: string;
  inputValue?: string;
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
    name: 'Moment create (POST)', family: 'moment', inputSel: '#moment-title', inputValue: 'Synthetic Moment',
    successBody: { ...MOMENT, id: 'm-new', title: 'Synthetic Moment' },
    element: (k) => h(MomentForm, { mode: 'ADD', people: PEOPLE, groups: [], onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Synthetic Moment');
      await clickEl(c.querySelector('[data-testid=moment-person-option] input') as HTMLElement, 'person option');
    },
    fire: submit,
  },
  {
    name: 'Moment update (PATCH)', family: 'moment', inputSel: '#moment-title', inputValue: 'Dinner (moved)',
    successBody: { ...MOMENT, title: 'Dinner (moved)' },
    element: (k) => h(MomentForm, { mode: 'EDIT', moment: MOMENT, people: PEOPLE, groups: [], onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'Dinner (moved)');
    },
    fire: submit,
  },
  {
    name: 'Moment participants (PUT)', family: 'moment',
    getUrl: '/api/moments/m1', getBody: MOMENT,
    successBody: { ...MOMENT, participants: [PART, { id: 'mp2', personId: 'p2', name: 'Ben', removed: false }] },
    element: (k) => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: () => {}, onDeleted: () => k.deleted++, onChanged: () => k.changed++, onOpenPerson: () => {} }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Change people'), 'Change people');
      const ben = Array.from(c.querySelectorAll('[data-testid=moment-person-option]')).find((l) => (l.textContent ?? '').includes('Ben'));
      await clickEl(ben?.querySelector('input') as HTMLElement, 'Ben option');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Save people'), 'Save people'),
  },
  {
    name: 'Moment delete (DELETE)', family: 'moment', isDelete: true,
    getUrl: '/api/moments/m1', getBody: MOMENT,
    successBody: { ok: true },
    element: (k) => h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: () => {}, onDeleted: () => k.deleted++, onChanged: () => k.changed++, onOpenPerson: () => {} }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Delete Moment'), 'Delete Moment');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Yes, delete Moment'), 'confirm delete'),
  },
  {
    name: 'Group create (POST)', family: 'group', inputSel: '#group-name', inputValue: 'Book club',
    successBody: { ...GROUP, id: 'g-new', name: 'Book club', memberCount: 0, members: [] },
    element: (k) => h(GroupForm, { mode: 'ADD', onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Book club');
    },
    fire: submit,
  },
  {
    name: 'Group update (PATCH)', family: 'group', inputSel: '#group-name', inputValue: 'Whole family',
    successBody: { ...GROUP, name: 'Whole family' },
    element: (k) => h(GroupForm, { mode: 'EDIT', group: GROUP, onSaved: (v: unknown) => k.saved.push(v), onCancel: () => {} }),
    async prepare(c) {
      await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Whole family');
    },
    fire: submit,
  },
  {
    name: 'Group members (PUT)', family: 'group',
    getUrl: '/api/groups/g1', getBody: GROUP,
    successBody: { ...GROUP, memberCount: 1, members: [GROUP.members[1]] },
    element: (k) => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: () => {}, onDeleted: () => k.deleted++, onOpenPerson: () => {}, onChanged: () => k.changed++ }),
    async prepare() {},
    fire: (c) => clickEl(byText(c, 'button', 'Remove Asha from Family'), 'remove member'),
  },
  {
    name: 'Group delete (DELETE)', family: 'group', isDelete: true,
    getUrl: '/api/groups/g1', getBody: GROUP,
    successBody: { ok: true },
    element: (k) => h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: () => {}, onDeleted: () => k.deleted++, onOpenPerson: () => {}, onChanged: () => k.changed++ }),
    async prepare(c) {
      await clickEl(byText(c, 'button', 'Delete group'), 'Delete group');
    },
    fire: (c) => clickEl(byText(c, 'button', 'Yes, delete group'), 'confirm delete'),
  },
];

// ---- response variants --------------------------------------------------------------------------
const THROW = Symbol('unreadable');
const ATTESTED = { [WRITE_OUTCOME_HEADER]: WRITE_NOT_APPLIED };
function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => { if (body === THROW) throw new SyntaxError('Unexpected token <'); return body; } };
}
type Expect = 'success' | 'rejected' | 'unconfirmed';
interface Variant {
  name: string;
  respond(op: WriteOp): unknown;
  expect(op: WriteOp): Expect;
  /** For 'rejected': the text the screen must show. */
  message?(op: WriteOp): string;
}
const always = (e: Expect) => () => e;
const recordOrDelete = (op: WriteOp): Expect => (op.isDelete ? 'success' : 'unconfirmed');
const withRecord = (op: WriteOp, patch: (r: any) => unknown) => patch(JSON.parse(JSON.stringify(op.successBody)));
const familyBody = (moment: (r: any) => unknown, group: (r: any) => unknown) => (op: WriteOp) =>
  reply(200, op.isDelete ? { ok: true } : withRecord(op, op.family === 'moment' ? moment : group));
/** Attested, no server text: create says it could not save; the others say nothing changed (both guaranteed). */
const genericRejected = (op: WriteOp) => (op.name.includes('create') ? 'Could not save this' : 'Nothing was changed');
const notFoundText = (op: WriteOp) => (op.family === 'moment' ? 'This Moment no longer exists. Nothing was changed.' : 'Nothing was changed');

const VARIANTS: Variant[] = [
  // confirmed success
  { name: 'success: complete record', respond: (op) => reply(200, op.successBody), expect: always('success') },
  { name: 'success: legitimate nullable/optional fields', expect: always('success'),
    respond: familyBody(
      (r) => ({ ...r, description: 'Bring snacks', activityId: 'cricket', createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
        participants: [...r.participants, { id: 'mpx', personId: null, name: 'Old friend', removed: true }], groups: [{ id: 'mg1', groupId: null, name: 'Old club', removed: true }] }),
      (r) => ({ ...r, createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z' })) },
  { name: 'success: NFC text (precomposed), null description', expect: always('success'),
    respond: familyBody((r) => ({ ...r, title: 'Caf\u00e9', description: null }), (r) => ({ ...r, name: 'Caf\u00e9 club' })) },
  { name: 'success: NFC description, composed Hangul', expect: always('success'),
    respond: familyBody((r) => ({ ...r, title: '\uac00\uc871', description: 'Caf\u00e9 night' }), (r) => ({ ...r, name: '\uac00\uc871' })) },
  { name: 'success: empty collections', expect: always('success'),
    respond: familyBody((r) => ({ ...r, groups: [] }), (r) => ({ ...r, memberCount: 0, members: [] })) },
  { name: 'success: bodyless 204 (DELETE) / record otherwise', expect: always('success'),
    respond: (op) => (op.isDelete ? new Response(null, { status: 204 }) : reply(200, op.successBody)) },
  // documented, route-attested rejections
  { name: 'rejected: attested 400', respond: () => reply(400, { error: 'Server said no.' }, ATTESTED), expect: always('rejected'), message: () => 'Server said no.' },
  { name: 'rejected: attested 409', respond: () => reply(409, { error: 'Server said no.' }, ATTESTED), expect: always('rejected'), message: () => 'Server said no.' },
  { name: 'rejected: attested 404', respond: () => reply(404, { error: 'Not found.' }, ATTESTED), expect: always('rejected'), message: notFoundText },
  { name: 'rejected: attested 401', respond: () => reply(401, { error: 'Not authenticated.' }, ATTESTED), expect: always('rejected'), message: () => 'Please sign in again.' },
  { name: 'rejected: attested 503 (a pre-route refusal)', respond: () => reply(503, { error: 'Session check unavailable.' }, ATTESTED), expect: always('rejected'), message: genericRejected },
  { name: 'rejected: attested 400, unreadable body', respond: () => reply(400, THROW, ATTESTED), expect: always('rejected'), message: genericRejected },
  // unconfirmed: server / gateway failures and unattested answers
  ...[500, 502, 503, 504].flatMap((s): Variant[] => [
    { name: `unconfirmed: readable JSON ${s}`, respond: () => reply(s, { error: 'Upstream lost the response. Nothing was changed.' }), expect: always('unconfirmed') },
    { name: `unconfirmed: unreadable ${s}`, respond: () => reply(s, THROW), expect: always('unconfirmed') },
  ]),
  { name: 'unconfirmed: readable 408', respond: () => reply(408, { error: 'Timeout.' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: unattested 409 account_mismatch', respond: () => reply(409, { error: 'This device is signed in to a different account.', code: 'account_mismatch' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: unattested 401', respond: () => reply(401, { error: 'Not authenticated.' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: unattested session-outage 503', respond: () => reply(503, { error: 'Session check unavailable.' }, { 'Retry-After': '2' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: readable 429', respond: () => reply(429, { error: 'Slow down.' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: unattested JSON 409', respond: () => reply(409, { error: 'Server said no.' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: unattested JSON 400', respond: () => reply(400, { error: 'Server said no.' }), expect: always('unconfirmed') },
  { name: 'unconfirmed: attested but undocumented 500', respond: () => reply(500, { error: 'x' }, ATTESTED), expect: always('unconfirmed') },
  { name: 'unconfirmed: network loss', respond: () => { throw new TypeError('Synthetic lost response'); }, expect: always('unconfirmed') },
  { name: 'unconfirmed: unreadable 2xx (DELETE confirms)', respond: () => reply(200, THROW), expect: recordOrDelete },
  // unconfirmed: malformed records (DELETE has no record: any 2xx confirms)
  ...([
    ['null array entry', (r: any) => ({ ...r, participants: [null] }), (r: any) => ({ ...r, members: [null] })],
    ['null entry after valid ones', (r: any) => ({ ...r, participants: [...r.participants, null] }), (r: any) => ({ ...r, members: [...r.members, null] })],
    ['nested entry missing id', (r: any) => ({ ...r, participants: [{ personId: 'p1', name: 'Asha', removed: false }] }), (r: any) => ({ ...r, members: [{ name: 'Asha', relationshipType: 'FRIEND' }] })],
    ['nested entry wrong type', (r: any) => ({ ...r, participants: [{ ...PART, name: 5 }] }), (r: any) => ({ ...r, members: [{ ...MEMBER, name: 5 }] })],
    ['nested entry wrong type (2)', (r: any) => ({ ...r, participants: [{ ...PART, removed: 'no' }] }), (r: any) => ({ ...r, members: [{ ...MEMBER, relationshipType: null }] })],
    ['nested group / count malformed', (r: any) => ({ ...r, groups: [{ id: 'mg1', groupId: 3, name: 'G', removed: false }] }), (r: any) => ({ ...r, memberCount: -1 })],
    ['nested null group / fractional count', (r: any) => ({ ...r, groups: [null] }), (r: any) => ({ ...r, memberCount: 1.5 })],
    ['collection not an array', (r: any) => ({ ...r, participants: { 0: PART } }), (r: any) => ({ ...r, members: { 0: MEMBER } })],
    ['missing required field', (r: any) => { const { title, ...rest } = r; return rest; }, (r: any) => { const { kind, ...rest } = r; return rest; }],
    ['wrong top-level type', (r: any) => ({ ...r, description: 7 }), (r: any) => ({ ...r, memberCount: '2' })],
    ['empty id', (r: any) => ({ ...r, id: '' }), (r: any) => ({ ...r, id: '' })],
    ['not an object', () => [MOMENT], () => [GROUP]],
    // documented API invariants (0059 / 0060 CHECKs and unique indexes, view-derived fields)
    ['unlinked participant not removed / unsupported kind', (r: any) => ({ ...r, participants: [{ ...PART, personId: null, removed: false }] }), (r: any) => ({ ...r, kind: 'NOT_A_GROUP_KIND' })],
    ['linked participant marked removed / kind wrong case', (r: any) => ({ ...r, participants: [{ ...PART, removed: true }] }), (r: any) => ({ ...r, kind: 'family' })],
    ['unlinked group entry not removed / memberCount drift', (r: any) => ({ ...r, groups: [{ id: 'mg1', groupId: null, name: 'Club', removed: false }] }), (r: any) => ({ ...r, memberCount: r.members.length + 1 })],
    ['linked group entry marked removed / duplicate member', (r: any) => ({ ...r, groups: [{ id: 'mg1', groupId: 'g1', name: 'Club', removed: true }] }), (r: any) => ({ ...r, members: [MEMBER, MEMBER], memberCount: 2 })],
    ['duplicate participant / untrimmed name', (r: any) => ({ ...r, participants: [PART, PART] }), (r: any) => ({ ...r, name: ' Family ' })],
    ['same person twice / empty name', (r: any) => ({ ...r, participants: [PART, { ...PART, id: 'mp9' }] }), (r: any) => ({ ...r, name: '' })],
    ['no participants / name over 60', (r: any) => ({ ...r, participants: [] }), (r: any) => ({ ...r, name: 'x'.repeat(61) })],
    // NFC (0059 group name; 0060 title, description): decomposed text is rejected, never normalized.
    ['title decomposed (not NFC) / name decomposed (not NFC)', (r: any) => ({ ...r, title: 'Cafe\u0301' }), (r: any) => ({ ...r, name: 'Cafe\u0301' })],
    ['description decomposed / name decomposed Hangul jamo', (r: any) => ({ ...r, description: 'Cafe\u0301 night' }), (r: any) => ({ ...r, name: '\u1100\u1161' })],
    ['title over 80 / kind null', (r: any) => ({ ...r, title: 'x'.repeat(81) }), (r: any) => ({ ...r, kind: null })],
  ] as Array<[string, (r: any) => unknown, (r: any) => unknown]>).map(([label, m, g]): Variant => ({ name: `malformed record: ${label}`, respond: familyBody(m, g), expect: recordOrDelete })),
];

// ---- runner -------------------------------------------------------------------------------------
type Special = 'not_dispatched_live' | 'not_dispatched_ended' | 'stale_body' | 'replaced' | 'same_account';

async function run(op: WriteOp, scenario: Special | Variant) {
  const variant = typeof scenario === 'string' ? null : scenario;
  const special = typeof scenario === 'string' ? scenario : null;
  const tag = `${op.name} / ${variant ? variant.name : special}`;
  const store = new SessionStore();
  store.confirmSignedIn();
  const calls: Calls = { saved: [], changed: 0, deleted: 0 };
  let writes = 0;
  let gets = 0;
  const bodyStarted = deferred<null>();
  const body = deferred<unknown>();
  const response = deferred<unknown>();
  const fetchDouble = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      gets++;
      return reply(200, op.getBody);
    }
    writes++;
    if (variant) return variant.respond(op);
    if (special === 'stale_body') return { ok: true, status: 201, headers: new Headers(), json: () => { bodyStarted.resolve(null); return body.promise; } };
    if (special === 'replaced' || special === 'same_account') return response.promise;
    return reply(200, op.successBody);
  }) as unknown as typeof fetch;
  const transport = createTransport(store, fetchDouble);
  const a = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, transport) }, op.element(calls)));
  await tick();
  if (op.getUrl) check(gets === 1 && (a.container.textContent ?? '').length > 0, `${tag}: detail loaded`);
  await op.prepare(a.container);
  const getsBefore = gets;

  if (special === 'not_dispatched_live') {
    // Same generation, but the session is no longer verified and its check answers "unknown".
    store.startSignOut();
    store.endSignOut('failed');
    store.setVerifier(async () => 'unknown');
  }
  if (special === 'not_dispatched_ended') store.confirmSignedOut();
  const textBefore = a.container.textContent ?? '';
  const sessionBefore = `${store.lifecycle}/${store.generation}`;

  await op.fire(a.container);
  await tick();

  let b: Awaited<ReturnType<typeof mount>> | null = null;
  const bCalls: Calls = { saved: [], changed: 0, deleted: 0 };
  if (special === 'stale_body') {
    await bodyStarted.promise;
    await act(async () => {
      store.confirmSignedOut();
      body.resolve(op.successBody);
    });
    await tick();
  }
  if (special === 'replaced' || special === 'same_account') {
    check(writes === 1, `${tag}: dispatched once before replacement`);
    await act(async () => {
      store.confirmSignedOut();
      store.confirmSignedIn(); // account B, or the same account signing in again: a new session generation
    });
    b = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, transport) }, h(MomentForm, { mode: 'ADD', people: special === 'same_account' ? PEOPLE : [{ id: 'pb', name: 'Bea' }], groups: [], onSaved: (v: unknown) => bCalls.saved.push(v), onCancel: () => {} })));
    const bTextBefore = b.container.textContent ?? '';
    await act(async () => { response.resolve(reply(201, op.successBody)); });
    await tick(20);
    check(bCalls.saved.length === 0 && bCalls.changed === 0 && bCalls.deleted === 0, `${tag}: no callback reached the new session`);
    check((b.container.textContent ?? '') === bTextBefore, `${tag}: new session's UI unchanged`);
    check(!OUTCOME_TEXTS.some((t) => (b!.container.textContent ?? '').includes(t)), `${tag}: no outcome text in the new session's UI`);
  }
  await tick(30); // room for any (forbidden) automatic retry
  const text = a.container.textContent ?? '';
  const noCallbacks = calls.saved.length === 0 && calls.changed === 0 && calls.deleted === 0;

  if (special === 'not_dispatched_live') {
    check(writes === 0, `${tag}: nothing dispatched`);
    check(noCallbacks, `${tag}: no callback`);
    check(text.includes(NOT_SENT_MESSAGE), `${tag}: "not sent" shown`);
  } else if (special === 'not_dispatched_ended') {
    check(writes === 0, `${tag}: nothing dispatched`);
    check(noCallbacks, `${tag}: no callback`);
    check(text === textBefore, `${tag}: ended view not mutated`);
  } else if (special) {
    check(writes === 1, `${tag}: exactly one dispatch`);
    check(noCallbacks, `${tag}: stale completion withheld (no callback)`);
    check(!calls.saved.includes(null), `${tag}: never a null success`);
    check(!OUTCOME_TEXTS.some((t) => text.includes(t)), `${tag}: no outcome text in the ended view`);
  } else {
    const expect = variant!.expect(op);
    check(writes === 1, `${tag}: exactly one dispatch (no automatic retry)`);
    // No write response -- attested or not, any status or body code -- changes the session: only the
    // designated session check and sign-out do.
    check(`${store.lifecycle}/${store.generation}` === sessionBefore, `${tag}: session untouched by the response`);
    if (expect === 'success') {
      if (op.isDelete) check(calls.deleted === 1 && calls.changed === 1, `${tag}: onChanged + onDeleted`);
      else if (op.getUrl) check(calls.changed === 1 && (text.includes('Saved.') || text.includes('was removed from')), `${tag}: updated view + onChanged`);
      else check(calls.saved.length === 1 && !!calls.saved[0] && typeof calls.saved[0] === 'object', `${tag}: onSaved(server record)`);
      check(!text.includes(UNCONFIRMED_WRITE_MESSAGE) && !text.includes(NOT_SENT_MESSAGE), `${tag}: no failure text`);
    } else {
      check(calls.saved.length === 0 && calls.deleted === 0, `${tag}: no success callback`);
      check(!calls.saved.includes(null), `${tag}: never a null success`);
      check(!text.includes('Saved.') && !text.includes('was removed from'), `${tag}: no success notice`);
      if (op.inputSel) check((a.container.querySelector(op.inputSel) as HTMLInputElement | null)?.value === op.inputValue, `${tag}: form input kept`);
      if (expect === 'rejected') {
        check(text.includes(variant!.message!(op)), `${tag}: confirmed rejection shown ("${variant!.message!(op)}")`);
        check(!UNCONFIRMED_SIGNS.some((t) => text.includes(t)), `${tag}: not reported as unconfirmed`);
      } else {
        check(text.includes(UNCONFIRMED_WRITE_MESSAGE), `${tag}: "couldn't confirm" shown`);
        check(!text.includes('Nothing was changed'), `${tag}: never claims nothing changed`);
        check(!text.includes('Upstream lost') && !text.includes('Server said no.'), `${tag}: unattested server text not presented as the outcome`);
        // Detail screens reconcile read-only through the originating session, deletes included.
        if (op.getUrl) check(gets > getsBefore, `${tag}: server state reloaded (read-only)`);
      }
    }
  }
  await a.unmount();
  if (b) await b.unmount();
}

/** Detail reads are records too: a malformed one is a load failure, never a malformed render or a crash. */
const BAD_DETAIL: Record<Family, unknown[]> = {
  moment: [
    { ...MOMENT, participants: [null] },
    { ...MOMENT, participants: [{ ...PART, personId: null, removed: false }] },
    { ...MOMENT, participants: [{ ...PART, removed: true }] },
    { ...MOMENT, groups: [{ id: 'mg1', groupId: null, name: 'Club', removed: false }] },
    { ...MOMENT, groups: [{ id: 'mg1', groupId: 'g1', name: 'Club', removed: true }] },
    { ...MOMENT, title: 'Cafe\u0301' },
    { ...MOMENT, description: 'Cafe\u0301 night' },
  ],
  group: [
    { ...GROUP, members: [null] },
    { ...GROUP, kind: 'NOT_A_GROUP_KIND' },
    { ...GROUP, memberCount: 3 },
    { ...GROUP, members: [MEMBER, MEMBER] },
    { ...GROUP, name: ' Family ' },
    { ...GROUP, name: 'Cafe\u0301' },
    { ...GROUP, name: '\u1100\u1161' },
  ],
};

async function malformedRead(op: WriteOp, when: 'initial' | 'reconcile', badIndex: number) {
  const tag = `${op.name} / malformed detail read #${badIndex} (${when})`;
  const store = new SessionStore();
  store.confirmSignedIn();
  const calls: Calls = { saved: [], changed: 0, deleted: 0 };
  let gets = 0;
  const bad = BAD_DETAIL[op.family][badIndex];
  const fetchDouble = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') {
      gets++;
      return reply(200, when === 'initial' || gets > 1 ? bad : op.getBody);
    }
    return reply(502, { error: 'Gateway.' });
  }) as unknown as typeof fetch;
  const errors: unknown[] = [];
  const onError = (e: ErrorEvent) => { errors.push(e.error); e.preventDefault(); };
  window.addEventListener('error', onError);
  try {
    const a = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, createTransport(store, fetchDouble)) }, op.element(calls)));
    await tick();
    if (when === 'reconcile') {
      await op.prepare(a.container);
      await op.fire(a.container);
      await tick(30);
    }
    const text = a.container.textContent ?? '';
    check(errors.length === 0, `${tag}: no render crash`);
    if (when === 'initial') check(/Could not load|no longer available/.test(text), `${tag}: load failure shown`);
    else {
      // A failed reconciliation read keeps the view and the write's outcome; it only adds a note.
      check(text.includes(UNCONFIRMED_WRITE_MESSAGE), `${tag}: "couldn't confirm" still shown`);
      check(text.includes(REFRESH_FAILED_MESSAGE), `${tag}: refresh note shown`);
      check(!/Could not load|no longer available/.test(text), `${tag}: view not replaced by a load failure`);
    }
    check(!text.includes('Saved.') && calls.deleted === 0 && calls.saved.length === 0, `${tag}: nothing delivered`);
    check(when === 'initial' ? gets === 1 : gets === 2, `${tag}: read-only reconciliation only (no retry)`);
    await a.unmount();
  } finally {
    window.removeEventListener('error', onError);
  }
}

/** An open picker survives an unconfirmed write and its reconciliation read, whatever that read returns. */
async function pickerReconcile(family: Family, reload: 'ok' | 'http500' | 'network' | 'malformed') {
  const tag = `${family === 'moment' ? 'Moment participants picker' : 'Group members picker'} / reconciliation read ${reload}`;
  const store = new SessionStore();
  store.confirmSignedIn();
  const calls: Calls = { saved: [], changed: 0, deleted: 0 };
  let gets = 0;
  let writes = 0;
  const detail = family === 'moment' ? MOMENT : { ...GROUP, memberCount: 1, members: [MEMBER] };
  const fetchDouble = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? 'GET') === 'GET') {
      gets++;
      if (gets === 1 || reload === 'ok') return reply(200, detail);
      if (reload === 'network') throw new TypeError('offline');
      if (reload === 'malformed') return reply(200, family === 'moment' ? { ...MOMENT, participants: [null] } : { ...GROUP, kind: 'NOPE' });
      return reply(500, { error: 'boom' });
    }
    writes++;
    return reply(502, { error: 'Gateway.' });
  }) as unknown as typeof fetch;
  const element = family === 'moment'
    ? h(MomentDetail, { momentId: 'm1', people: PEOPLE, groups: [], onEdit: () => {}, onDeleted: () => calls.deleted++, onChanged: () => calls.changed++, onOpenPerson: () => {} })
    : h(GroupDetailView, { groupId: 'g1', people: PEOPLE, onEdit: () => {}, onDeleted: () => calls.deleted++, onOpenPerson: () => {}, onChanged: () => calls.changed++ });
  const a = await mount(h(SessionOperationProvider, { operation: createSessionOperation(store, createTransport(store, fetchDouble)) }, element));
  await tick();
  const c = a.container;
  const benBox = () => {
    const sel = family === 'moment' ? '[data-testid=moment-person-option]' : '[data-testid=member-option]';
    return Array.from(c.querySelectorAll(sel)).find((l) => (l.textContent ?? '').includes('Ben'))?.querySelector('input') as HTMLInputElement | undefined;
  };
  await clickEl(byText(c, 'button', family === 'moment' ? 'Change people' : 'Add or remove people'), 'open picker');
  await clickEl(benBox(), 'Ben option');
  const pickerSel = family === 'moment' ? '[data-testid=participant-picker]' : '[data-testid=member-picker]';
  const saveBtn = Array.from(c.querySelectorAll('button')).find((b) => /^Save/.test((b.textContent ?? '').trim())) as HTMLElement | undefined;
  await clickEl(saveBtn, 'Save');
  await tick(40);
  const text = c.textContent ?? '';
  check(writes === 1 && gets === 2, `${tag}: one write, one read-only reconciliation, no retry`, { writes, gets });
  check(!!c.querySelector(pickerSel), `${tag}: picker still open`);
  check(benBox()?.checked === true, `${tag}: picker selection kept`);
  check(text.includes(UNCONFIRMED_WRITE_MESSAGE), `${tag}: "couldn't confirm" still shown`);
  check(reload === 'ok' ? !text.includes(REFRESH_FAILED_MESSAGE) : text.includes(REFRESH_FAILED_MESSAGE), `${tag}: refresh note ${reload === 'ok' ? 'absent' : 'shown'}`);
  check(calls.deleted === 0 && !text.includes('Saved.'), `${tag}: no success delivered`);
  await a.unmount();
}

async function main() {
  const specials: Special[] = ['not_dispatched_live', 'not_dispatched_ended', 'stale_body', 'replaced', 'same_account'];
  const scenarios: Array<Special | Variant> = [...specials, ...VARIANTS];
  for (const op of OPS) for (const s of scenarios) {
    try {
      await run(op, s);
    } catch (err) {
      failures.push(`${op.name} / ${typeof s === 'string' ? s : s.name}: threw ${(err as Error).message}`);
    }
  }
  for (const op of OPS.filter((o) => o.getUrl)) for (const when of ['initial', 'reconcile'] as const) for (let i = 0; i < BAD_DETAIL[op.family].length; i++) {
    try {
      await malformedRead(op, when, i);
    } catch (err) {
      failures.push(`${op.name} / malformed detail read #${i} (${when}): threw ${(err as Error).message}`);
    }
  }
  for (const family of ['moment', 'group'] as Family[]) for (const reload of ['ok', 'http500', 'network', 'malformed'] as const) {
    try {
      await pickerReconcile(family, reload);
    } catch (err) {
      failures.push(`${family} picker / ${reload}: threw ${(err as Error).message}`);
    }
  }
  console.log(`Moments/Groups write-outcome contract: ${passed} passed, ${failures.length} failed (${OPS.length} writes x ${scenarios.length} scenarios)`);
  for (const f of failures) console.error('FAIL ' + f);
  if (failures.length) process.exitCode = 1;
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
