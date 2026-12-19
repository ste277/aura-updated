import type { DailyAgenda } from './dailyAgenda';
import { hasWorkPriority, isWorkActivity, mayVolunteerWorkAt } from './volunteeredWork';
import { workHoursFromUser } from './homeLayout';
import { resolveDailyStoryPhase } from './dailyStory';
import { User, listSavedPeople, listDayBuilderDismissals } from './db';
import { resolveTzOffsetMinutes, getMinuteOfDayInTimezone } from './timezone';
import { buildPersonalMuhurtaContextForUser } from './natalContext';
import { natalContextForSavedPerson } from './savedPersonNatalContext';
import { DailyAssistantContext } from '../../../packages/recommendation/src/dailyAssistant';
import type { TimingSearchRequest, TimingSearchResponse } from '../../../packages/recommendation/src/timingSearch';
import { runConstrainedTimingSearch, memoizeConstraintLoader } from './constrainedTimingSearch';
import { loadFindATimeConstraintInputs } from './findATimeConstraints';
import { findEverydaySharedTiming } from '../../../packages/recommendation/src/everydayTimingFit';
import { getActivityDefinition } from '../../../packages/recommendation/src/activityDefinitions';
import {
  buildDayProfile,
  buildDailyPriorityCoverage,
  coveredIntentionGroupIds,
  selectIntentionCandidates,
  candidateFitsOpenings,
  dismissalKey,
  resolvePrioritizedIntentionGroups,
  PEOPLE_GROUP_RELATIONSHIP_TYPES,
  IntentionalDaySuggestion,
  IntentionCandidate,
  DayProfile,
  UserPriorityGroup,
  AgendaOpening,
  resolvePeopleContextTimePreference,
} from './dayBuilder';
import type { DailyIntentionGroupId } from './dailyIntentions';

/**
 * Intentional Day Builder V1 -- the I/O orchestrator behind
 * GET /api/my-day/suggestions (brief section 37/41's "route/orchestrator
 * should do I/O, domain functions should derive" split, same architecture
 * as myDayOrchestrator.ts). Owns the one bounded extra read
 * (listSavedPeople) and the calls into the EXISTING canonical timing
 * engines -- runTimingSearch()/findEverydaySharedTiming() are called
 * in-process here, never via a self-HTTP round trip, so this stays cheap
 * enough to live behind its own endpoint separate from the fast-rendering
 * GET /api/my-day (brief section 37).
 *
 * This is deliberately NOT a new timing or recommendation engine (the
 * brief's own primary directive): dayBuilder.ts decides WHAT to consider
 * and WHETHER a returned time fits the day; this function's only real job
 * is calling the two existing search entry points and discarding anything
 * that doesn't fit -- it never computes or adjusts a score or a time itself.
 */

const MAX_CANDIDATE_ATTEMPTS = 5;
/** Brief section 18/19 -- the UI only ever DISPLAYS up to 3 at once. This
 * function itself returns every candidate that resolved a real time (up to
 * MAX_CANDIDATE_ATTEMPTS), so the client has a small reserve pool for the
 * lightweight "Another idea" swap (brief section 24) without a second
 * network round trip or a second timing search. */
/** Over-fetch from the canonical engines so candidateFitsOpenings() has a
 * real pool to filter from, rather than just accepting/rejecting the
 * single best-ranked slot. Still capped small -- this is the ONLY place
 * more than a handful of candidates are ever requested, and only for the
 * few intention candidates selectIntentionCandidates() already narrowed to. */
const SEARCH_LIMIT_PER_CANDIDATE = 5;
/** Home Compactness + Flexible Day Story V1 (brief section 24/47) -- how
 * many of the already-ranked, already-openings-filtered candidates each
 * suggestion keeps for the client to choose between. The UI defaults to
 * showing 2 with an "Other times" reveal for the 3rd (brief section 24) --
 * this constant is the DATA cap, not the display default, so the UI can
 * make that presentation call without a second round trip. */
const MAX_DISPLAY_CANDIDATES = 3;
/** Brief section 25 -- "do not show uselessly similar options": a light,
 * NON-rescoring presentation filter (never adjusts score or discards the
 * higher-ranked of two candidates from a scoring standpoint -- it simply
 * skips a later, already-lower-ranked candidate that lands too close in
 * clock time to one already kept, same spirit as
 * selectDiversePlanningOptions' own spacing rule in dailyAssistant.ts,
 * applied here only because SHARED's own ranking (everydayTimingFit.ts)
 * does not reapply that engine-level spacing after re-scoring by
 * sharedScore -- see the completion report). */
const MIN_DISPLAY_CANDIDATE_SPACING_MINUTES = 45;

/**
 * Day Constructor V1 -- Intent Fidelity V1 PR G2's own single source of
 * truth for "we have no better duration information at all" -- reused
 * verbatim by `durationMinutesFor`'s own final case below AND by
 * `dayConstructorOrchestrator.ts`'s `resolveDuration` for a free-text
 * intent that never resolved a real `activityId` (so `durationMinutesFor`
 * itself, which requires one, can never be called for it). Proven by
 * this file's own existing test suite to already be a general "no
 * activity-specific signal at all" default, not one scoped to valid
 * catalog activities: `durationMinutesFor('not-a-real-catalog-activity-id')`
 * already returns this exact value today.
 */
export const GENERIC_DURATION_FALLBACK_MINUTES = 45;

/**
 * Behavior-aware Day Builder Duration V1 / Explicit Duration Preferences
 * Controls + Consumption V1 -- both `preferredDurationByActivityId` and
 * `behavioralDurationByActivityId` are OPTIONAL (every pre-existing caller
 * omits them, so each is a backward-compatible additive parameter, not a
 * breaking signature change). `preferredDurationByActivityId` is the
 * user's own EXPLICITLY SAVED duration (apps/web/lib/activityPreferences.ts)
 * -- it wins over everything else, since a user-declared statement beats
 * any inference. `behavioralDurationByActivityId` (activity-level "recently
 * typical LOGGED duration," never "preferred" or "optimal") wins over the
 * static catalog chain below it, same as before this feature. Never
 * consults family-level `typicalDurationMinutes` (merge-critical -- see
 * BehavioralActivityAffinity's own doc comment for why that would be
 * unsafe). There is no REQUEST-specific explicit duration on this path
 * today (a one-off "find me a 30-minute workout" override), so this
 * function's own precedence still stops at the stored preference -- see
 * this feature's own architecture audit for the full chain this is one
 * link of: request-specific duration > stored explicit preference >
 * behavioral activity duration > catalog default > suggested duration >
 * `GENERIC_DURATION_FALLBACK_MINUTES`.
 */
export function durationMinutesFor(
  activityId: string,
  preferredDurationByActivityId?: Readonly<Record<string, number>>,
  behavioralDurationByActivityId?: Readonly<Record<string, number>>
): number {
  const definition = getActivityDefinition(activityId);
  return (
    preferredDurationByActivityId?.[activityId] ??
    behavioralDurationByActivityId?.[activityId] ??
    definition?.experience.defaultDurationMinutes ??
    definition?.experience.suggestedDurations?.[0] ??
    GENERIC_DURATION_FALLBACK_MINUTES
  );
}

/**
 * Behavior-aware Day Builder Duration V1 -- the EXACT SAME brief-section-
 * 6/13/27/33/34 gates and intention-selection logic
 * buildIntentionalDaySuggestions itself already ran inline before its own
 * first DB read, extracted so a caller can cheaply know "is there any raw
 * Day Builder intent at all today" BEFORE fetching a behavioral profile or
 * running any timing search -- the architecture audit's own resolution to
 * the "can NO_ACTIVITY_INTENT stay zero-behavioral-query" question. Pure,
 * synchronous, no DB beyond the `agenda` the caller already fetched (the
 * SAME agenda `buildIntentionalDaySuggestions` itself needs) -- calling
 * this before deciding whether to fetch behavior adds no new query.
 *
 * Returns `dayProfile` alongside `intentionCandidates` -- `undefined` in
 * the disabled/NIGHT early-exit cases (preserving the original "nothing
 * computed at all" short-circuit exactly, brief section 6), populated
 * otherwise -- so buildIntentionalDaySuggestions (which also needs
 * `dayProfile.openings` later, but only ever reaches that point when
 * `intentionCandidates.length > 0`) never has to recompute it a second
 * time when it calls this function itself.
 */
export function discoverDayBuilderIntentionCandidates(user: User, agenda: DailyAgenda, minuteOfDay: number): { dayProfile?: DayProfile; intentionCandidates: IntentionCandidate[] } {
  // Brief section 6 -- a muted/disabled user gets nothing computed at all,
  // not just nothing rendered (never spend the search budget on a
  // suggestion the user has already said they don't want).
  if (!user.dayBuilderEnabled) return { intentionCandidates: [] };
  // Brief section 27/33/34 -- NIGHT defers entirely to Daily Reflection /
  // Tomorrow Preview, which already own "what's next" at that phase. Not
  // just hidden in the UI: nothing is computed, so there's no wasted search.
  if (resolveDailyStoryPhase(minuteOfDay) === 'NIGHT') return { intentionCandidates: [] };

  const dayProfile = buildDayProfile(agenda, minuteOfDay);
  const mutedGroups = new Set(user.dayBuilderMutedGroups as DailyIntentionGroupId[]);
  // Personalization Foundation V1 (brief section 3/6) -- ordering only,
  // computed BEFORE and entirely separately from mutedGroups above;
  // selectIntentionCandidates() applies mutedGroups' exclusion identically
  // regardless of priority, so a muted group can never be "un-muted" by
  // also being a priority (brief section 6's own explicit ordering:
  // dismissed -> muted -> priorities -> diversity -> timing engine).
  const prioritizedGroupIds = resolvePrioritizedIntentionGroups(user.dayBuilderPriorities as UserPriorityGroup[]);
  // Personalized Daily Story V2 (brief section 6) -- "diversity, not
  // exclusion": a prioritized group already COVERED today (real agenda
  // content, not inferred) is deprioritized in ordering, never excluded or
  // muted. Cheap, pure, and computed from the SAME agenda already in hand
  // -- not a second read, not a duplicated derivation (buildDailyStory's
  // own personalization uses this identical function via myDayOrchestrator.ts).
  const coverage = buildDailyPriorityCoverage(agenda, user.dayBuilderPriorities as UserPriorityGroup[]);
  const coveredGroupIds = coveredIntentionGroupIds(coverage);
  const intentionCandidates = selectIntentionCandidates(dayProfile, mutedGroups, MAX_CANDIDATE_ATTEMPTS, prioritizedGroupIds, coveredGroupIds);
  return { dayProfile, intentionCandidates };
}

/** Brief section 24/25 -- from an already-ranked candidate list, keep up to
 * `MAX_DISPLAY_CANDIDATES` that both fit an agenda opening AND aren't
 * clock-time-redundant with one already kept. Preserves the engine's own
 * ranking order (candidates[0] stays the default-selected, highest-ranked
 * slot); never reorders, rescales, or drops the top candidate to make room
 * for a "more diverse" lower one. */
function pickDiverseFittingCandidates<T extends { start: string; end: string }>(
  pool: T[],
  openings: AgendaOpening[],
  timezone: string,
  localDate: string
): T[] {
  const kept: T[] = [];
  for (const candidate of pool) {
    if (kept.length >= MAX_DISPLAY_CANDIDATES) break;
    if (!candidateFitsOpenings(candidate, openings, timezone, localDate)) continue;
    const startMinute = getMinuteOfDayInTimezone(timezone, new Date(candidate.start));
    const tooClose = kept.some((k) => Math.abs(getMinuteOfDayInTimezone(timezone, new Date(k.start)) - startMinute) < MIN_DISPLAY_CANDIDATE_SPACING_MINUTES);
    if (tooClose) continue;
    kept.push(candidate);
  }
  return kept;
}

export interface IntentionalDaySuggestionDeps {
  listSavedPeople: typeof listSavedPeople;
  listDayBuilderDismissals: typeof listDayBuilderDismissals;
  constrainedTimingSearch: (request: TimingSearchRequest) => Promise<TimingSearchResponse>;
}

export async function buildIntentionalDaySuggestions(input: {
  user: User;
  agenda: DailyAgenda;
  minuteOfDay: number;
  now: Date;
  /** Explicit Duration Preferences Controls + Consumption V1 -- OPTIONAL,
   * additive (every pre-existing caller omits it). Sourced from
   * preferredDurationByActivityId(preferences) (activityPreferences.ts),
   * fetched by the CALLER -- this function never fetches preferences
   * itself, same discipline as behavioralDurationByActivityId below. */
  preferredDurationByActivityId?: Readonly<Record<string, number>>;
  /** Behavior-aware Day Builder Duration V1 -- OPTIONAL, additive (every
   * pre-existing caller omits it). Sourced from
   * activityDurationByActivityId(profile) (behavioralAffinity.ts), fetched
   * by the CALLER -- this function never fetches behavior itself, see
   * module doc comment. */
  behavioralDurationByActivityId?: Readonly<Record<string, number>>;
  /** AURA-HOME-FIX-02 (H2) -- injectable reads/evaluation (tests only);
   * production uses the real DB reads and the shared constrained search. */
  deps?: Partial<IntentionalDaySuggestionDeps>;
  /** AURA-UX-02-I2 -- set by Home's own routes only: Home volunteers no generic work in the evening
   * (lib/volunteeredWork.ts). Absent (Ask Aura and every other caller): nothing changes. */
  volunteeredOnHome?: boolean;
}): Promise<IntentionalDaySuggestion[]> {
  const { user, agenda, minuteOfDay, now, preferredDurationByActivityId, behavioralDurationByActivityId } = input;
  const constraintDeps = { loadConstraintInputs: memoizeConstraintLoader(loadFindATimeConstraintInputs) };
  const deps: IntentionalDaySuggestionDeps = {
    listSavedPeople,
    listDayBuilderDismissals,
    // A recommendation Aura volunteers: work hours are REQUIRED, not merely preferred.
    // One availability/plans read per build, shared by every intention's search.
    constrainedTimingSearch: (request) => runConstrainedTimingSearch(user, request, now, constraintDeps, { workHours: 'REQUIRE' }),
    ...input.deps,
  };
  // AURA-UX-02-I2 -- on Home, ideas are volunteered too: a work idea is only offered at a time Home may volunteer work.
  const volunteeredTimingSearch: IntentionalDaySuggestionDeps['constrainedTimingSearch'] = async (request) => {
    const result = await deps.constrainedTimingSearch(request);
    if (!input.volunteeredOnHome || !isWorkActivity(request.activityId)) return result;
    return { ...result, candidates: result.candidates.filter((c) => mayVolunteerWorkAt(new Date(c.start), user.timezone, workHoursFromUser(user), hasWorkPriority(user.dayBuilderPriorities))) };
  };

  // Brief section 13 -- zero is a valid, successful result. Skip every
  // downstream read/search entirely rather than computing anything
  // further. Reuses discoverDayBuilderIntentionCandidates -- the EXACT
  // SAME selection logic this function used to run inline -- so there is
  // only ever one source of intention-selection truth, whether a caller
  // pre-checked raw intent (Behavior-aware Day Builder Duration V1's own
  // pre-FIND behavioral-fetch gate) or not.
  const { dayProfile, intentionCandidates } = discoverDayBuilderIntentionCandidates(user, agenda, minuteOfDay);
  if (intentionCandidates.length === 0 || !dayProfile) return [];

  const [savedPeople, dismissals] = await Promise.all([
    deps.listSavedPeople(user.id),
    deps.listDayBuilderDismissals(user.id, agenda.localDate),
  ]);
  // "Not today" (brief: dismiss support) -- a per-(activityId, personId)
  // identity, NOT a groupId mute, and bounded to TODAY's localDate only
  // (see migration 0026's own doc comment for why rollover needs no
  // cleanup). Checked per-attempt below, never at candidate SELECTION time
  // -- selectIntentionCandidates() has no person context yet, so filtering
  // there would incorrectly block a people-oriented activity's SHARED
  // resolution against a person the no-person identity was never about.
  const dismissedKeys = new Set(dismissals.map((d) => dismissalKey(d.activityId, d.personId)));

  const context: DailyAssistantContext = {
    now,
    latitude: user.latitude,
    longitude: user.longitude,
    timezone: user.timezone,
    tzOffsetMinutes: resolveTzOffsetMinutes(user.timezone, now),
    personalContext: buildPersonalMuhurtaContextForUser(user),
  };

  const suggestions: IntentionalDaySuggestion[] = [];

  for (const candidate of intentionCandidates) {
    const activityId = candidate.activity.activityId;
    if (!activityId) continue;
    const durationMinutes = durationMinutesFor(activityId, preferredDurationByActivityId, behavioralDurationByActivityId);
    // See resolvePeopleContextTimePreference's own doc comment
    // (dayBuilder.ts) -- the one activity (walk-together) whose evening-vs-
    // anytime distinction depends on which taxonomy group it was actually
    // selected from, not just its own catalog entry. Every other activity
    // relies on runTimingSearch's own catalog-default fallback
    // (timingSearch.ts) -- leaving timePreference unset here lets that
    // default apply normally.
    const timePreferenceOverride = resolvePeopleContextTimePreference(activityId, candidate.isPeopleOriented);

    let resolved: IntentionalDaySuggestion['candidate'] | null = null;

    // Brief section 9/21 -- a people-oriented suggestion only ever resolves
    // a SHARED candidate against a REAL, already-saved SavedPerson (their
    // own already-stored, already-required birth data -- never invented).
    // No SavedPerson of the right relationship type simply means no SHARED
    // attempt; it still falls through to a SOLO search below, so "Coffee /
    // tea" can still be proposed and added even with no one saved to invite.
    if (candidate.isPeopleOriented) {
      const relationshipTypes = PEOPLE_GROUP_RELATIONSHIP_TYPES[candidate.groupId] ?? [];
      const eligiblePeople = savedPeople.filter((p) => relationshipTypes.includes(p.relationshipType));
      // "Make more time for" (brief section 4) -- when more than one
      // eligible person exists for this group, prefer one the user
      // explicitly flagged. Never compatibility scoring: just WHICH
      // already-eligible person gets picked when there's a genuine choice
      // -- the person still has to independently resolve a real fitting
      // time below, same as anyone else.
      const person = eligiblePeople.find((p) => user.dayBuilderPriorityPersonIds.includes(p.id)) ?? eligiblePeople[0];
      // "Not today" against THIS exact person -- a different (undismissed)
      // person, or no person at all, remains a genuinely different
      // suggestion and is never blocked by this.
      if (person && !dismissedKeys.has(dismissalKey(activityId, person.id))) {
        // AURA-MP-1: undefined for a person without chart details -> neutral partner side.
        const partnerContext = natalContextForSavedPerson(person) ?? undefined;
        const outcome = findEverydaySharedTiming({
          activityId,
          durationMinutes,
          horizon: 'TODAY',
          limit: SEARCH_LIMIT_PER_CANDIDATE,
          context,
          partnerContext,
          ...(timePreferenceOverride ? { timePreference: timePreferenceOverride } : {}),
        });
        if (outcome.status === 'OK') {
          // candidateFitsOpenings expects {start, end} -- EverydaySharedCandidate
          // itself carries both directly (mirrors generalCandidate's own
          // start/end), so the fit check runs against the shared candidate,
          // not a nested lookup.
          const fits = pickDiverseFittingCandidates(outcome.candidates, dayProfile.openings, agenda.timezone, agenda.localDate);
          if (fits.length > 0) {
            resolved = { kind: 'SHARED', candidates: fits, person: { id: person.id, name: person.name, relationshipType: person.relationshipType } };
          }
        }
      }
    }

    // "Not today" against the no-person identity (brief: also covers a
    // non-people-oriented candidate, whose identity is always no-person).
    if (!resolved && !dismissedKeys.has(dismissalKey(activityId, ''))) {
      // AURA-HOME-FIX-02 (H2) -- the SAME constrained evaluation Find a
      // Time, Ask Aura and Daily Guidance use (lib/constrainedTimingSearch):
      // saved availability and existing plans as hard constraints, work
      // hours as the shared soft preference, every overlapping caution
      // applied by the engine. Previously the bare engine, so Best For You,
      // Right Now and the timeline could suggest a time inside a saved
      // unavailable period that Find a Time would never offer.
      const result = await volunteeredTimingSearch({
        mode: 'FIND',
        activityId,
        durationMinutes,
        horizon: 'TODAY',
        limit: SEARCH_LIMIT_PER_CANDIDATE,
        context,
        ...(timePreferenceOverride ? { timePreference: timePreferenceOverride } : {}),
      });
      const fits = pickDiverseFittingCandidates(result.candidates, dayProfile.openings, agenda.timezone, agenda.localDate);
      if (fits.length > 0) resolved = { kind: 'SOLO', candidates: fits };
    }

    // Brief section 14 -- never invent a time. No fitting candidate today
    // means this intention is silently dropped, not downgraded to a
    // name-only suggestion.
    if (!resolved) continue;

    suggestions.push({
      id: `${candidate.groupId}:${activityId}`,
      groupId: candidate.groupId,
      activityId,
      label: candidate.activity.label,
      icon: candidate.activity.icon,
      durationMinutes,
      reason: candidate.reason,
      candidate: resolved,
    });
  }

  return suggestions;
}
