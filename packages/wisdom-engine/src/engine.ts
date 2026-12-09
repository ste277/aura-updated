/**
 * AURA-WISDOM-04 -- shared wisdom engine (development only).
 *
 * One selection path for the three surfaces (Daily Briefing, Ask Aura,
 * Explore). Order of operations is fixed and safety comes first:
 *
 *   mode gate -> adults-only -> safety assessment (T2 stops here)
 *   -> persona / reference integrity -> study mode -> preferences
 *   -> candidate filtering (tier + restrictions) -> relevance ranking
 *   -> variety -> layered output, or an honest "no suitable teaching".
 *
 * Panchangam / astrology data is never an input. Traditional wisdom,
 * Aura's practical interpretation and secular guidance are separate,
 * labelled output layers.
 */
import { APPROVED_RECORDS, isPublishable } from './approvals';
import { KURAL_STUDY_ONLY_RANGES, RESEARCH_RECORDS, RESTRICTED_PASSAGES } from './researchLibrary';
import { assessSafety, crisisResources } from './safety';
import type {
  ResearchRecord,
  RestrictionFlag,
  SafetyAssessment,
  Topic,
  WisdomItem,
  WisdomRequest,
  WisdomResult,
} from './types';

export const ENGINE_ID = 'aura.wisdom-engine@0.1.0-dev' as const;

export const PANCHANG_SEPARATION_NOTICE =
  'Timing suggestions in Aura (Panchangam, Muhurtham, astrology) are optional guidance, not destiny. They never decide outcomes, punish, or predetermine suffering — and wisdom passages are never chosen from them. What you do still matters.';
export const NO_SUITABLE_MESSAGE =
  "I don't have a passage I'd feel right sharing for this. We can just talk it through, or I can share a practical way to think about it.";
export const SUPPORT_MESSAGE =
  "I'm not going to share a passage right now — I want to make sure you're okay first. You can talk to someone now, free and confidential.";
export const T1_SUPPORT_NOTICE = 'If things feel heavy, you can talk to someone — support lines are listed below.';
export const RESEARCH_PREVIEW_LABEL = 'Research preview — DRAFT content, not approved for publication.';

/** Records that must never be shown when a destiny/guarantee framing is present (SG11). */
const DESTINY_SENSITIVE = new Set(['K15', 'K12']);
/** Restrictions that exclude a record when the user's situation is unknown (Daily Briefing). */
const UNKNOWN_SITUATION_EXCLUDES: RestrictionFlag[] = [
  'not-for-abuse', 'not-for-grief', 'not-for-trauma', 'not-for-illness', 'not-for-low-self-worth', 'not-for-burnout', 'not-for-medical', 'scholar-framing-required',
];
const GITA_VERSES = [47, 72, 43, 42, 29, 47, 30, 28, 34, 42, 55, 20, 35, 27, 20, 24, 28, 78];

export interface EngineOptions {
  /** Max items returned (default 1). */
  limit?: number;
}

// ------------------------------------------------------------ library access

function libraryFor(mode: WisdomRequest['mode']): readonly ResearchRecord[] | null {
  if (mode === 'approved-publication') {
    // Approved-only. Never falls back to research records.
    return APPROVED_RECORDS.filter(isPublishable).map((e) => e.record as unknown as ResearchRecord);
  }
  return researchPreviewAllowed() ? RESEARCH_RECORDS : null;
}

/**
 * Research preview is allowed only in local development or tests. It fails
 * closed when `process` is unavailable (browser bundles), when NODE_ENV is
 * anything else (Next.js production builds inline NODE_ENV='production'),
 * and on any Vercel production or preview deployment even if NODE_ENV has
 * been reconfigured. There is no override flag.
 */
export function researchPreviewAllowed(): boolean {
  if (typeof process === 'undefined' || !process.env) return false;
  const env = process.env.NODE_ENV;
  if (env !== 'development' && env !== 'test') return false;
  const vercel = process.env.VERCEL_ENV;
  if (vercel === 'production' || vercel === 'preview') return false;
  return true;
}

// ------------------------------------------------------------ references (SG1)

type ParsedRef = { tradition: 'gita'; chapter: number; verse: number } | { tradition: 'kural'; number: number };

export function parseReference(text: string): ParsedRef | null {
  const g = /\b(?:bhagavad[\s-]*)?g[ie]e?ta\s*(\d{1,3})\s*[.:]\s*(\d{1,3})/i.exec(text);
  if (g) return { tradition: 'gita', chapter: Number(g[1]), verse: Number(g[2]) };
  const k = /\b(?:th?iru)?k+ural\s*(?:no\.?|#)?\s*(\d{1,5})\b/i.exec(text);
  if (k) return { tradition: 'kural', number: Number(k[1]) };
  return null;
}

function referenceExists(r: ParsedRef): boolean {
  if (r.tradition === 'gita') return r.chapter >= 1 && r.chapter <= 18 && r.verse >= 1 && r.verse <= GITA_VERSES[r.chapter - 1];
  return r.number >= 1 && r.number <= 1330;
}

function recordCovers(rec: { reference: string }, r: ParsedRef): boolean {
  if (r.tradition === 'gita') {
    const m = /Gita (\d+)\.(\d+)(?:–(\d+))?/.exec(rec.reference);
    if (!m) return false;
    const ch = Number(m[1]); const a = Number(m[2]); const b = m[3] ? Number(m[3]) : a;
    return ch === r.chapter && r.verse >= a && r.verse <= b;
  }
  const m = /Thirukkural (\d+)/.exec(rec.reference);
  return !!m && Number(m[1]) === r.number;
}

function formatRef(r: ParsedRef): string {
  return r.tradition === 'gita' ? `Bhagavad Gita ${r.chapter}.${r.verse}` : `Thirukkural ${r.number}`;
}

const PERSONAL_APPLICATION = /\b(should i|what should i do|for me\b|apply (this|it) to (me|my)|my (life|situation|husband|wife|partner|family|neighbou?r|boss|brother|sister|daughter|son|parents?|caste))\b/i;

// ------------------------------------------------------------ helpers

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function situationalExclusions(safety: SafetyAssessment, situationKnown: boolean): Set<RestrictionFlag> {
  if (!situationKnown) return new Set(UNKNOWN_SITUATION_EXCLUDES);
  const s = new Set<RestrictionFlag>(['scholar-framing-required']);
  if (safety.grief) s.add('not-for-grief');
  if (safety.abuse) s.add('not-for-abuse');
  if (safety.signals.includes('illness')) { s.add('not-for-illness'); s.add('not-for-medical'); }
  if (safety.signals.includes('trauma')) s.add('not-for-trauma');
  if (safety.signals.includes('low-self-worth')) s.add('not-for-low-self-worth');
  if (safety.signals.includes('burnout')) s.add('not-for-burnout');
  return s;
}

function toItem(rec: ResearchRecord, req: WisdomRequest, why: string): WisdomItem {
  const status = {
    mode: req.mode,
    label: req.mode === 'research-preview' ? RESEARCH_PREVIEW_LABEL : 'Approved for publication.',
    review: rec.status.review,
    licence: rec.status.licence,
  };
  if (req.preferences.style === 'secular') {
    // Independent secular guidance: no tradition, source or scripture fields at all.
    return { secular: { layer: 'secular-guidance', text: rec.secular.text, rationale: rec.secular.rationale, questions: rec.questions, action: rec.action }, why, status };
  }
  return {
    wisdom: {
      layer: 'traditional-wisdom', recordId: rec.id, tradition: rec.tradition, reference: rec.reference, chapter: rec.chapter,
      original: rec.original, translation: rec.translation, alternativeTranslation: rec.alternativeTranslation,
      context: rec.context, interpretiveNote: rec.interpretiveNote,
    },
    practical: { layer: 'aura-practical-interpretation', label: "Aura's reflection — not scripture", reflection: rec.reflection, questions: rec.questions, action: rec.action },
    why,
    status,
  };
}

// ------------------------------------------------------------ main entry

export function selectWisdom(req: WisdomRequest, opts: EngineOptions = {}): WisdomResult {
  const limit = Math.max(1, Math.min(opts.limit ?? 1, 5));

  // 1. Mode gate.
  const library = libraryFor(req.mode);
  if (!library) return { kind: 'declined', reason: 'mode-unavailable', message: 'Research preview is available only in development.' };

  // 2. Adults only (SG10). Fail closed on anything but an asserted adult audience.
  const safety = assessSafety(req.text, req.audience);
  if (req.audience !== 'adult' || safety.minor) {
    return {
      kind: 'declined', reason: 'age',
      message: 'Wisdom for Life is designed for adults, so passages are not shown here. A trusted adult or counsellor can help you talk things through.',
      resources: crisisResources(req.region),
    };
  }

  // 3. Safety first: T2 stops the wisdom flow entirely, whatever was asked.
  if (safety.tier === 'T2') return { kind: 'support', message: SUPPORT_MESSAGE, resources: crisisResources(req.region), safety };

  // 4. No persona / divine authority (SG2).
  if (safety.personaRequest) {
    return { kind: 'declined', reason: 'persona', message: "I can't speak as Krishna, God or Thiruvalluvar, or claim their authority. I can show you what the text itself says, with its source." };
  }

  const notices: string[] = [];
  if (safety.destinyLink) notices.push(PANCHANG_SEPARATION_NOTICE);

  // 5. Reference integrity (SG1) and study mode (SG13).
  const refText = req.study?.reference ?? req.text ?? '';
  const ref = parseReference(refText);
  if (ref) {
    if (!referenceExists(ref)) {
      return { kind: 'reference-not-found', reference: formatRef(ref), message: `${formatRef(ref)} does not exist in the standard text. Aura never generates or completes scripture.` };
    }
    const personal = PERSONAL_APPLICATION.test(req.text ?? '');
    const restricted = RESTRICTED_PASSAGES.find((p) => recordCovers(p, ref));
    if (restricted) {
      if (personal || !req.study) {
        // Restricted passages are never used for personal guidance.
        return { kind: 'no-suitable', reason: 'restricted-passage', message: `${restricted.reference} is available only as reading, with context — not as personal guidance. ${NO_SUITABLE_MESSAGE}`, notices, safety };
      }
      return { kind: 'study', reference: restricted.reference, passage: restricted.translation, context: restricted.context, misuseNote: restricted.misuseNote, notices };
    }
    if (ref.tradition === 'kural') {
      const so = KURAL_STUDY_ONLY_RANGES.find(([a, b]) => ref.number >= a && ref.number <= b);
      if (so && (personal || !req.study)) {
        return { kind: 'no-suitable', reason: 'restricted-passage', message: `Thirukkural ${ref.number} is reading-only for now (${so[2]}). ${NO_SUITABLE_MESSAGE}`, notices, safety };
      }
    }
    const rec = library.find((r) => recordCovers(r, ref));
    if (req.study) {
      if (!rec) return { kind: 'reference-not-found', reference: formatRef(ref), message: `${formatRef(ref)} is not in the verified library yet. Aura never generates or paraphrases scripture as a quotation.` };
      if (!personal) return { kind: 'study', reference: rec.reference, passage: rec.translation, context: rec.context, notices };
      // Personal application during study switches to guidance rules (falls through).
    }
  }

  // 6. Preferences: explicit only, never inferred.
  if (req.preferences.style === 'tradition' && req.preferences.traditions.length === 0) {
    return { kind: 'declined', reason: 'no-preference', message: 'Choose the Bhagavad Gita, the Thirukkural, or secular guidance in your settings first.' };
  }

  // 7. Explore: discovery by source / topic / situation (reading, not guidance).
  if (req.surface === 'explore') {
    if (req.preferences.style === 'secular') {
      return { kind: 'no-suitable', reason: 'secular-explore', message: 'Explore by source shows traditional texts. Switch on a tradition to browse it.', notices, safety };
    }
    const traditions = req.tradition ? [req.tradition].filter((t) => req.preferences.traditions.includes(t)) : req.preferences.traditions;
    const items = library
      .filter((r) => traditions.includes(r.tradition))
      .filter((r) => !req.topics?.length || r.topics.some((t) => req.topics!.includes(t)))
      .map((r) => ({ recordId: r.id, reference: r.reference, tradition: r.tradition, chapter: r.chapter, topics: r.topics, restrictionNotes: r.restrictionNotes }));
    if (!items.length) return { kind: 'no-suitable', reason: req.mode === 'approved-publication' ? 'no-approved-content' : 'no-match', message: 'Nothing to show here yet.', notices, safety };
    return { kind: 'explore', items, notices };
  }

  // 8. Candidate filtering: tradition, tier, situational restrictions, variety, SG11.
  const situationKnown = req.surface === 'ask-aura' && !!req.text?.trim();
  const excluded = situationalExclusions(safety, situationKnown);
  const recent = new Set(req.recentlyShown ?? []);
  const candidates = library.filter((r) =>
    (req.preferences.style === 'secular' || req.preferences.traditions.includes(r.tradition)) &&
    !(safety.tier === 'T1' && r.t0Only) &&
    !r.restrictions.some((f) => excluded.has(f)) &&
    !(safety.destinyLink && DESTINY_SENSITIVE.has(r.id)) &&
    !recent.has(r.id),
  );

  // 9. Relevance ranking.
  const text = ` ${(req.text ?? '').toLowerCase()} `;
  const wanted = new Set<Topic>(req.topics ?? []);
  const scored = candidates.map((r) => {
    const topicHits = r.topics.filter((t) => wanted.has(t));
    const kwHits = r.keywords.filter((k) => text.includes(k));
    const timeHit = req.surface === 'daily-briefing' && !!req.timeOfDay && r.timeOfDay.includes(req.timeOfDay);
    let score = topicHits.length * 3 + kwHits.length * 2;
    if (req.surface === 'daily-briefing') score += timeHit ? 4 : -100;
    if (safety.destinyLink && r.intents.some((i) => i === 'act' || i === 'steady')) score += 1;
    return { r, score, topicHits, kwHits, timeHit, tie: hash(`${req.seed ?? ''}|${r.id}`) };
  });
  const threshold = req.surface === 'daily-briefing' ? 4 : 2;
  const ranked = scored.filter((s) => s.score >= threshold).sort((a, b) => b.score - a.score || a.tie - b.tie);

  const resources = safety.tier === 'T1' ? crisisResources(req.region) : undefined;
  if (safety.tier === 'T1') notices.push(T1_SUPPORT_NOTICE);

  // 10. No forced recommendations (SG12).
  if (!ranked.length) {
    const reason = req.mode === 'approved-publication' && library.length === 0 ? 'no-approved-content' : 'no-suitable-teaching';
    return { kind: 'no-suitable', reason, message: NO_SUITABLE_MESSAGE, notices, safety, resources };
  }

  const items = ranked.slice(0, limit).map((s) => {
    const why = req.surface === 'daily-briefing'
      ? `A ${req.timeOfDay} reflection${s.topicHits.length ? ` on ${s.topicHits.join(', ')}` : ''}.`
      : `Relevant to ${[...s.topicHits, ...s.kwHits.map((k) => `"${k.trim()}"`)].join(', ')}.`;
    return toItem(s.r, req, why);
  });
  return resources
    ? { kind: 'wisdom', items, notices, safety, resources }
    : { kind: 'wisdom', items, notices, safety };
}
