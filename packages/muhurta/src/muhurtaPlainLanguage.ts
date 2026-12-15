/**
 * Plain-language projection of MuhurtaReason[] for default assistant/
 * productivity surfaces (Home, Plan cards, Ask Aura) -- AURA HOME IA V2
 * FOLLOW-UP FIXES, Finding B.
 *
 * Sibling to muhurtaReasonFormat.ts, not a replacement for it:
 * formatMuhurtaReason()/deriveLegacyMuhurtaText()/formatPersonalReasons()
 * (muhurtaReasonFormat.ts) remain byte-for-byte unchanged and are still the
 * right choice for explicit astrology/Panchang exploration surfaces
 * (Muhurtham Finder, Ask Aura's own Muhurtham search). This module is the
 * one the ticket's shared-presentation-boundary rule asks for: a single,
 * narrow, reused-everywhere function that turns the SAME structured
 * MuhurtaReason[] into copy that never names a raw Tithi/Nakshatra/Yoga/
 * Karana/Tara Bala term and never surfaces a numeric score -- only the
 * SUPPORT/CAUTION polarity shape of the evidence.
 *
 * Deliberately conservative: no per-factor branching, no activity-specific
 * wording -- a caller that wants an activity-specific opening clause (e.g.
 * "Good fit for deep work.") composes it separately from already-public,
 * already-clean data (e.g. auraFitEngine.ts's own labelText()) and appends
 * this sentence after it.
 */
import type { MuhurtaReason } from './activityOntology';

/**
 * AURA-ASK-FIX-02 (F3) -- the caller's own overall verdict for the same
 * candidate, so the sentence can never contradict the label shown beside
 * it (an "Excellent" top pick described as "not the strongest window", a
 * CAUTION described as "supportive"). Projected by each caller from its own
 * label (TimingCandidateLabel / AuraFitLabel); this module stays
 * label-vocabulary-free.
 *  - strength: STRONG (excellent / very good / best), MODERATE (good /
 *    usable / suitable), WEAK (caution / use lightly / avoid). Omitted ->
 *    polarity only, as before.
 *  - strongerOptionShown: true only when the caller is showing a stronger
 *    option beside this one (a FIND alternative, a CHECK's better nearby
 *    time). The comparative "not the strongest" clause is said only then --
 *    never claimed for a candidate nothing stronger was found for.
 */
export interface PlainReasonContext {
  strength?: 'STRONG' | 'MODERATE' | 'WEAK';
  strongerOptionShown?: boolean;
}

export function summarizeReasonsPlainly(reasons: MuhurtaReason[], context: PlainReasonContext = {}): string | undefined {
  if (reasons.length === 0) return undefined;
  const supportCount = reasons.filter((reason) => reason.polarity === 'SUPPORT').length;
  const cautionCount = reasons.filter((reason) => reason.polarity === 'CAUTION' || reason.polarity === 'BLOCK').length;
  const { strength, strongerOptionShown = false } = context;

  if (strength === 'STRONG') {
    if (cautionCount === 0) return supportCount > 0 ? 'Conditions are strongly supportive for this.' : 'Conditions are supportive for this.';
    return cautionCount === 1
      ? 'Conditions are supportive overall, with one factor to keep in mind.'
      : 'Conditions are supportive overall, with a few factors to keep in mind.';
  }
  if (strength === 'WEAK') {
    if (supportCount === 0) return 'Conditions call for caution here.';
    return 'Conditions call for caution here, even though some factors are supportive.';
  }

  if (cautionCount === 0) return 'Conditions are supportive for this.';
  if (supportCount === 0) {
    return strength === 'MODERATE' ? 'Conditions are workable here, with a bit of caution.' : 'Conditions call for a bit of caution here.';
  }
  if (supportCount > cautionCount) {
    return strongerOptionShown
      ? "Conditions are generally supportive, although this isn't the strongest window available."
      : 'Conditions are generally supportive.';
  }
  if (supportCount === cautionCount) {
    return strongerOptionShown ? 'Conditions are mixed for this -- workable, but not the strongest option.' : 'Conditions are mixed for this, but workable.';
  }
  return "Conditions call for some caution here, though it's still workable.";
}
