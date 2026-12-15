/**
 * AURA-ASK-FIX-01 -- Ask Aura conversational loop regression tests.
 *
 * Reproduced Production failure: Ask Aura's own suggested actions ("Find a
 * time", "Check a time", "Ask about Panchang") are sent back verbatim as
 * the next prompt. Before this fix "Check a time" and "Ask about Panchang"
 * parsed to UNKNOWN -- which returned the SAME fallback and the SAME
 * options again, an endless loop -- and "Find a time" became a free-text
 * task literally called "find a time". Person-clarification options ("Try
 * General instead", a chosen name) were lost the same way.
 *
 * DB-free: drives the REAL parser (packages/recommendation/src/askAuraIntent.ts)
 * and the REAL orchestrator (apps/web/lib/askAuraOrchestrator.ts) exactly as
 * POST /api/ask-aura does (parseFollowUpChange -> parseAskAuraRequest ->
 * orchestrateAskAura -> retainContextOnUnknown), echoing each response's
 * `context` back as the next turn's `previous`, the way AskAuraView does.
 *
 * Run: npx ts-node test/askAuraFix01ConversationLoop.test.ts
 */
import { ASK_AURA_STARTERS, ASK_AURA_TRY_GENERAL, parseAskAuraRequest, parseFollowUpChange, ParsedAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import {
  AskAuraOrchestratorDeps,
  AskAuraResponse,
  ASK_AURA_ACTIVITY_CHOICES,
  orchestrateAskAura,
  personClarificationResponse,
  personSlotMissResponse,
  retainContextOnUnknown,
  sanitizeAskAuraPreviousContext,
  unknownRequestResponse,
} from '../apps/web/lib/askAuraOrchestrator';
import { FULL_ACTIVITY_CATALOG, findActivityIntent } from '../packages/recommendation/src/personalizedTasks';
import { DailyAssistantContext } from '../packages/recommendation/src/dailyAssistant';
import { User } from '../apps/web/lib/db';

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean) {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
}

const NOW = new Date('2026-08-23T04:30:00.000Z'); // Sunday 10:00 IST
const TZ = 'Asia/Kolkata';
const context: DailyAssistantContext = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
const FAKE_USER: User = {
  id: 'ask-fix-01-not-a-db-row',
  email: 'ask-fix-01@example.com',
  cityName: 'Chennai',
  latitude: 13.0827,
  longitude: 80.2707,
  timezone: TZ,
  createdAt: NOW,
  birthDate: new Date('1990-06-15T00:00:00.000Z'),
  birthTime: '08:30',
  birthCityName: 'Chennai',
  birthLatitude: 13.0827,
  birthLongitude: 80.2707,
  birthTimezone: TZ,
  remindersEnabled: true,
  reminderLeadMinutes: 15,
  dayBuilderEnabled: true,
  dayBuilderMutedGroups: [],
  dayBuilderPriorities: [],
  dayBuilderPriorityPersonIds: [],
  dayBuilderPrioritiesPromptDismissed: true,
};
const deps: AskAuraOrchestratorDeps = { userId: FAKE_USER.id, user: FAKE_USER, context, activeWindow: 'NEUTRAL' };

/** One turn, exactly as the route handles it. */
function parseTurn(prompt: string, previous?: ParsedAskAuraRequest): ParsedAskAuraRequest {
  const followUpChange = previous ? parseFollowUpChange(prompt, previous) : null;
  return followUpChange ?? parseAskAuraRequest(prompt, { now: NOW, timezone: TZ, previous });
}
async function turn(prompt: string, previous?: ParsedAskAuraRequest): Promise<AskAuraResponse> {
  const parsed = parseTurn(prompt, previous);
  return retainContextOnUnknown(await orchestrateAskAura(parsed, deps), previous);
}
function options(response: AskAuraResponse): string[] {
  const card = response.cards?.find((c) => c.type === 'CLARIFICATION');
  return ((card?.options as string[] | undefined) ?? []).slice();
}
function hasCard(response: AskAuraResponse, type: string): boolean {
  return Boolean(response.cards?.some((c) => c.type === type));
}
const ctx = (r: AskAuraResponse) => r.context as ParsedAskAuraRequest;
const FALLBACK_PREFIX = "I'm not sure what you'd like to time";

async function main() {
  // ============================================================
  // 1. Reproduction: the fallback's own options no longer loop.
  // ============================================================
  const fallback = await turn('asdf qwerty');
  check('1. an unrecognised prompt returns the UNKNOWN fallback', fallback.intent === 'UNKNOWN' && fallback.message.startsWith(FALLBACK_PREFIX));
  check('1. the fallback offers exactly the three starters', JSON.stringify(options(fallback)) === JSON.stringify([ASK_AURA_STARTERS.FIND, ASK_AURA_STARTERS.CHECK, ASK_AURA_STARTERS.PANCHANG]));
  check('1. the fallback suggests a concrete example to recover', /When should I work out tomorrow/.test(fallback.message));
  for (const option of options(fallback)) {
    const r = await turn(option, ctx(fallback));
    check(`1. selecting "${option}" from the fallback never returns the fallback again`, r.intent !== 'UNKNOWN' && !r.message.startsWith(FALLBACK_PREFIX));
  }

  // ============================================================
  // 2. Find a time -> asks for the activity -> runs a timing search.
  // ============================================================
  {
    const p = parseTurn('Find a time', ctx(fallback));
    check('2. "Find a time" parses to TIMING_FIND awaiting an ACTIVITY', p.intent === 'TIMING_FIND' && p.awaiting === 'ACTIVITY' && !p.taskTitle);
    const ask = await turn('Find a time', ctx(fallback));
    check('2. Find a time asks what to find a time for', /What would you like to find a time for\?/.test(ask.message));
    const choices = options(ask);
    check('2. Find a time offers the catalog activity choices', choices.length === ASK_AURA_ACTIVITY_CHOICES.length);
    for (const title of choices) {
      const id = findActivityIntent(title.toLowerCase())?.id;
      check(`2. activity choice "${title}" resolves to its own catalog activity`, Boolean(id) && ASK_AURA_ACTIVITY_CHOICES.includes(id!));
    }
    const result = await turn('Workout', ctx(ask));
    check('2. answering "Workout" runs Timing Find for workout today', result.intent === 'TIMING_FIND' && ctx(result).activityId === 'workout' && ctx(result).horizonPhrase === 'TODAY');
    check('2. the Find result carries a TIMING_RESULT card', hasCard(result, 'TIMING_RESULT'));
    check('2. the Find result context no longer awaits anything', !ctx(result).awaiting);

    const later = parseTurn('Deep work tomorrow morning', ctx(ask));
    check('2. answering with activity + future day routes to FORWARD_PLAN', later.intent === 'FORWARD_PLAN' && later.activityId === 'deep-work' && later.horizonPhrase === 'TOMORROW' && later.timePreference === 'MORNING');
  }

  // ============================================================
  // 3. Check a time -> collects activity, date and time.
  // ============================================================
  {
    const ask = await turn('Check a time');
    check('3. "Check a time" asks which activity to check', ask.intent === 'TIMING_CHECK' && /What activity would you like to check\?/.test(ask.message) && ctx(ask).awaiting === 'ACTIVITY');

    const when = await turn('Workout', ctx(ask));
    check('3. after the activity, Check asks for a day and time', ctx(when).awaiting === 'WHEN' && ctx(when).activityId === 'workout' && /When would you like to do Workout\?/.test(when.message));
    for (const option of options(when)) {
      const p = parseTurn(option, ctx(when));
      check(`3. WHEN option "${option}" completes the check`, p.intent === 'TIMING_CHECK' && !p.awaiting && p.activityId === 'workout');
    }

    const done = await turn('Tomorrow 9 AM', ctx(when));
    check('3. "Tomorrow 9 AM" runs TIMING_CHECK at 09:00 tomorrow', done.intent === 'TIMING_CHECK' && ctx(done).exactTime === '09:00' && ctx(done).horizonPhrase === 'TOMORROW');
    check('3. the Check result carries a TIMING_RESULT card', hasCard(done, 'TIMING_RESULT'));

    // Time first, then the day.
    const timeOnly = await turn('6 PM', ctx(when));
    check('3. a time without a day asks which day', ctx(timeOnly).awaiting === 'WHEN' && ctx(timeOnly).exactTime === '18:00' && /Which day/.test(timeOnly.message));
    check('3. the day question offers Today/Tomorrow', JSON.stringify(options(timeOnly)) === JSON.stringify(['Today', 'Tomorrow']));
    const today = parseTurn('Today', ctx(timeOnly));
    check('3. "Today" then completes TIMING_CHECK at 18:00 today', today.intent === 'TIMING_CHECK' && today.exactTime === '18:00' && today.horizonPhrase === 'TODAY' && !today.awaiting);

    // Day first, then the time.
    const dayOnly = await turn('Tomorrow', ctx(when));
    check('3. a day without a time asks what time', ctx(dayOnly).awaiting === 'WHEN' && ctx(dayOnly).horizonPhrase === 'TOMORROW' && /What time tomorrow/.test(dayOnly.message));
    for (const option of options(dayOnly)) {
      const p = parseTurn(option, ctx(dayOnly));
      check(`3. time option "${option}" completes the check tomorrow`, p.intent === 'TIMING_CHECK' && p.horizonPhrase === 'TOMORROW' && Boolean(p.exactTime) && !p.awaiting);
    }

    const now = parseTurn('Now', ctx(when));
    check('3. "Now" checks the current instant', now.intent === 'TIMING_CHECK' && now.horizonPhrase === 'NOW' && !now.exactTime && !now.awaiting);

    const all = parseTurn('Meditation today at 7 PM', ctx(ask));
    check('3. activity + day + time in one reply completes the check', all.intent === 'TIMING_CHECK' && all.activityId === 'meditation' && all.exactTime === '19:00' && all.horizonPhrase === 'TODAY');

    const activityNow = parseTurn('Meditation now', ctx(ask));
    check('3. "Meditation now" answers the CHECK (not a new FIND)', activityNow.intent === 'TIMING_CHECK' && activityNow.activityId === 'meditation' && activityNow.horizonPhrase === 'NOW' && !activityNow.awaiting);
    const activityDay = parseTurn('Workout tomorrow', ctx(ask));
    check('3. "Workout tomorrow" keeps the CHECK and asks for the time', activityDay.intent === 'TIMING_CHECK' && activityDay.awaiting === 'WHEN' && activityDay.horizonPhrase === 'TOMORROW');
    const explicitFind = parseTurn('When should I meditate today?', ctx(ask));
    check('3. an explicit find question during CHECK is answered as a FIND', explicitFind.intent === 'TIMING_FIND' && explicitFind.activityId === 'meditation');
    const nextFriday = parseTurn('next friday 9am', ctx(when));
    check('3. "next friday 9am" completes the check on that date', nextFriday.intent === 'TIMING_CHECK' && nextFriday.horizonPhrase === 'CUSTOM_DATE' && nextFriday.customDate === '2026-09-04' && nextFriday.exactTime === '09:00');
    const pastDate = parseTurn('2026-08-20 9 AM', ctx(when));
    check('3. a past date is a miss, never checked', pastDate.awaiting === 'WHEN' && pastDate.slotMiss === true && !pastDate.customDate);
    const range = parseTurn('This weekend', ctx(when));
    check('3. a date range cannot be checked at one instant -> asks again for a single day', range.awaiting === 'WHEN' && !range.horizonPhrase && range.slotMiss === true);
  }

  // ============================================================
  // 4. Ask about Panchang -> today's Panchangam guidance.
  // ============================================================
  {
    const r = await turn(ASK_AURA_STARTERS.PANCHANG);
    check('4. "Ask about Panchang" returns PANCHANG_QUERY', r.intent === 'PANCHANG_QUERY');
    check('4. it shows today\'s Panchang summary', hasCard(r, 'PANCHANG_SUMMARY') && /Today/.test(r.message));
    check('4. it offers the Panchang Calendar', Boolean(r.actions?.some((a) => a.type === 'OPEN_PANCHANG')));
    for (const variant of ['ask about panchang.', 'Ask about Panchangam', "Ask about today's panchang"]) {
      check(`4. "${variant}" is recognised too`, parseTurn(variant).intent === 'PANCHANG_QUERY');
    }
  }

  // ============================================================
  // 5. Recovery from an unrecognised reply inside a workflow.
  // ============================================================
  {
    const ask = await turn('Find a time');
    // AURA-ASK-FIX-02 (F2): an uncataloged activity ("banana phone") is now a valid answer with its own
    // title, as for catalog activities; a miss is a reply that names no activity at all.
    const miss1 = await turn('anything', ctx(ask));
    check('5. a first miss re-asks the same question (not the generic fallback)', ctx(miss1).awaiting === 'ACTIVITY' && /didn't catch that/.test(miss1.message) && options(miss1).length > 0);
    const miss2 = await turn('anything', ctx(miss1));
    check('5. a second miss ends the workflow with the recoverable fallback', miss2.intent === 'UNKNOWN' && options(miss2).length === 3);
    const restart = await turn(ASK_AURA_STARTERS.CHECK, ctx(miss2));
    check('5. a starter after the fallback starts a fresh workflow', restart.intent === 'TIMING_CHECK' && ctx(restart).awaiting === 'ACTIVITY');
    const recovered = await turn('Workout', ctx(miss1));
    check('5. a valid answer after one miss still completes', recovered.intent === 'TIMING_FIND' && ctx(recovered).activityId === 'workout');
    const switched = await turn("What's today's panchang?", ctx(ask));
    check('5. a complete new question during a workflow is answered directly', switched.intent === 'PANCHANG_QUERY');
    const invalid = parseTurn('13 PM', ctx(await turn('Workout', ctx(await turn('Check a time')))));
    check('5. an invalid clock is a miss, never a guessed time', invalid.awaiting === 'WHEN' && invalid.slotMiss === true && !invalid.exactTime);
  }

  // ============================================================
  // 6. Follow-ups keep conversational context.
  // ============================================================
  {
    const find = await turn('When should I work out today?');
    const findCtx = ctx(find);
    const unknown = await turn('asdf qwerty', findCtx);
    check('6. an unrecognised turn keeps the previous request as context', ctx(unknown).intent === findCtx.intent && ctx(unknown).activityId === 'workout');
    const why = parseTurn('Why?', ctx(unknown));
    check('6. "Why?" after an unrecognised turn still refers to the workout request', why.followUp === 'WHY' && why.activityId === 'workout');
    const change = parseTurn('What about morning?', ctx(unknown));
    check('6. "What about morning?" after it repeats the workout request with a change', change.activityId === 'workout' && change.timePreference === 'MORNING');

    const ask = await turn('Find a time');
    const abandoned = retainContextOnUnknown(unknownRequestResponse({ intent: 'UNKNOWN', confidence: 'LOW' }), ctx(ask));
    check('6. an abandoned workflow is NOT retained (no re-entry into a dead question)', !ctx(abandoned).awaiting && ctx(abandoned).intent === 'UNKNOWN');
    check('6. parseFollowUpChange defers to a pending workflow', parseFollowUpChange('what about tomorrow', { ...ctx(ask), activityId: 'workout' }) === null);

    const planOpen = await turn('Workout');
    check('6. a bare activity asks "Want me to find a time…" with a Yes option', planOpen.intent === 'PLAN_OPEN' && options(planOpen).includes('Yes, find a time'));
    const yes = parseTurn('Yes, find a time', ctx(planOpen));
    check('6. "Yes" to that question runs Timing Find for the same activity', yes.intent === 'TIMING_FIND' && yes.activityId === 'workout');
  }

  // ============================================================
  // 7. Person clarification options continue the same request.
  // ============================================================
  {
    const shared: ParsedAskAuraRequest = { intent: 'TIMING_FIND', confidence: 'HIGH', activityId: 'dinner-date', horizonPhrase: 'TODAY', scope: 'SHARED', personNameQuery: 'anna' };
    const notFound = personClarificationResponse('TIMING_FIND', shared, { status: 'NOT_FOUND' });
    check('7. NOT_FOUND offers "Try General instead"', options(notFound).includes(ASK_AURA_TRY_GENERAL));
    check('7. NOT_FOUND offers "Add this person" as an OPEN_PEOPLE action', Boolean(notFound.actions?.some((a) => a.type === 'OPEN_PEOPLE' && a.label === 'Add this person')));
    check('7. NOT_FOUND context awaits a PERSON', ctx(notFound).awaiting === 'PERSON');
    const general = parseTurn(ASK_AURA_TRY_GENERAL, ctx(notFound));
    check('7. "Try General instead" reruns the same request as GENERAL', general.intent === 'TIMING_FIND' && general.activityId === 'dinner-date' && general.scope === 'GENERAL' && !general.personNameQuery && !general.awaiting);

    const ambiguous = personClarificationResponse('TIMING_FIND', shared, {
      status: 'AMBIGUOUS',
      matches: [{ name: 'Anna Rao' }, { name: 'Anna Iyer' }] as never,
    });
    check('7. AMBIGUOUS lists the matching names', JSON.stringify(options(ambiguous)) === JSON.stringify(['Anna Rao', 'Anna Iyer']));
    const picked = parseTurn('Anna Iyer', ctx(ambiguous));
    check('7. choosing a name reruns the same request with that person', picked.intent === 'TIMING_FIND' && picked.activityId === 'dinner-date' && picked.scope === 'SHARED' && picked.personNameQuery === 'Anna Iyer' && !picked.awaiting);
  }

  // ============================================================
  // 8. Every suggested option Ask Aura offers leads somewhere.
  // ============================================================
  {
    const sources: Array<[string, AskAuraResponse]> = [
      ['fallback', fallback],
      ['non-timing reply', await turn('Which colour car should I buy?')],
      ['Find a time', await turn('Find a time')],
      ['Check a time', await turn('Check a time')],
    ];
    for (const [name, response] of sources) {
      for (const option of options(response)) {
        const p = parseTurn(option, ctx(response));
        check(`8. "${option}" (offered by ${name}) parses to an actionable request`, p.intent !== 'UNKNOWN' && p.confidence === 'HIGH');
      }
    }
    check('8. the activity choices are all real catalog activities', ASK_AURA_ACTIVITY_CHOICES.every((id) => FULL_ACTIVITY_CATALOG.some((a) => a.id === id)));
  }

  // ============================================================
  // 9. Existing capabilities unchanged by the starters.
  // ============================================================
  {
    const full = parseTurn('Find a time for deep work tomorrow');
    check('9. "Find a time for deep work tomorrow" still resolves the activity directly', full.activityId === 'deep-work' && !full.awaiting);
    check('9. "Is 6 PM today good for a workout?" is still a direct CHECK', parseTurn('Is 6 PM today good for a workout?').intent === 'TIMING_CHECK');
    check('9. "What should I do right now?" is still GOOD_RIGHT_NOW', parseTurn('What should I do right now?').intent === 'GOOD_RIGHT_NOW');
    check('9. "When is Rahu Kalam today?" is still PANCHANG_QUERY', parseTurn('When is Rahu Kalam today?').intent === 'PANCHANG_QUERY');
  }

  // ============================================================
  // 10. Independent review findings (R1-R5).
  // ============================================================
  {
    // R1 -- a stated event location is carried, so the location gate applies.
    const ask = parseTurn('Check a time');
    const marriage = parseTurn('Marriage in Chennai', ask);
    check('R1. "Marriage in Chennai" keeps the location on the pending check', marriage.activityId === 'marriage' && marriage.locationQuery === 'chennai' && marriage.awaiting === 'WHEN');
    const when = parseTurn('tomorrow 9 am', marriage);
    check('R1. the completed check still carries the earlier location', when.intent === 'TIMING_CHECK' && when.locationQuery === 'chennai' && when.exactTime === '09:00');
    const atlantis = parseTurn('tomorrow 9 am in Atlantis', parseTurn('Marriage', ask));
    check('R1. a location stated with the date is carried too', atlantis.intent === 'TIMING_CHECK' && atlantis.locationQuery === 'atlantis');
    const gated = await orchestrateAskAura(atlantis, deps);
    check('R1. an unresolvable location fails closed (event-location gate), never a result', !hasCard(gated, 'MUHURTHAM_RESULTS') && !hasCard(gated, 'TIMING_RESULT') && /couldn't match "atlantis"/.test(gated.message));

    // R2 -- the PERSON slot only accepts a name.
    const shared: ParsedAskAuraRequest = { intent: 'TIMING_FIND', confidence: 'HIGH', activityId: 'dinner-date', horizonPhrase: 'TODAY', scope: 'SHARED', personNameQuery: 'anna', awaiting: 'PERSON' };
    for (const reply of ['Why?', 'What about tomorrow?', 'Other times', 'Plan it', 'hmm ok', 'yes']) {
      const r = parseTurn(reply, shared);
      check(`R2. "${reply}" in the person slot is not looked up as a name`, r.personNameQuery === 'anna' && r.awaiting === 'PERSON' && r.slotMiss === true);
    }
    const miss = parseTurn('Why?', shared);
    const missResponse = await orchestrateAskAura(miss, deps);
    check('R2. a non-name reply asks for a name once, with Try General and My People', /didn't catch a name/.test(missResponse.message) && options(missResponse).includes(ASK_AURA_TRY_GENERAL) && Boolean(missResponse.actions?.some((a) => a.type === 'OPEN_PEOPLE')));
    check('R2. personSlotMissResponse keeps the request context', ctx(personSlotMissResponse(miss)).personNameQuery === 'anna');
    check('R2. a second non-name reply ends the workflow', parseTurn('hmm ok', ctx(missResponse)).intent === 'UNKNOWN');
    check('R2. a real name still answers the person slot', parseTurn('Priya Rao', shared).personNameQuery === 'priya rao');

    // R3 -- identical saved names are never offered as an unresolvable option.
    const dupes = personClarificationResponse('TIMING_FIND', shared, { status: 'AMBIGUOUS', matches: [{ name: 'Anna' }, { name: 'Anna' }, { name: 'Anna Iyer' }] as never });
    check('R3. identical names are not offered; the distinct one and Try General are', JSON.stringify(options(dupes)) === JSON.stringify(['Anna Iyer', ASK_AURA_TRY_GENERAL]));
    check('R3. identical names point the user to My People', /Rename one in My People/.test(dupes.message) && Boolean(dupes.actions?.some((a) => a.type === 'OPEN_PEOPLE')));

    // R4 -- a repeated range reply ends the CHECK workflow.
    const range1 = parseTurn('Workout this weekend', ask);
    check('R4. "Workout this weekend" keeps the activity and asks for a single day', range1.activityId === 'workout' && range1.awaiting === 'WHEN' && range1.slotMiss === true && !range1.horizonPhrase);
    check('R4. a second range reply ends the workflow', parseTurn('this weekend', range1).intent === 'UNKNOWN');

    // R5 -- a time-of-day word alone is a miss, not endless progress.
    const day = parseTurn('tomorrow', parseTurn('Workout', ask));
    const morning1 = parseTurn('morning', day);
    check('R5. "morning" alone does not complete the time and counts as a miss', morning1.awaiting === 'WHEN' && morning1.slotMiss === true && morning1.horizonPhrase === 'TOMORROW');
    check('R5. a second vague reply ends the workflow', parseTurn('morning', morning1).intent === 'UNKNOWN');
    check('R5. a clock time after one miss still completes', parseTurn('9 AM', morning1).intent === 'TIMING_CHECK');
    const findTomorrow = parseTurn('tomorrow', parseTurn('Find a time'));
    check('R5. a day without an activity in Find is a miss that keeps the day', findTomorrow.awaiting === 'ACTIVITY' && findTomorrow.slotMiss === true && findTomorrow.horizonPhrase === 'TOMORROW');
    const findDone = parseTurn('Workout', findTomorrow);
    check('R5. the activity then completes Find for the kept day', findDone.intent === 'FORWARD_PLAN' && findDone.activityId === 'workout' && findDone.horizonPhrase === 'TOMORROW' && !findDone.slotMiss);
  }

  // ============================================================
  // 11. Carried over from the parallel PR #442 review (F1, F3, F5 context, names).
  // ============================================================
  {
    const planTitles = (r: AskAuraResponse) => (r.actions ?? []).map((a) => String((a.planPayload as { title?: unknown } | undefined)?.title ?? '')).filter(Boolean);

    // Fixtures: a shared catalog request and a shared free-text request, as the person question leaves them.
    const sharedCatalog = parseTurn('When should I go for a dinner date with Priya today?');
    check('11. fixture: shared catalog request naming a person', sharedCatalog.scope === 'SHARED' && sharedCatalog.personNameQuery === 'priya' && sharedCatalog.activityId === 'dinner-date');
    const sharedFree = parseTurn('When should I do pottery with Rohini today?');
    check('11. fixture: shared free-text request (no catalog activity)', sharedFree.scope === 'SHARED' && !sharedFree.activityId && Boolean(sharedFree.taskTitle));
    const catalogQuestion = ctx(personClarificationResponse(sharedCatalog.intent, sharedCatalog, { status: 'NOT_FOUND' }));
    const freeQuestion = ctx(personClarificationResponse(sharedFree.intent, sharedFree, { status: 'NOT_FOUND' }));

    // F1 -- "Try General instead" never becomes an activity or a Plan title.
    const general = parseTurn(ASK_AURA_TRY_GENERAL, catalogQuestion);
    check('11. F1: Try General re-runs the catalog request without the person', general.intent === sharedCatalog.intent && general.activityId === 'dinner-date' && general.scope === 'GENERAL' && !general.personNameQuery && !general.taskTitle);
    const generalRun = await orchestrateAskAura(general, deps);
    // AURA-HOME-FIX-02 (D2): on this fixture day every dinner-date slot is
    // CAUTION, so Ask Aura now says no suitable time exists instead of
    // offering one. The F1 intent is unchanged: the catalog activity (not the
    // person-scoped request) is what it answers about and plans.
    check('11. F1: ...and any Plan it offers is titled with the catalog activity', planTitles(generalRun).every((t) => t === 'Dinner Date') && (planTitles(generalRun).length > 0 || /dinner date/i.test(generalRun.message)));
    const generalFree = parseTurn(ASK_AURA_TRY_GENERAL, freeQuestion);
    check('11. F1: for a free-text request it asks for the activity instead of searching the sentence', generalFree.awaiting === 'ACTIVITY' && !generalFree.taskTitle && !generalFree.personNameQuery && generalFree.scope === 'GENERAL' && generalFree.horizonPhrase === 'TODAY');
    const generalFreeRun = await orchestrateAskAura(generalFree, deps);
    check('11. F1: ...with no Plan action at all', planTitles(generalFreeRun).length === 0 && /What would you like to find a time for/.test(generalFreeRun.message));
    const noContext = parseTurn(ASK_AURA_TRY_GENERAL);
    check('11. F1: "Try General instead" with no person question is never a task or a GENERAL search', noContext.intent === 'UNKNOWN' && !noContext.taskTitle && !noContext.activityId);
    const staleGeneral = parseTurn(ASK_AURA_TRY_GENERAL, sharedCatalog);
    check('11. F1: ...nor after an ordinary shared turn (no pending person question)', !staleGeneral.taskTitle && staleGeneral.scope !== 'GENERAL');

    // F3 -- person-choice rules preserve the original request.
    const checkShared = parseTurn('Is tomorrow at 6 PM good for a dinner date with Priya?');
    const ambiguousCtx = ctx(personClarificationResponse(checkShared.intent, checkShared, { status: 'AMBIGUOUS', matches: [{ name: 'Priya Sharma' }, { name: 'Priya Nair' }] as never }));
    const chosen = parseTurn('Priya Nair', ambiguousCtx);
    check('11. F3: a chosen name keeps the original intent, activity, day and time', chosen.intent === checkShared.intent && chosen.activityId === checkShared.activityId && chosen.horizonPhrase === 'TOMORROW' && chosen.exactTime === '18:00' && chosen.scope === 'SHARED' && chosen.personNameQuery === 'Priya Nair' && !chosen.awaiting && !chosen.personChoices);
    for (const name of ['Priya (work)', 'Anna 2', 'José', 'Mary-Jane O\'Neil']) {
      check(`11. F3: an offered name with digits/brackets/accents is a choice ("${name}")`, parseTurn(name, ambiguousCtx).personNameQuery === name.toLowerCase());
    }
    check('11. F3: a bare name with no pending person question is not a person choice', parseTurn('Priya Nair', sharedCatalog).personNameQuery !== 'priya nair');

    // Duplicate names: never an option that resolves AMBIGUOUS again.
    const allSame = personClarificationResponse('TIMING_FIND', sharedCatalog, { status: 'AMBIGUOUS', matches: [{ name: 'Priya' }, { name: 'priya ' }] as never });
    check('11. duplicates: all-identical names offer only Try General plus My People', JSON.stringify(options(allSame)) === JSON.stringify([ASK_AURA_TRY_GENERAL]) && Boolean(allSame.actions?.some((a) => a.type === 'OPEN_PEOPLE')));

    // Re-review: every offered name resolves, whatever it contains.
    const exotic = ['Mary Anne de la Cruz', 'Priya/Work', 'Priya_K', 'Priya 🌸', 'Priya "PJ"', 'Sure Kumar', 'Plan B', 'Dr. Rao.'];
    const exoticAsk = personClarificationResponse('TIMING_FIND', sharedCatalog, { status: 'AMBIGUOUS', matches: exotic.map((name) => ({ name })) as never });
    check('11. re-review: the person question records the names it offered', JSON.stringify(ctx(exoticAsk).personChoices) === JSON.stringify(exotic));
    for (const name of exotic) {
      const r = parseTurn(name, ctx(exoticAsk));
      check(`11. re-review: offered "${name}" resolves to exactly that saved name, keeping the request`, r.personNameQuery === name && r.scope === 'SHARED' && r.activityId === 'dinner-date' && !r.awaiting && !r.personChoices);
    }

    // Re-review: repeating a day already given is a miss, not progress.
    const tomorrowAsk = parseTurn('tomorrow', parseTurn('Workout', parseTurn('Check a time')));
    const again = parseTurn('tomorrow', tomorrowAsk);
    check('11. re-review: "tomorrow" repeated counts as a miss', again.awaiting === 'WHEN' && again.slotMiss === true);
    check('11. re-review: a third "tomorrow" ends the workflow', parseTurn('tomorrow', again).intent === 'UNKNOWN');
    check('11. re-review: a new day after the miss still progresses', parseTurn('today', again).awaiting === 'WHEN' && !parseTurn('today', again).slotMiss);

    // Re-review nit: malformed echoed workflow fields are dropped, never a failed request.
    const bad = sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'PERSON', personChoices: [1, 'x'], slotMiss: 'yes' });
    check('11. sanitize: a non-string personChoices list is dropped', bad !== undefined && bad.personChoices === undefined && bad.awaiting === 'PERSON' && bad.slotMiss === undefined);
    check('11. sanitize: a string personChoices value is dropped', sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', awaiting: 'PERSON', personChoices: 'Priya' })?.personChoices === undefined);
    check('11. sanitize: an unknown awaiting value is dropped', sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', awaiting: 'EVERYTHING' })?.awaiting === undefined);
    check('11. sanitize: a well-formed context passes through', JSON.stringify(sanitizeAskAuraPreviousContext(ctx(exoticAsk))?.personChoices) === JSON.stringify(exotic));
    check('11. sanitize: a non-object or intent-less value is rejected (unchanged)', sanitizeAskAuraPreviousContext('x') === undefined && sanitizeAskAuraPreviousContext({}) === undefined);
    let threw = false;
    try { parseTurn('Priya', bad); } catch { threw = true; }
    check('11. sanitize: parsing against the sanitized context never throws', !threw);

    // Starters match the whole reply only.
    check('11. a sentence that merely contains a starter is parsed normally', !parseTurn('can you check a time for my run tomorrow').awaiting);
    check('11. starters tolerate case and punctuation ("check a time?")', parseTurn('check a time?').awaiting === 'ACTIVITY');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('ASK AURA FIX 01 CONVERSATION LOOP CHECKS FAILED');
    process.exit(1);
  }
  console.log('ALL ASK AURA FIX 01 CONVERSATION LOOP CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
