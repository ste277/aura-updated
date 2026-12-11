#!/usr/bin/env node
'use strict';
/**
 * AURA-MCP-PROD-OPTIN -- compute the reviewed Production activation pins
 * (lib/mcpAuthGate.ts PRODUCTION_ACTIVATION_PINS) from the Production
 * environment, for a separately authorized activation change.
 *
 * Reads only its own process environment (DATABASE_URL, AURA_MCP_OAUTH_JWKS,
 * AURA_MCP_OAUTH_COOKIE_KEYS, AURA_MCP_OAUTH_PAIRWISE_SALT,
 * AURA_MCP_AUDIT_KEY) and prints ONLY public values: the database host digest,
 * RFC 7638 public-key thumbprints and one-way HMAC commitments. It never
 * prints, logs or writes a secret, a URL or a key. No network.
 */
const { createHash, createHmac } = require('crypto');
const { normalizeHost, parseConnection } = require('./check-db-identity');

const commitment = (role, secret) => createHmac('sha256', secret).update(`aura-mcp-production-key-commitment-v1:${role}`).digest('hex');
const thumbprint = (jwk) => {
  const members = jwk.kty === 'EC' ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } : { e: jwk.e, kty: jwk.kty, n: jwk.n };
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
};
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);

function pins(env) {
  const db = parseConnection(env.DATABASE_URL || '');
  if (!db.ok) throw new Error('DATABASE_URL missing or unparsable');
  const jwks = JSON.parse(env.AURA_MCP_OAUTH_JWKS || '{"keys":[]}').keys || [];
  const pairwise = (env.AURA_MCP_OAUTH_PAIRWISE_SALT || '').trim();
  const audit = (env.AURA_MCP_AUDIT_KEY || '').trim();
  if (jwks.length === 0 || list(env.AURA_MCP_OAUTH_COOKIE_KEYS).length === 0 || !pairwise || !audit) throw new Error('signing keys, cookie keys, pairwise salt and audit key are all required');
  return {
    dbHostSha256: [createHash('sha256').update(normalizeHost(db.conn.host), 'utf8').digest('hex')],
    signingKeyThumbprints: jwks.map(thumbprint),
    secretCommitments: [...list(env.AURA_MCP_OAUTH_COOKIE_KEYS).map((k) => commitment('cookie', k)), commitment('pairwise', pairwise), commitment('audit', audit)],
  };
}

module.exports = { pins, commitment, thumbprint };

if (require.main === module) {
  try {
    process.stdout.write(`${JSON.stringify(pins(process.env), null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`mcp-production-pins: ${err instanceof Error ? err.message : 'failed'}\n`);
    process.exit(1);
  }
}
