/**
 * CI-DEBT-14 -- My People "Keep in touch" rhythm editor: the edit baseline is
 * the snapshot taken when "Edit" opens, never the live row.
 *
 * The defect (same pattern as the special-day editor): the form seeded its
 * "How often?" value from the row at open time but compared it, at submit,
 * against the LIVE row. If the user reopened Edit before the list reload that
 * follows a save landed, and the reload then landed while the form was open,
 * an untouched Save re-sent the pre-save target and silently reverted it.
 *
 * Deterministic: the rhythms reload (GET /api/people/:id/rhythms) is HELD on a
 * gate and released at a chosen moment; waits are bounded condition polls.
 * Real People screen (jsdom), real MP-4 / Life Rhythm routes, real Postgres.
 *
 *   DATABASE_URL="postgresql://..." npx ts-node --project tsconfig.jsdom-tests.json test/myPeopleRhythmEditBaselineDb.test.ts
 */
import { React, mount, click, act } from './jsdomReactHarness';
import { Pool } from 'pg';

// AURA-AUTH-SESSION-01-I2: real database-backed v2 sessions (the v1 token API was removed); same pattern as test/myPeopleMp4UiDb.test.ts.
const { createTestSessionToken, TEST_SESSION_COOKIE } = require('./authSessionTestSupport');
import { verifyClientSessionForTests } from './clientSessionTestSupport';
verifyClientSessionForTests();
const db = require('../apps/web/lib/db');
const peopleRoute = require('../apps/web/app/api/people/route');
const personRoute = require('../apps/web/app/api/people/[personId]/route');
const occasionsRoute = require('../apps/web/app/api/people/[personId]/occasions/route');
const upcomingRoute = require('../apps/web/app/api/people/occasions/upcoming/route');
const rhythmsRoute = require('../apps/web/app/api/people/[personId]/rhythms/route');
const goalsRoute = require('../apps/web/app/api/goals/route');
const rhythmSettingsRoute = require('../apps/web/app/api/goals/[goalId]/activities/[goalActivityId]/rhythm/route');
const { PeopleView } = require('../apps/web/components/PeopleView');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 600)}` : ''}`);
  if (!condition) allPassed = false;
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
let token = '';
const req = (body: unknown, url: string): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && token ? { value: token } : undefined) },
  json: async () => body,
  headers: new Headers(),
  nextUrl: new URL(`http://localhost${url}`),
});
async function route(method: string, url: string, body?: unknown): Promise<Response> {
  const r = req(body, url);
  const path = url.split('?')[0];
  let m: RegExpExecArray | null;
  if (path === '/api/people') return method === 'POST' ? peopleRoute.POST(r) : peopleRoute.GET(r);
  if (path === '/api/people/occasions/upcoming') return upcomingRoute.GET(r);
  if ((m = /^\/api\/people\/([^/]+)\/rhythms$/.exec(path))) return method === 'POST' ? rhythmsRoute.POST(r, { params: { personId: m[1] } }) : rhythmsRoute.GET(r, { params: { personId: m[1] } });
  if ((m = /^\/api\/people\/([^/]+)\/occasions$/.exec(path))) return occasionsRoute.GET(r, { params: { personId: m[1] } });
  if ((m = /^\/api\/people\/([^/]+)$/.exec(path))) return personRoute.GET(r, { params: { personId: m[1] } });
  if (path === '/api/goals') return goalsRoute.GET(r);
  if ((m = /^\/api\/goals\/([^/]+)\/activities\/([^/]+)\/rhythm$/.exec(path))) return rhythmSettingsRoute.PATCH(r, { params: { goalId: m[1], goalActivityId: m[2] } });
  if (path === '/api/cities/custom') return new Response('[]', { status: 200 });
  throw new Error(`unrouted ${method} ${url}`);
}

// ---- The reload gate: while armed, GET /api/people/:id/rhythms is held until released. ----
const sent: Array<{ method: string; url: string; body: any; status: number }> = [];
let gateArmed = false;
const held: Array<{ release: () => Promise<void> }> = [];
(global as any).fetch = async (url: string, init: any = {}) => {
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  if (gateArmed && method === 'GET' && /^\/api\/people\/[0-9a-f-]{36}\/rhythms$/.test(url)) {
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    let applied!: () => void;
    const appliedP = new Promise<void>((r) => { applied = r; });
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

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function waitFor(label: string, cond: () => boolean, max = 200) {
  for (let i = 0; i < max; i++) { if (cond()) return; await flush(); }
  throw new Error(`waitFor timed out: ${label}`);
}
const btn = (root: HTMLElement, re: RegExp) => (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find((b) => re.test(b.textContent?.trim() ?? ''));
const selectValue = async (el: HTMLSelectElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => { setter.call(el, value); el.dispatchEvent(new (window as any).Event('change', { bubbles: true })); });
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const since = (n: number) => sent.slice(n).map((r) => ({ method: r.method, body: r.body, status: r.status }));

async function main() {
  const tag = `cidebt14r-${Date.now()}`;
  const user = await db.upsertUserByEmail({ email: `${tag}@mp4.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  token = await createTestSessionToken(user.id, user.email);
  process.env.AURA_MY_PEOPLE_ENABLED = '1';
  process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';

  const ravi = (await (await route('POST', '/api/people', { name: 'Ravi' })).json()).id as string;
  const created = await route('POST', `/api/people/${ravi}/rhythms`, { choice: 'CALL', title: 'Call Ravi', targetPerWeek: 2, goal: { kind: 'NEW', title: 'Stay close to Ravi' } });
  const actRow = async () => (await pool.query(`SELECT id, "goalId", title, "rhythmKind", "rhythmTargetPerWeek", "rhythmPausedAt", "rhythmPreferredWeekdays", "rhythmPreferredTimeOfDay", "rhythmPreferredDurationMinutes", "savedPersonId" FROM "GoalActivity" WHERE "userId" = $1`, [user.id])).rows[0];
  const a0 = await actRow();
  // Fields the editor never shows: preferences set elsewhere (Goals). They must survive every edit.
  const prefs = await route('PATCH', `/api/goals/${a0.goalId}/activities/${a0.id}/rhythm`, { preferences: { preferredTimeOfDay: 'EVENING', preferredDurationMinutes: 45 } });
  sent.length = 0;
  const base = await actRow();
  check('Setup: one CALL rhythm, twice a week, with preferences evening 45 min (any day), not paused', created.status === 201 && prefs.status === 200 && base.rhythmTargetPerWeek === 2 && same(base.rhythmPreferredWeekdays, []) && base.rhythmPreferredTimeOfDay === 'EVENING' && base.rhythmPreferredDurationMinutes === 45 && base.rhythmPausedAt === null, base);
  const untouched = (r: any) => same(r.rhythmPreferredWeekdays, []) && r.rhythmPreferredTimeOfDay === 'EVENING' && r.rhythmPreferredDurationMinutes === 45 && r.rhythmPausedAt === null && r.title === 'Call Ravi' && r.goalId === base.goalId && r.savedPersonId === ravi;

  const h = await mount(React.createElement(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));
  const root = h.container as HTMLElement;
  await waitFor('people list', () => Array.from(root.querySelectorAll('button')).some((b) => b.textContent?.trim() === 'View'));
  await click(Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'View')!);
  const rowEl = () => root.querySelector('[data-testid="person-rhythm"]') as HTMLElement | null;
  await waitFor('rhythm row', () => /Twice a week/.test(rowEl()?.textContent ?? ''));

  const form = () => root.querySelector('[data-testid="person-rhythm-edit"]') as HTMLFormElement | null;
  const target = () => root.querySelector(`#rhythm-edit-${base.id}`) as HTMLSelectElement;
  const openEdit = async () => { await click(btn(rowEl()!, /^Edit$/)!); await waitFor('edit form open', () => Boolean(form())); };
  const save = async () => {
    const n = sent.length;
    await act(async () => { form()!.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
    try { await waitFor('edit form closed', () => !form()); } catch (err) { console.log('form still open:', form()?.textContent, JSON.stringify(since(n))); throw err; }
    return since(n);
  };
  const patchTo = (n: number) => ({ rhythm: { kind: 'N_PER_WEEK', targetPerWeek: n }, savedPersonId: ravi });

  // ---- 1. Change 2 -> 3 while the follow-up rhythms reload is HELD ----
  gateArmed = true;
  await openEdit();
  await selectValue(target(), '3');
  let e = await save();
  check('1. Edit how often 2 -> 3 -> PATCH exactly {rhythm: N_PER_WEEK 3, savedPersonId}, 200', e.length === 1 && e[0].method === 'PATCH' && e[0].status === 200 && same(e[0].body, patchTo(3)), e);
  check('1. Persisted 3; untouched fields unchanged', (await actRow()).rhythmTargetPerWeek === 3 && untouched(await actRow()), await actRow());
  check('1. The rhythms reload is held (the row still shows the pre-save "Twice a week")', held.length === 1 && /Twice a week/.test(rowEl()?.textContent ?? ''), held.length);

  // ---- 2. Reopen BEFORE the reload lands; the reload lands; Save without touching anything ----
  gateArmed = false;
  await openEdit();
  check('2. Reopened before the reload: the form shows the row it opened from (2)', target().value === '2', target().value);
  await act(async () => { await held.shift()!.release(); });
  await flush();
  check('2. The background reload landed while the form was open (form still open, value still 2)', held.length === 0 && Boolean(form()) && target().value === '2', target().value);
  e = await save();
  check('2. Untouched Save -> NO request (the saved 3 is not reverted to 2)', e.length === 0, e);
  const after2 = await actRow();
  check('2. Persisted target still 3; untouched fields unchanged', after2.rhythmTargetPerWeek === 3 && untouched(after2), after2);
  await waitFor('row shows the reloaded target', () => /3 times a week/.test(rowEl()?.textContent ?? ''));

  // ---- 3. Reload lands while an UNSAVED change is in the form ----
  gateArmed = true;
  await openEdit();
  await selectValue(target(), '4');
  e = await save();
  check('3. Edit 3 -> 4 -> PATCH exactly target 4', e.length === 1 && same(e[0].body, patchTo(4)), e);
  gateArmed = false;
  await openEdit();
  await selectValue(target(), '6');
  await act(async () => { await held.shift()!.release(); });
  await flush();
  check('3. The reload did not overwrite the unsaved form value (still 6)', Boolean(form()) && target().value === '6', target().value);
  e = await save();
  check('3. Save -> PATCH exactly target 6', e.length === 1 && e[0].status === 200 && same(e[0].body, patchTo(6)), e);
  const after3 = await actRow();
  check('3. Persisted 6; untouched fields unchanged', after3.rhythmTargetPerWeek === 6 && untouched(after3), after3);
  await waitFor('row shows 6', () => /6 times a week/.test(rowEl()?.textContent ?? ''));

  // ---- 4. A new editing session starts from the latest row ----
  await openEdit();
  check('4. New edit session uses the latest baseline (6)', target().value === '6', target().value);
  e = await save();
  check('4. Save without changes -> no request', e.length === 0, e);
  await waitFor('Edit back', () => Boolean(rowEl() && btn(rowEl()!, /^Edit$/)));
  await openEdit();
  await selectValue(target(), '1');
  e = await save();
  check('4. Intentional change 6 -> 1 -> PATCH exactly target 1; persisted 1; untouched fields unchanged', e.length === 1 && same(e[0].body, patchTo(1)) && (await actRow()).rhythmTargetPerWeek === 1 && untouched(await actRow()), { e, row: await actRow() });

  await h.unmount();
  await pool.query(`DELETE FROM "GoalActivity" WHERE "userId" = $1`, [user.id]);
  await pool.query(`DELETE FROM "Goal" WHERE "userId" = $1`, [user.id]);
  await pool.query(`DELETE FROM "SavedPerson" WHERE "ownerUserId" = $1`, [user.id]);
  console.log(allPassed ? `\nALL CI-DEBT-14 RHYTHM EDIT BASELINE CHECKS PASSED (${count})` : '\nSOME CI-DEBT-14 RHYTHM EDIT BASELINE CHECKS FAILED');
}

main()
  .catch((e) => { console.error(e); allPassed = false; })
  .finally(async () => { await pool.end(); await db.closeDbPool?.(); process.exit(allPassed ? 0 : 1); });
