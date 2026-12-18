/**
 * AURA-UX-02-I2 -- contextual Home (calm theme, time-of-day order) and the
 * move of "Your rhythm this week" to You -> My Rhythm.
 *
 *  A. homeDaypart follows the greeting's boundaries in the user's timezone.
 *  B. Home renders its sections in the documented order for each daypart;
 *     nothing is removed (every section is still rendered in every daypart).
 *  C. Home is on the calm theme, and every component Home renders reads
 *     theme tokens (no hard-coded legacy colours outside the tone logic).
 *  D. My Rhythm: reachable from You, same card/data/refresh, same session-only
 *     dismissal; Home no longer renders or filters rhythm suggestions.
 *  E. Clutter: the unavailable briefing is hidden on Home only; Day Builder
 *     shows one idea with "More ideas" for the rest of the same set.
 *
 * Run with:
 *   npx ts-node --project tsconfig.jsdom-tests.json test/ux02I2ContextualHome.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { React, mount, click, flush } from './jsdomReactHarness';

const { homeDaypart, HOME_SECTION_ORDER } = require('../apps/web/lib/homeLayout');
const { calmThemeForTab, CALM_THEME_TABS } = require('../apps/web/lib/uxThemeScope');
const { navSectionForTab } = require('../apps/web/components/NavDock');
const { toneToken, accentBorder } = require('../apps/web/components/theme');

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) passed += 1;
  else failed += 1;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${name}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
}
const WEB = path.join(__dirname, '../apps/web');
const read = (p: string) => fs.readFileSync(path.join(WEB, p), 'utf8');

// ============================================================
// A. Daypart
// ============================================================
const at = (iso: string) => new Date(iso);
check('A1 Kolkata 11:59 is morning, 12:00 afternoon, 16:59 afternoon, 17:00 evening, 00:30 morning', [
  homeDaypart(at('2026-12-21T06:29:00Z'), 'Asia/Kolkata') === 'morning',
  homeDaypart(at('2026-12-21T06:30:00Z'), 'Asia/Kolkata') === 'afternoon',
  homeDaypart(at('2026-12-21T11:29:00Z'), 'Asia/Kolkata') === 'afternoon',
  homeDaypart(at('2026-12-21T11:30:00Z'), 'Asia/Kolkata') === 'evening',
  homeDaypart(at('2026-12-20T19:00:00Z'), 'Asia/Kolkata') === 'morning',
].every(Boolean));
check('A2 the daypart uses the user\'s timezone, not the device clock (same instant: Kolkata evening, New York morning)', homeDaypart(at('2026-12-21T13:00:00Z'), 'Asia/Kolkata') === 'evening' && homeDaypart(at('2026-12-21T13:00:00Z'), 'America/New_York') === 'morning');
const home = read('components/HomeDashboard.tsx');
const greetingBody = home.slice(home.indexOf('export function greeting('), home.indexOf('export function greeting(') + 300);
check('A3 the daypart boundaries match Home\'s greeting (17 / 12)', /hour >= 17\) return 'Good Evening'/.test(greetingBody) && /hour >= 12\) return 'Good Afternoon'/.test(greetingBody) && /hour >= 17\) return 'evening'/.test(read('lib/homeLayout.ts')) && /hour >= 12\) return 'afternoon'/.test(read('lib/homeLayout.ts')));

// ============================================================
// B. Section order per daypart
// ============================================================
const retStart = home.indexOf('      {rightNowSection}');
const retBlock = home.slice(retStart, home.indexOf('    </div>\n  );\n}', retStart));
const lines = retBlock.split('\n').map((l) => l.trim()).filter(Boolean);
function orderFor(part: string): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const m = line.match(/^\{(?:daypart (===|!==) '(\w+)' && )?(\w+)Section\}$/);
    if (!m) continue;
    const [, op, value, name] = m;
    if (!op || (op === '===' ? part === value : part !== value)) out.push(name);
  }
  return out;
}
for (const part of ['morning', 'afternoon', 'evening']) {
  const order = orderFor(part);
  check(`B1 ${part}: Home renders ${HOME_SECTION_ORDER[part].join(' > ')}`, JSON.stringify(order) === JSON.stringify(HOME_SECTION_ORDER[part]), order);
  check(`B2 ${part}: every section is rendered exactly once (nothing hidden by time of day)`, new Set(order).size === 7 && order.length === 7);
}
check('B3 Right Now leads in every daypart; morning puts Plan my day before Your day; evening brings Daily Reflection to second', ['morning', 'afternoon', 'evening'].every((p) => HOME_SECTION_ORDER[p][0] === 'rightNow') && HOME_SECTION_ORDER.morning.indexOf('planDay') < HOME_SECTION_ORDER.morning.indexOf('yourDay') && HOME_SECTION_ORDER.evening[1] === 'reflection');
check('B4 the page header (greeting + Updates) stays first, before the ordered sections', home.indexOf('<PageHeader\n        title={<>{greeting(') < retStart && /title=\{<>\{greeting\(new Date\(\), effectiveTimezone\)\}, \{userName\}<\/>\}/.test(home));
check('B5 the sections keep their existing content: Ask Aura input, Plan my day, timeline, people, reflection', /const askSection = \([\s\S]*id="home-ask-aura-input"/.test(home) && /const planDaySection = \([\s\S]*onClick=\{onPlanDay\}/.test(home) && /const yourDaySection = \([\s\S]*<HomeTimeline/.test(home) && /const peopleSection = \([\s\S]*<MyPeopleHomeCard/.test(home) && /const reflectionSection = \([\s\S]*<SectionHeader label="Daily Reflection" \/>/.test(home));

// ============================================================
// C. Calm theme on Home, tokens everywhere Home renders
// ============================================================
check('C1 only Home is on the calm theme in this stage', calmThemeForTab('home') && [...CALM_THEME_TABS].length === 1 && !calmThemeForTab('plan') && !calmThemeForTab('you'));
const page = read('app/page.tsx');
check('C2 page.tsx applies the scope on <html> for the active tab, signed in only', /useThemeScope\(user && calmThemeForTab\(activeTab\) \? 'calm' : 'legacy'\);/.test(page));
const HOME_COMPONENTS = ['HomeDashboard', 'HomeTimeline', 'DailyBriefingCard', 'DayBuilderCard', 'RecompositionCard', 'PersonalizationPromptCard', 'HomeQuickCapture', 'MyPeopleHomeCard', 'PlanOverlapConflictPanel', 'StyleDailyLine', 'WeeklyPlanReviewModal'];
const legacyUse: string[] = [];
for (const name of HOME_COMPONENTS) {
  const src = read(`components/${name}.tsx`);
  if (/(?<![\w.])colors\.[a-zA-Z]+|theme\.colors\./.test(src)) legacyUse.push(`${name}: colors.*`);
  for (const m of src.matchAll(/'#[0-9a-fA-F]{3,8}'|rgba\([^)]*\)/g)) {
    const lineStart = src.lastIndexOf('\n', m.index!) + 1;
    const line = src.slice(lineStart, src.indexOf('\n', m.index!));
    const toneLogic = name === 'HomeDashboard' && /UNAVAILABLE_TONE_COLOR = |label: '[^']+', pill: |hexColor === |color: score >= 5 \?|^\s*color: '#(fb6b6b|38bdf8)',$/.test(line);
    const neutralShadow = /boxShadow|rgba\((0, 0, 0|255, ?255, ?255)/.test(line);
    if (!toneLogic && !neutralShadow) legacyUse.push(`${name}: ${m[0]}`);
  }
}
check(`C3 the ${HOME_COMPONENTS.length} components Home renders use theme tokens only (tone hex values remain logic, rendered via toneToken)`, legacyUse.length === 0, legacyUse);
check('C4 Right Now renders its tone through toneToken (accent, ring, remaining time)', (home.match(/toneToken\(tone\.color\)/g) ?? []).length === 3 && /toneToStatusTone\(tone\.color\)/.test(home));
check('C5 toneToken maps the legacy semantic hex values to theme tokens and leaves others alone', toneToken('#4ade80') === 'var(--as-positive)' && toneToken('#FB6B6B') === 'var(--as-danger)' && toneToken('#94a3b8') === 'var(--as-text-subtle)' && toneToken('#123456') === '#123456');
check('C6 accent borders never use color-mix(): hex keeps #rrggbbaa, tokens use their -border token', accentBorder('#4ade80', 0x45) === '#4ade8045' && accentBorder('var(--as-danger)', 0x45) === 'var(--as-danger-border)' && accentBorder('var(--as-brand-gold)', 0x45) === 'var(--as-card-border)');
check('C7 SVG ring colours are set through style (theme variables are not reliable in SVG attributes)', /style=\{\{ stroke: tokens\.neutralSoft \}\}/.test(home) && /style=\{\{ stroke: color \}\}/.test(home) && !/stroke=\{color\}/.test(home));
const css = fs.readFileSync(path.join(WEB, 'app/tokens.css'), 'utf8');
const calmBlock = css.slice(css.indexOf("[data-as-theme='calm'] {"), css.indexOf('\n}', css.indexOf("[data-as-theme='calm'] {")));
const calmVar = (n: string) => calmBlock.match(new RegExp(`${n}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
function lum(hex: string) { const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
check('C8 calm amber notice text is >= 4.5:1 on the calm background and cards', ['#f7f5ef', '#ffffff', '#fcfbf7'].every((bg) => ratio(calmVar('--as-amber')!, bg) >= 4.5));
check('C9 calm cards are white with a soft edge and shadow; legacy cards are unchanged (no shadow)', calmVar('--as-card-bg') === '#ffffff' && /:root \{[\s\S]*--as-card-bg: rgba\(255, 255, 255, 0\.03\);[\s\S]*--as-card-shadow: none;/.test(css));
check('C10 calm section labels are sentence case in the body face; legacy keeps uppercase mono', /--as-eyebrow-transform: none;/.test(calmBlock) && /:root \{[\s\S]*--as-eyebrow-transform: uppercase;/.test(css));

// ============================================================
// D. My Rhythm
// ============================================================
check('D1 Home no longer renders, filters or receives rhythm suggestions', !/GoalRhythmSuggestionsCard|goalRhythmSuggestions|excludeGoalRhythmSuggestionsDuplicatingActivities|pausedGoalRhythms/.test(home) && !/<HomeDashboard[\s\S]{0,4000}goalRhythmSuggestions=/.test(page));
check('D2 rhythm is a valid tab (deep link ?tab=rhythm) owned by You', /const VALID_TABS: AppTab\[\] = \(\[[^\]]*'rhythm'/.test(page) && navSectionForTab('rhythm') === 'you');
check('D3 page renders My Rhythm with the same data and refresh the Home card had', /<MyRhythmView\s+suggestions=\{goalRhythmSuggestions\}\s+pausedRhythms=\{pausedGoalRhythms\}\s+timezone=\{userTz\}\s+onBack=\{\(\) => setActiveTab\('you'\)\}\s+onWeeklyReviewClosed=\{handleMyDayOrGuidanceChanged\}/.test(page));
check('D4 the page still loads and refreshes rhythm data after plan writes and Home changes', /const refreshGoalRhythmSuggestions = useCallback/.test(page) && (page.match(/refreshGoalRhythmSuggestions\(\)/g) ?? []).length >= 3);
const you = read('components/YouView.tsx');
check('D5 You lists My Rhythm under "Your journey", inside the session-locked region', /title="My Rhythm"[^\n]*onClick=\{onOpenMyRhythm\}/.test(you) && you.indexOf('title="My Rhythm"') > you.indexOf('<fieldset disabled={sessionLocked}') && you.indexOf('title="My Rhythm"') < you.indexOf('</fieldset>') && /onOpenMyRhythm=\{\(\) => setActiveTab\('rhythm'\)\}/.test(page));
const rhythm = read('components/MyRhythmView.tsx');
check('D6 My Rhythm renders the same GoalRhythmSuggestionsCard (suggestions, paused, weekly review) with session-only dismissal', /<GoalRhythmSuggestionsCard[\s\S]*suggestions=\{suggestions\}[\s\S]*dismissedIds=\{dismissedIds\}[\s\S]*pausedRhythms=\{pausedRhythms\}/.test(rhythm) && /useSessionState<ReadonlySet<string>>\(new Set\(\)\)/.test(rhythm) && !/fetch\(/.test(rhythm));

// ============================================================
// E. Clutter reduction
// ============================================================
const briefing = read('components/DailyBriefingCard.tsx');
check('E1 Home hides the unavailable briefing; Insights keeps the prompt (default unchanged)', /<DailyBriefingCard hideWhenUnavailable /.test(home) && /if \(state\.status === 'unavailable'\) \{\s*if \(hideWhenUnavailable\) return null;/.test(briefing) && /hideWhenUnavailable = false/.test(briefing) && !/hideWhenUnavailable/.test(read('components/InsightsDailyBriefingSection.tsx')));
const dayBuilder = read('components/DayBuilderCard.tsx');
check('E2 Day Builder shows the first idea; the rest of the SAME visible set sits behind "More ideas (n)"', /const shownSuggestions = showAllIdeas \? visible : visible\.slice\(0, 1\);/.test(dayBuilder) && /\{shownSuggestions\.map\(\(suggestion\) => \{/.test(dayBuilder) && /More ideas \(\$\{hiddenIdeaCount\}\)/.test(dayBuilder) && /setVisibleIds\(fresh\.slice\(0, 3\)/.test(dayBuilder));
const hookIdx = dayBuilder.indexOf('const [showAllIdeas, setShowAllIdeas] = useSessionState(false);');
check('E3 the new Day Builder state is declared before any early return (rules of hooks)', hookIdx > 0 && hookIdx < dayBuilder.indexOf("if (dayPhase === 'NIGHT'"));

// ============================================================
// F. My Rhythm empty state (jsdom)
// ============================================================
async function rhythmEmpty() {
  (global as any).HTMLElement = (window as any).HTMLElement;
  const { MyRhythmView } = require('../apps/web/components/MyRhythmView');
  let back = 0;
  const h = await mount(React.createElement(MyRhythmView, { suggestions: [], pausedRhythms: [], timezone: 'Asia/Kolkata', onBack: () => { back += 1; } }));
  await flush();
  const text = h.container.textContent ?? '';
  check('F1 My Rhythm with no rhythms shows an empty state that points to Goals (not a blank screen)', text.includes('My Rhythm') && text.includes('No weekly rhythms yet') && text.includes('Open Goals'));
  await click(h.container.querySelector('[data-back-link]')!);
  check('F2 "‹ You" returns to You', back === 1);
  await h.unmount();
}

rhythmEmpty()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed > 0 ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
