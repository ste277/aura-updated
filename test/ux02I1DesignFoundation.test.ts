/**
 * AURA-UX-02-I1 -- design foundation regression test.
 *
 *  A. One authoritative token source: app/tokens.css. Every theme.ts
 *     `colors` literal equals its :root token, every token the shared
 *     primitives reference is defined in both scopes, and every var(--as-*)
 *     used in the app is defined (or carries a fallback).
 *  B. Calm theme (owner palette D-1) meets WCAG AA for text and 3:1 for
 *     focus/UI boundaries; the slate dock is readable.
 *  C. Shared primitives read theme tokens, not literals.
 *  D. Five-section navigation (Home, Plan, Ask Aura, Explore, You); Insights
 *     under You (D-2); every existing tab and deep link still resolves.
 *  E. Line icons, BottomSheet and LoadingBlock behave accessibly (jsdom).
 *
 * Run with:
 *   npx ts-node --project tsconfig.jsdom-tests.json test/ux02I1DesignFoundation.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, pressKey, click, flush } from './jsdomReactHarness';

const { renderToStaticMarkup } = require('../apps/web/node_modules/react-dom/server');
const theme = require('../apps/web/components/theme');
const { NavDock, NAV_SECTIONS, navSectionForTab } = require('../apps/web/components/NavDock');
const { Icon, ICON_NAMES } = require('../apps/web/components/Icon');
const { BottomSheet } = require('../apps/web/components/BottomSheet');
const { LoadingBlock } = require('../apps/web/components/Skeleton');
const { useThemeScope } = require('../apps/web/components/useThemeScope');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}

const WEB = 'apps/web';
const read = (p: string) => fs.readFileSync(path.join(WEB, p), 'utf8');
const css = read('app/tokens.css');

function scopeBlock(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no ${selector} block in tokens.css`);
  const body = css.slice(start, css.indexOf('\n}', start));
  const map = new Map<string, string>();
  for (const m of body.matchAll(/(--as-[a-z0-9-]+):\s*([^;]+);/g)) {
    if (map.has(m[1])) throw new Error(`${m[1]} defined twice in ${selector}`);
    map.set(m[1], m[2].trim());
  }
  return map;
}
const norm = (v: string) => v.toLowerCase().replace(/\s+/g, '');

// ============================================================
// A. One authoritative source
// ============================================================
const root = scopeBlock(':root');
const calm = scopeBlock("[data-as-theme='calm']");
check('A1 tokens.css has exactly one :root block and one calm block', (css.match(/^:root \{/gm) ?? []).length === 1 && (css.match(/^\[data-as-theme='calm'\] \{/gm) ?? []).length === 1);

const mismatches = Object.entries(theme.COLOR_TOKEN_VARS as Record<string, string>).filter(([key, name]) => !root.has(name) || norm(root.get(name)!) !== norm(theme.colors[key]));
check('A2 every theme.ts `colors` literal equals its tokens.css :root value (no conflicting duplicates)', mismatches.length === 0, mismatches.map(([k, n]) => [k, theme.colors[k], root.get(n)]));
check('A3 every `colors` key is mapped to a token', Object.keys(theme.colors).every((k) => k in theme.COLOR_TOKEN_VARS));

const tokenVarNames = Object.values(theme.tokens as Record<string, string>).map((v) => v.match(/^var\((--as-[a-z0-9-]+)\)$/)?.[1]);
check('A4 every `tokens` entry is a plain var(--as-*) reference', tokenVarNames.every(Boolean));
const missingRoot = tokenVarNames.filter((n) => !root.has(n!));
check('A5 every `tokens` reference is defined in :root', missingRoot.length === 0, missingRoot);
const brand = new Set(['--as-brand-ivory', '--as-brand-sage', '--as-brand-forest', '--as-brand-gold', '--as-brand-slate']);
const missingCalm = tokenVarNames.filter((n) => !brand.has(n!) && !calm.has(n!));
check('A6 every themed `tokens` reference is overridden in the calm scope', missingCalm.length === 0, missingCalm);
check('A7 the brand palette is the owner-approved D-1 set', norm(root.get('--as-brand-ivory')!) === '#f7f5ef' && norm(root.get('--as-brand-sage')!) === '#dce7dc' && norm(root.get('--as-brand-forest')!) === '#345547' && norm(root.get('--as-brand-gold')!) === '#c7a46b' && norm(root.get('--as-brand-slate')!) === '#303d48');

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(tsx?|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}
const appFiles = [...walk(path.join(WEB, 'app')), ...walk(path.join(WEB, 'components')), ...walk(path.join(WEB, 'lib'))];
const FONT_FACE_VARS = new Set(['--as-font-body-face', '--as-font-display-face', '--as-font-mono-face']);
const undefinedUses: string[] = [];
for (const file of appFiles) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/var\((--as-[a-z0-9-]+)(\s*,)?/g)) {
    if (root.has(m[1]) || FONT_FACE_VARS.has(m[1]) || m[2]) continue;
    undefinedUses.push(`${path.relative(WEB, file)}: ${m[1]}`);
  }
}
check('A8 every var(--as-*) used in the app is defined in tokens.css (or carries its own fallback)', undefinedUses.length === 0, undefinedUses);
// S1 (review): legacy screens keep their exact pre-UX-02 values. Pinned from origin/main 06d3ca29
// (tokens.css :root and the theme.ts literals the shared primitives used).
const LEGACY_PINNED: Record<string, string> = {
  '--as-bg': '#0b0f2e', '--as-surface': '#141a3d', '--as-surface-raised': '#1b2350', '--as-border': '#262c57',
  '--as-text': '#f5f1e6', '--as-text-muted': '#7c82ac', '--as-text-secondary': '#dbe7f4',
  '--as-text-strong': '#f8fafc', '--as-text-subtle': '#94a3b8', '--as-text-faint': '#aab7d2',
  '--as-panel-bg': 'linear-gradient(145deg, rgba(15, 23, 42, 0.96), rgba(13, 28, 62, 0.82))', '--as-panel-border': 'rgba(96, 165, 250, 0.18)',
  '--as-control-bg': 'rgba(15, 23, 42, 0.6)', '--as-back-bg': 'rgba(15, 23, 42, 0.75)', '--as-cell-bg': 'rgba(2, 6, 23, 0.4)', '--as-track-bg': 'rgba(2, 6, 23, 0.5)',
  '--as-scrim': 'rgba(2, 6, 23, 0.82)', '--as-neutral-soft': 'rgba(148, 163, 184, 0.12)', '--as-danger-outline': 'rgba(251, 107, 107, 0.35)',
  '--as-positive-border': 'rgba(74, 222, 128, 0.25)', '--as-neutral-border': 'rgba(148, 163, 184, 0.25)',
  '--as-abhijit': '#4ade80', '--as-rahu': '#fb6b6b', '--as-gulika': '#a78bfa', '--as-yama': '#fbbf24',
};
const drift = Object.entries(LEGACY_PINNED).filter(([name, value]) => norm(root.get(name) ?? '') !== norm(value));
check('A10 legacy (:root) values are exactly the pre-UX-02 ones (unmodernized screens look unchanged)', drift.length === 0, drift.map(([n, v]) => [n, v, root.get(n)]));
check('A11 the primitives\' text roles keep their legacy literals (primary #f8fafc, muted #94a3b8)', theme.colors.textPrimary === '#f8fafc' && theme.colors.textMuted === '#94a3b8' && theme.COLOR_TOKEN_VARS.textPrimary === '--as-text-strong' && theme.COLOR_TOKEN_VARS.textMuted === '--as-text-subtle');
check('A9 the browser theme-color matches the authoritative background', read('app/layout.tsx').includes(`themeColor: '${root.get('--as-bg')}'`));

// ============================================================
// B. Calm contrast (WCAG 2.2: 4.5:1 text, 3:1 non-text)
// ============================================================
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const hexOf = (scope: Map<string, string>, name: string) => {
  const v = scope.get(name) ?? root.get(name);
  if (!v || !/^#[0-9a-fA-F]{6}$/.test(v)) throw new Error(`${name} is not a 6-digit hex in this scope: ${v}`);
  return v;
};
const calmBackgrounds = ['--as-bg', '--as-surface', '--as-surface-raised', '--as-surface-selected', '--as-cell-bg'];
const calmText = ['--as-text', '--as-text-secondary', '--as-text-muted', '--as-text-faint', '--as-accent', '--as-positive', '--as-caution', '--as-danger', '--as-info', '--as-relationship', '--as-traditional'];
const lowText: string[] = [];
for (const fg of calmText) for (const bg of calmBackgrounds) {
  const r = ratio(hexOf(calm, fg), hexOf(calm, bg));
  if (r < 4.5) lowText.push(`${fg} on ${bg} = ${r.toFixed(2)}`);
}
check(`B1 calm text roles are >= 4.5:1 on every calm background (${calmText.length * calmBackgrounds.length} pairs)`, lowText.length === 0, lowText);
check('B2 calm on-accent text on the accent (primary button) is >= 4.5:1', ratio(hexOf(calm, '--as-on-accent'), hexOf(calm, '--as-accent')) >= 4.5);
check('B3 calm focus ring is >= 3:1 against the calm background and surfaces', ['--as-bg', '--as-surface', '--as-surface-raised'].every((bg) => ratio(hexOf(calm, '--as-border-focus'), hexOf(calm, bg)) >= 3));
check('B4 muted gold is decorative only: never a calm text token value', ![...calm.values()].some((v) => norm(v) === '#c7a46b'));
const dockBg = '#303d48';
check('B5 dock labels (inactive and current) are >= 4.5:1 on slate', ratio(hexOf(root, '--as-dock-ink'), dockBg) >= 4.5 && ratio(hexOf(root, '--as-dock-ink-active'), dockBg) >= 4.5);
check('B6 dock Ask Aura icon >= 4.5:1 on its sage disc; disc and gold indicator >= 3:1 on slate', ratio(hexOf(root, '--as-dock-ask-ink'), hexOf(root, '--as-dock-ask-bg')) >= 4.5 && ratio(hexOf(root, '--as-dock-ask-bg'), dockBg) >= 3 && ratio(hexOf(root, '--as-dock-indicator'), dockBg) >= 3);
check('B7 reduced motion: animations and transitions are suppressed under prefers-reduced-motion', /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0\.01ms !important[\s\S]*transition-duration: 0\.01ms !important/.test(css));
check('B8 keyboard focus is always visible (:focus-visible outline from the focus token)', /:focus-visible \{\s*outline: 2px solid var\(--as-border-focus\)/.test(css));

// ============================================================
// C. Shared primitives read tokens
// ============================================================
const ui = read('components/ui.tsx');
check('C1 ui.tsx no longer reads the literal `colors` palette', !/\bcolors\./.test(ui) && !/import \{[^}]*\bcolors\b/.test(ui));
const literals = (ui.match(/'#[0-9a-fA-F]{3,8}'|rgba\([^)]*\)/g) ?? []).filter((l) => !/^rgba\((0, 0, 0|255,\s*255,\s*255)/.test(l));
check('C2 ui.tsx has no colour literals other than neutral shadows/highlights', literals.length === 0, literals);
check('C5 the shared primitives never emit color-mix() (unsupported before iOS 16.2): tone/danger borders are tokens', !/withAlpha\(tokens\./.test(ui) && !ui.includes('color-mix') && /toneBorder\[tone\]/.test(ui) && /borderColor: tokens\.dangerOutline/.test(ui));
check('C3 withAlpha keeps legacy hex output byte-identical and mixes tokens', theme.withAlpha('#4ade80', 0x40) === '#4ade8040' && theme.withAlpha('var(--as-danger)', 0x59) === 'color-mix(in srgb, var(--as-danger) 35%, transparent)');
check('C4 theme.ts style objects read tokens (panel, card, cell, back button)', ['panelStyle', 'surfaceCardStyle', 'cellStyle', 'backButtonStyle'].every((k) => JSON.stringify(theme[k]).includes('var(--as-')));

// ============================================================
// D. Five-section navigation; Insights under You
// ============================================================
check('D1 the dock has exactly five sections in the agreed order', JSON.stringify(NAV_SECTIONS.map((s: any) => s.label)) === JSON.stringify(['Home', 'Plan', 'Ask Aura', 'Explore', 'You']));
const dockHtml = renderToStaticMarkup(React.createElement(NavDock, { current: 'you', onSelect: () => undefined }));
check('D2 the dock is a labelled navigation landmark with five buttons', /<nav[^>]*aria-label="Primary"/.test(dockHtml) && (dockHtml.match(/<button/g) ?? []).length === 5);
check('D3 only the current section carries aria-current="page"', (dockHtml.match(/aria-current="page"/g) ?? []).length === 1 && /aria-current="page"[^>]*data-nav-section="you"/.test(dockHtml));
check('D4 Insights is not a dock section and no emoji icons remain', !dockHtml.includes('Insights') && !/[\u{1F300}-\u{1FAFF}]/u.test(dockHtml));
check('D5 dock targets are at least 48 px tall and 56 px wide (>= 44 px WCAG 2.5.8)', /min-width:56px;min-height:48px/.test(dockHtml));

const page = read('app/page.tsx');
const validTabs = (page.match(/const VALID_TABS: AppTab\[\] = \(\[([^\]]+)\]/)?.[1] ?? '').match(/'([a-z]+)'/g)?.map((t) => t.slice(1, -1)) ?? [];
check('D6 every pre-existing tab is still a valid deep link (?tab=...), including insights', validTabs.length >= 15 && ['home', 'plan', 'ask', 'explore', 'you', 'insights', 'timeline', 'chart', 'activity', 'people', 'updates', 'panchang', 'muhurtham', 'palmistry'].every((t) => validTabs.includes(t)), validTabs);
check('D6b the retired Plan Ahead tab is gone, and an old ?tab=planner link opens Plan', !validTabs.includes('planner') && /const requested = asked === 'planner' \? 'plan' : asked;/.test(page) && !/ForwardPlannerView/.test(page));
const unmapped = [...validTabs, 'numerology'].filter((t) => navSectionForTab(t) === null);
check('D7 every tab maps to the dock section that owns it', unmapped.length === 0, unmapped);
check('D8b Insights opened from Home\'s shortcut keeps Home current', navSectionForTab('insights', 'you', 'home') === 'home');
check('D8 Insights, Birth Chart and Activity Log belong to You; Panchang family and Today\'s Rhythm to Explore; Updates to Home', navSectionForTab('insights') === 'you' && navSectionForTab('chart') === 'you' && navSectionForTab('activity') === 'you' && ['panchang', 'muhurtham', 'palmistry', 'numerology'].every((t) => navSectionForTab(t) === 'explore') && navSectionForTab('updates') === 'home' && navSectionForTab('timeline') === 'explore');
check('D9 People keeps the section it was opened from', navSectionForTab('people', 'home') === 'home' && navSectionForTab('people', 'plan') === 'plan' && navSectionForTab('people', 'you') === 'you');
check('D10 page.tsx renders NavDock (old six-slot NavButton dock removed)', /<NavDock current=\{navSectionForTab\(dockTab, peopleReturnTo, insightsReturnTo, reflectionsReturnTo === 'home' \? 'home' : 'you'\)\} onSelect=\{handleNavSelect\} \/>/.test(page) && !/NavButton/.test(page) && !page.includes('📊'));
check('D11 a dock selection stays behind the session fence and moves focus to the shown section\'s heading (rAF guarded for environments without it)', /const handleNavSelect = useCallback\(\(section: NavSection\) => \{\s*if \(!authFenceRef\.current\.usable\) return;\s*const open = \(\) => \{\s*openTab\(section\);\s*showSectionFromTop\(\);/.test(page) && /const openTab = useCallback[^\n]*\n\s*if \(!authFenceRef\.current\.usable\) return;/.test(page) && /region\.querySelector<HTMLElement>\('h1'\)/.test(page) && /typeof window\.requestAnimationFrame === 'function'/.test(page) && /ref=\{mainContentRef\} tabIndex=\{-1\}/.test(page));
check('D12 You opens Insights and back returns to You; from Home\'s shortcut back returns to Home', /onOpenInsights=\{\(\) => requestLeave\(\(\) => \{ setInsightsReturnTo\('you'\); setActiveTab\('insights'\); \}\)\}/.test(page) && /onInsightsClick=\{\(\) => requestLeave\(\(\) => \{ setInsightsReturnTo\('home'\); setActiveTab\('insights'\); \}\)\}/.test(page) && /<InsightsView\s+backLabel=\{insightsReturnTo === 'home' \? 'Home' : 'You'\}\s+onBack=\{\(\) => setActiveTab\(insightsReturnTo\)\}/.test(page));
const you = read('components/YouView.tsx');
check('D13 You shows an Insights row under "My Life" inside the session-locked region (re-baselined by AURA-UX-02 You)', /<SectionHeading id="you-my-life">My Life<\/SectionHeading>[\s\S]{0,2400}title="Insights"[\s\S]{0,80}onClick=\{onOpenInsights\}/.test(you) && you.indexOf('title="Insights"') < you.indexOf('id="you-my-preferences"') && you.indexOf('title="Insights"') > you.indexOf('<fieldset disabled={sessionLocked}') && you.indexOf('title="Insights"') < you.indexOf('</fieldset>'));
check('D14 Home\'s existing Insights shortcut still opens Insights', /onInsightsClick=\{\(\) => requestLeave\(\(\) => \{[^}]*setActiveTab\('insights'\); \}\)\}/.test(page));

// ============================================================
// E. Icons, BottomSheet, LoadingBlock
// ============================================================
const iconHtml = ICON_NAMES.map((name: string) => renderToStaticMarkup(React.createElement(Icon, { name })));
check(`E1 all ${ICON_NAMES.length} line icons render a decorative currentColor stroke path`, iconHtml.every((h: string) => /aria-hidden="true"/.test(h) && /stroke="currentColor"/.test(h) && /fill="none"/.test(h) && /<path d="M/.test(h)));
check('E2 a labelled icon is exposed as an image with that name', /role="img"[^>]*aria-label="Close"/.test(renderToStaticMarkup(React.createElement(Icon, { name: 'close', label: 'Close' }))));
check('E3 the icon set covers the five dock sections and the UX-02 surfaces', ['home', 'plan', 'ask', 'explore', 'you', 'insights', 'rhythm', 'reflection', 'journal', 'wisdom'].every((n) => ICON_NAMES.includes(n)));
const loadingHtml = renderToStaticMarkup(React.createElement(LoadingBlock, { label: 'Loading your day' }));
check('E4 LoadingBlock announces one polite status with its label; shapes are hidden from assistive tech', /role="status"[^>]*aria-live="polite"/.test(loadingHtml) && loadingHtml.includes('Loading your day') && (loadingHtml.match(/aria-hidden="true"[^>]*class="as-skeleton"/g) ?? []).length === 4);

async function sheetChecks() {
  (global as any).HTMLElement = (window as any).HTMLElement;
  let open = true;
  let closes = 0;
  const outside = document.createElement('button');
  outside.textContent = 'opener';
  document.body.appendChild(outside);
  outside.focus();
  const render = () => React.createElement(BottomSheet, { isOpen: open, onClose: () => { closes += 1; }, title: 'How are you feeling?', description: 'A short check-in', children: React.createElement('button', { type: 'button' }, 'Inside') });
  const harness = await mount(render());
  await new Promise((r) => setTimeout(r, 5));
  await flush();
  const dialog = document.querySelector('[role="dialog"]') as HTMLElement | null;
  check('E5 BottomSheet renders a modal dialog named by its title and described by its description', !!dialog && dialog.getAttribute('aria-modal') === 'true' && document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent === 'How are you feeling?' && document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent === 'A short check-in');
  check('E6 focus moves into the sheet (its Close control) and body scroll is locked', document.activeElement?.getAttribute('aria-label') === 'Close' && document.body.style.overflow === 'hidden');
  await pressKey(window, 'Escape');
  check('E7 Escape asks the sheet to close', closes === 1);
  await click(document.querySelector('[data-bottom-sheet-scrim]')!);
  check('E8 tapping the scrim closes; tapping inside does not', closes === 2 && (await (async () => { await click(dialog!); return closes === 2; })()));
  open = false;
  await harness.rerender(render());
  await flush();
  await new Promise((r) => setTimeout(r, 5));
  check('E9 closing removes the sheet, restores scroll and returns focus to the opener', !document.querySelector('[role="dialog"]') && document.body.style.overflow !== 'hidden' && document.activeElement === outside);
}

async function scopeChecks() {
  const html = document.documentElement;
  html.removeAttribute('data-as-theme');
  function Screen({ scope }: { scope: 'calm' | 'legacy' }) { useThemeScope(scope); return React.createElement('div', null, scope); }
  const harness = await mount(React.createElement(Screen, { scope: 'calm' }));
  check('E10 a calm screen sets the theme scope on <html>, so portalled sheets/modals inherit it', html.getAttribute('data-as-theme') === 'calm');
  await harness.rerender(React.createElement(Screen, { scope: 'legacy' }));
  check('E11 switching the screen to legacy removes the scope (the :root tokens apply)', !html.hasAttribute('data-as-theme'));
  await harness.rerender(React.createElement(Screen, { scope: 'calm' }));
  await harness.unmount();
  check('E12 leaving a calm screen restores the previous (legacy) scope', !html.hasAttribute('data-as-theme'));
}

sheetChecks()
  .then(scopeChecks)
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    if (failed > 0) process.exit(1);
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
