/**
 * AURA-UX-02 Insights -- the counts behind the one-page screen (lib/insightsPage.ts, summarizeWeekPlans).
 *
 *   npx ts-node test/insightsPage.test.ts
 */
import * as fs from 'fs';
import { calendarWeeks, countWeekActivities, RECENT_DAYS, summarizeRecentActivities } from '../apps/web/lib/insightsPage';
import { summarizeWeekPlans } from '../apps/web/lib/insightsReporting';

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}
const TZ = 'Asia/Kolkata';
const NOW = new Date('2026-12-23T09:00:00+05:30'); // a Wednesday
let n = 0;
const log = (local: string, over: Record<string, unknown> = {}) => ({ id: `l${n++}`, activityTitle: 'Walk', activeWindow: 'NEUTRAL', loggedAt: new Date(`${local}:00+05:30`), logSource: 'MANUAL' as const, ...over }) as any;

// ---------- the week
const week = { startDate: '2026-12-21', endDate: '2026-12-27' };
const weekLogs = [
  log('2026-12-20T23:59'), log('2026-12-21T00:00'), log('2026-12-22T08:00', { logSource: 'AURA_PLANNED' }), log('2026-12-22T21:00', { logSource: 'AURA_DO_NOW' }),
  log('2026-12-27T23:59', { logSource: 'AURA_PLANNED' }), log('2026-12-28T00:00'), log('2026-12-22T09:00', { syncStatus: 'pending' }),
];
const counted = countWeekActivities(weekLogs, week, TZ);
check('1. the week is Monday 00:00 to Sunday 24:00 in the owner\'s own timezone; unconfirmed logs wait', counted.total === 4, counted);
check('2. a plan marked done is one of the activities, not one more', counted.planned === 2 && counted.planned <= counted.total);
check('3. the same moments fall in another week elsewhere', countWeekActivities(weekLogs, week, 'America/Los_Angeles').total === 4 && countWeekActivities([log('2026-12-21T00:00')], week, 'America/Los_Angeles').total === 0);

const plan = (id: string, status: string, end: string, from: string | null = null) => ({ id, status, plannedEndAt: new Date(`${end}:00+05:30`), rescheduledFromPlanId: from }) as any;
const plans = summarizeWeekPlans([
  plan('done', 'LOGGED', '2026-12-21T10:00'), plan('open', 'UPCOMING', '2026-12-22T10:00'), plan('now', 'UPCOMING', '2026-12-23T09:30'), plan('later', 'UPCOMING', '2026-12-26T10:00'),
  plan('skipped', 'SKIPPED', '2026-12-22T10:00'), plan('cancelled', 'CANCELLED', '2026-12-24T10:00'),
  plan('m1', 'MOVED', '2026-12-21T10:00'), plan('m2', 'MOVED', '2026-12-22T10:00', 'm1'), plan('m3', 'UPCOMING', '2026-12-25T10:00', 'm2'),
  plan('n2', 'MOVED', '2026-12-22T10:00', 'moved-last-week'),
], NOW);
check('4. ahead: not over yet. A past plan without an outcome is not ahead, a cancelled one is nothing', plans.ahead === 3, plans);
check('5. skipped is only what was skipped', plans.skipped === 1);
check('6. a plan moved twice this week is one moved plan; one first moved last week counts too', plans.moved === 2, plans);

// ---------- the last 30 days
const recentLogs = [
  ...Array.from({ length: 7 }, (_, i) => log(`2026-12-${String(10 + i).padStart(2, '0')}T08:00`, { activeWindow: 'ABHIJIT' })),
  log('2026-12-22T18:00', { activeWindow: 'RAHU_KALAM' }), log('2026-12-22T19:00', { activeWindow: 'Rahu Kalam' }), log('2026-12-23T08:30'), log('2026-12-23T08:45', { activeWindow: 'UNAVAILABLE' }),
  log('2026-11-24T00:00'), log('2026-11-23T23:59'), log('2026-12-24T08:00'),
];
const recent = summarizeRecentActivities(recentLogs, TZ, NOW);
check('7. exactly the last 30 local days, today included; nothing older, nothing from the future', recent.days.length === RECENT_DAYS && recent.days[0].date === '2026-11-24' && recent.days[29].date === '2026-12-23' && recent.total === 12, recent.total);
check('8. the calendar adds up to the total', recent.days.reduce((s, d) => s + d.count, 0) === recent.total);
check('9. so do the timing details: one recorded period per activity, overlaps included', recent.periods.reduce((s, p) => s + p.count, 0) === recent.total, recent.periods);
check('10. periods have one name each, however they were stored; the rest is named plainly', JSON.stringify(recent.periods) === JSON.stringify([{ name: 'Abhijit Muhurtham', count: 7 }, { name: 'No named period', count: 2 }, { name: 'Rahu Kalam', count: 2 }, { name: 'Period not known', count: 1 }]), recent.periods);
check('11. a time of day is named only with 10 activities and more than half in it', recent.mostly === 'MORNING' && summarizeRecentActivities(recentLogs.slice(0, 9), TZ, NOW).mostly === null);
const split = [...Array(5)].map(() => log('2026-12-22T08:00')).concat([...Array(5)].map(() => log('2026-12-22T18:00')));
check('12. an even split has no "mostly"', summarizeRecentActivities(split, TZ, NOW).total === 10 && summarizeRecentActivities(split, TZ, NOW).mostly === null);
const none = summarizeRecentActivities([], TZ, NOW);
check('13. nothing logged: zero, and nothing is made up', none.total === 0 && none.mostly === null && none.periods.length === 0);
const weeks = calendarWeeks(recent.days);
check('14. the calendar starts on Monday and keeps every day once, in order', weeks.every((w) => w.length === 7) && weeks[0][1]?.date === '2026-11-24' && weeks[0][0] === null && weeks.flat().filter(Boolean).length === 30 && weeks[weeks.length - 1][2]?.date === '2026-12-23');

// ---------- clocks that change (New York, 1 November 2026: 25 hours)
const NY = 'America/New_York';
const utc = (iso: string) => ({ ...log('2026-01-01T00:00'), loggedAt: new Date(iso) });
const edges = [utc('2026-10-26T03:59:00Z'), utc('2026-10-26T04:00:00Z'), utc('2026-11-02T04:59:00Z'), utc('2026-11-02T05:00:00Z')];
check('14b. a week with a clock change keeps its local midnights', countWeekActivities(edges, { startDate: '2026-10-26', endDate: '2026-11-01' }, NY).total === 2);
const dst = summarizeRecentActivities(edges, NY, new Date('2026-11-10T12:00:00Z'));
check('14c. the 30 days across it are 30 different days', new Set(dst.days.map((d) => d.date)).size === 30 && dst.days.find((d) => d.date === '2026-11-01')!.count === 1 && dst.days.find((d) => d.date === '2026-11-02')!.count === 1);

// ---------- what the page may never become again
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const view = strip(fs.readFileSync('apps/web/components/InsightsView.tsx', 'utf8')) + strip(fs.readFileSync('apps/web/lib/insightsPage.ts', 'utf8'));
check('15. no score, streak, average, alignment, percentage or comparison is computed or shown', !/score|streak|average|align(ed|ment)\b|lift|supportive|friction|auraFit|Math\.round|toFixed/i.test(view) && !/\}%/.test(view), view.match(/score|streak|average|align(ed|ment)\b|lift|supportive|friction|auraFit|Math\.round|toFixed|\}%/i)?.[0]);
check('16. the daily briefing, Aura Fit and energy are not read by the page', !/daily-briefing|daily-assistant\/insights|energy/i.test(view));

console.log(allPassed ? '\nALL INSIGHTS PAGE CHECKS PASSED' : '\nSOME INSIGHTS PAGE CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
