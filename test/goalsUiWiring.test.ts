/**
 * Goals -> Planning Integration V1 PR B -- structural regression suite
 * proving this PR's own explicit boundaries (PRODUCT PRINCIPLE / sections
 * 38/39/40/41 -- no Plan My Day handoff, no Home integration beyond the
 * single nav entry, no scheduling module imports, no duplicate API
 * endpoints, no raw internal terminology exposed) and PR A's own house
 * rules (no Habit creation, no Vedic/LLM integration). Same
 * source-reading convention as planDayWiring.test.ts / goalsWiring.test.ts
 * (PR A) -- this repository has no component-rendering harness, so
 * structural facts are proven by reading real, shipped source.
 */
import fs from 'fs';
import path from 'path';

let allPassed = true;
function check(label: string, condition: boolean) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

function read(relPath: string): string {
  return fs.readFileSync(path.join(__dirname, relPath), 'utf8');
}

/** Strips `//` line comments and `/* ... *\/` block comments (including
 * JSX `{/* ... *\/}` comments, which are just a block comment inside an
 * expression container) before a check scans for the ABSENCE of a phrase
 * -- this file's own doc comments legitimately explain what ISN'T
 * rendered ("no unarchive action", "never a separate 'belongs to another
 * user' message"), which would otherwise self-trigger the exact checks
 * meant to catch real user-facing copy. Never used for checks proving
 * PRESENCE of real code (e.g. `window.location.href = ...`), only for
 * "this phrase must not appear as real output" checks. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const GOALS_UI_FILES: Record<string, string> = {
  'Goals list page (server)': '../apps/web/app/goals/page.tsx',
  'Goals list client': '../apps/web/app/goals/GoalsListClient.tsx',
  'Goal detail page (server)': '../apps/web/app/goals/[goalId]/page.tsx',
  'Goal detail client': '../apps/web/app/goals/[goalId]/GoalDetailClient.tsx',
  'Goals presentation helpers': '../apps/web/lib/goalsPresentation.ts',
};

function main() {
  const sources = Object.fromEntries(Object.entries(GOALS_UI_FILES).map(([label, relPath]) => [label, read(relPath)]));
  const allGoalsUiSource = Object.values(sources).join('\n');

  // ============================================================
  // Z/38. PR B's own boundary was "no Plan My Day handoff yet" -- true at
  // PR B's OWN MERGE. Goals -> Planning Integration V1 PR C is the
  // ticket explicitly authorized to add exactly this handoff (its own
  // section 6: "/plan-day?fromGoal=<goalId>&activities=<goalActivityIds>"),
  // through GoalDetailClient.tsx specifically -- so the two query-param-
  // absence checks that used to live here are retired (not silently
  // weakened: PR C's own goalPlanningHandoffUi.test.ts re-proves the
  // handoff URL is built correctly -- ids only, via URLSearchParams,
  // never a title/activityId). What remains load-bearing below is
  // unchanged: no import from any Plan My Day/Day Constructor/acceptance
  // module anywhere in the Goals UI (PR C added a URL navigation, never
  // an import of scheduling-domain code).
  // ============================================================
  const forbiddenSchedulingImports = [
    'planDayEntry', 'planDayBootstrap', 'planDayQuickPicks', 'planningHorizon',
    'dayIntent', 'dayConstructor', 'dayConstructorOrchestrator',
    'dayConstructorPreviewRequest', 'dayConstructorPreviewClient',
    'acceptConstructedDay', 'dayConstructorAcceptance', 'timingSearch',
    'availabilityContext', 'PlanDayClient', 'DayPlanPreviewController',
  ];
  for (const [label, source] of Object.entries(sources)) {
    for (const moduleName of forbiddenSchedulingImports) {
      check(`AA/38. ${label} does not import ${moduleName}`, !new RegExp(`from ['"].*${moduleName}['"]`).test(source));
    }
  }

  // ============================================================
  // 40. No duplicate Goal API endpoints -- the two CLIENT components only
  // ever fetch the already-merged PR A routes (/api/goals...), never
  // re-implement persistence themselves. The two Server Components (page.tsx)
  // legitimately import getUserById from lib/db.ts for the SAME session-
  // verification read every other Server Component in this app already
  // does (app/plan-day/page.tsx's own established precedent) -- that is
  // authentication, not a duplicate Goal endpoint, so it is intentionally
  // excluded from this check.
  // ============================================================
  const clientOnlySource = [sources['Goals list client'], sources['Goal detail client'], sources['Goals presentation helpers']].join('\n');
  check('40. no Goals CLIENT file imports lib/db.ts directly (all persistence stays behind the existing API routes)', !/from ['"].*\/lib\/db['"]/.test(clientOnlySource));
  check('40. every fetch() call targets an existing /api/goals path', (allGoalsUiSource.match(/fetch\(`?\/api\/([a-zA-Z-]+)/g) ?? []).every((m) => m.includes('/api/goals')));

  // ============================================================
  // AB/37. No Habit creation, no Habit.goalId.
  // ============================================================
  check('AB. no Habit creation/reference anywhere in the Goals UI', !/\bHabit\b/.test(allGoalsUiSource) && !/\/api\/habits/.test(allGoalsUiSource));

  // ============================================================
  // AC/35/36. No Vedic or LLM integration.
  // ============================================================
  const vedicTerms = ['Panchang', 'Muhurta', 'Rahu', 'Gulika', 'Yama', 'Abhijit', 'auspicious', 'lunar'];
  for (const term of vedicTerms) {
    check(`AC/35. no Vedic term "${term}" anywhere in the Goals UI`, !new RegExp(term, 'i').test(allGoalsUiSource));
  }
  check('AC/36. no LLM/AI SDK reference anywhere in the Goals UI', !/anthropic|openai|\bllm\b|gpt|ChatCompletion/i.test(allGoalsUiSource));
  check('36. copy never claims Aura "generated a personalized plan" for the deterministic templates', !/generated a personalized/i.test(allGoalsUiSource));

  // ============================================================
  // 39. No Home integration beyond the single dedicated nav entry (this
  // PR's own scope) -- HomeDashboard.tsx / app/page.tsx gain zero Goal
  // BROWSING/LIST awareness; the ONLY new reference anywhere in the
  // existing app shell (at THIS PR's time) is the one row this PR adds to
  // YouView.tsx. Goals V2 G3.3 (a later, separately-authorized ticket)
  // intentionally adds a small, read-only "For: <goal title>" Right Now
  // context line -- NOT a Goal card/section/list/opportunity, never a
  // fetch to the Goals list/detail endpoints, never new navigation -- so
  // this check is narrowed to what it actually still protects against
  // rather than the word "Goal" appearing at all. See
  // test/rightNowGoalContext.test.ts for G3.3's own, narrower guards.
  // ============================================================
  const homeDashboardSource = read('../apps/web/components/HomeDashboard.tsx');
  const pageSource = read('../apps/web/app/page.tsx');
  check(
    '39. HomeDashboard.tsx has no Goal BROWSING surface (no Goal card/section/list component, no fetch to the Goals list/detail API, no new "/goals" navigation) -- Goals V2 G3.3\'s own minimal, read-only Right Now context line is the one intentional exception',
    !/GoalCard|GoalSection|GoalsList|fetch\(`\/api\/goals/.test(homeDashboardSource) && !/\/goals/.test(homeDashboardSource)
  );
  check('39. app/page.tsx has zero mention of "/goals" (no new activeTab/navigation wired there)', !/\/goals/.test(pageSource));
  const youViewSource = read('../apps/web/components/YouView.tsx');
  check('4. YouView.tsx contains exactly one FUNCTIONAL navigation to /goals (the single nav entry this ticket asks for -- doc-comment mentions of "/goals" are excluded, not a second entry)', (stripComments(youViewSource).match(/\/goals/g) ?? []).length === 1);
  check('4. the Goals nav entry navigates via a plain window.location.href, same mechanism as every other cross-route link in this app (no new prop threaded through page.tsx)', /sessionOp\.navigate\('\/goals'\)/.test(youViewSource) /* I2-R9: the same full-page navigation, through the session operation */);

  // ============================================================
  // Y/34. No raw internal enum/id terminology rendered as user-facing
  // text -- every activity status/goal status the UI shows a human a
  // real word for goes through the presentation helpers, never a raw
  // `.status`/`.derivedState` interpolation.
  // ============================================================
  const clientSources = [sources['Goals list client'], sources['Goal detail client']];
  for (const source of clientSources) {
    check('Y. no raw `{activity.status}` / `{activity.derivedState}` / `{goal.status}` interpolated directly into JSX', !/\{activity\.status\}|\{activity\.derivedState\}|\{goal\.status\}/.test(source));
  }
  check('Y. GoalDetailClient renders activity state labels only via presentGoalActivityStateLabel', sources['Goal detail client'].includes('presentGoalActivityStateLabel'));
  check('Y. GoalsListClient/CreateGoalModal renders template choices only via GOAL_TEMPLATE_OPTIONS/presentGoalTemplateCategory, never a raw GoalTemplateCategory literal in JSX text', sources['Goals list client'].includes('GOAL_TEMPLATE_OPTIONS'));
  const codeOnlySource = stripComments(allGoalsUiSource);
  // A tight "word sits alone between > and <" pattern -- deliberately NOT
  // `>[^<]*word[^<]*<`, which is far too greedy in TSX: generics
  // (`useState<T>`), comparisons (`status === 404`), and arrow functions
  // all produce unrelated `>`/`<` characters that a broad "anything
  // between them" scan sweeps in, spuriously matching ordinary code that
  // never renders anything (confirmed directly -- the broad pattern
  // matched `templateCategory` inside a plain `useState` call and a
  // `JSON.stringify` object literal, neither of which is a JSX text node).
  const renderedAsText = (word: string) => new RegExp(`>\\s*\\{?\\s*${word}\\s*\\}?\\s*<`).test(codeOnlySource);
  check('34. no literal "GoalActivity" word rendered as user-facing copy (it appears only as a TypeScript type name, never inside a JSX text node)', !renderedAsText('GoalActivity'));
  check('34. no literal "templateCategory"/"plannedActivityId"/"derivedState" word appears inside a JSX text node', !renderedAsText('templateCategory') && !renderedAsText('plannedActivityId') && !renderedAsText('derivedState'));
  // Also rule out the word appearing as a rendered STRING LITERAL
  // (`'templateCategory'`/`"derivedState"` passed straight into JSX
  // children) -- the actual failure mode this check cares about.
  check('34. no internal field name is ever passed as a literal string into JSX children', !/\{\s*['"](templateCategory|plannedActivityId|derivedState|GoalActivity)['"]\s*\}/.test(codeOnlySource));

  // ============================================================
  // 18/19. PR B's own choice was to omit selection entirely ("prefer
  // avoiding dead UI" until a real destination existed). Goals ->
  // Planning Integration V1 PR C is that destination -- it legitimately
  // adds a real selection checkbox + "Plan with Aura" CTA to
  // GoalDetailClient.tsx (its own section 3/4/5), so the "no checkbox"
  // check below is retired, not weakened: PR C's own
  // goalPlanningHandoffUi.test.ts re-proves the checkbox is correctly
  // gated to SUGGESTED activities only and that selection stays pure
  // local state (no fetch, no GoalActivity mutation). "Plan selected" is
  // still absent as literal copy -- PR C's own CTA says "Plan with Aura"
  // instead (this ticket's own section 5 preferred wording), so that
  // check remains fully valid, unchanged.
  // ============================================================
  check('18/19. no "Plan selected" action exists anywhere in the Goals UI (PR C uses "Plan with Aura" instead, per this ticket\'s own section 5 preferred wording)', !/Plan selected/i.test(allGoalsUiSource));

  // ============================================================
  // 24/25. No scheduling controls on PLANNED/COMPLETED rows -- no
  // reschedule/cancel/mark-complete action anywhere in the detail client.
  // ============================================================
  const goalDetailClientCodeOnly = stripComments(sources['Goal detail client']);
  check('24. no reschedule/cancel action on any activity row', !/[Rr]eschedule|[Cc]ancel [Pp]lan/.test(goalDetailClientCodeOnly));
  check('25. no second "mark complete" action anywhere (completion is derived, never a Goal-side action)', !/[Mm]ark [Cc]omplete/.test(goalDetailClientCodeOnly));

  // ============================================================
  // 29. No unarchive/restore endpoint invented.
  // ============================================================
  check('29. no unarchive/restore action anywhere in the Goals UI', !/unarchive|restore/i.test(codeOnlySource));
  check('23. no dismissed-activity restore action anywhere in the Goals UI', !/undismiss/i.test(codeOnlySource));

  // ============================================================
  // 31/W. No ownership-leak distinction in copy -- a single 404/NOT_FOUND
  // branch, never a separate "belongs to another user" message.
  // ============================================================
  check('W/31. GoalDetailClient has exactly one not-found branch (status === 404), no separate ownership-specific copy', (sources['Goal detail client'].match(/status === 404/g) ?? []).length === 1);
  check('W/31. no "belongs to" / "another user" / "not yours" copy rendered anywhere (real code, not doc comments)', !/belongs to|another user|not yours/i.test(goalDetailClientCodeOnly));

  // ============================================================
  // Goals V2 Candidate B3.1 -- the client-side clientRequestId lifecycle
  // (this ticket's own section 24: one id per logical submission, never
  // regenerated per retry, never claimed as the idempotency mechanism by
  // the SUBMITTING guard). No rendering harness exists for this
  // repository's React components -- proven structurally, same
  // convention as every other check in this file.
  // ============================================================
  const goalsListClientCodeOnly = stripComments(sources['Goals list client']);
  check(
    'B3.1: clientRequestId is generated via exactly one useState lazy initializer calling generateClientRequestId() (generated once per mount, not per submit) -- AURA-MOBILE-01-M2-B/AND-01: not crypto.randomUUID() directly, which throws outside a secure context',
    /const \[clientRequestId\] = useState<string>\(\(\) => generateClientRequestId\(\)\)/.test(goalsListClientCodeOnly)
  );
  check('B3.1: clientRequestId is never reassigned/regenerated inside handleSubmit (no second generateClientRequestId() call anywhere in the file)', (goalsListClientCodeOnly.match(/generateClientRequestId\(\)/g) ?? []).length === 1);
  check('B3.1/AND-01: no direct crypto.randomUUID() call anywhere in the file (every id generation goes through the secure-context-safe wrapper)', !/crypto\.randomUUID\(\)/.test(goalsListClientCodeOnly));
  check('B3.1: the submit request body includes clientRequestId', /clientRequestId,\s*\}\)/.test(goalsListClientCodeOnly) || /body:\s*JSON\.stringify\(\{[\s\S]*clientRequestId/.test(goalsListClientCodeOnly));
  check(
    'B3.1: the SUBMITTING double-click guard is explicitly documented as NOT the idempotency mechanism (never silently conflated with it)',
    /NOT the idempotency\s*\n?\s*\/\/ mechanism/.test(sources['Goals list client']) || /is NOT the idempotency/.test(sources['Goals list client'])
  );

  // ============================================================
  // Goals V2 Candidate B4 -- the three decomposition-observability events
  // are genuinely wired, and structurally never carry Goal/activity text
  // or clientRequestId (this ticket's own section 25, mandatory privacy
  // proof -- not relying on code review alone).
  // ============================================================
  check('B4: GOAL_DECOMPOSITION_SHOWN is tracked', /trackEvent\('GOAL_DECOMPOSITION_SHOWN'/.test(goalsListClientCodeOnly));
  check('B4: GOAL_DECOMPOSITION_CONFIRMED is tracked exactly once (only the genuine-success branch)', (goalsListClientCodeOnly.match(/trackEvent\('GOAL_DECOMPOSITION_CONFIRMED'/g) ?? []).length === 1);
  check('B4: GOAL_DECOMPOSITION_CREATE_FAILED is tracked (both the non-ok-response and network-error branches)', (goalsListClientCodeOnly.match(/trackEvent\('GOAL_DECOMPOSITION_CREATE_FAILED'/g) ?? []).length === 2);
  check(
    'B4: GOAL_DECOMPOSITION_SHOWN/CONFIRMED build their metadata via the dedicated observability helpers, never an ad hoc inline object (which could accidentally carry title/text fields)',
    /metadata:\s*\{\s*\.\.\.buildDecompositionShownMetadata/.test(goalsListClientCodeOnly) && /metadata:\s*\{\s*\.\.\.buildGoalDecompositionSummaryMetadata/.test(goalsListClientCodeOnly)
  );
  check(
    'B4: no GOAL_DECOMPOSITION_* trackEvent call site passes `title`/`trimmedTitle`/a row `.title` as a metadata value (structural, not just code-review)',
    !/trackEvent\('GOAL_DECOMPOSITION_[A-Z_]+',\s*\{[^}]*\btrimmedTitle\b/.test(goalsListClientCodeOnly) && !/trackEvent\('GOAL_DECOMPOSITION_[A-Z_]+',\s*\{[^}]*:\s*title\b/.test(goalsListClientCodeOnly)
  );
  check('B4: no GOAL_DECOMPOSITION_* trackEvent call site passes clientRequestId as a metadata value', !/trackEvent\('GOAL_DECOMPOSITION_[A-Z_]+'[\s\S]{0,400}?clientRequestId/.test(goalsListClientCodeOnly));
  check('B4: "Refresh suggestions" deliberately fires no SHOWN event (documented, not merely absent by oversight)', /Deliberately no SHOWN event here/.test(sources['Goals list client']));
  {
    // Scoped strictly to each trackEvent(...) call's OWN metadata object
    // (up to its first closing brace, which is sufficient since these
    // metadata objects are single-level/un-nested) -- a broader,
    // unscoped window would false-positive on the UNRELATED setError(...)
    // call that legitimately reads data?.error a few lines later, outside
    // the trackEvent call entirely.
    const failedCalls = [...goalsListClientCodeOnly.matchAll(/trackEvent\('GOAL_DECOMPOSITION_CREATE_FAILED',\s*\{\s*metadata:\s*\{([^}]*)\}/g)];
    check('B4: GOAL_DECOMPOSITION_CREATE_FAILED is called at least twice with a metadata object (both failure branches)', failedCalls.length === 2);
    check('B4: neither GOAL_DECOMPOSITION_CREATE_FAILED call\'s OWN metadata object includes the raw response error message/body', failedCalls.every(([, metadataBody]) => !/data\?\.error|data\.error/.test(metadataBody)));
  }

  if (!allPassed) {
    console.error('SOME GOALS UI WIRING CHECKS FAILED');
    process.exit(1);
  }
  console.log('ALL GOALS UI WIRING CHECKS PASSED');
}

main();
