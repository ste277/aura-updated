// AURA-PALM-V1R-I1 -- the ONE module of the V1R engine that imports from the E1 package.
//
// Owner decision V-1 (Option A, 2026-12-08): V1R stays a separate package and reuses exactly six exported E1 helpers,
// read-only, through exactly the three import statements below. The E1 guard (e1/test/guard.test.mjs G2) and the
// authoritative privacy gate (test/palmG5I1PrivacyGate.test.ts, B2e) bind an exception to each of these three exact
// statements in this exact file. Any other E1 import -- a seventh helper, a namespace or default import, another V1R
// module, require() or import(), a re-export from E1, or E1's reading interface -- is refused by both guards.
// E1 source and library are unchanged by V1R.
import { frameFromInput, fingerBasesFromInput, placeTraceFromInput } from '../../e1/src/construction.mjs';
import { headSlope, heartEndingZone } from '../../e1/src/descriptors.mjs';
import { captureOwnData } from '../../e1/src/identity.mjs';

export { frameFromInput, fingerBasesFromInput, placeTraceFromInput, headSlope, heartEndingZone, captureOwnData };
