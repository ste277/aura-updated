'use client';

import { sessionStore } from './sessionStore';
import { EXPECTED_ACCOUNT_HEADER_NAME } from './apiTransport';

// Product Instrumentation V1 -- fire-and-forget client tracking helper.
// Never awaited by callers, never throws, never blocks the UI action it is
// attached to. See lib/productEvents.ts for the closed event vocabulary
// this posts to, and app/api/product-events/route.ts for the endpoint.
export function trackEvent(
  eventName: string,
  options?: { metadata?: Record<string, string | number | boolean>; auraMomentId?: string; momentToken?: string }
): void {
  try {
    // 39310 (AUTH + Android convergence): a signed-in page states its verified account, so the account boundary can
    // refuse telemetry from a page whose session was replaced (the retired global wrapper used to add it). A guest page
    // (no verified account) states nothing -- the route's policy is "optional" (accountRoutePolicy).
    const account = sessionStore.account;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (typeof account === 'string') headers[EXPECTED_ACCOUNT_HEADER_NAME] = account;
    fetch('/api/product-events', {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventName, ...options }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Tracking must never break the feature it's attached to.
  }
}
