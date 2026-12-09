// AURA-PALM-V1R-I1 -- publication eligibility: two approval boundaries, binding, invalidation and the attack matrix.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEligibility } from '../src/eligibility.mjs';
import { pinned } from '../src/packaged.mjs';
import { V1R_ENGINE } from '../src/identity.mjs';
import { EXCLUDED_IDS } from '../src/pipeline.mjs';
import { IDS, approve, approveParams, fullRegister, DESCRIPTORS } from './helpers.mjs';

const ev = (register, extra = {}) => evaluateEligibility({ library: pinned.library, parameters: pinned.parameters, register, algorithmVersion: V1R_ENGINE.algorithmVersion, excludedIds: EXCLUDED_IDS, ...extra });
const eligibleIds = (r) => [...r.eligible.keys()].sort();

test('E1 the shipped register is empty: zero records eligible', () => {
  const r = ev(pinned.register);
  assert.equal(r.valid, true);
  assert.deepEqual(eligibleIds(r), []);
  for (const id of IDS) assert.ok(r.reasons.get(id).includes('no-register-entry'));
});

test('E2 positive control: a complete content approval plus a bound parameter approval makes exactly that record eligible', () => {
  const r = ev(fullRegister({ entries: [approve('V1R-WE-HEAD-STRAIGHT')], params: [approveParams('head-slope')] }));
  assert.deepEqual(eligibleIds(r), ['V1R-WE-HEAD-STRAIGHT']);
  assert.equal(r.eligible.get('V1R-WE-HEAD-STRAIGHT').decisionRef, 'TEST-V1R-WE-HEAD-STRAIGHT');
  assert.deepEqual(eligibleIds(ev(fullRegister())), [...IDS].sort());
});

test('E3 the two boundaries are separate: content approval without parameter approval, and the reverse, are both ineligible', () => {
  const noParams = ev(fullRegister({ params: [] }));
  assert.deepEqual(eligibleIds(noParams), []);
  assert.ok(noParams.reasons.get('V1R-WE-HEAD-STRAIGHT').includes('parameters-not-approved: head-slope'));
  const noContent = ev(fullRegister({ entries: [] }));
  assert.deepEqual(eligibleIds(noContent), []);
});

test('E4 invalidation: a changed algorithm version or parameter block revokes the affected records only', () => {
  const alg = ev(fullRegister(), { algorithmVersion: 'v1r-descriptors@0.2.0' });
  assert.deepEqual(eligibleIds(alg), []);
  const params = { ...pinned.parameters, digests: { ...pinned.parameters.digests, 'heart-ending': '0'.repeat(64) } };
  const r = ev(fullRegister(), { parameters: params });
  assert.deepEqual(eligibleIds(r), IDS.filter((id) => !id.includes('HEART')).sort());
  assert.ok(r.reasons.get('V1R-WE-HEART-JUPITER').includes('parameters-changed: heart-ending'));
});

test('E5 a record edited after approval (digest mismatch) is revoked', () => {
  const r = ev(fullRegister({ entries: IDS.map((id) => approve(id, id === 'V1R-WE-FINGER-LONG' ? { contentDigest: 'a'.repeat(64) } : {})) }));
  assert.ok(!r.eligible.has('V1R-WE-FINGER-LONG'));
  assert.ok(r.reasons.get('V1R-WE-FINGER-LONG').includes('content-digest-mismatch'));
  assert.equal(r.eligible.size, IDS.length - 1);
});

test('E6 HEART-SATURN stays withheld until its conditions W-2 and C-9 are cleared, even when "approved"', () => {
  const sat = 'V1R-WE-HEART-SATURN';
  const items = pinned.library.records.get(sat).record.reviewItems;
  const r = ev(fullRegister({ entries: [approve(sat, { reviewItemsCleared: [...items] })] }));
  assert.ok(!r.eligible.has(sat));
  assert.ok(r.reasons.get(sat).some((x) => x === 'review-item-open: W-2') && r.reasons.get(sat).includes('review-item-open: C-9'));
});

test('E7 attack matrix: each case yields zero eligible records, or exclusion of that record', () => {
  const zero = {
    'register missing': null,
    'register not an object': [],
    'unknown top-level field': { ...fullRegister(), extra: 1 },
    'wrong register version': { ...fullRegister(), registerVersion: 'v1r-approval-register@2' },
    'unknown entry field': fullRegister({ entries: [{ ...approve(IDS[0]), note: 'x' }] }),
    'missing entry field': fullRegister({ entries: [(({ date, ...e }) => e)(approve(IDS[0]))] }),
    'unknown record id': fullRegister({ entries: [approve(IDS[0]), { ...approve(IDS[1]), recordId: 'V1R-WE-NOPE' }] }),
    'deferred PITR entry': fullRegister({ entries: [approve(IDS[0]), { ...approve(IDS[1]), recordId: 'V1R-IN-PITR-KNOWLEDGE' }] }),
    'duplicate id': fullRegister({ entries: [approve(IDS[0]), approve(IDS[0])] }),
    'conflicting duplicate': fullRegister({ entries: [approve(IDS[0]), approve(IDS[0], { decision: 'rejected' })] }),
    'duplicate parameter approval': fullRegister({ params: [...DESCRIPTORS.map((d) => approveParams(d)), approveParams('head-slope')] }),
    'malformed digest': fullRegister({ entries: [approve(IDS[0], { contentDigest: 'XYZ' })] }),
    '__proto__ key': JSON.parse(JSON.stringify(fullRegister()).replace('{"recordId"', '{"__proto__":{"decision":"approved"},"recordId"')),
    'accessor property': (() => { const r = fullRegister(); Object.defineProperty(r.entries[0], 'decision', { get: () => 'approved', enumerable: true }); return r; })(),
    'parameter approval for a missing field': fullRegister({ params: [{ ...approveParams('head-slope'), calibrationRef: '' }] }),
  };
  for (const [name, reg] of Object.entries(zero)) {
    const r = ev(reg);
    assert.equal(r.eligible.size, 0, name);
    if (reg !== null) assert.equal(r.valid, false, name);
  }
  const excluded = {
    rejected: { decision: 'rejected' }, withdrawn: { decision: 'withdrawn' }, pending: { decision: 'pending' },
    'Approved (case)': { decision: 'Approved' }, 'approved (trailing space)': { decision: 'approved ' }, APPROVED: { decision: 'APPROVED' },
    'review item missing': { reviewItemsCleared: [] },
  };
  for (const [name, over] of Object.entries(excluded)) {
    const r = ev(fullRegister({ entries: IDS.map((id) => approve(id, id === 'V1R-WE-HEAD-SLOPING' ? over : {})) }));
    assert.ok(!r.eligible.has('V1R-WE-HEAD-SLOPING'), name);
    assert.equal(r.eligible.size, IDS.length - 1, name);
  }
  // an inherited decision is never read: a prototype-carried "approved" does not count
  const proto = { decision: 'approved' };
  const e = Object.assign(Object.create(proto), (({ decision, ...rest }) => rest)(approve(IDS[0])));
  assert.equal(ev(fullRegister({ entries: [e] })).eligible.size, 0);
  // a register problem reported by the loader (unpinned bytes) means nothing is eligible
  assert.equal(ev(null, { registerProblem: 'register bytes do not match the pinned digest' }).eligible.size, 0);
});
