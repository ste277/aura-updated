/**
 * AURA-MG-03-I1 (63014) -- the Moments screens: the real PeopleView in jsdom,
 * the real route handlers and a real disposable Postgres (0060 applied). Run
 * (CI: day-constructor-acceptance-db-tests):
 *
 *   DATABASE_URL="postgresql://..." npx ts-node --project tsconfig.jsdom-tests.json test/myMomentsUiDb.test.ts
 *
 * Covers: switch isolation (no Moments tab or request unless My Groups is
 * effective); empty state; New Moment with groups + people, the deduplicated
 * live preview and "Take out"; validation and double-tap protection; the
 * Moment page; frozen participants vs later group changes; Change people
 * (incl. kept history); person and group deletion shown as history; Edit;
 * Delete with confirmation; "Plan a Moment" from a group page; load errors.
 */
import { React, mount, click, typeInto, act } from './jsdomReactHarness';
import { Pool } from 'pg';

import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
// I2-R9: the components under test run inside a verified client session (Home's shell does this in the app).
verifyClientSessionForTests();
const db = require('../apps/web/lib/db');
const peopleRoute = require('../apps/web/app/api/people/route');
const personRoute = require('../apps/web/app/api/people/[personId]/route');
const upcomingRoute = require('../apps/web/app/api/people/occasions/upcoming/route');
const rhythmsRoute = require('../apps/web/app/api/people/[personId]/rhythms/route');
const groupsRoute = require('../apps/web/app/api/groups/route');
const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
const membersRoute = require('../apps/web/app/api/groups/[groupId]/members/route');
const momentsRoute = require('../apps/web/app/api/moments/route');
// AURA-ANDROID-REL-04 (#392 integration): Moment writes are bound to the verified account (boundFetch), so the
// screens run with a verified session answered by the real session route for the current token.
const sessionRoute = require('../apps/web/app/api/auth/session/route');
const accountSession = require('../apps/web/lib/accountSession');
const momentRoute = require('../apps/web/app/api/moments/[momentId]/route');
const participantsRoute = require('../apps/web/app/api/moments/[momentId]/participants/route');
const { PeopleView } = require('../apps/web/components/PeopleView');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 600)}` : ''}`);
  if (!condition) allPassed = false;
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = (t: string, v?: unknown[]) => pool.query(t, v);
let token = '';
const req = (body: unknown, url: string): any => ({
  cookies: { get: (n: string) => (n === TEST_SESSION_COOKIE && token ? { value: token } : undefined) },
  json: async () => { if (body === undefined) throw new SyntaxError('no body'); return body; },
  headers: new Headers(),
  nextUrl: new URL(`http://localhost${url}`),
});
const requests: string[] = [];
let failMomentsList = false;
let holdWrites: Promise<void> | null = null;
async function route(method: string, url: string, body?: unknown): Promise<Response> {
  const r = req(body, url);
  const path = url.split('?')[0];
  requests.push(`${method} ${path}`);
  let m: RegExpExecArray | null;
  if (method !== 'GET' && holdWrites) await holdWrites;
  if (path === '/api/auth/session') return sessionRoute.GET(r);
  if (path === '/api/people') return method === 'POST' ? peopleRoute.POST(r) : peopleRoute.GET(r);
  if (path === '/api/people/occasions/upcoming') return upcomingRoute.GET(r);
  if ((m = /^\/api\/people\/([^/]+)\/rhythms$/.exec(path))) return rhythmsRoute.GET(r, { params: { personId: m[1] } });
  if ((m = /^\/api\/people\/([^/]+)$/.exec(path))) return method === 'DELETE' ? personRoute.DELETE(r, { params: { personId: m[1] } }) : personRoute.GET(r, { params: { personId: m[1] } });
  if (path === '/api/groups') return method === 'POST' ? groupsRoute.POST(r) : groupsRoute.GET(r);
  if ((m = /^\/api\/groups\/([^/]+)\/members$/.exec(path))) return membersRoute.PUT(r, { params: { groupId: m[1] } });
  if ((m = /^\/api\/groups\/([^/]+)$/.exec(path))) { const p = { params: { groupId: m[1] } }; return method === 'DELETE' ? groupRoute.DELETE(r, p) : method === 'PATCH' ? groupRoute.PATCH(r, p) : groupRoute.GET(r, p); }
  if (path === '/api/moments') {
    if (method === 'GET' && failMomentsList) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    return method === 'POST' ? momentsRoute.POST(r) : momentsRoute.GET(r);
  }
  if ((m = /^\/api\/moments\/([^/]+)\/participants$/.exec(path))) return participantsRoute.PUT(r, { params: { momentId: m[1] } });
  if ((m = /^\/api\/moments\/([^/]+)$/.exec(path))) { const p = { params: { momentId: m[1] } }; return method === 'DELETE' ? momentRoute.DELETE(r, p) : method === 'PATCH' ? momentRoute.PATCH(r, p) : momentRoute.GET(r, p); }
  if (path === '/api/cities/custom') return new Response('[]', { status: 200 });
  throw new Error(`unrouted ${method} ${url}`);
}
(global as any).fetch = async (url: string, init: any = {}) => route(init.method ?? 'GET', url, init.body ? JSON.parse(init.body) : undefined);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
const settle = async () => { for (let i = 0; i < 10; i++) await flush(); };
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const btn = (root: HTMLElement, re: RegExp) => buttons(root).find((b) => re.test(b.textContent?.trim() ?? ''));
const text = (root: HTMLElement) => root.textContent ?? '';
const writes = () => requests.filter((r) => !r.startsWith('GET '));
const submit = async (form: HTMLFormElement) => { await act(async () => { form.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const back = (root: HTMLElement) => buttons(root).find((b) => b.getAttribute('aria-label') === 'Back')!;
const previewNames = (root: HTMLElement) => Array.from(root.querySelectorAll('[data-testid="preview-row"]')).map((e) => (e.textContent ?? '').split(' · ')[0].replace(/Take out$/, '').trim());
function setFlags(on: boolean, groupsOn = on) {
  const set = (k: string, v: boolean) => { if (v) process.env[k] = '1'; else delete process.env[k]; };
  set('AURA_MY_PEOPLE_ENABLED', on); set('NEXT_PUBLIC_AURA_MY_PEOPLE', on);
  set('AURA_MY_GROUPS_ENABLED', groupsOn); set('NEXT_PUBLIC_AURA_MY_GROUPS', groupsOn);
}
async function open() {
  const h = await mount(React.createElement(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));
  await settle();
  return { h, root: h.container as HTMLElement };
}
const tab = async (root: HTMLElement, name: string) => { const t = buttons(root).find((b) => b.getAttribute('role') === 'tab' && b.textContent?.trim() === name); if (t) { await click(t); await settle(); } return t; };
const labelOf = (b: HTMLElement) => Array.from(b.childNodes).filter((n) => !(n instanceof (window as any).HTMLElement && (n as HTMLElement).getAttribute('aria-hidden'))).map((n) => n.textContent ?? '').join('').trim();
const chip = (root: HTMLElement, re: RegExp) => buttons(root).find((b) => b.getAttribute('aria-pressed') !== null && re.test(labelOf(b)));
const personOption = (root: HTMLElement, name: string) => (Array.from(root.querySelectorAll('[data-testid="moment-person-option"]')) as HTMLElement[]).find((o) => (o.textContent ?? '').trim() === name)?.querySelector('input') as HTMLInputElement;

async function main() {
  const tag = `mg3ui-${Date.now()}`;
  const user = await db.upsertUserByEmail({ email: `${tag}@mg3.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  token = await createTestSessionToken(user.id, user.email);
  setFlags(true);
  const mk = async (name: string) => (await (await route('POST', '/api/people', { name })).json()).id as string;
  const amma = await mk('Amma'); const appa = await mk('Appa'); const ravi = await mk('Ravi'); const priya = await mk('Priya'); await mk('Meera');
  const family = (await (await route('POST', '/api/groups', { name: 'Family', kind: 'FAMILY', memberIds: [amma, appa, ravi] })).json()).id;
  const friends = (await (await route('POST', '/api/groups', { name: 'Friends', kind: 'FRIENDS', memberIds: [ravi, priya] })).json()).id;
  const momentRows = async () => (await q(`SELECT id, title FROM "PlannedMoment" WHERE "ownerUserId" = $1 ORDER BY "createdAt"`, [user.id])).rows;
  const names = async (mid: string) => (await q(`SELECT "displayNameSnapshot" n, "savedPersonId" s FROM "PlannedMomentPerson" WHERE "plannedMomentId" = $1 ORDER BY 1`, [mid])).rows;

  // 1. switch isolation
  for (const [label, on, g] of [['My Groups off', true, false], ['everything off', false, false]] as const) {
    setFlags(on, g);
    requests.length = 0;
    const { h, root } = await open();
    check(`1. ${label}: no Moments tab and no /api/moments request`, !buttons(root).some((b) => b.getAttribute('role') === 'tab' && /Moments/.test(b.textContent ?? '')) && !requests.some((r) => r.includes('/api/moments')), requests);
    await h.unmount();
  }
  setFlags(true);

  // 2. empty state, create with dedup preview
  let { h, root } = await open();
  check('2a. People | Groups | Moments; Moments shows the empty state with + New Moment', !!(await tab(root, 'Moments')) && /Plan something together/.test(text(root)) && !!btn(root, /^\+ New Moment$/));
  await click(btn(root, /^\+ New Moment$/)!); await settle();
  const form = () => root.querySelector('[data-testid="moment-form"]') as HTMLFormElement;
  requests.length = 0;
  await submit(form());
  check('2b. saving an empty form says what is missing and sends nothing', /Give the Moment a name\./.test(text(root)) && writes().length === 0);
  await typeInto(root.querySelector('#moment-title') as HTMLInputElement, '  Sunday   dinner ');
  await submit(form());
  check('2c. a name but no people -> "Add at least one person", nothing sent', /Add at least one person to the Moment\./.test(text(root)) && writes().length === 0);
  await click(chip(root, /^Family Dinner$/)!);
  await click(chip(root, /^Family \(3\)$/)!); await settle();
  await click(chip(root, /^Friends \(2\)$/)!); await settle();
  await act(async () => { personOption(root, 'Ravi').click(); }); await settle();
  check('2d. Family + Friends + Ravi chosen -> preview shows 4 people, Ravi once', JSON.stringify(previewNames(root)) === '["Amma","Appa","Priya","Ravi"]' && /Who.s in \(4\)/.test(text(root)), previewNames(root));
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Appa out')!); await settle();
  check('2e. "Take out" Appa (came via Family) -> 3 people', JSON.stringify(previewNames(root)) === '["Amma","Priya","Ravi"]');
  await typeInto(root.querySelector('#moment-person-search') as HTMLInputElement, 'mee');
  check('2f. people search filters the list', (Array.from(root.querySelectorAll('[data-testid="moment-person-option"]')) as HTMLElement[]).map((o) => o.textContent?.trim()).join(',') === 'Meera');
  await act(async () => { personOption(root, 'Meera').click(); }); await settle();
  let release!: () => void;
  holdWrites = new Promise<void>((r) => { release = r; });
  requests.length = 0;
  await act(async () => { form().dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); form().dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
  release(); holdWrites = null;
  await settle();
  const rows = await momentRows();
  check('2g. double tap creates exactly ONE Moment; saved = the preview (Amma, Meera, Priya, Ravi), not Appa', writes().filter((w) => w === 'POST /api/moments').length === 1 && rows.length === 1 && rows[0].title === 'Sunday dinner'
    && JSON.stringify((await names(rows[0].id)).map((r: any) => r.n)) === '["Amma","Meera","Priya","Ravi"]', { w: writes(), rows });
  check('2h. after saving, the Moment page opens: title, Family Dinner, 4 people, "Planned with Family, Friends"', /Sunday dinner/.test(text(root)) && /Family Dinner · 4 people/.test(text(root)) && /Planned with/.test(root.querySelector('[data-testid="moment-groups"]')?.textContent ?? '') && Array.from(root.querySelectorAll('[data-testid="moment-participant"]')).length === 4);
  const mid = rows[0].id;
  await h.unmount();

  // 3. frozen vs explicit update
  await route('PUT', `/api/groups/${family}/members`, { memberIds: [amma, appa, ravi, priya] });
  ({ h, root } = await open());
  await tab(root, 'Moments');
  check('3a. list row: "with Family, Friends · 4 people" (frozen: Family growing changed nothing)', /with Family, Friends · 4 people/.test(root.querySelector('[data-testid="moment-row"]')?.textContent ?? ''));
  await click(root.querySelector('[data-testid="moment-row"]') as HTMLElement); await settle();
  await click(btn(root, /^Change people$/)!); await settle();
  check('3b. Change people starts from the frozen list plus current group members (Appa now shown via Family, before saving)', JSON.stringify(previewNames(root)) === '["Amma","Appa","Meera","Priya","Ravi"]', previewNames(root));
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Meera out')!); await settle();
  requests.length = 0;
  await click(btn(root, /^Save people$/)!); await settle();
  check('3c. Save people: one PUT; Moment now Amma, Appa, Priya, Ravi', JSON.stringify(writes()) === JSON.stringify([`PUT /api/moments/${mid}/participants`]) && JSON.stringify((await names(mid)).map((r: any) => r.n)) === '["Amma","Appa","Priya","Ravi"]' && /Saved\./.test(text(root)));
  await h.unmount();

  // 4. deletion shown as history
  await route('DELETE', `/api/people/${priya}`);
  await route('DELETE', `/api/groups/${friends}`);
  ({ h, root } = await open());
  await tab(root, 'Moments');
  await click(root.querySelector('[data-testid="moment-row"]') as HTMLElement); await settle();
  const parts = Array.from(root.querySelectorAll('[data-testid="moment-participant"]')).map((e) => e.textContent ?? '');
  check('4a. Priya (deleted from My People) stays as "Priya · removed from My People"; Friends shows "(removed group)"', parts.some((t) => /^Priya · removed from My People$/.test(t.trim())) && /Friends \(removed group\)/.test(root.querySelector('[data-testid="moment-groups"]')?.textContent ?? ''), parts);
  await click(btn(root, /^Change people$/)!); await settle();
  check('4b. Change people keeps history visible and removable (Priya marked removed; Friends as removed group)', previewNames(root).includes('Priya') && /removed from My People/.test(root.querySelector('[data-testid="participant-preview"]')?.textContent ?? '') && !!chip(root, /^Friends \(removed group\) ✕$/));
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Priya out')!); await settle();
  await click(btn(root, /^Save people$/)!); await settle();
  check('4c. taking history out and saving drops it', !(await names(mid)).some((r: any) => r.n === 'Priya'));
  // 5. edit + delete
  await click(btn(root, /^Edit$/)!); await settle();
  requests.length = 0;
  await submit(form());
  check('5a. saving an unchanged Edit sends nothing', writes().length === 0);
  await click(btn(root, /^Edit$/)!); await settle();
  await typeInto(root.querySelector('#moment-title') as HTMLInputElement, 'Sunday lunch');
  {
    const ta = root.querySelector('#moment-description') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor((window as any).HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => { setter.call(ta, "At Amma's"); ta.dispatchEvent(new (window as any).Event('input', { bubbles: true })); });
  }
  await click(chip(root, /^Family Dinner$/)!);
  await submit(form());
  const row = (await q(`SELECT title, description, "activityId" FROM "PlannedMoment" WHERE id = $1`, [mid])).rows[0];
  check('5b. Edit: title + description changed, activity cleared (one PATCH)', row.title === 'Sunday lunch' && row.description === 'At Amma\'s' && row.activityId === null && /At Amma/.test(root.querySelector('[data-testid="moment-description"]')?.textContent ?? ''), row);
  await click(btn(root, /^Delete Moment →$/)!); await settle();
  check('5c. Delete asks first; people and groups stay', /Delete Sunday lunch\? The people and groups in it stay in My People\./.test(root.querySelector('[data-testid="moment-delete-confirm"]')?.textContent ?? ''));
  await click(btn(root, /^Yes, delete Moment$/)!); await settle();
  check('5d. Yes deletes it and returns to the empty Moments list; people untouched', (await momentRows()).length === 0 && /Plan something together/.test(text(root)) && (await q(`SELECT count(*)::int n FROM "SavedPerson" WHERE "ownerUserId" = $1`, [user.id])).rows[0].n === 4);
  await h.unmount();

  // 6. plan from a group page
  ({ h, root } = await open());
  await tab(root, 'Groups');
  await click(Array.from(root.querySelectorAll('[data-testid="group-row"]')).find((e) => /Family/.test(e.textContent ?? '')) as HTMLElement); await settle();
  await click(btn(root, /^Plan a Moment with Family$/)!); await settle();
  check('6a. "Plan a Moment with Family" opens New Moment with Family selected and its members previewed; Back says Group', chip(root, /^Family \(3\)$/)?.getAttribute('aria-pressed') === 'true' && JSON.stringify(previewNames(root)) === '["Amma","Appa","Ravi"]' && /Group$/.test(back(root).textContent?.trim() ?? ''), previewNames(root));
  await click(back(root)); await settle();
  check('6b. Back returns to the group page, nothing saved', !!btn(root, /^Plan a Moment with Family$/) && (await momentRows()).length === 0);
  await h.unmount();

  // 7. list load error
  failMomentsList = true;
  ({ h, root } = await open());
  await tab(root, 'Moments');
  check('7a. a failing Moments list shows a calm error and Try again', /Could not load your Moments/.test(text(root)) && !!btn(root, /^Try again$/));
  failMomentsList = false;
  await click(btn(root, /^Try again$/)!); await settle();
  check('7b. Try again recovers', /Plan something together/.test(text(root)));
  await h.unmount();

  // 8. R2 (63017) F1: a valid group named exactly "chosen" through the REAL picker, routes and DB.
  {
    const meera = (await q(`SELECT id FROM "SavedPerson" WHERE "ownerUserId" = $1 AND name = 'Meera'`, [user.id])).rows[0].id;
    const chosenRes = await route('POST', '/api/groups', { name: 'chosen', kind: 'FRIENDS', memberIds: [amma, meera] });
    check('8a. "chosen" is a valid group name (created, not reserved)', chosenRes.status === 201, chosenRes.status);
    ({ h, root } = await open());
    await tab(root, 'Moments');
    await click(btn(root, /^\+ New Moment$/)!); await settle();
    await typeInto(root.querySelector('#moment-title') as HTMLInputElement, 'Chosen group test');
    await click(chip(root, /^chosen \(2\)$/)!); await settle();
    check('8b. selecting group "chosen" -> preview Amma, Meera (both labelled via the group)', JSON.stringify(previewNames(root)) === '["Amma","Meera"]', previewNames(root));
    await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Meera out')!); await settle();
    check('8c. Take out Meera (only via group "chosen") -> preview Amma only, "Who\'s in (1)"', JSON.stringify(previewNames(root)) === '["Amma"]' && /Who.s in \(1\)/.test(text(root)), previewNames(root));
    requests.length = 0;
    await submit(root.querySelector('[data-testid="moment-form"]') as HTMLFormElement);
    const cm = (await q(`SELECT id FROM "PlannedMoment" WHERE "ownerUserId" = $1 AND title = 'Chosen group test'`, [user.id])).rows[0]?.id;
    check('8d. saved Moment = Amma only, planned with group "chosen" (Meera NOT persisted)', !!cm && JSON.stringify((await names(cm)).map((r: any) => r.n)) === '["Amma"]'
      && JSON.stringify((await q(`SELECT "groupNameSnapshot" n FROM "PlannedMomentGroup" WHERE "plannedMomentId" = $1`, [cm])).rows.map((r: any) => r.n)) === '["chosen"]', { cm, w: writes() });
    // Change people: add Ravi individually, take Amma (via "chosen") out -> PUT persists Ravi only.
    await click(btn(root, /^Change people$/)!); await settle();
    await act(async () => { personOption(root, 'Ravi').click(); }); await settle();
    await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Amma out')!); await settle();
    // Meera is a current member of "chosen", so Change people offers her again (via the group).
    const takeMeera = buttons(root).find((b) => b.getAttribute('aria-label') === 'Take Meera out');
    check('8e0. Change people re-offers Meera via the live group "chosen"', !!takeMeera);
    if (takeMeera) { await click(takeMeera); await settle(); }
    check('8e. Change people: Take out Amma and Meera (via "chosen") -> preview Ravi only', JSON.stringify(previewNames(root)) === '["Ravi"]', previewNames(root));
    requests.length = 0;
    await click(btn(root, /^Save people$/)!); await settle();
    check('8f. Save people: one PUT; persisted participants = Ravi only', JSON.stringify(writes()) === JSON.stringify([`PUT /api/moments/${cm}/participants`]) && JSON.stringify((await names(cm)).map((r: any) => r.n)) === '["Ravi"]', { w: writes(), n: await names(cm) });
    await h.unmount();
  }

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL MG-03 MOMENTS UI DB CHECKS PASSED' : 'SOME MG-03 MOMENTS UI DB CHECKS FAILED');
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => { await pool.end().catch(() => {}); process.exit(allPassed ? 0 : 1); });
