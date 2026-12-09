/**
 * AURA-HOME-FIX-02 -- the ONE server-side "evaluate this activity for this
 * user" path. Extracted verbatim from /api/timing-search (Find a Time) so
 * Find a Time, Ask Aura and Home's Daily Guidance suggestion evaluate
 * equivalent inputs identically, by construction rather than by parallel
 * copies:
 *
 *   FIND  -> saved availability + existing active plans become the engine's
 *            own hard `searchWindow`/`excludedIntervals` (AURA-HPG5-V2-I1,
 *            lib/findATimeConstraints.ts), then
 *   all   -> runTimingSearchWithDailyRhythm (work-hours soft preference,
 *            AURA-PREF-01 / DR4-B) over runTimingSearch (the only scoring
 *            engine -- Panchang, Muhurta, personal Aura Fit).
 *
 * CHECK and COMPARE score explicit user-chosen instants and are never
 * filtered (unchanged Find a Time contract). No scoring of its own.
 */
import type { User } from './db';
import type { TimingCandidate, TimingSearchRequest } from '../../../packages/recommendation/src/timingSearch';
import { runTimingSearchWithDailyRhythm, type TimingSearchResponseWithDailyRhythm } from './timingSearchDailyRhythm';
import { isDailyRhythmConfigured, type DailyRhythmPreferencesInput } from './dailyRhythmScheduling';
import {
  buildFindATimeConstraints,
  loadFindATimeConstraintInputs,
  resolveFindATimeEmptyReason,
  resolveFindATimeLoadBounds,
  resolveFindATimeSearchDates,
  summarizeFindATimeConstraints,
  type FindATimeConstraintSummary,
  type FindATimeEmptyReason,
} from './findATimeConstraints';

export type ConstrainedTimingUser = Pick<User, 'id' | 'timezone' | 'availabilityConfigured' | 'dailyRhythmWorkStart' | 'dailyRhythmWorkEnd' | 'dailyRhythmWorkDays'>;

export type ConstrainedTimingSearchResponse = TimingSearchResponseWithDailyRhythm & {
  constraintsApplied?: FindATimeConstraintSummary & { workHours: 'CONFIGURED' | 'UNCONFIGURED' };
  emptyReason?: FindATimeEmptyReason;
};

export interface ConstrainedTimingSearchDeps {
  loadConstraintInputs: typeof loadFindATimeConstraintInputs;
}

const realDeps: ConstrainedTimingSearchDeps = { loadConstraintInputs: loadFindATimeConstraintInputs };

/** The same defaulting getDailyWorkPreferences (db.ts) applies. */
export function dailyRhythmPrefsForUser(user: ConstrainedTimingUser): DailyRhythmPreferencesInput {
  return {
    workStart: user.dailyRhythmWorkStart ?? null,
    workEnd: user.dailyRhythmWorkEnd ?? null,
    workDays: user.dailyRhythmWorkDays ?? [],
  };
}

/**
 * Mutates nothing it receives: a FIND request is copied before its own
 * optional constraint fields are filled in.
 */
export async function runConstrainedTimingSearch(
  user: ConstrainedTimingUser,
  request: TimingSearchRequest,
  now: Date,
  deps: ConstrainedTimingSearchDeps = realDeps
): Promise<ConstrainedTimingSearchResponse> {
  const prefs = dailyRhythmPrefsForUser(user);
  let searchRequest = request;
  let constraints: ReturnType<typeof buildFindATimeConstraints> | null = null;
  if (request.mode === 'FIND') {
    const dates = resolveFindATimeSearchDates(request);
    const bounds = resolveFindATimeLoadBounds(dates, user.timezone);
    if (bounds) {
      const inputs = await deps.loadConstraintInputs(user, bounds);
      constraints = buildFindATimeConstraints({ dates, timezone: user.timezone, now, availability: inputs.availability, plans: inputs.plans });
      searchRequest = {
        ...request,
        ...(constraints.searchWindow ? { searchWindow: constraints.searchWindow } : {}),
        excludedIntervals: constraints.excludedIntervals,
      };
    }
  }

  const searched = runTimingSearchWithDailyRhythm(searchRequest, user.timezone, prefs);
  if (!constraints) return searched;
  const emptyReason = !searched.unavailable ? resolveFindATimeEmptyReason(constraints, searched.candidates.length) : undefined;
  return {
    ...searched,
    constraintsApplied: { ...summarizeFindATimeConstraints(constraints), workHours: isDailyRhythmConfigured(prefs) ? ('CONFIGURED' as const) : ('UNCONFIGURED' as const) },
    ...(emptyReason ? { emptyReason } : {}),
  };
}

/**
 * Activity-specific suitability of one evaluated candidate: the engine's
 * own label and conflicts, never a second threshold. CAUTION (including a
 * commencement-sensitive activity hard-blocked by an overlapping Rahu
 * Kalam/Yamaganda/Gulika, which the engine scores below zero) is never a
 * suitable opportunity.
 */
export function isSuitableOpportunity(candidate: Pick<TimingCandidate, 'label' | 'conflicts'>): boolean {
  return candidate.label !== 'CAUTION' && !(candidate.conflicts ?? []).some((c) => c.type === 'FRICTION_WINDOW_BLOCKED');
}
