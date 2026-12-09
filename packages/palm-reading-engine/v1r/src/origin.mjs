// AURA-PALM-V1R-I1 -- the head/life origin relationship (plan 50381 §3), a pure function of two placed traces.
//
// Inputs are I1 palm-frame points (origin at the index knuckle, x toward the little-finger knuckle, y toward the
// wrist, unit = palm width; 4-decimal grid). The thumb (radial) side is negative x, so it is the side where the
// cross product of the life line's direction (from its upper start toward the wrist) with the offset is POSITIVE.
//
// Quantities:  g = distance from the head line's radial (thumb-side) end to the life line's distal (upper) end;
//              s = signed distance of that head start from the life polyline (+ = thumb side);
//              r = length along the head trace, from its start, for which it stays within `tol` of the life trace.
// All comparisons are on the 0.0001 grid with CLOSED margins (a distance equal to the margin is a boundary), as in E1.
// Every parameter is a placeholder or a development value (dev-parameters.json, UNVALIDATED_DEV_ONLY).

const ENDPOINT_TIE = 0.01; // the E1 / frozen G6 endpoint-role tie tolerance (palm widths)
const g4 = (v) => Math.round(v * 10000);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function nearestOnSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: dist(p, q), t, cross: dx * (p.y - a.y) - dy * (p.x - a.x) };
}

/**
 * Distance from p to a polyline, signed + on the thumb side (polyline oriented from its distal start). When the nearest
 * point is the clamped distal START itself (p lies above the line's top), there is no thumb side to be on: the distance
 * is reported as palm side (review 446: a start above the life line's top is never "inside" it).
 */
export function signedDistanceToPolyline(p, line) {
  let best = null, bestI = -1;
  for (let i = 0; i + 1 < line.length; i++) {
    const n = nearestOnSegment(p, line[i], line[i + 1]);
    if (best === null || n.d < best.d) { best = n; bestI = i; }
  }
  if (bestI === 0 && best.t === 0) return -best.d;
  return best.cross > 0 ? best.d : -best.d;
}

/** Points along a polyline from its first point, every `step` (plus the last point), with their arc length. */
function resample(line, step) {
  const out = [{ p: line[0], s: 0 }];
  let s = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const a = line[i], b = line[i + 1], L = dist(a, b);
    for (let t = step; t < L; t += step) out.push({ p: { x: a.x + ((b.x - a.x) * t) / L, y: a.y + ((b.y - a.y) * t) / L }, s: s + t });
    s += L;
    out.push({ p: b, s });
  }
  return out;
}

/** Orient a trace so it starts at the end chosen by `key` ('x' = smaller x, 'y' = smaller y); null when ambiguous. */
function orientFrom(points, key) {
  const a = points[0], b = points[points.length - 1];
  if (Math.abs(a[key] - b[key]) <= ENDPOINT_TIE) return null;
  return a[key] < b[key] ? points.slice() : points.slice().reverse();
}

/**
 * Classify the relationship. Returns { state, quantities } where state is one of
 * 'inside' | 'touching' | 'joined-run' | 'on-life-line' | 'separated' | 'beyond' | 'uncertain' | 'endpoint-ambiguous'.
 */
export function classifyOrigin(headPoints, lifePoints, prm) {
  const head = orientFrom(headPoints, 'x'); // radial (thumb-side) end first
  const life = orientFrom(lifePoints, 'y'); // distal (upper) end first
  if (!head || !life) return Object.freeze({ state: 'endpoint-ambiguous', quantities: null });
  const hs = head[0], ls = life[0];
  const g = dist(hs, ls);
  const s = signedDistanceToPolyline(hs, life);
  let r = 0;
  for (const { p, s: arc } of resample(head, prm.resampleStep)) {
    if (Math.abs(g4(signedDistanceToPolyline(p, life))) > g4(prm.tol)) break; // compared on the 0.0001 grid
    r = arc;
  }
  const quantities = Object.freeze({ g: g4(g) / 10000, s: g4(s) / 10000, r: g4(r) / 10000 });
  const G = g4(g), S = g4(s), R = g4(r), M = g4(prm.margin), T = g4(prm.tol);
  const near = (v, edge) => Math.abs(v - g4(edge)) <= M;
  const state = (() => {
    // starting on the thumb side of the life line: inside beyond insideMin; uncertain within the CLOSED margin below it
    if (S > g4(prm.insideMin)) return 'inside';
    if (S >= g4(prm.insideMin) - M) return 'uncertain';
    if (near(G, prm.gTouch) || near(G, prm.gSep)) return 'uncertain';
    if (G > g4(prm.gTouch) && G < g4(prm.gSep)) return 'uncertain';
    if (G < g4(prm.gTouch)) {
      if (near(R, prm.rJoin)) return 'uncertain';
      return R >= g4(prm.rJoin) ? 'joined-run' : 'touching';
    }
    // Review 446 P2-1: g is measured to the life line's upper START. A head line that begins ON the life line lower
    // down is not "a little apart" from it: within tol of the line it is 'on-life-line' (not read in this version);
    // a 'separated' reading needs a clear offset on the palm side (beyond tol + margin); in between is uncertain.
    if (Math.abs(S) <= T) return 'on-life-line';
    if (S >= -(T + M)) return 'uncertain';
    if (near(G, prm.gWide)) return 'uncertain';
    return G > g4(prm.gWide) ? 'beyond' : 'separated';
  })();
  return Object.freeze({ state, quantities });
}
