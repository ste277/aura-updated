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
const G6 = path.join(ROOT, 'packages/palm-reading-engine/prototype/test/isolation.test.mjs');
const UI = path.join(ROOT, 'apps/web/components/palm-scan/PalmImageInput.tsx');
// The first three are the independent reviewer's 50362 controls, verbatim.
const CONTROLS = {
  'duplicate-acquisition': [CAMERA, '(c: typeof PALM_CAMERA_CONSTRAINTS) => md.getUserMedia!(c) as Promise<PalmStreamLike>', "(c: typeof PALM_CAMERA_CONSTRAINTS) => { void md['getUserMedia']?.(c); return md.getUserMedia!(c) as Promise<PalmStreamLike>; }"],
  'nonvideo-disabled': [CAMERA, "tracks.some((t) => t.kind !== 'video')", "(false && tracks.some((t) => t.kind !== 'video'))"],
  'automatic-start': [UI, 'const unsubscribeCamera = cam.subscribe(setCamera);', "const unsubscribeCamera = cam.subscribe(setCamera); if (cam.support() === 'available') void cam.start();"],
  'preview-failure-ignored': [CAMERA, '(p as Promise<void>).then(undefined, failed);', '(p as Promise<void>).then(undefined, () => undefined);'],
  // D6-I1-R1/R2/R3 guard controls -- retargeted to the R3 occurrence scanner (same intent as before). A control may
  // patch several sites: [[file, from, to], ...].
  // R1 (50369 F2): side-effect imports no longer recognised (AST import without a clause, and the scanner union)
  'd6r1-textual-only-scan': [
    [GATE, '    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && isLit(n.moduleSpecifier)) exec(n, n.moduleSpecifier);', '    if (((ts.isImportDeclaration(n) && n.importClause) || ts.isExportDeclaration(n)) && n.moduleSpecifier && isLit(n.moduleSpecifier)) exec(n, n.moduleSpecifier);'],
    [GATE, '    if (left > 0) counted.set(f.fileName, left - 1); else out.push(', "    if (left > 0) counted.set(f.fileName, left - 1); else if (false) out.push("],
  ],
  // R2 (50372 F2): decoded string values not scanned at all
  'd6r2-no-decoded-strings': [GATE, "    if (isLit(n) && !specNodes.has(n) && /\\b(import|export|require)\\b/.test(n.text)) {", '    if (false) {'],
  // R3 (50374 F2): the authorized consumer bypasses decoded-string inspection (privacy gate)
  'd6r3-consumer-skips-decoded': [GATE, "    if (isLit(n) && !specNodes.has(n) && /\\b(import|export|require)\\b/.test(n.text)) {", "    if (rel !== E1_APP_CONSUMER && isLit(n) && !specNodes.has(n) && /\\b(import|export|require)\\b/.test(n.text)) {"],
  // R3: G6 applies its pattern to the raw text only (no decoding)
  'g6r3-no-decode': [G6, '    if (ISOLATION_PATTERN.test(t) || ISOLATION_PATTERN.test(decodeEscapes(t))) hits.push(rel);', '    if (ISOLATION_PATTERN.test(t)) hits.push(rel);'],
  // R3: G6 exempts the authorized consumer as a whole file instead of the one approved line
  'g6r3-consumer-exempt': [G6, '    if (rel === APPROVED_E1_IMPORT.file) {', '    if (rel === APPROVED_E1_IMPORT.file) { continue;'],
  // D6-I1-R1 control (50369 F1), unchanged
  'd6r1-retain-landmarks': [UI, 'return d ? Object.freeze({ width: d.imageWidth, height: d.imageHeight }) : null;', 'return d ? (Object.freeze({ width: d.imageWidth, height: d.imageHeight, landmarks: d.landmarks }) as PanelImageSize) : null;'],
  // D6-I1 controls
  'd6-app-interpretation': [UI, '<strong>What the tradition says: </strong>{it.text.reading}</p>', '<strong>What the tradition says: </strong>{it.text.reading} This shows you will succeed.</p>'],
  'd6-stale-reading': [UI, 'const confirmedValid = !!confirmed && confirmed.key === reviewKey && !cleared;', 'const confirmedValid = !!confirmed && !cleared;'],
  'd6-keep-input': [UI, 'featureSet: deepFreeze(JSON.parse(JSON.stringify(r.featureSet))), reading, at: Date.now() }));', 'featureSet: deepFreeze(JSON.parse(JSON.stringify(r.featureSet))), reading, input: m.toFeatureSetInput({ hand, dominantHand: dominant }), at: Date.now() } as ConfirmedFeatures));'],
  'd6-gate-bypass': [READING, "  if (!confirmedScannerGateOpen()) throw new E1ErrorClass('development-only', 'confirmed-scanner readings exist only in development with the image-input gate open');\n", ''],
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
