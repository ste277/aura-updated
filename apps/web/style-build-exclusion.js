// AURA-STYLE-BUNDLE-01 -- build-level exclusion of Personal Style content while its review gate is not APPROVED.
//
// The runtime gate (isStyleGuidanceAvailable) only HIDES Personal Style in production; on its own the content
// would still be bundled. While packages/numerology/src/style-review-status.json is not exactly APPROVED --
// including a missing, unreadable or unrecognised status (fail closed) -- every PRODUCTION build (next build:
// CI, Vercel Preview and Production) swaps four modules for content-free stand-ins:
//   packages/numerology/src/styleContent.ts        -> styleContent.unpublished.ts
//   apps/web/components/StyleColourPanel.tsx       -> StyleColourPanel.unpublished.tsx
//   apps/web/components/StyleDailyLine.tsx         -> StyleDailyLine.unpublished.tsx
//   apps/web/components/StyleGuidanceBlocks.tsx    -> StyleGuidanceBlocks.unpublished.tsx
// The review gate, launch check and the ungated gemstone caveat (styleGate.ts) are not swapped, so the ungated
// Ask Aura replies keep working. `next dev` keeps the real modules for local review. The runtime guards stay as
// defence in depth. Same mechanism as numerology-build-exclusion.js (webpack NormalModuleReplacementPlugin,
// matched both before resolution on the request and after resolution on the resolved file).
const fs = require('fs');
const path = require('path');

const REVIEW_STATUS_PATH = path.resolve(__dirname, '../../packages/numerology/src/style-review-status.json');
const NUM_SRC = path.resolve(__dirname, '../../packages/numerology/src');
const COMPONENTS = path.resolve(__dirname, 'components');
// Real module -> stand-in.
const REPLACEMENTS = new Map([
  [path.join(NUM_SRC, 'styleContent.ts'), path.join(NUM_SRC, 'styleContent.unpublished.ts')],
  [path.join(COMPONENTS, 'StyleColourPanel.tsx'), path.join(COMPONENTS, 'StyleColourPanel.unpublished.tsx')],
  [path.join(COMPONENTS, 'StyleDailyLine.tsx'), path.join(COMPONENTS, 'StyleDailyLine.unpublished.tsx')],
  [path.join(COMPONENTS, 'StyleGuidanceBlocks.tsx'), path.join(COMPONENTS, 'StyleGuidanceBlocks.unpublished.tsx')],
]);
const MODULE_NAME = /(?:^|[\\/])(styleContent|StyleColourPanel|StyleDailyLine|StyleGuidanceBlocks)(\.tsx?)?$/;

/** Fail closed: only an exact, readable "APPROVED" opens the build gate. */
function isStyleApproved(statusPath = REVIEW_STATUS_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    return !!parsed && typeof parsed === 'object' && parsed.status === 'APPROVED';
  } catch {
    return false;
  }
}

function stubFor(file) {
  return REPLACEMENTS.get(path.resolve(file.split('?')[0])) || null;
}

/** Before resolution: a request such as './styleContent' or '../components/StyleDailyLine' from any folder. */
function stubForRequest(resource) {
  if (!resource || typeof resource.request !== 'string' || !MODULE_NAME.test(resource.request)) return null;
  const req = resource.request;
  if (!(req.startsWith('.') || path.isAbsolute(req))) return null;
  const base = path.resolve(resource.context || '', req);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`]) {
    const stub = stubFor(candidate);
    if (stub) return stub;
  }
  return null;
}

function replaceStyleModule(resource) {
  const pre = stubForRequest(resource);
  if (pre) resource.request = pre;
  const resolved = resource && resource.createData && typeof resource.createData.resource === 'string' ? resource.createData.resource : null;
  const post = resolved ? stubFor(resolved) : null;
  if (post) resource.createData.resource = post;
}

function applyStyleExclusion(config, { dev, webpack, approved = isStyleApproved() }) {
  // Fold the approval state into the persistent cache key, so a cache built under one state is never reused for
  // a build under the other.
  if (!dev && config.cache && typeof config.cache === 'object') {
    config.cache.version = `${config.cache.version || ''}|style-approved:${approved ? 'yes' : 'no'}`;
  }
  if (dev || approved) return config;
  config.plugins = config.plugins || [];
  config.plugins.push(new webpack.NormalModuleReplacementPlugin(/style|Style/, replaceStyleModule));
  return config;
}

module.exports = { applyStyleExclusion, isStyleApproved, replaceStyleModule, stubFor, stubForRequest, REPLACEMENTS, REVIEW_STATUS_PATH };
