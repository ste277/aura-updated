import type { NextRequest } from 'next/server';

/**
 * AURA-ACCOUNT-01-I1 (3.2) -- refuses a cross-site state-changing request.
 * Browsers send Sec-Fetch-Site and/or Origin on a POST; when present they must
 * say same-origin. (The session cookie is SameSite=Lax and the body is JSON,
 * so this is defence in depth, not the only barrier.) Native shells load the
 * app from its own origin, so they pass.
 */
export function isCrossSiteRequest(req: NextRequest): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return true;
  const origin = req.headers.get('origin');
  if (origin && origin !== req.nextUrl.origin) return true;
  return false;
}
