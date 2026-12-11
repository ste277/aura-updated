/**
 * AURA-PANCHANG-EXPLORE-01 PX-1 -- the mounted Selected Day screen
 * (PanchangCalendarView, React 18 + jsdom, shared harness) and the Find a
 * Time hand-off into the mounted PlanWithAuraView.
 *
 *   npx ts-node --project tsconfig.jsdom-tests.json test/panchangPx1SelectedDayJsdom.test.ts
 *
 * The fetch mock answers /api/panchang and /api/panchang/month from the REAL
 * calculations (getPanchangForDate, buildPanchangCalendarDay,
 * getMonthOfPanchangSummaries), so what is rendered is what the API would
 * return. Fixed dates far from "today" are used, so the result does not
 * depend on the wall clock (only the Today button reads it, and that check
 * accepts the date before or after the click).
 */
import { React, mount, click, flush } from './jsdomReactHarness';
import { getMonthOfPanchangSummaries, getPanchangForDate } from '../packages/panchang/src/panchangDay';
import { getDatePartsInTimezone } from '../packages/panchang/src/localDate';

const { buildPanchangCalendarDay } = require('../apps/web/lib/panchangCalendarDay');
const { PanchangCalendarView, formatUntil, shiftDateStr, formatDayLength } = require('../apps/web/components/PanchangCalendarView');
const { PlanWithAuraView } = require('../apps/web/components/PlanWithAuraView');
import { verifyClientSessionForTests } from './clientSessionTestSupport';
// I2-R9: the component under test runs inside a verified client session (Home's shell does this in the app).
verifyClientSessionForTests();

let allPassed = true;
let count = 0;
function check(label: string, condition: boolean) {
  count++;
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) allPassed = false;
}

const TZ = 'Asia/Kolkata';
const LOC = { latitude: 13.0827, longitude: 80.2707, timezone: TZ };
const BIRTH = { birthDate: '1990-06-15', birthTime: '06:30', birthTimezone: TZ };

const scenario = {
  withBirth: true,
  calendarNull: false,
  dayErrorDates: new Set<string>(),
  monthError: false,
};
const urls: string[] = [];
const json = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
(global as any).fetch = (url: string) => {
  urls.push(url);
  const u = new URL(url, 'http://localhost');
  if (u.pathname === '/api/panchang/month') {
    if (scenario.monthError) return Promise.resolve(json(500, { error: 'Unable to compute Panchang for that month.' }));
    const days = getMonthOfPanchangSummaries({ year: Number(u.searchParams.get('year')), month: Number(u.searchParams.get('month')), ...LOC });
    return Promise.resolve(json(200, { days }));
  }
  if (u.pathname === '/api/panchang') {
    const date = u.searchParams.get('date')!;
    if (scenario.dayErrorDates.has(date)) return Promise.resolve(json(500, { error: 'Unable to compute Panchang for that date.' }));
    const day = getPanchangForDate({ localDate: date, ...LOC });
    const calendar = scenario.calendarNull ? null : buildPanchangCalendarDay({ day, cityName: 'Chennai', birth: scenario.withBirth ? BIRTH : null });
    return Promise.resolve(json(200, JSON.parse(JSON.stringify({ ...day, calendar }))));
  }
  if (url === '/api/plans' || url === '/api/goals') return Promise.resolve(json(200, []));
  return new Promise(() => {});
};
(global as any).requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
(window as any).scrollTo = () => {};

const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ');
const buttonByText = (root: HTMLElement, t: string) => Array.from(root.querySelectorAll('button')).find((b) => text(b).trim().startsWith(t)) as HTMLButtonElement | undefined;
const buttonByLabel = (root: HTMLElement, label: string) => root.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;
const card = (root: HTMLElement, id: string) => root.querySelector(`[data-panchang-card="${id}"]`);
const lastDayUrl = () => [...urls].reverse().find((x) => x.startsWith('/api/panchang?date='));
const lastMonthUrl = () => [...urls].reverse().find((x) => x.startsWith('/api/panchang/month'));

(async () => {
  // ============ U. pure helpers ============
  check('U1. shiftDateStr crosses month and year boundaries', shiftDateStr('2026-11-30', 1) === '2026-12-01' && shiftDateStr('2027-01-01', -1) === '2026-12-31' && shiftDateStr('2028-02-28', 1) === '2028-02-29');
  check('U2. formatUntil same-day has no date suffix', formatUntil('2026-11-29T15:00:00.000Z', '2026-11-29', TZ) === 'until 8:30 PM');
  check('U3. formatUntil overnight names the following date (PX-0 decision 5)', formatUntil('2026-11-29T21:42:00.000Z', '2026-11-29', TZ) === 'until 3:12 AM · Mon, Nov 30');
  check('U4. formatUntil uses the location timezone, not the process timezone', formatUntil('2026-11-29T21:42:00.000Z', '2026-11-29', 'America/New_York') === 'until 4:42 PM');
  check('U5. formatDayLength', formatDayLength(688) === '11 h 28 min' && formatDayLength(60) === '1 h 00 min');

  // ============ S. mounted screen, future date, with birth profile ============
  const findTimeCalls: Array<{ date: string; activityId?: string }> = [];
  let birthProfileOpened = 0;
  const FUTURE = '2027-01-14';
  const props = (date: string, key: number) => ({
    timezone: TZ,
    onBack: () => {},
    onFindTime: (h: { date: string; activityId?: string }) => findTimeCalls.push(h),
    onOpenBirthProfile: () => { birthProfileOpened++; },
    initialSelectedDate: date,
    initialSelectedDateKey: key,
  });
  const h = await mount(React.createElement(PanchangCalendarView, props(FUTURE, 1)));
  const root = h.container;
  await settle();
  check('S1. fetches the selected date and its month', lastDayUrl() === `/api/panchang?date=${FUTURE}` && lastMonthUrl() === '/api/panchang/month?year=2027&month=1');
  for (const id of ['header', 'limbs', 'sun-moon', 'favorable', 'caution', 'personal', 'plan']) {
    check(`S2. card rendered: ${id}`, Boolean(card(root, id)));
  }
  const header = text(card(root, 'header'));
  check('S3. header shows the profile location and states the noon/Lahiri basis', /Chennai · Asia\/Kolkata/.test(header) && /12:00 local time · Lahiri/.test(header));
  const limbs = text(card(root, 'limbs'));
  const expected = getPanchangForDate({ localDate: FUTURE, ...LOC });
  check('S4. five limbs + Paksha shown with the API values', [expected.panchanga.vara, expected.panchanga.tithi.name, `${expected.panchanga.tithi.paksha} Paksha`, expected.panchanga.nakshatra.name, expected.panchanga.yoga.name, expected.panchanga.karana.name].every((v) => limbs.includes(v)));
  const sunMoon = text(card(root, 'sun-moon'));
  check('S5. Sun & Moon card shows sunrise, sunset, daylight midpoint, day length, Surya and Chandra Rashi', ['Sunrise', 'Sunset', 'Daylight midpoint', 'Day length', 'Surya Rashi', 'Chandra Rashi'].every((v) => sunMoon.includes(v)));
  check('S6. Makara Sankranti on 2027-01-14 is shown', /Sun enters Makara/.test(sunMoon));
  check('S7. Muhurtham and caution cards show the existing five windows', /Brahma Muhurtham/.test(text(card(root, 'favorable'))) && /Abhijit Muhurtham/.test(text(card(root, 'favorable'))) && ['Rahu Kalam', 'Yama Gandam', 'Gulika Kalam'].every((v) => text(card(root, 'caution')).includes(v)));
  check('S8. Kharmas (Sun in Dhanu at noon) is listed under periods in effect', /Kharmas/.test(text(card(root, 'observances'))));
  const personal = text(card(root, 'personal'));
  check('S9. Your Personal Panchang: Janma Nakshatra, Tara Balam, Chandra Balam', /Janma Nakshatra/.test(personal) && /Tara Balam/.test(personal) && /Chandra Balam/.test(personal));
  // Owner wording review (64004).
  const all = text(root);
  check('W1. card titles: "Your Personal Panchang" and "Traditionally Suitable Activities" (old titles gone)', /Your Personal Panchang/.test(personal) && /Traditionally Suitable Activities/.test(text(card(root, 'plan'))) && !/For you/.test(all) && !/Good for this day/.test(all));
  check('W2. explanation toggles read "Learn more" (never "What is this?")', root.querySelectorAll('[data-panchang-card] button[aria-expanded]').length >= 6 && Array.from(root.querySelectorAll('[data-panchang-card] button[aria-expanded]')).every((b) => text(b).trim() === 'Learn more') && !/What is this\?/.test(all));
  check('W3. "Solar noon" is shown as "Daylight midpoint"', /Daylight midpoint/.test(sunMoon) && !/Solar noon/i.test(all));
  // AURA-HOME-FIX-02 (H2 item 7, owner): the shared spelling is "Yama Gandam" on every surface.
  check('W4. Yama Gandam spelled one way everywhere, including overlap warnings', !/Yamagandam/.test(all) && /Yama Gandam/.test(text(card(root, 'caution'))));
  // 2027-01-14 with the synthetic birth profile is a Vipat Tara (less supportive).
  check('W5. a less-supportive Tara reads "Traditionally less supportive"', /Vipat Tara/.test(personal) && /Traditionally less supportive/.test(personal));

  // Expandable explanations
  const limbsToggle = card(root, 'limbs')!.querySelector('button[aria-expanded]') as HTMLButtonElement;
  check('S10. explanation toggle starts collapsed', limbsToggle.getAttribute('aria-expanded') === 'false' && !/A lunar day/.test(text(card(root, 'limbs'))));
  await click(limbsToggle);
  check('S11. expanding shows explanations including the noon-basis note', limbsToggle.getAttribute('aria-expanded') === 'true' && /A lunar day/.test(text(card(root, 'limbs'))) && /value at sunrise/.test(text(card(root, 'limbs'))));
  const favToggle = card(root, 'favorable')!.querySelector('button[aria-expanded]') as HTMLButtonElement;
  await click(favToggle);
  check('S12. Brahma convention (fixed 96/48 min) is documented on screen', /96 to 48 minutes/.test(text(card(root, 'favorable'))));

  // Find a Time
  const plan = card(root, 'plan') as HTMLElement;
  const chips = Array.from(plan.querySelectorAll('button[aria-label^="Find a time for"]')) as HTMLButtonElement[];
  const generic = buttonByText(plan, 'Find a time on this day');
  check('S13. Find a time on this day is offered for a future date', Boolean(generic));
  if (generic) await click(generic);
  check('S14. generic Find a Time hands off the selected date with no activity', findTimeCalls.length === 1 && findTimeCalls[0].date === FUTURE && findTimeCalls[0].activityId === undefined);
  if (chips.length > 0) {
    await click(chips[0]);
    check('S15. a Good-for chip hands off the date and its activity id', findTimeCalls.length === 2 && findTimeCalls[1].date === FUTURE && typeof findTimeCalls[1].activityId === 'string');
  } else {
    check('S15. (no Good-for category this day) chips absent, generic CTA still present', Boolean(generic));
  }

  // Day navigation
  await click(buttonByLabel(root, 'Next day')!);
  await settle();
  check('S16. Next day fetches the following date', lastDayUrl() === '/api/panchang?date=2027-01-15');
  await click(buttonByLabel(root, 'Previous day')!);
  await click(buttonByLabel(root, 'Previous day')!);
  await settle();
  check('S17. Previous day twice lands on the day before the start', lastDayUrl() === '/api/panchang?date=2027-01-13');

  // Month boundary crossing moves the grid
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-01-31', 2)));
  await settle();
  await click(buttonByLabel(root, 'Next day')!);
  await settle();
  check('S18. crossing a month boundary moves the month grid too', lastDayUrl() === '/api/panchang?date=2027-02-01' && lastMonthUrl() === '/api/panchang/month?year=2027&month=2');

  // Today
  const todayBefore = getDatePartsInTimezone(TZ, new Date()).dateStr;
  await click(buttonByLabel(root, 'Go to today')!);
  await settle();
  const todayAfter = getDatePartsInTimezone(TZ, new Date()).dateStr;
  check('S19. Today returns to the current local date', lastDayUrl() === `/api/panchang?date=${todayBefore}` || lastDayUrl() === `/api/panchang?date=${todayAfter}`);

  // ============ G. Good-for chips hand off their activity ============
  // 2027-01-05 (Chennai) has exactly one Good-for category (Learning) with
  // the real, unchanged Aura Fit scoring.
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-01-05', 21)));
  await settle();
  const goodPlan = card(root, 'plan') as HTMLElement;
  const goodChips = Array.from(goodPlan.querySelectorAll('button[aria-label^="Find a time for"]')) as HTMLButtonElement[];
  check('G1. Good-for chips are tappable Find a Time buttons', goodChips.length === 1 && /Learning/.test(text(goodChips[0])));
  const before = findTimeCalls.length;
  if (goodChips[0]) await click(goodChips[0]);
  check('G2. tapping a chip hands off that date and its catalog activity id', findTimeCalls.length === before + 1 && findTimeCalls[before].date === '2027-01-05' && findTimeCalls[before].activityId === 'learning');

  // ============ W6. overlap warning uses the standard spelling ============
  // 2026-11-30 (Chennai): Abhijit overlaps Yama Gandam.
  await h.rerender(React.createElement(PanchangCalendarView, props('2026-11-30', 22)));
  await settle();
  const fav = text(card(root, 'favorable'));
  check('W6. overlap warning names the shared "Yama Gandam" (no second spelling)', /overlaps Yama Gandam/.test(fav) && !/Yamagandam/.test(text(root)));

  // ============ P. past date: no Find a Time ============
  await h.rerender(React.createElement(PanchangCalendarView, props('2025-03-10', 3)));
  await settle();
  const pastPlan = card(root, 'plan') as HTMLElement;
  check('P1. past date: no Find a Time buttons, explanation shown', !buttonByText(pastPlan, 'Find a time on this day') && pastPlan.querySelectorAll('button[aria-label^="Find a time for"]').length === 0 && /isn.t offered for past dates/.test(text(pastPlan)));

  // ============ B. missing birth profile ============
  scenario.withBirth = false;
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-03-01', 4)));
  await settle();
  const noBirth = card(root, 'personal') as HTMLElement;
  check('B1. no birth profile: invitation copy, no Tara/Chandra values', /Add your birth date, time and place/.test(text(noBirth)) && !/House \d+ from your Moon/.test(text(noBirth)));
  await click(buttonByText(noBirth, 'Open Birth Profile')!);
  check('B2. Open Birth Profile calls back', birthProfileOpened === 1);
  scenario.withBirth = true;

  // ============ D. unavailable extras / API errors ============
  scenario.calendarNull = true;
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-03-02', 5)));
  await settle();
  check('D1. calendar extras null: the day still renders, extras say unavailable (nothing invented)', /Sunrise/.test(text(card(root, 'sun-moon'))) && !/Daylight midpoint/.test(text(card(root, 'sun-moon'))) && /aren.t available/.test(text(card(root, 'sun-moon'))) && /aren.t available/.test(text(card(root, 'personal'))));
  scenario.calendarNull = false;

  scenario.dayErrorDates.add('2027-03-03');
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-03-03', 6)));
  await settle();
  check('D2. day API error shows the API\'s safe message and no day cards', /Unable to compute Panchang for that date\./.test(text(root)) && !card(root, 'limbs'));
  await click(buttonByLabel(root, 'Next day')!);
  await settle();
  check('D3. navigation still works after an error', Boolean(card(root, 'limbs')) && lastDayUrl() === '/api/panchang?date=2027-03-04');

  scenario.monthError = true;
  await h.rerender(React.createElement(PanchangCalendarView, props('2027-05-05', 7)));
  await settle();
  check('D4. month API error shows the generic month message; the day still renders', /Unable to compute Panchang for that month\./.test(text(root)) && Boolean(card(root, 'limbs')));
  scenario.monthError = false;
  await h.unmount();

  // ============ F. Find a Time receives the date (mounted Plan tab) ============
  const plan2 = await mount(
    React.createElement(PlanWithAuraView, {
      onTimingSearch: () => new Promise(() => {}),
      timezone: TZ,
      initialActivity: 'Deep Work',
      initialActivityId: 'deep-work',
      initialActivityKey: 11,
      initialHorizon: 'CUSTOM',
      initialCustomStartDate: FUTURE,
      initialCustomEndDate: FUTURE,
    })
  );
  await settle();
  const dates = Array.from(plan2.container.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
  check('F1. Plan opens on Pick dates with start = end = the selected Panchang date', dates.length === 2 && dates[0].value === FUTURE && dates[1].value === FUTURE);
  await plan2.unmount();

  const plan3 = await mount(
    React.createElement(PlanWithAuraView, {
      onTimingSearch: () => new Promise(() => {}),
      timezone: TZ,
      initialActivity: '',
      initialActivityKey: 12,
      initialHorizon: 'CUSTOM',
      initialCustomStartDate: '2027-02-02',
      initialCustomEndDate: '2027-02-02',
    })
  );
  await settle();
  const dates3 = Array.from(plan3.container.querySelectorAll('input[type="date"]')) as HTMLInputElement[];
  check('F2. a date-only hand-off (no activity, no person) still applies the dates', dates3.length === 2 && dates3[0].value === '2027-02-02' && dates3[1].value === '2027-02-02');
  await plan3.unmount();

  console.log(`\n${count} checks`);
  console.log(allPassed ? 'ALL PX-1 SELECTED DAY JSDOM CHECKS PASSED' : 'SOME PX-1 SELECTED DAY JSDOM CHECKS FAILED');
  process.exit(allPassed ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
