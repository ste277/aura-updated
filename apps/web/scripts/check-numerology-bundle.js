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
// AURA-NUM-C3 (53025): while the numerology review gate is not APPROVED, the generated interpretation text
// must not be bundled either (numerology-build-exclusion.js swaps in an empty stand-in). The sentinels are
// taken from the generated module itself, so they always track the current approved content.
const PUBLISHED_PATH = path.resolve(__dirname, '../../../packages/numerology/src/interpretations/published.ts');
const REVIEW_STATUS_PATH = path.resolve(__dirname, '../../../packages/numerology/src/review-status.json');
const WITHHELD_MARKER = 'NUM_CONTENT_WITHHELD_GATE_PENDING';
function publishedContentSentinels() {
  const src = fs.readFileSync(PUBLISHED_PATH, 'utf8');
  const start = src.indexOf('= [');
  const entries = start >= 0 ? JSON.parse(src.slice(start + 2, src.lastIndexOf(']') + 1)) : [];
  const out = new Set();
  for (const e of entries) for (const t of [e.summary, ...(e.themes || []), ...(e.strengths || []), ...(e.challenges || [])]) if (typeof t === 'string' && t.length >= 25) out.add(t);
  return [...out];
}
function numerologyApproved() {
  return JSON.parse(fs.readFileSync(REVIEW_STATUS_PATH, 'utf8')).status === 'APPROVED';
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
  if (!numerologyApproved()) {
    const content = publishedContentSentinels();
    const leaks = [];
    let withheld = false;
    for (const rel of SCAN_DIRS) for (const file of walk(path.join(root, rel))) {
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes(WITHHELD_MARKER)) withheld = true;
      for (const c of content) if (text.includes(c)) leaks.push({ file: path.relative(root, file), sentinel: c.slice(0, 50) });
    }
    if (leaks.length > 0) {
      console.error('[numerology-bundle] FAIL: approved interpretation text is bundled while the numerology gate is not APPROVED:');
      for (const h of leaks.slice(0, 20)) console.error(`  "${h.sentinel}"  ->  ${h.file}`);
      process.exit(1);
    }
    if (!withheld) {
      console.error(`[numerology-bundle] FAIL: gate not APPROVED but the withheld stand-in (${WITHHELD_MARKER}) is not in the build.`);
      process.exit(1);
    }
    console.log(`[numerology-bundle] OK: gate not APPROVED; none of ${content.length} approved-content sentinels bundled; withheld stand-in present.`);
  } else {
    // AURA-NUM-C3 (53027): gate APPROVED -> the approved module must actually ship (every entry's summary in the
    // client bundle) and the withheld stand-in must be gone. Draft/synthetic exclusion above still applies.
    const src = fs.readFileSync(PUBLISHED_PATH, 'utf8');
    const start = src.indexOf('= [');
    const entries = start >= 0 ? JSON.parse(src.slice(start + 2, src.lastIndexOf(']') + 1)) : [];
    const staticText = [...walk(path.join(root, '.next/static'))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const has = (t) => staticText.includes(t) || staticText.includes(JSON.stringify(t).slice(1, -1));
    // 53027 R1: every approved text (summary, themes, strengths, reflections), not just summaries.
    const missing = entries.filter((e) => ![e.summary, ...(e.themes || []), ...(e.strengths || []), ...(e.challenges || [])].every(has));
    if (entries.length === 0 || missing.length > 0) {
      console.error(`[numerology-bundle] FAIL: gate APPROVED but ${entries.length === 0 ? 'the published module is empty' : missing.length + ' approved entries are missing from the client bundle'} (e.g. ${missing.slice(0, 3).map((e) => e.id).join(', ')}).`);
      process.exit(1);
    }
    // 53027 R1: the stand-in must be gone from every build output (client, server, standalone).
    const anyWithheld = SCAN_DIRS.some((rel) => [...walk(path.join(root, rel))].some((f) => fs.readFileSync(f, 'utf8').includes(WITHHELD_MARKER)));
    if (anyWithheld) {
      console.error(`[numerology-bundle] FAIL: gate APPROVED but the withheld stand-in (${WITHHELD_MARKER}) is still in the build output.`);
      process.exit(1);
    }
    console.log(`[numerology-bundle] OK: gate APPROVED; all ${entries.length} approved entries (every text) are in the client bundle; withheld stand-in absent from all build output.`);
  }
}
module.exports = { SENTINELS, SCAN_DIRS, scan, publishedContentSentinels, WITHHELD_MARKER };
