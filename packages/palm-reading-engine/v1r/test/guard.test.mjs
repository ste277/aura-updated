// AURA-PALM-V1R-I1 -- package guard: local, pure processing; one E1 bridge; one approved app consumer (SCAN-03); no E1 change.
// (The authoritative import checks are the privacy gate's B2e/B2f; this is the package's own tripwire.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { V1R_ENGINE } from '../src/identity.mjs';

const V1R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(V1R, '..', '..', '..');
const SRC = path.join(V1R, 'src');
const read = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (['node_modules', '.next', '.next-dev', '.git'].includes(e.name) ? [] : read(path.join(d, e.name))) : [path.join(d, e.name)]));
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const SPEC = /\b(?:from|import|require)\s*\(?\s*(['"`])((?:(?!\1)[^\n\\])+)\1/g;

test('VG1 V1R source has no network, storage, console, camera, file-system, crypto module, clock, randomness or eval; the only process access is the development gate', () => {
  const GATE = "typeof process !== 'undefined' && process.env.NODE_ENV === 'development'";
  for (const f of read(SRC)) {
    let s = strip(fs.readFileSync(f, 'utf8'));
    if (path.basename(f) === 'reading.mjs') { assert.equal(s.split(GATE).length, 2, 'exactly one gate expression'); s = s.replace(GATE, ''); }
    assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|sessionStorage|indexedDB|caches\.|document\.|navigator\.|getUserMedia|console\.|process\b|node:|require\s*\(|Date\b|performance\.|Math\.random|crypto\.|eval\s*\(|new Function|import\.meta|globalThis|setTimeout|setInterval/.test(s), path.basename(f));
  }
});

test('VG2 imports: V1R modules import only each other and the generated library text; exactly one module (e1-bridge.mjs) imports E1, with exactly three statements', () => {
  const bridge = path.join(SRC, 'e1-bridge.mjs');
  for (const f of read(SRC)) {
    const specs = [...fs.readFileSync(f, 'utf8').matchAll(SPEC)].map((m) => m[2]);
    for (const sp of specs) {
      const r = path.resolve(path.dirname(f), sp);
      const local = r.startsWith(SRC + path.sep) || r === path.join(V1R, 'library', 'packaged-content.mjs');
      if (f === bridge) assert.ok(local || r.startsWith(path.join(REPO, 'packages/palm-reading-engine/e1/src') + path.sep), sp);
      else assert.ok(local, `${path.basename(f)} imports ${sp}`);
    }
  }
  const b = fs.readFileSync(bridge, 'utf8');
  assert.deepEqual([...b.matchAll(SPEC)].map((m) => m[2]), ['../../e1/src/construction.mjs', '../../e1/src/descriptors.mjs', '../../e1/src/identity.mjs']);
  assert.ok(!/export\s*\*|export\s*\{[^}]*\}\s*from/.test(b), 'no re-export from E1');
});

// AURA-PALM-SCAN-03 (owner-approved Option A, 2026-12-10): exactly ONE app consumer -- the dev-gated scanner -- with
// exactly this one import, which the two frozen guard tests (G6 isolation, E1 G2) state as an assertion. The approved
// bytes are removed ONCE from exactly those three files before the unchanged pattern is applied; a second copy, any other
// V1R reference in them, or the bytes in any other file is still a hit. (Authoritative: the privacy gate's B2f.)
export const SCAN03_APPROVED_IMPORT = "import { generateV1RReading as readV1R } from '../../../../packages/palm-reading-engine/v1r/src/reading.mjs';";
export const SCAN03_APPROVED_FILES = Object.freeze(['apps/web/components/palm-scan/PalmImageInput.tsx', 'packages/palm-reading-engine/prototype/test/isolation.test.mjs', 'packages/palm-reading-engine/e1/test/guard.test.mjs']);
const V1R_REF = /palm-reading-engine\/v1r|aura\.palm\.v1r|\.\.\/v1r\/|generateV1RReading/;
/** Repo-relative files outside V1R that reference V1R, after the one approved removal per approved file. */
export function v1rConsumers(files) {
  const hits = [];
  for (const [rel, text] of files) {
    let t = text;
    if (SCAN03_APPROVED_FILES.includes(rel)) { const parts = t.split(SCAN03_APPROVED_IMPORT); if (parts.length !== 2) { hits.push(rel); continue; } t = parts.join(''); }
    if (V1R_REF.test(t)) hits.push(rel);
  }
  return hits;
}
test('VG3 no app or other package consumes V1R except the one approved SCAN-03 import (no other import, require, path or identity reference outside the V1R package, the root tests and the release guard); controls', () => {
  const allowed = new Set([path.join(REPO, 'apps/web/scripts/check-palm-e1-bundle.js')]);
  const files = new Map(['apps', 'packages'].flatMap((d) => read(path.join(REPO, d))).filter((f) => /\.(m?[jt]sx?|c?js|json)$/.test(f) && !f.startsWith(V1R + path.sep) && !allowed.has(f))
    .map((f) => [path.relative(REPO, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')]));
  assert.deepEqual(v1rConsumers(files), []);
  for (const rel of SCAN03_APPROVED_FILES) assert.equal(files.get(rel)?.split(SCAN03_APPROVED_IMPORT).length, 2, `${rel} holds the approved import exactly once`);
  const variant = (rel, text) => { const m = new Map(files); m.set(rel, text); return v1rConsumers(m); };
  const app = SCAN03_APPROVED_FILES[0];
  assert.deepEqual(variant(app, `${files.get(app)}\n${SCAN03_APPROVED_IMPORT}`), [app], 'a second copy in the consumer');
  assert.deepEqual(variant(app, `${files.get(app)}\nimport { runPipeline } from '../../../../packages/palm-reading-engine/v1r/src/pipeline.mjs';`), [app], 'another V1R module in the consumer');
  assert.deepEqual(variant('apps/web/components/PalmistryView.tsx', `${files.get('apps/web/components/PalmistryView.tsx')}\n${SCAN03_APPROVED_IMPORT}`), ['apps/web/components/PalmistryView.tsx'], 'the approved bytes in a second app module');
  assert.deepEqual(variant('packages/palmistry/src/x.ts', 'export const id = "aura.palm.v1r-reading";'), ['packages/palmistry/src/x.ts'], 'the V1R identity in another package');
  assert.deepEqual(variant(SCAN03_APPROVED_FILES[1], `${files.get(SCAN03_APPROVED_FILES[1])}\nconst again = "${SCAN03_APPROVED_IMPORT.replace(/"/g, '\\"')}";`), [SCAN03_APPROVED_FILES[1]], 'a second copy in the G6 test');
});

test('VG4 V1R ships no manifest and no network-capable dependency', () => {
  assert.ok(!fs.existsSync(path.join(V1R, 'package.json')));
  assert.ok(!read(V1R).some((f) => /(^|\/)(package\.json|tsconfig[\w.-]*\.json)$/.test(f)));
});

// Review 446 P3: parameter approvals bind to V1R_ENGINE.algorithmVersion, which is maintained by hand. This pin ties the
// version string to the exact descriptor algorithm source, so a code change without a version bump fails here (and a
// bump revokes every parameter approval bound to the old version).
const ALGORITHM_SOURCES = Object.freeze({ 'v1r-descriptors@0.1.1': 'ab50c6d600a8faddd5259e8df8e55659082c6e5e7fddc789a9aadaecc0c4f4df' }); // 0.1.0 -> 0.1.1: review 446 origin side fix
test('VG5 the descriptor algorithm source (features.mjs + origin.mjs) matches the pin for the declared algorithmVersion', () => {
  const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(SRC, 'features.mjs'))).update(fs.readFileSync(path.join(SRC, 'origin.mjs'))).digest('hex');
  assert.equal(ALGORITHM_SOURCES[V1R_ENGINE.algorithmVersion], h, 'the descriptor algorithm changed: bump V1R_ENGINE.algorithmVersion and pin the new source digest');
});
