/**
 * AURA-UX-02 Ask Aura -- the modernized conversation (real AskAuraView, scripted fetch).
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/askAuraUx02Jsdom.test.ts
 *
 *   S1  every conversation starter is a question Ask Aura already understands (never UNKNOWN or a clarification)
 *   S2  the starters follow the Panchang window and the user's own time of day
 *   W1  the welcome: greeting, the current window, starters as 44px chips, "More ideas"
 *   C1  a conversation: no welcome, "New conversation" in the header, the transcript keeps its scroll class
 *   C2  actions are 44px buttons, the first one is the main one; clarification choices are 44px chips
 *   C3  a raw engine label ("VERY_GOOD") is shown in words
 *   C4  "Aura is thinking..." is announced
 *   T1  Ask Aura is on the calm theme
 */
import { React, mount, typeInto, pressKey, click, flush, createControllableFetch } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import { parseAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';
import { calmThemeForTab } from '../apps/web/lib/uxThemeScope';

const { AskAuraView, CAUTION_STARTERS, STARTERS_BY_DAYPART, MORE_STARTERS } = require('../apps/web/components/AskAuraView');
verifyClientSessionForTests();

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
}
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const byText = (root: HTMLElement, text: string) => buttons(root).find((b) => (b.textContent ?? '').trim() === text);
const json = (body: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => body });
const tz = (hour: number) => {
  // A zone whose local time now is `hour`: Etc/GMT zones are whole hours (sign inverted).
  const offset = (hour - new Date().getUTCHours() + 36) % 24 - 12;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
};

async function main() {
  // S1 -- the parser, not a list, decides that each starter is understood.
  const all = [...new Set([...CAUTION_STARTERS, ...STARTERS_BY_DAYPART.morning, ...STARTERS_BY_DAYPART.afternoon, ...STARTERS_BY_DAYPART.evening, ...MORE_STARTERS])] as string[];
  const vague = all.filter((q) => ['UNKNOWN', 'CLARIFICATION'].includes(parseAskAuraRequest(q, { now: new Date(), timezone: 'Asia/Kolkata' } as any).intent as string));
  check('S1 every starter is a question Ask Aura understands', all.length >= 10 && vague.length === 0, vague);

  // S2/W1 -- the welcome.
  for (const [hour, part] of [[9, 'morning'], [14, 'afternoon'], [20, 'evening']] as const) {
    const h = await mount(React.createElement(AskAuraView, { userName: 'Meera', timezone: tz(hour), cityName: 'Chennai' }));
    const text = h.container.textContent ?? '';
    const chips = Array.from(h.container.querySelectorAll('[aria-label="Conversation starters"] button')).filter((b) => b.textContent !== 'More ideas') as HTMLButtonElement[];
    check(`S2 ${part}: the starters for the ${part}`, JSON.stringify(chips.map((c) => c.textContent)) === JSON.stringify(STARTERS_BY_DAYPART[part]), chips.map((c) => c.textContent));
    check(`W1 ${part}: "Good ${part}, Meera." and the current window`, text.includes(`Good ${part}, Meera.`) && /Now: Neutral window · Chennai/.test(text));
    if (part === 'morning') {
      check('W1 starters are 44px chips', chips.every((c) => c.style.minHeight === '44px'));
      await click(byText(h.container, 'More ideas')!);
      const more = h.container.querySelectorAll('[aria-label="Conversation starters"] button').length;
      check('W1 "More ideas" adds the rest, each once', more === new Set([...STARTERS_BY_DAYPART.morning, ...MORE_STARTERS]).size);
    }
    await h.unmount();
  }
  {
    const h = await mount(React.createElement(AskAuraView, { userName: 'Meera', timezone: tz(2) }));
    const chips = Array.from(h.container.querySelectorAll('[aria-label="Conversation starters"] button')).filter((b) => b.textContent !== 'More ideas').map((b) => b.textContent);
    check('S2 after midnight the starters are about today, not "tomorrow"', JSON.stringify(chips) === JSON.stringify(STARTERS_BY_DAYPART.morning) && (h.container.textContent ?? '').includes('Good evening, Meera.'), chips);
    await h.unmount();
  }
  {
    const h = await mount(React.createElement(AskAuraView, { userName: 'Meera', activeWindow: 'RAHU_KALAM', timezone: tz(14) }));
    const chips = Array.from(h.container.querySelectorAll('[aria-label="Conversation starters"] button')).map((b) => b.textContent);
    check('S2 during Rahu Kalam the starters are about what to do instead', JSON.stringify(chips.slice(0, 4)) === JSON.stringify(CAUTION_STARTERS) && /Now: Rahu Kalam window/.test(h.container.textContent ?? ''));
    await h.unmount();
  }

  // C1-C4 -- a conversation.
  {
    const cf = createControllableFetch();
    (global as any).fetch = cf.fetchFn;
    const h = await mount(React.createElement(AskAuraView, { userName: 'Meera', timezone: 'Asia/Kolkata', cityName: 'Chennai' }));
    const input = h.container.querySelector('input') as HTMLInputElement;
    await typeInto(input, 'When should I meditate tomorrow?');
    await pressKey(input, 'Enter');
    await flush();
    const thinking = h.container.querySelector('[data-ask-thinking]');
    check('C4 "Aura is thinking..." is announced politely', thinking?.getAttribute('role') === 'status' && thinking?.getAttribute('aria-live') === 'polite');
    cf.resolve(0, json({
      intent: 'FORWARD_PLAN',
      message: "I'd choose Wednesday, Dec 23, 5:00 AM for Meditation.",
      cards: [{ type: 'FORWARD_PLAN_RESULT', best: { localDate: '2026-12-23', dateLabel: 'Wednesday, Dec 23', startLabel: '5:00 AM', endLabel: '5:15 AM', timingLabel: 'VERY_GOOD' }, others: [{ dateLabel: 'Thursday, Dec 24', startLabel: '6:00 AM', endLabel: '6:15 AM', timingLabel: 'GOOD' }] }],
      actions: [{ type: 'SCHEDULE_FORWARD_PLAN', label: 'Schedule Wednesday, Dec 23', forwardPlanPayload: { activityId: 'meditation', durationMinutes: 15, candidateStart: '2026-12-22T23:30:00.000Z' } }, { type: 'OPEN_PLAN', label: 'Open in Plan', activityId: 'meditation' }],
      context: { intent: 'FORWARD_PLAN', confidence: 'HIGH' },
    }));
    await flush();
    const text = h.container.textContent ?? '';
    check('C1 the welcome gives way to the conversation', !h.container.querySelector('[aria-label="Conversation starters"]') && !text.includes('Good morning') && !text.includes('Good afternoon') && !text.includes('Good evening'));
    check('C1 the conversation is a labelled region, and the current window stays in view', (h.container.querySelector('[data-ask-transcript]') as HTMLElement).getAttribute('role') === 'region' && /Now: Neutral window · Chennai/.test(text));
    check('C1 "New conversation" is in the header', !!h.container.querySelector('header button') && (h.container.querySelector('header button')!.textContent ?? '') === 'New conversation');
    check('C1 the transcript keeps its scroll class and has no box of its own', (h.container.querySelector('[data-ask-transcript]') as HTMLElement).classList.contains('as-ask-transcript') && !(h.container.querySelector('[data-ask-transcript]') as HTMLElement).style.border);
    check('C3 the engine label is shown in words', !text.includes('VERY_GOOD') && text.includes('Very good') && !text.includes('· GOOD') && /6:15 AM · Good/.test(text), text.slice(0, 300));
    const schedule = byText(h.container, 'Schedule Wednesday, Dec 23')!;
    const open = byText(h.container, 'Open in Plan')!;
    check('C2 actions are 44px buttons', !!schedule && !!open && schedule.style.minHeight === '44px' && open.style.minHeight === '44px');
    check('C2 the first action is the main one', schedule.style.background !== open.style.background);
    check('C2 the answer is one article with its details in one card (no card in a card)', h.container.querySelectorAll('[data-ask-message="aura"]').length === 1 && h.container.querySelectorAll('[data-ask-message="aura"] section section').length === 0);

    await typeInto(input, 'Check a time');
    await pressKey(input, 'Enter');
    cf.resolve(1, json({ intent: 'TIMING_CHECK', message: 'What would you like to check?', cards: [{ type: 'CLARIFICATION', options: ['Deep Work', 'Workout'] }], context: { intent: 'TIMING_CHECK', confidence: 'HIGH', awaiting: 'ACTIVITY' } }));
    await flush();
    const workout = byText(h.container, 'Workout')!;
    check('C2 a user message reads in the primary text colour', /--as-text-strong/.test((h.container.querySelector('[data-ask-message="user"]') as HTMLElement).style.color));
    check('C2 clarification choices are 44px chips in a labelled group', !!workout && workout.style.minHeight === '44px' && workout.closest('[role="group"]')?.getAttribute('aria-label') === 'Choose an answer');
    await click(byText(h.container, 'New conversation')!);
    check('C1 "New conversation" brings the welcome back', !!h.container.querySelector('[aria-label="Conversation starters"]'));
    await h.unmount();
  }

  check('T1 Ask Aura is on the calm theme', calmThemeForTab('ask'));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
