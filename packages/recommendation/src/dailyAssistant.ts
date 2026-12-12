import { computeSolarEphemeris } from '../../astronomy/src/ephemeris';
import { SolarNoEventError, SolarComputationError, SolarInputValidationError } from '../../astronomy/src/errors';
import {
  computePanchangWindows,
  evaluatePanchangOverlap,
  getActiveWindow,
  intervalsOverlap,
  isInauspiciousCommencementWindow,
  SolarWindowType,
  WeekdayIndex,
  WindowSpan,
} from '../../panchang/src/windows';
import { describeCautionOverlaps, type CautionOverlapCoverage } from '../../panchang/src/windowOverlap';
import { evaluateMuhurta, MuhurtaActivityFamily } from '../../muhurta/src/muhurtaEngine';
import type { MuhurtaClassification } from '../../muhurta/src/activityOntology';
import type { ActionPhase } from '../../muhurta/src/actionPhase';
import { ActivityProfile, findActivityIntent } from './personalizedTasks';
import { evaluateActivityFit, familyForActivityProfile, PersonalMuhurtaContext } from './auraFitEngine';
import { getActivityDefinition } from './activityDefinitions';

export interface DailyAssistantLocation {
  latitude: number;
  longitude: number;
  timezone: string;
}

export interface DailyAssistantContext extends DailyAssistantLocation {
  now: Date;
  tzOffsetMinutes: number;
  personalContext?: PersonalMuhurtaContext;
}

export interface DailyBriefing {
  dateLabel: string;
  briefingState: 'UPCOMING' | 'ACTIVE' | 'COMPLETED';
  peakWindow: {
    name: string;
    startTime: string;
    endTime: string;
    /** HOME-RHYTHM-01-I1-F1 -- additive, optional, backward-compatible.
     * Absolute UTC instant (ISO 8601) matching `endTime`'s own minute,
     * computed via the SAME `localInstantForMinute()` every other absolute-
     * instant field in this module already uses -- no new solar/ranking
     * computation. Lets a UI consumer schedule a bounded refresh at this
     * window's real expiry without parsing a locale-formatted display
     * string (`endTime`) back into a timestamp. */
    endTimestamp?: string;
    /** AURA-HOME-FIX-02 -- additive: the peak window's own type and start
     * instant (the green light ranks activities for this window). */
    windowType?: SolarWindowType;
    startTimestamp?: string;
  };
  nextWindow: {
    name: string;
    startTime: string;
    endTime: string;
    windowType: SolarWindowType;
    /** HOME-RHYTHM-01-I1-F1 -- additive, optional, same rationale as
     * `peakWindow.endTimestamp` above, for this window's start instead. */
    startTimestamp?: string;
  } | null;
  otherFavorableWindows: Array<{
    name: string;
    startTime: string;
    endTime: string;
    windowType: SolarWindowType;
    state: 'UPCOMING' | 'ACTIVE' | 'COMPLETED';
  }>;
  /** AURA-HOME-FIX-02 -- a timing-state fact only (when the peak starts /
   * that it is active / what comes next). It never names an activity: the
   * old "Prepare heavy lifting for the peak window" text recommended a
   * fixed activity solely because a favourable window was approaching. */
  nextAction: string;
  /** AURA-HOME-FIX-02 (D1/D2) -- the evaluated, personalised activity
   * suggestion for today, or null. buildDailyBriefing() itself never fills
   * this (it has no user data); the briefing API route attaches the result
   * of apps/web/lib/dailyGreenLight.ts, which evaluates each candidate with
   * the SAME constrained Timing Search Find a Time uses. Previously a fixed
   * table lookup (always "Heavy lifting or a hard training session" for an
   * Abhijit peak), regardless of user, cautions or availability. */
  greenLight: DailyGreenLight | null;
  /** PANCH-OVERLAP-01-I1 -- additive, optional for backward compatibility.
   * greenLight/peakWindow above ONLY ever name the favorable side
   * (peak = findWindow(windows, 'ABHIJIT') ?? windows[0]); they have no way
   * to say whether a commencement-caution window (RAHU_KALAM/YAMA/GULIKA)
   * is ALSO active, because getActiveWindow()'s own array-order-first-match
   * (computePanchangWindows() lists ABHIJIT before RAHU_KALAM/GULIKA/YAMA)
   * silently prefers Abhijit whenever they overlap -- a geometric
   * certainty on most weekdays (solar noon is exactly the boundary between
   * the 8-way segment scheme's segment 3 and 4; Abhijit, centered on solar
   * noon, always straddles whichever caution window occupies one of those
   * two segments -- see issue #331), not a rare edge case. This field is
   * computed via evaluatePanchangOverlap() -- the SAME shared policy
   * resolveOverlappingCandidate() (Timing Search's FIND/CHECK/COMPARE) is
   * built on -- so Home can finally ask the identical question Timing
   * Search already answers, instead of relying on activeWindow's
   * array-order-only result for a commencement decision it was never safe
   * to drive. */
  commencementCaution: {
    /** True iff ANY caution window genuinely contains the current minute
     * (evaluatePanchangOverlap(windows, minuteOfDay).commencementCaution) --
     * independent of whether that caution overlaps peakWindow specifically.
     * PANCH-OVERLAP-01-I1-F1 correction: previously documented (incorrectly)
     * as "only ever true while briefingState is ACTIVE" -- that was never
     * actually true of this field's own computation (it has always checked
     * ALL active windows, not just peakWindow's), and a standalone caution
     * with no Abhijit overlap at all (e.g. Yama alone, Rahu already ended)
     * makes this true during 'UPCOMING'/'COMPLETED' too. Use
     * activeCautionWindows below for the names of the window(s) actually
     * causing this to be true right now -- never cautionWindows, which
     * answers a different, static question (see below). */
    activeNow: boolean;
    /** Every caution window that genuinely contains the CURRENT minute
     * (the same windows activeNow's boolean is derived from) -- dynamic,
     * re-evaluated per minuteOfDay. This is the ONLY correct source for any
     * "also active right now"/"also applies right now" text. May contain
     * more than one entry (Wednesday's exact boundary minute, where
     * Gulika's and Rahu's spans meet). Empty when activeNow is false. */
    activeCautionWindows: Array<{
      name: string;
      windowType: SolarWindowType;
      startTime: string;
      endTime: string;
    }>;
    /** True iff ANY caution window's span overlaps ANY part of
     * peakWindow's own span TODAY -- a static, whole-day fact independent
     * of the current minute. Lets a consumer qualify 'UPCOMING' framing
     * honestly before the window has even started, not only its 'ACTIVE'
     * framing. */
    overlapsPeakWindow: boolean;
    /** Every caution window (full detail, factual, never hidden) whose
     * span overlaps peakWindow's span today -- STATIC, independent of the
     * current minute (do not use this for "active right now" text; see
     * activeCautionWindows above). May contain more than one entry
     * (confirmed real on Wednesdays, where Gulika's second half and Rahu
     * Kalam's first half both fall inside Abhijit's span). Empty when
     * overlapsPeakWindow is false. Also the correct source for scheduling a
     * refresh at this caution's own start/end, since those are exactly the
     * instants peakWindow-specific guidance (Green Light/Next Action) needs
     * to re-evaluate at. */
    cautionWindows: Array<{
      name: string;
      windowType: SolarWindowType;
      startTime: string;
      endTime: string;
      startTimestamp: string;
      endTimestamp: string;
      /** AURA-HOME-FIX-02 (D3) -- the part of peakWindow this caution
       * shares (shared describeCautionOverlaps() helper): its length, its
       * span, and whether it covers the WHOLE peak window (FULL) or only
       * part of it (PARTIAL). */
      overlapMinutes: number;
      overlapStartTime: string;
      overlapEndTime: string;
      coverage: CautionOverlapCoverage;
    }>;
  };
  notificationText: string;
  widgetText: string;
  activeWindow: SolarWindowType;
}

/** AURA-HOME-FIX-02 (D1/D2) -- see DailyBriefing.greenLight. */
export type DailyGreenLight =
  | {
      status: 'SUGGESTED';
      activityId: string;
      title: string;
      /** Why this activity was considered: a personal goal due this week,
       * or the existing personalised activity ranking for today's peak. */
      source: 'GOAL' | 'RECOMMENDED';
      durationMinutes: number;
      /** The evaluated opportunity -- the constrained Timing Search's own
       * candidate, unmodified (activity-specific suitability). */
      opportunity: {
        start: string;
        end: string;
        label: 'EXCELLENT' | 'VERY_GOOD' | 'GOOD' | 'USABLE';
        score: number;
        windowType: SolarWindowType;
        windowLabel: string;
        cautionOverlaps: Array<{ windowType: SolarWindowType; label: string; overlapStart: string; overlapEnd: string; overlapMinutes: number; coverage: CautionOverlapCoverage }>;
      };
    }
  | {
      /** Every candidate was evaluated and none has a suitable time left
       * today -- stated honestly instead of suggesting one anyway. */
      status: 'NONE_SUITABLE';
      evaluatedTitles: string[];
    }
  | {
      /** The user's data needed to evaluate a suggestion could not be read
       * (never presented as "nothing suitable"). */
      status: 'UNAVAILABLE';
    };

export interface TaskSlotRecommendation {
  taskTitle: string;
  activityType: string;
  activityIcon: string;
  activityFit: 'IDEAL' | 'SUITABLE' | 'NEUTRAL' | 'UNSUITABLE';
  timeStatus: 'NOW' | 'UPCOMING' | 'SCHEDULED';
  windowQuality: 'BEST' | 'GOOD' | 'NEUTRAL' | 'AVOID';
  durationMinutes: number;
  durationFits: boolean;
  availableMinutes: number;
  recommendationState: 'BEST_NOW' | 'BETTER_LATER' | 'NEXT_BEST' | 'SCHEDULED' | 'AVOID' | 'NO_FIT';
  recommendationLabel: string;
  bestWindowToday: {
    startMinute: number;
    endMinute: number;
    startTime: string;
    endTime: string;
    startsInMinutes: number;
    label: string;
    reason: string;
    googleCalendarUrl: string;
  } | null;
  bestWindow: {
    startMinute: number;
    endMinute: number;
    startTime: string;
    endTime: string;
    label: string;
    reason: string;
  };
  avoidWindow: {
    startMinute: number;
    endMinute: number;
    startTime: string;
    endTime: string;
    label: string;
    reason: string;
  } | null;
  calendar: {
    title: string;
    startsAtLocal: string;
    endsAtLocal: string;
    googleCalendarUrl: string;
  };
  planningOptions?: Array<{
    dateLabel: string;
    startTime: string;
    endTime: string;
    startsAtLocal: string;
    endsAtLocal: string;
    score: number;
    quality: 'STRONG' | 'GOOD' | 'USABLE';
    summary: string;
    googleCalendarUrl: string;
  }>;
}

export type PlanningHorizon = 'NOW' | 'TODAY' | 'TOMORROW' | 'WEEKEND' | 'SEVEN_DAYS' | 'CUSTOM';
export type TimePreference = 'ANYTIME' | 'MORNING' | 'AFTERNOON' | 'EVENING' | 'NIGHT' | 'WORK_HOURS';
type PlanningOption = NonNullable<TaskSlotRecommendation['planningOptions']>[number];
type ScoredPlanningOption = PlanningOption & {
  dayOffset: number;
  startMinute: number;
  rawScore: number;
};

export function computeAssistantWindows(context: DailyAssistantContext): WindowSpan[] {
  const resolvedContext = resolveContextOffset(context);
  const localDate = localDateForContext(context);
  const solar = computeSolarEphemeris({
    year: localDate.getUTCFullYear(),
    month: localDate.getUTCMonth() + 1,
    day: localDate.getUTCDate(),
    latitude: resolvedContext.latitude,
    longitude: resolvedContext.longitude,
    tzOffsetMinutes: resolvedContext.tzOffsetMinutes,
  });

  return computePanchangWindows(solar, localDate.getUTCDay() as WeekdayIndex);
}

/**
 * PA-3C-C1B-03: additive discriminated result wrapped around
 * buildDailyBriefing() for callers (currently: apps/web/app/api/
 * daily-assistant/briefing/route.ts) that need to represent a legitimate
 * solar no-event condition explicitly instead of letting it crash.
 * buildDailyBriefing() itself is UNCHANGED -- its other two callers
 * (recommendTaskSlot/findOptimalTaskTimes, via computeAssistantWindows)
 * are out of this ticket's scope and keep their existing throw behavior
 * verbatim.
 *
 * Only SolarNoEventError (a genuine, expected polar day/night) becomes
 * UNAVAILABLE. SolarInputValidationError and SolarComputationError are
 * folded into CALCULATION_UNAVAILABLE, not UNAVAILABLE -- this route has
 * no client-supplied date/location input (latitude/longitude/timezone
 * come straight from the user's own stored profile), so, exactly like the
 * existing apps/web/app/api/daily-briefing/today/route.ts precedent's own
 * reasoning for its structurally-unreachable-but-still-typed INVALID_INPUT/
 * CALCULATION_FAILED cases, there is no "bad client request" to report
 * distinctly from "this calculation could not complete right now" --  but
 * the two remain genuinely distinct from a true polar no-event, never
 * silently relabeled as one. Any other thrown error (a real bug) still
 * propagates uncaught, exactly as it does today.
 */
export type DailyAssistantBriefingResult =
  | { status: 'OK'; briefing: DailyBriefing }
  | { status: 'UNAVAILABLE'; reason: 'SOLAR_NO_EVENT'; solarCondition: 'POLAR_DAY' | 'POLAR_NIGHT' }
  | { status: 'CALCULATION_UNAVAILABLE'; reason: string };

export function buildDailyBriefingResult(context: DailyAssistantContext): DailyAssistantBriefingResult {
  try {
    return { status: 'OK', briefing: buildDailyBriefing(context) };
  } catch (err) {
    if (err instanceof SolarNoEventError) {
      return { status: 'UNAVAILABLE', reason: 'SOLAR_NO_EVENT', solarCondition: err.condition };
    }
    if (err instanceof SolarComputationError || err instanceof SolarInputValidationError) {
      return { status: 'CALCULATION_UNAVAILABLE', reason: err.message };
    }
    throw err;
  }
}

export function buildDailyBriefing(context: DailyAssistantContext): DailyBriefing {
  const windows = computeAssistantWindows(context);
  const localDate = localDateForContext(context);
  const minuteOfDay = localDate.getUTCHours() * 60 + localDate.getUTCMinutes();
  const activeWindow = getActiveWindow(windows, minuteOfDay);
  const peak = findWindow(windows, 'ABHIJIT') ?? windows[0];
  const peakName = peak?.label ?? 'Peak Solar Window';
  const peakStart = formatMinute(peak?.startMinutes ?? 720);
  const peakEnd = formatMinute(peak?.endMinutes ?? 780);
  // HOME-RHYTHM-01-I1-F1 -- same localInstantForMinute() every other
  // absolute-instant field in this module already uses (see
  // nearbyCheckMinutes/buildSlotCandidates below); purely an additive ISO
  // restatement of the SAME peak?.endMinutes already used for peakEnd
  // above, not a new computation.
  const peakEndTimestamp = localInstantForMinute(context, peak?.endMinutes ?? 780).toISOString();
  const briefingState = activeWindow === peak?.type
    ? 'ACTIVE'
    : minuteOfDay < (peak?.startMinutes ?? 720)
      ? 'UPCOMING'
      : 'COMPLETED';
  const next = findNextFavorableWindow(windows, minuteOfDay, peak?.type);
  const nextWindow = next
    ? {
        name: next.label,
        startTime: formatMinute(next.startMinutes),
        endTime: formatMinute(next.endMinutes),
        windowType: next.type,
        startTimestamp: localInstantForMinute(context, next.startMinutes).toISOString(),
      }
    : null;
  const otherFavorableWindows = windows
    .filter((window) => window.type !== peak?.type && window.type !== 'RAHU_KALAM' && window.type !== 'YAMA')
    .sort((a, b) => a.startMinutes - b.startMinutes)
    .map((window) => ({
      name: window.label,
      startTime: formatMinute(window.startMinutes),
      endTime: formatMinute(window.endMinutes),
      windowType: window.type,
      state: minuteOfDay >= window.startMinutes && minuteOfDay <= window.endMinutes
        ? 'ACTIVE' as const
        : minuteOfDay < window.startMinutes
          ? 'UPCOMING' as const
          : 'COMPLETED' as const,
    }));

  // PANCH-OVERLAP-01-I1 / -F1 -- commencementCaution. `activeNow`/
  // `activeCautionWindows` use the SAME shared evaluatePanchangOverlap()
  // policy Timing Search's resolveOverlappingCandidate() is built on,
  // evaluated at this exact minuteOfDay -- true, and naming exactly the
  // window(s), only while a caution window genuinely overlaps "right now".
  // `overlapsPeakWindow`/`cautionWindows` are a SEPARATE, static
  // (minute-independent) fact about peakWindow's own span, so an
  // 'UPCOMING' consumer can qualify its framing honestly before the window
  // has even started, not only its 'ACTIVE' framing -- but they must never
  // be used to name what's active right now (F1 fix: a consumer that did
  // this could name a caution that already ended, or miss a standalone
  // caution with no Abhijit overlap at all).
  const currentOverlap = evaluatePanchangOverlap(windows, minuteOfDay);
  // AURA-HOME-FIX-02 (D3) -- the shared describeCautionOverlaps() helper
  // (same half-open rule as intervalsOverlap above), so this list, Find a
  // Time/Ask Aura's candidate overlaps, the full-day timeline and Explore
  // all name the same cautions with the same partial/full coverage.
  const cautionWindowsOverlappingPeak = peak
    ? describeCautionOverlaps(
        peak.startMinutes,
        peak.endMinutes,
        windows.map((w) => ({ type: w.type, label: w.label, start: w.startMinutes, end: w.endMinutes }))
      )
    : [];
  const commencementCaution = {
    activeNow: currentOverlap.commencementCaution,
    activeCautionWindows: currentOverlap.cautionWindows.map((w) => ({
      name: w.label,
      windowType: w.type,
      startTime: formatMinute(w.startMinutes),
      endTime: formatMinute(w.endMinutes),
    })),
    overlapsPeakWindow: cautionWindowsOverlappingPeak.length > 0,
    cautionWindows: cautionWindowsOverlappingPeak.map((o) => ({
      name: o.label,
      windowType: o.type,
      startTime: formatMinute(o.windowStart),
      endTime: formatMinute(o.windowEnd),
      startTimestamp: localInstantForMinute(context, o.windowStart).toISOString(),
      endTimestamp: localInstantForMinute(context, o.windowEnd).toISOString(),
      overlapMinutes: o.overlapLength,
      overlapStartTime: formatMinute(o.overlapStart),
      overlapEndTime: formatMinute(o.overlapEnd),
      coverage: o.coverage,
    })),
  };

  return {
    dateLabel: localDate.toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }),
    briefingState,
    peakWindow: {
      name: peakName,
      startTime: peakStart,
      endTime: peakEnd,
      endTimestamp: peakEndTimestamp,
      ...(peak ? { windowType: peak.type, startTimestamp: localInstantForMinute(context, peak.startMinutes).toISOString() } : {}),
    },
    // AURA-HOME-FIX-02 -- attached by the briefing route after evaluation
    // (apps/web/lib/dailyGreenLight.ts); never a fixed table entry here.
    greenLight: null,
    commencementCaution,
    nextWindow,
    otherFavorableWindows,
    nextAction: buildNextAction(briefingState, peakName, peakStart, nextWindow),
    notificationText: `Good morning. Today's ${peakName} begins at ${peakStart}.`,
    widgetText: `${peakName}: ${peakStart} - ${peakEnd}`,
    activeWindow,
  };
}

function resolveTzOffsetMinutes(timezone: string, date: Date): number | null {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    });
    const offsetPart = dtf.formatToParts(date).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+0';
    const match = offsetPart.match(/GMT([+-])(\d+)(?::(\d+))?/);
    if (!match) return 0;

    const sign = match[1] === '-' ? -1 : 1;
    const hours = Number(match[2]);
    const minutes = match[3] ? Number(match[3]) : 0;
    return sign * (hours * 60 + minutes);
  } catch {
    return null;
  }
}

function resolveContextOffset(context: DailyAssistantContext): DailyAssistantContext {
  const offset = resolveTzOffsetMinutes(context.timezone, context.now);
  return offset === null || offset === context.tzOffsetMinutes
    ? context
    : { ...context, tzOffsetMinutes: offset };
}

export function contextForDayOffset(context: DailyAssistantContext, dayOffset: number): DailyAssistantContext {
  if (dayOffset === 0) return resolveContextOffset(context);

  const localDate = localDateForContext(context);
  const targetLocalTimestamp = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate() + dayOffset,
    localDate.getUTCHours(),
    localDate.getUTCMinutes(),
    localDate.getUTCSeconds(),
    localDate.getUTCMilliseconds()
  );
  const targetNow = localTimestampToUtcInstant(context.timezone, targetLocalTimestamp, context.tzOffsetMinutes);
  return resolveContextOffset({ ...context, now: targetNow });
}

export function localDateForContext(context: DailyAssistantContext): Date {
  const resolved = resolveContextOffset(context);
  return new Date(resolved.now.getTime() + resolved.tzOffsetMinutes * 60 * 1000);
}

function localTimestampToUtcInstant(timezone: string, localTimestamp: number, fallbackOffsetMinutes: number): Date {
  const firstGuess = new Date(localTimestamp - fallbackOffsetMinutes * 60 * 1000);
  const firstOffset = resolveTzOffsetMinutes(timezone, firstGuess) ?? fallbackOffsetMinutes;
  const secondGuess = new Date(localTimestamp - firstOffset * 60 * 1000);
  const secondOffset = resolveTzOffsetMinutes(timezone, secondGuess) ?? firstOffset;
  return new Date(localTimestamp - secondOffset * 60 * 1000);
}

function findNextFavorableWindow(
  windows: WindowSpan[],
  minuteOfDay: number,
  peakType?: SolarWindowType
): WindowSpan | undefined {
  return [...windows]
    .filter((window) => window.type !== 'RAHU_KALAM' && window.type !== 'YAMA' && window.type !== peakType)
    .filter((window) => window.startMinutes > minuteOfDay)
    .sort((a, b) => a.startMinutes - b.startMinutes)[0];
}

function buildNextAction(
  state: DailyBriefing['briefingState'],
  peakName: string,
  peakStart: string,
  nextWindow: DailyBriefing['nextWindow']
): string {
  // AURA-HOME-FIX-02 -- timing facts only; no activity is recommended
  // merely because a favourable window is approaching (D2).
  if (state === 'UPCOMING') return `${peakName} begins at ${peakStart}.`;
  if (state === 'ACTIVE') return `${peakName} is active now.`;
  if (nextWindow) return `Shift to ${nextWindow.name.toLowerCase()} work at ${nextWindow.startTime}.`;
  return "Today's key windows are complete. Shift to lower-intensity tasks and recovery.";
}

export function recommendTaskSlot(
  taskTitle: string,
  context: DailyAssistantContext,
  durationMinutes = 30,
  requestedStartMinute?: number
): TaskSlotRecommendation {
  const safeDuration = Math.min(360, Math.max(15, Math.round(durationMinutes)));
  const cleanTitle = normalizeTaskTitle(taskTitle);
  const windows = computeAssistantWindows(context);
  const localDate = localDateForContext(context);
  const currentMinute = localDate.getUTCHours() * 60 + localDate.getUTCMinutes();
  const profile = classifyTask(cleanTitle);
  profile.personalContext = context.personalContext;
  const candidates = buildSlotCandidates(windows);
  const targetMinute = requestedStartMinute === undefined ? currentMinute : clampMinute(requestedStartMinute);
  const targetCandidate = candidates.find((candidate) => containsMinute(candidate, targetMinute));

  if (requestedStartMinute !== undefined && targetCandidate && isFriction(targetCandidate.type) && profile.significance !== 'LOW') {
    if (targetCandidate.endMinute - targetMinute < safeDuration) {
      return buildTaskRecommendation(cleanTitle, profile, 'NO_FIT', targetCandidate, targetMinute, safeDuration, context, windows);
    }
    return buildTaskRecommendation(cleanTitle, profile, 'AVOID', targetCandidate, targetMinute, safeDuration, context, windows);
  }
  if (requestedStartMinute !== undefined && targetCandidate) {
    if (targetCandidate.endMinute - targetMinute < safeDuration) {
      return buildTaskRecommendation(cleanTitle, profile, 'NO_FIT', targetCandidate, targetMinute, safeDuration, context, windows);
    }
    return buildTaskRecommendation(cleanTitle, profile, 'SCHEDULED', targetCandidate, targetMinute, safeDuration, context, windows);
  }

  const currentCandidate = candidates.find((candidate) => containsMinute(candidate, currentMinute));
  const currentIsUsable = currentCandidate && (
    currentCandidate.endMinute - currentMinute >= safeDuration &&
    (profile.significance === 'LOW' || !isFriction(currentCandidate.type))
  );
  const bestFuture = candidates
    .filter((candidate) => candidate.startMinute > currentMinute && candidate.endMinute - candidate.startMinute >= safeDuration && scoreCandidate(candidate, profile, localInstantForMinute(context, candidate.startMinute)) >= 0)
    .sort((a, b) => scoreCandidate(b, profile, localInstantForMinute(context, b.startMinute)) - scoreCandidate(a, profile, localInstantForMinute(context, a.startMinute)))[0];
  if (requestedStartMinute === undefined && currentCandidate && currentIsUsable) {
    return buildTaskRecommendation(cleanTitle, profile, 'BEST_NOW', currentCandidate, currentMinute, safeDuration, context, windows);
  }

  const best = bestFuture ?? candidates
    .filter((candidate) => candidate.startMinute >= currentMinute && candidate.endMinute - candidate.startMinute >= safeDuration && scoreCandidate(candidate, profile, localInstantForMinute(context, candidate.startMinute)) >= 0)
    .sort((a, b) => scoreCandidate(b, profile, localInstantForMinute(context, b.startMinute)) - scoreCandidate(a, profile, localInstantForMinute(context, a.startMinute)))[0];
  if (bestFuture) {
    return buildTaskRecommendation(cleanTitle, profile, 'BETTER_LATER', bestFuture, bestFuture.startMinute, safeDuration, context, windows);
  }

  if (!best) {
    return buildTaskRecommendation(cleanTitle, profile, 'NO_FIT', currentCandidate ?? candidates[0], currentMinute, safeDuration, context, windows);
  }

  return buildTaskRecommendation(cleanTitle, profile, 'NEXT_BEST', best, best.startMinute, safeDuration, context, windows);
}

/** PA-3C-C1C-01: additive result shape for recommendTaskSlot()/
 * findOptimalTaskTimes(), same convention buildDailyBriefingResult()
 * already established for buildDailyBriefing() -- the underlying function
 * keeps throwing SolarNoEventError unchanged (so any existing caller that
 * hasn't migrated sees identical behavior); this wrapper is the one place
 * that catches it and expresses it as data instead, for callers (the
 * slot-task API route) that want to represent "could not determine solar
 * timing" without crashing. TaskSlotRecommendation's own fixed enums
 * (activityFit/windowQuality/recommendationState) all have pre-existing
 * NEUTRAL-ish members with real, unrelated meanings -- reusing any of them
 * for "unavailable" would be exactly the fabrication this milestone exists
 * to remove, which is why this is a sibling result wrapper, not a change
 * to TaskSlotRecommendation itself. */
export type TaskSlotRecommendationResult =
  | { status: 'OK'; recommendation: TaskSlotRecommendation }
  | { status: 'UNAVAILABLE'; reason: 'SOLAR_NO_EVENT'; solarCondition: 'POLAR_DAY' | 'POLAR_NIGHT' };

export function recommendTaskSlotResult(
  taskTitle: string,
  context: DailyAssistantContext,
  durationMinutes = 30,
  requestedStartMinute?: number
): TaskSlotRecommendationResult {
  try {
    return { status: 'OK', recommendation: recommendTaskSlot(taskTitle, context, durationMinutes, requestedStartMinute) };
  } catch (err) {
    if (err instanceof SolarNoEventError) {
      return { status: 'UNAVAILABLE', reason: 'SOLAR_NO_EVENT', solarCondition: err.condition };
    }
    throw err;
  }
}

export function findOptimalTaskTimes(
  taskTitle: string,
  context: DailyAssistantContext,
  durationMinutes = 30,
  horizon: PlanningHorizon = 'TODAY',
  customStartDate?: string,
  customEndDate?: string,
  timePreference: TimePreference = 'ANYTIME'
): TaskSlotRecommendation {
  const safeDuration = Math.min(360, Math.max(15, Math.round(durationMinutes)));
  const cleanTitle = normalizeTaskTitle(taskTitle);
  const profile = classifyTask(cleanTitle);
  profile.personalContext = context.personalContext;
  const current = localDateForContext(context);
  const searchOffsets = resolveHorizonDayOffsets(horizon, context, customStartDate, customEndDate);
  const fallbackDayOffset = searchOffsets[0] ?? (horizon === 'TOMORROW' ? 1 : 0);
  const options: ScoredPlanningOption[] = [];
  const currentMinute = current.getUTCHours() * 60 + current.getUTCMinutes();
  // PA-3C-C1C-01: a legitimate solar no-event condition on ONE day within a
  // multi-day horizon must not discard the other, genuinely usable days --
  // skip just that day (contributing zero options from it, never a
  // fabricated one) and track it. If EVERY day in the horizon is
  // unavailable, this function still throws SolarNoEventError at the end
  // (preserving its existing contract for any caller not yet updated for
  // the new result wrapper below) rather than silently returning an
  // all-or-nothing recommendation computed from a day that cannot be
  // evaluated. SolarInputValidationError/SolarComputationError are never
  // caught -- those remain real, propagating bugs.
  let unavailableDayCount = 0;
  let lastUnavailableCondition: 'POLAR_DAY' | 'POLAR_NIGHT' = 'POLAR_DAY';
  for (const day of searchOffsets) {
    const dayContext = contextForDayOffset(context, day);
    const localDay = localDateForContext(dayContext);
    let windows;
    try {
      windows = computeAssistantWindows(dayContext);
    } catch (err) {
      if (err instanceof SolarNoEventError) {
        unavailableDayCount++;
        lastUnavailableCondition = err.condition;
        continue;
      }
      throw err;
    }
    const candidates = buildSlotCandidates(windows);
    const dayStart = day === 0 ? currentMinute : 0;
    const maxStart = 1440 - safeDuration;
    for (let start = dayStart; start <= maxStart; start += 15) {
      if (!matchesTimePreference(start, timePreference)) continue;
      const score = scoreContinuousBlock(candidates, profile, start, start + safeDuration, (minute) => localInstantForMinute(dayContext, minute));
      if (score < 0) continue;
      const startsAtLocal = localDateTimeForMinute(dayContext, start);
      const endsAtLocal = localDateTimeForMinute(dayContext, start + safeDuration);
      options.push({
        dateLabel: localDay.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }),
        startTime: formatMinute(start),
        endTime: formatMinute(start + safeDuration),
        startsAtLocal,
        endsAtLocal,
        score: Math.round(score * 10) / 10,
        dayOffset: day,
        rawScore: score,
        startMinute: start,
        quality: score >= 85 ? 'STRONG' : score >= 65 ? 'GOOD' : 'USABLE',
        summary: buildPlanSummary(candidates, profile, start, start + safeDuration, localInstantForMinute(dayContext, start)),
        googleCalendarUrl: buildGoogleCalendarUrl(cleanTitle, startsAtLocal, endsAtLocal),
      });
    }
  }
  const selectedScored = horizon === 'SEVEN_DAYS'
    ? selectDailyBestPlanningOptions(options, searchOffsets.length)
    : selectDiversePlanningOptions(options);
  const ranked = selectedScored
    .map(({ dayOffset: _dayOffset, rawScore: _rawScore, startMinute: _startMinute, ...option }) => option);
  const bestScored = [...selectedScored].sort((a, b) => b.rawScore - a.rawScore)[0];
  // PA-3C-C1C-01: if every attempted day was a legitimate no-event (not
  // merely "no option scored above threshold"), there is no real day left
  // to build a fallback/base recommendation from -- re-throw rather than
  // calling recommendTaskSlot() against a day already proven unavailable
  // (fallbackDayOffset/bestScored.dayOffset could otherwise coincide with
  // one). This is this function's one throwing path for the new
  // findOptimalTaskTimesResult() wrapper (below) to catch; any existing
  // caller not yet updated keeps seeing the exact same thrown error type
  // it already had to handle (or not) before this PR.
  if (searchOffsets.length > 0 && unavailableDayCount === searchOffsets.length) {
    throw new SolarNoEventError(lastUnavailableCondition, 'No sunrise/sunset for any day in the requested planning horizon.');
  }
  // fallbackDayOffset is simply the first requested day -- it was never
  // proven usable the way bestScored.dayOffset below is (that only exists
  // once that day's own windows already computed successfully), so this
  // call can still legitimately hit the same no-event condition even when
  // NOT every day in the horizon failed (e.g. day 0 is unavailable but a
  // later day merely scored below threshold). recommendTaskSlot() already
  // throws SolarNoEventError in that case -- intentionally left
  // unguarded here so it propagates with the same single-throwing-path
  // contract the rest of this function preserves.
  if (!bestScored) return { ...recommendTaskSlot(cleanTitle, contextForDayOffset(context, fallbackDayOffset), safeDuration), planningOptions: [] };
  // bestScored.dayOffset only ever points at a day whose windows already
  // computed successfully above (unavailable days never reach `options`),
  // so this call cannot reintroduce the no-event condition.
  const base = recommendTaskSlot(cleanTitle, contextForDayOffset(context, bestScored.dayOffset), safeDuration, bestScored.startMinute);
  return { ...base, planningOptions: ranked };
}

/** PA-3C-C1C-01: additive wrapper around findOptimalTaskTimes(), same
 * convention as recommendTaskSlotResult() above -- the underlying
 * function's own internal per-day handling already preserves every day
 * that CAN be computed; this only catches the terminal SolarNoEventError
 * it still throws when literally no day in the requested horizon could be
 * evaluated. */
export function findOptimalTaskTimesResult(
  taskTitle: string,
  context: DailyAssistantContext,
  durationMinutes = 30,
  horizon: PlanningHorizon = 'TODAY',
  customStartDate?: string,
  customEndDate?: string,
  timePreference: TimePreference = 'ANYTIME'
): TaskSlotRecommendationResult {
  try {
    return {
      status: 'OK',
      recommendation: findOptimalTaskTimes(taskTitle, context, durationMinutes, horizon, customStartDate, customEndDate, timePreference),
    };
  } catch (err) {
    if (err instanceof SolarNoEventError) {
      return { status: 'UNAVAILABLE', reason: 'SOLAR_NO_EVENT', solarCondition: err.condition };
    }
    throw err;
  }
}

/**
 * Named-horizon -> day-offsets adapter, extracted verbatim from
 * findOptimalTaskTimes's original inline computation (zero behavior change,
 * still the only caller-facing horizon logic) so packages/recommendation/src/
 * timingSearch.ts can resolve the same horizons without re-deriving this math.
 */
export function resolveHorizonDayOffsets(
  horizon: PlanningHorizon,
  context: DailyAssistantContext,
  customStartDate?: string,
  customEndDate?: string
): number[] {
  const days = horizon === 'NOW' || horizon === 'TODAY' ? 1 : horizon === 'TOMORROW' ? 1 : horizon === 'WEEKEND' ? 2 : 7;
  const dayOffset = horizon === 'TOMORROW' ? 1 : 0;
  const current = localDateForContext(context);
  const currentDayOfWeek = current.getUTCDay();
  const customOffsets = horizon === 'CUSTOM' && customStartDate && customEndDate
    ? buildDateOffsets(current, customStartDate, customEndDate)
    : [];
  const weekendOffsets = horizon === 'WEEKEND'
    ? [
        (6 - currentDayOfWeek + 7) % 7,
        (7 - currentDayOfWeek + 7) % 7,
      ].map((offset, index) => offset === 0 && index === 0 && currentDayOfWeek === 0 ? 7 : offset)
    : [];
  return horizon === 'CUSTOM'
    ? customOffsets
    : horizon === 'WEEKEND'
    ? weekendOffsets
    : Array.from({ length: days }, (_, index) => dayOffset + index);
}

export function findBestTimeForActivity(params: {
  activity: string;
  context: DailyAssistantContext;
  durationMinutes?: number;
  horizon?: PlanningHorizon;
  customStartDate?: string;
  customEndDate?: string;
  timePreference?: TimePreference;
}): TaskSlotRecommendation {
  return findOptimalTaskTimes(
    params.activity,
    params.context,
    params.durationMinutes,
    params.horizon,
    params.customStartDate,
    params.customEndDate,
    params.timePreference
  );
}

/** Generic over any shape carrying these three fields so
 * packages/recommendation/src/timingSearch.ts can rank its own
 * TimingCandidate[] with the exact same day-diversity rule as
 * findOptimalTaskTimes's SEVEN_DAYS path, instead of a second
 * implementation. Runtime behavior for the existing ScoredPlanningOption
 * caller below is unchanged -- this is a type-only generalization. */
/** The order both selectors below use when a caller supplies none: higher
 * `rawScore` first, then the earlier start. findOptimalTaskTimes relies on
 * this default (its rawScore is the whole-duration score); Timing Search
 * passes its own recommendation order instead (AURA-O4-I1,
 * timingSearch.ts compareTimingRecommendations). */
function compareByRawScoreThenStart(a: { rawScore: number; startMinute: number }, b: { rawScore: number; startMinute: number }): number {
  return b.rawScore - a.rawScore || a.startMinute - b.startMinute;
}

export function selectDailyBestPlanningOptions<T extends { dateLabel: string; startMinute: number; rawScore: number }>(
  options: T[],
  limit: number,
  compare: (a: T, b: T) => number = compareByRawScoreThenStart
): T[] {
  const byDate = new Map<string, T>();
  for (const option of options) {
    const existing = byDate.get(option.dateLabel);
    if (!existing || compare(option, existing) < 0) {
      byDate.set(option.dateLabel, option);
    }
  }
  return Array.from(byDate.values()).slice(0, limit);
}

/** Generic for the same reason as selectDailyBestPlanningOptions above --
 * this is the diversity/dedup strategy: sort by `compare` (default: score,
 * then earlier start), drop exact
 * date+time duplicates, then greedily pick options that don't repeat a
 * clock time within 90 minutes or repeat a date already picked, relaxing
 * those two constraints in two more passes if too few survive. */
export function selectDiversePlanningOptions<T extends { dateLabel: string; startMinute: number; rawScore: number; startTime: string }>(
  options: T[],
  limit = 3,
  compare: (a: T, b: T) => number = compareByRawScoreThenStart
): T[] {
  const ranked = options
    .sort(compare)
    .filter((option, index, list) => list.findIndex((item) => item.dateLabel === option.dateLabel && item.startTime === option.startTime) === index);
  const selected: T[] = [];
  for (const option of ranked) {
    const repeatsClockTime = selected.some((item) => Math.abs(item.startMinute - option.startMinute) < 90);
    const repeatsDate = selected.some((item) => item.dateLabel === option.dateLabel);
    if (!repeatsClockTime && !repeatsDate) selected.push(option);
    if (selected.length === limit) return selected;
  }
  for (const option of ranked) {
    const repeatsClockTime = selected.some((item) => Math.abs(item.startMinute - option.startMinute) < 90);
    if (!repeatsClockTime && !selected.includes(option)) selected.push(option);
    if (selected.length === limit) return selected;
  }
  for (const option of ranked) {
    if (!selected.includes(option)) selected.push(option);
    if (selected.length === limit) return selected;
  }
  return selected;
}

export function matchesTimePreference(startMinute: number, preference: TimePreference): boolean {
  const hour = Math.floor(startMinute / 60);
  if (preference === 'MORNING') return hour >= 5 && hour < 12;
  if (preference === 'AFTERNOON') return hour >= 12 && hour < 17;
  if (preference === 'EVENING') return hour >= 17 && hour < 21;
  if (preference === 'NIGHT') return hour >= 21 || hour < 5;
  if (preference === 'WORK_HOURS') return hour >= 9 && hour < 18;
  return true;
}

export function buildDateOffsets(current: Date, startDate: string, endDate: string): number[] {
  const start = parseDateOnly(startDate);
  const end = parseDateOnly(endDate);
  if (!start || !end || end < start) return [];
  const currentDay = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
  const offsets: number[] = [];
  for (let day = start; day <= end; day += 86400000) {
    offsets.push(Math.round((day - currentDay) / 86400000));
  }
  return offsets;
}

function parseDateOnly(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const timestamp = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const date = new Date(timestamp);
  return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]) ? timestamp : null;
}

/** Everyday Timing Flexibility V1 introduced isTimingSensitiveActivity() for
 * catalog activities (muhurtaClassification-based); non-catalog free-text
 * tasks have no classification, so this preserves the pre-existing legacy
 * `significance`/`requiresFreshStart` signal for those. Shared by both the
 * commencement-safety check and (unchanged) scoreCandidate()'s own catalog
 * branch, so the two can't disagree on what counts as commencement-sensitive. */
function isCommencementSensitiveProfile(profile: TaskProfile): boolean {
  return profile.muhurtaClassification
    ? isTimingSensitiveActivity(profile.muhurtaClassification)
    : profile.significance === 'HIGH' || Boolean(profile.requiresFreshStart);
}

export function scoreContinuousBlock(
  candidates: SlotCandidate[],
  profile: TaskProfile,
  start: number,
  end: number,
  dateForMinute?: (minute: number) => Date,
  /** Lunar Intelligence V1 L6.1 -- optional, forwarded verbatim to
   * scoreCandidate() below; see that function's own doc comment. */
  actionPhase?: ActionPhase
): number {
  // Inauspicious Period Precedence Fix V1: explicit interval-overlap safety
  // check against the candidates' OWN [startMinute,endMinute) spans directly
  // -- NOT the array-order/first-match segment resolution below. That
  // resolution can (and, on real dates, did -- see the completion report's
  // reproduction case: Financial Decision, 2026-09-02, 12:15-12:30 PM,
  // entirely inside Rahu Kalam but scored GOOD because it never crossed
  // Abhijit's own end boundary) silently mis-attribute an overlapping
  // Rahu/Yama/Gulika minute to whichever window is checked first, purely
  // because of its position in the underlying WindowSpan array. For a
  // commencement-sensitive profile, ANY overlap with an inauspicious-
  // commencement window hard-excludes the whole requested block, regardless
  // of what a positive Abhijit/Brahma window sharing that same span would
  // otherwise suggest -- independent of window array order (see the
  // permutation regression test).
  if (
    isCommencementSensitiveProfile(profile) &&
    candidates.some((candidate) => isInauspiciousCommencementWindow(candidate.type) && intervalsOverlap(start, end, candidate.startMinute, candidate.endMinute))
  ) {
    return -1;
  }

  const boundaries = [...new Set([start, end, ...candidates.flatMap((candidate) => [candidate.startMinute, candidate.endMinute]).filter((minute) => minute > start && minute < end)])].sort((a, b) => a - b);
  let weighted = 0;
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const segmentStart = boundaries[index];
    const segmentEnd = boundaries[index + 1];
    const candidate = resolveOverlappingCandidate(candidates, segmentStart);
    const segmentScore = candidate ? scoreCandidate(candidate, profile, dateForMinute?.(segmentStart), actionPhase) : 55;
    weighted += segmentScore * (segmentEnd - segmentStart);
  }
  return weighted / (end - start);
}

/** Inauspicious Period Precedence Fix V1: when multiple windows genuinely
 * overlap the same minute (e.g. Abhijit's tail end inside Rahu Kalam's
 * span), prefer whichever is inauspicious-commencement for RANKING
 * purposes too -- not just array position. This keeps an everyday
 * activity's segment honestly reflecting the friction window it's actually
 * (also) inside, rather than silently inheriting a co-occurring Abhijit/
 * Brahma window's higher score merely because that window is checked
 * first in the underlying WindowSpan array. Everyday activities still
 * remain usable (never blocked) here -- this only affects which window's
 * score they're ranked against for that overlapping stretch. Commencement
 * safety itself is handled separately, above, independent of this
 * resolution (a timing-sensitive profile never reaches this loop at all
 * when an overlap exists, via the early return above). */
export function resolveOverlappingCandidate(candidates: SlotCandidate[], minute: number): SlotCandidate | undefined {
  const matches = candidates.filter((item) => containsMinute(item, minute));
  if (matches.length <= 1) return matches[0];
  const cautionMatches = matches.filter((item) => isInauspiciousCommencementWindow(item.type));
  if (cautionMatches.length === 0) return matches[0];
  // PANCH-OVERLAP-01-I1 -- when MORE THAN ONE caution window overlaps the
  // same minute (confirmed real on Wednesdays: Gulika's second half and
  // Rahu Kalam's first half both fall inside Abhijit's span), the previous
  // `matches.find(...)` picked whichever caution type happened to appear
  // first in the candidates array -- itself an incidental array-order
  // dependency, the exact class of bug this whole ticket exists to remove.
  // Same deterministic, policy-neutral tie-break as
  // evaluatePanchangOverlap()'s own primaryCautionWindow (earliest
  // startMinute, then alphabetical type) -- not a religious precedence
  // among Rahu Kalam/Yamaganda/Gulika, which this repository does not
  // document. Single-caution case (the overwhelming majority of overlaps)
  // is byte-identical to before: cautionMatches[0] is the only entry.
  return [...cautionMatches].sort((a, b) => a.startMinute - b.startMinute || a.type.localeCompare(b.type))[0];
}

function buildPlanSummary(candidates: SlotCandidate[], profile: TaskProfile, start: number, end: number, startDate?: Date): string {
  const overlapping = candidates.filter((candidate) => candidate.startMinute < end && candidate.endMinute > start);
  const types = [...new Set(overlapping.map((candidate) => formatWindowLabel(candidate.type)))];
  const frictionMinutes = overlapping.filter((candidate) => isFriction(candidate.type)).reduce((total, candidate) => total + Math.max(0, Math.min(end, candidate.endMinute) - Math.max(start, candidate.startMinute)), 0);
  const muhurta = startDate && overlapping[0] ? evaluateCandidateMuhurta(overlapping[0], profile, startDate).summary : '';
  if (frictionMinutes > 0) return appendMuhurtaSummary(`Mixed quality. This block includes ${frictionMinutes} minutes of higher-friction timing.`, muhurta);
  if (types.length === 1 && types[0] === 'Neutral Flow') return appendMuhurtaSummary('Usable stretch. The full period is Neutral Flow.', muhurta);
  if (types.length === 1) return appendMuhurtaSummary(`Clean ${end - start >= 60 ? `${(end - start) / 60}-hour` : `${end - start}-minute`} stretch in ${types[0]}.`, muhurta);
  return appendMuhurtaSummary(`Strong start, steady finish across ${types.join(' + ')}. No high-friction overlap.`, muhurta);
}

function parseTime(value: string): number {
  const match = value.match(/(\d+):(\d+)\s*(AM|PM)/i);
  if (!match) return 0;
  let hour = Number(match[1]) % 12;
  if (match[3].toUpperCase() === 'PM') hour += 12;
  return hour * 60 + Number(match[2]);
}

export type TaskProfile = {
  activityId?: string;
  type: string;
  icon: string;
  family?: MuhurtaActivityFamily;
  significance: 'LOW' | 'MEDIUM' | 'HIGH';
  requiresFreshStart?: boolean;
  preferredOnlyForHigh?: boolean;
  scores: Partial<Record<SolarWindowType, number>>;
  reason: string;
  neutralReason?: string;
  preferredWindows?: SolarWindowType[];
  acceptableWindows?: SolarWindowType[];
  avoidWindows?: SolarWindowType[];
  activity?: ActivityProfile;
  personalContext?: PersonalMuhurtaContext;
  /** Resolved from activityDefinitions.ts's ActivityDefinition when
   * `activity` is a known catalog activity (see profileFromActivity below).
   * Threaded into evaluateActivityFit() by scoreCandidate() so the
   * rule-pack-aware evaluation path (muhurtaRulePacks.ts) can run when the
   * legacy family has no legitimate data -- see auraFitEngine.ts's own doc
   * comment on evaluateActivityFit's `classification` param. */
  muhurtaClassification?: MuhurtaClassification;
};

export type SlotCandidate = {
  startMinute: number;
  endMinute: number;
  type: SolarWindowType;
  label: string;
};

function buildTaskRecommendation(
  taskTitle: string,
  profile: TaskProfile,
  state: TaskSlotRecommendation['recommendationState'],
  candidate: SlotCandidate | undefined,
  startMinute: number,
  durationMinutes: number,
  context: DailyAssistantContext,
  windows: WindowSpan[]
): TaskSlotRecommendation {
  const safeCandidate = candidate ?? { startMinute, endMinute: startMinute + durationMinutes, type: 'NEUTRAL' as SolarWindowType, label: 'Neutral Flow' };
  const start = state === 'BEST_NOW' || state === 'AVOID' || state === 'SCHEDULED' || state === 'NO_FIT' || (state !== 'BETTER_LATER' && state === 'NEXT_BEST' && startMinute > safeCandidate.startMinute)
    ? startMinute
    : safeCandidate.startMinute;
  const end = Math.min(safeCandidate.endMinute, start + durationMinutes);
  const availableMinutes = Math.max(0, end - start);
  const startsAtLocal = localDateTimeForMinute(context, start);
  const endsAtLocal = localDateTimeForMinute(context, end);
  const nextAvoid = rankAvoidWindows(windows).find((window) => window.startMinutes >= start) ?? rankAvoidWindows(windows)[0] ?? null;
  const startDate = localInstantForMinute(context, start);
  const bestTodayCandidate = findBestWindowToday(windows, profile, start, durationMinutes, context);
  const score = scoreCandidate(safeCandidate, profile, startDate);
  const muhurta = evaluateCandidateMuhurta(safeCandidate, profile, startDate);
  const activityFit: TaskSlotRecommendation['activityFit'] = state === 'AVOID'
    ? 'UNSUITABLE'
    : safeCandidate.type === 'NEUTRAL'
      ? profile.significance === 'LOW' ? 'SUITABLE' : 'NEUTRAL'
      : score >= 90 ? 'IDEAL' : score >= 70 ? 'SUITABLE' : 'NEUTRAL';
  const windowQuality: TaskSlotRecommendation['windowQuality'] = state === 'AVOID'
    ? 'AVOID'
    : safeCandidate.type === 'NEUTRAL'
      ? 'NEUTRAL'
      : score >= 90 ? 'BEST' : score >= 70 ? 'GOOD' : 'NEUTRAL';
  const recommendationLabel = state === 'BEST_NOW'
    ? (windowQuality === 'BEST' ? 'Best Time Now' : 'Good Time Now')
    : state === 'AVOID' ? 'Not Ideal' : state === 'SCHEDULED' ? 'Scheduled Time' : state === 'NO_FIT' ? 'No Usable Window' : 'Better Later';

  return {
    taskTitle,
    activityType: profile.type,
    activityIcon: profile.icon,
    activityFit,
    timeStatus: state === 'BEST_NOW' ? 'NOW' : state === 'SCHEDULED' || state === 'AVOID' || state === 'NO_FIT' ? 'SCHEDULED' : 'UPCOMING',
    windowQuality,
    durationMinutes,
    durationFits: availableMinutes >= durationMinutes,
    availableMinutes,
    recommendationState: state,
    recommendationLabel,
    bestWindowToday: state === 'BEST_NOW' && bestTodayCandidate
      ? buildWindowTodayOption(bestTodayCandidate, profile, start, durationMinutes, context)
      : null,
    bestWindow: {
      startMinute: start,
      endMinute: end,
      startTime: formatMinute(start),
      endTime: formatMinute(end),
      label: formatWindowLabel(safeCandidate.type),
      reason: state === 'NO_FIT'
        ? `This ${durationMinutes}-minute task does not fit inside the available ${availableMinutes}-minute period.`
        : state === 'AVOID'
        ? `This falls within ${formatWindowLabel(safeCandidate.type)}. ${profile.type} is better placed in a lower-friction window.`
        : appendMuhurtaSummary(
            state === 'BETTER_LATER' || state === 'NEXT_BEST'
              ? `Your earlier ideal window has passed. ${reasonForProfile(safeCandidate.type, profile)}`
              : reasonForProfile(safeCandidate.type, profile),
            muhurta.summary
          ),
    },
    avoidWindow: profile.significance === 'HIGH' && nextAvoid && nextAvoid.startMinutes > start
      ? { startMinute: nextAvoid.startMinutes, endMinute: nextAvoid.endMinutes, startTime: formatMinute(nextAvoid.startMinutes), endTime: formatMinute(nextAvoid.endMinutes), label: formatWindowLabel(nextAvoid.type), reason: 'High-friction window. Better for routine cleanup than fresh commitments.' }
      : null,
    calendar: { title: taskTitle, startsAtLocal, endsAtLocal, googleCalendarUrl: buildGoogleCalendarUrl(taskTitle, startsAtLocal, endsAtLocal) },
  };
}

function findBestWindowToday(
  windows: WindowSpan[],
  profile: TaskProfile,
  currentMinute: number,
  durationMinutes: number,
  context: DailyAssistantContext
): SlotCandidate | undefined {
  return buildSlotCandidates(windows)
    .filter((candidate) => candidate.startMinute > currentMinute)
    .filter((candidate) => candidate.type !== 'NEUTRAL' && !isFriction(candidate.type))
    .filter((candidate) => candidate.endMinute - candidate.startMinute >= durationMinutes)
    .filter((candidate) => scoreCandidate(candidate, profile, localInstantForMinute(context, candidate.startMinute)) >= 85)
    .sort((a, b) => scoreCandidate(b, profile, localInstantForMinute(context, b.startMinute)) - scoreCandidate(a, profile, localInstantForMinute(context, a.startMinute)) || a.startMinute - b.startMinute)[0];
}

function buildWindowTodayOption(
  candidate: SlotCandidate,
  profile: TaskProfile,
  currentMinute: number,
  durationMinutes: number,
  context: DailyAssistantContext
) {
  const endMinute = Math.min(candidate.endMinute, candidate.startMinute + durationMinutes);
  const startsAtDate = localInstantForMinute(context, candidate.startMinute);
  const startsAtLocal = localDateTimeForMinute(context, candidate.startMinute);
  const endsAtLocal = localDateTimeForMinute(context, endMinute);
  return {
    startMinute: candidate.startMinute,
    endMinute,
    startTime: formatMinute(candidate.startMinute),
    endTime: formatMinute(endMinute),
    startsInMinutes: Math.max(0, candidate.startMinute - currentMinute),
    label: formatWindowLabel(candidate.type),
    reason: appendMuhurtaSummary(reasonForProfile(candidate.type, profile), evaluateCandidateMuhurta(candidate, profile, startsAtDate).summary),
    googleCalendarUrl: buildGoogleCalendarUrl(profile.type, startsAtLocal, endsAtLocal),
  };
}

export function buildSlotCandidates(windows: WindowSpan[]): SlotCandidate[] {
  const candidates: SlotCandidate[] = windows.map((window) => ({ startMinute: window.startMinutes, endMinute: window.endMinutes, type: window.type, label: window.label }));
  const boundaries = [0, ...windows.flatMap((window) => [window.startMinutes, window.endMinutes]), 1440].sort((a, b) => a - b);
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const startMinute = boundaries[index];
    const endMinute = boundaries[index + 1];
    const midpoint = startMinute + (endMinute - startMinute) / 2;
    if (endMinute > startMinute && !windows.some((window) => containsMinute(window, midpoint))) {
      candidates.push({ startMinute, endMinute, type: 'NEUTRAL', label: 'Neutral Flow' });
    }
  }
  return candidates;
}

/** Everyday Timing Flexibility V1: for everyday/reversible activities,
 * Panchang should RANK real availability rather than RESTRICT it -- only
 * commencement-sensitive/consequential activities keep the hard exclusion
 * in scoreCandidate() below. Reuses the existing MuhurtaClassification
 * signal (evaluationDepth + timingSensitivity.start) that already drives
 * Muhurtham-eligibility gating elsewhere, rather than introducing a new
 * taxonomy. An activity with no classification is treated as sensitive
 * (fail safe toward the existing strict behavior). */
export function isTimingSensitiveActivity(classification: MuhurtaClassification | undefined): boolean {
  if (!classification) return true;
  if (classification.evaluationDepth === 'DEEP' || classification.evaluationDepth === 'CEREMONIAL') return true;
  if (classification.timingSensitivity.start === 'HIGH') return true;
  return false;
}

export function scoreCandidate(
  candidate: SlotCandidate,
  profile: TaskProfile,
  date?: Date,
  /** Lunar Intelligence V1 L6.1 -- an explicit, optional occurrence/evaluation
   * input (packages/muhurta/src/actionPhase.ts), never inferred here. Omitted
   * by every existing caller of scoreCandidate() except the score-producing
   * path reached from Muhurtham Finder (via evaluateTimingCandidate() ->
   * scoreContinuousBlock(), packages/recommendation/src/timingSearch.ts),
   * which is the one workflow the Lunar Intelligence V1 L5.1 audit established
   * as a SAFE_START_WORKFLOW. This function makes no decision about the
   * value; it only forwards whatever it receives (or nothing) to
   * evaluateActivityFit() below, exactly like every other param here -- see
   * that function's own optional actionPhase param for the identical
   * contract. */
  actionPhase?: ActionPhase
): number {
  if (profile.activity && date) {
    // Inauspicious Period Precedence Fix V1: canonical safety net, checked
    // BEFORE consulting the catalog's own avoidWindowTypes -- a
    // commencement-sensitive activity is never scored positively during
    // Rahu Kalam/Yamaganda/Gulika regardless of how that activity's catalog
    // entry happens to classify the window (avoid/acceptable/recommended).
    // This is deliberate defense-in-depth: Engagement Ceremony's own catalog
    // entry listed GULIKA under recommendedWindowTypes before this fix (now
    // corrected in personalizedTasks.ts), but the canonical engine must
    // protect a significant commencement even if a FUTURE catalog entry is
    // misconfigured the same way -- catalog data alone was never meant to be
    // the only thing standing between a significant commencement and Rahu/
    // Yama/Gulika.
    if (isTimingSensitiveActivity(profile.muhurtaClassification) && isInauspiciousCommencementWindow(candidate.type)) return -100;
    const fit = evaluateActivityFit({
      activity: profile.activity,
      date,
      windowType: candidate.type,
      personalContext: profile.personalContext,
      classification: profile.muhurtaClassification,
      actionPhase,
    });
    const isAvoidWindow = profile.activity.avoidWindowTypes.includes(candidate.type) && !profile.activity.allowDuringAvoidWindow && fit.score < 55;
    if (isAvoidWindow && isTimingSensitiveActivity(profile.muhurtaClassification)) return -100;
    return fit.score;
  }
  const base = profile.avoidWindows?.includes(candidate.type)
    ? profile.significance === 'LOW' && !profile.requiresFreshStart ? 30 : -100
    : profile.scores[candidate.type] !== undefined
    ? profile.scores[candidate.type]!
    : isFriction(candidate.type)
    ? profile.significance === 'LOW' ? 65 : profile.significance === 'MEDIUM' ? 25 : -100
    : 55;
  if (!date || base < 0) return base;
  const muhurta = evaluateCandidateMuhurta(candidate, profile, date);
  return Math.max(0, Math.min(100, base + muhurta.modifier));
}

export function containsMinute(window: { startMinutes?: number; endMinutes?: number; startMinute?: number; endMinute?: number }, minute: number): boolean {
  const start = window.startMinute ?? window.startMinutes;
  const end = window.endMinute ?? window.endMinutes;
  if (start === undefined || end === undefined) return false;
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function isFriction(type: SolarWindowType): boolean {
  return type === 'RAHU_KALAM' || type === 'YAMA';
}

function clampMinute(minute: number): number {
  return Math.min(1439, Math.max(0, Math.round(minute)));
}

function findWindow(windows: WindowSpan[], type: SolarWindowType): WindowSpan | undefined {
  return windows.find((window) => window.type === type);
}

function rankAvoidWindows(windows: WindowSpan[]): WindowSpan[] {
  return [...windows]
    .filter((window) => window.type === 'RAHU_KALAM' || window.type === 'YAMA')
    .sort((a, b) => (a.type === 'RAHU_KALAM' ? -1 : 1) - (b.type === 'RAHU_KALAM' ? -1 : 1));
}

export function evaluateCandidateMuhurta(candidate: SlotCandidate, profile: TaskProfile, date: Date) {
  return evaluateMuhurta({
    taskTitle: profile.type,
    date,
    windowType: candidate.type,
    family: profile.family,
  });
}

function appendMuhurtaSummary(base: string, muhurtaSummary: string): string {
  if (!muhurtaSummary || muhurtaSummary === 'Panchanga factors are neutral for this activity.') return base;
  return `${base} ${muhurtaSummary}`;
}

export function profileFromActivity(activity: ActivityProfile): TaskProfile {
  return {
    activityId: activity.id,
    type: activity.title,
    icon: activity.icon,
    family: familyForActivityProfile(activity),
    significance: activity.significance,
    requiresFreshStart: activity.requiresFreshStart,
    muhurtaClassification: getActivityDefinition(activity)?.muhurta,
    scores: {},
    reason: activity.description,
    neutralReason: activity.significance === 'HIGH'
      ? `${activity.title} is workable in a neutral window, but Aura will still prefer a stronger opening when one is available.`
      : activity.description,
    preferredWindows: activity.recommendedWindowTypes,
    acceptableWindows: activity.acceptableWindowTypes,
    avoidWindows: activity.avoidWindowTypes,
    activity,
  };
}

export function classifyTask(taskTitle: string): TaskProfile {
  const activity = findActivityIntent(taskTitle);
  if (activity) return profileFromActivity(activity);

  const title = taskTitle.toLowerCase();
  if (/(start|begin|take|go on).*(journey|trip|road trip|flight|train|vacation|pilgrimage)|journey start|travel start|relocat|move to a new home/.test(title)) return { type: 'Start a journey', icon: '🚗', family: 'JOURNEY_START', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 98, GULIKA: 76, NEUTRAL: 62 }, reason: 'A favorable start supports a smooth, intentional journey.', neutralReason: 'A neutral period is workable for travel, but not a preferred start.', preferredWindows: ['ABHIJIT'], acceptableWindows: ['GULIKA', 'NEUTRAL'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(date|dating|romantic|ask someone out|meet someone new|relationship|partner|proposal|engagement|anniversary)/.test(title)) return { type: 'Dating & relationships', icon: '❤️', family: 'RELATIONSHIP', significance: 'MEDIUM', scores: { ABHIJIT: 88, GULIKA: 84, NEUTRAL: 78, BRAHMA: 72 }, reason: 'Favorable, open energy supports meaningful connection.', neutralReason: 'A neutral period is comfortable for a date or social connection.', preferredWindows: ['ABHIJIT', 'GULIKA', 'NEUTRAL'], acceptableWindows: ['BRAHMA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(party|partying|celebration|concert|movie|theatre|night out|clubbing|social gathering|dinner with friends|game night)/.test(title)) return { type: 'Party & social time', icon: '🎉', family: 'SOCIAL', significance: 'LOW', scores: { NEUTRAL: 88, GULIKA: 82, ABHIJIT: 74, YAMA: 68, RAHU_KALAM: 65 }, reason: 'Social energy is best used for connection and enjoyment.', neutralReason: 'This is a flexible activity; choose a comfortable time and enjoy it.', preferredWindows: ['NEUTRAL', 'GULIKA'], acceptableWindows: ['ABHIJIT', 'YAMA', 'RAHU_KALAM'] };
  if (/(financial|finance|investment|invest|loan|property|purchase|buy|sell|contract|pay debt|transfer money|open account)/.test(title)) return { type: 'Financial decision', icon: '💰', family: 'FINANCE', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 100, GULIKA: 72, NEUTRAL: 58 }, reason: 'A strong, clear window is preferable for financial commitments.', neutralReason: 'Use neutral time for research and preparation, not the final commitment.', preferredWindows: ['ABHIJIT'], acceptableWindows: ['GULIKA', 'NEUTRAL'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(start|begin|launch|open|new project|new business|new job|new course|renovation|new habit|marriage|wedding)/.test(title)) return { type: 'New beginning', icon: '🚀', family: 'NEW_BEGINNING', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 100, BRAHMA: 90, GULIKA: 74, NEUTRAL: 58 }, reason: 'New beginnings benefit from a clear, favorable start.', neutralReason: 'Use this time to prepare; make the formal start in a stronger window.', preferredWindows: ['ABHIJIT', 'BRAHMA'], acceptableWindows: ['GULIKA', 'NEUTRAL'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(walk|cycling|swim|yoga|stretch|massage|spa|digital detox|journal|sleep preparation|early bedtime)/.test(title)) return { type: 'Wellbeing', icon: '🌿', family: 'WELLBEING', significance: 'LOW', scores: { NEUTRAL: 88, BRAHMA: 86, GULIKA: 78, ABHIJIT: 76 }, reason: 'A restorative activity supports balance and recovery.', neutralReason: 'This is a flexible, restorative activity that fits now.', preferredWindows: ['NEUTRAL', 'BRAHMA'], acceptableWindows: ['GULIKA', 'ABHIJIT', 'RAHU_KALAM', 'YAMA'] };
  if (/(learn|course|read|book|exam|language|practice|certification|music|art)/.test(title)) return { type: 'Learning', icon: '📚', family: 'LEARNING', significance: 'MEDIUM', scores: { BRAHMA: 92, ABHIJIT: 88, NEUTRAL: 76, GULIKA: 72 }, reason: 'Steady concentration supports learning and skill development.', neutralReason: 'A neutral period is suitable for consistent practice.', preferredWindows: ['BRAHMA', 'ABHIJIT', 'NEUTRAL'], acceptableWindows: ['GULIKA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(tea|coffee|break|snack)/.test(title)) return { type: 'Tea break', icon: '☕', significance: 'LOW', scores: { NEUTRAL: 90, GULIKA: 65 }, reason: 'A short reset fits well here.', neutralReason: 'A short break does not require an auspicious starting window.', preferredWindows: ['NEUTRAL', 'GULIKA'], acceptableWindows: ['BRAHMA', 'ABHIJIT', 'RAHU_KALAM', 'YAMA'] };
  if (/(rest|nap|recover|sleep|wind down)/.test(title)) return { type: 'Rest', icon: '😴', significance: 'LOW', scores: { NEUTRAL: 90, BRAHMA: 70 }, reason: 'A recovery period supports rest and reset.', neutralReason: 'Recovery and low-stimulation time fit well here.', preferredWindows: ['NEUTRAL', 'BRAHMA'], acceptableWindows: ['GULIKA', 'ABHIJIT'] };
  if (/(meditat|breath|mindful|prayer)/.test(title)) return { type: 'Meditation', icon: '🧘', significance: 'LOW', scores: { BRAHMA: 100, NEUTRAL: 85 }, reason: 'A calmer period supports reflection and reset.', neutralReason: 'A quiet neutral period is suitable for stillness.', preferredWindows: ['BRAHMA', 'NEUTRAL'], acceptableWindows: ['GULIKA', 'ABHIJIT'] };
  if (/(workout|training|lift|lifting|run|gym|exercise|heavy)/.test(title)) return { type: 'Heavy workout', icon: '🏋️', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 100, NEUTRAL: 62, GULIKA: 58 }, reason: 'Peak solar energy supports high physical output.', neutralReason: 'A neutral period is suitable for a workout, although it is not a peak-performance window.', preferredWindows: ['ABHIJIT', 'NEUTRAL'], acceptableWindows: ['GULIKA', 'BRAHMA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(deep work|focus|coding|code|research|study|write|writing)/.test(title)) return { type: 'Deep work', icon: '🧠', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 100, BRAHMA: 94, NEUTRAL: 66, GULIKA: 60 }, reason: 'Good conditions support sustained concentration.', neutralReason: 'A neutral period can support focused work without a special Panchang advantage.', preferredWindows: ['ABHIJIT', 'BRAHMA'], acceptableWindows: ['NEUTRAL', 'GULIKA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(meeting|1-on-1|one-on-one|call|interview|pitch|presentation|decision)/.test(title)) return { type: 'Important meeting', icon: '💼', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 96, GULIKA: 76, NEUTRAL: 70 }, reason: 'A favorable window supports clear communication and decisive outcomes.', neutralReason: 'A neutral period is workable for a meeting, without a special advantage.', preferredWindows: ['ABHIJIT'], acceptableWindows: ['GULIKA', 'NEUTRAL'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(creative|brainstorm|design|idea)/.test(title)) return { type: 'Creative work', icon: '✍️', significance: 'HIGH', scores: { ABHIJIT: 88, BRAHMA: 84, NEUTRAL: 78, GULIKA: 70 }, reason: 'Favorable flow gives creative work room to develop.', neutralReason: 'A neutral period is still suitable for creative work.', preferredWindows: ['ABHIJIT', 'BRAHMA', 'NEUTRAL'], acceptableWindows: ['GULIKA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
  if (/(admin|email|communication|inbox|message|invoice|cleanup|organize|errand|expense|filing|paperwork|documentation|docs|document)/.test(title)) return { type: 'Admin', icon: '📋', significance: 'LOW', scores: { NEUTRAL: 90, GULIKA: 82 }, reason: 'Routine work fits well here.', neutralReason: 'Suitable for routine, lower-intensity work.', preferredWindows: ['NEUTRAL', 'GULIKA'], acceptableWindows: ['RAHU_KALAM', 'YAMA', 'BRAHMA', 'ABHIJIT'] };
  return { type: 'Focused work', icon: '🎯', significance: 'HIGH', preferredOnlyForHigh: true, scores: { ABHIJIT: 95, BRAHMA: 84, NEUTRAL: 68, GULIKA: 62 }, reason: 'A favorable window supports focused execution.', neutralReason: 'A neutral period is usable for focused work, without a meaningful Panchang advantage.', preferredWindows: ['ABHIJIT', 'BRAHMA'], acceptableWindows: ['NEUTRAL', 'GULIKA'], avoidWindows: ['RAHU_KALAM', 'YAMA'] };
}

function reasonForProfile(windowType: SolarWindowType, profile: TaskProfile): string {
  if (windowType === 'ABHIJIT') return profile.reason;
  if (windowType === 'BRAHMA') return profile.type === 'Meditation' ? profile.reason : 'Quiet pre-dawn energy supports calm, deliberate work.';
  if (windowType === 'GULIKA') return 'Steady compounding energy suits practice, follow-through, and repeatable work.';
  if (isFriction(windowType)) return profile.significance === 'LOW' ? (profile.neutralReason ?? profile.reason) : 'Better later for this significant activity; routine work is fine during this period.';
  if (windowType === 'NEUTRAL') return profile.neutralReason ?? profile.reason;
  return profile.reason;
}

export function normalizeTaskTitle(taskTitle: string): string {
  const trimmed = String(taskTitle || '').replace(/\s+/g, ' ').trim();
  return trimmed || 'Focused work block';
}

export function formatWindowLabel(type: SolarWindowType): string {
  if (type === 'ABHIJIT') return 'Abhijit Muhurta';
  if (type === 'BRAHMA') return 'Brahma Muhurta';
  if (type === 'GULIKA') return 'Gulika steady window';
  if (type === 'RAHU_KALAM') return 'Rahu Kalam';
  if (type === 'YAMA') return 'Yama Gandam';
  return 'Neutral Flow';
}

export function formatMinute(totalMinutes: number): string {
  const wrapped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hour24 = Math.floor(wrapped / 60);
  const minute = wrapped % 60;
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minute).padStart(2, '0')} ${period}`;
}

function localDateTimeForMinute(context: DailyAssistantContext, minuteOfDay: number): string {
  return localInstantForMinute(context, minuteOfDay).toISOString();
}

export function localInstantForMinute(context: DailyAssistantContext, minuteOfDay: number): Date {
  const localDate = localDateForContext(context);
  const localTimestamp = Date.UTC(
    localDate.getUTCFullYear(),
    localDate.getUTCMonth(),
    localDate.getUTCDate(),
    Math.floor(minuteOfDay / 60),
    minuteOfDay % 60,
    0,
    0
  );
  return localTimestampToUtcInstant(context.timezone, localTimestamp, context.tzOffsetMinutes);
}

export function buildGoogleCalendarUrl(title: string, startsAtIso: string, endsAtIso: string): string {
  const compact = (value: string) => value.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: title,
    dates: `${compact(startsAtIso)}/${compact(endsAtIso)}`,
    details: 'Scheduled by AuraSchedule during a recommended solar flow window.',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
