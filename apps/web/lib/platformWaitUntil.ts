/**
 * AURA-MCP-REL-01 (O-5) -- the platform's `waitUntil`, without a dependency.
 *
 * On Vercel a function instance may be frozen once its response has been
 * sent; work that must finish after the response (the authorization-code
 * activation COMMIT, durable audit writes) is registered with the request
 * context's `waitUntil`. This reads the same request context that
 * `@vercel/functions` `waitUntil` reads (`Symbol.for('@vercel/request-context')`)
 * and, as a fallback, the one Next.js exposes to its own server
 * (`Symbol.for('@next/request-context')`, next/dist/server/lib/builtin-request-context).
 *
 * Returns false when no platform hook exists (local development, tests): the
 * caller then simply keeps awaiting its promise, as before. Never throws.
 */
type RequestContext = { get?: () => { waitUntil?: (promise: Promise<unknown>) => void } | undefined };

const CONTEXT_SYMBOLS = [Symbol.for('@vercel/request-context'), Symbol.for('@next/request-context')];

export function platformWaitUntil(promise: Promise<unknown>): boolean {
  for (const symbol of CONTEXT_SYMBOLS) {
    try {
      const ctx = (globalThis as unknown as Record<symbol, RequestContext | undefined>)[symbol];
      const waitUntil = ctx?.get?.()?.waitUntil;
      if (typeof waitUntil === 'function') {
        waitUntil(promise);
        return true;
      }
    } catch {
      // A broken context is treated as absent.
    }
  }
  return false;
}
