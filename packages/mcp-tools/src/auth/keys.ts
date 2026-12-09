import { constants, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'crypto';

/**
 * AURA-MCP-02-I2b -- signing and cookie key configuration for the Aura
 * authorization server, with rotation.
 *
 * Inputs (deployment secrets; never logged, never committed):
 *   AURA_MCP_OAUTH_JWKS         JSON `{"keys":[...]}` of PRIVATE JWKs. ID
 *                               tokens are signed with the FIRST RS256 key in
 *                               the list (the provider's default client
 *                               algorithm; STG-03-FIX-01 F-1). Every key stays
 *                               published in /oauth/jwks, so tokens signed by
 *                               a retained key keep verifying during rotation.
 *                               Non-RS256 keys are published but do not sign.
 *   AURA_MCP_OAUTH_COOKIE_KEYS  comma-separated secrets (>= 32 chars each).
 *                               The FIRST signs cookies; the others are still
 *                               accepted (rotation window).
 *   AURA_MCP_OAUTH_PAIRWISE_SALT  >= 32 chars; derives the per-client ID-token
 *                               subject (ID tokens never carry the Aura id).
 *   AURA_MCP_AUDIT_KEY          >= 32 chars; keys the audit `userRef`.
 *
 * Rotation procedure: add the new RS256 key BEFORE the old RS256 key (it then
 * signs), keep the old one for at least the longest token/cookie lifetime (ID
 * token 5 min, session cookie 1 h, refresh tokens up to their absolute lifetime
 * for cookie-bound state), then remove it. The set must always contain at least
 * one RS256 key; removing the last one fails at startup (fail closed).
 *
 * Accepted signing keys: RSA >= 2048 bits (RS256/PS256) or EC P-256 (ES256), and the set must
 * include at least one RS256 key (STG-03-FIX-01 F-1: the provider's default client algorithm),
 * each with a unique `kid`, `use` "sig" (or absent). Anything else throws, so
 * a misconfigured deployment fails at startup instead of signing with a weak
 * or public key.
 *
 * I2b-S8 (I2b-R-6) -- integrity and strength, independent of what the
 * runtime's key import happens to check:
 *   - `alg` is REQUIRED (RS256, PS256 or ES256) and must match `kty`;
 *   - RSA: public exponent 65537; all CRT members present; n = p*q,
 *     e*d = 1 mod lcm(p-1, q-1), dp = d mod (p-1), dq = d mod (q-1),
 *     qi*q = 1 mod p (an inconsistent key can sign tokens that do not
 *     verify against the published key -- a self-inflicted outage);
 *   - EC: the public point is the one derived from `d`;
 *   - every key must sign a probe that VERIFIES against a key built from
 *     its PUBLIC members only (what /oauth/jwks publishes);
 *   - secrets (I2b-S12, explicit format policy): the CURRENT cookie key,
 *     the pairwise salt and the audit key MUST declare their format --
 *     "hex:<hex>", "base64:<base64>" or "base64url:<base64url>" -- and the
 *     body must be a canonical encoding with >= 16 decoded bytes that passes
 *     the mistake vetoes (repeated block, step runs, skew, low variety); a
 *     body declared base64 / base64url that is all or almost all hex
 *     characters is refused as ambiguous (declare it "hex:"). The
 *     whole string, tag included, is the secret: nothing is decoded,
 *     stripped or transformed. RETAINED cookie keys may also be untagged
 *     legacy values (compatibility path): >= 32 characters, judged by the
 *     legacy rule (S8 estimate, or canonical-format credit where a
 *     hex-lexical or hex-heavy value earns no base64 credit, with the same
 *     low-variety veto judged against the character groups the value uses).
 *     Generate with a CSPRNG, e.g.
 *     "hex:$(openssl rand -hex 32)" or "base64:$(openssl rand -base64 32)".
 *     Format validation and pattern checks cannot establish the entropy of a
 *     real key; provenance and custody are owner decision D9.
 * Error messages name the variable and the kid only, never a value.
 *
 * `ephemeralOAuthKeys()` is for local development and tests only: fresh
 * random keys per process.
 */
export interface OAuthKeyMaterial {
  jwks: { keys: Record<string, unknown>[] };
  cookieKeys: string[];
  pairwiseSalt: string;
  auditKey: string;
  /** "configured" for deployment secrets, "ephemeral" for local/test keys. */
  source: 'configured' | 'ephemeral';
}

const MIN_SECRET = 32;
const ALLOWED_ALGS: Record<string, string[]> = { RSA: ['RS256', 'PS256'], EC: ['ES256'] };

export function ephemeralOAuthKeys(): OAuthKeyMaterial {
  const jwk = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }) as Record<string, unknown>;
  return {
    jwks: { keys: [{ ...jwk, kid: `local-${randomBytes(6).toString('hex')}`, use: 'sig', alg: 'RS256' }] },
    cookieKeys: [randomBytes(32).toString('base64url')],
    pairwiseSalt: randomBytes(32).toString('base64url'),
    auditKey: randomBytes(32).toString('base64url'),
    source: 'ephemeral',
  };
}

const MIN_SECRET_BITS = 128;
const MIN_DISTINCT = 10;

/** Character-frequency (Shannon) entropy estimate of a secret, in bits. */
export function estimateSecretBits(value: string): number {
  const counts = new Map<string, number>();
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  const n = [...value].length;
  let perChar = 0;
  for (const c of counts.values()) perChar -= (c / n) * Math.log2(c / n);
  return perChar * n;
}

/** True when the value is a shorter block repeated (e.g. "0123456789" x 4): its entropy estimate overstates it. */
function periodic(v: string): boolean {
  for (let p = 1; p <= v.length / 2; p += 1) {
    let same = true;
    for (let i = p; i < v.length && same; i += 1) same = v[i] === v[i - p];
    if (same) return true;
  }
  return false;
}

const HEX_ALPHABET = '0123456789abcdef';
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Longest run (in the format's alphabet order) whose steps are all the same value in {-1, 0, +1}: "aaaa", "0123", "fedc", "WXYZab". */
function longestStepRun(v: string, alphabet: string): number {
  let best = 1;
  let run = 1;
  let step = 0;
  for (let i = 1; i < v.length; i += 1) {
    const d = alphabet.indexOf(v[i]) - alphabet.indexOf(v[i - 1]);
    if (d >= -1 && d <= 1) {
      run = run > 1 && d === step ? run + 1 : 2;
      step = d;
    } else run = 1;
    if (run > best) best = run;
  }
  return best;
}

/** log P(X >= k) for X ~ Binomial(n, p). */
function logBinomialTail(n: number, p: number, k: number): number {
  const lg = (x: number) => logGamma(x + 1);
  let m = -Infinity;
  const terms: number[] = [];
  for (let j = k; j <= n; j += 1) {
    const t = lg(n) - lg(j) - lg(n - j) + j * Math.log(p) + (n - j) * Math.log(1 - p);
    terms.push(t);
    if (t > m) m = t;
  }
  return m + Math.log(terms.reduce((acc, t) => acc + Math.exp(t - m), 0));
}
/** Lanczos log-gamma (sufficient precision for these bounds). */
function logGamma(z: number): number {
  const g = 7;
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61503916999185, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  z -= 1;
  let x = c[0];
  for (let i = 1; i < g + 2; i += 1) x += c[i] / (z + i);
  const t = z + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}
const freqLimits = new Map<string, number>();
/** Smallest count k such that SOME character appearing >= k times has probability <= 1e-12 for a uniform random string. */
function maxCountLimit(n: number, alphabetSize: number): number {
  const key = `${n}:${alphabetSize}`;
  const hit = freqLimits.get(key);
  if (hit !== undefined) return hit;
  let k = 1;
  while (k <= n && Math.log(alphabetSize) + logBinomialTail(n, 1 / alphabetSize, k) > Math.log(1e-12)) k += 1;
  freqLimits.set(key, k);
  return k;
}

export type SecretFormat = 'hex' | 'base64' | 'text';
export interface SecretAssessment {
  ok: boolean;
  format: SecretFormat;
  /** Estimated strength, bits (format-aware; see the module comment). */
  bits: number;
  /** Why it was refused (a code, never the value). */
  reason?: 'short' | 'weak' | 'repeated_block' | 'run' | 'skewed' | 'low_variety' | 'not_canonical' | 'ambiguous_encoding';
}

/**
 * I2b-S10 (I2b-R-6 compatibility): format-aware secret strength. Genuine
 * CSPRNG output in a supported format is accepted with probability
 * > 1 - 1e-11 (the S8 character-frequency floor refused EVERY 16-byte hex
 * secret and about 1 in 6000 24-byte base64 / 20-byte hex secrets).
 * Strings outside the supported formats keep the S8 rule unchanged.
 */
/**
 * I2b-S12: far fewer distinct characters than uniform draws from the
 * alphabet would give (< 1/2 of the expected count). P(false refusal) for a
 * CSPRNG encoding <= 3e-9 (16-byte values; << 1e-11 from 24 bytes).
 * Tagged values use the declared alphabet (16 / 64); untagged base64-class
 * values use `groupAlphabet`.
 */
/**
 * I2b-S12: "hex-heavy" -- far more hex-alphabet characters (22 of the 64
 * base64 symbols: 0-9 A-F a-f) than a uniform base64 / base64url string of
 * this length would contain: P(X >= observed | n, 22/64) <= 1e-8. Catches hex
 * output under a base64 tag, including with a few characters edited (for a
 * 16-byte / 22-char body: >= 21 hex-alphabet chars; P(false refusal) for
 * CSPRNG output there = 2.7e-9, and smaller for longer bodies).
 */
function hexHeavy(core: string): boolean {
  if (core.length === 0) return false;
  const k = [...core].filter((ch) => /[0-9A-Fa-f]/.test(ch)).length;
  return logBinomialTail(core.length, 22 / 64, k) <= Math.log(1e-8);
}

/**
 * I2b-S12: the alphabet an UNTAGGED base64-class value plausibly came from --
 * the sum of the character groups it actually uses (lower 26, upper 26,
 * digits 10, the two symbols 2). A legitimate key from a lower-case
 * alphanumeric generator is then judged against ~38 symbols, not 64.
 */
function groupAlphabet(core: string): number {
  return (/[a-z]/.test(core) ? 26 : 0) + (/[A-Z]/.test(core) ? 26 : 0) + (/[0-9]/.test(core) ? 10 : 0) + (/[-_+/]/.test(core) ? 2 : 0);
}

function lowVariety(core: string, alphabetSize: number): boolean {
  return new Set(core).size < 0.5 * alphabetSize * (1 - Math.pow(1 - 1 / alphabetSize, core.length));
}

export function assessSecret(v: string): SecretAssessment {
  const hasCase = (re: RegExp) => re.test(v);
  let format: SecretFormat = 'text';
  let bits: number;
  let core = v;
  // I2b-S11 (S10 review P3-2): a format estimate applies only to a CANONICAL
  // encoding, and strength is counted from the DECODED length:
  //   hex       even length, one case, at least one letter      8 bits/byte
  //   base64    length % 4 == 0, correct padding, canonical pad bits
  //             (decode + re-encode reproduces it exactly)        8 bits/byte
  //   base64url unpadded, length % 4 != 1, canonical pad bits    8 bits/byte
  // (base64 / base64url additionally need >= 2 of lower, upper, digit).
  // Anything else -- odd-length hex, impossible lengths, non-canonical pad
  // bits, text -- is LEGACY and judged by the unchanged S8 rule.
  const b64Groups = [/[a-z]/, /[A-Z]/, /[0-9]/].filter(hasCase).length >= 2;
  // I2b-S12 (S11 review R-P3-2): a value made ONLY of hex characters is
  // "hex-lexical" and can earn hex credit only (if canonical) -- never base64 /
  // base64url credit, even when it also happens to be canonical base64url.
  const hexLexical = /^[0-9A-Fa-f]+$/.test(v);
  if (hexLexical && (/^(?:[0-9a-f]{2})+$/.test(v) || /^(?:[0-9A-F]{2})+$/.test(v)) && /[a-fA-F]/.test(v)) {
    format = 'hex';
    bits = 8 * (v.length / 2);
  } else if (hexLexical) {
    bits = estimateSecretBits(v);
  } else if (hexHeavy(v.replace(/=+$/, ''))) {
    // I2b-S12: hex-heavy text earns no base64 credit (legacy rule only).
    bits = estimateSecretBits(v);
  } else if (b64Groups && /^[A-Za-z0-9+/]+={0,2}$/.test(v) && v.length % 4 === 0 && Buffer.from(v, 'base64').toString('base64') === v) {
    format = 'base64';
    core = v.replace(/=+$/, '');
    bits = 8 * Buffer.from(v, 'base64').length;
  } else if (b64Groups && /^[A-Za-z0-9_-]+$/.test(v) && v.length % 4 !== 1 && Buffer.from(v, 'base64url').toString('base64url') === v) {
    format = 'base64';
    bits = 8 * Buffer.from(v, 'base64url').length;
  } else {
    bits = estimateSecretBits(v);
  }
  const out = (reason?: SecretAssessment['reason']): SecretAssessment => ({ ok: !reason, format, bits, ...(reason ? { reason } : {}) });
  if (v.length < MIN_SECRET) return out('short');
  if (periodic(v)) return out('repeated_block');
  if (format !== 'text') {
    // Mistake vetoes for the CSPRNG formats; a uniform random string trips them with probability < 1e-11.
    const alphabet = format === 'hex' ? HEX_ALPHABET : /[-_]/.test(core) ? B64URL_ALPHABET : B64_ALPHABET;
    if (longestStepRun(format === 'hex' ? core.toLowerCase() : core, alphabet) >= 12) return out('run');
    const counts = new Map<string, number>();
    let max = 0;
    for (const ch of core) {
      const c = (counts.get(ch) ?? 0) + 1;
      counts.set(ch, c);
      if (c > max) max = c;
    }
    if (max >= maxCountLimit(core.length, format === 'hex' ? 16 : 64)) return out('skewed');
    // I2b-S12 (S12 review P3 §4.1): a value recognised as hex / base64 that uses
    // far fewer symbols than that alphabet gives (e.g. 32 chars of
    // "ghijGHIJ") is patterned -- refused on the retained-key path too.
    if (lowVariety(core, format === 'hex' ? 16 : groupAlphabet(core))) return out('low_variety');
  }
  // Accept on the S8 estimate (unchanged, so nothing S8 accepted is newly refused) OR on the format-aware one.
  const s8 = new Set(v).size >= MIN_DISTINCT && estimateSecretBits(v) >= MIN_SECRET_BITS;
  if (s8) return { ...out(), bits: Math.max(bits, estimateSecretBits(v)) };
  if (format !== 'text' && bits >= MIN_SECRET_BITS) return out();
  return out(new Set(v).size < MIN_DISTINCT && format === 'text' ? 'low_variety' : 'weak');
}

/** I2b-S12: the explicit format tags for new configuration ("<tag>:<value>"). */
export type DeclaredSecretFormat = 'hex' | 'base64' | 'base64url';
const FORMAT_TAGS: readonly [string, DeclaredSecretFormat][] = [
  ['hex:', 'hex'],
  ['base64url:', 'base64url'],
  ['base64:', 'base64'],
];

/** Decoded byte length when `body` is a CANONICAL encoding in `f`, else null. */
function canonicalBytes(body: string, f: DeclaredSecretFormat): number | null {
  if (f === 'hex') return /^(?:[0-9a-f]{2})+$/.test(body) || /^(?:[0-9A-F]{2})+$/.test(body) ? body.length / 2 : null;
  if (f === 'base64') return /^[A-Za-z0-9+/]+={0,2}$/.test(body) && body.length % 4 === 0 && Buffer.from(body, 'base64').toString('base64') === body ? Buffer.from(body, 'base64').length : null;
  return /^[A-Za-z0-9_-]+$/.test(body) && body.length % 4 !== 1 && Buffer.from(body, 'base64url').toString('base64url') === body ? Buffer.from(body, 'base64url').length : null;
}

export interface ConfiguredSecretAssessment extends SecretAssessment {
  /** The declared format, when the value carries an explicit tag. */
  declared?: DeclaredSecretFormat;
}

/**
 * AURA-MCP-02-I2b-S12 (S11 review R-P3-2): deterministic secret-format policy.
 *   - TAGGED value "hex:<hex>", "base64:<base64>" or "base64url:<base64url>"
 *     (REQUIRED for new configuration): the body must be a canonical
 *     encoding in exactly the declared format with >= 16 decoded bytes
 *     (128 bits), and pass the mistake vetoes. The whole string, tag
 *     included, is used verbatim as the secret: nothing is decoded,
 *     stripped or otherwise transformed.
 *   - UNTAGGED value (compatibility path, retained cookie keys only): the
 *     legacy rule `assessSecret` (S8 estimate or canonical-format estimate,
 *     with vetoes; a hex-lexical value earns hex credit only).
 * Format checks and pattern vetoes catch mistakes; they cannot establish the
 * entropy of a real key. Provenance and custody are owner decision D9.
 */
export function assessConfiguredSecret(raw: string): ConfiguredSecretAssessment {
  const tag = FORMAT_TAGS.find(([t]) => raw.startsWith(t));
  if (!tag) return assessSecret(raw);
  const [t, declared] = tag;
  const body = raw.slice(t.length);
  const bytes = canonicalBytes(body, declared);
  const out = (bits: number, reason?: SecretAssessment['reason']): ConfiguredSecretAssessment => ({ ok: !reason, format: declared === 'hex' ? 'hex' : 'base64', bits, declared, ...(reason ? { reason } : {}) });
  if (bytes === null) return out(0, 'not_canonical');
  // I2b-S12 (S12 review P3 §4.1): a body declared base64 / base64url that is
  // all-hex or hex-heavy is ambiguous -- almost certainly hex output under the
  // wrong tag (its real strength is 4 bits per character, not 6). Refused, not
  // reinterpreted: declare it "hex:". P(false refusal) for CSPRNG output <= 1e-9.
  if (declared !== 'hex' && hexHeavy(body.replace(/=+$/, ''))) return out(0, 'ambiguous_encoding');
  const bits = 8 * bytes;
  if (bits < MIN_SECRET_BITS) return out(bits, 'weak');
  if (periodic(body)) return out(bits, 'repeated_block');
  const core = body.replace(/=+$/, '');
  const alphabet = declared === 'hex' ? HEX_ALPHABET : declared === 'base64url' ? B64URL_ALPHABET : B64_ALPHABET;
  if (longestStepRun(declared === 'hex' ? core.toLowerCase() : core, alphabet) >= 12) return out(bits, 'run');
  const counts = new Map<string, number>();
  let max = 0;
  for (const ch of core) {
    const c = (counts.get(ch) ?? 0) + 1;
    counts.set(ch, c);
    if (c > max) max = c;
  }
  if (max >= maxCountLimit(core.length, declared === 'hex' ? 16 : 64)) return out(bits, 'skewed');
  // I2b-S12: far fewer distinct characters than random draws from the declared
  // alphabet give (< 1/2 of the expected count) -- e.g. a hex-looking string
  // declared as base64url. P(false refusal) for CSPRNG output <= 3e-9 (16-byte
  // values; << 1e-11 from 24 bytes).
  if (lowVariety(core, declared === 'hex' ? 16 : 64)) return out(bits, 'low_variety');
  return out(bits);
}

const FORMAT_REQUIRED = 'declare the format as "hex:", "base64:" or "base64url:" followed by a canonical CSPRNG value (untagged values are accepted only as retained cookie keys)';

/** Validates one configured secret. `allowUntagged`: the legacy compatibility path (retained cookie keys only). */
function checkSecret(name: string, raw: string, allowUntagged: boolean): void {
  const tagged = FORMAT_TAGS.some(([t]) => raw.startsWith(t));
  if (!tagged && !allowUntagged) throw new TypeError(`${name}: ${FORMAT_REQUIRED}`);
  if (!tagged && raw.length < MIN_SECRET) throw new TypeError(`${name}: every key must be at least ${MIN_SECRET} characters`);
  const a = assessConfiguredSecret(raw);
  if (a.reason === 'not_canonical') throw new TypeError(`${name}: a key is not a canonical encoding in its declared format`);
  if (a.reason === 'ambiguous_encoding') throw new TypeError(`${name}: a key declared as base64/base64url is all or almost all hex characters -- if it is hex, declare it as "hex:" (4 bits per character)`);
  if (!a.ok) throw new TypeError(`${name}: a key is too predictable (needs >= ${MIN_SECRET_BITS} bits; use a CSPRNG)`);
}

function secretList(name: string, value: string | undefined): string[] {
  const list = (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) throw new TypeError(`${name} is required`);
  // I2b-S12: the CURRENT key (first; signs new cookies) must declare its
  // format; RETAINED keys (verification only) may be untagged legacy values.
  list.forEach((s, i) => checkSecret(name, s, i > 0));
  if (new Set(list).size !== list.length) throw new TypeError(`${name}: duplicate keys`);
  return list;
}

function secret(name: string, value: string | undefined): string {
  const v = (value ?? '').trim();
  if (v.length === 0) throw new TypeError(`${name} is required`);
  checkSecret(name, v, false);
  return v;
}

function b64uInt(v: unknown): bigint | null {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]+$/.test(v)) return null;
  const hex = Buffer.from(v, 'base64url').toString('hex');
  return hex ? BigInt(`0x${hex}`) : null;
}
const gcd = (a: bigint, b: bigint): bigint => {
  while (b) [a, b] = [b, a % b];
  return a;
};

/** I2b-S8: RSA private-key consistency (all members, not just what OpenSSL happens to use). */
function rsaConsistent(jwk: Record<string, unknown>): boolean {
  const [n, e, d, p, q, dp, dq, qi] = ['n', 'e', 'd', 'p', 'q', 'dp', 'dq', 'qi'].map((k) => b64uInt(jwk[k]));
  if (!n || !e || !d || !p || !q || !dp || !dq || !qi) return false;
  if (e !== 65537n) return false;
  if (p * q !== n || p === q) return false;
  const lambda = ((p - 1n) * (q - 1n)) / gcd(p - 1n, q - 1n);
  return (e * d) % lambda === 1n && d % (p - 1n) === dp && d % (q - 1n) === dq && (qi * q) % p === 1n;
}

const PROBE = Buffer.from('aura-mcp-oauth-key-probe-v1');
function signVerifies(alg: string, priv: KeyObject, pub: KeyObject): boolean {
  try {
    if (alg === 'ES256') return verify('sha256', PROBE, { key: pub, dsaEncoding: 'ieee-p1363' }, sign('sha256', PROBE, { key: priv, dsaEncoding: 'ieee-p1363' }));
    if (alg === 'PS256') {
      const o = { padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 };
      return verify('sha256', PROBE, { key: pub, ...o }, sign('sha256', PROBE, { key: priv, ...o }));
    }
    return verify('sha256', PROBE, pub, sign('sha256', PROBE, priv));
  } catch {
    return false;
  }
}

export function validateSigningJwks(raw: string | undefined): { keys: Record<string, unknown>[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? '');
  } catch {
    throw new TypeError('AURA_MCP_OAUTH_JWKS must be JSON {"keys":[...]}');
  }
  const keys = (parsed as { keys?: unknown })?.keys;
  if (!Array.isArray(keys) || keys.length === 0) throw new TypeError('AURA_MCP_OAUTH_JWKS must contain at least one key');
  const kids = new Set<string>();
  for (const [i, k] of keys.entries()) {
    if (!k || typeof k !== 'object') throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${i} is not an object`);
    const jwk = k as Record<string, unknown>;
    const kty = String(jwk.kty ?? '');
    const kid = jwk.kid;
    if (typeof kid !== 'string' || !/^[A-Za-z0-9._-]{4,64}$/.test(kid)) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${i} needs a kid (4-64 of A-Za-z0-9._-)`);
    if (kids.has(kid)) throw new TypeError('AURA_MCP_OAUTH_JWKS kids must be unique');
    kids.add(kid);
    if (!ALLOWED_ALGS[kty]) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: kty must be RSA or EC`);
    if (typeof jwk.alg !== 'string') throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: alg is required (${ALLOWED_ALGS[kty].join(' or ')})`);
    if (!ALLOWED_ALGS[kty].includes(jwk.alg)) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: alg not allowed`);
    if (jwk.use !== undefined && jwk.use !== 'sig') throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: use must be "sig"`);
    if (typeof jwk.d !== 'string') throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: must be a PRIVATE key`);
    let key;
    try {
      key = createPrivateKey({ key: jwk as never, format: 'jwk' });
    } catch {
      throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: not a valid private key`);
    }
    const details = key.asymmetricKeyDetails ?? {};
    if (kty === 'RSA' && !((details.modulusLength ?? 0) >= 2048)) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: RSA keys must be >= 2048 bits`);
    if (kty === 'EC' && details.namedCurve !== 'prime256v1') throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: EC keys must use P-256`);
    // I2b-S8 (I2b-R-6): integrity, then a sign/verify probe against the PUBLIC members only.
    if (kty === 'RSA' && !rsaConsistent(jwk)) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: inconsistent RSA private key (or exponent other than 65537)`);
    let pub: KeyObject;
    try {
      pub = createPublicKey({ key: (kty === 'RSA' ? { kty, n: jwk.n, e: jwk.e } : { kty, crv: jwk.crv, x: jwk.x, y: jwk.y }) as never, format: 'jwk' });
    } catch {
      throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: invalid public members`);
    }
    if (kty === 'EC') {
      const derived = createPublicKey(key).export({ format: 'jwk' }) as Record<string, unknown>;
      if (derived.x !== jwk.x || derived.y !== jwk.y) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: EC public point does not match the private key`);
    }
    if (!signVerifies(jwk.alg, key, pub)) throw new TypeError(`AURA_MCP_OAUTH_JWKS key ${kid}: signature probe does not verify against the published key`);
  }
  // STG-03-FIX-01 (F-1): oidc-provider defaults every client's id_token_signed_response_alg to RS256.
  // A set without an RS256 key (EC-only, PS256-only) validates key by key but then makes EVERY client
  // fail with invalid_client_metadata at authorization time. Refuse it here, so the readiness preflight
  // and the server fail before deployment. Mixed and rotation sets that include an RS256 key stay valid.
  if (!keys.some((k) => (k as Record<string, unknown>).alg === 'RS256')) {
    throw new TypeError('AURA_MCP_OAUTH_JWKS must include at least one RS256 key (the OAuth provider signs with RS256 by default)');
  }
  return { keys: keys.map((k) => ({ use: 'sig', ...(k as Record<string, unknown>) })) };
}

/** Loads and validates deployment key material from the environment. Throws on anything missing or weak. */
export function loadOAuthKeysFromEnv(env: Record<string, string | undefined>): OAuthKeyMaterial {
  const jwks = validateSigningJwks(env.AURA_MCP_OAUTH_JWKS);
  const cookieKeys = secretList('AURA_MCP_OAUTH_COOKIE_KEYS', env.AURA_MCP_OAUTH_COOKIE_KEYS);
  const pairwiseSalt = secret('AURA_MCP_OAUTH_PAIRWISE_SALT', env.AURA_MCP_OAUTH_PAIRWISE_SALT);
  const auditKey = secret('AURA_MCP_AUDIT_KEY', env.AURA_MCP_AUDIT_KEY);
  const all = [...cookieKeys, pairwiseSalt, auditKey];
  if (new Set(all).size !== all.length) throw new TypeError('cookie keys, pairwise salt and audit key must all be different');
  return { jwks, cookieKeys, pairwiseSalt, auditKey, source: 'configured' };
}
