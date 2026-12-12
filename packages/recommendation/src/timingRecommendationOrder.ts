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
 *  2. within one band, a start outside Rahu Kalam and Yamagandam
 *     (approved mitigation -- see rahuYamaStartWindow);
 *  3. commencement suitability;
 *  4. the whole-duration score;
 *  5. the earlier start.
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

/**
 * AURA-O4-I1 (approved mitigation) -- whether the candidate BEGINS inside
 * Rahu Kalam or Yamagandam: its resolved start window (caution windows
 * take precedence there) or a Rahu/Yama overlap beginning exactly at its
 * start (two caution windows can share a minute). Gulika is not included.
 * A preference only, never an exclusion: activity-specific restrictions
 * (commencement-sensitive activities are already hard-excluded from caution
 * overlaps by the whole-duration evaluation) are unchanged.
 */
export type RahuYamaStartWindow = 'RAHU_KALAM' | 'YAMA';
export function rahuYamaStartWindow(candidate: Pick<TimingCandidate, 'start'> & { metadata?: Pick<TimingCandidate['metadata'], 'windowType'>; cautionOverlaps?: TimingCandidate['cautionOverlaps'] }): RahuYamaStartWindow | undefined {
  const type = candidate.metadata?.windowType as string | undefined;
  if (type === 'RAHU_KALAM' || type === 'YAMA') return type;
  // Minute precision: overlaps are on the engine's minute axis.
  const startMinute = Math.floor(Date.parse(candidate.start) / 60000);
  const overlap = candidate.cautionOverlaps?.find((o) => ((o.windowType as string) === 'RAHU_KALAM' || (o.windowType as string) === 'YAMA') && Math.floor(Date.parse(o.overlapStart) / 60000) === startMinute);
  return overlap ? (overlap.windowType as RahuYamaStartWindow) : undefined;
}

type Orderable = Pick<TimingCandidate, 'label' | 'score' | 'auraFitScore' | 'muhurtaScore' | 'start'> & {
  metadata?: Pick<TimingCandidate['metadata'], 'windowType'>;
  cautionOverlaps?: TimingCandidate['cautionOverlaps'];
};

export function compareTimingRecommendations(a: Orderable, b: Orderable): number {
  return (
    timingLabelBand(b.label) - timingLabelBand(a.label) ||
    // Within one band, a start outside Rahu Kalam / Yamagandam comes first.
    Number(Boolean(rahuYamaStartWindow(a))) - Number(Boolean(rahuYamaStartWindow(b))) ||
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
export type TimingTopPickBasis = 'HIGHEST_RATED' | 'STRONGER_START' | 'OUTSIDE_RAHU_YAMA';
export function topPickBasis(ordered: readonly Orderable[]): TimingTopPickBasis | undefined {
  if (ordered.length < 2) return undefined;
  const [top, ...rest] = ordered;
  const higherScoredSameBand = rest.filter((other) => other.label === top.label && other.score > top.score);
  if (higherScoredSameBand.length === 0) return 'HIGHEST_RATED';
  // First ahead of a higher-scored option because that option begins in Rahu
  // Kalam / Yamagandam and this one does not; otherwise for its stronger start.
  // Only when that is the whole reason: every higher-scored same-band option starts in them.
  return !rahuYamaStartWindow(top) && higherScoredSameBand.every((other) => rahuYamaStartWindow(other)) ? 'OUTSIDE_RAHU_YAMA' : 'STRONGER_START';
}

export const STRONGER_START_TOP_PICK_NOTE = 'Ranked first for its stronger start. Options with the same rating can score higher over the whole session.';
export const OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE = 'Ranked first because it starts outside Rahu Kalam and Yamagandam. Options with the same rating can score higher over the whole session.';

/** The one note for why the first option is first, when it needs one. */
export function topPickNote(ordered: readonly Orderable[]): string | undefined {
  const basis = topPickBasis(ordered);
  return basis === 'STRONGER_START' ? STRONGER_START_TOP_PICK_NOTE : basis === 'OUTSIDE_RAHU_YAMA' ? OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE : undefined;
}

/**
 * AURA-O4-I1 (approved mitigation) -- the remaining caution, stated plainly,
 * when a recommended time still begins in Rahu Kalam or Yamagandam. The
 * shared order puts every same-rating start outside them first, so for the
 * first option none of the times found with that rating starts outside them.
 */
export function rahuYamaStartNote(candidate: Parameters<typeof rahuYamaStartWindow>[0]): string | undefined {
  const window = rahuYamaStartWindow(candidate);
  if (!window) return undefined;
  const name = window === 'RAHU_KALAM' ? 'Rahu Kalam' : 'Yamagandam';
  return `Starts during ${name}. None of the times found with this rating starts outside Rahu Kalam and Yamagandam.`;
}
