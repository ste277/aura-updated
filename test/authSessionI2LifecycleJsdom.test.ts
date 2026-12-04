/**
 * AURA-AUTH-SESSION-01-I2 -- Groups / Moments lifecycle (Android R24 findings, checked on AUTH), on the
 * real PeopleView inside a SessionOperationProvider with a scripted fetch double.
 *
 *   40717 rule -- after a CONFIRMED late write: an immediate read-only refresh only while PeopleView is
 *   mounted and the destination list is the ACTIVE view (bound to the originating session); otherwise
 *   the list is marked stale and loads fresh when the user returns. Never reopens an abandoned editor,
 *   never overrides the chosen tab or navigation.
 *   L1, L2 write completes after Back onto its (active) list: refreshed now, nothing reopened
 *   L3, L4 write completes after Back + another tab chosen: no refresh now, tab kept; fresh load on return
 *   L5     participants write completes after Back onto the Moments list: refreshed now, no view effect
 *   L10    PeopleView unmounted while the write is pending: no request at all after it completes
 *   L11    user opened another screen: no refresh now; fresh load when the list is revisited
 *   L6     StrictMode effect replay: the abandoned first load never cascades or applies
 *   L7     StrictMode replay with the abandoned load answering LAST: its result is never applied
 *   40719  each list loads ONLY itself: a Groups refresh never requests the (inactive) Moments list and
 *          vice versa -- after a write onto the active list, on return to a stale list, and on Try again;
 *          the initial load still loads both once. Moments previews: exactly min(3, participantCount).
 *   40721  initial-load recovery: per-list never-loaded / loading / loaded / empty / failed / out-of-date;
 *          a never-loaded list loads itself on first visit; no endless "Loading..." without a live
 *          request; no duplicates on tab changes or StrictMode; Try again loads only its own list
 *          (R1-R8, exact request counts and visible states)
 *   L8     malformed collection refresh (Moments / Groups lists, incl. non-NFC text): a load failure,
 *          never a render crash
 *   L9     unreadable / session-fenced collection bodies: handled, never an unhandled rejection
 *   all    no unhandled promise rejection and no render error anywhere in the run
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
    console.log(`FAIL ${label}${detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}
const unhandled: unknown[] = [];
process.on('unhandledRejection', (r) => { unhandled.push(r); });
const renderErrors: unknown[] = [];
window.addEventListener('error', (e) => { renderErrors.push((e as ErrorEvent).error); e.preventDefault(); });
const quiet = console.error;
console.error = () => {}; // React logs caught render errors; they are counted via the window error event.

const tick = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };
const reply = (status: number, body: unknown, headers: Record<string, string> = {}, unreadable = false) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => { if (unreadable) throw new SyntaxError('Unexpected token <'); return body; } }) as unknown as Response;

const PEOPLE = [{ id: 'p1', name: 'Asha', relationshipType: 'FRIEND', relationshipLabel: 'Friend' }, { id: 'p2', name: 'Ben', relationshipType: 'FRIEND', relationshipLabel: 'Friend' }];
const MOMENT = { id: 'm1', title: 'Dinner', description: null, activityId: null, participants: [{ id: 'mp1', personId: 'p1', name: 'Asha', removed: false }], groups: [] };
const GROUP = { id: 'g1', name: 'Family', kind: 'FAMILY', memberCount: 1, members: [{ id: 'p1', name: 'Asha', relationshipType: 'FRIEND' }] };
const MOMENT_ITEM = { id: 'm1', title: 'Dinner', activityId: null, participantCount: 1, participantNames: ['Asha'], groupNames: [] };
const GROUP_ITEM = { id: 'g1', name: 'Family', kind: 'FAMILY', memberCount: 1 };

interface Options {
  strict?: boolean;
  momentsList?: () => Response;
  groupsList?: (store: SessionStore) => Response;
  people?: (call: number) => unknown;
  hold?: RegExp;
}
interface Ctl {
  c: HTMLElement;
  log: string[];
  store: SessionStore;
  release(): void;
  unmount(): Promise<void>;
}

async function scenario(name: string, opts: Options, drive: (ctl: Ctl) => Promise<void>) {
  const store = new SessionStore();
  store.confirmSignedIn();
  const log: string[] = [];
  let held: Array<() => void> = [];
  let peopleCalls = 0;
  const fetchDouble = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(input).split('?')[0];
    log.push(`${method} ${path}`);
    let peopleCall = 0;
    if (path === '/api/people') peopleCall = ++peopleCalls;
    const answer = (): Response => {
      if (path === '/api/people') return reply(200, opts.people ? opts.people(peopleCall) : PEOPLE, { 'x-aura-my-people': 'enabled' });
      if (path === '/api/people/occasions/upcoming') return reply(200, []);
      if (path === '/api/groups' && method === 'GET') return opts.groupsList ? opts.groupsList(store) : reply(200, [GROUP_ITEM], { 'x-aura-my-groups': 'enabled' });
      if (path === '/api/groups' && method === 'POST') return reply(201, { ...GROUP, id: 'g2', name: 'Club', memberCount: 0, members: [] });
      if (path === '/api/moments' && method === 'GET') return opts.momentsList ? opts.momentsList() : reply(200, [MOMENT_ITEM]);
      if (path === '/api/moments' && method === 'POST') return reply(201, { ...MOMENT, id: 'm2', title: 'New one' });
      if (path === '/api/moments/m1/participants') return reply(200, { ...MOMENT, participants: [...MOMENT.participants] });
      if (path === '/api/moments/m1') return method === 'DELETE' ? reply(200, { ok: true }) : reply(200, MOMENT);
      if (path === '/api/groups/g1') return method === 'DELETE' ? reply(200, { ok: true }) : reply(200, GROUP);
      return reply(404, { error: 'unrouted' });
    };
    if (opts.hold && opts.hold.test(`${method} ${path}${path === '/api/people' ? `#${peopleCall}` : ''}`)) return new Promise<Response>((r) => held.push(() => r(answer())));
    return answer();
  }) as unknown as typeof fetch;
  const tree = h(SessionOperationProvider, { operation: createSessionOperation(store, createTransport(store, fetchDouble)) }, h(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));
  const a = await mount(opts.strict ? h(React.StrictMode, null, tree) : tree);
  await settle();
  const before = { u: unhandled.length, r: renderErrors.length };
  let unmounted = false;
  try {
    await drive({ c: a.container as HTMLElement, log, store, release: () => { const r = held; held = []; r.forEach((f) => f()); }, unmount: async () => { unmounted = true; await a.unmount(); } });
  } catch (err) {
    check(false, `${name}: scenario ran`, (err as Error).message);
  }
  await settle();
  check(unhandled.length === before.u, `${name}: no unhandled promise rejection`, unhandled.slice(before.u).map(String));
  check(renderErrors.length === before.r, `${name}: no render error`, renderErrors.slice(before.r).map(String));
  if (!unmounted) await a.unmount();
}

const btn = (c: HTMLElement, re: RegExp) => Array.from(c.querySelectorAll('button')).find((b) => re.test((b.textContent ?? '').trim()) || re.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement | undefined;
async function press(c: HTMLElement, re: RegExp) {
  const b = btn(c, re);
  if (!b) throw new Error(`no button ${re}: ${(c.textContent ?? '').slice(0, 160)}`);
  await act(async () => { b.click(); });
  await settle();
}
const tabSelected = (c: HTMLElement, name: string) => btn(c, new RegExp(`^${name}$`))?.getAttribute('aria-selected') === 'true';
const onScreen = (c: HTMLElement) =>
  c.querySelector('[data-testid=moment-form]') ? 'moment-form'
    : c.querySelector('[data-testid=group-form]') ? 'group-form'
      : btn(c, /Delete Moment/) ? 'moment-detail'
        : btn(c, /Delete group/) ? 'group-detail'
          : /Loading…/.test(c.textContent ?? '') && !btn(c, /^Moments$/) ? 'loading-detail'
            : 'list';
async function typeInto(el: HTMLInputElement, v: string) {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => { set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const submitForm = (c: HTMLElement) => act(async () => { c.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
const openRow = async (c: HTMLElement, testid: string) => { await act(async () => { (c.querySelector(`[data-testid=${testid}]`) as HTMLElement).click(); }); await settle(); };
const since = (log: string[], from: number) => log.slice(from);

async function main() {
  await scenario('L1 Moment create completes after Back', { hold: /^POST \/api\/moments$/ }, async ({ c, log, release }) => {
    await press(c, /^Moments$/);
    await press(c, /New Moment/);
    await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'New one');
    await act(async () => { (c.querySelector('[data-testid=moment-person-option] input') as HTMLInputElement).click(); });
    await submitForm(c);
    await settle();
    await press(c, /^Back$/);
    const mark = log.length;
    release();
    await settle();
    const after = since(log, mark);
    check(onScreen(c) === 'list' && tabSelected(c, 'Moments'), 'L1: still on the Moments list (no late navigation)', onScreen(c));
    check(!after.some((l) => l === 'GET /api/moments/m2'), 'L1: the new Moment is not opened', after);
    check(after.includes('GET /api/moments'), 'L1: the Moments collection is reconciled', after);
    check(after.filter((l) => l.startsWith('GET ')).join(',') === 'GET /api/moments', '40719 L1: only the active Moments list is requested (no Groups request)', after);
  });

  await scenario('L2 Group create completes after Back', { hold: /^POST \/api\/groups$/ }, async ({ c, log, release }) => {
    await press(c, /^Groups$/);
    await press(c, /New group/);
    await typeInto(c.querySelector('#group-name') as HTMLInputElement, 'Club');
    await submitForm(c);
    await settle();
    await press(c, /^Back$/);
    const mark = log.length;
    release();
    await settle();
    const after = since(log, mark);
    check(onScreen(c) === 'list' && tabSelected(c, 'Groups'), 'L2: still on the Groups list (no late navigation)', onScreen(c));
    check(!after.includes('GET /api/groups/g2'), 'L2: the new group is not opened', after);
    check(after.includes('GET /api/groups'), 'L2: the Groups collection is reconciled', after);
    check(after.filter((l) => l.startsWith('GET ')).join(',') === 'GET /api/groups', '40719 L2: only the active Groups list is requested (no Moments request)', after);
  });

  await scenario('L3 Moment delete completes after Back + another tab', { hold: /^DELETE / }, async ({ c, log, release }) => {
    await press(c, /^Moments$/);
    await openRow(c, 'moment-row');
    await press(c, /Delete Moment/);
    await press(c, /Yes, delete Moment/);
    await press(c, /^Back$/);
    await press(c, /^Groups$/);
    const mark = log.length;
    release();
    await settle();
    check(tabSelected(c, 'Groups') && onScreen(c) === 'list', 'L3: the chosen Groups tab stays (no late navigation)');
    check(!since(log, mark).includes('GET /api/moments'), 'L3: no immediate refresh of the inactive Moments list', since(log, mark));
    const back = log.length;
    await press(c, /^Moments$/);
    check(since(log, back).filter((l) => l === 'GET /api/moments').length === 1, 'L3: one fresh load when the Moments list is revisited', since(log, back));
    check(since(log, back).join(',') === 'GET /api/moments', '40719 L3: returning to the stale Moments list requests only Moments', since(log, back));
  });

  await scenario('L4 Group delete completes after Back + another tab', { hold: /^DELETE / }, async ({ c, log, release }) => {
    await press(c, /^Groups$/);
    await openRow(c, 'group-row');
    await press(c, /Delete group/);
    await press(c, /Yes, delete group/);
    await press(c, /^Back$/);
    await press(c, /^Moments$/);
    const mark = log.length;
    release();
    await settle();
    check(tabSelected(c, 'Moments') && onScreen(c) === 'list', 'L4: the chosen Moments tab stays (no late navigation)');
    check(!since(log, mark).includes('GET /api/groups'), 'L4: no immediate refresh of the inactive Groups list', since(log, mark));
    const back = log.length;
    await press(c, /^Groups$/);
    check(since(log, back).filter((l) => l === 'GET /api/groups').length === 1, 'L4: one fresh load when the Groups list is revisited', since(log, back));
    check(since(log, back).join(',') === 'GET /api/groups', '40719 L4: returning to the stale Groups list requests only Groups (no Moments cascade)', since(log, back));
  });

  await scenario('L5 participants write completes after Back', { hold: /^PUT / }, async ({ c, log, release }) => {
    await press(c, /^Moments$/);
    await openRow(c, 'moment-row');
    await press(c, /Change people/);
    const ben = Array.from(c.querySelectorAll('[data-testid=moment-person-option]')).find((l) => (l.textContent ?? '').includes('Ben'))?.querySelector('input') as HTMLInputElement;
    await act(async () => { ben.click(); });
    await settle();
    await press(c, /Save people/);
    check(log.includes('PUT /api/moments/m1/participants'), 'L5: the participants write was sent');
    await press(c, /^Back$/);
    const mark = log.length;
    release();
    await settle();
    check(onScreen(c) === 'list' && tabSelected(c, 'Moments'), 'L5: still on the Moments list', onScreen(c));
    check(!/Saved\./.test(c.textContent ?? ''), 'L5: no late "Saved." notice');
    check(since(log, mark).includes('GET /api/moments'), 'L5: the active Moments list is refreshed', since(log, mark));
  });

  await scenario('L10 PeopleView unmounted while a write is pending', { hold: /^POST \/api\/moments$/ }, async ({ c, log, release, unmount }) => {
    await press(c, /^Moments$/);
    await press(c, /New Moment/);
    await typeInto(c.querySelector('#moment-title') as HTMLInputElement, 'New one');
    await act(async () => { (c.querySelector('[data-testid=moment-person-option] input') as HTMLInputElement).click(); });
    await submitForm(c);
    await settle();
    await unmount();
    const mark = log.length;
    release();
    await settle();
    check(since(log, mark).length === 0, 'L10: no request of any kind after PeopleView unmounted', since(log, mark));
  });

  await scenario('L11 another screen opened while a write is pending', { hold: /^DELETE / }, async ({ c, log, release }) => {
    await press(c, /^Moments$/);
    await openRow(c, 'moment-row');
    await press(c, /Delete Moment/);
    await press(c, /Yes, delete Moment/);
    await press(c, /^Back$/);
    await press(c, /^Groups$/);
    await openRow(c, 'group-row');
    const mark = log.length;
    release();
    await settle();
    check(onScreen(c) === 'group-detail', 'L11: the opened group stays open (no late navigation)', onScreen(c));
    check(!since(log, mark).includes('GET /api/moments'), 'L11: no refresh while the Moments list is not shown', since(log, mark));
    await press(c, /^Back$/);
    await press(c, /^Moments$/);
    check(since(log, mark).filter((l) => l === 'GET /api/moments').length === 1, 'L11: one fresh load on returning to the Moments list', since(log, mark));
  });

  await scenario('L6 StrictMode initial load', { strict: true }, async ({ c, log }) => {
    const count = (p: string) => log.filter((l) => l === `GET ${p}`).length;
    check(count('/api/people/occasions/upcoming') === 1 && count('/api/groups') === 1 && count('/api/moments') === 1,
      'L6: the abandoned first load never cascades (one dependent load each)', log);
    await press(c, /^Moments$/);
    check(/Dinner/.test(c.textContent ?? ''), 'L6: the collection is shown');
  });

  await scenario('L7 StrictMode replay, abandoned load answers last', {
    strict: true,
    hold: /^GET \/api\/people#1$/,
    people: (n) => (n === 1 ? [{ ...PEOPLE[0], id: 'pOld', name: 'Abandoned Answer' }] : PEOPLE),
  }, async ({ c, release }) => {
    check(/Asha/.test(c.textContent ?? ''), 'L7: the live load applied');
    release();
    await settle();
    check(!/Abandoned Answer/.test(c.textContent ?? '') && /Asha/.test(c.textContent ?? ''), 'L7: the abandoned load is never applied');
  });

  const momentsCases: Array<[string, unknown]> = [
    ['null entry', [null]],
    ['not an array', { x: 1 }],
    ['title wrong type', [{ ...MOMENT_ITEM, title: 5 }]],
    ['title not NFC', [{ ...MOMENT_ITEM, title: 'Café' }]],
    ['names not an array', [{ ...MOMENT_ITEM, participantNames: null }]],
    ['more than 3 names', [{ ...MOMENT_ITEM, participantCount: 4, participantNames: ['A', 'B', 'C', 'D'] }]],
    ['count 1, no preview', [{ ...MOMENT_ITEM, participantCount: 1, participantNames: [] }]],
    ['count 2, one preview', [{ ...MOMENT_ITEM, participantCount: 2, participantNames: ['A'] }]],
    ['count 3, two previews', [{ ...MOMENT_ITEM, participantCount: 3, participantNames: ['A', 'B'] }]],
    ['count 5, two previews', [{ ...MOMENT_ITEM, participantCount: 5, participantNames: ['A', 'B'] }]],
    ['count 0, one preview', [{ ...MOMENT_ITEM, participantCount: 0, participantNames: ['A'] }]],
    ['count 1, two previews', [{ ...MOMENT_ITEM, participantCount: 1, participantNames: ['A', 'B'] }]],
    ['negative count', [{ ...MOMENT_ITEM, participantCount: -1, participantNames: [] }]],
    ['duplicate ids', [MOMENT_ITEM, MOMENT_ITEM]],
  ];
  for (const [label, list] of momentsCases) {
    await scenario(`L8 malformed Moments list (${label})`, { momentsList: () => reply(200, list) }, async ({ c }) => {
      await press(c, /^Moments$/);
      check(/Could not load your Moments/.test(c.textContent ?? ''), `L8 Moments (${label}): load failure shown`, (c.textContent ?? '').slice(0, 200));
    });
  }
  const groupsCases: Array<[string, unknown]> = [
    ['null entry', [null]],
    ['unsupported kind', [{ ...GROUP_ITEM, kind: 'NOPE' }]],
    ['name not NFC', [{ ...GROUP_ITEM, name: 'Café' }]],
    ['negative count', [{ ...GROUP_ITEM, memberCount: -1 }]],
  ];
  for (const [label, list] of groupsCases) {
    await scenario(`L8 malformed Groups list (${label})`, { groupsList: () => reply(200, list, { 'x-aura-my-groups': 'enabled' }) }, async ({ c }) => {
      await press(c, /^Groups$/);
      check(/Could not load your groups/.test(c.textContent ?? ''), `L8 Groups (${label}): load failure shown`, (c.textContent ?? '').slice(0, 200));
    });
  }
  await scenario('40719 valid preview counts 0, 1, 2, 3 and >3 render', {
    momentsList: () => reply(200, [
      { ...MOMENT_ITEM, id: 'c0', title: 'Zero', participantCount: 0, participantNames: [] },
      { ...MOMENT_ITEM, id: 'c1', title: 'One', participantCount: 1, participantNames: ['A'] },
      { ...MOMENT_ITEM, id: 'c2', title: 'Two', participantCount: 2, participantNames: ['A', 'B'] },
      { ...MOMENT_ITEM, id: 'c3', title: 'Three', participantCount: 3, participantNames: ['A', 'B', 'C'] },
      { ...MOMENT_ITEM, id: 'c7', title: 'Seven', participantCount: 7, participantNames: ['A', 'B', 'C'] },
    ]),
  }, async ({ c }) => {
    await press(c, /^Moments$/);
    const t = c.textContent ?? '';
    check(['Zero', 'One', 'Two', 'Three', 'Seven'].every((x) => t.includes(x)) && !/Could not load/.test(t), '40719: counts 0/1/2/3/7 with exactly min(3, count) previews render', t.slice(0, 200));
  });

  await scenario('40719 Groups Try again reloads only Groups', {
    groupsList: (() => { let n = 0; return () => (++n === 1 ? reply(500, { error: 'x' }) : reply(200, [GROUP_ITEM], { 'x-aura-my-groups': 'enabled' })); })(),
  }, async ({ c, log }) => {
    await press(c, /^Groups$/);
    const mark = log.length;
    await press(c, /Try again/);
    check(since(log, mark).join(',') === 'GET /api/groups', '40719: Groups Try again requests only Groups', since(log, mark));
    check(/Family/.test(c.textContent ?? ''), '40719: Groups list shown after retry');
  });

  // ---------------- 40721 initial-load recovery ----------------
  const gets = (log: string[], from: number) => since(log, from).filter((l) => l.startsWith('GET '));
  const text = (c: HTMLElement) => c.textContent ?? '';
  const seq = (...answers: Array<() => Response>) => { let i = 0; return () => answers[Math.min(i++, answers.length - 1)](); };
  const groupsOk = () => reply(200, [GROUP_ITEM], { 'x-aura-my-groups': 'enabled' });
  const groupsFail = () => reply(500, { error: 'boom' });
  const momentsOk = () => reply(200, [MOMENT_ITEM]);
  const momentsFail = () => reply(500, { error: 'boom' });

  await scenario('R1 initial Groups failure -> Groups retry -> first Moments visit', { groupsList: seq(groupsFail, groupsOk) }, async ({ c, log }) => {
    check(log.filter((l) => l === 'GET /api/moments').length === 0, 'R1: no Moments request while Groups failed');
    await press(c, /^Groups$/);
    check(/Could not load your groups/.test(text(c)) && !!btn(c, /Try again/) && !/Loading…/.test(text(c)), 'R1: Groups shows its failure with Try again (not Loading)');
    let mark = log.length;
    await press(c, /Try again/);
    check(gets(log, mark).join(',') === 'GET /api/groups', 'R1: Groups retry requests only Groups', gets(log, mark));
    check(/Family/.test(text(c)), 'R1: Groups recovered');
    mark = log.length;
    await press(c, /^Moments$/);
    check(gets(log, mark).join(',') === 'GET /api/moments', 'R1: the first Moments visit starts its own (single) load', gets(log, mark));
    check(/Dinner/.test(text(c)) && !/Loading…/.test(text(c)), 'R1: Moments renders (not stuck on Loading)', text(c).slice(0, 160));
    mark = log.length;
    await press(c, /^Groups$/);
    await press(c, /^Moments$/);
    check(gets(log, mark).length === 0, 'R1: revisiting loaded lists requests nothing', gets(log, mark));
  });

  await scenario('R2 repeated Groups retry failures then recovery', { groupsList: seq(groupsFail, groupsFail, groupsFail, groupsOk) }, async ({ c, log }) => {
    await press(c, /^Groups$/);
    for (const attempt of [1, 2]) {
      const mark = log.length;
      await press(c, /Try again/);
      check(gets(log, mark).join(',') === 'GET /api/groups', `R2: retry ${attempt} requests only Groups, once`, gets(log, mark));
      check(/Could not load your groups/.test(text(c)) && !/Loading…/.test(text(c)), `R2: retry ${attempt} failure shown (not Loading)`);
    }
    let mark = log.length;
    await press(c, /Try again/);
    check(gets(log, mark).join(',') === 'GET /api/groups' && /Family/.test(text(c)), 'R2: third retry recovers Groups with one request');
    mark = log.length;
    await press(c, /^Moments$/);
    check(gets(log, mark).join(',') === 'GET /api/moments' && /Dinner/.test(text(c)), 'R2: then the first Moments visit loads Moments once', gets(log, mark));
  });

  await scenario('R3 initial Moments failure -> Moments retry', { momentsList: seq(momentsFail, momentsOk) }, async ({ c, log }) => {
    check(log.filter((l) => l === 'GET /api/moments').length === 1, 'R3: one initial Moments request');
    let mark = log.length;
    await press(c, /^Moments$/);
    check(gets(log, mark).length === 0 && /Could not load your Moments/.test(text(c)) && !!btn(c, /Try again/), 'R3: a failed list shows its error and Try again; activation does not auto-reload', gets(log, mark));
    mark = log.length;
    await press(c, /Try again/);
    check(gets(log, mark).join(',') === 'GET /api/moments' && /Dinner/.test(text(c)), 'R3: Moments retry requests only Moments and recovers', gets(log, mark));
  });

  await scenario('R4 tab changes while the initial Moments request is pending', { hold: /^GET \/api\/moments$/ }, async ({ c, log, release }) => {
    const mark = log.length;
    await press(c, /^Moments$/);
    check(/Loading…/.test(text(c)), 'R4: Moments shows Loading while its request is live');
    await press(c, /^Groups$/);
    await press(c, /^Moments$/);
    await press(c, /^People$/);
    await press(c, /^Moments$/);
    check(gets(log, mark).length === 0, 'R4: no duplicate requests while the initial load is in flight', gets(log, mark));
    release();
    await settle();
    check(/Dinner/.test(text(c)) && !/Loading…/.test(text(c)), 'R4: the in-flight load completes and renders');
    check(log.filter((l) => l === 'GET /api/moments').length === 1 && log.filter((l) => l === 'GET /api/groups').length === 1, 'R4: exactly one request per list in total', log);
  });

  await scenario('R5 successfully loaded empty lists', {
    groupsList: () => reply(200, [], { 'x-aura-my-groups': 'enabled' }),
    momentsList: () => reply(200, []),
  }, async ({ c, log }) => {
    const mark = log.length;
    await press(c, /^Groups$/);
    const groupsEmpty = !/Loading…/.test(text(c)) && !/Could not load/.test(text(c));
    await press(c, /^Moments$/);
    const momentsEmpty = /Plan something together/.test(text(c));
    await press(c, /^Groups$/);
    await press(c, /^Moments$/);
    check(groupsEmpty && momentsEmpty, 'R5: empty lists show their empty states (not Loading)');
    check(gets(log, mark).length === 0, 'R5: loaded empty lists are not reloaded on visits', gets(log, mark));
  });

  await scenario('R6 StrictMode initialization and recovery', { strict: true, groupsList: seq(groupsFail, groupsOk) }, async ({ c, log }) => {
    check(log.filter((l) => l === 'GET /api/moments').length === 0, 'R6: StrictMode initial Groups failure -> no Moments request');
    await press(c, /^Groups$/);
    let mark = log.length;
    await press(c, /Try again/);
    check(gets(log, mark).join(',') === 'GET /api/groups' && /Family/.test(text(c)), 'R6: StrictMode Groups retry -> one request, recovered', gets(log, mark));
    mark = log.length;
    await press(c, /^Moments$/);
    check(gets(log, mark).join(',') === 'GET /api/moments' && /Dinner/.test(text(c)), 'R6: StrictMode first Moments visit -> one request, rendered', gets(log, mark));
  });

  await scenario('R7 account switch during Groups recovery', { groupsList: seq(groupsFail, groupsOk), hold: /^GET \/api\/groups$/ }, async ({ c, log, release, store }) => {
    release(); // let the initial (failing) Groups answer through
    await settle();
    await press(c, /^Groups$/);
    await press(c, /Try again/);
    const before = text(c);
    const mark = log.length;
    await act(async () => { store.confirmSignedOut(); store.confirmSignedIn(); });
    release();
    await settle();
    check(gets(log, mark).length === 0, 'R7: nothing requested from the old session after the switch', gets(log, mark));
    check(text(c) === before && !/Family/.test(text(c)), 'R7: the recovery answer is withheld from the replaced session');
  });

  await scenario('R8 unmount during Groups recovery', { groupsList: seq(groupsFail, groupsOk), hold: /^GET \/api\/groups$/ }, async ({ c, log, release, unmount }) => {
    release();
    await settle();
    await press(c, /^Groups$/);
    await press(c, /Try again/);
    await unmount();
    const mark = log.length;
    release();
    await settle();
    check(since(log, mark).length === 0, 'R8: no request of any kind after unmount during recovery', since(log, mark));
  });

  await scenario('L8 valid NFC collections render', {
    momentsList: () => reply(200, [{ ...MOMENT_ITEM, title: 'Café' }]),
    groupsList: () => reply(200, [{ ...GROUP_ITEM, name: 'Café club' }], { 'x-aura-my-groups': 'enabled' }),
  }, async ({ c }) => {
    await press(c, /^Moments$/);
    check(/Café/.test(c.textContent ?? '') && !/Could not load/.test(c.textContent ?? ''), 'L8: NFC Moments list renders');
    await press(c, /^Groups$/);
    check(/Café club/.test(c.textContent ?? '') && !/Could not load/.test(c.textContent ?? ''), 'L8: NFC Groups list renders');
  });

  await scenario('L9 unreadable Groups list body', { groupsList: () => reply(200, null, { 'x-aura-my-groups': 'enabled' }, true) }, async ({ c }) => {
    await press(c, /^Groups$/);
    check(/Could not load your groups/.test(c.textContent ?? ''), 'L9: unreadable Groups body is a load failure');
  });
  await scenario('L9 unreadable Moments list body', { momentsList: () => reply(200, null, {}, true) }, async ({ c }) => {
    await press(c, /^Moments$/);
    check(/Could not load your Moments/.test(c.textContent ?? ''), 'L9: unreadable Moments body is a load failure');
  });
  // Session ends while the Groups list body is being read: the transport fences the body read
  // (SessionOutcomeUnconfirmedError) -- handled, withheld, never an unhandled rejection.
  let fenced = false;
  await scenario('L9 session ends during the Groups list body read', {
    groupsList: (store) => ({ ok: true, status: 200, headers: new Headers({ 'x-aura-my-groups': 'enabled' }), json: () => new Promise((r) => { setTimeout(() => { fenced = true; store.confirmSignedOut(); r([GROUP_ITEM]); }, 5); }) }) as unknown as Response,
  }, async ({ c, store }) => {
    check(fenced && store.lifecycle === 'signed_out', 'L9: the session ended during the body read');
    check(!/Family/.test(c.textContent ?? ''), 'L9: the fenced list is withheld');
  });

  console.error = quiet;
  console.log(`Groups/Moments lifecycle: ${passed} passed, ${failures} failed (unhandled rejections: ${unhandled.length}, render errors: ${renderErrors.length})`);
  if (failures || unhandled.length || renderErrors.length) process.exitCode = 1;
}
main().catch((err) => { console.log(err); process.exitCode = 1; });
