#!/usr/bin/env node
// AURA-NUM-03-I2 -- post-build guard: the SYNTHETIC numerology fixtures (layout preview only) and any draft
// interpretation content must never be in a production build. Unconditional. Run after `next build`:
//
//   node scripts/check-numerology-bundle.js            (from apps/web)
//
// The fixtures are reachable only through a NODE_ENV !== 'production' dynamic import in NumerologyView, which
// production builds remove. test/num03I2ContentGate.test.ts checks that each SENTINEL really occurs in the
// fixture source (or in draft-only library fields), so this check cannot pass vacuously.
const fs = require('fs');
const path = require('path');

const SENTINELS = [
  'SYNTHETIC_NUMEROLOGY_FIXTURE_V1', // fixture marker constant
  'NUM_CONTENT_SYNTHETIC_PREVIEW', // fixture catalog version
  'Sample Pythagorean theme', // fixture body text
  'DRAFT_PENDING_HUMAN_REVIEW', // draft library review status (never in published content)
];
const SCAN_DIRS = ['.next/static', '.next/server', '.next/standalone'];
function* walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) { if (name !== 'node_modules') yield* walk(full); }
    else if (/\.(js|mjs|cjs|json|html|rsc|txt)$/.test(name)) yield full;
  }
}
function scan(root) {
  const hits = [];
  for (const rel of SCAN_DIRS) {
    for (const file of walk(path.join(root, rel))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const s of SENTINELS) if (text.includes(s)) hits.push({ file: path.relative(root, file), sentinel: s });
    }
  }
  return hits;
}
if (require.main === module) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  if (!fs.existsSync(path.join(root, '.next/static'))) { console.error('[numerology-bundle] no .next/static found -- run `next build` first.'); process.exit(1); }
  const hits = scan(root);
  if (hits.length > 0) {
    console.error('[numerology-bundle] FAIL: synthetic or draft numerology content is in the production build:');
    for (const h of hits.slice(0, 20)) console.error(`  ${h.sentinel}  ->  ${h.file}`);
    process.exit(1);
  }
  console.log(`[numerology-bundle] OK: none of ${SENTINELS.length} synthetic/draft sentinels present in ${SCAN_DIRS.join(', ')}.`);
}
module.exports = { SENTINELS, SCAN_DIRS, scan };
