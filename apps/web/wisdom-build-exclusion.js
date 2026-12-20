// AURA-WISDOM-05 -- build-level exclusion of the development-only Wisdom reading experience.
//
// Its passages are DRAFT: no approval for real users exists. Every PRODUCTION build (next build: CI, Docker, Vercel
// Preview and Production) therefore swaps the only two modules that lead to it for content-free stand-ins:
//   components/WisdomView  -> components/WisdomView.unpublished  (the screen, the Explore row, the evening line)
//   lib/wisdomReading      -> lib/wisdomReading.unpublished      (the only import of the wisdom engine in the app)
// `next dev` keeps the real modules for local review.
//
// Unconditional on purpose: there is no approval state or flag that lets the content in. Publishing it is a separate
// product decision that has to change this file. check-wisdom-bundle.js proves the result in CI and in every Vercel
// build (scripts/vercel-build.sh). Same mechanism as palmistry-build-exclusion.js; no dependency.
const path = require('path');

const REPLACEMENTS = [
  { request: /[\\/]components[\\/]WisdomView(\.tsx)?$/, stub: path.resolve(__dirname, 'components/WisdomView.unpublished.tsx') },
  { request: /[\\/]lib[\\/]wisdomReading(\.ts)?$/, stub: path.resolve(__dirname, 'lib/wisdomReading.unpublished.ts') },
];

function applyWisdomExclusion(config, { dev, webpack }) {
  if (dev) return config;
  // A cache written before this exclusion existed is never reused.
  if (config.cache && typeof config.cache === 'object') config.cache.version = `${config.cache.version || ''}|wisdom-excluded`;
  config.plugins = config.plugins || [];
  for (const { request, stub } of REPLACEMENTS) config.plugins.push(new webpack.NormalModuleReplacementPlugin(request, stub));
  return config;
}

module.exports = { applyWisdomExclusion, REPLACEMENTS };
