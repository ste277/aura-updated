/**
 * Reusable ranked timing-search engine: FIND ("when should I do this?"),
 * CHECK ("how good is this specific time?"), and COMPARE ("which of these
 * times is better?") all share ONE canonical slot evaluator
 * (evaluateTimingCandidate) and the same candidate-generation / scoring /
 * diversity primitives the existing planner (dailyAssistant.ts) already
 * uses -- exported from there for this purpose rather than re-implemented
 * here. See the PR completion report for the full inspection notes.
 *
 * Deliberately NOT wired into apps/web/app/api/daily-assistant/slot-task:
 * that route, recommendTaskSlot(), and findOptimalTaskTimes() are untouched
 * by this file (only a handful of their internal helpers gained `export` or
 * were extracted verbatim, see dailyAssistant.ts) and keep producing byte-
 * identical output. This is intentionally a new domain-layer module sitting
 * ALONGSIDE the legacy planner, sharing its core primitives rather than
 * being layered underneath it in this PR -- see "legacy slot-task
 * compatibility strategy" in the completion report for why, and what a
 * follow-up PR that actually re-routes the route would look like.
 */

import type { SolarWindowType } from '../../panchang/src/windows';
import { describeCautionOverlaps, type CautionOverlapCoverage } from '../../panchang/src/windowOverlap';
import type { MuhurtaReason } from '../../muhurta/src/activityOntology';
import type { ActionPhase } from '../../muhurta/src/actionPhase';
import { SolarNoEventError } from '../../astronomy/src/errors';
import {
  DailyAssistantContext,
  PlanningHorizon,
  SlotCandidate,
  TaskProfile,
  buildDateOffsets,
  buildSlotCandidates,
  classifyTask,
  computeAssistantWindows,
  evaluateCandidateMuhurta,
  formatMinute,
  formatWindowLabel,
  localDateForContext,
  localInstantForMinute,
  matchesTimePreference,
  normalizeTaskTitle,
  profileFromActivity,
  resolveHorizonDayOffsets,
  resolveOverlappingCandidate,
  scoreCandidate,
  scoreContinuousBlock,
  selectDailyBestPlanningOptions,
  selectDiversePlanningOptions,
} from './dailyAssistant';
import { evaluateActivityFit } from './auraFitEngine';
import { FULL_ACTIVITY_CATALOG } from './personalizedTasks';
import { getActivityDefinition } from './activityDefinitions';
import { commencementSuitability, compareTimingRecommendations } from './timingRecommendationOrder';

// AURA-O4-I1 -- the shared recommendation order lives in its own
// dependency-free module so client components can use it too.
export { commencementSuitability, compareTimingRecommendations, timingLabelBand, topPickBasis, topPickNote, rahuYamaStartWindow, rahuYamaStartNote, STRONGER_START_TOP_PICK_NOTE, OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE, type TimingTopPickBasis } from './timingRecommendationOrder';

export type TimingSearchMode = 'FIND' | 'CHECK' | 'COMPARE';

/** 'ANY' maps onto dailyAssistant.ts's existing 'ANYTIME'; see
 * mapTimingTimePreference() and the "time-of-day boundaries" note in the
 * completion report for where NIGHT's range differs from the brief's sketch. */
export type TimingTimePreference = 'ANY' | 'MORNING' | 'AFTERNOON' | 'EVENING' | 'NIGHT';

export interface TimingSearchDateRange {
  /** Local calendar date, 'YYYY-MM-DD'. */
  start: string;
  end: string;
}

export interface TimingSearchRequest {
  mode: TimingSearchMode;

  /** Known catalog activity (see personalizedTasks.ts / activityDefinitions.ts).
   * Takes precedence over taskTitle when both are given. */
  activityId?: string;
  /** Free text; resolved via the exact same catalog-alias-then-regex-fallback
   * flow classifyTask() already uses, so this PR cannot regress the ontology
   * ordering established in the previous PR. */
  taskTitle?: string;

  durationMinutes: number;

  /** Explicit range (FIND only). Takes precedence over `horizon` when both
   * are given. */
  dateRange?: TimingSearchDateRange;
  /** Legacy-horizon adapter (FIND only) -- converted to day offsets via
   * dailyAssistant.ts's resolveHorizonDayOffsets(), the exact function
   * findOptimalTaskTimes() itself uses. */
  horizon?: PlanningHorizon;
  customStartDate?: string;
  customEndDate?: string;

  timePreference?: TimingTimePreference;

  /** Location/timezone/personal-Muhurta-context fields the existing engine
   * requires -- reusing DailyAssistantContext as-is rather than duplicating
   * its shape (per the brief's "adapt to the existing architecture" note). */
  context: DailyAssistantContext;

  /** FIND only. Default 3. */
  limit?: number;

  /**
   * FIND only, optional. Construction-Window-Aware Timing Search V1 --
   * when supplied, a candidate is only generated/ranked/diversified if its
   * own `[start, start + durationMinutes)` interval lies ENTIRELY inside
   * `[searchWindow.start, searchWindow.end)` (same half-open convention
   * `isWithinWindow`/`ConstructionWindow` already use, apps/web/lib/
   * dayConstructor.ts). Applied BEFORE ranking/diversification/`limit`
   * (this is the entire point -- see this field's own completion report
   * section "why filter before, not after"), so a narrow caller-supplied
   * window can never have its own in-bounds candidates crowded out by a
   * higher-scoring but useless out-of-bounds one that happened to win the
   * day-wide top-N cut.
   *
   * Absolute instants, not a local-minute-of-day range, so this is
   * unambiguous across any timezone/DST edge without this file having to
   * re-derive one -- the SAME representation `ConstructionWindow.start`/
   * `.end` already use, so a caller with one already in hand (e.g. Day
   * Constructor's own orchestrator) passes it straight through with zero
   * conversion.
   *
   * Intentionally scoped to a SINGLE absolute interval, not a list of
   * disjoint ones: this field expresses the OUTER span a caller could
   * possibly use (earliest start to latest end across every configured
   * period) -- exactly what `normalizeUsableWindowsToConstructionWindow`
   * (availabilityContext.ts) already produces as `ConstructionWindow.
   * start`/`.end`. It never by itself expresses "unavailable gaps WITHIN
   * that span" (a day with disjoint availability, e.g. two separate
   * periods, or an existing blocking commitment) -- see
   * `excludedIntervals` (below) for that, added by this same ticket's own
   * correctness amendment after review found this field alone was
   * insufficient: `selectDiversePlanningOptions`'s own fallback pass (no
   * spacing guarantee) can still let every one of a narrow result set
   * cluster inside a caller-known-unusable gap, silently starving
   * `constructDay` of the genuinely feasible candidates that exist
   * elsewhere in the outer span.
   *
   * Every existing caller omits this field and is completely unaffected:
   * no filter runs, full-day generation/ranking/limit behavior is
   * byte-identical to before this field existed.
   */
  searchWindow?: { start: Date; end: Date };

  /**
   * FIND only, optional. Construction-Window-Aware Timing Search V1 --
   * correctness amendment (PR #146 review). Zero or more sub-intervals,
   * WITHIN `searchWindow` (when both are supplied), that the caller
   * already knows are unusable BEFORE candidate search even runs -- e.g.
   * the gap between two disjoint configured availability periods, or an
   * existing committed Plan/commitment. A candidate is excluded if its
   * own `[start, start + durationMinutes)` interval OVERLAPS any entry
   * here, using the exact same half-open overlap formula the rest of this
   * repository's interval logic already uses (`aStart < bEnd && bStart <
   * aEnd` -- dayCapacity.ts's own `intervalsOverlap`, reproduced here
   * rather than imported to avoid a cross-package dependency this file
   * has never had): a candidate that merely STARTS in usable time but
   * whose own required duration would extend into an excluded interval
   * is still excluded (checked against the full candidate span, never
   * just its start instant) -- and a candidate that ends EXACTLY where an
   * excluded interval begins (or begins exactly where one ends) is NOT
   * excluded (adjacency is legal, same convention as `isWithinWindow`).
   *
   * Applied in the SAME place, and for the SAME reason, as
   * `searchWindow`: before the expensive Panchang/Muhurta evaluation and
   * before ranking/diversification/`limit`, so a narrow known-unusable
   * gap can never consume the caller's entire truncated result the way it
   * could before this field existed.
   *
   * Deliberately narrow in what it may represent (see the caller-side
   * doc comment on `dayConstructorOrchestrator.ts`'s own construction of
   * this list for the full audit): only time already known unusable
   * BEFORE this specific search call runs. A conflict with an item
   * `constructDay` itself proposes LATER, during its own greedy placement
   * across multiple intents in the same run, can never be expressed here
   * -- that remains, unavoidably and correctly, `constructDay`'s own
   * `CONFLICTS_WITH_PROPOSED_ITEM` gate's job, since no per-intent search
   * call can know what a later intent in the same batch will claim.
   *
   * Every existing caller omits this field and is completely unaffected.
   */
  excludedIntervals?: { start: Date; end: Date }[];

  /** CHECK only: exact ISO instant to evaluate. */
  candidateStart?: string;
  /** CHECK only: how far (minutes, each direction, same local day) to look
   * for a better alternative. Default 180. Set 0 to disable the search. */
  checkNearbyWindowMinutes?: number;

  /** COMPARE only: 2+ ISO instants to evaluate and rank. */
  candidateStarts?: string[];
}

export type TimingCandidateLabel = 'EXCELLENT' | 'VERY_GOOD' | 'GOOD' | 'USABLE' | 'CAUTION';

/** AURA-ASK-FIX-02 (F3) -- the candidate's own label as the plain-language
 * summary's verdict (muhurtaPlainLanguage.ts PlainReasonContext). */
export function timingLabelStrength(label: TimingCandidateLabel): 'STRONG' | 'MODERATE' | 'WEAK' {
  if (label === 'EXCELLENT' || label === 'VERY_GOOD') return 'STRONG';
  if (label === 'CAUTION') return 'WEAK';
  return 'MODERATE';
}

export interface TimingConflict {
  type: 'FRICTION_WINDOW_BLOCKED' | 'DURATION_EXCEEDS_DAY';
  message: string;
}

/** AURA-HOME-FIX-02 (D3) -- one caution overlap of a timing candidate, as
 * absolute instants (ISO) so every surface renders it in the user's zone. */
export interface TimingCautionOverlap {
  windowType: SolarWindowType;
  label: string;
  overlapStart: string;
  overlapEnd: string;
  overlapMinutes: number;
  /** FULL: the whole candidate lies inside the caution window. */
  coverage: CautionOverlapCoverage;
}

export interface TimingCandidate {
  start: string;
  end: string;

  /** 0-10, one decimal -- a presentation rescale (rawScore / 10) of the
   * existing 0-100 engine score, not a new formula. See auraFitScore/
   * muhurtaScore for the untouched native-scale numbers. */
  score: number;

  label: TimingCandidateLabel;

  /** Raw Muhurta modifier (muhurtaEngine.ts's native scale, roughly -30..+20),
   * unchanged. */
  muhurtaScore: number;
  /** Raw 0-100 Aura Fit score (auraFitEngine.ts's native scale), only present
   * when the activity resolved to a catalog ActivityProfile -- the free-text
   * fallback path has no Aura Fit evaluation to report (see dailyAssistant.ts
   * scoreCandidate(), which is the same split this reuses). */
  auraFitScore?: number;

  /** Canonical structured reasons (see activityOntology.ts) -- the source of
   * truth; nothing here is newly-generated English prose. */
  reasons: MuhurtaReason[];

  conflicts?: TimingConflict[];

  /** AURA-HOME-FIX-02 (D3) -- every commencement-caution window (Rahu
   * Kalam, Yamaganda, Gulika) this candidate's own [start, end) shares time
   * with, from the shared describeCautionOverlaps() helper. Purely
   * descriptive: it never changes `score`/`label`/`conflicts`, which keep
   * their existing engine semantics. Empty when nothing overlaps. */
  cautionOverlaps?: TimingCautionOverlap[];

  metadata: {
    windowType: SolarWindowType;
    windowLabel: string;
    activityType: string;
    dateLabel: string;
  };
}

/** PA-3C-C1C-01: the reason a requested/candidate instant's solar-window
 * classification could not be computed -- NEVER folded into "no candidates
 * matched" or any existing score/quality field. Mirrors the SAME
 * SolarNoEventError{condition} this whole milestone's other consumers
 * (habit-logs, ceremonialPeriods, buildDailyBriefingResult, ...) already
 * key off of. Reusable by FIND/CHECK/COMPARE's own `unavailable` field. */
export interface TimingSearchUnavailable {
  reason: 'SOLAR_NO_EVENT';
  solarCondition?: 'POLAR_DAY' | 'POLAR_NIGHT';
}

export interface TimingSearchResponse {
  mode: TimingSearchMode;
  /** FIND: ranked top-`limit` candidates. CHECK: exactly [requestedCandidate].
   * COMPARE: every supplied candidateStarts, evaluated and ranked. Never
   * contains a fabricated/synthetic candidate -- a day/instant whose solar
   * window could not be computed is simply absent from this array, not
   * replaced by a guessed one. */
  candidates: TimingCandidate[];
  /** CHECK only -- explicit, unambiguous alias for candidates[0] so "the
   * original candidate must always remain clearly identified" holds even if
   * a caller only looks at named fields. */
  requestedCandidate?: TimingCandidate;
  /** CHECK only -- present only when a strictly better nearby slot exists. */
  betterNearby?: TimingCandidate;
  /** PA-3C-C1C-01, additive -- FIND: count of day-offsets within the search
   * range whose solar-window computation legitimately could not complete
   * (a real polar no-event condition for this location/date), always
   * present (even 0) so a caller can distinguish "searched N days, M were
   * unavailable" from a silent gap. COMPARE: count of supplied
   * candidateStarts that could not be evaluated for the same reason.
   * Absent for CHECK (CHECK has exactly one requested instant -- see
   * `unavailable` below instead). Never increments for
   * SolarInputValidationError/SolarComputationError -- those remain real,
   * propagating bugs, not a legitimate unavailable count. */
  unavailableDayCount?: number;
  /** PA-3C-C1C-01, additive -- set only when NO candidate anywhere in this
   * response could be evaluated because of a legitimate solar no-event
   * condition (FIND: every day-offset in range; CHECK: the one requested
   * instant; COMPARE: every supplied candidateStarts) -- never set merely
   * because ordinary filters/constraints left zero matches. `candidates`
   * is `[]` whenever this is set. Not an error: the request was valid, the
   * location/date combination simply has no sunrise/sunset. */
  unavailable?: TimingSearchUnavailable;
}

/** Exported so an `apps/web/` caller that conditionally requests a wider
 * `limit` than the default, then needs to re-slice its own result back
 * down to the real client-requested count, can fall back to the SAME
 * default this file's own runFind() uses, rather than duplicating the
 * literal 3 as a second magic number that could silently drift from this
 * one. No behavior change -- the value and every existing use of it
 * below are untouched. */
export const DEFAULT_FIND_LIMIT = 3;
const DEFAULT_CHECK_NEARBY_WINDOW_MINUTES = 180;
const CANDIDATE_SEARCH_STEP_MINUTES = 15;
/** Range length (inclusive day count) at which FIND switches from
 * "diverse clock times, avoid same-day repeats" (selectDiversePlanningOptions)
 * to "best slot per day" (selectDailyBestPlanningOptions) -- see section 5 of
 * the completion report. Matches findOptimalTaskTimes's own SEVEN_DAYS cutover
 * in spirit (that one hardcodes 7; here any range this long or longer behaves
 * the same way). */
const MULTI_DAY_DIVERSITY_THRESHOLD_DAYS = 4;

function mapTimingTimePreference(preference: TimingTimePreference | undefined): 'ANYTIME' | 'MORNING' | 'AFTERNOON' | 'EVENING' | 'NIGHT' {
  if (!preference || preference === 'ANY') return 'ANYTIME';
  return preference;
}

/** Section 10's known-vs-fallback activity resolution, built entirely from
 * existing exports: activityId -> FULL_ACTIVITY_CATALOG lookup ->
 * profileFromActivity() (explicit Muhurta profile); otherwise taskTitle ->
 * classifyTask() (catalog-alias match, then the existing regex fallback
 * classifier -- unchanged, per the previous ontology PR's brief). */
function resolveTaskProfile(request: TimingSearchRequest): TaskProfile {
  if (request.activityId) {
    const activity = FULL_ACTIVITY_CATALOG.find((candidate) => candidate.id === request.activityId);
    if (activity) {
      const profile = profileFromActivity(activity);
      profile.personalContext = request.context.personalContext;
      return profile;
    }
  }
  const profile = classifyTask(normalizeTaskTitle(request.taskTitle ?? ''));
  profile.personalContext = request.context.personalContext;
  return profile;
}

/**
 * Exported (Ask Aura Scope-Aware Everyday TIMING_CHECK V1) so a caller that
 * derives its own 0-10 presentation score OUTSIDE this file's own
 * evaluateTimingCandidate() -- specifically, a blended SHARED score
 * (generalCandidate.score + a blendSharedDelta() delta) -- can label it
 * with the SAME thresholds every other TimingCandidate already uses,
 * rather than inventing a second label scale. Takes the RAW ~0-100 scale
 * (multiply a 0-10 presentation score by 10 before calling), matching
 * every other caller in this file.
 */
export function labelForRawScore(rawScore: number): TimingCandidateLabel {
  if (rawScore < 0) return 'CAUTION';
  if (rawScore >= 90) return 'EXCELLENT';
  if (rawScore >= 80) return 'VERY_GOOD';
  if (rawScore >= 70) return 'GOOD';
  if (rawScore >= 55) return 'USABLE';
  return 'CAUTION';
}

function toPresentationScore(rawScore: number): number {
  return Math.round(Math.max(0, rawScore) * 10) / 100;
}

/**
 * THE canonical single-slot evaluator -- FIND, CHECK, and COMPARE all call
 * this and nothing else to score a candidate. Built from dailyAssistant.ts's
 * existing scoreContinuousBlock() (duration-spanning-multiple-windows score,
 * identical to what findOptimalTaskTimes uses) plus evaluateActivityFit()/
 * evaluateCandidateMuhurta() for the structured reasons -- no new scoring
 * formula.
 */
export function evaluateTimingCandidate(params: {
  profile: TaskProfile;
  start: Date;
  durationMinutes: number;
  context: DailyAssistantContext;
  /** Lunar Intelligence V1 L5/L6.1 -- an explicit, optional occurrence/
   * evaluation input (packages/muhurta/src/actionPhase.ts), never inferred
   * here. Omitted by every caller of evaluateTimingCandidate() except
   * Muhurtham Finder's own search functions (packages/recommendation/src/
   * muhurthamFinder.ts), which are the one workflow the Lunar Intelligence
   * V1 L5.1 audit established as a SAFE_START_WORKFLOW -- see that module's
   * own comments at each call site that supplies 'START'. This function
   * itself makes no decision about the value; it only forwards whatever it
   * receives (or nothing) to BOTH evaluations below that ultimately consult
   * Muhurta/Lunar reasons -- the outer evaluateActivityFit() call (producing
   * auraFitScore/reasons) AND, as of L6.1, the scoreContinuousBlock() ->
   * scoreCandidate() -> evaluateActivityFit() path that produces this
   * candidate's own `score` (see L6's audit for why these were previously
   * two independently-invoked evaluations that silently disagreed on
   * ActionPhase -- the reasons/auraFitScore path had it, the score path did
   * not). Both now receive the identical value from this single param. */
  actionPhase?: ActionPhase;
}): TimingCandidate {
  const { profile, start, durationMinutes, context, actionPhase } = params;
  const dayContext: DailyAssistantContext = { ...context, now: start };
  const windows = computeAssistantWindows(dayContext);
  const candidates = buildSlotCandidates(windows);
  const localStart = localDateForContext(dayContext);
  const startMinute = localStart.getUTCHours() * 60 + localStart.getUTCMinutes();
  const endMinute = startMinute + durationMinutes;

  const conflicts: TimingConflict[] = [];
  let rawScore: number;
  if (endMinute > 1440) {
    // Existing planner limitation (findOptimalTaskTimes never searches a
    // start past `1440 - duration`) -- surfaced explicitly here rather than
    // silently scored, since evaluateTimingCandidate accepts an arbitrary
    // instant a caller could ask about directly (CHECK/COMPARE).
    rawScore = scoreContinuousBlock(candidates, profile, startMinute, 1440, (minute) => localInstantForMinute(dayContext, minute), actionPhase);
    conflicts.push({ type: 'DURATION_EXCEEDS_DAY', message: 'This duration extends past midnight; scored against the remainder of the day only.' });
  } else {
    rawScore = scoreContinuousBlock(candidates, profile, startMinute, endMinute, (minute) => localInstantForMinute(dayContext, minute), actionPhase);
  }
  if (rawScore < 0) {
    conflicts.push({ type: 'FRICTION_WINDOW_BLOCKED', message: 'This time falls in a high-friction period this activity should avoid.' });
  }

  // Inauspicious Period Precedence Fix V1: same overlap-aware resolution
  // scoreContinuousBlock's own segment loop uses (dailyAssistant.ts) --
  // otherwise this candidate's displayed windowType/windowLabel/auraFitScore
  // could disagree with its own (correctly overlap-aware) `score`/`label`
  // whenever the requested instant sits inside more than one window at once.
  const primaryCandidate: SlotCandidate = resolveOverlappingCandidate(candidates, startMinute) ?? candidates[0];
  const muhurta = evaluateCandidateMuhurta(primaryCandidate, profile, start);
  const auraFit = profile.activity
    ? evaluateActivityFit({ activity: profile.activity, date: start, windowType: primaryCandidate.type, personalContext: profile.personalContext, classification: profile.muhurtaClassification, actionPhase })
    : undefined;

  const end = new Date(start.getTime() + durationMinutes * 60000);
  const localDay = localDateForContext(dayContext);
  // AURA-HOME-FIX-02 (D3) -- descriptive overlap facts on the SAME minute
  // axis and the SAME day's windows the score above was computed from
  // (clamped to the remainder of the day, exactly like the score).
  const cautionOverlaps: TimingCautionOverlap[] = describeCautionOverlaps(
    startMinute,
    Math.min(endMinute, 1440),
    windows.map((w) => ({ type: w.type, label: w.label, start: w.startMinutes, end: w.endMinutes }))
  ).map((o) => ({
    windowType: o.type,
    label: o.label,
    overlapStart: localInstantForMinute(dayContext, o.overlapStart).toISOString(),
    overlapEnd: localInstantForMinute(dayContext, o.overlapEnd).toISOString(),
    overlapMinutes: o.overlapLength,
    coverage: o.coverage,
  }));

  return {
    start: start.toISOString(),
    end: end.toISOString(),
    score: toPresentationScore(rawScore),
    label: labelForRawScore(rawScore),
    muhurtaScore: muhurta.modifier,
    auraFitScore: auraFit?.score,
    reasons: auraFit?.reasons ?? muhurta.reasons,
    conflicts: conflicts.length > 0 ? conflicts : undefined,
    cautionOverlaps,
    metadata: {
      windowType: primaryCandidate.type,
      windowLabel: formatWindowLabel(primaryCandidate.type),
      activityType: profile.type,
      dateLabel: localDay.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
    },
  };
}

type RankedTimingCandidate = TimingCandidate & { dateLabel: string; startMinute: number; rawScore: number; startTime: string };

function toRanked(candidate: TimingCandidate, startMinute: number, rawScore: number): RankedTimingCandidate {
  return { ...candidate, dateLabel: candidate.metadata.dateLabel, startMinute, rawScore, startTime: formatMinute(startMinute) };
}

function stripRankingFields(candidate: RankedTimingCandidate): TimingCandidate {
  const { dateLabel: _dateLabel, startMinute: _startMinute, rawScore: _rawScore, startTime: _startTime, ...rest } = candidate;
  return rest;
}

function resolveSearchDayOffsets(request: TimingSearchRequest): number[] {
  if (request.dateRange) {
    return buildDateOffsets(localDateForContext(request.context), request.dateRange.start, request.dateRange.end);
  }
  if (request.horizon) {
    return resolveHorizonDayOffsets(request.horizon, request.context, request.customStartDate, request.customEndDate);
  }
  return [0];
}

function dayContextForOffset(context: DailyAssistantContext, dayOffset: number): DailyAssistantContext {
  const localNow = localDateForContext(context);
  const targetLocalTimestamp = Date.UTC(
    localNow.getUTCFullYear(),
    localNow.getUTCMonth(),
    localNow.getUTCDate() + dayOffset,
    localNow.getUTCHours(),
    localNow.getUTCMinutes()
  );
  // localInstantForMinute below needs a context whose local-day matches the
  // target day; reuse its own timezone recomputation by feeding it a `now`
  // already shifted to that day (same approach dailyAssistant.ts's
  // contextForDayOffset uses internally).
  return { ...context, now: new Date(targetLocalTimestamp - context.tzOffsetMinutes * 60000) };
}

/**
 * FIND: search the requested range, evaluate every duration-fitting slot at
 * a 15-minute step (matching findOptimalTaskTimes's own granularity -- see
 * the completion report's Performance section for why 15 minutes and the
 * resulting evaluation-count bound), then rank + diversify.
 */
function runFind(request: TimingSearchRequest): TimingSearchResponse {
  const profile = resolveTaskProfile(request);
  const safeDuration = Math.min(360, Math.max(15, Math.round(request.durationMinutes)));
  const limit = Math.max(1, request.limit ?? DEFAULT_FIND_LIMIT);
  const dayOffsets = resolveSearchDayOffsets(request);
  // A real-world evening/night/etc. convention (e.g. Date Night, Family
  // Dinner) only ever applies as a DEFAULT -- an explicit request.timePreference
  // (the caller/user picked a time of day themselves, e.g. via Plan's own
  // Morning/Afternoon/Evening/Night picker) always wins. See
  // ActivityTimeOfDayPreference's own doc comment (activityDefinitions.ts)
  // for why this exists: the Panchang solar windows these activities are
  // otherwise scored against are not tied to a fixed clock time of day.
  // 'ANY' is treated the SAME as "unset" here -- apps/web/lib/
  // timingSearchRequest.ts (the /api/timing-search HTTP validation layer
  // every manual Plan/Ask Aura search goes through) explicitly defaults a
  // missing timePreference to the literal string 'ANY' before this ever
  // runs, so requiring strict `undefined` here would silently defeat the
  // activity default for every one of those callers (Day Builder's own
  // in-process calls never go through that layer and were already fine
  // either way).
  const activityDefault = request.activityId ? getActivityDefinition(request.activityId)?.experience.timeOfDayPreference : undefined;
  const explicitPreference = request.timePreference && request.timePreference !== 'ANY' ? request.timePreference : undefined;
  const preference = mapTimingTimePreference(explicitPreference ?? activityDefault);
  const currentMinute = (() => {
    const local = localDateForContext(request.context);
    return local.getUTCHours() * 60 + local.getUTCMinutes();
  })();

  const ranked: RankedTimingCandidate[] = [];
  // PA-3C-C1C-01: a legitimate solar no-event condition for a given
  // dayOffset's location/date must not crash the whole multi-day search.
  // evaluateTimingCandidate() recomputes computeAssistantWindows() fresh on
  // every call (no per-day cache -- unchanged, out of this ticket's scope),
  // so once a day's FIRST candidate throws SolarNoEventError, every later
  // minute in that SAME day would throw identically; `break` out of the
  // minute loop immediately rather than retrying up to ~90 more times for a
  // day already known to be unavailable (security/performance: this file is
  // reachable from an unauthenticated route, guest/timing-search/route.ts).
  // SolarInputValidationError/SolarComputationError are never caught here --
  // those are real bugs/bad input, not a legitimate "could not evaluate".
  let unavailableDayCount = 0;
  for (const dayOffset of dayOffsets) {
    const dayContext = dayContextForOffset(request.context, dayOffset);
    const dayStart = dayOffset === 0 ? currentMinute : 0;
    const maxStart = 1440 - safeDuration;
    for (let startMinute = dayStart; startMinute <= maxStart; startMinute += CANDIDATE_SEARCH_STEP_MINUTES) {
      if (!matchesTimePreference(startMinute, preference)) continue;
      const start = localInstantForMinute(dayContext, startMinute);
      // Construction-Window-Aware Timing Search V1 -- skip BEFORE the
      // expensive Panchang/Muhurta evaluation (evaluateTimingCandidate),
      // not merely before ranking: an out-of-bounds instant is never
      // useful to a caller that supplied `searchWindow`, so there is no
      // reason to pay for its evaluation at all. This is what keeps a
      // bounded search from doing MORE work than an unbounded one -- it
      // does strictly less (see this field's own doc comment on
      // TimingSearchRequest.searchWindow for why filtering happens here,
      // before ranking/diversification/`limit`, rather than after).
      const candidateStartMs = start.getTime();
      const candidateEndMs = candidateStartMs + safeDuration * 60000;
      if (request.searchWindow) {
        if (candidateStartMs < request.searchWindow.start.getTime() || candidateEndMs > request.searchWindow.end.getTime()) continue;
      }
      // Correctness amendment (PR #146 review) -- skip a candidate whose
      // OWN span overlaps any caller-known-unusable interval, same
      // before-evaluation placement as the searchWindow check above, and
      // the same half-open overlap formula this repository's interval
      // logic already uses elsewhere (dayCapacity.ts's own
      // `intervalsOverlap`: `aStart < bEnd && bStart < aEnd`). Checked
      // against the candidate's full `[start, end)` span, never just
      // `start`, so a candidate that only STARTS in usable time but would
      // run into an excluded interval is still correctly excluded.
      if (request.excludedIntervals?.some((excluded) => candidateStartMs < excluded.end.getTime() && excluded.start.getTime() < candidateEndMs)) continue;
      let candidate;
      try {
        candidate = evaluateTimingCandidate({ profile, start, durationMinutes: safeDuration, context: request.context });
      } catch (err) {
        if (err instanceof SolarNoEventError) {
          unavailableDayCount++;
          break;
        }
        throw err;
      }
      if (candidate.conflicts?.some((conflict) => conflict.type === 'FRICTION_WINDOW_BLOCKED')) continue;
      ranked.push(toRanked(candidate, startMinute, commencementSuitability(candidate)));
    }
  }

  // Only a FULLY no-event search range is reported as `unavailable` -- a
  // mixed range (some days usable, some not) returns its real candidates
  // from the usable days plus the honest count, never silently dropping to
  // an unexplained empty FIND result.
  if (unavailableDayCount > 0 && unavailableDayCount === dayOffsets.length) {
    return { mode: 'FIND', candidates: [], unavailableDayCount, unavailable: { reason: 'SOLAR_NO_EVENT' } };
  }

  // AURA-O4-I1 -- the per-day pick, the diversity pass and the final order
  // all use the one shared recommendation order (label band, then
  // commencement, then score, then start), so diversification can drop a
  // candidate for spacing but can never list a lower band above a higher one.
  const diversified = dayOffsets.length >= MULTI_DAY_DIVERSITY_THRESHOLD_DAYS
    ? selectDailyBestPlanningOptions(ranked, Math.min(limit, dayOffsets.length), compareTimingRecommendations)
    : selectDiversePlanningOptions(ranked, limit, compareTimingRecommendations);
  const finalCandidates = diversified
    .sort(compareTimingRecommendations)
    .slice(0, limit)
    .map(stripRankingFields);

  return { mode: 'FIND', candidates: finalCandidates, unavailableDayCount };
}

/**
 * The exact minute-range/step CHECK's own betterNearby scan uses --
 * extracted (Ask Aura Scope-Aware Everyday TIMING_CHECK V1) so
 * nearbyCheckInstants() below can produce the SAME nearby instants for a
 * scope-aware caller's own (e.g. blended SHARED) comparison, without
 * duplicating this range/step/day-boundary arithmetic.
 */
function nearbyCheckMinutes(
  candidateStartIso: string,
  durationMinutes: number,
  context: DailyAssistantContext,
  windowMinutes: number
): { dayContext: DailyAssistantContext; minutes: number[] } {
  const start = new Date(candidateStartIso);
  const dayContext: DailyAssistantContext = { ...context, now: start };
  const localStart = localDateForContext(dayContext);
  const startMinute = localStart.getUTCHours() * 60 + localStart.getUTCMinutes();
  const safeDuration = Math.min(360, Math.max(15, Math.round(durationMinutes)));
  const rangeStart = Math.max(0, startMinute - windowMinutes);
  const rangeEnd = Math.min(1440 - safeDuration, startMinute + windowMinutes);
  const minutes: number[] = [];
  for (let minute = rangeStart; minute <= rangeEnd; minute += CANDIDATE_SEARCH_STEP_MINUTES) {
    if (minute === startMinute) continue;
    minutes.push(minute);
  }
  return { dayContext, minutes };
}

/**
 * CHECK: score exactly the requested instant (never moved), then optionally
 * scan a constrained nearby window on the same local day for a strictly
 * better alternative.
 */
function runCheck(request: TimingSearchRequest): TimingSearchResponse {
  if (!request.candidateStart) throw new Error('CHECK mode requires candidateStart.');
  const profile = resolveTaskProfile(request);
  const start = new Date(request.candidateStart);
  // PA-3C-C1C-01: CHECK has exactly ONE requested instant -- if its own
  // solar-window computation legitimately cannot be completed (a real
  // polar no-event condition), there is no fallback candidate to check
  // instead, so this reports `unavailable` immediately rather than
  // crashing. Every nearby-scan minute below shares the SAME calendar day
  // (nearbyCheckMinutes clamps to [0, 1440-duration]), so it would fail
  // identically -- skip it entirely rather than attempting work already
  // known to fail. SolarInputValidationError/SolarComputationError are
  // never caught -- those remain real, propagating bugs.
  let requested: TimingCandidate;
  try {
    requested = evaluateTimingCandidate({ profile, start, durationMinutes: request.durationMinutes, context: request.context });
  } catch (err) {
    if (err instanceof SolarNoEventError) {
      return { mode: 'CHECK', candidates: [], unavailable: { reason: 'SOLAR_NO_EVENT', solarCondition: err.condition } };
    }
    throw err;
  }

  const nearbyWindow = request.checkNearbyWindowMinutes ?? DEFAULT_CHECK_NEARBY_WINDOW_MINUTES;
  let betterNearby: TimingCandidate | undefined;
  if (nearbyWindow > 0) {
    const { dayContext, minutes } = nearbyCheckMinutes(request.candidateStart, request.durationMinutes, request.context, nearbyWindow);
    // AURA-O4-I1 -- "better" must agree with the shared recommendation
    // order: a nearby time is offered only if that order ranks it above the
    // requested one AND it keeps the existing half-point score margin.
    let best: TimingCandidate | undefined;
    for (const minute of minutes) {
      const candidateStart = localInstantForMinute(dayContext, minute);
      let candidate: TimingCandidate;
      try {
        candidate = evaluateTimingCandidate({ profile, start: candidateStart, durationMinutes: request.durationMinutes, context: request.context });
      } catch (err) {
        if (err instanceof SolarNoEventError) break;
        throw err;
      }
      // "Strictly better" -- a half-point (out of 10) margin so a same-quality
      // slot 15 minutes away doesn't get flagged as an "improvement".
      if (candidate.score < requested.score + 0.5 || compareTimingRecommendations(candidate, requested) >= 0) continue;
      if (!best || compareTimingRecommendations(candidate, best) < 0) best = candidate;
    }
    if (best) betterNearby = best;
  }

  return { mode: 'CHECK', candidates: [requested], requestedCandidate: requested, betterNearby };
}

/**
 * Exported (Ask Aura Scope-Aware Everyday TIMING_CHECK V1): the same nearby
 * instants runCheck()'s own betterNearby scan would evaluate, as plain ISO
 * strings -- for a caller (Ask Aura's SHARED CHECK) that needs to compare
 * candidates using its OWN scoring (a blended SHARED score, not this file's
 * own owner-only TimingCandidate.score) while still reusing the identical
 * scan range/step/day-boundary rules, never re-deriving or broadening them.
 */
export function nearbyCheckInstants(
  candidateStart: string,
  durationMinutes: number,
  context: DailyAssistantContext,
  windowMinutes: number = DEFAULT_CHECK_NEARBY_WINDOW_MINUTES
): string[] {
  const { dayContext, minutes } = nearbyCheckMinutes(candidateStart, durationMinutes, context, windowMinutes);
  return minutes.map((minute) => localInstantForMinute(dayContext, minute).toISOString());
}

/**
 * COMPARE: evaluate exactly the supplied candidates, rank them, and return --
 * no search for unrelated alternatives.
 */
function runCompare(request: TimingSearchRequest): TimingSearchResponse {
  const starts = request.candidateStarts ?? [];
  const profile = resolveTaskProfile(request);
  // PA-3C-C1C-01: each supplied candidateStart can fall on a different
  // calendar date/location-relative day -- a legitimate solar no-event
  // condition on ONE of them must not discard the whole comparison. Skip
  // just that candidate (never caller-known, so never silently reordered
  // or fabricated) and track it; propagate anything else (invalid
  // input/unexpected computation failure) unchanged.
  let unavailableDayCount = 0;
  const evaluated: TimingCandidate[] = [];
  for (const iso of starts) {
    try {
      evaluated.push(evaluateTimingCandidate({ profile, start: new Date(iso), durationMinutes: request.durationMinutes, context: request.context }));
    } catch (err) {
      if (err instanceof SolarNoEventError) {
        unavailableDayCount++;
        continue;
      }
      throw err;
    }
  }
  if (starts.length > 0 && unavailableDayCount === starts.length) {
    return { mode: 'COMPARE', candidates: [], unavailableDayCount, unavailable: { reason: 'SOLAR_NO_EVENT' } };
  }
  // AURA-O4-I1 -- the same shared recommendation order as FIND.
  const ranked = [...evaluated].sort(compareTimingRecommendations);
  return { mode: 'COMPARE', candidates: ranked, unavailableDayCount };
}

export function runTimingSearch(request: TimingSearchRequest): TimingSearchResponse {
  if (request.mode === 'FIND') return runFind(request);
  if (request.mode === 'CHECK') return runCheck(request);
  return runCompare(request);
}
