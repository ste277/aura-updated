/**
 * AURA-NUM-03-I2 -- publication gates for interpretation content.
 *
 * Each gate is independent and enforced separately, so a missing editorial
 * approval can never be compensated by a licensing approval (or the other
 * way round). Nothing here infers an approval: a gate passes only on an
 * explicit, well-formed record for this exact entry. Every check fails
 * closed: identity is derived from the method id, never trusted from the
 * entry, and source-dependent clearance is derived from the entry's sources,
 * never from its self-declared flags (53018 R1).
 */
import {
  APPROVAL_BASES,
  CLEARANCE_REQUIRED_SOURCES,
  EDITORIAL_ROLES,
  LICENSING_ROLES,
  PRODUCT_OWNER_APPROVER,
  PRODUCT_OWNER_ROLES,
  SOURCE_PUBLICATION_BASES,
  INDIAN_PLANET_TABLE,
  READING_METHOD_IDS,
  traditionOfMethod,
  type InterpretationEntry,
} from './types';

export type GateFailure =
  | 'SYNTHETIC_FIXTURE'
  | 'METHOD_OUT_OF_SCOPE'
  | 'VALUE_OUT_OF_RANGE'
  | 'IDENTITY_MISMATCH'
  | 'TRADITION_MISMATCH'
  | 'LIBRARY_RECORD_INCONSISTENT'
  | 'EVIDENCE_NOT_SUPPORTED'
  | 'REVIEW_STATUS_NOT_APPROVED'
  | 'EDITORIAL_APPROVAL_MISSING'
  | 'LICENSING_APPROVAL_MISSING'
  | 'SOURCE_VERIFICATION_PENDING'
  | 'PUBLICATION_CLEARANCE_PENDING'
  | 'SOURCE_PUBLICATION_DECISION_MISSING'
  | 'SOURCE_PUBLICATION_DECISION_UNEXPECTED'
  | 'OPEN_TASKS'
  | 'EMPTY_CONTENT'
  | 'PLANET_LABEL_NOT_ALLOWED'
  | 'PLANET_LABEL_MISMATCH';

/** Evidence levels that may be shown as an interpretation in I2. GAP and SECONDARY_ONLY never are. */
export const PUBLISHABLE_EVIDENCE = ['SOURCE_INSPECTED', 'MODERN_CONVENTION', 'AURA_POLICY'] as const;

/** Fixture markers: exact prefixes/values used by syntheticFixtures.ts, so real names containing the word are not caught. */
const SYNTHETIC_MARKERS = /^SYNTHETIC(?:$|[:_])/;
const SYNTHETIC_TEXT_MARKER = 'SYNTHETIC_NUMEROLOGY_FIXTURE';
const APPROVAL_KEYS = ['basis', 'by', 'date', 'decision', 'entryId', 'role'];
const SOURCE_DECISION_KEYS = ['basis', 'by', 'date', 'decision', 'entryId', 'role', 'source'];

function exactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const k = Object.keys(o).sort();
  return k.length === keys.length && k.every((x, i) => x === keys[i]);
}

/**
 * Approver/role binding: Product Owner roles must be held by "Product Owner";
 * independent-review and professional-clearance roles must be held by someone
 * else (non-blank, not "Product Owner"). Prevents owner decisions being
 * recorded as independent review or legal clearance, and the reverse.
 */
function approverMatchesRole(by: unknown, role: string): boolean {
  if (typeof by !== 'string' || by.trim() === '' || by !== by.trim() || SYNTHETIC_MARKERS.test(by) || by === 'SYNTHETIC_FIXTURE') return false;
  if ((PRODUCT_OWNER_ROLES as readonly string[]).includes(role)) return by === PRODUCT_OWNER_APPROVER;
  // 53022 R1: an independent or professional approver must not be the Product Owner under another spelling
  // ("product owner", NBSP, "Product Owner (acting)", "PO"). Exact-string checks cannot stop the owner signing
  // under a personal name; that is a procedural control (README).
  return !looksLikeOwner(by);
}

/** Normalises an approver label and reports whether it names the Product Owner in any spelling. */
export function looksLikeOwner(by: string): boolean {
  // Mixed Latin + Cyrillic/Greek in one name is treated as a look-alike attempt (53022 R2).
  if (/\p{Script=Latin}/u.test(by) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(by)) return true;
  const n = by
    .normalize('NFKD')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return /\bproduct\s*owners?\b/.test(n) || /\bowners?\b/.test(n) || /^p\s*o$/.test(n) || /productowners?/.test(n.replace(/\s+/g, ''));
}

/** A real Gregorian calendar date in strict YYYY-MM-DD form (no 2026-13-45, no 0000-00-00). */
export function isCalendarDate(s: unknown): boolean {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Strict approval schema (53022): exactly {by, date, decision: 'APPROVED',
 * entryId === entry.id, role, basis}; role from the closed list for this
 * approval kind; basis permitted for that role; approver consistent with the
 * role. Legacy records without role/basis fail closed.
 */
export function validApproval(a: unknown, entryId: string, kind: 'EDITORIAL' | 'LICENSING'): boolean {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
  const o = a as Record<string, unknown>;
  if (!exactKeys(o, APPROVAL_KEYS)) return false;
  const roles: readonly string[] = kind === 'EDITORIAL' ? EDITORIAL_ROLES : LICENSING_ROLES;
  if (typeof o.role !== 'string' || !roles.includes(o.role)) return false;
  const bases = APPROVAL_BASES[o.role as keyof typeof APPROVAL_BASES] ?? [];
  return (
    typeof o.basis === 'string' &&
    bases.includes(o.basis) &&
    approverMatchesRole(o.by, o.role) &&
    isCalendarDate(o.date) &&
    o.decision === 'APPROVED' &&
    o.entryId === entryId
  );
}

/** Strict source-specific publication decision for one required source and this entry (53022). */
export function validSourceDecision(d: unknown, entryId: string, source: string): boolean {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  const o = d as Record<string, unknown>;
  if (!exactKeys(o, SOURCE_DECISION_KEYS)) return false;
  if (o.source !== source) return false;
  if (typeof o.role !== 'string' || !(LICENSING_ROLES as readonly string[]).includes(o.role)) return false;
  const bases = SOURCE_PUBLICATION_BASES[source]?.[o.role as (typeof LICENSING_ROLES)[number]] ?? [];
  return (
    typeof o.basis === 'string' &&
    bases.includes(o.basis) &&
    approverMatchesRole(o.by, o.role) &&
    isCalendarDate(o.date) &&
    o.decision === 'APPROVED' &&
    o.entryId === entryId
  );
}

/** True when the entry cites a source that needs an edition check and a separate publication clearance. */
export function requiresSourceClearance(entry: InterpretationEntry): boolean {
  return (entry.sourceIds ?? []).some((s) => CLEARANCE_REQUIRED_SOURCES.includes(s));
}

function isSynthetic(e: InterpretationEntry): boolean {
  const approvers = [e.gates?.editorialApproval, e.gates?.licensingApproval].map((a) => (a && typeof a === 'object' ? String((a as { by?: unknown }).by ?? '') : ''));
  return (
    e.synthetic !== undefined && e.synthetic !== false
      ? true
      : SYNTHETIC_MARKERS.test(String(e.id)) ||
        SYNTHETIC_MARKERS.test(String(e.contentRevision)) ||
        (e.sourceIds ?? []).some((s) => SYNTHETIC_MARKERS.test(s)) ||
        approvers.some((b) => b === 'SYNTHETIC_FIXTURE') ||
        [e.title, e.summary, ...(e.themes ?? []), ...(e.strengths ?? []), ...(e.challenges ?? [])].some((t) => String(t).includes(SYNTHETIC_TEXT_MARKER))
  );
}

/** Every reason an entry may not be published. Empty array = publishable. */
export function publicationFailures(entry: InterpretationEntry): GateFailure[] {
  const f: GateFailure[] = [];
  const e = entry;
  if (isSynthetic(e)) f.push('SYNTHETIC_FIXTURE');
  const methodTradition = traditionOfMethod(String(e.methodId));
  if (!(READING_METHOD_IDS as readonly string[]).includes(e.methodId) || methodTradition === null) f.push('METHOD_OUT_OF_SCOPE');
  const zeroAllowed = e.methodId === 'NUM_PYTHAGOREAN_VOWEL_V1';
  if (typeof e.value !== 'number' || !Number.isInteger(e.value) || e.value > 9 || e.value < (zeroAllowed ? 0 : 1)) f.push('VALUE_OUT_OF_RANGE');
  // Identity: the id must be exactly methodId:value, and the tradition must be the method's own.
  if (e.id !== `${e.methodId}:${e.value}`) f.push('IDENTITY_MISMATCH');
  if (methodTradition !== null && e.tradition !== methodTradition) f.push('TRADITION_MISMATCH');
  if ((e.libraryIssues ?? []).length > 0) f.push('LIBRARY_RECORD_INCONSISTENT');
  if (!(PUBLISHABLE_EVIDENCE as readonly string[]).includes(e.evidenceLevel)) f.push('EVIDENCE_NOT_SUPPORTED');
  const g = e.gates ?? ({} as InterpretationEntry['gates']);
  if (g.reviewStatus !== 'APPROVED') f.push('REVIEW_STATUS_NOT_APPROVED');
  if (!validApproval(g.editorialApproval, e.id, 'EDITORIAL')) f.push('EDITORIAL_APPROVAL_MISSING');
  if (!validApproval(g.licensingApproval, e.id, 'LICENSING')) f.push('LICENSING_APPROVAL_MISSING');
  // Source verification / clearance: required by the entry's sources, whatever its own flags say.
  const required = requiresSourceClearance(e) || g.sourceVerification !== 'NOT_REQUIRED' || g.publicationClearance !== 'NOT_REQUIRED';
  if (required && g.sourceVerification !== 'VERIFIED') f.push('SOURCE_VERIFICATION_PENDING');
  if (required && g.publicationClearance !== 'CLEARED') f.push('PUBLICATION_CLEARANCE_PENDING');
  // Source-specific publication decision (53022): exactly one valid decision per clearance-required
  // source the entry cites; a decision for any other source, or a malformed list, is contradictory.
  const decisions: unknown = g.sourcePublicationDecisions ?? [];
  const requiredSources = (e.sourceIds ?? []).filter((s) => CLEARANCE_REQUIRED_SOURCES.includes(s));
  if (!Array.isArray(decisions)) f.push('SOURCE_PUBLICATION_DECISION_UNEXPECTED');
  else {
    const forSource = (src: string) => decisions.filter((d) => d && typeof d === 'object' && (d as { source?: unknown }).source === src);
    if (requiredSources.some((src) => forSource(src).length !== 1 || !validSourceDecision(forSource(src)[0], e.id, src))) f.push('SOURCE_PUBLICATION_DECISION_MISSING');
    // Every element must itself be a valid decision for a source this entry requires (53022 R1): junk,
    // non-string sources or decisions for uncited sources make the list contradictory.
    if (decisions.some((d) => { const src = d && typeof d === 'object' ? (d as { source?: unknown }).source : undefined; return typeof src !== 'string' || !requiredSources.includes(src) || !validSourceDecision(d, e.id, src); })) f.push('SOURCE_PUBLICATION_DECISION_UNEXPECTED');
  }
  if ((e.openTasks ?? []).some((t) => typeof t !== 'string' || t.trim() !== '')) f.push('OPEN_TASKS');
  if (typeof e.summary !== 'string' || e.summary.trim() === '' || typeof e.title !== 'string' || e.title.trim() === '') f.push('EMPTY_CONTENT');
  // Planet labels: Indian methods only (D2), and only the Indian-table planet for this number.
  if (e.planetLabel) {
    if (methodTradition !== 'INDIAN') f.push('PLANET_LABEL_NOT_ALLOWED');
    else if (e.planetLabel !== `${INDIAN_PLANET_TABLE[e.value]} (in the Indian numerology planet table)`) f.push('PLANET_LABEL_MISMATCH');
  }
  return f;
}

export function isPublishable(entry: InterpretationEntry): boolean {
  return publicationFailures(entry).length === 0;
}
