// AURA-PALM-V1R-I1 -- four-state head/life origin (pure geometry, closed margins).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOrigin, signedDistanceToPolyline } from '../src/origin.mjs';
import { pinned } from '../src/packaged.mjs';

const P = pinned.parameters.descriptors['head-life-origin'];
const pts = (a) => a.map(([x, y]) => ({ x, y }));
const LIFE = pts([[0.05, 0.35], [0.05, 0.55], [-0.05, 0.85], [0.05, 1.2]]);
/** A head line starting at (x0, y0) and running across the palm (away from the life line). */
const headFrom = (x0, y0) => pts([[x0, y0], [x0 + 0.4, y0 + 0.05], [x0 + 0.8, y0 + 0.1]]);
const state = (h, l = LIFE) => classifyOrigin(h, l, P).state;

test('O1 sign convention: the thumb (radial, -x) side of a life line running toward the wrist is positive', () => {
  assert.ok(signedDistanceToPolyline({ x: -0.05, y: 0.45 }, LIFE) > 0);
  assert.ok(signedDistanceToPolyline({ x: 0.2, y: 0.45 }, LIFE) < 0);
});

test('O2 the six outcomes', () => {
  assert.equal(state(headFrom(0.05, 0.35)), 'touching'); // starts together, parts at once
  assert.equal(state(pts([[0.05, 0.35], [0.052, 0.5], [0.3, 0.62], [0.85, 0.7]])), 'joined-run'); // runs together, then parts
  assert.equal(state(headFrom(0.05, 0.2)), 'separated'); // g = 0.15
  assert.equal(state(headFrom(0.05, 0.0)), 'beyond'); // g = 0.35 > gWide
  assert.equal(state(headFrom(-0.08, 0.45)), 'inside'); // starts 0.13 on the thumb side
  assert.equal(state(headFrom(0.05, 0.28)), 'uncertain'); // g = 0.07, between gTouch and gSep
});

test('O3 closed margins at every parameter edge (margin 0.02): equal to the margin is uncertain', () => {
  const at = (g) => state(headFrom(0.05, 0.35 - g));
  assert.equal(at(0.0299), 'touching');
  for (const g of [0.03, 0.05, 0.07, 0.08, 0.1, 0.12]) assert.equal(at(g), 'uncertain', `g=${g}`);
  assert.equal(at(0.1201), 'separated');
  assert.equal(at(0.2799), 'separated');
  for (const g of [0.28, 0.3, 0.32]) assert.equal(at(g), 'uncertain', `g=${g}`);
  assert.equal(at(0.3201), 'beyond');
});

test('O4 the joined-run length decides touching vs joined-run, with an uncertain band around rJoin', () => {
  const run = (len) => pts([[0.05, 0.35], [0.05 + 0.001, 0.35 + len], [0.4, 0.35 + len + 0.15], [0.85, 0.35 + len + 0.2]]);
  const r = (len) => classifyOrigin(run(len), LIFE, P);
  assert.equal(r(0.04).state, 'touching');
  assert.equal(r(0.2).state, 'joined-run');
  assert.equal(r(0.1).state, 'uncertain');
  assert.ok(r(0.2).quantities.r >= 0.2);
});

test('O5 inside has its own uncertain band below insideMin (0.03 < s <= 0.05)', () => {
  assert.equal(state(headFrom(0.05 - 0.04, 0.45)), 'uncertain');
  assert.equal(state(headFrom(0.05 - 0.06, 0.45)), 'inside');
});

test('O6 endpoint roles that are a tie (<= 0.01) are not guessed', () => {
  assert.equal(state(pts([[0.05, 0.35], [0.055, 0.6]])), 'endpoint-ambiguous'); // head ends tie on x
  assert.equal(state(headFrom(0.05, 0.2), pts([[0.05, 0.35], [0.4, 0.355]])), 'endpoint-ambiguous'); // life ends tie on y
});

test('O8 review 446 P2-1: a head line starting ON the life line below its top is not read as separated', () => {
  assert.equal(state(headFrom(0.05, 0.5)), 'on-life-line'); // on the line, 0.15 below its top
  assert.equal(state(headFrom(0.07, 0.5)), 'on-life-line'); // within tol on the palm side
  assert.equal(state(headFrom(0.03, 0.5)), 'on-life-line'); // within tol on the thumb side
  assert.equal(state(headFrom(0.08, 0.5)), 'uncertain'); // 0.03 off the line: inside tol + margin
  assert.equal(state(headFrom(0.09, 0.5)), 'uncertain'); // 0.04 = tol + margin: closed
  assert.equal(state(headFrom(0.0901, 0.5)), 'separated'); // clearly off the line on the palm side
});

test('O9 closed margins on the thumb side: s equal to insideMin - margin is uncertain, never separated (review 446 P3)', () => {
  const q = (s) => classifyOrigin(headFrom(0.05 - s, 0.5), LIFE, P);
  assert.equal(q(0.03).quantities.s, 0.03);
  assert.equal(q(0.03).state, 'uncertain');
  for (const s of [0.0201, 0.0299, 0.03, 0.0301, 0.05]) assert.notEqual(q(s).state, 'separated', `s=${s}`);
  assert.equal(q(0.02).state, 'on-life-line'); // equal to tol: on the line (closed)
});

test('O10 review 446: a head line starting above the life line\'s top (even toward the thumb) is never "inside"', () => {
  for (const [x, y] of [[0.03, 0.25], [0.03, 0.2], [0.0, 0.25], [0.05, 0.2]]) assert.notEqual(state(headFrom(x, y)), 'inside', `${x},${y}`);
  assert.ok(signedDistanceToPolyline({ x: 0.03, y: 0.25 }, LIFE) < 0);
});

test('O7 trace direction does not matter (either end may be drawn first)', () => {
  for (const h of [headFrom(0.05, 0.35), headFrom(0.05, 0.2), headFrom(-0.08, 0.45)]) {
    assert.equal(state([...h].reverse()), state(h));
    assert.equal(state(h, [...LIFE].reverse()), state(h));
  }
});
