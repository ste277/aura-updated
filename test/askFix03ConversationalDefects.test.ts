/**
 * AURA-ASK-FIX-03 -- the conversational defects left after ASK-FIX-02.
 *
 * D1  A fresh free-text request for a future day ("When should I do my
 *     taxes tomorrow?") is an ordinary find on that day. The Forward Planner
 *     plans catalog activities only, so routing free text there failed and
 *     asked again.
 * D2  After "Try General instead", the declined person's name is never
 *     taken as the activity's title ("Rohini" -> asked again; "Rohini
 *     pottery" -> "Pottery"). Re-stating "with Rohini" is explicit new
 *     information and makes the request shared again.
 * D3  "with <name>" alone is a person, never an activity title ("find a time
 *     with Rohini today" asks which activity, keeping Rohini and today).
 *
 * DB-free: the real parser and orchestrator, the real Timing Search engine.
 */
import { parseAskAuraRequest, type ParsedAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { orchestrateAskAura, sanitizeAskAuraPreviousContext, type AskAuraOrchestratorDeps } from '../apps/web/lib/askAuraOrchestrator';
import type { DailyAssistantContext } from '../packages/recommendation/src/dailyAssistant';
import type { User } from '../apps/web/lib/db';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 500) : ''}`);
  if (!ok) failures++;
}

const NOW = new Date('2026-12-09T04:30:00.000Z'); // Wed 10:00 IST
const TZ = 'Asia/Kolkata';
// Every turn goes through the same sanitiser the API route applies.
const parse = (q: string, previous?: ParsedAskAuraRequest) => parseAskAuraRequest(q, { now: NOW, timezone: TZ, previous: previous ? sanitizeAskAuraPreviousContext(previous) : undefined } as never);

async function main() {
  // ---------------- D1 ----------------
  const freeFuture: Array<[string, string, string]> = [
    ['When should I do my taxes tomorrow?', 'Taxes', 'TOMORROW'],
    ['find a time for taxes tomorrow', 'Taxes', 'TOMORROW'],
    ['find a time for pottery next week', 'Pottery', 'NEXT_7_DAYS'],
    ['Should I do unicycle rehearsal this weekend?', 'Unicycle rehearsal', 'THIS_WEEKEND'],
    ['When should I call my mom tomorrow?', 'Call my mom', 'TOMORROW'],
  ];
  for (const [q, title, horizon] of freeFuture) {
    const p = parse(q);
    check(`D1 "${q}" -> TIMING_FIND "${title}" on ${horizon} (not the Forward Planner)`, p.intent === 'TIMING_FIND' && p.taskTitle === title && p.horizonPhrase === horizon && !p.awaiting, p);
  }
  for (const q of ['When should I do deep work tomorrow?', 'Should I meditate this weekend?', 'Workout tomorrow morning']) {
    const p = parse(q);
    check(`D1 control: catalog "${q}" still goes to the Forward Planner`, p.intent === 'FORWARD_PLAN' && Boolean(p.activityId), p);
  }
  {
    const p = parse('Can I do pottery with Priya tomorrow?');
    check('D1 control: a shared free-text request keeps the shared path', p.scope === 'SHARED' && p.personNameQuery === 'priya' && p.intent !== 'FORWARD_PLAN', p);
  }
  {
    const context: DailyAssistantContext = { now: NOW, latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
    const user = { id: 'ask-fix-03-not-a-db-row', cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ } as unknown as User;
    const r = await orchestrateAskAura(parse('When should I do my taxes tomorrow?'), { userId: user.id, user, context, activeWindow: 'NEUTRAL' } as AskAuraOrchestratorDeps);
    const card = (r.cards ?? [])[0] as { type?: string; best?: { start: string } } | undefined;
    const bestDay = card?.best ? new Date(card.best.start).toLocaleDateString('en-CA', { timeZone: TZ }) : undefined;
    check('D1 orchestrated: "When should I do my taxes tomorrow?" answers with a time tomorrow (was: asked again)', r.intent === 'TIMING_FIND' && card?.type === 'TIMING_RESULT' && bestDay === '2026-12-10', { intent: r.intent, message: r.message, bestDay });
    const plan = (r.actions ?? []).find((a) => a.type === 'PLAN_THIS') as { planPayload?: { title?: string } } | undefined;
    check('D1 orchestrated: its Plan action is titled "Taxes"', plan?.planPayload?.title === 'Taxes', plan);
  }

  // ---------------- D2 ----------------
  for (const opener of ['Can I do pottery with Rohini at 6 PM today?', 'find a time for pottery with Rohini tomorrow']) {
    const shared = parse(opener);
    const general = parse('Try General instead', { ...shared, awaiting: 'PERSON' });
    check(`D2 "${opener}" -> Try General: asks the activity, GENERAL, day/time kept`, general.awaiting === 'ACTIVITY' && general.scope === 'GENERAL' && general.horizonPhrase === shared.horizonPhrase && general.exactTime === shared.exactTime, general);
    for (const reply of ['Rohini', 'rohini', 'Rohini.', 'ROHINI']) {
      const p = parse(reply, general);
      check(`D2 "${reply}" is not an activity: asked again, never titled with the declined name`, p.awaiting === 'ACTIVITY' && !p.taskTitle && p.scope === 'GENERAL', p);
    }
    const twice = parse('Rohini', parse('Rohini', general));
    check('D2 the declined name twice ends the workflow (no endless question)', twice.intent === 'UNKNOWN', twice);
    const mixed = parse('Rohini pottery', general);
    check('D2 "Rohini pottery" -> "Pottery" (the name is taken out, the activity kept)', mixed.taskTitle === 'Pottery' && !mixed.awaiting && mixed.scope === 'GENERAL', mixed);
    const plain = parse('pottery', general);
    check('D2 "pottery" completes the GENERAL request as before', plain.taskTitle === 'Pottery' && !plain.awaiting && plain.scope === 'GENERAL', plain);
    const restated = parse('pottery with Rohini', general);
    check('D2 re-stating "with Rohini" is explicit new information: shared again, never a GENERAL "Rohini" title', restated.scope === 'SHARED' && restated.personNameQuery === 'rohini' && !/rohini/i.test(restated.taskTitle ?? ''), restated);
    for (const [reply, want] of [['call Rohini', 'Call rohini'], ['meet rohini', 'Meet rohini'], ['dinner with Rohini', undefined]] as const) {
      const p = parse(reply, general);
      if (want) check(`D2 "${reply}" keeps the name inside the activity: "${want}" (review B1, never a bare verb)`, p.taskTitle === want, p);
      else check(`D2 "${reply}" re-states the person: shared, titled "Dinner"`, p.scope === 'SHARED' && p.taskTitle === 'Dinner', p);
    }
    const done = parse('pottery', general);
    check('D2 the declined name is dropped once the activity is given', done.declinedPersonName === undefined && done.taskTitle === 'Pottery', done);
    const afterMiss = parse('Rohini', parse('anything', general));
    check('D2 the declined name stays excluded after a first miss', afterMiss.intent === 'UNKNOWN' || (!afterMiss.taskTitle && afterMiss.awaiting === 'ACTIVITY'), afterMiss);
  }
  {
    // A saved name can carry characters that are special in a regex.
    const pending = { intent: 'TIMING_FIND', confidence: 'HIGH', horizonPhrase: 'TODAY', scope: 'GENERAL', awaiting: 'ACTIVITY', declinedPersonName: 'r.k' } as ParsedAskAuraRequest;
    let threw = false;
    let pottery: ParsedAskAuraRequest | undefined, other: ParsedAskAuraRequest | undefined;
    try {
      pottery = parse('pottery', pending);
      other = parse('rak pottery', pending);
    } catch {
      threw = true;
    }
    check('D2 a declined name with regex characters is matched literally (no error, no false match)', !threw && pottery?.taskTitle === 'Pottery' && other?.taskTitle === 'Rak pottery', { pottery, other });
  }
  {
    const kept = sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'ACTIVITY', declinedPersonName: 'rohini' });
    const notAwaiting = sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', confidence: 'HIGH', taskTitle: 'Pottery', declinedPersonName: 'rohini' });
    const bad = sanitizeAskAuraPreviousContext({ intent: 'TIMING_FIND', confidence: 'HIGH', awaiting: 'ACTIVITY', declinedPersonName: 42 });
    check('D2 context: the declined name is kept only while the activity is awaited, and only as a short string', kept?.declinedPersonName === 'rohini' && notAwaiting?.declinedPersonName === undefined && bad?.declinedPersonName === undefined);
  }

  // ---------------- D3 ----------------
  for (const [q, person, horizon] of [
    ['find a time with Rohini today', 'rohini', 'TODAY'],
    ['Is next Friday good with Priya?', 'priya', 'CUSTOM_DATE'],
  ] as const) {
    const p = parse(q);
    check(`D3 "${q}" asks which activity, keeping ${person} and the day (no "With ${person}" title)`, p.awaiting === 'ACTIVITY' && !p.taskTitle && p.personNameQuery === person && p.scope === 'SHARED' && p.horizonPhrase === horizon, p);
    const nameAgain = parse(person, p);
    check(`D3 replying "${person}" (the person already named) is not the activity (review N1)`, !nameAgain.taskTitle && nameAgain.awaiting === 'ACTIVITY', nameAgain);
    const done = parse('pottery', p);
    check(`D3 "pottery" then completes it as a shared request titled "Pottery"`, done.taskTitle === 'Pottery' && done.personNameQuery === person && done.scope === 'SHARED' && !done.awaiting, done);
  }
  {
    const p = parse('Can I do pottery with Rohini at 6 PM today?');
    check('D3 control: an activity with a person keeps its activity', Boolean(p.taskTitle) && /pottery/i.test(p.taskTitle ?? '') && p.personNameQuery === 'rohini', p);
  }

  console.log(failures === 0 ? '\nALL ASK-FIX-03 CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
