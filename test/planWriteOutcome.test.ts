/**
 * AURA-PLAN-WRITE-01 -- Plan write outcomes (lib/planWriteOutcome.ts) and the Home executor
 * (lib/homeCompletion.ts), every operation x every response class:
 *
 *   never dispatched / session fenced (stale) / network loss               -> not_dispatched / stale / unconfirmed
 *   readable or unreadable 500, 502, 503, 504, 408, 429 (unattested)        -> unconfirmed
 *   unattested 400 / 401 / 404 / 409                                        -> unconfirmed
 *   attested but undocumented status (500)                                  -> unconfirmed
 *   attested documented rejection (readable or unreadable body)             -> rejected
 *   2xx: unreadable body -> unconfirmed; body read fenced -> confirmed_not_shown;
 *        any record violating a type OR a documented value invariant         -> unconfirmed
 *   2xx complete record (incl. legitimate nullable fields); DELETE 204       -> success
 *
 * Negative control: the AUTH #407 base classified JSON 502/504/500 as a definite failure and a
 * malformed 2xx as success (AURA_PLAN_WRITE_01_EVIDENCE/baseline/probe-ee9717a8.log); every such
 * case is asserted here with its corrected class.
 */
import { acceptLoggedPlan, acceptMovedPlan, acceptRemovedPlan, acceptSavedPlan, acceptSkippedPlan, isPlanRecord, planSaveErrorMessage, planWriteMessage, PlanWriteOutcomeError, sendPlanWrite, type PlanRecordAccept } from '../apps/web/lib/planWriteOutcome';
import { createPlanExecutor } from '../apps/web/lib/homeCompletion';
import { SessionNotDispatchedError, SessionOutcomeUnconfirmedError } from '../apps/web/lib/apiTransport';
import { WRITE_OUTCOME_HEADER, WRITE_NOT_APPLIED } from '../apps/web/lib/writeOutcomeContract';

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 300)}` : ''}`);
  if (!condition) allPassed = false;
}

const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const SUCC_ID = '22222222-2222-4222-8222-222222222222';
const LOG_ID = '33333333-3333-4333-8333-333333333333';
const base = (over: Record<string, unknown> = {}) => ({
  id: PLAN_ID, userId: 'u1', title: 'Deep work', activityType: 'Deep work', icon: null, status: 'UPCOMING', activityId: null,
  plannedStartAt: '2026-12-01T04:00:00.000Z', plannedEndAt: '2026-12-01T05:00:00.000Z', durationMinutes: 60,
  windowType: 'ABHIJIT', windowLabel: null, matchLabel: null, score: null, recommendation: null, calendarUrl: null,
  loggedAt: null, skippedAt: null, rescheduledFromPlanId: null, movedAt: null, habitLogId: null,
  eventTimezone: null, eventLocationName: null, savedPersonId: null, createdAt: '2026-11-30T00:00:00.000Z', updatedAt: '2026-11-30T00:00:00.000Z',
  ...over,
});
const logged = (over = {}) => base({ status: 'LOGGED', loggedAt: '2026-12-01T05:01:00.000Z', habitLogId: LOG_ID, ...over });
const skipped = (over = {}) => base({ status: 'SKIPPED', skippedAt: '2026-12-01T05:01:00.000Z', ...over });
const cancelled = (over = {}) => base({ status: 'CANCELLED', ...over });
const moved = (over = {}) => base({ status: 'MOVED', movedAt: '2026-11-30T10:00:00.000Z', ...over });
const successor = (over = {}) => base({ id: SUCC_ID, plannedStartAt: '2026-12-01T08:00:00.000Z', plannedEndAt: '2026-12-01T09:00:00.000Z', rescheduledFromPlanId: PLAN_ID, ...over });

type Script = () => Promise<Response>;
const headersFor = (attested: boolean) => { const h = new Headers({ 'Content-Type': 'application/json' }); if (attested) h.set(WRITE_OUTCOME_HEADER, WRITE_NOT_APPLIED); return h; };
const json = (status: number, body: unknown, attested = false): Script => async () => new Response(JSON.stringify(body), { status, headers: headersFor(attested) });
const text = (status: number, body: string, attested = false): Script => async () => new Response(body, { status, headers: attested ? headersFor(true) : new Headers({ 'Content-Type': 'text/html' }) });
const throws = (err: unknown): Script => async () => { throw err; };
const fencedBody = (status: number): Script => async () => ({ ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => { throw new SessionOutcomeUnconfirmedError(); } }) as unknown as Response;
const noBody = (status: number): Script => async () => new Response(null, { status });
const fetchOf = (script: Script) => (async () => script()) as unknown as typeof fetch;

interface Op { name: string; url: string; init: RequestInit; accept: PlanRecordAccept<unknown>; good: () => unknown; malformed: Array<[string, unknown]> }
const ops: Op[] = [
  { name: 'save', url: '/api/plans', init: { method: 'POST' }, accept: acceptSavedPlan, good: () => base(), malformed: [
    ['status LOGGED on a new plan', base({ status: 'LOGGED', loggedAt: '2026-12-01T05:01:00.000Z' })],
    ['missing id', { ...base(), id: undefined }], ['empty id', base({ id: '' })], ['empty title', base({ title: '  ' })],
    ['null title', base({ title: null })], ['unknown status', base({ status: 'DONE' })], ['unknown windowType', base({ windowType: 'NOON' })],
    ['end before start', base({ plannedEndAt: '2026-12-01T03:00:00.000Z' })], ['end equals start', base({ plannedEndAt: '2026-12-01T04:00:00.000Z' })],
    ['unparseable start', base({ plannedStartAt: 'tomorrow' })], ['date without offset', base({ plannedStartAt: '2026-12-01T04:00:00' })],
    ['duration does not match times', base({ durationMinutes: 90 })], ['fractional duration', base({ durationMinutes: 60.5 })], ['zero duration', base({ durationMinutes: 0 })],
    ['score 101', base({ score: 101 })], ['score -1', base({ score: -1 })], ['score 1.5', base({ score: 1.5 })], ['score as string', base({ score: '90' })],
    ['unknown matchLabel', base({ matchLabel: 'Great Match' })], ['loggedAt on UPCOMING', base({ loggedAt: '2026-12-01T05:01:00.000Z' })],
    ['skippedAt on UPCOMING', base({ skippedAt: '2026-12-01T05:01:00.000Z' })], ['movedAt on UPCOMING', base({ movedAt: '2026-12-01T05:01:00.000Z' })],
    ['eventTimezone without eventLocationName', base({ eventTimezone: 'Asia/Kolkata' })], ['eventLocationName without eventTimezone', base({ eventLocationName: 'Chennai' })],
    ['rescheduledFromPlanId = own id', base({ rescheduledFromPlanId: PLAN_ID })], ['calendarUrl number', base({ calendarUrl: 5 })],
    ['array body', [base()]], ['null body', null], ['string body', 'ok'],
  ] },
  { name: 'log', url: `/api/plans/${PLAN_ID}/log`, init: { method: 'POST' }, accept: acceptLoggedPlan(PLAN_ID), good: () => ({ plan: logged(), habitLog: { id: LOG_ID } }), malformed: [
    ['plan still UPCOMING', { plan: base(), habitLog: { id: LOG_ID } }], ['another plan id', { plan: logged({ id: SUCC_ID }), habitLog: { id: LOG_ID } }],
    ['LOGGED without loggedAt', { plan: logged({ loggedAt: null }), habitLog: { id: LOG_ID } }], ['habitLog missing', { plan: logged() }],
    ['habitLog id differs from plan.habitLogId', { plan: logged(), habitLog: { id: SUCC_ID } }], ['plan malformed (finding probe)', { plan: { id: 5, status: null } }],
    ['bare plan (no envelope)', logged()],
  ] },
  { name: 'skip', url: `/api/plans/${PLAN_ID}/skip`, init: { method: 'POST' }, accept: acceptSkippedPlan(PLAN_ID), good: () => ({ plan: skipped() }), malformed: [
    ['plan still UPCOMING', { plan: base() }], ['SKIPPED without skippedAt', { plan: skipped({ skippedAt: null }) }], ['another plan id', { plan: skipped({ id: SUCC_ID }) }],
    ['plan null', { plan: null }], ['duration mismatch', { plan: skipped({ durationMinutes: 30 }) }],
  ] },
  { name: 'remove', url: `/api/plans/${PLAN_ID}`, init: { method: 'DELETE' }, accept: acceptRemovedPlan(PLAN_ID), good: () => cancelled(), malformed: [
    ['200 still UPCOMING', base()], ['200 another plan', cancelled({ id: SUCC_ID })], ['200 empty object', {}], ['200 malformed record', cancelled({ windowType: 'X' })],
  ] },
  { name: 'move', url: `/api/plans/${PLAN_ID}/move`, init: { method: 'POST' }, accept: acceptMovedPlan(PLAN_ID), good: () => ({ from: moved(), plan: successor() }), malformed: [
    ['from not MOVED', { from: base(), plan: successor() }], ['from another id', { from: moved({ id: SUCC_ID }), plan: successor() }],
    ['successor not UPCOMING', { from: moved(), plan: successor({ status: 'LOGGED', loggedAt: '2026-12-01T09:00:00.000Z' }) }],
    ['successor is the same plan', { from: moved(), plan: successor({ id: PLAN_ID, rescheduledFromPlanId: null }) }],
    ['successor lineage missing', { from: moved(), plan: successor({ rescheduledFromPlanId: null }) }],
    ['successor lineage to another plan', { from: moved(), plan: successor({ rescheduledFromPlanId: LOG_ID }) }],
    ['successor end before start', { from: moved(), plan: successor({ plannedEndAt: '2026-12-01T07:00:00.000Z' }) }], ['plan missing', { from: moved() }],
  ] },
];

const UNCONFIRMED_STATUSES = [500, 502, 503, 504, 408, 429];

async function classify(op: Op, script: Script) {
  return sendPlanWrite(fetchOf(script), op.url, op.init, op.accept);
}

async function main() {
  // ---- record validator: legitimate shapes pass
  check('validator: a complete UPCOMING record with every nullable field null passes', isPlanRecord(base()));
  check('validator: optional fields absent (older response shape) pass', isPlanRecord({ id: PLAN_ID, title: 'T', status: 'UPCOMING', plannedStartAt: '2026-12-01T04:00:00.000Z', plannedEndAt: '2026-12-01T05:00:00.000Z', durationMinutes: 60, windowType: 'NEUTRAL' }));
  check('validator: populated optional fields pass (score 0 and 100, Best/Good Match, event location pair, +05:30 offset)',
    isPlanRecord(base({ score: 0 })) && isPlanRecord(base({ score: 100, matchLabel: 'Best Match' })) && isPlanRecord(base({ matchLabel: 'Good Match', eventTimezone: 'Asia/Kolkata', eventLocationName: 'Chennai' })) &&
    isPlanRecord(base({ plannedStartAt: '2026-12-01T09:30:00.000+05:30', plannedEndAt: '2026-12-01T10:30:00.000+05:30' })));
  check('validator: duration within the 1-minute tolerance passes', isPlanRecord(base({ plannedEndAt: '2026-12-01T05:00:40.000Z' })));
  check('validator: a CANCELLED plan that was moved earlier never, but a MOVED plan with movedAt passes', isPlanRecord(moved()) && isPlanRecord(cancelled()));

  for (const op of ops) {
    // ---- request outcomes that never reached a definitive answer
    check(`${op.name}: never dispatched -> not_dispatched`, (await classify(op, throws(new SessionNotDispatchedError()))).kind === 'not_dispatched');
    check(`${op.name}: session ended in flight -> stale`, (await classify(op, throws(new SessionOutcomeUnconfirmedError()))).kind === 'stale');
    check(`${op.name}: network loss (TypeError) -> unconfirmed`, (await classify(op, throws(new TypeError('Failed to fetch')))).kind === 'unconfirmed');
    check(`${op.name}: abort -> unconfirmed`, (await classify(op, throws(Object.assign(new Error('aborted'), { name: 'AbortError' })))).kind === 'unconfirmed');
    for (const status of UNCONFIRMED_STATUSES) {
      check(`${op.name}: readable JSON ${status} (unattested) -> unconfirmed`, (await classify(op, json(status, { error: 'Could not do it.' }))).kind === 'unconfirmed');
      check(`${op.name}: unreadable ${status} gateway page -> unconfirmed`, (await classify(op, text(status, '<html>Bad gateway</html>'))).kind === 'unconfirmed');
    }
    for (const status of [400, 401, 404, 409]) {
      check(`${op.name}: unattested readable ${status} -> unconfirmed (status alone proves nothing)`, (await classify(op, json(status, { error: 'No.' }))).kind === 'unconfirmed');
    }
    check(`${op.name}: attested but undocumented 500 -> unconfirmed`, (await classify(op, json(500, { error: 'x' }, true))).kind === 'unconfirmed');
    // ---- attested rejections
    for (const status of [400, 401, 404, 409]) {
      const out = await classify(op, json(status, { error: 'Plan cannot be skipped.', code: 'INVALID_STATE' }, true));
      check(`${op.name}: attested ${status} -> rejected with its message and code`, out.kind === 'rejected' && out.status === status && out.error === 'Plan cannot be skipped.' && out.code === 'INVALID_STATE', out);
    }
    const unreadableRejection = await classify(op, text(409, 'not json', true));
    check(`${op.name}: attested 409 with an unreadable body -> rejected (no message)`, unreadableRejection.kind === 'rejected' && unreadableRejection.error === null);
    // ---- 2xx answers
    check(`${op.name}: 2xx unreadable body -> unconfirmed`, (await classify(op, text(200, 'not json'))).kind === 'unconfirmed');
    check(`${op.name}: 2xx body read fenced by a session end -> confirmed_not_shown`, (await classify(op, fencedBody(200))).kind === 'confirmed_not_shown');
    for (const [label, body] of op.malformed) {
      const out = await classify(op, json(200, body));
      check(`${op.name}: 2xx ${label} -> unconfirmed (never applied)`, out.kind === 'unconfirmed', out);
    }
    const ok = await classify(op, json(200, op.good()));
    check(`${op.name}: 2xx complete record -> success`, ok.kind === 'success', ok);
    check(`${op.name}: an attested 2xx is still success (the header only qualifies rejections)`, (await classify(op, json(200, op.good(), true))).kind === 'success');
  }
  check('remove: bodyless 204 -> success REMOVED', (await sendPlanWrite(fetchOf(noBody(204)), `/api/plans/${PLAN_ID}`, { method: 'DELETE' }, acceptRemovedPlan(PLAN_ID))).kind === 'success');
  check('remove: 200 CANCELLED -> success CANCELLED', ((await sendPlanWrite(fetchOf(json(200, cancelled())), `/api/plans/${PLAN_ID}`, { method: 'DELETE' }, acceptRemovedPlan(PLAN_ID))) as any).value === 'CANCELLED');
  check('remove: 202 with no body -> unconfirmed (only 200 + record or 204 are documented)', (await sendPlanWrite(fetchOf(noBody(202)), `/api/plans/${PLAN_ID}`, { method: 'DELETE' }, acceptRemovedPlan(PLAN_ID))).kind === 'unconfirmed');

  // ---- no automatic retry: exactly one request per write, whatever the outcome
  for (const script of [json(502, {}), throws(new TypeError('x')), json(200, { plan: null })]) {
    let calls = 0;
    await sendPlanWrite((async () => { calls++; return script(); }) as unknown as typeof fetch, '/api/plans', { method: 'POST' }, acceptSavedPlan);
    check(`no automatic retry: one request only (${calls})`, calls === 1);
  }

  // ---- Home executor (Done / Skip / Move) -- the finding's probe, corrected
  const exec = (script: Script) => createPlanExecutor(fetchOf(script));
  check('Home Done: JSON 502 -> UNCONFIRMED (was FAILED)', (await exec(json(502, { error: 'Gateway' })).complete(PLAN_ID)) === 'UNCONFIRMED');
  check('Home Done: JSON 504 -> UNCONFIRMED (was FAILED)', (await exec(json(504, { error: 'Timeout' })).complete(PLAN_ID)) === 'UNCONFIRMED');
  check('Home Done: JSON 500 -> UNCONFIRMED (was FAILED)', (await exec(json(500, { error: 'Could not log plan.' })).complete(PLAN_ID)) === 'UNCONFIRMED');
  check('Home Done: malformed 2xx -> UNCONFIRMED (was FAILED)', (await exec(json(200, { plan: { id: 5, status: null } })).complete(PLAN_ID)) === 'UNCONFIRMED');
  check('Home Done: attested 400 -> FAILED', (await exec(json(400, { error: 'Plan is not available to log.' }, true)).complete(PLAN_ID)) === 'FAILED');
  check('Home Done: never sent -> NOT_SENT', (await exec(throws(new SessionNotDispatchedError())).complete(PLAN_ID)) === 'NOT_SENT');
  check('Home Done: session ended -> STALE', (await exec(throws(new SessionOutcomeUnconfirmedError())).complete(PLAN_ID)) === 'STALE');
  check('Home Done: body withheld by a session end -> STALE (nothing delivered)', (await exec(fencedBody(200)).complete(PLAN_ID)) === 'STALE');
  check('Home Done: complete LOGGED record -> DONE', (await exec(json(200, { plan: logged(), habitLog: { id: LOG_ID } })).complete(PLAN_ID)) === 'DONE');
  check('Home Skip: 503 -> UNCONFIRMED; attested 409 -> FAILED; SKIPPED -> SKIPPED',
    (await exec(json(503, { error: 'x' })).skip(PLAN_ID)) === 'UNCONFIRMED' && (await exec(json(409, { error: 'x' }, true)).skip(PLAN_ID)) === 'FAILED' && (await exec(json(200, { plan: skipped() })).skip(PLAN_ID)) === 'SKIPPED');
  const mv = async (script: Script) => (await exec(script).move(PLAN_ID, '2026-12-01T08:00:00.000Z')).status;
  check('Home Move: JSON 502 -> UNCONFIRMED', (await mv(json(502, { error: 'x' }))) === 'UNCONFIRMED');
  check('Home Move: unattested 409 CONFLICT -> UNCONFIRMED (code not trusted without attestation)', (await mv(json(409, { error: 'x', code: 'CONFLICT' }))) === 'UNCONFIRMED');
  check('Home Move: attested 409 CONFLICT -> CONFLICT', (await mv(json(409, { error: 'x', code: 'CONFLICT' }, true))) === 'CONFLICT');
  check('Home Move: attested 409 unknown code -> FAILED', (await mv(json(409, { error: 'x', code: 'NEW_CODE' }, true))) === 'FAILED');
  check('Home Move: successor without lineage -> UNCONFIRMED', (await mv(json(200, { from: moved(), plan: successor({ rescheduledFromPlanId: null }) }))) === 'UNCONFIRMED');
  check('Home Move: never sent -> NOT_SENT; session ended -> STALE', (await mv(throws(new SessionNotDispatchedError()))) === 'NOT_SENT' && (await mv(throws(new SessionOutcomeUnconfirmedError()))) === 'STALE');
  check('Home Move: complete pair -> MOVED', (await mv(json(200, { from: moved(), plan: successor() }))) === 'MOVED');
  // Busy guard still shared
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const busyExec = createPlanExecutor((async () => { await gate; return new Response(JSON.stringify({ plan: logged(), habitLog: { id: LOG_ID } }), { status: 200 }); }) as unknown as typeof fetch);
  const first = busyExec.complete(PLAN_ID);
  check('Home executor: a second action on the same plan while one is in flight -> BUSY', (await busyExec.skip(PLAN_ID)) === 'BUSY');
  release();
  check('Home executor: the first action completes -> DONE', (await first) === 'DONE');

  // ---- copy: never calls an unconfirmed write failed; stale shows nothing
  check('copy: unconfirmed never says "Unable"', !/unable|failed/i.test(planWriteMessage('unconfirmed', 'saved', 'Unable to save.')!));
  check('copy: stale -> null (nothing shown)', planWriteMessage('stale', 'saved', 'x') === null);
  check('copy: save error helper -> stale null, unconfirmed check-before-retry, an attested rejection keeps the caller own copy',
    planSaveErrorMessage(new PlanWriteOutcomeError('stale', ''), 'x') === null &&
    /check before trying again/i.test(planSaveErrorMessage(new PlanWriteOutcomeError('unconfirmed', ''), 'x')!) &&
    planSaveErrorMessage(new PlanWriteOutcomeError('rejected', 'Unknown activity.'), 'Could not plan this.') === 'Could not plan this.');
  check('copy: a raw never-dispatched transport error -> not sent; a raw session-fenced error -> nothing',
    /not sent/i.test(planSaveErrorMessage(new SessionNotDispatchedError(), 'x')!) && planSaveErrorMessage(new SessionOutcomeUnconfirmedError(), 'x') === null);

  console.log(`\n${count} checks`);
  if (!allPassed) { console.log('FAILED'); process.exit(1); }
  console.log('ALL PASSED');
}
main().catch((err) => { console.error(err); process.exit(1); });
