/**
 * AURA-ANDROID-REL-04 IR-01 (R3) -- the ONE route policy for the shared
 * account boundary, used by middleware.ts (server, edge runtime) and
 * lib/accountBoundFetch.ts (client). Edge-safe: no Node imports.
 *
 * Every /api route is ACCOUNT-SCOPED unless listed below with its reason.
 *
 *  account   A request carrying a session cookie must state the account it
 *            acts for (X-Aura-Expected-Account): missing -> 503
 *            client_upgrade_required; mismatch (incl. "signed out" while a
 *            session exists) -> 409 account_mismatch; a present cookie the
 *            edge cannot verify because the secret is unavailable -> 503
 *            (fail closed). The session cookie stays the only authorization.
 *  optional  A stated account is enforced (409 on mismatch); absence allowed.
 *  exempt    Not account-scoped by this boundary (reason given).
 */
export const EXPECTED_ACCOUNT_HEADER_NAME = 'X-Aura-Expected-Account';
/** Stated by a client that believes NO account is signed in. */
export const SIGNED_OUT_ACCOUNT = '~signed-out';

export type RouteClass = 'account' | 'optional' | 'exempt';

interface Rule { match: (path: string, method: string) => boolean; cls: RouteClass; reason: string }

const prefix = (p: string) => (path: string) => path === p.replace(/\/$/, '') || path.startsWith(p);
const exact = (p: string) => (path: string) => path === p;

export const ROUTE_RULES: Rule[] = [
  { match: prefix('/api/auth/'), cls: 'exempt', reason: 'Sign-in / sign-out protocol. Logout enforces its own account binding in its route; sign-in establishes the account.' },
  { match: prefix('/api/guest/'), cls: 'exempt', reason: 'Guest discovery: no account involved.' },
  { match: exact('/api/health'), cls: 'exempt', reason: 'Liveness probe; no data.' },
  { match: exact('/api/push/public-key'), cls: 'exempt', reason: 'Public VAPID key; no account data.' },
  { match: (p, m) => m === 'POST' && p === '/api/account-deletion/status', cls: 'exempt', reason: 'ACCOUNT-01 deletion receipt probe: no session (the deleted account has none); the 256-bit requestId is the credential; returns only deleted / not_deleted.' },
  { match: prefix('/api/internal/'), cls: 'exempt', reason: 'Server-to-server (cron/dispatch) with shared-secret authentication; never a browser request.' },
  { match: exact('/api/mcp'), cls: 'exempt', reason: 'MCP protocol endpoint: its own bearer/OAuth authentication; disabled (404) in production. Status preserved.' },
  { match: prefix('/api/location/'), cls: 'exempt', reason: 'Geocoding search/reverse: requires a session but returns only public place data, never account data.' },
  { match: (p) => /^\/api\/aura-moments\/[^/]+\/response$/.test(p), cls: 'exempt', reason: 'Public Moment recipient link (bearer-link token flow); recipients need no account.' },
  // R4: the calendar FEED keeps its link/subscription contract (no header possible), so a stated account is
  // enforced but absence is allowed. The in-app download states the account (lib/boundDownload.ts).
  // /api/users/export is no longer listed: it is account-scoped (in-app download only, bound).
  { match: (p, m) => (m === 'GET' || m === 'HEAD') && p === '/api/calendar/feed', cls: 'optional', reason: 'Calendar subscription/link contract: opened by calendar apps or a copied link that cannot carry a header (absence allowed); the in-app download states the account and is enforced.' },
  { match: (p, m) => m === 'POST' && p === '/api/reminders/seen', cls: 'optional', reason: 'Also sent by the service worker on a notification click (no page, no verified account to state); the route verifies the reminder belongs to the session user before writing. A stated account is enforced.' },
  { match: exact('/api/product-events'), cls: 'optional', reason: 'Telemetry posted by guest and signed-in pages; a stated account is enforced, absence allowed.' },
];

export function classifyApiRoute(pathname: string, method: string): RouteClass {
  if (!pathname.startsWith('/api/') && pathname !== '/api') return 'exempt';
  const m = method.toUpperCase();
  for (const r of ROUTE_RULES) if (r.match(pathname, m)) return r.cls;
  return 'account';
}
