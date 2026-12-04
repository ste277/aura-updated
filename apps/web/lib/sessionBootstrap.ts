/**
 * AURA-AUTH-SESSION-01-I2 -- THE one designated session check: GET /api/auth/session (design §3 B6, §7 D8, §9).
 *
 * - A 503 (or any non-2xx, or no network) is "unknown": the client keeps what it has and retries. It is NEVER
 *   read as signed out, and no local state is dropped (N7).
 *
 * AURA-AUTH-DEV-01: this module is a leaf -- it imports nothing. It was moved out of lib/sessionClient.ts so
 * lib/apiTransport.ts (whose ownerless verifier uses it) no longer imports lib/sessionClient.ts, which itself
 * imports lib/apiTransport.ts. That cycle let `next dev` evaluate sessionClient's
 * `SessionFencedError = SessionOutcomeUnconfirmedError` alias before apiTransport had defined the class
 * (ReferenceError, HTTP 500 on /). lib/sessionClient.ts re-exports everything here unchanged. Keep it import-free.
 *
 * Framework-free so it is directly testable.
 */

export type SessionBootstrap<T = unknown> =
  | { readonly kind: 'signed_in'; readonly data: T }
  | { readonly kind: 'signed_out' }
  | { readonly kind: 'unknown' };

type FetchLike = (input: string, init?: { method?: string; cache?: 'no-store' }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

export async function fetchSessionBootstrap<T extends { user?: unknown }>(fetchImpl: FetchLike): Promise<SessionBootstrap<T>> {
  let res: Awaited<ReturnType<FetchLike>>;
  try {
    res = await fetchImpl('/api/auth/session', { cache: 'no-store' });
  } catch {
    return { kind: 'unknown' };
  }
  if (!res.ok) return { kind: 'unknown' };
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    return { kind: 'unknown' };
  }
  if (!data || typeof data !== 'object') return { kind: 'unknown' };
  return data.user ? { kind: 'signed_in', data } : { kind: 'signed_out' };
}
