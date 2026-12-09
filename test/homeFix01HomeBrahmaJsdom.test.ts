/**
 * AURA-HOME-FIX-01 -- the ACTUAL mounted Home page (apps/web/app/page.tsx
 * default export, real HomeDashboard, real solar/Panchang/score pipeline)
 * for a Chennai user on the reported Production instant, Wed 2026-12-09
 * 05:17 IST (inside Brahma Muhurtham 04:43-05:31). Before the fix the Right
 * Now hero read "Unavailable" / "Solar timing could not be computed" while
 * the same screen still showed the Brahma window and computed timings.
 *
 * Also mounts a genuine solar no-event location (Svalbard, polar night) to
 * prove the solar-failure state still renders, with neutral styling.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/homeFix01HomeBrahmaJsdom.test.ts
 */
import { React, mount, act } from './jsdomReactHarness';
import { pinClock } from './rel04PinnedClock';
import { __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';

const store = new Map<string, string>();
const ls = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
Object.defineProperty(global, 'localStorage', { value: ls, configurable: true });
Object.defineProperty((global as any).window, 'localStorage', { value: ls, configurable: true });

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 500) : ''}`);
  if (!ok) failures++;
}

let currentUser: Record<string, unknown> = {};
(global as any).fetch = async (input: string, init?: { method?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input).split('?')[0];
  let status = 404;
  let body: unknown = {};
  if (method === 'GET' && url === '/api/auth/session') { status = 200; body = { user: currentUser, onboardingResolved: true }; }
  else if (method === 'GET' && ['/api/plans', '/api/habit-logs', '/api/habits'].includes(url)) { status = 200; body = []; }
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
};

async function settle(n = 40) {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

const SOLAR_FAILURE_COPY = /solar timing could not be computed/i;

function rootFiber(container: HTMLElement): any {
  const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
  const hostRoot = key ? (container as any)[key] : null;
  return hostRoot?.stateNode?.current ?? hostRoot;
}
function findFiber(container: HTMLElement, pred: (f: any) => boolean): any {
  const stack = [rootFiber(container)];
  while (stack.length) {
    const f = stack.pop();
    if (!f) continue;
    if (pred(f)) return f;
    if (f.sibling) stack.push(f.sibling);
    if (f.child) stack.push(f.child);
  }
  return null;
}

async function mountHomeAt(user: Record<string, unknown>, instantIso: string) {
  currentUser = user;
  store.clear();
  __resetSessionStoreForTests();
  const clock = pinClock(Date.parse(instantIso));
  const Page = require('../apps/web/app/page').default;
  const h = await mount(React.createElement(Page));
  const root = h.container as HTMLElement;
  // Wait for the Right Now hero itself (not a fixed tick count): bounded at
  // 15s so a slow runner never reads the page before HomeDashboard mounts.
  const t0 = Date.now();
  while (!root.querySelector('[data-home-right-now-label]') && Date.now() - t0 < 15000) await settle(2);
  await settle(5);
  const dash = findFiber(root, (f) => typeof f.type === 'function' && f.type.name === 'HomeDashboard');
  // The Right Now hero badge: the StatusBadge rendered as the sibling of
  // the `data-home-right-now-label` eyebrow (HomeDashboard has two badges).
  const badge = findFiber(root, (f) =>
    typeof f.type === 'function' && f.type.name === 'StatusBadge' &&
    (f.return?.child?.memoizedProps?.['data-home-right-now-label'] !== undefined) && findAncestor(f, 'HomeDashboard'));
  const badgeText = (root.querySelector('[data-home-right-now-label]')?.parentElement?.textContent ?? '').replace('● Right Now', '').trim();
  return { h, root, clock, dash, badge, badgeText };
}
function findAncestor(f: any, name: string): boolean {
  for (let p = f.return; p; p = p.return) if (typeof p.type === 'function' && p.type.name === name) return true;
  return false;
}

async function main() {
  // ---- Chennai, 05:17 IST, inside Brahma Muhurtham ----------------------------------------------
  {
    const user = { id: 'u-fix01', email: 'fix01@example.test', cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata' };
    const { h, root, clock, dash, badge, badgeText } = await mountHomeAt(user, '2026-12-08T23:47:00.000Z');
    const text = root.textContent ?? '';
    check('Chennai: the real Home page mounted signed in with HomeDashboard and the Right Now hero', !!dash && !!root.querySelector('[data-home-right-now-label]'), text.slice(0, 200));
    const props = dash?.memoizedProps ?? {};
    check('Chennai 05:17: page computed the active window as BRAHMA', props.activeWindowName === 'BRAHMA', props.activeWindowName);
    check('Chennai 05:17: HomeDashboard receives a real score (7.8), not null', props.energyScore === 7.8, props.energyScore);
    check('Chennai 05:17: the Right Now hero badge was located', !!badge && badgeText === badge.memoizedProps.label, { badgeText, props: badge?.memoizedProps });
    check('Chennai 05:17: the rendered Right Now badge reads "Best Time", not "Unavailable"', badgeText === 'Best Time', badgeText);
    check('Chennai 05:17: badge styling is not the neutral/unavailable tone', badge?.memoizedProps?.tone && badge.memoizedProps.tone !== 'neutral', badge?.memoizedProps);
    check('Chennai 05:17: Home never claims solar timing could not be computed', !SOLAR_FAILURE_COPY.test(text) && !/Timing Unavailable|Rating Unavailable/.test(text));
    check('Chennai 05:17: the Brahma window is still presented (4:43 AM - 5:31 AM)', /4:43 AM\s*-\s*5:31 AM/.test(text), (text.match(/\d{1,2}:\d{2} [AP]M\s*-\s*\d{1,2}:\d{2} [AP]M/g) ?? []).slice(0, 6));
    check('Chennai 05:17: the Brahma hero headline is shown', text.includes('Quiet time for clarity and reflection'));
    await h.unmount();
    clock.restore();
  }

  // ---- Genuine solar failure: Svalbard polar night ----------------------------------------------
  {
    const user = { id: 'u-fix01-polar', email: 'polar@example.test', cityName: 'Longyearbyen', latitude: 78.2232, longitude: 15.6267, timezone: 'Arctic/Longyearbyen' };
    const { h, root, clock, dash, badge, badgeText } = await mountHomeAt(user, '2026-12-21T10:00:00.000Z');
    const text = root.textContent ?? '';
    const props = dash?.memoizedProps ?? {};
    check('Polar night: page classifies the window as UNAVAILABLE with a null score', props.activeWindowName === 'UNAVAILABLE' && props.energyScore === null, { a: props.activeWindowName, s: props.energyScore });
    check('Polar night: the rendered Right Now badge reads "Unavailable"', badgeText === 'Unavailable' && badge?.memoizedProps?.label === 'Unavailable', { badgeText, props: badge?.memoizedProps });
    check('Polar night: badge uses the neutral tone (was "positive")', badge?.memoizedProps?.tone === 'neutral', badge?.memoizedProps);
    check('Polar night: the genuine solar-failure tone description is kept', SOLAR_FAILURE_COPY.test(text));
    check('Polar night: the solar-unavailable hero headline is kept', /Solar timing unavailable for your location today/.test(text));
    await h.unmount();
    clock.restore();
  }

  console.log(failures === 0 ? '\nALL HOME-FIX-01 MOUNTED HOME CHECKS PASSED' : `\n${failures} HOME-FIX-01 MOUNTED HOME CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
