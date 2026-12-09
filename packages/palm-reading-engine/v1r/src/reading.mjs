// AURA-PALM-V1R-I1 -- the ONE public entry point of the V1R engine (development-only; no app consumer).
//
//   generateV1RReading(input, { mode: 'publication' })
//       Approved content only. The shipped approval register is EMPTY, so today every publication reading has no
//       items and emptyResult 'content-not-yet-approved' (or 'no-supported-content'). It never falls back to
//       research content.
//   generateV1RReading(input, { mode: 'research-preview', researchPreview: true })
//       All research records, marked UNAPPROVED_RESEARCH_CONTENT and unvalidated. Refused unless NODE_ENV is
//       'development' AND the explicit option is an own `researchPreview: true`.
//
// `input` is the I1 PalmFeatureSetInput shape produced by the scanner journey (landmarks, image size, handedness label,
// quality issues, line traces). It is snapshotted once; processing is local and pure (no network, storage or clock).
// There is no option that injects a library, register or parameters: only the pinned state (packaged.mjs) is used.
import { V1R_ENGINE, V1RError, MODES } from './identity.mjs';
import { snapshot } from './canonical.mjs';
import { pinned } from './packaged.mjs';
import { runPipeline } from './pipeline.mjs';

const OPTION_KEYS = Object.freeze(['mode', 'researchPreview']);

export function generateV1RReading(input, options) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw new V1RError('invalid-option', 'options must be a plain object');
  const opts = snapshot(options, 'invalid-option', 'options');
  for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new V1RError('invalid-option', `unsupported option: ${k}`);
  if (!MODES.includes(opts.mode)) throw new V1RError('invalid-option', `mode must be one of ${MODES.join(', ')}`);
  if (opts.mode === 'research-preview') {
    if (opts.researchPreview !== true) throw new V1RError('research-preview-refused', 'research-preview needs an own researchPreview: true option');
    // the development gate: the only process access in the V1R engine
    if (!(typeof process !== 'undefined' && process.env.NODE_ENV === 'development')) throw new V1RError('research-preview-refused', 'research-preview is development-only');
  } else if (Object.prototype.hasOwnProperty.call(opts, 'researchPreview')) {
    throw new V1RError('invalid-option', 'researchPreview is only valid with mode research-preview');
  }
  return runPipeline(input, { mode: opts.mode, state: pinned });
}

export { V1R_ENGINE, V1RError };
