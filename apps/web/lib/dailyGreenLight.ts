/**
 * AURA-HOME-FIX-02 (D1/D2) -- Daily Guidance's personalised suggestion
 * ("green light") for today. Replaces the fixed table lookup that always
 * recommended "Heavy lifting or a hard training session" for an Abhijit
 * peak, regardless of the user, overlapping Rahu/Gulika/Yama, work hours or
 * existing plans.
 *
 * App-level glue only -- no new scoring. Every judgment is delegated:
 *   - which activities to consider, in what order:
 *       1. the user's own personal goals with occurrences still due this
 *          week (loadEligibleGoalDemand -- the same source Home's goal
 *          rhythm suggestions use), then
 *       2. the existing personalised activity ranking for today's peak
 *          window (getActivityDiscoveryCards -> evaluateActivityFit: Panchang
 *          window + personal Muhurta context, so Panchang stays a
 *          significant ranking factor), each group in that ranking's order;
 *       activities already planned today are skipped (existing plans);
 *   - how long: the user's saved activity preference, else the catalog
 *     default (the same order Ask Aura/Plan use);
 *   - whether and when: runConstrainedTimingSearch FIND over the rest of
 *     today -- exactly Find a Time's evaluation (saved availability and
 *     plans as hard constraints, work hours as a soft preference, every
 *     overlapping caution window applied by the engine);
 *   - suitability: isSuitableOpportunity (the engine's own label/conflicts).
 *
 * The first activity with a genuinely suitable opportunity today wins, with
 * that exact opportunity. If none has one, the result says so
 * (NONE_SUITABLE) -- an activity is never suggested merely because a
 * favourable window is approaching.
 */
import type { User } from './db';
import type { DailyBriefing, DailyGreenLight, DailyAssistantContext } from '../../../packages/recommendation/src/dailyAssistant';
import type { TimingSearchRequest, TimingSearchResponse } from '../../../packages/recommendation/src/timingSearch';
import { getActivityDiscoveryCards } from '../../../packages/recommendation/src/actionCards';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { getActivityDefinition } from '../../../packages/recommendation/src/activityDefinitions';
import { isSuitableOpportunity } from './constrainedTimingSearch';
import { isWorkActivity } from './volunteeredWork';

/** Bounded work: at most this many constrained searches per briefing. */
export const MAX_GREEN_LIGHT_EVALUATIONS = 4;
const DISCOVERY_POOL = 8;
const WORK_SEARCH_LIMIT = 24;

export interface DailyGreenLightDeps {
  /** Activity ids of the user's personal goals still due this week
   * (eligible today), in the goal loader's own order. */
  loadGoalActivityIds: () => Promise<string[]>;
  /** activityId -> preferred duration (minutes), from saved preferences. */
  loadPreferredDurations: () => Promise<Readonly<Record<string, number>>>;
  /** Activity ids of today's existing (non-cancelled) plans. */
  loadPlannedActivityIdsToday: () => Promise<string[]>;
  /** Find a Time's constrained evaluation for this user. */
  constrainedTimingSearch: (request: TimingSearchRequest) => Promise<TimingSearchResponse>;
  /** AURA-UX-02-I2 -- whether Aura may volunteer this activity at a time (omitted time: at any time left today).
   * Applies to recommendations only, never to the user's own goals. Absent = no restriction. */
  mayVolunteer?: (activityId: string, start?: string) => boolean;
}

export interface DailyGreenLightInput {
  briefing: Pick<DailyBriefing, 'activeWindow' | 'peakWindow'> & Partial<Pick<DailyBriefing, 'briefingState'>>;
  context: DailyAssistantContext;
}

function isKnownActivity(id: string): boolean {
  return FULL_ACTIVITY_CATALOG.some((a) => a.id === id);
}

function durationFor(activityId: string, preferred: Readonly<Record<string, number>>): number {
  const saved = preferred[activityId];
  if (typeof saved === 'number' && saved > 0) return Math.min(360, Math.max(15, Math.round(saved)));
  const catalog = FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId);
  return catalog?.defaultDurationMinutes ?? 30;
}

/** A "Plan"-only catalog activity (ceremonies, purchases, ...) is a
 * Muhurtham-style decision, never a same-day green light. */
function isEverydayActivity(activityId: string): boolean {
  const definition = getActivityDefinition(activityId);
  return definition?.experience.immediateAction !== 'PLAN';
}

export async function selectDailyGreenLight(input: DailyGreenLightInput, deps: DailyGreenLightDeps): Promise<DailyGreenLight> {
  let goalIds: string[];
  let preferred: Readonly<Record<string, number>>;
  let plannedToday: string[];
  try {
    [goalIds, preferred, plannedToday] = await Promise.all([deps.loadGoalActivityIds(), deps.loadPreferredDurations(), deps.loadPlannedActivityIdsToday()]);
  } catch {
    // Missing data is never presented as "nothing suitable".
    return { status: 'UNAVAILABLE' };
  }

  // Rank for today's peak while it is still ahead or active; once it has
  // ended, rank for the window the user is actually in now.
  const peakStillRelevant = input.briefing.briefingState !== 'COMPLETED' && Boolean(input.briefing.peakWindow.windowType);
  const rankingWindow = peakStillRelevant ? input.briefing.peakWindow.windowType! : input.briefing.activeWindow;
  const rankingDate = peakStillRelevant && input.briefing.peakWindow.startTimestamp ? new Date(input.briefing.peakWindow.startTimestamp) : input.context.now;
  const ranked = getActivityDiscoveryCards(rankingWindow, DISCOVERY_POOL + goalIds.length, input.context.personalContext, rankingDate)
    .map((card) => card.activityId)
    .filter((id): id is string => Boolean(id));
  const rankIndex = (id: string) => {
    const i = ranked.indexOf(id);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };

  const planned = new Set(plannedToday);
  const eligible = (id: string) => isKnownActivity(id) && isEverydayActivity(id) && !planned.has(id);
  const goals = [...new Set(goalIds)].filter(eligible).sort((a, b) => rankIndex(a) - rankIndex(b));
  const recommended = ranked.filter((id) => eligible(id) && !goals.includes(id) && (deps.mayVolunteer?.(id) ?? true)).slice(0, DISCOVERY_POOL);
  const queue: Array<{ activityId: string; source: 'GOAL' | 'RECOMMENDED' }> = [
    ...goals.map((activityId) => ({ activityId, source: 'GOAL' as const })),
    ...recommended.map((activityId) => ({ activityId, source: 'RECOMMENDED' as const })),
  ].slice(0, MAX_GREEN_LIGHT_EVALUATIONS);

  const evaluatedTitles: string[] = [];
  let anyEvaluated = false;
  for (const { activityId, source } of queue) {
    const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId)!;
    const durationMinutes = durationFor(activityId, preferred);
    let result: TimingSearchResponse;
    try {
      result = await deps.constrainedTimingSearch({
        mode: 'FIND',
        activityId,
        durationMinutes,
        horizon: 'TODAY',
        context: input.context,
        // Work may be limited to part of the day, so look further than the first three times for it.
        limit: source === 'RECOMMENDED' && deps.mayVolunteer && isWorkActivity(activityId) ? WORK_SEARCH_LIMIT : 3,
      });
    } catch {
      // A failed read/evaluation (e.g. the database) makes the suggestion
      // UNAVAILABLE -- it must never fail the briefing it is attached to,
      // and is never presented as "nothing suitable".
      return { status: 'UNAVAILABLE' };
    }
    if (result.unavailable) continue;
    anyEvaluated = true;
    evaluatedTitles.push(activity.title);
    const best = result.candidates.find((c) => isSuitableOpportunity(c) && Date.parse(c.start) >= input.context.now.getTime() && (source === 'GOAL' || (deps.mayVolunteer?.(activityId, c.start) ?? true)));
    if (!best) continue;
    return {
      status: 'SUGGESTED',
      activityId,
      title: activity.title,
      source,
      durationMinutes,
      opportunity: {
        start: best.start,
        end: best.end,
        label: best.label as Exclude<typeof best.label, 'CAUTION'>,
        score: best.score,
        windowType: best.metadata.windowType,
        windowLabel: best.metadata.windowLabel,
        cautionOverlaps: best.cautionOverlaps ?? [],
      },
    };
  }
  // Nothing could be evaluated at all (e.g. a genuine solar no-event, or no
  // eligible activity): never presented as "nothing suitable".
  if (!anyEvaluated) return { status: 'UNAVAILABLE' };
  return { status: 'NONE_SUITABLE', evaluatedTitles };
}
