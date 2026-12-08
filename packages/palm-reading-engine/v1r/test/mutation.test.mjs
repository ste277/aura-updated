// AURA-PALM-V1R-I1 -- mutation controls: each safeguard, removed from a temporary copy of V1R, is detected.
// The copy lives in a fresh temp directory with E1 linked read-only beside it (the repository is never modified).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const V1R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const E1 = path.resolve(V1R, '..', 'e1');

/** Probes print "BAD" when the unsafe behaviour is observable, "OK" otherwise. */
const PROBES = {
  eligibility: `
    const { evaluateEligibility } = await import(R + '/src/eligibility.mjs');
    const { pinned } = await import(R + '/src/packaged.mjs');
    const h = await import(R + '/test/helpers.mjs');
    const ev = (reg, x = {}) => evaluateEligibility({ library: pinned.library, parameters: pinned.parameters, register: reg, algorithmVersion: 'v1r-descriptors@0.1.1', excludedIds: ['V1R-IN-PITR-KNOWLEDGE'], ...x });
    const id = 'V1R-WE-HEAD-STRAIGHT', sat = 'V1R-WE-HEART-SATURN';
    const bad = [
      ev(h.fullRegister({ entries: [h.approve(id, { decision: 'pending' })] })).eligible.has(id),
      ev(h.fullRegister({ entries: [h.approve(id, { contentDigest: 'a'.repeat(64) })] })).eligible.has(id),
      ev(h.fullRegister({ entries: [h.approve(sat, { reviewItemsCleared: [...pinned.library.records.get(sat).record.reviewItems] })] })).eligible.has(sat),
      ev(h.fullRegister({ params: h.DESCRIPTORS.map((d) => h.approveParams(d, d === 'head-slope' ? { parameterConfigDigest: 'b'.repeat(64) } : {})) })).eligible.has(id),
      ev(h.fullRegister(), { algorithmVersion: 'v1r-descriptors@9' }).eligible.has(id),
    ];
    console.log(bad.some(Boolean) ? 'BAD' : 'OK');`,
  fallback: `
    const { runPipeline } = await import(R + '/src/pipeline.mjs');
    const h = await import(R + '/test/helpers.mjs');
    const { makeInput } = await import(R + '/test/fixtures/hands.mjs');
    let out;
    try { const r = runPipeline(makeInput({}), { mode: 'publication', state: h.stateWith(h.fullRegister({ entries: [h.approve('V1R-WE-FINGER-LONG')] })) }); out = r.sections.flatMap((s) => s.items).length > 0 && r.sections.flatMap((s) => s.items).some((i) => i.recordId !== 'V1R-WE-FINGER-LONG') ? 'BAD' : 'OK'; }
    catch (e) { out = 'BAD'; } // a correct pipeline returns the approved item only; a refusal means the safeguard behind it fired
    console.log(out);`,
  gates: `
    const { deriveObservations } = await import(R + '/src/features.mjs');
    const { snapshot } = await import(R + '/src/canonical.mjs');
    const { pinned } = await import(R + '/src/packaged.mjs');
    const { makeInput, head } = await import(R + '/test/fixtures/hands.mjs');
    const o = (x) => deriveObservations(snapshot(makeInput(x), 'invalid-input', 'i', 'preserve'), pinned.parameters).observations;
    const bad = ['notAssessed' in o({ qualityIssues: ['blurry'] })['head-slope'] ? null : 'quality', 'notAssessed' in o({ headPts: head(0.03) })['head-slope'] ? null : 'margin', 'notAssessed' in o({ ratio: 1.0, qualityIssues: ['blurry'] })['finger-proportion'] ? null : 'status'].filter(Boolean);
    console.log(bad.length ? 'BAD' : 'OK');`,
  output: `
    const { validateReading } = await import(R + '/src/compose.mjs');
    process.env.NODE_ENV = 'development';
    const { generateV1RReading } = await import(R + '/src/reading.mjs');
    const { makeInput } = await import(R + '/test/fixtures/hands.mjs');
    const r = JSON.parse(JSON.stringify(generateV1RReading(makeInput({}), { mode: 'research-preview', researchPreview: true })));
    r.sections[0].items[0].reflection = 'You will become rich, scientifically proven?';
    let out = 'BAD'; try { validateReading(r, { mode: 'research-preview', eligible: null }); } catch (e) { out = e.code === 'invalid-output' ? 'OK' : 'BAD'; }
    console.log(out);`,
  gate: `
    process.env.NODE_ENV = 'production';
    const { generateV1RReading } = await import(R + '/src/reading.mjs');
    const { makeInput } = await import(R + '/test/fixtures/hands.mjs');
    let out = 'BAD'; try { generateV1RReading(makeInput({}), { mode: 'research-preview', researchPreview: true }); } catch (e) { out = e.code === 'research-preview-refused' ? 'OK' : 'BAD'; }
    console.log(out);`,
  pin: `
    const { pinned } = await import(R + '/src/packaged.mjs');
    console.log(pinned.ok ? 'BAD' : 'OK');`,
};

const MUTATIONS = [
  ['approval decision check removed', 'src/eligibility.mjs', "if (e.decision !== 'approved')", 'if (false)', 'eligibility'],
  ['content digest comparison removed', 'src/eligibility.mjs', 'if (e.contentDigest !== contentDigest)', 'if (false)', 'eligibility'],
  ['conditions no longer required', 'src/eligibility.mjs', '[...record.reviewItems, ...record.conditions]', '[...record.reviewItems]', 'eligibility'],
  ['parameter digest binding removed', 'src/eligibility.mjs', 'if (!own(parameters.digests, d) || pa.parameterConfigDigest !== parameters.digests[d])', 'if (false)', 'eligibility'],
  ['algorithm version binding removed', 'src/eligibility.mjs', 'if (pa.algorithmVersion !== algorithmVersion)', 'if (false)', 'eligibility'],
  ['publication falls back to research content (the output validator refuses it)', 'src/compose.mjs', 'if (!approval) { matchedButNotApproved++; continue; }', 'if (!approval) { matchedButNotApproved++; }', 'fallback'],
  ['photo quality gate removed', 'src/features.mjs', "return q.some((c) => blocking.includes(c)) ? 'quality-gated' : null;", 'return null;', 'gates'],
  ['closed boundary margin removed', 'src/features.mjs', "if (Math.abs(v - lo) <= m || Math.abs(v - hi) <= m) return 'boundary';", '', 'gates'],
  ['measured-status requirement removed', 'src/features.mjs', 'else if (m.status !== F.requiredMeasurementStatus)', 'else if (false)', 'gates'],
  ['forecast vocabulary check removed', 'src/compose.mjs', "if (BANNED.test(t)) fail(`banned vocabulary in: ${t.slice(0, 80)}`);", '', 'output'],
  ['development gate removed', 'src/reading.mjs', "if (!(typeof process !== 'undefined' && process.env.NODE_ENV === 'development'))", 'if (false)', 'gate'],
  ['catalogue digest pin not checked', 'src/packaged.mjs', "if (!check('catalogue')) throw new Error('catalogue bytes do not match the pinned digest');", '', 'pin'],
];

function copyTree(tag) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `v1r-mut-${tag}-`));
  fs.cpSync(V1R, path.join(root, 'v1r'), { recursive: true, filter: (s) => !s.includes(`${path.sep}node_modules`) });
  fs.symlinkSync(E1, path.join(root, 'e1'), 'dir');
  return root;
}
function probe(root, name) {
  const R = pathToFileURL(path.join(root, 'v1r')).href;
  const r = spawnSync(process.execPath, ['--disallow-code-generation-from-strings', '--input-type=module', '-e', `const R = ${JSON.stringify(R)};\n${PROBES[name]}`], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
  return (r.stdout || '').trim() || `ERR ${r.stderr.slice(0, 300)}`;
}

test('MC0 controls are meaningful: the unmutated copy passes every probe (the pin probe uses a byte-altered catalogue)', () => {
  const root = copyTree('clean');
  try {
    for (const name of Object.keys(PROBES).filter((n) => n !== 'pin')) assert.equal(probe(root, name), 'OK', name);
    const pc = path.join(root, 'v1r', 'library', 'packaged-content.mjs');
    fs.writeFileSync(pc, fs.readFileSync(pc, 'utf8').replace('How you care', 'How you  care'));
    assert.equal(probe(root, 'pin'), 'OK', 'an altered catalogue is refused by the unmutated loader');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

for (const [label, file, from, to, name] of MUTATIONS) {
  test(`MC ${label} -> detected`, () => {
    const root = copyTree('m');
    try {
      const f = path.join(root, 'v1r', file);
      const t = fs.readFileSync(f, 'utf8');
      assert.equal(t.split(from).length, 2, `mutation target not found exactly once (retarget the control): ${from}`);
      fs.writeFileSync(f, t.replace(from, to));
      if (name === 'pin') { const pc = path.join(root, 'v1r', 'library', 'packaged-content.mjs'); fs.writeFileSync(pc, fs.readFileSync(pc, 'utf8').replace('How you care', 'How you  care')); }
      assert.equal(probe(root, name), 'BAD', `the probe did not observe the weakened safeguard: ${label}`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
}
