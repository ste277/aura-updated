/**
 * AURA-PANCHANG-EXPLORE-01 PX-1 -- display-only Selected Day extras and the
 * day/month API routes.
 *
 *   npx ts-node test/panchangPx1CalendarDay.test.ts
 *
 * SYNTHETIC ONLY: the session and the user DB lookup are mocked; no database,
 * network or clock dependency. Birth details are synthetic.
 */
import * as path from 'path';

const apiDir = path.join(__dirname, '..', 'apps', 'web', 'app', 'api', 'panchang');
function installMock(id: string, fromDir: string, exports: unknown) {
  const resolved = require.resolve(id, { paths: [fromDir] });
  const Module = require('module');
  const m = new Module(resolved);
  m.filename = resolved;
  m.loaded = true;
  m.exports = exports;
  require.cache[resolved] = m;
}

const BASE_USER = {
  id: 'px1-user',
  cityName: 'Chennai',
  latitude: 13.0827,
  longitude: 80.2707,
  timezone: 'Asia/Kolkata',
  birthDate: null as Date | null,
  birthTime: null as string | null,
  birthTimezone: null as string | null,
  birthLatitude: null as number | null,
  birthLongitude: null as number | null,
};
let currentUser: typeof BASE_USER | null = { ...BASE_USER };
// AURA-AUTH-SESSION-01-I2: the routes use the database-backed session (user joined, 503 on outage);
// the stub keeps this test's own user (including null -> 404) behind that contract.
const PX1_SESSION_UNAVAILABLE = Symbol('px1.session.unavailable');
installMock('../../../lib/session', apiDir, {
  getSessionFromRequest: async () => ({ userId: 'px1-user' }),
  getSessionWithUserFromRequest: async () => ({ userId: 'px1-user', user: currentUser }),
  SESSION_UNAVAILABLE: PX1_SESSION_UNAVAILABLE,
  sessionUnavailableResponse: () => new Response(JSON.stringify({ error: 'Session verification is temporarily unavailable.' }), { status: 503 }),
});
installMock('../../../lib/db', apiDir, { getUserById: async () => currentUser });

// The month route: allow the test to swap in a throwing month builder.
const panchangDayModulePath = require.resolve('../packages/panchang/src/panchangDay');
const realPanchangDay = require(panchangDayModulePath);
let monthOverride: null | (() => never) = null;
installMock(panchangDayModulePath, __dirname, {
  ...realPanchangDay,
  getMonthOfPanchangSummaries: (p: unknown) => (monthOverride ? monthOverride() : realPanchangDay.getMonthOfPanchangSummaries(p)),
});

const { getPanchangForDate } = realPanchangDay;
const { buildPanchangCalendarDay, civilBirthDateString } = require('../apps/web/lib/panchangCalendarDay');
const { PANCHANG_EXPLANATIONS } = require('../apps/web/lib/panchangCalendarExplanations');
const { SolarNoEventError } = require('../packages/astronomy/src/ephemeris');
const dayRoute = require('../apps/web/app/api/panchang/route');
const monthRoute = require('../apps/web/app/api/panchang/month/route');
// PX-0 approved reference validation set (same list as panchangPx1RankingRegression.test.ts).
const PX0_REFERENCE_CITIES = [
  { name: 'Kollam', latitude: 8.8932, longitude: 76.6141, timezone: 'Asia/Kolkata' },
  { name: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata' },
  { name: 'Varanasi', latitude: 25.3176, longitude: 82.9739, timezone: 'Asia/Kolkata' },
  { name: 'Ujjain', latitude: 23.1765, longitude: 75.7885, timezone: 'Asia/Kolkata' },
  { name: 'Mumbai', latitude: 19.076, longitude: 72.8777, timezone: 'Asia/Kolkata' },
  { name: 'Kathmandu', latitude: 27.7172, longitude: 85.324, timezone: 'Asia/Kathmandu' },
  { name: 'Singapore', latitude: 1.3521, longitude: 103.8198, timezone: 'Asia/Singapore' },
  { name: 'Dubai', latitude: 25.2048, longitude: 55.2708, timezone: 'Asia/Dubai' },
  { name: 'London', latitude: 51.5074, longitude: -0.1278, timezone: 'Europe/London' },
  { name: 'New York', latitude: 40.7128, longitude: -74.006, timezone: 'America/New_York' },
  { name: 'Sydney', latitude: -33.8688, longitude: 151.2093, timezone: 'Australia/Sydney' },
  { name: 'Reykjavik', latitude: 64.1466, longitude: -21.9426, timezone: 'Atlantic/Reykjavik' },
];

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const BIRTH = { birthDate: '1990-06-15', birthTime: '06:30', birthTimezone: 'Asia/Kolkata', birthLatitude: 13.0827, birthLongitude: 80.2707 };
const localParts = (iso: string, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

function req(url: string) {
  const u = new URL(url);
  return { nextUrl: u } as any;
}
async function call(route: any, url: string) {
  const res: Response = await route.GET(req(url));
  const text = await res.text();
  return { status: res.status, cache: res.headers.get('cache-control') ?? '', text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

(async () => {
  // ============ B. builder: separate object, no mutation ============
  const chennai = PX0_REFERENCE_CITIES[1];
  const day = getPanchangForDate({ localDate: '2026-11-29', latitude: chennai.latitude, longitude: chennai.longitude, timezone: chennai.timezone });
  const before = JSON.stringify(day);
  const cal = buildPanchangCalendarDay({ day, cityName: 'Chennai', birth: BIRTH });
  check('B1. buildPanchangCalendarDay never mutates the shared PanchangDay', JSON.stringify(day) === before);
  check('B2. extras are a separate object (no windows[] / panchanga keys)', !('windows' in cal) && !('panchanga' in cal));
  check('B3. basis is stated: local-noon snapshot, Lahiri', cal.basis.convention === 'LOCAL_NOON_SNAPSHOT' && cal.basis.ayanamsa === 'LAHIRI' && cal.basis.referenceInstant === '2026-11-29T06:30:00.000Z');
  const sr = Date.parse(day.solar.sunrise);
  const ss = Date.parse(day.solar.sunset);
  check('B4. solar noon lies between sunrise and sunset', Date.parse(cal.solar.solarNoon) > sr && Date.parse(cal.solar.solarNoon) < ss);
  check('B5. day length matches sunset - sunrise (within 2 min rounding)', Math.abs(cal.solar.dayLengthMinutes - (ss - sr) / 60000) <= 2);
  const abhijit = day.windows.find((w: any) => w.type === 'ABHIJIT');
  const abhijitMid = (Date.parse(abhijit.start) + Date.parse(abhijit.end)) / 2;
  check('B6. solar noon is the same value Abhijit is centred on (same ephemeris)', Math.abs(abhijitMid - Date.parse(cal.solar.solarNoon)) <= 60_000);
  check('B7. location carries the profile city name', cal.location.cityName === 'Chennai' && cal.location.timezone === 'Asia/Kolkata');
  check('B8. blank city name is reported as null, never invented', buildPanchangCalendarDay({ day, cityName: '  ', birth: null }).location.cityName === null);

  // ============ R. Rashi / Sankranti / timezone correctness ============
  const jan14 = getPanchangForDate({ localDate: '2026-01-14', latitude: chennai.latitude, longitude: chennai.longitude, timezone: chennai.timezone });
  const jan14Cal = buildPanchangCalendarDay({ day: jan14, birth: null });
  check('R1. Makara Sankranti is shown on 2026-01-14 in Chennai', jan14Cal.sankranti?.rashi === 'Makara' && localParts(jan14Cal.sankranti!.at, 'Asia/Kolkata') === '2026-01-14');
  check('R2. Sun is still in Dhanu at noon on Sankranti day (Sankranti is after noon), so Kharmas is in effect at noon', jan14Cal.rashi.sun === 'Dhanu' && jan14Cal.observances.kharmas === 'IN_EFFECT');
  const honolulu = { latitude: 21.3069, longitude: -157.8583, timezone: 'Pacific/Honolulu' };
  const hnl13 = buildPanchangCalendarDay({ day: getPanchangForDate({ localDate: '2026-01-13', ...honolulu }), birth: null });
  const hnl14 = buildPanchangCalendarDay({ day: getPanchangForDate({ localDate: '2026-01-14', ...honolulu }), birth: null });
  check('R3. timezone correctness: the same Sankranti instant falls on 13 Jan in Honolulu, not 14 Jan', hnl13.sankranti?.rashi === 'Makara' && hnl14.sankranti === null);
  check('R4. an ordinary date has no Sankranti', cal.sankranti === null);
  check('R5. Sun/Moon Rashi names are real Rashi names', ['Mesha', 'Vrishabha', 'Mithuna', 'Karka', 'Simha', 'Kanya', 'Tula', 'Vrishchika', 'Dhanu', 'Makara', 'Kumbha', 'Meena'].includes(cal.rashi.sun) && ['Mesha', 'Vrishabha', 'Mithuna', 'Karka', 'Simha', 'Kanya', 'Tula', 'Vrishchika', 'Dhanu', 'Makara', 'Kumbha', 'Meena'].includes(cal.rashi.moon));

  // ============ O. observance periods (existing rules only) ============
  const at = (d: string, c = chennai) => buildPanchangCalendarDay({ day: getPanchangForDate({ localDate: d, latitude: c.latitude, longitude: c.longitude, timezone: c.timezone }), birth: null }).observances;
  check('O1. Kharmas in effect on 2026-12-21 (Sun in Dhanu)', at('2026-12-21').kharmas === 'IN_EFFECT');
  check('O2. Kharmas not in effect on 2026-06-21', at('2026-06-21').kharmas === 'NOT_IN_EFFECT');
  check('O3. Chaturmas in effect on 2026-08-10', at('2026-08-10').chaturmas === 'IN_EFFECT');
  check('O4. Chaturmas not in effect on 2026-03-01', at('2026-03-01').chaturmas === 'NOT_IN_EFFECT');
  check('O5. 2026 Adhika month: in effect on 2026-06-01, not on 2026-09-01', at('2026-06-01').adhikaMasa === 'IN_EFFECT' && at('2026-09-01').adhikaMasa === 'NOT_IN_EFFECT');

  // ============ P. personal (existing Tara / Chandra Bala rules) ============
  check('P1. no birth profile -> NO_BIRTH_PROFILE (nothing fabricated)', buildPanchangCalendarDay({ day, birth: null }).personal.status === 'NO_BIRTH_PROFILE');
  check('P2. partial birth profile -> NO_BIRTH_PROFILE', buildPanchangCalendarDay({ day, birth: { ...BIRTH, birthTime: null } }).personal.status === 'NO_BIRTH_PROFILE');
  check('P3. malformed birth time -> INVALID_BIRTH_PROFILE', buildPanchangCalendarDay({ day, birth: { ...BIRTH, birthTime: '25:99' } }).personal.status === 'INVALID_BIRTH_PROFILE');
  const p = cal.personal;
  check('P4. valid profile -> OK with Tara Bala, Chandra Bala (DB0 rule version) and Janma Nakshatra', p.status === 'OK' && p.taraBala.taraNumber >= 1 && p.taraBala.taraNumber <= 9 && p.chandraBala.ruleVersion === 'GOCHAR_MOON_RELATIVE_PARASHARI_V1' && typeof p.janmaNakshatra === 'string');
  // Janma Nakshatra day: build a "birth" at the reference instant itself.
  const sameMoment = buildPanchangCalendarDay({ day, birth: { birthDate: '2026-11-29', birthTime: '12:00', birthTimezone: 'Asia/Kolkata' } }).personal;
  check('P5. birth at the same noon instant -> Janma Nakshatra day, Janma Tara, Chandra Bala house 1', sameMoment.status === 'OK' && sameMoment.isJanmaNakshatraDay && sameMoment.taraBala.name === 'Janma' && sameMoment.chandraBala.houseFromNatalMoon === 1);
  check('P6. civilBirthDateString reads the UTC-midnight surrogate back to the civil date', civilBirthDateString(new Date('1990-06-15T00:00:00.000Z')) === '1990-06-15' && civilBirthDateString('1990-06-15T00:00:00.000Z') === '1990-06-15');

  // ============ V. reference validation set builds everywhere ============
  let built = 0;
  let failures: string[] = [];
  for (const c of PX0_REFERENCE_CITIES) {
    for (const d of ['2026-01-14', '2026-03-29', '2026-06-21', '2026-11-01', '2026-12-21']) {
      try {
        const x = buildPanchangCalendarDay({ day: getPanchangForDate({ localDate: d, latitude: c.latitude, longitude: c.longitude, timezone: c.timezone }), birth: BIRTH });
        if (x.personal.status !== 'OK' || localParts(x.solar.solarNoon, c.timezone) !== d) failures.push(`${c.name} ${d}`);
        built++;
      } catch (e) {
        failures.push(`${c.name} ${d}: ${(e as Error).name}`);
      }
    }
  }
  check(`V1. all ${PX0_REFERENCE_CITIES.length} reference cities x 5 dates build, solar noon on the selected local date (${built} built)`, failures.length === 0);
  if (failures.length) console.log('   ', failures.join('; '));

  // ============ E. explanations: existing content only ============
  const texts = Object.values(PANCHANG_EXPLANATIONS) as string[];
  check('E1. every explanation key has text', texts.every((t) => t.trim().length > 20));
  check('E2. no fear/fate wording or festival claims', texts.every((t) => !/bad luck|danger|negative energy|doom|festival|vrat/i.test(t)));
  check('E3. Brahma explanation documents the fixed 96/48-minute convention and that ranking uses it', /96 to 48 minutes/.test(PANCHANG_EXPLANATIONS.BRAHMA) && /same fixed window/.test(PANCHANG_EXPLANATIONS.BRAHMA));
  check('E5. Muhurtham and caution interpretations are traditional associations, not established effects', /traditionally associated with quiet mental work/.test(PANCHANG_EXPLANATIONS.BRAHMA) && /traditionally regarded as broadly favorable/.test(PANCHANG_EXPLANATIONS.ABHIJIT) && /traditionally associated with friction/.test(PANCHANG_EXPLANATIONS.RAHU_KALAM) && /traditionally associated with friction/.test(PANCHANG_EXPLANATIONS.YAMA) && /traditionally treated with care/.test(PANCHANG_EXPLANATIONS.GULIKA) && texts.every((t) => !/high-friction period|supports quiet/.test(t)));
  // AURA-HOME-FIX-02 (H2 item 7, owner): one spelling across surfaces, the shared "Yama Gandam".
  check('E6. explanations use "daylight midpoint" and the single shared "Yama Gandam" spelling', /daylight midpoint/.test(PANCHANG_EXPLANATIONS.SUN_TIMES) && /daylight midpoint/.test(PANCHANG_EXPLANATIONS.ABHIJIT) && texts.every((t) => !/solar noon|Yamagandam/i.test(t)) && /Yama Gandam/.test(PANCHANG_EXPLANATIONS.YAMA));
  check('E4. basis explanation says values are a noon snapshot (not sunrise)', /12:00 local time/.test(PANCHANG_EXPLANATIONS.BASIS) && /sunrise/.test(PANCHANG_EXPLANATIONS.BASIS));

  // ============ A. day API ============
  currentUser = { ...BASE_USER };
  let r = await call(dayRoute, 'http://localhost/api/panchang?date=2026-11-29');
  const expectedDay = JSON.parse(JSON.stringify(getPanchangForDate({ localDate: '2026-11-29', latitude: 13.0827, longitude: 80.2707, timezone: 'Asia/Kolkata' })));
  const { calendar: apiCalendar, ...apiDay } = r.json ?? {};
  check('A1. day API 200 with a calendar object', r.status === 200 && apiCalendar && apiCalendar.basis.convention === 'LOCAL_NOON_SNAPSHOT');
  check('A2. day API PanchangDay fields are byte-identical to getPanchangForDate', JSON.stringify(apiDay) === JSON.stringify(expectedDay));
  check('A3. day API is private, no-store', /no-store/.test(r.cache) && /private/.test(r.cache));
  check('A4. missing birth profile -> personal NO_BIRTH_PROFILE', apiCalendar?.personal.status === 'NO_BIRTH_PROFILE');
  currentUser = { ...BASE_USER, birthDate: new Date('1990-06-15T00:00:00.000Z'), birthTime: '06:30', birthTimezone: 'Asia/Kolkata', birthLatitude: 13.0827, birthLongitude: 80.2707 };
  r = await call(dayRoute, 'http://localhost/api/panchang?date=2026-11-29');
  check('A5. stored birth profile -> personal OK', r.json?.calendar?.personal.status === 'OK');
  r = await call(dayRoute, 'http://localhost/api/panchang?date=2026-02-30');
  check('A6. invalid date -> 400', r.status === 400);
  currentUser = { ...BASE_USER, latitude: 89.5, longitude: 0, timezone: 'UTC' };
  r = await call(dayRoute, 'http://localhost/api/panchang?date=2026-06-21');
  check('A7. polar day (no sunrise) -> structured 422, no fabricated sunrise', r.status === 422 && r.json?.code === 'SOLAR_NO_EVENT' && !('solar' in (r.json ?? {})));
  currentUser = { ...BASE_USER, latitude: null as any };
  r = await call(dayRoute, 'http://localhost/api/panchang?date=2026-11-29');
  check('A8. no profile location -> 400 asking for a location', r.status === 400 && /location/i.test(r.json?.error ?? ''));

  // ============ M. month API error handling ============
  currentUser = { ...BASE_USER };
  r = await call(monthRoute, 'http://localhost/api/panchang/month?year=2026&month=11');
  check('M1. month API 200 with 30 days', r.status === 200 && r.json?.days?.length === 30);
  monthOverride = () => { throw new Error('INTERNAL secret detail /var/app/x.ts:12'); };
  r = await call(monthRoute, 'http://localhost/api/panchang/month?year=2026&month=11');
  check('M2. unexpected month error -> 500 generic message, raw message NOT exposed', r.status === 500 && !/secret|INTERNAL|\.ts/.test(r.text) && r.json?.error === 'Unable to compute Panchang for that month.');
  monthOverride = () => { throw new SolarNoEventError('polar', 'POLAR_DAY'); };
  r = await call(monthRoute, 'http://localhost/api/panchang/month?year=2026&month=6');
  check('M3. solar no-event in the month -> structured 422 (same mapping as the day route)', r.status === 422 && r.json?.code === 'SOLAR_NO_EVENT');
  monthOverride = null;
  r = await call(monthRoute, 'http://localhost/api/panchang/month?year=2026&month=13');
  check('M4. invalid month -> 400', r.status === 400);

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL PX-1 CALENDAR DAY CHECKS PASSED' : 'SOME PX-1 CALENDAR DAY CHECKS FAILED');
  process.exit(allPassed ? 0 : 1);
})();
