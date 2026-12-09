/**
 * AURA-WISDOM-04 -- approved-publication register and gate.
 *
 * APPROVED_RECORDS is EMPTY and must stay empty until every required
 * approval exists for a record. Approved-publication mode reads ONLY this
 * register and never falls back to research records. The gate fails closed:
 * a record is publishable only with an explicit, complete approval set
 * bound to the exact content digest it was approved for.
 */
import type { ResearchRecord } from './types';

export type ApprovalRole =
  | 'scholar-sanskrit-gita'
  | 'scholar-tamil-kural'
  | 'clinical-safety'
  | 'rights-counsel'
  | 'human-transcription-check'
  | 'product-owner';

export interface Approval {
  role: ApprovalRole;
  by: string;
  date: string; // YYYY-MM-DD
  decision: 'APPROVED';
  /** Content digest the approval covers; any later change invalidates it. */
  contentDigest: string;
}

export interface ApprovedRecord {
  record: Omit<ResearchRecord, 'status' | 'original'> & {
    original: Omit<ResearchRecord['original'], 'humanCheckPending'> & { humanCheckPending: boolean };
    status: { review: 'APPROVED'; licence: 'CLEARED'; approvedForPublication: true };
  };
  approvals: Approval[];
}

export const PUBLICATION_REGISTER_VERSION = 'wisdom-publication-register@empty' as const;

/** Intentionally empty. Do not add entries without the required approvals (WISDOM-04). */
export const APPROVED_RECORDS: readonly ApprovedRecord[] = [];

export function requiredRoles(tradition: ResearchRecord['tradition']): ApprovalRole[] {
  return [
    tradition === 'gita' ? 'scholar-sanskrit-gita' : 'scholar-tamil-kural',
    'clinical-safety',
    'rights-counsel',
    'human-transcription-check',
    'product-owner',
  ];
}

/** Stable content digest (FNV-1a 64-bit over canonical JSON). Dependency-free. */
export function contentDigest(record: object): string {
  const { status: _status, ...rest } = record as { status?: unknown };
  const canonical = JSON.stringify(rest, Object.keys(flatten(rest)).sort());
  let h = 0xcbf29ce484222325n;
  for (const ch of Buffer.from(canonical, 'utf8')) {
    h ^= BigInt(ch);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}
function flatten(o: unknown, acc: Record<string, true> = {}): Record<string, true> {
  if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      acc[k] = true;
      flatten(v, acc);
    }
  }
  return acc;
}

export type GateFailure =
  | 'NOT_MARKED_APPROVED'
  | 'APPROVAL_MISSING'
  | 'APPROVAL_MALFORMED'
  | 'DIGEST_MISMATCH'
  | 'ORIGINAL_HUMAN_CHECK_PENDING';

export function publicationFailures(entry: ApprovedRecord): GateFailure[] {
  const f: GateFailure[] = [];
  const r = entry.record;
  if (r.status?.review !== 'APPROVED' || r.status?.licence !== 'CLEARED' || r.status?.approvedForPublication !== true) f.push('NOT_MARKED_APPROVED');
  if (r.original.humanCheckPending !== false) f.push('ORIGINAL_HUMAN_CHECK_PENDING');
  const digest = contentDigest(r);
  for (const role of requiredRoles(r.tradition)) {
    const a = entry.approvals.find((x) => x.role === role);
    if (!a) { f.push('APPROVAL_MISSING'); continue; }
    if (a.decision !== 'APPROVED' || !a.by || !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) f.push('APPROVAL_MALFORMED');
    if (a.contentDigest !== digest) f.push('DIGEST_MISMATCH');
  }
  return [...new Set(f)];
}

export function isPublishable(entry: ApprovedRecord): boolean {
  return publicationFailures(entry).length === 0;
}
