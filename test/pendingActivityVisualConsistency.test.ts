/**
 * Pending Activity Visual Consistency V1: regression suite for pending
 * (offline-queued, not yet server-confirmed) HabitLog presentation across
 * apps/web/components/CalendarViewSection.tsx, Timeline.tsx, and
 * InsightsView.tsx.
 *
 * Audited separately (not re-derived here): the canonical discriminator
 * (LoggedEntryItem.syncStatus === 'pending') was already correctly created
 * and maintained end-to-end by handleLogActivity (page.tsx), but three of
 * the four surfaces that render logEntries never read it at all, showing
 * a not-yet-confirmed offline-queued entry identically to a real,
 * server-persisted one. No component-test harness exists in this repo, so
 * this follows the established source-text/regex structural-assertion
 * pattern (see test/locationSaveFailureState.test.ts,
 * test/habitLogActivityIdentity.test.ts).
 */
import * as fs from 'fs';
import { countWeekActivities, summarizeRecentActivities } from '../apps/web/lib/insightsPage';

let allPassed = true;
function check(label: string, condition: boolean) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const calendarSource = fs.readFileSync('apps/web/components/CalendarViewSection.tsx', 'utf8');
const timelineSource = fs.readFileSync('apps/web/components/Timeline.tsx', 'utf8');
const insightsSource = fs.readFileSync('apps/web/components/InsightsView.tsx', 'utf8');
const pageSource = fs.readFileSync('apps/web/app/page.tsx', 'utf8');

// ============================================================
// 0. Canonical discriminator itself, unchanged.
// ============================================================

check(
  "the canonical LoggedEntryItem type (CalendarViewSection.tsx) still declares syncStatus?: 'pending'",
  /syncStatus\?: 'pending';/.test(calendarSource)
);

// ============================================================
// 1/2/3. Calendar -- individual day-log row treats pending distinctly,
// never with the unconditional confirmed checkmark.
// ============================================================

const calendarRowStart = calendarSource.indexOf("<div key={log.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between'");
check('CalendarViewSection\'s individual log row was located', calendarRowStart !== -1);
const calendarRowBraceIndex = calendarSource.indexOf('{', calendarRowStart + calendarSource.slice(calendarRowStart).indexOf('style={{') + 'style='.length);
// Grab a generous, self-contained slice of the row's JSX rather than
// precisely brace-matching (the row contains many nested {} style objects) --
// bounded by the next sibling row-list close, which is unique enough here.
const calendarRowSlice = calendarSource.slice(calendarRowStart, calendarSource.indexOf('log.notes?.trim()', calendarRowStart));

check(
  "the row conditionally renders StatusBadge label=\"Not confirmed\" tone=\"caution\" for a pending entry",
  /log\.syncStatus === 'pending' \?[\s\S]*?<StatusBadge label="Not confirmed" tone="caution" \/>/.test(calendarRowSlice)
);
check(
  'the row still renders the plain green ✓ for the non-pending (confirmed) branch',
  /: \(\s*<span style=\{\{ color: '#4ade80', fontWeight: 800 \}\}>✓<\/span>/.test(calendarRowSlice)
);
check(
  'the confirmed ✓ is no longer rendered unconditionally (it is inside the ternary\'s else branch, not a bare sibling)',
  !/^\s*<span style=\{\{ color: '#4ade80', fontWeight: 800 \}\}>✓<\/span>/m.test(calendarRowSlice.split('log.syncStatus')[0] ?? '')
);

// ============================================================
// 4/5/6. Timeline -- the window-detail "Logged Badges" pill list
// distinguishes pending, with real text plus a distinct primitive
// (StatusBadge), not color alone.
// ============================================================

const badgesBlockStart = timelineSource.indexOf('{/* Render Logged Badges inside Banner if Any exist */}');
check('Timeline\'s "Logged Badges" block was located', badgesBlockStart !== -1);
const badgesBlockEnd = timelineSource.indexOf('{/* Activity Discovery Cards List */}', badgesBlockStart);
const badgesBlock = timelineSource.slice(badgesBlockStart, badgesBlockEnd);

check('the pill list checks log.syncStatus === \'pending\' per entry', /log\.syncStatus === 'pending'/.test(badgesBlock));
check('a pending entry renders StatusBadge label="Not confirmed" tone="caution" (R18 online-first: was "Pending sync")', /<StatusBadge label="Not confirmed" tone="caution" \/>/.test(badgesBlock));
check('a confirmed entry still renders the plain ✓ pill unchanged', /<span>✓<\/span>/.test(badgesBlock) && /<span>\{log\.activityTitle\}<\/span>/.test(badgesBlock));

// ============================================================
// 7. Timeline -- the per-window "{N} logged" count distinguishes
// confirmed from pending instead of labeling everything "logged".
// ============================================================

const windowLogsDeclIndex = timelineSource.indexOf('const windowLogs = getWindowLogs(win.name, win.startMinute, win.endMinute);');
check('windowLogs declaration was located', windowLogsDeclIndex !== -1);
const countBlockEnd = timelineSource.indexOf('{overlapMinutes > 0 &&', windowLogsDeclIndex);
const countBlock = timelineSource.slice(windowLogsDeclIndex, countBlockEnd);

check(
  'a per-window pending count is derived from windowLogs via log.syncStatus',
  /windowPendingCount = windowLogs\.filter\(\(log\) => log\.syncStatus === 'pending'\)\.length/.test(countBlock)
);
check(
  'the rendered count shows "{confirmed} logged · {pending} not confirmed" when pending exists',
  /\$\{windowConfirmedCount\} logged · \$\{windowPendingCount\} not confirmed/.test(countBlock)
);
check(
  'the rendered count falls back to the simple "{N} logged" form when nothing is pending',
  /\$\{windowLogs\.length\} logged`/.test(countBlock)
);

// ============================================================
// 8. Timeline's own transient quick-log action state (pendingLogged/
// optimisticLogged) is explicitly preserved, not merged with the
// canonical logEntries.syncStatus model.
// ============================================================

check('Timeline still declares its own local pendingLogged state (untouched, per-instructions)', /const \[pendingLogged, setPendingLogged\] = useState<string\[\]>\(\[\]\);/.test(timelineSource));
check('Timeline still declares its own local optimisticLogged state (untouched, per-instructions)', /const \[optimisticLogged, setOptimisticLogged\] = useState<string\[\]>\(\[\]\);/.test(timelineSource));

// ============================================================
// 9/10. Insights -- the local LoggedEntryItem redeclaration is gone;
// the canonical type (with syncStatus) is imported and re-exported.
// ============================================================

check('InsightsView no longer independently declares its own LoggedEntryItem interface', !/export interface LoggedEntryItem \{/.test(insightsSource));
check('InsightsView imports the canonical LoggedEntryItem from CalendarViewSection', /import type \{ LoggedEntryItem \} from '\.\/CalendarViewSection';/.test(insightsSource));

// ============================================================
// 11/12. Insights -- nothing is counted before the server confirmed it. AURA-UX-02 Insights replaced the dashboard and
// its Recent Activity Trail; the rule is now checked on the counting functions themselves.
// ============================================================

const at = (iso: string, syncStatus?: 'pending') => ({ id: iso + (syncStatus ?? ''), activityTitle: 'Walk', activeWindow: 'NEUTRAL', loggedAt: new Date(iso), logSource: 'AURA_PLANNED' as const, syncStatus });
const logs = [at('2026-12-21T05:00:00Z'), at('2026-12-21T06:00:00Z', 'pending'), at('2026-12-20T06:00:00Z', 'pending')];
const week = countWeekActivities(logs, { startDate: '2026-12-21', endDate: '2026-12-27' }, 'Asia/Kolkata');
check('the week counts confirmed activities only', week.total === 1 && week.planned === 1);
const recent = summarizeRecentActivities(logs, 'Asia/Kolkata', new Date('2026-12-21T12:00:00Z'));
check('the last 30 days, the calendar and the timing details count confirmed activities only', recent.total === 1 && recent.days.filter((d) => d.count > 0).length === 1 && recent.periods.reduce((n, p) => n + p.count, 0) === 1);
check('InsightsView takes every count from those functions, never from the raw entries', (insightsSource.match(/logEntries/g) ?? []).length === 5 && !/logEntries\.(length|filter|map|slice)/.test(insightsSource));

// ============================================================
// Regression guards -- PR #86 (direct-log classification/queue) and
// PR #87 (Plan logging) untouched by this presentation-only fix. This
// task did not modify page.tsx at all; these checks read it read-only.
// ============================================================

// R15 (39257) supersedes: handleLogActivity resolves to ActivityLogResult (adds 'unresolved'; definitive failures still reject).
check('handleLogActivity in page.tsx resolves to the shared ActivityLogResult', /\): Promise<ActivityLogResult> => \{/.test(pageSource));
// Pending Activity Reload Visibility V1 added a clientRequestId stamp
// alongside syncStatus: 'pending' on this same line (needed so a reload
// can tell a still-queued pending row apart from a permanently-rejected,
// already-removed one) -- the regex tolerates that addition without
// weakening what it actually proves: pending is still set only here.
check('handleLogActivity still sets syncStatus: \'pending\' only from the fetch-exception (network failure) branch', /syncStatus: 'pending'(, clientRequestId)? \} : item\)\)\);/.test(pageSource));
check('handleLogActivity still clears syncStatus on confirmed success', /syncStatus: undefined,/.test(pageSource));
// AURA-ANDROID-REL-04 IR-01: replay moved to lib/activitySync.ts (account-bound), same classification.
// R15 (39257) supersedes: replay classifies through THE shared response decoder, never transport status alone.
// AURA-ANDROID-REL-04 R18 (39265, online-first): automatic replay is deferred -- page.tsx no longer triggers it.
check('the (dormant) queue replay classifies via the shared decodeHabitLogResponse (lib/activitySync.ts); page.tsx never triggers it (online-first)', /decode: decodeHabitLogResponse/.test(fs.readFileSync('apps/web/lib/activitySync.ts', 'utf8')) && !/replayOfflineQueue/.test(pageSource));
check('page.tsx still generates clientRequestId once per log attempt (PR #86 idempotency untouched; AURA-MOBILE-01-M2-B/AND-01: generateClientRequestId(), not crypto.randomUUID() directly, which throws outside a secure context)', /const clientRequestId = generateClientRequestId\(\);/.test(pageSource));
check('Plan logging (handlePlanLogged) remains separate and untouched in page.tsx', /const handlePlanLogged = useCallback\(async \(\) => \{/.test(pageSource));

if (!allPassed) {
  console.error('\nSome Pending Activity Visual Consistency checks FAILED.');
  process.exit(1);
} else {
  console.log('\nALL PENDING ACTIVITY VISUAL CONSISTENCY CHECKS PASSED');
}
