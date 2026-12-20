/**
 * AURA-UX-02 Insights -- the two reads behind the page, through the real routes on a real Postgres:
 *   W  GET /api/insights/reporting `week`: the owner's plans of this Monday-to-Sunday week, by local time
 *   M  GET /api/daily-assistant/reflection/moods: the last 30 days' moods; the journal text is not even selected
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/insightsPageDb.test.ts
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { addDaysToDateStr, getDatePartsInTimezone, localDateTimeToUTC } from '../apps/web/lib/timezone';
import { localCalendarWeekBounds } from '../apps/web/lib/goalActivityRhythm';

const db = require('../apps/web/lib/db');
const reporting = require('../apps/web/app/api/insights/reporting/route');
const moodsRoute = require('../apps/web/app/api/daily-assistant/reflection/moods/route');

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async (text: string, values?: unknown[]) => (await pool.query(text, values)).rows;
const request = (token: string | undefined, path: string) => ({ cookies: { get: (n: string) => (token && n === TEST_SESSION_COOKIE ? { value: token } : undefined) }, headers: new Headers(), nextUrl: new URL(`http://localhost${path}`) });
const get = async (route: any, token: string | undefined, path: string) => { const res: Response = await route.GET(request(token, path)); return { status: res.status, body: await res.json(), headers: res.headers }; };

async function makeUser(label: string, timezone: string) {
  const user = await db.upsertUserByEmail({ email: `insights-${label}-${randomUUID().slice(0, 8)}@example.test`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone });
  return { id: user.id as string, token: await createTestSessionToken(user.id, user.email) };
}

async function main() {
  const TZ = 'Asia/Kolkata';
  const a = await makeUser('a', TZ);
  const b = await makeUser('b', TZ);
  const today = getDatePartsInTimezone(TZ, new Date()).dateStr;
  const week = localCalendarWeekBounds(today);
  const addPlan = async (userId: string, status: string, start: Date, over: { from?: string; movedAt?: Date } = {}) => {
    const id = randomUUID();
    await q(`INSERT INTO "PlannedActivity" (id, "userId", title, status, "plannedStartAt", "plannedEndAt", "durationMinutes", "windowType", "rescheduledFromPlanId", "movedAt", "updatedAt") VALUES ($1,$2,'Plan',$3,$4,$5,30,'NEUTRAL',$6,$7,now())`,
      [id, userId, status, start, new Date(start.getTime() + 30 * 60000), over.from ?? null, over.movedAt ?? null]);
    return id;
  };
  const firstMoment = localDateTimeToUTC(week.startDate, '00:00', TZ);
  const lastMoment = new Date(localDateTimeToUTC(addDaysToDateStr(week.endDate, 1), '00:00', TZ).getTime() - 30 * 60000);
  const before = new Date(firstMoment.getTime() - 60000);
  const after = localDateTimeToUTC(addDaysToDateStr(week.endDate, 1), '00:00', TZ);
  const now = new Date();

  await addPlan(a.id, 'SKIPPED', firstMoment);
  await addPlan(a.id, 'SKIPPED', before);
  await addPlan(a.id, 'SKIPPED', after);
  await addPlan(a.id, 'CANCELLED', firstMoment);
  await addPlan(a.id, 'LOGGED', firstMoment);
  // Planned for long ago, moved twice just now, and planned again for after this week.
  const m1 = await addPlan(a.id, 'MOVED', new Date(now.getTime() - 60 * 86400000), { movedAt: now });
  const m2 = await addPlan(a.id, 'MOVED', new Date(now.getTime() - 59 * 86400000), { movedAt: now, from: m1 });
  await addPlan(a.id, 'UPCOMING', after, { from: m2 });
  await addPlan(a.id, 'MOVED', now, { movedAt: new Date(now.getTime() - 20 * 86400000) });
  await addPlan(a.id, 'UPCOMING', lastMoment);
  await addPlan(b.id, 'SKIPPED', firstMoment);

  const report = await get(reporting, a.token, '/api/insights/reporting');
  check('W1. the week is the owner\'s Monday to Sunday', report.body.week?.startDate === week.startDate && report.body.week.endDate === week.endDate, report.body.week);
  // The last half hour of the week is ahead unless the test runs in it.
  const ahead = now < new Date(lastMoment.getTime() + 30 * 60000) ? 1 : 0;
  check('W2. its first and last moments are inside, one minute before and the next Monday are not', report.body.week.plans.skipped === 1 && report.body.week.plans.ahead === ahead, report.body.week.plans);
  check('W3. a plan moved twice this week is one, wherever it was planned; one moved weeks ago is none', report.body.week.plans.moved === 1, report.body.week.plans);
  check('W4. what the route answered before is still there', report.body.planningStatus?.total >= 0 && Array.isArray(report.body.goals) && 'suggestions' in report.body && report.body.range);
  check('W5. another account has its own', (await get(reporting, b.token, '/api/insights/reporting')).body.week.plans.skipped === 1);

  const { goal } = await db.createGoalWithActivities({ userId: a.id, title: 'Feel stronger', targetDate: null, activities: [] });
  const ids: string[] = [];
  for (const title of ['Run', 'Swim', 'Yoga']) ids.push((await db.addGoalActivity(a.id, goal.id, { title, activityId: null, rhythm: { kind: 'N_PER_WEEK', targetPerWeek: 2 } })).id);
  await q('UPDATE "GoalActivity" SET "rhythmPausedAt" = now() WHERE id = $1', [ids[1]]);
  await q(`UPDATE "GoalActivity" SET status = 'DISMISSED' WHERE id = $1`, [ids[2]]);
  // Created within the same millisecond they may come back in any order, so they are compared by title.
  const activities = (await get(reporting, a.token, '/api/insights/reporting')).body.goals[0].activities;
  check('W6. a paused and a dismissed routine are told apart from an open one', JSON.stringify(activities.map((x: any) => [x.title, x.paused, x.derivedState]).sort()) === JSON.stringify([['Run', false, 'SUGGESTED'], ['Swim', true, 'SUGGESTED'], ['Yoga', false, 'DISMISSED']]), activities);

  const addDay = (userId: string, date: string, mood: string | null, notes: string | null) => q(`INSERT INTO "DailyReflection" (id, "userId", "reflectionDate", mood, notes, "outputLevel") VALUES ($1,$2,$3::date,$4,$5,'LOW')`, [randomUUID(), userId, date, mood, notes]);
  await addDay(a.id, today, 'GOOD', 'Private words');
  await addDay(a.id, addDaysToDateStr(today, -29), 'HEAVY', null);
  await addDay(a.id, addDaysToDateStr(today, -30), 'LOW', null);
  await addDay(a.id, addDaysToDateStr(today, 1), 'BRIGHT', null);
  await addDay(a.id, addDaysToDateStr(today, -3), null, 'Words without a mood');
  await addDay(b.id, today, 'BRIGHT', 'Theirs');

  const WebPool = require('../apps/web/node_modules/pg').Pool;
  const realQuery = WebPool.prototype.query;
  const seen: string[] = [];
  WebPool.prototype.query = function (...args: any[]) { if (/"DailyReflection"/.test(String(args[0]))) seen.push(String(args[0])); return realQuery.apply(this, args); };
  const mine = await get(moodsRoute, a.token, '/api/daily-assistant/reflection/moods');
  WebPool.prototype.query = realQuery;
  check('M1. the last 30 local days, oldest first; a day without a mood is not listed', JSON.stringify(mine.body.moods) === JSON.stringify([{ date: addDaysToDateStr(today, -29), mood: 'HEAVY' }, { date: today, mood: 'GOOD' }]), mine.body);
  check('M2. the journal text and energy are not selected, so they cannot be sent', seen.length === 1 && !/notes|outputLevel|\*/.test(seen[0]) && !/Private|LOW/.test(JSON.stringify(mine.body)), seen);
  check('M3. never cached; signed out gets nothing; another account sees its own only', mine.headers.get('cache-control') === 'private, no-store' && (await get(moodsRoute, undefined, '/x')).status === 401 && JSON.stringify((await get(moodsRoute, b.token, '/x')).body.moods) === JSON.stringify([{ date: today, mood: 'BRIGHT' }]));

  await q('DELETE FROM "User" WHERE id = ANY($1)', [[a.id, b.id]]);
}
main()
  .then(() => console.log(allPassed ? '\nALL INSIGHTS PAGE DATA CHECKS PASSED' : '\nSOME INSIGHTS PAGE DATA CHECKS FAILED'))
  .catch((err) => { console.error('FAIL crashed', err); allPassed = false; })
  .finally(() => process.exit(allPassed ? 0 : 1));
