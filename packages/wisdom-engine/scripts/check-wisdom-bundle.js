#!/usr/bin/env node
// AURA-WISDOM-04 -- post-build guard: the development-only wisdom engine and its DRAFT research
// content must NEVER be part of a production build. Unconditional (no approval state allows the
// research library in). Run after `next build` (CI "Next.js production build" job):
//
//   node ../../packages/wisdom-engine/scripts/check-wisdom-bundle.js .     (from apps/web)
//
// Fails (exit 1) on any sentinel in the built output, or if the build output is missing.
// test/wisdom04Engine.test.ts verifies every sentinel really occurs in the wisdom-engine source and
// nowhere else under apps/ or other packages/, so this check cannot pass vacuously.
const fs = require('fs');
const path = require('path');

const SENTINELS = [
  'aura.wisdom-engine@0.1.0-dev', // engine id
  'wisdom-research-r1@2026-12-08', // research library version
  'PRELIMINARY_PD_NOT_LEGALLY_CLEARED', // research licence status
  'wisdom-publication-register@empty', // publication register version
  'wisdom-reading-r1@2026-12-21', // reading library version (AURA-WISDOM-05)
  'Three words in this long sentence are easy to miss', // Aura explanation, reading library
  'as palm-tree vast will seem', // Pope 1886, Kural 104 (reading library)
  'one should by slow steps become quiescent', // Telang 1882, BG 6.25 (reading library)
  'who have thrown myself on your (indulgence)', // Telang 1882, BG 2.7 (research quotation)
  'Unless to men who work you ill you good repay', // Pope 1886, Kural 987 (research quotation)
  'nothing better for a Kshatriya than a righteous battle', // restricted BG 2.31 (study-only)
  'The fourfold division of castes was created by me', // restricted BG 4.13 (study-only)
  'Learned men grieve not for the living nor the dead', // restricted BG 2.11 (study-only)
  'Death in (performing) one\'s own duty is preferable', // restricted BG 3.35 (study-only)
];
// AURA-WISDOM-05 -- the reading screen's own wording (apps/web/components/WisdomView.tsx): proves that the module swap
// took effect, not only that the passages are absent.
const APP_SENTINELS = ['Neither is part of the text.', 'An evening reading from the '];
// Next's file tracer can copy original sources into the server output even when webpack swapped the module.
const SOURCE_FILES = /(^|[\\/])(wisdomReading|WisdomView)\.tsx?$|[\\/]wisdom-engine[\\/]/;
const SCAN_DIRS = ['.next/static', '.next/server', '.next/standalone'];
function* walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    // Every file, whatever its name: a passage in a copied .ts, a source map or a font is a leak too.
    if (stat.isDirectory()) { if (name !== 'node_modules') yield* walk(full); }
    else yield full;
  }
}
function scan(root) {
  const hits = [];
  let files = 0;
  for (const rel of SCAN_DIRS) {
    for (const file of walk(path.join(root, rel))) {
      files++;
      const text = fs.readFileSync(file, 'utf8');
      for (const s of [...SENTINELS, ...APP_SENTINELS]) if (text.includes(s)) hits.push({ file: path.relative(root, file), sentinel: s });
      if (SOURCE_FILES.test(path.join(path.sep, path.relative(root, file)))) hits.push({ file: path.relative(root, file), sentinel: 'wisdom source file' });
    }
  }
  return { hits, files };
}
if (require.main === module) {
  const root = path.resolve(process.argv[2] || '.');
  if (!fs.existsSync(path.join(root, '.next/static'))) { console.error('[wisdom-bundle] no .next/static found -- run `next build` first.'); process.exit(1); }
  const { hits, files } = scan(root);
  if (hits.length > 0) {
    console.error('[wisdom-bundle] FAIL: the wisdom engine or its research content is in the production build:');
    for (const h of hits.slice(0, 20)) console.error(`  ${h.sentinel}  ->  ${h.file}`);
    process.exit(1);
  }
  console.log(`[wisdom-bundle] OK: none of ${SENTINELS.length + APP_SENTINELS.length} wisdom sentinels present in ${files} files under ${SCAN_DIRS.join(', ')}.`);
}
module.exports = { SENTINELS, APP_SENTINELS, SCAN_DIRS, scan };
