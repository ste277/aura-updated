/**
 * AURA-O4-I1 -- recommendation consistency (Option 4).
 *
 * Eligible timing recommendations are ordered by the whole-duration label
 * band, then by commencement suitability within a band, then by the
 * whole-duration score, then by the earlier start. Scores, labels,
 * eligibility and weights are unchanged. One shared order for Find a Time,
 * Ask Aura, Home and the MCP tool; the first option's explanation says why
 * it is first.
 *
 * Run with: TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node test/o4I1RecommendationOrder.test.ts
 * (renders Find a Time's TimingResultCard, like homeFix02OverlapSurfaces).
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const React = require('../apps/web/node_modules/react');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { renderToStaticMarkup } = require('../apps/web/node_modules/react-dom/server');
import {
  runTimingSearch,
  compareTimingRecommendations,
  commencementSuitability,
  timingLabelBand,
  topPickBasis,
  STRONGER_START_TOP_PICK_NOTE,
  OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE,
  topPickNote,
  rahuYamaStartWindow,
  rahuYamaStartNote,
  type TimingCandidate,
  type TimingSearchRequest,
} from '../packages/recommendation/src/timingSearch';
import { selectDiversePlanningOptions, selectDailyBestPlanningOptions } from '../packages/recommendation/src/dailyAssistant';
import { runTimingSearchWithDailyRhythm } from '../apps/web/lib/timingSearchDailyRhythm';
import { runConstrainedTimingSearch, isSuitableOpportunity, type ConstrainedTimingUser } from '../apps/web/lib/constrainedTimingSearch';
import { rankForwardPlannerCandidates, type ForwardPlannerRankInput } from '../apps/web/lib/forwardPlanner';
import { executeFindBestTime } from '../packages/mcp-tools/src/findBestTime';
import { FIND_BEST_TIME_TOOL } from '../packages/mcp-tools/src/findBestTimeTool';
import { ORDERING_NOTE } from '../packages/mcp-tools/src/findBestTimeSchema';
import { orchestrateAskAura, type AskAuraOrchestratorDeps } from '../apps/web/lib/askAuraOrchestrator';
import { parseAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { TimingResultCard } from '../apps/web/components/PlanWithAuraView';
import type { User } from '../apps/web/lib/db';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 600) : ''}`);
  if (!ok) failures++;
}

const CHENNAI = { latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 };
const ACTIVITIES = ['deep-work', 'workout', 'meditation', 'learning', 'family-dinner', 'tea-break'];
const inOrder = (list: readonly TimingCandidate[]) => list.every((c, i) => i === 0 || compareTimingRecommendations(list[i - 1], c) <= 0);
const bandMonotone = (list: readonly TimingCandidate[]) => list.every((c, i) => i === 0 || timingLabelBand(list[i - 1].label) >= timingLabelBand(c.label));

function synthetic(start: string, label: TimingCandidate['label'], score: number, auraFitScore: number, windowType = 'NEUTRAL'): TimingCandidate {
  return {
    start,
    end: new Date(Date.parse(start) + 3600000).toISOString(),
    score,
    label,
    muhurtaScore: 0,
    auraFitScore,
    // Two supports and one caution: a MODERATE (GOOD/USABLE) card can then
    // say "isn't the strongest window" -- so the 5x checks are not vacuous.
    reasons: [
      { code: 'O4_SUPPORT_A' as never, factor: 'TITHI', polarity: 'SUPPORT' },
      { code: 'O4_SUPPORT_B' as never, factor: 'NAKSHATRA', polarity: 'SUPPORT' },
      { code: 'O4_CAUTION' as never, factor: 'YOGA', polarity: 'CAUTION' },
    ],
    metadata: { windowType: windowType as never, windowLabel: 'Neutral', activityType: 'Deep Work', dateLabel: 'Wed, Dec 9' },
  };
}

async function main() {
  // ------------------------------------------------------------------
  // 1. The comparator: band, then commencement, then score, then start.
  // ------------------------------------------------------------------
  {
    const goodHighScoreWeakStart = synthetic('2026-12-09T03:00:00.000Z', 'GOOD', 7.9, 60);
    const goodLowScoreStrongStart = synthetic('2026-12-09T05:00:00.000Z', 'GOOD', 7.1, 90);
    const veryGoodWeakStart = synthetic('2026-12-09T07:00:00.000Z', 'VERY_GOOD', 8.0, 40);
    const usableStrongStart = synthetic('2026-12-09T09:00:00.000Z', 'USABLE', 6.9, 99);
    const sorted = [usableStrongStart, goodHighScoreWeakStart, goodLowScoreStrongStart, veryGoodWeakStart].sort(compareTimingRecommendations);
    check('1a. a higher label band always comes first, whatever the start suitability', sorted[0] === veryGoodWeakStart && sorted[3] === usableStrongStart);
    check('1b. within one band the stronger start comes first, even with a lower whole-duration score', sorted[1] === goodLowScoreStrongStart && sorted[2] === goodHighScoreWeakStart);
    const tieA = synthetic('2026-12-09T05:00:00.000Z', 'GOOD', 7.4, 80);
    const tieB = synthetic('2026-12-09T03:00:00.000Z', 'GOOD', 7.6, 80);
    const tieC = synthetic('2026-12-09T02:00:00.000Z', 'GOOD', 7.6, 80);
    const t = [tieA, tieB, tieC].sort(compareTimingRecommendations);
    check('1c. equal start suitability falls back to the whole-duration score, then the earlier start', t[0] === tieC && t[1] === tieB && t[2] === tieA);
    check('1d. commencement suitability is the existing engine key (auraFitScore, else muhurtaScore*5+55)', commencementSuitability({ auraFitScore: 71, muhurtaScore: 9 }) === 71 && commencementSuitability({ muhurtaScore: 4 }) === 75);
    check('1e. topPickBasis: STRONGER_START only when a same-band option shown has a higher score', topPickBasis(sorted) === 'HIGHEST_RATED' && topPickBasis([goodLowScoreStrongStart, goodHighScoreWeakStart]) === 'STRONGER_START' && topPickBasis([goodLowScoreStrongStart]) === undefined);
  }

  // ------------------------------------------------------------------
  // 2. Diversification keeps the order (Requirement 6), and the default
  //    comparator keeps findOptimalTaskTimes' behaviour byte-identical.
  // ------------------------------------------------------------------
  {
    type Opt = { dateLabel: string; startMinute: number; rawScore: number; startTime: string; label: TimingCandidate['label']; score: number; auraFitScore: number; muhurtaScore: number; start: string };
    const opt = (startMinute: number, label: Opt['label'], score: number, comm: number, dateLabel = 'D1'): Opt => ({ dateLabel, startMinute, rawScore: comm, startTime: String(startMinute), label, score, auraFitScore: comm, muhurtaScore: 0, start: new Date(Date.UTC(2026, 11, 9, 0, startMinute)).toISOString() });
    // A strong-start USABLE slot next to (within 90 min of) a VERY_GOOD one.
    const pool = [opt(360, 'USABLE', 6.0, 95), opt(400, 'VERY_GOOD', 8.4, 70), opt(600, 'GOOD', 7.2, 88), opt(900, 'GOOD', 7.8, 60)];
    const picked = selectDiversePlanningOptions([...pool], 3, compareTimingRecommendations).sort(compareTimingRecommendations);
    check('2a. diversification under the shared order never lists a lower band above a higher one', picked.every((c, i) => i === 0 || timingLabelBand(picked[i - 1].label) >= timingLabelBand(c.label)), picked.map((p) => `${p.startMinute} ${p.label}`));
    check('2b. the VERY_GOOD slot wins the 90-minute spacing contest against the strong-start USABLE one', picked.some((p) => p.startMinute === 400) && !picked.some((p) => p.startMinute === 360));
    const legacy = [opt(360, 'USABLE', 6.0, 95), opt(400, 'VERY_GOOD', 8.4, 70), opt(600, 'GOOD', 7.2, 88)];
    const legacyPicked = selectDiversePlanningOptions([...legacy], 3);
    check('2c. default comparator (findOptimalTaskTimes) is unchanged: rawScore first', legacyPicked[0].startMinute === 360);
    const days = [opt(400, 'GOOD', 7.9, 60, 'D1'), opt(600, 'VERY_GOOD', 8.1, 50, 'D1'), opt(300, 'GOOD', 7.0, 95, 'D2'), opt(500, 'GOOD', 7.5, 70, 'D2')];
    const perDay = selectDailyBestPlanningOptions(days, 2, compareTimingRecommendations);
    check('2d. per-day pick (multi-day ranges) uses the shared order: band first, then start suitability', perDay.find((p) => p.dateLabel === 'D1')?.startMinute === 600 && perDay.find((p) => p.dateLabel === 'D2')?.startMinute === 300);
    const perDayLegacy = selectDailyBestPlanningOptions(days, 2);
    check('2e. per-day pick default comparator unchanged (rawScore first)', perDayLegacy.find((p) => p.dateLabel === 'D1')?.startMinute === 400);
  }

  // ------------------------------------------------------------------
  // 3. Engine sweep: order, unaltered scores/labels, unchanged eligibility.
  // ------------------------------------------------------------------
  {
    let searches = 0, orderOk = 0, bandOk = 0, scoresUnaltered = true, frictionNever = true, sawStrongerStart = false, multiDayOk = true;
    for (let d = 0; d < 14; d++) {
      const now = new Date(Date.UTC(2026, 11, 1 + d, 0, 30));
      for (const id of ACTIVITIES) for (const dur of [30, 90]) {
        const req: TimingSearchRequest = { mode: 'FIND', activityId: id, durationMinutes: dur, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now } };
        const r = runTimingSearch(req);
        if (r.candidates.length < 2) continue;
        searches++;
        if (inOrder(r.candidates)) orderOk++;
        if (bandMonotone(r.candidates)) bandOk++;
        if (topPickBasis(r.candidates) === 'STRONGER_START') sawStrongerStart = true;
        for (const c of r.candidates) if ((c.conflicts ?? []).some((x) => x.type === 'FRICTION_WINDOW_BLOCKED')) frictionNever = false;
      }
      if (d % 4 === 0) {
        const s = `2026-12-${String(1 + d).padStart(2, '0')}`, e = `2026-12-${String(7 + d).padStart(2, '0')}`;
        const multi = runTimingSearch({ mode: 'FIND', activityId: 'deep-work', durationMinutes: 60, dateRange: { start: s, end: e }, limit: 3, context: { ...CHENNAI, now } });
        if (!inOrder(multi.candidates)) multiDayOk = false;
      }
    }
    check(`3a. every FIND list (${searches}) is in the shared recommendation order`, searches > 50 && orderOk === searches, { searches, orderOk });
    check('3b. no list shows a lower label above a higher one (cross-band inversions = 0)', bandOk === searches, { searches, bandOk });
    check('3c. friction-blocked times are still never recommended (eligibility unchanged)', frictionNever);
    check('3d. the sweep contains a same-band case decided by the stronger start', sawStrongerStart);
    check('3e. multi-day ranges (per-day selection) are in the shared order', multiDayOk);
    // Scores are the existing whole-duration evaluation, untouched.
    const now = new Date(Date.UTC(2026, 11, 3, 0, 30));
    const r = runTimingSearch({ mode: 'FIND', taskTitle: 'Taxes', durationMinutes: 60, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now } });
    const viaCheck = r.candidates.map((c) => runTimingSearch({ mode: 'CHECK', taskTitle: 'Taxes', durationMinutes: 60, candidateStart: c.start, context: { ...CHENNAI, now } }).requestedCandidate);
    scoresUnaltered = r.candidates.every((c, i) => viaCheck[i]?.score === c.score && viaCheck[i]?.label === c.label && viaCheck[i]?.auraFitScore === c.auraFitScore);
    check('3f. FIND scores and labels equal the CHECK evaluation of the same time (no score alteration)', r.candidates.length > 0 && scoresUnaltered);
  }

  // ------------------------------------------------------------------
  // 4. Downstream: work-hours merge, Home REQUIRE, MCP, Ask, Forward Planner.
  // ------------------------------------------------------------------
  {
    const OFFICE: ConstrainedTimingUser = { id: 'o4', timezone: 'Asia/Kolkata', availabilityConfigured: false, dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: '17:00', dailyRhythmWorkDays: [1, 2, 3, 4, 5] } as ConstrainedTimingUser;
    const deps = { loadConstraintInputs: async () => ({ availability: { configured: false, periods: [] }, plans: [] }) } as never;
    let preferOk = true, requireOk = true, mcpSame = true, askFirstSuitable = true;
    for (let d = 0; d < 10; d++) {
      const now = new Date(Date.UTC(2026, 11, 1 + d, 0, 30));
      for (const id of ['workout', 'meditation', 'deep-work']) {
        const req: TimingSearchRequest = { mode: 'FIND', activityId: id, durationMinutes: 60, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now } };
        const merged = runTimingSearchWithDailyRhythm(req, 'Asia/Kolkata', { workStart: '09:00', workEnd: '17:00', workDays: [1, 2, 3, 4, 5] });
        if (!inOrder(merged.candidates)) preferOk = false;
        const home = await runConstrainedTimingSearch(OFFICE, req, now, deps, { workHours: 'REQUIRE' });
        if (!inOrder(home.candidates)) requireOk = false;
        const fat = await runConstrainedTimingSearch(OFFICE, req, now, deps);
        const mcp = executeFindBestTime({ activityId: id, durationMinutes: 60, timezone: 'Asia/Kolkata', location: { latitude: CHENNAI.latitude, longitude: CHENNAI.longitude }, horizon: 'TODAY', limit: 3, referenceTime: now.toISOString(), dailyRhythm: { workStart: '09:00', workEnd: '17:00', workDays: [1, 2, 3, 4, 5] } });
        if (!mcp.ok || mcp.result.candidates.map((c) => c.start).join() !== fat.candidates.map((c) => c.start).join()) mcpSame = false;
        const parsed = parseAskAuraRequest(`find a time for ${id.replace('-', ' ')} today`, { now, timezone: 'Asia/Kolkata' } as never);
        const user = { id: 'o4', cityName: 'Chennai', latitude: CHENNAI.latitude, longitude: CHENNAI.longitude, timezone: 'Asia/Kolkata' } as unknown as User;
        // Ask's own request (its default duration and date range), run through Find a Time's pipeline.
        let askRequest: TimingSearchRequest | undefined;
        const ask = await orchestrateAskAura(parsed, { userId: 'o4', user, context: { ...CHENNAI, now }, activeWindow: 'NEUTRAL', constrainedTimingSearch: (q: TimingSearchRequest) => { askRequest = q; return runConstrainedTimingSearch(OFFICE, q, now, deps); } } as AskAuraOrchestratorDeps);
        const askBest = (ask.cards?.[0] as { best?: { start: string } } | undefined)?.best?.start;
        if (parsed.intent !== 'TIMING_FIND' || !askRequest) { askFirstSuitable = false; continue; }
        const sameRequestFat = await runConstrainedTimingSearch(OFFICE, askRequest, now, deps);
        if ((askBest ?? null) !== (sameRequestFat.candidates.find(isSuitableOpportunity)?.start ?? null)) askFirstSuitable = false;
      }
    }
    check('4a. work-hours PREFER merge (Find a Time, MCP) keeps the shared order', preferOk);
    check('4b. Home REQUIRE filtering keeps the shared order', requireOk);
    check('4c. MCP find_best_time returns the same order as Find a Time for the same request', mcpSame);
    check("4d. Ask Aura's choice is Find a Time's first suitable option for the same request", askFirstSuitable);
    const mcp = executeFindBestTime({ activityId: 'workout', durationMinutes: 60, timezone: 'Asia/Kolkata', location: { latitude: CHENNAI.latitude, longitude: CHENNAI.longitude }, horizon: 'TODAY', referenceTime: '2026-12-02T00:30:00Z' });
    check('4e. MCP result states how candidates are ordered, distinct from the score', mcp.ok && mcp.result.orderingNote === ORDERING_NOTE && /whole-duration label/.test(ORDERING_NOTE) && /score` rates the whole duration/.test(ORDERING_NOTE));
    check('4f. MCP tool description distinguishes the order from the score', /whole-duration label first; within a label, starts outside Rahu Kalam and Yamagandam first, then how well the start moment suits/.test(FIND_BEST_TIME_TOOL.description));
    const fp = (o: Partial<ForwardPlannerRankInput>): ForwardPlannerRankInput => ({ localDate: '2026-12-10', start: '2026-12-10T04:00:00.000Z', end: '2026-12-10T05:00:00.000Z', personalRelevance: 'RELEVANT', relevantThemes: [], timingLabel: 'GOOD', timingScore: 7.5, ...o });
    const ranked = rankForwardPlannerCandidates([
      fp({ localDate: 'a', timingScore: 7.9, commencementScore: 60 }),
      fp({ localDate: 'b', timingScore: 7.1, commencementScore: 90 }),
      fp({ localDate: 'c', timingLabel: 'VERY_GOOD', timingScore: 8.0, commencementScore: 10 }),
      fp({ localDate: 'd', personalRelevance: 'HIGHLY_RELEVANT', timingLabel: 'USABLE', timingScore: 5.6, commencementScore: 0 }),
    ]);
    check('4g. Forward Planner: personal relevance first (unchanged), then band, then the stronger start', ranked.map((r) => r.localDate).join('') === 'dcba', ranked.map((r) => r.localDate));
  }

  // ------------------------------------------------------------------
  // 5. Explanations say why the first option is first (Requirement 8).
  // ------------------------------------------------------------------
  {
    const top = synthetic('2026-12-09T05:00:00.000Z', 'GOOD', 7.1, 90);
    const sameBandHigherScore = synthetic('2026-12-09T09:00:00.000Z', 'GOOD', 7.9, 60);
    const lowerBand = synthetic('2026-12-09T11:00:00.000Z', 'USABLE', 6.2, 95);
    const now = new Date('2026-12-09T00:30:00.000Z');
    const user = { id: 'o4', cityName: 'Chennai', latitude: CHENNAI.latitude, longitude: CHENNAI.longitude, timezone: 'Asia/Kolkata' } as unknown as User;
    const parsed = parseAskAuraRequest('find a time for deep work today', { now, timezone: 'Asia/Kolkata' } as never);
    const run = (candidates: TimingCandidate[]) => orchestrateAskAura(parsed, { userId: 'o4', user, context: { ...CHENNAI, now }, activeWindow: 'NEUTRAL', constrainedTimingSearch: async () => ({ mode: 'FIND', candidates }) } as AskAuraOrchestratorDeps);
    const diverged = await run([top, sameBandHigherScore, lowerBand]);
    check('5a. Ask: the top pick explains it is first for its stronger start', diverged.message.includes(STRONGER_START_TOP_PICK_NOTE), diverged.message);
    const plain = await run([sameBandHigherScore, lowerBand]);
    check('5b. Ask: no ranking note when the first option is also the highest rated', !plain.message.includes('stronger start'), plain.message);
    const card = (diverged.cards ?? [])[0] as unknown as { best: { reasons: string[] }; others: Array<{ start: string; reasons: string[] }> };
    const sameBandOther = card.others.find((o) => o.start === sameBandHigherScore.start);
    const lowerOther = card.others.find((o) => o.start === lowerBand.start);
    check('5c. Ask: the top pick is never described as "not the strongest"', !card.best.reasons.some((r) => /strongest/.test(r)));
    check('5d. Ask: a same-band option is not called "not the strongest" either', !(sameBandOther?.reasons ?? []).some((r) => /strongest/.test(r)), sameBandOther);
    check('5g. Ask: a lower-band option is still described as not the strongest', (lowerOther?.reasons ?? []).some((r) => /isn't the strongest/.test(r)), lowerOther);
    check('5h. Ask: the top pick has a real explanation (non-vacuous 5c)', card.best.reasons.length === 1 && /generally supportive/.test(card.best.reasons[0]), card.best);
    const html = (rankingNote?: string) => renderToStaticMarkup(React.createElement(TimingResultCard, { kicker: 'BEST MATCH', candidate: top, activityTitle: 'Deep Work', durationMinutes: 60, timezone: 'Asia/Kolkata', isSaving: false, isPlanned: false, onPlan: () => {}, rankingNote }));
    const withNote = html(topPickBasis([top, sameBandHigherScore, lowerBand]) === 'STRONGER_START' ? STRONGER_START_TOP_PICK_NOTE : undefined);
    check('5e. Find a Time: BEST MATCH shows the stronger-start note beside its own whole-duration score', withNote.includes('data-timing-ranking-note') && withNote.includes('Ranked first for its stronger start') && withNote.includes('7.1'));
    check('5f. Find a Time: no note when none is passed', !html().includes('data-timing-ranking-note'));
  }

  // ------------------------------------------------------------------
  // 6. CHECK "better nearby" and COMPARE agree with the shared order.
  // ------------------------------------------------------------------
  {
    let checks = 0, nearbyOk = true, compareOk = true;
    for (let d = 0; d < 10; d++) {
      const now = new Date(Date.UTC(2026, 11, 1 + d, 0, 30));
      for (const id of ['deep-work', 'workout', 'learning']) {
        const find = runTimingSearch({ mode: 'FIND', activityId: id, durationMinutes: 60, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now } });
        for (const c of find.candidates) {
          const r = runTimingSearch({ mode: 'CHECK', activityId: id, durationMinutes: 60, candidateStart: c.start, context: { ...CHENNAI, now } });
          checks++;
          const requested = r.requestedCandidate!;
          if (r.betterNearby && !(compareTimingRecommendations(r.betterNearby, requested) < 0 && r.betterNearby.score >= requested.score + 0.5)) nearbyOk = false;
        }
        if (find.candidates.length >= 2) {
          const cmp = runTimingSearch({ mode: 'COMPARE', activityId: id, durationMinutes: 60, candidateStarts: [...find.candidates].reverse().map((c) => c.start), context: { ...CHENNAI, now } });
          if (cmp.candidates.map((c) => c.start).join() !== find.candidates.map((c) => c.start).join()) compareOk = false;
        }
      }
    }
    check(`6a. CHECK offers a "better nearby" time only when the shared order ranks it above the requested one, with the existing 0.5 margin (${checks} checks)`, checks > 30 && nearbyOk);
    check('6b. COMPARE of FIND\'s own options returns them in FIND\'s order', compareOk);
  }

  // ------------------------------------------------------------------
  // 7. Approved mitigation: within a band, starts outside Rahu Kalam and
  //    Yamagandam come first -- a preference, never an exclusion.
  // ------------------------------------------------------------------
  {
    const rahuStrong = synthetic('2026-12-09T03:00:00.000Z', 'GOOD', 7.9, 95, 'RAHU_KALAM');
    const neutralWeak = synthetic('2026-12-09T05:00:00.000Z', 'GOOD', 7.1, 60);
    const yama = synthetic('2026-12-09T06:00:00.000Z', 'GOOD', 7.5, 90, 'YAMA');
    const gulika = synthetic('2026-12-09T07:00:00.000Z', 'GOOD', 7.3, 92, 'GULIKA');
    const usableNeutral = synthetic('2026-12-09T09:00:00.000Z', 'USABLE', 6.5, 99);
    const sorted = [rahuStrong, yama, usableNeutral, neutralWeak, gulika].sort(compareTimingRecommendations);
    check('7a. within a band, starts outside Rahu Kalam/Yamagandam come first, even with a weaker start and lower score', sorted[0] === gulika && sorted[1] === neutralWeak && sorted[2] === rahuStrong && sorted[3] === yama, sorted.map((c) => c.metadata.windowType));
    check('7b. Gulika is not part of the preference (it keeps its commencement order)', sorted[0] === gulika);
    check('7c. the preference never crosses a band: a GOOD Rahu start still ranks above a USABLE neutral one', sorted.indexOf(rahuStrong) < sorted.indexOf(usableNeutral));
    const viaOverlap = { ...synthetic('2026-12-09T04:00:00.000Z', 'GOOD', 7.0, 80, 'GULIKA'), cautionOverlaps: [{ windowType: 'RAHU_KALAM' as never, label: 'Rahu Kalam', overlapStart: '2026-12-09T04:00:00.000Z', overlapEnd: '2026-12-09T04:30:00.000Z', overlapMinutes: 30, coverage: 'PARTIAL' as never }] };
    check('7d. a Rahu Kalam overlap beginning at the start counts even when the start window resolves to Gulika', rahuYamaStartWindow(viaOverlap) === 'RAHU_KALAM');
    const laterOverlap = { ...synthetic('2026-12-09T04:00:00.000Z', 'GOOD', 7.0, 80), cautionOverlaps: [{ windowType: 'RAHU_KALAM' as never, label: 'Rahu Kalam', overlapStart: '2026-12-09T04:30:00.000Z', overlapEnd: '2026-12-09T05:00:00.000Z', overlapMinutes: 30, coverage: 'PARTIAL' as never }] };
    check('7e. running INTO Rahu Kalam later is not a Rahu start (the whole-duration score already weighs it)', rahuYamaStartWindow(laterOverlap) === undefined);
    check('7f. topPickNote: first because it starts outside Rahu Kalam/Yamagandam', topPickNote([neutralWeak, rahuStrong]) === OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE && topPickNote([neutralWeak, synthetic('2026-12-09T08:00:00.000Z', 'GOOD', 7.9, 50)]) === STRONGER_START_TOP_PICK_NOTE);

    // No alternative outside the caution period: still recommended, caution stated.
    const onlyRahu = [rahuStrong, synthetic('2026-12-09T03:15:00.000Z', 'GOOD', 7.6, 90, 'RAHU_KALAM'), usableNeutral];
    const now = new Date('2026-12-09T00:30:00.000Z');
    const user = { id: 'o4', cityName: 'Chennai', latitude: CHENNAI.latitude, longitude: CHENNAI.longitude, timezone: 'Asia/Kolkata' } as unknown as User;
    const parsed = parseAskAuraRequest('find a time for deep work today', { now, timezone: 'Asia/Kolkata' } as never);
    const ask = await orchestrateAskAura(parsed, { userId: 'o4', user, context: { ...CHENNAI, now }, activeWindow: 'NEUTRAL', constrainedTimingSearch: async () => ({ mode: 'FIND', candidates: onlyRahu }) } as AskAuraOrchestratorDeps);
    const askBest = ((ask.cards ?? [])[0] as unknown as { best?: { start: string } } | undefined)?.best?.start;
    check('7g. no alternative in the band: the Rahu Kalam start is still recommended (no exclusion)', askBest === rahuStrong.start, ask.message);
    check('7h. ...and Ask says so plainly', ask.message.includes('Starts during Rahu Kalam. None of the times found with this rating starts outside Rahu Kalam and Yamagandam.'), ask.message);
    const outside = await orchestrateAskAura(parsed, { userId: 'o4', user, context: { ...CHENNAI, now }, activeWindow: 'NEUTRAL', constrainedTimingSearch: async () => ({ mode: 'FIND', candidates: [neutralWeak, rahuStrong] }) } as AskAuraOrchestratorDeps);
    check('7i. Ask explains a top pick chosen for starting outside Rahu Kalam/Yamagandam, with no caution line', outside.message.includes(OUTSIDE_RAHU_YAMA_TOP_PICK_NOTE) && !outside.message.includes('Starts during'), outside.message);
    const card = renderToStaticMarkup(React.createElement(TimingResultCard, { kicker: 'BEST MATCH', candidate: rahuStrong, activityTitle: 'Deep Work', durationMinutes: 60, timezone: 'Asia/Kolkata', isSaving: false, isPlanned: false, onPlan: () => {}, rankingNote: rahuYamaStartNote(rahuStrong) }));
    check('7j. Find a Time: the best match states its remaining Rahu Kalam start', card.includes('Starts during Rahu Kalam.'));

    const fp = (o: Partial<ForwardPlannerRankInput>): ForwardPlannerRankInput => ({ localDate: 'x', start: '2026-12-10T04:00:00.000Z', end: '2026-12-10T05:00:00.000Z', personalRelevance: 'RELEVANT', relevantThemes: [], timingLabel: 'GOOD', timingScore: 7.5, ...o });
    const ranked = rankForwardPlannerCandidates([fp({ localDate: 'rahu', commencementScore: 99, timingScore: 7.9, startsInRahuOrYama: true }), fp({ localDate: 'plain', commencementScore: 60, timingScore: 7.0 }), fp({ localDate: 'usable', timingLabel: 'USABLE', commencementScore: 99 })]);
    check('7k. Forward Planner: same preference within a band, never across bands', ranked.map((r) => r.localDate).join(',') === 'plain,rahu,usable', ranked.map((r) => r.localDate));

    // Engine: a top pick still starting in Rahu/Yama has no same-band alternative outside them anywhere in the eligible pool.
    let rahuTops = 0, consistent = true;
    for (let d = 0; d < 30; d++) {
      const now2 = new Date(Date.UTC(2026, 11, 1 + d, 0, 30));
      for (const id of ['workout', 'tea-break', 'catch-up', 'shopping-trip', 'deep-work']) {
        const top = runTimingSearch({ mode: 'FIND', activityId: id, durationMinutes: 60, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now: now2 } }).candidates[0];
        if (!top || !rahuYamaStartWindow(top)) continue;
        rahuTops++;
        const pool = runTimingSearch({ mode: 'FIND', activityId: id, durationMinutes: 60, horizon: 'TODAY', limit: 1000, context: { ...CHENNAI, now: now2 } }).candidates;
        if (pool.some((c) => c.label === top.label && !rahuYamaStartWindow(c))) consistent = false;
      }
    }
    check(`7l. every remaining Rahu/Yama top pick (${rahuTops} in this sweep) has no same-band start outside them in the eligible pool`, rahuTops > 0 && consistent);
    // Pinned real case from the validation corpus: Chennai, 11 Dec 2026, workout, 60 min. The only GOOD
    // time starts in the last 3 minutes of Rahu Kalam; every time outside it is USABLE (a lower band).
    const pinned = runTimingSearch({ mode: 'FIND', activityId: 'workout', durationMinutes: 60, horizon: 'TODAY', limit: 3, context: { ...CHENNAI, now: new Date(Date.UTC(2026, 11, 11, 0, 30)) } }).candidates;
    check('7m. pinned no-alternative case: the GOOD Rahu Kalam start stays first (no cross-band demotion, no exclusion)', pinned[0]?.label === 'GOOD' && rahuYamaStartWindow(pinned[0]) === 'RAHU_KALAM' && pinned.slice(1).every((c) => timingLabelBand(c.label) < timingLabelBand('GOOD')), pinned.map((c) => `${c.start} ${c.label}`));
    const mixed = [synthetic('2026-12-09T05:00:00.000Z', 'GOOD', 7.1, 90), synthetic('2026-12-09T07:00:00.000Z', 'GOOD', 7.5, 60), rahuStrong];
    check('7n. the "outside Rahu Kalam" reason is given only when it is the whole reason', topPickNote(mixed) === STRONGER_START_TOP_PICK_NOTE);
    const secondsStart = { ...synthetic('2026-12-09T04:00:30.000Z', 'GOOD', 7.0, 80, 'GULIKA'), cautionOverlaps: [{ windowType: 'YAMA' as never, label: 'Yamagandam', overlapStart: '2026-12-09T04:00:00.000Z', overlapEnd: '2026-12-09T04:30:00.000Z', overlapMinutes: 30, coverage: 'PARTIAL' as never }] };
    check('7o. a start given with seconds still matches a caution overlap beginning in that minute', rahuYamaStartWindow(secondsStart) === 'YAMA');
  }

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
