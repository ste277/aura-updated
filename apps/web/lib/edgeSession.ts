/**
 * AURA-ANDROID-REL-04 IR-01 (R2), converged with AURA-AUTH-SESSION-01-I2 (39309 P1) -- the edge reading of the
 * session cookie for middleware.ts.
 *
 * WHAT IT IS FOR: only to compare a stated expected account (X-Aura-Expected-Account) with the identity the session
 * cookie was ISSUED to, so a request bound to one account is refused before any route runs when the browser's
 * session belongs to another. It GRANTS NOTHING: every route still authenticates the session itself through
 * lib/session.ts (database-backed: revocation, row expiry, user) and that stays the only authorization.
 *
 * FORMAT: AUTH I2's v2 token (lib/authSessionToken.ts) in the deployment's ONE active cookie -- `__Host-as_sid` when
 * cookies are Secure (production), `as_sid` otherwise (lib/session.ts activeSessionCookieName). Verified here with
 * Web Crypto (edge runtime): HKDF-SHA256 subkey of AUTH_SECRET (salt "aura.session", info "aura-session-v2"),
 * HMAC-SHA256 over the base64url body, strict payload shape (typ/v/sid/uid/iat/exp), iat skew and expiry -- the
 * same rules as verifySessionTokenV2 (equality is pinned by test/rel04V2AccountBoundary.test.ts).
 *
 * The v1 `as_session` cookie is NEVER read (AUTH reads only v2, and clears v1): a legacy cookie can neither satisfy
 * nor override the v2 identity. The inactive v2 name is not read either (AUTH ignores it).
 *
 * REVOCATION: the edge has no database, so a revoked-but-unexpired token still yields its issued identity here. That
 * is safe because this layer only ever REFUSES: a mismatch is refused (correctly -- the request is not authorized for
 * the stated account either way); a match passes on to the route, which rejects the revoked session (401). The same
 * comparison is repeated against the authenticated, database-validated session in lib/session.ts before any
 * account-scoped data access (defence in depth).
 */
import { INSECURE_SESSION_COOKIE_NAME, SECURE_SESSION_COOKIE_NAME } from './sessionCookieNames';
export const EDGE_SECURE_SESSION_COOKIE = SECURE_SESSION_COOKIE_NAME;
export const EDGE_INSECURE_SESSION_COOKIE = INSECURE_SESSION_COOKIE_NAME;
const MIN_SECRET_LENGTH = 32;
const KEY_SALT = 'aura.session';
const KEY_INFO = 'aura-session-v2';
const TOKEN_TYPE = 'aura.session';
const TOKEN_VERSION = 2;
const MAX_TOKEN_LENGTH = 1024;
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const IAT_SKEW_MS = 60 * 1000;
const PAYLOAD_KEYS = ['exp', 'iat', 'sid', 'typ', 'uid', 'v'];
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const SID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const UID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Same rules as lib/auth.ts: a configured secret of >= 32 chars; the published dev fallback only outside production. */
function secret(): string | null {
  const configured = process.env.AUTH_SECRET;
  if (configured && configured.length >= MIN_SECRET_LENGTH) return configured;
  if (process.env.NODE_ENV === 'production') return null; // lib/auth.ts refuses to run; the edge fails closed
  return 'dev-only-insecure-secret-change-me';
}

/** The deployment's one active session cookie name (lib/session.ts activeSessionCookieName). */
export function edgeActiveSessionCookieName(): string {
  return process.env.NODE_ENV === 'production' ? EDGE_SECURE_SESSION_COOKIE : EDGE_INSECURE_SESSION_COOKIE;
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let keyPromise: Promise<CryptoKey> | null = null;
let keyFor: string | null = null;
async function hmacKey(s: string): Promise<CryptoKey> {
  if (!keyPromise || keyFor !== s) {
    keyFor = s;
    const enc = new TextEncoder();
    keyPromise = (async () => {
      const ikm = await crypto.subtle.importKey('raw', enc.encode(s), 'HKDF', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode(KEY_SALT), info: enc.encode(KEY_INFO) }, ikm, 256);
      return crypto.subtle.importKey('raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    })();
    keyPromise.catch(() => { keyPromise = null; keyFor = null; });
  }
  return keyPromise;
}

export type EdgeSession = { status: 'none' } | { status: 'invalid' } | { status: 'unverifiable' } | { status: 'valid'; userId: string };

/**
 * 'none' = no active session cookie; 'invalid' = present but not a well-formed, correctly signed, unexpired v2 token
 * (the route will answer 401); 'unverifiable' = present but the edge cannot verify it (no usable secret, crypto
 * failure) -- callers must fail CLOSED on it, never treat it as "no session"; 'valid' = the identity it was issued to.
 */
export async function readEdgeSession(token: string | undefined | null, now: number = Date.now()): Promise<EdgeSession> {
  if (!token) return { status: 'none' };
  const s = secret();
  if (!s) return { status: 'unverifiable' };
  if (token.length > MAX_TOKEN_LENGTH) return { status: 'invalid' };
  const parts = token.split('.');
  if (parts.length !== 2) return { status: 'invalid' };
  const [body, sig] = parts;
  if (!BASE64URL.test(body) || !BASE64URL.test(sig)) return { status: 'invalid' };
  // A signature that is not decodable base64url is a malformed token (invalid), not an edge failure.
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    if (sig.length % 4 === 1) return { status: 'invalid' };
    sigBytes = b64urlToBytes(sig);
  } catch {
    return { status: 'invalid' };
  }
  let ok: boolean;
  try {
    ok = await crypto.subtle.verify('HMAC', await hmacKey(s), sigBytes, new TextEncoder().encode(body));
  } catch {
    return { status: 'unverifiable' }; // the key or Web Crypto failed: fail closed
  }
  if (!ok) return { status: 'invalid' };
  let p: Record<string, unknown>;
  try {
    if (body.length % 4 === 1) return { status: 'invalid' };
    const parsed: unknown = JSON.parse(new TextDecoder().decode(b64urlToBytes(body)));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { status: 'invalid' };
    p = parsed as Record<string, unknown>;
  } catch {
    return { status: 'invalid' };
  }
  const keys = Object.keys(p).sort();
  if (keys.length !== PAYLOAD_KEYS.length || keys.some((k, i) => k !== PAYLOAD_KEYS[i])) return { status: 'invalid' };
  if (p.typ !== TOKEN_TYPE || p.v !== TOKEN_VERSION) return { status: 'invalid' };
  const { sid, uid, iat, exp } = p;
  if (typeof sid !== 'string' || !SID_PATTERN.test(sid) || typeof uid !== 'string' || !UID_PATTERN.test(uid)) return { status: 'invalid' };
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp)) return { status: 'invalid' };
  const i = iat as number, e = exp as number;
  if (!(i > 0 && e > i && e - i <= TTL_MS + IAT_SKEW_MS)) return { status: 'invalid' };
  if (i > now + IAT_SKEW_MS || now >= e) return { status: 'invalid' };
  return { status: 'valid', userId: uid };
}
