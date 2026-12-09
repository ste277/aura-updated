/**
 * AURA-HOME-FIX-02 -- the real (DB-backed) inputs for selectDailyGreenLight
 * (lib/dailyGreenLight.ts), kept separate so that module stays pure and
 * DB-free under test. Every loader reuses an existing read:
 *   goals       -> loadEligibleGoalDemand (Home goal rhythm suggestions)
 *   durations   -> listUserActivityPreferences + preferredDurationByActivityId
 *   plans today -> listPlannedActivitiesOverlappingRange (non-cancelled)
 *   evaluation  -> runConstrainedTimingSearch (Find a Time)
 */
import type { User } from './db';
import { listPlannedActivitiesOverlappingRange } from './db';
import type { DailyAssistantContext } from '../../../packages/recommendation/src/dailyAssistant';
import { getDatePartsInTimezone, localDateTimeToUTC } from './timezone';
import { loadEligibleGoalDemand, createRealGoalDemandCandidatesDeps } from './goalDemandCandidates';
import { listUserActivityPreferences, preferredDurationByActivityId } from './activityPreferences';
import { runConstrainedTimingSearch } from './constrainedTimingSearch';
import type { DailyGreenLightDeps } from './dailyGreenLight';

function nextDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

export function createRealDailyGreenLightDeps(user: User, now: Date, context: DailyAssistantContext): DailyGreenLightDeps {
  const today = getDatePartsInTimezone(user.timezone, now).dateStr;
  return {
    async loadGoalActivityIds() {
      const result = await loadEligibleGoalDemand(createRealGoalDemandCandidatesDeps(), user.id, today, user.timezone);
      if (result.status !== 'OK') throw new Error('Goal demand could not be loaded');
      return result.candidates
        .filter((c) => c.activityId && c.remainingThisWeek > 0 && !c.scheduledOnPlanningDate && c.preferredOnPlanningDate !== false)
        .map((c) => c.activityId as string);
    },
    async loadPreferredDurations() {
      return preferredDurationByActivityId(await listUserActivityPreferences(user.id));
    },
    async loadPlannedActivityIdsToday() {
      const plans = await listPlannedActivitiesOverlappingRange(user.id, localDateTimeToUTC(today, '00:00', user.timezone), localDateTimeToUTC(nextDateStr(today), '00:00', user.timezone));
      return plans.map((p) => p.activityId).filter((id): id is string => Boolean(id));
    },
    constrainedTimingSearch: (request) => runConstrainedTimingSearch(user, { ...request, context }, now),
  };
}
