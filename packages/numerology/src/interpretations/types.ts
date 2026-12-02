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

/** A named person and date for an approval. Null = not given. Never inferred. */
export interface ApprovalRecord {
  by: string;
  date: string;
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
  gates: InterpretationGates;
}
