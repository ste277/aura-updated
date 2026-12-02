"""AURA-ANDROID-REL-04 R25 (39299): mechanical harness adapter for the AUTH 40718 independent probes.

Only the #407 session harness is replaced; every scenario, helper and assertion stays byte-identical.
  - imports of #407's SessionOperationProvider / apiTransport / SessionStore  -> Android's account session +
    production global account-bound wrapper, and a SessionStore shim (confirmSignedIn / confirmSignedOut / lifecycle)
    over lib/accountSession
  - the mounted tree: PeopleView inside SessionOperationProvider -> PeopleView (Android has no provider)
  - before mount: reset the Android account session, install the scripted fetch double behind the PRODUCTION wrapper,
    verify the session; GET /api/auth/session is answered by the double and NOT logged (the probes compare exact
    request lists of the data API)
Usage: python3 adapt.py <original.ts> <adapted.ts>
"""
import sys
src = open(sys.argv[1]).read()
def rep(old, new):
    global src
    assert src.count(old) == 1, old[:80]
    src = src.replace(old, new)
rep("""import { SessionOperationProvider, createSessionOperation } from '../apps/web/lib/sessionOperation';
import { createTransport } from '../apps/web/lib/apiTransport';
import { SessionStore } from '../apps/web/lib/sessionStore';
""", """// --- ANDROID ADAPTER (harness only) ---------------------------------------------------------------------------
const acct = require('../apps/web/lib/accountSession');
const WRAP = require('../apps/web/lib/accountBoundFetch');
let signedIn = true;
class SessionStore {
  confirmSignedIn() { signedIn = true; }
  confirmSignedOut() { signedIn = false; acct.invalidateAccount(); void acct.fetchVerifiedSession(); }
  get lifecycle() { return signedIn ? 'signed_in' : 'signed_out'; }
}
const fakeLocks = { request: async (_n: string, a: any, b?: any) => (typeof a === 'function' ? a({ name: _n }) : b({ name: _n })), query: async () => ({ held: [] }) };
for (const nav of [(globalThis as any).navigator, (window as any).navigator]) if (nav) Object.defineProperty(nav, 'locks', { configurable: true, value: fakeLocks });
async function androidSession(fetchDouble: typeof fetch) {
  acct.__resetAccountSessionForTests('tab-' + Math.random().toString(36).slice(2));
  const withSession = (async (input: any, init?: any) => {
    if (String(typeof input === 'string' ? input : input?.url ?? input).split('?')[0].endsWith('/api/auth/session')) return new Response(JSON.stringify({ user: signedIn ? { id: 'acct-a' } : null }), { status: 200, headers: { 'content-type': 'application/json' } });
    return fetchDouble(input, init);
  }) as unknown as typeof fetch;
  (window as any).fetch = withSession; (globalThis as any).fetch = withSession;
  WRAP.__resetAccountBoundFetchForTests();
  WRAP.installAccountBoundFetch();
  await acct.fetchVerifiedSession();
}
// --- END ANDROID ADAPTER ------------------------------------------------------------------------------------------
""")
rep("""  const tree = h(SessionOperationProvider, { operation: createSessionOperation(store, createTransport(store, fetchDouble)) }, h(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }));""",
    """  await androidSession(fetchDouble); // ANDROID ADAPTER
  const tree = h(PeopleView, { onBack: () => {}, onPlanWithPerson: () => {} }); // ANDROID ADAPTER""")
open(sys.argv[2], 'w').write(src)
