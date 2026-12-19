/**
 * AURA-HOME-FIX-02 -- the ACTUAL mounted Home page (apps/web/app/page.tsx,
 * real HomeDashboard) for a Chennai user at Wed 2026-12-09 10:00 IST, with
 * the briefing API answering exactly what the real route would: the real
 * buildDailyBriefingResult + the real selectDailyGreenLight (constrained
 * Timing Search) for a user whose goal is a workout.
 *
 *   G1 the peak line names EVERY overlapping caution with partial/full
 *      coverage (Gulika and Rahu, not Gulika only);
 *   G2 the suggestion is the evaluated activity AND time (an evening
 *      workout), never "Heavy lifting ... is still fine for lower-stakes use";
 *   G3 "Plan this" re-checks THAT activity/duration/instant (CHECK) and saves
 *      exactly that time (POST /api/plans);
 *   G4 a stale suggestion whose re-check is no longer suitable saves nothing
 *      and says so;
 *   G5 NONE_SUITABLE and UNAVAILABLE render their own honest states.
 *
 *   npx ts-node --transpile-only --project tsconfig.jsdom-tests.json -O '{"jsx":"react-jsx"}' test/homeFix02HomeGuidanceJsdom.test.ts
 */
import { React, mount, act, click } from './jsdomReactHarness';
import { pinClock } from './rel04PinnedClock';
import { __resetSessionStoreForTests } from '../apps/web/lib/sessionStore';
import { buildDailyBriefingResult, type DailyGreenLight } from '../packages/recommendation/src/dailyAssistant';
import { runTimingSearch } from '../packages/recommendation/src/timingSearch';
import { selectDailyGreenLight } from '../apps/web/lib/dailyGreenLight';
import { runConstrainedTimingSearch } from '../apps/web/lib/constrainedTimingSearch';
import { WRITE_OUTCOME_HEADER, WRITE_NOT_APPLIED } from '../apps/web/lib/writeOutcomeContract';

const store = new Map<string, string>();
const ls = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
Object.defineProperty(global, 'localStorage', { value: ls, configurable: true });
Object.defineProperty((global as any).window, 'localStorage', { value: ls, configurable: true });

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 600) : ''}`);
  if (!ok) failures++;
}

const TZ = 'Asia/Kolkata';
const INSTANT = '2026-12-09T04:30:00.000Z'; // 10:00 IST
const USER = { id: 'u-fix02', email: 'fix02@example.test', cityName: 'Chennai', latitude: 13.0827, longitude: 80.2707, timezone: TZ };
const CONTEXT = { now: new Date(INSTANT), latitude: USER.latitude, longitude: USER.longitude, timezone: TZ, tzOffsetMinutes: 330 };

let greenLight: DailyGreenLight | null = null;
let forceCheckLabel: string | null = null;
let overlapOnFirstSave = false;
// H2 -- what GET /api/daily-assistant/guidance returns (personalised Best For You).
let guidanceBody: unknown = { status: 'NO_ACTIVITY_INTENT' };
const RN_START = '2026-12-09T04:30:00.000Z'; // 10:00 IST (now)
const RN_END = '2026-12-09T04:50:00.000Z'; // 20-minute meditation
const guidanceWithOpportunityNow = () => ({
  status: 'READY',
  guidance: { engineVersion: 't', selectionPolicyVersion: 't', evaluationTime: RN_START, evidence: [], recommendations: [{ rank: 1, activityFamily: 'SELF', personalRelevance: 'RELEVANT', relevantThemes: [], timing: { start: RN_START, end: RN_END, score: 7.6, label: 'GOOD', windowRank: 1 }, selectionReason: 'X', evidence: [] }] },
  selectedActivities: { SELF: { activityId: 'meditation', title: 'Meditation', source: 'DAY_BUILDER_INTENTION', sourceEntityId: 's1', durationMinutes: 20 } },
});
const calls: Array<{ method: string; url: string; body: any }> = [];
(global as any).fetch = async (input: string, init?: { method?: string; body?: string }) => {
  const method = (init?.method ?? 'GET').toUpperCase();
  const url = String(input).split('?')[0];
  const body = init?.body ? JSON.parse(init.body) : undefined;
  calls.push({ method, url, body });
  const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  if (method === 'GET' && url === '/api/auth/session') return json(200, { user: USER, onboardingResolved: true });
  if (method === 'GET' && ['/api/plans', '/api/habit-logs', '/api/habits'].includes(url)) return json(200, []);
  if (method === 'GET' && url === '/api/daily-assistant/guidance') return json(200, guidanceBody);
  if (method === 'GET' && url === '/api/daily-assistant/briefing') {
    const r = buildDailyBriefingResult({ ...CONTEXT, now: new Date() });
    if (r.status !== 'OK') return json(200, r);
    return json(200, { status: 'OK', briefing: { ...r.briefing, greenLight } });
  }
  if (method === 'POST' && url === '/api/timing-search') {
    const result = runTimingSearch({ ...body, context: { ...CONTEXT, now: new Date() } });
    if (forceCheckLabel && result.requestedCandidate) {
      result.requestedCandidate = { ...result.requestedCandidate, label: forceCheckLabel as any };
      result.candidates = [result.requestedCandidate];
    }
    return json(200, result);
  }
  if (method === 'POST' && url === '/api/plans' && overlapOnFirstSave && body?.overlapPolicy === 'REJECT_ACTIVE_OVERLAP') {
    // The real route attests a not-applied rejection with the write-outcome header.
    return new Response(JSON.stringify({ code: 'PLAN_OVERLAP', error: 'Overlaps an existing plan.', conflict: { title: 'Team call', plannedStartAt: body.plannedStartAt, plannedEndAt: body.plannedEndAt } }), {
      status: 409,
      headers: { 'content-type': 'application/json', [WRITE_OUTCOME_HEADER]: WRITE_NOT_APPLIED },
    });
  }
  if (method === 'POST' && url === '/api/plans') {
    // A complete plan record echoing what was sent (isPlanRecord-valid).
    return json(201, {
      id: 'plan-1',
      title: body.title,
      activityType: body.activityType ?? null,
      activityId: body.activityId ?? null,
      icon: body.icon ?? null,
      status: 'UPCOMING',
      windowType: body.windowType,
      windowLabel: body.windowLabel ?? null,
      plannedStartAt: body.plannedStartAt,
      plannedEndAt: body.plannedEndAt,
      durationMinutes: body.durationMinutes,
      score: Number.isInteger(body.score) ? body.score : null,
      matchLabel: body.matchLabel ?? null,
      recommendation: body.recommendation ?? null,
      calendarUrl: body.calendarUrl ?? null,
    });
  }
  return json(404, {});
};

async function settle(n = 10) {
  for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
}

async function mountHome() {
  store.clear();
  calls.length = 0;
  __resetSessionStoreForTests();
  const Page = require('../apps/web/app/page').default;
  const h = await mount(React.createElement(Page));
  const root = h.container as HTMLElement;
  const t0 = Date.now();
  while ((!root.querySelector('[data-home-right-now-label]') || !root.querySelector('[data-home-peak-window]')) && Date.now() - t0 < 15000) await settle(2);
  await settle(5);
  return { h, root };
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

async function main() {
  const clock = pinClock(Date.parse(INSTANT));
  try {
    const briefingNow = buildDailyBriefingResult(CONTEXT);
    if (briefingNow.status !== 'OK') throw new Error('briefing');
    greenLight = await selectDailyGreenLight(
      { briefing: briefingNow.briefing, context: CONTEXT },
      {
        loadGoalActivityIds: async () => ['workout'],
        loadPreferredDurations: async () => ({}),
        loadPlannedActivityIdsToday: async () => [],
        constrainedTimingSearch: (req) =>
          runConstrainedTimingSearch({ id: USER.id, timezone: TZ, availabilityConfigured: false, dailyRhythmWorkStart: '09:00', dailyRhythmWorkEnd: '18:00', dailyRhythmWorkDays: [1, 2, 3, 4, 5] } as any, req, CONTEXT.now, {
            loadConstraintInputs: async () => ({ availability: { configured: false, periods: [] }, plans: [] }),
          }),
      }
    );
    check('Setup: the real selector suggests the goal workout', greenLight.status === 'SUGGESTED' && greenLight.activityId === 'workout', greenLight);

    // ---- G1 + G2 -------------------------------------------------------------------------------
    {
      const { h, root } = await mountHome();
      const peak = text(root.querySelector('[data-home-peak-window]'));
      const suggestion = text(root.querySelector('[data-home-green-light]'));
      check('G1 peak line: Abhijit 11:38 AM–12:24 PM', peak.includes('Abhijit Muhurtham (11:38 AM–12:24 PM)'), peak);
      check('G1 peak line names BOTH overlaps with partial coverage', peak.includes('Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)'), peak);
      check('G2 suggestion: the goal workout at its evaluated evening time', /For your goal: Workout · 9:0\d PM – 9:3\d PM · (Workable|Good|Best)/.test(suggestion), suggestion);
      check('G2 no static "heavy lifting" / "lower-stakes" green light anywhere', !/heavy lifting|still fine for lower-stakes/i.test(root.textContent ?? ''));
      const planThis = [...root.querySelectorAll('[data-home-green-light] button')].find((b) => /Plan this/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
      check('G2 "Plan this" is offered on the evaluated suggestion', !!planThis);

      // ---- G3 Plan this carries the evaluated activity + instant ---------------------------------
      calls.length = 0;
      if (planThis) await click(planThis);
      const t0 = Date.now();
      while (!calls.some((c) => c.method === 'POST' && c.url === '/api/plans') && Date.now() - t0 < 8000) await settle(2);
      const checkCall = calls.find((c) => c.method === 'POST' && c.url === '/api/timing-search');
      const planCall = calls.find((c) => c.method === 'POST' && c.url === '/api/plans');
      const g = greenLight as Extract<DailyGreenLight, { status: 'SUGGESTED' }>;
      check('G3 re-check is a CHECK of the SAME activity, duration and instant', checkCall?.body?.mode === 'CHECK' && checkCall.body.activityId === 'workout' && checkCall.body.durationMinutes === g.durationMinutes && checkCall.body.candidateStart === g.opportunity.start, checkCall?.body);
      check('G3 the plan is saved at exactly the evaluated time and activity', !!planCall && planCall.body.plannedStartAt === g.opportunity.start && planCall.body.plannedEndAt === g.opportunity.end && planCall.body.activityId === 'workout', planCall?.body);
      await settle(10);
      check('G3 the save is confirmed (no error shown)', !/couldn't confirm|Could not plan this/i.test(root.textContent ?? ''));
      check('G3 the suggestion now shows as planned, with no second "Plan this"', !!root.querySelector('[data-home-green-light-planned]') && ![...root.querySelectorAll('[data-home-green-light] button')].some((b) => /Plan this/.test(b.textContent ?? '')));
      await h.unmount();
    }

    // ---- G3b overlap conflict -> "Save anyway" carries the same instant and marks it planned ----------
    {
      overlapOnFirstSave = true;
      const { h, root } = await mountHome();
      const planThis = [...root.querySelectorAll('[data-home-green-light] button')].find((b) => /Plan this/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
      calls.length = 0;
      if (planThis) await click(planThis);
      let t0 = Date.now();
      while (!root.querySelector('[data-home-green-light] [data-testid="home-overlap-conflict"]') && Date.now() - t0 < 8000) await settle(2);
      check('G3b an overlapping plan shows the conflict panel beside the suggestion', !!root.querySelector('[data-home-green-light] [data-testid="home-overlap-conflict"]'));
      const saveAnyway = [...root.querySelectorAll('[data-home-green-light] button')].find((b) => /Save anyway/i.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
      if (saveAnyway) await click(saveAnyway);
      t0 = Date.now();
      while (!root.querySelector('[data-home-green-light-planned]') && Date.now() - t0 < 8000) await settle(2);
      const saves = calls.filter((c) => c.method === 'POST' && c.url === '/api/plans');
      const g = greenLight as Extract<DailyGreenLight, { status: 'SUGGESTED' }>;
      check('G3b "Save anyway" re-sends the SAME instant with overlapPolicy ALLOW', saves.length === 2 && saves[1].body.overlapPolicy === 'ALLOW' && saves[1].body.plannedStartAt === g.opportunity.start && saves[1].body.clientRequestId === saves[0].body.clientRequestId, saves.map((c) => ({ p: c.body.overlapPolicy, s: c.body.plannedStartAt })));
      check('G3b ...and the suggestion then shows as planned', !!root.querySelector('[data-home-green-light-planned]'));
      overlapOnFirstSave = false;
      await h.unmount();
    }

    // ---- G4 stale suggestion: re-check no longer suitable -> nothing saved ------------------------
    {
      forceCheckLabel = 'CAUTION';
      const { h, root } = await mountHome();
      const planThis = [...root.querySelectorAll('[data-home-green-light] button')].find((b) => /Plan this/.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
      calls.length = 0;
      if (planThis) await click(planThis);
      await settle(30);
      check('G4 re-check ran', calls.some((c) => c.method === 'POST' && c.url === '/api/timing-search'));
      check('G4 nothing is saved when the time is no longer suitable', !calls.some((c) => c.method === 'POST' && c.url === '/api/plans'));
      check('G4 the user is told why', /no longer a good fit/i.test(root.textContent ?? ''));
      forceCheckLabel = null;
      await h.unmount();
    }

    // ---- R1-R4 Right Now (H2): personalised vs general, exact Plan, revalidation, no duplication ----
    {
      guidanceBody = guidanceWithOpportunityNow();
      const { h, root } = await mountHome();
      const t = text(root);
      check('R1 Right Now shows the personalised opportunity, labelled as personalised', t.includes('Best option right now') && t.includes('Meditation is a strong option right now.') && !!root.querySelector('[data-home-right-now-personal]'), t.slice(t.indexOf('Right Now'), t.indexOf('Right Now') + 300));
      check('R1 ...and is NOT presented as general guidance', !root.querySelector('[data-home-right-now-general]'));
      const planBtn = [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Plan') as HTMLButtonElement | undefined;
      calls.length = 0;
      if (planBtn) await click(planBtn);
      let t0 = Date.now();
      while (!calls.some((c) => c.method === 'POST' && c.url === '/api/plans') && Date.now() - t0 < 8000) await settle(2);
      const chk = calls.find((c) => c.method === 'POST' && c.url === '/api/timing-search');
      const save = calls.find((c) => c.method === 'POST' && c.url === '/api/plans');
      check('R2 Right Now "Plan" revalidates the EXACT activity and instant (CHECK) before saving', chk?.body?.mode === 'CHECK' && chk.body.activityId === 'meditation' && chk.body.candidateStart === RN_START && chk.body.durationMinutes === 20, chk?.body);
      check('R2 ...and saves exactly that activity and time', !!save && save.body.activityId === 'meditation' && save.body.plannedStartAt === RN_START && save.body.plannedEndAt === RN_END, save?.body);
      await h.unmount();
    }
    {
      guidanceBody = guidanceWithOpportunityNow();
      forceCheckLabel = 'CAUTION';
      const { h, root } = await mountHome();
      const planBtn = [...root.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === 'Plan') as HTMLButtonElement | undefined;
      calls.length = 0;
      if (planBtn) await click(planBtn);
      await settle(30);
      check('R3 revalidation: a Right Now opportunity no longer suitable at re-check is NOT saved', calls.some((c) => c.url === '/api/timing-search') && !calls.some((c) => c.method === 'POST' && c.url === '/api/plans'));
      check('R3 ...and the user is told why', /no longer a good fit/i.test(root.textContent ?? ''));
      forceCheckLabel = null;
      await h.unmount();
    }
    {
      // Daily Guidance suggests the SAME activity at the SAME time Right Now spotlights -> no duplicate.
      const saved = greenLight;
      greenLight = { status: 'SUGGESTED', activityId: 'meditation', title: 'Meditation', source: 'RECOMMENDED', durationMinutes: 20, opportunity: { start: RN_START, end: RN_END, label: 'GOOD', score: 7.6, windowType: 'GULIKA', windowLabel: 'Gulika', cautionOverlaps: [] } };
      guidanceBody = guidanceWithOpportunityNow();
      const { h, root } = await mountHome();
      check('R4 distinct purposes: Daily Guidance points to Right Now instead of repeating the same suggestion', !!root.querySelector('[data-home-green-light-in-right-now]') && !/Suggested for you: Meditation/.test(root.textContent ?? ''));
      greenLight = saved;
      await h.unmount();
    }
    {
      guidanceBody = { status: 'NO_ACTIVITY_INTENT' };
      const { h, root } = await mountHome();
      check('R5 no personalised opportunity: Right Now shows GENERAL Panchang guidance, labelled as general', !!root.querySelector('[data-home-right-now-general]') && /not checked against your schedule/.test(root.textContent ?? ''));
      check('R5 ...and never labels it as personalised', !root.querySelector('[data-home-right-now-personal]'));
      await h.unmount();
    }

    {
      // R6 (review H-1): an opportunity evaluated for 09:50 (10 min ago) is past the Right Now grace.
      const old = guidanceWithOpportunityNow() as any;
      old.guidance.recommendations[0].timing.start = '2026-12-09T04:20:00.000Z';
      old.guidance.recommendations[0].timing.end = '2026-12-09T04:40:00.000Z';
      guidanceBody = old;
      const { h, root } = await mountHome();
      await settle(10);
      await settle(10); // a looping refetch would keep adding requests here
      const guidanceFetches = calls.filter((c) => c.method === 'GET' && c.url === '/api/daily-assistant/guidance').length;
      check('R6 a stale opportunity (start 10 min ago) is NOT offered as Right Now', !/Meditation is a strong option right now/.test(root.textContent ?? '') && !root.querySelector('[data-home-right-now-personal]'));
      check('R6 ...and Home asks for fresh guidance (re-evaluated from now)', guidanceFetches === 2, guidanceFetches);
      await h.unmount();
    }
    {
      // R7: a Right Now opportunity spanning the Abhijit window names BOTH overlapping cautions.
      const span = guidanceWithOpportunityNow() as any;
      span.guidance.recommendations[0].timing.start = '2026-12-09T06:00:00.000Z'; // 11:30 IST
      span.guidance.recommendations[0].timing.end = '2026-12-09T06:45:00.000Z'; // 12:15 IST
      guidanceBody = span;
      const saveInstant = INSTANT;
      const clock2 = pinClock(Date.parse('2026-12-09T06:00:00.000Z'));
      const { h, root } = await mountHome();
      const note = text(root.querySelector('[data-home-opportunity-overlap]'));
      check('R7 Right Now opportunity 11:30-12:15 names every overlapping caution with coverage', note === '⚠ Overlaps Gulika Kalam (32 min, partial) and Rahu Kalam (13 min, partial)', note);
      await h.unmount();
      clock2.restore();
      void saveInstant;
    }

    // ---- G5 honest fallback states --------------------------------------------------------------
    {
      greenLight = { status: 'NONE_SUITABLE', evaluatedTitles: ['Workout', 'Yoga'] };
      const { h, root } = await mountHome();
      const t = text(root.querySelector('[data-home-green-light]'));
      check('G5 NONE_SUITABLE: says no suitable time is left today, names what was evaluated', /No suitable time is left today for workout or yoga/.test(t), t);
      check('G5 NONE_SUITABLE: no "Plan this" on a non-suggestion', !/Plan this/.test(t));
      await h.unmount();
    }
    {
      greenLight = { status: 'UNAVAILABLE' };
      const { h, root } = await mountHome();
      check('G5 UNAVAILABLE: honest unavailable message', /Personal suggestions are unavailable right now/.test(text(root.querySelector('[data-home-green-light]'))));
      check('G5 UNAVAILABLE: the peak/overlap facts still render', /Gulika Kalam \(24 min, partial\) and Rahu Kalam \(22 min, partial\)/.test(text(root.querySelector('[data-home-peak-window]'))));
      await h.unmount();
    }
  } finally {
    clock.restore();
  }

  console.log(failures === 0 ? '\nALL HOME-FIX-02 MOUNTED HOME CHECKS PASSED' : `\n${failures} HOME-FIX-02 MOUNTED HOME CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
