/**
 * AURA-NUM-03-I2 -- publication gates for interpretation content.
 *
 * Each gate is independent and enforced separately, so a missing editorial
 * approval can never be compensated by a licensing approval (or the other
 * way round). Nothing here infers an approval: a gate passes only on an
 * explicit record.
 */
import { READING_METHOD_IDS, type ApprovalRecord, type InterpretationEntry } from './types';

export type GateFailure =
  | 'SYNTHETIC_FIXTURE'
  | 'METHOD_OUT_OF_SCOPE'
  | 'VALUE_OUT_OF_RANGE'
  | 'EVIDENCE_NOT_SUPPORTED'
  | 'REVIEW_STATUS_NOT_APPROVED'
  | 'EDITORIAL_APPROVAL_MISSING'
  | 'LICENSING_APPROVAL_MISSING'
  | 'SOURCE_VERIFICATION_PENDING'
  | 'PUBLICATION_CLEARANCE_PENDING'
  | 'EMPTY_CONTENT'
  | 'PLANET_LABEL_NOT_ALLOWED';

/** Evidence levels that may be shown as an interpretation in I2. GAP and SECONDARY_ONLY never are. */
export const PUBLISHABLE_EVIDENCE = ['SOURCE_INSPECTED', 'MODERN_CONVENTION', 'AURA_POLICY'] as const;

function hasApproval(a: ApprovalRecord | null | undefined): boolean {
  return !!a && typeof a.by === 'string' && a.by.trim() !== '' && typeof a.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(a.date);
}

/** Every reason an entry may not be published. Empty array = publishable. */
export function publicationFailures(entry: InterpretationEntry): GateFailure[] {
  const f: GateFailure[] = [];
  if (entry.synthetic) f.push('SYNTHETIC_FIXTURE');
  if (!(READING_METHOD_IDS as readonly string[]).includes(entry.methodId)) f.push('METHOD_OUT_OF_SCOPE');
  const zeroAllowed = entry.methodId === 'NUM_PYTHAGOREAN_VOWEL_V1';
  if (!Number.isInteger(entry.value) || entry.value > 9 || entry.value < (zeroAllowed ? 0 : 1)) f.push('VALUE_OUT_OF_RANGE');
  if (!(PUBLISHABLE_EVIDENCE as readonly string[]).includes(entry.evidenceLevel)) f.push('EVIDENCE_NOT_SUPPORTED');
  const g = entry.gates;
  if (g.reviewStatus !== 'APPROVED') f.push('REVIEW_STATUS_NOT_APPROVED');
  if (!hasApproval(g.editorialApproval)) f.push('EDITORIAL_APPROVAL_MISSING');
  if (!hasApproval(g.licensingApproval)) f.push('LICENSING_APPROVAL_MISSING');
  if (g.sourceVerification !== 'NOT_REQUIRED' && g.sourceVerification !== 'VERIFIED') f.push('SOURCE_VERIFICATION_PENDING');
  if (g.publicationClearance !== 'NOT_REQUIRED' && g.publicationClearance !== 'CLEARED') f.push('PUBLICATION_CLEARANCE_PENDING');
  if (!entry.summary || entry.summary.trim() === '') f.push('EMPTY_CONTENT');
  // Planet labels belong to the Indian numerology table only (D2); Pythagorean entries never carry one.
  if (entry.planetLabel && entry.tradition !== 'INDIAN') f.push('PLANET_LABEL_NOT_ALLOWED');
  return f;
}

export function isPublishable(entry: InterpretationEntry): boolean {
  return publicationFailures(entry).length === 0;
}
