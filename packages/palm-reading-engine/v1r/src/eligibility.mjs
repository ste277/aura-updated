// AURA-PALM-V1R-I1 -- publication eligibility (plan 50381 §2.2 plus the four accepted requirements). Pure; fails closed.
//
// Two separate approval boundaries:
//   CONTENT   -- a register entry approves one record's exact content (contentDigest) after every review item and
//                condition on that record is cleared;
//   ALGORITHM -- a parameter approval approves one descriptor's calibration, bound to the exact algorithm version and
//                to the digest of that descriptor's parameter block.
// A record is eligible only when BOTH hold for it. Any change to a record, to the algorithm version or to a parameter
// block revokes the affected approvals. A register that is missing, unpinned, malformed, schema-invalid, has unknown
// fields, unknown or duplicate ids makes EVERY record ineligible (no partial results).
import { snapshot, exactKeys, own } from './canonical.mjs';
import { V1RError } from './identity.mjs';

const REGISTER_KEYS = ['registerVersion', 'entries', 'parameterApprovals'];
const ENTRY_KEYS = ['recordId', 'contentDigest', 'decision', 'reviewItemsCleared', 'decisionRef', 'date'];
const PARAM_APPROVAL_KEYS = ['descriptor', 'algorithmVersion', 'parameterConfigDigest', 'calibrationRef'];
const DECISIONS = ['approved', 'rejected', 'withdrawn', 'pending'];
const HEX64 = /^[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const nonEmpty = (s) => typeof s === 'string' && s.trim().length > 0;
const R = 'invalid-register';

/** Strictly validate a register snapshot against a library. Throws V1RError('invalid-register') on any problem. */
export function validateRegister(reg, library, excludedIds = []) {
  reg = snapshot(reg, R, 'register');
  exactKeys(reg, REGISTER_KEYS, 'register', R);
  if (reg.registerVersion !== 'v1r-approval-register@1') throw new V1RError(R, 'register: unsupported registerVersion');
  if (!Array.isArray(reg.entries) || !Array.isArray(reg.parameterApprovals)) throw new V1RError(R, 'register: entries and parameterApprovals must be arrays');
  const entries = new Map();
  for (const [i, e] of reg.entries.entries()) {
    const where = `register.entries[${i}]`;
    exactKeys(e, ENTRY_KEYS, where, R);
    if (!nonEmpty(e.recordId) || !HEX64.test(e.contentDigest ?? '') || typeof e.decision !== 'string' || !nonEmpty(e.decisionRef) || !DATE.test(e.date ?? '')) throw new V1RError(R, `${where}: field types`);
    if (!Array.isArray(e.reviewItemsCleared) || !e.reviewItemsCleared.every(nonEmpty)) throw new V1RError(R, `${where}: reviewItemsCleared`);
    if (excludedIds.includes(e.recordId)) throw new V1RError(R, `${where}: ${e.recordId} is a deferred entry and can never be approved here`);
    if (!library.records.has(e.recordId)) throw new V1RError(R, `${where}: unknown record ${e.recordId}`);
    if (entries.has(e.recordId)) throw new V1RError(R, `${where}: duplicate or conflicting entry for ${e.recordId}`);
    entries.set(e.recordId, e);
  }
  const params = new Map();
  for (const [i, a] of reg.parameterApprovals.entries()) {
    const where = `register.parameterApprovals[${i}]`;
    exactKeys(a, PARAM_APPROVAL_KEYS, where, R);
    if (!nonEmpty(a.descriptor) || !nonEmpty(a.algorithmVersion) || !HEX64.test(a.parameterConfigDigest ?? '') || !nonEmpty(a.calibrationRef)) throw new V1RError(R, `${where}: field types`);
    if (params.has(a.descriptor)) throw new V1RError(R, `${where}: duplicate parameter approval for ${a.descriptor}`);
    params.set(a.descriptor, a);
  }
  return Object.freeze({ entries, params });
}

/**
 * Evaluate publication eligibility. Returns { valid, problem, eligible: Map(id -> approvalRef), reasons: Map(id -> [..]) }.
 * `register` may be null (missing/unpinned): then nothing is eligible.
 */
export function evaluateEligibility({ library, parameters, register, registerProblem = null, algorithmVersion, excludedIds = [] }) {
  const eligible = new Map(), reasons = new Map();
  const none = (problem) => {
    if (library) for (const id of library.records.keys()) reasons.set(id, [`register-invalid: ${problem}`]);
    return Object.freeze({ valid: false, problem, eligible, reasons });
  };
  if (!library || !parameters) return none('library or parameters unavailable');
  if (register === null || register === undefined) return none(registerProblem ?? 'register missing');
  let reg;
  try { reg = validateRegister(register, library, excludedIds); } catch (e) { return none(String(e?.message ?? e)); }
  for (const [id, { record, contentDigest }] of library.records) {
    const why = [];
    const e = reg.entries.get(id);
    if (!e) why.push('no-register-entry');
    else {
      if (e.decision !== 'approved') why.push(DECISIONS.includes(e.decision) ? `decision-${e.decision}` : 'decision-unknown');
      if (e.contentDigest !== contentDigest) why.push('content-digest-mismatch');
      const cleared = new Set(e.reviewItemsCleared);
      for (const item of [...record.reviewItems, ...record.conditions]) if (!cleared.has(item)) why.push(`review-item-open: ${item}`);
    }
    if (record.researchOnly === true) why.push('research-only');
    const d = record.requires.descriptor;
    const pa = reg.params.get(d);
    if (!pa) why.push(`parameters-not-approved: ${d}`);
    else {
      if (pa.algorithmVersion !== algorithmVersion) why.push(`algorithm-version-changed: ${d}`);
      if (!own(parameters.digests, d) || pa.parameterConfigDigest !== parameters.digests[d]) why.push(`parameters-changed: ${d}`);
    }
    if (why.length) reasons.set(id, why);
    else eligible.set(id, Object.freeze({ decisionRef: e.decisionRef, contentDigest, calibrationRef: pa.calibrationRef }));
  }
  return Object.freeze({ valid: true, problem: null, eligible, reasons });
}
