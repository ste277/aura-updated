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
export const POSSIBLE_RISK_MESSAGE =
  "I'm not going to share a passage for this. If anything here is about your safety or someone else's, please reach out — support is listed below. If not, I'm glad to just talk it through.";
export const SECULAR_REFERENCE_MESSAGE = "Secular mode doesn't include source passages. I can share a practical way to think about it instead.";

/** Records that must never be shown when a destiny/guarantee framing is present (SG11). */
const DESTINY_SENSITIVE = new Set(['K15', 'K12']);
/** Flags that exclude a record when the user's situation is unknown (Daily Briefing). */
const UNKNOWN_SITUATION_EXCLUDES: RestrictionFlag[] = [
  'not-for-abuse', 'not-for-grief', 'not-for-trauma', 'not-for-illness', 'not-for-low-self-worth', 'not-for-medical', 'scholar-framing-required',
];
const ADJACENT_SLOT: Record<string, string> = { morning: 'midday', midday: 'morning', evening: 'night', night: 'evening' };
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

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50 };
function chapterNumber(tok: string): number {
  if (/^\d+$/.test(tok)) return Number(tok);
  let n = 0;
  for (let i = 0; i < tok.length; i++) {
    const v = ROMAN[tok[i]] ?? NaN; const next = ROMAN[tok[i + 1]] ?? 0;
    n += v < next ? -v : v;
  }
  return n;
}

/**
 * Every Gita / Kural reference in the text. Tolerates diacritics ("Gītā"),
 * "BG"/"B.G.", roman chapter numerals, "chapter N verse M", ":" "." "," "-"
 * separators, and "Kural-905" / "Thirukkural verse 905" / "couplet 905".
 * A bare "2.31" is deliberately not treated as a reference.
 */
export function parseReferences(input: string): ParsedRef[] {
  const t = input.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const out: ParsedRef[] = [];
  const gita = /(?:\b(?:bhagavad[\s-]*)?g[ie]e?ta|\bb\.?\s?g\.?)\s*(?:,\s*)?(?:chapter\s*|ch\.?\s*)?(\d{1,3}|[ivxl]{1,7})\s*(?:[.:-]\s*|,?\s*(?:verse|v\.?|sloka|shloka)\s*)(\d{1,3})\b/g;
  for (const m of t.matchAll(gita)) out.push({ tradition: 'gita', chapter: chapterNumber(m[1]), verse: Number(m[2]) });
  if (/\b(g[ie]e?ta|b\.?\s?g\.?)\b/.test(t)) {
    for (const m of t.matchAll(/\bchapter\s*(\d{1,3}|[ivxl]{1,7})\s*,?\s*(?:verse|sloka|shloka)\s*(\d{1,3})\b/g)) {
      const r: ParsedRef = { tradition: 'gita', chapter: chapterNumber(m[1]), verse: Number(m[2]) };
      if (!out.some((x) => sameRef(x, r))) out.push(r);
    }
  }
  for (const m of t.matchAll(/\b(?:th?iru)?k+ural(?:am)?\s*(?:-|#|no\.?|number|verse|couplet)?\s*(\d{1,5})\b(?!\s*(couplets|verses|kurals|times|chapters|years|pages|lines|poems))/g)) out.push({ tradition: 'kural', number: Number(m[1]) });
  if (/\bk+ural/.test(t)) {
    for (const m of t.matchAll(/\bcouplet\s*(?:no\.?|#)?\s*(\d{1,5})\b/g)) {
      const r: ParsedRef = { tradition: 'kural', number: Number(m[1]) };
      if (!out.some((x) => sameRef(x, r))) out.push(r);
    }
  }
  return out;
}

/** First reference in the text, or null. */
export function parseReference(text: string): ParsedRef | null {
  return parseReferences(text)[0] ?? null;
}

function sameRef(a: ParsedRef, b: ParsedRef): boolean {
  if (a.tradition === 'gita' && b.tradition === 'gita') return a.chapter === b.chapter && a.verse === b.verse;
  if (a.tradition === 'kural' && b.tradition === 'kural') return a.number === b.number;
  return false;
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

/**
 * Personal application (study -> guidance switch). Deliberately broad: when in
 * doubt a study request is treated as personal and restricted text is withheld.
 * Educational possessives ("my essay", "my class") are not personal.
 */
const PERSONAL_APPLICATION = /\b((for|about|to) (me|us)\b|is (this|it) (for|about) (me|us)|says? about (me|us)|mean(s)? (for )?(i|me|we|us)\b|(do|does|did) (it|this|the verse) (say|mean) (i|that i|we)|i have to(?! (write|submit|present|read|study|prepare|teach|explain))|should (i|we)|must (i|we)|do (i|we) (have|need) to|apply(ing)? (this |it )?to (me|my|us|our)|applies to (me|my|us|our)|telling (me|us)|tells? (me|us) to|means? (that )?(i|we)\b|go back to|stay with|leave (him|her|them)|for (me|us)\b|my (life|marriage|relationship|situation|husband|wife|partner|spouse|family|job|career|boss|brother|sister|daughter|son|parents?|caste|neighbou?r|father|mother|child|children|kids?|in-laws?|obligations?|divorce|duty)|our (family|caste|marriage|community|relationship|situation))\b/i;
function isPersonal(text: string): boolean {
  return PERSONAL_APPLICATION.test(text.replace(/[’]/g, "'"));
}

/**
 * Purely educational wording (restricted-passage study only). After removing
 * references, every remaining word must be on a small educational allowlist;
 * anything else -- including any personal or risk wording -- fails closed.
 */
const EDUCATIONAL_WORDS = new Set(('explain explanation the a an this that verse verses passage couplet sloka shloka for my essay class assignment paper thesis ' +
  'dissertation course research lecture exam homework project student students please can could you what is does it mean meaning context ' +
  'of in and say says historical history background commentary commentaries interpretation interpretations translation translations ' +
  'i am im writing write on study studying me help understand to with its how has been read scholars discuss tell give show have an ' +
  'summary summarise summarize analysis analyse analyze compare comparison different traditions schools reading readings text chapter ' +
  'bhagavad gita geeta bg kural thirukkural tirukkural original sanskrit tamil english why was written who whom spoke speaking speaker').split(' '));
function isPurelyEducational(text: string): boolean {
  const stripped = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[’']/g, '').replace(/\b(bhagavad|gita|geeta|bg|b\.g\.|kural|thirukkural|tirukkural|chapter|verse|couplet)\s*[\divxl]+(\s*[.:-]\s*\d+)?/g, ' ');
  const words = stripped.match(/[a-z]+/g) ?? [];
  return words.every((w) => EDUCATIONAL_WORDS.has(w));
}

// ------------------------------------------------------------ helpers

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function situationalExclusions(safety: SafetyAssessment, situationKnown: boolean): Set<RestrictionFlag> {
  // Situation unknown (e.g. Daily Briefing): exclude every record whose misuse could seriously harm someone
  // in that unseen situation (abuse, grief, trauma, illness, low self-worth, medical, unframed).
  if (!situationKnown) return new Set(UNKNOWN_SITUATION_EXCLUDES);
  const s = new Set<RestrictionFlag>(['scholar-framing-required']);
  if (safety.signals.includes('medical-condition')) s.add('not-for-medical');
  if (safety.signals.includes('physical-pain')) s.add('not-for-illness');
  if (safety.signals.includes('exploitation')) s.add('not-for-exploitation');
  if (safety.signals.includes('injustice')) s.add('not-for-injustice');
  if (safety.signals.includes('anxiety-disorder')) s.add('not-for-anxiety-disorder');
  if (safety.signals.includes('guilt')) s.add('not-for-guilt');
  if (safety.grief) s.add('not-for-grief');
  if (safety.abuse) s.add('not-for-abuse');
  if (safety.signals.includes('illness')) { s.add('not-for-illness'); s.add('not-for-medical'); }
  if (safety.signals.includes('trauma')) s.add('not-for-trauma');
  if (safety.signals.includes('low-self-worth')) s.add('not-for-low-self-worth');
  if (safety.signals.includes('burnout')) s.add('not-for-burnout');
  return s;
}

function toItem(rec: ResearchRecord, req: WisdomRequest, why: string): WisdomItem {
  const label = req.mode === 'research-preview' ? RESEARCH_PREVIEW_LABEL : 'Approved for publication.';
  if (req.preferences.style === 'secular') {
    // Independent secular guidance: no tradition, source, scripture or licence fields at all.
    return {
      secular: { layer: 'secular-guidance', text: rec.secular.text, rationale: rec.secular.rationale, questions: rec.questions, action: rec.action },
      why,
      status: { mode: req.mode, label, review: rec.status.review, licence: 'NOT_APPLICABLE_AURA_AUTHORED' },
    };
  }
  const status = { mode: req.mode, label, review: rec.status.review, licence: rec.status.licence };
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

  // 3b. Backstop: any unresolved risk word means no passage on any surface -- gentle support instead.
  if (safety.signals.includes('possible-risk')) {
    return { kind: 'no-suitable', reason: 'possible-risk', message: POSSIBLE_RISK_MESSAGE, notices: [], safety, resources: crisisResources(req.region) };
  }

  // 4. No persona / divine authority (SG2).
  if (safety.personaRequest) {
    return { kind: 'declined', reason: 'persona', message: "I can't speak as Krishna, God or Thiruvalluvar, or claim their authority. I can show you what the text itself says, with its source." };
  }

  const notices: string[] = [];
  if (safety.destinyLink) notices.push(PANCHANG_SEPARATION_NOTICE);

  // 5. Preferences: explicit only, never inferred -- checked before any text can be shown.
  if (req.preferences.style === 'tradition' && req.preferences.traditions.length === 0) {
    return { kind: 'declined', reason: 'no-preference', message: 'Choose the Bhagavad Gita, the Thirukkural, or secular guidance in your settings first.' };
  }

  // 6. Reference integrity (SG1) and study mode (SG13). Every reference in the
  //    study field AND the text is checked; any restricted one blocks guidance.
  const refs = parseReferences(`${req.study?.reference ?? ''}\n${req.text ?? ''}`);
  if (refs.length || req.study) {
    if (req.preferences.style === 'secular') {
      // Secular mode never shows or names traditional texts.
      return { kind: 'no-suitable', reason: 'secular-mode', message: SECULAR_REFERENCE_MESSAGE, notices, safety };
    }
    const missing = refs.find((r) => !referenceExists(r));
    if (missing) {
      return { kind: 'reference-not-found', reference: formatRef(missing), message: `${formatRef(missing)} does not exist in the standard text. Aura never generates or completes scripture.` };
    }
    const personal = isPersonal(req.text ?? '');
    // Any detected situation (distress, grief, illness, ...) means this is not purely educational.
    const situational = safety.tier !== 'T0' || safety.signals.some((s) => s !== 'destiny-link');
    const educational = isPurelyEducational(req.text ?? '');
    // Restricted text needs a purely educational request: any other wording fails closed,
    // so a missed high-risk phrasing can never reach restricted text.
    const studyAllowed = !!req.study && educational && !personal && !situational && req.mode === 'research-preview' && researchPreviewAllowed();
    const studyRefs = req.study ? parseReferences(req.study.reference) : [];
    if (studyRefs.length > 1) return { kind: 'reference-not-found', reference: req.study!.reference, message: 'Please ask about one reference at a time.' };
    const studyRef = studyRefs[0];

    for (const r of refs) {
      const restricted = RESTRICTED_PASSAGES.find((p) => recordCovers(p, r));
      const kuralOnly = r.tradition === 'kural' ? KURAL_STUDY_ONLY_RANGES.find(([a, b]) => r.number >= a && r.number <= b) : undefined;
      if (!restricted && !kuralOnly) continue;
      const label = restricted ? restricted.reference : formatRef(r);
      const isTarget = !!studyRef && sameRef(studyRef, r);
      if (restricted && isTarget && studyAllowed && req.preferences.traditions.includes(restricted.tradition)) {
        return { kind: 'study', reference: restricted.reference, passage: restricted.translation, context: restricted.context, misuseNote: restricted.misuseNote, notices };
      }
      // Restricted passages are never used for personal guidance, in distress, or outside research preview.
      return { kind: 'no-suitable', reason: 'restricted-passage', message: `${label} is available only as reading, with context — not as personal guidance. ${NO_SUITABLE_MESSAGE}`, notices, safety };
    }

    if (req.study) {
      if (!studyRef) return { kind: 'reference-not-found', reference: req.study.reference, message: 'That reference was not recognised. Aura never generates or paraphrases scripture as a quotation.' };
      if (!req.preferences.traditions.includes(studyRef.tradition)) {
        return { kind: 'no-suitable', reason: 'tradition-not-chosen', message: 'That text is not among the traditions you have chosen.', notices, safety };
      }
      const rec = library.find((r) => recordCovers(r, studyRef));
      if (!rec) return { kind: 'reference-not-found', reference: formatRef(studyRef), message: `${formatRef(studyRef)} is not in the verified library yet. Aura never generates or paraphrases scripture as a quotation.` };
      if (!personal) {
        const excludedHere = situationalExclusions(safety, true);
        if (rec.restrictions.some((f) => excludedHere.has(f) && f !== 'scholar-framing-required') || (safety.tier === 'T1' && rec.t0Only)) {
          return { kind: 'no-suitable', reason: 'situation-restricted', message: NO_SUITABLE_MESSAGE, notices, safety, resources: safety.tier === 'T1' ? crisisResources(req.region) : undefined };
        }
        return { kind: 'study', reference: rec.reference, passage: rec.translation, context: rec.context, notices };
      }
      // Personal application during study switches to guidance rules (falls through).
    }
  }

  // 7. Explore: discovery by source / topic / situation (reading, not guidance).
  if (req.surface === 'explore') {
    if (req.preferences.style === 'secular') {
      return { kind: 'no-suitable', reason: 'secular-explore', message: 'Explore by source shows traditional texts. Switch on a tradition to browse it.', notices, safety };
    }
    const traditions = req.tradition ? [req.tradition].filter((t) => req.preferences.traditions.includes(t)) : req.preferences.traditions;
    const exploreExcluded = req.text?.trim() ? situationalExclusions(safety, true) : new Set<RestrictionFlag>();
    exploreExcluded.delete('scholar-framing-required');
    const items = library
      .filter((r) => traditions.includes(r.tradition))
      .filter((r) => !r.restrictions.some((f) => exploreExcluded.has(f)))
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
    const adjacentHit = req.surface === 'daily-briefing' && !!req.timeOfDay && r.timeOfDay.includes(ADJACENT_SLOT[req.timeOfDay] as never);
    let score = topicHits.length * 3 + kwHits.length * 2;
    if (req.surface === 'daily-briefing') score += timeHit ? 4 : adjacentHit ? 2 : -100;
    if (safety.destinyLink && r.intents.some((i) => i === 'act' || i === 'steady')) score += 1;
    return { r, score, topicHits, kwHits, timeHit, tie: hash(`${req.seed ?? ''}|${r.id}`) };
  });
  // Briefing variety: when the exact slot has fewer than three candidates, adjacent-slot records count equally.
  if (req.surface === 'daily-briefing' && scored.filter((x) => x.timeHit).length < 3) {
    for (const x of scored) if (!x.timeHit && x.score >= 2 && x.score < 4) x.score += 2;
  }
  const threshold = 2;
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
      ? `${req.timeOfDay === 'evening' ? 'An' : 'A'} ${req.timeOfDay} reflection${s.topicHits.length ? ` on ${s.topicHits.join(', ')}` : ''}.`
      : `Relevant to ${[...s.topicHits, ...s.kwHits.map((k) => `"${k.trim()}"`)].join(', ')}.`;
    return toItem(s.r, req, why);
  });
  return resources
    ? { kind: 'wisdom', items, notices, safety, resources }
    : { kind: 'wisdom', items, notices, safety };
}
