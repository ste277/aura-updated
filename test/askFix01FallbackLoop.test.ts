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
import { parseAskAuraRequest, parseFollowUpChange, ASK_CLARIFICATION_REPLIES as CLR, ParsedAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, AskAuraOrchestratorDeps, CHECK_A_TIME_EXAMPLES, FIND_A_TIME_EXAMPLES, ambiguousPersonResponse } from '../apps/web/lib/askAuraOrchestrator';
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

  // Guided replies: every offered example must itself be a complete, catalog-backed question (review F1/F7: never a
  // plan titled with the raw sentence, never a second loop).
  const planTitles = (r: { actions?: Array<{ type: string; planPayload?: Record<string, unknown> }> }) =>
    (r.actions ?? []).filter((x) => x.type === 'PLAN_THIS').map((x) => String(x.planPayload?.title ?? ''));
  async function checkExamples(label: string, reply: Awaited<ReturnType<typeof orchestrateAskAura>>, expected: readonly string[], intents: string[]) {
    const options = ((reply.cards ?? [])[0] as unknown as { options?: string[] } | undefined)?.options ?? [];
    check(`${label}: guided reply offers the complete example questions`, reply.message !== FALLBACK && JSON.stringify(options) === JSON.stringify(expected), reply);
    for (const ex of options) {
      const p = parse(ex);
      const r = await orchestrateAskAura(p, deps);
      const titles = planTitles(r);
      check(`${label}: example "${ex}" -> ${p.intent} for a catalog activity, no sentence-titled plan`, intents.includes(p.intent) && p.confidence === 'HIGH' && Boolean(p.activityId) && r.message !== FALLBACK && titles.every((t) => t.toLowerCase() !== ex.toLowerCase()), { intent: p.intent, activityId: p.activityId, titles });
    }
  }
  await checkExamples('1b. "Find a time"', await orchestrateAskAura(parse(CLR.FIND_A_TIME), deps), FIND_A_TIME_EXAMPLES, ['TIMING_FIND']);
  check('1b. "Find a time" alone is not a search for an activity called "find a time" (review F7)', parse(CLR.FIND_A_TIME).intent !== 'TIMING_FIND');
  await checkExamples('1c. "Check a time"', await orchestrateAskAura(parse(CLR.CHECK_A_TIME), deps), CHECK_A_TIME_EXAMPLES, ['TIMING_CHECK']);
  check('1e. trailing punctuation and case still match ("check a time?")', parse('check a time?').clarificationReply === 'CHECK_A_TIME');
  check('1f. a sentence that merely contains the words is NOT treated as the quick reply', parse('can you check a time for my run tomorrow').clarificationReply === undefined);

  // 2. Person clarifications (not found / ambiguous).
  const sharedCatalog = parse('Is tomorrow at 9 AM good for a workout with Priya?');
  check('2a. fixture: a shared catalog-activity request naming a person', sharedCatalog.scope === 'SHARED' && (sharedCatalog.personNameQuery ?? '').toLowerCase() === 'priya' && Boolean(sharedCatalog.activityId), sharedCatalog);
  const sharedFree = parse('When is a good time for a walk with Rohini tomorrow?');
  check('2a. fixture: a shared free-text request (no catalog activity)', sharedFree.scope === 'SHARED' && !sharedFree.activityId, sharedFree);
  const addPerson = await orchestrateAskAura(parse(CLR.ADD_THIS_PERSON, sharedCatalog), deps);
  check('2b. "Add this person" explains where to add them, with no loop card', addPerson.message !== FALLBACK && /My People/.test(addPerson.message) && !addPerson.cards, addPerson);
  const general = parse(CLR.TRY_GENERAL_INSTEAD, sharedCatalog);
  check('2c. "Try General instead" re-runs a catalog request without the person', general.intent === sharedCatalog.intent && general.scope === 'GENERAL' && !general.personNameQuery && general.activityId === sharedCatalog.activityId, general);
  const generalRun = await orchestrateAskAura(general, deps);
  check('2c. ...and its answer plans the catalog activity, not the sentence', generalRun.message !== FALLBACK && planTitles(generalRun).every((t) => !/with priya/i.test(t)), planTitles(generalRun));
  const generalFree = parse(CLR.TRY_GENERAL_INSTEAD, sharedFree);
  const generalFreeRun = await orchestrateAskAura(generalFree, deps);
  check('2c. review F1: for a free-text request it asks for the activity instead of searching the whole sentence', generalFree.clarificationReply === 'GENERAL_NEEDS_ACTIVITY' && planTitles(generalFreeRun).length === 0 && generalFreeRun.message !== FALLBACK, { parsed: generalFree, message: generalFreeRun.message });
  await checkExamples('2c. "Try General instead" (free text)', generalFreeRun, FIND_A_TIME_EXAMPLES, ['TIMING_FIND']);
  check('2d. "Try General instead" with no previous request is not invented', parse(CLR.TRY_GENERAL_INSTEAD).scope !== 'GENERAL');

  // Ambiguous names (review F2/F3).
  const ambiguous = ambiguousPersonResponse('TIMING_CHECK', sharedCatalog, ['Priya Sharma', 'Priya Nair']);
  const pending = ambiguous.context as ParsedAskAuraRequest;
  check('2e. "Who did you mean?" offers the distinct names and marks the next turn as a choice', JSON.stringify((ambiguous.cards?.[0] as unknown as { options: string[] }).options) === '["Priya Sharma","Priya Nair"]' && pending.personChoicePending === true);
  const choice = parse('Priya Sharma', pending);
  check('2e. choosing an offered name re-runs the request for that person (choice flag cleared)', choice.intent === sharedCatalog.intent && choice.personNameQuery === 'Priya Sharma' && choice.scope === 'SHARED' && !choice.personChoicePending, choice);
  check('2e. names with brackets or digits are still a choice ("Priya (work)")', parse('Priya (work)', pending).personNameQuery === 'Priya (work)');
  const dup = ambiguousPersonResponse('TIMING_CHECK', sharedCatalog, ['Priya', 'Priya']);
  check('2f. review F2: identical saved names are explained, not offered as identical buttons (no loop)', !dup.cards && /My People/.test(dup.message) && !(dup.context as ParsedAskAuraRequest).personChoicePending, dup);
  const mixed = ambiguousPersonResponse('TIMING_CHECK', sharedCatalog, ['Priya K', 'Priya Sharma', 'priya sharma']);
  const mixedOptions = (mixed.cards?.[0] as unknown as { options?: string[] } | undefined)?.options;
  check('2f. review N1: a mix names the DUPLICATED person and still offers the unique name', /saved as "Priya Sharma"/.test(mixed.message) && JSON.stringify(mixedOptions) === '["Priya K"]' && (mixed.context as ParsedAskAuraRequest).personChoicePending === true, mixed);
  for (const reply of ['Priya is busy', 'thanks Priya', 'Priya yesterday', 'Totally fine']) {
    check(`2g. review F3: after an ordinary shared turn, "${reply}" is not taken as a person`, parse(reply, sharedCatalog).personNameQuery !== reply);
  }
  check('2g. a choice must contain the name asked about ("Arjun" after "Priya")', parse('Arjun', pending).personNameQuery !== 'Arjun');
  check('2h. no previous shared request -> a bare name is not a person choice', parse('Priya Sharma').personNameQuery !== 'Priya Sharma' || parse('Priya Sharma').scope !== 'SHARED');

  // Review F4: the one-turn flags never ride into later turns.
  const afterCheck = parse(CLR.CHECK_A_TIME);
  const followed = parseFollowUpChange('What about tomorrow?', afterCheck);
  check('2i. review F4: a follow-up after a guided reply drops the guided flag', !followed || !followed.clarificationReply, followed);
  const followedChoice = parseFollowUpChange('What about tomorrow?', pending);
  check('2i. review F4: a follow-up after "Who did you mean?" drops the pending-choice flag', !followedChoice || !followedChoice.personChoicePending, followedChoice);
  const why = parse('why?', pending);
  check('2i. review F4: "why?" after "Who did you mean?" drops the pending-choice flag', !why.personChoicePending, why);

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
  check('4d. review F5: only the latest answer’s quick replies are tappable', /onQuickReply=\{index === lastAuraIndex \?/.test(view) && /disabled=\{!onQuickReply\}/.test(view));
  check('4e. review F6: the newest message scrolls clear of the composer and dock', /ref=\{chatEndRef\} style=\{\{ scrollMarginBottom: 'calc\(env\(safe-area-inset-bottom, 0px\) \+ 136px\)' \}\}/.test(view));
  check('4f. quick-reply keys are unique even for identical labels', /key=\{`\$\{i\}-\$\{opt\}`\}/.test(view));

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
