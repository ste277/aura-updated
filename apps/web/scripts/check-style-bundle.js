#!/usr/bin/env node
// AURA-STYLE-BUNDLE-01 -- post-build guard for Personal Style. Run after `next build` (from apps/web):
//
//   node scripts/check-style-bundle.js [appRoot]
//
// Gate not APPROVED (including a missing, unreadable or unrecognised status -- fail closed):
//   - none of the gated Personal Style texts may be in .next/static, .next/server or .next/standalone;
//   - the withheld stand-in marker must be present (style-build-exclusion.js really ran).
// Gate APPROVED:
//   - every gated text is in the build (client or server output) and the stand-in marker is gone everywhere.
//
// The sentinels are every string literal and JSX text in the gated modules (styleContent.ts and the three Style
// components), parsed with the TypeScript compiler, so they always track the reviewed content and the check
// cannot pass vacuously. Strings that also occur in any other app or package source are dropped (shared text is
// not Personal Style content); the ungated gemstone caveat lives in styleGate.ts and is never a sentinel.
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '../../..');
const REVIEW_STATUS_PATH = path.join(REPO, 'packages/numerology/src/style-review-status.json');
const GATED_SOURCES = [
  'packages/numerology/src/styleContent.ts',
  'apps/web/components/StyleColourPanel.tsx',
  'apps/web/components/StyleDailyLine.tsx',
  'apps/web/components/StyleGuidanceBlocks.tsx',
].map((p) => path.join(REPO, p));
const WITHHELD_MARKER = 'NUM_STYLE_WITHHELD_GATE_PENDING';
const SCAN_DIRS = ['.next/static', '.next/server', '.next/standalone'];
const MIN_LENGTH = 16;

function styleApproved(statusPath = REVIEW_STATUS_PATH) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    return !!parsed && typeof parsed === 'object' && parsed.status === 'APPROVED';
  } catch {
    return false;
  }
}

function literalsOf(file) {
  const ts = require('typescript');
  const src = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) out.push(node.text);
    else if (ts.isJsxText(node)) out.push(node.text.replace(/\s+/g, ' '));
    ts.forEachChild(node, visit);
  };
  visit(src);
  return out;
}

function* walk(dir, { sourceOnly = false } = {}) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (name === 'node_modules' || (sourceOnly && name.startsWith('.'))) continue;
      yield* walk(full, { sourceOnly });
    } else if (sourceOnly ? /\.(ts|tsx|js|jsx)$/.test(name) : /\.(js|mjs|cjs|json|html|rsc|txt|body|meta)$/.test(name)) yield full;
  }
}

/**
 * Texts that occur in a gated module AND in some other app/package source. They are not counted as Personal Style
 * content, but only when listed here: any other shared text fails the check, so Style copy duplicated into another
 * file cannot silently drop out of the guard (independent review, finding 1).
 */
const ALLOWED_SHARED_TEXTS = new Set(['business meeting', 'is associated with']);

function otherSourceTexts() {
  const excluded = new Set([...GATED_SOURCES, ...GATED_SOURCES.map((f) => f.replace(/\.(tsx?)$/, '.unpublished.$1'))]);
  return [...walk(path.join(REPO, 'apps/web'), { sourceOnly: true }), ...walk(path.join(REPO, 'packages'), { sourceOnly: true })]
    .filter((f) => !excluded.has(f) && !f.includes(`${path.sep}scripts${path.sep}check-style-bundle.js`))
    .map((f) => ({ file: path.relative(REPO, f), text: fs.readFileSync(f, 'utf8') }));
}

/**
 * Gated texts: string literals / JSX text of the gated modules. Returns { sentinels, sharedUnexpected }: texts that
 * also occur elsewhere are left out of the sentinels, and reported in sharedUnexpected unless allow-listed.
 */
function analyseSentinels(others = otherSourceTexts()) {
  const candidates = new Set();
  for (const f of GATED_SOURCES) {
    for (const t of literalsOf(f)) {
      const s = t.trim();
      if (s.length >= MIN_LENGTH && /[A-Za-z]{3,}.*\s.*[A-Za-z]{3,}/.test(s)) candidates.add(s);
    }
  }
  const sentinels = [];
  const sharedUnexpected = [];
  for (const s of candidates) {
    const where = others.find((o) => o.text.includes(s));
    if (!where) sentinels.push(s);
    else if (!ALLOWED_SHARED_TEXTS.has(s)) sharedUnexpected.push({ text: s, file: where.file });
  }
  return { sentinels, sharedUnexpected };
}

function styleContentSentinels() {
  return analyseSentinels().sentinels;
}

/** A text as it may appear in a minified bundle or a rendered page. */
function variants(t) {
  return [...new Set([t, JSON.stringify(t).slice(1, -1), t.replace(/'/g, "\\'"), t.replace(/'/g, '&#x27;'), t.replace(/&/g, '&amp;')])];
}

function scanBuild(root, sentinels, dirs = SCAN_DIRS) {
  const hits = new Map();
  let marker = false;
  for (const rel of dirs) {
    for (const file of walk(path.join(root, rel))) {
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes(WITHHELD_MARKER)) marker = true;
      for (const s of sentinels) if (!hits.has(s) && variants(s).some((v) => text.includes(v))) hits.set(s, path.relative(root, file));
    }
  }
  return { hits, marker };
}

/** Returns { ok, lines } -- separated from the CLI so tests can run it on a fixture build directory. */
function checkStyleBundle(root, { approved = styleApproved(), sentinels, sharedUnexpected } = {}) {
  if (sentinels === undefined) ({ sentinels, sharedUnexpected } = analyseSentinels());
  const lines = [];
  if (sharedUnexpected && sharedUnexpected.length > 0) {
    lines.push(`[style-bundle] FAIL: ${sharedUnexpected.length} gated Personal Style text(s) also appear outside the gated modules (not excluded by the build):`);
    for (const h of sharedUnexpected.slice(0, 20)) lines.push(`  "${h.text.slice(0, 60)}"  ->  ${h.file}`);
    return { ok: false, lines };
  }
  if (!fs.existsSync(path.join(root, '.next/static'))) return { ok: false, lines: ['[style-bundle] no .next/static found -- run `next build` first.'] };
  if (sentinels.length === 0) return { ok: false, lines: ['[style-bundle] FAIL: no Personal Style sentinels derived -- the check would pass vacuously.'] };
  const { hits, marker } = scanBuild(root, sentinels);
  if (!approved) {
    if (hits.size > 0) {
      lines.push(`[style-bundle] FAIL: gate not APPROVED but ${hits.size} gated Personal Style text(s) are in the build:`);
      for (const [s, f] of [...hits].slice(0, 20)) lines.push(`  "${s.slice(0, 60)}"  ->  ${f}`);
      return { ok: false, lines };
    }
    if (!marker) return { ok: false, lines: [`[style-bundle] FAIL: gate not APPROVED but the withheld stand-in (${WITHHELD_MARKER}) is not in the build.`] };
    lines.push(`[style-bundle] OK: gate not APPROVED; none of ${sentinels.length} gated Personal Style texts in ${SCAN_DIRS.join(', ')}; withheld stand-in present.`);
    return { ok: true, lines };
  }
  const missing = sentinels.filter((s) => !hits.has(s));
  if (missing.length > 0) {
    lines.push(`[style-bundle] FAIL: gate APPROVED but ${missing.length} of ${sentinels.length} reviewed Personal Style texts are missing from the build, e.g.:`);
    for (const s of missing.slice(0, 10)) lines.push(`  "${s.slice(0, 60)}"`);
    return { ok: false, lines };
  }
  if (marker) return { ok: false, lines: [`[style-bundle] FAIL: gate APPROVED but the withheld stand-in (${WITHHELD_MARKER}) is still in the build output.`] };
  lines.push(`[style-bundle] OK: gate APPROVED; all ${sentinels.length} reviewed Personal Style texts are in the build; withheld stand-in absent.`);
  return { ok: true, lines };
}

if (require.main === module) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
  const res = checkStyleBundle(root);
  for (const l of res.lines) (res.ok ? console.log : console.error)(l);
  process.exit(res.ok ? 0 : 1);
}
module.exports = { checkStyleBundle, styleContentSentinels, analyseSentinels, literalsOf, ALLOWED_SHARED_TEXTS, styleApproved, scanBuild, variants, WITHHELD_MARKER, GATED_SOURCES, SCAN_DIRS, REVIEW_STATUS_PATH };
