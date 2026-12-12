/**
 * AURA-O4-I1 -- the shared recommendation order for timing candidates, and
 * the wording that explains it. Type-only imports: safe for client
 * components (Find a Time) as well as the engine (timingSearch.ts), Ask
 * Aura, Home and the MCP tool.
 */
import type { TimingCandidate, TimingCandidateLabel } from './timingSearch';

/**
 * AURA-O4-I1 -- the shared recommendation order for timing candidates.
 *
 * A candidate carries two existing, unchanged evaluations:
 *  - whole-duration suitability: `score`/`label` (scoreContinuousBlock over
 *    every window the activity spans). This is what users are shown.
 *  - commencement suitability: how well the moment the activity BEGINS
 *    suits it (`auraFitScore` for catalog activities; the free-text
 *    fallback `muhurtaScore * 5 + 55`). The muhurta-of-commencement idea.
 *
 * Recommendations are ordered by, in turn:
 *  1. the whole-duration label band (EXCELLENT > VERY_GOOD > GOOD > USABLE >
 *     CAUTION), so a lower label is never listed above a higher one;
 *  2. commencement suitability, within one band;
 *  3. the whole-duration score;
 *  4. the earlier start.
 * Lexicographic, never a blended number: no new weight or threshold, and
 * neither `score` nor `label` is changed. Eligibility (friction blocks,
 * constraints) is decided before this order is applied.
 */
export function commencementSuitability(candidate: Pick<TimingCandidate, 'auraFitScore' | 'muhurtaScore'>): number {
  return candidate.auraFitScore ?? candidate.muhurtaScore * 5 + 55;
}

const TIMING_LABEL_BAND: Record<TimingCandidateLabel, number> = { EXCELLENT: 4, VERY_GOOD: 3, GOOD: 2, USABLE: 1, CAUTION: 0 };

/** Higher is better; CAUTION is 0. */
export function timingLabelBand(label: TimingCandidateLabel): number {
  return TIMING_LABEL_BAND[label];
}

export function compareTimingRecommendations(
  a: Pick<TimingCandidate, 'label' | 'score' | 'auraFitScore' | 'muhurtaScore' | 'start'>,
  b: Pick<TimingCandidate, 'label' | 'score' | 'auraFitScore' | 'muhurtaScore' | 'start'>
): number {
  return (
    timingLabelBand(b.label) - timingLabelBand(a.label) ||
    commencementSuitability(b) - commencementSuitability(a) ||
    b.score - a.score ||
    Date.parse(a.start) - Date.parse(b.start)
  );
}

/**
 * AURA-O4-I1 -- why the first of an ordered list is first, for explanation
 * copy. 'STRONGER_START' when it shares its label band with a shown option
 * whose whole-duration score is higher (it is first for its start moment,
 * not its score); otherwise 'HIGHEST_RATED'. Lists of fewer than two give
 * undefined.
 */
export type TimingTopPickBasis = 'HIGHEST_RATED' | 'STRONGER_START';
export function topPickBasis(ordered: readonly Pick<TimingCandidate, 'label' | 'score'>[]): TimingTopPickBasis | undefined {
  if (ordered.length < 2) return undefined;
  const [top, ...rest] = ordered;
  return rest.some((other) => other.label === top.label && other.score > top.score) ? 'STRONGER_START' : 'HIGHEST_RATED';
}

/** AURA-O4-I1 -- the one wording every surface uses when the first option
 * is first for its start rather than its whole-duration score. */
export const STRONGER_START_TOP_PICK_NOTE = 'Ranked first for its stronger start. Options with the same rating can score slightly higher over the whole session.';
