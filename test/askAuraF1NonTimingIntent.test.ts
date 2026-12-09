/**
 * UX-01 F1 -- Ask Aura must not answer clothing, colour or purchase-choice
 * questions with a timing recommendation ("What colour car should I buy?"
 * used to get "You can." plus a timing window).
 *
 * Covers supported (style), unsupported (out of scope), ambiguous and mixed
 * intents, and pins that genuine timing questions keep their existing route.
 */
import { parseAskAuraRequest, classifyNonTimingTopic } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, NON_TIMING_MESSAGES, AskAuraOrchestratorDeps } from '../apps/web/lib/askAuraOrchestrator';
import { validateProductEvent } from '../apps/web/lib/productEvents';
import { DailyAssistantContext } from '../packages/recommendation/src/dailyAssistant';
import { User } from '../apps/web/lib/db';
import { STYLE_REVIEW } from '../packages/numerology/src';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const NOW = new Date('2026-12-01T06:00:00.000Z');
const parse = (t: string) => parseAskAuraRequest(t, { now: NOW, timezone: 'Asia/Kolkata' });

const context: DailyAssistantContext = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 };
// Not a real DB row; the non-timing path never reads deps.
const FAKE_USER: User = {
  id: 'test-user-f1',
  email: 'test-f1@example.com',
  cityName: 'Chennai',
  latitude: 13.0827,
  longitude: 80.2707,
  timezone: 'Asia/Kolkata',
  createdAt: NOW,
  birthDate: null,
  birthTime: null,
  birthCityName: null,
  birthLatitude: null,
  birthLongitude: null,
  birthTimezone: null,
  remindersEnabled: true,
  reminderLeadMinutes: 15,
  dayBuilderEnabled: true,
  dayBuilderMutedGroups: [],
  dayBuilderPriorities: [],
  dayBuilderPriorityPersonIds: [],
  dayBuilderPrioritiesPromptDismissed: true,
} as unknown as User;
const deps: AskAuraOrchestratorDeps = { userId: 'test-user-f1', user: FAKE_USER, context, activeWindow: 'NEUTRAL' };

async function main() {
  // ------------------------------------------------------------
  console.log('\n== F1 reproduction: the reported question ==');
  {
    const p = parse('What colour car should I buy?');
    check('"What colour car should I buy?" is OUT_OF_SCOPE (was TIMING_CHECK)', p.intent === 'OUT_OF_SCOPE' && p.nonTimingTopic === 'COLOUR_OF_OBJECT');
    const r = await orchestrateAskAura(p, deps);
    check('response has no timing window, no Plan action, no "You can"', r.intent === 'OUT_OF_SCOPE' && !r.actions && !(r.cards ?? []).some((c) => c.type !== 'CLARIFICATION') && !/you can\b/i.test(r.message));
    check('response is clear and useful (explains + offers a timing alternative)', r.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_COLOUR && /When should I buy a car\?/.test(r.message));
  }

  // ------------------------------------------------------------
  console.log('\n== Supported: clothing / colour-for-me -> STYLE_QUESTION ==');
  for (const q of [
    'What color should I wear today?',
    'What colour should I wear today?',
    'What should I wear to my interview on Thursday?',
    'Should I wear red today?',
    'What to wear for the wedding?',
    'What outfit for a business meeting tomorrow?',
    'Is red a lucky colour for me?',
    'Best colour for me this week',
  ]) {
    const p = parse(q);
    check(`"${q}" -> STYLE_QUESTION`, p.intent === 'STYLE_QUESTION');
  }
  {
    // Style content gate CLOSED (production + PENDING): the fixed F1 reply.
    const env = process.env as Record<string, string | undefined>;
    const prevEnv = env.NODE_ENV;
    const prevGate = STYLE_REVIEW.status;
    env.NODE_ENV = 'production';
    STYLE_REVIEW.status = 'PENDING'; // simulate a closed gate (the shipped gate is APPROVED since AURA-STYLE-ACTIVATION-01)
    let r: Awaited<ReturnType<typeof orchestrateAskAura>>;
    try { r = await orchestrateAskAura(parse('What should I wear to my interview on Thursday?'), deps); } finally { STYLE_REVIEW.status = prevGate; }
    env.NODE_ENV = prevEnv;
    check('style reply (gate closed): no clothing advice, offers timing help, no timing window', r.intent === 'STYLE_QUESTION' && r.message === NON_TIMING_MESSAGES.STYLE_QUESTION && !r.actions);
    // Gate OPEN (non-production): the three-layer style card, still no timing window or Plan action.
    const open = await orchestrateAskAura(parse('What should I wear to my interview on Thursday?'), deps);
    check('style reply (gate open): STYLE_GUIDANCE card, no timing window / Plan action', open.intent === 'STYLE_QUESTION' && (open.cards ?? []).length === 1 && open.cards![0].type === 'STYLE_GUIDANCE' && !open.actions);
  }

  // ------------------------------------------------------------
  console.log('\n== Unsupported: product / colour-of-object / lucky -> OUT_OF_SCOPE ==');
  const OUT: [string, string][] = [
    ['Which saree should I buy?', 'PURCHASE_CHOICE'],
    ['What colour should I paint my room?', 'COLOUR_OF_OBJECT'],
    ['What should I buy for Diwali?', 'PURCHASE_CHOICE'],
    ['Which phone should I get?', 'PURCHASE_CHOICE'],
    ['What colour bike to buy?', 'COLOUR_OF_OBJECT'],
    ['Is 7 my lucky number?', 'LUCKY'],
    ['Which stock should I buy?', 'PURCHASE_CHOICE'],
  ];
  for (const [q, topic] of OUT) {
    const p = parse(q);
    check(`"${q}" -> OUT_OF_SCOPE / ${topic}`, p.intent === 'OUT_OF_SCOPE' && p.nonTimingTopic === topic);
  }
  {
    const lucky = await orchestrateAskAura(parse('Is 7 my lucky number?'), deps);
    check('lucky reply never labels anything lucky', lucky.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_LUCKY);
    const buy = await orchestrateAskAura(parse('Which phone should I get?'), deps);
    check('purchase reply points to timing help', buy.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_PURCHASE);
  }

  // ------------------------------------------------------------
  console.log('\n== Mixed and genuine timing questions keep their route ==');
  const TIMING: [string, string[]][] = [
    ['When should I buy a car?', ['TIMING_FIND', 'FORWARD_PLAN', 'MUHURTHAM_SEARCH']],
    ['Should I buy a car today?', ['TIMING_FIND', 'TIMING_CHECK', 'FORWARD_PLAN', 'MUHURTHAM_SEARCH']],
    ['Should I buy a red car tomorrow?', ['TIMING_FIND', 'TIMING_CHECK', 'FORWARD_PLAN', 'MUHURTHAM_SEARCH']],
    ['Best time to wear new clothes?', ['TIMING_FIND', 'FORWARD_PLAN', 'UNKNOWN']],
    ['Is today a good day to buy clothes?', ['TIMING_FIND', 'TIMING_CHECK', 'FORWARD_PLAN', 'UNKNOWN']],
    ['When should I go shopping for clothes?', ['TIMING_FIND', 'FORWARD_PLAN']],
    ['Which day should I buy a car?', ['TIMING_CHECK', 'TIMING_FIND', 'FORWARD_PLAN', 'UNKNOWN', 'MUHURTHAM_SEARCH']],
    ['Can I go shopping now?', ['TIMING_CHECK']],
    ['Should I buy gold today?', ['TIMING_FIND', 'TIMING_CHECK', 'FORWARD_PLAN', 'MUHURTHAM_SEARCH']],
  ];
  for (const [q, allowed] of TIMING) {
    const p = parse(q);
    check(`"${q}" is NOT intercepted (stays ${p.intent})`, allowed.includes(p.intent) && p.intent !== 'STYLE_QUESTION' && p.intent !== 'OUT_OF_SCOPE');
  }
  check('classifier returns null for every timing question above', TIMING.every(([q]) => classifyNonTimingTopic(q) === null));

  // ------------------------------------------------------------
  console.log('\n== Existing intents unaffected ==');
  check('"What should I do today?" stays TODAY_GUIDANCE', parse('What should I do today?').intent === 'TODAY_GUIDANCE');
  check('"What should I do right now?" stays GOOD_RIGHT_NOW', parse('What should I do right now?').intent === 'GOOD_RIGHT_NOW');
  check('"What is Rahu Kalam today?" stays PANCHANG_EXPLAIN (as on main)', parse('What is Rahu Kalam today?').intent === 'PANCHANG_EXPLAIN');
  check('"When should I work out tomorrow?" stays timing', ['TIMING_FIND', 'FORWARD_PLAN'].includes(parse('When should I work out tomorrow?').intent));
  check('"Can I meditate now?" stays TIMING_CHECK', parse('Can I meditate now?').intent === 'TIMING_CHECK');
  check('"Is now a good time to work out?" is not intercepted', classifyNonTimingTopic('is now a good time to work out?') === null);
  check('empty text still UNKNOWN', parse('   ').intent === 'UNKNOWN');

  // ------------------------------------------------------------
  console.log('\n== Ambiguous ==');
  // "Should I buy a car?" (no colour, no choice word, no date) -- a yes/no about doing something; left to the timing parser.
  check('"Should I buy a car?" is left to the timing parser', classifyNonTimingTopic('should i buy a car?') === null);
  // "Red or blue?" -- colour mention without a selection word or wear context: not intercepted (falls to existing handling).
  check('"red or blue?" is not intercepted', classifyNonTimingTopic('red or blue?') === null);
  // "Is today good to wear a saree?" -- "is today good" is a timing signal: timing wins.
  check('"Is today good to wear a saree?" -> timing signal wins', classifyNonTimingTopic('is today good to wear a saree?') === null);
  check('case-insensitive', classifyNonTimingTopic('WHAT COLOUR CAR SHOULD I BUY?')?.intent === 'OUT_OF_SCOPE');

  // ------------------------------------------------------------
  console.log('\n== Follow-ups and analytics ==');
  {
    const prev = parse('When should I buy a car?');
    const p = parseAskAuraRequest('Why?', { now: NOW, timezone: 'Asia/Kolkata', previous: prev });
    check('a follow-up after a timing answer is still a follow-up', p.followUp === 'WHY');
  }
  check('analytics accepts STYLE_QUESTION and OUT_OF_SCOPE intents', validateProductEvent('ASK_AURA_INTENT_RESOLVED', { intent: 'STYLE_QUESTION' }).ok && validateProductEvent('ASK_AURA_INTENT_RESOLVED', { intent: 'OUT_OF_SCOPE' }).ok);
  check('analytics still rejects unknown intents', !validateProductEvent('ASK_AURA_INTENT_RESOLVED', { intent: 'NOT_AN_INTENT' }).ok);
  check('replies make no prescriptive / lucky claims', Object.values(NON_TIMING_MESSAGES).every((m) => !/\byou should wear\b|\bis lucky\b|\bwill bring\b/i.test(m)));

  // ------------------------------------------------------------
  // Independent verification R1 (7468c8b0): D1-D4 and nits.
  // ------------------------------------------------------------
  console.log('\n== R1-D1: "what/which/on what/at what <time unit>" is a timing question ==');
  for (const q of ['What month should I buy a car?', 'What day should I buy a car?', 'What date should I buy gold?', 'What week should I buy a phone?', 'What year should I buy a house?', 'On what day should I buy a car?', 'At what hour should I buy gold?', 'Which month should I buy a car?']) {
    check(`"${q}" is not intercepted (timing)`, classifyNonTimingTopic(q) === null && !['STYLE_QUESTION', 'OUT_OF_SCOPE'].includes(parse(q).intent));
  }
  console.log('\n== R1-D2: an incidental "when" clause does not force timing ==');
  for (const [q, intent] of [
    ['What should I wear when I meet my boss?', 'STYLE_QUESTION'],
    ['What colour should I wear when I meet my boss?', 'STYLE_QUESTION'],
    ['What should I wear when I go to the temple?', 'STYLE_QUESTION'],
    ['Which phone should I buy when it launches?', 'OUT_OF_SCOPE'],
    ['What car should I buy when I get my bonus?', 'OUT_OF_SCOPE'],
  ] as const) {
    check(`"${q}" -> ${intent}`, parse(q).intent === intent);
  }
  {
    const r = await orchestrateAskAura(parse('What should I wear when I meet my boss?'), deps);
    check('"…when I meet my boss?" gets no timing window, Plan action or "hold off"', r.intent === 'STYLE_QUESTION' && !r.actions && !/hold off|you can\b/i.test(r.message));
  }
  for (const q of ['When should I wear my new saree?', 'What should I buy and when?', 'Which car should I buy, and when?', "When's the best time to wear my mother's saree?"]) {
    check(`"${q}" keeps its timing route`, classifyNonTimingTopic(q) === null);
  }
  console.log('\n== R1-D3: incidental timing nouns after a preposition ==');
  for (const [q, intent] of [
    ['Which colour should I wear on the auspicious day?', 'STYLE_QUESTION'],
    ['What should I wear for a good day?', 'STYLE_QUESTION'],
    ['What should I wear for my wedding muhurtham?', 'STYLE_QUESTION'],
    ['Which saree should I buy for the muhurtham?', 'OUT_OF_SCOPE'],
  ] as const) {
    check(`"${q}" -> ${intent}`, parse(q).intent === intent);
  }
  check('"Best time to wear new clothes?" (timing noun is the subject) keeps timing', classifyNonTimingTopic('Best time to wear new clothes?') === null);
  check('"Which day should I wear red?" keeps timing', classifyNonTimingTopic('Which day should I wear red?') === null);
  check('"What\'s the best time to wear my sister\'s dress?" keeps timing (apostrophes are not quotes)', classifyNonTimingTopic("What's the best time to wear my sister's dress?") === null);
  console.log('\n== R1-D4: negated and quoted timing words ==');
  for (const [q, intent] of [
    ['Not asking when — which saree should I buy?', 'OUT_OF_SCOPE'],
    ["Don't tell me when, what colour car should I buy?", 'OUT_OF_SCOPE'],
    ['What should I wear? Not looking for the "best time"', 'STYLE_QUESTION'],
    ['What colour should I wear for "best time" day?', 'STYLE_QUESTION'],
    ["I don't want a time, just tell me what colour to wear", 'STYLE_QUESTION'],
  ] as const) {
    check(`"${q}" -> ${intent}`, parse(q).intent === intent);
  }
  // ------------------------------------------------------------
  // Independent verification R2 (cad387ee): N1-N3 -- genuine timing questions must keep main's route.
  // ------------------------------------------------------------
  console.log('\n== R2-N1/N2/N3: timing questions with quotes, "looking for", embedded "when" ==');
  for (const q of [
    '“When should I wear red?”',
    '"Which day should I wear red?"',
    '"When should I wear my new saree?" please',
    'Ask Aura: "when should I wear my new saree?"',
    "I'm looking for the best time to wear my new saree",
    "I'm looking for the best day to wear my wedding saree",
    'Can I wear new clothes during the auspicious time today?',
    'Looking for the right day to buy gold — what should I buy?',
    'Search for a muhurtham to buy gold jewellery and what should I buy?',
    'Waiting for a good day to wear my new saree',
    'Hoping for an auspicious date to wear new clothes this month',
    'Planning to wear new clothes on a good day next week',
    'Can you tell me when I should wear my new saree?',
    'I want to know when I should wear red',
    'Tell me when I can wear my new saree',
    'Do you know when I should wear red?',
    'Wondering when I could wear my new saree',
    'Wear red when exactly?',
    'Wear red when then?',
  ]) {
    check(`"${q}" is not intercepted (keeps main's route)`, classifyNonTimingTopic(q) === null);
  }

  // UX-P1-A (owner D-3): F1 limitations M1 and M2. Each STYLE case below was a timing route on main d7662e2b.
  console.log('\n== UX-P1-A: M1 stated "know when" / trailing "when we can"; M2 fronted occasion ==');
  for (const q of [
    'I know when the wedding is, what should I wear?',
    'We already know when we can meet; what should I wear?',
    'What should I wear when we can finally meet?',
    'On my wedding muhurtham what should I wear?',
    'On my wedding muhurtham, what should I wear?',
    'For the auspicious day, which colour should I wear?',
  ]) {
    check(`M1/M2 "${q}" -> STYLE_QUESTION`, parse(q).intent === 'STYLE_QUESTION');
  }
  for (const q of [
    'I want to know when I should wear red',
    'Do we know when we can meet? What should I wear?',
    'Tell me when I can wear my new saree',
    'When can we meet, and what should I wear?',
    'What should I wear and when can I wear it?',
    'Do you know when I should wear red?',
    'On a good day next week, when should I wear red?',
    // #443 review B2: a stated clause must not swallow a later timing question.
    'I know when the wedding is but when should I wear red?',
    'We know when the puja is so which day should I buy the saree?',
    // #443 review N1: a typographic apostrophe behaves like a straight one.
    'Don’t we know when the wedding is? What should I wear?',
  ]) {
    check(`M1/M2 guard: "${q}" is not intercepted (keeps its timing route)`, classifyNonTimingTopic(q) === null);
  }

  // UX-P1-A review R3: an EXPLICIT timing request takes precedence over stated-occasion / style handling. Each
  // request below keeps exactly the route it has on main f65d2ae1 (ASK-FIX-01), which never had M1.
  console.log('\n== UX-P1-A R3: explicit timing requests take precedence over M1 ==');
  for (const [q, intent] of [
    ['Can I know when is a good time to wear my new saree?', 'TIMING_FIND'],
    ['May I know when is a good time to wear my new saree?', 'TIMING_FIND'],
    ['What should I buy, and tell me when I could buy it', 'TIMING_CHECK'],
    // Equivalent natural-language timing requests.
    ['May I know when I should wear red?', 'UNKNOWN'],
    ['Could I know when I can wear my new saree?', 'UNKNOWN'],
    ['Can we know when we should buy the car?', 'UNKNOWN'],
    ['Could you tell me when I should wear my new saree?', 'UNKNOWN'],
    ['Please let me know when I can buy the gold chain', 'UNKNOWN'],
    ['Let us know when to buy the new car', 'UNKNOWN'],
    ["I'd like to know when is a good time to wear red", 'TIMING_FIND'],
    ['What colour should I wear, and when is the best time to wear it?', 'TIMING_FIND'],
    ['Which saree should I buy? Can you tell me when to buy it?', 'TIMING_CHECK'],
  ] as const) {
    check(`R3 explicit timing "${q}" is not intercepted`, classifyNonTimingTopic(q) === null);
    check(`R3 explicit timing "${q}" keeps main's route (${intent}; got ${parse(q).intent})`, parse(q).intent === intent);
  }
  // ...while stated occasions that do not ask for a time keep the intended M1 behaviour.
  for (const [q, intent] of [
    ['Now I know when the wedding is, what should I wear?', 'STYLE_QUESTION'],
    ['Since we already know when the puja is, which colour should I wear?', 'STYLE_QUESTION'],
    ['Which saree should I buy when we can finally go shopping?', 'OUT_OF_SCOPE'],
    // R3 delta review F2: any declarative opener keeps a stated occasion (only question / request words do not).
    ['Now that I know when the wedding is, what should I wear?', 'STYLE_QUESTION'],
    ['Given that I know when the wedding is, what should I wear?', 'STYLE_QUESTION'],
    ['Actually I know when the wedding is, what should I wear?', 'STYLE_QUESTION'],
    ['Anyway we know when the puja is, which colour should I wear?', 'STYLE_QUESTION'],
    ['Hi - I know when the wedding is, what should I wear?', 'STYLE_QUESTION'],
    ['"I know when the wedding is", what should I wear?', 'STYLE_QUESTION'],
    // R3 delta review F1: precedence never ADDS a timing route main does not have (a reminder is not a timing ask).
    ['What should I wear? Remind me when the wedding is', 'STYLE_QUESTION'],
    ['What should I wear? Show me when the puja is', 'STYLE_QUESTION'],
    ['What should I wear? Advise me when the puja is', 'STYLE_QUESTION'],
    ['Which colour should I wear? Tell us when the puja is', 'STYLE_QUESTION'],
    ['Which saree should I buy? Remind me when the sale starts', 'OUT_OF_SCOPE'],
  ] as const) {
    check(`R3 stated occasion "${q}" -> ${intent} (got ${parse(q).intent})`, parse(q).intent === intent);
  }

  console.log('\n== R1 nits ==');
  check('"Favourable colour for this week" -> STYLE_QUESTION', parse('Favourable colour for this week').intent === 'STYLE_QUESTION');
  {
    const prev = parse('What colour car should I buy?');
    for (const f of ['Why?', 'Plan it', 'Other times']) {
      const fp = parseAskAuraRequest(f, { now: NOW, timezone: 'Asia/Kolkata', previous: prev });
      const r = await orchestrateAskAura(fp, deps);
      check(`follow-up "${f}" after a non-timing reply repeats the non-timing answer (no result wording)`, r.intent === 'OUT_OF_SCOPE' && r.message === NON_TIMING_MESSAGES.OUT_OF_SCOPE_COLOUR && !r.actions);
    }
  }

  console.log(`\n${count} checks`);
  if (!allPassed) {
    console.log('ASK AURA F1 NON-TIMING: FAILURES');
    process.exit(1);
  }
  console.log('ALL ASK AURA F1 NON-TIMING CHECKS PASSED');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
