/**
 * AURA-STYLE-BUNDLE-01 -- build-level exclusion of Personal Style while its review gate is not APPROVED.
 *
 *   npx ts-node test/styleBundleExclusion.test.ts
 *
 * Covers the webpack exclusion (apps/web/style-build-exclusion.js), the stand-ins, the post-build guard
 * (apps/web/scripts/check-style-bundle.js) on fixture build directories (including negative controls), and the
 * ungated Ask Aura replies with the stand-in content module swapped in exactly as a production build does.
 * The real `next build` + guard runs in the hosted "Next.js production build" job.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import Module = require('module');

let failed = 0;
let count = 0;
function check(label: string, ok: boolean) {
  count++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}`);
  if (!ok) failed++;
}

const root = path.resolve(__dirname, '..');
const excl = require('../apps/web/style-build-exclusion.js');
const guard = require('../apps/web/scripts/check-style-bundle.js');
const NUM_SRC = path.join(root, 'packages/numerology/src');
const COMPONENTS = path.join(root, 'apps/web/components');
const REAL_CONTENT = path.join(NUM_SRC, 'styleContent.ts');
const STUB_CONTENT = path.join(NUM_SRC, 'styleContent.unpublished.ts');
const COMPONENT_NAMES = ['StyleColourPanel', 'StyleDailyLine', 'StyleGuidanceBlocks'];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'style-bundle-'));
const writeTmp = (name: string, text: string) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); return p; };

async function main() {
  console.log('== Gate state: fail closed ==');
  check('S1. the shipped gate is APPROVED (AURA-STYLE-ACTIVATION-01) and the build plugin and guard both read it as approved', JSON.parse(fs.readFileSync(excl.REVIEW_STATUS_PATH, 'utf8')).status === 'APPROVED' && excl.isStyleApproved() === true && guard.styleApproved() === true);
  const states: Array<[string, string | null, boolean]> = [
    ['exact APPROVED', '{"status":"APPROVED"}', true],
    ['PENDING', '{"status":"PENDING"}', false],
    ['lower-case approved', '{"status":"approved"}', false],
    ['APPROVED with a trailing space', '{"status":"APPROVED "}', false],
    ['unrecognised status', '{"status":"LIVE"}', false],
    ['status missing', '{}', false],
    ['JSON null', 'null', false],
    ['status as an array', '{"status":["APPROVED"]}', false],
    ['invalid JSON', '{status: APPROVED', false],
    ['empty file', '', false],
    ['missing file', null, false],
  ];
  for (const [label, text, want] of states) {
    const p = text === null ? path.join(tmp, 'does-not-exist.json') : writeTmp(`status-${count}.json`, text);
    check(`S2. ${label} -> ${want ? 'included' : 'excluded'} (build plugin and post-build guard agree)`, excl.isStyleApproved(p) === want && guard.styleApproved(p) === want);
  }


  console.log('\n== Approved content fingerprint (AURA-STYLE-ACTIVATION-01) ==');
  // The Product Owner approved these 68 texts (owner decisions D1-D7; activation decision A1): the gated texts the
  // bundle guard reads (>= 16 characters, two or more words, not shared). Shorter strings (labels, colour and planet
  // values, template fragments) are not in this digest; F5 below covers every literal in the gated files.
  const APPROVED_STYLE_TEXT_DIGEST = '4afb9156bfd99f1cec2d80075ac708cc743c71bb9b5b45bb588b0cd05468bef2';
  const APPROVED_STYLE_TEXT_COUNT = 68;
  const shipped = guard.analyseSentinels();
  const shippedDigest = require('crypto').createHash('sha256').update(JSON.stringify([...shipped.sentinels].sort())).digest('hex');
  const approvedBy = JSON.parse(fs.readFileSync(excl.REVIEW_STATUS_PATH, 'utf8')).approvedBy || {};
  check('F1. shipped Personal Style text matches the approved fingerprint exactly (68 texts)', shippedDigest === APPROVED_STYLE_TEXT_DIGEST && shipped.sentinels.length === APPROVED_STYLE_TEXT_COUNT && shipped.sharedUnexpected.length === 0);
  check('F2. the gate record names the same content version, text count and fingerprint', approvedBy.contentVersion === 'NUM_STYLE_GUIDANCE_V2' && approvedBy.approvedTextCount === APPROVED_STYLE_TEXT_COUNT && approvedBy.styleTextDigest === APPROVED_STYLE_TEXT_DIGEST && require(REAL_CONTENT).STYLE_IDS.BUNDLE === approvedBy.contentVersion);
  check('F3. the record is the Product Owner\'s, with scholarly review and legal clearance explicitly not claimed', approvedBy.reviewer === 'Product Owner' && approvedBy.role === 'PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW' && approvedBy.licensingRole === 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE' && approvedBy.independentScholarlyReview === false && approvedBy.professionalLegalClearance === false);
  // F5: integrity of EVERY string literal and JSX text in the gated files (labels, values, fragments included), so no
  // user-visible wording can change silently. A content change needs a new owner approval; a non-content change
  // (e.g. a style value) must update this digest in the same PR with that reason stated.
  const STYLE_SOURCE_LITERALS_DIGEST = '9f810d7d87d4ac053f0602eb08beb4579cd226d29432ee7a56ae7f0ffeb66c8e';
  const literals = guard.GATED_SOURCES.flatMap((f: string) => guard.literalsOf(f).map((t: string) => `${path.basename(f)}|${t.replace(/\s+/g, ' ').trim()}`).filter((t: string) => !t.endsWith('|'))).sort();
  check('F5. every string literal and JSX text in the gated Personal Style files matches the approved state (294 literals)', literals.length === 294 && require('crypto').createHash('sha256').update(JSON.stringify(literals)).digest('hex') === STYLE_SOURCE_LITERALS_DIGEST);
  check('F6. negative control: renaming one short label ("What was used") changes the full-literal digest', require('crypto').createHash('sha256').update(JSON.stringify(literals.map((t: string) => t.replace('|What was used', '|What we used')))).digest('hex') !== STYLE_SOURCE_LITERALS_DIGEST && literals.some((t: string) => t.endsWith('|What was used')));
  const tampered = guard.analyseSentinels().sentinels.map((t: string, i: number) => (i === 0 ? t + '.' : t));
  check('F4. negative control: a one-character change to one approved text changes the fingerprint', require('crypto').createHash('sha256').update(JSON.stringify([...tampered].sort())).digest('hex') !== APPROVED_STYLE_TEXT_DIGEST);

  console.log('\n== Webpack exclusion ==');
  class P { constructor(public re: RegExp, public fn: (r: any) => void) {} }
  const wp = { NormalModuleReplacementPlugin: P };
  const prodPending = excl.applyStyleExclusion({ plugins: [], cache: { type: 'filesystem', version: 'v' } }, { dev: false, webpack: wp, approved: false });
  const dev = excl.applyStyleExclusion({ plugins: [] }, { dev: true, webpack: wp, approved: false });
  const prodApproved = excl.applyStyleExclusion({ plugins: [], cache: { type: 'filesystem', version: 'v' } }, { dev: false, webpack: wp, approved: true });
  check('S3. production + not approved: one replacement plugin; dev and approved builds: none', prodPending.plugins.length === 1 && dev.plugins.length === 0 && prodApproved.plugins.length === 0);
  check('S4. the approval state is part of the persistent cache key', prodPending.cache.version === 'v|style-approved:no' && prodApproved.cache.version === 'v|style-approved:yes');
  const fn = prodPending.plugins[0].fn;
  const pre = (request: string, context: string) => { const r: any = { request, context }; fn(r); return r.request; };
  check('S5. before resolution: ./styleContent (and .ts) from the numerology src is swapped', pre('./styleContent', NUM_SRC) === STUB_CONTENT && pre('./styleContent.ts', NUM_SRC) === STUB_CONTENT);
  check('S6. before resolution: each Style component is swapped from any folder', COMPONENT_NAMES.every((c) => pre(`./${c}`, COMPONENTS) === path.join(COMPONENTS, `${c}.unpublished.tsx`) && pre(`../components/${c}`, path.join(root, 'apps/web/lib')) === path.join(COMPONENTS, `${c}.unpublished.tsx`)));
  const post = (resource: string) => { const r: any = { createData: { resource } }; fn(r); return r.createData.resource; };
  check('S7. after resolution: the resolved real files (with or without a query) are swapped', post(REAL_CONTENT) === STUB_CONTENT && post(`${REAL_CONTENT}?x=1`) === STUB_CONTENT && COMPONENT_NAMES.every((c) => post(path.join(COMPONENTS, `${c}.tsx`)) === path.join(COMPONENTS, `${c}.unpublished.tsx`)));
  const untouched = [path.join(NUM_SRC, 'styleGate.ts'), path.join(NUM_SRC, 'styleGuidance.ts'), path.join(NUM_SRC, 'style-review-status.json'), path.join(root, 'apps/web/lib/styleLineViewState.ts'), STUB_CONTENT, path.join(COMPONENTS, 'StyleDailyLine.unpublished.tsx'), path.join(root, 'node_modules/styled-jsx/index.js')];
  check('S8. the gate, ungated caveat, view state, stand-ins and unrelated "style" modules are never swapped', untouched.every((f) => post(f) === f) && pre('./styleGate', NUM_SRC) === './styleGate' && pre('./styleGuidance', NUM_SRC) === './styleGuidance' && pre('styled-jsx', COMPONENTS) === 'styled-jsx' && pre('./styleContent', path.join(root, 'apps/web')) === './styleContent');
  check('S9. next.config.js applies the Style exclusion to every build', /applyStyleExclusion\(applyNumerologyExclusion\(/.test(fs.readFileSync(path.join(root, 'apps/web/next.config.js'), 'utf8')));

  console.log('\n== Stand-ins ==');
  const real = require(REAL_CONTENT);
  const stub = require(STUB_CONTENT);
  const realKeys = Object.keys(real).sort();
  const stubKeys = Object.keys(stub).filter((k) => k !== 'STYLE_CONTENT_WITHHELD').sort();
  check('S10. the content stand-in exports exactly the runtime names of styleContent.ts', JSON.stringify(realKeys) === JSON.stringify(stubKeys) && realKeys.length >= 15);
  check('S11. the content stand-in carries the withheld marker the guard looks for', stub.STYLE_CONTENT_WITHHELD === guard.WITHHELD_MARKER && stub.STYLE_IDS.BUNDLE === guard.WITHHELD_MARKER);
  let threw = false;
  try { stub.buildStyleGuidance({ today: { year: 2026, month: 12, day: 3 } }); } catch { threw = true; }
  check('S12. if a runtime guard ever failed, the stand-in shows nothing (no line, no summary, builder throws)', threw && stub.buildDailyStyleLine('Somavara') === null && stub.summariseConflicts([]) === null && stub.varaNameForCivilDate({ year: 2026, month: 12, day: 3 }) === '' && stub.GEMSTONE_QUESTION_REPLY === '' && stub.GEMSTONE_EDUCATION.paragraphs.length === 0);
  const exportsOf = (src: string) => [...src.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]).sort();
  check('S13. each component stand-in exports exactly the names of its real component and renders nothing', COMPONENT_NAMES.every((c) => {
    const realSrc = fs.readFileSync(path.join(COMPONENTS, `${c}.tsx`), 'utf8');
    const stubSrc = fs.readFileSync(path.join(COMPONENTS, `${c}.unpublished.tsx`), 'utf8');
    return JSON.stringify(exportsOf(realSrc)) === JSON.stringify(exportsOf(stubSrc)) && /return null;/.test(stubSrc);
  }));

  console.log('\n== Guard sentinels ==');
  const sentinels: string[] = guard.styleContentSentinels();
  const { GEMSTONE_CAVEAT } = require(path.join(NUM_SRC, 'styleGate.ts'));
  const { NON_TIMING_MESSAGES } = require('../apps/web/lib/askAuraOrchestrator');
  check('S14. sentinels come from the gated sources and are not vacuous (>= 50)', sentinels.length >= 50);
  check('S15. they include reviewed rows, notes, the civil-midnight note and component copy', ['reds, rose, crimson, pink and red-purple', 'Aura doesn’t show a garment colour for', real.CIVIL_MIDNIGHT_NOTE, real.PREFERENCE_FIRST_LINE, 'Weekdays and their lords', 'Traditions, not advice. For practical dress notes, ask Aura about an occasion.'].every((s) => sentinels.some((x) => x.includes(s) || s.includes(x))));
  check('S16. ungated texts are never sentinels (gemstone caveat, Ask Aura non-timing replies)', !sentinels.some((s) => GEMSTONE_CAVEAT.includes(s)) && !sentinels.some((s) => Object.values(NON_TIMING_MESSAGES).some((m) => (m as string).includes(s))));
  const stubSources = [STUB_CONTENT, ...COMPONENT_NAMES.map((c) => path.join(COMPONENTS, `${c}.unpublished.tsx`))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  check('S17. the stand-ins are content-free (no sentinel occurs in them)', !sentinels.some((s) => stubSources.includes(s)));

  const real0 = guard.analyseSentinels();
  check('S17b. today no gated text is shared outside the gated modules except the allow-listed generic phrases', real0.sharedUnexpected.length === 0 && [...guard.ALLOWED_SHARED_TEXTS].length <= 2);
  const dup = guard.analyseSentinels([{ file: 'apps/web/components/Other.tsx', text: '<h3>Weekdays and their lords</h3>' }]);
  check('S17c. negative control: Style copy duplicated into another source is reported, not silently dropped', dup.sharedUnexpected.some((h: any) => h.text === 'Weekdays and their lords' && h.file === 'apps/web/components/Other.tsx') && !dup.sentinels.includes('Weekdays and their lords'));
  console.log('\n== Guard on fixture builds (negative controls) ==');
  const build = (name: string, files: Record<string, string>) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, '.next/static'), { recursive: true });
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
    return dir;
  };
  const marker = `var v="${guard.WITHHELD_MARKER}";`;
  const sample = sentinels.find((s) => s.includes("'")) || sentinels[0];
  const clean = build('clean', { '.next/static/chunks/a.js': marker, '.next/server/app/page.js': `x="${GEMSTONE_CAVEAT}"` });
  check('S18. PENDING: clean build with the stand-in marker (and the ungated caveat) passes', guard.checkStyleBundle(clean, { approved: false }).ok === true);
  const leakServer = build('leak-server', { '.next/static/chunks/a.js': marker, '.next/server/app/api/ask-aura/route.js': `m=${JSON.stringify(sentinels[5])}` });
  check('S19. negative control: one gated text reintroduced in a SERVER bundle fails the guard', guard.checkStyleBundle(leakServer, { approved: false }).ok === false);
  const leakEscaped = build('leak-escaped', { '.next/static/chunks/a.js': marker + `t='${sample.replace(/'/g, "\\'")}'` });
  check('S20. negative control: a gated text with minifier quote escaping in the CLIENT bundle fails the guard', guard.checkStyleBundle(leakEscaped, { approved: false }).ok === false);
  const leakStandalone = build('leak-standalone', { '.next/static/chunks/a.js': marker, '.next/standalone/apps/web/.next/server/chunks/9.js': `"${sentinels[sentinels.length - 1]}"` });
  check('S21. negative control: a gated text in standalone output fails the guard', guard.checkStyleBundle(leakStandalone, { approved: false }).ok === false);
  check('S22. PENDING without the stand-in marker fails (exclusion did not run)', guard.checkStyleBundle(build('no-marker', { '.next/static/chunks/a.js': 'x=1' }), { approved: false }).ok === false);
  const all = sentinels.map((s) => JSON.stringify(s)).join(';');
  check('S23. APPROVED: all reviewed texts present and no marker passes', guard.checkStyleBundle(build('approved', { '.next/static/chunks/a.js': all }), { approved: true }).ok === true);
  check('S24. APPROVED with one reviewed text missing fails', guard.checkStyleBundle(build('approved-missing', { '.next/static/chunks/a.js': sentinels.slice(1).map((s) => JSON.stringify(s)).join(';') }), { approved: true }).ok === false);
  check('S25. APPROVED but the stand-in still in the build fails', guard.checkStyleBundle(build('approved-marker', { '.next/static/chunks/a.js': all + marker }), { approved: true }).ok === false);
  check('S26b. the guard fails when gated copy is duplicated outside the gated modules', (() => { const r = guard.checkStyleBundle(clean, { approved: false, sentinels: dup.sentinels, sharedUnexpected: dup.sharedUnexpected }); return r.ok === false && /also appear outside/.test(r.lines[0]); })());
  check('S26. no build output, or no sentinels, fails rather than passing vacuously', guard.checkStyleBundle(path.join(tmp, 'nothing'), { approved: false }).ok === false && guard.checkStyleBundle(clean, { approved: false, sentinels: [] }).ok === false);

  console.log('\n== Ungated Ask Aura replies with the production stand-in swapped in ==');
  // Resolve styleContent.ts to its stand-in for every require from here on, as the production build does,
  // then load the orchestrator fresh.
  const M: any = Module;
  const origResolve = M._resolveFilename;
  M._resolveFilename = function (request: string, parent: any, ...rest: unknown[]) {
    const resolved = origResolve.call(this, request, parent, ...rest);
    return resolved === REAL_CONTENT ? STUB_CONTENT : resolved;
  };
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(root, 'apps/web/lib')) || k.startsWith(path.join(root, 'packages/numerology/src')) || k.startsWith(path.join(root, 'packages/recommendation/src'))) delete require.cache[k];
  const env = process.env as Record<string, string | undefined>;
  const prevEnv = env.NODE_ENV;
  env.NODE_ENV = 'production';
  try {
    const pkg = require('../packages/numerology/src');
    // The stand-in only ships in a build whose gate is not APPROVED: simulate that gate in memory.
    pkg.STYLE_REVIEW.status = 'PENDING';
    const orch = require('../apps/web/lib/askAuraOrchestrator');
    const { parseAskAuraRequest } = require('../packages/recommendation/src/askAuraIntent');
    const NOW = new Date('2026-12-01T06:00:00.000Z');
    const parse = (t: string) => parseAskAuraRequest(t, { now: NOW, timezone: 'Asia/Kolkata' });
    const baseUser = {
      id: 'style-test', email: 'style@example.com', cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', createdAt: NOW,
      birthDate: new Date('1988-05-24T00:00:00.000Z'), birthTime: '08:30', birthCityName: 'Chennai', birthLatitude: 13.08, birthLongitude: 80.27, birthTimezone: 'Asia/Kolkata',
      remindersEnabled: true, reminderLeadMinutes: 15, dayBuilderEnabled: true, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], dayBuilderPrioritiesPromptDismissed: true,
    };
    const deps = (user: Record<string, unknown>) => ({ userId: 'style-test', user, context: { now: NOW, latitude: 13.08, longitude: 80.27, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 }, activeWindow: 'NEUTRAL' });
    check('S27. the swap is in effect (package exports the stand-in; gate and caveat are real)', pkg.STYLE_IDS.BUNDLE === guard.WITHHELD_MARKER && pkg.GEMSTONE_CAVEAT === GEMSTONE_CAVEAT && pkg.isStyleGuidanceAvailable() === false);
    const gem = await orch.orchestrateAskAura(parse('Which gemstone should I wear?'), deps(baseUser));
    const wear = await orch.orchestrateAskAura(parse('What colour should I wear today?'), deps(baseUser));
    const car = await orch.orchestrateAskAura(parse('What colour car should I buy?'), deps(baseUser));
    const lucky = await orch.orchestrateAskAura(parse('Is 7 my lucky number?'), deps(baseUser));
    const noStyleCard = (r: any) => !(r.cards ?? []).some((c: any) => c.type === 'STYLE_GUIDANCE');
    check('S28. gemstone question -> the corrected R3 caveat', gem.message === GEMSTONE_CAVEAT && noStyleCard(gem));
    check('S29. clothing question -> the ungated non-timing reply, no style card', wear.message === orch.NON_TIMING_MESSAGES.STYLE_QUESTION && noStyleCard(wear));
    check('S30. colour-of-object and lucky questions -> the corrected out-of-scope replies', car.message === orch.NON_TIMING_MESSAGES.OUT_OF_SCOPE_COLOUR && lucky.message === orch.NON_TIMING_MESSAGES.OUT_OF_SCOPE_LUCKY && /a good time for something you're planning/.test(lucky.message));
    check('S31. no reply contains any gated Personal Style text', [gem, wear, car, lucky].every((r) => !sentinels.some((s) => JSON.stringify(r).includes(s))));
  } finally {
    try { require('../packages/numerology/src').STYLE_REVIEW.status = JSON.parse(fs.readFileSync(excl.REVIEW_STATUS_PATH, 'utf8')).status; } catch { /* restored below anyway */ }
    env.NODE_ENV = prevEnv;
    M._resolveFilename = origResolve;
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${count} checks`);
  if (failed) {
    console.log('STYLE BUNDLE EXCLUSION: FAILURES');
    process.exit(1);
  }
  console.log('ALL STYLE BUNDLE EXCLUSION CHECKS PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
