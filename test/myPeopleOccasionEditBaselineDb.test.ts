/**
 * CI-DEBT-14 -- My People special-day editor: the edit baseline is the
 * snapshot taken when "Edit day" opens, never the live row.
 *
 * The defect (reproduced from main CI 46272077576): after a save, the person
 * detail reloads in the background. If the user reopens "Edit day" before that
 * reload lands, and the reload lands while the form is open, the form's values
 * (from the pre-reload row) were diffed against the post-reload row, so a field
 * the user had just cleared was silently sent back (PATCH {year: 2000, ...}).
 *
 * This test is deterministic: the person reload is HELD on a gate and released
 * explicitly at a chosen moment -- no timing-dependent sleeps decide the
 * outcome. Real People screen (jsdom), real MP-1 route handlers, real Postgres.
 *
 *   DATABASE_URL="postgresql://..." npx ts-node --project tsconfig.jsdom-tests.json test/myPeopleOccasionEditBaselineDb.test.ts
 */
import { React, mount, click, typeInto, act } from './jsdomReactHarness';
import { Pool } from 'pg';

// AURA-AUTH-SESSION-01-I2: real database-backed v2 sessions (the v1 token API was removed); same pattern as test/myPeopleMp4UiDb.test.ts.
const { createTestSessionToken, TEST_SESSION_COOKIE } = require('./authSessionTestSupport');
import { verifyClientSessionForTests } from './clientSessionTestSupport';
verifyClientSessionForTests();
const db = require('../apps/web/lib/db');
const peopleRoute = require('../apps/web/app/api/people/route');
const personRoute = require('../apps/web/app/api/people/[personId]/route');
const occasionsRoute = require('../apps/web/app/api/people/[personId]/occasions/route');
const occasionRoute = require('../apps/web/app/api/people/[personId]/occasions/[occasionId]/route');
const upcomingRoute = require('../apps/web/app/api/people/occasions/upcoming/route');
const { PeopleView } = require('../apps/web/components/PeopleView');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 600)}` : ''}`);
  if (!condition) allPassed = false;
}

const TZ = 'Asia/Kolkata';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let token = '';
const sent: Array<{ method: string; url: string; body: any; status: number }> = [];
const routeReq = (body: unknown, url: string): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE ? { value: token } : undefined) },
  json: async () => body,
  headers: new Headers(),
  nextUrl: new URL(`http://localhost${url}`),
});
async function route(method: string, url: string, body?: unknown): Promise<Response> {
  const req = routeReq(body, url);
  const path = url.split('?')[0];
  if (path === '/api/cities/custom') return new Response('[]', { status: 200 });
  if (path === '/api/people') return method === 'POST' ? peopleRoute.POST(req) : peopleRoute.GET(req);
  if (path === '/api/people/occasions/upcoming') return upcomingRoute.GET(req);
  let m = /^\/api\/people\/([^/]+)\/occasions\/([^/]+)$/.exec(path);
  if (m) { const ctx = { params: { personId: m[1], occasionId: m[2] } }; return method === 'PATCH' ? occasionRoute.PATCH(req, ctx) : occasionRoute.DELETE(req, ctx); }
  m = /^\/api\/people\/([^/]+)\/occasions$/.exec(path);
  if (m) { const ctx = { params: { personId: m[1] } }; return method === 'POST' ? occasionsRoute.POST(req, ctx) : occasionsRoute.GET(req, ctx); }
  m = /^\/api\/people\/([^/]+)$/.exec(path);
  if (m) { const ctx = { params: { personId: m[1] } }; return method === 'PATCH' ? personRoute.PATCH(req, ctx) : method === 'DELETE' ? personRoute.DELETE(req, ctx) : personRoute.GET(req, ctx); }
  throw new Error(`unrouted ${method} ${url}`);
}

// ---- The reload gate: while armed, GET /api/people/:id is held until released. ----
type Held = { release: () => Promise<void> };
let gateArmed = false;
const held: Held[] = [];
const isPersonReload = (method: string, url: string) => method === 'GET' && /^\/api\/people\/[0-9a-f-]{36}$/.test(url);
(global as any).fetch = async (url: string, init: any = {}) => {
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  if (gateArmed && isPersonReload(method, url)) {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let applied!: () => void;
    const appliedP = new Promise<void>((r) => { applied = r; });
    // release() opens the gate and resolves once the component has consumed
    // the response body (it calls setPerson right after res.json()).
    held.push({ release: async () => { open(); await appliedP; } });
    await gate;
    const res = await route(method, url, body);
    const json = res.json.bind(res);
    (res as any).json = async () => { const data = await json(); queueMicrotask(applied); return data; };
    return res;
  }
  const res = await route(method, url, body);
  if (method !== 'GET') sent.push({ method, url, body, status: res.status });
  return res;
};

/** Drain pending promise callbacks and flush React (one macrotask, not a timing guess). */
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** Bounded wait for an expected state; fails loudly instead of passing on a timeout. */
async function waitFor(label: string, cond: () => boolean, max = 200) {
  for (let i = 0; i < max; i++) { if (cond()) return; await flush(); }
  throw new Error(`waitFor timed out: ${label}`);
}
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const btn = (root: HTMLElement, re: RegExp) => buttons(root).find((b) => re.test(b.textContent?.trim() ?? ''));
const form = (root: HTMLElement) => root.querySelector('[data-testid="occasion-form"]') as HTMLFormElement | null;
const submit = async (f: HTMLFormElement) => { await act(async () => { f.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); }); };
const selectValue = async (el: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new (window as any).Event('change', { bubbles: true })); });
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const since = (n: number) => sent.slice(n).map((r) => ({ method: r.method, body: r.body, status: r.status }));
const rowOf = async (personId: string) => (await pool.query(`SELECT month, day, year, "remindDaysBefore" FROM "PersonOccasion" WHERE "savedPersonId" = $1`, [personId])).rows[0];

async function main() {
  const tag = `cidebt14-${Date.now()}`;
  const user = await db.upsertUserByEmail({ email: `${tag}@mp2.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: TZ });
  token = await createTestSessionToken(user.id, user.email);
  process.env.AURA_MY_PEOPLE_ENABLED = '1';
  process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';

  const created = await (await route('POST', '/api/people', { name: 'Meera' })).json();
  const personId = created.id as string;
  await route('POST', `/api/people/${personId}/occasions`, { kind: 'BIRTHDAY', month: 2, day: 29, year: 2000 });
  const occ = (await (await route('GET', `/api/people/${personId}/occasions`)).json())[0];
  const p = `#occasion-${occ.id}`;

  const h = await mount(React.createElement(PeopleView, { onBack: () => {} }));
  const root = h.container as HTMLElement;
  await waitFor('people list', () => buttons(root).some((b) => b.textContent?.trim() === 'View'));
  await click(buttons(root).find((b) => b.textContent?.trim() === 'View')!);
  await waitFor('detail with the saved day', () => /Birthday · 29 February 2000/.test(root.textContent ?? '') && Boolean(btn(root, /^Edit day$/)));

  const yearInput = () => root.querySelector(`${p}-year`) as HTMLInputElement;
  const reminderSelect = () => root.querySelector(`${p}-reminder`) as HTMLSelectElement;
  const openEdit = async () => { await click(btn(root, /^Edit day$/)!); await waitFor('edit form open', () => Boolean(form(root))); };
  const save = async () => { const n = sent.length; await submit(form(root)!); await waitFor('form closed after save', () => !form(root)); return since(n); };

  // ---- 1. Clear the year while the follow-up reload is HELD ----
  gateArmed = true;
  await openEdit();
  await typeInto(yearInput(), '');
  let e = await save();
  check('1. Clear the year -> PATCH exactly {year: null}, 200', e.length === 1 && e[0].method === 'PATCH' && e[0].status === 200 && same(e[0].body, { year: null }), e);
  check('1. Persisted year is NULL', (await rowOf(personId)).year === null, await rowOf(personId));
  check('1. The person reload is held (the screen still shows the pre-save row)', held.length === 1 && /Birthday · 29 February 2000/.test(root.textContent ?? ''), held.length);

  // ---- 2. Reopen BEFORE the reload lands; edit the reminder; THEN the reload lands ----
  gateArmed = false;
  await openEdit();
  check('2. Reopened before the reload: the form shows the row it opened from (year 2000)', yearInput().value === '2000', yearInput().value);
  await selectValue(reminderSelect(), '0');
  await act(async () => { await held.shift()!.release(); });
  await flush();
  check('2. The background reload landed while the form was open (form still open)', held.length === 0 && Boolean(form(root)));
  check('2. The reload did not overwrite the unsaved form changes (reminder still "0", year input unchanged)', reminderSelect().value === '0' && yearInput().value === '2000', { reminder: reminderSelect().value, year: yearInput().value });
  e = await save();
  check('2. Change the reminder -> PATCH exactly {remindDaysBefore: 0} (the cleared year is NOT re-sent)', e.length === 1 && e[0].status === 200 && same(e[0].body, { remindDaysBefore: 0 }), e);
  const afterRace = await rowOf(personId);
  check('2. Persisted: year still NULL, reminder 0', afterRace.year === null && afterRace.remindDaysBefore === 0, afterRace);

  // Let the reload triggered by save 2 land (not held).
  await waitFor('detail shows the reloaded row', () => /Birthday · 29 February(?! 2000)/.test(root.textContent ?? '') && /Reminder on the day/.test(root.textContent ?? ''));

  // ---- 3. A new editing session starts from the latest row ----
  await openEdit();
  check('3. New edit session uses the latest baseline (year empty, reminder 0)', yearInput().value === '' && reminderSelect().value === '0', { year: yearInput().value, reminder: reminderSelect().value });
  e = await save();
  check('3. Save without changes -> no PATCH', e.length === 0, e);

  // ---- 4. Intentionally changing the year still works ----
  await waitFor('Edit day back', () => Boolean(btn(root, /^Edit day$/)));
  await openEdit();
  await typeInto(yearInput(), '1996');
  e = await save();
  check('4. Intentionally set the year -> PATCH exactly {year: 1996}', e.length === 1 && e[0].status === 200 && same(e[0].body, { year: 1996 }), e);
  const afterYear = await rowOf(personId);
  check('4. Persisted: year 1996, reminder still 0', afterYear.year === 1996 && afterYear.remindDaysBefore === 0, afterYear);
  await waitFor('detail shows 1996', () => /Birthday · 29 February 1996/.test(root.textContent ?? ''));

  // ---- 5. Intentional year change inside the race window is still sent ----
  gateArmed = true;
  await openEdit();
  await selectValue(reminderSelect(), '7');
  e = await save();
  check('5. Change reminder back to a week -> PATCH exactly {remindDaysBefore: 7}', e.length === 1 && same(e[0].body, { remindDaysBefore: 7 }), e);
  gateArmed = false;
  await openEdit();
  await typeInto(yearInput(), '2004');
  await act(async () => { await held.shift()!.release(); });
  await flush();
  e = await save();
  check('5. Reopened before the reload, set the year -> PATCH exactly {year: 2004} (no stale reminder re-sent)', e.length === 1 && same(e[0].body, { year: 2004 }), e);
  const afterRace2 = await rowOf(personId);
  check('5. Persisted: year 2004, reminder 7', afterRace2.year === 2004 && afterRace2.remindDaysBefore === 7, afterRace2);

  await h.unmount();
  await pool.query(`DELETE FROM "SavedPerson" WHERE "ownerUserId" = $1`, [user.id]);
  console.log(allPassed ? `\nALL CI-DEBT-14 OCCASION EDIT BASELINE CHECKS PASSED (${count})` : '\nSOME CI-DEBT-14 OCCASION EDIT BASELINE CHECKS FAILED');
}

main()
  .catch((e) => { console.error(e); allPassed = false; })
  .finally(async () => { await pool.end(); await db.closeDbPool?.(); process.exit(allPassed ? 0 : 1); });
