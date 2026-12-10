/**
 * AURA-PALM-SCAN-03 -- the scanner's V1R integration in Node, SYNTHETIC fixtures only (the four P4-I4 scanner-journey
 * fixtures, produced by the real tracing model from the synthetic hand). The V1R equivalents of the D6-I1 source rules
 * (palmD6I1Reading A3/A3b/A3c) and of its reading-view bundle control (A8), plus the scanner's mode options:
 *   S1-S4  source rules: the reading is made once, at confirmation, through the ONE bound V1R import (alias called
 *          once); only V1R's output and the I1 feature set are kept; the view renders only V1R text fields; publication
 *          is the default and research preview needs the explicit option AND a development build;
 *   S5     the scanner's exact option objects against the real V1R entry point: publication -> "content not yet
 *          approved" with no items for every fixture (empty register, no research or E1 fallback); research preview
 *          refused outside development; research preview in development = unapproved, unvalidated items;
 *   S6     production inclusion is still detected: the image-input scanner flags the reading view, the E1/V1R guard
 *          flags V1R library content; the production build swaps the scanner (the only engine importer) for its stub.
 *
 *   npx ts-node test/palmScan03Reading.test.ts
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const ROOT = path.join(__dirname, '..');
let passed = 0;
const failures: string[] = [];
const check = (name: string, cond: boolean, detail?: unknown) => {
  if (cond) { passed++; console.log(`OK   ${name}`); } else { failures.push(name); console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 300)}`}`); }
};
// tests may use V1R directly (privacy gate B2f: tests are outside apps/ and packages/)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { generateV1RReading } = require('../packages/palm-reading-engine/v1r/src/reading.mjs');
const FIX = path.join(ROOT, 'packages/palm-reading-engine/e1/preview/fixtures');
const fixtures = fs.readdirSync(FIX).filter((f) => f.endsWith('.json')).sort().map((f) => ({ name: f, ...JSON.parse(fs.readFileSync(path.join(FIX, f), 'utf8')) }));
const refusedWith = (fn: () => unknown, code: string) => { try { fn(); return false; } catch (e: any) { return e?.code === code; } };
const items = (r: any) => r.sections.flatMap((s: any) => s.items);

async function run() {
  const ui = fs.readFileSync(path.join(ROOT, 'apps/web/components/palm-scan/PalmImageInput.tsx'), 'utf8');
  // ---------------------------------------------------------------- S1-S4 source rules
  check('S1. the reading is made once, at confirmation, from the confirmed tracing input, through the bound alias (called exactly once); only V1R output + the I1 feature set are kept',
    /const out = readV1R\(m\.toFeatureSetInput\(\{ hand, dominantHand: dominant \}\), options\);/.test(ui)
    && /reading = deepFreeze\(JSON\.parse\(JSON\.stringify\(out\)\)\) as V1RReading;/.test(ui)
    && /setConfirmed\(Object\.freeze\(\{ key: reviewKey, featureSet: deepFreeze\(JSON\.parse\(JSON\.stringify\(r\.featureSet\)\)\), reading, at: Date\.now\(\) \}\)\);/.test(ui)
    && (ui.match(/\breadV1R\(/g) ?? []).length === 1 && !/palm-reading-engine\/e1|generateConfirmedScannerReading/.test(ui));
  {
    // review 455 P3: retention outside React state -- the consumer keeps no module-scope mutable state at all
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ts = require('typescript');
    const sf = ts.createSourceFile('PalmImageInput.tsx', ui, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const mutable = sf.statements.filter((st: any) => ts.isVariableStatement(st) && !(st.declarationList.flags & ts.NodeFlags.Const)).map((st: any) => st.getText(sf).slice(0, 80));
    check('S1b. the consumer declares no module-scope let/var (no reading, input or alias can be parked outside React state)', mutable.length === 0, mutable);
  }
  check('S2. the confirmed record type holds only key, featureSet, reading (V1R output or null) and at', /type ConfirmedFeatures = \{ readonly key: string; readonly featureSet: unknown; readonly reading: V1RReading \| null; readonly at: number \};/.test(ui));
  check('S3. the reading view renders only V1R text fields for interpretations (observation, tradition text, reflection, sources, frame, not-assessed wording)',
    /\{it\.observation\}/.test(ui) && /\{it\.tradition\.text\}/.test(ui) && /\{it\.reflection\}/.test(ui) && /\{reading\.frame\}/.test(ui) && /\{n\.wording\}/.test(ui) && /\{s\.author\}, <em>\{s\.title\}<\/em>, \{s\.locator\}/.test(ui));
  check('S4. publication is the default; research preview needs the explicit option AND a development build; the option is part of the review key; publication without approval is blocked (no fallback)',
    /const options = researchPreview && isDevelopmentBuild\(\) \? \{ mode: 'research-preview', researchPreview: true \} : \{ mode: 'publication' \};/.test(ui)
    && /const isDevelopmentBuild = \(\): boolean => process\.env\.NODE_ENV === 'development';/.test(ui)
    && /const \[researchPreview, setResearchPreview\] = useState\(false\);/.test(ui)
    && /\$\{researchPreview \? 'research-preview' : 'publication'\}`;/.test(ui)
    && /\{isDevelopmentBuild\(\) && \(\n\s+<label style=\{radioLabel\} data-testid="palm-review-research-preview-label">/.test(ui)
    && /const blocked = reading\.mode === 'publication' && !reading\.publicationApproved;/.test(ui));

  // ---------------------------------------------------------------- S5 the scanner's options against the real V1R entry
  const env = process.env as Record<string, string | undefined>;
  check('S5-0. the four synthetic scanner-journey fixtures are present and declared synthetic', fixtures.length === 4 && fixtures.every((f) => f.synthetic === true && f.source === 'synthetic-scanner-journey'));
  env.NODE_ENV = 'development';
  for (const f of fixtures) {
    const pub = generateV1RReading(f.input, { mode: 'publication' });
    check(`S5. ${f.scenario}: publication (the default) -> no items, content not yet approved or no supported content, never research or E1 content`, items(pub).length === 0 && ['content-not-yet-approved', 'no-supported-content'].includes(pub.emptyResult) && pub.publicationApproved === false && pub.contentStatus === 'APPROVED_ONLY');
  }
  const all = fixtures.find((f) => f.scenario === 'all-lines-confirmed') ?? fixtures[0];
  check('S5b. the all-lines fixture in publication is "content not yet approved" (matched, but nothing approved)', generateV1RReading(all.input, { mode: 'publication' }).emptyResult === 'content-not-yet-approved');
  const rp = generateV1RReading(all.input, { mode: 'research-preview', researchPreview: true });
  check('S5c. research preview in development: items present, every one unapproved research content with unvalidated parameters', items(rp).length > 0 && items(rp).every((it: any) => it.contentStatus === 'UNAPPROVED_RESEARCH_CONTENT' && it.parametersValidated === false && it.approval === null) && rp.publicationApproved === false);
  for (const ne of ['production', 'test', undefined]) {
    if (ne === undefined) delete env.NODE_ENV; else env.NODE_ENV = ne;
    check(`S5d. research preview refused outside development (NODE_ENV=${ne ?? 'unset'})`, refusedWith(() => generateV1RReading(all.input, { mode: 'research-preview', researchPreview: true }), 'research-preview-refused'));
  }
  env.NODE_ENV = 'development';
  check('S5e. research preview refused without the explicit option, even in development', refusedWith(() => generateV1RReading(all.input, { mode: 'research-preview' }), 'research-preview-refused'));
  check('S5f. the reading output carries no landmarks, image size or trace points', !/landmarks|imageWidth|imageHeight|palmPoints|"points"/.test(JSON.stringify(rp)));

  // ---------------------------------------------------------------- S6 production inclusion is still detected
  {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const imageScanner = require('../apps/web/scripts/check-palmistry-bundle');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const guard = require('../apps/web/scripts/check-palm-e1-bundle.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's03-scan-'));
    try {
      fs.mkdirSync(path.join(tmp, '.next/static/chunks'), { recursive: true });
      fs.writeFileSync(path.join(tmp, '.next/static/chunks/clean.js'), 'console.log("clean")');
      const clean = imageScanner.scanImageInput(tmp);
      const v1rLib = fs.readFileSync(path.join(ROOT, 'packages/palm-reading-engine/v1r/library/packaged-content.mjs'), 'utf8');
      fs.writeFileSync(path.join(tmp, '.next/static/chunks/leak.js'), `var v={version:"palm-scan-03-reading-ui@0.1.0"};${v1rLib.slice(0, 4000)}`);
      const leak = imageScanner.scanImageInput(tmp);
      check('S6. the image-input bundle scanner flags a build containing the V1R reading view, and passes a clean one', clean.length === 0 && leak.some((x: any) => x.sentinel === 'palm-scan-03-reading-ui@0.1.0'), { clean, leak: leak.slice(0, 3) });
      const v1rHits = guard.scan(tmp).hits.filter((x: any) => guard.V1R_SENTINELS.includes(x.sentinel));
      check('S6b. the unconditional E1/V1R bundle guard flags the same leaked V1R library content (catalogue version sentinel included)', v1rHits.some((x: any) => x.sentinel === 'v1r-research-catalogue@'), v1rHits.slice(0, 4));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
    const exclusion = fs.readFileSync(path.join(ROOT, 'apps/web/palm-image-input-build-exclusion.js'), 'utf8');
    check('S6c. the production build swaps the scanner (the only engine importer) for its stub, unconditionally; the stub names no engine', /NormalModuleReplacementPlugin\(IMAGE_INPUT_REQUEST, IMAGE_INPUT_STUB_PATH\)/.test(exclusion) && /if \(dev\) return config;/.test(exclusion) && !/palm-reading-engine|v1r|e1\/src/i.test(fs.readFileSync(path.join(ROOT, 'apps/web/components/palm-scan/PalmImageInput.excluded.tsx'), 'utf8')));
  }
}

run().then(() => {
  console.log(`\nPALM-SCAN-03 reading (Node): ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}).catch((e) => { console.log(`FAIL (uncaught) ${e?.stack ?? e}`); process.exit(1); });
