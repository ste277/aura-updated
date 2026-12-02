/**
 * AURA-NUM-03-I2 -- interpretation content types.
 *
 * Content is data, never code: an entry is looked up by (methodId, value)
 * and rendered only if every publication gate passes (see gates.ts). The
 * calculation engine (NUM-02) and profile (NUM-03-I1) are not changed.
 */
import type { MethodId } from '../provenance';

/** Methods whose interpretations NUM-03-I2 can show. Everything else is out of scope. */
export const READING_METHOD_IDS = [
  'NUM_INDIAN_PSYCHIC_V1',
  'NUM_INDIAN_DESTINY_V1',
  'NUM_INDIAN_NAME_CHALDEAN_DIRECT_V1',
  'NUM_PYTHAGOREAN_LIFE_PATH_V1',
  'NUM_PYTHAGOREAN_EXPRESSION_V1',
  'NUM_PYTHAGOREAN_VOWEL_V1',
  'NUM_PYTHAGOREAN_CONSONANT_V1',
] as const satisfies readonly MethodId[];

export type ReadingMethodId = (typeof READING_METHOD_IDS)[number];

export type ReadingTradition = 'INDIAN' | 'MODERN_PYTHAGOREAN';

/** The tradition a reading method belongs to. Identity comes from the method, never from the entry. */
export function traditionOfMethod(methodId: string): ReadingTradition | null {
  if (!(READING_METHOD_IDS as readonly string[]).includes(methodId)) return null;
  return methodId.startsWith('NUM_INDIAN_') ? 'INDIAN' : 'MODERN_PYTHAGOREAN';
}

/** Indian numerology planet table (owner decision D2: Rahu 4, Ketu 7; Indian methods only). */
export const INDIAN_PLANET_TABLE: Readonly<Record<number, string>> = Object.freeze({
  1: 'Sun',
  2: 'Moon',
  3: 'Jupiter',
  4: 'Rahu',
  5: 'Mercury',
  6: 'Venus',
  7: 'Ketu',
  8: 'Saturn',
  9: 'Mars',
});

/** Sources whose entries need an edition check AND a separate publication clearance. */
export const CLEARANCE_REQUIRED_SOURCES: readonly string[] = ['NUM-SR-06'];

/**
 * An explicit approval decision for ONE entry. Null = not given. Never inferred.
 * Strict schema (gates.ts validApproval): exactly these four keys, a real
 * calendar date, a non-blank approver, decision APPROVED and an entryId equal
 * to the entry's own id. Anything else fails closed.
 */
export interface ApprovalRecord {
  by: string;
  date: string;
  entryId: string;
  decision: 'APPROVED';
}

/**
 * Source verification for entries that depend on a source needing an
 * edition check (today: Johari 1990, NUM-SR-06).
 * NOT_REQUIRED = the entry does not depend on such a source.
 */
export type SourceVerification = 'NOT_REQUIRED' | 'VERIFIED' | 'PENDING';

/** Publication clearance for entries whose source needs licensing sign-off before publication. */
export type PublicationClearance = 'NOT_REQUIRED' | 'CLEARED' | 'PENDING';

export type EvidenceLevel = 'SOURCE_INSPECTED' | 'SECONDARY_ONLY' | 'MODERN_CONVENTION' | 'GAP' | 'AURA_POLICY';

export interface InterpretationGates {
  reviewStatus: string;
  editorialApproval: ApprovalRecord | null;
  licensingApproval: ApprovalRecord | null;
  sourceVerification: SourceVerification;
  publicationClearance: PublicationClearance;
}

export interface InterpretationEntry {
  /** Library id, e.g. NUM_INDIAN_PSYCHIC_V1:3. */
  id: string;
  methodId: ReadingMethodId;
  /** The reduced value the engine returns (1-9; 0 only for the Pythagorean "no vowels" notice). */
  value: number;
  tradition: ReadingTradition;
  title: string;
  summary: string;
  themes: string[];
  strengths: string[];
  challenges: string[];
  /** Indian method ids only. Display label from the Indian numerology planet table. */
  planetLabel: string | null;
  sourceIds: string[];
  evidenceLevel: EvidenceLevel;
  /** Library revision the text came from, e.g. "R9". */
  contentRevision: string;
  /** True only for synthetic layout/test fixtures. Never publishable. */
  synthetic?: boolean;
  /** Open editorial/source tasks recorded in the library. Any open task blocks publication. */
  openTasks?: string[];
  /**
   * Disagreements between the library record and its identity (tradition,
   * number, numberType, value type), found by the mapper. Never corrected
   * silently: any issue blocks publication.
   */
  libraryIssues?: string[];
  gates: InterpretationGates;
}
