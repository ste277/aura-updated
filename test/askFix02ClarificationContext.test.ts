/**
 * AURA-ASK-FIX-02 (F2, PM correction) -- when Ask Aura asks "which
 * activity?", the answer COMPLETES the pending request: its date, time,
 * duration and search intent are kept; only what the answer states
 * explicitly overrides them; catalog and free-text activities, short
 * answers and full sentences all behave the same; a generic reply is never
 * saved as a title. Real parser + orchestrator + Timing Search, no DB.
 */
import { parseAskAuraRequest, ParsedAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, AskAuraOrchestratorDeps } from '../apps/web/lib/askAuraOrchestrator';
import { User } from '../apps/web/lib/db';

let failed = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (!condition) failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}

const NOW = new Date('2026-12-09T04:30:00.000Z'); // Wed 10:00 IST
const TZ = 'Asia/Kolkata';
const parse = (q: string, previous?: ParsedAskAuraRequest) => parseAskAuraRequest(q, { now: NOW, timezone: TZ, previous } as any);
const answer = (opener: string, reply: string) => parse(reply, parse(opener));

async function main() {
  // Openers that ask for the activity, with the details each one already gave.
  const checkNow = parse('Is now a good time?');
  const checkAt = parse('Is 6 PM today a good time?');
  const findTomorrow = parse('find a time tomorrow');
  const findLong = parse('find a time today for 90 minutes');
  check('setup: each opener asks which activity and keeps its details', checkNow.awaiting === 'ACTIVITY' && checkNow.horizonPhrase === 'NOW'
    && checkAt.awaiting === 'ACTIVITY' && checkAt.exactTime === '18:00' && checkAt.horizonPhrase === 'TODAY'
    && findTomorrow.awaiting === 'ACTIVITY' && findTomorrow.horizonPhrase === 'TOMORROW'
    && findLong.awaiting === 'ACTIVITY' && findLong.durationMinutes === 90, { checkNow, checkAt, findTomorrow, findLong });

  // ---- the answer completes the pending request: short / full, catalog / free text ----------------
  const cases: Array<[string, ParsedAskAuraRequest, string, (p: ParsedAskAuraRequest) => boolean]> = [
    ['short catalog answer keeps CHECK now', checkNow, 'Workout', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'workout' && p.horizonPhrase === 'NOW' && !p.awaiting],
    ['short free-text answer keeps CHECK now', checkNow, 'taxes', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && !p.activityId && p.horizonPhrase === 'NOW' && !p.awaiting],
    ['full catalog sentence keeps CHECK now', checkNow, 'Can I work out?', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'workout' && p.horizonPhrase === 'NOW' && !p.awaiting],
    ['full free-text sentence keeps CHECK now', checkNow, 'Can I do my taxes?', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && p.horizonPhrase === 'NOW' && !p.awaiting],
    ['short catalog answer keeps the 6 PM instant', checkAt, 'Meditation', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'meditation' && p.exactTime === '18:00' && p.horizonPhrase === 'TODAY'],
    ['short free-text answer keeps the 6 PM instant', checkAt, 'taxes', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && p.exactTime === '18:00' && p.horizonPhrase === 'TODAY'],
    ['full free-text sentence keeps the 6 PM instant (was: checked now)', checkAt, 'Should I do my taxes?', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && p.exactTime === '18:00' && p.horizonPhrase === 'TODAY'],
    ['full catalog sentence keeps the 6 PM instant', checkAt, 'Should I meditate?', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'meditation' && p.exactTime === '18:00'],
    ['short catalog answer keeps FIND tomorrow', findTomorrow, 'Workout', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.activityId === 'workout' && p.horizonPhrase === 'TOMORROW'],
    ['short free-text answer keeps FIND tomorrow', findTomorrow, 'groceries', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.taskTitle === 'Groceries' && p.horizonPhrase === 'TOMORROW'],
    ['full free-text find sentence keeps tomorrow (was: searched today)', findTomorrow, 'When should I do my taxes?', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.taskTitle === 'Taxes' && p.horizonPhrase === 'TOMORROW'],
    ['full catalog find sentence keeps tomorrow (was: searched today)', findTomorrow, 'When should I meditate?', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.activityId === 'meditation' && p.horizonPhrase === 'TOMORROW'],
    ['the stated duration is kept (catalog)', findLong, 'Deep work', (p) => p.intent === 'TIMING_FIND' && p.activityId === 'deep-work' && p.durationMinutes === 90],
    ['the stated duration is kept (free text)', findLong, 'pottery', (p) => p.intent === 'TIMING_FIND' && p.taskTitle === 'Pottery' && p.durationMinutes === 90],
    // ---- explicit new information overrides ---------------------------------------------------------
    ['an explicit time overrides the pending instant', checkAt, 'taxes at 7 PM', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && p.exactTime === '19:00'],
    ['an explicit day overrides on a FIND (catalog)', findTomorrow, 'meditation today', (p) => p.intent === 'TIMING_FIND' && p.activityId === 'meditation' && p.horizonPhrase === 'TODAY'],
    ['an explicit day overrides on a FIND (free text)', findTomorrow, 'When should I do my taxes today?', (p) => p.intent === 'TIMING_FIND' && p.taskTitle === 'Taxes' && p.horizonPhrase === 'TODAY'],
    ['an explicit duration overrides', findLong, 'pottery for 30 minutes', (p) => p.taskTitle === 'Pottery' && p.durationMinutes === 30],
    ['an explicit day on a CHECK asks for the time -- catalog', checkNow, 'Can I meditate tomorrow?', (p) => p.intent === 'TIMING_CHECK' && p.activityId === 'meditation' && p.horizonPhrase === 'TOMORROW' && p.awaiting === 'WHEN'],
    ['...and the same for free text (was: a miss)', checkNow, 'Can I do my taxes tomorrow?', (p) => p.intent === 'TIMING_CHECK' && p.taskTitle === 'Taxes' && p.horizonPhrase === 'TOMORROW' && p.awaiting === 'WHEN'],
    ['an explicit find question on a pending CHECK starts that find (catalog)', checkNow, 'When should I meditate tomorrow?', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.activityId === 'meditation' && p.horizonPhrase === 'TOMORROW' && !p.awaiting],
    ['...and the same for free text', checkNow, 'When should I do my taxes tomorrow?', (p) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.taskTitle === 'Taxes' && p.horizonPhrase === 'TOMORROW' && !p.awaiting],
    // ---- generic / non-activity replies are never titles ------------------------------------------
    ['a generic reply is a miss, never a title', checkNow, 'anything', (p) => p.awaiting === 'ACTIVITY' && p.slotMiss === true && !p.taskTitle && !p.activityId],
    ['"ok" is a miss, never a title', findTomorrow, 'ok', (p) => p.awaiting === 'ACTIVITY' && !p.taskTitle && p.horizonPhrase === 'TOMORROW'],
    ['a follow-up ("Why?") is never a title', checkNow, 'Why?', (p) => !p.taskTitle && !p.activityId],
    ['a timing-only reply is not an activity (keeps waiting)', findTomorrow, 'in the morning', (p) => p.awaiting === 'ACTIVITY' && !p.taskTitle],
    // ---- a different complete question is answered directly ---------------------------------------
    ["a different question is answered directly", checkNow, "What's today's panchang?", (p) => p.intent === 'PANCHANG_QUERY' && !p.awaiting],
  ];
  // review B1: replies that do not name an activity never become a title (all six openers).
  const openers: Array<[string, ParsedAskAuraRequest]> = [['Is now a good time?', checkNow], ['Is 6 PM today a good time?', checkAt], ['find a time tomorrow', findTomorrow], ['find a time today for 90 minutes', findLong], ['Find a time', parse('Find a time')], ['Check a time', parse('Check a time')]];
  const nonActivities = ['whatever', 'idk', 'not sure', 'nope', 'no thanks', 'ok then', 'hello', 'help me', 'How are you', 'What time is it?', 'you choose', 'surprise me', 'any activity', 'the usual', 'stop', 'start over', 'What about tomorrow?', 'What about Friday?', 'What about taxes?', 'Mom', 'My wife', 'with Priya', 'yes', 'Other times',
    // review B7 / N6: everyday phrasings around the same words
    'yes please', 'sure thing', 'ok sounds good', 'thanks a lot', 'no idea', 'no preference', 'hello there', 'hi aura', 'none of these', 'nothing really', 'something fun', 'something else', 'anything is fine', 'whatever you think', 'nah thanks', 'fine thanks', 'same as yesterday', 'any time', 'maybe later', 'help me plan',
    'you decide', 'up to you', 'your call', 'let me think', 'not now', 'not today', 'not yet', 'never', 'dont know', "doesn't matter", 'please', 'go ahead', 'tell me', 'show me', 'i need help', 'hmm', 'um', 'lol', 'good', 'great', 'cool', 'anytime', 'sounds good', 'got it', 'good evening', 'hold on', 'forget it', 'i dont care', 'done'];
  for (const [name, opener] of openers) {
    const titled = nonActivities.map((r) => [r, parse(r, opener)] as const).filter(([, p]) => Boolean(p.taskTitle) && !opener.taskTitle);
    check(`B1 after "${name}": no non-activity reply becomes a title (${nonActivities.length} replies)`, titled.length === 0, titled.map(([r, p]) => [r, p.taskTitle]));
  }
  for (const [label, opener, reply, ok] of [
    // review B2: a person in the reply is carried, not dropped
    ['B2 a catalog answer with a person keeps the person (SHARED) and the 6 PM instant', checkAt, 'meditation with Priya', (p: ParsedAskAuraRequest) => p.activityId === 'meditation' && p.scope === 'SHARED' && p.personNameQuery === 'priya' && p.exactTime === '18:00'],
    ['B2 a full sentence with a person and its own time keeps the person', checkNow, 'Can I meditate with Priya tomorrow at 9 AM?', (p: ParsedAskAuraRequest) => p.activityId === 'meditation' && p.scope === 'SHARED' && p.personNameQuery === 'priya'],
    ['B2 a free-text sentence with a person: title without the person, person carried', checkNow, 'Can I do pottery with Rohini?', (p: ParsedAskAuraRequest) => p.taskTitle === 'Pottery' && p.scope === 'SHARED' && p.personNameQuery === 'rohini'],
    // review B4: a comparison is answered as a comparison
    ['B4 a comparison is its own question', checkAt, 'Which is better for workout, 6 PM or 7 PM?', (p: ParsedAskAuraRequest) => p.intent === 'TIMING_COMPARE' && p.activityId === 'workout'],
    // review N1: an explicit check of a clock time on a pending FIND checks that time
    ['N1 an explicit timed check on a pending FIND checks that time', findTomorrow, 'Can I work out at 7 PM tomorrow?', (p: ParsedAskAuraRequest) => p.intent === 'TIMING_CHECK' && p.activityId === 'workout' && p.exactTime === '19:00' && p.horizonPhrase === 'TOMORROW'],
    // review N2: an explicit find on a pending CHECK keeps the pending day when it names none
    ['N2 a find question on a pending CHECK tomorrow keeps tomorrow', parse('Is 6 PM tomorrow a good time?'), 'When should I meditate?', (p: ParsedAskAuraRequest) => (p.intent === 'FORWARD_PLAN' || p.intent === 'TIMING_FIND') && p.activityId === 'meditation' && p.horizonPhrase === 'TOMORROW' && !p.exactTime],
  ] as Array<[string, ParsedAskAuraRequest, string, (p: ParsedAskAuraRequest) => boolean]>) {
    const p = parse(reply, opener);
    check(`${label}`, ok(p), p);
  }
  // review N3/N4: genuine short activities are accepted; parseScope's non-person words are never carried as a person
  for (const [reply, title] of [['do laundry', 'Laundry'], ['stop smoking', 'Stop smoking'], ['fine dining', 'Fine dining'], ['help mom move', 'Help mom move'], ['any errands', 'Any errands'], ['later shift', 'Shift'], ['prepare slides for the board meeting', 'Prepare slides for the board meeting'], ['taxes', 'Taxes'], ['haircut', 'Haircut'], ['walk the dog', 'Walk the dog'], ['no-spend shopping', 'No-spend shopping'], ['same-day delivery pickup', 'Same-day delivery pickup']] as const) {
    const p = parse(reply, checkNow);
    check(`N3 "${reply}" is a genuine activity answer ("${title}")`, p.taskTitle === title && !p.awaiting, p);
  }
  for (const reply of ['dinner with friends', 'coffee with a client', 'lunch with the team']) {
    const p = parse(reply, checkNow);
    check(`N4 "${reply}" never carries a non-person ("friends"/"a"/"the") as the person`, !['friends', 'a', 'the', 'the team'].includes(p.personNameQuery ?? '') && !p.awaiting, p);
  }

  // review B3: "Try General instead" on a shared free-text request never titles the GENERAL search with the person.
  {
    const shared = parse('Can I do pottery with Rohini at 6 PM today?');
    const general = parse('Try General instead', { ...shared, awaiting: 'PERSON' } as ParsedAskAuraRequest);
    check('B3 setup: "Try General instead" asks for the activity, keeping 6 PM today', general.awaiting === 'ACTIVITY' && general.scope === 'GENERAL' && general.exactTime === '18:00', general);
    const short = parse('pottery', general);
    check('B3 "pottery" completes the GENERAL check at 6 PM, titled "Pottery"', short.intent === 'TIMING_CHECK' && short.taskTitle === 'Pottery' && short.scope === 'GENERAL' && short.exactTime === '18:00', short);
    for (const r of ['with Rohini', 'pottery with Rohini']) {
      const p = parse(r, general);
      check(`B3 "${r}" never gives a GENERAL search titled with the person`, !(p.scope !== 'SHARED' && /rohini/i.test(p.taskTitle ?? '')), p);
    }
  }

  for (const [label, opener, reply, ok] of cases) {
    const p = parse(reply, opener);
    check(`"${reply}" after "${opener.intent}${opener.exactTime ? ' ' + opener.exactTime : ''} ${opener.horizonPhrase ?? ''}": ${label}`, ok(p), p);
  }
  {
    const miss = parse('anything', checkNow);
    const second = parse('anything', miss);
    check('a second generic reply ends the workflow (no endless re-asking)', second.intent === 'UNKNOWN');
    const recovered = parse('taxes', miss);
    check('a free-text answer after one miss still completes, with the original details', recovered.intent === 'TIMING_CHECK' && recovered.taskTitle === 'Taxes' && recovered.horizonPhrase === 'NOW' && !recovered.awaiting, recovered);
  }

  // ---- through the orchestrator: the saved Plan is the clarified activity at the original time ------
  const context = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 } as any;
  const deps: AskAuraOrchestratorDeps = { userId: 'askfix02-clar', user: { id: 'askfix02-clar' } as unknown as User, context, activeWindow: 'NEUTRAL' };
  {
    const r = await orchestrateAskAura(answer('Is 6 PM today a good time?', 'Should I do my taxes?'), deps);
    const card = r.cards?.[0] as any;
    const plans = (r.actions ?? []).filter((a) => a.type === 'PLAN_THIS');
    check('orchestrator: the CHECK is for 6:00 PM today (the original instant)', card?.requested?.startLabel === '6:00 PM', card?.requested?.startLabel);
    check('orchestrator: every Plan action is titled "Taxes", never the sentence or a generic word', plans.every((a) => a.planPayload?.title === 'Taxes'), plans.map((a) => a.planPayload?.title));
    const planThis = plans.find((a) => a.label === 'Plan this');
    check('orchestrator: "Plan this" (when offered) saves the original 6:00 PM instant', !planThis || planThis.planPayload?.plannedStartAt === card?.requested?.start, planThis?.planPayload?.plannedStartAt);
  }
  {
    const r = await orchestrateAskAura(answer('find a time today for 90 minutes', 'pottery'), deps);
    const card = r.cards?.[0] as any;
    const best = card?.best;
    check('orchestrator: the FIND for "Pottery" keeps the 90-minute duration', best && (Date.parse(best.end) - Date.parse(best.start)) / 60000 === 90, best && [best.start, best.end]);
    const plan = (r.actions ?? []).find((a) => a.type === 'PLAN_THIS');
    check('orchestrator: the saved title is "Pottery"', !plan || plan.planPayload?.title === 'Pottery', plan?.planPayload?.title);
  }
  // review B5/B6: a future-day find for free text or with a person runs as a find on that day, never the
  // catalog-only, person-less Forward Planner.
  for (const [opener, reply, title] of [['find a time tomorrow', 'taxes', 'Taxes'], ['find a time tomorrow', 'Can I do my taxes?', 'Taxes'], ['Is 6 PM tomorrow a good time?', 'When should I do my taxes?', 'Taxes']] as const) {
    const parsed = answer(opener, reply);
    const r = await orchestrateAskAura(parsed, deps);
    const card = r.cards?.[0] as any;
    const plan = (r.actions ?? []).find((a) => a.type === 'PLAN_THIS');
    const day = card?.best ? new Date(card.best.start).toLocaleDateString('en-CA', { timeZone: TZ }) : undefined;
    check(`B5 "${opener}" -> "${reply}": a find for "${title}" tomorrow (not "what activity?" again)`, parsed.intent === 'TIMING_FIND' && parsed.horizonPhrase === 'TOMORROW' && card?.type === 'TIMING_RESULT' && day === '2026-12-10' && (!plan || plan.planPayload?.title === title), { intent: parsed.intent, message: r.message, day, title: plan?.planPayload?.title });
  }
  {
    const parsed = answer('find a time tomorrow', 'meditation with Priya');
    check('B6 "find a time tomorrow" -> "meditation with Priya" stays a shared find for tomorrow (never the person-less Forward Planner)', parsed.intent === 'TIMING_FIND' && parsed.scope === 'SHARED' && parsed.personNameQuery === 'priya' && parsed.horizonPhrase === 'TOMORROW', parsed);
    const catalog = answer('find a time tomorrow', 'meditation');
    check('B6 control: a catalog answer for tomorrow alone still uses the Forward Planner', catalog.intent === 'FORWARD_PLAN' && catalog.activityId === 'meditation', catalog);
  }
  {
    const r = await orchestrateAskAura(answer('Is now a good time?', 'anything'), deps);
    check('orchestrator: a generic reply re-asks for the activity and offers nothing to save', r.cards?.[0]?.type === 'CLARIFICATION' && !(r.actions ?? []).some((a) => a.type === 'PLAN_THIS'), r.message);
  }

  console.log(failed === 0 ? 'ALL ASK-FIX-02 CLARIFICATION CONTEXT CHECKS PASSED' : 'SOME ASK-FIX-02 CLARIFICATION CONTEXT CHECKS FAILED');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
