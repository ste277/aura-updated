'use strict';
/**
 * AURA-PALM-04-I5-R1 / D6-I1 -- in-memory source mutation for negative controls (test tooling only). Preloaded with
 * `node -r` by test/palm04I5R1Controls.test.ts and test/palmD6I1Controls.test.ts; PALM_I5_CONTROL names one mutation. It rewrites what ts-node reads
 * for ONE source file in this process; nothing on disk changes. An unknown name or a mutation whose target text is
 * missing throws, so a control can never pass vacuously.
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const CAMERA = path.join(ROOT, 'apps/web/lib/palm-analysis/camera.ts');
const READING = path.join(ROOT, 'packages/palm-reading-engine/e1/src/reading.ts');
const GATE = path.join(ROOT, 'test/palmG5I1PrivacyGate.test.ts');
const SCANNER = path.join(ROOT, 'test/support/palmImportIsolation.ts');
const G6 = path.join(ROOT, 'packages/palm-reading-engine/prototype/test/isolation.test.mjs');
const UI = path.join(ROOT, 'apps/web/components/palm-scan/PalmImageInput.tsx');
// The first three are the independent reviewer's 50362 controls, verbatim.
const CONTROLS = {
  'duplicate-acquisition': [CAMERA, '(c: typeof PALM_CAMERA_CONSTRAINTS) => md.getUserMedia!(c) as Promise<PalmStreamLike>', "(c: typeof PALM_CAMERA_CONSTRAINTS) => { void md['getUserMedia']?.(c); return md.getUserMedia!(c) as Promise<PalmStreamLike>; }"],
  'nonvideo-disabled': [CAMERA, "tracks.some((t) => t.kind !== 'video')", "(false && tracks.some((t) => t.kind !== 'video'))"],
  'automatic-start': [UI, 'const unsubscribeCamera = cam.subscribe(setCamera);', "const unsubscribeCamera = cam.subscribe(setCamera); if (cam.support() === 'available') void cam.start();"],
  'preview-failure-ignored': [CAMERA, '(p as Promise<void>).then(undefined, failed);', '(p as Promise<void>).then(undefined, () => undefined);'],
  // D6-I1-R1/R2/R3 guard controls -- retargeted to the R4 authoritative scanner (test/support/palmImportIsolation.ts),
  // same intent as before. A control may patch several sites: [[file, from, to], ...].
  // R1 (50369 F2): side-effect imports no longer recognised (AST import without a clause, and the pre-processor union)
  'd6r1-textual-only-scan': [
    [SCANNER, '    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && isLit(n.moduleSpecifier)) record(n, n.moduleSpecifier);', '    if (((ts.isImportDeclaration(n) && n.importClause) || ts.isExportDeclaration(n)) && n.moduleSpecifier && isLit(n.moduleSpecifier)) record(n, n.moduleSpecifier);'],
    [SCANNER, "    else scan.occurrences.push({ file: rel, role, nodeKind: 'PreProcessedImport'", "    else if (left < 0) scan.occurrences.push({ file: rel, role, nodeKind: 'PreProcessedImport'"],
  ],
  // R2 (50372 F2): decoded static literal values not inspected at all
  'd6r2-no-decoded-strings': [SCANNER, '      if (QUOTE.test(value)) scanText(scan, rel, value, depth + 1, a);', '      if (false) scanText(scan, rel, value, depth + 1, a);'],
  // R3 (50374 F2): the authorized consumer bypasses decoded-literal inspection
  'd6r3-consumer-skips-decoded': [SCANNER, '      if (QUOTE.test(value)) scanText(scan, rel, value, depth + 1, a);', "      if (QUOTE.test(value) && rel !== 'apps/web/components/palm-scan/PalmImageInput.tsx') scanText(scan, rel, value, depth + 1, a);"],
  // R4 (50376 / 50382) controls, one per invariant
  // impersonation: the executable exception accepts static text (a template holding the bytes) instead of an ImportDeclaration
  'r4-binding-ignores-role': [
    [SCANNER, "    if (ex.nodeKind === 'ImportDeclaration' && ts.isImportDeclaration(n) && n.getText(sf) === ex.nodeBytes) found.push({ node: n, anchor: n.getStart(sf) });", "    if (ex.nodeKind === 'ImportDeclaration' && (ts.isImportDeclaration(n) || isStaticText(n)) && (n.getText(sf) === ex.nodeBytes || (isStaticText(n) && n.text.trim() === ex.nodeBytes))) found.push({ node: n, anchor: scan.text.indexOf(ex.anchorBytes, n.getStart(sf)) });"],
    [SCANNER, '  if (nodeAt.length !== 1 || nodeAt[0] !== node.getStart(sf)) return fail(', '  if (nodeAt.length !== 1) return fail('],
  ],
  // split occurrence: the raw bytes no longer have to be at the bound node (a comment copy satisfies the raw half)
  'r4-split-occurrence': [
    [SCANNER, '  if (anchorAt.length !== 1 || anchorAt[0] !== anchor) return fail(', '  if (anchorAt.length < 1) return fail('],
    [SCANNER, '  if (nodeAt.length !== 1 || nodeAt[0] !== node.getStart(sf)) return fail(', '  if (nodeAt.length < 1) return fail('],
  ],
  // nested decoding: only one level of static literals is re-parsed
  'r4-nested-one-level': [SCANNER, '      if (QUOTE.test(value)) scanText(scan, rel, value, depth + 1, a);', '      if (QUOTE.test(value) && depth < 1) scanText(scan, rel, value, depth + 1, a);'],
  // fail-open limits: reaching the nesting or decode limit silently accepts
  'r4-limits-fail-open': [
    [SCANNER, '  if (depth > LIMITS.maxDepth) { scan.incomplete.push(', '  if (depth > LIMITS.maxDepth) { return; scan.incomplete.push('],
    [SCANNER, '  if (decoded === null) hits.push(', '  if (decoded === null) void hits; if (decoded === null) ([] as string[]).push('],
  ],
  // coverage: a G6 target token dropped from the authoritative targets
  'r4-coverage-drops-target': [GATE, "pattern: /AURA_PALM_G6_D0|palm-g6|reading-engine|g6d0/i,", "pattern: /AURA_PALM_G6_D0|palm-g6|reading-engine/i,"],
  // coverage: JSON files (in the G6 and E1 G2 scopes) dropped from the scanner universe
  'r4-coverage-drops-json': [SCANNER, 'export const UNIVERSE_EXT = /\\.(m?[jt]sx?|c?js|json)$/;', 'export const UNIVERSE_EXT = /\\.(m?[jt]sx?|c?js)$/;'],
  // propagation: a scanner failure (exception) must make the suite exit non-zero
  'r4-scanner-throws': [SCANNER, '  const key = `${rel}\\u0000${size}\\u0000${text}`;\n  const hit = cache.get(key);', "  if (rel.endsWith('PalmImageInput.tsx')) throw new Error('R4 control: scanner failure');\n  const key = `${rel}\\u0000${size}\\u0000${text}`;\n  const hit = cache.get(key);"],
  // R5 (50383 / 50384) controls
  // the test scope enumerated one level deep again (the 50383 nested-consumer gap)
  'r5-test-enum-shallow': [GATE, 'const testSources: Src[] = collect(testDir, (n) => TEST_EXT.test(n)).filter(', 'const testSources: Src[] = collect(testDir, (n) => TEST_EXT.test(n), false).filter('],
  // the collector itself stops recursing below the first level
  'r5-collector-shallow': [GATE, "      if (e.isDirectory()) { if (recursive) go(q); }", "      if (e.isDirectory()) { if (recursive && d === baseAbs) go(q); }"],
  // the size limit measured in JavaScript characters instead of bytes (the 50383 multibyte gap)
  'r5-size-by-chars': [SCANNER, '  const size = sourceBytes(text, bytes);', '  const size = text.length;'],
  // R6 (50385 / 50386) controls
  // a symlink in a protected scope is silently skipped (the 50385 link-dir gap) -- retargeted to the R7 policy, same intent
  'r6-dir-symlink-skipped': [GATE, "      if (e.isSymbolicLink()) { problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }", "      if (e.isSymbolicLink()) { continue; }"],
  // a dangling or cyclic symlink is silently skipped -- retargeted to the R7 policy, same intent
  'r6-unresolvable-symlink-skipped': [GATE, "      if (e.isSymbolicLink()) { problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }", "      if (e.isSymbolicLink()) { if (!fs.existsSync(q)) continue; problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }"],
  // malformed JSON accepted by the scanner again (the 50385 public-manifest gap)
  'r6-json-lenient': [SCANNER, '    if (bad !== null) { scan.incomplete.push(', "    if (bad !== null && rel === '') { scan.incomplete.push("],
  // R7 (50387 / 50388): the R6 regular-file exception restored (links to regular files followed and scanned)
  'r7-file-link-exception': [GATE, "      if (e.isSymbolicLink()) { problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }", "      if (e.isSymbolicLink()) { let st: fs.Stats | null = null; try { st = fs.statSync(q); } catch { st = null; } if (st && st.isFile()) { if (accept(e.name)) out.push(readSource(q)); continue; } problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }"],
  // R8 (50389 / 50390) controls
  'r8-preflight-skipped': [GATE, "  const problems = preflight(ROOT, evidence.files, evidence.problems);", "  const problems: string[] = [];"],
  'r8-root-link-followed': [GATE, "    try { st = fs.lstatSync(path.join(rootAbs, r)); } catch { st = null; }", "    try { st = fs.statSync(path.join(rootAbs, r)); } catch { st = null; }"],
  'r8-tracked-excluded-ignored': [GATE, "  else for (const p of indexed) if (p.split('/').slice(0, -1).some(", "  else for (const p of indexed) if (p === '' && p.split('/').slice(0, -1).some("],
  'r8-index-unavailable-accepted': [GATE, "  if (indexed === null) problems.push(", "  if (indexed === null) return problems; if (indexed === null) problems.push("],
  'r8-cov-drops-tracked': [GATE, "[...cached.filter((p) => inScope(p)), ", "[...cached.filter((p) => inScope(p) && !skipped(p)), "],
  // R9 (50391 / 50392) controls
  // the index-existence check skipped: a missing index is accepted again (the 50391 physical-index witness)
  'r9-index-existence-unchecked': [GATE, "    if (!st) { problems.push(`checkout: the Git index does not exist at ${indexPath} -- a successful git ls-files is not evidence of an index (fail closed)`); }", "    if (!st) { void (`checkout: the Git index does not exist at ${indexPath} -- a successful git ls-files is not evidence of an index (fail closed)`); }"],
  // the pinned commit tree ignored as a source of tracked paths
  'r9-tree-ignored': [GATE, "  const files = [...new Set([...ls.stdout.split('\\0').filter(Boolean), ...tree!.stdout.split('\\0').filter(Boolean)])];", "  const files = [...new Set([...ls.stdout.split('\\0').filter(Boolean)])];"],
  // R3: G6 applies its pattern to the raw text only (no decoding)
  'g6r3-no-decode': [G6, '    if (ISOLATION_PATTERN.test(t) || ISOLATION_PATTERN.test(decodeEscapes(t))) hits.push(rel);', '    if (ISOLATION_PATTERN.test(t)) hits.push(rel);'],
  // R3: G6 exempts the authorized consumer as a whole file instead of the one approved line
  'g6r3-consumer-exempt': [G6, '    if (rel === APPROVED_E1_IMPORT.file) {', '    if (rel === APPROVED_E1_IMPORT.file) { continue;'],
  // D6-I1-R1 control (50369 F1), unchanged
  'd6r1-retain-landmarks': [UI, 'return d ? Object.freeze({ width: d.imageWidth, height: d.imageHeight }) : null;', 'return d ? (Object.freeze({ width: d.imageWidth, height: d.imageHeight, landmarks: d.landmarks }) as PanelImageSize) : null;'],
  // D6-I1 controls
  // SCAN-03: retargeted to the V1R reading view (same intent: app-authored interpretation text in an item)
  'd6-app-interpretation': [UI, '<strong>What the tradition says: </strong>{it.tradition.text}</p>', '<strong>What the tradition says: </strong>{it.tradition.text} This shows you will succeed.</p>'],
  'd6-stale-reading': [UI, 'const confirmedValid = !!confirmed && confirmed.key === reviewKey && !cleared;', 'const confirmedValid = !!confirmed && !cleared;'],
  'd6-keep-input': [UI, 'featureSet: deepFreeze(JSON.parse(JSON.stringify(r.featureSet))), reading, at: Date.now() }));', 'featureSet: deepFreeze(JSON.parse(JSON.stringify(r.featureSet))), reading, input: m.toFeatureSetInput({ hand, dominantHand: dominant }), at: Date.now() } as ConfirmedFeatures));'],
  'd6-gate-bypass': [READING, "  if (!confirmedScannerGateOpen()) throw new E1ErrorClass('development-only', 'confirmed-scanner readings exist only in development with the image-input gate open');\n", ''],
  // AURA-PALM-SCAN-03 controls
  // research preview on by default: the initial value AND the per-photo reset (a new photo otherwise resets it to false)
  's03-research-default': [
    [UI, 'const [researchPreview, setResearchPreview] = useState(false);', 'const [researchPreview, setResearchPreview] = useState(true);'],
    [UI, 'setConfirmed(null); setResearchPreview(false);', 'setConfirmed(null); setResearchPreview(true);'],
  ],
  's03-dev-gate-dropped': [UI, 'const options = researchPreview && isDevelopmentBuild() ? ', 'const options = researchPreview ? '],
  's03-research-fallback': [UI, ": { mode: 'publication' };", ": { mode: 'research-preview', researchPreview: true };"],
  's03-option-not-in-key': [UI, "|${researchPreview ? 'research-preview' : 'publication'}`;", '`;'],
  's03-blocked-ignored': [UI, "const blocked = reading.mode === 'publication' && !reading.publicationApproved;", 'const blocked = false;'],
  'd6-synthetic-provenance': [READING, 'return readingFor(input, opts.mode, false);', 'return readingFor(input, opts.mode, true);'],
  'dr1-timeout-removed': [CAMERA, '      previewTimer = timer;\n', ''],
  'dr1-timeout-unguarded': [CAMERA, "        if (previewTimer !== timer) return; // superseded\n        previewTimer = null;\n        if (stream === s && state.epoch === epoch && state.phase === 'live' && !usableFrame(video)) release('error', 'camera-preview-timeout');", "        previewTimer = null;\n        if (state.phase === 'live' && !usableFrame(video)) release('error', 'camera-preview-timeout');"],
  'stale-playback-unguarded': [CAMERA, "if (stream === s && video === el && state.epoch === epoch && showSeq === seq && state.phase === 'live') release('error', 'camera-preview-failed');", "release('error', 'camera-preview-failed');"],
};
const name = process.env.PALM_I5_CONTROL;
const c = CONTROLS[name];
if (!c) throw new Error(`unknown control ${name}`);
const sites = Array.isArray(c[0]) ? c : [c];
const mutated = new Map();
for (const [file, from, to] of sites) {
  const original = mutated.get(file) ?? fs.readFileSync(file, 'utf8');
  if (!original.includes(from)) throw new Error(`control ${name}: target not found in ${path.relative(ROOT, file)}`);
  mutated.set(file, original.replace(from, to));
}
const read = fs.readFileSync;
fs.readFileSync = function (p, ...args) {
  const data = read.call(this, p, ...args);
  const m = mutated.get(path.resolve(String(p)));
  if (m === undefined) return data;
  return typeof data === 'string' ? m : Buffer.from(m);
};
// ES modules (the G6 guard test itself) are not read through fs: an in-memory ESM load hook serves the same mutated
// source for those files (registered once per thread; it reads this module's `mutated` map).
if (!globalThis.__palmControlLoaderRegistered) {
  globalThis.__palmControlLoaderRegistered = true;
  try { require('node:module').register(require('node:url').pathToFileURL(path.join(__dirname, 'palm04I5R1ControlLoader.mjs'))); } catch { /* older Node: ESM controls unsupported */ }
}
module.exports = { CONTROLS, mutated };
