/**
 * AURA-NUM-03-I2 -- maps entries of the C2 interpretation library (schema
 * NUM_CONTENT_V0.2, revision R9) to InterpretationEntry, keeping every gate
 * field exactly as recorded. Nothing is promoted and nothing is silently
 * corrected (53018 R1): a null approval stays null, approval records are
 * passed through for the strict gate check, a pending verification or
 * clearance stays pending, and any disagreement between the record's
 * tradition / number / numberType / value type and its method is reported as
 * a library issue, which blocks publication.
 */
import {
  CLEARANCE_REQUIRED_SOURCES,
  READING_METHOD_IDS,
  traditionOfMethod,
  type ApprovalRecord,
  type EvidenceLevel,
  type InterpretationEntry,
  type PublicationClearance,
  type ReadingMethodId,
  type SourceVerification,
  type SourcePublicationDecision,
} from './types';

export const LIBRARY_SCHEMA_VERSION = 'NUM_CONTENT_V0.2' as const;

/** The parts of a C2 library entry this mapper reads. Unknown fields are ignored. */
export interface LibraryEntry {
  id: string;
  methodId: string | null;
  value: number | string;
  number?: number | null;
  tradition?: string;
  numberType?: string;
  title: string;
  summary: string;
  themes?: string[];
  strengths?: string[];
  challenges?: string[];
  evidenceLevel: string;
  reviewStatus: string;
  editorialApproval: unknown;
  licensingApproval: unknown;
  openTasks?: string[];
  planetaryAssociation?: { system?: string; displayLabel?: string | null; userVisible?: boolean } | null;
  sourceRefs?: { sourceId: string }[];
  authorizedEditionVerification?: { status?: string; publicationClearance?: string; publicationDecisions?: unknown } | null;
}

/** Library tradition label and numberType for each reading method (R9). */
const EXPECTED: Record<ReadingMethodId, { tradition: string; numberType: string }> = {
  NUM_INDIAN_PSYCHIC_V1: { tradition: 'Indian / Chaldean', numberType: 'PSYCHIC' },
  NUM_INDIAN_DESTINY_V1: { tradition: 'Indian / Chaldean', numberType: 'DESTINY' },
  NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1: { tradition: 'Indian / Chaldean', numberType: 'NAME_CHALDEAN' },
  NUM_PYTHAGOREAN_LIFE_PATH_V1: { tradition: 'Modern Pythagorean', numberType: 'LIFE_PATH' },
  NUM_PYTHAGOREAN_EXPRESSION_V1: { tradition: 'Modern Pythagorean', numberType: 'EXPRESSION' },
  NUM_PYTHAGOREAN_VOWEL_V1: { tradition: 'Modern Pythagorean', numberType: 'VOWEL' },
  NUM_PYTHAGOREAN_CONSONANT_V1: { tradition: 'Modern Pythagorean', numberType: 'CONSONANT' },
};

/** Passed through untouched (as an object) for the strict schema check in gates.ts; anything else is "not given". */
function approval(v: unknown): ApprovalRecord | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? ({ ...(v as object) } as ApprovalRecord) : null;
}

export function sourceVerificationOf(e: LibraryEntry): SourceVerification {
  const needs = (e.sourceRefs ?? []).some((r) => CLEARANCE_REQUIRED_SOURCES.includes(r.sourceId)) || !!e.authorizedEditionVerification;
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
  const methodId = e.methodId as ReadingMethodId;
  const tradition = traditionOfMethod(methodId)!;
  const issues: string[] = [];
  let value: number;
  if (typeof e.value === 'number') value = e.value;
  else {
    issues.push(`value is a ${typeof e.value}, not a number`);
    value = Number.NaN;
  }
  const exp = EXPECTED[methodId];
  // 53018: missing identity fields fail closed, like mismatching ones.
  if (e.tradition !== exp.tradition) issues.push(`tradition "${String(e.tradition)}" does not match ${methodId}`);
  const expType = methodId === 'NUM_PYTHAGOREAN_VOWEL_V1' && value === 0 ? 'VOWEL_NONE_NOTICE' : exp.numberType;
  if (e.numberType !== expType) issues.push(`numberType "${String(e.numberType)}" does not match ${methodId}`);
  if (e.number !== value) issues.push(`number ${String(e.number)} does not match value ${String(e.value)}`);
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
    openTasks: e.openTasks ?? [],
    libraryIssues: issues,
    gates: {
      reviewStatus: e.reviewStatus,
      editorialApproval: approval(e.editorialApproval),
      licensingApproval: approval(e.licensingApproval),
      sourceVerification: sourceVerificationOf(e),
      publicationClearance: publicationClearanceOf(e),
      // Passed through untouched for the strict per-source check in gates.ts (53022); never synthesised.
      sourcePublicationDecisions: (Array.isArray(e.authorizedEditionVerification?.publicationDecisions)
        ? (e.authorizedEditionVerification!.publicationDecisions as unknown[]).map((d) => (d && typeof d === 'object' ? { ...(d as object) } : d))
        : e.authorizedEditionVerification?.publicationDecisions === undefined
          ? []
          : (e.authorizedEditionVerification.publicationDecisions as never)) as SourcePublicationDecision[],
    },
  };
}
