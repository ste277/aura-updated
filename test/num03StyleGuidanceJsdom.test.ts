/**
 * Personal Style Guidance -- mounted-component tests (jsdom + React 18):
 * Explore panel inside NumerologyView, the Home line (dismiss today /
 * persistent hide / restore), the shared three-block renderer, the review
 * gate, privacy and banned language.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/num03StyleGuidanceJsdom.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, typeInto, act } from './jsdomReactHarness';

const { NumerologyView } = require('../apps/web/components/NumerologyView');
const { StyleDailyLine } = require('../apps/web/components/StyleDailyLine');
const { StyleColourPanel } = require('../apps/web/components/StyleColourPanel');
const { StyleGuidanceBlocks } = require('../apps/web/components/StyleGuidanceBlocks');
const { buildStyleGuidance, STYLE_REVIEW } = require('../packages/numerology/src');

let passed = 0;
let failed = 0;
function check(label: string, condition: boolean): void {
  if (condition) {
    passed++;
    console.log(`OK   ${label}`);
  } else {
    failed++;
    console.log(`FAIL ${label}`);
  }
}

// The shared harness exposes window/document only; components use the global
// localStorage like a browser does, so expose jsdom's own storage here.
(global as any).localStorage = window.localStorage;

const fetchCalls: unknown[] = [];
(global as any).fetch = (...a: unknown[]) => {
  fetchCalls.push(a);
  return new Promise(() => {});
};
const text = (c: HTMLElement) => c.textContent ?? '';
const byId = (c: HTMLElement, id: string) => c.querySelector(`#${id}`) as HTMLInputElement & HTMLSelectElement;
const BANNED = /\b(you (should|must) wear|best colou?r|your colou?r|your stone|lucky|unlucky|auspicious|inauspicious|favou?rable|brings|attracts|boosts|success|protects|remed(y|ies)|dosha|guarantee[sd]?|avoid|never wear|harmful|heal|buy|shop|price|strongest|wins|overrides|next the skin)\b/i;
const NOW = () => new Date(Date.UTC(2026, 8, 13, 20, 0)); // 14 Sep 2026 in Asia/Kolkata

async function setEnv(v: string | undefined) {
  (process.env as Record<string, string | undefined>).NODE_ENV = v;
}

async function run() {
  // ============================================================
  // A. Explore panel inside NumerologyView (gate open in non-production)
  // ============================================================
  {
    const m = await mount(React.createElement(NumerologyView, { onBack: () => {}, timezone: 'Asia/Kolkata', now: NOW, userId: 'u1' }));
    await typeInto(byId(m.container, 'num-birth-day'), '24');
    await act(async () => {
      const s = byId(m.container, 'num-birth-month');
      s.value = '5';
      s.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await typeInto(byId(m.container, 'num-birth-year'), '1988');
    await act(async () => {
      m.container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    const panel = m.container.querySelector('section[aria-labelledby="num-style"]') as HTMLElement | null;
    check('A1. "Colour in tradition" panel shown after results (gate open)', !!panel && /Colour in tradition/.test(text(panel)));
    const rows = Array.from(panel!.querySelectorAll('[data-style-row]')).map((e) => e.getAttribute('data-style-row'));
    check('A2. Explore shows A1 + A2 only (no weekday row)', JSON.stringify(rows) === JSON.stringify(['NUM_STYLE_CHEIRO_PRINCIPAL_COLOUR_V2', 'NUM_STYLE_INDIAN_TABLE_GARMENT_V2']));
    check('A3. rows carry source ids', panel!.querySelector('[data-style-row="NUM_STYLE_CHEIRO_PRINCIPAL_COLOUR_V2"]')?.getAttribute('data-source-ids') === 'SR-13');
    check('A4. Cheiro 6 blues + Indian table Venus variegated, different colours, Aura does not choose', /shades of blue/.test(text(panel!)) && /linked with Venus/.test(text(panel!)) && /These rows name different colours\. Aura doesn’t choose between traditions\./.test(text(panel!)));
    check('A5. based on birth number 6; destiny/name not used', /Based on your birth date \(birth number 6\)\./.test(text(panel!)) && /Not used: destiny number, name number/.test(text(panel!)));
    check('A6. no practical block on Explore', !panel!.querySelector('section[aria-label="Practical dress notes"]'));
    const toggle = Array.from(panel!.querySelectorAll('button')).find((b) => /Learn how traditions differ/.test(b.textContent ?? ''))!;
    check('A7. education collapsed by default', toggle.getAttribute('aria-expanded') === 'false' && !/Stones in tradition/.test(text(panel!)));
    await click(toggle);
    check('A8. education: 7 weekday lords (Thursday gap stated) + gemstone education with practitioner caveat', panel!.querySelectorAll('li').length >= 7 + 2 && /Thursday \(Guruvara\) is named for Jupiter\. The Phaladeepika gives no garment colour for it\./.test(text(panel!)) && /Some Jyotiṣa practitioners recommend considering the full birth chart before choosing a gemstone\. Aura does not recommend personalised gemstones\./.test(text(panel!)));
    const note = panel!.querySelector('[data-civil-midnight-note]');
    check('A8b. R10: civil-midnight explanation is visible text in Explore (no tooltip needed)', !!note && /Weekday by calendar date \(midnight to midnight\)\. The Panchang vāra traditionally begins at sunrise, so before sunrise it may differ\./.test(note.textContent ?? '') && !note.hasAttribute('title') && !note.closest('[title]'));
    check('A8c. education stones card lists no stone names', !/ruby|pearl|sapphire|emerald|diamond|topaz|amethyst|coral/i.test(text(panel!)));
    check('A9. no banned language in the panel', !BANNED.test(text(panel!)));
    check('A10. NUM-03 calculation traces unaffected (panel adds no data-method-id or <details>)', !panel!.querySelector('[data-method-id]') && !panel!.querySelector('details'));
    check('A11. no network', fetchCalls.length === 0);
    await m.unmount();
  }
  {
    await setEnv('production');
    STYLE_REVIEW.status = 'PENDING'; // simulate a closed gate (the shipped gate is APPROVED since ACTIVATION-01)
    const m = await mount(React.createElement(StyleColourPanel, { birthDate: { year: 1988, month: 5, day: 24 }, today: { year: 2026, month: 9, day: 14 } }));
    check('A12. gate closed (production + PENDING): panel renders nothing', m.container.innerHTML === '');
    await m.unmount();
    STYLE_REVIEW.status = 'APPROVED';
    const open = await mount(React.createElement(StyleColourPanel, { birthDate: { year: 1988, month: 5, day: 24 }, today: { year: 2026, month: 9, day: 14 } }));
    check('A12b. production + APPROVED (shipped gate): panel renders the reviewed rows', /Colour in tradition/.test(open.container.textContent ?? '') && !!open.container.querySelector('[data-style-id]'));
    await open.unmount();
    await setEnv(undefined);
  }
  {
    // D3: birth numbers 4 and 7 show the Rahu/Ketu link with an explicit gap (as the Numerology reading names them).
    for (const [day, planet] of [[4, 'Rahu'], [7, 'Ketu']] as const) {
      const m = await mount(React.createElement(StyleColourPanel, { birthDate: { year: 1990, month: 1, day }, today: { year: 2026, month: 9, day: 14 } }));
      const t = text(m.container);
      check(`A13. birth number ${day}: ${planet} link + gap; "Only one row here names a colour."`, t.includes(`In the Indian planet table, ${day} is linked with ${planet}. Aura doesn’t show a garment colour for ${planet}.`) && /Only one row here names a colour\. Aura doesn’t choose between traditions\./.test(t) && !/old garment|smoky/i.test(t));
      await m.unmount();
    }
  }

  // ============================================================
  // B. Home line: dismiss today, persistent hide, restore
  // ============================================================
  localStorage.clear();
  {
    // 2026-12-07 is a Monday (Somavara).
    const m = await mount(React.createElement(StyleDailyLine, { userId: 'u1', localDate: '2026-12-07' }));
    check('B1. Monday line shown with Tradition tag', /Monday is Somavara, named for the Moon; the Phaladeepika gives the Moon a white garment\./.test(text(m.container)) && /Tradition/.test(text(m.container)));
    check('B2. line is text only: no link, image or icon; two small controls', m.container.querySelectorAll('a, img, svg').length === 0 && m.container.querySelectorAll('button').length === 2);
    check('B2b. persistent hide discloses it applies to this device only', /Don’t show on this device/.test(text(m.container)));
    await click(m.container.querySelector('button[aria-label="Hide this line for today"]')!);
    check('B3. dismiss for today hides immediately and stores only the date', m.container.innerHTML === '' && localStorage.getItem('aura_style_line_dismissed_date_u1') === '2026-12-07');
    await m.unmount();
    const again = await mount(React.createElement(StyleDailyLine, { userId: 'u1', localDate: '2026-12-07' }));
    check('B4. stays dismissed for the rest of that local day', again.container.innerHTML === '');
    await again.unmount();
    const next = await mount(React.createElement(StyleDailyLine, { userId: 'u1', localDate: '2026-12-08' }));
    check('B5. returns the next local day (Tuesday, Mars red)', /Tuesday is Mangalavara/.test(text(next.container)));
    const dontShow = Array.from(next.container.querySelectorAll('button')).find((b) => /Don’t show/.test(b.textContent ?? ''))!;
    await click(dontShow);
    check('B6. "Don’t show" hides persistently', next.container.innerHTML === '' && localStorage.getItem('aura_style_line_hidden_u1') === '1');
    await next.unmount();
    const later = await mount(React.createElement(StyleDailyLine, { userId: 'u1', localDate: '2026-12-12' }));
    check('B7. still hidden on a later day', later.container.innerHTML === '');
    await later.unmount();
    const otherUser = await mount(React.createElement(StyleDailyLine, { userId: 'u2', localDate: '2026-12-12' }));
    check('B8. per-user: another user on the same device still sees it', /Saturday is Shanivara/.test(text(otherUser.container)));
    await otherUser.unmount();
    // Restore from the Explore panel.
    const panel = await mount(React.createElement(StyleColourPanel, { birthDate: { year: 1988, month: 5, day: 24 }, today: { year: 2026, month: 12, day: 12 }, userId: 'u1' }));
    const restore = Array.from(panel.container.querySelectorAll('button')).find((b) => /Show it again on Home/.test(b.textContent ?? ''));
    check('B9. Explore offers "Show it again on Home" while hidden', !!restore);
    check('B9b. Explore discloses the hide is per device and not synced', /hidden on this device/.test(text(panel.container)) && /isn’t synced/.test(text(panel.container)));
    await click(restore!);
    check('B10. restore clears the persistent hide', localStorage.getItem('aura_style_line_hidden_u1') === null && !/Show it again on Home/.test(text(panel.container)));
    await panel.unmount();
    const back = await mount(React.createElement(StyleDailyLine, { userId: 'u1', localDate: '2026-12-12' }));
    check('B11. line shows again after restore', /Saturday is Shanivara/.test(text(back.container)));
    await back.unmount();
  }
  {
    const thu = await mount(React.createElement(StyleDailyLine, { userId: 'u3', localDate: '2026-12-03' }));
    check('B12. Thursday: no line (no sourced garment colour)', thu.container.innerHTML === '');
    await thu.unmount();
    const noUser = await mount(React.createElement(StyleDailyLine, { localDate: '2026-12-07' }));
    check('B13. no userId: no line', noUser.container.innerHTML === '');
    await noUser.unmount();
    const bad = await mount(React.createElement(StyleDailyLine, { userId: 'u3', localDate: 'not-a-date' }));
    check('B14. invalid local date: no line (never a fallback date)', bad.container.innerHTML === '');
    await bad.unmount();
    await setEnv('production');
    STYLE_REVIEW.status = 'PENDING'; // simulate a closed gate
    const gated = await mount(React.createElement(StyleDailyLine, { userId: 'u3', localDate: '2026-12-07' }));
    check('B15. gate closed: no line', gated.container.innerHTML === '');
    await gated.unmount();
    STYLE_REVIEW.status = 'APPROVED';
    const openLine = await mount(React.createElement(StyleDailyLine, { userId: 'u3', localDate: '2026-12-07' }));
    check('B15b. production + APPROVED (shipped gate): the Home line renders', (openLine.container.textContent ?? '').length > 0);
    await openLine.unmount();
    await setEnv(undefined);
  }
  {
    const card = fs.readFileSync(path.join(__dirname, '../apps/web/components/DailyBriefingCard.tsx'), 'utf8');
    const expandedStart = card.indexOf('<BriefingSection label="Daily Theme"');
    const linePos = card.indexOf('<StyleDailyLine');
    check('B16. Home line lives inside the expanded Daily Briefing only (after Be Mindful), never a separate card', linePos > expandedStart && linePos > card.indexOf('label="Be Mindful"') && (card.match(/<StyleDailyLine/g) ?? []).length === 1);
    check('B17. Home line uses the briefing’s own localDate (no extra clock or fetch)', /<StyleDailyLine userId=\{userId\} localDate=\{b\.localDate\} \/>/.test(card));
    const lineSrc = fs.readFileSync(path.join(__dirname, '../apps/web/components/StyleDailyLine.tsx'), 'utf8');
    check('B18. Home line source: no fetch, analytics or push', !/\bfetch\(|trackEvent|Notification|sendBeacon/.test(lineSrc));
  }

  // ============================================================
  // C. Shared three-block renderer (used by Ask Aura card)
  // ============================================================
  {
    const g = buildStyleGuidance({ birthDate: { year: 1988, month: 5, day: 24 }, today: { year: 2026, month: 12, day: 1 }, varaName: 'Guruvara', targetLabel: 'Thursday 3 December', occasion: 'INTERVIEW' });
    const m = await mount(React.createElement(StyleGuidanceBlocks, { guidance: g }));
    const order = Array.from(m.container.querySelectorAll('section')).map((s) => s.getAttribute('aria-label'));
    check('C1. blocks always in order: traditions, based on, practical', JSON.stringify(order) === JSON.stringify(['What traditions associate', 'What was used', 'Practical dress notes']));
    check('C2. practical heading says general practice, not tradition; closing line present', /Practical dress notes — general practice, not tradition/.test(text(m.container)) && /Your own comfort, culture and the event’s expectations come first\./.test(text(m.container)));
    check('C3. occasion note and civil-midnight note', /No tradition here links colour to how the interview goes\./.test(text(m.container)) && /midnight to midnight/.test(text(m.container)));
    check('C4. no banned language', !BANNED.test(text(m.container)));
    await m.unmount();
  }
  {
    const view = fs.readFileSync(path.join(__dirname, '../apps/web/components/AskAuraView.tsx'), 'utf8');
    check('C5. Ask Aura renders STYLE_GUIDANCE through the shared blocks (no actions)', /card\.type === 'STYLE_GUIDANCE'/.test(view) && /<StyleGuidanceBlocks guidance=\{guidance\} \/>/.test(view));
  }

  check('Z. no network across all mounts', fetchCalls.length === 0);
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('STYLE GUIDANCE JSDOM: FAILURES');
    process.exit(1);
  }
  console.log('ALL STYLE GUIDANCE JSDOM CHECKS PASSED');
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
