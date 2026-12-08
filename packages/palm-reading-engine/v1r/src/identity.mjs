// AURA-PALM-V1R-I1 -- engine identity, errors and fixed vocabulary (development-only; no app consumer).
//
// V1R is a separate engine identity beside E1. It composes readings from the V1-R research catalogue (50380), keeps
// content approval and algorithm (parameter) approval as separate, versioned boundaries, and emits approved content
// only in publication mode. Nothing here is approved: the shipped approval register is empty.

export const V1R_ENGINE = Object.freeze({
  id: 'aura.palm.v1r-reading',
  version: '0.1.0-dev',
  /** Version of the descriptor algorithms in features.mjs and origin.mjs. Parameter approvals bind to it. */
  algorithmVersion: 'v1r-descriptors@0.1.1',
  developmentOnly: true,
});

export class V1RError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'V1RError';
    this.code = code;
  }
}

export const MODES = Object.freeze(['research-preview', 'publication']);

/** Reading sections, in display order (50379 design). */
export const SECTION_ORDER = Object.freeze(['how-you-think-and-work', 'how-you-care', 'what-you-bring']);

/** The features V1R reads, in display order, with the plain label the user sees. */
export const FEATURES = Object.freeze({
  'head-slope': Object.freeze({ label: 'How your head line runs', provenance: 'user-confirmed' }),
  'head-life-origin': Object.freeze({ label: 'Where your head and life lines start', provenance: 'user-confirmed' }),
  'finger-proportion': Object.freeze({ label: 'Your middle finger compared with your palm', provenance: 'automatic-measured' }),
  'heart-ending': Object.freeze({ label: 'Where your heart line ends', provenance: 'user-confirmed' }),
});
export const FEATURE_ORDER = Object.freeze(Object.keys(FEATURES));

/** Categories each descriptor can produce (a record's requires.category must be one of these). */
export const CATEGORIES = Object.freeze({
  'head-slope': Object.freeze(['straight', 'sloping']),
  'head-life-origin': Object.freeze(['joined-run', 'separated']),
  'finger-proportion': Object.freeze(['long', 'short']),
  'heart-ending': Object.freeze(['index', 'between-index-middle', 'middle']),
});

/**
 * Not-assessed reasons and their plain, NEUTRAL wording (no interpretation). Only the four V1R features are ever
 * listed (scope filter): marks, the upward line and every internal key are never shown. Development copy, not reviewed.
 */
export const NOT_ASSESSED = Object.freeze({
  'not-requested': 'This was not part of your scan.',
  'user-skipped': 'You chose to skip a line this depends on.',
  'user-cannot-see': 'You told us you could not see a line this depends on.',
  'not-confirmed': 'A line this depends on was not confirmed.',
  'trace-unusable': 'A traced line this depends on could not be used. You can trace it again.',
  'frame-unavailable': 'Your hand could not be measured from this photo.',
  'quality-gated': 'The photo was not clear enough to read this.',
  'quality-unknown': 'The photo quality could not be checked, so this was not read.',
  'measurement-unavailable': 'This could not be measured from your photo.',
  'measurement-uncertain': 'This could not be measured clearly enough from your photo.',
  'endpoint-ambiguous': 'It was not clear which end of the traced line is which.',
  boundary: 'This sits between two forms, so it was not read.',
  'no-supported-content': 'There is no reading for this form in this version.',
  // neutral by design (review 446 P2-2): no not-assessed wording carries a traditional interpretation, because these
  // strings are shown in publication mode, where only approved content may interpret
  'usual-form': 'Your head and life lines start together. This form is not read in this version.',
  'starts-on-life-line': 'Your head line starts on your life line, below its top. This form is not read in this version.',
  'inside-life-line': 'Your head line starts inside your life line, which is not read in this version.',
  'beyond-interpretable-range': 'The gap between these lines is wider than this version reads.',
});

/** Fixed framing shown before any item. */
export const READING_FRAME = 'This reading describes what nineteenth-century Western palm readers wrote about features you traced, or that were measured from your photo. Each item names its tradition and its sources. It is not a scientific assessment and not a prediction. Please do not use it for decisions about health, money, work or relationships.';
