import { createHash, createHmac } from 'crypto';
import { LIMITER_UNAVAILABLE_CAUSES, type LimiterUnavailableCause } from './rateLimit';

/**
 * AURA-MCP-02-I2a -- redacted audit logging for remote MCP and its
 * authorization server.
 *
 * Redaction is structural, not pattern-based: an audit event can only carry
 * the fields declared in `McpAuditEvent`, and `sanitizeAuditEvent` copies
 * each one through a per-field allowlist or normaliser. There is no free-text
 * field, so tokens, authorization codes, PKCE verifiers, cookies, tool
 * arguments, tool results, emails and raw user ids have nowhere to go.
 *
 * Users appear only as `userRef`, a pseudonym that lets one user's events be
 * correlated without logging the id itself. I2b (F10): deployments pass
 * `userRefKey` (AURA_MCP_AUDIT_KEY) and the pseudonym becomes a truncated
 * HMAC-SHA-256, so someone holding the logs and a candidate user id can no
 * longer confirm it. Without a key (local dev/tests) the I2a unkeyed digest
 * is used.
 */

/**
 * AURA-MCP-STG-03-FIX-02: which verifier gate refused a presented access
 * token. Internal diagnostics only -- the client always gets the same
 * `invalid_token` challenge. A bounded code; anything else is dropped.
 */
export const TOKEN_REJECT_REASONS = [
  'bearer_malformed',
  'token_malformed',
  'resource_mismatch',
  'token_not_found',
  'token_expired',
  'session_not_found',
  'session_account_mismatch',
  'session_grant_mismatch',
  'audience_mismatch',
  'token_incomplete',
  'grant_missing',
  'grant_unfinalized',
  'grant_mismatch',
  'client_not_allowed',
  'client_not_found',
] as const;
export type TokenRejectReason = (typeof TOKEN_REJECT_REASONS)[number];
const TOKEN_REASONS: ReadonlySet<string> = new Set(TOKEN_REJECT_REASONS);

export type McpAuditEventName =
  | 'mcp.request'
  | 'oauth.grant'
  | 'oauth.token_issued'
  | 'oauth.token_revoked'
  | 'oauth.grant_revoked'
  | 'oauth.token_refreshed'
  | 'oauth.replay_detected'
  | 'oauth.throttled'
  | 'oauth.error'
  // I2b-S2: a request had no usable trusted client address (reason code only, never the value).
  | 'oauth.address_unresolved'
  | 'mcp.address_unresolved'
  // REL-01 (O-5): an authorization-code activation whose COMMIT acknowledgement was
  // late but whose effect was then CONFIRMED by a read (outcome 'ack_delayed_confirmed').
  | 'oauth.code_activation';

export interface McpAuditEvent {
  event: McpAuditEventName;
  /** Machine-readable outcome code (see AUDIT_OUTCOMES). */
  outcome: string;
  status?: number;
  clientId?: string;
  userId?: string;
  /** JSON-RPC method, recorded only when it is a known MCP method. */
  rpcMethod?: string;
  /** Tool name, recorded only when it is a registered tool. */
  tool?: string;
  /** Short error code (e.g. an OAuth `error` value); never a description. */
  errorCode?: string;
  /** Which rate-limit namespace rejected the request. */
  limitedBy?: string;
  /**
   * I2b-S12 (S11 review R-P2-2): why the limiter was unavailable -- one of
   * LIMITER_UNAVAILABLE_CAUSES (a bounded code; anything else is dropped).
   */
  cause?: string;
  /** FIX-02: why a presented token was refused -- one of TOKEN_REJECT_REASONS (anything else is dropped). */
  reason?: string;
  latencyMs?: number;
  /**
   * REL-01 (D6): an 8-hex-digit DAILY-ROTATING keyed tag of the pre-auth
   * address bucket (never the address or the bucket hash). Lets the durable
   * store count distinct buckets per client per day; unlinkable across days.
   * Persisted only (never in the log line).
   */
  addressTag?: string;
}

export interface SanitizedAuditEvent {
  ts: string;
  event: McpAuditEventName;
  outcome: string;
  status?: number;
  clientId?: string;
  userRef?: string;
  rpcMethod?: string;
  tool?: string;
  errorCode?: string;
  limitedBy?: string;
  cause?: LimiterUnavailableCause;
  reason?: TokenRejectReason;
  latencyMs?: number;
  addressTag?: string;
}

export type McpAuditSink = (event: McpAuditEvent) => void;

const LIMITER_CAUSES: ReadonlySet<string> = new Set(LIMITER_UNAVAILABLE_CAUSES);
const EVENTS: ReadonlySet<string> = new Set([
  'mcp.request',
  'oauth.grant',
  'oauth.token_issued',
  'oauth.token_revoked',
  'oauth.grant_revoked',
  'oauth.token_refreshed',
  'oauth.replay_detected',
  'oauth.throttled',
  'oauth.error',
  'oauth.address_unresolved',
  'mcp.address_unresolved',
  'oauth.code_activation',
]);
const KNOWN_RPC_METHODS: ReadonlySet<string> = new Set([
  'initialize',
  'notifications/initialized',
  'ping',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/read',
  'resources/templates/list',
  'prompts/list',
  'prompts/get',
  'completion/complete',
  'logging/setLevel',
  'notifications/cancelled',
]);
/** Identifier-shaped values only (client ids, error codes, tool names, outcome codes). */
const SAFE_IDENT = /^[A-Za-z0-9._:-]{1,64}$/;

export function auditUserRef(userId: string, key?: string): string {
  if (key) return createHmac('sha256', key).update(`aura-mcp-audit-v2:${userId}`).digest('hex').slice(0, 16);
  return createHash('sha256').update(`aura-mcp-audit-v1:${userId}`).digest('hex').slice(0, 16);
}

function ident(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_IDENT.test(value) ? value : undefined;
}
/**
 * REL-01 (D7): machine CODES (outcome, errorCode, limitedBy) are letters with
 * `_` `.` `-` only -- every code Aura emits has that shape (oidc-provider
 * error codes, error class names, limiter namespaces, outcome codes). No
 * digits, so an identifier-shaped secret (an opaque token, a cookie value, a
 * hex id) can never pass through a code field into the log or the durable
 * store, even from a faulty caller.
 */
const SAFE_CODE = /^[A-Za-z][A-Za-z_.-]{0,63}$/;
function code(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : undefined;
}
/** STG-01: a CIMD client_id (an https URL of the cimd.ts shape) is a client identifier too. */
const SAFE_CIMD_CLIENT_ID = /^https:\/\/[A-Za-z0-9.-]{1,253}(?::\d{1,5})?\/[A-Za-z0-9._~\-/]{1,180}$/;
function clientIdent(value: unknown): string | undefined {
  return ident(value) ?? (typeof value === 'string' && value.length <= 200 && SAFE_CIMD_CLIENT_ID.test(value) ? value : undefined);
}

export function sanitizeAuditEvent(event: McpAuditEvent, now: () => Date = () => new Date(), knownTools: ReadonlySet<string> = new Set(), userRefKey?: string): SanitizedAuditEvent {
  const out: SanitizedAuditEvent = {
    ts: now().toISOString(),
    event: EVENTS.has(event.event) ? event.event : 'oauth.error',
    outcome: code(event.outcome) ?? 'unknown',
  };
  // REL-01 (review N1): only an HTTP status range is kept (the durable store's CHECK is 100-599).
  if (Number.isInteger(event.status) && (event.status as number) >= 100 && (event.status as number) <= 599) out.status = event.status;
  const clientId = clientIdent(event.clientId);
  if (clientId) out.clientId = clientId;
  if (typeof event.userId === 'string' && event.userId.length > 0) out.userRef = auditUserRef(event.userId, userRefKey);
  if (typeof event.rpcMethod === 'string') out.rpcMethod = KNOWN_RPC_METHODS.has(event.rpcMethod) ? event.rpcMethod : 'other';
  if (typeof event.tool === 'string') out.tool = knownTools.has(event.tool) ? event.tool : 'other';
  const errorCode = code(event.errorCode);
  if (errorCode) out.errorCode = errorCode;
  const limitedBy = code(event.limitedBy);
  if (limitedBy) out.limitedBy = limitedBy;
  // I2b-S12: only the bounded limiter cause codes pass; never a raw error.
  if (typeof event.cause === 'string' && LIMITER_CAUSES.has(event.cause)) out.cause = event.cause as LimiterUnavailableCause;
  if (typeof event.reason === 'string' && TOKEN_REASONS.has(event.reason)) out.reason = event.reason as TokenRejectReason;
  if (typeof event.latencyMs === 'number' && Number.isFinite(event.latencyMs)) out.latencyMs = Math.max(0, Math.round(event.latencyMs));
  if (typeof event.addressTag === 'string' && ADDRESS_TAG.test(event.addressTag)) out.addressTag = event.addressTag;
  return out;
}

/** REL-01 (D6): the only accepted address-tag shape. */
const ADDRESS_TAG = /^[0-9a-f]{8}$/;

/**
 * REL-01 (D6): the daily-rotating address tag. `bucketKey` is the pre-auth
 * address rule key, which is already a keyed hash of the bucket; the tag is a
 * second keyed hash bound to the UTC day and truncated to 32 bits, so it can
 * only be counted (distinct per client per day), never reversed or linked
 * across days.
 */
export function auditAddressTag(key: string | Buffer, bucketKey: string, now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return createHmac('sha256', key).update(`aura-mcp-address-tag-v1:${day}:${bucketKey}`).digest('hex').slice(0, 8);
}

/**
 * Builds a sink that sanitises every event and hands the JSON line to
 * `write` (default: console.info). A failing writer never breaks a request.
 */
export function createRedactingAuditSink(
  options: {
    write?: (line: string) => void;
    now?: () => Date;
    knownTools?: readonly string[];
    userRefKey?: string;
    /**
     * REL-01 (D7): durable persistence of the SAME sanitized event (the field
     * allowlist above is the only thing that reaches it). Must not throw or
     * block; a failure is the persister's to count, never the request's.
     */
    persist?: (event: SanitizedAuditEvent) => void;
  } = {},
): McpAuditSink {
  const write = options.write ?? ((line: string) => console.info(line));
  const knownTools = new Set(options.knownTools ?? []);
  return (event) => {
    let clean: SanitizedAuditEvent;
    try {
      clean = sanitizeAuditEvent(event, options.now, knownTools, options.userRefKey);
    } catch {
      return; // Audit must never take the request down.
    }
    try {
      // The address tag is for the durable aggregate only, never the log line.
      const { addressTag: _omit, ...line } = clean;
      write(JSON.stringify({ aura_mcp_audit: line }));
    } catch {
      // Audit must never take the request down.
    }
    if (options.persist) {
      try {
        options.persist(clean);
      } catch {
        // Persistence failures are counted by the persister; never thrown here.
      }
    }
  };
}

export const noopAuditSink: McpAuditSink = () => undefined;
