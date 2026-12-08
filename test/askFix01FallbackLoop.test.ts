/**
 * AURA-ASK-FIX-01 -- Ask Aura's own clarification quick replies must never lead back to the same fallback.
 *
 * Reported: tapping "Check a time" or "Ask about Panchang" on Ask Aura's "I'm not sure what you'd like to time"
 * card sent that label as the next prompt, the parser returned UNKNOWN/LOW, and the orchestrator answered with
 * the SAME card again -- a loop with no way forward (reproduced on main d7662e2b in a real mobile browser).
 * "Add this person" / "Try General instead" (person not found) and the "Who did you mean?" name choices fell
 * into the same fallback.
 *
 * Also pins the composer fix (sticky above the navigation dock; 16px input so iOS doesn't zoom on focus).
 * No database: the orchestrator paths exercised here never read deps.user or the DB.
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseAskAuraRequest, ASK_CLARIFICATION_REPLIES as CLR, ParsedAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, AskAuraOrchestratorDeps, CHECK_A_TIME_EXAMPLES } from '../apps/web/lib/askAuraOrchestrator';
import { DailyAssistantContext } from '../packages/recommendation/src/dailyAssistant';
import { User } from '../apps/web/lib/db';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ' -- ' + JSON.stringify(detail) : ''}`);
  if (!condition) allPassed = false;
}

const NOW = new Date('2026-12-08T06:00:00.000Z');
const parse = (t: string, previous?: ParsedAskAuraRequest) => parseAskAuraRequest(t, { now: NOW, timezone: 'Asia/Kolkata', previous });
const context: DailyAssistantContext = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata', tzOffsetMinutes: 330 };
const FAKE_USER: User = {
  id: 'test-user-ask-fix-01',
  email: 'test-ask-fix-01@example.com',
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
const deps: AskAuraOrchestratorDeps = { userId: FAKE_USER.id, user: FAKE_USER, context, activeWindow: 'NEUTRAL' };

(async () => {
  // The generic fallback the loop kept returning.
  const seed = parse('hmm not sure');
  const fallback = await orchestrateAskAura(seed, deps);
  const FALLBACK = fallback.message;
  check('0a. control: an unrecognised prompt still gets the generic clarification', seed.intent === 'UNKNOWN' && Array.isArray(fallback.cards) && fallback.cards[0].type === 'CLARIFICATION');
  const fallbackOptions = (fallback.cards![0] as unknown as { options: string[] }).options;
  check('0b. the fallback offers exactly the shared labels', JSON.stringify(fallbackOptions) === JSON.stringify([CLR.FIND_A_TIME, CLR.CHECK_A_TIME, CLR.ASK_ABOUT_PANCHANG]), fallbackOptions);

  // 1. Every option on the fallback card leads somewhere new (the loop).
  for (const opt of fallbackOptions) {
    const p = parse(opt, fallback.context as ParsedAskAuraRequest);
    const r = await orchestrateAskAura(p, deps);
    check(`1. "${opt}" from the fallback card does not return the same fallback`, r.message !== FALLBACK, { intent: p.intent, message: r.message });
  }
  check('1a. "Ask about Panchang" is answered as today’s Panchang', parse(CLR.ASK_ABOUT_PANCHANG).intent === 'PANCHANG_QUERY' && parse(CLR.ASK_ABOUT_PANCHANG).horizonPhrase === 'TODAY');
  check('1b. "Find a time" still starts a time search', parse(CLR.FIND_A_TIME).intent === 'TIMING_FIND');
  const checkReply = await orchestrateAskAura(parse(CLR.CHECK_A_TIME), deps);
  const examples = ((checkReply.cards ?? [])[0] as unknown as { options?: string[] } | undefined)?.options ?? [];
  check('1c. "Check a time" gets a guided reply with complete example questions', examples.length === CHECK_A_TIME_EXAMPLES.length && checkReply.message !== FALLBACK, checkReply);
  for (const ex of examples) {
    const p = parse(ex);
    check(`1d. example "${ex}" parses as a confident TIMING_CHECK (no second loop)`, p.intent === 'TIMING_CHECK' && p.confidence === 'HIGH', p);
  }
  check('1e. trailing punctuation and case still match ("check a time?")', parse('check a time?').clarificationReply === 'CHECK_A_TIME');
  check('1f. a sentence that merely contains the words is NOT treated as the quick reply', parse('can you check a time for my run tomorrow').clarificationReply === undefined);

  // 2. Person clarifications (not found / ambiguous).
  const shared = parse('Is tomorrow at 9 AM good for a walk with Priya?');
  check('2a. fixture: a shared request naming a person', shared.scope === 'SHARED' && (shared.personNameQuery ?? '').toLowerCase() === 'priya', shared);
  const addPerson = await orchestrateAskAura(parse(CLR.ADD_THIS_PERSON, shared), deps);
  check('2b. "Add this person" explains where to add them, with no loop card', addPerson.message !== FALLBACK && /My People/.test(addPerson.message) && !addPerson.cards, addPerson);
  const general = parse(CLR.TRY_GENERAL_INSTEAD, shared);
  check('2c. "Try General instead" re-runs the same request without the person', general.intent === shared.intent && general.scope === 'GENERAL' && !general.personNameQuery && general.activityId === shared.activityId, general);
  check('2d. "Try General instead" with no previous request is not invented', parse(CLR.TRY_GENERAL_INSTEAD).scope !== 'GENERAL');
  const choice = parse('Priya Sharma', shared);
  check('2e. choosing an offered name re-runs the request for that person', choice.intent === shared.intent && choice.personNameQuery === 'Priya Sharma' && choice.scope === 'SHARED', choice);
  check('2f. an unrelated short reply is not taken as a person ("thanks")', parse('thanks', shared).personNameQuery !== 'thanks');
  check('2g. a different name is not taken as a choice ("Arjun")', parse('Arjun', shared).personNameQuery !== 'Arjun');
  check('2h. no previous shared request -> a bare name is not a person choice', parse('Priya Sharma').personNameQuery === undefined || parse('Priya Sharma').intent !== 'UNKNOWN');

  // 3. Guard: every static clarification option in the orchestrator comes from the shared labels.
  const src = fs.readFileSync(path.join(__dirname, '../apps/web/lib/askAuraOrchestrator.ts'), 'utf8');
  const literalOptions = src.match(/options:\s*\[\s*'[^']*'/g) ?? [];
  check('3. no hard-coded clarification label in the orchestrator (labels and parser cannot drift)', literalOptions.length === 0, literalOptions);

  // 4. Composer (ASK-FIX-01, mobile visibility): source pins; the real-browser check is in the PR evidence.
  const view = fs.readFileSync(path.join(__dirname, '../apps/web/components/AskAuraView.tsx'), 'utf8');
  const composer = view.slice(view.lastIndexOf('<div', view.indexOf('data-testid="ask-composer"')), view.indexOf('data-testid="ask-composer"'));
  check('4a. the composer is sticky above the navigation dock and its safe-area inset', /position: 'sticky'/.test(composer) && /bottom: 'calc\(env\(safe-area-inset-bottom, 0px\) \+ 68px\)'/.test(composer));
  check('4b. the composer has a solid background (messages never show through)', /background: 'var\(--as-bg-secondary/.test(composer));
  check('4c. the message input is 16px (no iOS zoom on focus) and labelled', /aria-label="Message Aura"/.test(view) && /fontSize: 16, fontFamily: 'inherit'/.test(view));

  console.log(`\n${count} checks`);
  if (!allPassed) {
    console.log('Some AURA-ASK-FIX-01 checks FAILED.');
    process.exit(1);
  }
  console.log('All AURA-ASK-FIX-01 checks passed.');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
