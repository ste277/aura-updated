/**
 * AURA-MCP-REL-01-I1 (O-7 final UI correction) -- the EXISTING You screen
 * (components/YouView.tsx) next to its Sign out control (real React + jsdom,
 * fetch mocked):
 *   - with an active assistant connection, "Your assistants stay connected"
 *     is shown with a "Manage connected assistants" link to /connect/apps,
 *     as a labelled note with a 44 px link target;
 *   - with no connection, or when the connections list is unavailable (404 =
 *     MCP disabled, 401, 503, network error, malformed body): nothing;
 *   - at most ONE request per session generation: no polling, no retry; a
 *     revisit of the You screen in the same session reuses the answer, a new
 *     session generation (another sign-in) asks again;
 *   - asked again when the page becomes visible again (an assistant may have
 *     been connected in another tab or app) and after a failed answer, never
 *     on a timer;
 *   - Sign out is never delayed or blocked by it (pending request) and the
 *     sign-out callback is the existing one, unchanged; once shown, the note
 *     stays visible while the sign-out locks the session;
 *   - session locked: no request, no message;
 *   - a Production build (NODE_ENV=production without the staging-remote
 *     build flag): no request, no message.
 */
import { React, mount, click, act } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

verifyClientSessionForTests();
const { YouView } = require('../apps/web/components/YouView');
const { createSessionOperation, SessionOperationProvider } = require('../apps/web/lib/sessionOperation');
const { hasAssistantConnections, ASSISTANT_SIGN_OUT_TITLE, ASSISTANT_SIGN_OUT_BODY, ASSISTANT_SIGN_OUT_LINK } = require('../apps/web/components/AssistantSignOutNotice');

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

type Mode = { kind: 'reply'; status: number; body: unknown } | { kind: 'throw' } | { kind: 'pending' };
let mode: Mode = { kind: 'reply', status: 404, body: {} };
let connectionCalls = 0;
(global as any).fetch = async (url: string) => {
  if (url !== '/api/mcp/connections') return { ok: false, status: 404, json: async () => ({}) };
  connectionCalls += 1;
  const m = mode;
  if (m.kind === 'throw') throw new TypeError('network');
  if (m.kind === 'pending') return new Promise(() => undefined);
  return { ok: m.status >= 200 && m.status < 300, status: m.status, json: async () => m.body };
};

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
let signOuts = 0;
const props = (extra: Record<string, unknown> = {}) => ({
  userName: 'Asha', email: 'asha@example.test', cityName: 'Chennai', timezone: 'Asia/Kolkata', latitude: 13.08, longitude: 80.27, locationConfirmed: true,
  notificationPrefs: { enabled: false, leadMinutes: 15 }, onNotificationPrefsChange: () => undefined,
  remindersEnabled: false, onRemindersEnabledChange: () => undefined,
  dayBuilderEnabled: false, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], onDayBuilderPrefsChange: () => undefined,
  onLocationChanged: () => undefined, onOpenHome: () => undefined, onOpenChart: () => undefined, onOpenActivityLog: () => undefined, onOpenPeople: () => undefined, onOpenSharedMoments: () => undefined,
  onSignOut: () => { signOuts += 1; },
  ...extra,
});
const notice = (root: HTMLElement) => root.querySelector('[data-testid="assistant-sign-out-notice"]') as HTMLElement | null;
const signOutButton = (root: HTMLElement) => Array.from(root.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Sign out') as HTMLButtonElement | undefined;

async function render(m: Mode, extra: Record<string, unknown> = {}) {
  mode = m;
  connectionCalls = 0;
  const h = await mount(React.createElement(YouView, props(extra)));
  await settle();
  return h;
}

async function main() {
  // ---- active connection: the message, the link, accessibility -------------------------------------------------
  {
    const h = await render({ kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } });
    const n = notice(h.container);
    const title = n?.querySelector('h3');
    const link = n?.querySelector('a') as HTMLAnchorElement | null;
    check('active connection: the notice shows the approved title and text', !!n && title?.textContent === ASSISTANT_SIGN_OUT_TITLE && ASSISTANT_SIGN_OUT_TITLE === 'Your assistants stay connected' && (n.textContent ?? '').includes(ASSISTANT_SIGN_OUT_BODY) && ASSISTANT_SIGN_OUT_BODY === 'Signing out of Aura does not disconnect your connected assistants. You can manage or revoke their access in Connected assistants.', n?.textContent);
    check('"Manage connected assistants" links to the existing management page (/connect/apps)', link?.textContent === ASSISTANT_SIGN_OUT_LINK && ASSISTANT_SIGN_OUT_LINK === 'Manage connected assistants' && link?.getAttribute('href') === '/connect/apps');
    check('accessibility: a note labelled by its heading; the link is a real <a href> with a 44 px minimum target', n?.getAttribute('role') === 'note' && !!title?.id && n.getAttribute('aria-labelledby') === title.id && link?.style.minHeight === '44px');
    const sb = signOutButton(h.container);
    const order = sb && n ? n.compareDocumentPosition(sb) & 4 : 0; // DOCUMENT_POSITION_FOLLOWING
    check('placed in the existing sign-out area, directly before the Sign out control (no dialog added)', !!order && document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length === 0);
    await settle();
    check('exactly one connections request for the You screen (no polling, no retry)', connectionCalls === 1, connectionCalls);
    signOuts = 0;
    await click(sb!);
    check('Sign out still calls the existing sign-out handler once', signOuts === 1);
    await h.unmount();
  }
  // ---- one request per session generation ---------------------------------------------------------------------------
  {
    const opA = createSessionOperation();
    const inA = () => React.createElement(SessionOperationProvider, { operation: opA }, React.createElement(YouView, props()));
    mode = { kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } };
    connectionCalls = 0;
    const h1 = await mount(inA());
    await settle();
    const shown1 = !!notice(h1.container);
    await h1.unmount();
    const h2 = await mount(inA()); // the user leaves the You screen and comes back in the same session
    await settle();
    const shown2 = !!notice(h2.container);
    await h2.unmount();
    const callsSameSession = connectionCalls;
    mode = { kind: 'reply', status: 200, body: { connections: [] } }; // another account signs in: a new generation
    const opB = createSessionOperation();
    const h3 = await mount(React.createElement(SessionOperationProvider, { operation: opB }, React.createElement(YouView, props())));
    await settle();
    check('one request per session generation: a revisit reuses it (notice shown both times); a new generation asks again and shows nothing for an account without connections', shown1 && shown2 && callsSameSession === 1 && connectionCalls === 2 && !notice(h3.container), { callsSameSession, connectionCalls });
    await h3.unmount();
  }
  // ---- re-asked on return to the page; failures are not kept; visible through sign-out ------------------------------
  {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    const op = createSessionOperation();
    const inOp = (extra: Record<string, unknown> = {}) => React.createElement(SessionOperationProvider, { operation: op }, React.createElement(YouView, props(extra)));
    mode = { kind: 'reply', status: 200, body: { connections: [] } };
    connectionCalls = 0;
    const h = await mount(inOp());
    await settle();
    const before = !!notice(h.container);
    mode = { kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } }; // connected in another tab
    await act(async () => { document.dispatchEvent(new (window as any).Event('visibilitychange')); });
    await settle();
    const after = !!notice(h.container);
    await settle();
    check('returning to the page asks once more and shows the note for a connection made elsewhere (no timer: no further request)', !before && after && connectionCalls === 2, { before, after, connectionCalls });
    await h.rerender(inOp({ sessionLocked: true })); // Sign out in progress: the session is locked
    await settle();
    check('once shown, the note stays visible while sign-out locks the session, with no new request', !!notice(h.container) && connectionCalls === 2, connectionCalls);
    await h.unmount();

    const op2 = createSessionOperation();
    const inOp2 = () => React.createElement(SessionOperationProvider, { operation: op2 }, React.createElement(YouView, props()));
    mode = { kind: 'reply', status: 503, body: { error: 'temporarily_unavailable' } };
    connectionCalls = 0;
    const f1 = await mount(inOp2());
    await settle();
    const failedShown = !!notice(f1.container);
    await f1.unmount();
    mode = { kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } };
    const f2 = await mount(inOp2());
    await settle();
    check('a failed answer (503) is not kept: the next visit in the same session asks again', !failedShown && !!notice(f2.container) && connectionCalls === 2, connectionCalls);
    await f2.unmount();
  }
  // ---- nothing to show ---------------------------------------------------------------------------------------------
  const none: Array<[string, Mode]> = [
    ['no connections (200, empty list)', { kind: 'reply', status: 200, body: { connections: [] } }],
    ['MCP disabled at runtime (404)', { kind: 'reply', status: 404, body: {} }],
    ['not signed in for MCP (401)', { kind: 'reply', status: 401, body: { error: 'sign_in_required' } }],
    ['store outage (503)', { kind: 'reply', status: 503, body: { error: 'temporarily_unavailable' } }],
    ['network error', { kind: 'throw' }],
    ['malformed body', { kind: 'reply', status: 200, body: { connections: 'x' } }],
  ];
  for (const [label, m] of none) {
    const h = await render(m);
    check(`${label}: no message, one request, Sign out present`, !notice(h.container) && connectionCalls === 1 && !!signOutButton(h.container), connectionCalls);
    await h.unmount();
  }
  // ---- status unavailable: sign-out is not delayed ------------------------------------------------------------------
  {
    const h = await render({ kind: 'pending' });
    signOuts = 0;
    const sb = signOutButton(h.container);
    check('status pending: Sign out is enabled and acts immediately; no message', !!sb && !sb.disabled && !notice(h.container));
    await click(sb!);
    check('status pending: the sign-out handler ran without waiting for the connections request', signOuts === 1);
    await h.unmount();
  }
  // ---- session locked: no request -----------------------------------------------------------------------------------
  {
    const h = await render({ kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } }, { sessionLocked: true });
    check('session locked (unverified): no request and no message', connectionCalls === 0 && !notice(h.container), connectionCalls);
    await h.unmount();
  }
  // ---- Production build: no MCP UI ----------------------------------------------------------------------------------
  {
    const saved = { node: process.env.NODE_ENV, build: process.env.AURA_MCP_REMOTE_BUILD };
    (process.env as Record<string, string>).NODE_ENV = 'production';
    delete process.env.AURA_MCP_REMOTE_BUILD;
    try {
      const h = await render({ kind: 'reply', status: 200, body: { connections: [{ clientId: 'c1', label: 'Claude', connectedAt: 1 }] } });
      check('Production build (no staging-remote flag): no request and no message even with a connection', connectionCalls === 0 && !notice(h.container), connectionCalls);
      await h.unmount();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = saved.node;
      if (saved.build !== undefined) process.env.AURA_MCP_REMOTE_BUILD = saved.build;
    }
  }
  // ---- the helper on its own ----------------------------------------------------------------------------------------
  const reply = (status: number, body: unknown) => (async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })) as unknown as typeof fetch;
  check('hasAssistantConnections: true for a listed connection, false for none or 404 (MCP off), null (no answer) for errors and malformed bodies', (await hasAssistantConnections(reply(200, { connections: [{}] }))) === true && (await hasAssistantConnections(reply(200, { connections: [] }))) === false && (await hasAssistantConnections(reply(404, {}))) === false && (await hasAssistantConnections(reply(200, {}))) === null && (await hasAssistantConnections(reply(500, { connections: [{}] }))) === null && (await hasAssistantConnections((async () => { throw new Error('x'); }) as unknown as typeof fetch)) === null);

  console.log(allPassed ? 'All MCP-REL-01-I1 sign-out assistant notice checks passed.' : 'MCP-REL-01-I1 sign-out assistant notice checks FAILED.');
  process.exit(allPassed ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
