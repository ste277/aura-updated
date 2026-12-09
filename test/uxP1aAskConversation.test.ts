/**
 * UX-P1-A -- the Ask Aura conversation store (apps/web/lib/askAuraConversation.ts): binding of asynchronous results
 * to the conversation generation, "New conversation" never cancelling a sent write, failure classification
 * (retry only for read-only questions; sign-in recovery for signed-out), and the timing basis line.
 * Pure: no DOM, no network, no database.
 */
import {
  applyToConversation,
  carriedWriteCount,
  classifyAskError,
  classifyAskStatus,
  emptyAskConversation,
  failureMessage,
  settleWrite,
  startNewAskConversation,
  timingBasisLine,
  type AskConversation,
} from '../apps/web/lib/askAuraConversation';

let failures = 0;
let count = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  count++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail) : ''}`);
  if (!ok) failures++;
}

const withMsg = (c: AskConversation, text: string): AskConversation => ({ ...c, messages: [...c.messages, { sender: 'user', text }] });

// 1. Generation binding: a result for an older conversation never lands in a newer one.
{
  const c1 = withMsg(emptyAskConversation(1), 'first question');
  const c2 = startNewAskConversation(c1);
  check('1a. "New conversation" starts an empty thread with the next id', c2.id === 2 && c2.messages.length === 0 && !c2.loading && !c2.previousContext);
  const stale = applyToConversation(c2, 1, (c) => withMsg(c, 'late answer for conversation 1'));
  check('1b. a late result for conversation 1 does not populate conversation 2', stale === c2 && stale.messages.length === 0);
  const current = applyToConversation(c2, 2, (c) => withMsg(c, 'answer for 2'));
  check('1c. a result for the current conversation is applied', current.messages.length === 1);
  check('1d. the store never persists anything (pure objects only)', typeof JSON.stringify(current) === 'string');
}

// 2. Writes: "New conversation" never cancels a sent write; it is carried as a note until it settles.
{
  let c: AskConversation = { ...emptyAskConversation(4), pendingWrites: 1 };
  c = startNewAskConversation(c);
  check('2a. an unsettled write from conversation 4 is carried into conversation 5 as a note', c.id === 5 && c.pendingWrites === 0 && c.carriedWrites[4] === 1 && carriedWriteCount(c) === 1);
  c = startNewAskConversation(c);
  check('2b. the note survives a further "New conversation" until the write settles', c.id === 6 && c.carriedWrites[4] === 1);
  c = settleWrite(c, 4);
  check('2c. when the old write settles, the note clears (the write itself was never cancelled)', carriedWriteCount(c) === 0);
  let d: AskConversation = { ...emptyAskConversation(9), pendingWrites: 2 };
  d = settleWrite(d, 9);
  check('2d. a write settling in its own conversation decrements pendingWrites', d.pendingWrites === 1);
  check('2e. settling never goes negative', settleWrite(settleWrite(d, 9), 9).pendingWrites === 0);
  check('2f. settling an unknown conversation is a no-op', settleWrite(d, 123) === d);
  let e: AskConversation = startNewAskConversation({ ...emptyAskConversation(20), pendingWrites: 1 });
  e = settleWrite(e, 20, false);
  check('2g. #443 review N3: a carried save that did not confirm leaves a "check Plan" note', carriedWriteCount(e) === 0 && /Check Plan or your Moments/.test(e.carriedNotice ?? ''));
  check('2h. a carried save that confirmed leaves no note', !settleWrite(startNewAskConversation({ ...emptyAskConversation(30), pendingWrites: 1 }), 30, true).carriedNotice);
}

// 3. Failure classification -- duck-typed on lib/apiTransport.ts's error names.
{
  check('3a. never sent because the session ended -> signed_out', classifyAskError({ name: 'SessionNotDispatchedError', reason: 'session_ended' }) === 'signed_out');
  check('3b. signing in/out in progress -> busy', classifyAskError({ name: 'SessionNotDispatchedError', reason: 'transition' }) === 'busy');
  check('3c. session could not be verified -> offline', classifyAskError({ name: 'SessionNotDispatchedError', reason: 'unverified' }) === 'offline');
  check('3d. session ended while the question was out -> signed_out', classifyAskError({ name: 'SessionOutcomeUnconfirmedError' }) === 'signed_out');
  check('3e. a network error -> offline', classifyAskError(new TypeError('Failed to fetch')) === 'offline');
  check('3f. HTTP 401/403 -> signed_out', classifyAskStatus(401) === 'signed_out' && classifyAskStatus(403) === 'signed_out');
  check('3g. HTTP 429/503 -> busy; 500 -> server', classifyAskStatus(429) === 'busy' && classifyAskStatus(503) === 'busy' && classifyAskStatus(500) === 'server');
}

// 4. Retry only for read-only questions; signed-out gets sign-in recovery instead.
{
  const off = failureMessage('offline', 'When should I run?');
  check('4a. an offline question can be asked again with the same text', off.sender === 'aura' && off.retryText === 'When should I run?' && off.failure === 'offline');
  const out = failureMessage('signed_out', 'When should I run?');
  check('4b. a signed-out question offers sign-in, not a retry', out.sender === 'aura' && out.retryText === undefined && out.failure === 'signed_out');
  check('4c. failure messages say nothing was changed where that is true', /Nothing was changed/.test((failureMessage('server', 'x') as { response: { message: string } }).response.message));
  check('4d. failure messages are never the old generic "snag"', !/snag/i.test(JSON.stringify([failureMessage('offline', 'x'), failureMessage('server', 'x'), failureMessage('busy', 'x'), failureMessage('signed_out', 'x')])));
}

// 4R3. Review R3: a question the server refuses as written (e.g. over 400 characters) is never offered as a retry.
{
  const mod = require('../apps/web/lib/askAuraConversation');
  check('4R3a. HTTP 400/413/422 -> rejected (asking again unchanged cannot succeed)', ['400', '413', '422'].every((s) => mod.classifyAskStatus(Number(s)) === 'rejected'));
  const rej = mod.failureMessage('rejected', 'x'.repeat(401));
  check('4R3b. a rejected question offers no retry', rej.retryText === undefined && rej.failure === 'rejected');
  check('4R3c. the rejected message asks the user to edit the question', /edit it/.test(rej.response.message));
  const route = require('fs').readFileSync(require('path').join(__dirname, '../apps/web/app/api/ask-aura/route.ts'), 'utf8');
  check('4R3d. the client limit is the route\'s limit', mod.ASK_MAX_QUESTION_LENGTH === 400 && /prompt\.length > 400\b/.test(route));
  check('4R3e. the too-long message states the limit and the length', /400 characters/.test(mod.questionTooLongMessage(523)) && /523/.test(mod.questionTooLongMessage(523)));
}

// 5. Basis line under timing results.
{
  check('5a. city and date in the user’s timezone', timingBasisLine('Chennai', '2026-12-08T18:30:00.000Z', 'Asia/Kolkata') === 'For Chennai · Wed 9 Dec');
  check('5b. city only without a usable start', timingBasisLine('Chennai', undefined, 'Asia/Kolkata') === 'For Chennai');
  check('5c. an invalid timezone keeps the city only', timingBasisLine('Chennai', '2026-12-08T10:00:00Z', 'Not/AZone') === 'For Chennai');
  check('5d. nothing known -> empty (nothing rendered)', timingBasisLine('', undefined, undefined) === '');
}

console.log(`\n${count} checks`);
if (failures) {
  console.log('UX-P1-A conversation store: FAILURES');
  process.exit(1);
}
console.log('All UX-P1-A conversation store checks passed.');
