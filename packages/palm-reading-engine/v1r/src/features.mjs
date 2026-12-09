// AURA-PALM-V1R-I1 -- observations from ONE captured scanner input (the I1 PalmFeatureSetInput shape).
//
// Geometry comes from the six approved E1 helpers (e1-bridge.mjs): the palm frame, finger bases, the I1 trace
// placement (same validity and reasons as I1), the head-slope and heart-ending descriptors, and the snapshot primitive.
// The middle-finger ratio and its measurement status are an arithmetic port of the I1 measureHand rules (the same
// operations, in the same order, as E1's port); test/palmV1rI1Parity.test.ts compares them with I1 itself.
//
// Each observation is either { category, provenance } or { notAssessed: code }. Marks and the upward line are never
// read (scope filter): they are not part of V1. No numeric value leaves this module except through diagnostics used
// by tests; readings carry categories only.
import { frameFromInput, fingerBasesFromInput, placeTraceFromInput, headSlope, heartEndingZone } from './e1-bridge.mjs';
import { V1RError } from './identity.mjs';
import { classifyOrigin } from './origin.mjs';

const g4 = (v) => Math.round(v * 10000);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round3 = (v) => Math.round(v * 1000) / 1000;
const NA = (code) => Object.freeze({ notAssessed: code });
const OBS = (category, provenance) => Object.freeze({ category, provenance });

/** Line state, exactly as I1 / E1 verifyConstruction decide it: placed palm points, or an unassessed reason. */
export function lineState(input, id, frame) {
  const lines = Array.isArray(input.lines) ? input.lines : [];
  const given = lines.filter((l) => l !== null && typeof l === 'object' && l.line === id);
  if (given.length > 1) throw new V1RError('invalid-input', `line ${id} given twice`);
  const g = given[0];
  if (!g) return { kind: 'unassessed', reason: 'not-requested' };
  if (g.action === 'skipped') {
    if (g.reason !== 'user-skipped' && g.reason !== 'user-cannot-see') throw new V1RError('invalid-input', `line ${id}: skip reason`);
    return { kind: 'unassessed', reason: g.reason };
  }
  if (g.action !== 'traced') throw new V1RError('invalid-input', `line ${id}: action`);
  if (g.confirmed !== true) return { kind: 'unassessed', reason: 'not-confirmed' };
  if (!frame) return { kind: 'unassessed', reason: 'frame-unavailable' };
  const placed = placeTraceFromInput(g.points, frame);
  return placed.ok === true ? { kind: 'placed', points: placed.palmPoints } : { kind: 'unassessed', reason: 'trace-unusable', detail: placed.reason };
}

/** Photo quality for line-based features: null when usable, otherwise a not-assessed code. */
function lineQuality(input, blocking) {
  const q = input.qualityIssues;
  if (q === null || q === undefined) return 'quality-unknown';
  if (!Array.isArray(q)) throw new V1RError('invalid-input', 'qualityIssues must be an array, null or absent');
  return q.some((c) => blocking.includes(c)) ? 'quality-gated' : null;
}

/** Closed two-threshold band on the grid (E1 semantics): 'low' | 'high' | 'boundary' | 'between'. */
export function band(value, lowMax, highMin, margin) {
  const v = g4(value), lo = g4(lowMax), hi = g4(highMin), m = g4(margin);
  if (Math.abs(v - lo) <= m || Math.abs(v - hi) <= m) return 'boundary';
  if (v <= lo) return 'low';
  if (v >= hi) return 'high';
  return 'between';
}

// ---- middle-finger ratio: port of the I1 measureHand rules (E1 construction.mjs ratiosFromInput/ratioStatusFromInput)
const LM = Object.freeze({ WRIST: 0, MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12, INDEX_MCP: 5, PINKY_MCP: 17 });
const BLOCKING_ISSUES = Object.freeze(['palm-not-visible', 'hand-cut-off']);
const DEGRADING_ISSUES = Object.freeze(['hand-too-small', 'hand-rotated', 'too-dark', 'too-bright', 'low-contrast', 'blurry']);
const PLAUSIBLE_PALM_ASPECT = Object.freeze({ min: 0.7, max: 1.8 });
const MIN_TIP_TO_PIP_RATIO = 1.1;

function palmFacing(input, fi) {
  const label = input.handednessLabel;
  if (!fi.frame || (label !== 'Left' && label !== 'Right')) return null;
  const p = fi.px, w = p[LM.WRIST], i = p[LM.INDEX_MCP], k = p[LM.PINKY_MCP];
  const cross = (i.x - w.x) * (k.y - w.y) - (i.y - w.y) * (k.x - w.x);
  return cross * (label === 'Right' ? -1 : 1) > 0;
}

/** { status: 'measured' | 'uncertain' | 'unavailable', value } for middleToPalmRatio. */
export function middleRatio(input, fi) {
  const unavailable = { status: 'unavailable', value: null };
  const q = input.qualityIssues;
  if (q !== null && q !== undefined && !Array.isArray(q)) return unavailable;
  const issues = Array.isArray(q) ? q : [];
  if (!fi.frame || BLOCKING_ISSUES.some((c) => issues.includes(c))) return unavailable;
  const reasons = DEGRADING_ISSUES.filter((c) => issues.includes(c));
  if (!Array.isArray(q)) reasons.push('quality-unknown');
  const facing = palmFacing(input, fi);
  if (facing === false) return unavailable;
  if (facing === null) reasons.push('palm-facing-unknown');
  const { frame, px } = fi;
  const palmLength = frame.palmLengthPx / frame.widthPx;
  if (palmLength < PLAUSIBLE_PALM_ASPECT.min || palmLength > PLAUSIBLE_PALM_ASPECT.max) reasons.push('implausible-proportions');
  const fromWrist = (k) => Math.hypot(px[LM.WRIST].x - px[k].x, px[LM.WRIST].y - px[k].y);
  if (!(fromWrist(LM.MIDDLE_TIP) > fromWrist(LM.MIDDLE_PIP) * MIN_TIP_TO_PIP_RATIO)) return unavailable;
  const d = (a, b) => Math.hypot(px[a].x - px[b].x, px[a].y - px[b].y);
  const chain = (d(9, 10) + d(10, 11) + d(11, 12)) / frame.widthPx;
  const raw = chain / palmLength;
  const value = isNum(raw) && isNum(round3(raw)) ? round3(raw) : null;
  if (value === null) return unavailable;
  return { status: reasons.length ? 'uncertain' : 'measured', value };
}

/**
 * Derive the four V1R observations. `input` must already be a snapshot. Returns
 * { observations: { feature -> observation }, diagnostics } (diagnostics are for tests; never part of a reading).
 */
export function deriveObservations(input, params) {
  const fi = frameFromInput(input);
  const frame = fi.frame;
  const P = params.descriptors;
  const obs = Object.create(null);
  const diagnostics = Object.create(null);
  const head = lineState(input, 'head', frame), heart = lineState(input, 'heart', frame), life = lineState(input, 'life', frame);
  diagnostics.lines = { head, heart, life };

  // head slope
  {
    const qa = lineQuality(input, P['head-slope'].blockingQualityIssues);
    if (head.kind !== 'placed') obs['head-slope'] = NA(head.reason);
    else if (qa) obs['head-slope'] = NA(qa);
    else {
      const s = headSlope(head.points);
      if (!s.ok) obs['head-slope'] = NA(s.detail === 'endpoint-roles-ambiguous' ? 'endpoint-ambiguous' : 'trace-unusable');
      else {
        diagnostics.headSlope = s.value;
        const b = band(s.value, P['head-slope'].straightMax, P['head-slope'].slopingMin, P['head-slope'].margin);
        obs['head-slope'] = b === 'low' ? OBS('straight', 'user-confirmed') : b === 'high' ? OBS('sloping', 'user-confirmed') : NA(b === 'boundary' ? 'boundary' : 'no-supported-content');
      }
    }
  }
  // head/life origin
  {
    const qa = lineQuality(input, P['head-life-origin'].blockingQualityIssues);
    if (head.kind !== 'placed') obs['head-life-origin'] = NA(head.reason);
    else if (life.kind !== 'placed') obs['head-life-origin'] = NA(life.reason);
    else if (qa) obs['head-life-origin'] = NA(qa);
    else {
      const o = classifyOrigin(head.points, life.points, P['head-life-origin']);
      diagnostics.origin = o;
      const map = { 'joined-run': null, separated: null, touching: 'usual-form', 'on-life-line': 'starts-on-life-line', inside: 'inside-life-line', beyond: 'beyond-interpretable-range', uncertain: 'boundary', 'endpoint-ambiguous': 'endpoint-ambiguous' };
      obs['head-life-origin'] = map[o.state] === null ? OBS(o.state, 'user-confirmed') : NA(map[o.state]);
    }
  }
  // finger proportion (automatic measurement)
  {
    const m = middleRatio(input, fi);
    diagnostics.middleRatio = m;
    const F = P['finger-proportion'];
    if (m.status === 'unavailable') obs['finger-proportion'] = NA(frame ? 'measurement-unavailable' : 'frame-unavailable');
    else if (m.status !== F.requiredMeasurementStatus) obs['finger-proportion'] = NA('measurement-uncertain');
    else {
      const b = band(m.value, F.shortMax, F.longMin, F.margin);
      obs['finger-proportion'] = b === 'low' ? OBS('short', 'automatic-measured') : b === 'high' ? OBS('long', 'automatic-measured') : NA(b === 'boundary' ? 'boundary' : 'no-supported-content');
    }
  }
  // heart ending
  {
    const qa = lineQuality(input, P['heart-ending'].blockingQualityIssues);
    if (heart.kind !== 'placed') obs['heart-ending'] = NA(heart.reason);
    else if (qa) obs['heart-ending'] = NA(qa);
    else {
      let z;
      try { z = heartEndingZone(heart.points, fingerBasesFromInput(input), P['heart-ending'].margin); } catch { z = null; }
      diagnostics.heartZone = z;
      if (z === null) obs['heart-ending'] = NA('measurement-unavailable');
      else if (!z.ok) obs['heart-ending'] = NA(z.detail === 'endpoint-roles-ambiguous' ? 'endpoint-ambiguous' : 'trace-unusable');
      else if (z.nearEdge) obs['heart-ending'] = NA('boundary');
      else obs['heart-ending'] = z.zone === 'other' ? NA('no-supported-content') : OBS(z.zone, 'user-confirmed');
    }
  }
  return Object.freeze({ observations: Object.freeze(obs), diagnostics: Object.freeze(diagnostics) });
}
