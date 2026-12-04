/**
 * AURA-AUTH-SESSION-01-I2 -- post-write COLLECTION reconciliation is bound to the originating operation
 * (Android R23 F1, checked on AUTH). The real PeopleView, mounted in a SessionOperationProvider over the
 * one session store and transport, with a scripted fetch double that answers as whichever account the
 * "cookie" currently names.
 *
 *   C1  confirmed delete: the list reload runs under the originating session (baseline)
 *   C2  account replaced (A -> B) while the delete is pending: no reconciliation request from A's tree,
 *       A's view unchanged, nothing of B's fetched by A's tree
 *   C3  same-account re-login while the delete is pending: likewise (a new session generation)
 *   C4  unconfirmed delete (502), account replaced while the reconciliation reads are pending: their
 *       answers are withheld, no further request, A's view unchanged
 */
import { React, mount, act } from './jsdomReactHarness';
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
    console.error(`FAIL ${label}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  }
}
const tick = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
function deferred<T = unknown>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body }) as unknown as Response;

const MOMENT_A = { id: 'mA', title: 'Dinner with Asha', description: null, activityId: null, participants: [{ id: 'mp1', personId: 'pA', name: 'Asha', removed: false }], groups: [] };
const LIST = {
  A: [{ id: 'mA', title: 'Dinner with Asha', activityId: null, participantCount: 1, participantNames: ['Asha'], groupNames: [] }],
  B: [{ id: 'mB', title: 'Bea secret plan', activityId: null, participantCount: 1, participantNames: ['Bea'], groupNames: [] }],
};

type Scenario = 'C1 confirmed delete' | 'C2 account replaced during delete' | 'C3 same-account re-login during delete' | 'C4 replaced during unconfirmed-delete reconciliation';

async function run(scenario: Scenario, control = false) {
  const store = new SessionStore();
  store.confirmSignedIn();
  let account: 'A' | 'B' = 'A';
  const log: Array<{ method: string; path: string; generation: number; account: string }> = [];
  const deleteReply = deferred<Response>();
  const heldReads: Array<() => void> = [];
  let holdReads = false;
  const fetchDouble = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(input).split('?')[0];
    log.push({ method, path, generation: store.generation, account });
    const asAccount = account;
    if (method === 'DELETE') {
      if (scenario === 'C1 confirmed delete') return reply(200, { ok: true });
      if (scenario === 'C4 replaced during unconfirmed-delete reconciliation') {
        holdReads = true;
        return reply(502, { error: 'Gateway.' });
      }
      return deleteReply.promise;
    }
    const answer = (): Response => {
      if (path === '/api/people') return reply(200, [], { 'x-aura-my-people': 'enabled' });
      if (path === '/api/people/occasions/upcoming') return reply(200, []);
      if (path === '/api/groups') return reply(200, [], { 'x-aura-my-groups': 'enabled' });
      if (path === '/api/moments') return reply(200, LIST[asAccount]);
      if (path === '/api/moments/mA') return asAccount === 'A' ? reply(200, MOMENT_A) : reply(404, { error: 'Not found.' });
      return reply(404, { error: 'unrouted' });
    };
    if (holdReads) return new Promise<Response>((resolve) => heldReads.push(() => resolve(answer())));
    return answer();
  }) as unknown as typeof fetch;
  const transport = createTransport(store, fetchDouble);
  const bound = createSessionOperation(store, transport);
  // Negative control: the defect class -- outcomes delivered regardless of the originating session and
  // requests sent with no session binding (resolved against whichever account is current).
  const operation = control ? { ...bound, isLive: () => true, deliver: (e: () => void) => (e(), true), fetch: fetchDouble, fetchWhile: () => fetchDouble } : bound;
  const a = await mount(h(SessionOperationProvider, { operation }, h(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} })));
  await settle();
  const c = a.container as HTMLElement;
  const buttons = () => Array.from(c.querySelectorAll('button')) as HTMLButtonElement[];
  const press = async (pred: (b: HTMLButtonElement) => boolean, what: string) => {
    const b = buttons().find(pred);
    if (!b) throw new Error(`missing ${what}: ${c.textContent?.slice(0, 200)}`);
    await act(async () => { b.click(); });
    await settle();
  };
  await press((b) => b.getAttribute('role') === 'tab' && /Moments/.test(b.textContent ?? ''), 'Moments tab');
  await press((b) => b.getAttribute('data-testid') === 'moment-row', 'moment row');
  await press((b) => /Delete Moment/.test(b.textContent ?? ''), 'Delete Moment');
  const originGeneration = store.generation;
  await press((b) => /Yes, delete Moment/.test(b.textContent ?? ''), 'confirm delete');
  const tag = scenario;
  if (control) {
    await act(async () => {
      store.confirmSignedOut();
      account = 'B';
      store.confirmSignedIn();
    });
    await act(async () => { deleteReply.resolve(reply(200, { ok: true })); });
    await settle();
    const leaked = log.filter((l) => l.account === 'B');
    check(leaked.length > 0, 'NEGATIVE CONTROL: an unbound operation reconciles against account B (the test detects the defect class)', log);
    await a.unmount();
    return;
  }

  if (scenario === 'C1 confirmed delete') {
    const after = log.slice(log.findIndex((l) => l.method === 'DELETE') + 1);
    check(after.some((l) => l.method === 'GET' && l.path === '/api/moments'), `${tag}: the list is reconciled`, after);
    check(after.every((l) => l.generation === originGeneration && l.account === 'A'), `${tag}: reconciliation under the originating session`, after);
  } else if (scenario === 'C4 replaced during unconfirmed-delete reconciliation') {
    await tick(30);
    const reconcile = log.slice(log.findIndex((l) => l.method === 'DELETE') + 1);
    check(reconcile.length > 0 && reconcile.every((l) => l.method === 'GET' && l.generation === originGeneration && l.account === 'A'), `${tag}: reconciliation reads sent under the originating session only`, reconcile);
    const textBefore = c.textContent ?? '';
    const countBefore = log.length;
    await act(async () => {
      store.confirmSignedOut();
      account = 'B';
      store.confirmSignedIn();
    });
    holdReads = false;
    for (const release of heldReads.splice(0)) release();
    await settle();
    check(log.length === countBefore, `${tag}: no request from A's tree after the replacement`, log.slice(countBefore));
    check((c.textContent ?? '') === textBefore, `${tag}: A's view unchanged by the withheld reconciliation`);
    check(!(c.textContent ?? '').includes('Bea'), `${tag}: nothing of account B in A's tree`);
  } else {
    const textBefore = c.textContent ?? '';
    const countBefore = log.length;
    await act(async () => {
      store.confirmSignedOut();
      if (scenario === 'C2 account replaced during delete') account = 'B';
      store.confirmSignedIn();
    });
    await act(async () => { deleteReply.resolve(reply(200, { ok: true })); });
    await settle();
    check(store.generation !== originGeneration, `${tag}: a new session generation`);
    check(log.length === countBefore, `${tag}: no reconciliation request from A's tree`, log.slice(countBefore));
    check((c.textContent ?? '') === textBefore, `${tag}: A's view unchanged (stale completion withheld)`);
    check(!(c.textContent ?? '').includes('Bea'), `${tag}: nothing of account B in A's tree`);
  }
  check(log.every((l) => l.generation === originGeneration), `${tag}: every request from A's tree carried the originating generation`, log.filter((l) => l.generation !== originGeneration));
  await a.unmount();
}

async function main() {
  for (const s of ['C1 confirmed delete', 'C2 account replaced during delete', 'C3 same-account re-login during delete', 'C4 replaced during unconfirmed-delete reconciliation'] as Scenario[]) {
    try {
      await run(s);
    } catch (err) {
      failures++;
      console.error(`FAIL ${s}: threw ${(err as Error).message}`);
    }
  }
  try {
    await run('C2 account replaced during delete', true);
  } catch (err) {
    failures++;
    console.error(`FAIL negative control: threw ${(err as Error).message}`);
  }
  console.log(`Operation-bound collection reconciliation: ${passed} passed, ${failures} failed`);
  if (failures) process.exitCode = 1;
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
