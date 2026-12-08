// AURA-PALM-V1R-I1 -- snapshots and canonical digests.
import { captureOwnData } from './e1-bridge.mjs';
import { V1RError } from './identity.mjs';
import { sha256Text } from './sha256.mjs';

/**
 * A deep, frozen, null-prototype snapshot of own data properties only (E1's captureOwnData). Accessors, symbol keys,
 * non-plain objects, `__proto__` keys and functions fail closed with a V1RError of the given code.
 */
export function snapshot(value, code = 'invalid-input', at = '$', holes = 'refuse') {
  try {
    return captureOwnData(value, { code, holes, at });
  } catch (e) {
    throw new V1RError(code, String(e?.message ?? e));
  }
}

/** Parse JSON text and snapshot it (fails closed with `code`). */
export function parseSnapshot(text, code, at) {
  if (typeof text !== 'string') throw new V1RError(code, `${at}: not text`);
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new V1RError(code, `${at}: not valid JSON (${String(e?.message ?? e)})`); }
  return snapshot(raw, code, at);
}

/** Canonical JSON: object keys sorted, no whitespace. Only JSON values (as produced by snapshot) are accepted. */
export function canonicalJson(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number') { if (!Number.isFinite(v)) throw new V1RError('invalid-library', 'non-finite number'); return JSON.stringify(v); }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  throw new V1RError('invalid-library', `unsupported value ${typeof v}`);
}

/** SHA-256 of the canonical JSON of a value: the content digest of a record, or the digest of a parameter block. */
export const digestOf = (v) => sha256Text(canonicalJson(v));

const own = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
export { own };

/** Exactly these own keys (no more, no fewer). */
export function exactKeys(o, keys, where, code) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) throw new V1RError(code, `${where}: must be an object`);
  const got = Object.keys(o).sort(), want = [...keys].sort();
  if (got.length !== want.length || got.some((k, i) => k !== want[i])) throw new V1RError(code, `${where}: keys must be exactly ${want.join(', ')} (got ${got.join(', ')})`);
}
