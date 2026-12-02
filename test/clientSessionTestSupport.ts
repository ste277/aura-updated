/**
 * AURA-AUTH-SESSION-01-I2-R8 (39276) -- client-side test support.
 *
 * Authenticated components send their requests through the explicit
 * transport (apps/web/lib/apiTransport.ts), which dispatches only while the
 * per-tab session store is verified. In the app, Home's session shell (or the
 * transport's own designated session check on a standalone page) verifies it.
 * A test that mounts an authenticated component directly -- with its own
 * route-handler fetch shim and a real test session cookie -- stands in for
 * that verification here, explicitly.
 */
import { sessionStore } from '../apps/web/lib/sessionStore';

/**
 * 39309 (AUTH + Android convergence): the store holds the session's verified identity; components' account-bound
 * paths (and the transport's expected-account statement) need it, as Home's session check supplies it in the app.
 */
export const TEST_CLIENT_ACCOUNT = 'synthetic-test-user';
export function verifyClientSessionForTests(account: string = TEST_CLIENT_ACCOUNT): void {
  sessionStore.confirmSignedIn({ account });
}

/**
 * 39310: a fresh device activity store (IndexedDB) for each mounted-page scenario -- the converged Home keeps
 * account-bound operations there (lib/offlineHabitQueue.ts), so one scenario's unresolved activity must not leak into
 * the next scenario's sign-out question.
 */
export async function freshDeviceStoreForTests(): Promise<void> {
  const fidb = require('fake-indexeddb');
  await require('../apps/web/lib/offlineHabitQueue').__resetQueueDbForTests();
  (global as any).indexedDB = new fidb.IDBFactory();
  (global as any).IDBKeyRange = fidb.IDBKeyRange;
}
