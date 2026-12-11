/**
 * AURA-ASK-FIX-02 (F1) -- the REAL AskAuraView in jsdom: on phones and short
 * landscape screens (ASK_SINGLE_PAGE_SCROLL_QUERY) the page is the one
 * scroll, so the newest entry is brought into view (an answer from its top,
 * the user's message / "thinking" from its end) and the transcript is never
 * scrolled as a nested area; wider screens keep the bounded transcript that
 * scrolls itself and never scroll the page. Also (F2) a CHECK answer's two
 * Plan actions render as two separate buttons with their own labels.
 *
 * Run with:
 *   npx ts-node --project tsconfig.jsdom-tests.json test/askFix02ComposerScrollJsdom.test.ts
 */
import { React, mount, typeInto, pressKey, flush, createControllableFetch } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';

const { AskAuraView, ASK_SINGLE_PAGE_SCROLL_QUERY } = require('../apps/web/components/AskAuraView');
verifyClientSessionForTests();

let failed = 0;
function check(name: string, condition: boolean, detail?: unknown) {
  if (!condition) failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}
const jsonResponse = (body: unknown) => ({ ok: true, json: async () => body });

let scrollCalls: Array<{ tag: string; text: string; block?: string }> = [];
(window as any).HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, opts?: { block?: string }) {
  scrollCalls.push({ tag: this.tagName, text: (this.textContent ?? '').slice(0, 40), block: opts?.block });
};
function setViewport(matchesSingle: boolean) {
  (window as any).matchMedia = (query: string) => ({ matches: query === ASK_SINGLE_PAGE_SCROLL_QUERY ? matchesSingle : false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
}

const CHECK_ANSWER = {
  intent: 'TIMING_CHECK',
  message: "I'd hold off for now.",
  cards: [{
    type: 'TIMING_RESULT', activityTitle: 'Workout',
    requested: { start: '2026-12-11T09:00:00.000Z', end: '2026-12-11T09:30:00.000Z', startLabel: '2:30 PM', endLabel: '3:00 PM', score: 7.1, label: 'GOOD', windowLabel: 'Neutral', reasons: ['Conditions are generally supportive, although this isn\'t the strongest window available.'] },
    betterNearby: { start: '2026-12-11T09:45:00.000Z', end: '2026-12-11T10:15:00.000Z', startLabel: '3:15 PM', endLabel: '3:45 PM', score: 8.6, label: 'VERY_GOOD', windowLabel: 'Neutral', reasons: ['Conditions are strongly supportive for this.'] },
  }],
  actions: [
    { type: 'PLAN_THIS', label: 'Plan this', planPayload: { title: 'Workout', plannedStartAt: '2026-12-11T09:00:00.000Z', plannedEndAt: '2026-12-11T09:30:00.000Z' } },
    { type: 'PLAN_THIS', label: 'Plan 3:15 PM instead', planPayload: { title: 'Workout', plannedStartAt: '2026-12-11T09:45:00.000Z', plannedEndAt: '2026-12-11T10:15:00.000Z' } },
    { type: 'OPEN_PLAN', label: 'Plan better time', activityId: 'workout' },
  ],
  context: { intent: 'TIMING_CHECK', confidence: 'HIGH', activityId: 'workout', horizonPhrase: 'NOW', scope: 'GENERAL' },
};

async function converse(singlePageScroll: boolean) {
  setViewport(singlePageScroll);
  scrollCalls = [];
  const cf = createControllableFetch();
  (global as any).fetch = cf.fetchFn;
  const harness = await mount(React.createElement(AskAuraView, { userName: 'Test' }));
  const input = harness.container.querySelector('input') as HTMLInputElement;
  await typeInto(input, 'Can I work out now?');
  await pressKey(input, 'Enter');
  await flush();
  const whileThinking = [...scrollCalls];
  cf.resolve(0, jsonResponse(CHECK_ANSWER));
  await flush();
  const afterAnswer = scrollCalls.slice(whileThinking.length);
  return { harness, whileThinking, afterAnswer };
}

async function main() {
  {
    const { harness, whileThinking, afterAnswer } = await converse(true);
    const transcript = harness.container.querySelector('[data-ask-transcript]') as HTMLElement;
    check('F1 phone: the question / thinking entry is brought into view from its end', whileThinking.length > 0 && whileThinking.every((c) => c.block === 'end'), whileThinking);
    check('F1 phone: the answer is brought into view from its top (reads from the start)', afterAnswer.length > 0 && afterAnswer[afterAnswer.length - 1].block === 'start', afterAnswer);
    check('F1 phone: the transcript itself is not scrolled as a nested area', transcript.scrollTop === 0);
    check('F1 phone: the composer is still sticky above the dock', (harness.container.querySelector('[data-ask-composer]') as HTMLElement).style.position === 'sticky');

    const buttons = Array.from(harness.container.querySelectorAll('button')).map((b) => b.textContent?.trim());
    check('F2 CHECK answer shows "Plan this" (the checked time) and "Plan 3:15 PM instead" as separate buttons', buttons.includes('Plan this') && buttons.includes('Plan 3:15 PM instead'), buttons);
    await harness.unmount();
  }
  {
    const { harness, whileThinking, afterAnswer } = await converse(false);
    check('F1 wide screen: the page is never scrolled (the bounded transcript scrolls itself)', whileThinking.length === 0 && afterAnswer.length === 0, [...whileThinking, ...afterAnswer]);
    check('F1 wide screen: the transcript keeps its viewport-bounded class', (harness.container.querySelector('[data-ask-transcript]') as HTMLElement).classList.contains('as-ask-transcript'));
    await harness.unmount();
  }
  {
    const css = require('fs').readFileSync(require('path').join(__dirname, '../apps/web/app/tokens.css'), 'utf8') as string;
    check('F1 the stylesheet media query is the same query the component uses', css.includes(`@media ${ASK_SINGLE_PAGE_SCROLL_QUERY} {`));
    check('F1 on phones the transcript is not a nested scroller (max-height none, overflow visible)', /@media \(max-width: 767px\), \(max-height: 500px\) \{\s*\.as-ask-transcript \{\s*max-height: none;\s*overflow-y: visible !important;/.test(css));
  }
  console.log(failed === 0 ? 'ALL ASK-FIX-02 COMPOSER/SCROLL CHECKS PASSED' : 'SOME ASK-FIX-02 COMPOSER/SCROLL CHECKS FAILED');
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
