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

export function verifyClientSessionForTests(): void {
  sessionStore.confirmSignedIn();
}
