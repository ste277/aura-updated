#!/usr/bin/env node
'use strict';
/**
 * AURA-MCP-PROD-OPTIN -- compute the reviewed Production activation pins
 * (lib/mcpAuthGate.ts PRODUCTION_ACTIVATION_PINS) from the Production
 * environment, for a separately authorized activation change.
 *
 * Reads only its own process environment (DATABASE_URL, AURA_MCP_OAUTH_JWKS,
 * AURA_MCP_OAUTH_COOKIE_KEYS, AURA_MCP_OAUTH_PAIRWISE_SALT,
 * AURA_MCP_AUDIT_KEY, AUTH_SECRET and the P8 configuration values) and prints
 * ONLY public values: the database host digest, RFC 7638 public-key
 * thumbprints, one-way HMAC commitments and a configuration digest. It never
 * prints, logs or writes a secret, a URL or a key. No network.
 *
 *   node mcp-production-pins.js            Production pins (run with the Production values)
 *   node mcp-production-pins.js --staging  forbidden staging lists (run with the STAGING values)
 */
const { createHash, createHmac } = require('crypto');
const { normalizeHost, parseConnection } = require('./check-db-identity');

const commitment = (role, secret) => createHmac('sha256', secret).update(`aura-mcp-production-key-commitment-v1:${role}`).digest('hex');
const thumbprint = (jwk) => {
  const members = jwk.kty === 'EC' ? { crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y } : { e: jwk.e, kty: jwk.kty, n: jwk.n };
  return createHash('sha256').update(JSON.stringify(members)).digest('base64url');
};
const list = (v) => (v || '').split(',').map((s) => s.trim()).filter(Boolean);
const ROLES = ['cookie', 'pairwise', 'audit', 'session'];
const CONFIG_KEYS = ['AURA_MCP_OAUTH_CLIENTS', 'AURA_MCP_OAUTH_CIMD_CLIENTS', 'AURA_MCP_CLIENT_ADDRESS_SOURCE', 'AURA_MCP_OAUTH_REFRESH_DAYS', 'AURA_MCP_PREAUTH_PER_ADDRESS'];
const configDigest = (env) => createHash('sha256').update(JSON.stringify(CONFIG_KEYS.map((k) => [k, env[k] ?? null]))).digest('hex');

function secretsOf(env) {
  const jwks = JSON.parse(env.AURA_MCP_OAUTH_JWKS || '{"keys":[]}').keys || [];
  const pairwise = (env.AURA_MCP_OAUTH_PAIRWISE_SALT || '').trim();
  const audit = (env.AURA_MCP_AUDIT_KEY || '').trim();
  const session = env.AUTH_SECRET || '';
  const cookies = list(env.AURA_MCP_OAUTH_COOKIE_KEYS);
  if (jwks.length === 0 || cookies.length === 0 || !pairwise || !audit || !session) throw new Error('signing keys, cookie keys, pairwise salt, audit key and AUTH_SECRET are all required');
  return { jwks, secrets: [...cookies.map((k) => ['cookie', k]), ['pairwise', pairwise], ['audit', audit], ['session', session]] };
}

/** The forbidden lists, from the STAGING environment: every staging secret committed under EVERY role. */
function stagingLists(env) {
  const { jwks, secrets } = secretsOf(env);
  return { stagingThumbprints: jwks.map(thumbprint), stagingCommitments: secrets.flatMap(([, v]) => ROLES.map((r) => commitment(r, v))) };
}

/** The Production pins, from the PRODUCTION environment. */
function pins(env) {
  const db = parseConnection(env.DATABASE_URL || '');
  if (!db.ok) throw new Error('DATABASE_URL missing or unparsable');
  const { jwks, secrets } = secretsOf(env);
  return {
    dbHostSha256: [createHash('sha256').update(normalizeHost(db.conn.host), 'utf8').digest('hex')],
    signingKeyThumbprints: jwks.map(thumbprint),
    secretCommitments: secrets.map(([role, v]) => commitment(role, v)),
    configDigest: [configDigest(env)],
  };
}

module.exports = { pins, stagingLists, commitment, thumbprint, configDigest };

if (require.main === module) {
  try {
    const out = process.argv.includes('--staging') ? stagingLists(process.env) : pins(process.env);
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(`mcp-production-pins: ${err instanceof Error ? err.message : 'failed'}\n`);
    process.exit(1);
  }
}
