/**
 * AURA-WISDOM-05 -- the reading screen and Home's evening line (jsdom).
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/wisdom05ReadingJsdom.test.ts
 */
(process.env as Record<string, string | undefined>).NODE_ENV = 'test';
import { React, mount, act, click } from './jsdomReactHarness';
import { verifyClientSessionForTests } from './clientSessionTestSupport';
import { readingLibrary } from '../packages/wisdom-engine/src';
const { WisdomView, EveningReading, WISDOM_EXPLORE_CARD } = require('../apps/web/components/WisdomView');
const { ExploreView } = require('../apps/web/components/ExploreView');
const { eveningPassage, readWisdomChoice, saveWisdomChoice, clearWisdomChoice } = require('../apps/web/lib/wisdomChoice');
verifyClientSessionForTests();
const kept = new Map<string, string>();
const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); } };
Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 500)}` : ''}`);
}
const text = (s = 'body') => (document.querySelector(s)?.textContent ?? '').replace(/\s+/g, ' ').trim();
const button = (label: string | RegExp) => [...document.querySelectorAll('button')].find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? ''))) as HTMLButtonElement;
const $ = (s: string) => document.querySelector<HTMLElement>(s)!;
const settle = async (what: () => unknown) => { const end = performance.now() + 4000; while (!what() && performance.now() < end) await act(async () => { await new Promise((r) => setImmediate(r)); }); return Boolean(what()); };
const onTitle = () => settle(() => document.activeElement?.tagName === 'H1');

const library = readingLibrary()!;
const asked: { url: string; init?: RequestInit }[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ passages: library });
(global as any).fetch = async (url: string, init?: RequestInit) => { asked.push({ url: String(url), init }); return answer(); };
let backs = 0;
const props = (over: Record<string, unknown> = {}) => ({ account: 'reader', today: '2026-12-21', backLabel: 'Explore', onBack: () => { backs++; }, ...over });
const open = async (over: Record<string, unknown> = {}) => { const h = await mount(React.createElement(WisdomView, props(over))); await settle(() => !/Opening the passages/.test(text())); return h; };

(async () => {
  let h = await open();
  check('1. a first visit asks which tradition; none is preselected and nothing is shown before', /What would you like to read\?/.test(text()) && document.querySelectorAll('[data-tradition]').length === 2 && !document.querySelector('[data-tradition][aria-current]') && !document.querySelector('[data-passage], [data-quotation]'));
  check('2. it says that the choice stays on the device', /stays on this device and is removed when you sign out/.test(text()));
  await click($('[data-tradition="kural"]'));
  await onTitle();
  const kural = library.filter((p) => p.tradition === 'kural');
  check('3. then the chosen tradition alone, grouped by theme, every passage once', document.querySelectorAll('[data-passage]').length === kural.length && [...document.querySelectorAll('h2')].map((x) => x.textContent).includes('Gratitude') && !/Bhagavad Gita/.test(text()), text().slice(0, 200));
  check('4. focus is on the title', document.activeElement?.tagName === 'H1');
  check('5. the choice is kept on the device, the evening line off', JSON.stringify(readWisdomChoice('reader')) === '{"tradition":"kural","evening":false}' && readWisdomChoice('someone else') === null);
  check('6. no numbers, progress, streaks or scores', !/\d+ of \d+|%|progress|streak|completed|unread|\bread \d/i.test(text()));

  const p = library.find((x) => x.id === 'R-K18')!;
  await click($('[data-passage="R-K18"]'));
  await onTitle();
  check('7. a passage: title, reference, the translator\'s words and their name', text('h1') === p.title && text('article').includes(p.reference) && text('blockquote') === p.translation.text.replace(' / ', '') && /Translated by G\. U\. Pope \(1886\)/.test(text('figure')));
  const order = (text('article').indexOf(p.translation.text.split(' / ')[0]) < text('article').indexOf('In plain words')) && (text('article').indexOf('In plain words') < text('article').indexOf('Background'));
  check('8. then the meaning and the background, marked as Aura\'s and not part of the text', order && text('article').includes(p.meaning) && text('article').includes(p.context) && /Both written by Aura\. They are not part of the text\./.test(text('[data-aura-words]')));
  check('9. Aura\'s words never stand inside the quotation', [...document.querySelectorAll('[data-quotation]')].every((q) => !q.textContent!.includes(p.meaning.slice(0, 30))));
  const details = [...document.querySelectorAll('details')] as HTMLDetailsElement[];
  check('10. the second translation and the source are there, closed', details.map((d) => d.querySelector('summary')!.textContent).join() === 'Another translation,Source' && details.every((d) => !d.open) && details[0].textContent!.includes(p.second!.text) && /W\. H\. Allen, 1886, p\. 16\. Public domain\./.test(details[1].textContent!));
  check('11. it is marked as a draft, and asks nothing of the reader', /Draft for review/.test(text('[data-draft]')) && !document.querySelector('input, textarea, form') && !/\?/.test(text('article')) && !button(/done|complete|save|reflect/i));
  const next = library.filter((x) => x.tradition === 'kural')[kural.indexOf(p) + 1];
  await click(button('Next →'));
  await onTitle();
  check('12. Next goes to the following passage, Previous comes back', text('h1') === next.title);
  await click(button('← Previous'));
  await onTitle();
  check('13. the first passage has no Previous', text('h1') === p.title);
  await click($('[data-back-link]'));
  await settle(() => (document.activeElement as HTMLElement)?.dataset.passage === 'R-K18');
  check('14. back to the list, at the passage that was open', (document.activeElement as HTMLElement)?.dataset.passage === 'R-K18' && backs === 0);

  const toggle = () => $('[role="switch"]');
  check('15. the evening reading is off until it is turned on', toggle().getAttribute('aria-checked') === 'false' && toggle().getAttribute('aria-labelledby') === 'evening-reading');
  await click(toggle());
  check('16. turning it on is remembered', toggle().getAttribute('aria-checked') === 'true' && readWisdomChoice('reader')?.evening === true);
  await click(button('Choose another tradition'));
  await onTitle();
  check('17. changing shows which one is current', $('[data-tradition="kural"]').getAttribute('aria-current') === 'true');
  await click($('[data-back-link]'));
  await settle(() => document.querySelector('[data-passage]'));
  check('18. and can be left unchanged', readWisdomChoice('reader')?.tradition === 'kural');
  await click(button('Choose another tradition'));
  await click($('[data-tradition="gita"]'));
  await onTitle();
  check('19. the other tradition replaces it and keeps the evening setting', document.querySelectorAll('[data-passage]').length === library.filter((x) => x.tradition === 'gita').length && JSON.stringify(readWisdomChoice('reader')) === '{"tradition":"gita","evening":true}');
  await click($('[data-passage="G11"]'));
  check('20. a passage with one translation offers no second', !/Another translation/.test(text()) && document.querySelectorAll('blockquote span').length === 2);
  await click($('[data-back-link]'));
  await click($('[data-back-link]'));
  check('21. from the list, back leaves the screen', backs === 1);
  check('22. one request in all, and it says nothing about the reader', asked.length === 1 && asked[0].url === '/api/wisdom/passages' && !asked[0].init?.body && !/gita|kural/.test(JSON.stringify(asked)), asked);
  await h.unmount();

  // Home's evening line and what it opens.
  let opened = 0;
  const line = async (account: string) => mount(React.createElement(EveningReading, { account, onOpen: () => { opened++; } }));
  h = await line('reader');
  check('23. Home: one quiet line, naming only the tradition', document.querySelectorAll('button').length === 1 && text() === 'An evening reading from the Bhagavad Gita');
  await click($('[data-evening-reading]'));
  check('24. it opens on a tap, and asks the server nothing', opened === 1 && asked.length === 1);
  await h.unmount();
  saveWisdomChoice('quiet', { tradition: 'gita', evening: false });
  for (const account of ['quiet', 'new here']) { h = await line(account); check(`25. nothing at all for someone who did not ask for it (${account})`, text() === '' && !document.querySelector('button')); await h.unmount(); }
  h = await open({ startWithEvening: true, backLabel: 'Home' });
  const tonight = eveningPassage(library, 'gita', '2026-12-21')!;
  check('26. it opens this evening\'s passage directly', text('h1') === tonight.title && $('[data-back-link]').textContent === 'Home' && !button('Next →'));
  await click(button('All passages →'));
  await onTitle();
  check('27. from there to the whole library', document.querySelectorAll('[data-passage]').length > 5);
  await h.unmount();
  backs = 0;
  h = await open({ startWithEvening: true, backLabel: 'Home' });
  await click($('[data-back-link]'));
  check('28. or straight back to Home', backs === 1);
  await h.unmount();

  clearWisdomChoice('reader');
  check('29. signing out leaves nothing of it on the device', readWisdomChoice('reader') === null && ![...kept.keys()].some((k) => k.endsWith('_reader')));
  localStorage.setItem('aura_wisdom_choice_odd', '{"tradition":"other"}');
  check('30. an unknown stored value counts as no choice', readWisdomChoice('odd') === null);

  answer = () => Response.json({ error: 'Not found.' }, { status: 404 });
  h = await open();
  check('31. it could not be opened: said plainly, with a way to try again', /Couldn't open the passages\./.test(text('[role="alert"]')) && Boolean(button('Try again')));
  answer = () => Response.json({ passages: library });
  await click(button('Try again'));
  await settle(() => document.querySelector('[data-tradition]'));
  check('32. trying again opens it, and focus is not lost', Boolean(document.querySelector('[data-tradition]')) && document.activeElement !== document.body);
  await h.unmount();

  const explore = (over: Record<string, unknown>) => mount(React.createElement(ExploreView, { timezone: 'Asia/Kolkata', onOpenPanchang: () => undefined, onOpenMuhurtham: () => undefined, onOpenMuhurthamWithActivity: () => undefined, ...over }));
  let fromExplore = 0;
  h = await explore({ onOpenWisdom: () => { fromExplore++; }, wisdomCard: WISDOM_EXPLORE_CARD });
  await click(button(/^Wisdom/));
  check('33. Explore has one row for it', fromExplore === 1);
  await h.unmount();
  h = await explore({ onOpenWisdom: undefined, wisdomCard: null });
  check('34. and no trace of it where it is not available', !/Wisdom|Reading/.test(text()));
  await h.unmount();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('FAIL crashed', e); process.exit(1); });
