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
import { acceptLoggedPlan, acceptMovedPlan, acceptRemovedPlan, acceptSavedPlan, acceptSkippedPlan, isPlanList, isPlanRecord, planRemovalUrl, planRequestRefusalMessage, PlanSaveIdentities, planSaveErrorMessage, planWriteMessage, PlanWriteOutcomeError, readPlanList, sendPlanSave, sendPlanWrite, isAccountBindingOutcome, type PlanRecordAccept } from '../apps/web/lib/planWriteOutcome';
import { createPlanWriteRefreshRule } from '../apps/web/lib/planWriteRefresh';
import { guardSuite } from './suiteIntegrity';
import { createPlanExecutor } from '../apps/web/lib/homeCompletion';
import { SessionNotDispatchedError, SessionOutcomeUnconfirmedError } from '../apps/web/lib/apiTransport';
import { WRITE_OUTCOME_HEADER, WRITE_NOT_APPLIED } from '../apps/web/lib/writeOutcomeContract';

// 39314-R1 suite integrity: every check is attributed to the case named by its label's first word.
const I = guardSuite('planWriteOutcome', ['validator:', 'save:', 'log:', 'skip:', 'remove:', 'move:', 'no', 'Home', 'copy:', 'identity:', 'list:', 'removal:', 'refresh:']);
let allPassed = true;
let count = 0;
let failedCount = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  I.ran(label.split(/\s+/, 1)[0]);
  I.checked(label);
  count++;
  if (!condition) failedCount++;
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

  // ---- identity (F3 / F4): one identity per ACTION, kept across its retries, ended by a confirmed save / identity refusal
  {
    const ids = new PlanSaveIdentities('t');
    const k1 = ids.keyFor('a');
    check('identity: the same action keeps its identity across retries', ids.keyFor('a') === k1 && k1.startsWith('t:') && k1.length <= 200);
    check('identity: another action has another identity', ids.keyFor('b') !== k1);
    ids.settle('a', 'unresolved');
    check('identity: an unresolved outcome (unconfirmed / not sent / refused) keeps it', ids.keyFor('a') === k1);
    ids.settleFromError('a', new PlanWriteOutcomeError('unconfirmed', ''));
    check('identity: an unconfirmed save error keeps it', ids.keyFor('a') === k1);
    ids.settle('a', 'success');
    const k2 = ids.keyFor('a');
    check('identity: after a confirmed save the next save of that action is a NEW identity (explicit re-plan)', k2 !== k1);
    ids.settleFromError('a', new PlanWriteOutcomeError('rejected', 'x', 'PLAN_REQUEST_SUPERSEDED'));
    check('identity: a superseded refusal ends the identity', ids.keyFor('a') !== k2);
    const k3 = ids.keyFor('a');
    ids.settleFromError('a', Object.assign(new Error('x'), { code: 'PLAN_REQUEST_REUSED' }));
    check('identity: a reused refusal (any error carrying the code) ends the identity', ids.keyFor('a') !== k3);
    const k4 = ids.keyFor('a');
    ids.settleFromError('a', Object.assign(new Error('overlap'), { code: 'PLAN_OVERLAP' }));
    check('identity: an overlap refusal keeps it (Save anyway re-sends the same identity)', ids.keyFor('a') === k4);
    check('identity: superseded copy names the status and never claims a new plan', /cancelled/.test(planRequestRefusalMessage('PLAN_REQUEST_SUPERSEDED', { planStatus: 'CANCELLED' })!) && /Nothing new was saved/.test(planRequestRefusalMessage('PLAN_REQUEST_SUPERSEDED', {})!));
    check('identity: save error helper uses the identity copy for an identity refusal', /already planned/.test(planSaveErrorMessage(new PlanWriteOutcomeError('rejected', 'x', 'PLAN_REQUEST_SUPERSEDED', 409, { planStatus: 'LOGGED' }), 'fallback')!) && /different details/.test(planSaveErrorMessage(new PlanWriteOutcomeError('rejected', 'x', 'PLAN_REQUEST_REUSED', 409), 'fallback')!));
    check('identity: a CANCELLED record is never accepted as a saved plan', acceptSavedPlan(base({ status: 'CANCELLED' }), 200) === null);
    const saveInit = { method: 'POST' };
    const up = await sendPlanSave(fetchOf(json(200, base())), saveInit);
    check('save: a 200 UPCOMING plan is a confirmed save', up.kind === 'success' && (up as any).value.id === PLAN_ID);
    for (const [label, rec, status] of [['cancelled', cancelled(), 'CANCELLED'], ['logged', logged(), 'LOGGED'], ['skipped', skipped(), 'SKIPPED'], ['moved', moved(), 'MOVED']] as const) {
      const r = await sendPlanSave(fetchOf(json(200, rec)), saveInit);
      check(`save: a 200 replay of a since-${label} plan is never a new plan: SUPERSEDED with its status (ends the identity, explained)`, r.kind === 'rejected' && r.code === 'PLAN_REQUEST_SUPERSEDED' && (r.body as any)?.planStatus === status && /already planned/.test(planRequestRefusalMessage(r.code, r.body)!), r);
    }
    const bad = await sendPlanSave(fetchOf(json(200, { ...base(), status: 'DONE' })), saveInit);
    check('save: a 200 with an unusable record stays unconfirmed (never success, never superseded)', bad.kind === 'unconfirmed');
    // AURA-PLAN-WRITE-01 (removal tombstone) -- the server's attested 409 for a replay of an explicitly removed plan.
    let removedCalls = 0;
    const removedFetch = (async () => { removedCalls++; return new Response(JSON.stringify({ error: 'This plan was already removed. Nothing was changed.', code: 'PLAN_REQUEST_SUPERSEDED', planStatus: 'REMOVED' }), { status: 409, headers: headersFor(true) }); }) as unknown as typeof fetch;
    const removedReplay = await sendPlanSave(removedFetch, saveInit);
    check('save: an attested 409 SUPERSEDED (REMOVED) is an identity refusal, sent exactly once (no automatic retry)', removedReplay.kind === 'rejected' && removedReplay.code === 'PLAN_REQUEST_SUPERSEDED' && (removedReplay.body as any)?.planStatus === 'REMOVED' && removedCalls === 1, { removedReplay, removedCalls });
    check('save: the REMOVED refusal copy says it was removed, nothing new was saved, and a tap re-plans', /removed since/.test(planRequestRefusalMessage('PLAN_REQUEST_SUPERSEDED', { planStatus: 'REMOVED' })!) && /Nothing new was saved/.test(planRequestRefusalMessage('PLAN_REQUEST_SUPERSEDED', { planStatus: 'REMOVED' })!) && /removed since/.test(planSaveErrorMessage(new PlanWriteOutcomeError('rejected', 'x', 'PLAN_REQUEST_SUPERSEDED', 409, { planStatus: 'REMOVED' }), 'fallback')!));
    const unattestedRemoved = await sendPlanSave(fetchOf(json(409, { code: 'PLAN_REQUEST_SUPERSEDED', planStatus: 'REMOVED' })), saveInit);
    check('save: the same 409 WITHOUT attestation stays unconfirmed (never ends the identity)', unattestedRemoved.kind === 'unconfirmed');
    const tomb = new PlanSaveIdentities('t');
    const kr = tomb.keyFor('r');
    tomb.settleFromError('r', new PlanWriteOutcomeError('rejected', 'x', 'PLAN_REQUEST_SUPERSEDED', 409, { planStatus: 'REMOVED' }));
    check('identity: a REMOVED refusal ends the identity; no new one exists until the user saves again (never regenerated to bypass the refusal)', tomb.peek('r') === undefined && tomb.keyFor('r') !== kr);
    const tombUnconfirmed = new PlanSaveIdentities('t');
    const ku = tombUnconfirmed.keyFor('u');
    tombUnconfirmed.settleFromError('u', new PlanWriteOutcomeError('unconfirmed', ''));
    check('identity: an unattested refusal keeps the identity (the retry is still recognised by the server)', tombUnconfirmed.peek('u') === ku);
    for (const name of ['AccountUnavailableError', 'DispatchCanceledError', 'StaleAccountCompletionError']) {
      const e = Object.assign(new Error(`${name} copy`), { name, reason: 'stale' });
      const thrown = await sendPlanSave(fetchOf(throws(e)), saveInit).then(() => null, (x) => x);
      check(`save: REL-04 ${name} passes through unchanged (its own classification and copy)`, thrown === e && isAccountBindingOutcome(e) && planSaveErrorMessage(e, 'fallback') === `${name} copy`);
    }
    const unattested = await sendPlanSave(fetchOf(json(409, { code: 'PLAN_OVERLAP' })), saveInit);
    check('save: an unattested 409 stays unconfirmed', unattested.kind === 'unconfirmed');
  }

  // ---- list (F5)
  {
    check('list: an empty list is a valid (empty) list', isPlanList([]));
    check('list: complete records are valid', isPlanList([base(), base({ id: SUCC_ID })]));
    check('list: one malformed row invalidates the whole list', !isPlanList([base(), { id: 'x' }]));
    check('list: duplicate ids are not a list the route produced', !isPlanList([base(), base()]));
    check('list: a non-array is not a list', !isPlanList({ plans: [] }) && !isPlanList(null));
    const resp = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const reader = (res: Response | Error) => (async () => { if (res instanceof Error) throw res; return res; }) as unknown as typeof fetch;
    check('list: readPlanList loaded (valid, including empty)', (await readPlanList(reader(resp(200, [])))).kind === 'loaded' && (await readPlanList(reader(resp(200, [base()])))).kind === 'loaded');
    check('list: readPlanList failed for malformed rows, non-2xx, unreadable body and network loss',
      (await readPlanList(reader(resp(200, [base(), { id: 'x' }])))).kind === 'failed' &&
      (await readPlanList(reader(resp(500, [])))).kind === 'failed' &&
      (await readPlanList(reader(new Response('<html>', { status: 200 })))).kind === 'failed' &&
      (await readPlanList(reader(new TypeError('Failed to fetch')))).kind === 'failed');
  }

  // ---- removal (F1): the intent is explicit
  check('removal: cancel sends no intent, remove sends intent=remove', planRemovalUrl('p 1', 'cancel') === '/api/plans/p%201' && planRemovalUrl('p1', 'remove') === '/api/plans/p1?intent=remove');

  // ---- refresh (F6): the AUTH 40717 rule
  {
    let current = true;
    let active = false;
    let refreshes = 0;
    const rule = createPlanWriteRefreshRule({ isCurrent: () => current, isDestinationActive: () => active, refresh: async () => { refreshes++; } });
    check('refresh: a write while the destination is inactive is marked stale, no refresh now', (await rule.confirmedWrite()) === 'marked_stale' && refreshes === 0 && rule.stale);
    check('refresh: an unrelated activation while still inactive loads nothing', (await rule.destinationActivated()) === 'not_stale' && refreshes === 0);
    active = true;
    check('refresh: the destination becoming active loads ONCE', (await rule.destinationActivated()) === 'refreshed' && refreshes === 1 && !rule.stale);
    check('refresh: a second activation does not load again', (await rule.destinationActivated()) === 'not_stale' && refreshes === 1);
    check('refresh: a write while the destination is active refreshes now', (await rule.confirmedWrite()) === 'refreshed' && refreshes === 2);
    current = false;
    check('refresh: a late write from an ended session does nothing', (await rule.confirmedWrite()) === 'ignored' && refreshes === 2 && !rule.stale);
    current = true;
    active = false;
    await rule.confirmedWrite();
    current = false;
    active = true;
    check('refresh: a stale mark is never loaded into a replacement session', (await rule.destinationActivated()) === 'ignored' && refreshes === 2);
    const failing = createPlanWriteRefreshRule({ isCurrent: () => true, isDestinationActive: () => true, refresh: async () => { throw new Error('offline'); } });
    check('refresh: a failing refresh never rejects the caller', (await failing.confirmedWrite()) === 'refreshed');
  }

  I.complete(() => {
    console.log(`\n${count - failedCount} passed, ${failedCount} failed`);
    process.exit(allPassed ? 0 : 1);
  }, (label) => { allPassed = false; failedCount++; console.log(`FAIL ${label}`); });
}
main().catch((err) => { console.log(`FAIL exception ${err}`); process.exit(1); });
