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
import { runTimingSearchWithDailyRhythm, keepWorkHoursPreferredOnly, isWorkHoursRuleApplicable, type TimingSearchResponseWithDailyRhythm } from './timingSearchDailyRhythm';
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

/**
 * AURA-HOME-FIX-02 (H2) -- how working hours constrain a FIND:
 *   PREFER  (default; Find a Time, Ask Aura -- searches the USER started):
 *           outside-work times first, falling back to in-work times (with a
 *           note) when a day has none -- the user still sees an option.
 *   REQUIRE (recommendations Aura VOLUNTEERS -- Best For You, Right Now, the
 *           Home timeline, Daily Guidance): the same rule without the
 *           fallback, so a personal activity is never suggested inside the
 *           user's working hours (nothing suitable is stated instead).
 */
export type WorkHoursPolicy = 'PREFER' | 'REQUIRE';
/** REQUIRE searches this many times the requested count before filtering. */
const REQUIRE_POOL_FACTOR = 4;
/** runTimingSearch's own FIND default when a request sets no limit. */
const REQUIRE_DEFAULT_LIMIT = 3;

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
  deps: ConstrainedTimingSearchDeps = realDeps,
  options: { workHours?: WorkHoursPolicy } = {}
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

  let searched: TimingSearchResponseWithDailyRhythm;
  if (options.workHours === 'REQUIRE' && searchRequest.mode === 'FIND' && isWorkHoursRuleApplicable(searchRequest.activityId, prefs)) {
    // Filter BEFORE trimming to the requested count, so preferred times that
    // rank below in-work ones are not lost: keep more of the (already
    // expanded, DR4-B) pool, keep only the work-hours-preferred candidates
    // (engine order), then trim. Only when the rule applies -- otherwise the
    // request is byte-identical to PREFER (a different limit would change
    // the engine's own diversification).
    const requested = searchRequest.limit ?? REQUIRE_DEFAULT_LIMIT;
    const wide = runTimingSearchWithDailyRhythm({ ...searchRequest, limit: Math.max(requested * REQUIRE_POOL_FACTOR, requested) }, user.timezone, prefs);
    const kept = keepWorkHoursPreferredOnly(wide.candidates, searchRequest.activityId, user.timezone, prefs).slice(0, requested);
    // Notes only for the candidates actually returned (never for a dropped in-work one).
    const keptStarts = new Set(kept.map((c) => c.start));
    const notes = Object.fromEntries(Object.entries(wide.dailyRhythmNotes ?? {}).filter(([start]) => keptStarts.has(start)));
    const { dailyRhythmNotes: _wideNotes, ...rest } = wide;
    searched = { ...rest, candidates: kept, ...(Object.keys(notes).length > 0 ? { dailyRhythmNotes: notes } : {}) };
  } else {
    searched = runTimingSearchWithDailyRhythm(searchRequest, user.timezone, prefs);
  }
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

/** One read per distinct bounds for the lifetime of the returned loader
 * (one briefing request). A failed read is not cached. */
export function memoizeConstraintLoader(load: typeof loadFindATimeConstraintInputs): typeof loadFindATimeConstraintInputs {
  const reads = new Map<string, ReturnType<typeof loadFindATimeConstraintInputs>>();
  return (user, bounds) => {
    const key = `${user.id}|${bounds.start.toISOString()}|${bounds.end.toISOString()}`;
    let read = reads.get(key);
    if (!read) {
      read = load(user, bounds);
      reads.set(key, read);
      read.catch(() => reads.delete(key));
    }
    return read;
  };
}
