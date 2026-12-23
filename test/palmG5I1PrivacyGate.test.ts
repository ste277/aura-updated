/**
 * AURA-PALM-G5-I1 -- static privacy, isolation and production-gate checks
 * for the palm-image input. Reads real source files and runs the real
 * post-build scanner against temporary trees (negative controls).
 *
 *   npx ts-node test/palmG5I1PrivacyGate.test.ts
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { spawnSync } from 'child_process';
import * as ts from 'typescript';
import { dynamicSites, COMPUTED_KINDS, V1R_SRC_KINDS } from './support/palmDynamicLoad';
import { scanFile, sourceBytes, strictJsonProblem, bindException, occurrencesExcept, referenceHits, decodeFixpoint, LIMITS, UNIVERSE_DIRS, UNIVERSE_SKIP, UNIVERSE_EXT, MANIFEST_NAME, toRel, type ApprovedException, type Binding, type Occurrence, type ReferenceTarget } from './support/palmImportIsolation';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean): void {
  if (condition) { passed++; console.log(`OK   ${label}`); } else { failed++; console.log(`FAIL ${label}`); }
}

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'apps/web');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`])\/\/[^\n'"`]*$/gm, '$1');

// ============================================================ P. D6-I1-R8 (50389) PREFLIGHT -- before ANY traversal or content read
// The protected scopes are validated before every other check in this file (the A-section feature checks included):
//   1. each protected scope root (apps, packages, test) must be a real directory -- a symlinked root is rejected
//      from its own lstat, without being listed, read or followed;
//   2. no symlink anywhere in the repository's protected scopes (directory LISTING only, lstat semantics; no file is
//      read and nothing is followed);
//   3. directory names never exempt tracked code: a Git-indexed file inside an excluded directory (node_modules,
//      .next, .git) is rejected. Untracked dependency installs stay excluded. An unavailable index fails closed.
// Any preflight problem fails the gate immediately, before anything else is inspected.
const PROTECTED_ROOTS = ['apps', 'packages', 'test'];
const indexedForCoverageRef: { fn: (cached: string[], others: string[]) => string[] } = { fn: () => [] }; // R5-COV's tracked/untracked filter (tested in R8-COV)
let preflightOrder = -1; // checks already run when preflight ran on the real repository root (must be 0)
function preflight(rootAbs: string, indexed: string[] | null, checkoutProblems: string[] = []): string[] {
  if (rootAbs === ROOT) preflightOrder = passed + failed;
  const problems: string[] = [];
  const rel = (abs: string) => path.relative(rootAbs, abs).split(path.sep).join('/');
  for (const r of PROTECTED_ROOTS) {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(path.join(rootAbs, r)); } catch { st = null; }
    if (!st) problems.push(`${r}: protected scope root is missing`);
    else if (st.isSymbolicLink()) problems.push(`${r}: protected scope root is a symlink (rejected before traversal)`);
    else if (!st.isDirectory()) problems.push(`${r}: protected scope root is not a directory`);
  }
  if (problems.length) return problems; // nothing below an invalid root is ever listed
  const go = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (UNIVERSE_SKIP.includes(e.name)) continue;
      const q = path.join(d, e.name);
      if (e.isSymbolicLink()) problems.push(`${rel(q)}: symlink inside a protected scope (rejected before any content inspection)`);
      else if (e.isDirectory()) go(q);
    }
  };
  go(rootAbs);
  for (const p of checkoutProblems) problems.push(p);
  if (indexed === null) problems.push('git index unavailable: tracked files inside excluded directories cannot be verified (fail closed)');
  else for (const p of indexed) if (p.split('/').slice(0, -1).some((seg) => UNIVERSE_SKIP.includes(seg))) problems.push(`${p}: Git-indexed file inside an excluded directory (rejected: directory names never exempt tracked code)`);
  return problems;
}
// R9 (50391): the checkout evidence behind the tracked-file check. A successful `git ls-files` is NOT evidence that an
// index exists (with no index file it lists nothing and exits 0), so the evidence is established explicitly:
//   1. the effective index location is resolved by Git itself (`rev-parse --git-path index`: GIT_INDEX_FILE and linked
//      worktrees included) and must be an existing, readable regular file with a valid index header (DIRC, v2-v4);
//   2. Git must then read that index successfully;
//   3. HEAD must resolve to a commit, and the pinned commit TREE is listed as a second authoritative source of tracked
//      paths (the tracked set is the union of the index and the tree).
// Anything that cannot be established is a fail-closed preflight problem.
type CheckoutEvidence = { files: string[] | null; problems: string[] };
function checkoutTracked(rootAbs: string, env: NodeJS.ProcessEnv = process.env): CheckoutEvidence {
  const problems: string[] = [];
  const git = (...a: string[]) => spawnSync('git', a, { cwd: rootAbs, encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024 });
  const ip = git('rev-parse', '--path-format=absolute', '--git-path', 'index');
  const indexPath = ip.status === 0 ? ip.stdout.trim() : '';
  if (!indexPath) problems.push('checkout: Git cannot resolve the index location (fail closed)');
  else {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(indexPath); } catch { st = null; }
    if (!st) { problems.push(`checkout: the Git index does not exist at ${indexPath} -- a successful git ls-files is not evidence of an index (fail closed)`); }
    else if (!st.isFile()) problems.push(`checkout: the Git index at ${indexPath} is not a regular file (fail closed)`);
    else {
      let header: Buffer | null = null, readable = true;
      try { const fd = fs.openSync(indexPath, 'r'); try { const b = Buffer.alloc(12); header = fs.readSync(fd, b, 0, 12, 0) === 12 ? b : null; } finally { fs.closeSync(fd); } } catch { readable = false; }
      if (!readable) problems.push(`checkout: the Git index at ${indexPath} is not readable (fail closed)`);
      else if (!header || header.toString('latin1', 0, 4) !== 'DIRC' || ![2, 3, 4].includes(header.readUInt32BE(4))) problems.push(`checkout: the Git index at ${indexPath} has no valid index header (fail closed)`);
    }
  }
  const ls = git('ls-files', '-z', '--cached');
  if (ls.status !== 0) problems.push(`checkout: Git could not read the index (${String(ls.stderr || '').trim().split('\n')[0]}) (fail closed)`);
  const hc = git('rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  const tree = hc.status === 0 ? git('ls-tree', '-r', '-z', '--name-only', hc.stdout.trim()) : null;
  if (hc.status !== 0) problems.push('checkout: HEAD does not resolve to a commit, so the pinned commit tree is unavailable (fail closed)');
  else if (!tree || tree.status !== 0) problems.push('checkout: the pinned commit tree cannot be listed (fail closed)');
  if (problems.length) return { files: null, problems };
  const files = [...new Set([...ls.stdout.split('\0').filter(Boolean), ...tree!.stdout.split('\0').filter(Boolean)])];
  return files.length ? { files, problems } : { files: null, problems: ['checkout: neither the index nor the pinned commit tree lists any file (fail closed)'] };
}
const gitIndexed = (rootAbs: string, env?: NodeJS.ProcessEnv): string[] | null => checkoutTracked(rootAbs, env).files;
/** For temporary fixture repositories only: the environment without variables that redirect Git elsewhere. */
const cleanGitEnv = (): NodeJS.ProcessEnv => { const e = { ...process.env }; for (const k of ['GIT_INDEX_FILE', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR']) delete e[k]; return e; };
{
  const evidence = checkoutTracked(ROOT);
  const problems = preflight(ROOT, evidence.files, evidence.problems);
  check('P0. preflight: every protected scope root is a real directory, no symlink exists in the protected scopes, the checkout evidence is established (an existing, readable, valid index and the pinned commit tree), and no tracked file hides in an excluded directory -- validated before any traversal or content read', problems.length === 0);
  if (problems.length) { console.log('  preflight:', problems.slice(0, 20)); console.log(`\n${passed} passed, ${failed} failed (stopped at preflight)`); process.exit(1); }
}

const LIB_DIR = 'apps/web/lib/palm-analysis';
const UI_DIR = 'apps/web/components/palm-scan';
const listTs = (rel: string) => fs.readdirSync(path.join(ROOT, rel)).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => `${rel}/${f}`);
const FEATURE_FILES = [...listTs(LIB_DIR), ...listTs(UI_DIR)];
// AURA-PALM-04-I5: the one camera adapter (see A4c)
const CAMERA_ADAPTER = `${LIB_DIR}/camera.ts`;

// ============================================================ A. no network / storage / logging / camera
check('A0. the feature has the expected modules', FEATURE_FILES.length >= 10 && FEATURE_FILES.includes(`${UI_DIR}/PalmImageInput.tsx`) && FEATURE_FILES.includes(`${LIB_DIR}/session.ts`));
for (const file of FEATURE_FILES) {
  const src = strip(read(file));
  check(`A1. ${file}: no fetch() call / XHR / sendBeacon / WebSocket / EventSource`, !/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|navigator\.share/.test(src));
  check(`A2. ${file}: no persistent storage (local/session storage, IndexedDB, cookies, Cache API, OPFS)`, !/localStorage|sessionStorage|indexedDB|document\.cookie|caches\.|getDirectory\(|serviceWorker/.test(src));
  check(`A3. ${file}: no console output (no image or landmark logging)`, !/console\.(log|info|debug|warn|error|trace|table|dir)/.test(src));
  if (file === CAMERA_ADAPTER) {
    // AURA-PALM-04-I5 (owner ticket 50361, plan G-8 / D2) -- SUPERSEDES A4 FOR THIS ONE FILE ONLY. A4 was written for
    // G5-I1, before the planned camera adapter; every other feature file is still held to A4 unchanged. The camera
    // adapter is instead held to the stricter, camera-specific A4c checks below.
    check(`A4c-1. ${file}: the browser camera API is reached in exactly one place (navigator.mediaDevices.getUserMedia)`, (src.match(/\.mediaDevices\b/g) ?? []).length === 1 && (src.match(/getUserMedia!?\(/g) ?? []).length === 2 && /env\.getUserMedia!\(PALM_CAMERA_CONSTRAINTS\)/.test(src));
    check(`A4c-2. ${file}: video only -- the constraints set audio: false and nothing requests audio`, /audio:\s*false as const/.test(src) && (src.match(/audio\s*:/g) ?? []).length === 1);
    check(`A4c-3. ${file}: no recording, still-image grabbing, screen sharing, device listing or device identity`, !/MediaRecorder|ImageCapture|takePhoto|grabFrame|getDisplayMedia|enumerateDevices|deviceId|groupId|\.label\b|getSettings|getCapabilities|captureStream|requestVideoFrameCallback|@capacitor\/camera|capture=|\bcapture:/.test(src));
    check(`A4c-4. ${file}: a stream that carries any non-video track is stopped and refused (fail closed)`, /tracks\.some\(\(t\) => t\.kind !== 'video'\)/.test(src));
  } else {
    check(`A4. ${file}: no camera / media capture`, !/getUserMedia|mediaDevices|capture=|\bcapture:|@capacitor\/camera|ImageCapture/.test(src));
  }
  check(`A5. ${file}: no external URL (no CDN / third-party endpoint)`, !/https?:\/\//.test(src));
  check(`A6. ${file}: no analytics / tracker / API / database access`, !/trackEvent|productEvents|['"`]\/api\/|lib\/db|prisma|getSession/.test(src));
  check(`A7. ${file}: no image encoding for transport (toDataURL / toBlob / FileReader / FormData)`, !/toDataURL|toBlob|convertToBlob|FileReader|FormData|btoa\(/.test(src));
  check(`A8. ${file}: does not import the frozen D1 detector or any crease detector`, !/creases|directional|d1|palm-scan-g4/i.test(src.replace(/PalmPipelineError|PALM_|palm-scan\//g, '')));
}
const ui = strip(read(`${UI_DIR}/PalmImageInput.tsx`));
check('A9. exactly one file input, without a capture attribute', (ui.match(/type="file"/g) ?? []).length === 1 && !/capture/.test(ui));
check('A10. no createObjectURL for the preview (the EXIF-free canvas is shown)', !/createObjectURL/.test(ui));
check('A11. object URLs are only created in the <img> fallback decoder and revoked in finally', (() => { const n = strip(read(`${LIB_DIR}/normalize.ts`)); return /finally\s*\{\s*revoke\(url\);/.test(n) && (n.match(/toUrl\(blob\)/g) ?? []).length === 1; })());
check('A12. the result type carries no landmarks or pixels', (() => { const t = read(`${LIB_DIR}/types.ts`); const r = t.slice(t.indexOf('export interface PalmAnalysisResult'), t.indexOf('export class PalmPipelineError')); return !/landmarks|ImageData|Uint8|canvas|pixels/i.test(r.replace(/NO pixels|no pixels/g, '')); })());
check('A13. the guard records hosts only (never paths, queries or bodies)', /blockedHosts\.push\(host\)/.test(read(`${LIB_DIR}/networkGuard.ts`)) && !/blockedHosts\.push\(url/.test(read(`${LIB_DIR}/networkGuard.ts`)));

// ============================================================ B. isolation / import graph
function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (['node_modules', '.next', '.next-dev', 'android', 'ios', 'cap-shell', 'public'].includes(name)) continue;
    const full = path.join(dir, name);
    const st = fs.lstatSync(full);
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) out.push(full);
  }
  return out;
}
const sources = [...walk(WEB), ...walk(path.join(ROOT, 'packages'))];
const importersOf = (re: RegExp) => sources.filter((f) => re.test(strip(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(ROOT, f).replace(/\\/g, '/')).sort();
check('B1. only PalmistryView imports the Upload Photo component', JSON.stringify(importersOf(/from\s+['"][^'"]*palm-scan\/PalmImageInput['"]/)) === JSON.stringify(['apps/web/components/PalmistryView.tsx']));
const libImporters = importersOf(/from\s+['"][^'"]*lib\/palm-analysis\//);
// AURA-PALM-03-E1-R3 -- EXPLICIT DEVELOPMENT-ONLY PRIVACY-GATE EXCEPTION (owner-authorised 2026-11-26).
// Exactly one file outside palm-scan may import from lib/palm-analysis: the development-only, synthetic-only E1 reading
// interface, which builds the I1 feature set from one synthetic input. The exception is limited to ONE import
// statement of the I1 builder (buildPalmFeatureSet and the PalmFeatureSetInput type) from lib/palm-analysis/features.
// Every other B2 restriction is unchanged, and B2b/B2c below compensate: nothing in apps/web or packages may reach the
// E1 interface, directly or indirectly, and only explicitly listed development/test consumers may import it. The E1
// release guard (apps/web/scripts/check-palm-e1-bundle.js) keeps it out of every shipped artifact.
const E1_READING = 'packages/palm-reading-engine/e1/src/reading.ts';
const E1_BUILDER_IMPORT = "import { buildPalmFeatureSet, type PalmFeatureSetInput } from '../../../../apps/web/lib/palm-analysis/features';";
const E1_READING_CONSUMERS = ['test/palm03E1Engine.test.ts', 'test/palmD6I1Reading.test.ts']; // explicitly scoped development/test consumers
// AURA-PALM-D6-I1 (owner-approved B3, ticket 50368), REPLACED by AURA-PALM-SCAN-03 (owner-approved Option A,
// 2026-12-10): NO app module may import E1. Exactly ONE designated app integration module may import the V1R reading
// entry point, with exactly this one statement (one name, aliased, so the call site never spells the V1R entry name).
// That module is the dev-gated scanner, which every production build swaps for an empty stand-in (B4, G5-R2
// exclusion), and the E1/V1R bundle guard stays unconditional. Every other app, package or test reach into E1 or V1R
// is still refused (B2b, B2e, B2f; SCAN-03 controls S03-N below).
const APP_CONSUMER = `${UI_DIR}/PalmImageInput.tsx`;
const V1R_APP_IMPORT = "import { generateV1RReading as readV1R } from '../../../../packages/palm-reading-engine/v1r/src/reading.mjs';";
// AURA-PALM-D6-I1 (owner-approved, Option A, ticket 50368; SCAN-03: the approved line is now the V1R import) -- the ONE
// B2b scan exception: the frozen G6 isolation guard test states the approved line as an ASSERTION (a string literal naming what it allows), not as an import. Exactly that
// one string literal, once, in exactly that one file, is removed before the import scan; the rest of the file is scanned
// as before, so any real import, any second copy and any other reference there is still a consumer (B2c negatives).
const G6_GUARD_TEST = 'packages/palm-reading-engine/prototype/test/isolation.test.mjs';
const G6_GUARD_ASSERTION = `line: "${V1R_APP_IMPORT}",`;
/** SCAN-03: the former D6-I1 app import (E1), kept only as a negative fixture -- it must now be refused everywhere. */
const FORMER_E1_APP_IMPORT = "import { generateConfirmedScannerReading } from '../../../../packages/palm-reading-engine/e1/src/reading';";
type Src = { rel: string; text: string; bytes?: number };
// AURA-PALM-D6-I1-R4 (ticket 50382, Option R): every import and reference decision below is made by the ONE
// authoritative scanner, test/support/palmImportIsolation.ts (TypeScript AST; occurrence-level; recursive static literal
// inspection; exceptions bound to one parsed node by file, role, node kind, span and exact bytes; fail-closed limits).
// It replaces the R1-R3 in-file scanners. The package guards (G6, E1 G2) are unchanged supplementary tripwires.
type Occ = Occurrence;
const EX_APP: ApprovedException = { id: 'EX-APP', file: APP_CONSUMER, role: 'executable', nodeKind: 'ImportDeclaration', nodeBytes: V1R_APP_IMPORT, anchorBytes: V1R_APP_IMPORT };
const EX_G6: ApprovedException = { id: 'EX-G6', file: G6_GUARD_TEST, role: 'assertion', nodeKind: 'StringLiteral', nodeBytes: JSON.stringify(V1R_APP_IMPORT), anchorBytes: G6_GUARD_ASSERTION, property: 'line' };
// SCAN-03: the E1 guard's G2 states the same approved line as an ASSERTION (`line:` property of its APPROVED object), so
// that it can check the app's only engine line; bound exactly like EX-G6 (one parsed string-literal property, once).
const E1_GUARD_TEST = 'packages/palm-reading-engine/e1/test/guard.test.mjs';
const EX_E1G2: ApprovedException = { id: 'EX-E1G2', file: E1_GUARD_TEST, role: 'assertion', nodeKind: 'StringLiteral', nodeBytes: JSON.stringify(V1R_APP_IMPORT), anchorBytes: G6_GUARD_ASSERTION, property: 'line' };
const EX_BUILDER: ApprovedException = { id: 'EX-BUILDER', file: E1_READING, role: 'executable', nodeKind: 'ImportDeclaration', nodeBytes: E1_BUILDER_IMPORT, anchorBytes: E1_BUILDER_IMPORT };
const APPROVED_EXCEPTIONS = [EX_APP, EX_G6, EX_E1G2, EX_BUILDER];
const exceptionFor = (rel: string) => APPROVED_EXCEPTIONS.find((e) => e.file === rel) ?? null;
/** The scan of a source, with its actual byte size when it was read from disk (R5: the size limit is in bytes). */
const scanOf = (f: Src) => scanFile(f.rel, f.text, f.bytes);
/** The binding for a file's exception (null when the file has none). */
function bindingOf(f: Src): Binding | null { const ex = exceptionFor(f.rel); return ex ? bindException(scanOf(f), ex) : null; }
function importOccurrences(rel: string, text: string): Occ[] { return scanFile(rel, text).occurrences.slice(); }
function moduleSpecifiers(text: string, rel = ''): string[] {
  return [...new Set(importOccurrences(rel, text).map((o) => o.spec))];
}
/** Files whose scan could not complete (limit reached, parse error): always a violation (fail closed). */
function incompleteScans(files: Src[]): string[] { return files.map((f) => scanOf(f)).filter((s) => s.incomplete.length).map((s) => `${s.file}: ${s.incomplete.join('; ')}`); }
/** B2 with the E1-R3 exception: files outside palm-scan that reference lib/palm-analysis (static, dynamic or require). */
const LIB_ROOT = 'apps/web/lib/palm-analysis/';
const isLibSpec = (rel: string, sp: string) => /lib\/palm-analysis\//.test(sp) || (sp.startsWith('.') && `${path.posix.normalize(path.posix.join(path.posix.dirname(rel), sp))}/`.startsWith(LIB_ROOT));
/** Every import / dynamic import / require specifier in `text` that resolves (relatively) into lib/palm-analysis or names it. */
function libRefs(rel: string, text: string): string[] {
  return moduleSpecifiers(text, rel).filter((sp) => isLibSpec(rel, sp));
}
function b2Violations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (f.rel.startsWith(LIB_ROOT)) continue; // inside the lib itself
    if (f.rel.startsWith(`${UI_DIR}/`)) continue;
    const b = f.rel === E1_READING ? bindingOf(f) : null;
    if (f.rel === E1_READING && (!b || !b.ok)) { out.push(`${f.rel} (${b ? b.reason : 'no binding'})`); continue; }
    const refs = occurrencesExcept(scanOf(f), b).filter((o) => isLibSpec(f.rel, o.spec));
    if (refs.length) out.push(f.rel);
  }
  return out;
}
// R5 (50383): ONE recursive collector for every scope the scanner reads -- apps/ and packages/, the repository
// manifests and test/ (all depths). It skips only node_modules, .next and .git, follows symlinked FILES (a package
// guard would read them too) and records each file's actual source size in bytes. Its completeness is checked against
// independent enumerations (find, git) in R5-COV below.
function readSource(abs: string): Src {
  const text = fs.readFileSync(abs, 'utf8');
  let disk = 0;
  try { disk = fs.statSync(abs).size; } catch { /* an in-memory review fixture has no on-disk size: its UTF-8 size counts */ }
  return { rel: toRel(ROOT, abs), text, bytes: sourceBytes(text, disk) };
}
// R7 (50387, owner-approved policy) -- applied by this one collector to every protected scope: EVERY symlink is
// rejected as a fail-closed scope problem, whatever its target (regular file, directory, chain, dangling, cyclic).
// A link is identified from the directory listing itself (lstat semantics) and is never followed, stat()ed or
// resolved. Scope problems fail the gate (R4-0). Dependency directories (node_modules, .next, .git) remain outside the
// scopes and are skipped by name first. A protected scope root that is itself a link is rejected the same way.
const scopeProblems: string[] = [];
function collect(baseAbs: string, accept: (name: string) => boolean, recursive = true, problems: string[] = scopeProblems): Src[] {
  const out: Src[] = [];
  // recursive = false lists only baseAbs's own files (no subdirectory at all); the gate always passes true
  const go = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (UNIVERSE_SKIP.includes(e.name)) continue;
      const q = path.join(d, e.name);
      if (e.isSymbolicLink()) { problems.push(`${toRel(ROOT, q)}: symlink inside a protected scope (rejected; never followed or resolved)`); continue; }
      if (e.isDirectory()) { if (recursive) go(q); } else if (e.isFile() && accept(e.name)) out.push(readSource(q));
    }
  };
  let base: fs.Stats | null = null;
  try { base = fs.lstatSync(baseAbs); } catch { base = null; }
  if (base && base.isSymbolicLink()) problems.push(`${toRel(ROOT, baseAbs) || '.'}: protected scope root is a symlink (rejected; never followed)`);
  else if (base && base.isDirectory()) go(baseAbs);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
// The scanner's file universe (a superset of the gate's former walk): every text source and JSON file under apps/ and
// packages/, at every depth.
function universe(): Src[] {
  return UNIVERSE_DIRS.flatMap((d) => collect(path.join(ROOT, d), (n) => UNIVERSE_EXT.test(n))).sort((a, b) => (a.rel < b.rel ? -1 : 1));
}
const realSources: Src[] = universe();
check('B2. only palm-scan components import lib/palm-analysis (from outside the lib), except the one scoped E1-R3 development builder import', libImporters.length > 0 && libImporters.some((f) => f.startsWith(`${UI_DIR}/`)) && libImporters.every((f) => f.startsWith(`${UI_DIR}/`) || f === E1_READING) && b2Violations(realSources).length === 0);
if (b2Violations(realSources).length) console.log('  B2 violations:', b2Violations(realSources));

const e1Pkg = 'packages/palm-reading-engine/e1/';
/** Whether a specifier written in `fromRel` names the E1 reading interface (resolved, or by its unambiguous path). */
function namesE1(fromRel: string, spec: string): boolean {
  const n = spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec)) : path.posix.normalize(spec);
  return [n, `${n}.ts`].includes(E1_READING) || /(^|\/)palm-reading-engine\/e1\/src\/reading(\.ts)?$/.test(n);
}
/**
 * D6-I1-R4: the occurrences of a file AFTER its approved exception, which is BOUND to one parsed node (file, role, node
 * kind, span, exact bytes; the approved bytes occur in the raw file exactly once, at that node). Only that node's
 * occurrences are removed. A file whose exception does not bind keeps every occurrence and is reported separately.
 */
function approvedRemoved(f: Src): Occ[] {
  const b = bindingOf(f);
  return occurrencesExcept(scanOf(f), b && b.ok ? b : null);
}
/** Every file (none excluded) that reaches the E1 interface through an unapproved occurrence, directly or transitively. */
function e1Reachers(files: Src[]): string[] {
  const byRel = new Set(files.map((f) => f.rel));
  const resolve = (from: string, spec: string): string | null => {
    if (namesE1(from, spec)) return E1_READING;
    if (!spec.startsWith('.')) return null;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
    for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`, `${base}/index.mjs`]) if (byRel.has(c)) return c;
    return base;
  };
  const deps = new Map<string, string[]>();
  for (const f of files) deps.set(f.rel, approvedRemoved(f).map((o) => resolve(f.rel, o.spec)).filter((x): x is string => !!x));
  const reached = new Set<string>([E1_READING]);
  let grew = true;
  while (grew) { grew = false; for (const [k, ds] of deps) if (!reached.has(k) && ds.some((d) => reached.has(d))) { reached.add(k); grew = true; } }
  reached.delete(E1_READING);
  // fail closed: a file whose scan could not complete counts as reaching E1
  for (const f of files) if (scanOf(f).incomplete.length) reached.add(f.rel);
  return [...reached].filter((f) => !f.startsWith(e1Pkg)).sort();
}
/** Whether a specifier names ANY module of the V1R package (SCAN-03: used for the authorized consumer and B2f). */
function namesV1R(fromRel: string, spec: string): boolean {
  const n = spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec)) : path.posix.normalize(spec);
  return n.startsWith('packages/palm-reading-engine/v1r/') || /(^|\/)palm-reading-engine\/v1r(\/|$)/.test(n);
}
/** Whether a specifier names ANY module of the E1 package (used for the authorized consumer: no E1 at all). */
function namesE1Package(fromRel: string, spec: string): boolean {
  const n = spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec)) : path.posix.normalize(spec);
  return namesE1(fromRel, spec) || n.startsWith(e1Pkg) || /(^|\/)palm-reading-engine\/e1(\/|$)/.test(n);
}
/** D6-I1-R4: every approved exception binds to its one parsed node (role, kind, span, exact bytes; raw bytes once, there). */
function bindingViolations(files: Src[]): string[] {
  const out: string[] = [];
  for (const ex of APPROVED_EXCEPTIONS) {
    const f = files.find((x) => x.rel === ex.file);
    if (!f) { out.push(`${ex.id}: ${ex.file} missing`); continue; }
    const b = bindException(scanOf(f), ex);
    if (!b.ok) out.push(b.reason);
  }
  return out;
}
check('B2b-e1g2. (SCAN-03) the E1 guard G2\'s approved assertion binds to exactly one parsed `line:` string-literal property whose bytes are the approved bytes, and those bytes occur in the raw file exactly once, at that node', bindingViolations(realSources).filter((r) => r.startsWith('EX-E1G2')).length === 0);
check('B2b-g6. (D6-I1-R4) the G6 guard test\'s approved assertion binds to exactly one parsed `line:` string-literal property whose bytes are the approved bytes, and those bytes occur in the raw file exactly once, at that node', bindingViolations(realSources).filter((r) => r.startsWith('EX-G6')).length === 0);
/** D6-I1-R4 / SCAN-03: the authorized consumer's approved V1R import binds to its one ImportDeclaration node, and NOTHING
 *  else in the file names the E1 package or the V1R package -- no other import and no import text, at any depth, in any
 *  spelling. The approved node itself names V1R (its exact bytes), never E1: zero E1 app consumers. */
function appImportViolations(files: Src[]): string[] {
  const app = files.find((f) => f.rel === APP_CONSUMER);
  if (!app) return [`${APP_CONSUMER}: missing`];
  const b = bindException(scanOf(app), EX_APP);
  if (!b.ok) return [b.reason];
  const rest = occurrencesExcept(scanOf(app), b).filter((o) => namesE1Package(app.rel, o.spec) || namesV1R(app.rel, o.spec));
  if (rest.length) return [`${APP_CONSUMER}: ${JSON.stringify(rest.map((o) => `${o.role}@${o.depth}:${o.nodeKind}:${o.spec}`))}`];
  return aliasMisuse(scanOf(app), b);
}
/** SCAN-03: the bound import's local alias may only be CALLED, exactly ONCE, directly inside the consumer's
 *  `confirmFeatures` handler (where the reading is made at confirmation). Any other use (re-export, assignment, passing
 *  it on, a shorthand property, a type query, a second call such as an exported wrapper -- review 455 P2-2) would hand
 *  the V1R entry to a second consumer that no import scan sees, so it is refused. Checked on the parsed source: every
 *  identifier spelled like the alias must be the import's own binding (inside the bound node) or the callee of that one
 *  call expression. */
const V1R_APP_ALIAS = 'readV1R';
const V1R_APP_CALLER = 'confirmFeatures';
const V1R_APP_OWNER = 'PalmTracingPanel';
function aliasMisuse(scan: ReturnType<typeof scanOf>, b: Binding): string[] {
  const sf = scan.sf;
  if (!sf) return [`${scan.file}: not parsed`];
  const out: string[] = [];
  let calls = 0;
  const visit = (n: any) => {
    if (ts.isIdentifier(n) && n.text === V1R_APP_ALIAS) {
      const p = n.parent;
      const inImport = n.getStart(sf) >= b.nodeStart && n.end <= b.nodeEnd && ts.isImportSpecifier(p) && p.name === n;
      const called = ts.isCallExpression(p) && p.expression === n;
      if (called) {
        calls++;
        // review 455 delta P2-a: bound to the exact site -- `const out = readV1R(...)` whose NEAREST enclosing function
        // is the `confirmFeatures` arrow, itself declared directly in the PalmTracingPanel component (a closure,
        // callback or second function of the same name inside or beside it does not qualify)
        const isFn = (a: any) => ts.isArrowFunction(a) || ts.isFunctionExpression(a) || ts.isFunctionDeclaration(a) || ts.isMethodDeclaration(a) || ts.isGetAccessor(a) || ts.isSetAccessor(a) || ts.isConstructorDeclaration(a);
        const nearestFn = (from: any) => { for (let a: any = from.parent; a; a = a.parent) if (isFn(a)) return a; return null; };
        const decl = p.parent;
        const fn = nearestFn(p);
        const site = fn && ts.isArrowFunction(fn) && ts.isVariableDeclaration(fn.parent) && ts.isIdentifier(fn.parent.name) && fn.parent.name.text === V1R_APP_CALLER ? fn : null;
        const owner = site ? nearestFn(site.parent) : null;
        // review 455 delta R2 P2-a: the owner is the ONE top-level PalmTracingPanel declaration (parent: the source
        // file), and confirmFeatures is a direct statement of its body (not nested in a block, factory or closure)
        const confirmStmt = site ? site.parent.parent.parent : null; // ArrowFunction -> VariableDeclaration -> List -> VariableStatement
        const okSite = ts.isVariableDeclaration(decl) && decl.initializer === p && ts.isIdentifier(decl.name) && decl.name.text === 'out' && (decl.parent.flags & ts.NodeFlags.Const) !== 0
          && !!site && !!owner && ts.isFunctionDeclaration(owner) && owner.name?.text === V1R_APP_OWNER && owner.parent === sf
          && !!confirmStmt && ts.isVariableStatement(confirmStmt) && !!owner.body && owner.body.statements.includes(confirmStmt);
        if (!okSite) out.push(`${scan.file}: the V1R alias is called other than as \`const out = ${V1R_APP_ALIAS}(...)\` directly in ${V1R_APP_OWNER}'s ${V1R_APP_CALLER}`);
      }
      if (!inImport && !called) out.push(`${scan.file}: the V1R alias is used other than as a direct call (${ts.SyntaxKind[p.kind]} at ${n.getStart(sf)})`);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (calls !== 1) out.push(`${scan.file}: the V1R alias must be called exactly once (found ${calls})`);
  let callers = 0;
  const countDecl = (n: any) => { if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) || ts.isPropertyAssignment(n) || ts.isMethodDeclaration(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === V1R_APP_CALLER) callers++; ts.forEachChild(n, countDecl); };
  countDecl(sf);
  if (callers !== 1) out.push(`${scan.file}: exactly one declaration may be named ${V1R_APP_CALLER} (found ${callers})`);
  let owners = 0;
  const countOwner = (n: any) => { if ((ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) && n.name && ts.isIdentifier(n.name) && n.name.text === V1R_APP_OWNER) owners++; ts.forEachChild(n, countOwner); };
  countOwner(sf);
  if (owners !== 1) out.push(`${scan.file}: exactly one declaration may be named ${V1R_APP_OWNER} (found ${owners})`);
  return out;
}
check('B2b-app. (SCAN-03) the designated app module names NO E1 module, and names V1R in exactly one occurrence: the approved executable import, bound to its ImportDeclaration node (no other import or import text, any depth, any spelling)', appImportViolations(realSources).length === 0);
if (appImportViolations(realSources).length) console.log('  app import:', appImportViolations(realSources));
const productionReachers = e1Reachers(realSources);
check('B2b. compensating: no application or other production-facing module in apps/web or packages imports the E1 reading interface, directly or indirectly', productionReachers.length === 0);
if (productionReachers.length) console.log('  reachers:', productionReachers);
const testDir = path.join(ROOT, 'test');
// this file's own negative fixtures contain import strings, so it is excluded from the consumer scan
// R5 (50383): EVERY depth of test/ (nested support modules and fixtures included) -- only this file is excluded
const TEST_EXT = /\.(m?[jt]sx?|c?js)$/;
const GATE_REL = toRel(ROOT, __filename);
const testSources: Src[] = collect(testDir, (n) => TEST_EXT.test(n)).filter((f) => f.rel !== GATE_REL);
const testConsumers = e1Reachers([...realSources, ...testSources]);
check('B2b. only explicitly scoped development/test consumers import the E1 reading interface', JSON.stringify(testConsumers) === JSON.stringify(E1_READING_CONSUMERS));
if (JSON.stringify(testConsumers) !== JSON.stringify(E1_READING_CONSUMERS)) console.log('  consumers:', testConsumers);
// R5/R6: reading.ts IS the single pipeline -- it binds the I1 builder at load and requires an OWN data property
// { synthetic: true }, captured once and then validated (identity.mjs), before any work
const e1Src = (f: string) => read(path.posix.join(path.posix.dirname(E1_READING), f));
check('B2b. the E1 reading interface stays synthetic-only and development-only (refuses without an own { synthetic: true })', /^const BUILD: \(input: PalmFeatureSetInput\) => Any = buildPalmFeatureSet;$/m.test(read(E1_READING)) && /const opts = requireSyntheticOptions\(options, \['synthetic', 'mode'\]\); \/\/ 1\. before any work/.test(read(E1_READING)) && /snap = captureOwnData\(options, \{ code: 'synthetic-required'[\s\S]*if \(snap\.synthetic !== true\) refuse\('synthetic must be exactly true'\);/.test(e1Src('identity.mjs')) && /DEVELOPMENT ONLY\. SYNTHETIC ONLY\./.test(read(E1_READING)) && !require('fs').existsSync(require('path').join(ROOT, path.posix.dirname(E1_READING), 'engine-core.mjs')));
check('B2b-d6. (D6-I1) the confirmed-scanner entry requires its own { confirmedScanner: true } declaration AND the development gate, and its output is marked non-synthetic', /const opts = requireConfirmedScannerOptions\(options, \['confirmedScanner', 'mode'\]\); \/\/ 1\. before any work\n\s+if \(!confirmedScannerGateOpen\(\)\) throw new E1ErrorClass\('development-only'/.test(read(E1_READING)) && /return process\.env\.NODE_ENV === 'development' && process\.env\.NEXT_PUBLIC_AURA_PALM_IMAGE_INPUT === 'g5-i1-dev';/.test(read(E1_READING)) && /return readingFor\(input, opts\.mode, false\);/.test(read(E1_READING)) && /if \(snap\.confirmedScanner !== true\) refuse\('confirmedScanner must be exactly true'\);/.test(e1Src('identity.mjs')));
// B2c -- negative regressions: unauthorised imports still fail B2 / B2b
const readingText = read(E1_READING);
const neg: Array<[string, Src[], 'b2' | 'closure' | 'app' | 'clean']> = [
  ['another package imports lib/palm-analysis', [{ rel: 'packages/other/x.ts', text: "import { measureHand } from '../../apps/web/lib/palm-analysis/measurements';" }], 'b2'],
  ['an app module dynamically imports lib/palm-analysis', [{ rel: 'apps/web/lib/other.ts', text: "const m = await import('./palm-analysis/features');" }], 'b2'],
  ['a module requires lib/palm-analysis', [{ rel: 'apps/web/app/x.ts', text: "const f = require('../lib/palm-analysis/quality');" }], 'b2'],
  ['the E1 interface imports a different lib module', [{ rel: E1_READING, text: readingText.replace("lib/palm-analysis/features'", "lib/palm-analysis/measurements'") }], 'b2'],
  ['the E1 interface imports more than the builder', [{ rel: E1_READING, text: readingText.replace('import { buildPalmFeatureSet, type PalmFeatureSetInput }', 'import { buildPalmFeatureSet, palmFrameFromLandmarks, type PalmFeatureSetInput }') }], 'b2'],
  ['the E1 interface adds a second lib reference', [{ rel: E1_READING, text: `${readingText}\nconst q = require('../../../../apps/web/lib/palm-analysis/quality');` }], 'b2'],
  ['an app module imports the E1 interface', [{ rel: 'apps/web/app/page.tsx', text: "import { generateSyntheticReading } from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['an app module reaches it indirectly', [{ rel: 'apps/web/lib/helper.ts', text: "export * from '../../../packages/palm-reading-engine/e1/src/reading';" }, { rel: 'apps/web/app/page.tsx', text: "import { x } from '../lib/helper';" }], 'closure'],
  ['an unlisted test imports it', [{ rel: 'test/other.test.ts', text: "import { generateSyntheticReading } from '../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  // D6-I1 (B3) negatives: the amendment admits exactly one module and one statement
  ['a second app module imports the confirmed-scanner entry', [{ rel: 'apps/web/components/PalmistryView.tsx', text: `${read('apps/web/components/PalmistryView.tsx')}\nimport { generateConfirmedScannerReading } from '../../../packages/palm-reading-engine/e1/src/reading';` }], 'closure'],
  ['another palm-scan file imports the E1 interface', [{ rel: `${UI_DIR}/Other.tsx`, text: "import { generateConfirmedScannerReading } from '../../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['(SCAN-03) the designated module imports E1 (the synthetic entry) instead of V1R', [{ rel: APP_CONSUMER, text: read(APP_CONSUMER).replace(V1R_APP_IMPORT, "import { generateConfirmedScannerReading, generateSyntheticReading } from '../../../../packages/palm-reading-engine/e1/src/reading';") }], 'app'],
  ['the designated module adds a second E1 reference', [{ rel: APP_CONSUMER, text: `${read(APP_CONSUMER)}\nconst e1 = require('../../../../packages/palm-reading-engine/e1/src/packaged.mjs');` }], 'app'],
  // Option A negatives: the G6 guard-test exception covers only its one assertion string
  ['the G6 guard test really imports the E1 interface', [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\nimport { generateConfirmedScannerReading as g } from '../../e1/src/reading';` }], 'closure'],
  ['(SCAN-03) the G6 guard test carries the former D6-I1 E1 import string', [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\nconst again = ${JSON.stringify(FORMER_E1_APP_IMPORT)};` }], 'closure'],
  ['(SCAN-03) the designated module restores the former D6-I1 E1 import beside the V1R import', [{ rel: APP_CONSUMER, text: `${read(APP_CONSUMER)}\n${FORMER_E1_APP_IMPORT}` }], 'app'],
  ['the G6 guard test requires the E1 interface', [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\nconst r = require('../../e1/src/reading');` }], 'closure'],
  ['(SCAN-03) another package test file uses the former E1 assertion text', [{ rel: 'packages/palm-reading-engine/prototype/test/other.test.mjs', text: `const x = { line: ${JSON.stringify(FORMER_E1_APP_IMPORT)}, };` }], 'closure'],
  // D6-I1-R1 (50369 F2): the independently demonstrated bypass, and every import form, in the G6 guard test and elsewhere
  ['F2 bypass: a side-effect import of E1 in the G6 guard test', [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\nimport '../../e1/src/reading.ts';` }], 'closure'],
  ['a side-effect import of E1 in an app module', [{ rel: 'apps/web/lib/side.ts', text: "import '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a named import of E1', [{ rel: 'apps/web/lib/named.ts', text: "import { generateConfirmedScannerReading } from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a default import of E1', [{ rel: 'apps/web/lib/dflt.ts', text: "import reading from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a namespace import of E1', [{ rel: 'apps/web/lib/ns.ts', text: "import * as e1 from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a dynamic import of E1 (literal path)', [{ rel: 'apps/web/lib/dyn.ts', text: "export const load = () => import('../../../packages/palm-reading-engine/e1/src/reading');" }], 'closure'],
  ['a require of E1 (literal path)', [{ rel: 'packages/other/req.js', text: "const e1 = require('../palm-reading-engine/e1/src/reading');" }], 'closure'],
  ['a star re-export of E1', [{ rel: 'apps/web/lib/rex.ts', text: "export * from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a named re-export of E1', [{ rel: 'apps/web/lib/rex2.ts', text: "export { generateConfirmedScannerReading as g } from '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a multi-line import of E1', [{ rel: 'apps/web/lib/ml.ts', text: "import {\n  generateConfirmedScannerReading,\n} from\n  '../../../packages/palm-reading-engine/e1/src/reading';" }], 'closure'],
  ['a side-effect import of lib/palm-analysis outside palm-scan (B2)', [{ rel: 'apps/web/lib/side2.ts', text: "import './palm-analysis/features';" }], 'b2'],
  // D6-I1-R2 (50372 F2): statically represented import text, in any spelling, is an import reference
  ["R2: the 50372 escaped-quote fixture (double-quoted string, escaped double quotes)", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const reviewImportFixture = \"import \\\"../../e1/src/reading.ts\\\";\";" }], 'closure'],
  ["R2: single-quoted string with escaped single quotes", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = 'import \\'../../e1/src/reading.ts\\';';" }], 'closure'],
  ["R2: a static template literal", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = `import '../../e1/src/reading.ts';`;" }], 'closure'],
  ["R2: a \\u escape spelling \"import\"", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = \"\\u0069mport '../../e1/src/reading.ts';\";" }], 'closure'],
  ["R2: a \\u{...} code-point escape", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = \"\\u{69}mport '../../e1/src/reading.ts';\";" }], 'closure'],
  ["R2: \\x escapes in the module path", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = \"import '..\\x2f..\\x2fe1\\x2fsrc\\x2freading.ts';\";" }], 'closure'],
  ["R2: require text in a string", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = \"require('../../e1/src/reading.ts')\";" }], 'closure'],
  ["R2: dynamic-import text in a template literal", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = `import('../../e1/src/reading')`;" }], 'closure'],
  ["R2: re-export text in a string", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const f = 'export * from \"../../e1/src/reading\";';" }], 'closure'],
  ["R2: the approved assertion re-spelled with \\u0027 quotes (decodes to the approved line, but is not the exact approved text)", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const x = { line: \"import { generateConfirmedScannerReading } from \\u0027../../../../packages/palm-reading-engine/e1/src/reading\\u0027;\", };" }], 'closure'],
  ['R2: escaped import text in an app module', [{ rel: 'apps/web/lib/esc.ts', text: "export const t = \"import \\\"../../../packages/palm-reading-engine/e1/src/reading\\\";\";" }], 'closure'],
  ["R2 positive: unrelated prose strings that merely mention import, export or reading", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const a = 'Import the photo from the camera, then export the reading.'; const b = \"reading.ts\"; const c = `require nothing`;" }], 'clean'],
  ["R2 positive: import text for an unrelated module", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const a = \"import '../../e1/src/sha256.mjs';\"; const b = `import x from './other';`;" }], 'clean'],
  ["R2 positive: a template literal with a substitution is not statically decoded (bounded scope)", [{ rel: G6_GUARD_TEST, text: `${read(G6_GUARD_TEST)}\n` + "const m = 'reading'; const t = `import '../../e1/src/${m}.ts';`;" }], 'clean'],
];
const neg2 = neg;
for (const [name, files, kind] of neg2) {
  const all = [...realSources.filter((f) => !files.some((g) => g.rel === f.rel)), ...files];
  if (kind === 'clean') { // a POSITIVE control: must NOT be flagged
    const flagged = e1Reachers([...all, ...testSources]).filter((f) => !E1_READING_CONSUMERS.includes(f));
    check(`B2c. positive: ${name} -> accepted`, flagged.length === 0);
    continue;
  }
  const failed = kind === 'b2' ? b2Violations(all).length > 0 : kind === 'app' ? appImportViolations(all).length > 0 : e1Reachers([...all, ...testSources]).filter((f) => !E1_READING_CONSUMERS.includes(f)).length > 0;
  check(`B2c. negative: ${name} -> fails`, failed);
}
// ============================================================ B2m. D6-I1-R3 bounded matrix (50374 F2)
// Every location in scope x every executable form and every static spelling of import text naming E1 must be rejected;
// unrelated imports and text, and the two exact approved occurrences, must stay accepted. The fixture lines are built
// here from the relative path for each location (test data, not guarded code).
{
  const BS = '\\';
  const locations: Array<[string, string]> = [
    ['ordinary app module', 'apps/web/lib/r3-matrix.ts'],
    ['the authorized consumer', APP_CONSUMER],
    ['the G6 assertion test', G6_GUARD_TEST],
    ['a test module (test/)', 'test/r3-matrix.test.ts'],
    ['a package test module', 'packages/palm-reading-engine/prototype/test/r3-matrix.test.mjs'],
  ];
  const specFor = (rel: string) => { const r = path.posix.relative(path.posix.dirname(rel), 'packages/palm-reading-engine/e1/src/reading'); return r.startsWith('.') ? r : `./${r}`; };
  const escU = (x: string) => x.replace(/-/g, `${BS}u002d`);
  const escX = (x: string) => x.replace(/\//g, `${BS}x2f`);
  const escCp = (x: string) => x.replace(/-/g, `${BS}u{2d}`);
  const forms = (sp: string): Array<[string, string]> => [
    ['named import', `import { generateConfirmedScannerReading as m1 } from '${sp}';`],
    ['default import', `import m2 from '${sp}';`],
    ['namespace import', `import * as m3 from '${sp}';`],
    ['side-effect import', `import '${sp}';`],
    ['dynamic import (literal)', `export const m4 = () => import('${sp}');`],
    ['require (literal)', `const m5 = require('${sp}');`],
    ['star re-export', `export * from '${sp}';`],
    ['named re-export', `export { generateSyntheticReading as m6 } from '${sp}';`],
    ['plain string', `const m7 = "import '${sp}';";`],
    ['escaped-quote string', `const m8 = "import ${BS}"${sp}${BS}";";`],
    ['single-quoted escaped string', `const m9 = 'import ${BS}'${sp}${BS}';';`],
    ['unicode-escaped string', `const m10 = "import '${escU(sp)}';";`],
    ['hex-escaped string', `const m11 = "import '${escX(sp)}';";`],
    ['code-point-escaped string', `const m12 = "import '${escCp(sp)}';";`],
    ['fixed template literal', `const m13 = ${'`'}import '${sp}';${'`'};`],
    ['escaped executable specifier', `import * as m14 from '${escU(sp)}';`],
  ];
  const withFile = (list: Src[], rel: string, line: string): Src[] => {
    const cur = list.find((f) => f.rel === rel);
    return [...list.filter((f) => f.rel !== rel), { rel, text: `${cur ? cur.text : ''}\n${line}\n` }];
  };
  const violated = (rel: string, line: string): boolean => {
    const prod = rel.startsWith('test/') ? realSources : withFile(realSources, rel, line);
    const tests = rel.startsWith('test/') ? withFile(testSources, rel, line) : testSources;
    return appImportViolations(prod).length > 0 || e1Reachers(prod).length > 0 || JSON.stringify(e1Reachers([...prod, ...tests])) !== JSON.stringify(E1_READING_CONSUMERS);
  };
  let cells = 0, detected = 0;
  const missed: string[] = [];
  for (const [where, rel] of locations) for (const [form, line] of forms(specFor(rel))) { cells++; if (violated(rel, line)) detected++; else missed.push(`${where} x ${form}`); }
  check(`B2m. matrix: all ${cells} cells (5 locations x ${forms('.').length} forms) are rejected -- executable forms and every static spelling, the authorized consumer and the G6 test included`, detected === cells && cells === 5 * 16);
  if (missed.length) console.log('  missed:', missed);
  const acceptedPositives = locations.filter(([, rel]) => !violated(rel, `import { x } from './r3-unrelated';\nconst t1 = "import the reading from the engine";\nconst t2 = ${'`'}import './r3-unrelated';${'`'};\nconst t3 = "${BS}u0072eading";`));
  check('B2m. positive: unrelated imports and unrelated (escaped) text are accepted in every location', acceptedPositives.length === locations.length);
  if (acceptedPositives.length !== locations.length) console.log('  positives flagged:', locations.filter((l) => !acceptedPositives.includes(l)).map((l) => l[0]));
  check('B2m. positive: the exact approved occurrences are accepted, each exactly once (clean tree passes every B2b check)', appImportViolations(realSources).length === 0 && e1Reachers(realSources).length === 0 && JSON.stringify(e1Reachers([...realSources, ...testSources])) === JSON.stringify(E1_READING_CONSUMERS));
  check('B2m. negative: the approved import a second time in the authorized consumer is rejected', violated(APP_CONSUMER, V1R_APP_IMPORT));
  check('B2m. negative: (SCAN-03) the former E1 assertion text in the G6 test is rejected', violated(G6_GUARD_TEST, `const again = { line: ${JSON.stringify(FORMER_E1_APP_IMPORT)}, };`));
}
// ============================================================ R4. D6-I1-R4 (50382, Option R): the authoritative scanner
// Reference targets: the combined isolation targets of the supplementary package guards, enforced here authoritatively
// (G6 = prototype/test/isolation.test.mjs ISOLATION_PATTERN and its manifest check; E1 G2 = e1/test/guard.test.mjs G2).
const inAppsOrPackages = (rel: string) => /^(apps|packages)\//.test(rel);
const T_G6: ReferenceTarget = { id: 'G6 target', pattern: /AURA_PALM_G6_D0|palm-g6|reading-engine|g6d0/i, exemptPrefixes: ['packages/palm-reading-engine/'], exemptFiles: [], appliesTo: inAppsOrPackages };
const T_E1: ReferenceTarget = { id: 'E1 G2 target', pattern: /palm-reading-engine\/e1|aura\.palm\.e1|composeFromObservations|generateE1Reading/, exemptPrefixes: ['packages/palm-reading-engine/'], exemptFiles: ['apps/web/scripts/check-palm-e1-bundle.js'], appliesTo: inAppsOrPackages };
const T_MANIFEST: ReferenceTarget = { id: 'manifest target', pattern: /palm-reading-engine|reading-engine-prototype/, exemptPrefixes: ['packages/palm-reading-engine/'], exemptFiles: [], appliesTo: (rel) => MANIFEST_NAME.test(path.posix.basename(rel)) };
// ============================================================ V1R. AURA-PALM-V1R-I1 (owner decision V-1, Option A, 2026-12-08)
// The V1R engine (packages/palm-reading-engine/v1r) is a separate, development-only package. It may reuse exactly six
// exported E1 helpers, read-only, through exactly three import statements in exactly one module (the bridge). Each
// statement is an exception BOUND to its one parsed ImportDeclaration node (file, role, kind, span, exact bytes; the
// bytes occur once in the raw file, at that node). Authoritatively here:
//   B2e -- nothing in apps/ or packages/ outside E1 reaches into the E1 package (any module, executable or as import
//          text at any depth, any spelling) except the three bound V1R bridge statements (SCAN-03: EX-APP and EX-G6 no
//          longer name E1, so B2e has no app exception at all). The frozen G6 guard test is SHA-pinned (R4-COV-a); its static-text fixtures are not
//          occurrences for B2e (its executable occurrences are), and EX-G6 still binds its approved assertion.
//   B2f -- nothing in apps/ or packages/ outside V1R reaches into V1R (tests may), except exactly ONE bound app
//          consumer (SCAN-03, owner-approved Option A): EX-APP in PalmImageInput.tsx, plus EX-G6 and EX-E1G2, the two
//          guard-test assertions (frozen G6 isolation test, E1 guard G2) that state that one approved line.
const V1R_PKG = 'packages/palm-reading-engine/v1r/';
const V1R_BRIDGE = 'packages/palm-reading-engine/v1r/src/e1-bridge.mjs';
const V1R_APPROVED_HELPERS = ['frameFromInput', 'fingerBasesFromInput', 'placeTraceFromInput', 'headSlope', 'heartEndingZone', 'captureOwnData'];
const V1R_BRIDGE_IMPORTS = [
  "import { frameFromInput, fingerBasesFromInput, placeTraceFromInput } from '../../e1/src/construction.mjs';",
  "import { headSlope, heartEndingZone } from '../../e1/src/descriptors.mjs';",
  "import { captureOwnData } from '../../e1/src/identity.mjs';",
];
const EX_V1R: ApprovedException[] = V1R_BRIDGE_IMPORTS.map((line, i) => ({ id: `EX-V1R-${i + 1}`, file: V1R_BRIDGE, role: 'executable', nodeKind: 'ImportDeclaration', nodeBytes: line, anchorBytes: line }));
const B2E_EXCEPTIONS: ApprovedException[] = [...EX_V1R];
/** SCAN-03: the only V1R references allowed outside V1R (apps/ and packages/): the one bound app import and the two guard
 *  assertions that state it (G6 isolation test, E1 guard G2). */
const B2F_EXCEPTIONS: ApprovedException[] = [EX_APP, EX_G6, EX_E1G2];
const T_V1R: ReferenceTarget = { id: 'V1R target', pattern: /palm-reading-engine\/v1r|aura\.palm\.v1r|generateV1RReading/, exemptPrefixes: [V1R_PKG], exemptFiles: ['apps/web/scripts/check-palm-e1-bundle.js'], appliesTo: inAppsOrPackages };
/** Occurrences of a file after removing every exception node of that file that BINDS (each exception bound on its own). */
function afterBoundExceptions(f: Src, exceptions: ApprovedException[]): { occ: Occ[]; unbound: string[] } {
  const scan = scanOf(f);
  const bound: Binding[] = [];
  const unbound: string[] = [];
  for (const ex of exceptions.filter((e) => e.file === f.rel)) { const b = bindException(scan, ex); if (b.ok) bound.push(b); else unbound.push(b.reason); }
  const occ = scan.occurrences.filter((o) => !bound.some((b) => (o.start === b.nodeStart && o.end === b.nodeEnd) || (o.start >= b.nodeStart && o.end <= b.nodeEnd && o.start >= 0)));
  return { occ, unbound };
}
/** B2e: unapproved references into the E1 package from apps/ and packages/ outside E1 (bound exceptions removed). */
function e1BoundaryViolations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (!inAppsOrPackages(f.rel) || f.rel.startsWith(e1Pkg)) continue;
    const { occ, unbound } = afterBoundExceptions(f, B2E_EXCEPTIONS);
    if (f.rel === V1R_BRIDGE) out.push(...unbound);
    for (const o of occ) {
      if (f.rel === G6_GUARD_TEST && o.role === 'static-text') continue;
      if (namesE1Package(f.rel, o.spec)) out.push(`${f.rel}: ${o.role}@${o.depth}:${o.nodeKind}:${o.spec}`);
    }
  }
  for (const ex of EX_V1R) if (!files.some((f) => f.rel === ex.file)) out.push(`${ex.id}: ${ex.file} missing`);
  return out;
}
/** B2f: references into V1R from apps/ and packages/ outside V1R, after removing the two BOUND SCAN-03 exception nodes
 *  (EX-APP, EX-G6). An exception that does not bind removes nothing and is itself a violation (fail closed). */
function v1rIsolationViolations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (!inAppsOrPackages(f.rel) || f.rel.startsWith(V1R_PKG)) continue;
    const { occ, unbound } = afterBoundExceptions(f, B2F_EXCEPTIONS);
    out.push(...unbound);
    for (const o of occ) if (namesV1R(f.rel, o.spec)) out.push(`${f.rel}: ${o.role}@${o.depth}:${o.nodeKind}:${o.spec}`);
  }
  for (const ex of B2F_EXCEPTIONS) if (!files.some((f) => f.rel === ex.file)) out.push(`${ex.id}: ${ex.file} missing`);
  return out;
}
/** B2g (V1R-I1 review P1-1): COMPUTED module loading is invisible to the literal-specifier scanner, so it is refused
 *  outright in apps/ and packages/ outside E1 (E1 has its own G3 rule): import()/require() with a computed argument,
 *  `require` used as a value, createRequire, workers, eval/Function. The only exceptions are the pre-existing sites in
 *  the engine package's development tooling (baseline, negative controls, three prototype tests), each bound by its
 *  EXACT node text and count: a new site, a changed site or a new file is refused. The V1R engine source (v1r/src) is
 *  stricter: no import() or require of any kind, no import.meta, and its static imports must stay inside V1R or be
 *  the three bound bridge statements. */
const LEGACY_COMPUTED_LOADS: Record<string, string[]> = {
  "packages/palm-reading-engine/baseline/build-constructed-fixtures.mjs": ["import(pathToFileURL(path.join(r11, 'src/engine.mjs')).href)", "import(pathToFileURL(path.join(r11, 'src/schema.mjs')).href)", "import(pathToFileURL(path.join(here, 'src/geometry.mjs')).href)", "import(pathToFileURL(path.join(here, 'src/schema.mjs')).href)", "import(pathToFileURL(path.join(here, 'fixtures/synthetic-fixtures.mjs')).href)", "import(pathToFileURL(path.join(here, 'test/oracle.mjs')).href)"],
  "packages/palm-reading-engine/baseline/build-loop-fixtures.mjs": ["import(pathToFileURL(path.join(r11, 'src/engine.mjs')).href)", "import(pathToFileURL(path.join(r11, 'src/schema.mjs')).href)", "import(pathToFileURL(path.join(here, 'src/schema.mjs')).href)", "import(pathToFileURL(path.join(here, 'fixtures/synthetic-fixtures.mjs')).href)", "import(pathToFileURL(path.join(here, 'test/oracle.mjs')).href)"],
  "packages/palm-reading-engine/baseline/build-r1-5-loop-fixtures.mjs": ["import(pathToFileURL(path.join(scratch, 'schema-derived.mjs')).href)", "import(pathToFileURL(path.join(here, 'src/schema.mjs')).href)", "import(pathToFileURL(path.join(r11, 'src/engine.mjs')).href)", "import(pathToFileURL(path.join(here, 'fixtures/synthetic-fixtures.mjs')).href)", "import(pathToFileURL(path.join(here, 'test/oracle.mjs')).href)"],
  "packages/palm-reading-engine/baseline/check-coverage-contract.mjs": ["import(pathToFileURL(path.join(here, '..', 'prototype', 'test', f)).href)", "import(pathToFileURL(path.join(d, f)).href)"],
  "packages/palm-reading-engine/baseline/differential.mjs": ["import(pathToFileURL(path.join(path.resolve(dir), f)).href)"],
  "packages/palm-reading-engine/baseline/fixture-campaigns.mjs": ["import(pathToFileURL(path.join(path.resolve(dir), f)).href)"],
  "packages/palm-reading-engine/baseline/reproduce-r1-2-findings.mjs": ["import(pathToFileURL(path.join(a, 'src/engine.mjs')).href)", "import(pathToFileURL(path.join(b, 'src/engine.mjs')).href)", "import(pathToFileURL(path.join(b, 'fixtures/synthetic-fixtures.mjs')).href)"],
  "packages/palm-reading-engine/baseline/verify-engine-equivalence.mjs": ["import(pathToFileURL(path.resolve('prototype/src/schema.mjs')).href)"],
  "packages/palm-reading-engine/baseline/verify-protected-and-changes.mjs": ["import(pathToFileURL(path.resolve('prototype/src/schema.mjs')).href)"],
  "packages/palm-reading-engine/baseline/verify-rv02-unchanged.mjs": ["import(pathToFileURL(path.join(dir, 'src', 'rules.mjs')).href)"],
  "packages/palm-reading-engine/baseline/write-expected-identity.mjs": ["import(pathToFileURL(path.resolve('prototype/test/campaign-core.mjs')).href)"],
  "packages/palm-reading-engine/negative-controls/run-negative-controls.mjs": ["import(new URL('../prototype/test/campaign-core.mjs', import.meta.url).href)"],
  "packages/palm-reading-engine/prototype/test/g6-i1-adapter.test.mjs": ["import(pathToFileURL(guard).href)"],
  "packages/palm-reading-engine/prototype/test/r1-5-hardening.test.mjs": ["import(new URL('../../vendor/AURA_PALM_G6_D0_R1_1_INPUT_AND_GEOMETRY_HARDENING/prototype/src/engine.mjs', import.meta.url).href)"],
  "packages/palm-reading-engine/prototype/test/r1-hardening.test.mjs": ["import(pathToFileURL(g6).href)"],
};
/** Review 446 N-3: a bound legacy site is a general-purpose loader (its argument is a variable), so binding its text
 *  alone does not fix what it loads. Each legacy file is therefore pinned BYTE FOR BYTE: any edit (a new caller, a
 *  changed variable, a path into E1 or V1R) is refused until the gate is updated after review. */
const LEGACY_FILE_PINS: Record<string, string> = {
  "packages/palm-reading-engine/baseline/build-constructed-fixtures.mjs": "1c1f18b8f89db3e2818decf624daf4325443ca54140e19eff7c7d110715c8930",
  "packages/palm-reading-engine/baseline/build-loop-fixtures.mjs": "f8b307d9c462a97a79dabc8b20e59646bd64a79b99fd5646ddcb4c6cfc16a01a",
  "packages/palm-reading-engine/baseline/build-r1-5-loop-fixtures.mjs": "a07af16a83779f95cfaf718e8f9eaa2468ef6667cf39c5d01a344958b7f18c1b",
  "packages/palm-reading-engine/baseline/check-coverage-contract.mjs": "65ba5214656a7b52c984fbbab101d8f858e21d98d2e94cb62e4113c6347b0dc5",
  "packages/palm-reading-engine/baseline/differential.mjs": "a71045cf00ed94b7736b0bb9fac4079c52eb25f129b1cca4f8713681a5e02122",
  "packages/palm-reading-engine/baseline/fixture-campaigns.mjs": "1336bb803452b60fdf161686acd992f82b3fe185db8a63588d9161aed1a61a02",
  "packages/palm-reading-engine/baseline/reproduce-r1-2-findings.mjs": "df916f195b075aa23628672288d14e9026cf17d57f639a804b3155c72544860b",
  "packages/palm-reading-engine/baseline/verify-engine-equivalence.mjs": "551fb33ce0f32cf7a09bcdd23081a4dc2a218bbcb430fcd0ee7fb5b437aaa5b3",
  "packages/palm-reading-engine/baseline/verify-protected-and-changes.mjs": "7d29bc06d123f0dc7fcf613bf2257b908caf840a5b4b6d83adb511c3b541b5e7",
  "packages/palm-reading-engine/baseline/verify-rv02-unchanged.mjs": "b2197a92b3f47106a3167e23ee4360dd9ed30795afd476af8d9e02e8fc2be85b",
  "packages/palm-reading-engine/baseline/write-expected-identity.mjs": "b7cfc2a1ba53397cd801a60bf7507aab1384b26c13c2e9742586ec900e76f585",
  "packages/palm-reading-engine/negative-controls/run-negative-controls.mjs": "5d53cf259f37d10849655401e7ac3b74ec7e9e61114691d997e2dc4806a47793",
  "packages/palm-reading-engine/prototype/test/g6-i1-adapter.test.mjs": "ec3abcf7b19c9be2930449b9f860ae9169bba2e17130f83f5a241eed061b5ea4",
  "packages/palm-reading-engine/prototype/test/r1-5-hardening.test.mjs": "01751296083447cfd4b16a5ab52fa98a0a26b4c72634136c9c90c91271cd32e0",
  "packages/palm-reading-engine/prototype/test/r1-hardening.test.mjs": "dba5c2bbae75b46b8eb43ee027a25a77970c34dc96faf8fb3bdb56739072692e",
};
/** Source extensions that are code but outside the scanner's universe (review 446 Q9): refused under apps/ and packages/. */
const UNSCANNED_CODE_EXT = /\.(cts|ctsx|mtsx|es6|jsm)$/;
/** Review 446 S-1: static detection of code generation is open-ended (the Function constructor is reachable without
 *  naming it), so the V1R engine's source and library are pinned BYTE FOR BYTE here, as a required check: any change
 *  -- including a new file -- fails the gate until it is reviewed and re-pinned. The package suite also runs with
 *  --disallow-code-generation-from-strings (CI), so eval / Function from strings throws at run time. */
const V1R_SOURCE_PINS: Record<string, string> = {
  "packages/palm-reading-engine/v1r/library/approval-register.json": "18fd6729d5d4e26d1970f6f6b528ca1a4f7edd84fe81acf9b5acff1f55bb7422",
  "packages/palm-reading-engine/v1r/library/dev-parameters.json": "ef18af37a44d0c9ddc09942db86959655cd69bcf865bf201e003b224a0990059",
  "packages/palm-reading-engine/v1r/library/generate-packaged-content.mjs": "ed0ba96135c5de4ed74338c129ee6494c1944b35817d8a33b424b7caca157648",
  "packages/palm-reading-engine/v1r/library/packaged-content.mjs": "518b2e6f1630a5168c8599cca761ed1df57b286065050981df92b8b77e197ffd",
  "packages/palm-reading-engine/v1r/library/research-catalogue.json": "b4c9bb888bd231a6e2c21cc0b2caabcd869d1660b516755272a9c87438a47188",
  "packages/palm-reading-engine/v1r/src/canonical.mjs": "88aae80e59e1dc1186be8bcf4cdb57124e89e18242cf7fcc7c1d7b4ee50b5ae3",
  "packages/palm-reading-engine/v1r/src/compose.mjs": "199e93891c14f86cdb236167b37b586cb2bc60e13be987b893ddb0cbd9b84d92",
  "packages/palm-reading-engine/v1r/src/e1-bridge.mjs": "3979db2f54913d2417b87014605eb25490121bdbca8a71d821515433b3c233b7",
  "packages/palm-reading-engine/v1r/src/eligibility.mjs": "b552abd5cfdcef5896c60d245c1f1d302783d7a08e4055df52bf643ff5ba7e47",
  "packages/palm-reading-engine/v1r/src/features.mjs": "4906c70e0d392d71a3b74be451ad92eb50e1f9e79584aca62abf31a5991db121",
  "packages/palm-reading-engine/v1r/src/identity.mjs": "83293379b099c113ba110e29ade30f445814aee81f7dc52bad92cb28b3cbf5a4",
  "packages/palm-reading-engine/v1r/src/library.mjs": "5ef018c6968e92224fcc3866aca61e3f5979f79d29f4c88d58258411ecfc5299",
  "packages/palm-reading-engine/v1r/src/origin.mjs": "c16b35c0bc380cebe575b94ed199b30c4e4fca1e7bb2cdefc2c7bc5e027d9828",
  "packages/palm-reading-engine/v1r/src/packaged.mjs": "a0edad392d067957dd82e82c52fae52efad5040d1c8682579c269f8d040f6039",
  "packages/palm-reading-engine/v1r/src/pipeline.mjs": "78eeee45b64eb4fbc3d86c7a6f6c1ba507f5c0caadea6ac42c2ccd4313b77ba4",
  "packages/palm-reading-engine/v1r/src/reading.mjs": "fb2e93f62ebe894b4bba7090effe4f7b2997f10104128f9f5f8ccc088356a46b",
  "packages/palm-reading-engine/v1r/src/sha256.mjs": "3c929e6ed123c898e080220c4680c7d519a1d0ca3f5882471a8816e2a1751708",
};
/** SHA-256 of a text, memoised (pure; many control trees share the same file texts). */
const textHashCache = new Map<string, string>();
const textSha = (t: string) => { let h = textHashCache.get(t); if (h === undefined) { h = crypto.createHash('sha256').update(t).digest('hex'); textHashCache.set(t, h); } return h; };
let v1rPinMemo: string[] | null = null; // the on-disk tree does not change during one gate run
function v1rPinViolations(): string[] {
  if (v1rPinMemo) return v1rPinMemo;
  const out: string[] = [];
  v1rPinMemo = out;
  const walkV = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => { const q = path.join(d, e.name); return e.isSymbolicLink() ? [`${toRel(ROOT, q)} (symlink)`] : e.isDirectory() ? walkV(q) : [toRel(ROOT, q)]; });
  const actual = ['src', 'library'].flatMap((d) => walkV(path.join(ROOT, V1R_PKG, d))).sort();
  const want = Object.keys(V1R_SOURCE_PINS).sort();
  if (JSON.stringify(actual) !== JSON.stringify(want)) out.push(`V1R source file set differs: ${JSON.stringify(actual.filter((f) => !want.includes(f)).concat(want.filter((f) => !actual.includes(f))))}`);
  for (const rel of want) if (fs.existsSync(path.join(ROOT, rel)) && crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex') !== V1R_SOURCE_PINS[rel]) out.push(`${rel}: changed (pinned bytes; review and re-pin)`);
  return out;
}
/** The same pin applied to an in-memory tree (controls): a V1R source/library file whose text differs from its pin. */
function v1rTreePinViolations(files: Src[]): string[] {
  return files.filter((f) => /^packages\/palm-reading-engine\/v1r\/(src|library)\//.test(f.rel)).filter((f) => !Object.prototype.hasOwnProperty.call(V1R_SOURCE_PINS, f.rel) || textSha(f.text) !== V1R_SOURCE_PINS[f.rel]).map((f) => `${f.rel}: not the pinned V1R bytes`);
}
let unscannedMemo: string[] | null = null; // computed once per gate run (the on-disk tree does not change)
const V1R_SRC = `${V1R_PKG}src/`;
function dynamicLoadViolations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (!inAppsOrPackages(f.rel) || f.rel.startsWith(e1Pkg)) continue;
    const strict = f.rel.startsWith(V1R_SRC);
    const allowed = [...(strict ? [] : LEGACY_COMPUTED_LOADS[f.rel] ?? [])];
    if (!strict && Object.prototype.hasOwnProperty.call(LEGACY_COMPUTED_LOADS, f.rel) && textSha(f.text) !== LEGACY_FILE_PINS[f.rel]) out.push(`${f.rel}: a legacy dynamic-loading file changed (pinned bytes; review required)`);
    for (const site of dynamicSites(f.rel, f.text).filter((x) => (strict ? V1R_SRC_KINDS : COMPUTED_KINDS).includes(x.kind))) {
      const i = allowed.indexOf(site.text);
      if (i >= 0 && site.kind !== 'parse-error') { allowed.splice(i, 1); continue; }
      out.push(`${f.rel}: ${site.kind}: ${site.text.slice(0, 120)}`);
    }
    if (strict) {
      const { occ } = afterBoundExceptions(f, EX_V1R);
      for (const o of occ) {
        const n = o.spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), o.spec)) : o.spec;
        if (!n.startsWith(V1R_PKG)) out.push(`${f.rel}: V1R source imports outside V1R: ${o.role}@${o.depth}:${o.spec}`);
      }
    }
  }
  // code files the scanner's universe does not read (e.g. .cts) must not exist under apps/ or packages/
  if (files === realSources) {
    if (unscannedMemo === null) unscannedMemo = (() => { const r: string[] = [];
    const walkAll = (d: string): string[] => { let r: string[] = []; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (UNIVERSE_SKIP.includes(e.name) || e.isSymbolicLink()) continue; const q = path.join(d, e.name); if (e.isDirectory()) r = r.concat(walkAll(q)); else if (UNSCANNED_CODE_EXT.test(e.name)) r.push(toRel(ROOT, q)); } return r; };
    for (const d of UNIVERSE_DIRS) r.push(...walkAll(path.join(ROOT, d)).map((x) => `${x}: code file outside the scanner universe`));
    return r; })();
    out.push(...unscannedMemo);
  }
  for (const f of files) if (UNSCANNED_CODE_EXT.test(f.rel)) out.push(`${f.rel}: code file outside the scanner universe`);
  return out;
}
const REFERENCE_TARGETS = [T_G6, T_E1, T_MANIFEST, T_V1R];
/** B2j (SCAN-03, review 455 delta R2 P2-b): module resolution can also be rewired by CONFIGURATION, which B2i's
 *  specifier check does not see. So (a) webpack resolution hooks (resolve.alias / modules / fallback / roots / plugins,
 *  alias writes, NormalModuleReplacementPlugin) appear only in the five reviewed build-exclusion modules, which contain
 *  no relative path leaving apps/ and packages/; (b) no package manifest anywhere in the repository declares a local or outward dependency
 *  (file:, link:, portal:, workspace:, a relative or absolute path) or an `imports` map. */
const RESOLUTION_HOOK = /resolve\s*\.\s*(?:alias|modules|fallback|roots|plugins)\b|\.alias\s*=|\balias\s*\[|\bresolve\s*:\s*\{|NormalModuleReplacementPlugin|\bresolveAlias\b|turbopack/;
const RESOLUTION_HOOK_FILES = ['apps/web/palm-image-input-build-exclusion.js', 'apps/web/palmistry-build-exclusion.js', 'apps/web/numerology-build-exclusion.js', 'apps/web/style-build-exclusion.js', 'apps/web/wisdom-build-exclusion.js'];
const stripComments = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
function configEscapes(files: Src[], manifests: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (!inAppsOrPackages(f.rel) || !/\.(m?[jt]sx?|c?js)$/.test(f.rel) || /(^|\/)(test|tests|__tests__)\//.test(f.rel)) continue;
    const code = stripComments(f.text);
    if (!RESOLUTION_HOOK.test(code)) continue;
    if (!RESOLUTION_HOOK_FILES.includes(f.rel)) out.push(`${f.rel}: module-resolution hook outside the reviewed build-exclusion modules`);
    else for (const m of code.matchAll(/['"`](\.{1,2}(?:\/[^'"`\n]*)?)['"`]/g)) {
      const n = path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), m[1]));
      if (!inUniverse(n)) out.push(`${f.rel}: a relative path leaving apps/ and packages/ in a build-exclusion module (${m[1]})`);
    }
  }
  const seen = new Set<string>();
  for (const m of [...files, ...manifests]) {
    if (seen.has(m.rel) || path.posix.basename(m.rel) !== 'package.json') continue;
    seen.add(m.rel);
    let j: any = null;
    try { j = JSON.parse(m.text); } catch { out.push(`${m.rel}: unparseable package manifest`); continue; }
    if (j && typeof j === 'object' && 'imports' in j) out.push(`${m.rel}: an imports map`);
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'resolutions']) {
      const d = j?.[k];
      if (!d || typeof d !== 'object') continue;
      const walk = (o: any, at: string) => { for (const [n, v] of Object.entries(o)) { if (v && typeof v === 'object') walk(v, `${at}.${n}`); else if (typeof v === 'string' && /^(?:file:|link:|portal:|workspace:|\.{1,2}\/|\/|~\/)/.test(v)) out.push(`${m.rel}: ${at}.${n} -> ${v} is a local or outward dependency`); } };
      walk(d, k);
    }
  }
  return out;
}
/** B2i (SCAN-03, review 455 P2-1): the scanner universe is apps/ and packages/. A module there that loads code from
 *  OUTSIDE that universe (test/, the repository root, an absolute path) could re-export V1R or E1 through a file no
 *  closure follows, creating a second consumer. So every module reference in apps/ and packages/ -- executable or as
 *  decoded import text -- must stay inside apps/ or packages/ (bare package names are unaffected). */
//  Review 455 delta P2-b: bare specifiers are resolved through every tsconfig `paths` map that applies to the file (the
//  tsconfig's directory is an ancestor), and every `paths` target must itself stay inside its tsconfig's own directory.
const inUniverse = (n: string) => /^(apps|packages)\//.test(n);
function tsconfigPaths(files: Src[]): Array<{ rel: string; dir: string; base: string; map: Record<string, string[]>; problem: string | null }> {
  const out: Array<{ rel: string; dir: string; base: string; map: Record<string, string[]>; problem: string | null }> = [];
  for (const f of files) {
    if (!inAppsOrPackages(f.rel) || !/(^|\/)tsconfig[\w.-]*\.json$/.test(f.rel)) continue;
    const dir = path.posix.dirname(f.rel);
    const parsed = ts.parseConfigFileTextToJson(f.rel, f.text);
    const co = parsed.config?.compilerOptions ?? {};
    const base = path.posix.normalize(path.posix.join(dir, typeof co.baseUrl === 'string' ? co.baseUrl : '.'));
    const map = co.paths && typeof co.paths === 'object' ? co.paths as Record<string, string[]> : {};
    out.push({ rel: f.rel, dir, base, map, problem: parsed.error ? 'unparseable tsconfig' : null });
  }
  return out;
}
function outsideUniverseLoads(files: Src[]): string[] {
  const out: string[] = [];
  const configs = tsconfigPaths(files);
  for (const c of configs) {
    if (c.problem) out.push(`${c.rel}: ${c.problem}`);
    if (!c.base.startsWith(`${c.dir}/`) && c.base !== c.dir) out.push(`${c.rel}: baseUrl leaves its project (${c.base})`);
    for (const [pat, targets] of Object.entries(c.map)) for (const t of Array.isArray(targets) ? targets : [String(targets)]) {
      const n = path.posix.normalize(path.posix.join(c.base, String(t).replace('*', 'x')));
      if (!(n === c.dir || n.startsWith(`${c.dir}/`))) out.push(`${c.rel}: paths ${pat} -> ${t} leaves its project`);
    }
  }
  for (const f of files) {
    if (!inAppsOrPackages(f.rel)) continue;
    const applicable = configs.filter((c) => f.rel.startsWith(`${c.dir}/`));
    for (const o of scanOf(f).occurrences) {
      const sp = o.spec;
      const abs = sp.startsWith('/') || /^[A-Za-z]:[\\/]/.test(sp) || /^file:/i.test(sp);
      const resolved: string[] = [];
      if (sp.startsWith('.')) resolved.push(path.posix.normalize(path.posix.join(path.posix.dirname(f.rel), sp)));
      else for (const c of applicable) for (const [pat, targets] of Object.entries(c.map)) {
        const star = pat.indexOf('*');
        const hit = star < 0 ? sp === pat : sp.startsWith(pat.slice(0, star)) && sp.endsWith(pat.slice(star + 1));
        if (!hit) continue;
        const rest = star < 0 ? '' : sp.slice(star, sp.length - (pat.length - star - 1));
        for (const t of Array.isArray(targets) ? targets : [String(targets)]) resolved.push(path.posix.normalize(path.posix.join(c.base, String(t).replace('*', rest))));
      }
      if (abs || resolved.some((n) => !inUniverse(n))) out.push(`${f.rel}: ${o.role}@${o.depth}:${sp}`);
    }
  }
  return out;
}
/** Every manifest in the repository (outside node_modules, .next, .git) -- the manifest checks of both package guards scan the whole repository. */
function repoManifests(): Src[] {
  return collect(ROOT, (n) => MANIFEST_NAME.test(n));
}
const realManifests = repoManifests();
/** Reference violations: any target named outside its exempt scope -- raw, escape-decoded or in any static literal at any depth.
 *  Only the BOUND approved import node of the authorized consumer (and, SCAN-03, the bound G6 assertion, whose V1R
 *  path the V1R target would otherwise see) is blanked; an unbound exception blanks nothing. */
function referenceViolations(files: Src[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    const scan = scanOf(f);
    const ex = f.rel === APP_CONSUMER ? EX_APP : f.rel === G6_GUARD_TEST ? EX_G6 : f.rel === E1_GUARD_TEST ? EX_E1G2 : null;
    const b = ex ? bindException(scan, ex) : null;
    const blank: Array<[number, number]> = b && b.ok ? [[b.nodeStart, b.nodeEnd]] : [];
    for (const t of REFERENCE_TARGETS) out.push(...referenceHits(scan, t, blank));
  }
  return out;
}
/** The complete authoritative verdict for a tree: empty means accepted. */
function authoritativeVerdict(prod: Src[], tests: Src[] = testSources, manifests: Src[] = realManifests): string[] {
  const prodRels = new Set(prod.map((f) => f.rel));
  const consumers = e1Reachers([...prod, ...tests]);
  return [
    ...incompleteScans([...prod, ...tests]).map((x) => `incomplete: ${x}`),
    ...bindingViolations(prod).map((x) => `binding: ${x}`),
    ...appImportViolations(prod).map((x) => `consumer: ${x}`),
    ...b2Violations(prod).map((x) => `B2: ${x}`),
    ...e1Reachers(prod).map((x) => `reaches E1: ${x}`),
    ...(JSON.stringify(consumers) === JSON.stringify(E1_READING_CONSUMERS) ? [] : [`consumers: ${JSON.stringify(consumers)}`]),
    ...referenceViolations([...prod, ...manifests.filter((m) => !prodRels.has(m.rel))]).map((x) => `reference: ${x}`),
    ...e1BoundaryViolations(prod).map((x) => `B2e: ${x}`),
    ...v1rIsolationViolations(prod).map((x) => `B2f: ${x}`),
    ...dynamicLoadViolations(prod).map((x) => `B2g: ${x}`),
    ...v1rTreePinViolations(prod).map((x) => `B2h: ${x}`),
    ...outsideUniverseLoads(prod).map((x) => `B2i: ${x}`),
    ...configEscapes(prod, manifests).map((x) => `B2j: ${x}`),
  ];
}
const realVerdict = [...[...new Set(scopeProblems)].map((x) => `scope: ${x}`), ...authoritativeVerdict(realSources)]; // a link seen by two scopes is one problem
check('R4-0. the authoritative scanner accepts the real tree: every exception binds, no unapproved import or reference, no incomplete scan', realVerdict.length === 0);
if (realVerdict.length) console.log('  verdict:', realVerdict.slice(0, 12));
check(`R4-0b. the scanner covered the whole universe: ${realSources.length} files under apps/ and packages/ (JSON included) plus ${realManifests.length} repository manifests, none incomplete`, realSources.length > 600 && realSources.some((f) => f.rel.endsWith('.json')) && incompleteScans([...realSources, ...testSources, ...realManifests]).length === 0);
{
  const BS = '\\';
  const IMP = V1R_APP_IMPORT;
  const LIT = JSON.stringify(IMP);
  const A = G6_GUARD_ASSERTION;
  // a fixture is built from the real file; if the real file no longer holds the approved text, the fixture cannot be
  // built -- that is recorded and reported as a failure below (fail closed), never silently skipped
  const fixtureProblems: string[] = [];
  const edit = (list: Src[], rel: string, from: string, to: string): Src[] => {
    const cur = list.find((f) => f.rel === rel);
    if (!cur || cur.text.split(from).length !== 2) { fixtureProblems.push(`${rel} does not contain the expected approved text exactly once`); return list; }
    return [...list.filter((f) => f.rel !== rel), { rel, text: cur.text.replace(from, () => to) }];
  };
  const add = (list: Src[], rel: string, text: string): Src[] => { const cur = list.find((f) => f.rel === rel); return [...list.filter((f) => f.rel !== rel), { rel, text: `${cur ? cur.text : ''}\n${text}\n` }]; };
  const binds = (list: Src[], ex: ApprovedException) => { const f = list.find((x) => x.rel === ex.file); return !!f && bindException(scanOf(f), ex).ok; };
  const rejected = (prod: Src[], tests: Src[] = testSources) => authoritativeVerdict(prod, tests).length > 0;
  const closureRejects = (prod: Src[], tests: Src[] = testSources) => JSON.stringify(e1Reachers([...prod, ...tests])) !== JSON.stringify(E1_READING_CONSUMERS) || e1Reachers(prod).length > 0 || appImportViolations(prod).length > 0;
  const specFrom = (rel: string) => { const r = path.posix.relative(path.posix.dirname(rel), 'packages/palm-reading-engine/e1/src/reading'); return r.startsWith('.') ? r : `./${r}`; };
  const hexEsc = (s: string) => s.replace(/\//g, `${BS}x2f`).replace(/-/g, `${BS}x2d`);
  const nest = (code: string, levels: number) => { let t = code; for (let i = 0; i < levels; i++) t = `export const r4n${i} = ${JSON.stringify(t)};`; return t; };

  // ---- the three reconstructed 50376 witnesses (W1, W2, W3) and variants: each rejected by the authoritative verdict
  const W1 = edit(realSources, APP_CONSUMER, IMP, `const approvedImportText = ${'`'}\n${IMP}\n${'`'};`);
  const W1b = add(realSources, APP_CONSUMER, `export const approvedImportText = ${'`'}\n${IMP}\n${'`'};`);
  const W2 = edit(realSources, G6_GUARD_TEST, `  ${A}\n`, `  line: ${LIT} // ${A}\n`);
  const W3 = add(realSources, 'apps/web/lib/myPeopleRhythms.ts', nest(`import "${hexEsc(specFrom('apps/web/lib/myPeopleRhythms.ts'))}";`, 2));
  const W3b = add(realSources, APP_CONSUMER, nest(`import "${hexEsc(specFrom(APP_CONSUMER))}";`, 2));
  for (const [id, tree, what] of [['W1', W1, 'the approved executable import replaced by a fixed template literal holding the same bytes'], ['W1b', W1b, 'a fixed template literal holding the approved bytes beside the real import'], ['W2', W2, 'the approved assertion bytes in a comment while the parsed assertion differs (no trailing comma)'], ['W3', W3, 'nested static import text with an escaped specifier in an app module'], ['W3b', W3b, 'nested static import text with an escaped specifier in the authorized consumer']] as Array<[string, Src[], string]>) {
    check(`R4-W. 50376 witness ${id} (${what}) -> rejected by the authoritative scanner`, rejected(tree));
  }

  // ---- I: comments, strings and templates never impersonate the executable exception (binding level)
  const impersonations: Array<[string, Src[]]> = [
    ['W1: a fixed template literal replaces the import', W1],
    ['W1b: a fixed template copy beside the real import', W1b],
    ['a line comment copy beside the real import', add(realSources, APP_CONSUMER, `// ${IMP}`)],
    ['a block comment holds the bytes; the real import differs by one space', edit(realSources, APP_CONSUMER, IMP, `/* ${IMP} */\n${IMP.replace('import {', 'import  {')}`)],
    ['a string literal holds the bytes; no real import', edit(realSources, APP_CONSUMER, IMP, `export const s = ${LIT};`)],
    ['the import with a template-literal module specifier', edit(realSources, APP_CONSUMER, IMP, IMP.replace("'../../../../packages/palm-reading-engine/v1r/src/reading.mjs'", '`../../../../packages/palm-reading-engine/v1r/src/reading.mjs`'))],
    ['the bytes inside a JSX text node; no real import', edit(realSources, APP_CONSUMER, IMP, `export const J = () => <p>{${LIT}}</p>;`)],
  ];
  for (const [name, tree] of impersonations) check(`R4-I. impersonation: ${name} -> the executable exception does not bind and the tree is rejected`, !binds(tree, EX_APP) && rejected(tree));
  check('R4-I. positive: the real approved import binds to its ImportDeclaration node exactly once', binds(realSources, EX_APP) && binds(realSources, EX_BUILDER));

  // ---- S: raw bytes and the parsed exception must be the SAME occurrence (split occurrences never satisfy it)
  const g6 = (to: string) => edit(realSources, G6_GUARD_TEST, `  ${A}\n`, to);
  const splits: Array<[string, Src[]]> = [
    ['W2: approved bytes in a comment, parsed assertion without the trailing comma', W2],
    ['approved bytes in a comment, parsed assertion re-quoted with single quotes', g6(`  // ${A}\n  line: '${IMP.replace(/'/g, `${BS}'`)}',\n`)],
    ['approved bytes in a comment, the literal under a different property', g6(`  // ${A}\n  lines: ${LIT},\n`)],
    ['approved bytes in a comment, the literal as an array element', g6(`  line: [${LIT}][0], // ${A}\n`)],
    ['the real assertion plus a second copy of its bytes in a comment', g6(`  ${A}\n  // ${A}\n`)],
    ['the builder import bytes in a comment, the real builder import altered', edit(realSources, E1_READING, E1_BUILDER_IMPORT, `// ${E1_BUILDER_IMPORT}\n${E1_BUILDER_IMPORT.replace('import {', 'import  {')}`)],
  ];
  for (const [name, tree] of splits) check(`R4-S. split occurrence: ${name} -> the exception does not bind and the tree is rejected`, APPROVED_EXCEPTIONS.some((ex) => !binds(tree, ex)) && rejected(tree));
  check('R4-S. positive: the real G6 assertion binds (one `line:` string property; its bytes occur once, at that node)', binds(realSources, EX_G6));

  // ---- N: nested static literals are inspected consistently at every depth (import contract, closure level)
  const T = 'test/r4-nested.test.ts';
  const nested: Array<[string, Src[], Src[]]> = [
    ['W3 (app module, depth 2, \\x escapes)', W3, testSources],
    ['W3b (authorized consumer, depth 2)', W3b, testSources],
    ['a test module, depth 3, \\x escapes', realSources, add(testSources, T, nest(`import "${hexEsc(specFrom(T))}";`, 3))],
    ['a test module, template inside a string, \\u escapes', realSources, add(testSources, T, `export const s = ${JSON.stringify(`const t = ${'`'}import '${specFrom(T).replace(/-/g, `${BS}u002d`)}';${'`'};`)};`)],
    ['a test module, depth 2, \\u{...} escapes, require form', realSources, add(testSources, T, nest(`const r = require("${specFrom(T).replace(/-/g, `${BS}u{2d}`)}");`, 2))],
    ['the G6 assertion test, depth 2, escaped specifier', add(realSources, G6_GUARD_TEST, nest(`import "${hexEsc(specFrom(G6_GUARD_TEST))}";`, 2)), testSources],
  ];
  for (const [name, prod, tests] of nested) check(`R4-N. nested decoding: ${name} -> the import contract rejects it`, closureRejects(prod, tests) && rejected(prod, tests));
  check('R4-N. positive: nested unrelated import text and nested prose are accepted', !rejected(add(realSources, 'apps/web/lib/myPeopleRhythms.ts', nest('import "./r4-unrelated"; const p = "reading the engine room";', 3))) && !rejected(realSources, add(testSources, T, nest("import x from './r4-unrelated';", 3))));

  // ---- FC: bounded inspection fails CLOSED -- reaching a limit or a parse error rejects, it never silently accepts
  const harmless = (rel: string, text: string) => add(realSources, rel, text);
  const fc: Array<[string, Src[], Src[]]> = [
    [`static literal nesting deeper than ${LIMITS.maxDepth} (content itself harmless)`, realSources, add(testSources, T, nest("import x from './r4-unrelated';", LIMITS.maxDepth + 2))],
    [`escape decoding that does not converge within ${LIMITS.maxDecodePasses} passes`, harmless('apps/web/lib/r4-fc.ts', `// ${BS.repeat(2 ** (LIMITS.maxDecodePasses + 2))}x41`), testSources],
    ['a file that does not parse cleanly', harmless('apps/web/lib/r4-fc.ts', 'export const = ;'), testSources],
    [`more than ${LIMITS.maxLiteralsPerFile} static literals in one file`, harmless('apps/web/lib/r4-fc.ts', `export const many = [${'"a",'.repeat(LIMITS.maxLiteralsPerFile + 1)}];`), testSources],
    [`a file larger than ${LIMITS.maxFileBytes} bytes`, harmless('apps/web/lib/r4-fc.ts', `export const big = "${'a'.repeat(LIMITS.maxFileBytes)}";`), testSources],
  ];
  for (const [name, prod, tests] of fc) check(`R4-FC. fail closed: ${name} -> rejected`, rejected(prod, tests));
  check('R4-FC. positive: the escape decoder converges on ordinary escaped text', decodeFixpoint(`a${BS}u0062${BS}x63${BS}${BS}n`) === 'abc\n');

  // ---- COV: no target previously covered by G6 or E1 G2 is omitted from the authoritative scanner
  const sha = (rel: string) => crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
  const PINNED: Record<string, string> = {
    'packages/palm-reading-engine/prototype/test/isolation.test.mjs': '846d71a03b91ad3120e809fb433d17e07318e4fde1a2327bb3c279adb13f8890',
    // AURA-PALM-V1R-I1 (owner decision V-1): re-pinned after adding G2b (sibling-package resolution check with the bound
    // V1R bridge exceptions). AURA-PALM-SCAN-03 (owner-approved Option A): re-pinned again -- G2 now requires NO app E1
    // reference and states the one approved app line (the V1R import) as a bound `line:` assertion (EX-E1G2); G2b drops
    // the former G6 E1-assertion exception. The G6 isolation test is re-pinned for its one changed approved line.
    // R4-COV-b/c re-derive coverage from the new bytes; the authoritative B2b/B2e/B2f checks enforce the consumer rule.
    'packages/palm-reading-engine/e1/test/guard.test.mjs': '5e2def61389641cf5cf2c4fd66b6d0d968e7f817a82022af9fc493b435d7f495',
    'packages/palm-reading-engine/e1/test/helpers.mjs': '085bb7ccf3e6fa307253d6598bddc4b91547bac5eb8b2ee860b03b1365801cd9',
  };
  check('R4-COV-a. the supplementary guards (G6, E1 G2 and its scope helper) match their pinned bytes (R3; the E1 guard re-pinned for V1R-I1 G2b); coverage below is derived from exactly these sources', Object.entries(PINNED).every(([rel, h]) => sha(rel) === h));
  const g6Src = read('packages/palm-reading-engine/prototype/test/isolation.test.mjs');
  const e1Src2 = read('packages/palm-reading-engine/e1/test/guard.test.mjs');
  const asLiteral = (re: RegExp) => `/${re.source}/${re.flags}`;
  check('R4-COV-b. target patterns equal the supplementary guards\' own: G6 ISOLATION_PATTERN, the E1 G2 reference pattern, and both manifest patterns', g6Src.includes(`const ISOLATION_PATTERN = ${asLiteral(T_G6.pattern)};`) && e1Src2.includes(`const hits = outside.filter((f) => ${asLiteral(T_E1.pattern)}.test(fs.readFileSync(f, 'utf8')));`) && g6Src.includes(`assert.ok(!${asLiteral(T_MANIFEST.pattern)}.test(fs.readFileSync(m, 'utf8'))`) && e1Src2.includes("assert.ok(!/palm-reading-engine/.test(fs.readFileSync(m, 'utf8'))") && T_MANIFEST.pattern.source.split('|').includes('palm-reading-engine'));
  // their file scopes, replicated from their (pinned) walkers
  const walkLike = (dirs: string[], skip: string[], ext: RegExp, base = ROOT): string[] => { const out: string[] = []; const go = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (skip.includes(e.name)) continue; const q = path.join(d, e.name); if (e.isDirectory()) go(q); else if (ext.test(e.name)) out.push(toRel(ROOT, q)); } }; for (const d of dirs) if (fs.existsSync(path.join(base, d))) go(path.join(base, d)); return out; };
  const exempt = (t: ReferenceTarget, rel: string) => t.exemptFiles.includes(rel) || t.exemptPrefixes.some((p) => rel.startsWith(p));
  const uni = new Set(realSources.map((f) => f.rel));
  const g6Scope = walkLike(['apps', 'packages'], ['node_modules', '.next', '.next-dev', '.git', 'dist', 'build', '.turbo'], /\.(m?[jt]sx?|json)$/).filter((r) => !r.startsWith('packages/palm-reading-engine/'));
  const e1Scope = walkLike(['apps', 'packages'], ['node_modules', '.next', '.git'], /\.(m?[jt]sx?|c?js|json)$/).filter((r) => !r.startsWith('packages/palm-reading-engine/') && r !== 'apps/web/scripts/check-palm-e1-bundle.js');
  const manifestSet = new Set([...realManifests.map((m) => m.rel)]);
  const g6Manifests = walkLike(['.'], ['node_modules', '.next', '.git'], /^(package\.json|tsconfig[\w.-]*\.json|next\.config\.[cm]?js)$/).filter((r) => !r.startsWith('packages/palm-reading-engine/'));
  const missingG6 = g6Scope.filter((r) => !uni.has(r) || !T_G6.appliesTo(r) || exempt(T_G6, r));
  const missingE1 = e1Scope.filter((r) => !uni.has(r) || !T_E1.appliesTo(r) || exempt(T_E1, r));
  const missingMf = g6Manifests.filter((r) => !manifestSet.has(r) || !T_MANIFEST.appliesTo(r));
  check(`R4-COV-c. every file in the G6 scope (${g6Scope.length}), the E1 G2 scope (${e1Scope.length}) and the manifest scope (${g6Manifests.length}) is scanned by the authoritative scanner with the same target applied`, g6Scope.length > 600 && e1Scope.length > 600 && g6Manifests.length > 3 && missingG6.length + missingE1.length + missingMf.length === 0);
  if (missingG6.length + missingE1.length + missingMf.length) console.log('  omitted:', [...missingG6, ...missingE1, ...missingMf].slice(0, 10));
  // every target token x location x spelling is rejected; the same tokens inside the engine package stay accepted
  const tokens = ['AURA_PALM_G6_D0', 'palm-g6', 'PALM-G6', 'reading-engine', 'g6d0', 'palm-reading-engine/e1', 'aura.palm.e1', 'composeFromObservations', 'generateE1Reading'];
  const firstEsc = (t: string) => `${BS}u${t.charCodeAt(0).toString(16).padStart(4, '0')}${t.slice(1)}`;
  const isIdent = (t: string) => /^[A-Za-z_]\w*$/.test(t);
  const codeSpellings = (t: string): string[] => [`// ${t}`, `/* ${t} */`, `export const r4s = "${t}";`, `export const r4s = "${firstEsc(t)}";`, nest(`const q = "${firstEsc(t)}";`, 1), ...(isIdent(t) ? [`export const ${t} = 1;`, `export const ${firstEsc(t)} = 1;`] : [])];
  const codeLocations = ['apps/web/lib/r4-ref.ts', 'apps/web/components/R4Ref.tsx', 'packages/other/r4-ref.mjs', 'apps/web/scripts/r4-ref.cjs'];
  let cells = 0, rejectedCells = 0; const missed: string[] = [];
  for (const t of tokens) {
    for (const loc of codeLocations) for (const sp of codeSpellings(t)) { cells++; if (referenceViolations([{ rel: loc, text: sp }]).length) rejectedCells++; else missed.push(`${loc}: ${sp}`); }
    for (const [loc, text] of [['apps/web/public/r4-ref.json', JSON.stringify({ k: t })], ['apps/web/public/r4-ref.json', `{"k": "${firstEsc(t)}"}`], ['packages/other/package.json', JSON.stringify({ name: 'x', dependencies: { [t]: '1' } })]] as Array<[string, string]>) {
      if (loc.endsWith('package.json') && !T_MANIFEST.pattern.test(t) && !T_G6.pattern.test(t) && !T_E1.pattern.test(t)) continue;
      cells++; if (referenceViolations([{ rel: loc, text }]).length) rejectedCells++; else missed.push(`${loc}: ${text}`);
    }
  }
  check(`R4-COV-d. reference matrix: all ${cells} cells (${tokens.length} G6/E1 G2 target tokens x code, JSON and manifest locations x raw, comment, string, escaped, nested and identifier spellings) are rejected`, cells === tokens.length * codeLocations.length * 5 + tokens.filter(isIdent).length * codeLocations.length * 2 + tokens.length * 3 && rejectedCells === cells);
  if (missed.length) console.log('  missed:', missed.slice(0, 8));
  check('R4-COV-d. positive: the same tokens inside the engine package, and unrelated text elsewhere, are accepted', tokens.every((t) => referenceViolations([{ rel: 'packages/palm-reading-engine/e1/src/r4-ref.mjs', text: `// ${t}\nexport const s = "${t}";` }]).length === 0) && referenceViolations([{ rel: 'apps/web/lib/r4-ref.ts', text: 'export const s = "reading the engine room";\n// palm reading guide\nimport { x } from "./other";' }]).length === 0);

  check('R4-F. every R4 fixture was built from the real files (each still holds its approved text exactly once)', fixtureProblems.length === 0);
  if (fixtureProblems.length) console.log('  fixtures:', [...new Set(fixtureProblems)]);
  // ---- CI: scanner failures fail this suite, and this suite runs as a required hosted check without an escape hatch
  const ci = read('.github/workflows/ci.yml');
  const jobStart = ci.indexOf('\n  palm-g5-upload-tests:\n');
  const jobEnd = ci.slice(jobStart + 1).search(/\n {2}[a-z0-9_-]+:\n/);
  const job = jobEnd < 0 ? ci.slice(jobStart) : ci.slice(jobStart, jobStart + 1 + jobEnd);
  check('R4-CI. the privacy gate (and with it this scanner) runs in the "Palmistry upload pipeline tests (G5)" job with no continue-on-error and no masked exit status; the gate exits non-zero on any failure', jobStart > 0 && /\n {4}name: Palmistry upload pipeline tests \(G5\)\n/.test(job) && /\n {8}run: npx ts-node test\/palmG5I1PrivacyGate\.test\.ts\n/.test(job) && !/continue-on-error/.test(job) && /process\.exit\(failed > 0 \? 1 : 0\);/.test(fs.readFileSync(__filename, 'utf8')));
}
// ============================================================ V1R checks (AURA-PALM-V1R-I1, owner decision V-1, Option A)
{
  const BS = '\\';
  const fixtureProblems: string[] = [];
  const edit = (list: Src[], rel: string, from: string, to: string): Src[] => {
    const cur = list.find((f) => f.rel === rel);
    if (!cur || cur.text.split(from).length !== 2) { fixtureProblems.push(`${rel} does not contain the expected text exactly once`); return list; }
    return [...list.filter((f) => f.rel !== rel), { rel, text: cur.text.replace(from, () => to) }];
  };
  const add = (list: Src[], rel: string, text: string): Src[] => { const cur = list.find((f) => f.rel === rel); return [...list.filter((f) => f.rel !== rel), { rel, text: `${cur ? cur.text : ''}\n${text}\n` }]; };
  const rejected = (prod: Src[]) => authoritativeVerdict(prod).length > 0;
  const nest = (code: string, levels: number) => { let t = code; for (let i = 0; i < levels; i++) t = `export const v1rn${i} = ${JSON.stringify(t)};`; return t; };
  const hexEsc = (t: string) => t.replace(/\//g, `${BS}x2f`).replace(/\./g, `${BS}x2e`);
  const [L1, L2, L3] = V1R_BRIDGE_IMPORTS;
  const V1R_MOD = 'packages/palm-reading-engine/v1r/src/features.mjs';
  const bridgeFile = realSources.find((f) => f.rel === V1R_BRIDGE);

  check('V1R-0. the approved V1R exception names exactly the six approved E1 helpers, in exactly three statements, from three E1 modules', JSON.stringify(V1R_BRIDGE_IMPORTS.flatMap((l) => (l.match(/\{([^}]+)\}/) as RegExpMatchArray)[1].split(',').map((x) => x.trim())).sort()) === JSON.stringify([...V1R_APPROVED_HELPERS].sort()) && V1R_BRIDGE_IMPORTS.length === 3);
  check('V1R-0b. each V1R bridge statement binds to exactly one parsed ImportDeclaration node in the bridge (raw bytes once, at that node)', !!bridgeFile && EX_V1R.every((ex) => bindException(scanOf(bridgeFile), ex).ok));
  check('B2e. no module in apps/ or packages/ outside E1 reaches into the E1 package except the bound exception nodes (EX-APP, EX-G6, EX-V1R-1..3)', e1BoundaryViolations(realSources).length === 0);
  if (e1BoundaryViolations(realSources).length) console.log('  B2e:', e1BoundaryViolations(realSources).slice(0, 8));
  check('B2j. (SCAN-03) module resolution is not rewired by configuration: webpack resolution hooks only in the five reviewed build-exclusion modules (no path leaving the universe), no local/outward package dependency and no imports map in any package manifest', configEscapes(realSources, realManifests).length === 0);
if (configEscapes(realSources, realManifests).length) console.log('  B2j:', configEscapes(realSources, realManifests).slice(0, 6));
check('B2i. (SCAN-03) no module in apps/ or packages/ loads code from outside apps/ and packages/ (test/, the repository root, absolute paths)', outsideUniverseLoads(realSources).length === 0);
check('B2f. (SCAN-03) no module in apps/ or packages/ outside V1R reaches into V1R, except exactly one bound app consumer (EX-APP) and its two bound guard assertions (EX-G6, EX-E1G2)', v1rIsolationViolations(realSources).length === 0);
  check(`B2g. no computed module loading in apps/ or packages/ outside E1, except the ${Object.values(LEGACY_COMPUTED_LOADS).flat().length} bound legacy development-tooling sites; the V1R source has no dynamic loading and imports only V1R and the bound bridge statements`, dynamicLoadViolations(realSources).length === 0);
  if (dynamicLoadViolations(realSources).length) console.log('  B2g:', dynamicLoadViolations(realSources).slice(0, 8));
  check(`B2h. the V1R engine source and library are byte-identical to their ${Object.keys(V1R_SOURCE_PINS).length} reviewed pins (exact file set; any change needs review and a re-pin)`, v1rPinViolations().length === 0 && v1rTreePinViolations(realSources).length === 0);
  if (v1rPinViolations().length) console.log('  B2h:', v1rPinViolations().slice(0, 8));
  if (v1rIsolationViolations(realSources).length) console.log('  B2f:', v1rIsolationViolations(realSources).slice(0, 8));

  // ---- negative controls: each variant is rejected by the full authoritative verdict
  const controls: Array<[string, Src[]]> = [
    ['a seventh helper added to an approved statement', edit(realSources, V1R_BRIDGE, L1, L1.replace('placeTraceFromInput }', 'placeTraceFromInput, verifyConstruction }'))],
    ['a seventh helper in a fourth statement', add(realSources, V1R_BRIDGE, "import { zoneOf } from '../../e1/src/descriptors.mjs';")],
    ['a namespace import replacing an approved statement', edit(realSources, V1R_BRIDGE, L3, "import * as identity from '../../e1/src/identity.mjs';")],
    ['an approved statement duplicated in the bridge', add(realSources, V1R_BRIDGE, L2)],
    ['approved bytes in a comment while the real statement differs', edit(realSources, V1R_BRIDGE, L2, `// ${L2}\n${L2.replace('import {', 'import  {')}`)],
    ['an approved statement moved to another V1R module', add(edit(realSources, V1R_BRIDGE, L1, ''), V1R_MOD, L1)],
    ['an unauthorized V1R module importing an approved helper', add(realSources, V1R_MOD, "import { headSlope } from '../../e1/src/descriptors.mjs';")],
    ['an unauthorized package importing an approved helper', add(realSources, 'packages/other/v1r-ctl.mjs', "import { frameFromInput } from '../palm-reading-engine/e1/src/construction.mjs';")],
    ['the E1 reading interface through the bridge', add(realSources, V1R_BRIDGE, "import { generateSyntheticReading } from '../../e1/src/reading.ts';")],
    ['require() of an E1 module from V1R', add(realSources, V1R_MOD, "const c = require('../../e1/src/construction.mjs');")],
    ['dynamic import() of an E1 module from V1R', add(realSources, V1R_MOD, "export const load = () => import('../../e1/src/grid.mjs');")],
    ['re-export from E1 in V1R', add(realSources, V1R_MOD, "export { zoneOf } from '../../e1/src/descriptors.mjs';")],
    ['escaped import text nested two levels deep in V1R (indirect)', add(realSources, V1R_MOD, nest(`import "${hexEsc('../../e1/src/library.mjs')}";`, 2))],
    ['an app module importing V1R', add(realSources, 'apps/web/lib/v1r-ctl.ts', "import { generateV1RReading } from '../../../packages/palm-reading-engine/v1r/src/reading.mjs';")],
    ['an app module reaching the bridge by a relative path (indirect)', add(realSources, 'apps/web/lib/v1r-ctl.ts', "const b = require('../../../packages/palm-reading-engine/v1r/src/e1-bridge.mjs');")],
    ['another package importing the V1R bridge (indirect bypass)', add(realSources, 'packages/other/v1r-ctl.mjs', "export * from '../palm-reading-engine/v1r/src/e1-bridge.mjs';")],
    ['an app module naming the V1R entry point', add(realSources, 'apps/web/components/V1rCtl.tsx', 'export const n = "generateV1RReading";')],
    // review 446 P1-1 witnesses: computed specifiers (literal-specifier checks cannot see them)
    ['P1: a computed import() of E1 from V1R', add(realSources, V1R_MOD, "const e1dir = '../../e1/src/';\nexport const loadReading = () => import(e1dir + 'reading.ts');")],
    ['P2: createRequire in V1R', add(realSources, V1R_MOD, "import { createRequire as cr } from 'node:module';\nconst load = cr(import.meta.url);\nexport const g = () => load('../../e1/src/grid.mjs');")],
    ['P3: import(new URL(..., import.meta.url)) in V1R', add(realSources, V1R_MOD, "export const l = () => import(new URL('../../e1/src/library.mjs', import.meta.url).href);")],
    ['P4: a worker started from V1R', add(realSources, V1R_MOD, "export const w = () => new Worker(new URL('../../e1/src/reading.ts', import.meta.url));")],
    ['P5: require aliased in V1R', add(realSources, V1R_MOD, "const req = require;\nexport const r = () => req('../../e1/src/grid.mjs');")],
    ['P6: a sibling package computing the V1R bridge path', add(realSources, 'packages/palm-reading-engine/prototype/src/v1r-ctl.mjs', "const base = '../../v1' + 'r/src/';\nexport const b = () => import(base + 'e1-bridge.mjs');")],
    ['an app module computing a split V1R path', add(realSources, 'apps/web/lib/v1r-ctl.ts', "const p = ['..', '..', '..', 'packages', 'palm-reading', '-engine/v1r/src/reading.mjs'].join('/');\nexport const r = () => import(p);")],
    ['eval in an app module', add(realSources, 'apps/web/lib/v1r-ctl.ts', "export const r = (s: string) => eval(s);")],
    ['one more computed import in a legacy tooling file', add(realSources, 'packages/palm-reading-engine/baseline/differential.mjs', "export const extra = (p) => import(p);")],
    ['a changed legacy site (same file, different text)', edit(realSources, 'packages/palm-reading-engine/baseline/verify-rv02-unchanged.mjs', "path.join(dir, 'src', 'rules.mjs')", "path.join(dir, '..', 'e1', 'src', 'reading.ts')")],
    ['a node: module imported by the V1R source', add(realSources, V1R_MOD, "import fs from 'node:fs';")],
    // review 446 re-verification witnesses (N-1, N-2, N-3, Q9)
    ['Q1: indirect eval in the V1R source', add(realSources, V1R_MOD, "export const g = () => (0, eval)('imp' + 'ort(`../../e1/src/grid.mjs`)');")],
    ['Q2: the Function constructor via .constructor in the V1R source', add(realSources, V1R_MOD, "export const g = () => (() => {}).constructor('return imp' + 'ort(1)')();")],
    ['globalThis access in the V1R source', add(realSources, V1R_MOD, "export const g = () => globalThis['ev' + 'al'];")],
    ['Q3: module.require in a sibling CommonJS file', add(realSources, 'packages/palm-reading-engine/prototype/src/v1r-ctl.cjs', "const d = '../../e1/src/';\nmodule.exports = () => module.require(d + 'construction.mjs');")],
    ["Q4: module['require'] in another package", add(realSources, 'packages/other/v1r-ctl.js', "const p = ['..', 'palm-reading', '-engine/v1r/src/reading.mjs'].join('/');\nmodule.exports = () => module['require'](p);")],
    ['Q5: new globalThis.Worker in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', 'export const w = (u: string) => new globalThis.Worker(u);')],
    ['Q6: new (Function) in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', 'export const f = (s: string) => new (Function)(s);')],
    ['Q8: process.mainModule.require in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', 'export const r = (p: string) => (process as any).mainModule.require(p);')],
    ['.constructor call in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', "export const f = (s: string) => (() => 1).constructor(s);")],
    ['Q7: a new caller of a bound legacy loader', add(realSources, 'packages/palm-reading-engine/baseline/check-coverage-contract.mjs', "export const reuse = () => 1;")],
    ['Q9: a .cts file in V1R', add(realSources, 'packages/palm-reading-engine/v1r/src/x.cts', "export const x = 1;")],
    // review 446 S-1/S-2/R9 witnesses: code generation reached without naming it
    ['R1: a computed-key Function constructor in the V1R source', add(realSources, V1R_MOD, "export const g = () => (() => {})['constr' + 'uctor']('return 1')();")],
    ['R2: the Function constructor found via property descriptors (no banned token)', add(realSources, V1R_MOD, "const F = Object.values(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(() => {}))).find((d) => d.value && d.value.name === 'Fun' + 'ction').value;\nexport const g = () => F('return 1')();")],
    ['R3: Reflect.get of a computed constructor key', add(realSources, V1R_MOD, "const F = Reflect.get(() => {}, 'constr' + 'uctor');\nexport const g = () => Reflect.apply(F, null, ['return 1'])();")],
    ['a new file in the V1R source', add(realSources, 'packages/palm-reading-engine/v1r/src/extra.mjs', 'export const x = 1;')],
    ['R5: a computed-key constructor call in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', "export const f = (p: string) => ((() => 1) as any)['constr' + 'uctor']('p', 'return p')(p);")],
    ['R6: a computed-key constructor call in a sibling package', add(realSources, 'packages/palm-reading-engine/prototype/src/v1r-ctl.mjs', "export const f = () => (() => 1)['constr' + 'uctor']('return 1')();")],
    ['R9: a string timer in an app', add(realSources, 'apps/web/lib/v1r-ctl.ts', "export const t = () => setTimeout('imp' + 'ort(1)', 0);")],
  ];
  // the cited reason must be a real finding, never a parse error or incomplete scan of a malformed fixture
const v1rReason = (tree: Src[]) => authoritativeVerdict(tree).some((x) => /^B2e: |^B2f: |^B2g: |^B2h: |V1R target/.test(x) && !/parse-error|parse error|incomplete/.test(x));
  for (const [name, tree] of controls) check(`V1R-N. negative control: ${name} -> rejected by the authoritative verdict, citing B2e, B2f, B2g, B2h or the V1R target`, rejected(tree) && v1rReason(tree));
  // ---- positive controls
  check('V1R-P. positive: literal dynamic imports outside V1R, require.main and require() of a literal are accepted', !rejected(add(realSources, 'apps/web/scripts/v1r-ok.js', "const fs = require('fs');\nif (require.main === module) import('./other.js');")));
  check('V1R-P. positive: unrelated relative imports in a sibling package and unrelated text elsewhere are accepted (V1R files themselves are byte-pinned, B2h)', !rejected(add(add(realSources, 'packages/palm-reading-engine/prototype/src/v1r-ok.mjs', "import { x } from './v1r-ok-dep.mjs';\nexport const y = x;"), 'apps/web/lib/myPeopleRhythms.ts', 'const note = "version one reading";')));
  check('V1R-P. positive: the pinned V1R tree itself is accepted unchanged (B2h binds to exactly the reviewed bytes)', v1rTreePinViolations(realSources).length === 0 && authoritativeVerdict(realSources).length === 0);
  check('V1R-P. positive: the real tree passes B2e, B2f and B2g, and every pre-existing exception still binds', e1BoundaryViolations(realSources).length === 0 && v1rIsolationViolations(realSources).length === 0 && dynamicLoadViolations(realSources).length === 0 && bindingViolations(realSources).length === 0);
  check('V1R-F. every V1R control was built from the real files (each still holds its approved text exactly once)', fixtureProblems.length === 0);
  if (fixtureProblems.length) console.log('  fixtures:', [...new Set(fixtureProblems)]);
}
// ============================================================ S03. AURA-PALM-SCAN-03 (owner-approved Option A, 2026-12-10)
// Zero E1 app consumers and exactly ONE bound V1R app consumer. Every control below must be rejected by the
// authoritative verdict, citing the consumer rule, B2b, B2e, B2f, B2g or the V1R target -- never a parse error or an
// incomplete scan. Families: second consumers, computed paths, impersonation of the bound import or its assertions.
{
  const fixtureProblems: string[] = [];
  const edit = (list: Src[], rel: string, from: string, to: string): Src[] => {
    const cur = list.find((f) => f.rel === rel);
    if (!cur || cur.text.split(from).length !== 2) { fixtureProblems.push(`${rel}: approved text not found exactly once`); return list; }
    return [...list.filter((f) => f.rel !== rel), { rel, text: cur.text.replace(from, to) }];
  };
  const add = (list: Src[], rel: string, text: string): Src[] => { const cur = list.find((f) => f.rel === rel); return [...list.filter((f) => f.rel !== rel), { rel, text: `${cur ? cur.text : ''}\n${text}\n` }]; };
  const IMP = V1R_APP_IMPORT;
  const SPEC = '../../../../packages/palm-reading-engine/v1r/src/reading.mjs';
  const CALL = 'const out = readV1R(m.toFeatureSetInput(';
  const s03Reason = (tree: Src[]) => authoritativeVerdict(tree).some((x) => /^consumer: |^B2: |^reaches E1: |^consumers: |^B2e: |^B2f: |^B2g: |^B2i: |^B2j: |V1R target|E1 G2 target|G6 target/.test(x) && !/parse-error|parse error|incomplete/.test(x));
  const controls: Array<[string, Src[]]> = [
    // second consumers
    ['a second app module (PalmistryView) imports the V1R entry', add(realSources, 'apps/web/components/PalmistryView.tsx', IMP.replace('../../../../', '../../../'))],
    ['another palm-scan module carries the exact approved bytes', add(realSources, `${UI_DIR}/Other.tsx`, IMP)],
    ['an app library module imports a different V1R module (the pipeline, which takes an injectable state)', add(realSources, 'apps/web/lib/s03-ctl.ts', "import { runPipeline } from '../../../packages/palm-reading-engine/v1r/src/pipeline.mjs';")],
    ['an app module re-exports the V1R entry', add(realSources, 'apps/web/lib/s03-ctl.ts', "export { generateV1RReading } from '../../../packages/palm-reading-engine/v1r/src/reading.mjs';")],
    ['another package imports the V1R entry', add(realSources, 'packages/palmistry/src/s03-ctl.ts', "import { generateV1RReading } from '../../palm-reading-engine/v1r/src/reading.mjs';")],
    ['the consumer re-exports its V1R alias to other modules', add(realSources, APP_CONSUMER, 'export { readV1R };')],
    ['the consumer hands its V1R alias on as a value', add(realSources, APP_CONSUMER, 'export const reader = readV1R;')],
    ['the consumer puts its V1R alias in an object (shorthand)', add(realSources, APP_CONSUMER, 'export const api = { readV1R };')],
    ['(review 455 P2-2) the consumer exports a wrapper that calls its V1R alias a second time', add(realSources, APP_CONSUMER, 'export const readPalmReading = (input: unknown, options: unknown) => readV1R(input, options);')],
    ['the consumer moves its one call out of confirmFeatures (module-scope helper)', add(edit(realSources, APP_CONSUMER, CALL, 'const out = callV1R(m.toFeatureSetInput('), APP_CONSUMER, 'const callV1R = (i: unknown, o: unknown) => readV1R(i, o);')],
    ['(review 455 delta) a closure published from inside confirmFeatures carries the one call', edit(realSources, APP_CONSUMER, 'const out = readV1R(m.toFeatureSetInput({ hand, dominantHand: dominant }), options);', 'const s03Read = (mm: any, hh: any, dd: any, oo: any) => { const out = readV1R(mm.toFeatureSetInput({ hand: hh, dominantHand: dd }), oo); return out; };\n      const out = s03Read(m, hand, dominant, options);')],
    ['(review 455 delta, consumer rule only) the same closure is the ONLY rejection reason', edit(realSources, APP_CONSUMER, 'const out = readV1R(m.toFeatureSetInput({ hand, dominantHand: dominant }), options);', 'const s03Read = (mm: any, hh: any, dd: any, oo: any) => { const out = readV1R(mm.toFeatureSetInput({ hand: hh, dominantHand: dd }), oo); return out; };\n      const out = s03Read(m, hand, dominant, options);')],
    ['(review 455 delta) a second module-level function named confirmFeatures holds the call', add(edit(realSources, APP_CONSUMER, 'const out = readV1R(m.toFeatureSetInput({ hand, dominantHand: dominant }), options);', 'const out = s03Entry(m.toFeatureSetInput({ hand, dominantHand: dominant }), options);'), APP_CONSUMER, 'export function confirmFeatures(i: unknown, o: unknown) { const out = readV1R(i, o); return out; }\nexport const s03Entry = confirmFeatures;')],
    ['the consumer also imports a second V1R module', add(realSources, APP_CONSUMER, "import { runPipeline } from '../../../../packages/palm-reading-engine/v1r/src/pipeline.mjs';")],
    ['the consumer also imports an E1 helper directly', add(realSources, APP_CONSUMER, "import { frameFromInput } from '../../../../packages/palm-reading-engine/e1/src/construction.mjs';")],
    ['the consumer also reaches the V1R bridge (into E1)', add(realSources, APP_CONSUMER, "import { headSlope } from '../../../../packages/palm-reading-engine/v1r/src/e1-bridge.mjs';")],
    ['the approved statement moved from the consumer to PalmistryView', add(edit(realSources, APP_CONSUMER, IMP, ''), 'apps/web/components/PalmistryView.tsx', IMP.replace('../../../../', '../../../'))],
    // (review 455 P2-1) a second consumer through a re-export outside the scanner universe
    ['an app module imports a V1R re-export kept in test/support', add(realSources, 'apps/web/lib/s03probe.ts', "import { readPalm } from '../../../test/support/s03probeR.mjs';\nexport const s03probe = readPalm;")],
    ['an app module imports a V1R re-export kept at the repository root', add(realSources, 'apps/web/lib/s03probe.ts', "export { readPalm } from '../../../s03probeR.mjs';")],
    ['a package module requires a file outside the universe by absolute path', add(realSources, 'packages/palmistry/src/s03probe.js', "module.exports = require('/tmp/s03probeR.cjs');")],
    ['(review 455 delta) an app module leaves the universe through the existing @/ alias', add(realSources, 'apps/web/lib/s03probe.ts', "import { readPalm } from '@/../../test/support/s03probeR.mjs';\nexport const s03probe = readPalm;")],
    ['(review 455 delta) a new tsconfig paths entry pointing outside its project', edit(realSources, 'apps/web/tsconfig.json', '"@/*": [', '"@t/*": [\n        "../../test/*"\n      ],\n      "@/*": [')],
    ['(review 455 delta R2) a shadow PalmTracingPanel inside an exported factory holds the call', add(edit(edit(realSources, APP_CONSUMER, 'const out = readV1R(m.toFeatureSetInput({ hand, dominantHand: dominant }), options);', 'const out = s03Reader()(m, hand, dominant, options);'), APP_CONSUMER, 'const confirmFeatures = () => {', 'const confirmFeaturesNow = () => {'), APP_CONSUMER, 'export function s03Reader() { function PalmTracingPanel() { const confirmFeatures = (m: any, hand: any, dominant: any, options: any) => { const out = readV1R(m.toFeatureSetInput({ hand, dominantHand: dominant }), options); return out; }; return confirmFeatures; } return PalmTracingPanel(); }')],
    ['(review 455 delta R2) a webpack alias in next.config.js points outside the universe', edit(realSources, 'apps/web/next.config.js', "const { applyPalmistryExclusion } = require('./palmistry-build-exclusion');", "const { applyPalmistryExclusion } = require('./palmistry-build-exclusion');\nconst s03wrap = (c) => { c.resolve.alias.s03x = require('path').resolve(__dirname, '../../test/support'); return c; };")],
    ['(review 455 delta R2) a file: dependency in the app manifest', edit(realSources, 'apps/web/package.json', '"dependencies": {', '"dependencies": {\n    "s03x": "file:../../test/support",')],
    ['(review 455 delta R2) an imports map in the app manifest', edit(realSources, 'apps/web/package.json', '"dependencies": {', '"imports": { "#s03/*": "./../../test/support/*" },\n  "dependencies": {')],
    ['an app module side-effect-imports a test file', add(realSources, 'apps/web/lib/s03probe.ts', "import '../../../test/palmScan03Reading.test';")],
    // computed paths
    ['a computed import() of V1R in an app module', add(realSources, 'apps/web/lib/s03-ctl.ts', "const base = '../../../packages/palm-reading-engine/';\nexport const load = () => import(base + 'v1r/src/reading.mjs');")],
    ['a computed import() of V1R in the consumer', add(realSources, APP_CONSUMER, "const v1rBase = '../../../../packages/palm-reading-engine/';\nexport const loadAgain = () => import(v1rBase + 'v1r/src/pipeline.mjs');")],
    ['a split V1R path joined at run time in an app module', add(realSources, 'apps/web/lib/s03-ctl.ts', "const p = ['..', '..', '..', 'packages', 'palm-reading', '-engine', 'v1r', 'src', 'reading.mjs'].join('/');\nexport const load = () => import(p);")],
    ['require() of V1R in an app module', add(realSources, 'apps/web/lib/s03-ctl.js', "const v = require('../../../packages/palm-reading-engine/v1r/src/reading.mjs');\nmodule.exports = v;")],
    ['createRequire in the consumer', add(realSources, APP_CONSUMER, "import { createRequire } from 'module';\nconst req2 = createRequire(import.meta.url);\nexport const r2 = (p: string) => req2(p);")],
    ['eval of a V1R path in the consumer', add(realSources, APP_CONSUMER, "export const ev = () => eval('imp' + 'ort(\"../../../../packages/palm-reading-engine/v1r/src/reading.mjs\")');")],
    // impersonation of the bound import
    ['approved bytes in a comment while the real import loads the pipeline', edit(realSources, APP_CONSUMER, IMP, `// ${IMP}\nimport { runPipeline as readV1R } from '../../../../packages/palm-reading-engine/v1r/src/pipeline.mjs';`)],
    ['approved bytes as a string literal and no real import', edit(realSources, APP_CONSUMER, IMP, `export const s03 = ${JSON.stringify(IMP)};\nconst readV1R = (..._a: unknown[]) => null;`)],
    ['the same entry under a different alias', edit(realSources, APP_CONSUMER, IMP, IMP.replace('as readV1R', 'as readV1RAgain'))],
    ['the approved statement with a second name (V1RError)', edit(realSources, APP_CONSUMER, IMP, IMP.replace('as readV1R }', 'as readV1R, V1RError }'))],
    ['the alias bound to the pipeline instead of the entry', edit(realSources, APP_CONSUMER, IMP, IMP.replace('generateV1RReading', 'runPipeline').replace('reading.mjs', 'pipeline.mjs'))],
    ['the approved statement with a template-literal specifier', edit(realSources, APP_CONSUMER, IMP, IMP.replace(`'${SPEC}'`, `\`${SPEC}\``))],
    ['the approved statement duplicated in the consumer', add(realSources, APP_CONSUMER, IMP)],
    ['the approved line re-spelled with \\u escapes in a string', add(realSources, 'apps/web/lib/s03-ctl.ts', `export const t = "${IMP.replace(/-/g, '\\u002d').replace(/"/g, '\\"')}";`)],
    ['the E1 entry under the approved alias', edit(realSources, APP_CONSUMER, IMP, "import { generateConfirmedScannerReading as readV1R } from '../../../../packages/palm-reading-engine/e1/src/reading';")],
    ['the former D6-I1 E1 import restored in the consumer', edit(realSources, APP_CONSUMER, IMP, `${IMP}\n${FORMER_E1_APP_IMPORT}`)],
    // impersonation of the two guard assertions
    ['the G6 test carries a second copy of the approved assertion', add(realSources, G6_GUARD_TEST, `const again = { ${G6_GUARD_ASSERTION} };`)],
    ['the E1 guard carries a second copy of the approved assertion', add(realSources, E1_GUARD_TEST, `const again = { ${G6_GUARD_ASSERTION} };`)],
    ['another package test file uses the approved assertion text', add(realSources, 'packages/palm-reading-engine/prototype/test/s03-ctl.test.mjs', `const x = { ${G6_GUARD_ASSERTION} };`)],
    ['the G6 assertion turned into a real import', add(realSources, G6_GUARD_TEST, "import { generateV1RReading as g } from '../../v1r/src/reading.mjs';")],
  ];
  {
    const only = controls.find(([n]) => n.startsWith('(review 455 delta, consumer rule only)'))![1];
    const v = authoritativeVerdict(only);
    check('S03-N2. the call-site rule alone rejects a closure inside confirmFeatures (every verdict line is the consumer rule)', v.length > 0 && v.every((x) => /^consumer: .*V1R alias is called other than/.test(x)));
    if (!v.every((x) => /^consumer: /.test(x))) console.log('  S03-N2 verdict:', v.slice(0, 4));
  }
  for (const [name, tree] of controls) check(`S03-N. negative control: ${name} -> rejected by the authoritative verdict (consumer rule, B2b, B2e, B2f, B2g, B2i, B2j or a reference target)`, s03Reason(tree));
  // positives: the real consumer, unrelated text and an unrelated direct call are accepted
  check('S03-P. positive: the real tree is accepted: zero E1 app consumers, exactly one bound V1R app consumer, its alias only called', appImportViolations(realSources).length === 0 && authoritativeVerdict(realSources).length === 0 && !read(APP_CONSUMER).includes('palm-reading-engine/e1'));
  check('S03-P. positive: unrelated reading text and unrelated imports elsewhere are accepted', !s03Reason(add(realSources, 'apps/web/lib/s03-ok.ts', 'import { x } from "./other";\nexport const t = "reading the engine room";')));
  check('S03-F. every SCAN-03 control was built from the real files (each still holds its approved text exactly once)', fixtureProblems.length === 0 && read(APP_CONSUMER).split(CALL).length === 2);
  if (fixtureProblems.length) console.log('  fixtures:', [...new Set(fixtureProblems)]);
}
// ============================================================ R5. D6-I1-R5 (50384): recursive scope coverage, byte limit
{
  const add = (list: Src[], rel: string, text: string): Src[] => { const cur = list.find((f) => f.rel === rel); return [...list.filter((f) => f.rel !== rel), { rel, text: `${cur ? cur.text : ''}\n${text}\n` }]; };
  const specFrom = (rel: string, target = 'packages/palm-reading-engine/e1/src/reading') => { const r = path.posix.relative(path.posix.dirname(rel), target); return r.startsWith('.') ? r : `./${r}`; };
  const consumersOk = (tests: Src[]) => JSON.stringify(e1Reachers([...realSources, ...tests])) === JSON.stringify(E1_READING_CONSUMERS) && authoritativeVerdict(realSources, tests).length === 0;

  // ---- R5-T: the collector itself enumerates every depth (exercised on a real temporary directory tree)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-r5-enum-'));
  try {
    const files = ['a.ts', 'd1/b.ts', 'd1/d2/c.tsx', 'd1/d2/d3/d4/e.mts', 'd1/d2/d3/d4/f.cjs', 'node_modules/x.ts', '.git/y.ts', 'd1/data.json', 'd1/notes.md'];
    for (const f of files) { fs.mkdirSync(path.join(tmp, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), 'export const x = 1;\n'); }
    fs.symlinkSync(path.join(tmp, 'a.ts'), path.join(tmp, 'd1', 'linked.ts'));
    const enumProblems: string[] = [];
    const got = collect(tmp, (n) => TEST_EXT.test(n), true, enumProblems).map((f) => path.relative(tmp, path.join(ROOT, f.rel)).split(path.sep).join('/')).sort();
    const wantEnum = ['a.ts', 'd1/b.ts', 'd1/d2/c.tsx', 'd1/d2/d3/d4/e.mts', 'd1/d2/d3/d4/f.cjs'].sort();
    check('R5-T. enumeration: the scope collector finds sources at every directory depth (1-5), reports the symlinked file as a scope problem (R7: never followed), and skips node_modules/.git and non-source files', JSON.stringify(got) === JSON.stringify(wantEnum) && enumProblems.length === 1 && enumProblems[0].startsWith(`${toRel(ROOT, path.join(tmp, 'd1', 'linked.ts'))}: `));
    if (JSON.stringify(got) !== JSON.stringify(wantEnum)) console.log('  enumerated:', got, enumProblems);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  check('R5-T. the real test scope includes nested test infrastructure (test/support, test/fixtures)', testSources.some((f) => f.rel === 'test/support/palmImportIsolation.ts') && testSources.some((f) => f.rel.startsWith('test/fixtures/')) && !testSources.some((f) => f.rel === GATE_REL));

  // ---- R5-T: unapproved E1 consumers are rejected at any test directory depth; approved ones stay accepted
  const depths = ['test/r5Consumer.ts', 'test/support/r5Consumer.ts', 'test/a/b/r5Consumer.ts', 'test/a/b/c/d/r5Consumer.ts'];
  const allow = E1_READING_CONSUMERS[0];
  for (const rel of depths) {
    const lvl = rel.split('/').length - 1;
    check(`R5-T. depth ${lvl}: a standalone unlisted consumer (${rel}) importing E1 -> rejected`, !consumersOk(add(testSources, rel, `import '${specFrom(rel)}';`)));
    const viaAllowed = add(add(testSources, rel, `import '${specFrom(rel)}';\nexport const helper = 1;`), allow, `import '${specFrom(allow, rel.replace(/\.ts$/, ''))}';`);
    check(`R5-T. depth ${lvl}: an unlisted consumer (${rel}) reached from an approved consumer (the 50383 shape) -> rejected`, !consumersOk(viaAllowed));
    const clean = add(add(testSources, rel, "export const helper = 'reading';"), allow, `import '${specFrom(allow, rel.replace(/\.ts$/, ''))}';`);
    check(`R5-T. depth ${lvl}: positive -- a nested helper without E1 imported by an approved consumer -> accepted`, consumersOk(clean));
  }
  check('R5-T. a nested file named like an approved consumer (test/support/palm03E1Engine.test.ts) importing E1 -> rejected (approval is by exact path)', !consumersOk(add(testSources, 'test/support/palm03E1Engine.test.ts', `import '${specFrom('test/support/palm03E1Engine.test.ts')}';`)));
  check('R5-T. positive: the approved consumers and every occurrence-specific exception are unchanged and accepted', JSON.stringify(e1Reachers([...realSources, ...testSources])) === JSON.stringify(E1_READING_CONSUMERS) && bindingViolations(realSources).length === 0);

  // ---- R5-COV: completeness verified by enumerations INDEPENDENT of the collector (find(1) and the git index)
  const scanned = new Set([...realSources, ...testSources, ...realManifests].map((f) => f.rel).concat(GATE_REL));
  const inScope = (rel: string) => (/^(apps|packages)\//.test(rel) && UNIVERSE_EXT.test(rel)) || (rel.startsWith('test/') && TEST_EXT.test(rel)) || MANIFEST_NAME.test(path.posix.basename(rel));
  const skipped = (rel: string) => rel.split('/').some((p) => UNIVERSE_SKIP.includes(p));
  const fr = spawnSync('find', ['.', '(', '-name', 'node_modules', '-o', '-name', '.next', '-o', '-name', '.git', ')', '-prune', '-o', '-type', 'f', '-print'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const found = fr.status === 0 ? fr.stdout.split('\n').filter(Boolean).map((p) => p.replace(/^\.\//, '')).filter(inScope) : [];
  // R8: TRACKED entries are never dropped for an excluded directory name (only untracked dependency installs are)
  indexedForCoverageRef.fn = (cached: string[], others: string[]) => [...cached.filter((p) => inScope(p)), ...others.filter((p) => inScope(p) && !skipped(p))];
  const indexedForCoverage = indexedForCoverageRef.fn;
  const gc = spawnSync('git', ['ls-files', '-z', '--cached'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const go2 = spawnSync('git', ['ls-files', '-z', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const gr = { status: gc.status === 0 && go2.status === 0 ? 0 : 1 };
  const indexed = gr.status === 0 ? indexedForCoverage(gc.stdout.split('\0').filter(Boolean), go2.stdout.split('\0').filter(Boolean)).filter((p) => fs.existsSync(path.join(ROOT, p))) : [];
  const missing = [...new Set([...found, ...indexed])].filter((p) => !scanned.has(p));
  check(`R5-COV. independent enumeration: every in-scope file listed by find (${found.length}) and by the git index (${indexed.length || 'unavailable'}) is scanned -- apps/, packages/, every depth of test/ and every manifest`, fr.status === 0 && found.length > 600 && found.some((p) => p.startsWith('test/support/')) && missing.length === 0);
  if (missing.length) console.log('  not scanned:', missing.slice(0, 10));

  // ---- R5-B: the file-size limit is in BYTES (UTF-8), at, just below and just above 4,194,304; enforced before parsing
  const L = LIMITS.maxFileBytes;
  const sized = (bytes: number, unit: string) => { const ub = Buffer.byteLength(unit, 'utf8'); const avail = bytes - 4; const n = Math.floor(avail / ub); return `// ${unit.repeat(n)}${'x'.repeat(avail - n * ub)}\n`; };
  const units: Array<[string, string]> = [['ASCII (1-byte)', 'x'], ['2-byte UTF-8 (é)', 'é'], ['3-byte UTF-8 (€)', '€'], ['4-byte UTF-8 (U+1F600, a surrogate pair)', '\u{1F600}']];
  check('R5-B. the documented limit is 4,194,304 bytes', L === 4194304);
  for (const [name, unit] of units) {
    for (const [delta, label] of [[-1, 'limit - 1'], [0, 'limit'], [1, 'limit + 1']] as Array<[number, string]>) {
      const text = sized(L + delta, unit);
      const scan = scanFile('apps/web/lib/r5-size.ts', text);
      const over = scan.incomplete.some((x) => x.startsWith(`file larger than ${L} bytes`));
      const gateRejects = authoritativeVerdict([...realSources.filter((f) => f.rel !== 'apps/web/lib/r5-size.ts'), { rel: 'apps/web/lib/r5-size.ts', text }]).length > 0;
      const exact = Buffer.byteLength(text, 'utf8') === L + delta;
      if (delta > 0) check(`R5-B. ${name} at ${label} bytes (${text.length} JS characters) -> rejected by the scanner before parsing, and by the full gate verdict`, exact && over && scan.sf === null && scan.literals.length === 0 && gateRejects);
      else check(`R5-B. ${name} at ${label} bytes -> within the limit (scanned, and accepted by the full gate verdict)`, exact && !over && scan.sf !== null && !gateRejects);
    }
  }
  check('R5-B. a caller cannot understate the size: a stated byte count below the UTF-8 size is ignored, and an actual on-disk size above it counts', scanFile('apps/web/lib/r5-size.ts', sized(L + 1, 'é'), 1).incomplete.length > 0 && scanFile('apps/web/lib/r5-small.ts', 'export const a = 1;\n', L + 1).incomplete.length > 0);
  // the on-disk path: a real file is read, measured in bytes and rejected
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-r5-bytes-'));
  try {
    fs.writeFileSync(path.join(tmpB, 'big.ts'), sized(L + 1, 'é'));
    const [src] = collect(tmpB, (n) => n.endsWith('.ts'));
    check('R5-B. on disk: the collector records the actual source bytes of a multibyte file just over the limit, and the scan rejects it', !!src && src.bytes === L + 1 && src.text.length < L && scanOf(src).incomplete.length > 0);
  } finally { fs.rmSync(tmpB, { recursive: true, force: true }); }
}
// ============================================================ R6. D6-I1-R6 (50386): symlink policy and strict JSON
{
  // ---- R7-L (50388): EVERY symlink in a protected scope is rejected; exercised on a real temporary tree
  /** Independent of the collector: every symlink find(1) lists (outside node_modules/.next/.git) must be a reported
   *  scope problem -- never followed, never silently omitted. */
  const unaccountedLinks = (rootAbs: string, problems: string[]): string[] => {
    const fr = spawnSync('find', ['.', '(', '-name', 'node_modules', '-o', '-name', '.next', '-o', '-name', '.git', ')', '-prune', '-o', '-type', 'l', '-print'], { cwd: rootAbs, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (fr.status !== 0) return ['find failed'];
    return fr.stdout.split('\n').filter(Boolean).filter((p) => !problems.some((x) => x.startsWith(`${toRel(ROOT, path.join(rootAbs, p))}: `))).map((p) => `${p}: link not reported`);
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-r7-links-'));
  try {
    const w = (rel: string, text = 'export const x = 1;\n') => { fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true }); fs.writeFileSync(path.join(tmp, rel), text); };
    const ln = (target: string, rel: string) => { fs.mkdirSync(path.join(tmp, path.dirname(rel)), { recursive: true }); fs.symlinkSync(target, path.join(tmp, rel)); };
    w('a.ts'); w('real/leaf.ts', "import '../e1/src/reading';\n"); w('sub/deeper/ordinary.mts'); w('e1internal/helper.ts', "import '../src/reading';\n");
    ln('a.ts', 'fileLink.ts'); ln('fileLink.ts', 'chained.ts'); ln('../e1internal/helper.ts', 'sub/fileLinkOut.ts'); // regular-file links (the 50387 shape), direct and chained
    ln('real', 'dirLink'); ln('../real', 'deeper/nestedDirLink'); ln('dirLink', 'chainDir'); // directory, nested, chained-to-directory
    ln('missing.ts', 'dangling.ts'); ln('loopB', 'loopA'); ln('loopA', 'loopB'); // dangling, cyclic
    ln('real', 'node_modules'); // a dependency directory: out of scope by name (approved exclusion)
    const problems: string[] = [];
    const got = collect(tmp, (n) => TEST_EXT.test(n), true, problems);
    const rels = got.map((f) => path.relative(tmp, path.join(ROOT, f.rel)).split(path.sep).join('/')).sort();
    const flagged = problems.map((x) => path.relative(tmp, path.join(ROOT, x.slice(0, x.indexOf(': ')))).split(path.sep).join('/')).sort();
    const wantScanned = ['a.ts', 'e1internal/helper.ts', 'real/leaf.ts', 'sub/deeper/ordinary.mts'];
    const wantFlagged = ['chainDir', 'chained.ts', 'dangling.ts', 'deeper/nestedDirLink', 'dirLink', 'fileLink.ts', 'loopA', 'loopB', 'sub/fileLinkOut.ts'];
    check('R7-L. symlink policy: EVERY link is rejected -- regular-file (direct, chained, pointing elsewhere), directory, nested, chained-to-directory, dangling and cyclic; node_modules stays out of scope by name', JSON.stringify(flagged) === JSON.stringify(wantFlagged));
    check('R7-L. positive: ordinary files and directories at every depth are still enumerated and scanned, and nothing is read through a link', JSON.stringify(rels) === JSON.stringify(wantScanned));
    if (JSON.stringify(rels) !== JSON.stringify(wantScanned) || JSON.stringify(flagged) !== JSON.stringify(wantFlagged)) console.log('  scanned:', rels, 'flagged:', flagged);
    check('R7-L. links are rejected without being resolved: every scope problem names the link itself, never its target', problems.every((x) => /: symlink inside a protected scope \(rejected; never followed or resolved\)$/.test(x)));
    const linkedRoot = path.join(tmp, 'linkedScope');
    fs.symlinkSync(path.join(tmp, 'real'), linkedRoot);
    const rootProblems: string[] = [];
    check('R7-L. a protected scope root that is itself a link is rejected and not entered', collect(linkedRoot, (n) => TEST_EXT.test(n), true, rootProblems).length === 0 && rootProblems.length === 1 && /protected scope root is a symlink/.test(rootProblems[0]));
    fs.unlinkSync(linkedRoot);
    check('R7-COV. independent link verification (find -type l) accounts for every link in the temporary tree, and catches an omission when a reported link (file or directory) is withheld', unaccountedLinks(tmp, problems).length === 0 && unaccountedLinks(tmp, problems.filter((x) => !x.includes('fileLink.ts'))).some((x) => x.startsWith('./fileLink.ts')) && unaccountedLinks(tmp, problems.filter((x) => !x.includes('dirLink'))).some((x) => x.startsWith('./dirLink')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const realUnaccounted = unaccountedLinks(ROOT, scopeProblems);
  check(`R7-L. the real protected scopes: ${new Set(scopeProblems).size} scope problem(s), and every symlink find(1) lists is reported (the gate verdict R4-0 includes scope problems)`, scopeProblems.length === 0 && realUnaccounted.length === 0);
  if (scopeProblems.length || realUnaccounted.length) console.log('  scope:', [...scopeProblems, ...realUnaccounted].slice(0, 10));

  // ---- R6-J: every in-scope JSON file is parsed strictly by the authoritative scanner
  const swap = (list: Src[], rel: string, text: string): Src[] => [...list.filter((f) => f.rel !== rel), { rel, text }];
  const realText = (rel: string) => { const f = [...realSources, ...realManifests].find((x) => x.rel === rel); if (!f) throw new Error(`R6 fixture: ${rel} missing`); return f.text; };
  const verdictWith = (rel: string, text: string) => authoritativeVerdict(swap(realSources, rel, text).filter((f) => /^(apps|packages)\//.test(f.rel) || f.rel !== rel), testSources, swap(realManifests, rel, text)).length > 0 || (!/^(apps|packages)\//.test(rel) && referenceViolations([{ rel, text }]).length > 0) || scanFile(rel, text).incomplete.length > 0;
  const closeBrace = (t: string, insert: string) => { const i = t.lastIndexOf('}'); return `${t.slice(0, i)}${insert}${t.slice(i)}`; };
  const jsonFiles: Array<[string, string]> = [['application manifest', 'apps/web/package.json'], ['package manifest', 'packages/palm-reading-engine/prototype/package.json'], ['repository manifest', 'package.json'], ['public web manifest (the 50385 file)', 'apps/web/public/manifest.json'], ['TypeScript configuration', 'apps/web/tsconfig.json']];
  const malformed = (t: string): Array<[string, string]> => [
    ['trailing comma (the 50385 form)', `${t.trimEnd().slice(0, -1)},\n}\n`],
    ['single-quoted string', t.replace(/"/, "'").replace(/"/, "'")],
    ['unquoted key', closeBrace(t, ',\n  r6Unquoted: 1\n')],
    ['truncated document', t.slice(0, Math.floor(t.length / 2))],
    ['trailing garbage', `${t}\nx`],
    ['NaN value', closeBrace(t, ',\n  "r6": NaN\n')],
  ];
  let cells = 0, rejectedCells = 0; const missedJ: string[] = [];
  for (const [what, rel] of jsonFiles) for (const [how, text] of malformed(realText(rel))) { cells++; if (verdictWith(rel, text)) rejectedCells++; else missedJ.push(`${what} x ${how}`); }
  check(`R6-J. malformed JSON: all ${cells} cells (${jsonFiles.length} protected JSON kinds x ${malformed('{}').length} malformations) are rejected by the authoritative scanner`, cells === jsonFiles.length * 6 && rejectedCells === cells);
  if (missedJ.length) console.log('  accepted:', missedJ);
  const comment = (t: string) => t.replace('{', '{\n  // r6 comment\n');
  check('R6-J. comments are rejected in strict JSON files (package and public manifests) and accepted only in TypeScript configuration files (comments only: a tsconfig trailing comma is still rejected)', verdictWith('apps/web/package.json', comment(realText('apps/web/package.json'))) && verdictWith('apps/web/public/manifest.json', comment(realText('apps/web/public/manifest.json'))) && !verdictWith('apps/web/tsconfig.json', comment(realText('apps/web/tsconfig.json'))) && strictJsonProblem('apps/web/tsconfig.json', '{"a": 1,}') !== null && strictJsonProblem('apps/mcp/tsconfig.json', realText('apps/mcp/tsconfig.json')) === null);
  check('R6-J. positive: every real in-scope JSON file parses strictly and is accepted', [...realSources, ...realManifests].filter((f) => f.rel.endsWith('.json')).every((f) => strictJsonProblem(f.rel, f.text) === null && !scanOf(f).incomplete.length));
  check('R6-J. prohibited references inside VALID JSON are still detected (public manifest, MCP application manifest, tsconfig comment)', verdictWith('apps/web/public/manifest.json', closeBrace(realText('apps/web/public/manifest.json'), ',\n  "r6": "palm-reading-engine/e1"\n')) && verdictWith('apps/mcp/package.json', closeBrace(realText('apps/mcp/package.json'), ',\n  "r6": "reading-engine"\n')) && verdictWith('apps/web/tsconfig.json', realText('apps/web/tsconfig.json').replace('{', '{\n  // palm-reading-engine/e1\n')));
  const bigJson = `{"k": "${'a'.repeat(LIMITS.maxFileBytes)}",}`;
  const bigScan = scanFile('apps/web/public/r6-big.json', bigJson);
  check('R6-J. the byte limit is still enforced first: an oversized (and malformed) JSON file is rejected on size, before any JSON parse', bigScan.incomplete.length === 1 && bigScan.incomplete[0].startsWith(`file larger than ${LIMITS.maxFileBytes} bytes`) && bigScan.sf === null);
}
// ============================================================ R8. D6-I1-R8 (50390): preflight and excluded-directory policy
{
  check('R8-P. the preflight ran on the real repository root before any other check (it is the first check of this suite)', preflightOrder === 0);
  // a temporary protected tree: apps/, packages/, test/ with ordinary files
  const mkTree = () => { const t = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-r8-')); for (const f of ['apps/web/lib/ok.ts', 'packages/p/index.mjs', 'test/t.test.ts']) { fs.mkdirSync(path.join(t, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(t, f), 'export const x = 1;\n'); } return t; };
  // instrument every file-system entry point the preflight could use, counting accesses below a path
  const spyAccesses = <T>(below: string, fn: () => T): { result: T; accesses: number; reads: number } => {
    const names = ['readdirSync', 'readFileSync', 'statSync', 'opendirSync', 'existsSync', 'realpathSync', 'accessSync'] as const;
    const orig: Record<string, any> = {};
    const rfs = require('fs'); // the module object itself (the namespace import forwards to it)
    let accesses = 0, reads = 0;
    for (const n of names) { orig[n] = rfs[n]; rfs[n] = function (p: any, ...a: any[]) { const s2 = String(p); if (s2 === below || s2.startsWith(below + path.sep)) accesses++; if (n === 'readFileSync') reads++; return orig[n].call(this, p, ...a); }; }
    try { return { result: fn(), accesses, reads }; } finally { for (const n of names) rfs[n] = orig[n]; }
  };
  const t1 = mkTree();
  try {
    // 1. the protected root `apps` replaced by a directory symlink (the 50389 root witness): zero traversal below it
    const backing = path.join(t1, 'backing-apps');
    fs.renameSync(path.join(t1, 'apps'), backing);
    fs.symlinkSync(backing, path.join(t1, 'apps'));
    const r1 = spyAccesses(path.join(t1, 'apps'), () => preflight(t1, []));
    const r1b = spyAccesses(backing, () => preflight(t1, []));
    check('R8-P. a symlinked protected root (apps -> elsewhere) is rejected from its own lstat with ZERO listing, read or stat below the link or its target, and preflight reads no file at all', r1.result.some((x) => x === 'apps: protected scope root is a symlink (rejected before traversal)') && r1.accesses === 0 && r1b.accesses === 0 && r1.reads === 0);
    fs.unlinkSync(path.join(t1, 'apps'));
    fs.renameSync(backing, path.join(t1, 'apps'));
    // 2. a nested link inside a protected scope: reported from the listing, not followed, nothing read
    fs.symlinkSync(path.join(t1, 'packages'), path.join(t1, 'apps/web/lib/linked'));
    const r2 = spyAccesses(path.join(t1, 'apps/web/lib/linked'), () => preflight(t1, []));
    check('R8-P. a link inside a protected scope is rejected by the preflight from the directory listing (not followed, nothing read)', r2.result.some((x) => x.startsWith('apps/web/lib/linked: symlink inside a protected scope')) && r2.accesses === 0 && r2.reads === 0);
    fs.unlinkSync(path.join(t1, 'apps/web/lib/linked'));
    check('R8-P. positive: a tree of ordinary files and directories passes the preflight', preflight(t1, ['apps/web/lib/ok.ts', 'packages/p/index.mjs', 'test/t.test.ts']).length === 0);
    // 3. directory names never exempt tracked code (the 50389 bridge), with a REAL git index
    const bridge = 'apps/web/lib/node_modules/r8-bridge/index.js';
    fs.mkdirSync(path.join(t1, path.dirname(bridge)), { recursive: true });
    fs.writeFileSync(path.join(t1, bridge), "module.exports = require('../../../../../packages/palm-reading-engine/e1/src/reading');\n");
    fs.mkdirSync(path.join(t1, 'apps/web/.next/server'), { recursive: true });
    fs.writeFileSync(path.join(t1, 'apps/web/.next/server/chunk.js'), 'module.exports = 1;\n');
    const git = (...a: string[]) => spawnSync('git', ['-c', 'user.name=r8', '-c', 'user.email=r8@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: t1, encoding: 'utf8', env: cleanGitEnv() });
    git('init', '-q');
    git('add', '--', 'apps/web/lib/ok.ts', 'packages/p/index.mjs', 'test/t.test.ts');
    git('commit', '-q', '-m', 'r8 fixture');
    const untracked = preflight(t1, gitIndexed(t1, cleanGitEnv()));
    check('R8-X. positive: untracked dependency/generated content under node_modules and .next stays excluded (legitimate installs and build output)', gitIndexed(t1, cleanGitEnv()) !== null && untracked.length === 0);
    git('add', '-f', '--', bridge);
    git('add', '-f', '--', 'apps/web/.next/server/chunk.js');
    const tracked = preflight(t1, gitIndexed(t1, cleanGitEnv()));
    check('R8-X. a Git-indexed application file inside node_modules (the 50389 bridge) and one inside .next are rejected: directory names never exempt tracked code', tracked.some((x) => x.startsWith(`${bridge}: Git-indexed file inside an excluded directory`)) && tracked.some((x) => x.startsWith('apps/web/.next/server/chunk.js: Git-indexed file inside an excluded directory')) && tracked.length === 2);
    check('R8-X. an unavailable Git index fails closed', preflight(t1, null).some((x) => x.startsWith('git index unavailable')));
  } finally { fs.rmSync(t1, { recursive: true, force: true }); }
  // 4. the independent enumeration no longer drops tracked entries for an excluded directory name
  const hidden = 'apps/web/lib/node_modules/r8-bridge/index.js';
  const cov = indexedForCoverageRef.fn([hidden, 'apps/web/lib/ok.ts'], [hidden.replace('r8-bridge', 'installed-pkg'), 'apps/web/lib/new.ts']);
  check('R8-COV. the independent git enumeration (R5-COV) keeps every TRACKED entry regardless of directory name (so a hidden tracked file is reported as not scanned); only untracked dependency installs are skipped', cov.includes(hidden) && cov.includes('apps/web/lib/ok.ts') && cov.includes('apps/web/lib/new.ts') && !cov.some((p) => p.includes('installed-pkg')) && (gitIndexed(ROOT) ?? ['x/node_modules/y']).every((p) => !p.split('/').slice(0, -1).some((seg) => UNIVERSE_SKIP.includes(seg))));
}
// ============================================================ R9. D6-I1-R9 (50392): checkout evidence for the tracked-file preflight
{
  check('R9-0. the real checkout evidence is established: the effective index exists, is readable and valid, HEAD resolves to the pinned commit, and the tracked set comes from the index and the commit tree', (() => { const ev = checkoutTracked(ROOT); return ev.problems.length === 0 && !!ev.files && ev.files.length > 1000; })());
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-r9-'));
  const wt = `${t}-worktree`;
  try {
    const repo = path.join(t, 'repo');
    for (const f of ['apps/web/lib/ok.ts', 'packages/p/index.mjs', 'test/t.test.ts']) { fs.mkdirSync(path.join(repo, path.dirname(f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), 'export const x = 1;\n'); }
    const git = (cwd: string, ...a: string[]) => spawnSync('git', ['-c', 'user.name=r9', '-c', 'user.email=r9@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', env: cleanGitEnv() });
    git(repo, 'init', '-q'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'r9 fixture');
    const ev = (dir: string, env: NodeJS.ProcessEnv = cleanGitEnv()) => checkoutTracked(dir, env);
    const has = (e: CheckoutEvidence, re: RegExp) => e.files === null && e.problems.some((x) => re.test(x));
    check('R9-C. positive: a normal checkout is accepted (index and pinned commit tree)', ev(repo).problems.length === 0 && (ev(repo).files ?? []).includes('apps/web/lib/ok.ts'));
    git(repo, 'worktree', 'add', '-q', '--detach', wt);
    const wtIndex = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd: wt, encoding: 'utf8', env: cleanGitEnv() }).stdout.trim();
    check('R9-C. positive: a linked worktree is accepted -- its index is resolved by Git under the main repository\'s worktrees directory', ev(wt).problems.length === 0 && (ev(wt).files ?? []).includes('packages/p/index.mjs') && wtIndex.includes(`${path.sep}worktrees${path.sep}`) && fs.existsSync(wtIndex));
    const idx = path.join(repo, '.git', 'index');
    const saved = fs.readFileSync(idx);
    // the exact 50391 shape: the physical index removed, HEAD intact -- git ls-files still exits 0
    fs.renameSync(idx, `${idx}.r9`);
    const lsStillOk = spawnSync('git', ['ls-files', '--cached'], { cwd: repo, encoding: 'utf8', env: cleanGitEnv() }).status === 0;
    check('R9-M. the physically missing index (the 50391 witness: HEAD intact, git ls-files exits 0) is rejected by the preflight', lsStillOk && has(ev(repo), /the Git index does not exist/) && preflight(repo, ev(repo).files, ev(repo).problems).length > 0);
    fs.renameSync(`${idx}.r9`, idx);
    check('R9-M. GIT_INDEX_FILE pointing to a missing file is rejected (the effective index is the one Git resolves)', has(ev(repo, { ...cleanGitEnv(), GIT_INDEX_FILE: path.join(t, 'no-such-index') }), /the Git index does not exist/));
    fs.writeFileSync(idx, 'not a valid git index\n');
    check('R9-M. a corrupt index is rejected', has(ev(repo), /no valid index header|could not read the index/));
    fs.writeFileSync(idx, saved.subarray(0, 8));
    check('R9-M. a truncated index is rejected', has(ev(repo), /no valid index header|could not read the index/));
    fs.writeFileSync(idx, saved);
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    fs.chmodSync(idx, 0o000);
    const unreadable = ev(repo);
    fs.chmodSync(idx, 0o644);
    check(`R9-M. an unreadable index is rejected${isRoot ? ' (running as root: the read-permission case cannot be produced, so a directory in place of the index is used)' : ''}`, isRoot ? (() => { fs.renameSync(idx, `${idx}.r9`); fs.mkdirSync(idx); const r = has(ev(repo), /is not a regular file/); fs.rmdirSync(idx); fs.renameSync(`${idx}.r9`, idx); return r; })() : has(unreadable, /is not readable|could not read the index/));
    check('R9-C. positive: the restored index is accepted again', ev(repo).problems.length === 0);
    // the pinned commit tree is an additional authoritative source of tracked paths
    const bridge = 'apps/web/lib/node_modules/r9-bridge/index.js';
    fs.mkdirSync(path.join(repo, path.dirname(bridge)), { recursive: true });
    fs.writeFileSync(path.join(repo, bridge), "module.exports = require('../../../../../packages/palm-reading-engine/e1/src/reading');\n");
    git(repo, 'add', '-f', '--', bridge); git(repo, 'commit', '-q', '-m', 'bridge'); git(repo, 'rm', '-q', '--cached', '--', bridge);
    const treeOnly = ev(repo);
    const indexHasIt = spawnSync('git', ['ls-files', '--cached', '--', bridge], { cwd: repo, encoding: 'utf8', env: cleanGitEnv() }).stdout.trim() !== '';
    check('R9-T. a tracked file present only in the pinned commit tree (removed from the index) inside node_modules is still rejected', !indexHasIt && (treeOnly.files ?? []).includes(bridge) && preflight(repo, treeOnly.files, treeOnly.problems).some((x) => x.startsWith(`${bridge}: Git-indexed file inside an excluded directory`)));
    const unborn = path.join(t, 'unborn');
    fs.mkdirSync(path.join(unborn, 'apps'), { recursive: true }); fs.writeFileSync(path.join(unborn, 'apps', 'a.ts'), 'export {};\n');
    git(unborn, 'init', '-q'); git(unborn, 'add', '-A');
    check('R9-M. a checkout whose HEAD does not resolve to a commit (no pinned tree) fails closed', has(ev(unborn), /HEAD does not resolve to a commit/));
    check('R9-M. a directory that is not a Git checkout fails closed', has(ev(os.tmpdir()), /cannot resolve the index location|could not read the index|HEAD does not resolve/));
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', wt], { cwd: path.join(t, 'repo'), env: cleanGitEnv() });
    fs.rmSync(t, { recursive: true, force: true }); fs.rmSync(wt, { recursive: true, force: true });
  }
}
check('B3. @mediapipe/tasks-vision is imported in exactly one module, lazily (dynamic import)', JSON.stringify(importersOf(/(from|import\(|require\()\s*['"]@mediapipe\/tasks-vision['"]/)) === JSON.stringify([`${LIB_DIR}/mediapipeDetector.ts`]) && /await import\('@mediapipe\/tasks-vision'\)/.test(read(`${LIB_DIR}/mediapipeDetector.ts`)) && !/^import .*@mediapipe/m.test(read(`${LIB_DIR}/mediapipeDetector.ts`)));
check('B4. the build exclusion still swaps exactly components/PalmistryView (which roots the whole image-input subtree)', (() => { const { PALMISTRY_VIEW_REQUEST } = require('../apps/web/palmistry-build-exclusion'); return PALMISTRY_VIEW_REQUEST.test('../components/PalmistryView') && !PALMISTRY_VIEW_REQUEST.test('./palm-scan/PalmImageInput'); })());
check('B5. the production stand-in is unchanged and imports nothing image-related', !/palm-scan|palm-analysis|mediapipe/.test(read('apps/web/components/PalmistryView.unpublished.tsx')));
check('B6. page.tsx does not reference the image input (no new route/tab)', !/palm-scan|palm-analysis|PalmImageInput/.test(read('apps/web/app/page.tsx')) && !fs.existsSync(path.join(WEB, 'app/palmistry')) && !fs.existsSync(path.join(WEB, 'app/palm')));
check('B7. no API route for images was added', !walk(path.join(WEB, 'app')).some((f) => /palm|image-upload|upload/i.test(path.relative(WEB, f))));
check('B8. one detector only: no other hand/pose model or vision library dependency', (() => { const pkg = JSON.parse(read('apps/web/package.json')); const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }); return deps.filter((d) => /mediapipe|tensorflow|tfjs|onnx|opencv|handtrack/i.test(d)).join() === '@mediapipe/tasks-vision'; })());
check('B9. MediaPipe is pinned exactly to 1.2.0', JSON.parse(read('apps/web/package.json')).dependencies['@mediapipe/tasks-vision'] === '1.2.0');

// ============================================================ C. gate
const gate = read(`${LIB_DIR}/gate.ts`);
check("C1. gate requires NODE_ENV === 'development' AND the explicit flag value", /nodeEnv === 'development' && flag === PALM_IMAGE_INPUT_FLAG_VALUE/.test(gate) && /PALM_IMAGE_INPUT_FLAG_VALUE = 'g5-i1-dev'/.test(gate));
check('C2. the component checks the gate before creating any session or model', /if \(!isPalmImageInputEnabled\(\)\) return null;\s*return <PalmImageInputEnabled/.test(read(`${UI_DIR}/PalmImageInput.tsx`)));
check('C3. the session refuses work when the gate is closed', /if \(!enabled\(\)\) \{\s*emit\(\{ phase: 'error'[^}]*palmInputError\('feature-disabled'\)/.test(read(`${LIB_DIR}/session.ts`)));
check('C4. the flag is not set in any committed env file or Vercel config', !['apps/web/.env.example', 'apps/web/vercel.json', '.github/workflows/ci.yml', 'deploy/compose.yml', 'deploy/Dockerfile'].some((f) => fs.existsSync(path.join(ROOT, f)) && /NEXT_PUBLIC_AURA_PALM_IMAGE_INPUT|g5-i1-dev/.test(read(f))));
// AURA-PALM-01-G3: content approval (Product Owner, 2026-11-24) covers the educational guide only; it never authorises image input (see the unconditional image-input exclusion checks).
check('C5. Palmistry content review record is exactly the Product Owner content-only approval (independentScholarlyReview false)', (() => { const s = JSON.parse(read('packages/palmistry/src/review-status.json')); return s.status === 'APPROVED' && s.approvedBy !== null && s.approvedBy.reviewer === 'Product Owner' && s.approvedBy.role === 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW' && s.approvedBy.independentScholarlyReview === false && s.approvedBy.contentCommit === 'f723942' && s.approvedBy.date === '2026-11-24' && /AURA-PALM-01-G3-SCHOLAR-WAIVER\.md §5/.test(s.approvedBy.basis) && Object.keys(s.approvedBy).sort().join(',') === 'basis,contentCommit,date,independentScholarlyReview,reviewer,role'; })());

// ============================================================ D. dev-only assets
check('D1. the dev asset directory is gitignored', /^public\/palm-dev-assets\/$/m.test(read('apps/web/.gitignore')) && spawnSync('git', ['check-ignore', '-q', 'apps/web/public/palm-dev-assets/mediapipe-1.2.0/hand_landmarker.task'], { cwd: ROOT }).status === 0);
check('D2. the dev asset directory is excluded from Docker build context', /^apps\/web\/public\/palm-dev-assets$/m.test(read('.dockerignore')));
check('D3. no dev asset is tracked by git', spawnSync('git', ['ls-files', 'apps/web/public/palm-dev-assets'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() === '');
{
  const assets = require('../apps/web/scripts/palm-dev-assets');
  check('D4. asset installer refuses to run in CI / Vercel / production', Boolean(assets.refuseOutsideDev({ CI: 'true' })) && Boolean(assets.refuseOutsideDev({ VERCEL: '1' })) && Boolean(assets.refuseOutsideDev({ NODE_ENV: 'production' })) && assets.refuseOutsideDev({}) === null);
  const pkgDir = path.join(WEB, 'node_modules/@mediapipe/tasks-vision');
  const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const wasmPins = Object.entries(assets.PINNED as Record<string, string>).filter(([k]) => k.startsWith('wasm/'));
  check('D5. pinned WASM hashes equal the installed npm package files (6/6)', wasmPins.length === 6 && wasmPins.every(([rel, h]) => fs.existsSync(path.join(pkgDir, rel)) && sha(path.join(pkgDir, rel)) === h));
  check('D6. pinned model hash equals the G4-A ASSET_SHA256SUMS value', assets.PINNED['hand_landmarker.task'] === 'fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1');
  check('D7. asset base is a same-origin path matching the installer destination', (() => { const src = read(`${LIB_DIR}/mediapipeDetector.ts`); return /PALM_MEDIAPIPE_ASSET_BASE = `\/palm-dev-assets\/mediapipe-\$\{PALM_MEDIAPIPE_VERSION\}`/.test(src) && assets.DEST.endsWith(path.join('public', 'palm-dev-assets', 'mediapipe-1.2.0')); })());
}

// ============================================================ E. production bundle scanner (extended)
const scanner = require('../apps/web/scripts/check-palmistry-bundle');
const imageSources = FEATURE_FILES.map(read).join('\n') + fs.readFileSync(path.join(WEB, 'node_modules/@mediapipe/tasks-vision/vision_bundle.mjs'), 'utf8');
for (const s of scanner.IMAGE_INPUT_SENTINELS) check(`E1. image-input sentinel present in its source: ${s}`, imageSources.includes(s));
check('E2. image-input sentinels are ASCII-only', scanner.IMAGE_INPUT_SENTINELS.every((s: string) => /^[\x20-\x7e]+$/.test(s)));
check('E3. the original Palmistry sentinels are unchanged (8)', scanner.SENTINELS.length === 8);
check('E4. no image-input sentinel occurs in the production stand-in or page.tsx', scanner.IMAGE_INPUT_SENTINELS.every((s: string) => !read('apps/web/components/PalmistryView.unpublished.tsx').includes(s) && !read('apps/web/app/page.tsx').includes(s)));
{
  // Negative controls against throwaway trees, using the REAL scanner CLI.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'palm-g5-scan-'));
  const web = path.join(tmp, 'apps/web');
  fs.mkdirSync(path.join(web, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'packages/palmistry/src'), { recursive: true });
  fs.copyFileSync(path.join(WEB, 'scripts/check-palmistry-bundle.js'), path.join(web, 'scripts/check-palmistry-bundle.js'));
  fs.copyFileSync(path.join(WEB, 'palmistry-build-exclusion.js'), path.join(web, 'palmistry-build-exclusion.js'));
  fs.writeFileSync(path.join(tmp, 'packages/palmistry/src/review-status.json'), JSON.stringify({ status: 'PENDING_HUMAN_REVIEW', approvedBy: null }));
  const runScan = () => spawnSync(process.execPath, [path.join(web, 'scripts/check-palmistry-bundle.js')], { encoding: 'utf8' });
  fs.mkdirSync(path.join(web, '.next/static/chunks'), { recursive: true });
  fs.writeFileSync(path.join(web, '.next/static/chunks/clean.js'), 'console.log("hello")');
  const clean = runScan();
  check('E5. scanner passes a clean build tree', clean.status === 0 && /image-input sentinels/.test(clean.stdout));
  fs.writeFileSync(path.join(web, '.next/static/chunks/leak.js'), 'var x="/palm-dev-assets/mediapipe-1.2.0";');
  const leak = runScan();
  check('E6. scanner FAILS when the image-input code leaks into a production chunk', leak.status === 1 && /palm-dev-assets/.test(leak.stderr));
  fs.unlinkSync(path.join(web, '.next/static/chunks/leak.js'));
  fs.writeFileSync(path.join(web, '.next/static/chunks/mp.js'), 'u="https://odml.pa.googleapis.com/v1/log"');
  check('E7. scanner FAILS when the MediaPipe bundle leaks into a production chunk', runScan().status === 1);
  fs.unlinkSync(path.join(web, '.next/static/chunks/mp.js'));
  fs.mkdirSync(path.join(web, 'public/palm-dev-assets/mediapipe-1.2.0'), { recursive: true });
  fs.writeFileSync(path.join(web, 'public/palm-dev-assets/mediapipe-1.2.0/hand_landmarker.task'), 'x');
  const assetsLeak = runScan();
  check('E8. scanner FAILS if dev MediaPipe assets are present in the build tree', assetsLeak.status === 1 && /development-only MediaPipe assets/.test(assetsLeak.stderr));
  fs.writeFileSync(path.join(tmp, 'packages/palmistry/src/review-status.json'), JSON.stringify({ status: 'APPROVED', approvedBy: 'x' }));
  check('E9. ...even if Palmistry content were approved (dev assets never ship)', runScan().status === 1);
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ============================================================ F. frozen research + scope
// AURA-PALM-G5-C1 base compatibility: packages/palm-reading-engine (G6-I1,
// merged after this suite's 1741a95 base) legitimately vendors hash-pinned
// frozen D1 output for its synthetic adapter tests. It is excluded from F1
// only; its isolation is enforced by its own isolation tests (nothing imports
// it) and the unconditional apps/web/scripts/check-palm-engine-bundle.js guard.
const PALM_ENGINE_DIR = path.join(ROOT, 'packages', 'palm-reading-engine') + path.sep;
check('F1. no reference to the frozen D1 file, C5 evaluation or G4-D1 worktree in the app', !sources.filter((f) => !f.startsWith(PALM_ENGINE_DIR)).some((f) => /creases-directional-d1|c5-eval|palm-g4d1|palm-scan-g4d1/.test(fs.readFileSync(f, 'utf8'))));
check('F2. no database change (no palm migration, schema untouched)', fs.readdirSync(path.join(WEB, 'prisma/migrations')).every((m) => !/palm/i.test(m)) && !/palm/i.test(read('apps/web/prisma/schema.prisma')));
check('F3. production nginx headers untouched (camera=() and no wasm-unsafe-eval still in place)', /camera=\(\)/.test(read('deploy/nginx-aura.conf')) && !/wasm-unsafe-eval/.test(read('deploy/nginx-aura.conf')));
check('F4. native permission manifests untouched (no CAMERA / NSCameraUsageDescription)', !/android\.permission\.CAMERA/.test(read('apps/web/android/app/src/main/AndroidManifest.xml')) && !/NSCameraUsageDescription/.test(read('apps/web/ios/App/App/Info.plist')));
check('F5. no new product analytics event for palm images', !/PALM(ISTRY)?_(IMAGE|PHOTO|UPLOAD|SCAN)/.test(read('apps/web/lib/productEvents.ts')));
// AURA-PALM-D6-I1 (owner-approved B3) -- F7 AMENDMENT, REPLACED by AURA-PALM-SCAN-03 (owner-approved, 2026-12-10): the
// scanner shows V1R's reading under its three section headings and names the two areas this version does not cover.
// The ONLY app-authored text allowed to name those is the exact <reading-sections> block below (headings and ids, no
// interpretation); F7 then applies, unchanged, to everything else in the scanner's user copy. Interpretation text is
// V1R output at runtime (checked behaviourally in test/palmScan03ReadingJsdom.test.ts).
const READING_TOPICS_BLOCK = `// <reading-sections> SCAN-03: the three V1R section HEADINGS (as in the V1R catalogue) and the two areas this version
// does not cover. Headings only: no interpretation text may be written here (the privacy gate F7 accepts exactly this
// block and nothing else).
export const READING_SECTIONS = Object.freeze([
  Object.freeze({ id: 'how-you-think-and-work', label: 'How you think and work' }),
  Object.freeze({ id: 'how-you-care', label: 'How you care' }),
  Object.freeze({ id: 'what-you-bring', label: 'What you bring' }),
]);
export const NOT_COVERED_AREAS = Object.freeze([
  Object.freeze({ id: 'career', label: 'Career and work' }),
  Object.freeze({ id: 'life-direction', label: 'Life direction' }),
]);
// </reading-sections>`;
const F7_BANNED = /personality|relationship|career|your future|destiny|lifespan|diagnos|medical|identif(y|ies) you|biometric/i;
/** F7 with the one accepted block removed -- null when the block is missing, duplicated or altered (fails closed). */
const f7Copy = (ui: string): string | null => (ui.split(READING_TOPICS_BLOCK).length === 2 ? ui.replace(READING_TOPICS_BLOCK, '') : null);
const scannerUi = read(`${UI_DIR}/PalmImageInput.tsx`);
const userCopy = [f7Copy(scannerUi) ?? scannerUi, read(`${LIB_DIR}/analyze.ts`), read(`${LIB_DIR}/validate.ts`)].join('\n');
check('F6. no claim that palm lines were detected', !/lines? (were|was|have been|has been) (detected|found)|detected (your )?(palm )?lines|line detection complete/i.test(userCopy));
check('F7a. (SCAN-03) the reading-section headings block occurs exactly once, byte-identical to the approved block', f7Copy(scannerUi) !== null);
check('F7. no personality / relationship / career / future / medical / identity claims in user copy (outside the approved topic headings)', f7Copy(scannerUi) !== null && !F7_BANNED.test(userCopy));
{
  const f7Fails = (ui: string) => { const c = f7Copy(ui); return c === null || F7_BANNED.test(c); };
  check('F7-neg1. negative: an app-authored interpretation outside the block fails F7', f7Fails(scannerUi.replace("const SECTION_EMPTY =", "const APP_TEXT = 'Your career will flourish.';\nconst SECTION_EMPTY =")));
  check('F7-neg2. negative: interpretation text added inside the section block fails F7a', f7Fails(scannerUi.replace("label: 'Career and work' }", "label: 'Career and work: you will lead' }")));
  check('F7-neg3. negative: a second copy of the block (to hide text) fails F7a', f7Fails(`${scannerUi}\n${READING_TOPICS_BLOCK}`));
  check('F7-neg4. negative: a banned word outside the block in another form ("relationship advice") fails F7', f7Fails(scannerUi.replace("const NOT_COVERED_TEXT =", "const X = 'relationship advice';\nconst NOT_COVERED_TEXT =")));
}

// ============================================================ A4c behavioural (AURA-PALM-04-I5-R1, 50362 F2)
// The A4c static checks above are kept; these run the REAL camera adapter in this process against an installed fake
// browser camera surface (navigator.mediaDevices), so an extra or disguised acquisition, or a disabled non-video
// refusal, is caught by behaviour rather than by source text.
async function cameraBehaviour(): Promise<void> {
  type T = { kind: string; readyState: string; stops: number; stop(): void };
  const track = (kind: string): T => ({ kind, readyState: 'live', stops: 0, stop() { this.stops++; this.readyState = 'ended'; } });
  let requests = 0;
  const handed: T[][] = [];
  let mixed = false;
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const savedSecure = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  const constraints: unknown[] = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: (c: unknown) => { requests++; constraints.push(JSON.parse(JSON.stringify(c))); const ts = mixed ? [track('video'), track('audio')] : [track('video')]; handed.push(ts); return Promise.resolve({ getTracks: () => ts.slice() }); } } } });
  Object.defineProperty(globalThis, 'isSecureContext', { configurable: true, value: true });
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { createPalmCamera } = require('../apps/web/lib/palm-analysis/camera');
    const cam = createPalmCamera();
    check('A4c-5. behaviour: creating the camera makes no browser acquisition request', requests === 0);
    await cam.start();
    check('A4c-6. behaviour: exactly ONE browser acquisition request per accepted explicit start, video only', requests === 1 && constraints.every((c: any) => c && c.audio === false && !!c.video) && cam.getState().phase === 'live');
    await cam.start();
    check('A4c-7. behaviour: start() while live is not accepted and requests nothing', requests === 1);
    cam.stop('done');
    await cam.start();
    check('A4c-8. behaviour: a second accepted start makes exactly one more request; the first stream\'s tracks are all stopped', requests === 2 && handed[0].every((t) => t.readyState === 'ended'));
    cam.stop('done');
    mixed = true;
    await cam.start();
    const last = handed[handed.length - 1];
    check('A4c-9. behaviour: an unexpected mixed video/audio stream is REJECTED and every acquired track is stopped', cam.getState().phase === 'error' && last.length === 2 && last.every((t) => t.stops === 1 && t.readyState === 'ended'));
    cam.dispose();
    check('A4c-10. behaviour: after teardown no acquired track is live', handed.every((ts) => ts.every((t) => t.readyState === 'ended')));
  } finally {
    if (savedNav) Object.defineProperty(globalThis, 'navigator', savedNav); else delete (globalThis as any).navigator;
    if (savedSecure) Object.defineProperty(globalThis, 'isSecureContext', savedSecure); else delete (globalThis as any).isSecureContext;
  }
}

cameraBehaviour().catch((e) => check(`A4c behaviour (uncaught: ${String(e).slice(0, 120)})`, false)).then(() => {
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
});
