import { lookup as dnsLookup, type LookupAddress } from 'dns';
import { request as httpsRequest } from 'https';
import { BlockList, isIP, type Socket } from 'net';
import type { TLSSocket } from 'tls';
import { validateRedirectUri } from './clientPolicy';

/**
 * AURA-MCP-STG-01 -- OAuth Client ID Metadata Documents (CIMD), owner
 * decision D2: allowlisted clients only. Static registration stays; DCR stays
 * disabled.
 *
 * A CIMD client is identified by an https URL that serves its metadata. Aura
 * accepts ONLY client_ids listed EXACTLY in AURA_MCP_OAUTH_CIMD_CLIENTS. Each
 * entry carries Aura's own consent label, never the document's client_name.
 * The fetch origin allowlist is exactly the set of those client_ids' origins.
 *
 * Metadata fetch (createCimdFetch), fail closed at every step:
 *   - https only, an exact allowlisted origin, no userinfo, fragment or query,
 *     and a DNS name (IP literals are refused);
 *   - DNS is resolved ONCE. Every returned address must be public: any
 *     special-use, private, loopback, link-local, multicast, reserved or
 *     documentation address refuses the fetch. The connection is PINNED to
 *     the validated address (a custom `lookup`, a fresh agent), so a second
 *     resolution cannot rebind it, and after connecting the socket's peer is
 *     re-checked against the pinned address;
 *   - TLS is verified against the hostname (servername = hostname);
 *   - no redirects (any non-200 refuses), JSON content type required, and the
 *     body is limited to CIMD_MAX_BYTES and to CIMD_TIMEOUT_MS overall;
 *   - no proxy, no cookies, no credentials.
 * oidc-provider then checks that the document's client_id equals the URL,
 * forbids shared secrets, and caches the document (bounded LRU, CIMD_CACHE).
 * allowClient below re-checks every resolved client on every use.
 */

export interface CimdClient {
  /** The exact client_id URL (https, allowlisted). */
  client_id: string;
  /** Consent label. Chosen by Aura, never taken from the document. */
  label: string;
  /** May receive refresh tokens (also requires the server's refresh policy). Default false. */
  allow_refresh?: boolean;
}

export const MAX_CIMD_CLIENTS = 20;
/** The McpConsentFinalization.clientId column allows 1..200 characters (migration 0057). */
export const MAX_CIMD_CLIENT_ID_LENGTH = 200;
/**
 * STG-01 R3 (P3-4): two separate size limits.
 *   CIMD_MAX_BYTES            external download: the bytes received from the client's
 *                             metadata URL (transport, fetch, and again before parsing).
 *   CIMD_REWRITTEN_MAX_BYTES  internal: the document Aura re-serialises after method
 *                             negotiation and hands to oidc-provider (its body limit).
 * Re-serialisation can grow a document (added fields; JSON.stringify expands numbers such as
 * 9e20 to 21 digits), so the second limit is checked on its own; neither is ever raised.
 */
export const CIMD_MAX_BYTES = 5120;
export const CIMD_REWRITTEN_MAX_BYTES = 5632;
export const CIMD_TIMEOUT_MS = 2000;
/** oidc-provider caches a fetched document for max-age, clamped to this range (seconds). */
export const CIMD_CACHE = { min: 60, max: 3600 } as const;

const CLIENT_ID_PATH = /^\/[A-Za-z0-9._~\-/]{1,180}$/;
const LABEL_FORBIDDEN = /[<>\u0000-\u001f\u007f]/;

/** Structural check of one allowlisted client_id. Returns a problem or null. */
export function cimdClientIdProblem(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_CIMD_CLIENT_ID_LENGTH) return `client_id must be a string of at most ${MAX_CIMD_CLIENT_ID_LENGTH} characters`;
  if (!value.startsWith('https://')) return 'client_id must be an https URL';
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'client_id is not a URL';
  }
  if (u.href !== value) return 'client_id must be in canonical form';
  if (u.username || u.password) return 'client_id must not contain credentials';
  if (u.search || u.hash || value.includes('?') || value.includes('#')) return 'client_id must not contain a query or fragment';
  if (isIP(u.hostname.replace(/^\[|\]$/g, '')) !== 0) return 'client_id host must be a DNS name, not an IP address';
  if (!u.hostname.includes('.') || u.hostname.endsWith('.')) return 'client_id host must be a fully qualified DNS name';
  if (!CLIENT_ID_PATH.test(u.pathname) || u.pathname.split('/').some((s) => s === '.' || s === '..')) return 'client_id must have a plain path';
  return null;
}

export function validateCimdRegistry(input: unknown): { clients: CimdClient[]; errors: string[] } {
  const errors: string[] = [];
  if (!Array.isArray(input)) return { clients: [], errors: ['CIMD clients must be a JSON array'] };
  if (input.length > MAX_CIMD_CLIENTS) errors.push(`at most ${MAX_CIMD_CLIENTS} CIMD clients`);
  const seen = new Set<string>();
  const clients: CimdClient[] = [];
  for (const [i, raw] of input.entries()) {
    const c = raw as Partial<CimdClient> & Record<string, unknown>;
    const where = `CIMD client ${i}`;
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      errors.push(`${where}: not an object`);
      continue;
    }
    const idProblem = cimdClientIdProblem(c.client_id);
    if (idProblem) errors.push(`${where}: ${idProblem}`);
    else if (seen.has(c.client_id as string)) errors.push(`${where}: duplicate client_id`);
    else seen.add(c.client_id as string);
    if (typeof c.label !== 'string' || c.label.trim().length === 0 || c.label.length > 60 || LABEL_FORBIDDEN.test(c.label)) errors.push(`${where}: label must be 1-60 characters of plain text`);
    if (c.allow_refresh !== undefined && typeof c.allow_refresh !== 'boolean') errors.push(`${where}: allow_refresh must be boolean`);
    const extra = Object.keys(c).filter((k) => !['client_id', 'label', 'allow_refresh'].includes(k));
    if (extra.length) errors.push(`${where}: unsupported fields ${extra.join(', ')}`);
    clients.push({ client_id: String(c.client_id), label: String(c.label), allow_refresh: c.allow_refresh === true });
  }
  return { clients: errors.length ? [] : clients, errors };
}

/** Parses AURA_MCP_OAUTH_CIMD_CLIENTS (JSON array). Unset or empty = no CIMD clients. */
export function parseCimdRegistry(raw: string | undefined): { clients: CimdClient[]; errors: string[] } {
  if (raw === undefined || raw.trim() === '') return { clients: [], errors: [] };
  try {
    return validateCimdRegistry(JSON.parse(raw));
  } catch {
    return { clients: [], errors: ['AURA_MCP_OAUTH_CIMD_CLIENTS is not valid JSON'] };
  }
}

/* ------------------------------------------------------------------ */
/* Destination address policy                                           */
/* ------------------------------------------------------------------ */

// Separate lists: a BlockList also matches IPv4 addresses against IPv6 rules (as mapped addresses).
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
// IPv4 special-use (IANA IPv4 Special-Purpose Address Registry) + multicast/reserved.
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
// IPv6 special-purpose blocks (IANA IPv6 Special-Purpose Address Registry) and other non-unicast
// space, kept as a second, independent layer under the allocation allowlist below.
for (const [net, prefix] of [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['100:0:0:1::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20], ['5f00::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) BLOCKED_V6.addSubnet(net, prefix, 'ipv6');

/**
 * STG-01 R3 (P3-2): IPv6 destinations are ALLOWED only inside a block the IANA IPv6 Global
 * Unicast Address Assignments registry lists as ALLOCATED to a Regional Internet Registry.
 * Everything else fails closed: IANA-reserved space inside 2000::/3 (2d00::/8, 2e00::/7,
 * 3000::/5 ... 3ffe::/16), unassigned gaps between allocations, IANA's own 2001::/23
 * (special-purpose assignments), 6to4 2002::/16, and all space outside 2000::/3. The
 * special-purpose list above is then subtracted (e.g. 2620:4f:8000::/48 inside an ARIN block).
 *
 * Source snapshot (checked by test/mcpStg01.test.ts against the committed CSV):
 *   https://www.iana.org/assignments/ipv6-unicast-address-assignments/ipv6-unicast-address-assignments.csv
 *   retrieved 2026-12-08, packages/mcp-tools/fixtures/iana/ipv6-unicast-address-assignments.csv
 * Update procedure: replace the CSV, update this list, run the test (it fails on any drift).
 */
export const IPV6_RIR_ALLOCATIONS: readonly (readonly [string, number])[] = Object.freeze([
  ['2001:200::', 23], ['2001:400::', 23], ['2001:600::', 23], ['2001:800::', 22], ['2001:c00::', 23], ['2001:e00::', 23],
  ['2001:1200::', 23], ['2001:1400::', 22], ['2001:1800::', 23], ['2001:1a00::', 23], ['2001:1c00::', 22], ['2001:2000::', 19],
  ['2001:4000::', 23], ['2001:4200::', 23], ['2001:4400::', 23], ['2001:4600::', 23], ['2001:4800::', 23], ['2001:4a00::', 23],
  ['2001:4c00::', 23], ['2001:5000::', 20], ['2001:8000::', 19], ['2001:a000::', 20], ['2001:b000::', 20], ['2003::', 18],
  ['2400::', 12], ['2410::', 12], ['2600::', 12], ['2610::', 23], ['2620::', 23], ['2630::', 12], ['2800::', 12],
  ['2a00::', 12], ['2a10::', 12], ['2c00::', 12],
] as const);
const ALLOCATED_V6 = new BlockList();
for (const [net, prefix] of IPV6_RIR_ALLOCATIONS) ALLOCATED_V6.addSubnet(net, prefix, 'ipv6');

/** True when `address` is not a plain public unicast IP (or is not an IP at all). Fail closed. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED_V4.check(address, 'ipv4');
  if (family === 6) return !ALLOCATED_V6.check(address, 'ipv6') || BLOCKED_V6.check(address, 'ipv6');
  return true;
}

/* ------------------------------------------------------------------ */
/* Pinned fetch                                                         */
/* ------------------------------------------------------------------ */

export class CimdFetchError extends Error {
  constructor(readonly reason: string) {
    super(`CIMD fetch refused: ${reason}`);
    this.name = 'CimdFetchError';
  }
}

export type CimdLookup = (hostname: string) => Promise<LookupAddress[]>;

export interface CimdTransportRequest {
  url: URL;
  /** The validated address the connection MUST use. */
  address: string;
  family: 4 | 6;
  signal: AbortSignal;
  maxBytes: number;
}
export interface CimdTransportResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}
export type CimdTransport = (req: CimdTransportRequest) => Promise<CimdTransportResponse>;

const systemLookup: CimdLookup = (hostname) =>
  new Promise((resolve, reject) => dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolve(addresses))));

/**
 * The real transport: one HTTPS GET connected ONLY to `address` (pinned
 * lookup, fresh agent, no keep-alive), TLS verified for the URL's hostname,
 * redirects never followed, body bounded. `tlsCa` exists for tests only.
 */
export function createPinnedHttpsTransport(testOptions: { tlsCa?: string | Buffer } = {}): CimdTransport {
  return ({ url, address, family, signal, maxBytes }) =>
    new Promise<CimdTransportResponse>((resolve, reject) => {
      const fail = (reason: string) => reject(new CimdFetchError(reason));
      const req = httpsRequest(
        {
          protocol: 'https:',
          hostname: url.hostname,
          servername: url.hostname,
          port: url.port ? Number(url.port) : 443,
          path: url.pathname,
          method: 'GET',
          headers: { accept: 'application/json', 'user-agent': 'aura-oauth-cimd/1', connection: 'close' },
          agent: false,
          signal,
          // The pin: whatever the hostname resolves to now, connect to the validated address.
          lookup: ((_host: string, opts: { all?: boolean } | undefined, cb: (err: NodeJS.ErrnoException | null, a: unknown, f?: number) => void) => {
            if (opts?.all) cb(null, [{ address, family }]);
            else cb(null, address, family);
          }) as unknown as import('net').LookupFunction,
          ...(testOptions.tlsCa ? { ca: testOptions.tlsCa } : {}),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status !== 200) {
            res.destroy();
            return fail(`status ${status}`);
          }
          const declared = Number(res.headers['content-length']);
          if (Number.isFinite(declared) && declared > maxBytes) {
            res.destroy();
            return fail('too large');
          }
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.destroy();
              fail('too large');
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const headers: Record<string, string> = {};
            for (const name of ['content-type', 'cache-control', 'expires']) {
              const v = res.headers[name];
              if (typeof v === 'string') headers[name] = v;
            }
            resolve({ status, headers, body: Buffer.concat(chunks) });
          });
          res.on('error', () => fail('response error'));
        },
      );
      req.on('socket', (socket: Socket) => {
        // Defence in depth: the connected peer must be exactly the pinned address (which
        // createCimdFetch validated against the special-use policy before pinning it).
        const check = () => {
          if (socket.remoteAddress !== address) {
            req.destroy(new CimdFetchError('peer address mismatch'));
          }
        };
        (socket as TLSSocket).once('secureConnect', check);
      });
      req.on('error', (err) => reject(err instanceof CimdFetchError ? err : new CimdFetchError(signal.aborted ? 'timeout' : 'connection failed')));
      req.end();
    });
}

export interface CimdFetchOptions {
  /** Exact origins (scheme://host[:port]) the fetch may contact. */
  allowedOrigins: ReadonlySet<string>;
  lookup?: CimdLookup;
  transport?: CimdTransport;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * A `fetch`-compatible function for oidc-provider's `fetch` configuration.
 * Any refusal throws (oidc-provider turns it into invalid_client).
 */
export function createCimdFetch(options: CimdFetchOptions): (input: string | URL, init?: { signal?: AbortSignal }) => Promise<Response> {
  const lookup = options.lookup ?? systemLookup;
  const transport = options.transport ?? createPinnedHttpsTransport();
  const timeoutMs = options.timeoutMs ?? CIMD_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CIMD_MAX_BYTES;
  return async (input, init) => {
    const raw = String(input);
    if (cimdClientIdProblem(raw) !== null) throw new CimdFetchError('invalid url');
    const url = new URL(raw);
    if (url.protocol !== 'https:' || !options.allowedOrigins.has(url.origin)) throw new CimdFetchError('origin not allowlisted');
    // One overall deadline (a referenced timer: DNS, connect, TLS and body all fall under it).
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    const expired = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new CimdFetchError('timeout'));
      signal.addEventListener('abort', () => reject(new CimdFetchError('timeout')), { once: true });
    });
    expired.catch(() => undefined);
    let res: CimdTransportResponse;
    try {
      let addresses: LookupAddress[];
      try {
        addresses = await Promise.race([lookup(url.hostname), expired]);
      } catch (err) {
        throw err instanceof CimdFetchError ? err : new CimdFetchError('dns failed');
      }
      if (!Array.isArray(addresses) || addresses.length === 0) throw new CimdFetchError('dns empty');
      // All-or-nothing: one special-use answer refuses the whole fetch.
      if (addresses.some((a) => isBlockedAddress(a.address))) throw new CimdFetchError('special-use address');
      const chosen = addresses[0];
      const family = isIP(chosen.address) as 4 | 6;
      res = await Promise.race([transport({ url, address: chosen.address, family, signal, maxBytes }), expired]);
    } finally {
      clearTimeout(timer);
    }
    if (res.status !== 200) throw new CimdFetchError(`status ${res.status}`);
    if (res.body.length > maxBytes) throw new CimdFetchError('too large');
    const type = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new CimdFetchError('not json');
    return new Response(new Uint8Array(res.body), { status: 200, headers: res.headers });
  };
}

/* ------------------------------------------------------------------ */
/* Resolved-client policy                                               */
/* ------------------------------------------------------------------ */

/** The slice of oidc-provider's Client a CIMD client is checked on. */
export interface ResolvedCimdClient {
  clientId: string;
  redirectUris?: readonly string[];
  tokenEndpointAuthMethod?: string;
  grantTypes?: readonly string[];
  responseTypes?: readonly string[];
  responseModes?: readonly string[];
}

/**
 * Policy for a client resolved from a metadata document (re-applied on every
 * use, including cached documents). Returns a problem or null.
 *   - the client_id is allowlisted exactly;
 *   - public client: token_endpoint_auth_method "none";
 *   - authorization code only (+ refresh_token only if allowed);
 *   - response type "code" only;
 *   - 1-10 redirect URIs, each https, exact-string (validateRedirectUri) and on
 *     the client_id's own origin -- a listed client cannot send codes elsewhere.
 */
export function cimdClientProblem(client: ResolvedCimdClient, allowlist: ReadonlyMap<string, CimdClient>): string | null {
  const entry = allowlist.get(client.clientId);
  if (!entry) return 'client_id not allowlisted';
  if (client.tokenEndpointAuthMethod !== 'none') return 'token_endpoint_auth_method must be none';
  const grants = client.grantTypes ?? [];
  if (!grants.includes('authorization_code')) return 'authorization_code grant required';
  for (const g of grants) if (g !== 'authorization_code' && !(g === 'refresh_token' && entry.allow_refresh)) return `grant type ${g} not allowed`;
  // Review P2-1: query response mode only (set by negotiateCimdAuthMethod; re-checked on every use).
  if (!Array.isArray(client.responseModes) || client.responseModes.length !== 1 || client.responseModes[0] !== 'query') return 'response mode must be query';
  const responses = client.responseTypes ?? [];
  if (responses.length === 0 || responses.some((r) => r !== 'code')) return 'response type must be code';
  const uris = client.redirectUris ?? [];
  if (uris.length === 0 || uris.length > 10) return '1-10 redirect_uris required';
  const origin = new URL(client.clientId).origin;
  for (const u of uris) {
    const problem = validateRedirectUri(u);
    if (problem) return problem;
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' || parsed.origin !== origin) return 'redirect_uri must be https on the client_id origin';
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Token endpoint authentication method negotiation                     */
/* ------------------------------------------------------------------ */

/** The only token endpoint authentication method Aura accepts for CIMD clients (public client + PKCE). */
export const AURA_CIMD_AUTH_METHODS: readonly string[] = Object.freeze(['none']);
/** Metadata that only serves a JWT-based client authentication method; dropped once `none` is negotiated. */
const JWT_AUTH_ONLY_FIELDS = ['token_endpoint_auth_signing_alg', 'jwks_uri', 'jwks'] as const;

export type CimdNegotiation = { ok: true; document: Record<string, unknown> } | { ok: false; reason: string };

/**
 * AURA-MCP-STG-01 (R1) -- choose the token endpoint authentication method for
 * a CIMD document, before oidc-provider parses it (oidc-provider reads only
 * the singular `token_endpoint_auth_method`, as binding).
 *
 *   - Plural `token_endpoint_auth_methods_supported` present (current ChatGPT
 *     documents): it must be a non-empty array of strings. Aura picks from the
 *     intersection with AURA_CIMD_AUTH_METHODS (`none`); the singular field is
 *     then only the client's legacy preference and is replaced by the
 *     negotiated method. Empty intersection -> refused.
 *   - Plural absent (legacy singular-only metadata): the singular method must
 *     itself be `none`. Absent (RFC 7591 default client_secret_basic) or any
 *     other method -> refused.
 *   - When `none` is negotiated, the fields that only serve JWT client
 *     authentication (signing alg, jwks_uri, jwks) are dropped, so no
 *     assertion key material is ever loaded for the client.
 * PKCE S256 stays mandatory for every client (provider configuration); this
 * function cannot relax it. Non-object documents are passed through for the
 * provider to refuse.
 */
export function negotiateCimdAuthMethod(document: unknown): CimdNegotiation {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return { ok: true, document: document as Record<string, unknown> };
  const doc = { ...(document as Record<string, unknown>) };
  const plural = doc.token_endpoint_auth_methods_supported;
  const singular = doc.token_endpoint_auth_method;
  if (plural !== undefined) {
    if (!Array.isArray(plural) || plural.length === 0 || plural.some((m) => typeof m !== 'string')) return { ok: false, reason: 'token_endpoint_auth_methods_supported malformed' };
    if (singular !== undefined && typeof singular !== 'string') return { ok: false, reason: 'token_endpoint_auth_method malformed' };
    const common = AURA_CIMD_AUTH_METHODS.filter((m) => (plural as string[]).includes(m));
    if (common.length === 0) return { ok: false, reason: 'no supported token endpoint auth method' };
    doc.token_endpoint_auth_method = common[0];
  } else if (singular !== 'none') {
    return { ok: false, reason: singular === undefined ? 'token endpoint auth method not declared' : 'unsupported token endpoint auth method' };
  }
  for (const f of JWT_AUTH_ONLY_FIELDS) delete doc[f];
  // Review P2-1: like static clients (I2b-S11), codes are issued only in a query redirect, so
  // form_post / fragment are refused by the provider before consent. A document that declares
  // response modes without "query" cannot be used at all.
  if (doc.response_modes !== undefined && !(Array.isArray(doc.response_modes) && doc.response_modes.includes('query'))) return { ok: false, reason: 'response_modes must include query' };
  doc.response_modes = ['query'];
  return { ok: true, document: doc };
}

/**
 * STG-01 R3: the whole metadata preparation step between Aura's fetch and oidc-provider:
 * external size limit -> parse -> negotiate -> re-serialise -> internal size limit.
 * Unparsable bodies are passed through unchanged (within the external limit) for the
 * provider to refuse.
 */
export function prepareCimdDocument(text: string): { ok: true; body: string } | { ok: false; reason: string } {
  if (Buffer.byteLength(text, 'utf8') > CIMD_MAX_BYTES) return { ok: false, reason: 'too large' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: true, body: text };
  }
  const negotiated = negotiateCimdAuthMethod(parsed);
  if (!negotiated.ok) return { ok: false, reason: negotiated.reason };
  const body = JSON.stringify(negotiated.document);
  if (Buffer.byteLength(body, 'utf8') > CIMD_REWRITTEN_MAX_BYTES) return { ok: false, reason: 'rewritten too large' };
  return { ok: true, body };
}
