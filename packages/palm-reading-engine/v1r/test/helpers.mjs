// AURA-PALM-V1R-I1 -- test helpers: synthetic approval registers (test-only; the shipped register stays empty).
import { pinned } from '../src/packaged.mjs';
import { V1R_ENGINE } from '../src/identity.mjs';

export const IDS = [...pinned.library.records.keys()];

/** An entry that approves a record completely (every review item and condition cleared, digest current). */
export const approve = (id, over = {}) => {
  const { record, contentDigest } = pinned.library.records.get(id);
  return { recordId: id, contentDigest, decision: 'approved', reviewItemsCleared: [...record.reviewItems, ...record.conditions], decisionRef: `TEST-${id}`, date: '2026-12-08', ...over };
};
/** A parameter approval bound to the current algorithm version and parameter digest. */
export const approveParams = (descriptor, over = {}) => ({ descriptor, algorithmVersion: V1R_ENGINE.algorithmVersion, parameterConfigDigest: pinned.parameters.digests[descriptor], calibrationRef: `TEST-B5-${descriptor}`, ...over });
export const DESCRIPTORS = Object.keys(pinned.parameters.digests);
/** A fully approving register (every record, every descriptor), with optional edits. */
export const fullRegister = ({ entries = IDS.map((id) => approve(id)), params = DESCRIPTORS.map((d) => approveParams(d)) } = {}) => ({ registerVersion: 'v1r-approval-register@1', entries, parameterApprovals: params });
/** A test state: the pinned library and parameters with a test register. */
export const stateWith = (register, registerProblem = null) => ({ ...pinned, register, registerProblem });
