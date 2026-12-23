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

const { homeDaypart, homeSectionOrder } = require('../apps/web/lib/homeLayout');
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
const greetingBody = home.slice(home.indexOf("export function greeting("), home.indexOf("export function greeting(") + 700);
check('A3 the layout and the greeting share one evening boundary (17:00 by default, or when configured work ends)', /minute >= eveningStart\) return 'Good Evening'/.test(greetingBody) && /minute >= 12 \* 60\) return 'Good Afternoon'/.test(greetingBody) && /greeting\(new Date\(\), effectiveTimezone, eveningStartMinute\(new Date\(\), effectiveTimezone, workHours\)\)/.test(home) && /const daypart = homeDaypart\(new Date\(\), effectiveTimezone, workHours\);/.test(home));

// ============================================================
// B. Section order per daypart
// ============================================================
const ALL_SECTIONS = ['ask', 'briefing', 'people', 'reflection', 'rightNow', 'yourDay'];
check('B1 Home renders its sections from homeSectionOrder alone (one source of order)', /\{homeSectionOrder\(writing \? \(reflectionInEvening \? 'evening' : 'morning'\) : daypart, dayFirst\)\.map\(\(section\) => <React\.Fragment key=\{section\}>\{sections\[section\]\}<\/React\.Fragment>\)\}/.test(home) && ALL_SECTIONS.every((n) => new RegExp(`${n}: ${n}Section`).test(home)));
for (const part of ['morning', 'afternoon', 'evening']) for (const dayFirst of [true, false]) {
  const order: string[] = homeSectionOrder(part, dayFirst);
  check(`B2 ${part}, ${dayFirst ? 'with plans' : 'open day'}: each of the 6 sections once, Right Now first`, JSON.stringify([...order].sort()) === JSON.stringify(ALL_SECTIONS) && order[0] === 'rightNow');
}
check('B3 a day with commitments puts Your Day right after Right Now at every time of day; an open day too, followed by quick entry (Plan my day, then the field); an evening with nothing left starts with Daily Reflection', ['morning', 'afternoon', 'evening'].every((p) => homeSectionOrder(p, true)[1] === 'yourDay') && ['morning', 'afternoon'].every((p) => homeSectionOrder(p, false).slice(1, 3).join() === 'yourDay,ask') && homeSectionOrder('evening', false)[1] === 'reflection');
check('B4 the page header (greeting + Updates) stays first, before the ordered sections; first name only', home.indexOf('<PageHeader\n        title={<>{greeting(') < home.indexOf('{homeSectionOrder(writing') && /\{firstName\(userName\)\}<\/>\}/.test(home));
check('B6 Plan my day lives in Your Day only (same onPlanDay), grouped with Reorganize when both apply; never in Right Now or quick entry', /const offerPlanDay = Boolean\(onPlanDay\) && !\(myDayUnavailable && !myDayAgenda\);/.test(home) && (home.match(/onClick=\{onPlanDay\}/g) ?? []).length === 2 /* the action, and the open day's main button; rendered once: O2, W7, V8 */ && /const planDayAction = offerPlanDay \? \(/.test(home) && /data-home-adjust-day[\s\S]{0,260}\{reorganizeAction\}\{planDayAction\}/.test(home) && /\) : reorganizeAction \|\| planDayAction\}/.test(home) && !/const planDaySection = \(/.test(home));
check('B7 the "what matters most" prompt is shown in the morning only (editable in You > Day Builder)', /onDayBuilderPrefsChange && homeDaypart\(new Date\(\), effectiveTimezone, workHours\) === 'morning' && \(\s*<PersonalizationPromptCard/.test(home));
check('B8 a failed My Day load shows one notice with a retry where the day would be, never an empty day (header and + Add something stay)', /const myDayUnavailableNotice = \(\s*<SurfaceCard role="alert">[\s\S]{0,500}Try again/.test(home) && /const myDayNotice = myDayAgenda \? undefined : myDayUnavailable \? myDayUnavailableNotice : myDayLoading \? /.test(home) && /emptyStateOverride=\{myDayNotice\}/.test(home) && /myDayLoading=\{!myDay && !myDayUnavailable\}/.test(read('app/page.tsx')) && /\{emptyStateOverride \?\? \(/.test(read('components/HomeTimeline.tsx')) && /setMyDayUnavailable\(true\)/.test(fs.readFileSync(path.join(WEB, 'app/page.tsx'), 'utf8')));
check('B9 (B/E) Right Now holds timing; ideas wait in its one native <details>, the personal one before the general one; plans never appear in it (rendered behaviour: L, N, S)', !/dayLeads|personalLead|generalLead/.test(home) && home.indexOf('{renderGreenLight(SecondaryButton)}') > 0 && home.indexOf('{renderGreenLight(SecondaryButton)}') < home.indexOf('<details data-home-right-now-general-option') && /const planNow = rightNowState\.kind === 'ACTIVE_PLAN' \|\| rightNowState\.kind === 'IMMINENT_PLAN' \? spotlightItem : undefined;/.test(home) && /\{rightNowHasMore && \(\s*<details data-home-right-now-more[ >]/.test(home) && /\{!rightNowHasMore && rightNowLinks\}/.test(home));
check('B10 Review missed, Skip all missed and the day\'s changes share one action row under the Your Day header (rendered behaviour: M2, M8, M10)', /const recompositionSlot = \([\s\S]{0,600}<div data-home-day-actions[\s\S]{0,800}Review \$\{missedRecoveryIds\.length\} missed[\s\S]{0,500}id="home-skip-all-missed"[\s\S]{0,700}Skip all missed[\s\S]{0,300}\{groupDayActions \? \([\s\S]{0,1800}<RecompositionCard/.test(home) && /quickCaptureSlot=\{\s*<>\s*\{recompositionSlot\}\s*\{dayNotice\}/.test(home));
check('B11 missed-plan recovery is compact pills (group label keeps "What happened with …?"; no separate prompt line)', /aria-label=\{`What happened with "\$\{item\.title\}"\?`\}/.test(home) && !/>What happened\?<\/span>/.test(home) && /style=\{\{ \.\.\.RECOVERY_PILL_STYLE, minHeight: 44 \}\}/.test(home) && /const RECOVERY_PILL_STYLE: React\.CSSProperties = \{\s*minHeight: 44,/.test(home));
check('B12 a timeline with only Panchang context bands is an empty day; the duplicate "Plan your day" link yields to Day Builder', /const hasOwnItems = items\.some\(\(item\) => item\.kind !== 'CONTEXT_WINDOW'\);\s*if \(!hasOwnItems && pendingActivities\.length === 0\)/.test(read('components/HomeTimeline.tsx')) && /const isTimelineEmpty = !homeTimeline\.some\(\(item\) => item\.kind !== 'CONTEXT_WINDOW'\);/.test(home) && /emptyStateExtra \? \([\s\S]{0,400}Your day is open\.[\s\S]{0,60}\) : \(\s*<EmptyState[\s\S]{0,260}action=\{onAddSomething \? <TextButton onClick=\{onAddSomething\}>Plan your day/.test(read('components/HomeTimeline.tsx')));
check('B13 Right Now is compact: no ring, one meta line (period · time · remaining), flat Good Right Now (no card-in-card), "Plan this" on the personal idea; greeting uses the first name', !/<FlowRing|function FlowRing/.test(home) && /const goodRightNowCardStyle: React\.CSSProperties = \{[\s\S]{0,400}border: 'none',[\s\S]{0,80}background: 'transparent',/.test(home) && /<span style=\{\{ fontWeight: 600 \}\}>\{currentWindowLabel\}<\/span>[\s\S]{0,300}\{currentTimeRange\}[\s\S]{0,200}\{remainingText\}/.test(home) && /\{renderGreenLight\(SecondaryButton\)\}/.test(home));
check('B5 the sections keep their existing content: Ask Aura input, Plan my day, timeline, people, reflection', /const askSection = \([\s\S]*id="home-ask-aura-input"/.test(home) && /<TextButton onClick=\{onPlanDay\}[^>]*>\s*<span data-home-plan-day-row>/.test(home) && /const yourDaySection = \([\s\S]*<HomeTimeline/.test(home) && /const peopleSection = \([\s\S]*<MyPeopleHomeCard/.test(home) && /const reflectionContent = \(\s*<>[\s\S]*<ReflectionEditor[\s\S]*How did today feel\?/.test(home) && /<SectionHeader label="Daily Reflection" \/>/.test(home));

// ============================================================
// C. Calm theme on Home, tokens everywhere Home renders
// ============================================================
check('C1 Home, Plan, Ask Aura, My Rhythm, My Reflections, Insights, every Explore screen (Wisdom included) and You are on the calm theme; People stays legacy (re-baselined by AURA-UX-02 You)', ['home', 'plan', 'ask', 'rhythm', 'reflections', 'insights', 'explore', 'timeline', 'panchang', 'muhurtham', 'palmistry', 'numerology', 'chart', 'wisdom', 'you'].every(calmThemeForTab) && [...CALM_THEME_TABS].length === 15 && !calmThemeForTab('people'));
const page = read('app/page.tsx');
check('C2 page.tsx applies the scope on <html> for the active tab, signed in only (left as-is while the session is unknown)', /useThemeScope\(user === undefined \? 'inherit' : user && calmThemeForTab\(activeTab\) \? 'calm' : 'legacy'\);/.test(page));
const { FIRST_PAINT_THEME_SCRIPT, THEME_HINT_KEY } = require('../apps/web/lib/uxThemeScope');
function runHint(hint: string | null, search: string, pathname = '/') {
  const attrs: Record<string, string> = {};
  const fakeDoc = { documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } };
  const fakeStorage = { getItem: (k: string) => (k === THEME_HINT_KEY ? hint : null) };
  new Function('localStorage', 'location', 'document', 'URLSearchParams', FIRST_PAINT_THEME_SCRIPT)(fakeStorage, { search, pathname }, fakeDoc, URLSearchParams);
  return attrs['data-as-theme'] ?? null;
}
check('C2b first paint: a signed-in landing on Home paints calm; signed out, other tabs, other routes and storage errors do not', runHint('calm', '') === 'calm' && runHint('calm', '?tab=home') === 'calm' && runHint('legacy', '') === null && runHint(null, '') === null && runHint('calm', '?tab=plan') === 'calm' && runHint('calm', '?tab=people') === null && runHint('calm', '?tab=you') === 'calm' && runHint('calm', '', '/goals') === null && (() => { try { new Function('localStorage', 'location', 'document', 'URLSearchParams', FIRST_PAINT_THEME_SCRIPT)({ getItem: () => { throw new Error('denied'); } }, { search: '', pathname: '/' }, {}, URLSearchParams); return true; } catch { return false; } })());
check('C2c the hint records only which palette to paint (calm when signed in), and the layout runs it in <head>', /window\.localStorage\.setItem\(THEME_HINT_KEY, user \? 'calm' : 'legacy'\)/.test(page) && /<head>\s*\{[\s\S]{0,200}<script dangerouslySetInnerHTML=\{\{ __html: FIRST_PAINT_THEME_SCRIPT \}\} \/>/.test(fs.readFileSync(path.join(WEB, 'app/layout.tsx'), 'utf8')));
const HOME_COMPONENTS = ['HomeDashboard', 'HomeTimeline', 'DailyBriefingCard', 'DayBuilderCard', 'RecompositionCard', 'PersonalizationPromptCard', 'HomeQuickCapture', 'MyPeopleHomeCard', 'PlanOverlapConflictPanel', 'StyleDailyLine', 'WeeklyPlanReviewModal', 'MyRhythmView', 'GoalRhythmSuggestionsCard', 'PausedRhythmsNote'];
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
check(`C3 the ${HOME_COMPONENTS.length} components Home and My Rhythm render use theme tokens only (tone hex values remain logic, rendered via toneToken)`, legacyUse.length === 0, legacyUse);
check('C4 Right Now renders its tone through one theme colour (accent, time-left line, remaining time); caution is the same amber as the timeline', /const toneColor = tone\.pill === 'Caution' \? tokens\.caution : toneToken\(tone\.color\);/.test(home) && (home.match(/toneToken\(tone\.color\)/g) ?? []).length === 1 && /accentColor=\{toneColor\}/.test(home) && /<TimeLeftLine left=\{windowLeft\} color=\{toneColor\} \/>/.test(home) && /color: toneColor \}\}>\{remainingText\}/.test(home) && /toneToStatusTone\(tone\.color\)/.test(home));
check('C5 toneToken maps the legacy semantic hex values to theme tokens and leaves others alone', toneToken('#4ade80') === 'var(--as-positive)' && toneToken('#FB6B6B') === 'var(--as-danger)' && toneToken('#94a3b8') === 'var(--as-text-subtle)' && toneToken('#123456') === '#123456');
check('C6 accent borders never use color-mix(): hex keeps #rrggbbaa, tokens use their -border token', accentBorder('#4ade80', 0x45) === '#4ade8045' && accentBorder('var(--as-danger)', 0x45) === 'var(--as-danger-border)' && accentBorder('var(--as-brand-gold)', 0x45) === 'var(--as-card-border)');
check('C7 the time-left line takes its colour through style (theme variables), and is decorative', /aria-hidden="true" data-home-time-left=/.test(home) && /background: color \}\}/.test(home) && !/stroke=\{color\}/.test(home));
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
check('D3 page renders My Rhythm with the same data and refresh the Home card had', /<MyRhythmView\s+suggestions=\{goalRhythmSuggestions\}\s+pausedRhythms=\{pausedGoalRhythms\}\s+timezone=\{userTz\}\s+backLabel=\{RETURN_LABEL\[rhythmReturnTo\]\}\s+onBack=\{\(\) => setActiveTab\(rhythmReturnTo\)\}\s+onWeeklyReviewClosed=\{handleMyDayOrGuidanceChanged\}/.test(page));
check('D4 the page still loads and refreshes rhythm data after plan writes and Home changes', /const refreshGoalRhythmSuggestions = useCallback/.test(page) && (page.match(/refreshGoalRhythmSuggestions\(\)/g) ?? []).length >= 3);
const you = read('components/YouView.tsx');
check('D5 You lists My Rhythm under "My Life", inside the session-locked region', /title="My Rhythm"[^\n]*onClick=\{onOpenMyRhythm\}/.test(you) && you.indexOf('title="My Rhythm"') > you.indexOf('id="you-my-life"') && you.indexOf('title="My Rhythm"') < you.indexOf('id="you-my-preferences"') && you.indexOf('title="My Rhythm"') > you.indexOf('<fieldset disabled={sessionLocked}') && you.indexOf('title="My Rhythm"') < you.indexOf('</fieldset>') && /onOpenMyRhythm=\{\(\) => requestLeave\(\(\) => \{ setRhythmReturnTo\('you'\); setActiveTab\('rhythm'\); \}\)\}/.test(page));
const rhythm = read('components/MyRhythmView.tsx');
check('D6 My Rhythm renders the same GoalRhythmSuggestionsCard (suggestions, paused, weekly review) with session-only dismissal', /<GoalRhythmSuggestionsCard[\s\S]*suggestions=\{suggestions\}[\s\S]*dismissedIds=\{dismissedIds\}[\s\S]*pausedRhythms=\{pausedRhythms\}/.test(rhythm) && /useSessionState<ReadonlySet<string>>\(new Set\(\)\)/.test(rhythm) && !/fetch\(/.test(rhythm));

// ============================================================
// E. Clutter reduction
// ============================================================
const briefing = read('components/DailyBriefingCard.tsx');
check('E1 Home hides the unavailable briefing; the card itself still prompts by default', /<DailyBriefingCard hideWhenUnavailable /.test(home) && /if \(state\.status === 'unavailable'\) \{\s*if \(hideWhenUnavailable\) return null;/.test(briefing) && /hideWhenUnavailable = false/.test(briefing));
const dayBuilder = read('components/DayBuilderCard.tsx');
check('E2 Day Builder shows the first idea; the rest of the SAME visible set sits behind "More ideas (n)"', /const shownSuggestions = showAllIdeas \? visible : visible\.slice\(0, 1\);/.test(dayBuilder) && /\{shownSuggestions\.map\(\(suggestion\) => \{/.test(dayBuilder) && /More ideas \(\$\{hiddenIdeaCount\}\)/.test(dayBuilder) && /setVisibleIds\(fresh\.slice\(0, 3\)/.test(dayBuilder));
const hookIdx = dayBuilder.indexOf('const [showAllIdeas, setShowAllIdeas] = useSessionState(false);');
check('E3 the new Day Builder state is declared before any early return (rules of hooks)', hookIdx > 0 && hookIdx < dayBuilder.indexOf("if (dayPhase === 'NIGHT'"));

// ============================================================
// G. PM-authorized refinements A-E (2026-12-19)
// ============================================================
const { eveningStartMinute, DEFAULT_EVENING_START_MINUTE, workHoursFromUser } = require('../apps/web/lib/homeLayout');
const mon1830 = at('2026-12-21T13:00:00Z'); // Monday 18:30 IST
const wh = (end: string, days: number[]) => ({ start: '09:00', end, days });
check('G1 (B) evening starts when configured work ends on a workday; default 17:00 otherwise', eveningStartMinute(mon1830, 'Asia/Kolkata', null) === DEFAULT_EVENING_START_MINUTE && eveningStartMinute(mon1830, 'Asia/Kolkata', wh('19:00', [1, 2, 3, 4, 5])) === 19 * 60 && homeDaypart(mon1830, 'Asia/Kolkata', wh('19:00', [1, 2, 3, 4, 5])) === 'afternoon' && homeDaypart(mon1830, 'Asia/Kolkata', null) === 'evening');
check('G2 (B) non-workdays and out-of-range work ends keep 17:00 (same workday rule as Daily Rhythm)', eveningStartMinute(mon1830, 'Asia/Kolkata', wh('19:00', [0, 6])) === DEFAULT_EVENING_START_MINUTE && eveningStartMinute(mon1830, 'Asia/Kolkata', wh('23:30', [1])) === DEFAULT_EVENING_START_MINUTE && eveningStartMinute(mon1830, 'Asia/Kolkata', wh('16:00', [1])) === 16 * 60);
const myDayRoute = read('app/api/my-day/route.ts');
check("G3 (B) work hours are only ever the signed-in user's own: My Day reads the session user, and the page falls back to that same session user before My Day answers", /const user = session\.user;/.test(myDayRoute) && /const workHours = workHoursFromUser\(user\);/.test(myDayRoute) && /workHours=\{myDay \? myDay\.workHours \?\? null : workHoursFromUser\(user\)\}/.test(page) && workHoursFromUser({ dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: null }) === null && workHoursFromUser({ dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: '18:00', dailyRhythmWorkDays: [1] }).end === '18:00');
check('G4 (B) before the evening Daily Reflection is one compact accessible row (native details, the same check-in inside); in the evening it is open', /if \(!writing\) reflectionEveningRef\.current = daypart === 'evening';/.test(home) && /const reflectionSection = reflectionInEvening \? \(\s*<div data-home-reflection[\s\S]{0,200}\{reflectionContent\}[\s\S]{0,400}\) : \(\s*<details data-home-reflection data-home-reflection-compact[\s\S]{0,560}\{reflectionRowState\}[\s\S]{0,200}\{reflectionContent\}/.test(home) && /: 'Whenever you like';/.test(home));
check('G5 (B) evenings prepare tomorrow: one filled Plan tomorrow at the end of Your Day, not repeated elsewhere; Plan my evening and Reorganize stay available', /\{daypart === 'evening' && onPlanTomorrow && !myDayTomorrowPreview && !dayPending && \(\s*<div data-home-plan-tomorrow[^>]*><PrimaryButton/.test(home) && !/data-home-plan-tomorrow-row|data-home-right-now-evening-lead/.test(home) && /'Plan my evening'/.test(home) && /id="home-recomposition-entry"/.test(home));
check('G6 (A) caution is stated once in Right Now: no tone badge during a caution period; the activity keeps its specific caution line (PANCH-334), never truncated', /\{!cautionAppliesNow && <StatusBadge label=\{tone\.pill\}/.test(home) && !/>\s*⚠ Caution\s*</.test(home) && /\{cautionIsMainWindow \? '' : 'also '\}active — hold off starting anything important/.test(home) && !/-webkit-box[\s\S]{0,200}active — hold off/.test(home));
check('G7 (A) the caution reason is never truncated', !/data-home-right-now-description[^>]*WebkitLineClamp/.test(home));
check('G8 (C) collapsed missed rows are hidden as a set; using any recovery action keeps the review open (rendered behaviour: M1-M7)', /<MissedRecoveryGroup [^>]*onUse=\{\(\) => setReviewAllMissed\(true\)\}>/.test(home) && /data-missed-recovery=\{planId\} onFocusCapture=\{onUse\} onClickCapture=\{onUse\}/.test(home) && /aria-expanded=\{reviewAllMissed\}/.test(home));
const { activityIconForCategory, activityIconForActivityId, FALLBACK_ACTIVITY_ICON } = require('../apps/web/components/activityIcon');
const { ICON_NAMES: ALL_ICONS } = require('../apps/web/components/Icon');
const CATS = ['WORK', 'FOCUS', 'WORKOUT', 'TRAVEL', 'RELATIONSHIP', 'SOCIAL', 'LEARNING', 'FINANCE', 'SPIRITUAL', 'HOME', 'MEAL', 'MICRO_BREAK', 'REST', 'ROUTINE', 'NEW_BEGINNING'];
check('G9 (D) every catalogue category maps to a shared line icon; unknown/missing falls back to the sparkle', CATS.every((c) => ALL_ICONS.includes(activityIconForCategory(c)) && activityIconForCategory(c) !== FALLBACK_ACTIVITY_ICON) && activityIconForCategory(undefined) === FALLBACK_ACTIVITY_ICON && activityIconForCategory('NOPE') === FALLBACK_ACTIVITY_ICON && activityIconForActivityId('no-such-activity') === FALLBACK_ACTIVITY_ICON);
check('G10 (D) Home renders activity line icons, not catalogue emoji', !/\{card\.icon \?\? '✨'\}/.test(home) && (home.match(/activityIconForCategory\(card\.category\)/g) ?? []).length === 3 && /activityIconForActivityId\(suggestion\.activityId\)/.test(read('components/DayBuilderCard.tsx')) && !/\{suggestion\.icon\} \{suggestion\.label\}/.test(read('components/DayBuilderCard.tsx')));
const calmHex = (n: string) => calmBlock.match(new RegExp(`${n}:\\s*(#[0-9a-fA-F]{6});`))?.[1];
check('G11 calm dock: labels >= 4.5:1 on white, Ask icon >= 4.5:1 on its disc, disc and indicator >= 3:1 on white; legacy dock unchanged', ratio(calmHex('--as-dock-ink')!, '#ffffff') >= 4.5 && ratio(calmHex('--as-dock-ink-active')!, '#ffffff') >= 4.5 && ratio(calmHex('--as-dock-ask-ink')!, calmHex('--as-dock-ask-bg')!) >= 4.5 && ratio(calmHex('--as-dock-ask-bg')!, '#ffffff') >= 3 && ratio(calmHex('--as-dock-indicator')!, '#ffffff') >= 3 && /:root \{[\s\S]*--as-dock-bg: rgba\(48, 61, 72, 0\.97\);/.test(css));

check('G12 (A) "also" only for a caution overlapping a different window; the repeated caution "Next:" line is gone', /const cautionIsMainWindow = /.test(home) && /cautionIsMainWindow\s*\?\s*'Fine for routine, low-stakes tasks; hold off starting anything important\.'\s*:\s*`\$\{activeCautionWindowNames \|\| 'A caution period'\} also /.test(home) && /activeCautionWindowNames \? `Caution: \$\{activeCautionWindowNames\}` : 'Caution period active'/.test(home) && !/\} also active right now — hold off starting anything important; lower-stakes tasks are fine\./.test(home));
const { panchangDisplayName } = require('../apps/web/lib/panchangDisplayName');
check('G13 one display name per Panchang period (bands and labels)', panchangDisplayName('YAMA') === 'Yama Gandam' && panchangDisplayName('RAHU KALAM') === 'Rahu Kalam' && panchangDisplayName('RAHU_KALAM') === 'Rahu Kalam' && panchangDisplayName('Gulika') === 'Gulika Kalam' && panchangDisplayName('NEUTRAL') === 'Neutral Flow' && /\{panchangDisplayName\(item\.title\)\}/.test(read('components/HomeTimeline.tsx')));
check('G14 (C) missed rows stay in the page but are hidden until Review, for one or many; a plan in use is never hidden; the evening overnight countdown is hidden', /hiddenItemIds=\{collapsedMissedItemIds\}/.test(home) && /const collapsedMissedItemIds: ReadonlySet<string> = new Set\(\[\s*\.\.\.\(reviewAllMissed \? \[\] : /.test(home) && /planId !== null && !missedInUse\(planId\)/.test(home) && /hidden=\{hidden \|\| undefined\}/.test(read('components/HomeTimeline.tsx')) && /!\(daypart === 'evening' && currentWindow\?\.boundaryIsTomorrow\)/.test(home));
check('G15 (D) priority chips use shared line icons; timeline rows show a chevron instead of a repeated "View" when the title opens the plan', /icon=\{<Icon name=\{PRIORITY_ICON\[g\.id\] \?\? 'ask'\} size=\{16\} \/>\}/.test(read('components/PersonalizationPromptCard.tsx')) && /item\.rank === undefined && onOpen && <span aria-hidden="true"[\s\S]{0,160}chevronRight/.test(read('components/HomeTimeline.tsx')));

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
