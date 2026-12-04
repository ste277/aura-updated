/**
 * AURA-MP-SAVE-01 -- the person editor cannot be dismissed, or submitted twice, while a save is in flight.
 * REAL PeopleView / PersonForm (jsdom), REAL route handlers, REAL disposable Postgres:
 *
 *   DATABASE_URL="postgresql://..." npx ts-node --project tsconfig.jsdom-tests.json test/myPeopleSaveInFlightDb.test.ts
 *
 * The risk (found by AURA-MP-R4-01): Cancel / Back stayed enabled during "Saving…". A user could cancel, reopen the
 * editor (which loads the PRE-save row because the first PATCH has not committed) and save again; the second PATCH
 * re-sends the stale chart field and silently reverts the first edit (PATCH /api/people/:id is last-write-wins).
 * In-flight saves are held with a promise gate in the fetch stub and released explicitly -- no timers decide order.
 * Negative control: against the pre-fix component, scenarios A/B/C/H fail (A/B/H end in a lost update). H is the app-tab
 * switch (page.tsx unmounts PeopleView off the People tab): Cancel/Back protection alone does not cover it. J: another
 * person is not blocked. I: registry scope (account + person), newest-entry-wins, and any outcome settles.
 */
import { React, mount, click, typeInto, act } from './jsdomReactHarness';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

const db = require('../apps/web/lib/db');
const peopleRoute = require('../apps/web/app/api/people/route');
const personRoute = require('../apps/web/app/api/people/[personId]/route');
const { PeopleView } = require('../apps/web/components/PeopleView');
const { sessionStore } = require('../apps/web/lib/sessionStore');
const { trackPersonWrite, unresolvedPersonWrite } = require('../apps/web/lib/personWriteRegistry');
verifyClientSessionForTests();

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}

const TZ = 'America/Chicago';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let token = '';
const routeReq = (body: unknown, url: string): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE ? { value: token } : undefined) },
  json: async () => body,
  headers: new Headers(),
  nextUrl: new URL(`http://localhost${url}`),
});

// ---- fetch stub: real routes, plus explicit control of the NEXT person PATCH ----
type Mode = 'pass' | 'hold' | 'reject400' | 'commitThenThrow';
let nextPatch: Mode = 'pass';
let release: null | (() => void) = null;
const log: Array<{ method: string; url: string; body: any; status?: number; at: number }> = [];
let tick = 0;
let inFlight = 0;
(global as any).fetch = async (url: string, init: any = {}) => {
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  const entry = { method, url, body, status: undefined as number | undefined, at: ++tick };
  log.push(entry);
  inFlight++;
  try {
    if (url === '/api/cities/custom') return new Response('[]', { status: 200 });
    if (url === '/api/people') return await (method === 'POST' ? peopleRoute.POST(routeReq(body, url)) : peopleRoute.GET(routeReq(body, url)));
    const m = /^\/api\/people\/([^/]+)$/.exec(url);
    if (!m) throw new Error(`unrouted ${method} ${url}`);
    const ctx = { params: { personId: m[1] } };
    if (method !== 'PATCH') return await personRoute.GET(routeReq(body, url), ctx);
    const mode = nextPatch;
    nextPatch = 'pass';
    if (mode === 'hold') await new Promise<void>((r) => { release = () => { release = null; r(); }; });
    if (mode === 'reject400') { entry.status = 400; return new Response(JSON.stringify({ error: 'Rejected by the test (confirmed failure).' }), { status: 400 }); }
    const res: Response = await personRoute.PATCH(routeReq(body, url), ctx);
    entry.status = res.status;
    if (mode === 'commitThenThrow') throw new TypeError('Failed to fetch'); // the write committed; the client never learns
    return res;
  } finally {
    inFlight--;
  }
};

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 10)); });
async function until(label: string, cond: () => boolean, max = 300) {
  for (let i = 0; i < max; i++) { if (cond()) return; await flush(); }
  throw new Error(`timed out waiting for: ${label}`);
}
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const byText = (root: HTMLElement, t: string | RegExp) => buttons(root).find((b) => (typeof t === 'string' ? b.textContent?.trim() === t : t.test(b.textContent ?? '')));
const backBtn = (root: HTMLElement) => root.querySelector('button[aria-label="Back"]') as HTMLButtonElement;
const form = (root: HTMLElement) => root.querySelector('form') as HTMLFormElement | null;
const saving = (root: HTMLElement) => /Saving…/.test(root.textContent ?? '');
const errorText = (root: HTMLElement) => byText(root, 'Cancel')?.nextElementSibling?.textContent ?? '';
const timeInput = (root: HTMLElement) => root.querySelector('#person-birth-time') as HTMLInputElement;
const selectValue = async (el: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new (window as any).Event('change', { bubbles: true })); });
};
const submit = (f: HTMLFormElement) => act(async () => { f.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
const patches = (from: number) => log.filter((r) => r.at > from && r.method === 'PATCH');
const requestsAfter = (from: number) => log.filter((r) => r.at > from);
const rec = async (id: string) => (await pool.query(`SELECT "birthTime", "birthTimezone" FROM "SavedPerson" WHERE id = $1`, [id])).rows[0];

async function openEditor(name: string) {
  const h = await mount(React.createElement(PeopleView, { onBack: () => {} }));
  const root = h.container as HTMLElement;
  await until('people list', () => buttons(root).some((b) => b.textContent?.trim() === 'View'));
  const view = buttons(root).filter((b) => b.textContent?.trim() === 'View').find((b) => b.closest('div')?.parentElement?.textContent?.includes(name));
  await click(view!);
  await until('person detail', () => !!byText(root, 'Edit'));
  await click(byText(root, 'Edit')!);
  await until('edit form', () => !!timeInput(root));
  return { h, root };
}
async function reset(id: string) {
  await pool.query(`UPDATE "SavedPerson" SET "birthTime" = '06:30', "birthTimezone" = $2 WHERE id = $1`, [id, TZ]);
}

async function main() {
  const tag = `mpsave01-${Date.now()}`;
  const user = await db.upsertUserByEmail({ email: `${tag}@mp.aura.local`, cityName: 'Chicago', latitude: 41.88, longitude: -87.63, timezone: TZ });
  token = await createTestSessionToken(user.id, user.email);
  process.env.AURA_MY_PEOPLE_ENABLED = '1';
  process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';
  const NAME = `Save Person ${tag}`;
  const created = await peopleRoute.POST(routeReq({ name: NAME, relationshipType: 'PARENT', birthDate: '1980-05-05', birthTime: '06:30', birthTimezone: TZ }, '/api/people'));
  const id = (await created.json()).id as string;
  check('setup: person created', created.status === 201 && !!id);

  // ---- A / B: dismissing the editor while the save is in flight (Cancel, then the view's Back) ----
  for (const control of ['Cancel', 'Back'] as const) {
    await reset(id);
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '06:45');
    const t0 = tick;
    nextPatch = 'hold';
    await submit(form(root)!);
    await until('first PATCH in flight', () => !!release);
    const ctl = control === 'Cancel' ? byText(root, 'Cancel')! : backBtn(root);
    check(`${control === 'Cancel' ? 'A' : 'B'}1. ${control} is disabled while the save is in flight ("Saving…")`, saving(root) && ctl.disabled === true, { saving: saving(root), disabled: ctl.disabled });
    await click(ctl);
    await flush();
    const stillOpen = !!form(root) && saving(root);
    check(`${control === 'Cancel' ? 'A' : 'B'}2. ${control} during the in-flight save leaves the editor open and saving`, stillOpen);
    let secondEdit = false;
    if (!stillOpen && byText(root, 'Edit')) {
      // Pre-fix behaviour: the user reopens the editor -- it loads the PRE-save row because the first PATCH has not
      // committed -- changes the timezone and saves. That second PATCH carries the stale time (06:30); whichever save
      // commits last wins, so one of the user's two edits is silently lost. (Here the held first save commits last
      // and reverts the timezone; its late completion also navigates away from whatever the user is viewing.)
      await click(byText(root, 'Edit')!);
      await until('reopened form', () => !!timeInput(root));
      check(`${control === 'Cancel' ? 'A' : 'B'}2b. (pre-fix path) the reopened editor shows the PRE-save time`, timeInput(root).value === '06:30', timeInput(root).value);
      await selectValue(root.querySelector('#person-birth-timezone') as HTMLSelectElement, 'America/New_York');
      await submit(form(root)!);
      await until('second save settles', () => patches(t0).length >= 2 && patches(t0)[1].status !== undefined);
      check(`${control === 'Cancel' ? 'A' : 'B'}2c. (pre-fix path) the second save re-sent the STALE time 06:30`, patches(t0)[1].body?.birthTime === '06:30', patches(t0)[1].body);
      secondEdit = true;
    }
    release?.();
    await until('saves settle', () => inFlight === 0 && !saving(root));
    await flush();
    const after = await rec(id);
    const L = control === 'Cancel' ? 'A' : 'B';
    // Every edit the user made must survive: 06:45 always; America/New_York too if a second edit was made.
    const lost = after.birthTime !== '06:45' || (secondEdit && after.birthTimezone !== 'America/New_York');
    check(`${L}3. no lost update: every edit the user saved is persisted (time 06:45${secondEdit ? ' and zone America/New_York' : ''})`, !lost, after);
    check(`${L}4. exactly one PATCH was sent`, patches(t0).length === 1, patches(t0).map((p) => p.body));
    if (byText(root, 'Edit') && !form(root)) {
      await click(byText(root, 'Edit')!);
      await until('reopened form', () => !!timeInput(root));
      check(`${control === 'Cancel' ? 'A' : 'B'}5. reopening after completion loads the persisted values (06:45)`, timeInput(root).value === '06:45', timeInput(root).value);
    }
    await h.unmount();
  }

  // ---- H: app-tab switch while the save is in flight (page.tsx unmounts PeopleView off the People tab) ----
  {
    await reset(id);
    const first = await openEditor(NAME);
    await typeInto(timeInput(first.root), '06:45');
    const t0 = tick;
    nextPatch = 'hold';
    await submit(form(first.root)!);
    await until('original PATCH in flight', () => !!release);
    await first.h.unmount(); // the user switches to another app tab
    // ...and comes back to My People, opens the same person and presses Edit, before the original save settles.
    const h = await mount(React.createElement(PeopleView, { onBack: () => {} }));
    const root = h.container as HTMLElement;
    await until('people list', () => buttons(root).some((b) => b.textContent?.trim() === 'View'));
    await click(buttons(root).filter((b) => b.textContent?.trim() === 'View').find((b) => b.closest('div')?.parentElement?.textContent?.includes(NAME))!);
    await until('person detail', () => !!byText(root, 'Edit'));
    await click(byText(root, 'Edit')!);
    for (let i = 0; i < 20 && !timeInput(root); i++) await flush();
    const shownWhileUnresolved = timeInput(root)?.value ?? null;
    check('H1. while the original save is unresolved, the reopened editor offers no form (it says it is finishing the last change)', shownWhileUnresolved === null && /Finishing your last change to this person/.test(root.textContent ?? ''), { shown: shownWhileUnresolved });
    let secondDone = false;
    if (timeInput(root)) {
      // Pre-fix path: edit the (stale) form and save before the original commits.
      await selectValue(root.querySelector('#person-birth-timezone') as HTMLSelectElement, 'America/New_York');
      await submit(form(root)!);
      await until('second save settles', () => patches(t0).length >= 2 && patches(t0)[1].status !== undefined);
      secondDone = true;
    }
    release?.();
    await until('original save settles', () => inFlight === 0);
    if (!secondDone) {
      await until('editor loads after the original settles', () => !!timeInput(root));
      check('H2. once the original save settles, the editor loads the persisted value (06:45)', timeInput(root).value === '06:45', timeInput(root).value);
      await selectValue(root.querySelector('#person-birth-timezone') as HTMLSelectElement, 'America/New_York');
      await submit(form(root)!);
      await until('second save settles', () => inFlight === 0 && !form(root));
    }
    const after = await rec(id);
    check('H3. no lost update across the tab switch: both edits persisted (06:45 and America/New_York)', after.birthTime === '06:45' && after.birthTimezone === 'America/New_York', after);
    await h.unmount();
  }

  // ---- J: another person is unaffected while one person's edit is unresolved (registry is per person) ----
  {
    const NAME2 = `Other Person ${tag}`;
    const created2 = await peopleRoute.POST(routeReq({ name: NAME2, relationshipType: 'SIBLING', birthDate: '1985-01-01', birthTime: '05:00', birthTimezone: TZ }, '/api/people'));
    const id2 = (await created2.json()).id as string;
    await reset(id);
    const first = await openEditor(NAME);
    await typeInto(timeInput(first.root), '06:50');
    nextPatch = 'hold';
    await submit(form(first.root)!);
    await until('PATCH in flight', () => !!release);
    await first.h.unmount(); // tab switch
    const other = await openEditor(NAME2); // waits for the form: must appear while the first edit is unresolved
    check('J1. while one person\'s edit is unresolved, another person\'s editor opens normally with that person\'s values', !!release && timeInput(other.root).value === '05:00' && !/Finishing your last change/.test(other.root.textContent ?? ''), { held: !!release, value: timeInput(other.root)?.value });
    release?.();
    await until('first save settles', () => inFlight === 0);
    check('J2. the held edit still committed', (await rec(id)).birthTime === '06:50');
    await other.h.unmount();
    await pool.query(`DELETE FROM "SavedPerson" WHERE id = $1`, [id2]);
  }

  // ---- C: duplicate submission while the first is in flight ----
  {
    await reset(id);
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '07:00');
    const t0 = tick;
    nextPatch = 'hold';
    await act(async () => {
      form(root)!.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true }));
      form(root)!.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true }));
    });
    await until('PATCH in flight', () => !!release);
    await submit(form(root)!);
    await flush();
    release?.();
    await until('save settles', () => inFlight === 0 && !saving(root));
    check('C1. two submits in the same turn plus one during the save send exactly ONE PATCH', patches(t0).length === 1, patches(t0).map((p) => p.body));
    check('C2. the single save persisted', (await rec(id)).birthTime === '07:00');
    await h.unmount();
  }

  // ---- D: successful save restores normal controls ----
  {
    await reset(id);
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '08:15');
    await submit(form(root)!);
    await until('save settles', () => inFlight === 0 && !form(root));
    check('D1. successful save closes the editor and persists', (await rec(id)).birthTime === '08:15');
    check('D2. Back is enabled again after the save', backBtn(root).disabled === false);
    await click(byText(root, 'Edit')!);
    await until('reopened form', () => !!timeInput(root));
    check('D3. reopened editor shows the saved value with Save and Cancel enabled', timeInput(root).value === '08:15' && byText(root, 'Save person')!.disabled === false && byText(root, 'Cancel')!.disabled === false);
    await h.unmount();
  }

  // ---- E: confirmed failure (server refuses) ----
  {
    await reset(id);
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '09:00');
    nextPatch = 'reject400';
    await submit(form(root)!);
    await until('failure settles', () => inFlight === 0 && !saving(root));
    await flush();
    check('E1. confirmed failure: the error is shown and the editor stays open', !!form(root) && /Rejected by the test/.test(root.textContent ?? ''), root.textContent?.slice(-200));
    check('E2. confirmed failure: Save, Cancel and Back are enabled again', byText(root, 'Save person')!.disabled === false && byText(root, 'Cancel')!.disabled === false && backBtn(root).disabled === false);
    check('E3. confirmed failure: nothing persisted', (await rec(id)).birthTime === '06:30');
    await h.unmount();
  }

  // ---- F: unconfirmed outcome (the write committed, the response was lost) ----
  {
    await reset(id);
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '09:30');
    nextPatch = 'commitThenThrow';
    await submit(form(root)!);
    await until('unconfirmed settles', () => inFlight === 0 && !saving(root));
    await flush();
    check('F1. unconfirmed outcome: an error is shown and the editor stays open (no false success)', !!form(root) && errorText(root).length > 0, errorText(root));
    check('F2. unconfirmed outcome: Save, Cancel and Back are enabled again', byText(root, 'Save person')!.disabled === false && byText(root, 'Cancel')!.disabled === false && backBtn(root).disabled === false);
    await click(byText(root, 'Cancel')!);
    await until('detail', () => !!byText(root, 'Edit'));
    await click(byText(root, 'Edit')!);
    await until('reopened form', () => !!timeInput(root));
    check('F3. reopening after the unconfirmed save loads the PERSISTED value (09:30)', timeInput(root).value === '09:30', timeInput(root).value);
    await h.unmount();
  }

  // ---- G: sign-out and account switch while the save is in flight ----
  for (const change of ['sign-out', 'account switch'] as const) {
    await reset(id);
    verifyClientSessionForTests();
    const { h, root } = await openEditor(NAME);
    await typeInto(timeInput(root), '10:10');
    nextPatch = 'hold';
    await submit(form(root)!);
    await until('PATCH in flight', () => !!release);
    await act(async () => { if (change === 'sign-out') sessionStore.confirmSignedOut(); else sessionStore.confirmSignedIn({ account: 'synthetic-other-account' }); });
    const t1 = tick;
    release?.();
    let threw: unknown = null;
    try { await until('in-flight save settles', () => inFlight === 0); for (let i = 0; i < 5; i++) await flush(); } catch (e) { threw = e; }
    check(`G. ${change} during the save: no uncaught error and no follow-up request (reload) is dispatched for the old session`, threw === null && requestsAfter(t1).length === 0, { threw: String(threw), after: requestsAfter(t1).map((r) => `${r.method} ${r.url}`) });
    await h.unmount();
  }
  // ---- I: registry semantics (account + person scope; an older write never clears a newer one; any outcome settles) ----
  {
    const deferred = () => { let resolve!: () => void; let reject!: (e: unknown) => void; const promise = new Promise<void>((r, j) => { resolve = r; reject = j; }); return { promise, resolve, reject }; };
    const drain = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    sessionStore.confirmSignedIn({ account: 'registry-account-a' });
    const w = deferred();
    trackPersonWrite('person-x', w.promise);
    const inA = unresolvedPersonWrite('person-x') !== null && unresolvedPersonWrite('person-y') === null;
    sessionStore.confirmSignedIn({ account: 'registry-account-b' });
    const inB = unresolvedPersonWrite('person-x') === null;
    sessionStore.confirmSignedIn({ account: 'registry-account-a' });
    const backInA = unresolvedPersonWrite('person-x') !== null;
    check('I1. an unresolved edit is scoped to its account AND person (other person / other account never wait on it)', inA && inB && backInA, { inA, inB, backInA });
    const newer = deferred();
    trackPersonWrite('person-x', newer.promise); // a newer edit to the same person in the same account
    w.resolve();
    await drain();
    const stillTracked = unresolvedPersonWrite('person-x') !== null;
    newer.resolve();
    await drain();
    check('I2. completion of an older edit never clears a newer edit\'s entry; the newer one clears its own', stillTracked && unresolvedPersonWrite('person-x') === null, { stillTracked, after: unresolvedPersonWrite('person-x') !== null });
    const failing = deferred();
    trackPersonWrite('person-z', failing.promise);
    failing.reject(new TypeError('Failed to fetch')); // unconfirmed / aborted: the entry settles; the editor then reloads from the server
    await drain();
    const settledEntry = unresolvedPersonWrite('person-z');
    check('I3. a failed or unconfirmed request settles its entry (never rejects) so the editor reloads what the server holds', settledEntry === null);
  }
  verifyClientSessionForTests();

  console.log(`(AURA-MP-SAVE-01 suite: ${count} checks)`);
  await pool.query(`DELETE FROM "SavedPerson" WHERE id = $1`, [id]);
}

main()
  .catch((e) => { console.error(e); allPassed = false; })
  .finally(async () => {
    await pool.end();
    if (!allPassed) { console.error('\nSOME AURA-MP-SAVE-01 CHECKS FAILED'); process.exit(1); }
    console.log('\nALL AURA-MP-SAVE-01 CHECKS PASSED');
    process.exit(0);
  });
