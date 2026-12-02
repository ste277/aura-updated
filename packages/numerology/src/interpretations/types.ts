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

/**
 * Approval roles (53022, owner-led governance, Palmistry precedent). Closed
 * lists. Owner roles record Product Owner decisions; the other roles exist
 * so that an independent scholarly review or professional legal clearance,
 * if obtained later, is recorded as what it is. Owner risk acceptance is
 * never professional legal clearance, and vice versa.
 */
export const EDITORIAL_ROLES = ['PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', 'INDEPENDENT_SCHOLARLY_REVIEW'] as const;
export const LICENSING_ROLES = ['PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE', 'PROFESSIONAL_LEGAL_CLEARANCE'] as const;
export type EditorialRole = (typeof EDITORIAL_ROLES)[number];
export type LicensingRole = (typeof LICENSING_ROLES)[number];
export type ApprovalRole = EditorialRole | LicensingRole;

/** Roles held by the Product Owner. Any other role must be held by someone else. */
export const PRODUCT_OWNER_ROLES: readonly ApprovalRole[] = ['PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW', 'PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE'];
/** The only approver value allowed for Product Owner roles (a role title, not a personal identity). */
export const PRODUCT_OWNER_APPROVER = 'Product Owner';

/** Permitted decision bases for each role (closed). */
export const APPROVAL_BASES: Readonly<Record<ApprovalRole, readonly string[]>> = Object.freeze({
  PRODUCT_OWNER_EDITORIAL_AND_CULTURAL_REVIEW: ['NUM_C3_D1_OWNER_EDITORIAL_APPROVAL'],
  INDEPENDENT_SCHOLARLY_REVIEW: ['INDEPENDENT_SCHOLARLY_REVIEW_REPORT'],
  PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE: ['NUM_C3_D2_OWNER_LICENSING_RISK_ACCEPTANCE'],
  PROFESSIONAL_LEGAL_CLEARANCE: ['PROFESSIONAL_LEGAL_OPINION'],
});

/** Sources whose entries need an edition check AND a separate, source-specific publication decision. */
export const CLEARANCE_REQUIRED_SOURCES: readonly string[] = ['NUM-SR-06'];

/** Permitted bases for a source-specific publication decision, per source and role (closed). */
export const SOURCE_PUBLICATION_BASES: Readonly<Record<string, Readonly<Partial<Record<LicensingRole, readonly string[]>>>>> = Object.freeze({
  'NUM-SR-06': {
    PRODUCT_OWNER_LICENSING_RISK_ACCEPTANCE: ['NUM_C3_D2J_JOHARI_RISK_ACCEPTANCE_LJ1_LJ2'],
    PROFESSIONAL_LEGAL_CLEARANCE: ['PROFESSIONAL_LEGAL_OPINION'],
  },
});

/**
 * An explicit approval decision for ONE entry. Null = not given. Never inferred.
 * Strict schema (gates.ts validApproval): exactly these six keys, a real
 * calendar date, decision APPROVED, an entryId equal to the entry's own id, a
 * role from the closed list for that approval kind, a basis permitted for that
 * role, and an approver consistent with the role. Anything else fails closed,
 * including legacy four-key records.
 */
export interface ApprovalRecord {
  by: string;
  date: string;
  entryId: string;
  decision: 'APPROVED';
  role: ApprovalRole;
  basis: string;
}

/**
 * A source-specific publication decision (e.g. Johari, NUM-SR-06): required,
 * in addition to editorial and licensing approval, for every entry citing a
 * source in CLEARANCE_REQUIRED_SOURCES. Exactly these seven keys.
 */
export interface SourcePublicationDecision {
  source: string;
  by: string;
  date: string;
  entryId: string;
  decision: 'APPROVED';
  role: LicensingRole;
  basis: string;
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
  /** One decision per clearance-required source the entry cites (53022). Empty when none is required. */
  sourcePublicationDecisions?: SourcePublicationDecision[];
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
