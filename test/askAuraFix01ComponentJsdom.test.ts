/**
 * AURA-ASK-FIX-01 -- component-level regression tests for the REAL
 * AskAuraView (react-dom/client in jsdom, see jsdomReactHarness.ts).
 *
 * Covers what the DB-free parser/orchestrator test cannot: that a
 * suggested-action button actually sends its label together with the
 * previous response's context (the conversation state), that "Add this
 * person" opens My People, and the mobile composer guarantees (sticky above
 * the navigation dock or the on-screen keyboard, 16px input so iOS does not
 * zoom, and the transcript scrolling itself rather than the page).
 *
 * Run with:
 *   npx ts-node --project tsconfig.jsdom-tests.json test/askAuraFix01ComponentJsdom.test.ts
 */
import { React, mount, typeInto, pressKey, click, flush, createControllableFetch, act } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

const { AskAuraView } = require('../apps/web/components/AskAuraView');
verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean) {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}`);
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
}
function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body };
}

async function main() {
  let pageScrolls = 0;
  (window as any).HTMLElement.prototype.scrollIntoView = () => {
    pageScrolls += 1;
  };

  // ============================================================
  // 1. Suggested actions send their label WITH the conversation context.
  // ============================================================
  {
    const cf = createControllableFetch();
    (global as any).fetch = cf.fetchFn;
    const harness = await mount(React.createElement(AskAuraView, { userName: 'Test' }));
    const input = harness.container.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'asdf qwerty');
    await pressKey(input, 'Enter');
    check('1. typing a prompt sends one request', cf.calls.length === 1 && (cf.calls[0]!.body as any).prompt === 'asdf qwerty');

    const unknownContext = { intent: 'UNKNOWN', confidence: 'LOW' };
    cf.resolve(0, jsonResponse({
      intent: 'UNKNOWN',
      message: "I'm not sure what you'd like to time.",
      cards: [{ type: 'CLARIFICATION', options: ['Find a time', 'Check a time', 'Ask about Panchang'] }],
      context: unknownContext,
    }));
    await flush();

    const checkButton = buttonByText(harness.container, 'Check a time');
    check('1. the fallback renders the "Check a time" suggested action', Boolean(checkButton));
    await click(checkButton!);
    await flush();
    check('1. selecting it sends "Check a time" as the next prompt', cf.calls.length === 2 && (cf.calls[1]!.body as any).prompt === 'Check a time');
    check('1. ...with the previous response context echoed back', JSON.stringify((cf.calls[1]!.body as any).previousContext) === JSON.stringify(unknownContext));

    const awaitingContext = { intent: 'TIMING_CHECK', confidence: 'HIGH', awaiting: 'ACTIVITY', scope: 'GENERAL' };
    cf.resolve(1, jsonResponse({
      intent: 'TIMING_CHECK',
      message: 'What activity would you like to check?',
      cards: [{ type: 'CLARIFICATION', options: ['Deep Work', 'Workout'] }],
      context: awaitingContext,
    }));
    await flush();
    await click(buttonByText(harness.container, 'Workout')!);
    await flush();
    check('1. answering the workflow question sends the pending workflow context', cf.calls.length === 3 && (cf.calls[2]!.body as any).previousContext?.awaiting === 'ACTIVITY' && (cf.calls[2]!.body as any).prompt === 'Workout');
    cf.resolve(2, jsonResponse({ intent: 'TIMING_CHECK', message: 'When?', context: { ...awaitingContext, awaiting: 'WHEN', activityId: 'workout' } }));
    await flush();

    // F5 (carried over from #442's review) -- older answers' quick replies cannot act on the latest context.
    const oldStarter = buttonByText(harness.container, 'Find a time')!;
    const oldActivity = buttonByText(harness.container, 'Deep Work')!;
    check('F5. an older answer\'s quick replies are disabled', oldStarter.disabled && oldActivity.disabled);
    const callsBefore = cf.calls.length;
    await click(oldStarter);
    await flush();
    check('F5. clicking an older quick reply sends nothing', cf.calls.length === callsBefore);

    const composer = harness.container.querySelector('[data-ask-composer]') as HTMLElement;
    check('2. the composer is rendered once the conversation has started', Boolean(composer) && Boolean(composer.querySelector('input')));
    check('2. the composer is sticky (stays on screen while the page scrolls)', composer.style.position === 'sticky');
    check('2. the composer clears the navigation dock and the bottom safe area', /76px/.test(composer.style.bottom) && /safe-area-inset-bottom/.test(composer.style.bottom));
    const composerInput = composer.querySelector('input') as HTMLInputElement;
    check('2. the composer input is 16px (no iOS zoom-on-focus)', composerInput.style.fontSize === '16px');
    check('2. the mobile keyboard shows a Send key', composerInput.getAttribute('enterkeyhint') === 'send');
    const transcript = harness.container.querySelector('[data-ask-transcript]') as HTMLElement;
    check('2. the transcript uses the viewport-bounded class once the conversation starts', transcript.classList.contains('as-ask-transcript'));
    check('2. new messages never scroll the page itself (scrollIntoView not used)', pageScrolls === 0);
    await harness.unmount();
  }

  // ============================================================
  // F5b. A failed request does not disable the previous answer's quick replies.
  // ============================================================
  {
    const cf = createControllableFetch();
    (global as any).fetch = cf.fetchFn;
    const harness = await mount(React.createElement(AskAuraView, { userName: 'Test' }));
    const input = harness.container.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'asdf');
    await pressKey(input, 'Enter');
    cf.resolve(0, jsonResponse({ intent: 'UNKNOWN', message: 'Not sure.', cards: [{ type: 'CLARIFICATION', options: ['Find a time', 'Check a time'] }], context: { intent: 'UNKNOWN', confidence: 'LOW' } }));
    await flush();
    await typeInto(input, 'qwerty');
    await pressKey(input, 'Enter');
    cf.resolve(1, { ok: false, json: async () => ({}) });
    await flush();
    check('F5b. the failure reply is shown', /had a problem answering that/.test(harness.container.textContent ?? ''));
    const option = buttonByText(harness.container, 'Check a time')!;
    check('F5b. after a failed request the previous answer\'s quick replies stay tappable', !option.disabled);
    await click(option);
    await flush();
    check('F5b. ...and send with the unchanged context', cf.calls.length === 3 && (cf.calls[2]!.body as any).prompt === 'Check a time' && (cf.calls[2]!.body as any).previousContext?.intent === 'UNKNOWN');
    cf.resolve(2, jsonResponse({ intent: 'TIMING_CHECK', message: 'ok' }));
    await flush();
    await harness.unmount();
  }

  // ============================================================
  // 3. "Add this person" opens My People without another request.
  // ============================================================
  {
    const cf = createControllableFetch();
    (global as any).fetch = cf.fetchFn;
    let openedPeople = 0;
    const harness = await mount(React.createElement(AskAuraView, { userName: 'Test', onOpenPeople: () => { openedPeople += 1; } }));
    const input = harness.container.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'When should I have dinner with Zed today?');
    await pressKey(input, 'Enter');
    cf.resolve(0, jsonResponse({
      intent: 'TIMING_FIND',
      message: 'I couldn\'t find anyone named "zed" in your People list.',
      cards: [{ type: 'CLARIFICATION', options: ['Try General instead'] }],
      actions: [{ type: 'OPEN_PEOPLE', label: 'Add this person' }],
      context: { intent: 'TIMING_FIND', confidence: 'HIGH', scope: 'SHARED', personNameQuery: 'zed', awaiting: 'PERSON' },
    }));
    await flush();
    await click(buttonByText(harness.container, 'Add this person')!);
    await flush();
    check('3. "Add this person" opens My People', openedPeople === 1);
    check('3. "Add this person" sends no Ask Aura request', cf.calls.length === 1);
    await click(buttonByText(harness.container, 'Try General instead')!);
    await flush();
    check('3. "Try General instead" continues the same request context', cf.calls.length === 2 && (cf.calls[1]!.body as any).previousContext?.awaiting === 'PERSON');
    cf.resolve(1, jsonResponse({ intent: 'TIMING_FIND', message: 'ok' }));
    await flush();
    await harness.unmount();
  }

  // ============================================================
  // 4. The composer moves above the on-screen keyboard.
  // ============================================================
  {
    const listeners: Record<string, Array<() => void>> = {};
    const vv = {
      height: 800,
      offsetTop: 0,
      addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn); },
      removeEventListener: (type: string, fn: () => void) => { listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn); },
    };
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    (global as any).fetch = createControllableFetch().fetchFn;
    const harness = await mount(React.createElement(AskAuraView, { userName: 'Test' }));
    const composer = () => harness.container.querySelector('[data-ask-composer]') as HTMLElement;
    check('4. with no keyboard the composer sits above the navigation dock', /76px/.test(composer().style.bottom));
    vv.height = 460; // a 340px keyboard
    await act(async () => { (listeners.resize ?? []).forEach((fn) => fn()); });
    check('4. with the keyboard open the composer sits just above it', composer().style.bottom === '348px');
    vv.height = 800;
    await act(async () => { (listeners.resize ?? []).forEach((fn) => fn()); });
    check('4. closing the keyboard restores the dock offset', /76px/.test(composer().style.bottom));
    await harness.unmount();
    check('4. unmount removes the visualViewport listeners', (listeners.resize ?? []).length === 0 && (listeners.scroll ?? []).length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('ASK AURA FIX 01 COMPONENT CHECKS FAILED');
    process.exit(1);
  }
  console.log('ALL ASK AURA FIX 01 COMPONENT CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
