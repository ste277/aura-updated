// AURA-PANCHANG-EXPLORE-01 PX-1 -- ranking-facing regression guard.
//
// Run with: npx ts-node test/panchangPx1RankingRegression.test.ts
//
// PX-1 adds a display-only presentation layer for Explore -> Panchang
// Calendar. It must NOT change anything ranking reads. This test compares the
// ranking-facing outputs below against a golden fixture that was captured on
// UNMODIFIED origin/main 300acadd, before any PX-1 code existed:
//   - getPanchangForDate() (the full PanchangDay, including windows[])
//   - getGoodForDayCategories() (Aura Fit over day.windows, no personal context)
//   - getMonthOfPanchangSummaries() (month grid source)
// for the approved PX-0 reference validation set (12 cities) across DST
// changes, solstices, a Sankranti and Kharmas dates.
//
// Re-capture ONLY with explicit authorisation for a ranking change:
//   PX1_WRITE_GOLDEN=1 npx ts-node test/panchangPx1RankingRegression.test.ts
import * as fs from 'fs';
import * as path from 'path';
import { getMonthOfPanchangSummaries, getPanchangForDate } from '../packages/panchang/src/panchangDay';
import { getGoodForDayCategories } from '../packages/recommendation/src/dayActivitySuggestions';

export const PX0_REFERENCE_CITIES = [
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
] as const;

// Makara Sankranti, US DST start, UK DST start, June solstice, UK DST end,
// US DST end, an ordinary Kharmas-free day, a Dhanu (Kharmas) day.
const REFERENCE_DATES = ['2026-01-14', '2026-03-08', '2026-03-29', '2026-06-21', '2026-10-25', '2026-11-01', '2026-11-29', '2026-12-21'];
const MONTH_CASES = [
  { city: 'Chennai', year: 2026, month: 11 },
  { city: 'London', year: 2026, month: 3 },
];

const GOLDEN_PATH = path.join(__dirname, 'fixtures', 'panchangPx1RankingGolden.json');

function computeCurrent() {
  const days: Record<string, unknown> = {};
  for (const city of PX0_REFERENCE_CITIES) {
    for (const localDate of REFERENCE_DATES) {
      const day = getPanchangForDate({ localDate, latitude: city.latitude, longitude: city.longitude, timezone: city.timezone });
      days[`${city.name}|${localDate}`] = { day, goodFor: getGoodForDayCategories(day) };
    }
  }
  const months: Record<string, unknown> = {};
  for (const m of MONTH_CASES) {
    const city = PX0_REFERENCE_CITIES.find((c) => c.name === m.city)!;
    months[`${m.city}|${m.year}-${m.month}`] = getMonthOfPanchangSummaries({ year: m.year, month: m.month, latitude: city.latitude, longitude: city.longitude, timezone: city.timezone });
  }
  return { capturedOn: 'origin/main 300acadd (pre-PX-1)', days, months };
}

const current = computeCurrent();

if (process.env.PX1_WRITE_GOLDEN === '1') {
  fs.mkdirSync(path.dirname(GOLDEN_PATH), { recursive: true });
  fs.writeFileSync(GOLDEN_PATH, JSON.stringify(current, null, 1) + '\n');
  console.log(`Wrote ${GOLDEN_PATH}`);
  process.exit(0);
}

let allPassed = true;
function check(label: string, condition: boolean) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const golden = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')) as ReturnType<typeof computeCurrent>;
const currentJson = JSON.parse(JSON.stringify(current)) as typeof golden;

check(`golden fixture covers ${PX0_REFERENCE_CITIES.length} cities x ${REFERENCE_DATES.length} dates`, Object.keys(golden.days).length === PX0_REFERENCE_CITIES.length * REFERENCE_DATES.length);
for (const key of Object.keys(golden.days)) {
  check(`getPanchangForDate + Good for unchanged: ${key}`, JSON.stringify(currentJson.days[key]) === JSON.stringify(golden.days[key]));
}
for (const key of Object.keys(golden.months)) {
  check(`getMonthOfPanchangSummaries unchanged: ${key}`, JSON.stringify(currentJson.months[key]) === JSON.stringify(golden.months[key]));
}

console.log(allPassed ? '\nALL PX-1 RANKING REGRESSION CHECKS PASSED' : '\nSOME PX-1 RANKING REGRESSION CHECKS FAILED');
process.exit(allPassed ? 0 : 1);
