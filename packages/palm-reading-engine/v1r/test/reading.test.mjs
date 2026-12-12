// AURA-PALM-V1R-I1 -- the public entry point: modes and gate, options, approved-only publication, no research
// fallback, traceability, scope, and the output contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateV1RReading } from '../src/reading.mjs';
import { runPipeline } from '../src/pipeline.mjs';
import { validateReading, BANNED, INTERNAL } from '../src/compose.mjs';
import { NOT_ASSESSED } from '../src/identity.mjs';
import { pinned } from '../src/packaged.mjs';
import { makeInput, heart, head, ORIGIN } from './fixtures/hands.mjs';
import { approve, approveParams, fullRegister, stateWith, IDS } from './helpers.mjs';

const RP = { mode: 'research-preview', researchPreview: true };
const withEnv = (v, fn) => { const old = process.env.NODE_ENV; if (v === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = v; try { return fn(); } finally { if (old === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old; } };
const research = (o) => withEnv('development', () => generateV1RReading(makeInput(o), RP));
const items = (r) => r.sections.flatMap((s) => s.items);
const ids = (r) => items(r).map((i) => i.recordId);

/** Every user-facing string in a reading. */
const userText = (r) => [...r.sections.flatMap((s) => [s.title, ...s.items.flatMap((i) => [i.observation, i.tradition.label, i.tradition.text, i.reflection])]), ...r.notAssessed.flatMap((n) => [n.label, n.wording])];

test('R1 research-preview: a rich synthetic reading (all three sections populated; FINGER under what-you-bring, SCAN-03 editorial decision), every item marked unapproved and unvalidated', () => {
  const r = research({ headPts: ORIGIN['joined-run'].head, lifePts: ORIGIN['joined-run'].life, ratio: 0.7, heartPts: heart(0.17) });
  assert.deepEqual(ids(r), ['V1R-WE-HEAD-SLOPING', 'V1R-WE-ORIGIN-JOINED', 'V1R-WE-HEART-BETWEEN', 'V1R-WE-FINGER-SHORT']);
  assert.deepEqual(r.sections.map((s) => s.id), ['how-you-think-and-work', 'how-you-care', 'what-you-bring']); // FINGER-LONG/-SHORT are the only what-you-bring records (PITR deferred)
  assert.deepEqual([r.contentStatus, r.publicationApproved, r.parametersValidated, r.tierCeiling, r.emptyResult], ['UNAPPROVED_RESEARCH_CONTENT', false, false, 'tentative', null]);
  for (const it of items(r)) assert.deepEqual([it.contentStatus, it.parametersValidated, it.approval], ['UNAPPROVED_RESEARCH_CONTENT', false, null]);
});

test('R2 traceability on every item: feature -> category -> record -> sources, algorithm version, parameter and content digests', () => {
  const r = research({});
  for (const it of items(r)) {
    const { record, contentDigest } = pinned.library.records.get(it.recordId);
    assert.deepEqual([it.provenance.feature, it.provenance.category], [record.requires.descriptor, record.requires.category]);
    assert.equal(it.provenance.contentDigest, contentDigest);
    assert.equal(it.provenance.parameterDigest, pinned.parameters.digests[it.provenance.feature]);
    assert.equal(it.provenance.algorithmVersion, 'v1r-descriptors@0.1.1');
    assert.equal(it.provenance.featureProvenance, it.provenance.feature === 'finger-proportion' ? 'automatic-measured' : 'user-confirmed');
    assert.deepEqual(it.sources.map((s) => s.locator), record.sources.map((s) => s.locator));
    assert.ok(it.sources.every((s) => s.author && s.title));
    assert.equal(it.observation, record.observation.text);
    assert.equal(it.tradition.text, record.tradition.text);
  }
});

test('R3 HEART-SATURN appears in research-preview only with its open conditions shown, and never in publication', () => {
  const r = research({ heartPts: heart(0.37) });
  const sat = items(r).find((i) => i.recordId === 'V1R-WE-HEART-SATURN');
  assert.deepEqual(sat.conditionsOpen, ['W-2', 'C-9']);
  const p = runPipeline(makeInput({ heartPts: heart(0.37) }), { mode: 'publication', state: stateWith(fullRegister({ entries: IDS.map((id) => approve(id, id === 'V1R-WE-HEART-SATURN' ? { reviewItemsCleared: [...pinned.library.records.get(id).record.reviewItems] } : {})) })) });
  assert.ok(!ids(p).includes('V1R-WE-HEART-SATURN'));
});

test('R4 publication with the shipped (empty) register: no items for any scenario, never research content', () => {
  const scenarios = [{}, { headPts: head(0.3), ratio: 0.7, heartPts: heart(0.17) }, { headPts: ORIGIN['joined-run'].head, lifePts: ORIGIN['joined-run'].life }, { heartPts: heart(0.37) }, { qualityIssues: ['blurry'] }, { headPts: null, heartPts: null, lifePts: null }];
  for (const s of scenarios) {
    const r = generateV1RReading(makeInput(s), { mode: 'publication' });
    assert.equal(items(r).length, 0);
    assert.deepEqual([r.publicationApproved, r.parametersValidated, r.contentStatus], [false, false, 'APPROVED_ONLY']);
    assert.ok(['content-not-yet-approved', 'no-supported-content'].includes(r.emptyResult));
  }
  assert.equal(generateV1RReading(makeInput({}), { mode: 'publication' }).emptyResult, 'content-not-yet-approved');
});

test('R5 publication with a test register: approved items only, each with its approval; a partly passing register never falls back', () => {
  const full = runPipeline(makeInput({}), { mode: 'publication', state: stateWith(fullRegister()) });
  assert.deepEqual(ids(full), ['V1R-WE-HEAD-STRAIGHT', 'V1R-WE-ORIGIN-SEPARATE', 'V1R-WE-HEART-JUPITER', 'V1R-WE-FINGER-LONG']);
  for (const it of items(full)) { assert.equal(it.contentStatus, 'APPROVED'); assert.equal(it.approval.decisionRef, `TEST-${it.recordId}`); assert.deepEqual(it.conditionsOpen, []); }
  assert.deepEqual([full.publicationApproved, full.parametersValidated], [true, true]);
  const partial = runPipeline(makeInput({}), { mode: 'publication', state: stateWith(fullRegister({ entries: [approve('V1R-WE-FINGER-LONG')], params: [approveParams('finger-proportion')] })) });
  assert.deepEqual(ids(partial), ['V1R-WE-FINGER-LONG']);
  // the features whose records are not approved are simply absent: no research text, no placeholder
  assert.ok(!userText(partial).some((t) => /straight|separate|index finger/i.test(t)));
  const broken = runPipeline(makeInput({}), { mode: 'publication', state: stateWith(null, 'register bytes do not match the pinned digest') });
  assert.deepEqual([items(broken).length, broken.emptyResult], [0, 'content-not-yet-approved']);
});

test('R6 the development gate and options are strict', () => {
  for (const env of ['production', 'test', undefined, 'Development']) assert.throws(() => withEnv(env, () => generateV1RReading(makeInput(), RP)), { code: 'research-preview-refused' }, String(env));
  withEnv('development', () => {
    assert.throws(() => generateV1RReading(makeInput(), { mode: 'research-preview' }), { code: 'research-preview-refused' });
    assert.throws(() => generateV1RReading(makeInput(), { mode: 'research-preview', researchPreview: 'true' }), { code: 'research-preview-refused' });
    assert.throws(() => generateV1RReading(makeInput(), Object.assign(Object.create({ researchPreview: true }), { mode: 'research-preview' })), { code: 'invalid-option' });
    assert.throws(() => generateV1RReading(makeInput(), Object.defineProperty({ mode: 'research-preview' }, 'researchPreview', { get: () => true, enumerable: true })), { code: 'invalid-option' });
    assert.throws(() => generateV1RReading(makeInput(), { mode: 'publication', researchPreview: true }), { code: 'invalid-option' });
    for (const bad of [{ mode: 'publication', register: {} }, { mode: 'publication', library: {} }, { mode: 'publication', parameters: {} }, { mode: 'debug' }, {}, null, [], 'publication']) assert.throws(() => generateV1RReading(makeInput(), bad), { code: 'invalid-option' }, JSON.stringify(bad));
  });
});

test('R7 scope: never-asked features (marks, upward line, index:ring) never appear; not-assessed uses plain wording only', () => {
  const r = research({ headPts: { skip: 'user-cannot-see' }, heartPts: { unconfirmed: heart(0.0) }, upwardPts: [[0.5, 1.0], [0.5, 0.5], [0.52, 0.1]], marks: [{ mark: 'yava', action: 'reported' }], qualityIssues: [] });
  assert.deepEqual(r.notAssessed.map((n) => [n.label, n.code]), [['How your head line runs', 'user-cannot-see'], ['Where your head and life lines start', 'user-cannot-see'], ['Where your heart line ends', 'not-confirmed']]);
  for (const n of r.notAssessed) assert.equal(n.wording, NOT_ASSESSED[n.code]);
  assert.ok(!JSON.stringify(r).match(/upward|yava|matsya|indexToRing|marks/i));
});

test('R8 output contract: no forecasts, no numbers, no internal keys in any user-facing text, for every reachable outcome', () => {
  const variants = [];
  for (const slope of [-0.1, 0.0, 0.08, 0.3]) for (const ratio of [0.7, 0.875, 1.0]) for (const xr of [0.0, 0.09, 0.17, 0.37, 0.65]) variants.push({ headPts: head(slope), ratio, heartPts: heart(xr) });
  for (const [, g] of Object.entries(ORIGIN)) variants.push({ headPts: g.head, lifePts: g.life });
  variants.push({ qualityIssues: null }, { qualityIssues: ['blurry'] }, { headPts: null, lifePts: null, heartPts: null });
  const seen = new Set();
  for (const v of variants) {
    const r = research(v);
    for (const t of userText(r)) { assert.ok(!BANNED.test(t), t); assert.ok(!INTERNAL.test(t), t); }
    assert.ok(!/"(score|confidence|accuracy|value|ratio|slope|g|r|s)":/.test(JSON.stringify(r)), 'no numeric scores or measurements in the output');
    ids(r).forEach((x) => seen.add(x));
  }
  assert.deepEqual([...seen].sort(), [...IDS].sort(), 'every research record is reachable from synthetic input');
});

test('R9 the validator refuses tampered readings (mutation-style checks on the output contract)', () => {
  const r = research({});
  const clone = () => JSON.parse(JSON.stringify(r));
  const cases = {
    'research item claims approval': (x) => { x.sections[0].items[0].contentStatus = 'APPROVED'; },
    'publication flag on research': (x) => { x.publicationApproved = true; },
    'forecast wording': (x) => { x.sections[0].items[0].reflection = 'You will become a leader?'; },
    'a number': (x) => { x.sections[0].items[0].observation = 'Your slope is 0.12.'; },
    'an internal key': (x) => { x.notAssessed.push({ feature: 'head-slope', label: 'middleToPalmRatio', code: 'boundary', wording: NOT_ASSESSED.boundary }); },
    'missing provenance': (x) => { delete x.sections[0].items[0].provenance.contentDigest; },
    'altered frame': (x) => { x.frame = 'A reading.'; },
    'extra key': (x) => { x.confidence = 0.9; },
    'unflagged editorial text': (x) => { x.sections[0].items[0].tradition.text += ' [EDITORIAL] x'; },
  };
  for (const [name, edit] of Object.entries(cases)) { const x = clone(); edit(x); assert.throws(() => validateReading(x, { mode: 'research-preview', eligible: null }), { code: 'invalid-output' }, name); }
  const pub = runPipeline(makeInput({}), { mode: 'publication', state: stateWith(fullRegister()) });
  const p = JSON.parse(JSON.stringify(pub)); p.sections[0].items[0].approval = null;
  assert.throws(() => validateReading(p, { mode: 'publication', eligible: new Map() }), { code: 'invalid-output' });
});

test('R10 one capture of the input; the caller cannot change it later and is never mutated', () => {
  const inp = makeInput({});
  const before = JSON.stringify(inp);
  const r = withEnv('development', () => generateV1RReading(inp, RP));
  assert.equal(JSON.stringify(inp), before);
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.sections[0].items[0].provenance));
  const tricky = makeInput({}); Object.defineProperty(tricky, 'lines', { get: () => [], enumerable: true });
  assert.throws(() => withEnv('development', () => generateV1RReading(tricky, RP)), { code: 'invalid-input' });
  for (const bad of [null, [], 'x', 1]) assert.throws(() => generateV1RReading(bad, { mode: 'publication' }), { code: 'invalid-input' });
});
