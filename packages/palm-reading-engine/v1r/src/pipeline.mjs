// AURA-PALM-V1R-I1 -- the reading pipeline over an explicit library state (internal; tests use it with test registers).
// The public entry point (reading.mjs) binds ONLY the pinned state and offers no injection option.
import { V1R_ENGINE, V1RError } from './identity.mjs';
import { snapshot } from './canonical.mjs';
import { deriveObservations } from './features.mjs';
import { evaluateEligibility } from './eligibility.mjs';
import { composeReading, validateReading } from './compose.mjs';

const EXCLUDED_IDS = Object.freeze(['V1R-IN-PITR-KNOWLEDGE']);

/** input -> snapshot -> observations -> (publication: eligibility) -> composition -> validated, frozen reading. */
export function runPipeline(input, { mode, state }) {
  if (!state || !state.library || !state.parameters) throw new V1RError('library-unavailable', `the V1R library is unavailable (${(state?.problems ?? []).join('; ') || 'not loaded'}); nothing can be read`);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new V1RError('invalid-input', 'input must be a plain object');
  const snap = snapshot(input, 'invalid-input', 'input', 'preserve');
  const { observations } = deriveObservations(snap, state.parameters);
  let eligible = null;
  if (mode === 'publication') {
    eligible = evaluateEligibility({ library: state.library, parameters: state.parameters, register: state.register, registerProblem: state.registerProblem, algorithmVersion: V1R_ENGINE.algorithmVersion, excludedIds: EXCLUDED_IDS }).eligible;
  }
  const reading = composeReading({ observations, library: state.library, parameters: state.parameters, mode, eligible });
  return validateReading(reading, { mode, eligible });
}

export { EXCLUDED_IDS };
