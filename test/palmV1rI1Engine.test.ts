/**
 * AURA-PALM-V1R-I1 -- root checks for the V1R engine (development-only, synthetic only, no app consumer):
 *   P. parity with PALM-03-I1 itself: the V1R middle-finger ratio (value + measurement status) and every line state
 *      (placed points or the specific unassessed reason) equal buildPalmFeatureSet over a seeded synthetic sweep;
 *   S. release exclusion: every V1R bundle-guard sentinel is carried by the V1R package and by nothing else under
 *      apps/ or packages/ (so the unconditional guard cannot pass vacuously), and planted V1R content is flagged;
 *   C. the package suite is wired into the required hosted CI job.
 * The package's own suite (packages/palm-reading-engine/v1r/test) covers the library, descriptors, eligibility,
 * the reading contract, the V1R guard and mutation controls. Synthetic only: no image, camera, network or storage.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildPalmFeatureSet } from '../apps/web/lib/palm-analysis/features';

// The engine package is ESM (.mjs); Node >= 22.12 loads it through require().
/* eslint-disable @typescript-eslint/no-var-requires */
const features = require('../packages/palm-reading-engine/v1r/src/features.mjs');
const bridge = require('../packages/palm-reading-engine/v1r/src/e1-bridge.mjs');
const canonical = require('../packages/palm-reading-engine/v1r/src/canonical.mjs');
const hands = require('../packages/palm-reading-engine/v1r/test/fixtures/hands.mjs');
const guard = require('../apps/web/scripts/check-palm-e1-bundle.js');
/* eslint-enable @typescript-eslint/no-var-requires */

const ROOT = path.resolve(__dirname, '..');
let passed = 0;
const failures: string[] = [];
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) passed++;
  else failures.push(`${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 600)}`}`);
}

// ---------------------------------------------------------------- P. parity with I1 (seeded synthetic sweep)
let seed = 20261208;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const jitter = (v: number, d: number) => Math.min(1, Math.max(0, v + (rnd() - 0.5) * d));
const QUALITY = [[], null, undefined, ['blurry'], ['hand-cut-off'], ['palm-not-visible'], ['hand-too-small'], ['too-dark', 'hand-rotated']];
const LABELS = ['Left', 'Right', 'Unknown', undefined];
const randomTrace = () => { const n = 2 + Math.floor(rnd() * 5); const out: [number, number][] = []; let x = -0.1 + rnd() * 0.4, y = rnd() * 1.2; for (let i = 0; i < n; i++) { out.push([x, y]); x += 0.05 + rnd() * 0.3; y += (rnd() - 0.4) * 0.3; } return out; };
let compared = 0, ratioMismatch: unknown[] = [], lineMismatch: unknown[] = [], placedSeen = 0, unusableSeen = 0, statusSeen = new Set<string>();
for (let k = 0; k < 3000; k++) {
  const ratio = 0.6 + rnd() * 0.6;
  const inp = hands.makeInput({ ratio, qualityIssues: QUALITY[k % QUALITY.length], handednessLabel: LABELS[k % LABELS.length], headPts: rnd() < 0.15 ? null : randomTrace(), heartPts: rnd() < 0.15 ? { skip: 'user-cannot-see' } : randomTrace(), lifePts: rnd() < 0.1 ? { unconfirmed: randomTrace() } : randomTrace() });
  if (k % 3 === 1) inp.landmarks = inp.landmarks.map((p: any) => ({ ...p, x: jitter(p.x, 0.04), y: jitter(p.y, 0.04) }));
  if (k % 97 === 5) inp.landmarks = inp.landmarks.slice(0, 20);
  if (k % 89 === 7) inp.landmarks[12] = { ...inp.landmarks[10] };
  const i1 = buildPalmFeatureSet(inp as any);
  if (!i1.ok) { lineMismatch.push({ k, i1errors: (i1 as any).errors }); continue; }
  const snap = canonical.snapshot(inp, 'invalid-input', 'input', 'preserve');
  const fi = bridge.frameFromInput(snap);
  const m = features.middleRatio(snap, fi);
  const want = i1.featureSet.measurements.measurements.middleToPalmRatio as any;
  statusSeen.add(want.status);
  if (m.status !== want.status || m.value !== (want.status === 'unavailable' ? null : want.value)) ratioMismatch.push({ k, v1r: m, i1: { status: want.status, value: want.value } });
  for (const id of ['heart', 'head', 'life']) {
    const v = features.lineState(snap, id, fi.frame);
    const l = (i1.featureSet.lines as any)[id];
    if (v.kind === 'placed') placedSeen++; else if (v.reason === 'trace-unusable') unusableSeen++;
    const same = v.kind === 'placed'
      ? l.provenance === 'user-confirmed' && JSON.stringify(v.points) === JSON.stringify(l.palmPoints)
      : l.provenance === 'unassessed' && (v.reason === 'trace-unusable' ? v.detail === l.reason : v.reason === l.reason);
    if (!same) lineMismatch.push({ k, id, v1r: v, i1: l });
  }
  compared++;
}
console.log(`  parity sweep: ${compared} hands compared; ratio statuses seen ${[...statusSeen].join('/')}; ${placedSeen} placed and ${unusableSeen} unusable traces`);
check(`P1. middle-finger ratio: value and measurement status equal I1 measureHand on ${compared} synthetic hands (measured, uncertain and unavailable all exercised)`, compared >= 2900 && ratioMismatch.length === 0 && ['measured', 'uncertain', 'unavailable'].every((s) => statusSeen.has(s)), { ratioMismatch: ratioMismatch.slice(0, 3), statusSeen: [...statusSeen] });
check(`P2. line states (placed points, or the exact I1 unassessed reason) equal buildPalmFeatureSet for heart, head and life (${placedSeen} placed, ${unusableSeen} unusable)`, lineMismatch.length === 0 && placedSeen > 1000 && unusableSeen > 200, lineMismatch.slice(0, 3));

// ---------------------------------------------------------------- S. release exclusion
const V1R = path.join(ROOT, 'packages/palm-reading-engine/v1r');
const GUARD = path.join(ROOT, 'apps/web/scripts/check-palm-e1-bundle.js');
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (['node_modules', '.next', '.next-dev', '.git'].includes(e.name) ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : /\.(m?[jt]sx?|c?js|json)$/.test(e.name) ? [path.join(d, e.name)] : []));
const shipped = ['src', 'library'].flatMap((d) => walk(path.join(V1R, d))).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const sent: string[] = guard.V1R_SENTINELS;
check('S1. every V1R sentinel occurs in the V1R source or library', Array.isArray(sent) && sent.length >= 5 && sent.every((s) => shipped.includes(s)), sent.filter((s) => !shipped.includes(s)));
const elsewhere = ['apps', 'packages'].flatMap((d) => walk(path.join(ROOT, d))).filter((f) => !f.startsWith(V1R + path.sep) && f !== GUARD).filter((f) => { const t = fs.readFileSync(f, 'utf8'); return sent.some((s) => t.includes(s)); });
check('S2. no V1R sentinel occurs anywhere else under apps/ or packages/ (the guard cannot pass vacuously)', elsewhere.length === 0, elsewhere.map((f) => path.relative(ROOT, f)));
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v1r-scan-'));
  try {
    for (const d of guard.SCAN_DIRS) fs.mkdirSync(path.join(tmp, d), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.next/static/clean.js'), 'console.log("clean")');
    const clean = guard.scan(tmp).hits;
    const lib = fs.readFileSync(path.join(V1R, 'library/packaged-content.mjs'), 'utf8');
    const planted = guard.SCAN_DIRS.map((d: string) => {
      const f = path.join(tmp, d, 'leak.bin');
      fs.writeFileSync(f, Buffer.concat([Buffer.from([0, 255]), Buffer.from(lib.slice(0, 3000)), Buffer.from([0])]));
      const hits = guard.scan(tmp).hits.filter((h: any) => h.file.endsWith(path.join(d, 'leak.bin')));
      fs.rmSync(f);
      return hits.some((h: any) => sent.includes(h.sentinel));
    });
    check('S3. the unconditional release guard flags V1R library content planted in every shipped location, and no hit on clean output', clean.length === 0 && planted.every(Boolean), { clean, planted });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// ---------------------------------------------------------------- C. CI wiring
const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const g5 = ci.slice(ci.indexOf('\n  palm-g5-upload-tests:\n'), ci.indexOf('\n  rel04-chromium-multitab:\n'));
check('C1. the V1R package suite and this file run in the required G5 job, without continue-on-error', /working-directory: packages\/palm-reading-engine\/v1r\n\s+#[^\n]*\n\s+run: node --disallow-code-generation-from-strings --test test\/\*\.test\.mjs/.test(g5) && g5.includes('npx ts-node test/palmV1rI1Engine.test.ts') && !/continue-on-error/.test(g5));

console.log(`\nPALM-V1R-I1 root: ${passed} passed, ${failures.length} failed`);
if (failures.length) { for (const f of failures) console.log(`  FAIL ${f}`); process.exit(1); }
