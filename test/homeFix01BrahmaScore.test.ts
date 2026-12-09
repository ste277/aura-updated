/**
 * AURA-HOME-FIX-01 -- Home showed "Timing Unavailable / Solar timing could
 * not be computed" for the whole Brahma Muhurtham window, every day, at every
 * location, although solar timing was computed correctly. Root cause:
 * scoreEngine.ts's energyProfileForWindowType() had no BRAHMA case, and
 * PA-3C-C1B-01 (#311) turned its `default` into a null "unrecognized" score,
 * which getWindowTone() then rendered with the solar-failure copy.
 *
 * Pure (no DB, no DOM). Runs the REAL Home pipeline page.tsx uses:
 * computeSolarEphemeris -> computePanchangWindows -> getActiveWindow
 * (or 'UNAVAILABLE' when solar throws) -> computeDailyEnergyInsight ->
 * getWindowTone -> toneToStatusTone.
 *
 *   npx ts-node test/homeFix01BrahmaScore.test.ts
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as ts from 'typescript';
import { computeSolarEphemeris, isSolarError } from '../packages/astronomy/src/ephemeris';
import {
  ALL_SOLAR_WINDOW_TYPES,
  computePanchangWindows,
  getActiveWindow,
  type SolarWindowType,
  type WeekdayIndex,
  type WindowSpan,
} from '../packages/panchang/src/windows';
import { computeDailyEnergyInsight, energyProfileForWindowType } from '../apps/web/lib/scoreEngine';
import { getWindowTone, getHeroHeadline, toneToStatusTone, UNAVAILABLE_TONE_COLOR } from '../apps/web/components/HomeDashboard';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note) : ''}`);
  if (!ok) failures++;
}

const SOLAR_FAILURE_COPY = /solar timing could not be computed/i;

/** page.tsx's own Home derivation, minute-of-day in the location's zone. */
function homeAt(p: { lat: number; lon: number; timeZone: string; instant: Date }) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: p.timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23', weekday: 'short',
    }).formatToParts(p.instant).map((x) => [x.type, x.value])
  );
  const offsetPart = new Intl.DateTimeFormat('en-US', { timeZone: p.timeZone, timeZoneName: 'shortOffset' })
    .formatToParts(p.instant).find((x) => x.type === 'timeZoneName')!.value;
  const m = offsetPart.match(/GMT([+-])(\d+)(?::(\d+))?/);
  const tzOffsetMinutes = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday) as WeekdayIndex;
  let solar: ReturnType<typeof computeSolarEphemeris> | null;
  let solarError: unknown = null;
  try {
    solar = computeSolarEphemeris({ year: +parts.year, month: +parts.month, day: +parts.day, latitude: p.lat, longitude: p.lon, tzOffsetMinutes });
  } catch (err) {
    if (!isSolarError(err)) throw err;
    solar = null;
    solarError = err;
  }
  const windows: WindowSpan[] = solar ? computePanchangWindows(solar, weekday) : [];
  return { solar, solarError, windows, weekday, minute: +parts.hour * 60 + +parts.minute, tzOffsetMinutes };
}

function presentAt(windows: WindowSpan[], solarOk: boolean, minute: number) {
  const activeType: SolarWindowType = solarOk ? getActiveWindow(windows, minute) : 'UNAVAILABLE';
  const insight = computeDailyEnergyInsight(windows, activeType, minute);
  const tone = getWindowTone(insight.score, activeType);
  return { activeType, insight, tone, badge: toneToStatusTone(tone.color), headline: getHeroHeadline(activeType) };
}

// ---------------------------------------------------------------------------
// 1. Every recognised window type
// ---------------------------------------------------------------------------
const EXPECTED_SCORES: Record<SolarWindowType, number | null> = {
  BRAHMA: 7.8, // restored pre-#311 value (Option A)
  ABHIJIT: 9.5, // unchanged
  RAHU_KALAM: 3.5, // unchanged
  YAMA: 4.2, // unchanged
  GULIKA: 6.0, // unchanged
  NEUTRAL: 7.8, // unchanged
  UNAVAILABLE: null, // genuine solar no-event: never a number
};
check('ALL_SOLAR_WINDOW_TYPES still has exactly the 7 known members', ALL_SOLAR_WINDOW_TYPES.length === 7 && ALL_SOLAR_WINDOW_TYPES.every((t) => t in EXPECTED_SCORES));
for (const type of ALL_SOLAR_WINDOW_TYPES) {
  const profile = energyProfileForWindowType(type);
  check(`[${type}] score is exactly ${EXPECTED_SCORES[type]}`, profile.score === EXPECTED_SCORES[type], profile.score);
  const tone = getWindowTone(profile.score, type);
  if (type === 'UNAVAILABLE') {
    check(`[${type}] tone is the solar-failure state`, tone.label === 'Timing Unavailable' && SOLAR_FAILURE_COPY.test(tone.description));
  } else {
    check(`[${type}] computed window never renders as Unavailable`, tone.pill !== 'Unavailable' && !SOLAR_FAILURE_COPY.test(tone.description), tone);
    check(`[${type}] themeText is never the "Unrecognized" fallback`, !/unrecognized/i.test(profile.themeText));
  }
}
check('BRAHMA tone is "Strong Window / Best Time" (pre-#311 rendering of 7.8)', getWindowTone(7.8, 'BRAHMA').pill === 'Best Time');
check('BRAHMA hero headline unchanged', getHeroHeadline('BRAHMA') === 'Quiet time for clarity and reflection');

// ---------------------------------------------------------------------------
// 2. Chennai, 2026-12-09 05:17 IST -- the reported Production instant
// ---------------------------------------------------------------------------
{
  const instant = new Date('2026-12-08T23:47:00Z'); // 05:17 IST
  const day = homeAt({ lat: 13.0827, lon: 80.2707, timeZone: 'Asia/Kolkata', instant });
  const brahma = day.windows.find((w) => w.type === 'BRAHMA')!;
  const abhijit = day.windows.find((w) => w.type === 'ABHIJIT')!;
  check('Chennai: solar computed (no solar error)', day.solar !== null && day.solarError === null);
  check('Chennai: Brahma 04:43-05:31, Abhijit 11:38-12:24 (Panchangam unchanged)', brahma.startMinutes === 283 && brahma.endMinutes === 331 && abhijit.startMinutes === 698 && abhijit.endMinutes === 744, { brahma, abhijit });
  const h = presentAt(day.windows, true, day.minute);
  check('Chennai 05:17: active window is BRAHMA', h.activeType === 'BRAHMA' && day.minute === 317);
  check('Chennai 05:17: energy score is 7.8, stars 4 (was null)', h.insight.score === 7.8 && h.insight.stars === 4, h.insight);
  check('Chennai 05:17: tone is not Unavailable and never claims solar failure', h.tone.pill !== 'Unavailable' && !SOLAR_FAILURE_COPY.test(h.tone.description), h.tone);
  check('Chennai 05:17: badge is a judgment tone, not neutral', h.badge === 'positive');
}

// ---------------------------------------------------------------------------
// 3. Brahma window entry/exit boundaries (getActiveWindow is end-inclusive)
// ---------------------------------------------------------------------------
{
  const day = homeAt({ lat: 13.0827, lon: 80.2707, timeZone: 'Asia/Kolkata', instant: new Date('2026-12-08T23:47:00Z') });
  const b = day.windows.find((w) => w.type === 'BRAHMA')!;
  const cases: Array<[string, number, SolarWindowType]> = [
    ['one minute before entry', b.startMinutes - 1, 'NEUTRAL'],
    ['entry minute', b.startMinutes, 'BRAHMA'],
    ['one minute after entry', b.startMinutes + 1, 'BRAHMA'],
    ['one minute before exit', b.endMinutes - 1, 'BRAHMA'],
    ['exit minute (inclusive)', b.endMinutes, 'BRAHMA'],
    ['one minute after exit', b.endMinutes + 1, 'NEUTRAL'],
  ];
  for (const [label, minute, expected] of cases) {
    const h = presentAt(day.windows, true, minute);
    check(`Brahma boundary, ${label} (${minute}): active ${expected}, numeric score, not Unavailable`,
      h.activeType === expected && typeof h.insight.score === 'number' && h.tone.pill !== 'Unavailable', { activeType: h.activeType, score: h.insight.score });
  }
  // The evening before: the upcoming window is Brahma -- its nextShift score must be real too.
  const evening = computeDailyEnergyInsight(day.windows, 'NEUTRAL', 1300);
  const morning = computeDailyEnergyInsight(day.windows, 'NEUTRAL', 200);
  check('nextShift when the next window is Brahma (02:00) carries 7.8, not null', /brahma/i.test(morning.nextShift.windowName) && morning.nextShift.score === 7.8, morning.nextShift);
  check('nextShift after the last window wraps to Brahma with 7.8', /brahma/i.test(evening.nextShift.windowName) && evening.nextShift.score === 7.8, evening.nextShift);
}

// ---------------------------------------------------------------------------
// 4. Multiple locations and timezones: calculated availability == Home
//    presentation for EVERY minute of the day
// ---------------------------------------------------------------------------
const LOCATIONS = [
  { name: 'Chennai', lat: 13.0827, lon: 80.2707, timeZone: 'Asia/Kolkata', iso: '2026-12-09T06:00:00Z' },
  { name: 'Mumbai', lat: 19.076, lon: 72.8777, timeZone: 'Asia/Kolkata', iso: '2026-06-21T06:00:00Z' },
  { name: 'Kathmandu (+05:45)', lat: 27.7172, lon: 85.324, timeZone: 'Asia/Kathmandu', iso: '2026-12-09T06:00:00Z' },
  { name: 'London (BST)', lat: 51.5074, lon: -0.1278, timeZone: 'Europe/London', iso: '2026-07-01T12:00:00Z' },
  { name: 'New York (EST)', lat: 40.7128, lon: -74.006, timeZone: 'America/New_York', iso: '2026-12-09T17:00:00Z' },
  { name: 'Sydney (AEDT)', lat: -33.8688, lon: 151.2093, timeZone: 'Australia/Sydney', iso: '2026-12-09T02:00:00Z' },
  { name: 'Reykjavik (high latitude, short day)', lat: 64.1466, lon: -21.9426, timeZone: 'Atlantic/Reykjavik', iso: '2026-12-09T12:00:00Z' },
];
for (const loc of LOCATIONS) {
  const day = homeAt({ lat: loc.lat, lon: loc.lon, timeZone: loc.timeZone, instant: new Date(loc.iso) });
  check(`${loc.name}: solar computed`, day.solar !== null);
  if (!day.solar) continue;
  let mismatches = 0;
  let brahmaMinutes = 0;
  const firstBad: unknown[] = [];
  for (let minute = 0; minute < 1440; minute++) {
    const h = presentAt(day.windows, true, minute);
    if (h.activeType === 'BRAHMA') brahmaMinutes++;
    const consistent = h.activeType !== 'UNAVAILABLE' && typeof h.insight.score === 'number' && h.tone.pill !== 'Unavailable' && h.badge !== 'neutral' && !SOLAR_FAILURE_COPY.test(h.tone.description);
    if (!consistent) { mismatches++; if (firstBad.length < 2) firstBad.push({ minute, activeType: h.activeType, score: h.insight.score, pill: h.tone.pill }); }
  }
  check(`${loc.name}: Brahma is reached (${brahmaMinutes} min) and all 1440 minutes present as available`, brahmaMinutes > 0 && mismatches === 0, firstBad);
}

// ---------------------------------------------------------------------------
// 5. Genuine solar calculation failure (polar night) stays the solar state
// ---------------------------------------------------------------------------
{
  const day = homeAt({ lat: 78.2232, lon: 15.6267, timeZone: 'Arctic/Longyearbyen', instant: new Date('2026-12-21T10:00:00Z') });
  check('Svalbard, 21 Dec: computeSolarEphemeris raises a typed solar error (polar night)', day.solar === null && isSolarError(day.solarError));
  const h = presentAt(day.windows, false, day.minute);
  check('Polar night: activeType UNAVAILABLE, score null, stars null', h.activeType === 'UNAVAILABLE' && h.insight.score === null && h.insight.stars === null);
  check('Polar night: tone keeps the solar-failure copy', h.tone.label === 'Timing Unavailable' && SOLAR_FAILURE_COPY.test(h.tone.description));
  check('Polar night: neutral styling (neutral colour and neutral badge, never positive)', h.tone.color === UNAVAILABLE_TONE_COLOR && h.badge === 'neutral');
  check('Polar night: hero headline is the solar-unavailable one', /solar timing unavailable/i.test(h.headline));
}

// ---------------------------------------------------------------------------
// 6. Missing or unsupported score (unrecognized runtime window string)
// ---------------------------------------------------------------------------
{
  const bogus = 'VIJAYA_UNKNOWN' as unknown as SolarWindowType;
  const p = energyProfileForWindowType(bogus);
  check('Unsupported type: score null, never NEUTRAL\'s 7.8', p.score === null && /unrecognized/i.test(p.themeText));
  const tone = getWindowTone(null, 'SOMETHING_NEW');
  check('Missing score: distinct "Rating Unavailable" label, not the solar-failure label', tone.label === 'Rating Unavailable' && tone.pill === 'Unavailable');
  check('Missing score: never claims solar timing failed', !SOLAR_FAILURE_COPY.test(tone.description) && !/solar/i.test(tone.description), tone.description);
  check('Missing score: neutral styling', tone.color === UNAVAILABLE_TONE_COLOR && toneToStatusTone(tone.color) === 'neutral');
  check('Missing score on a known computed window name is also a rating gap, not a solar failure', !SOLAR_FAILURE_COPY.test(getWindowTone(null, 'BRAHMA').description));
  const upcomingUnknown = computeDailyEnergyInsight([{ type: bogus, label: 'X', startMinutes: 600, endMinutes: 650 } as WindowSpan], 'NEUTRAL', 500);
  check('Unsupported upcoming window: nextShift score null (no fabricated number)', upcomingUnknown.nextShift.score === null);
  check('Judgment badges unchanged: caution red -> danger, Flexible blue -> info, Light yellow -> caution, green -> positive',
    toneToStatusTone('#fb6b6b') === 'danger' && toneToStatusTone('#38bdf8') === 'info' && toneToStatusTone('#facc15') === 'caution' && toneToStatusTone('#4ade80') === 'positive');
}

// ---------------------------------------------------------------------------
// 7. Compile-time exhaustiveness: removing any case must be a type error
// ---------------------------------------------------------------------------
{
  const enginePath = path.join(__dirname, '..', 'apps', 'web', 'lib', 'scoreEngine.ts');
  const windowsPath = path.join(__dirname, '..', 'packages', 'panchang', 'src', 'windows');
  const original = fs.readFileSync(enginePath, 'utf8').replace(/'\.\.\/\.\.\/\.\.\/packages\/panchang\/src\/windows'/, JSON.stringify(windowsPath));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-fix-01-'));
  const typeErrors = (source: string) => {
    const file = path.join(dir, `engine-${Math.random().toString(36).slice(2)}.ts`);
    fs.writeFileSync(file, source);
    const program = ts.createProgram([file], { strict: true, noEmit: true, target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, skipLibCheck: true });
    return ts.getPreEmitDiagnostics(program).filter((d) => d.file?.fileName === file).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  };
  check('Exhaustiveness control: the shipped scoreEngine.ts type-checks cleanly', typeErrors(original).length === 0, typeErrors(original));
  for (const type of ALL_SOLAR_WINDOW_TYPES) {
    const caseRe = new RegExp(`\\n    case '${type}':(?: \\/\\/[^\\n]*)?\\n`);
    check(`Exhaustiveness: the ${type} case is present`, caseRe.test(original));
    // Comment out the case label (whole line), leaving the body in place:
    // for a later case the body joins the previous case; for the FIRST case
    // it would sit before any label, a syntax error -- so there the label
    // is replaced by an unrelated dummy case instead. Either way the file
    // stays syntactically valid and only the exhaustiveness error remains.
    const isFirst = new RegExp(`switch \\(type\\) \\{\\n    case '${type}':`).test(original);
    const mutated = original.replace(caseRe, isFirst ? `\n    case ('__removed_${type}__' as never):\n` : `\n    // case '${type}': (removed by mutation test)\n`);
    const errors = typeErrors(mutated);
    const diags = errors.join('\n');
    check(`Exhaustiveness: removing the ${type} case is a compile error ("not assignable to type 'never'")`, /not assignable to type 'never'/.test(diags), errors);
    check(`Exhaustiveness: the ${type} mutation is syntactically valid (no unrelated parse error masks the result)`, errors.length === 1, errors);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failures === 0 ? '\nALL HOME-FIX-01 BRAHMA SCORE CHECKS PASSED' : `\n${failures} HOME-FIX-01 CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
