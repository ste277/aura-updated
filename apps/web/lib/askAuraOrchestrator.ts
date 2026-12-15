/**
 * Ask Aura Orchestration V1 -- the ONLY place a ParsedAskAuraRequest turns
 * into a real answer. Architecture rule (brief section 6): every branch
 * below calls an EXISTING domain entry point (runTimingSearch,
 * findEverydaySharedTiming, handleMuhurthamSearchBody/
 * handleSharedMuhurthamSearchBody, getPanchangForDate, getActionCards) and
 * only adapts its output into presentation text/cards -- nothing here
 * re-scores, re-ranks, or recomputes Panchang/Muhurta/Aura Fit.
 *
 * This module is the I/O boundary (DB lookups for SavedPeople, the
 * session-resolved DailyAssistantContext) that packages/recommendation/src/
 * askAuraIntent.ts's pure parser deliberately stays free of.
 */

import {
  AskAuraIntent,
  AskAuraScope,
  AskFollowUpKind,
  AskHorizonPhrase,
  AskPanchangField,
  ASK_AURA_STARTERS,
  ASK_AURA_TRY_GENERAL,
  ParsedAskAuraRequest,
  parseFollowUpChange,
} from '../../../packages/recommendation/src/askAuraIntent';
import { DailyAssistantContext, localDateForContext, profileFromActivity, resolveHorizonDayOffsets } from '../../../packages/recommendation/src/dailyAssistant';
import { labelForRawScore, nearbyCheckInstants, rahuYamaStartNote, runTimingSearch, timingLabelBand, timingLabelStrength, topPickNote, TimingCandidate, TimingSearchRequest, TimingSearchResponse, TimingTimePreference } from '../../../packages/recommendation/src/timingSearch';
import { evaluateEverydaySharedCandidate, findEverydaySharedTiming } from '../../../packages/recommendation/src/everydayTimingFit';
import { getActionCards, getActivityDiscoveryCards } from '../../../packages/recommendation/src/actionCards';
import { describeCautionOverlaps, formatCautionOverlapList } from '../../../packages/panchang/src/windowOverlap';
import { isInauspiciousCommencementWindow, type SolarWindowType } from '../../../packages/panchang/src/windows';
import { isSuitableOpportunity } from './constrainedTimingSearch';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { handleMuhurthamSearchBody, handleSharedMuhurthamSearchBody } from './muhurthamSearchRequest';
import { evaluateMuhurthamCandidateAt, isSupportedMuhurthamActivity, MuhurthamCandidateCheckOutcome, MuhurthamDateCandidate, MuhurthamSearchResult } from '../../../packages/recommendation/src/muhurthamFinder';
import { formatMuhurtaReason } from '../../../packages/muhurta/src/muhurtaReasonFormat';
import { summarizeReasonsPlainly } from '../../../packages/muhurta/src/muhurtaPlainLanguage';
import { getPanchangForDate } from '../../../packages/panchang/src/panchangDay';
import { isSolarError } from '../../../packages/astronomy/src/ephemeris';
import { localDateTimeToUTC } from '../../../packages/panchang/src/localDate';
import { chartDetailsRequiredMessage, natalContextForSavedPerson } from './savedPersonNatalContext';
import { listSavedPeople, SavedPerson, User } from './db';
import { CITY_OPTIONS, CityOption } from './cities';
import { resolveTzOffsetMinutes, addDaysToDateStr } from './timezone';
import { buildPersonalDailyGuidance } from './dailyGuidanceOrchestrator';
import { mapGuidanceToBestForYouItems } from './bestForYouViewModel';
import { buildForwardPlannerRequest, buildForwardPlannerResult, ForwardPlannerOption } from './forwardPlannerOrchestrator';
import { resolveForwardPlannerRange, ForwardPlannerHorizon } from './forwardPlanner';
import { buildWhyAuraExplanation } from './whyAuraViewModel';
import {
  buildStyleGuidance,
  calendarDateInTimeZone,
  GEMSTONE_QUESTION_REPLY,
  GEMSTONE_CAVEAT,
  isStyleGuidanceAvailable,
  parseIsoDate,
  varaNameForCivilDate,
  type GregorianDate,
  type StyleGuidance,
} from '../../../packages/numerology/src';

// ============================================================
// Structured response model (brief section 17).
// ============================================================

export type AskAuraCardType = 'ACTIVITY_OPTIONS' | 'TIMING_RESULT' | 'PANCHANG_SUMMARY' | 'MUHURTHAM_RESULTS' | 'CLARIFICATION' | 'FORWARD_PLAN_RESULT' | 'STYLE_GUIDANCE';

export interface AskAuraCard {
  type: AskAuraCardType;
  [key: string]: unknown;
}

// OPEN_TIMELINE opens the Panchang/solar-window arc dial (Timeline.tsx) --
// correct for GOOD_RIGHT_NOW's own window-based activity-discovery cards
// below, but wrong for TODAY_GUIDANCE's "See all activities" (that action
// is about the user's own planned/prioritized day, not window discovery),
// so TODAY_GUIDANCE uses the distinct OPEN_HOME_TIMELINE instead, which
// AskAuraView routes to the real Home timeline.
export type AskAuraActionType = 'PLAN_THIS' | 'CREATE_MOMENT' | 'OPEN_PLAN' | 'OPEN_TIMELINE' | 'OPEN_HOME_TIMELINE' | 'OPEN_PANCHANG' | 'OPEN_MUHURTHAM' | 'SCHEDULE_FORWARD_PLAN' | 'OPEN_PEOPLE';

export interface AskAuraAction {
  type: AskAuraActionType;
  label: string;
  /** Only for PLAN_THIS/CREATE_MOMENT -- the exact fields the existing
   * Plan/AuraMoment creation pipelines already accept (brief section 24/25:
   * "Reuse existing Plan pipeline" / "Reuse existing AuraMoment creation" --
   * never a new Ask-specific save endpoint). */
  planPayload?: {
    title: string;
    activityType: string;
    icon?: string | null;
    plannedStartAt: string;
    plannedEndAt: string;
    durationMinutes: number;
    windowType: string;
    windowLabel?: string;
    matchLabel?: string;
    recommendation?: string;
    /** Ask Aura Event Location V1, PR B -- the SAME coordinate-free
     * {cityName, timezone} snapshot shape POST /api/plans already accepts
     * (plansRequest.ts's parseEventLocationSnapshot -- PlanEventLocation in
     * planFormatting.ts is the identical shape, reused here rather than a
     * new type). AskAuraView.tsx forwards planPayload verbatim as the POST
     * body, so this field reaches the API for free once populated here.
     * Only ever set from the RESOLVED eventLocation already on the result
     * (never re-derived from locationQuery at save time -- see
     * buildMuhurthamCheckResponse). Absent for every non-ceremonial or
     * no-location result, exactly as before this PR. */
    eventLocation?: { cityName: string; timezone: string };
    // Planned Activity Canonical Identity Propagation V1 -- the already-
    // resolved canonical ActivityProfile.id for this action's own activity
    // (the same strict FULL_ACTIVITY_CATALOG.find(...) resolution every
    // handler below already performs for momentPayload.activityId), or
    // null when the request didn't resolve to a known catalog activity.
    // AskAuraView.tsx forwards planPayload verbatim as the POST body, so
    // this field reaches POST /api/plans for free once populated here.
    activityId?: string | null;
  };
  momentPayload?: {
    activityId: string;
    startAt: string;
    endAt: string;
    savedPersonId?: string;
  };
  /** Ask Aura FORWARD_PLAN V1 -- SCHEDULE_FORWARD_PLAN's own payload.
   * Deliberately NOT a `planPayload` (never the unprotected direct-save
   * PLAN_THIS path -- see handleForwardPlan's own doc comment): the client
   * (AskAuraView.tsx's runAction) uses this to re-run the EXACT SAME
   * CHECK-before-save sequence ForwardPlannerView.tsx's own handleSchedule
   * already established (POST /api/timing-search mode:CHECK for this exact
   * candidateStart, then saveUpcomingPlanFromCandidate) -- never a stale
   * candidate saved directly. */
  forwardPlanPayload?: {
    activityId: string;
    durationMinutes: number;
    candidateStart: string;
  };
  activityId?: string;
}

export interface AskAuraResponse {
  intent: AskAuraIntent;
  message: string;
  cards?: AskAuraCard[];
  actions?: AskAuraAction[];
  /** Carried back to the client and echoed on the NEXT request so a
   * follow-up ("What about morning?", "Why?") can resolve without the
   * server re-deriving conversational state (brief section 15: "a small
   * structured conversation context", never raw chat history as product
   * state). */
  context?: ParsedAskAuraRequest;
}

export interface AskAuraOrchestratorDeps {
  userId: string;
  /** Ask Aura V1 -- TODAY_GUIDANCE/FORWARD_PLAN V1: the full session user,
   * needed because `buildPersonalDailyGuidance`/`buildForwardPlannerResult`
   * both require a complete `User` (birthDate/birthTime/birthTimezone/etc.),
   * not just `userId`+`DailyAssistantContext` -- route.ts already fetches
   * this via `getUserById` before calling orchestrateAskAura, so this is
   * the same object, never a second DB lookup. Every one of the 9
   * pre-existing intents continues to ignore this field entirely. */
  user: User;
  context: DailyAssistantContext;
  /** The client's own current Panchang window (the SAME value Home computes
   * and already sends today, page.tsx's activeType) -- GOOD_RIGHT_NOW reuses
   * it directly rather than recomputing Panchang windows a second time here
   * (brief section 7: "same source of truth as Home Good Right Now"). */
  activeWindow: string;
  /** Ask Aura Event Location V1 -- the resolved CityOption for THIS
   * request's explicit "in <location>" phrase (parsed.locationQuery),
   * already resolved server-side (resolveEventLocationQuery below) by the
   * caller (route.ts) BEFORE orchestration -- undefined when no location
   * phrase was stated, or when one was stated but did not resolve against
   * CITY_OPTIONS. Only ever consulted by the ceremonial (Muhurtham)
   * handlers below; every everyday handler ignores this field entirely
   * (brief section 2: V1 Event Location is ceremonial-only). */
  eventLocation?: CityOption;
  /** AURA-HOME-FIX-02 -- the owner's everyday FIND through the SAME
   * constrained evaluation Find a Time uses (saved availability + existing
   * plans as hard constraints, work hours as a soft preference:
   * lib/constrainedTimingSearch.ts). route.ts always supplies it, so Ask
   * Aura and Find a Time agree for equivalent inputs. Optional only so the
   * DB-free orchestrator tests keep calling the bare engine. */
  constrainedTimingSearch?: (request: TimingSearchRequest) => Promise<TimingSearchResponse>;
}

/**
 * Ask Aura Event Location V1 -- resolves a free-text "in <location>"
 * capture (askAuraIntent.ts's extractLocationQuery(), never resolved by
 * the parser itself -- that file stays I/O-free) against the SAME curated
 * CITY_OPTIONS list Muhurtham Finder's own location picker already uses
 * (brief section 3/11) -- no geocoding, no second city database, no new
 * EventLocation domain type.
 *
 * findCity() (cities.ts) itself is an exact, case-sensitive `===` match --
 * correct for the picker's own dropdown, which always supplies an exact
 * CITY_OPTIONS.cityName string, but wrong for natural chat text ("in
 * chennai" must resolve the same as "in Chennai"). The smallest safe fix
 * is added HERE, at the Ask Aura boundary, rather than loosening findCity/
 * CITY_OPTIONS globally (brief section 11/38): case-insensitive matching,
 * plus matching against the city name with any ", <Country>" suffix
 * stripped, so a natural "in New York" resolves CITY_OPTIONS' own "New
 * York, USA" entry the same way the picker's UI label already reads to a
 * user. CITY_OPTIONS itself is never modified or duplicated.
 */
function normalizeCityKey(name: string): string {
  return name.split(',')[0].trim().toLowerCase();
}

export function resolveEventLocationQuery(query: string): CityOption | undefined {
  const key = normalizeCityKey(query);
  if (!key) return undefined;
  return CITY_OPTIONS.find((c) => normalizeCityKey(c.cityName) === key);
}

// ============================================================
// Horizon phrase -> real calendar range (brief section 22). The ONLY date
// math in this feature -- reuses localDateForContext/
// resolveHorizonDayOffsets from dailyAssistant.ts, the exact functions the
// real engines already use for "today"/"this weekend", rather than
// reimplementing timezone-aware date arithmetic here.
// ============================================================

function formatLocalDate(date: Date, dayOffset = 0): string {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth();
  const d = date.getUTCDate() + dayOffset;
  const shifted = new Date(Date.UTC(y, m, d));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

export function resolveHorizonToDateRange(
  phrase: AskHorizonPhrase | undefined,
  customDate: string | undefined,
  context: DailyAssistantContext
): { start: string; end: string } {
  const local = localDateForContext(context);

  if (phrase === 'CUSTOM_DATE' && customDate) return { start: customDate, end: customDate };
  if (phrase === 'TOMORROW') return { start: formatLocalDate(local, 1), end: formatLocalDate(local, 1) };
  if (phrase === 'THIS_WEEKEND') {
    const offsets = resolveHorizonDayOffsets('WEEKEND', context);
    return { start: formatLocalDate(local, Math.min(...offsets)), end: formatLocalDate(local, Math.max(...offsets)) };
  }
  if (phrase === 'NEXT_WEEKEND') {
    const offsets = resolveHorizonDayOffsets('WEEKEND', context).map((o) => o + 7);
    return { start: formatLocalDate(local, Math.min(...offsets)), end: formatLocalDate(local, Math.max(...offsets)) };
  }
  if (phrase === 'THIS_WEEK' || phrase === 'NEXT_7_DAYS') {
    return { start: formatLocalDate(local, 0), end: formatLocalDate(local, 7) };
  }
  if (phrase === 'NEXT_MONTH') {
    const y = local.getUTCFullYear();
    const m = local.getUTCMonth();
    const firstOfNextMonth = new Date(Date.UTC(y, m + 1, 1));
    const lastOfNextMonth = new Date(Date.UTC(y, m + 2, 0));
    return {
      start: `${firstOfNextMonth.getUTCFullYear()}-${String(firstOfNextMonth.getUTCMonth() + 1).padStart(2, '0')}-01`,
      end: `${lastOfNextMonth.getUTCFullYear()}-${String(lastOfNextMonth.getUTCMonth() + 1).padStart(2, '0')}-${String(lastOfNextMonth.getUTCDate()).padStart(2, '0')}`,
    };
  }
  // NOW / TODAY / UNSPECIFIED all default to today-only.
  return { start: formatLocalDate(local, 0), end: formatLocalDate(local, 0) };
}

function mapTimePreference(pref: ParsedAskAuraRequest['timePreference']): TimingTimePreference {
  return (pref as TimingTimePreference | undefined) ?? 'ANY';
}

function resolveDuration(activityId: string | undefined, requested: number | undefined): number {
  if (requested) return Math.min(360, Math.max(15, requested));
  const activity = activityId ? FULL_ACTIVITY_CATALOG.find((a) => a.id === activityId) : undefined;
  // The SAME default every other duration-less flow in this app uses
  // (PlanWithAuraView's own picker default) -- never a new Ask-specific
  // default table (brief section 21).
  return activity?.defaultDurationMinutes ?? 30;
}

// ============================================================
// TIMING_CHECK candidate-instant resolution (Ask Aura Exact Clock-Time
// CHECK V1) -- shared by BOTH handleTimingCheck() (generic) and
// handleMuhurthamTimingCheck() (ceremonial, PR #65) so the two paths can
// never independently drift on how a candidate instant is derived.
//
// Two cases:
//  - parsed.exactTime set (a genuine, VALID clock time the parser found --
//    "10 AM" -> "10:00"): resolve the target LOCAL calendar date (today/
//    tomorrow/ISO custom date -- parseHorizonPhrase already refuses to set
//    exactTime unless horizonPhrase names a single concrete date, never a
//    multi-day range), combine with the parsed HH:mm in the Timing/Event
//    Location's OWN timezone, and convert via localDateTimeToUTC() -- the
//    SAME canonical, DST-aware, Intl-timezone-database-driven utility
//    every other local-date+time conversion in this app already uses,
//    never a second hand-rolled UTC-offset calculation. Ask Aura's own
//    Event Location support remains deferred (brief section 28), so this
//    always uses the caller's Timing Location -- never Birth timezone.
//  - No exactTime: UNCHANGED existing behavior (this PR does not touch
//    it) -- "now" uses the literal current instant; any other horizon
//    falls back to a fixed 'T12:00:00.000Z' (UTC noon) placeholder on that
//    date, a known, documented limitation left for a later PR.
// ============================================================

function resolveTimingCheckCandidateStart(parsed: ParsedAskAuraRequest, context: DailyAssistantContext): string {
  if (parsed.exactTime) {
    const targetDate = resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, context).start;
    return localDateTimeToUTC(targetDate, parsed.exactTime, context.timezone).toISOString();
  }
  return parsed.horizonPhrase === 'NOW' || !parsed.horizonPhrase
    ? context.now.toISOString()
    : resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, context).start + 'T12:00:00.000Z';
}

// ============================================================
// SavedPerson resolution by name (brief section 10) -- ownership-scoped via
// listSavedPeople(userId) (never a client-supplied savedPersonId trusted
// from free text), case-insensitive substring match, explicit ambiguous/
// not-found handling. Never reveals the full People list in an error.
// ============================================================

export type PersonResolution =
  | { status: 'RESOLVED'; person: SavedPerson }
  | { status: 'AMBIGUOUS'; matches: SavedPerson[] }
  | { status: 'NOT_FOUND' };

export async function resolvePersonByName(userId: string, nameQuery: string): Promise<PersonResolution> {
  const people = await listSavedPeople(userId);
  const normalized = nameQuery.trim().toLowerCase();
  const matches = people.filter((p) => p.name.trim().toLowerCase() === normalized);
  if (matches.length === 1) return { status: 'RESOLVED', person: matches[0] };
  if (matches.length > 1) return { status: 'AMBIGUOUS', matches };

  const partial = people.filter((p) => p.name.trim().toLowerCase().includes(normalized));
  if (partial.length === 1) return { status: 'RESOLVED', person: partial[0] };
  if (partial.length > 1) return { status: 'AMBIGUOUS', matches: partial };
  return { status: 'NOT_FOUND' };
}

// ============================================================
// Panchang term glossary (brief section 12) -- a small PRESENTATION-layer
// knowledge map only. No Panchang calculation logic here; this never
// computes anything, it only explains vocabulary that PANCHANG_QUERY/the
// rest of the app already surfaces.
// ============================================================

const PANCHANG_GLOSSARY: Record<string, string> = {
  'rahu kalam': 'A daily caution period ruled by Rahu. Traditionally better for routine, low-stakes tasks than important new starts.',
  'yamagandam': 'A daily caution period ruled by Yama. Like Rahu Kalam, better for routine work than major decisions.',
  'yama gandam': 'A daily caution period ruled by Yama. Like Rahu Kalam, better for routine work than major decisions.',
  'gulika kalam': 'A steady daily period that is fine for routine and repetitive work, but treated as a caution for important new beginnings (like Rahu Kalam and Yama Gandam).',
  'gulika': 'A steady daily period that is fine for routine and repetitive work, but treated as a caution for important new beginnings (like Rahu Kalam and Yama Gandam).',
  'abhijit muhurta': "The day's peak window, centered on solar noon -- traditionally the most favorable time for important work.",
  'abhijit': "The day's peak window, centered on solar noon -- traditionally the most favorable time for important work.",
  'brahma muhurta': 'The quiet period before sunrise -- traditionally favored for reflection, meditation, and a fresh start.',
  'brahma': 'The quiet period before sunrise -- traditionally favored for reflection, meditation, and a fresh start.',
  'tithi': 'The lunar day -- one of 30 phases of the Moon relative to the Sun, used to judge a day’s general quality.',
  'nakshatra': "The Moon's lunar mansion for the day (one of 27) -- a traditional signal for what the day supports.",
  'yoga': 'A luni-solar combination (one of 27) used alongside Tithi and Nakshatra to judge a day’s quality.',
  'karana': 'A half-Tithi division used for finer-grained daily timing guidance.',
  'vara': 'The weekday, as used in Panchang calculations.',
  'muhurta': 'An auspicious, specifically-chosen window of time for an important activity.',
  'muhurtham': 'An auspicious, specifically-chosen window of time for an important activity.',
  'panchang': 'The traditional Vedic calendar system Aura uses to time your day -- Tithi, Nakshatra, Yoga, Karana, and Vara.',
  'panchanga': 'The traditional Vedic calendar system Aura uses to time your day -- Tithi, Nakshatra, Yoga, Karana, and Vara.',
};

const NAKSHATRA_NOTE = 'One of the 27 lunar mansions the Moon passes through -- used to judge the day’s general quality and, for a birth chart, personal timing affinities.';
const NAKSHATRA_NAMES = new Set([
  'ashwini', 'bharani', 'krittika', 'rohini', 'mrigashira', 'ardra', 'punarvasu', 'pushya', 'ashlesha',
  'magha', 'purva phalguni', 'uttara phalguni', 'hasta', 'chitra', 'swati', 'vishakha', 'anuradha', 'jyeshtha',
  'mula', 'purva ashadha', 'uttara ashadha', 'shravana', 'dhanishta', 'shatabhisha', 'purva bhadrapada', 'uttara bhadrapada', 'revati',
]);

function explainTerm(term: string): string {
  if (PANCHANG_GLOSSARY[term]) return PANCHANG_GLOSSARY[term];
  if (NAKSHATRA_NAMES.has(term)) return `${term.charAt(0).toUpperCase()}${term.slice(1)} is a Nakshatra (lunar mansion). ${NAKSHATRA_NOTE}`;
  return "I don't have an explanation for that term yet.";
}

// ============================================================
// TIMING_RESULT card + message builders -- shared by CHECK/FIND/COMPARE so
// the presentation shape is identical everywhere a TimingCandidate is shown.
// ============================================================

function formatClock(iso: string, timezone: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone });
}

// AURA-ASK-FIX-02 (F3) -- `strongerOptionShown`: this card sits beside a
// stronger one (a shown candidate in a higher rating band -- the shared
// score for SHARED results -- or a CHECK with a better nearby time), the
// only case in which the summary may say "not the strongest".
// AURA-O4-I1: judged by rating band, the same primary key as the shared
// FIND order, so the first option is never called "not the strongest"
// because a same-band option scores a little higher over the whole session
// (it is first for its stronger start or its start outside Rahu Kalam /
// Yamagandam -- see topPickNote).
function shownStrongerThan(candidate: TimingCandidate, shown: readonly TimingCandidate[]): boolean {
  return shown.some((other) => other !== candidate && timingLabelBand(other.label) > timingLabelBand(candidate.label));
}
function candidateCard(candidate: TimingCandidate, timezone: string, strongerOptionShown = false) {
  const plainReason = summarizeReasonsPlainly(candidate.reasons, { strength: timingLabelStrength(candidate.label), strongerOptionShown });
  return {
    start: candidate.start,
    end: candidate.end,
    startLabel: formatClock(candidate.start, timezone),
    endLabel: formatClock(candidate.end, timezone),
    score: candidate.score,
    label: candidate.label,
    windowLabel: candidate.metadata.windowLabel,
    // Default assistant surface (AURA HOME IA V2 FOLLOW-UP FIXES, Finding
    // B) -- plain-language only, never formatMuhurtaReason's raw Panchang
    // prose. At most one line; a caller renders reasons[0] only.
    reasons: plainReason ? [plainReason] : [],
    // AURA-HOME-FIX-02 (D3) -- every overlapping caution window, in the
    // shared wording every surface uses (absent when nothing overlaps).
    ...(candidate.cautionOverlaps && candidate.cautionOverlaps.length > 0
      ? { overlapNote: `Overlaps ${formatCautionOverlapList(candidate.cautionOverlaps.map((o) => ({ label: o.label, coverage: o.coverage, minutes: o.overlapMinutes })))}` }
      : {}),
  };
}

/**
 * AURA-ASK-FIX-02 (F2) -- a CHECK answers "is THIS time good?", so "Plan
 * this" saves exactly the checked time. It is offered only when that time
 * is not a CAUTION (the answer was "I'd hold off"); a better nearby time is
 * a separate, explicitly labelled action ("Plan 7:30 AM instead"), never
 * silently substituted for the time the user asked about.
 */
function checkPlanActions(
  requested: TimingCandidate,
  betterNearby: TimingCandidate | undefined,
  timezone: string,
  payloadFor: (candidate: TimingCandidate) => AskAuraAction['planPayload']
): AskAuraAction[] {
  const actions: AskAuraAction[] = [];
  if (requested.label !== 'CAUTION') actions.push({ type: 'PLAN_THIS', label: 'Plan this', planPayload: payloadFor(requested) });
  if (betterNearby && betterNearby.label !== 'CAUTION') actions.push({ type: 'PLAN_THIS', label: `Plan ${formatClock(betterNearby.start, timezone)} instead`, planPayload: payloadFor(betterNearby) });
  return actions;
}

/**
 * Ask Aura Event Location V1, PR B -- `eventLocation` is only ever the
 * SAME resolved CityOption already carried on `deps.eventLocation`/the
 * result's own response card (brief section 27/28: "action persistence
 * must use the RESOLVED eventLocation from the result/card, not the raw
 * locationQuery" -- there is no second resolution here, and this function
 * never sees locationQuery at all). Stripped to `{cityName, timezone}` at
 * this boundary -- coordinates are never forwarded into a save payload
 * (brief section 4/13), matching the exact shape POST /api/plans already
 * validates (parseEventLocationSnapshot).
 */
function planPayloadFromCandidate(
  candidate: TimingCandidate,
  activityTitle: string,
  icon: string | null | undefined,
  eventLocation?: CityOption,
  // Planned Activity Canonical Identity Propagation V1 -- the caller's own
  // already-resolved catalog `activity` (a strict FULL_ACTIVITY_CATALOG.find
  // result), or undefined for a free-text/no-match request. No resolution
  // happens in this function; the server (POST /api/plans) validates.
  activityId?: string
): AskAuraAction['planPayload'] {
  return {
    title: activityTitle,
    activityType: activityTitle,
    icon,
    plannedStartAt: candidate.start,
    plannedEndAt: candidate.end,
    durationMinutes: Math.round((new Date(candidate.end).getTime() - new Date(candidate.start).getTime()) / 60000),
    windowType: candidate.metadata.windowType,
    windowLabel: candidate.metadata.windowLabel,
    matchLabel: candidate.label === 'EXCELLENT' || candidate.label === 'VERY_GOOD' ? 'Best Match' : 'Good Match',
    // Default assistant surface (AURA HOME IA V2 FOLLOW-UP FIXES, Finding
    // B) -- this becomes the saved Plan's persisted `recommendation` text
    // (Plan cards/details), so it must be plain language, never a raw
    // single Panchang reason.
    recommendation: summarizeReasonsPlainly(candidate.reasons, { strength: timingLabelStrength(candidate.label) }),
    activityId: activityId ?? null,
    ...(eventLocation ? { eventLocation: { cityName: eventLocation.cityName, timezone: eventLocation.timezone } } : {}),
  };
}

// ============================================================
// UX-01 F1 -- non-timing questions.
// ============================================================

/** Fixed, non-prescriptive replies. They never offer a timing window, a Plan action or a recommendation. */
export const NON_TIMING_MESSAGES = {
  STYLE_QUESTION:
    "Aura doesn't offer clothing or colour suggestions yet, so I can't tell you what to wear. If you have an occasion coming up, I can help you find a good time for it — for example, “When is a good time for my interview on Thursday?”",
  OUT_OF_SCOPE_COLOUR:
    "Choosing colours for things you buy or decorate is outside what Aura can help with. I can help with timing instead — for example, “When should I buy a car?”",
  OUT_OF_SCOPE_PURCHASE:
    "Aura doesn't recommend products or what to buy. I can help you find a good time for a purchase — for example, “When should I buy a car?”",
  OUT_OF_SCOPE_LUCKY:
    "Aura doesn't label anything as lucky or unlucky. I can help you find a good time for something you're planning, or explain today's Panchang.",
} as const;

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function addDays(d: GregorianDate, n: number): GregorianDate {
  const t = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/** Gemstone question while the style content gate is closed (no Explore education to point to). Ungated copy (R3). */
export const GEMSTONE_GATE_CLOSED_MESSAGE = GEMSTONE_CAVEAT;

/** Resolves the single civil date a style question is about; undefined for ranges or no date. */
export function resolveStyleTargetDate(parsed: ParsedAskAuraRequest, today: GregorianDate): GregorianDate | undefined {
  const day = parsed.styleDay;
  if (!day) return undefined;
  if (day.kind === 'TODAY') return today;
  if (day.kind === 'TOMORROW') return addDays(today, 1);
  if (day.kind === 'DATE') {
    try {
      return parseIsoDate(day.date);
    } catch {
      return undefined;
    }
  }
  if (day.kind === 'WEEKDAY') {
    // styleDay can arrive from an echoed client context: accept only 0-6.
    if (!Number.isInteger(day.weekday) || day.weekday < 0 || day.weekday > 6) return undefined;
    const todayWd = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
    return addDays(today, (day.weekday - todayWd + 7) % 7);
  }
  return undefined;
}

/**
 * Personal Style Guidance (behind its own PENDING review gate). Builds the
 * three-layer result from the user's stored birth date (birth number only)
 * and the target date's civil weekday. Never a timing window, Plan action,
 * recommendation, score or gemstone prescription.
 */
function handleStyleGuidance(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): AskAuraResponse {
  if (parsed.nonTimingTopic === 'GEMSTONE') {
    return { intent: 'STYLE_QUESTION', message: GEMSTONE_QUESTION_REPLY, context: parsed };
  }
  let today: GregorianDate | undefined;
  try {
    today = calendarDateInTimeZone(deps.context.now, deps.user.timezone);
  } catch {
    today = undefined; // Unknown/invalid zone: no weekday row, never a UTC fallback.
  }
  let birthDate: GregorianDate | undefined;
  if (deps.user.birthDate) {
    try {
      birthDate = parseIsoDate(new Date(deps.user.birthDate).toISOString().slice(0, 10));
    } catch {
      birthDate = undefined;
    }
  }
  const target = today ? resolveStyleTargetDate(parsed, today) : undefined;
  const guidance: StyleGuidance = buildStyleGuidance({
    birthDate: today ? birthDate : undefined,
    today: today ?? { year: 2000, month: 1, day: 1 },
    varaName: target ? varaNameForCivilDate(target) : undefined,
    targetLabel: target ? `${WEEKDAY_LABELS[new Date(Date.UTC(target.year, target.month - 1, target.day)).getUTCDay()]} ${target.day} ${MONTH_NAMES[target.month - 1]}` : undefined,
    occasion: parsed.styleOccasion,
    statedPreference: parsed.styleStatedPreference,
  });
  const missingBirth = !birthDate ? ' Add your birth date to see what traditions associate with your birth number.' : '';
  return {
    intent: 'STYLE_QUESTION',
    message: `${guidance.traditionsNote}${missingBirth}`,
    cards: [{ type: 'STYLE_GUIDANCE', guidance }],
    context: parsed,
  };
}

function handleNonTimingQuestion(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): AskAuraResponse {
  if (parsed.intent === 'STYLE_QUESTION' && isStyleGuidanceAvailable()) return handleStyleGuidance(parsed, deps);
  const message =
    parsed.intent === 'STYLE_QUESTION' && parsed.nonTimingTopic === 'GEMSTONE'
      ? GEMSTONE_GATE_CLOSED_MESSAGE
      : parsed.intent === 'STYLE_QUESTION'
      ? NON_TIMING_MESSAGES.STYLE_QUESTION
      : parsed.nonTimingTopic === 'LUCKY'
        ? NON_TIMING_MESSAGES.OUT_OF_SCOPE_LUCKY
        : parsed.nonTimingTopic === 'COLOUR_OF_OBJECT'
          ? NON_TIMING_MESSAGES.OUT_OF_SCOPE_COLOUR
          : NON_TIMING_MESSAGES.OUT_OF_SCOPE_PURCHASE;
  return {
    intent: parsed.intent,
    message,
    cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_STARTERS.FIND, ASK_AURA_STARTERS.PANCHANG] }],
    context: parsed,
  };
}

// ============================================================
// AURA-ASK-FIX-01 -- guided workflows, recovery and person clarification.
// ============================================================

/** Everyday catalog activities offered as one-tap answers to "what
 * activity?". Each title resolves back to its own id in the parser. */
export const ASK_AURA_ACTIVITY_CHOICES = ['deep-work', 'workout', 'meditation', 'learning'];

function activityChoiceTitles(): string[] {
  return ASK_AURA_ACTIVITY_CHOICES.map((id) => FULL_ACTIVITY_CATALOG.find((a) => a.id === id)?.title).filter((t): t is string => Boolean(t));
}

function dayLabelFor(parsed: ParsedAskAuraRequest): string {
  if (parsed.horizonPhrase === 'TODAY') return 'today';
  if (parsed.horizonPhrase === 'TOMORROW') return 'tomorrow';
  if (parsed.horizonPhrase === 'CUSTOM_DATE' && parsed.customDate) return `on ${parsed.customDate}`;
  return '';
}

export function awaitingSlotResponse(parsed: ParsedAskAuraRequest): AskAuraResponse {
  const isCheck = parsed.intent === 'TIMING_CHECK';
  const retry = parsed.slotMiss ? "I didn't catch that. " : '';
  if (parsed.awaiting === 'ACTIVITY') {
    return {
      intent: parsed.intent,
      message: `${retry}${isCheck ? 'What activity would you like to check?' : 'What would you like to find a time for?'} Pick one below or type an activity, like “workout”.`,
      cards: [{ type: 'CLARIFICATION', options: activityChoiceTitles() }],
      context: parsed,
    };
  }
  const activityTitle = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId)?.title ?? 'this';
  const day = dayLabelFor(parsed);
  if (parsed.exactTime && !day) {
    return {
      intent: parsed.intent,
      message: `${retry}Which day should I check ${activityTitle} at ${parsed.exactTime}?`,
      cards: [{ type: 'CLARIFICATION', options: ['Today', 'Tomorrow'] }],
      context: parsed,
    };
  }
  if (day && !parsed.exactTime) {
    return {
      intent: parsed.intent,
      message: `${retry}What time ${day} should I check ${activityTitle}?`,
      cards: [{ type: 'CLARIFICATION', options: ['9 AM', '1 PM', '6 PM'] }],
      context: parsed,
    };
  }
  return {
    intent: parsed.intent,
    message: `${retry}When would you like to do ${activityTitle}? Give a day and time, like “tomorrow 9 AM”, or say “now”.`,
    cards: [{ type: 'CLARIFICATION', options: ['Now', 'Today 6 PM', 'Tomorrow 9 AM'] }],
    context: parsed,
  };
}

export function unknownRequestResponse(parsed: ParsedAskAuraRequest): AskAuraResponse {
  return {
    intent: 'UNKNOWN',
    message: "I'm not sure what you'd like to time. Choose an option below, or ask something like “When should I work out tomorrow?”",
    cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_STARTERS.FIND, ASK_AURA_STARTERS.CHECK, ASK_AURA_STARTERS.PANCHANG] }],
    context: parsed,
  };
}

/** NOT_FOUND / AMBIGUOUS person resolution. The context waits for a
 * person, so a chosen name or "Try General instead" continues THIS
 * request; "Add this person" opens My People. */
export function personClarificationResponse(intent: AskAuraIntent, parsed: ParsedAskAuraRequest, resolution: Exclude<PersonResolution, { status: 'RESOLVED' }>): AskAuraResponse {
  const context: ParsedAskAuraRequest = { ...parsed, followUp: undefined, awaiting: 'PERSON' };
  if (resolution.status === 'AMBIGUOUS') {
    // Only names that identify exactly one person are offered: an identical
    // name would resolve AMBIGUOUS again, forever.
    const counts = new Map<string, number>();
    for (const m of resolution.matches) counts.set(m.name.trim().toLowerCase(), (counts.get(m.name.trim().toLowerCase()) ?? 0) + 1);
    const distinct = resolution.matches.filter((m) => counts.get(m.name.trim().toLowerCase()) === 1).map((m) => m.name);
    const hasDuplicates = distinct.length < resolution.matches.length;
    return {
      intent,
      message: hasDuplicates
        ? `You have more than one person saved with the same name as "${parsed.personNameQuery}". Rename one in My People to tell them apart, or try General instead.`
        : `You have more than one "${parsed.personNameQuery}" saved. Who did you mean?`,
      cards: [{ type: 'CLARIFICATION', options: hasDuplicates ? [...distinct, ASK_AURA_TRY_GENERAL] : distinct }],
      actions: hasDuplicates ? [{ type: 'OPEN_PEOPLE', label: 'Open My People' }] : undefined,
      // The offered names: a tapped option resolves to exactly that person.
      context: { ...context, personChoices: distinct },
    };
  }
  return {
    intent,
    message: `I couldn't find anyone named "${parsed.personNameQuery}" in your People list.`,
    cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_TRY_GENERAL] }],
    actions: [{ type: 'OPEN_PEOPLE', label: 'Add this person' }],
    context,
  };
}

export function personSlotMissResponse(parsed: ParsedAskAuraRequest): AskAuraResponse {
  return {
    intent: parsed.intent,
    message: "I didn't catch a name. Type the person's name as saved in My People, or try General instead.",
    cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_TRY_GENERAL] }],
    actions: [{ type: 'OPEN_PEOPLE', label: 'Open My People' }],
    context: parsed,
  };
}

/** The client-echoed previous context, as the route accepts it: any object
 * with a string intent (unchanged), with the AURA-ASK-FIX-01 workflow fields
 * kept only when well-formed, so a malformed value can never fail a request. */
export function sanitizeAskAuraPreviousContext(value: unknown): ParsedAskAuraRequest | undefined {
  if (!value || typeof value !== 'object' || typeof (value as { intent?: unknown }).intent !== 'string') return undefined;
  const { personChoices, awaiting, slotMiss, declinedPersonName, ...rest } = value as ParsedAskAuraRequest;
  const validChoices = Array.isArray(personChoices) && personChoices.every((c) => typeof c === 'string') ? personChoices : undefined;
  const validAwaiting = awaiting === 'ACTIVITY' || awaiting === 'WHEN' || awaiting === 'PERSON' ? awaiting : undefined;
  return {
    ...rest,
    ...(validAwaiting ? { awaiting: validAwaiting } : {}),
    ...(validAwaiting && slotMiss === true ? { slotMiss: true } : {}),
    ...(validAwaiting === 'PERSON' && validChoices ? { personChoices: validChoices } : {}),
    // AURA-ASK-FIX-03 -- only while the activity is still awaited.
    ...(validAwaiting === 'ACTIVITY' && typeof declinedPersonName === 'string' && declinedPersonName.length <= 80 ? { declinedPersonName } : {}),
  };
}

/** An unrecognised reply must not erase the conversation: the previous
 * request stays the context, so "Why?", "Other times" or "What about
 * tomorrow?" still refer to it. A failed guided workflow is dropped. */
export function retainContextOnUnknown(response: AskAuraResponse, previous: ParsedAskAuraRequest | undefined): AskAuraResponse {
  if (response.intent !== 'UNKNOWN' || !previous || previous.intent === 'UNKNOWN' || previous.awaiting) return response;
  const { followUp: _followUp, slotMiss: _slotMiss, ...kept } = previous;
  return { ...response, context: kept };
}

// ============================================================
// The orchestrator entry point.
// ============================================================

export async function orchestrateAskAura(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  // AURA-ASK-FIX-01 -- a guided workflow still needs one detail: ask for it.
  if (parsed.awaiting === 'ACTIVITY' || parsed.awaiting === 'WHEN') return awaitingSlotResponse(parsed);
  // A reply to "Who did you mean?" that was not a name: ask again once.
  if (parsed.awaiting === 'PERSON' && parsed.slotMiss) return personSlotMissResponse(parsed);
  // UX-01 F1 -- a follow-up ("Why?", "Other times", "Plan it") after a
  // non-timing reply has no timing result to refer to: repeat the clear
  // non-timing answer instead of timing-result wording.
  if (parsed.followUp && (parsed.intent === 'STYLE_QUESTION' || parsed.intent === 'OUT_OF_SCOPE')) return handleNonTimingQuestion(parsed, deps);
  if (parsed.followUp === 'WHY') return handleWhy(parsed, deps);
  if (parsed.followUp === 'OTHER_TIMES') return handleOtherTimes(parsed, deps);
  if (parsed.followUp === 'PLAN_IT') return handlePlanIt(parsed);

  // UX-01 F1 -- clear, useful non-timing answers; never a timing window or Plan action.
  if (parsed.intent === 'STYLE_QUESTION' || parsed.intent === 'OUT_OF_SCOPE') return handleNonTimingQuestion(parsed, deps);

  if (parsed.confidence === 'LOW' || parsed.intent === 'UNKNOWN') return unknownRequestResponse(parsed);

  switch (parsed.intent) {
    case 'GOOD_RIGHT_NOW':
      return handleGoodRightNow(parsed, deps);
    case 'TIMING_CHECK':
      // Ask Aura Ceremonial TIMING_CHECK Capability Redirect V1 -- the same
      // capability-driven redirect TIMING_FIND already has (below), now also
      // applied to CHECK: a Muhurtham-eligible activity must be checked
      // through the canonical single-candidate Muhurtham evaluator, never
      // generic Timing Search alone. Fixes the Natural CHECK Phrasing audit's
      // top finding -- without this, "Is tomorrow good for marriage?" (FIND,
      // already redirected) and "Should I get married tomorrow?" (CHECK, NOT
      // redirected before this PR) could give contradictory answers for the
      // same instant, since generic Timing Search has no awareness of
      // ceremonial hard eligibility (authoritative avoid Tithi/Nakshatra/
      // Yoga/Karana, prohibited periods, planetary combustion). Deliberately
      // NOT `parsed.activityId === 'marriage'` -- same capability check,
      // same reasoning as the TIMING_FIND redirect below.
      if (parsed.activityId && isSupportedMuhurthamActivity(parsed.activityId)) {
        const locationGate = eventLocationGate(parsed, deps);
        if (locationGate) return locationGate;
        return handleMuhurthamTimingCheck(parsed, deps);
      }
      return handleTimingCheck(parsed, deps);
    case 'TIMING_FIND':
      // Ask Aura Marriage Muhurtham Routing V1 -- capability-driven
      // redirect: ANY resolved activity that is canonically Muhurtham-
      // eligible (isSupportedMuhurthamActivity, the same capability check
      // the parser's own MUHURTHAM_SEARCH branch already uses) executes
      // through the canonical Muhurtham path, never plain Timing Search --
      // deliberately NOT `parsed.activityId === 'marriage'`, so this covers
      // every present and future Muhurtham-eligible activity (griha-pravesh,
      // start-journey, financial-decision, business-start, etc.) the same
      // way. The parser is free to keep labeling this TIMING_FIND (brief:
      // "execution correctness matters more than intent-label
      // normalization") -- only EXECUTION is redirected here.
      if (parsed.activityId && isSupportedMuhurthamActivity(parsed.activityId)) {
        const locationGate = eventLocationGate(parsed, deps);
        if (locationGate) return locationGate;
        return handleMuhurthamSearch(parsed, deps);
      }
      return handleTimingFind(parsed, deps);
    case 'TIMING_COMPARE':
      return handleTimingCompare(parsed, deps);
    case 'PANCHANG_QUERY':
      return handlePanchangQuery(parsed, deps);
    case 'PANCHANG_EXPLAIN':
      return handlePanchangExplain(parsed);
    case 'MUHURTHAM_SEARCH': {
      const locationGate = eventLocationGate(parsed, deps);
      if (locationGate) return locationGate;
      return handleMuhurthamSearch(parsed, deps);
    }
    case 'PLAN_OPEN':
      return handlePlanOpen(parsed);
    case 'TODAY_GUIDANCE':
      return handleTodayGuidance(parsed, deps);
    case 'FORWARD_PLAN':
      // Ask Aura Forward Plan Ceremonial Redirect V1 -- the EXACT SAME
      // capability-driven redirect TIMING_FIND/TIMING_CHECK already use
      // above: a Muhurtham-eligible activity (marriage, griha-pravesh, ...)
      // must never be routed through Forward Planner's own generic
      // multi-day engine, which has no awareness of ceremonial hard
      // eligibility -- it always executes through the canonical Muhurtham
      // search instead. Deliberately NOT `parsed.activityId === 'marriage'`,
      // for the same reason the two redirects above aren't either.
      if (parsed.activityId && isSupportedMuhurthamActivity(parsed.activityId)) {
        const locationGate = eventLocationGate(parsed, deps);
        if (locationGate) return locationGate;
        return handleMuhurthamSearch(parsed, deps);
      }
      return handleForwardPlan(parsed, deps);
    default:
      return unknownRequestResponse(parsed);
  }
}

// ---- Event Location fail-closed gate (Ask Aura Event Location V1,
// brief section 13/14) ---------------------------------------------------

/**
 * An explicit "in <location>" phrase that did NOT resolve against
 * CITY_OPTIONS must never silently execute using the caller's own Timing
 * Location as though the stated location had succeeded -- e.g. "Should I
 * get married in Atlantis next Friday?" must return a clarification, never
 * a Muhurtham result computed against the caller's own Timing Location.
 * Only called from the three ceremonial dispatch points in
 * orchestrateAskAura (Muhurtham FIND/CHECK/search) -- V1's Event Location
 * support is ceremonial-only (brief section 1/2), so an unresolved "in X"
 * on an everyday activity is never routed through this gate at all, and
 * simply has no effect (handleTimingFind/handleTimingCheck never read
 * parsed.locationQuery or deps.eventLocation).
 */
function eventLocationGate(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): AskAuraResponse | null {
  if (!parsed.locationQuery || deps.eventLocation) return null;
  return {
    intent: parsed.intent,
    message: `I couldn't match "${parsed.locationQuery}" to a supported event location. Try one of the available cities, or set the event location in Muhurtham Finder.`,
    cards: [{ type: 'CLARIFICATION', options: [] }],
    context: parsed,
  };
}

// ---- GOOD_RIGHT_NOW (brief section 7) --------------------------------

function handleGoodRightNow(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): AskAuraResponse {
  // Ask Aura GOOD_RIGHT_NOW Personalized Hybrid V1 -- SEMANTIC parity with
  // Home's own Good Right Now, not exact parity: Ask Aura stays concise
  // (always exactly 3 options) and history-agnostic (no
  // loggedActivitiesToday/justLoggedTitles query -- Ask remains
  // intentionally simpler here than Home, which is history-aware), while
  // sharing the SAME canonical scoring/personalization pipeline
  // (evaluateActivityFit/evaluatePersonalMuhurtaFit via
  // getActivityDiscoveryCards) Home, Day Builder, and generic Ask Aura
  // CHECK/FIND already use -- never a second ranking function.
  //
  // Composition: the first two curated, window-safe base cards
  // (getActionCards, UNCHANGED) as safe anchors, plus one live-ranked,
  // personalized discovery candidate. deps.context.personalContext is
  // already built for every Ask Aura request (route.ts's
  // buildPersonalMuhurtaContextForUser call) -- no second profile lookup,
  // no raw birth fields, no new DTO. deps.context.now is passed explicitly
  // (getActivityDiscoveryCards' own optional `date` param) so the whole
  // response is computed against the SAME single request instant, rather
  // than a second, independent wall-clock reading.
  const base = getActionCards(deps.activeWindow);
  const discovery = getActivityDiscoveryCards(deps.activeWindow, 6, deps.context.personalContext, deps.context.now);
  // Deduplicated against ALL THREE base cards' activityIds, not just the
  // two displayed anchors -- base[2] itself must never be "rediscovered"
  // and presented as though it were a personalized pick.
  const baseActivityIds = new Set(base.map((card) => card.activityId).filter((id): id is string => Boolean(id)));
  const personalized = discovery.find((card) => card.activityId && !baseActivityIds.has(card.activityId));
  // Deterministic fallback: if no eligible non-duplicate discovery
  // candidate exists, the third slot falls back to the base table's own
  // third card -- the response always returns exactly 3 options, never
  // fewer because discovery came up empty.
  const options = [base[0], base[1], personalized ?? base[2]];
  return {
    intent: 'GOOD_RIGHT_NOW',
    message: 'Good choices right now:',
    cards: [{ type: 'ACTIVITY_OPTIONS', windowLabel: deps.activeWindow, options }],
    actions: [{ type: 'OPEN_TIMELINE', label: 'See all activities' }],
    context: parsed,
  };
}

// ---- TIMING_CHECK (brief section 8) ----------------------------------

async function handleTimingCheck(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  const durationMinutes = resolveDuration(parsed.activityId, parsed.durationMinutes);
  const candidateStart = resolveTimingCheckCandidateStart(parsed, deps.context);

  // SHARED scope with a resolved person -> everyday shared timing (Ask
  // Aura Scope-Aware Everyday TIMING_CHECK V1), mirroring handleTimingFind's
  // own SHARED branch exactly -- same SavedPerson resolution, same
  // RESOLVED/AMBIGUOUS/NOT_FOUND handling, never a silent owner-only
  // fallback (PR #68's fail-closed invariant already guarantees scope ===
  // 'SHARED' never reaches here at all without a personNameQuery).
  if (parsed.scope === 'SHARED' && parsed.personNameQuery) {
    return handleEverydaySharedTimingCheck(parsed, deps, durationMinutes, candidateStart);
  }

  const request: TimingSearchRequest = {
    mode: 'CHECK',
    activityId: parsed.activityId,
    taskTitle: parsed.activityId ? undefined : parsed.taskTitle,
    durationMinutes,
    candidateStart,
    context: deps.context,
  };
  const result = runTimingSearch(request);
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  const activityTitle = activity?.title ?? parsed.taskTitle ?? 'this';

  // PA-3C-C1C-01: a legitimate solar no-event condition for this instant's
  // location/date means requestedCandidate is absent -- the pre-existing
  // `!` assertion below would otherwise crash reading `.label` off
  // `undefined`. Never presented as a favorable OR unfavorable answer
  // (both would be fabricated); never silently treated as "I'd hold off".
  if (result.unavailable) {
    return {
      intent: 'TIMING_CHECK',
      message: `Timing recommendations are unavailable for this date and location because the required solar timing could not be determined${activityTitle !== 'this' ? ` for ${activityTitle}` : ''}.`,
      context: { ...parsed, activityId: activity?.id ?? parsed.activityId, taskTitle: activity ? undefined : parsed.taskTitle },
    };
  }
  const requested = result.requestedCandidate!;

  const canGo = requested.label !== 'CAUTION';
  const message = canGo ? 'You can.' : "I'd hold off for now.";

  return {
    intent: 'TIMING_CHECK',
    message,
    cards: [
      {
        type: 'TIMING_RESULT',
        activityTitle,
        requested: candidateCard(requested, deps.context.timezone, Boolean(result.betterNearby)),
        betterNearby: result.betterNearby ? candidateCard(result.betterNearby, deps.context.timezone) : undefined,
      },
    ],
    actions: [
      ...checkPlanActions(requested, result.betterNearby, deps.context.timezone, (c) => planPayloadFromCandidate(c, activityTitle, activity?.icon, undefined, activity?.id)),
      { type: 'OPEN_PLAN', label: 'Plan better time', activityId: parsed.activityId },
    ],
    context: { ...parsed, activityId: activity?.id ?? parsed.activityId, taskTitle: activity ? undefined : parsed.taskTitle },
  };
}

// ---- TIMING_CHECK, everyday SHARED (Ask Aura Scope-Aware Everyday
// TIMING_CHECK V1) -----------------------------------------------------

/**
 * The exact requested instant, evaluated for BOTH the owner and the
 * resolved partner and blended via the SAME methodology
 * findEverydaySharedTiming()/evaluateEverydaySharedCandidate() already
 * establish for everyday SHARED FIND -- never a second scoring formula.
 * The candidate instant itself is never moved: `candidateStart` (already
 * resolved by the caller, identical to the GENERAL/PERSONAL path above) is
 * evaluated once for the primary result, and nearbyCheckInstants() supplies
 * the SAME nearby-scan instants runCheck()'s own betterNearby search would
 * use, compared here by sharedScore instead of the owner-only score, so a
 * time that's better for the owner alone but worse for the partner cannot
 * win (brief section 17).
 */
async function handleEverydaySharedTimingCheck(
  parsed: ParsedAskAuraRequest,
  deps: AskAuraOrchestratorDeps,
  durationMinutes: number,
  candidateStart: string
): Promise<AskAuraResponse> {
  const resolution = await resolvePersonByName(deps.userId, parsed.personNameQuery!);
  if (resolution.status !== 'RESOLVED') return personClarificationResponse('TIMING_CHECK', parsed, resolution);
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  if (!activity) {
    // SAME wording handleTimingFind's own SHARED branch already uses for
    // an unresolved-catalog activity -- an unresolved free-text taskTitle
    // never gets a shared evaluation, same as it never gets an
    // auraFitScore/personalization signal at all in the GENERAL/PERSONAL
    // path (brief section 22).
    return {
      intent: 'TIMING_CHECK',
      message: "I don't have that activity in my catalog yet.",
      cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_STARTERS.FIND, ASK_AURA_STARTERS.CHECK] }],
      context: parsed,
    };
  }

  const person = resolution.person;
  // AURA-MP-1: undefined for a person without chart details -> neutral partner side.
  const partnerContext = natalContextForSavedPerson(person) ?? undefined;

  const profile = profileFromActivity(activity);
  const activityTitle = activity.title;
  // personalContext stripped, matching findEverydaySharedTiming's own
  // generalContext convention exactly -- the CLEAN baseline the owner/
  // partner deltas are computed against, never the owner-personalized
  // context deps.context already carries (that owner personalization is
  // applied inside evaluateEverydaySharedCandidate itself, via `context`
  // below, not baked into this baseline).
  const generalContext: DailyAssistantContext = { ...deps.context, personalContext: undefined };

  // PA-3C-C1C-01: a legitimate solar no-event condition for this instant's
  // location/date means `generalResult.requestedCandidate` is absent --
  // returns `null` rather than letting the pre-existing `!` assertion
  // crash reading fields off `undefined` inside evaluateEverydaySharedCandidate.
  const evaluateSharedAt = (startIso: string): ReturnType<typeof evaluateEverydaySharedCandidate> | null => {
    const generalResult = runTimingSearch({
      mode: 'CHECK',
      activityId: activity.id,
      durationMinutes,
      candidateStart: startIso,
      context: generalContext,
    });
    if (generalResult.unavailable) return null;
    return evaluateEverydaySharedCandidate({
      profile,
      generalCandidate: generalResult.requestedCandidate!,
      durationMinutes,
      context: deps.context,
      partnerContext,
    });
  };

  const requested = evaluateSharedAt(candidateStart);
  // Every nearby-scan instant below shares the SAME calendar day as
  // candidateStart (nearbyCheckInstants, like runCheck's own nearby scan,
  // never crosses a day boundary) -- if the main requested instant's solar
  // window can't be computed, none of them can either, so this returns the
  // honest unavailable message immediately rather than attempting (and
  // discarding) identical failures in the loop below.
  if (!requested) {
    return {
      intent: 'TIMING_CHECK',
      message: `Timing recommendations are unavailable for this date and location because the required solar timing could not be determined for ${activityTitle}.`,
      context: { ...parsed, activityId: activity.id, taskTitle: undefined },
    };
  }

  let betterNearby: ReturnType<typeof evaluateSharedAt> | undefined;
  for (const nearbyIso of nearbyCheckInstants(candidateStart, durationMinutes, deps.context)) {
    const candidate = evaluateSharedAt(nearbyIso);
    if (!candidate) continue;
    if (!betterNearby || candidate.sharedScore > betterNearby.sharedScore) betterNearby = candidate;
  }
  // Same "strictly better" half-point margin runCheck() itself uses.
  if (betterNearby && betterNearby.sharedScore < requested.sharedScore + 0.5) betterNearby = undefined;

  // A synthetic TimingCandidate representing the BLENDED shared result --
  // reuses every base (Panchang-derived) field from the clean general
  // candidate (start/end/metadata/reasons/conflicts) untouched, overriding
  // only score/label with the shared-blended values, so candidateCard()/
  // planPayloadFromCandidate() (unchanged, shared with every other TIMING_
  // RESULT card) can render it exactly like any other TimingCandidate.
  // Reasons stay general/base-only (never a fabricated owner-/partner-
  // specific reason string) -- the SAME convention findEverydaySharedTiming
  // already established (brief section 19: "preserve that convention").
  const toSharedTimingCandidate = (shared: NonNullable<ReturnType<typeof evaluateSharedAt>>): TimingCandidate => ({
    ...shared.generalCandidate,
    score: shared.sharedScore,
    label: labelForRawScore(shared.sharedScore * 10),
  });

  const requestedCard = toSharedTimingCandidate(requested);
  const betterNearbyCard = betterNearby ? toSharedTimingCandidate(betterNearby) : undefined;

  const canGo = requestedCard.label !== 'CAUTION';
  // Distinct, conservative SHARED wording -- "works for both of you", never
  // "compatible"/"relationship"/"auspicious" (brief section 20/27: this is
  // timing suitability, never relationship or couple compatibility).
  const message = canGo ? 'That works well for both of you.' : "I'd hold off -- this time doesn't work as well for both of you.";

  return {
    intent: 'TIMING_CHECK',
    message,
    cards: [
      {
        type: 'TIMING_RESULT',
        activityTitle,
        scope: 'SHARED',
        personName: person.name,
        requested: candidateCard(requestedCard, deps.context.timezone, Boolean(betterNearbyCard)),
        betterNearby: betterNearbyCard ? candidateCard(betterNearbyCard, deps.context.timezone) : undefined,
      },
    ],
    actions: [
      ...checkPlanActions(requestedCard, betterNearbyCard, deps.context.timezone, (c) => planPayloadFromCandidate(c, activityTitle, activity.icon, undefined, activity.id)),
      { type: 'OPEN_PLAN', label: 'Plan better time', activityId: activity.id },
    ],
    context: { ...parsed, activityId: activity.id, taskTitle: undefined },
  };
}

// ---- TIMING_CHECK, ceremonial (Ask Aura Ceremonial TIMING_CHECK Capability
// Redirect V1) -------------------------------------------------------------

/**
 * Ask Aura Event Location V1 -- mirrors the existing muhurtham-search
 * route's own effectiveLocation-first construction (brief section 16):
 * when a valid Event Location was resolved for this request, a FRESH
 * context is built with its latitude/longitude/timezone/tzOffsetMinutes,
 * leaving `now` and `personalContext` untouched (personalContext is built
 * exclusively from the owner's BIRTH profile in route.ts, independent of
 * location -- this never rebuilds it, so Event Location can never
 * influence Janma Nakshatra/Tara Bala, structurally, by construction).
 * Absent Event Location -> the caller's own context, byte-identical to
 * before this PR (brief section 25: omitted-location control).
 */
function buildEffectiveContext(deps: AskAuraOrchestratorDeps): DailyAssistantContext {
  if (!deps.eventLocation) return deps.context;
  return {
    ...deps.context,
    latitude: deps.eventLocation.latitude,
    longitude: deps.eventLocation.longitude,
    timezone: deps.eventLocation.timezone,
    tzOffsetMinutes: resolveTzOffsetMinutes(deps.eventLocation.timezone, deps.context.now),
  };
}

/**
 * The single-candidate counterpart to handleMuhurthamSearch() -- same
 * GENERAL/PERSONAL/SHARED dispatch and SavedPerson resolution, but checking
 * ONE caller-supplied instant (never a date-range search) via
 * evaluateMuhurthamCandidateAt(). candidateStart is derived EXACTLY the same
 * way handleTimingCheck() already derives it (the "now" vs horizon-derived-
 * noon-UTC logic is untouched by this PR -- clock-time parsing is a later
 * PR's scope) so the only thing this changes is WHICH canonical evaluator
 * scores that instant for a Muhurtham-eligible activity.
 */
async function handleMuhurthamTimingCheck(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  if (!parsed.activityId) {
    return {
      intent: 'TIMING_CHECK',
      message: 'What are you checking?',
      cards: [{ type: 'CLARIFICATION', options: [] }],
      context: parsed,
    };
  }
  const durationMinutes = resolveDuration(parsed.activityId, parsed.durationMinutes);
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  const activityTitle = activity?.title ?? parsed.taskTitle ?? 'this';
  const effectiveContext = buildEffectiveContext(deps);

  const candidateStart = resolveTimingCheckCandidateStart(parsed, effectiveContext);
  const start = new Date(candidateStart);

  if (parsed.scope === 'SHARED' && parsed.personNameQuery) {
    const resolution = await resolvePersonByName(deps.userId, parsed.personNameQuery);
    if (resolution.status !== 'RESOLVED') return personClarificationResponse('TIMING_CHECK', parsed, resolution);
    const person = resolution.person;
    const partnerContext = natalContextForSavedPerson(person);
    if (!partnerContext) {
      // AURA-MP-1: SHARED Muhurtham needs the person's chart details.
      return { intent: 'TIMING_CHECK', message: chartDetailsRequiredMessage(person.name), context: parsed };
    }
    const outcome = evaluateMuhurthamCandidateAt({
      activityId: parsed.activityId,
      start,
      durationMinutes,
      scope: 'SHARED',
      context: effectiveContext,
      partner: { savedPersonId: person.id, name: person.name, context: partnerContext },
    });
    return buildMuhurthamCheckResponse(activityTitle, activity, outcome, effectiveContext.timezone, parsed, deps.eventLocation);
  }

  const scope = parsed.scope === 'PERSONAL' ? 'PERSONAL' : 'GENERAL';
  const outcome = evaluateMuhurthamCandidateAt({ activityId: parsed.activityId, start, durationMinutes, scope, context: effectiveContext });
  return buildMuhurthamCheckResponse(activityTitle, activity, outcome, effectiveContext.timezone, parsed, deps.eventLocation);
}

/** CHECK-shaped response, never FIND/search wording -- "This is a strong
 * time for X" / "I'd avoid this time for X", never "Best dates for X:".
 * The requested instant is always the primary (and only) candidate shown --
 * no ceremonial nearby-search is performed here (brief: "primary rule --
 * requested instant must remain primary"; a broader alternative search, if
 * ever added, is a later PR's scope, mirroring how generic CHECK's own
 * betterNearby is a separate, explicit feature this function does not
 * replicate). */
function buildMuhurthamCheckResponse(
  activityTitle: string,
  activity: { icon: string } | undefined,
  outcome: MuhurthamCandidateCheckOutcome,
  timezone: string,
  parsed: ParsedAskAuraRequest,
  eventLocation?: CityOption
): AskAuraResponse {
  if (outcome.status === 'PERSONAL_PROFILE_INCOMPLETE') {
    return { intent: 'TIMING_CHECK', message: 'Add your complete birth details to get a personalized answer.', context: parsed };
  }
  if (outcome.status === 'USER_PROFILE_INCOMPLETE') {
    return { intent: 'TIMING_CHECK', message: 'Add your complete birth details to get a shared answer.', context: parsed };
  }
  if (outcome.status === 'SAVED_PERSON_PROFILE_INCOMPLETE') {
    return { intent: 'TIMING_CHECK', message: 'Add complete birth details for this person to get a shared answer.', context: parsed };
  }
  // PA-3C-C1B-02: a legitimate solar no-event condition for this
  // location/date -- never present this as a confirmed eligible OR
  // ineligible answer (both would be fabricated), and never fall through
  // to the unconditional `outcome.eligible`/`outcome.window`/
  // `outcome.activity` reads below, none of which exist on this status.
  if (outcome.status === 'UNAVAILABLE') {
    return { intent: 'TIMING_CHECK', message: `Eligibility could not be determined for this time${eventLocation ? ` in ${eventLocation.cityName}` : ''} -- sunrise/sunset timing is unavailable at this location on this date.`, context: parsed };
  }

  const locationSuffix = eventLocation ? ` in ${eventLocation.cityName}` : '';
  const message = outcome.eligible ? `This is a strong time for ${activityTitle}${locationSuffix}.` : `I'd avoid this time for ${activityTitle}${locationSuffix}.`;
  // Ask Aura Event Location V1, PR B (action safety restoration, brief
  // section 8/29): PR A suppressed PLAN_THIS here because planPayload
  // couldn't yet carry the Event Location snapshot -- saving would have
  // silently dropped it and persisted the same clock time under the
  // caller's own Timing Location/timezone instead. Now that
  // planPayloadFromCandidate() threads `eventLocation` straight through to
  // the exact {cityName, timezone} shape POST /api/plans already validates
  // (parseEventLocationSnapshot), PLAN_THIS is safe again -- restored
  // unconditionally, no separate/parallel action path.
  const actions: AskAuraAction[] = [
    { type: 'PLAN_THIS', label: 'Plan this', planPayload: planPayloadFromCandidate(outcome.window, activityTitle, activity?.icon, eventLocation, outcome.activity.id) },
    { type: 'OPEN_MUHURTHAM', label: 'Open Muhurtham Finder', activityId: outcome.activity.id },
  ];
  return {
    intent: 'TIMING_CHECK',
    message,
    cards: [
      {
        type: 'TIMING_RESULT',
        activityTitle,
        ...(eventLocation ? { eventLocation: { cityName: eventLocation.cityName, timezone: eventLocation.timezone } } : {}),
        requested: candidateCard(outcome.window, timezone),
      },
    ],
    actions,
    context: { ...parsed, activityId: outcome.activity.id, taskTitle: undefined },
  };
}

// ---- TIMING_FIND (brief section 9) -----------------------------------

async function handleTimingFind(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  const durationMinutes = resolveDuration(parsed.activityId, parsed.durationMinutes);
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  const activityTitle = activity?.title ?? parsed.taskTitle ?? 'this';

  // SHARED scope with a resolved person -> everyday shared timing (brief
  // section 10), NOT plain Timing Search.
  if (parsed.scope === 'SHARED' && parsed.personNameQuery) {
    const resolution = await resolvePersonByName(deps.userId, parsed.personNameQuery);
    if (resolution.status !== 'RESOLVED') return personClarificationResponse('TIMING_FIND', parsed, resolution);
    if (!activity) {
      return {
        intent: 'TIMING_FIND',
        message: "I don't have that activity in my catalog yet.",
        cards: [{ type: 'CLARIFICATION', options: [ASK_AURA_STARTERS.FIND, ASK_AURA_STARTERS.CHECK] }],
        context: parsed,
      };
    }
    const person = resolution.person;
    // AURA-MP-1: undefined for a person without chart details -> neutral partner side.
    const partnerContext = natalContextForSavedPerson(person) ?? undefined;
    const dateRange = resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, deps.context);
    const outcome = findEverydaySharedTiming({
      activityId: activity.id,
      durationMinutes,
      dateRange,
      timePreference: mapTimePreference(parsed.timePreference),
      context: deps.context,
      partnerContext,
    });
    if (outcome.status === 'UNSUPPORTED_ACTIVITY') {
      return {
        intent: 'TIMING_FIND',
        message: "I don't have that activity in my catalog yet.",
        context: parsed,
      };
    }
    const best = outcome.candidates[0];
    // PA-3C-C1C-01: an empty pool caused by every day in range being a
    // legitimate solar no-event must not be presented as "no strong
    // shared time found" -- that denies the real reason outright.
    const sharedMessage =
      outcome.unavailable
        ? `Timing recommendations are unavailable for this date and location because the required solar timing could not be determined for ${activityTitle}.`
        : best
          ? `Best for you both: ${formatClock(best.generalCandidate.start, deps.context.timezone)}.`
          : "I couldn't find a strong shared time in that range.";
    return {
      intent: 'TIMING_FIND',
      message: sharedMessage,
      cards: [
        {
          type: 'TIMING_RESULT',
          activityTitle,
          scope: 'SHARED',
          personName: person.name,
          results: outcome.candidates.slice(0, 3).map((c, _i, shown) => ({ ...candidateCard(c.generalCandidate, deps.context.timezone, shown.some((o) => o !== c && o.sharedScore > c.sharedScore)), sharedScore: c.sharedScore, rating: c.rating })),
        },
      ],
      actions: best
        ? [{ type: 'CREATE_MOMENT', label: 'Make this a Moment', momentPayload: { activityId: activity.id, startAt: best.generalCandidate.start, endAt: best.generalCandidate.end, savedPersonId: person.id } }]
        : [],
      context: { ...parsed, activityId: activity.id, taskTitle: undefined },
    };
  }

  const dateRange = resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, deps.context);
  const request: TimingSearchRequest = {
    mode: 'FIND',
    activityId: parsed.activityId,
    taskTitle: parsed.activityId ? undefined : parsed.taskTitle,
    durationMinutes,
    dateRange,
    timePreference: mapTimePreference(parsed.timePreference),
    context: deps.context,
    limit: 3,
  };
  const result = deps.constrainedTimingSearch ? await deps.constrainedTimingSearch(request) : runTimingSearch(request);
  // AURA-HOME-FIX-02 (D2) -- the first GENUINELY suitable candidate (the
  // same isSuitableOpportunity check Home's Daily Guidance uses), never a
  // CAUTION-labelled time merely because it ranked first. When nothing in
  // the range is suitable, Ask Aura says so instead of choosing one.
  const best = result.candidates.find(isSuitableOpportunity);
  const onlyUnsuitable = !best && result.candidates.length > 0;

  // PA-3C-C1C-01: `result.unavailable` means a legitimate solar no-event
  // condition prevented evaluating ANY day in the requested range -- this
  // is NOT the same as "searched and found nothing strong" (the pre-
  // existing fallback message below), which would mislead the caller into
  // thinking a real search concluded there's no good time, rather than
  // that the computation itself could not complete.
  const message = result.unavailable
    ? `Timing recommendations are unavailable for this date and location because the required solar timing could not be determined${activityTitle !== 'this' ? ` for ${activityTitle}` : ''}.`
    : best
      ? [
          `I'd choose ${formatClock(best.start, deps.context.timezone)}.`,
          // AURA-O4-I1 -- why it is first, and any caution it still carries.
          topPickNote(result.candidates.slice(result.candidates.indexOf(best)).filter(isSuitableOpportunity)),
          rahuYamaStartNote(best),
        ].filter(Boolean).join(' ')
      : onlyUnsuitable
        ? `I couldn't find a genuinely suitable time${activityTitle !== 'this' ? ` for ${activityTitle.toLowerCase()}` : ''} in that range -- none of the options is a good fit.`
        : "I couldn't find a strong time in that range.";

  return {
    intent: 'TIMING_FIND',
    message,
    cards: best
      ? [{ type: 'TIMING_RESULT', activityTitle, best: candidateCard(best, deps.context.timezone), others: result.candidates.filter((c) => c !== best).map((c) => candidateCard(c, deps.context.timezone, shownStrongerThan(c, result.candidates))) }]
      : [],
    actions: best ? [{ type: 'PLAN_THIS', label: 'Plan this', planPayload: planPayloadFromCandidate(best, activityTitle, activity?.icon, undefined, activity?.id) }] : [],
    context: { ...parsed, activityId: activity?.id ?? parsed.activityId, taskTitle: activity ? undefined : parsed.taskTitle },
  };
}

// ---- TODAY_GUIDANCE (Ask Aura V1) --------------------------------------

/**
 * Direct, verbatim reuse of #105's own `buildPersonalDailyGuidance(user, now)`
 * -- never a second candidate-collection/ranking pass, never HTTP-fetching
 * GET /api/daily-assistant/guidance. `guidance.recommendations` is rendered
 * in EXACTLY the order #104 itself produced (mapGuidanceToBestForYouItems,
 * #106's own view model, never reordered/filtered here) -- the same order
 * Best For You already shows on Home.
 *
 * The TOP recommendation's resolved activityId is echoed on `context` so a
 * following "Why?" can re-derive and explain that SAME recommendation (see
 * handleWhy's TODAY_GUIDANCE branch below) -- Ask Aura carries no persisted
 * server-side conversation state of its own (brief section 15).
 */
async function handleTodayGuidance(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  const result = await buildPersonalDailyGuidance(deps.user, deps.context.now);

  if (result.status === 'BIRTH_PROFILE_REQUIRED') {
    return {
      intent: 'TODAY_GUIDANCE',
      message: 'Add your birth details to get recommendations tailored to you.',
      context: parsed,
    };
  }
  if (result.status === 'NO_ACTIVITY_INTENT') {
    return {
      intent: 'TODAY_GUIDANCE',
      message: "You haven't told me what you want to do today yet, so I don't have anything to prioritize. Add a Plan or a Day Builder intention first.",
      context: parsed,
    };
  }

  const recommendations = result.guidance.recommendations;
  if (recommendations.length === 0) {
    return {
      intent: 'TODAY_GUIDANCE',
      message: "Nothing you're already planning has strong timing today.",
      context: parsed,
    };
  }

  const items = mapGuidanceToBestForYouItems(result.guidance, result.selectedActivities);
  const options = items.map((item, index) => {
    const metadata = result.selectedActivities[recommendations[index].activityFamily];
    const activity = metadata ? FULL_ACTIVITY_CATALOG.find((a) => a.id === metadata.activityId) : undefined;
    return {
      id: item.sourceEntityId || `today-guidance-${index}`,
      icon: activity?.icon,
      title: item.title,
      description: `${formatClock(item.start, deps.context.timezone)} – ${formatClock(item.end, deps.context.timezone)}`,
    };
  });
  const topActivityId = result.selectedActivities[recommendations[0].activityFamily]?.activityId;

  return {
    intent: 'TODAY_GUIDANCE',
    message: "Here's what I'd prioritize today:",
    cards: [{ type: 'ACTIVITY_OPTIONS', options }],
    // These options are the user's own prioritized plan for today (guidance.
    // recommendations/selectedActivities above), not window-based activity
    // discovery -- OPEN_HOME_TIMELINE, not OPEN_TIMELINE's Panchang dial.
    actions: [{ type: 'OPEN_HOME_TIMELINE', label: 'See all activities' }],
    context: { ...parsed, activityId: topActivityId ?? parsed.activityId },
  };
}

// ---- FORWARD_PLAN (Ask Aura V1) -----------------------------------------

const FORWARD_PLAN_DATE_LABEL_FORMAT: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' };

function formatForwardPlanDateLabel(localDate: string): string {
  const [year, month, day] = localDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-US', FORWARD_PLAN_DATE_LABEL_FORMAT);
}

/**
 * Maps an Ask Aura horizon (already confirmed future by
 * `isFutureHorizonForPlanning` in the parser) onto Forward Planner's OWN
 * `ForwardPlannerHorizon`/range contract (brief: "NEXT_7_DAYS must map to
 * Forward Planner's own SEVEN_DAYS directly", "THIS_WEEKEND must reuse
 * Forward Planner's own range contract, never Ask Aura's local Sunday
 * normalization", "NEXT_WEEKEND maps to CUSTOM using deterministic computed
 * dates"). NEXT_WEEKEND is computed by taking Forward Planner's OWN
 * `resolveForwardPlannerRange('WEEKEND', ...)` result (its Saturday/Sunday
 * boundary math, including the Sat/Sun "remaining weekend" normalization)
 * and shifting both ends 7 days forward -- never a second, locally
 * reimplemented weekend calculation. Returns `null` only defensively (the
 * parser's own `FORWARD_PLAN_HORIZONS` set already guarantees one of these
 * four cases, or a future CUSTOM_DATE, whenever this intent is reached).
 */
function mapAskHorizonToForwardPlannerInput(
  horizonPhrase: AskHorizonPhrase | undefined,
  customDate: string | undefined,
  now: Date,
  timezone: string
): { horizon: ForwardPlannerHorizon; customStartDate?: string; customEndDate?: string } | null {
  if (horizonPhrase === 'TOMORROW') return { horizon: 'TOMORROW' };
  if (horizonPhrase === 'THIS_WEEKEND') return { horizon: 'WEEKEND' };
  if (horizonPhrase === 'NEXT_7_DAYS') return { horizon: 'SEVEN_DAYS' };
  if (horizonPhrase === 'NEXT_WEEKEND') {
    const thisWeekend = resolveForwardPlannerRange('WEEKEND', now, timezone);
    if (!thisWeekend.ok) return null;
    return {
      horizon: 'CUSTOM',
      customStartDate: addDaysToDateStr(thisWeekend.range.startLocalDate, 7),
      customEndDate: addDaysToDateStr(thisWeekend.range.endLocalDate, 7),
    };
  }
  if (horizonPhrase === 'CUSTOM_DATE' && customDate) return { horizon: 'CUSTOM', customStartDate: customDate, customEndDate: customDate };
  return null;
}

/**
 * A narrow, deterministic "Why?" explanation built ONLY from
 * `ForwardPlannerOption`'s own public fields (`personalRelevance`,
 * `relevantThemes`, `timingLabel`) -- deliberately NOT a call into
 * `buildWhyAuraExplanation` (whyAuraViewModel.ts), which requires a full
 * `DailyGuidanceRecommendation` (rank/activityFamily/selectionReason/
 * evidence) that Forward Planner's own public contract never produces (see
 * forwardPlannerOrchestrator.ts's own "deliberately excludes ... never
 * customer-facing" doc comment) -- constructing a fake one would mean
 * inventing a `selectionReason` Forward Planner never computed. This
 * mirrors that file's tone/wording without touching it (brief: "do not
 * change whyAuraViewModel.ts").
 */
function buildForwardPlanWhyLines(option: ForwardPlannerOption): string[] {
  const lines: string[] = [];
  const activeThemes = option.relevantThemes.filter((t) => t.state === 'ACTIVE' || t.state === 'STRONGLY_ACTIVE').slice(0, 2);
  if (option.personalRelevance !== 'BASELINE' && activeThemes.length > 0) {
    const labels = activeThemes.map((t) => t.theme.toLowerCase());
    const themeList = labels.length === 1 ? `your ${labels[0]} theme` : `your ${labels[0]} and ${labels[1]} themes`;
    lines.push(`This date fits ${themeList}, active for you then.`);
  }
  const TIMING_LINE: Partial<Record<string, string>> = {
    EXCELLENT: 'The timing is especially supportive for this.',
    VERY_GOOD: 'The timing is very supportive for this.',
    GOOD: 'The timing is supportive for this.',
    USABLE: 'The timing is workable for this.',
  };
  const timingLine = TIMING_LINE[option.timingLabel];
  if (timingLine) lines.push(timingLine);
  return lines;
}

/**
 * Resolves an activity + a future range, then calls
 * `buildForwardPlannerResult` DIRECTLY (never HTTP-fetching
 * POST /api/forward-planner) -- #108's own engine, completely unmodified.
 * A Muhurtham-eligible activity never reaches this function at all (see the
 * dispatcher's own redirect above); an unresolved activity returns the
 * existing generic CLARIFICATION card, never a new result type, and never
 * forwards a raw taskTitle into #108 (brief: "never raw taskTitle passed to
 * #108").
 *
 * SCHEDULE ACTION: mirrors ForwardPlannerView.tsx's own established
 * CHECK-before-save pattern exactly -- rather than a `planPayload` (the old,
 * unprotected direct-save PLAN_THIS path), the top option becomes a
 * `forwardPlanPayload`; AskAuraView.tsx's runAction re-resolves a fresh,
 * exact-instant TimingCandidate via POST /api/timing-search (mode: CHECK)
 * immediately before saving, exactly like #108's own UI already does.
 */
async function handleForwardPlan(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  if (!activity) {
    return {
      intent: 'FORWARD_PLAN',
      message: "I'm not sure what you'd like me to plan ahead for you. What activity did you mean?",
      cards: [{ type: 'CLARIFICATION', options: [] }],
      context: parsed,
    };
  }

  const durationMinutes = resolveDuration(activity.id, parsed.durationMinutes);
  const horizonInput = mapAskHorizonToForwardPlannerInput(parsed.horizonPhrase, parsed.customDate, deps.context.now, deps.context.timezone);
  if (!horizonInput) {
    return {
      intent: 'FORWARD_PLAN',
      message: "I couldn't work out which future date range you meant.",
      context: { ...parsed, activityId: activity.id },
    };
  }

  const validated = buildForwardPlannerRequest(
    { activityId: activity.id, durationMinutes, horizon: horizonInput.horizon, customStartDate: horizonInput.customStartDate, customEndDate: horizonInput.customEndDate },
    deps.context.now,
    deps.context.timezone
  );
  if (!validated.ok) {
    return { intent: 'FORWARD_PLAN', message: validated.error, context: { ...parsed, activityId: activity.id } };
  }

  const result = await buildForwardPlannerResult(deps.user, deps.context.now, validated.request);

  if (result.status === 'BIRTH_PROFILE_REQUIRED') {
    return { intent: 'FORWARD_PLAN', message: 'Add your birth details to get recommendations tailored to you.', context: { ...parsed, activityId: activity.id } };
  }
  if (result.status === 'NO_SUITABLE_WINDOW') {
    return {
      intent: 'FORWARD_PLAN',
      message: `I couldn't find a strong time for ${activity.title} in that range. Try another date range.`,
      context: { ...parsed, activityId: activity.id, taskTitle: undefined },
    };
  }

  const best = result.options[0];
  const optionCard = (option: ForwardPlannerOption) => ({
    localDate: option.localDate,
    dateLabel: formatForwardPlanDateLabel(option.localDate),
    startLabel: formatClock(option.start, deps.context.timezone),
    endLabel: formatClock(option.end, deps.context.timezone),
    timingLabel: option.timingLabel,
  });

  return {
    intent: 'FORWARD_PLAN',
    message: `I'd choose ${formatForwardPlanDateLabel(best.localDate)}, ${formatClock(best.start, deps.context.timezone)} for ${result.activity.title}.`,
    cards: [{ type: 'FORWARD_PLAN_RESULT', activityTitle: result.activity.title, best: optionCard(best), others: result.options.slice(1).map(optionCard) }],
    actions: [
      {
        type: 'SCHEDULE_FORWARD_PLAN',
        label: `Schedule ${formatForwardPlanDateLabel(best.localDate)}`,
        forwardPlanPayload: { activityId: activity.id, durationMinutes, candidateStart: best.start },
      },
    ],
    context: { ...parsed, activityId: activity.id, taskTitle: undefined },
  };
}

// ---- TIMING_COMPARE ----------------------------------------------------

async function handleTimingCompare(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  // Ask Aura's free-text parser cannot itself enumerate the 2+ explicit
  // instants COMPARE requires (brief: candidateStarts, not a phrase) --
  // routes to Plan's own Compare mode rather than guessing candidates.
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  return {
    intent: 'TIMING_COMPARE',
    message: 'Open Compare in Plan to pick the exact times you want to weigh against each other.',
    actions: [{ type: 'OPEN_PLAN', label: 'Compare times', activityId: activity?.id }],
    context: parsed,
  };
}

// ---- PANCHANG_QUERY (brief section 11) -------------------------------

function handlePanchangQuery(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): AskAuraResponse {
  const dateRange = resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, deps.context);
  // PA-3C-C1A: a legitimate polar no-event condition must not crash the
  // whole Ask Aura request (confirmed, PA-3C-A3: zero exception handling
  // anywhere in this route). Invalid input / unexpected computation
  // failures are NOT caught here -- only the typed no-event condition gets
  // this honest, specific message; anything else still propagates.
  let day;
  try {
    day = getPanchangForDate({ localDate: dateRange.start, latitude: deps.context.latitude, longitude: deps.context.longitude, timezone: deps.context.timezone });
  } catch (err) {
    if (isSolarError(err) && err.code === 'SOLAR_NO_EVENT') {
      return {
        intent: 'PANCHANG_QUERY',
        message: "Sunrise/sunset-based timing isn't available for that location on that date -- it's a period of continuous daylight or darkness there.",
        context: parsed,
      };
    }
    throw err;
  }
  const field: AskPanchangField = parsed.panchangField ?? 'FULL';

  if (field === 'FULL') {
    return {
      intent: 'PANCHANG_QUERY',
      message: `${dateRange.start === formatLocalDate(localDateForContext(deps.context)) ? "Today's" : 'That day’s'} Panchang:`,
      cards: [{ type: 'PANCHANG_SUMMARY', date: day.date, panchanga: day.panchanga, windows: day.windows }],
      actions: [{ type: 'OPEN_PANCHANG', label: 'Open Panchang Calendar' }],
      context: parsed,
    };
  }

  if (field === 'NAKSHATRA' || field === 'TITHI' || field === 'YOGA' || field === 'KARANA' || field === 'VARA') {
    const valueMap: Record<string, string> = {
      NAKSHATRA: day.panchanga.nakshatra.name,
      TITHI: day.panchanga.tithi.name,
      YOGA: day.panchanga.yoga.name,
      KARANA: day.panchanga.karana.name,
      VARA: day.panchanga.vara,
    };
    return {
      intent: 'PANCHANG_QUERY',
      message: `${field.charAt(0)}${field.slice(1).toLowerCase()}: ${valueMap[field]}.`,
      context: parsed,
    };
  }

  if (field === 'SUPPORTIVE_WINDOWS' || field === 'CAUTION_WINDOWS') {
    return {
      intent: 'PANCHANG_QUERY',
      message: describeDayWindows(field, day.windows, dateRange.start === formatLocalDate(localDateForContext(deps.context)) ? deps.context.now : undefined, deps.context.timezone),
      actions: [{ type: 'OPEN_PANCHANG', label: 'Open Panchang Calendar' }],
      context: parsed,
    };
  }

  // A specific window (Rahu Kalam / Yama / Gulika / Abhijit / Brahma).
  const window = day.windows.find((w) => w.type === field);
  if (!window) {
    return { intent: 'PANCHANG_QUERY', message: "I couldn't find that window for that day.", context: parsed };
  }
  return {
    intent: 'PANCHANG_QUERY',
    message: `${window.label}: ${formatClock(window.start, deps.context.timezone)} – ${formatClock(window.end, deps.context.timezone)}.`,
    context: parsed,
  };
}

/**
 * AURA-ASK-FIX-02 (F2) -- "What's my best window today?" / "Should I avoid
 * anything right now?" answered from the day's own Panchang windows: the
 * supportive ones (Brahma, Abhijit) with any caution they overlap, in the
 * shared overlap wording; or the caution windows for starting something
 * new (Rahu Kalam, Yama Gandam, Gulika Kalam), saying whether one is active
 * now. `now` is set only for today, so past windows are left out. General
 * Panchang guidance, not a personal recommendation.
 */
function describeDayWindows(field: 'SUPPORTIVE_WINDOWS' | 'CAUTION_WINDOWS', windows: ReadonlyArray<{ type: string; label: string; start: string; end: string }>, now: Date | undefined, timezone: string): string {
  const span = (w: { start: string; end: string }) => `${formatClock(w.start, timezone)} – ${formatClock(w.end, timezone)}`;
  const ms = (iso: string) => Date.parse(iso);
  const cautions = windows.filter((w) => isInauspiciousCommencementWindow(w.type as never));
  const nowMs = now?.getTime();
  const upcoming = <T extends { end: string }>(list: T[]) => (nowMs === undefined ? list : list.filter((w) => ms(w.end) > nowMs));
  const byStart = <T extends { start: string }>(list: T[]) => [...list].sort((a, b) => ms(a.start) - ms(b.start));
  const dayWord = now ? 'today' : 'that day';

  if (field === 'CAUTION_WINDOWS') {
    const active = nowMs === undefined ? undefined : cautions.find((w) => ms(w.start) <= nowMs && nowMs < ms(w.end));
    const later = byStart(upcoming(cautions)).filter((w) => w !== active);
    const parts: string[] = [];
    if (active) parts.push(`Right now it's ${active.label} until ${formatClock(active.end, timezone)} -- hold off on starting anything important until then.`);
    else if (now) parts.push('No caution window is active right now.');
    if (later.length > 0) parts.push(`${active || now ? 'Later' : 'Caution windows'} ${dayWord}: ${later.map((w) => `${w.label} ${span(w)}`).join(', ')}.`);
    else parts.push(`No ${active ? 'other ' : ''}caution windows are left ${dayWord}.`);
    return parts.join(' ');
  }

  const supportive = byStart(upcoming(windows.filter((w) => w.type === 'BRAHMA' || w.type === 'ABHIJIT')));
  if (supportive.length === 0) return `The supportive Panchang windows (Brahma Muhurtham and Abhijit Muhurtham) have passed ${dayWord}. For a specific activity, ask “When should I … today?”`;
  const describe = (w: { start: string; end: string; label: string }) => {
    // The shared overlap arithmetic and ordering (windowOverlap.ts), on an epoch-ms axis.
    const overlaps = describeCautionOverlaps(ms(w.start), ms(w.end), cautions.map((c) => ({ type: c.type as SolarWindowType, label: c.label, start: ms(c.start), end: ms(c.end) })))
      .map((o) => ({ label: o.label, minutes: o.overlapLength / 60000, coverage: o.coverage }));
    return `${w.label} ${span(w)}${overlaps.length > 0 ? `, overlapping ${formatCautionOverlapList(overlaps)}` : ''}`;
  };
  return `Supportive Panchang windows ${dayWord}: ${supportive.map(describe).join('; ')}. This is general Panchang guidance -- for a specific activity, ask “When should I … today?”`;
}

// ---- PANCHANG_EXPLAIN (brief section 12) -----------------------------

function handlePanchangExplain(parsed: ParsedAskAuraRequest): AskAuraResponse {
  const term = parsed.explainTerm ?? '';
  return {
    intent: 'PANCHANG_EXPLAIN',
    message: explainTerm(term),
    context: parsed,
  };
}

// ---- MUHURTHAM_SEARCH (brief section 13) ------------------------------

async function handleMuhurthamSearch(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  if (!parsed.activityId) {
    return {
      intent: 'MUHURTHAM_SEARCH',
      message: 'What are you planning?',
      cards: [{ type: 'CLARIFICATION', options: [] }],
      context: parsed,
    };
  }
  const effectiveContext = buildEffectiveContext(deps);
  const dateRange = resolveHorizonToDateRange(parsed.horizonPhrase, parsed.customDate, effectiveContext);
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);

  if (parsed.scope === 'SHARED' && parsed.personNameQuery) {
    const resolution = await resolvePersonByName(deps.userId, parsed.personNameQuery);
    if (resolution.status !== 'RESOLVED') return personClarificationResponse('MUHURTHAM_SEARCH', parsed, resolution);
    const person = resolution.person;
    const partnerContext = natalContextForSavedPerson(person);
    if (!partnerContext) {
      // AURA-MP-1: SHARED Muhurtham needs the person's chart details.
      return { intent: 'MUHURTHAM_SEARCH', message: chartDetailsRequiredMessage(person.name), context: parsed };
    }
    const outcome = handleSharedMuhurthamSearchBody(
      { activityId: parsed.activityId, scope: 'SHARED', dateRange, durationMinutes: parsed.durationMinutes, savedPersonId: person.id },
      effectiveContext,
      { savedPersonId: person.id, name: person.name, context: partnerContext }
    );
    if (!outcome.ok) return { intent: 'MUHURTHAM_SEARCH', message: outcome.error, context: parsed };
    if ('status' in outcome.result && outcome.result.status !== 'OK') {
      return { intent: 'MUHURTHAM_SEARCH', message: 'Add complete birth details to get shared Muhurtham dates.', context: parsed };
    }
    const sharedDates = 'dates' in outcome.result ? outcome.result.dates : [];
    // MuhurthamSharedDateCandidate has the same date/rating/bestWindow/
    // reasons shape as MuhurthamDateCandidate, just under `sharedScore`
    // instead of `score` (it also carries per-person breakdowns the
    // Ask response doesn't surface) -- mapped here rather than widening
    // buildMuhurthamResponse's own type for one caller.
    const dates = sharedDates.map((d) => ({ ...d, score: d.sharedScore }));
    return buildMuhurthamResponse(activity?.title ?? parsed.activityId, dates, effectiveContext.timezone, parsed, deps.eventLocation);
  }

  const scope = parsed.scope === 'PERSONAL' ? 'PERSONAL' : 'GENERAL';
  const outcome = handleMuhurthamSearchBody({ activityId: parsed.activityId, scope, dateRange, durationMinutes: parsed.durationMinutes }, effectiveContext);
  if (!outcome.ok) return { intent: 'MUHURTHAM_SEARCH', message: outcome.error, context: parsed };
  const result = outcome.result as MuhurthamSearchResult;
  const dates = 'dates' in result ? result.dates : [];
  return buildMuhurthamResponse(activity?.title ?? parsed.activityId, dates, effectiveContext.timezone, parsed, deps.eventLocation);
}

/** GENERAL's MuhurthamDateCandidate and SHARED's MuhurthamSharedDateCandidate
 * share this exact shape (date/rating/score/bestWindow/reasons) -- the only
 * fields this response actually renders -- so this accepts either via a
 * minimal structural type rather than forcing SHARED's richer per-person
 * breakdown through GENERAL's own narrower rating enum. */
interface MuhurthamResultLike {
  date: string;
  rating: string;
  score: number;
  bestWindow: { start: string; end: string };
  reasons: import('../../../packages/muhurta/src/activityOntology').MuhurtaReason[];
}

function buildMuhurthamResponse(
  activityTitle: string,
  dates: MuhurthamResultLike[],
  timezone: string,
  parsed: ParsedAskAuraRequest,
  eventLocation?: CityOption
): AskAuraResponse {
  const locationSuffix = eventLocation ? ` in ${eventLocation.cityName}` : '';
  if (dates.length === 0) {
    return {
      intent: 'MUHURTHAM_SEARCH',
      message: `I couldn't find a strong Muhurtham for ${activityTitle}${locationSuffix} in that range.`,
      actions: [{ type: 'OPEN_MUHURTHAM', label: 'Open Muhurtham Finder', activityId: parsed.activityId }],
      context: parsed,
    };
  }
  return {
    intent: 'MUHURTHAM_SEARCH',
    message: `Best dates for ${activityTitle}${locationSuffix}:`,
    cards: [
      {
        type: 'MUHURTHAM_RESULTS',
        activityTitle,
        ...(eventLocation ? { eventLocation: { cityName: eventLocation.cityName, timezone: eventLocation.timezone } } : {}),
        dates: dates.slice(0, 3).map((d) => ({
          date: d.date,
          rating: d.rating,
          score: d.score,
          startLabel: formatClock(d.bestWindow.start, timezone),
          endLabel: formatClock(d.bestWindow.end, timezone),
          reasons: d.reasons.map((r) => formatMuhurtaReason(r)),
        })),
      },
    ],
    actions: [{ type: 'OPEN_MUHURTHAM', label: 'Open Muhurtham Finder', activityId: parsed.activityId }],
    context: parsed,
  };
}

// ---- PLAN_OPEN (brief section 5/26) -----------------------------------

function handlePlanOpen(parsed: ParsedAskAuraRequest): AskAuraResponse {
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  return {
    intent: 'PLAN_OPEN',
    message: activity ? `Want me to find a time for ${activity.title}?` : 'Want me to help plan this?',
    // AURA-ASK-FIX-01 -- "Yes" answers the question (parseAskAuraRequest).
    cards: activity ? [{ type: 'CLARIFICATION', options: ['Yes, find a time'] }] : undefined,
    actions: [{ type: 'OPEN_PLAN', label: 'Open in Plan', activityId: parsed.activityId }],
    context: parsed,
  };
}

// ---- Follow-ups (brief section 15/16) ---------------------------------

/**
 * "Why?" expands reasons for the previous turn's own result. For the two
 * new intents (TODAY_GUIDANCE/FORWARD_PLAN), this RE-DERIVES the same
 * deterministic domain result from the echoed `parsed` context (Ask Aura
 * carries no persisted server-side conversation state -- brief section 15
 * -- so there is nothing else to read a stored explanation from) and
 * explains the TOP result specifically, via #107's own
 * `buildWhyAuraExplanation` for TODAY_GUIDANCE (a real
 * `DailyGuidanceRecommendation`, its genuine input contract) or the narrow
 * `buildForwardPlanWhyLines` helper for FORWARD_PLAN (whose public contract
 * does not fit `buildWhyAuraExplanation`'s -- see that helper's own doc
 * comment). Every other intent's placeholder behavior is untouched.
 */
async function handleWhy(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  if (parsed.intent === 'TODAY_GUIDANCE' && parsed.activityId) {
    const result = await buildPersonalDailyGuidance(deps.user, deps.context.now);
    if (result.status === 'READY') {
      const activityFamily = Object.keys(result.selectedActivities).find((family) => result.selectedActivities[family].activityId === parsed.activityId);
      const metadata = activityFamily ? result.selectedActivities[activityFamily] : undefined;
      const recommendation = activityFamily ? result.guidance.recommendations.find((r) => r.activityFamily === activityFamily) : undefined;
      if (metadata && recommendation) {
        const explanation = buildWhyAuraExplanation(recommendation, metadata.source, metadata.behavioralAffinity);
        if (explanation.lines.length > 0) {
          return { intent: parsed.intent, message: explanation.lines.join(' '), context: parsed };
        }
      }
    }
  }

  if (parsed.intent === 'FORWARD_PLAN' && parsed.activityId) {
    const horizonInput = mapAskHorizonToForwardPlannerInput(parsed.horizonPhrase, parsed.customDate, deps.context.now, deps.context.timezone);
    if (horizonInput) {
      const durationMinutes = resolveDuration(parsed.activityId, parsed.durationMinutes);
      const validated = buildForwardPlannerRequest(
        { activityId: parsed.activityId, durationMinutes, horizon: horizonInput.horizon, customStartDate: horizonInput.customStartDate, customEndDate: horizonInput.customEndDate },
        deps.context.now,
        deps.context.timezone
      );
      if (validated.ok) {
        const result = await buildForwardPlannerResult(deps.user, deps.context.now, validated.request);
        if (result.status === 'READY' && result.options[0]) {
          const lines = buildForwardPlanWhyLines(result.options[0]);
          if (lines.length > 0) {
            return { intent: parsed.intent, message: lines.join(' '), context: parsed };
          }
        }
      }
    }
  }

  // Default: "Why?" expands reasons already present in the previous turn's
  // own context -- never a recomputed/invented explanation (brief section 39).
  return {
    intent: parsed.intent,
    message: 'Here’s why: see the reasons on the last result above.',
    context: parsed,
  };
}

async function handleOtherTimes(parsed: ParsedAskAuraRequest, deps: AskAuraOrchestratorDeps): Promise<AskAuraResponse> {
  if (parsed.intent === 'TIMING_FIND') return handleTimingFind(parsed, deps);
  if (parsed.intent === 'MUHURTHAM_SEARCH') return handleMuhurthamSearch(parsed, deps);
  return { intent: parsed.intent, message: 'There are no other times to show for this.', context: parsed };
}

function handlePlanIt(parsed: ParsedAskAuraRequest): AskAuraResponse {
  const activity = FULL_ACTIVITY_CATALOG.find((a) => a.id === parsed.activityId);
  return {
    intent: parsed.intent,
    // AURA-ASK-FIX-02 -- a CHECK at a time Aura advised against has no
    // "Plan this" button, so the message points to the Plan action shown.
    message: 'Use a Plan action on the result above to save it, or open Plan to choose a time.',
    actions: activity ? [{ type: 'OPEN_PLAN', label: 'Open in Plan', activityId: activity.id }] : [],
    context: parsed,
  };
}

export { parseFollowUpChange };
export type { AskFollowUpKind, AskAuraScope };
