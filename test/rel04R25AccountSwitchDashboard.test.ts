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

const A = '4f62136c-30f9-478c-8318-3dbaffeb50b6' /* synthetic-user-a */;
const B = 'bd1e376c-c58e-421a-89b5-6874b55481ec' /* synthetic-user-b */;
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
  const token = req.cookies?.get?.('as_sid')?.value ?? null;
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

async function main() {
  // ---------------------------------------------------------------- S: the dependency, in source
  const page = fs.readFileSync(path.join(WEB, 'app', 'page.tsx'), 'utf8');
  const mounts = (await import('child_process')).execFileSync('git', ['grep', '-n', '<PeopleView\\b', '--', 'apps/web'], { encoding: 'utf8' }).trim().split('\n');
  check('S1 PeopleView has exactly one mount path: DashboardPageInner in apps/web/app/page.tsx', mounts.length === 1 && /^apps\/web\/app\/page\.tsx:/.test(mounts[0]));
  check('S2 DashboardPage keys DashboardPageInner on the account epoch (useSyncExternalStore(subscribeAccount, getAccountEpoch))', /export default function DashboardPage\(\) \{\s*const epoch = React\.useSyncExternalStore\(subscribeAccount, getAccountEpoch[^;]*;[\s\S]{0,120}return <DashboardPageInner key=\{epoch\} \/>;/.test(page));
  const sess = fs.readFileSync(path.join(WEB, 'lib', 'accountSession.ts'), 'utf8');
  const assigns = sess.split('\n').filter((l) => /state\.account = /.test(l)).map((l) => l.trim());
  check('S3 accountSession: the account changes only through bumpEpoch (epoch advances) or from UNKNOWN to its first verified value (no instance held another account), apart from the test-only reset', assigns.length === 3 && assigns.includes('state.account = nextAccount;') && assigns.includes('state.account = account;') && assigns.includes('state.account = undefined;') && /if \(prev === undefined\) \{\s*state\.account = account;/.test(sess));

  // ---------------------------------------------------------------- D1-D7
  const R: Obs[] = [];
  R.push(await scenario('D1 initial GET held, switch to B', { held: 'initial', kind: 'to-b' }));
  R.push(await scenario('D2 initial GET held, same-account re-login', { held: 'initial', kind: 'relogin-a' }));
  R.push(await scenario('D3 recovery GET held, switch to B', { held: 'recovery', kind: 'to-b' }));
  R.push(await scenario('D4 recovery GET held, same-account re-login', { held: 'recovery', kind: 'relogin-a' }));
  R.push(await scenario('D5 switch inside the wrapper dispatch of a recovery GET', { held: 'wrapper-race', kind: 'to-b' }));
  R.push(await scenario('D6 rapid transitions A -> B -> A, initial GET held', { held: 'rapid', kind: 'to-b' }));
  R.push(await scenario('D7a StrictMode: initial GET held, switch to B', { held: 'initial', kind: 'to-b', strict: true }));
  R.push(await scenario('D7b StrictMode: recovery GET held, same-account re-login', { held: 'recovery', kind: 'relogin-a', strict: true }));
  for (const o of R) {
    console.log('OBS ' + JSON.stringify(o));
    const ok = o.startedAsA === true && o.staleShown === false && o.finalShown === true && o.stuckLoading === false && o.errorShown === false && o.onPeopleScreen === true && (o.crossed as unknown[]).length === 0
      // the final view loads each path once (StrictMode: the replayed first /api/people is abandoned, so People may count 2)
      && Object.entries(o.counts as Record<string, number>).every(([p, n]) => n === 1 || (o.strict === true && p === '/api/people' && n === 2)) && (o.name !== 'D5 switch inside the wrapper dispatch of a recovery GET' || o.raceFired === true);
    check(`${o.name}: nothing of the earlier session reaches the screen (data, loading, error, navigation); every request after the transition carries the final session as its own expected account; the new view loads each path exactly once (no follow-up from the old chain)`, ok);
  }
  finish();
}
main().catch((e) => { console.log('FAIL unexpected error', e instanceof Error ? e.stack : e); process.exit(1); });
