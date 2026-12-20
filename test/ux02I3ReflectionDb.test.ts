/**
 * AURA-UX-02-I3 -- Daily Reflection data and privacy on a real Postgres, through the real routes.
 *
 *   M  migration 0063 over a populated pre-0063 table, and the previous version's own statements after it
 *   S  partial saves: an omitted field is never overwritten, an explicit null clears, energy is never inferred
 *   D  the owner's local day: history yes, future no, never a silent fall back to today
 *   J  the journal: length, characters, versions, lost answers
 *   R  simultaneous saves
 *   I  Insights: the comparison is unchanged by mood-only days and never reads the journal
 *   H  the history: order, pages, emptied days, only the owner's
 *   P  two accounts, export, account deletion, caching, logs
 *
 *   DATABASE_URL="postgresql://..." npx ts-node test/ux02I3ReflectionDb.test.ts
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { createTestSessionToken, TEST_SESSION_COOKIE } from './authSessionTestSupport';
import { addDaysToDateStr, getDatePartsInTimezone } from '../apps/web/lib/timezone';

const db = require('../apps/web/lib/db');
const route = require('../apps/web/app/api/daily-assistant/reflection/route');
const insightsRoute = require('../apps/web/app/api/daily-assistant/insights/route');
const exportRoute = require('../apps/web/app/api/users/export/route');
const historyRoute = require('../apps/web/app/api/daily-assistant/reflection/history/route');

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)?.slice(0, 500)}` : ''}`);
  if (!condition) allPassed = false;
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const q = async (text: string, values?: unknown[]) => (await pool.query(text, values)).rows;
const TZ = 'Asia/Kolkata';

type Answer = { status: number; body: any; headers: Headers };
const request = (token: string | undefined, body?: unknown, query = '') => ({
  cookies: { get: (n: string) => (token && n === TEST_SESSION_COOKIE ? { value: token } : undefined) },
  headers: new Headers(),
  nextUrl: new URL(`http://localhost/api/daily-assistant/reflection${query}`),
  json: async () => { if (body === undefined) throw new Error('no body'); return JSON.parse(JSON.stringify(body)); },
});
const read = async (res: Response): Promise<Answer> => ({ status: res.status, body: await res.json(), headers: res.headers });
/** The owner's today, as the screen would state it with journal text (J8 covers leaving it out). */
let todayOfTests = getDatePartsInTimezone(TZ, new Date()).dateStr;
const post = async (token: string | undefined, body: unknown) => read(await route.POST(request(token, body)));
const save = (token: string | undefined, body: any) => post(token, 'notes' in body && !('date' in body) ? { ...body, date: todayOfTests } : body);
const load = async (token: string | undefined, query = '') => read(await route.GET(request(token, undefined, query)));
const notApplied = (a: Answer) => a.headers.get('X-Aura-Write-Outcome') === 'not-applied';

async function makeUser(label: string, timezone = TZ) {
  const user = await db.upsertUserByEmail({ email: `ux02i3-${label}-${randomUUID().slice(0, 8)}@example.test`, cityName: 'Chennai', latitude: 13.08, longitude: 80.27, timezone });
  return { id: user.id as string, token: await createTestSessionToken(user.id, user.email) };
}

async function migration() {
  const dir = path.join(__dirname, '../apps/web/prisma/migrations');
  const sqlOf = (name: string) => fs.readFileSync(path.join(dir, name, 'migration.sql'), 'utf8');
  const c = await pool.connect();
  const schema = `ux02i3_${randomUUID().slice(0, 8)}`;
  // The statement of the version live in Production (REL-06) and on main before this change.
  const previousSave = `INSERT INTO "DailyReflection" (id, "userId", "reflectionDate", "outputLevel", "followedGuidance", notes) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT ("userId", "reflectionDate") DO UPDATE SET "outputLevel" = EXCLUDED."outputLevel", "followedGuidance" = EXCLUDED."followedGuidance", notes = EXCLUDED.notes, "updatedAt" = now() RETURNING *`;
  try {
    await c.query(`CREATE SCHEMA ${schema}`);
    await c.query(`SET search_path TO ${schema}`);
    await c.query('CREATE TABLE "User" (id TEXT PRIMARY KEY)');
    await c.query(`INSERT INTO "User" VALUES ('u')`);
    await c.query(sqlOf('0008_daily_reflections'));
    const long = 'n'.repeat(5000);
    for (const [id, day, level, followed, notes] of [['1', '2026-01-01', 'LOW', false, null], ['2', '2026-01-02', 'MODERATE', true, 'an old note'], ['3', '2026-01-03', 'PEAK_FLOW', false, long]]) {
      await c.query(previousSave, [id, 'u', day, level, followed, notes]);
    }
    const old = `SELECT id, "userId", "reflectionDate"::text, "outputLevel", "followedGuidance", notes, "createdAt", "updatedAt" FROM "DailyReflection" ORDER BY id`;
    const before = JSON.stringify((await c.query(old)).rows);
    await c.query(sqlOf('0063_daily_reflection_mood'));
    check('M1. every existing record is unchanged by the migration, a note over the new limit included', JSON.stringify((await c.query(old)).rows) === before);
    const added = (await c.query('SELECT "mood", "notesRevision" FROM "DailyReflection"')).rows;
    check('M2. existing records get no mood (nothing is inferred from energy) and revision 0', added.length === 3 && added.every((r) => r.mood === null && r.notesRevision === 0), added);
    const again = (await c.query(previousSave, ['9', 'u', '2026-01-04', 'LOW', true, null])).rows[0];
    const changed = (await c.query(previousSave, ['9', 'u', '2026-01-01', 'PEAK_FLOW', true, null])).rows[0];
    check("M3. the previous version's own save still works after the migration (new day and existing day)", again?.outputLevel === 'LOW' && changed?.id === '1' && changed.outputLevel === 'PEAK_FLOW', { again, changed });
    const energyOnly = (await c.query(previousSave, ['9', 'u', '2026-01-02', 'PEAK_FLOW', false, null])).rows[0];
    check("M5. after a rollback, the previous version's energy answer no longer empties the journal text", energyOnly.outputLevel === 'PEAK_FLOW' && energyOnly.notes === 'an old note', energyOnly);
    const removed = (await c.query(`UPDATE "DailyReflection" SET notes = NULL, "notesRevision" = "notesRevision" + 1 WHERE id = '2' RETURNING notes`)).rows[0];
    check('M6. a deliberate clearing, which raises the revision, still clears', removed.notes === null);
    const refused = await c.query(`UPDATE "DailyReflection" SET "mood" = 'SAD' WHERE id = '1'`).then(() => null, (e) => e.code);
    const accepted = await c.query(`INSERT INTO "DailyReflection" (id, "userId", "reflectionDate", "mood") VALUES ('5', 'u', '2026-01-05', 'HEAVY') RETURNING "outputLevel"`);
    check('M4. the database refuses an unknown mood and accepts a mood without energy', refused === '23514' && accepted.rows[0].outputLevel === null, refused);
  } finally {
    await c.query('SET search_path TO public');
    await c.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    c.release();
  }
}

async function main() {
  await migration();

  const a = await makeUser('a');
  const b = await makeUser('b');
  const today = todayOfTests = getDatePartsInTimezone(TZ, new Date()).dateStr;
  const day = (n: number) => addDaysToDateStr(today, n);

  // ---------------------------------------------------------------- S partial saves
  const moodOnly = await save(a.token, { mood: 'GOOD' });
  check('S1. a mood alone is a complete check-in, dated today for the owner; energy stays empty', moodOnly.status === 200 && moodOnly.body.date === today && moodOnly.body.mood === 'GOOD' && moodOnly.body.outputLevel === null && moodOnly.body.notes === null, moodOnly);
  const journal = await save(a.token, { notes: '  Walked by the sea.\r\nSlept well.  ', notesRevision: 0 });
  check('S2. adding the journal keeps the mood; the text is trimmed, its line break kept', journal.body.mood === 'GOOD' && journal.body.notes === 'Walked by the sea.\nSlept well.' && journal.body.notesRevision === 1, journal);
  const energy = await save(a.token, { outputLevel: 'LOW', followedGuidance: true });
  check("S3. Home's existing energy answer keeps the mood and the journal", energy.body.outputLevel === 'LOW' && energy.body.mood === 'GOOD' && energy.body.notes === journal.body.notes && energy.body.notesRevision === 1 && energy.body.followedGuidance === true, energy);
  const mood = await save(a.token, { mood: 'HEAVY' });
  check('S4. changing the mood keeps energy, followed guidance and the journal', mood.body.mood === 'HEAVY' && mood.body.outputLevel === 'LOW' && mood.body.followedGuidance === true && mood.body.notes === journal.body.notes, mood);
  const cleared = await save(a.token, { outputLevel: null });
  check('S5. an explicit null clears that field only', cleared.body.outputLevel === null && cleared.body.mood === 'HEAVY' && cleared.body.notes === journal.body.notes, cleared);
  const clearedNotes = await save(a.token, { notes: null, notesRevision: 1 });
  check('S6. the journal is cleared only when asked to', clearedNotes.body.notes === null && clearedNotes.body.notesRevision === 2 && clearedNotes.body.mood === 'HEAVY', clearedNotes);
  const blank = await save(a.token, { notes: ' \n ', notesRevision: 2 });
  check('S7. blank text is no entry', blank.status === 200 && blank.body.notes === null && blank.body.notesRevision === 2, blank);
  for (const [label, body, code] of [
    ['nothing to save', {}, 'NOTHING_TO_SAVE'], ['only followedGuidance', { followedGuidance: true }, 'NOTHING_TO_SAVE'],
    ['an unknown mood', { mood: 'OVERWHELMING' }, 'INVALID_MOOD'], ['an energy value as a mood', { mood: 'PEAK_FLOW' }, 'INVALID_MOOD'], ['an empty mood', { mood: '' }, 'INVALID_MOOD'],
    ['an unknown energy', { outputLevel: 'GOOD' }, 'INVALID_ENERGY'], ['a text boolean', { mood: 'OKAY', followedGuidance: 'false' }, 'INVALID_FOLLOWED_GUIDANCE'],
    ['a non-text journal', { notes: { a: 1 }, notesRevision: 2 }, 'INVALID_NOTES'],
  ] as const) {
    const r = await save(a.token, body);
    check(`S8. refused, nothing saved: ${label}`, r.status === 400 && r.body.code === code && notApplied(r), r);
  }
  check('S9. none of the refusals changed the record', JSON.stringify((await load(a.token)).body) === JSON.stringify(blank.body));

  // ---------------------------------------------------------------- D dates
  const past = await save(a.token, { date: day(-30), mood: 'BRIGHT' });
  const pastEdit = await save(a.token, { date: day(-30), notes: 'Remembered later', notesRevision: 0 });
  check('D1. a past day can be added and edited', past.body.date === day(-30) && pastEdit.body.mood === 'BRIGHT' && pastEdit.body.notes === 'Remembered later');
  const future = await save(a.token, { date: day(1), mood: 'GOOD' });
  check('D2. tomorrow is refused', future.status === 400 && future.body.code === 'FUTURE_DATE' && notApplied(future), future);
  for (const bad of ['2026-02-30', '2026/01/01', '', 'today', null, 20260101, '1800-01-01']) {
    const r = await save(a.token, { date: bad, mood: 'LOW' });
    check(`D3. an invalid date is refused, never saved as today: ${JSON.stringify(bad)}`, r.status === 400 && r.body.code === 'INVALID_DATE', r);
  }
  check('D4. today is still as it was', (await load(a.token)).body.mood === 'HEAVY');
  const badGet = await load(a.token, '?date=nonsense');
  check('D5. reading an invalid date is refused; a day without a record answers null', badGet.status === 400 && (await load(a.token, `?date=${day(-29)}`)).body === null, badGet);
  // Kiritimati (UTC+14) and Niue (UTC-11) are always on different calendar days.
  const east = await makeUser('east', 'Pacific/Kiritimati');
  const west = await makeUser('west', 'Pacific/Niue');
  const eastToday = getDatePartsInTimezone('Pacific/Kiritimati', new Date()).dateStr;
  const eastSave = await save(east.token, { date: eastToday, mood: 'OKAY' });
  const westSave = await save(west.token, { date: eastToday, mood: 'OKAY' });
  check("D6. 'future' is judged by the owner's own local day", eastSave.status === 200 && westSave.status === 400 && westSave.body.code === 'FUTURE_DATE', { eastToday, westSave });

  const traveller = await makeUser('traveller', 'Pacific/Kiritimati');
  await save(traveller.token, { date: eastToday, notes: 'Written before the flight', notesRevision: 0 });
  await q('UPDATE "User" SET timezone = $2 WHERE id = $1', [traveller.id, 'Pacific/Niue']);
  const opened = await load(traveller.token, `?date=${eastToday}`);
  const edited = await save(traveller.token, { date: eastToday, notes: 'Edited after it', notesRevision: 1 });
  const started = await save(traveller.token, { date: addDaysToDateStr(eastToday, 1), mood: 'GOOD' });
  check('D7. after travelling west, the day already written can still be read and edited; a later one cannot be started', opened.body?.notes === 'Written before the flight' && edited.status === 200 && started.body.code === 'FUTURE_DATE', { opened, edited, started });

  // ---------------------------------------------------------------- J journal
  const c = await makeUser('c');
  const full = '🙂'.repeat(2000);
  const atLimit = await save(c.token, { notes: full, notesRevision: 0 });
  const over = await save(c.token, { notes: `${full}a`, notesRevision: 1 });
  check('J1. 2,000 characters are saved whole, emoji counted as one', atLimit.status === 200 && atLimit.body.notes === full);
  check('J2. 2,001 are refused with a plain message, and the entry stays', over.status === 400 && over.body.code === 'NOTES_TOO_LONG' && /2,000/.test(over.body.error) && (await load(c.token)).body.notes === full, over.body);
  const nul = await save(c.token, { notes: 'a\u0000b', notesRevision: 1 });
  check('J3. a character the database cannot hold is a refusal, not a failure', nul.status === 400 && nul.body.code === 'INVALID_NOTES');
  const noRevision = await save(c.token, { notes: 'x' });
  check('J4. journal text without its version is refused', noRevision.status === 400 && noRevision.body.code === 'NOTES_REVISION_REQUIRED');
  const first = await save(c.token, { notes: 'From the phone', notesRevision: 1 });
  const stale = await save(c.token, { notes: 'From the laptop', notesRevision: 1, mood: 'BRIGHT' });
  check('J5. text edited from an older version is refused as a whole, with the stored record to show', first.status === 200 && stale.status === 409 && stale.body.code === 'NOTES_CHANGED' && notApplied(stale) && stale.body.current.notes === 'From the phone' && stale.body.current.mood === null, stale);
  const retry = await save(c.token, { notes: 'From the phone', notesRevision: 1 });
  check('J6. repeating a save whose answer was lost succeeds and counts once', retry.status === 200 && retry.body.notesRevision === first.body.notesRevision, retry);
  const moodDuring = await save(c.token, { mood: 'OKAY' });
  const after = await save(c.token, { notes: 'Edited', notesRevision: first.body.notesRevision });
  check('J7. a mood saved meanwhile does not count as a journal change', moodDuring.body.notesRevision === first.body.notesRevision && after.status === 200 && after.body.mood === 'OKAY');

  const undated = await post(c.token, { notes: 'Written late', notesRevision: 2 });
  check('J8. journal text must name its day: saved after midnight, it never lands on the new day', undated.status === 400 && undated.body.code === 'DATE_REQUIRED' && notApplied(undated), undated);
  const wrongDay = await save(c.token, { date: day(-1), notes: 'From another day', notesRevision: 5 });
  check('J9. text edited from a version of a day that has no record is refused', wrongDay.status === 409 && wrongDay.body.current === null && (await load(c.token, `?date=${day(-1)}`)).body === null, wrongDay);
  const half = await save(c.token, { notes: 'cut \ud83d', notesRevision: after.body.notesRevision });
  check('J10. half an emoji is refused, not silently changed', half.status === 400 && half.body.code === 'INVALID_NOTES', half);
  const clearNothing = [await save(c.token, { date: day(-2), mood: null }), await save(c.token, { date: day(-2), notes: null, notesRevision: 0 })];
  check('J11. clearing a day without a record leaves no empty record', clearNothing.every((r) => r.status === 200 && r.body === null) && (await q('SELECT 1 FROM "DailyReflection" WHERE "userId" = $1 AND "reflectionDate" = $2::date', [c.id, day(-2)])).length === 0, clearNothing);
  await save(c.token, { date: day(-3), mood: 'LOW' });
  await save(c.token, { date: day(-3), mood: null }); // an emptied day: P4 expects it not to be exported

  // ---------------------------------------------------------------- R simultaneous saves
  let allFields = 0;
  let oneWinner = 0;
  const ROUNDS = 15;
  for (let i = 1; i <= ROUNDS; i++) {
    const date = day(-100 - i);
    const answers = await Promise.all([save(c.token, { date, mood: 'LOW' }), save(c.token, { date, outputLevel: 'PEAK_FLOW' }), save(c.token, { date, notes: 'Mine', notesRevision: 0 })]);
    const stored = (await load(c.token, `?date=${date}`)).body;
    // The journal save may legitimately meet a day created by the others: its text was empty there, so it applies.
    if (answers.every((r) => r.status === 200) && stored.mood === 'LOW' && stored.outputLevel === 'PEAK_FLOW' && stored.notes === 'Mine') allFields++;
    const race = await Promise.all(['One', 'Two'].map((notes) => save(c.token, { date, notes, notesRevision: 1 })));
    const end = (await load(c.token, `?date=${date}`)).body;
    const winner = race.find((r) => r.status === 200);
    if (race.filter((r) => r.status === 200).length === 1 && race.filter((r) => r.status === 409).length === 1 && end.notes === winner?.body.notes) oneWinner++;
  }
  check(`R1. mood, energy and journal saved at the same moment all survive (${allFields}/${ROUNDS})`, allFields === ROUNDS);
  // Clearing a field while another save creates the day: forced by pausing right after the clearing statement.
  {
    const WebPool = require('../apps/web/node_modules/pg').Pool;
    const realQuery = WebPool.prototype.query;
    const date = day(-4);
    let created = false;
    WebPool.prototype.query = async function (...args: any[]) {
      const result = await realQuery.apply(this, args);
      if (!created && /INSERT INTO "DailyReflection"/.test(String(args[0]))) {
        created = true;
        await save(c.token, { date, outputLevel: 'LOW', mood: 'GOOD' });
      }
      return result;
    };
    let clear: Answer;
    try {
      clear = await save(c.token, { date, outputLevel: null });
    } finally {
      WebPool.prototype.query = realQuery;
    }
    check('R3. clearing energy while another save creates the day clears it, with no false journal conflict', created && clear.status === 200 && clear.body?.outputLevel === null && clear.body.mood === 'GOOD', clear);
    await q('DELETE FROM "DailyReflection" WHERE "userId" = $1 AND "reflectionDate" = $2::date', [c.id, date]);
  }
  check(`R2. two different journal edits at the same moment: one saved, the other told (${oneWinner}/${ROUNDS})`, oneWinner === ROUNDS);

  // ---------------------------------------------------------------- I Insights
  const insightsOf = async (token: string) => (await read(await insightsRoute.GET(request(token)))).body;
  const e = await makeUser('e');
  for (let i = 1; i <= 40; i++) await save(e.token, { date: day(-70 - i), outputLevel: i <= 20 ? 'PEAK_FLOW' : 'LOW', followedGuidance: i <= 20 });
  const insightsBefore = await insightsOf(e.token);
  for (let i = 0; i < 70; i++) await save(e.token, { date: day(-i), mood: 'HEAVY', notes: 'Private words', notesRevision: 0 });
  const insightsAfter = await insightsOf(e.token);
  check('I1. the comparison exists before (40 energy days)', insightsBefore.alignment?.followedDays === 20 && insightsBefore.alignment?.otherDays === 20 && insightsBefore.alignmentDeltaPoints === 100, insightsBefore.alignment);
  check('I2. 70 newer days with only mood and journal change nothing in it', JSON.stringify(insightsAfter) === JSON.stringify(insightsBefore), { before: insightsBefore.alignment, after: insightsAfter.alignment });
  check('I3. Insights never carries the journal or the mood', !/Private words|HEAVY/.test(JSON.stringify(insightsAfter)));

  // ---------------------------------------------------------------- H history
  const history = async (token: string | undefined, query = '') => read(await historyRoute.GET(request(token, undefined, query)));
  const first30 = await history(e.token);
  const dates = (r: Answer): string[] => r.body.reflections.map((x: any) => x.date);
  const pages = [first30];
  while (pages[pages.length - 1].body.nextBefore) pages.push(await history(e.token, `?before=${pages[pages.length - 1].body.nextBefore}`));
  const everyDay = pages.flatMap(dates);
  check('H1. the history is newest first, 30 at a time, every day once (110 days)', dates(first30).length === 30 && dates(first30)[0] === today && everyDay.length === 110 && new Set(everyDay).size === 110 && everyDay.join() === [...everyDay].sort().reverse().join(), pages.map((p) => dates(p).length));
  check('H2. it carries what the owner wrote, no account id, and is never cached', first30.body.reflections[0].notes === 'Private words' && !JSON.stringify(first30.body).includes(e.id) && first30.headers.get('cache-control') === 'private, no-store');
  await save(e.token, { date: today, mood: null });
  const cleared1 = await save(e.token, { date: today, notes: null, notesRevision: 1 });
  check('H3. a day with every answer cleared is not listed', cleared1.status === 200 && dates(await history(e.token))[0] === day(-1));
  check("H4. another account's history has none of it; signed out gets none; a bad page is refused", (await history(b.token)).body.reflections.length === 0 && (await history(undefined)).status === 401 && (await history(e.token, '?before=nonsense')).status === 400);

  // ---------------------------------------------------------------- P privacy
  const theirs = await load(b.token);
  check("P1. another account sees none of it, and its save leaves the first account's day alone", theirs.body === null && (await save(b.token, { mood: 'BRIGHT', userId: a.id })).body.mood === 'BRIGHT' && (await load(a.token)).body.mood === 'HEAVY');
  const anonymous = [await load(undefined), await save(undefined, { mood: 'GOOD' })];
  check('P2. signed out: 401 for reading and saving', anonymous.every((r) => r.status === 401));
  check('P3. answers are never stored by a cache and carry no account id', [moodOnly, stale, await load(a.token)].every((r) => r.headers.get('cache-control') === 'private, no-store') && !JSON.stringify([moodOnly.body, stale.body]).includes('userId'));
  const exported = await exportRoute.GET(request(c.token));
  const payload = JSON.parse(await exported.text());
  const entry = payload.dailyReflections.find((r: any) => r.notes === 'Edited');
  check('P4. the export holds the mood and the journal text, only the owner\'s, and is not cached', entry?.mood === 'OKAY' && payload.dailyReflections.length === 1 + ROUNDS && payload.dailyReflections.every((r: any) => r.userId === c.id) && exported.headers.get('cache-control') === 'private, no-store', payload.dailyReflections.length);
  await q('DELETE FROM "User" WHERE id = $1', [c.id]);
  check("P5. deleting the account removes every reflection; another account's stay", (await q('SELECT 1 FROM "DailyReflection" WHERE "userId" = $1', [c.id])).length === 0 && (await q('SELECT 1 FROM "DailyReflection" WHERE "userId" = $1', [a.id])).length === 2);

  // A database failure whose message quotes the row: the log must not repeat it.
  const WebPool = require('../apps/web/node_modules/pg').Pool;
  const realQuery = WebPool.prototype.query;
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map((x) => (x instanceof Error ? `${x.message} ${x.stack} ${JSON.stringify(x)}` : String(x))).join(' ')); };
  WebPool.prototype.query = function (...args: any[]) {
    if (/"DailyReflection"/.test(String(args[0]))) return Promise.reject(Object.assign(new Error('Failing row contains (Secret words).'), { code: '23514', detail: 'Secret words' }));
    return realQuery.apply(this, args);
  };
  let failedSave: Answer;
  let failedLoad: Answer;
  let failedHistory: Answer;
  try {
    failedSave = await save(a.token, { notes: 'Secret words', notesRevision: 2 });
    failedLoad = await load(a.token);
    failedHistory = await history(a.token);
  } finally {
    WebPool.prototype.query = realQuery;
    console.error = realError;
  }
  check('P6. a failed save is answered 500 without claiming nothing was saved', failedSave.status === 500 && !notApplied(failedSave) && failedLoad.status === 500 && failedHistory.status === 500);
  check('P7. neither the log nor the answer repeats the journal text', logged.length === 3 && logged.every((l) => l.includes('23514')) && !/Secret/.test(logged.join() + JSON.stringify([failedSave.body, failedLoad.body, failedHistory.body])), logged);

  await q('DELETE FROM "User" WHERE id = ANY($1)', [[a.id, b.id, e.id, east.id, west.id, traveller.id]]);
}

main()
  .then(() => console.log(`\n${allPassed ? 'ALL' : 'NOT ALL'} ${count} REFLECTION DATA AND PRIVACY CHECKS PASSED`))
  .catch((err) => { console.error('FAIL crashed', err); allPassed = false; })
  .finally(() => process.exit(allPassed ? 0 : 1));
