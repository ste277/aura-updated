// AURA-NUM-C3 (53025) -- build-level exclusion of approved-but-unreleased numerology interpretations.
//
// The runtime gate (isNumerologyAvailable) only HIDES the Numerology view in production; on its own the
// generated interpretation module (packages/numerology/src/interpretations/published.ts) would still be
// bundled into the public page chunk. While the numerology review status is not APPROVED, every PRODUCTION
// build (next build: CI, Vercel Preview and Production) replaces that one module with an empty stand-in
// (published.unpublished.ts). `next dev` keeps the real module for local, non-public review.
// Same mechanism as palmistry-build-exclusion.js (webpack NormalModuleReplacementPlugin, no dependency).
const fs = require('fs');
const path = require('path');

const REVIEW_STATUS_PATH = path.resolve(__dirname, '../../packages/numerology/src/review-status.json');
const INTERPRETATIONS_DIR = path.resolve(__dirname, '../../packages/numerology/src/interpretations');
const STUB_PATH = path.join(INTERPRETATIONS_DIR, 'published.unpublished.ts');
const PUBLISHED_PATH = path.join(INTERPRETATIONS_DIR, 'published.ts');
// The request for the generated module, as written in interpretations/index.ts: './published' (or with .ts).
const PUBLISHED_REQUEST = /^\.[\\/]published(\.ts)?$/;

function isNumerologyApproved() {
  return JSON.parse(fs.readFileSync(REVIEW_STATUS_PATH, 'utf8')).status === 'APPROVED';
}

function isPublishedModuleRequest(resource) {
  return !!resource && typeof resource.request === 'string' && PUBLISHED_REQUEST.test(resource.request) && path.resolve(resource.context || '') === INTERPRETATIONS_DIR;
}

/**
 * 53025 R1: also match AFTER resolution, on the resolved file itself, so a future import of published.ts
 * from any other folder or by any other spelling is swapped too (webpack calls the replacement callback
 * before resolve with `request`/`context`, and after resolve with `createData.resource`).
 */
function isResolvedPublishedModule(resource) {
  const resolved = resource && resource.createData && typeof resource.createData.resource === 'string' ? resource.createData.resource : null;
  return !!resolved && path.resolve(resolved.split('?')[0]) === PUBLISHED_PATH;
}

function replacePublished(resource) {
  if (isPublishedModuleRequest(resource)) resource.request = STUB_PATH;
  if (isResolvedPublishedModule(resource)) resource.createData.resource = STUB_PATH;
}

function applyNumerologyExclusion(config, { dev, webpack, approved = isNumerologyApproved() }) {
  // Fold the approval state into the persistent cache key, so a cache built under one state is never reused
  // for a build under the other.
  if (!dev && config.cache && typeof config.cache === 'object') {
    config.cache.version = `${config.cache.version || ''}|numerology-approved:${approved ? 'yes' : 'no'}`;
  }
  if (dev || approved) return config;
  config.plugins = config.plugins || [];
  config.plugins.push(
    new webpack.NormalModuleReplacementPlugin(/published/, replacePublished)
  );
  return config;
}

module.exports = { applyNumerologyExclusion, isNumerologyApproved, isPublishedModuleRequest, isResolvedPublishedModule, replacePublished, STUB_PATH, PUBLISHED_PATH, REVIEW_STATUS_PATH, INTERPRETATIONS_DIR };
