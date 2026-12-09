// AURA-PALM-V1R-I1 -- observations from synthetic scanner inputs: descriptors, bands, line states, quality, scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveObservations, band } from '../src/features.mjs';
import { snapshot } from '../src/canonical.mjs';
import { pinned } from '../src/packaged.mjs';
import { makeInput, heart, head, life, ORIGIN } from './fixtures/hands.mjs';

const obs = (o) => deriveObservations(snapshot(makeInput(o), 'invalid-input', 'input', 'preserve'), pinned.parameters);
const cat = (o, f) => { const x = obs(o).observations[f]; return 'notAssessed' in x ? `NA:${x.notAssessed}` : x.category; };

test('F1 head slope: straight, sloping, rising, and the closed boundary band (0.05..0.11 with margin 0.03 is all boundary)', () => {
  assert.equal(cat({ headPts: head(0.0) }, 'head-slope'), 'straight');
  assert.equal(cat({ headPts: head(-0.1) }, 'head-slope'), 'straight');
  assert.equal(cat({ headPts: head(0.3) }, 'head-slope'), 'sloping');
  for (const s of [0.02, 0.05, 0.08, 0.11, 0.14]) assert.equal(cat({ headPts: head(s) }, 'head-slope'), 'NA:boundary', `slope ${s}`);
  assert.equal(cat({ headPts: head(0.0199) }, 'head-slope'), 'straight');
  assert.equal(cat({ headPts: head(0.1401) }, 'head-slope'), 'sloping');
});

test('F2 band(): exact grid comparisons, closed at the margin', () => {
  assert.equal(band(0.77, 0.8, 0.95, 0.03), 'boundary');
  assert.equal(band(0.7699, 0.8, 0.95, 0.03), 'low');
  assert.equal(band(0.98, 0.8, 0.95, 0.03), 'boundary');
  assert.equal(band(0.9801, 0.8, 0.95, 0.03), 'high');
  assert.equal(band(0.875, 0.8, 0.95, 0.03), 'between');
});

test('F3 finger proportion: long, short, between, boundary; measured status only', () => {
  assert.equal(cat({ ratio: 1.0 }, 'finger-proportion'), 'long');
  assert.equal(cat({ ratio: 0.7 }, 'finger-proportion'), 'short');
  assert.equal(cat({ ratio: 0.875 }, 'finger-proportion'), 'NA:no-supported-content');
  assert.equal(cat({ ratio: 0.95 }, 'finger-proportion'), 'NA:boundary');
  assert.equal(cat({ ratio: 1.0, qualityIssues: ['blurry'] }, 'finger-proportion'), 'NA:measurement-uncertain');
  assert.equal(cat({ ratio: 1.0, qualityIssues: null }, 'finger-proportion'), 'NA:measurement-uncertain');
  assert.equal(cat({ ratio: 1.0, handednessLabel: 'Unknown' }, 'finger-proportion'), 'NA:measurement-uncertain');
  assert.equal(cat({ ratio: 1.0, handednessLabel: 'Right' }, 'finger-proportion'), 'NA:measurement-unavailable'); // back of hand
  assert.equal(cat({ ratio: 1.0, qualityIssues: ['hand-cut-off'] }, 'finger-proportion'), 'NA:measurement-unavailable');
  const bent = makeInput({ ratio: 1.0 }); bent.landmarks[12] = { ...bent.landmarks[10], y: bent.landmarks[10].y + 0.01 };
  assert.equal(deriveObservations(snapshot(bent, 'invalid-input', 'x', 'preserve'), pinned.parameters).observations['finger-proportion'].notAssessed, 'measurement-unavailable');
});

test('F4 heart ending: index, between, middle, other; boundary near a zone edge', () => {
  assert.equal(cat({ heartPts: heart(0.0) }, 'heart-ending'), 'index');
  assert.equal(cat({ heartPts: heart(0.17) }, 'heart-ending'), 'between-index-middle');
  assert.equal(cat({ heartPts: heart(0.37) }, 'heart-ending'), 'middle');
  assert.equal(cat({ heartPts: heart(0.65) }, 'heart-ending'), 'NA:no-supported-content');
  assert.equal(cat({ heartPts: heart(0.09) }, 'heart-ending'), 'NA:boundary');
});

test('F5 head/life origin from traced lines (all outcomes reach the observation layer)', () => {
  const o = (k) => cat({ headPts: ORIGIN[k].head, lifePts: ORIGIN[k].life }, 'head-life-origin');
  assert.deepEqual(Object.keys(ORIGIN).map(o), ['NA:usual-form', 'joined-run', 'separated', 'NA:beyond-interpretable-range', 'NA:inside-life-line', 'NA:starts-on-life-line', 'NA:boundary']);
});

test('F6 line states follow I1: not requested, skipped, cannot see, unconfirmed, unusable trace, frame unavailable', () => {
  assert.equal(cat({ headPts: null }, 'head-slope'), 'NA:not-requested');
  assert.equal(cat({ headPts: { skip: 'user-skipped' } }, 'head-slope'), 'NA:user-skipped');
  assert.equal(cat({ lifePts: { skip: 'user-cannot-see' } }, 'head-life-origin'), 'NA:user-cannot-see');
  assert.equal(cat({ heartPts: { unconfirmed: heart(0.0) } }, 'heart-ending'), 'NA:not-confirmed');
  assert.equal(cat({ headPts: [[0.1, 0.3], [0.105, 0.3]] }, 'head-slope'), 'NA:trace-unusable'); // too short for I1
  assert.equal(cat({ headPts: [[0.1, 0.3], [0.5, 0.4], [0.1, 0.31]] }, 'head-slope'), 'NA:trace-unusable'); // doubles back
  const noFrame = makeInput(); noFrame.landmarks = noFrame.landmarks.slice(0, 20);
  const r = deriveObservations(snapshot(noFrame, 'invalid-input', 'x', 'preserve'), pinned.parameters).observations;
  assert.deepEqual(Object.values(r).map((x) => x.notAssessed), ['frame-unavailable', 'frame-unavailable', 'frame-unavailable', 'frame-unavailable']);
});

test('F7 photo quality gates every line-based feature; unknown quality is never read as good', () => {
  for (const q of [['blurry'], ['hand-rotated'], ['too-dark']]) for (const f of ['head-slope', 'head-life-origin', 'heart-ending']) assert.equal(cat({ qualityIssues: q }, f), 'NA:quality-gated', `${q} ${f}`);
  for (const f of ['head-slope', 'head-life-origin', 'heart-ending']) assert.equal(cat({ qualityIssues: null }, f), 'NA:quality-unknown');
  assert.equal(cat({ qualityIssues: ['hand-too-small'] }, 'head-slope'), 'straight'); // not a line-blocking issue (C1)
});

test('F8 scope: marks and the upward line are never read, whatever the input holds', () => {
  const a = obs({}), b = obs({ upwardPts: [[0.5, 1.0], [0.5, 0.5], [0.52, 0.1]], marks: [{ mark: 'matsya', action: 'reported', approximateLocation: { x: 0.4, y: 0.6 } }] });
  assert.deepEqual(Object.keys(b.observations), ['head-slope', 'head-life-origin', 'finger-proportion', 'heart-ending']);
  assert.deepEqual(b.observations, a.observations);
});

test('F9 malformed input fails closed', () => {
  const dup = makeInput(); dup.lines.push({ ...dup.lines[0] });
  assert.throws(() => deriveObservations(snapshot(dup, 'invalid-input', 'x', 'preserve'), pinned.parameters), { code: 'invalid-input' });
  const badSkip = makeInput({ headPts: { skip: 'bored' } });
  assert.throws(() => deriveObservations(snapshot(badSkip, 'invalid-input', 'x', 'preserve'), pinned.parameters), { code: 'invalid-input' });
  const badQ = makeInput(); badQ.qualityIssues = 'blurry';
  assert.throws(() => deriveObservations(snapshot(badQ, 'invalid-input', 'x', 'preserve'), pinned.parameters), { code: 'invalid-input' });
});
