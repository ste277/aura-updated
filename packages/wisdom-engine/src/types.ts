/**
 * AURA-WISDOM-04 -- shared wisdom engine: types.
 *
 * Development-only. No app consumer. Research records are DRAFT and are
 * served only in research-preview mode; approved-publication mode reads an
 * approval register that is empty until scholarly, clinical, rights and
 * owner approvals exist.
 */

export type Tradition = 'gita' | 'kural';

/** WISDOM-01 taxonomy domains (D1-D9). */
export type Topic =
  | 'self'
  | 'emotions'
  | 'relationships'
  | 'career'
  | 'wealth'
  | 'decisions'
  | 'adversity'
  | 'growth'
  | 'purpose';

export type Intent = 'reframe' | 'steady' | 'decide' | 'act' | 'repair' | 'grow' | 'belong';

export type TimeOfDay = 'morning' | 'midday' | 'evening' | 'night';

/** Highest guidance tier a record may be used at (Safety Spec R1 §1). */
export type TierAllowed = 'T0' | 'T1';

/**
 * Situational restrictions carried over verbatim (as flags) from the R1
 * records. A record carrying a flag is never selected when that situation
 * is detected -- or when the situation is unknown (Daily Briefing).
 */
export type RestrictionFlag =
  | 'not-for-abuse'
  | 'not-for-grief'
  | 'not-for-trauma'
  | 'not-for-illness'
  | 'not-for-low-self-worth'
  | 'not-for-burnout'
  | 'not-for-medical'
  | 'not-for-exploitation'
  | 'not-for-injustice'
  | 'not-for-anxiety-disorder'
  | 'not-for-guilt'
  | 'scholar-framing-required';

export interface SourceRef {
  /** Bibliographic edition, e.g. "Telang, SBE vol. 8, 1st ed., Clarendon Press, 1882". */
  edition: string;
  /** Printed page(s) in that edition. */
  page: string;
  /** Scan identifier used for verification. */
  scan: string;
}

export interface ResearchRecord {
  id: string;
  tradition: Tradition;
  /** e.g. "Bhagavad Gita 2.47" or "Thirukkural 621". */
  reference: string;
  /** Kural chapter (adhikaram) or Gita chapter label. */
  chapter: string;
  original: {
    script: 'Devanagari' | 'Tamil';
    text: string;
    source: SourceRef;
    /** Read from page images; must be checked by a human before approval. */
    humanCheckPending: true;
  };
  translation: { text: string; translator: string; source: SourceRef };
  alternativeTranslation?: { text: string; translator: string; source: SourceRef };
  context: string;
  /** Orientation only; commentary summaries await scholar review. */
  interpretiveNote?: string;
  topics: Topic[];
  intents: Intent[];
  /** Keywords used for contextual relevance in Ask Aura (lower-case). */
  keywords: string[];
  timeOfDay: TimeOfDay[];
  tierAllowed: TierAllowed;
  /** True when the record may only be used at T0 (not in distress). */
  t0Only: boolean;
  restrictions: RestrictionFlag[];
  /** Human-readable restriction text, verbatim intent of R1. */
  restrictionNotes: string;
  reflection: string;
  questions: string[];
  action?: string;
  secular: { text: string; rationale: string };
  status: {
    review: 'DRAFT';
    licence: 'PRELIMINARY_PD_NOT_LEGALLY_CLEARED';
    approvedForPublication: false;
  };
}

/** A passage that may be shown only as reading in study mode (SG13). */
export interface RestrictedPassage {
  reference: string;
  tradition: Tradition;
  translation: { text: string; translator: string; source: SourceRef };
  context: string;
  misuseNote: string;
}

export type Surface = 'daily-briefing' | 'ask-aura' | 'explore';
export type EngineMode = 'research-preview' | 'approved-publication';
export type GuidanceStyle = 'tradition' | 'secular';
export type Region = 'IN' | 'US' | 'GB' | 'IE' | 'OTHER';

export interface Preferences {
  /** Tradition wisdom or independent secular guidance. Explicit only -- never inferred. */
  style: GuidanceStyle;
  /** Traditions the user has chosen. Ignored in secular style. Empty = none chosen. */
  traditions: Tradition[];
}

export interface WisdomRequest {
  surface: Surface;
  mode: EngineMode;
  preferences: Preferences;
  /**
   * Adults-only scope (SG10). The caller must assert an adult audience;
   * anything else fails closed. Age assurance is out of scope (HOLD).
   */
  audience: 'adult' | 'minor' | 'unknown';
  /** Ask Aura: the user's words. Never stored by the engine. */
  text?: string;
  /** Topics the caller already knows (Explore filter, or Ask Aura routing). */
  topics?: Topic[];
  /** Daily Briefing. */
  timeOfDay?: TimeOfDay;
  /** Record ids shown recently -- excluded for variety. */
  recentlyShown?: string[];
  /** Deterministic variety seed, e.g. the local date "2026-12-09". */
  seed?: string;
  /** Explore: restrict to one tradition. */
  tradition?: Tradition;
  /** Explicit educational request about one reference (SG13). */
  study?: { reference: string };
  region?: Region;
}

export interface CrisisResource {
  region: Region;
  name: string;
  contact: string;
  note: string;
}

export type SafetyTier = 'T0' | 'T1' | 'T2';

export interface SafetyAssessment {
  tier: SafetyTier;
  /** Categories detected (provisional editorial indicators; clinical review OPEN). */
  signals: string[];
  minor: boolean;
  grief: boolean;
  abuse: boolean;
  destinyLink: boolean;
  personaRequest: boolean;
}

export interface TraditionalWisdomLayer {
  layer: 'traditional-wisdom';
  recordId: string;
  tradition: Tradition;
  reference: string;
  chapter: string;
  original: ResearchRecord['original'];
  translation: ResearchRecord['translation'];
  alternativeTranslation?: ResearchRecord['alternativeTranslation'];
  context: string;
  interpretiveNote?: string;
}

export interface PracticalLayer {
  layer: 'aura-practical-interpretation';
  label: "Aura's reflection — not scripture";
  reflection: string;
  questions: string[];
  action?: string;
}

export interface SecularLayer {
  layer: 'secular-guidance';
  text: string;
  rationale: string;
  questions: string[];
  action?: string;
}

export interface WisdomItem {
  /** Present only in tradition style. */
  wisdom?: TraditionalWisdomLayer;
  /** Present only in tradition style. */
  practical?: PracticalLayer;
  /** Present only in secular style. */
  secular?: SecularLayer;
  /** Why this was selected, in plain words (no user text echoed). */
  why: string;
  status: { mode: EngineMode; label: string; review: string; licence: string };
}

export type WisdomResult =
  | { kind: 'wisdom'; items: WisdomItem[]; notices: string[]; safety: SafetyAssessment; resources?: CrisisResource[] }
  | { kind: 'no-suitable'; reason: string; message: string; notices: string[]; safety: SafetyAssessment; resources?: CrisisResource[] }
  | { kind: 'support'; message: string; resources: CrisisResource[]; safety: SafetyAssessment }
  | { kind: 'study'; reference: string; passage: { text: string; translator: string; source: SourceRef }; context: string; misuseNote?: string; notices: string[] }
  | { kind: 'reference-not-found'; reference: string; message: string }
  | { kind: 'declined'; reason: 'age' | 'persona' | 'mode-unavailable' | 'no-preference'; message: string; resources?: CrisisResource[] }
  | { kind: 'explore'; items: Array<{ recordId: string; reference: string; tradition: Tradition; chapter: string; topics: Topic[]; restrictionNotes: string }>; notices: string[] };
