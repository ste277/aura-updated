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
  CLEARANCE_REQUIRED_SOURCES,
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
  | 'OPEN_TASKS'
  | 'EMPTY_CONTENT'
  | 'PLANET_LABEL_NOT_ALLOWED'
  | 'PLANET_LABEL_MISMATCH';

/** Evidence levels that may be shown as an interpretation in I2. GAP and SECONDARY_ONLY never are. */
export const PUBLISHABLE_EVIDENCE = ['SOURCE_INSPECTED', 'MODERN_CONVENTION', 'AURA_POLICY'] as const;

/** Fixture markers: exact prefixes/values used by syntheticFixtures.ts, so real names containing the word are not caught. */
const SYNTHETIC_MARKERS = /^SYNTHETIC(?:$|[:_])/;
const SYNTHETIC_TEXT_MARKER = 'SYNTHETIC_NUMEROLOGY_FIXTURE';
const APPROVAL_KEYS = ['by', 'date', 'decision', 'entryId'];

/** A real Gregorian calendar date in strict YYYY-MM-DD form (no 2026-13-45, no 0000-00-00). */
export function isCalendarDate(s: unknown): boolean {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  if (y < 1900 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Strict approval schema: exactly {by, date, decision: 'APPROVED', entryId === entry.id}; no other keys. */
export function validApproval(a: unknown, entryId: string): boolean {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
  const o = a as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== APPROVAL_KEYS.length || keys.some((k, i) => k !== APPROVAL_KEYS[i])) return false;
  return (
    typeof o.by === 'string' &&
    o.by.trim() !== '' &&
    o.by !== 'SYNTHETIC_FIXTURE' &&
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
  if (!validApproval(g.editorialApproval, e.id)) f.push('EDITORIAL_APPROVAL_MISSING');
  if (!validApproval(g.licensingApproval, e.id)) f.push('LICENSING_APPROVAL_MISSING');
  // Source verification / clearance: required by the entry's sources, whatever its own flags say.
  const required = requiresSourceClearance(e) || g.sourceVerification !== 'NOT_REQUIRED' || g.publicationClearance !== 'NOT_REQUIRED';
  if (required && g.sourceVerification !== 'VERIFIED') f.push('SOURCE_VERIFICATION_PENDING');
  if (required && g.publicationClearance !== 'CLEARED') f.push('PUBLICATION_CLEARANCE_PENDING');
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
