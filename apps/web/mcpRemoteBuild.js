'use strict';
/**
 * AURA-MCP-STG-01 (D5) -- build-time marker for a staging-remote build.
 *
 * next.config.js inlines the result as process.env.AURA_MCP_REMOTE_BUILD. The
 * OAuth routes test that literal next to process.env.NODE_ENV, so in every
 * build where this returns '' (Production, Preview, CI, local `next build`)
 * the authorization server is still dead code that webpack drops (I2a-R1
 * F15). It returns 'staging-remote' only when the build itself runs in the
 * pinned aura-staging project's production target with the explicit opt-in.
 * The runtime gate (lib/mcpAuthGate.ts resolveStagingRemote) re-checks all of
 * this and more on every request; this marker alone enables nothing.
 */
const PRODUCTION_PROJECT_ID = 'prj_iY4xteQOWUNsV85NnbyIylBAba6t';
const STAGING_PROJECT_ID = 'prj_0wR8cnuX0dphdd3ExRGOT0AqcuEa';
const STAGING_REMOTE = 'staging-remote';

function mcpRemoteBuildFlag(env) {
  if (!env || env.VERCEL_PROJECT_ID === PRODUCTION_PROJECT_ID) return '';
  if (env.AURA_MCP_AUTH_MODE !== STAGING_REMOTE) return '';
  if (env.VERCEL_PROJECT_ID !== STAGING_PROJECT_ID || env.VERCEL_ENV !== 'production') return '';
  return STAGING_REMOTE;
}

module.exports = { mcpRemoteBuildFlag, PRODUCTION_PROJECT_ID, STAGING_PROJECT_ID, STAGING_REMOTE };
