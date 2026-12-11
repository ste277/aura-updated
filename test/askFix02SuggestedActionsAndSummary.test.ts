/**
 * AURA-ASK-FIX-02 -- F2 (suggested actions never become the activity; Plan
 * this saves what was checked) and F3 (the plain-language explanation
 * never contradicts the label shown beside it). DB-free: the real parser,
 * the real orchestrator and the real Timing Search engine, no mocks.
 */
import { parseAskAuraRequest, extractTaskTitle } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, AskAuraOrchestratorDeps } from '../apps/web/lib/askAuraOrchestrator';
import { summarizeReasonsPlainly } from '../packages/muhurta/src/muhurtaPlainLanguage';
import { timingLabelStrength } from '../packages/recommendation/src/timingSearch';
import { fitLabelStrength } from '../packages/recommendation/src/auraFitEngine';
import { buildActivityDiscoveryDescription } from '../packages/recommendation/src/actionCards';
import type { MuhurtaReason } from '../packages/muhurta/src/activityOntology';
import { DailyAssistantContext } from '../packages/recommendation/src/dailyAssistant';
import { User } from '../apps/web/lib/db';

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

const NOW = new Date('2026-08-23T10:00:00.000Z');
const parse = (q: string, now = NOW) => parseAskAuraRequest(q, { now, timezone: 'Asia/Kolkata' } as any);

async function main() {
  // ---- F2: titles are the activity phrase, never the sentence ---------------------------------
  const titles: Array<[string, string | undefined]> = [
    ['When should I do my taxes tomorrow?', 'Taxes'],
    ['Can I call my mom now?', 'Call my mom'],
    ['find a time for groceries', 'Groceries'],
    ['Can I start an important task now?', 'Important task'],
    ['Should I do unicycle rehearsal tomorrow?', 'Unicycle rehearsal'],
    ['find a time today', undefined],
    ['Is now a good time?', undefined],
    ['Is this a good time?', undefined],
    ['Should I avoid anything right now?', undefined],
    ['When is a good time for it?', undefined],
    // review N1/N2 and title nits
    ['Is 6 PM today a good time?', undefined],
    ['Is tomorrow at 9 AM good for a meeting?', 'Meeting'],
    ['which is better for my taxes, 9 AM or 6 PM today?', 'Taxes'],
    ['When should I do my morning pages?', 'Morning pages'],
    ['find a time for evening prayers', 'Evening prayers'],
    ['find a time for my 1:1 with boss', '1:1 with boss'],
    ['When should I avoid traffic?', 'Avoid traffic'],
    ['yes', undefined],
    ['When should I do the evening', undefined],
    ['find a time for sunday school', 'Sunday school'],
  ];
  for (const [q, want] of titles) check(`F2 title of "${q}" is ${want === undefined ? 'none (ask which activity)' : `"${want}"`}`, extractTaskTitle(q) === want, extractTaskTitle(q));

  // ---- F2: default prompt chips and baseline phrases route to an honest workflow --------------
  const routes: Array<[string, (p: any) => boolean, string]> = [
    ['find a time today', (p) => p.intent === 'TIMING_FIND' && p.awaiting === 'ACTIVITY' && p.horizonPhrase === 'TODAY' && !p.taskTitle, 'FIND asks which activity, keeps "today"'],
    ['Is now a good time?', (p) => p.intent === 'TIMING_CHECK' && p.awaiting === 'ACTIVITY' && p.horizonPhrase === 'NOW' && !p.taskTitle, 'CHECK asks which activity, keeps "now"'],
    ['Can I start an important task now?', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Important task' && !p.awaiting, 'CHECK runs for "Important task"'],
    ['Should I avoid anything right now?', (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'CAUTION_WINDOWS', "answers with today's caution windows (was a CHECK of the sentence)"],
    ["What's my best window today?", (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'SUPPORTIVE_WINDOWS', "answers with today's supportive windows (was UNKNOWN)"],
    ['When is my next good window?', (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'SUPPORTIVE_WINDOWS', "answers with today's supportive windows (was the summary card, which lists no windows)"],
    ['When is Rahu Kalam today?', (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'RAHU_KALAM', 'unchanged: a named window'],
    ["What is today's panchang?", (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'FULL', 'unchanged: the Panchang summary'],
    ['What should I do right now?', (p) => p.intent === 'GOOD_RIGHT_NOW', 'unchanged: Good Right Now'],
    ['Is this a good time to work out?', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'workout', 'unchanged: catalog activity CHECK'],
    ['When is the best time for deep work?', (p) => p.intent === 'TIMING_FIND' && p.activityId === 'deep-work', 'unchanged: catalog activity FIND'],
    ['Should I avoid workout right now?', (p) => p.intent !== 'PANCHANG_QUERY', 'a named activity is never turned into a Panchang answer'],
    // review B1: "best time to/for X" is a FIND for X, never the generic window answer
    ['What is the best time to plant tomatoes', (p) => p.intent === 'TIMING_FIND' && p.taskTitle === 'Plant tomatoes', 'B1 FIND for "Plant tomatoes"'],
    ['what is the best time for my mom', (p) => p.intent !== 'PANCHANG_QUERY', 'B1 not a window answer'],
    ["What's the best window for pottery today?", (p) => p.intent !== 'PANCHANG_QUERY', 'B1 not a window answer'],
    ["What's the best time today to plant tomatoes", (p) => p.intent !== 'PANCHANG_QUERY', 'B1 (re-check N10) a day word before "to X" is still a FIND'],
    ["What's the best time tomorrow?", (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'SUPPORTIVE_WINDOWS', 'B1 a bare "best time tomorrow" is the windows answer'],
    // review N1/N2
    ['Is 6 PM today a good time?', (p) => p.intent === 'TIMING_CHECK' && p.awaiting === 'ACTIVITY' && Boolean(p.exactTime) && !p.taskTitle, 'N1 asks which activity, keeps 6 PM'],
    ['which is better for my taxes, 9 AM or 6 PM today?', (p) => p.intent === 'TIMING_COMPARE' && p.confidence === 'HIGH' && p.taskTitle === 'Taxes', 'N2 still a COMPARE for "Taxes"'],
    // review N4: the stated day is kept; a clock time or a person keeps the ordinary path
    ['What should I avoid on friday?', (p) => p.intent === 'PANCHANG_QUERY' && p.panchangField === 'CAUTION_WINDOWS' && p.horizonPhrase !== 'TODAY', 'N4 caution windows for that day'],
    ['Is there anything to avoid at 3 PM today?', (p) => !(p.intent === 'PANCHANG_QUERY' && p.panchangField === 'CAUTION_WINDOWS'), 'N4 a clock time is not "right now"'],
    ['Should I avoid anything with Priya today?', (p) => p.intent !== 'PANCHANG_QUERY', 'N4 a person keeps the shared path'],
  ];
  for (const [q, ok, what] of routes) { const p = parse(q); check(`F2 "${q}": ${what}`, ok(p), p); }

  // review N3: while Aura waits for the activity, an uncataloged answer is accepted with its own title.
  {
    const ask = parse('Is now a good time?');
    const short = parseAskAuraRequest('taxes', { now: NOW, timezone: 'Asia/Kolkata', previous: ask } as any);
    check('N3 a bare uncataloged reply stays a miss (ASK-FIX-01 rule: "banana phone" is never a task)', short.awaiting === 'ACTIVITY' && short.slotMiss === true && !short.taskTitle, short);
    const full = parseAskAuraRequest('Can I do my taxes now?', { now: NOW, timezone: 'Asia/Kolkata', previous: ask } as any);
    check('N3 "Is now a good time?" -> "Can I do my taxes now?" checks "Taxes"', full.intent === 'TIMING_CHECK' && full.taskTitle === 'Taxes' && !full.awaiting, full);
    const find = parseAskAuraRequest('find a time for groceries', { now: NOW, timezone: 'Asia/Kolkata', previous: parse('find a time today') } as any);
    check('N3 "find a time today" -> "find a time for groceries" finds a time for "Groceries"', find.intent === 'TIMING_FIND' && find.taskTitle === 'Groceries' && !find.awaiting, find);
    const why = parseAskAuraRequest('Why?', { now: NOW, timezone: 'Asia/Kolkata', previous: ask } as any);
    check('N3 a question/follow-up is never taken as the activity', why.taskTitle !== 'Why', why);
  }

  // ---- F2/F3 through the real orchestrator ----------------------------------------------------
  const context: DailyAssistantContext = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 };
  const user = { id: 'ask-fix-02-not-a-db-row', email: 'askfix02@example.com', cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata', createdAt: NOW, remindersEnabled: true, reminderLeadMinutes: 15, dayBuilderEnabled: true, dayBuilderMutedGroups: [], dayBuilderPriorities: [], dayBuilderPriorityPersonIds: [], dayBuilderPrioritiesPromptDismissed: true } as unknown as User;
  const depsAt = (now: Date): AskAuraOrchestratorDeps => ({ userId: user.id, user, context: { ...context, now }, activeWindow: 'NEUTRAL' });

  {
    const r = await orchestrateAskAura(parse('find a time today'), depsAt(NOW));
    check('F2 "find a time today" asks which activity (CLARIFICATION) and offers no Plan action', r.cards?.[0]?.type === 'CLARIFICATION' && !(r.actions ?? []).some((a) => a.type === 'PLAN_THIS'), r.message);
  }
  {
    const r = await orchestrateAskAura(parse('Can I start an important task now?'), depsAt(NOW));
    const titlesSaved = (r.actions ?? []).filter((a) => a.type === 'PLAN_THIS').map((a) => a.planPayload?.title);
    check('F2 a Plan saved from "Can I start an important task now?" is titled "Important task", never the sentence', titlesSaved.length === 0 || titlesSaved.every((t) => t === 'Important task'), titlesSaved);
  }

  // Window questions answer from the day's own windows (2026-12-11 Chennai: Rahu 10:37 AM-12:03 PM,
  // Abhijit 11:39 AM-12:25 PM, Yama 1:28-2:54 PM, Gulika 7:46-9:11 AM).
  {
    const at = new Date('2026-12-11T05:30:00.000Z'); // 11:00 AM IST, inside Rahu Kalam
    const avoid = await orchestrateAskAura(parse('Should I avoid anything right now?', at), depsAt(at));
    check('F2 "avoid anything right now" inside Rahu Kalam says so, until when, and what is later', avoid.message === "Right now it's Rahu Kalam until 12:03 PM -- hold off on starting anything important until then. Later today: Yama Gandam 1:28 PM – 2:54 PM.", avoid.message);
    const best = await orchestrateAskAura(parse("What's my best window today?", at), depsAt(at));
    check('F2 "best window today" names the remaining supportive window, its overlap, and that it is general guidance', best.message === 'Supportive Panchang windows today: Abhijit Muhurtham 11:39 AM – 12:25 PM, overlapping Rahu Kalam (24 min, partial). This is general Panchang guidance -- for a specific activity, ask “When should I … today?”', best.message);
    const quiet = new Date('2026-12-11T04:00:00.000Z'); // 9:30 AM IST, no caution active
    const calm = await orchestrateAskAura(parse('Should I avoid anything right now?', quiet), depsAt(quiet));
    check('F2 "avoid anything right now" outside cautions says none is active and lists the rest of today', calm.message === 'No caution window is active right now. Later today: Rahu Kalam 10:37 AM – 12:03 PM, Yama Gandam 1:28 PM – 2:54 PM.', calm.message);
    const late = new Date('2026-12-11T14:00:00.000Z'); // 7:30 PM IST
    const passed = await orchestrateAskAura(parse("What's my best window today?", late), depsAt(late));
    check('F2 "best window today" after both supportive windows says they have passed', /have passed today/.test(passed.message), passed.message);
  }

  // CHECK "Plan this" saves the checked time; a better nearby time is its own labelled action.
  const seen = { goodWithBetter: 0, cautionWithBetter: 0, cautionAlone: 0, good: 0 };
  const strongPhrasesOk: string[] = [];
  for (let m = 0; m < 24 * 60; m += 20) {
    const now = new Date(Date.parse('2026-08-23T00:30:00.000Z') + m * 60_000);
    const r = await orchestrateAskAura(parse('Can I work out now?', now), depsAt(now));
    const card = r.cards?.[0] as any;
    if (!card?.requested) continue;
    const requested = card.requested; const better = card.betterNearby;
    const plans = (r.actions ?? []).filter((a) => a.type === 'PLAN_THIS');
    const planThis = plans.find((a) => a.label === 'Plan this');
    const instead = plans.find((a) => /^Plan .+ instead$/.test(a.label));
    const caution = requested.label === 'CAUTION';
    if (caution && better) seen.cautionWithBetter++; else if (caution) seen.cautionAlone++; else if (better) seen.goodWithBetter++; else seen.good++;
    const ok =
      (caution ? !planThis : planThis?.planPayload?.plannedStartAt === requested.start) &&
      (better && better.label !== 'CAUTION' ? instead?.planPayload?.plannedStartAt === better.start && Boolean(instead?.label.includes(better.startLabel)) : !instead);
    if (!ok) check(`F2 CHECK at ${now.toISOString()}: Plan actions match the checked/better times`, false, { requested: [requested.label, requested.start], better: better?.start, plans: plans.map((a) => [a.label, a.planPayload?.plannedStartAt]) });
    // F3 on the live cards: the explanation never contradicts the label beside it.
    for (const c of [requested, better].filter(Boolean)) {
      const text: string = c.reasons?.[0] ?? '';
      if (c.label === 'EXCELLENT' || c.label === 'VERY_GOOD') {
        if (/not the strongest|isn't the strongest|caution here/.test(text)) check(`F3 ${c.label} card is never "not the strongest"/"caution" (${now.toISOString()})`, false, text);
        else strongPhrasesOk.push(text);
      }
      if (c.label === 'CAUTION' && /^Conditions are (strongly )?supportive/.test(text)) check(`F3 CAUTION card is never "supportive" (${now.toISOString()})`, false, text);
    }
    if (!better && /strongest/.test(requested.reasons?.[0] ?? '')) check(`F3 no stronger option shown -> no "not the strongest" claim (${now.toISOString()})`, false, requested.reasons?.[0]);
  }
  check('F2 CHECK sweep saw a non-caution time (Plan this = that exact time)', seen.good + seen.goodWithBetter > 0, seen);
  check('F2 CHECK sweep saw a caution time (no "Plan this" for a time Aura says to hold off)', seen.cautionAlone + seen.cautionWithBetter > 0, seen);
  check('F2 CHECK sweep saw a better nearby time ("Plan <time> instead" = that exact time)', seen.goodWithBetter + seen.cautionWithBetter > 0, seen);
  console.log(`     (sweep: ${JSON.stringify(seen)}; strong-label cards checked: ${strongPhrasesOk.length})`);

  {
    const r = await orchestrateAskAura(parse('When is the best time for deep work?'), depsAt(NOW));
    const card = r.cards?.[0] as any;
    if (card?.best) {
      check('F3 FIND top pick is never described as "not the strongest"', !/strongest/.test(card.best.reasons?.[0] ?? ''), card.best.reasons);
      check('F3 FIND alternatives may say "not the strongest" only below the top pick (and never when labelled excellent/very good)', (card.others ?? []).every((o: any) => !(o.label === 'EXCELLENT' || o.label === 'VERY_GOOD') || !/strongest|caution here/.test(o.reasons?.[0] ?? '')), card.others?.map((o: any) => [o.label, o.reasons?.[0]]));
    } else check('F3 FIND returned a top pick to check', false, r.message);
  }

  // F3 across many FIND answers: "not the strongest" only when a higher displayed score is shown beside it
  // (the FIND order can differ from the displayed score -- O-4, investigation only, ranking unchanged).
  {
    let cards = 0; let comparative = 0; const bad: unknown[] = [];
    for (let d = 0; d < 20; d++) {
      for (const q of ['When is the best time for deep work?', 'When should I work out today?', 'When is the best time for meditation?']) {
        const now = new Date(Date.UTC(2026, 11, 1 + d, 0, 30));
        const r = await orchestrateAskAura(parse(q, now), depsAt(now));
        const card = r.cards?.[0] as any;
        if (!card?.best) continue;
        const shown = [card.best, ...(card.others ?? [])];
        for (const c of shown) {
          cards++;
          if (/strongest/.test(c.reasons?.[0] ?? '')) {
            comparative++;
            if (!shown.some((o: any) => o !== c && o.label !== 'CAUTION' && o.score > c.score)) bad.push({ d, q, c: [c.startLabel, c.score, c.label, c.reasons?.[0]], shown: shown.map((o: any) => [o.startLabel, o.score, o.label]) });
          }
        }
      }
    }
    check(`F3 FIND sweep: "not the strongest" only beside a higher displayed score (${cards} cards, ${comparative} comparative)`, bad.length === 0 && cards > 0, bad.slice(0, 3));
  }

  // ---- F3: the shared summary itself ---------------------------------------------------------
  const R = (polarities: Array<'SUPPORT' | 'CAUTION' | 'BLOCK' | 'NEUTRAL'>) => polarities.map((polarity, i) => ({ factor: `f${i}`, polarity } as unknown as MuhurtaReason));
  const mixedMostlySupport = R(['SUPPORT', 'SUPPORT', 'CAUTION']);
  const even = R(['SUPPORT', 'CAUTION']);
  check('F3 STRONG + a caution: supportive overall, never "not the strongest"', summarizeReasonsPlainly(mixedMostlySupport, { strength: 'STRONG' }) === 'Conditions are supportive overall, with one factor to keep in mind.');
  check('F3 STRONG with no caution: strongly supportive', summarizeReasonsPlainly(R(['SUPPORT']), { strength: 'STRONG' }) === 'Conditions are strongly supportive for this.');
  check('F3 STRONG even when cautions outnumber supports: never "caution"', !/caution/i.test(summarizeReasonsPlainly(R(['SUPPORT', 'CAUTION', 'CAUTION']), { strength: 'STRONG' }) ?? ''));
  check('F3 WEAK with supports: caution first, never "supportive" as the verdict', summarizeReasonsPlainly(R(['SUPPORT', 'SUPPORT']), { strength: 'WEAK' }) === 'Conditions call for caution here, even though some factors are supportive.');
  check('F3 WEAK with no supports: caution', summarizeReasonsPlainly(R(['CAUTION']), { strength: 'WEAK' }) === 'Conditions call for caution here.');
  check('F3 MODERATE mostly-supportive, nothing stronger shown: no comparative claim', summarizeReasonsPlainly(mixedMostlySupport, { strength: 'MODERATE' }) === 'Conditions are generally supportive.');
  check('F3 MODERATE mostly-supportive beside a stronger option: comparative allowed', summarizeReasonsPlainly(mixedMostlySupport, { strength: 'MODERATE', strongerOptionShown: true }) === "Conditions are generally supportive, although this isn't the strongest window available.");
  check('F3 MODERATE even split, nothing stronger shown: mixed but workable', summarizeReasonsPlainly(even, { strength: 'MODERATE' }) === 'Conditions are mixed for this, but workable.');
  check('F3 no reasons -> no sentence (unchanged)', summarizeReasonsPlainly([], { strength: 'STRONG' }) === undefined);
  check('F3 no context and no caution -> unchanged "supportive" sentence', summarizeReasonsPlainly(R(['SUPPORT'])) === 'Conditions are supportive for this.');
  check('F3 timing labels map EXCELLENT/VERY_GOOD->STRONG, GOOD/USABLE->MODERATE, CAUTION->WEAK', timingLabelStrength('EXCELLENT') === 'STRONG' && timingLabelStrength('VERY_GOOD') === 'STRONG' && timingLabelStrength('GOOD') === 'MODERATE' && timingLabelStrength('USABLE') === 'MODERATE' && timingLabelStrength('CAUTION') === 'WEAK');
  check('F3 fit labels map EXCEPTIONAL/BEST->STRONG, GOOD/SUITABLE->MODERATE, USE_LIGHTLY/AVOID->WEAK', fitLabelStrength('EXCEPTIONAL') === 'STRONG' && fitLabelStrength('BEST') === 'STRONG' && fitLabelStrength('GOOD') === 'MODERATE' && fitLabelStrength('SUITABLE') === 'MODERATE' && fitLabelStrength('USE_LIGHTLY') === 'WEAK' && fitLabelStrength('AVOID') === 'WEAK');
  {
    const best = buildActivityDiscoveryDescription('Meditation', { label: 'BEST', reasons: mixedMostlySupport } as any);
    const avoid = buildActivityDiscoveryDescription('Meditation', { label: 'AVOID', reasons: R(['SUPPORT', 'SUPPORT', 'CAUTION']) } as any);
    check('F3 discovery card "Best fit" is not followed by a "not the strongest" sentence', best.startsWith('Best fit') && !/strongest/.test(best), best);
    check('F3 discovery card "Avoid for now" is not followed by "generally supportive"', avoid.startsWith('Avoid for now') && !/generally supportive/.test(avoid), avoid);
  }

  console.log(allPassed ? 'ALL ASK-FIX-02 F2/F3 CHECKS PASSED' : 'SOME ASK-FIX-02 F2/F3 CHECKS FAILED');
  if (!allPassed) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
