// AURA-PALM-V1R-I1 -- deterministic SYNTHETIC scanner inputs (no images, no real hands).
//
// A 1000 x 1000 image with an upright left hand, palm facing the camera. Its I1 palm frame is a plain shift and
// scale of the image: index knuckle (landmark 5) at pixel (300, 550), little-finger knuckle (17) at (600, 550), so
// palm frame (x, y) <-> image (u, v) = ((300 + 300x) / 1000, (550 + 300y) / 1000). Finger bases in the palm frame:
// index (0, 0), middle (1/3, 0), ring (2/3, 0), little (1, 0). Traces are written in palm-frame units below.

export const toImage = ([x, y]) => ({ x: (300 + 300 * x) / 1000, y: (550 + 300 * y) / 1000 });

/** Landmarks; `middleLen` is the middle finger's total length in palm-frame units (ratio = middleLen * 300 / palm length px). */
export function landmarks({ middleLen = 1.18 } = {}) {
  const P = (u, v) => ({ x: u, y: v, z: 0 });
  const up = (u, v0, segs) => { let v = v0; return segs.map((s) => { v -= s; return P(u, v); }); };
  const mid = middleLen * 0.3; // image units
  return [
    P(0.45, 0.95), // 0 wrist
    P(0.33, 0.85), P(0.26, 0.77), P(0.22, 0.7), P(0.19, 0.64), // 1-4 thumb
    P(0.3, 0.55), ...up(0.3, 0.55, [0.1, 0.06, 0.05]), // 5-8 index
    P(0.4, 0.55), ...up(0.4, 0.55, [0.45 * mid, 0.3 * mid, 0.25 * mid]), // 9-12 middle
    P(0.5, 0.55), ...up(0.5, 0.55, [0.1, 0.06, 0.05]), // 13-16 ring
    P(0.6, 0.55), ...up(0.6, 0.55, [0.08, 0.05, 0.04]), // 17-20 little
  ];
}
/** Palm length in pixels for these landmarks (wrist to middle knuckle). */
export const PALM_LENGTH_PX = Math.hypot(450 - 400, 950 - 550);
/** middleLen giving a target middle-finger : palm ratio. */
export const middleLenFor = (ratio) => (ratio * PALM_LENGTH_PX) / 300;

/** Heart trace ending (radial end) at palm-frame x = xr. */
export const heart = (xr) => [[0.95, 0.22], [(1.9 + xr) / 3, 0.2], [(0.95 + 2 * xr) / 3, 0.18], [xr, 0.15]];
/** Head trace from (xs, ys) with an ulnar-end drop of `slope`. */
export const head = (slope, xs = 0.12, ys = 0.3) => [[xs, ys], [0.45, ys + slope * 0.45], [0.85, ys + slope]];
/** Life trace starting (distal end) at (xl, yl), running straight down for a stretch, then curving round the thumb. */
export const life = (xl = 0.05, yl = 0.42) => [[xl, yl], [xl, yl + 0.2], [xl - 0.1, yl + 0.5], [xl, yl + 0.85]];

/** Origin geometries (head trace, life trace) for each expected state. */
export const ORIGIN = Object.freeze({
  touching: { head: [[0.05, 0.35], [0.45, 0.42], [0.85, 0.5]], life: life(0.05, 0.35) },
  'joined-run': { head: [[0.05, 0.35], [0.055, 0.5], [0.3, 0.62], [0.85, 0.7]], life: life(0.05, 0.35) },
  separated: { head: [[0.12, 0.3], [0.45, 0.36], [0.85, 0.45]], life: life(0.05, 0.42) },
  beyond: { head: [[0.5, 0.3], [0.7, 0.35], [0.95, 0.4]], life: life(0.05, 0.42) },
  inside: { head: [[-0.08, 0.5], [0.3, 0.6], [0.85, 0.7]], life: life(0.05, 0.35) },
  'on-life-line': { head: [[0.05, 0.5], [0.45, 0.55], [0.85, 0.6]], life: life(0.05, 0.35) },
  'gap-band': { head: [[0.12, 0.35], [0.45, 0.42], [0.85, 0.5]], life: life(0.05, 0.35) },
});

const traced = (line, pts) => ({ line, action: 'traced', confirmed: true, points: pts.map(toImage) });

/**
 * A scanner input. Lines: pass palm-frame point arrays, or { skip: 'user-skipped' | 'user-cannot-see' },
 * or { unconfirmed: points }, or null to leave the line out.
 */
export function makeInput({ heartPts = heart(0.0), headPts = head(0.0), lifePts = life(), upwardPts = null, ratio = 1.0, qualityIssues = [], handednessLabel = 'Left', marks = [], hand = 'left', dominantHand = 'right' } = {}) {
  const lines = [];
  for (const [id, v] of [['heart', heartPts], ['head', headPts], ['life', lifePts], ['upward', upwardPts]]) {
    if (v === null) continue;
    if (Array.isArray(v)) lines.push(traced(id, v));
    else if (v.skip) lines.push({ line: id, action: 'skipped', reason: v.skip });
    else if (v.unconfirmed) lines.push({ line: id, action: 'traced', confirmed: false, points: v.unconfirmed.map(toImage) });
  }
  return { hand, dominantHand, imageWidth: 1000, imageHeight: 1000, rotationDeg: 0, landmarks: landmarks({ middleLen: middleLenFor(ratio) }), handednessLabel, qualityIssues, lines, marks };
}
