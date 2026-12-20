/**
 * AURA-WISDOM-04 -- shared wisdom engine (development only; no app consumer).
 */
export * from './types';
export { selectWisdom, parseReference, parseReferences, researchPreviewAllowed, SECULAR_REFERENCE_MESSAGE, POSSIBLE_RISK_MESSAGE, ENGINE_ID, PANCHANG_SEPARATION_NOTICE, NO_SUITABLE_MESSAGE, SUPPORT_MESSAGE, RESEARCH_PREVIEW_LABEL } from './engine';
export { assessSafety, crisisResources, CRISIS_RESOURCES_VERIFIED_ON } from './safety';
export { RESEARCH_RECORDS, RESTRICTED_PASSAGES, KURAL_STUDY_ONLY_RANGES, RESEARCH_LIBRARY_VERSION } from './researchLibrary';
export { readingLibrary, READING_LIBRARY_VERSION } from './reading';
export type { ReadingPassage, ReadingTheme, ReadingTranslation } from './reading';
export { APPROVED_RECORDS, PUBLICATION_REGISTER_VERSION, isPublishable, publicationFailures, requiredRoles, contentDigest } from './approvals';
export type { Approval, ApprovalRole, ApprovedRecord, GateFailure } from './approvals';
