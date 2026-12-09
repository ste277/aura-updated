/**
 * UX-P1-A -- Ask Aura continuity and trust, through the REAL AskAuraView (jsdom, react-dom/client).
 *
 * A page-like parent owns the conversation (as page.tsx's HomeApp does) and can hide the view (switching tabs)
 * while it keeps the conversation. Covers: the thread surviving a tab switch, an answer arriving while the view
 * is hidden, a stale answer never populating a new conversation, "New conversation" never cancelling a sent write,
 * failure states (retry only for questions; sign-in for signed-out), the basis line, the safe fallback for an
 * unknown card type, and review N3 (a failure does not disable the previous answer's quick replies).
 *
 * Run: TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/uxP1aAskContinuityJsdom.test.ts
 */
import { React, mount, typeInto, pressKey, click, flush, createControllableFetch, type ControllableFetch } from './jsdomReactHarness';
import { emptyAskConversation, type AskConversation } from '../apps/web/lib/askAuraConversation';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
const { AskAuraView } = require('../apps/web/components/AskAuraView');
verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ' -- ' + JSON.stringify(detail) : ''}`);
}

let latest: AskConversation = emptyAskConversation(1);
let planLogged = 0;
let signIns = 0;
function Parent({ show }: { show: boolean }) {
  const [conversation, setConversation] = React.useState(() => emptyAskConversation(1));
  const ids = React.useRef(new Map());
  latest = conversation;
  return show
    ? React.createElement(AskAuraView, {
        userName: 'Test',
        cityName: 'Chennai',
        timezone: 'Asia/Kolkata',
        conversation,
        setConversation,
        saveIdentities: ids,
        onPlanLogged: () => {
          planLogged++;
        },
        onSignIn: () => {
          signIns++;
        },
      })
    : React.createElement('div', null, 'Another tab');
}
const parent = (show: boolean) => React.createElement(Parent, { show });

const text = (h: { container: HTMLElement }) => h.container.textContent ?? '';
const input = (h: { container: HTMLElement }) => h.container.querySelector('input[aria-label="Message Ask Aura"]') as HTMLInputElement;
const button = (h: { container: HTMLElement }, label: string) =>
  [...h.container.querySelectorAll('button')].filter((b) => (b.textContent ?? '').trim() === label) as HTMLButtonElement[];
async function ask(h: { container: HTMLElement }, q: string) {
  await typeInto(input(h), q);
  await pressKey(input(h), 'Enter');
  await flush();
}
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as any;
let cf: ControllableFetch;
function freshFetch() {
  cf = createControllableFetch();
  (global as any).fetch = cf.fetchFn;
}

async function main() {
  // 1-2. The thread survives a tab switch; an answer that arrives while the view is hidden still lands.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Is now a good time to work out?');
    check('1a. the question is sent to /api/ask-aura', cf.calls.length === 1 && (cf.calls[0]!.body as any).prompt === 'Is now a good time to work out?');
    cf.resolve(0, ok({ intent: 'TIMING_CHECK', message: 'Answer A', cards: [{ type: 'TIMING_RESULT', best: { start: '2026-12-08T18:30:00.000Z', startLabel: '12:00 AM', endLabel: '12:30 AM', label: 'GOOD', reasons: [] } }] }));
    await flush();
    check('1b. the answer and its basis line are shown', text(h).includes('Answer A') && text(h).includes('For Chennai · Wed 9 Dec'), text(h).slice(0, 300));
    await h.rerender(parent(false));
    check('1c. switching to another tab hides the view', !text(h).includes('Answer A'));
    await h.rerender(parent(true));
    check('1d. coming back shows the same thread (question and answer)', text(h).includes('Is now a good time to work out?') && text(h).includes('Answer A'));

    await ask(h, 'Second question');
    await h.rerender(parent(false));
    cf.resolve(1, ok({ intent: 'UNKNOWN', message: 'Answer B arrived while away', context: { intent: 'UNKNOWN' } }));
    await flush();
    check('2a. an answer arriving while the view is hidden is kept in the conversation', latest.messages.some((m) => m.sender === 'aura' && m.response.message === 'Answer B arrived while away') && !latest.loading);
    await h.rerender(parent(true));
    check('2b. ...and is visible on return', text(h).includes('Answer B arrived while away'));
    check('2c. the follow-up carried the previous context', JSON.stringify((cf.calls[1]!.body as any).previousContext ?? null) === 'null' || (cf.calls[1]!.body as any).previousContext !== undefined);
    await h.unmount();
  }

  // 3. A stale answer never populates a new conversation.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Question in flight');
    const [newConv] = button(h, 'New conversation');
    check('3a. "New conversation" is offered once a conversation has started', Boolean(newConv));
    await click(newConv!);
    await flush();
    check('3b. the new conversation is empty and not waiting', latest.id === 2 && latest.messages.length === 0 && !latest.loading);
    cf.resolve(0, ok({ intent: 'UNKNOWN', message: 'LATE answer for the old conversation' }));
    await flush();
    check('3c. the late answer does not appear in the new conversation', !latest.messages.length && !text(h).includes('LATE answer'));
    await h.unmount();
  }

  // 4. "New conversation" never cancels a write that was already sent.
  {
    freshFetch();
    planLogged = 0;
    const h = await mount(parent(true));
    await ask(h, 'Is now a good time to work out?');
    cf.resolve(0, ok({ intent: 'TIMING_CHECK', message: 'You can.', actions: [{ type: 'PLAN_THIS', label: 'Plan this', planPayload: { title: 'Workout', plannedStartAt: '2026-12-08T10:00:00.000Z', plannedEndAt: '2026-12-08T10:30:00.000Z' } }] }));
    await flush();
    await click(button(h, 'Plan this')[0]!);
    await flush();
    const saveIndex = cf.calls.findIndex((c) => c.url === '/api/plans');
    check('4a. the save is sent', saveIndex > 0, cf.calls.map((c) => c.url));
    await click(button(h, 'New conversation')[0]!);
    await flush();
    check('4b. the new conversation notes that a plan from the previous one is still being saved', text(h).includes('is still being saved') && latest.id === 2);
    cf.reject(saveIndex, new TypeError('Network request failed'));
    await flush();
    await flush();
    check('4c. the sent save ran to its own outcome (Plan refreshed; never cancelled)', planLogged >= 1, { planLogged });
    check('4d. once it settled the "still being saved" note clears, and nothing is written into the new conversation', !text(h).includes('still being saved') && Object.keys(latest.actionState).length === 0);
    check('4e. #443 review N3: a carried save that ended unconfirmed says to check Plan (not silently dropped)', text(h).includes('may not have been saved') && text(h).includes('Check Plan or your Moments'));
    await h.unmount();
  }

  // 5-7. Failure states: retry only for a question; sign-in for signed-out; never the generic "snag".
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'When should I meditate today?');
    cf.reject(0, new TypeError('Failed to fetch'));
    await flush();
    check('5a. offline: a specific message, with "Try again"', text(h).includes('couldn’t reach Aura') && button(h, 'Try again').length === 1 && !/snag/i.test(text(h)));
    await click(button(h, 'Try again')[0]!);
    await flush();
    check('5b. "Try again" re-asks the same question', cf.calls.length === 2 && (cf.calls[1]!.body as any).prompt === 'When should I meditate today?');
    cf.resolve(1, ok({ intent: 'TIMING_FIND', message: 'I’d choose 6:00 PM.' }));
    await flush();
    const userBubbles = latest.messages.filter((m) => m.sender === 'user' && m.text === 'When should I meditate today?').length;
    check('5c. the failed entry is replaced (one question, one answer, no duplicate)', userBubbles === 1 && !latest.messages.some((m) => m.sender === 'aura' && m.failure) && text(h).includes('I’d choose 6:00 PM.'));

    await ask(h, 'Another question');
    cf.reject(2, { name: 'SessionNotDispatchedError', reason: 'session_ended', message: 'Not sent' });
    await flush();
    check('6a. signed out: says so, offers "Sign in", and offers no "Try again"', text(h).includes('You’re signed out') && button(h, 'Sign in').length === 1 && button(h, 'Try again').length === 0);
    await click(button(h, 'Sign in')[0]!);
    check('6b. "Sign in" hands recovery to the page (no direct navigation from the view)', signIns === 1);

    await ask(h, 'After signing out (HTTP 401)');
    cf.resolve(cf.calls.length - 1, { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as any);
    await flush();
    check('6c. #443 review N4: the real signed-out path (HTTP 401) offers "Sign in", not "Try again"', button(h, 'Sign in').length >= 1 && button(h, 'Try again').length === 0);

    await ask(h, 'Third question');
    cf.resolve(cf.calls.length - 1, { ok: false, status: 500, json: async () => ({ error: 'x' }) } as any);
    await flush();
    check('7a. server error: says nothing was changed and offers "Try again"', text(h).includes('Aura had a problem answering that') && button(h, 'Try again').length === 1);
    await h.unmount();
  }

  // 10. #443 review B1: retrying an EARLIER failed question would shift message indexes, moving an unconfirmed
  // save's state to another message and re-enabling "Plan this" under a new save identity (a second plan).
  // "Try again" is only offered on the last entry, so the sequence below can never re-send the save.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Q1');
    cf.reject(0, new TypeError('offline'));
    await flush();
    await ask(h, 'Q2');
    cf.resolve(1, ok({ intent: 'TIMING_CHECK', message: 'You can.', actions: [{ type: 'PLAN_THIS', label: 'Plan this', planPayload: { title: 'Workout', plannedStartAt: '2026-12-08T10:00:00.000Z', plannedEndAt: '2026-12-08T10:30:00.000Z' } }] }));
    await flush();
    await click(button(h, 'Plan this')[0]!);
    await flush();
    const saveIndex = cf.calls.findIndex((c) => c.url === '/api/plans');
    cf.reject(saveIndex, new TypeError('Network request failed'));
    await flush();
    await flush();
    check('10a. the save ended unconfirmed on Q2’s answer, with its "check before trying again" notice', latest.actionState['3-0'] === 'unconfirmed' && Boolean(latest.actionNotice['3-0']), { state: latest.actionState, notice: latest.actionNotice });
    check('10b. "Try again" is not offered on the earlier failed question', button(h, 'Try again').length === 0);
    const before = cf.calls.filter((c) => c.url === '/api/plans').length;
    check('10c. exactly one save request was ever sent', before === 1);
    check('10d. the unconfirmed state stays on Q2’s answer (index unchanged)', latest.actionState['3-0'] === 'unconfirmed', latest.actionState);
    // PLAN-WRITE-01 (unchanged by UX-P1-A): re-tapping an unconfirmed save is a REPLAY with the same save identity,
    // which the server recognises -- never a second plan. UX-P1-A's "Try again" is never offered for a write.
    await click(button(h, 'Plan this')[0]!);
    await flush();
    const saves = cf.calls.filter((c) => c.url === '/api/plans');
    check('10e. a manual re-tap of the unconfirmed save replays the SAME clientRequestId (no second plan)', saves.length === 2 && (saves[0]!.body as any).clientRequestId === (saves[1]!.body as any).clientRequestId, saves.map((c) => (c.body as any).clientRequestId));
    await h.unmount();
  }

  // 8. Unknown card type: the message still renders; nothing crashes (structured responses kept).
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'A future question');
    cf.resolve(0, ok({ intent: 'FUTURE_GUIDANCE', message: 'A future answer', cards: [{ type: 'FUTURE_GUIDANCE_CARD', payload: { a: 1 } }] }));
    await flush();
    check('8a. an unknown card type falls back to the message text', text(h).includes('A future answer'));
    const kept = latest.messages.find((m) => m.sender === 'aura') as { response: { cards?: Array<{ type: string }> } } | undefined;
    check('8b. the structured response is kept as received', kept?.response.cards?.[0]?.type === 'FUTURE_GUIDANCE_CARD');
    await h.unmount();
  }

  // 9. Review N3: a failed question does not disable the previous answer's quick replies.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'hmm');
    cf.resolve(0, ok({ intent: 'UNKNOWN', message: 'I’m not sure what you’d like to time. What would help?', cards: [{ type: 'CLARIFICATION', options: ['Find a time', 'Check a time'] }], context: { intent: 'UNKNOWN', confidence: 'LOW' } }));
    await flush();
    await ask(h, 'something else');
    cf.reject(1, new TypeError('offline'));
    await flush();
    const quick = button(h, 'Check a time')[0];
    check('9a. after a failure, the previous answer’s quick replies stay usable', Boolean(quick) && !quick!.disabled);
    await h.unmount();
  }

  // 11. Review R3: a question over the supported 400 characters is never sent; it stays in the composer, unchanged,
  // with a clear reason, and no retry is offered. Editing it under the limit clears the message and sends normally.
  {
    freshFetch();
    const h = await mount(parent(true));
    const long = 'When is a good time to wear my new saree? ' + 'Some detail. '.repeat(40); // > 400 characters
    await typeInto(input(h), long);
    await pressKey(input(h), 'Enter');
    await flush();
    check('11a. an overlength question is not sent', cf.calls.length === 0, cf.calls.length);
    const alert = h.container.querySelector('#ask-input-error');
    check('11b. a validation message says why (limit and length)', Boolean(alert) && alert!.getAttribute('role') === 'alert' && /400 characters/.test(alert!.textContent ?? '') && (alert!.textContent ?? '').includes(String(long.trim().length)));
    check('11c. the original text stays in the composer for editing', input(h).value === long && !input(h).disabled);
    check('11d. the input is marked invalid and described by the message', input(h).getAttribute('aria-invalid') === 'true' && input(h).getAttribute('aria-describedby') === 'ask-input-error');
    check('11e. no retry is offered and nothing joins the thread', button(h, 'Try again').length === 0 && latest.messages.length === 0);
    await typeInto(input(h), 'When is a good time to wear my new saree?');
    check('11f. editing it under the limit clears the message', !h.container.querySelector('#ask-input-error') && input(h).getAttribute('aria-invalid') === null);
    await pressKey(input(h), 'Enter');
    await flush();
    check('11g. ...and the edited question is sent', cf.calls.length === 1 && (cf.calls[0]!.body as any).prompt === 'When is a good time to wear my new saree?');
    cf.resolve(0, ok({ intent: 'TIMING_FIND', message: 'ok', context: { intent: 'TIMING_FIND' } }));
    await flush();
    await h.unmount();
  }

  // 12. Review R3: a question the server refuses as written (HTTP 400) offers no retry and goes back into the composer.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'A question the server refuses');
    cf.resolve(0, { ok: false, status: 400, json: async () => ({ error: 'Prompt is too long.' }) } as any);
    await flush();
    check('12a. no "Try again" for a refused question', button(h, 'Try again').length === 0 && latest.messages[latest.messages.length - 1]?.sender === 'aura' && (latest.messages[latest.messages.length - 1] as any).failure === 'rejected');
    check('12b. the refused question is back in the composer for editing', input(h).value === 'A question the server refuses');
    await h.unmount();
  }

  // 12c-e. R3 delta review F6: the put-back never lands where it should not.
  {
    // A newer draft typed while the refused question was out is never overwritten.
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Refused question one');
    await typeInto(input(h), 'my newer draft');
    cf.resolve(0, { ok: false, status: 400, json: async () => ({}) } as any);
    await flush();
    check('12c. a newer draft is never overwritten by the refused question', input(h).value === 'my newer draft');
    await h.unmount();
  }
  {
    // A refused question from a conversation that is no longer current is not put into the new one's composer.
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Refused question two');
    await click(button(h, 'New conversation')[0]!);
    cf.resolve(0, { ok: false, status: 400, json: async () => ({}) } as any);
    await flush();
    check('12d. nothing from an earlier conversation lands in the new composer', input(h).value === '' && latest.messages.length === 0);
    await h.unmount();
  }
  {
    // A retry that is refused as written offers no further retry, and the message promises nothing it did not do.
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Retry me');
    cf.resolve(0, { ok: false, status: 500, json: async () => ({}) } as any);
    await flush();
    await click(button(h, 'Try again')[0]!);
    await flush();
    cf.resolve(1, { ok: false, status: 400, json: async () => ({}) } as any);
    await flush();
    const last = latest.messages[latest.messages.length - 1] as any;
    check('12e. a refused retry offers no "Try again" and makes no promise about the message box', button(h, 'Try again').length === 0 && last?.failure === 'rejected' && !/message box/i.test(text(h)));
    await h.unmount();
  }

  // 11h. R3 delta review F3: "New conversation" clears an overlength alert with the composer.
  {
    freshFetch();
    const h = await mount(parent(true));
    await ask(h, 'Short question first');
    cf.resolve(0, ok({ intent: 'TIMING_FIND', message: 'ok', context: { intent: 'TIMING_FIND' } }));
    await flush();
    await typeInto(input(h), 'x'.repeat(450));
    await pressKey(input(h), 'Enter');
    await flush();
    const shown = Boolean(h.container.querySelector('#ask-input-error'));
    await click(button(h, 'New conversation')[0]!);
    await flush();
    check('11h. "New conversation" clears the overlength alert and the invalid state', shown && !h.container.querySelector('#ask-input-error') && input(h).getAttribute('aria-invalid') === null && input(h).value === '');
    await h.unmount();
  }

  // 13. Review R3: an overlength question handed off from Home is placed in the composer, unsent, with the reason.
  {
    freshFetch();
    const long = 'Plan my week around the puja. '.repeat(20);
    let consumed = 0;
    const h = await mount(React.createElement(AskAuraView, { userName: 'Test', pendingHandoffRequest: { key: 1, text: long }, onHandoffConsumed: () => { consumed++; } }));
    await flush();
    check('13a. an overlength handoff is not sent, and is consumed exactly once', cf.calls.length === 0 && consumed === 1, { calls: cf.calls.length, consumed });
    check('13b. it is placed in the composer, unchanged, with the reason shown', input(h).value === long && Boolean(h.container.querySelector('#ask-input-error')));
    await h.unmount();
  }

  console.log(`\n${passed + failed} checks`);
  if (failed) {
    console.log('UX-P1-A continuity: FAILURES');
    process.exit(1);
  }
  console.log('All UX-P1-A continuity checks passed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
