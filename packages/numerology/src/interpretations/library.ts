/**
 * AURA-NUM-03-I2 -- maps entries of the C2 interpretation library (schema
 * NUM_CONTENT_V0.2, revision R9) to InterpretationEntry, keeping every gate
 * field exactly as recorded. Nothing is promoted: a null approval stays null,
 * and a pending verification or clearance stays pending.
 */
import { READING_METHOD_IDS, type ApprovalRecord, type EvidenceLevel, type InterpretationEntry, type PublicationClearance, type ReadingMethodId, type SourceVerification } from './types';

/** The parts of a C2 library entry this mapper reads. Unknown fields are ignored. */
export interface LibraryEntry {
  id: string;
  methodId: string | null;
  value: number | string;
  title: string;
  summary: string;
  themes?: string[];
  strengths?: string[];
  challenges?: string[];
  evidenceLevel: string;
  reviewStatus: string;
  editorialApproval: unknown;
  licensingApproval: unknown;
  planetaryAssociation?: { system?: string; displayLabel?: string | null; userVisible?: boolean } | null;
  sourceRefs?: { sourceId: string }[];
  authorizedEditionVerification?: { status?: string; publicationClearance?: string } | null;
}

function approval(v: unknown): ApprovalRecord | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.by === 'string' && typeof o.date === 'string' ? { by: o.by, date: o.date } : null;
}

/** Sources whose entries need an edition check and a separate publication clearance. */
export const CLEARANCE_REQUIRED_SOURCES = ['NUM-SR-06'] as const;

export function sourceVerificationOf(e: LibraryEntry): SourceVerification {
  const needs = (e.sourceRefs ?? []).some((r) => (CLEARANCE_REQUIRED_SOURCES as readonly string[]).includes(r.sourceId)) || !!e.authorizedEditionVerification;
  if (!needs) return 'NOT_REQUIRED';
  const s = e.authorizedEditionVerification?.status ?? '';
  return s === 'VERIFIED_DOWNLOADED_EDITION' || s === 'VERIFIED' ? 'VERIFIED' : 'PENDING';
}

export function publicationClearanceOf(e: LibraryEntry): PublicationClearance {
  if (sourceVerificationOf(e) === 'NOT_REQUIRED') return 'NOT_REQUIRED';
  return e.authorizedEditionVerification?.publicationClearance === 'CLEARED' ? 'CLEARED' : 'PENDING';
}

/** Null when the entry is not a per-number reading entry (framings, disclosures, cycles, Lo Shu, out-of-scope methods). */
export function fromLibraryEntry(e: LibraryEntry, contentRevision: string): InterpretationEntry | null {
  if (!e.methodId || !(READING_METHOD_IDS as readonly string[]).includes(e.methodId)) return null;
  const value = typeof e.value === 'number' ? e.value : Number(e.value);
  if (!Number.isInteger(value)) return null;
  const methodId = e.methodId as ReadingMethodId;
  const tradition = methodId.startsWith('NUM_INDIAN_') ? 'INDIAN' : 'MODERN_PYTHAGOREAN';
  const pa = e.planetaryAssociation;
  const planetLabel = tradition === 'INDIAN' && pa && pa.system === 'INDIAN_NUMEROLOGY_TABLE' && pa.userVisible !== false && pa.displayLabel ? pa.displayLabel : null;
  return {
    id: e.id,
    methodId,
    value,
    tradition,
    title: e.title,
    summary: e.summary,
    themes: e.themes ?? [],
    strengths: e.strengths ?? [],
    challenges: e.challenges ?? [],
    planetLabel,
    sourceIds: Array.from(new Set((e.sourceRefs ?? []).map((r) => r.sourceId))),
    evidenceLevel: e.evidenceLevel as EvidenceLevel,
    contentRevision,
    gates: {
      reviewStatus: e.reviewStatus,
      editorialApproval: approval(e.editorialApproval),
      licensingApproval: approval(e.licensingApproval),
      sourceVerification: sourceVerificationOf(e),
      publicationClearance: publicationClearanceOf(e),
    },
  };
}
