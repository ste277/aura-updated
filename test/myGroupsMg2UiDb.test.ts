/**
 * AURA-MG-02-I1 (63009) -- My Groups screens: the real PeopleView in jsdom,
 * the real MG-1 route handlers and a real disposable Postgres (0059 applied).
 * Run (CI: day-constructor-acceptance-db-tests):
 *
 *   DATABASE_URL="postgresql://..." npx ts-node --project tsconfig.jsdom-tests.json test/myGroupsMg2UiDb.test.ts
 *
 * Covers: switch isolation (no request and no UI unless the public flag, the
 * Groups server switch AND My People are all on); empty, loading and error
 * states; create / rename / change kind / delete with confirmation;
 * membership through the picker with search, per-person removal, empty
 * groups; group memberships on a person's page; duplicate-name, invalid-name
 * and capacity messages; double-tap protection; ownership (only the owner's
 * groups and people appear).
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
// AURA-ANDROID-REL-04 (#392 integration): My Groups writes are bound to the verified account (boundFetch), so the
// screens run with a verified session answered by the real session route for the current token.
const sessionRoute = require('../apps/web/app/api/auth/session/route');
const accountSession = require('../apps/web/lib/accountSession');
const verifyAccount = () => accountSession.fetchVerifiedSession();
const groupRoute = require('../apps/web/app/api/groups/[groupId]/route');
const membersRoute = require('../apps/web/app/api/groups/[groupId]/members/route');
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
let failGroupsList = false;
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
  if (path === '/api/groups') {
    if (method === 'GET' && failGroupsList) return new Response(JSON.stringify({ error: 'boom' }), { status: 500 });
    return method === 'POST' ? groupsRoute.POST(r) : groupsRoute.GET(r);
  }
  if ((m = /^\/api\/groups\/([^/]+)\/members$/.exec(path))) return membersRoute.PUT(r, { params: { groupId: m[1] } });
  if ((m = /^\/api\/groups\/([^/]+)$/.exec(path))) {
    const p = { params: { groupId: m[1] } };
    return method === 'PATCH' ? groupRoute.PATCH(r, p) : method === 'DELETE' ? groupRoute.DELETE(r, p) : groupRoute.GET(r, p);
  }
  if (path === '/api/cities/custom') return new Response('[]', { status: 200 });
  throw new Error(`unrouted ${method} ${url}`);
}
// AURA-ANDROID-REL-04 (#392; AUTH #407 write-outcome contract): a write rejection is shown as the route's message
// only when the route ATTESTS it (X-Aura-Write-Outcome: not-applied); until AUTH's route changes converge, these routes
// do not attest, so the client reports it as UNCONFIRMED. The duplicate-name checks follow the route's own answer.
let lastWriteAttested = false;
(global as any).fetch = async (url: string, init: any = {}) => {
  const res = await route(init.method ?? 'GET', url, init.body ? JSON.parse(init.body) : undefined);
  if (String(init.method ?? 'GET').toUpperCase() !== 'GET') lastWriteAttested = res.headers?.get?.('X-Aura-Write-Outcome') === 'not-applied';
  return res;
};
const DUPLICATE = /You already have a group with this name\./;
const UNCONFIRMED = /Aura couldn't confirm whether this was saved\. Check before trying again\./;
/** The duplicate rejection as the client must show it: the route's message when attested, otherwise UNCONFIRMED. */
const duplicateShown = (t: string) => (lastWriteAttested ? DUPLICATE.test(t) : UNCONFIRMED.test(t) && !/Nothing was changed/.test(t));
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 25)); });
const settle = async () => { for (let i = 0; i < 8; i++) await flush(); };
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const btn = (root: HTMLElement, re: RegExp) => buttons(root).find((b) => re.test(b.textContent?.trim() ?? ''));
const text = (root: HTMLElement) => root.textContent ?? '';
const submit = async (form: HTMLFormElement) => { await act(async () => { form.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const writes = () => requests.filter((r) => !r.startsWith('GET '));
const groupRequests = () => requests.filter((r) => r.includes('/api/groups'));

function setFlags(f: { people: boolean; peoplePublic?: boolean; groups: boolean; groupsPublic: boolean }) {
  const set = (k: string, on: boolean) => { if (on) process.env[k] = '1'; else delete process.env[k]; };
  set('AURA_MY_PEOPLE_ENABLED', f.people);
  set('NEXT_PUBLIC_AURA_MY_PEOPLE', f.peoplePublic ?? f.people);
  set('AURA_MY_GROUPS_ENABLED', f.groups);
  set('NEXT_PUBLIC_AURA_MY_GROUPS', f.groupsPublic);
}
const ALL_ON = { people: true, groups: true, groupsPublic: true };

async function open() {
  const h = await mount(React.createElement(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));
  await settle();
  return { h, root: h.container as HTMLElement };
}
async function openGroupsTab(root: HTMLElement) {
  const tab = buttons(root).find((b) => b.getAttribute('role') === 'tab' && b.textContent?.trim() === 'Groups');
  if (tab) { await click(tab); await settle(); }
  return tab;
}

async function main() {
  const tag = `mg2ui-${Date.now()}`;
  const user = await db.upsertUserByEmail({ email: `${tag}@mg2.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const other = await db.upsertUserByEmail({ email: `${tag}-o@mg2.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  const otherToken = await createTestSessionToken(other.id, other.email);
  token = await createTestSessionToken(user.id, user.email);
  const groupRows = async (uid = user.id) => (await q(`SELECT id, name, kind FROM "PeopleGroup" WHERE "ownerUserId" = $1 ORDER BY name`, [uid])).rows;
  const memberNames = async (gid: string) => (await q(`SELECT p.name FROM "PeopleGroupMember" m JOIN "SavedPerson" p ON p.id = m."savedPersonId" WHERE m."groupId" = $1 ORDER BY p.name`, [gid])).rows.map((r: any) => r.name);

  setFlags(ALL_ON);
  const mk = async (name: string, relationshipLabel?: string) => (await (await route('POST', '/api/people', { name, ...(relationshipLabel ? { relationshipLabel } : {}) })).json()).id as string;
  const ravi = await mk('Ravi', 'best friend');
  const priya = await mk('Priya');
  const amma = await mk('அம்மா', 'Amma');
  // Another account's person and group must never appear.
  token = otherToken;
  const stranger = await mk('Stranger');
  await route('POST', '/api/groups', { name: 'Their group', memberIds: [stranger] });
  token = await createTestSessionToken(user.id, user.email);

  // ============ 1. switch isolation ============
  for (const [label, flags] of [
    ['public Groups flag off (server on)', { people: true, groups: true, groupsPublic: false }],
    ['Groups server switch off (public on)', { people: true, groups: false, groupsPublic: true }],
    ['My People off on the server (Groups on)', { people: false, peoplePublic: true, groups: true, groupsPublic: true }],
    ['everything off', { people: false, groups: false, groupsPublic: false }],
  ] as const) {
    setFlags(flags);
    requests.length = 0;
    const { h, root } = await open();
    const tabs = buttons(root).filter((b) => b.getAttribute('role') === 'tab');
    const listedOnly = flags.groupsPublic === false || flags.people === false ? groupRequests().length === 0 : true;
    check(`1. ${label}: no Groups tab, no groups UI${flags.groupsPublic === false || flags.people === false ? ', and no /api/groups request at all' : ''}`,
      tabs.length === 0 && !/New group|Groups/.test(text(root).replace(/My People|People/g, '')) && listedOnly, { tabs: tabs.length, groupRequests: groupRequests() });
    if (flags.people) {
      const view = buttons(root).find((b) => b.textContent?.trim() === 'View' && b.closest('div')?.parentElement?.textContent?.includes('Ravi'))!;
      await click(view); await settle();
      check(`1. ${label}: person page has no Groups section`, !root.querySelector('[data-testid="person-groups"]'));
    }
    await h.unmount();
  }

  // ============ 2. empty state, create, validation, double tap ============
  setFlags(ALL_ON);
  requests.length = 0;
  let { h, root } = await open();
  const tab = await openGroupsTab(root);
  check('2a. all switches on: People | Groups control; Groups shows the empty state with + New group', !!tab && /Group the people you spend time with/.test(text(root)) && !!btn(root, /^\+ New group$/) && !/Their group/.test(text(root)), text(root).slice(0, 400));
  await click(btn(root, /^\+ New group$/)!); await settle();
  const form = () => root.querySelector('[data-testid="group-form"]') as HTMLFormElement;
  check('2b. the form offers Name and the four kinds; Other is preselected', !!form() && ['Family', 'Friends', 'Colleagues', 'Other'].every((k) => !!btn(form(), new RegExp(`${k}$`))) && btn(form(), /Other$/)?.getAttribute('aria-pressed') === 'true');
  requests.length = 0;
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, '‍');
  await submit(form());
  check('2c. an invisible-only name is refused in the form, with the server\'s wording, and nothing is sent', /at least one visible letter/.test(text(root)) && writes().length === 0, writes());
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, '  Cricket   friends ');
  await click(btn(form(), /Friends$/)!);
  // Double tap: hold the write so both submits happen while the first is in flight.
  let release!: () => void;
  holdWrites = new Promise<void>((r) => { release = r; });
  requests.length = 0;
  await act(async () => { form().dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); form().dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); });
  await flush();
  const savingShown = /Saving…/.test(text(root));
  release(); holdWrites = null;
  await settle();
  const g1 = await groupRows();
  check('2d. double tap creates exactly ONE group (one POST), showing Saving… meanwhile; the name is normalized', writes().filter((w) => w === 'POST /api/groups').length === 1 && g1.length === 1 && g1[0].name === 'Cricket friends' && g1[0].kind === 'FRIENDS' && savingShown, { writes: writes(), g1 });
  check('2e. after creating, the group page opens: name, kind, "No one yet", the empty-group message and Add people', /Cricket friends/.test(text(root)) && /Friends · No one yet/.test(text(root)) && !!root.querySelector('[data-testid="group-empty"]') && !!btn(root, /^Add people$/));

  // duplicate name (Unicode case variant)
  await click(btn(root, /^← ?Groups$/) ?? buttons(root).find((b) => b.getAttribute('aria-label') === 'Back')!); await settle();
  await click(btn(root, /^\+ New group$/)!); await settle();
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, 'CRICKET FRIENDS');
  requests.length = 0;
  await submit(form());
  check('2f. a duplicate name (any case) shows "You already have a group with this name." (attested; UNCONFIRMED until the routes attest) and creates nothing', duplicateShown(text(root)) && (await groupRows()).length === 1 && writes().length === 1);
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, 'Σίγμα');
  await submit(form());
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Back')!); await settle();
  await click(btn(root, /^\+ New group$/)!); await settle();
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, 'ςίγμα');
  await submit(form());
  check('2g. Greek final-sigma variant of an existing name is reported as a duplicate (DB Unicode folding; attested, else UNCONFIRMED) and creates nothing', duplicateShown(text(root)) && (await groupRows()).length === 2);
  await click(btn(form(), /^Cancel$/)!); await settle();
  const listRows = Array.from(root.querySelectorAll('[data-testid="group-row"]')).map((e) => e.textContent ?? '');
  check('2h. Cancel returns to the Groups list: each group shows name, kind and member count', listRows.length === 2 && listRows.some((r) => /Cricket friends/.test(r) && /Friends · No one yet/.test(r)) && listRows.some((r) => /Σίγμα/.test(r) && /Other · No one yet/.test(r)), listRows);
  await h.unmount();

  // ============ 3. membership: picker, search, save, remove ============
  ({ h, root } = await open());
  await openGroupsTab(root);
  await click(Array.from(root.querySelectorAll('[data-testid="group-row"]')).find((e) => /Cricket friends/.test(e.textContent ?? '')) as HTMLElement); await settle();
  await click(btn(root, /^Add people$/)!); await settle();
  const options = () => Array.from(root.querySelectorAll('[data-testid="member-option"]')) as HTMLElement[];
  check('3a. the picker lists only this account\'s people (with "what you call them"), none selected', options().length === 3 && !/Stranger/.test(text(root)) && /Ravi · best friend/.test(text(root)) && /0 selected/.test(text(root)));
  check('3b. Save is disabled until something changes', btn(root, /^Save$/)?.disabled === true);
  await typeInto(root.querySelector('#member-search') as HTMLInputElement, 'PRI');
  check('3c. search filters (case-insensitive)', options().length === 1 && /Priya/.test(options()[0].textContent ?? ''));
  await typeInto(root.querySelector('#member-search') as HTMLInputElement, 'amma');
  check('3d. search matches "what you call them" too (அம்மா via Amma)', options().length === 1 && /அம்மா/.test(options()[0].textContent ?? ''));
  await typeInto(root.querySelector('#member-search') as HTMLInputElement, 'zz');
  check('3e. no match shows a message', !!root.querySelector('[data-testid="member-search-empty"]'));
  await typeInto(root.querySelector('#member-search') as HTMLInputElement, '');
  for (const name of ['Ravi', 'Priya']) await click(options().find((o) => (o.textContent ?? '').startsWith(name))!.querySelector('input')!);
  await settle();
  requests.length = 0;
  await click(btn(root, /^Save$/)!); await settle();
  const cricket = (await groupRows()).find((g: any) => g.name === 'Cricket friends')!;
  const memberRows = () => Array.from(root.querySelectorAll('[data-testid="group-member"]')).map((e) => e.textContent ?? '');
  check('3f. Save sends one PUT; the group now has Priya and Ravi; the page shows them and the new count', JSON.stringify(writes()) === JSON.stringify([`PUT /api/groups/${cricket.id}/members`]) && JSON.stringify(await memberNames(cricket.id)) === '["Priya","Ravi"]' && memberRows().length === 2 && /Friends · 2 people/.test(text(root)) && /Saved\./.test(text(root)), { w: writes(), rows: memberRows() });
  requests.length = 0;
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Remove Priya from Cricket friends')!); await settle();
  check('3g. Remove takes one person out (one PUT), says so, and keeps Ravi', writes().length === 1 && JSON.stringify(await memberNames(cricket.id)) === '["Ravi"]' && /Priya was removed from Cricket friends\./.test(text(root)) && /1 person/.test(text(root)));

  // person page shows memberships; chip opens the group; back from a person opened in a group
  await click(btn(root, /^Ravi$/)!); await settle();
  const pg = root.querySelector('[data-testid="person-groups"]');
  check('3h. opening Ravi from the group shows his groups on his page (chip "Cricket friends"); Back says "Group"', !!pg && /Cricket friends/.test(pg.textContent ?? '') && /Group$/.test(buttons(root).find((b) => b.getAttribute('aria-label') === 'Back')!.textContent?.trim() ?? ''));
  await click(buttons(root).find((b) => b.getAttribute('aria-label') === 'Back')!); await settle();
  check('3i. Back returns to the group', /Cricket friends/.test(text(root)) && memberRows().length === 1);
  await h.unmount();
  ({ h, root } = await open());
  await click(buttons(root).find((b) => b.textContent?.trim() === 'View' && b.closest('div')?.parentElement?.textContent?.includes('Priya'))!); await settle();
  check('3j. a person in no group sees "isn\'t in a group yet"', /Priya isn.t in a group yet\./.test(root.querySelector('[data-testid="person-groups"]')?.textContent ?? ''));
  await h.unmount();

  // ============ 4. rename, change kind, no-op edit ============
  ({ h, root } = await open());
  await openGroupsTab(root);
  await click(Array.from(root.querySelectorAll('[data-testid="group-row"]')).find((e) => /Cricket friends/.test(e.textContent ?? '')) as HTMLElement); await settle();
  await click(btn(root, /^Edit$/)!); await settle();
  requests.length = 0;
  await submit(form());
  check('4a. saving an unchanged group sends nothing', writes().length === 0 && /Cricket friends/.test(text(root)));
  await click(btn(root, /^Edit$/)!); await settle();
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, 'Weekend cricket');
  await click(btn(form(), /Colleagues$/)!);
  requests.length = 0;
  await submit(form());
  const renamed = (await groupRows()).find((g: any) => g.id === cricket.id);
  check('4b. rename + change kind: one PATCH, saved, shown on the group page', writes().length === 1 && renamed.name === 'Weekend cricket' && renamed.kind === 'COLLEAGUES' && /Weekend cricket/.test(text(root)) && /Colleagues · 1 person/.test(text(root)));
  await click(btn(root, /^Edit$/)!); await settle();
  await typeInto(root.querySelector('#group-name') as HTMLInputElement, 'σίγμα');
  await submit(form());
  check('4c. renaming onto another group\'s name (case variant) shows the duplicate message (attested, else UNCONFIRMED) and changes nothing', duplicateShown(text(root)) && (await groupRows()).find((g: any) => g.id === cricket.id).name === 'Weekend cricket');
  await click(btn(form(), /^Cancel$/)!); await settle();

  // ============ 5. delete with confirmation ============
  await click(btn(root, /^Delete group →$/)!); await settle();
  const confirm = root.querySelector('[data-testid="group-delete-confirm"]')?.textContent ?? '';
  check('5a. delete asks first and says the people stay in My People', /Delete Weekend cricket\? The person in it stays in My People\. Only the group is removed/.test(confirm), confirm);
  requests.length = 0;
  await click(btn(root, /^Cancel$/)!); await settle();
  check('5b. Cancel deletes nothing', writes().length === 0 && (await groupRows()).some((g: any) => g.id === cricket.id));
  await click(btn(root, /^Delete group →$/)!); await settle();
  await click(btn(root, /^Yes, delete group$/)!); await settle();
  const peopleLeft = (await q(`SELECT name FROM "SavedPerson" WHERE "ownerUserId" = $1 ORDER BY name`, [user.id])).rows.map((r: any) => r.name);
  check('5c. Yes deletes the group only (people kept) and returns to the Groups list, which no longer shows it', !(await groupRows()).some((g: any) => g.id === cricket.id) && peopleLeft.length === 3 && Array.from(root.querySelectorAll('[data-testid="group-row"]')).length === 1 && !/Weekend cricket/.test(text(root)));
  await h.unmount();

  // ============ 6. capacity, error and empty-people states ============
  const sigma = (await groupRows()).find((g: any) => g.name === 'Σίγμα')!;
  const extra = await q(`INSERT INTO "SavedPerson" (id, "ownerUserId", name, "relationshipType", "updatedAt") SELECT gen_random_uuid()::text, $1, 'Bulk ' || lpad(i::text, 2, '0'), 'FRIEND', now() FROM generate_series(1, 49) i RETURNING id`, [user.id]);
  check('6-setup. 52 people in this account', extra.rowCount === 49);
  ({ h, root } = await open());
  await openGroupsTab(root);
  await click(Array.from(root.querySelectorAll('[data-testid="group-row"]')).find((e) => /Σίγμα/.test(e.textContent ?? '')) as HTMLElement); await settle();
  await click(btn(root, /^Add people$/)!); await settle();
  for (const o of options()) await act(async () => { (o.querySelector('input') as HTMLInputElement).click(); });
  await settle();
  const disabledCount = options().filter((o) => (o.querySelector('input') as HTMLInputElement).disabled).length;
  check('6a. the picker stops at 50 (the rest disabled) and says why', /50 selected · 50 is the most a group can have/.test(text(root)) && disabledCount === 2, { disabledCount });
  await click(btn(root, /^Save$/)!); await settle();
  check('6b. saving 50 members works', (await memberNames(sigma.id)).length === 50);
  await h.unmount();
  await q(`INSERT INTO "PeopleGroup" (id, "ownerUserId", name) SELECT gen_random_uuid()::text, $1, 'Seed ' || i FROM generate_series(1, 49) i`, [user.id]);
  ({ h, root } = await open());
  await openGroupsTab(root);
  check('6c. at 50 groups, + New group is disabled with an explanation', btn(root, /^\+ New group$/)?.disabled === true && /You have 50 groups, the most you can have/.test(text(root)));
  await h.unmount();
  failGroupsList = true;
  ({ h, root } = await open());
  await openGroupsTab(root);
  check('6d. if the groups list fails to load, Groups shows a calm error and Try again (People still works)', /Could not load your groups/.test(text(root)) && !!btn(root, /^Try again$/));
  failGroupsList = false;
  await click(btn(root, /^Try again$/)!); await settle();
  check('6e. Try again recovers', Array.from(root.querySelectorAll('[data-testid="group-row"]')).length === 50);
  await h.unmount();
  // A fresh account with no people: picker explains, offers to add someone.
  const lone = await db.upsertUserByEmail({ email: `${tag}-l@mg2.aura.local`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata' });
  token = await createTestSessionToken(lone.id, lone.email);
  await route('POST', '/api/groups', { name: 'Someday' });
  ({ h, root } = await open());
  await openGroupsTab(root);
  await click(root.querySelector('[data-testid="group-row"]') as HTMLElement); await settle();
  await click(btn(root, /^Add people$/)!); await settle();
  check('6f. with no one in My People, the picker says so and offers + Add person (no Save)', /No one in My People yet/.test(text(root)) && !!btn(root, /^\+ Add person$/) && !btn(root, /^Save$/));
  await h.unmount();

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL MG-02 MY GROUPS UI DB CHECKS PASSED' : 'SOME MG-02 MY GROUPS UI DB CHECKS FAILED');
}

main()
  .catch((err) => { console.error(err); allPassed = false; })
  .finally(async () => { await pool.end().catch(() => {}); process.exit(allPassed ? 0 : 1); });
