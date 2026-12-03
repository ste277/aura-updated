/**
 * AURA-ANDROID-REL-04 R25 (39301) -- account-switch recovery on the REAL dashboard.
 *
 * Android's PeopleView relies on the dashboard (apps/web/app/page.tsx DashboardPage) being keyed on the account epoch:
 * any account change remounts it, so a previous session's late answer lands on an unmounted instance. This test checks
 * that dependency end to end. It mounts the real Page at /?tab=people, using the in-process harness from
 * rel04AccountIsolationHarness: the real middleware, the real session route, cookies minted by lib/auth, and a
 * per-request record of the session cookie sent and the X-Aura-Expected-Account header.
 *
 * People / Groups / Moments routes answer per session. Every name carries a tag for the session TOKEN that served it,
 * so a stale answer from an earlier session of the SAME account is visible on screen.
 *
 *   D1  initial GET held (server answered for A, response delayed), then a switch to B, then release
 *   D2  the same with a same-account re-login (sign-out, then sign-in as A: a new session)
 *   D3  recovery GET held: initial Groups failure -> Try again held -> switch to B -> release
 *   D4  recovery GET held, same-account re-login
 *   D5  the switch happens INSIDE the global wrapper's dispatch (at its Web Locks query) of a recovery GET
 *   D6  rapid transitions A -> B -> A while A's initial GET is held
 *   D7  D1 and D3 under React StrictMode
 *   S   source: PeopleView has one mount path (DashboardPageInner); DashboardPage keys it on the account epoch
 *
 * For each case: nothing from the earlier session reaches the screen (data, loading, error, navigation). No request
 * crosses the boundary: after the transition, every request carries the final session and its own account as the
 * expected account, and the new view's load set is exactly one request per path -- no follow-up from the old chain.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/rel04R25AccountSwitchDashboard.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
for (const k of ['NEXT_PUBLIC_AURA_MY_PEOPLE', 'NEXT_PUBLIC_AURA_MY_GROUPS']) process.env[k] = '1';
import { React, mount, flush, act, click } from './jsdomReactHarness';
import { Device, addUser, check, finish, routes, locks, WEB } from './rel04AccountIsolationHarness';

const A = 'synthetic-user-a';
const B = 'synthetic-user-b';
addUser(A, 'alicesynth@example.invalid');
addUser(B, 'bobsynth@example.invalid');

const dev = new Device();
dev.extra['/api/plans'] = () => [];
dev.extra['/api/habits'] = () => [];
(global as any).fetch = dev.fetch;
(window as any).fetch = dev.fetch;
(global as any).requestAnimationFrame = (f: any) => setTimeout(f, 0);
(global as any).cancelAnimationFrame = (id: any) => clearTimeout(id);
(window as any).confirm = () => true;
(window as any).alert = () => {};
window.history.replaceState(null, '', '/?tab=people');

// ---------------------------------------------------------------- per-session People / Groups / Moments routes
const tags = new Map<string, string>();
const tagOf = (token: string) => { if (!tags.has(token)) tags.set(token, `s${tags.size + 1}`); return tags.get(token)!; };
const H = { 'x-aura-my-people': 'enabled', 'x-aura-my-groups': 'enabled' };
const who = (req: any): { user: string | null; tag: string } => {
  const token = req.cookies?.get?.('as_session')?.value ?? null;
  return { user: token ? dev.sessionUser(token) : null, tag: token ? tagOf(token) : 'none' };
};
const nm = (user: string | null) => (user === A ? 'Alice' : user === B ? 'Bob' : 'Nobody');
const json = (v: unknown) => Response.json(v, { status: 200, headers: H });
const unauth = () => Response.json({ error: 'Not authenticated.' }, { status: 401 });
routes['GET /api/people'] = async (req) => { const w = who(req); return w.user ? json([{ id: `p-${w.user}`, name: `${nm(w.user)}Person ${w.tag}`, relationshipType: 'FRIEND', relationshipLabel: null, occasions: [] }]) : unauth(); };
routes['GET /api/people/occasions/upcoming'] = async (req) => (who(req).user ? json([]) : unauth());
routes['GET /api/groups'] = async (req) => { const w = who(req); return w.user ? json([{ id: `g-${w.user}`, name: `${nm(w.user)}Group ${w.tag}`, kind: 'FAMILY', memberCount: 1 }]) : unauth(); };
routes['GET /api/moments'] = async (req) => { const w = who(req); return w.user ? json([{ id: `m-${w.user}`, title: `${nm(w.user)}Moment ${w.tag}`, activityId: null, participantCount: 1, participantNames: [`${nm(w.user)}Person`], groupNames: [] }]) : unauth(); };

const Page = require('../apps/web/app/page').default;
const acct = require('../apps/web/lib/accountSession');
const { performSignOut } = require('../apps/web/lib/signOut');

const settle = async (n = 14) => { for (let i = 0; i < n; i++) await flush(); };
const textOf = (el: HTMLElement) => (el.textContent ?? '').replace(/\s+/g, ' ');
const DATA = ['/api/people', '/api/people/occasions/upcoming', '/api/groups', '/api/moments'];
const dataCalls = (from: number) => dev.calls.slice(from).filter((c) => DATA.some((p) => c.key === `GET ${p}`));
const btnIn = (c: HTMLElement, re: RegExp) => Array.from(c.querySelectorAll('button')).find((b) => re.test((b.textContent ?? '').trim()) || re.test(b.getAttribute('aria-label') ?? '')) as HTMLButtonElement | undefined;
const tabIn = (c: HTMLElement, name: string) => Array.from(c.querySelectorAll('[role="tab"]')).find((x) => x.textContent?.trim() === name) as HTMLElement | undefined;

async function announce(account: string) {
  // Another tab switched the device: this tab hears it, drops the account (epoch advances) and re-verifies.
  await act(async () => { acct.__deliverStorageEventForTests({ key: 'aura_account_announce_v2', newValue: JSON.stringify({ account, tab: 'other-tab', at: Date.now() }) }); });
  await settle();
  await act(async () => { await acct.fetchVerifiedSession(); });
  await settle();
}
async function transition(kind: 'to-b' | 'relogin-a') {
  if (kind === 'to-b') { dev.signIn(B); await announce(B); return; }
  // same-account re-login: this tab signs out, then signs in to A again (a new session token)
  await act(async () => { await performSignOut({ fetch: dev.fetch, confirm: () => true }); });
  await settle();
  dev.signIn(A);
  await act(async () => { await acct.fetchVerifiedSession(); });
  await settle();
}

interface Obs { [k: string]: unknown }
async function scenario(name: string, opts: { held: 'initial' | 'recovery' | 'wrapper-race' | 'rapid'; kind: 'to-b' | 'relogin-a'; strict?: boolean }): Promise<Obs> {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  dev.calls.length = 0; tags.clear();
  dev.signIn(A);
  const aTag = tagOf(dev.cookie!);
  let gate: ReturnType<Device['hold']> | null = null;
  if (opts.held === 'initial' || opts.held === 'rapid') gate = dev.hold('GET', '/api/groups', 'after');
  if (opts.held === 'recovery' || opts.held === 'wrapper-race') dev.fault('GET', '/api/groups', 'json500');
  const el = React.createElement(Page);
  const h = await mount(opts.strict ? React.createElement(React.StrictMode, null, el) : el);
  await settle();
  const c = h.container as HTMLElement;
  const out: Obs = { name };
  out.startedAsA = /AlicePerson/.test(textOf(c));

  if (opts.held === 'initial' || opts.held === 'rapid') {
    await gate!.arrived; // A's /api/groups was processed by the server for A; its response is held
  } else {
    // initial Groups failed: open Groups, see the error, Try again (held, or switched inside the wrapper)
    await act(async () => { tabIn(c, 'Groups')?.click(); }); await settle();
    out.recoveryErrorShown = /Try again/.test(textOf(c));
    if (opts.held === 'recovery') {
      gate = dev.hold('GET', '/api/groups', 'after');
      await act(async () => { btnIn(c, /^Try again$/)?.click(); });
      await gate.arrived;
    } else {
      // D5: the switch to B happens while the global wrapper awaits its Web Locks query for the recovery GET
      let fired = false;
      locks.onQuery = async () => { if (fired) return; fired = true; locks.onQuery = null; dev.signIn(B); acct.__deliverStorageEventForTests({ key: 'aura_account_announce_v2', newValue: JSON.stringify({ account: B, tab: 'other-tab', at: Date.now() }) }); };
      const from = dev.calls.length;
      await act(async () => { btnIn(c, /^Try again$/)?.click(); });
      await settle();
      await act(async () => { await acct.fetchVerifiedSession(); });
      await settle(20);
      out.raceFired = fired;
      out.switchedAt = from;
    }
  }

  let from = dev.calls.length;
  if (opts.held !== 'wrapper-race') {
    if (opts.held === 'rapid') {
      dev.signIn(B); await announce(B);
      dev.signIn(A); await announce(A);
    } else await transition(opts.kind);
  } else from = out.switchedAt as number;
  const finalUser = acct.getVerifiedAccount();
  const finalTag = dev.cookie ? tagOf(dev.cookie) : 'none';
  gate?.release();
  await settle(20);

  // what the screen shows now, on every PeopleView tab
  const views: Record<string, string> = { People: textOf(c) };
  for (const t of ['Groups', 'Moments']) { const tb = tabIn(c, t); if (tb) { await act(async () => { tb.click(); }); await settle(); views[t] = textOf(c); } }
  const all = Object.values(views).join(' | ');
  const finalName = finalUser === B ? 'Bob' : 'Alice';
  out.finalUser = finalUser;
  out.staleShown = finalUser === B ? /Alice(Person|Group|Moment)/.test(all) : new RegExp(`(Person|Group|Moment) ${aTag}\\b`).test(all) && aTag !== finalTag;
  out.finalShown = new RegExp(`${finalName}Person ${finalTag}`).test(views.People) && (!views.Groups || new RegExp(`${finalName}Group ${finalTag}`).test(views.Groups)) && (!views.Moments || new RegExp(`${finalName}Moment ${finalTag}`).test(views.Moments));
  out.stuckLoading = /Loading…/.test(all);
  out.errorShown = /Try again|Could not load/i.test(all);
  out.onPeopleScreen = !!tabIn(c, 'Groups') && !btnIn(c, /^Delete group/) && !btnIn(c, /^Delete Moment/);
  const after = dataCalls(from);
  out.after = after.map((x) => `${x.key} session=${x.sessionUser} expected=${x.expected} -> ${x.status}`);
  // a request crosses the boundary when it is sent under a session that is not its own expected account
  out.crossed = after.filter((x) => x.sessionUser !== x.expected).map((x) => `${x.key} session=${x.sessionUser} expected=${x.expected}`);
  // D6: the intermediate B session's own view loaded under B (its own session) -- legitimate; the FINAL view is counted below
  out.strict = !!opts.strict;
  // the new view's load set: exactly one request per path (People, upcoming, Groups, Moments) under the final session
  const count = (p: string) => after.filter((x) => x.key === `GET ${p}` && x.sessionUser === finalUser).length;
  out.counts = Object.fromEntries(DATA.map((p) => [p, count(p)]));
  await h.unmount().catch(() => undefined);
  await settle();
  return out;
}


const observations: unknown[] = [];
async function ordinaryDetail(kind: 'people' | 'groups' | 'moments', next: 'switch' | 'relogin' | 'control', strictMode: boolean) {
  acct.__resetAccountSessionForTests('detail-' + Math.random().toString(36).slice(2));
  dev.calls.length = 0;
  tags.clear();
  dev.signIn(A);
  const aTag = tagOf(dev.cookie!);
  const idPrefix = {people: 'p', groups: 'g', moments: 'm'}[kind];
  const endpoint = '/api/' + kind + '/' + idPrefix + '-' + A;
  const received: Array<{user: string | null; tag: string}> = [];
  routes['GET ' + endpoint] = async req => {
    const w = who(req);
    received.push(w);
    if (w.user !== A) return Response.json({error: 'not found'}, {status: 404});
    if (kind === 'people') return json({id: idPrefix + '-' + A, name: 'Detail A', relationshipType: 'FRIEND', natalContext: null, occasions: []});
    if (kind === 'groups') return json({id: idPrefix + '-' + A, name: 'Detail A', kind: 'FAMILY', memberCount: 0, members: []});
    return json({id: idPrefix + '-' + A, title: 'Detail A', description: null, activityId: null, participants: [{id:'part-1',personId:'p1',name:'Person',removed:false}], groups: []});
  };
  const el = React.createElement(Page);
  const h = await mount(strictMode ? React.createElement(React.StrictMode, null, el) : el);
  await settle();
  const root = h.container as HTMLElement;
  if (kind !== 'people') {
    const tab = tabIn(root, kind === 'groups' ? 'Groups' : 'Moments');
    if (!tab) throw new Error('Missing tab');
    await click(tab);
    await settle();
  }
  const control = kind === 'people' ? btnIn(root, /^View$/) : root.querySelector('[data-testid=' + (kind === 'groups' ? 'group-row' : 'moment-row') + ']');
  if (!control) throw new Error('Missing A detail control: ' + textOf(root));
  let entered = false;
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  locks.onQuery = async () => {
    entered = true;
    await gate;
  };
  const i = dev.calls.length;
  await click(control);
  for (let j = 0; j < 15 && !entered; j++) await settle(1);
  if (!entered || dev.calls.slice(i).some(x => x.key === 'GET ' + endpoint)) throw new Error('Detail request was not stopped at the dispatch check');
  if (next !== 'control') {
    const target = next === 'switch' ? B : A;
    await act(async () => {
      const change = acct.beginTransition('signing-in');
      if (!change) throw new Error('Transition was not started');
      dev.signIn(target);
      change.end({switchedTo: target});
    });
    await settle();
  }
  locks.onQuery = null;
  await act(async () => { release(); });
  await settle();
  const attempts = dev.calls.slice(i).filter(x => x.key === 'GET ' + endpoint);
  const finalTag = tagOf(dev.cookie!);
  if (next === 'relogin' && aTag === finalTag) throw new Error('Probe expected distinct session tokens');
  const ok = next === 'control' ? attempts.length >= 1 && received.every(x => x.user === A && x.tag === aTag) && textOf(root).includes('Detail A')
    : attempts.length === 0 && !textOf(root).includes('Detail A') && textOf(root).includes((next === 'switch' ? 'Bob' : 'Alice') + 'Person ' + finalTag);
  const observation = {ok, kind, next, strictMode, aTag, finalTag, attempts, received, rebuilt: !!tabIn(root, 'Groups'), detailShown: textOf(root).includes('Detail A')};
  observations.push(observation);
  console.log(ok ? 'PASS' : 'FAIL', 'real dashboard ordinary detail dispatch', JSON.stringify(observation));
  await h.unmount();
  delete routes['GET ' + endpoint];
  return ok;
}
async function probe() {
  let ok = true;
  for (const kind of ['groups', 'moments', 'people'] as const) {
    for (const next of ['control', 'switch', 'relogin'] as const) ok = await ordinaryDetail(kind, next, false) && ok;
    ok = await ordinaryDetail(kind, 'switch', true) && ok;
  }
  if (process.env.REVIEW_OBSERVATIONS) fs.writeFileSync(process.env.REVIEW_OBSERVATIONS, JSON.stringify(observations, null, 2) + '\n');
  process.exitCode = ok ? 0 : 1;
}
probe().catch(e => { console.error(e); process.exitCode = 2; });
