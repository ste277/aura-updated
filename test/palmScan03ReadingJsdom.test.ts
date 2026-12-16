/**
 * AURA-PALM-SCAN-03 -- the V1R reading in the real scanner component (jsdom + React 18), synthetic fixtures behind the
 * session seams: Photo -> Trace -> Review/Confirm -> Reading. Replaces the D6-I1 E1 reading test (palmD6I1ReadingJsdom).
 *   P   publication mode (the default): the frame first, then "Content not yet approved"; NO interpretation, no
 *       research text and no E1 text anywhere; not assessed / not covered still listed;
 *   S   research preview needs BOTH the explicit option (a box the user ticks before confirming) AND a development
 *       build: the option is not offered and not honoured outside development;
 *   V   research preview: the frame first, the three V1R sections in order (empty ones say so), every item is the
 *       pinned catalogue's own text (observation, tradition label and text, reflection, sources) with nothing
 *       app-authored, reflections are open questions, unavailable interpretations are listed apart from unassessed
 *       features, career and life direction are named as not covered;
 *   W   the reading exists only while the confirmation is valid (answer change, research-preview change, edit, new
 *       photo, Start over, pagehide, unmount); a re-confirmation gives a fresh reading;
 *   X   privacy spies (network, storage, cookie, console).
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/palmScan03ReadingJsdom.test.ts
 */
import { React, mount, click, flush, act } from './jsdomReactHarness';
import { makeHand, makePixels, makePng } from './palmG5I1Fixtures';

const { PalmImageInput, READING_SECTIONS, NOT_COVERED_AREAS, READING_NOT_APPROVED_TITLE } = require('../apps/web/components/palm-scan/PalmImageInput');
// V1R's own pinned content, for comparison only (tests may read V1R; the app has one bound consumer)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { pinned } = require('../packages/palm-reading-engine/v1r/src/packaged.mjs');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { READING_FRAME, NOT_ASSESSED, FEATURES } = require('../packages/palm-reading-engine/v1r/src/identity.mjs');
// E1's catalogue texts, only to prove none of them is shown (no E1 fallback)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { pinnedLibrary } = require('../packages/palm-reading-engine/e1/src/packaged.mjs');

let passed = 0;
const failures: string[] = [];
function check(label: string, cond: boolean, detail?: unknown) {
  if (cond) { passed++; console.log(`OK   ${label}`); } else { failures.push(label); console.log(`FAIL ${label}${detail === undefined ? '' : ` :: ${JSON.stringify(detail).slice(0, 300)}`}`); }
}
const privacy: string[] = [];
(global as any).fetch = () => { privacy.push('fetch'); return new Promise(() => {}); };
(window as any).fetch = (global as any).fetch;
(window.navigator as any).sendBeacon = () => { privacy.push('sendBeacon'); return true; };
for (const m of ['setItem', 'getItem', 'removeItem', 'clear'] as const) { const o = (window as any).Storage.prototype[m]; (window as any).Storage.prototype[m] = function (...a: unknown[]) { privacy.push(`storage.${m}`); return o.apply(this, a); }; }
{ const d = Object.getOwnPropertyDescriptor((window as any).Document.prototype, 'cookie')!; Object.defineProperty(document, 'cookie', { get() { privacy.push('cookie.get'); return d.get!.call(document); }, set(v) { privacy.push('cookie.set'); d.set!.call(document, v); } }); }
for (const level of ['log', 'info', 'debug', 'warn', 'error'] as const) {
  const orig = (console as any)[level].bind(console);
  (console as any)[level] = (...args: unknown[]) => { if (typeof args[0] === 'string' && /^(OK|FAIL) {1,3}|^\n?PALM-SCAN-03/.test(args[0])) return orig(...args); privacy.push(`console.${level}:${String(args[0]).slice(0, 100)}`); return orig(...args); };
}

const fakeCtx = () => ({ drawImage() {}, clearRect() {}, setTransform() {}, imageSmoothingQuality: 'low', getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: makePixels(w, h, 'textured'), width: w, height: h }) });
function createCanvas(w: number, h: number) { const c = document.createElement('canvas'); c.width = w; c.height = h; const ctx = fakeCtx(); (c as any).getContext = () => ctx; return c as any; }
(window as any).HTMLCanvasElement.prototype.getContext = function () { return fakeCtx(); };
const decode = async () => ({ width: 1600, height: 1200, source: {}, close() {} });
const deps = { detectorFactory: async () => ({ detect: () => [{ landmarks: makeHand(), handednessLabel: 'Left', handednessScore: 0.97 }], close() {} }), normalizeEnv: { createCanvas, decode }, yieldToUi: () => Promise.resolve() };
const pngFile = () => new File([Buffer.from(makePng(400, 300))], 'palm.png', { type: 'image/png' });
const STAGE = { left: 12, top: 200, width: 360, height: 480 };
const origRect = (window as any).HTMLElement.prototype.getBoundingClientRect;
(window as any).HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.getAttribute && this.getAttribute('data-testid') === 'palm-tracing-stage') return { ...STAGE, x: STAGE.left, y: STAGE.top, right: STAGE.left + STAGE.width, bottom: STAGE.top + STAGE.height, toJSON() {} };
  return origRect.call(this);
};
async function settle(n = 8) { for (let i = 0; i < n; i++) await flush(); }
const q = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-testid="${id}"]`);
async function choose(c: HTMLElement, file: File) {
  const input = c.querySelector<HTMLInputElement>('[data-testid="palm-file-input"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
}
function pointer(target: Element, type: string, x: number, y: number) {
  const e = new (window as any).MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(e, 'pointerId', { value: 1 }); Object.defineProperty(e, 'isPrimary', { value: true }); Object.defineProperty(e, 'pointerType', { value: 'touch' });
  target.dispatchEvent(e);
}
const press = async (c: HTMLElement, id: string) => { const el = q(c, id); if (!el) { check(`(control ${id} is present)`, false); return; } await click(el); await settle(3); };
const pick = async (c: HTMLElement, id: string) => { const el = q(c, id) as HTMLInputElement | null; if (!el) { check(`(control ${id} is present)`, false); return; } await act(async () => { el.click(); }); await settle(2); };

/** Trace the heart line, skip the head line, mark the life line not visible, review, answer, confirm, see the reading. */
async function journey(c: HTMLElement, opts: { traceHeart?: boolean; dominant?: string; researchPreview?: boolean; beforeConfirm?: () => void } = {}) {
  await press(c, 'palm-trace-button');
  const photo = q(c, 'palm-tracing-photo') as HTMLCanvasElement;
  const W = photo.width, H = photo.height;
  const s = Math.min(STAGE.width / W, STAGE.height / H);
  const O = { left: STAGE.left + (STAGE.width - W * s) / 2, top: STAGE.top + (STAGE.height - H * s) / 2, width: W * s, height: H * s };
  const tap = async (x: number, y: number) => { const st = q(c, 'palm-tracing-stage')!; const px = O.left + x * O.width, py = O.top + y * O.height; await act(async () => { pointer(st, 'pointerdown', px, py); pointer(st, 'pointerup', px, py); }); await settle(2); };
  if (opts.traceHeart !== false) { for (const [x, y] of [[0.67, 0.555], [0.6, 0.545], [0.52, 0.54], [0.44, 0.525]]) await tap(x, y); await press(c, 'palm-tracing-confirm'); }
  else await press(c, 'palm-tracing-skip');
  await press(c, 'palm-tracing-next'); await press(c, 'palm-tracing-skip');
  await press(c, 'palm-tracing-next'); await press(c, 'palm-tracing-cannot-see');
  await press(c, 'palm-review-open');
  await pick(c, 'palm-review-hand-left'); await pick(c, `palm-review-dominant-${opts.dominant ?? 'right'}`);
  if (q(c, 'palm-review-ack')) await pick(c, 'palm-review-ack');
  if (opts.researchPreview) await pick(c, 'palm-review-research-preview');
  opts.beforeConfirm?.();
  await press(c, 'palm-review-confirm');
  await press(c, 'palm-review-see-result');
}
const strip = (el: Element | null, label: string) => (el?.textContent ?? '').replace(label, '');
const records = new Map<string, any>([...pinned.library.records.entries()].map(([id, v]: [string, any]) => [id, v.record]));
const researchTexts = [...records.values()].flatMap((r: any) => [r.tradition.text, r.reflection, r.observation.text]);
const e1Texts = (() => { const l = pinnedLibrary(); return Object.values(l.byId).flatMap((r: any) => [r.userFacing.reading, r.userFacing.reflection]).filter((t: any) => typeof t === 'string' && t.length > 20); })();
const SECTION_TITLES = Object.fromEntries(Object.entries(pinned.library.sections));

async function run() {
  process.env.NODE_ENV = 'development';
  process.env.NEXT_PUBLIC_AURA_PALM_IMAGE_INPUT = 'g5-i1-dev';
  const h = await mount(React.createElement(PalmImageInput, { sessionDeps: deps, cameraEnv: { secureContext: true, getUserMedia: null } }));
  const c = h.container;
  check('C0. the app section headings equal the pinned V1R catalogue section titles, in order, and career / life direction are the not-covered areas', JSON.stringify(READING_SECTIONS.map((s: any) => [s.id, s.label])) === JSON.stringify(Object.entries(SECTION_TITLES)) && JSON.stringify(NOT_COVERED_AREAS.map((a: any) => a.id)) === JSON.stringify(['career', 'life-direction']));

  // ---------------------------------------------------------------- P: publication (default)
  await choose(c, pngFile());
  await journey(c);
  let reading = q(c, 'palm-reading');
  check('P1. after confirming, step 4 shows the reading view in publication mode by default (the research option was not ticked)', !!reading && reading.getAttribute('data-mode') === 'publication' && q(c, 'palm-scanner-steps')?.getAttribute('data-current') === '4');
  let frame = q(c, 'palm-reading-frame');
  check('P2. the disclaimer frame comes first: V1R\'s pinned frame', !!frame && reading!.firstElementChild === frame && frame.querySelector('p')!.textContent === READING_FRAME && /not a scientific assessment and not a prediction/.test(READING_FRAME));
  const blocked = q(c, 'palm-reading-not-approved');
  check('P3. publication mode shows "Content not yet approved" (V1R: empty register, nothing published)', !!blocked && blocked.querySelector('h4')?.textContent === READING_NOT_APPROVED_TITLE && blocked.getAttribute('data-v1r-code') === 'content-not-yet-approved' && q(c, 'palm-reading-dev-note')?.getAttribute('data-publication-approved') === 'false');
  check('P3b. the publication note does not describe research text (nothing is shown)', /Only approved content would appear here/.test(q(c, 'palm-reading-dev-note')?.textContent ?? '') && !/unreviewed research content/.test(q(c, 'palm-reading-dev-note')?.textContent ?? ''));
  const pubText = reading!.textContent ?? '';
  check('P4. no interpretation in publication mode: no item, no section, no research-catalogue text, no E1 text (no fallback of either kind)', reading!.querySelectorAll('[data-testid="palm-reading-item"]').length === 0 && reading!.querySelectorAll('[data-testid^="palm-reading-section-"]').length === 0 && researchTexts.every((t) => !pubText.includes(t)) && e1Texts.every((t: string) => !pubText.includes(t)));
  check('P5. publication mode still lists what was not assessed (V1R wording) and the two areas not covered', Array.from(q(c, 'palm-reading-not-assessed')!.querySelectorAll('li')).every((l) => l.textContent!.endsWith(NOT_ASSESSED[l.getAttribute('data-v1r-code')!])) && Array.from(q(c, 'palm-reading-not-covered')!.querySelectorAll('li')).map((l) => l.getAttribute('data-area')).join() === 'career,life-direction');

  // ---------------------------------------------------------------- S: research preview needs the option AND a development build
  await press(c, 'palm-scanner-restart');
  await choose(c, pngFile());
  await journey(c, { researchPreview: true, beforeConfirm: () => { process.env.NODE_ENV = 'production'; } });
  process.env.NODE_ENV = 'development';
  reading = q(c, 'palm-reading');
  check('S1. the option ticked but the build not development at confirmation: publication mode, still blocked (the app does not ask; V1R would refuse anyway)', !!reading && reading.getAttribute('data-mode') === 'publication' && !!q(c, 'palm-reading-not-approved'));
  await press(c, 'palm-scanner-restart');
  await choose(c, pngFile());
  await press(c, 'palm-trace-button');
  for (const id of ['palm-tracing-skip', 'palm-tracing-next', 'palm-tracing-skip', 'palm-tracing-next', 'palm-tracing-cannot-see']) await press(c, id);
  process.env.NODE_ENV = 'test';
  await press(c, 'palm-review-open');
  check('S2. outside a development build the research option is not even offered', !q(c, 'palm-review-research-preview'));
  process.env.NODE_ENV = 'development';
  await press(c, 'palm-scanner-restart');

  // ---------------------------------------------------------------- V: research preview
  await choose(c, pngFile());
  await journey(c, { researchPreview: true });
  reading = q(c, 'palm-reading');
  check('V1. with the option ticked in a development build, the reading is the research preview', !!reading && reading.getAttribute('data-mode') === 'research-preview' && q(c, 'palm-reading-dev-note')?.getAttribute('data-content-status') === 'UNAPPROVED_RESEARCH_CONTENT' && q(c, 'palm-reading-dev-note')?.getAttribute('data-publication-approved') === 'false' && !q(c, 'palm-reading-not-approved'));
  frame = q(c, 'palm-reading-frame');
  check('V2. the frame and development note come before every section and interpretation', !!frame && reading!.firstElementChild === frame && frame.querySelector('p')!.textContent === READING_FRAME && /unreviewed research content/.test(q(c, 'palm-reading-dev-note')!.textContent!));
  const sections = Array.from(reading!.querySelectorAll('section[data-testid^="palm-reading-section-"]'));
  check('V3. the three V1R sections, in order, with the catalogue titles', JSON.stringify(sections.map((s) => s.querySelector('h4')?.textContent)) === JSON.stringify(Object.values(SECTION_TITLES)));
  check('V4. every section is shown with items or explicitly empty (never silently empty)', sections.every((s) => { const n = s.querySelectorAll('[data-testid="palm-reading-item"]').length; const st = s.getAttribute('data-state'); return (st === 'shown' && n > 0) || (st === 'empty' && n === 0 && !!s.querySelector('[data-testid="palm-reading-section-empty"]')); }));
  const items = Array.from(reading!.querySelectorAll('[data-testid="palm-reading-item"]'));
  check('V5. the synthetic journey (heart traced, head skipped, life not visible) yields interpretations: the heart ending under How you care, the finger proportion under What you bring; How you think and work is empty', items.length > 0 && q(c, 'palm-reading-section-how-you-think-and-work')?.getAttribute('data-state') === 'empty' && items.every((i) => i.closest('section')!.getAttribute('data-testid') === `palm-reading-section-${records.get(i.getAttribute('data-record')!)!.section}`), items.map((i) => i.getAttribute('data-record')));
  const itemOk = (it: Element) => {
    const rec = records.get(it.getAttribute('data-record')!);
    if (!rec) return false;
    const ps = Array.from(it.querySelectorAll(':scope > p'));
    const obsLabel = rec.observation.source === 'your-photo' ? 'What we measured: ' : 'What you traced: ';
    const obs = ps.find((p) => p.textContent!.startsWith(obsLabel));
    const rd = ps.find((p) => p.textContent!.startsWith('What the tradition says: '));
    const rf = ps.find((p) => p.textContent!.startsWith('To reflect on: '));
    const tag = q(it as HTMLElement, 'palm-reading-item-tradition')?.textContent;
    const cond = q(it as HTMLElement, 'palm-reading-item-conditions');
    const extra = ps.filter((p) => ![obs, rd, rf].includes(p) && p.getAttribute('data-testid') !== 'palm-reading-item-tradition' && p !== cond);
    const srcs = Array.from(it.querySelectorAll('[data-testid="palm-reading-item-sources"] li')).map((l) => l.textContent);
    const want = rec.sources.map((s: any) => { const so = pinned.library.sources[s.sourceId]; return `${so.author}, ${so.title}, ${s.locator}`; });
    return !!obs && !!rd && !!rf && strip(obs, obsLabel) === rec.observation.text && strip(rd, 'What the tradition says: ') === rec.tradition.text && strip(rf, 'To reflect on: ') === rec.reflection
      && tag === `${rec.tradition.label} · tentative` && extra.length === 0 && JSON.stringify(srcs) === JSON.stringify(want) && it.getAttribute('data-content-status') === 'UNAPPROVED_RESEARCH_CONTENT'
      && (rec.conditions.length ? cond?.textContent === `Still under editorial review (${rec.conditions.join(', ')}).` : !cond);
  };
  check('V6. every item is the pinned catalogue text exactly (observation, tradition label and text, reflection, every source); the app adds only labels', items.every(itemOk), items.map((i) => i.getAttribute('data-record')));
  check('V7. every reflection is an open question (ends with "?", not a yes/no opener, no forecast)', items.every((i) => { const t = strip(q(i as HTMLElement, 'palm-reading-item-reflection'), 'To reflect on: '); return /\?$/.test(t) && /^(Where|When|What|How|Which|Who)\b/.test(t) && !/\bwill\b/.test(t); }));
  check('V8. the three approved reflection revisions are what the catalogue (and so the UI) uses', records.get('V1R-WE-FINGER-LONG').reflection === 'Where does close attention to detail serve you, and when do you choose to let it go?' && records.get('V1R-WE-FINGER-SHORT').reflection === 'When does seeing the big picture help you, and how do you make room for the details that matter?' && records.get('V1R-WE-HEART-BETWEEN').reflection === 'How do you show care when words are not enough, and how do the people close to you come to know it?' && ['V1R-WE-FINGER-LONG', 'V1R-WE-FINGER-SHORT'].every((id) => records.get(id).section === 'what-you-bring'));
  const na = Array.from(q(c, 'palm-reading-not-assessed')!.querySelectorAll('li'));
  const naOf = (f: string) => na.find((l) => l.getAttribute('data-feature') === f);
  check('V9. the skipped head line makes head slope and head/life start NOT ASSESSED with V1R\'s own wording; the read heart line is not listed', !!naOf('head-slope') && !!naOf('head-life-origin') && !naOf('heart-ending') && na.every((l) => l.getAttribute('data-v1r-code') !== 'no-supported-content' && l.textContent === `${FEATURES[l.getAttribute('data-feature')!].label}: ${NOT_ASSESSED[l.getAttribute('data-v1r-code')!]}`));
  check('V10. not covered: career and work, and life direction, each "Not covered in this version."', Array.from(q(c, 'palm-reading-not-covered')!.querySelectorAll('li')).map((l) => l.textContent).join('|') === 'Career and work: Not covered in this version.|Life direction: Not covered in this version.');
  check('V11. outside the frame and the source locators, the reading has no measured number, score or forecast vocabulary (only ordinal centuries such as "19th")', (() => { const clone = reading!.cloneNode(true) as HTMLElement; clone.querySelectorAll('[data-testid="palm-reading-item-sources"], [data-testid="palm-reading-frame"]').forEach((e) => e.remove()); const t = clone.textContent ?? ''; return !/\d+(?:\.\d+)?(?!\d*th\b)|score|percent|probab|predict|destin|\bwill (?:be|have|find|meet|marry)\b/i.test(t); })());
  check('V12. the confirmed features stay shown below the reading (unchanged record)', q(c, 'palm-scanner-result')?.getAttribute('data-lines') === 'heart:user-confirmed;head:unassessed/user-skipped;life:unassessed/user-cannot-see;upward:unassessed/not-requested');
  const firstItems = items.map((i) => i.getAttribute('data-record')).join();

  // ---------------------------------------------------------------- unavailable vs unassessed (a component-level fixture through the real view)
  {
    const { PalmReadingView } = require('../apps/web/components/palm-scan/PalmImageInput');
    const fake = { mode: 'research-preview', contentStatus: 'UNAPPROVED_RESEARCH_CONTENT', publicationApproved: false, tierCeiling: 'tentative', frame: READING_FRAME, emptyResult: 'no-supported-content', sections: [],
      notAssessed: [{ feature: 'head-life-origin', label: FEATURES['head-life-origin'].label, code: 'no-supported-content', wording: NOT_ASSESSED['no-supported-content'] }, { feature: 'heart-ending', label: FEATURES['heart-ending'].label, code: 'user-skipped', wording: NOT_ASSESSED['user-skipped'] }] };
    const hv = await mount(React.createElement(PalmReadingView, { reading: fake }));
    const un = Array.from(hv.container.querySelectorAll('[data-testid="palm-reading-unavailable-list"] li')).map((l) => l.getAttribute('data-feature'));
    const nas = Array.from(hv.container.querySelectorAll('[data-testid="palm-reading-not-assessed"] li')).map((l) => l.getAttribute('data-feature'));
    check('V13. an interpretation that is unavailable (read, but no record for that form) is listed apart from an unassessed feature', JSON.stringify(un) === '["head-life-origin"]' && JSON.stringify(nas) === '["heart-ending"]' && hv.container.querySelectorAll('[data-testid="palm-reading-section-empty"]').length === 3);
    await hv.unmount();
  }

  // ---------------------------------------------------------------- W: withdrawal and freshness
  await press(c, 'palm-result-edit');
  await pick(c, 'palm-review-research-preview');
  check('W1. un-ticking the research option after confirming withdraws the confirmation and the reading', !q(c, 'palm-reading') && !q(c, 'palm-review-see-result'));
  await pick(c, 'palm-review-research-preview');
  check('W2. ticking it again does NOT bring the old reading back (a fresh confirmation is required)', !q(c, 'palm-reading') && !q(c, 'palm-review-see-result') && !!q(c, 'palm-review-confirm'));
  await pick(c, 'palm-review-dominant-left');
  check('W3. changing a hand answer withdraws too (nothing to see until re-confirmed)', !q(c, 'palm-review-see-result'));
  await pick(c, 'palm-review-dominant-right');
  await press(c, 'palm-review-edit-heart');
  await press(c, 'palm-tracing-edit');
  await press(c, 'palm-tracing-skip');
  await press(c, 'palm-review-open');
  if (q(c, 'palm-review-ack')) await pick(c, 'palm-review-ack');
  await press(c, 'palm-review-confirm');
  await press(c, 'palm-review-see-result');
  const second = Array.from(c.querySelectorAll('[data-testid="palm-reading-item"]')).map((i) => i.getAttribute('data-record')).join();
  check('W4. a re-confirmation with the heart line skipped gives a FRESH reading of the new features (no stale heart item; heart ending now not assessed)', !!q(c, 'palm-reading') && second !== firstItems && !/HEART/.test(second) && !!Array.from(q(c, 'palm-reading-not-assessed')!.querySelectorAll('li')).find((l) => l.getAttribute('data-feature') === 'heart-ending'), { firstItems, second });
  await press(c, 'palm-scanner-restart');
  check('W5. Start over clears the reading with the photo', !q(c, 'palm-reading') && !q(c, 'palm-scanner-result') && !q(c, 'palm-preview-canvas'));
  await choose(c, pngFile());
  await journey(c, { researchPreview: true });
  check('W6. (setup) a new journey reaches a reading again', !!q(c, 'palm-reading'));
  await choose(c, pngFile());
  check('W7. choosing another photo withdraws the reading', !q(c, 'palm-reading') && !q(c, 'palm-tracing'));
  await journey(c, { researchPreview: true });
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  await settle();
  check('W8. leaving the page (pagehide) clears the reading', !q(c, 'palm-reading') && !q(c, 'palm-preview-canvas'));
  await choose(c, pngFile());
  await journey(c, { researchPreview: true });
  check('W9. (setup) reading shown before unmount', !!q(c, 'palm-reading'));
  await h.unmount();
  check('W10. unmount removes the reading', !c.querySelector('[data-testid="palm-reading"]'));
  check('X1. no network, storage, cookie or console use during the whole journey (both modes)', privacy.length === 0, privacy);
}

run().then(() => {
  console.log(`\nPALM-SCAN-03 reading (jsdom): ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}).catch((e) => { console.log(`FAIL (uncaught) ${e?.stack ?? e}`); process.exit(1); });
