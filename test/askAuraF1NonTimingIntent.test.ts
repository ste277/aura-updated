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
    const r = await orchestrateAskAura(parse('What should I wear to my interview on Thursday?'), deps);
    check('style reply: no clothing advice, offers timing help, no timing window', r.intent === 'STYLE_QUESTION' && r.message === NON_TIMING_MESSAGES.STYLE_QUESTION && !r.actions);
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
