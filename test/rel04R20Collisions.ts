/**
 * AURA-ANDROID-REL-04 R20 (39273) -- deterministic construction of DISTINCT retired entries that share one evidence
 * fingerprint under the implementation's own functions (lib/offlineHabitQueue.ts __retiredEvidenceIdentityForTests).
 * Titles are 'Review ' + 12 lowercase letters (equal length); the search is a deterministic enumeration (no randomness).
 */
export type Identity = { canonicalContent: (v: unknown, raw?: string) => { ok: true; canon: string } | { ok: false; reason: string }; fingerprint: (canon: string) => string };
/** R21: the canonical content of an entry the search builds (always within the limits). */
export const canonOf = (id: Identity, v: unknown): string => { const c = id.canonicalContent(v); if (!c.ok) throw new Error('collision fixture is not canonicalizable: ' + c.reason); return c.canon; };
const letters = (i: number, width: number) => { let s = ''; for (let k = 0; k < width; k++) { s = String.fromCharCode(97 + (i % 26)) + s; i = Math.floor(i / 26); } return s; };
/** Title i of the enumeration: a fixed odd multiplier spreads consecutive indices over the whole 26^12 space. */
export const titleAt = (i: number, prefix = 'Review ', width = 12) => prefix + letters(Number((BigInt(i) * 2654435761n + 12345n) % 95428956661682176n), width);
/**
 * The first group of `k` distinct titles whose entries (`make(title)`) share one fingerprint, scanning indices
 * [0, max). Returns the titles in ascending index order, with their shared fingerprint.
 */
export function collidingTitles(id: Identity, make: (title: string) => unknown, k: number, max = 8_000_000): { titles: string[]; fp: string; scanned: number } {
  const hashOf = (i: number) => id.fingerprint(canonOf(id, make(titleAt(i))));
  if (k === 2) {
    const seen = new Map<string, number>();
    for (let i = 0; i < max; i++) { const fp = hashOf(i); const j = seen.get(fp); if (j !== undefined) return { titles: [titleAt(j), titleAt(i)], fp, scanned: i + 1 }; seen.set(fp, i); }
    throw new Error('no 2-collision found');
  }
  // k >= 3: sort (hash << 32 | index) and scan for runs; the length part of the fingerprint is constant for equal-width titles
  const lenPart = hashOf(0).slice(8);
  const keys = new BigUint64Array(max);
  for (let i = 0; i < max; i++) { const fp = hashOf(i); if (fp.slice(8) !== lenPart) throw new Error('unequal canonical length'); keys[i] = (BigInt(parseInt(fp.slice(0, 8), 16)) << 32n) | BigInt(i); }
  keys.sort();
  for (let i = 0; i + k - 1 < max; i++) {
    const h = keys[i] >> 32n;
    if ((keys[i + k - 1] >> 32n) === h) { const idx = [...Array(k)].map((_, j) => Number(keys[i + j] & 0xffffffffn)).sort((a, b) => a - b); return { titles: idx.map((x) => titleAt(x)), fp: hashOf(idx[0]), scanned: max }; }
  }
  throw new Error(`no ${k}-collision found in ${max}`);
}
