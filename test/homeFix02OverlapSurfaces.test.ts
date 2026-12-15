/**
 * AURA-HOME-FIX-02 (D3) -- the same overlaps, in the same words, on every
 * surface for the same day: Chennai, Wed 2026-12-09, Abhijit 11:38-12:24
 * overlapped by Gulika Kalam (11:38-12:02, 24 min, partial) and Rahu Kalam
 * (12:02-12:24, 22 min, partial). Renders the real components with
 * renderToStaticMarkup (no DB, no network):
 *   - full-day timeline (TimelineView), both directions, all cautions;
 *   - Explore Panchangam (panchangWindowOverlaps + WindowRow);
 *   - Find a Time result card (TimingResultCard) for a candidate's overlaps;
 *   - Ask Aura TIMING_CHECK card (orchestrator output) for the same instant.
 *
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node test/homeFix02OverlapSurfaces.test.ts
 */
const React = require('../apps/web/node_modules/react');
const { renderToStaticMarkup } = require('../apps/web/node_modules/react-dom/server');
import { computeSolarEphemeris } from '../packages/astronomy/src/ephemeris';
import { computePanchangWindows } from '../packages/panchang/src/windows';
import { getPanchangForDate } from '../packages/panchang/src/panchangDay';
import { runTimingSearch } from '../packages/recommendation/src/timingSearch';
import { TimelineView } from '../apps/web/components/Timeline';
import { panchangWindowOverlaps, WindowRow } from '../apps/web/components/PanchangCalendarView';
import { TimingResultCard } from '../apps/web/components/PlanWithAuraView';
import { orchestrateAskAura } from '../apps/web/lib/askAuraOrchestrator';
import { parseAskAuraRequest } from '../packages/recommendation/src/askAuraIntent';

let failures = 0;
function check(label: string, ok: boolean, note: unknown = '') {
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${label}${!ok && note !== '' ? ' -- ' + JSON.stringify(note).slice(0, 600) : ''}`);
  if (!ok) failures++;
}
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const TZ = 'Asia/Kolkata';
const PEAK_OVERLAPS = 'Gulika Kalam (24 min, partial) and Rahu Kalam (22 min, partial)';

async function main() {
  // ---- Full-day timeline ----------------------------------------------------------------------
  const solar = computeSolarEphemeris({ year: 2026, month: 12, day: 9, latitude: 13.0827, longitude: 80.2707, tzOffsetMinutes: 330 });
  const windows = computePanchangWindows(solar, 3);
  const fmt = (m: number) => `${((Math.floor(m / 60) + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${m >= 720 ? 'PM' : 'AM'}`;
  // Exactly page.tsx's mappedTimelineWindows naming: type.replace('_', ' ').
  const timelineWindows = windows
    .map((w) => ({ name: w.type.replace('_', ' '), startMinute: w.startMinutes, endMinute: w.endMinutes, startTime: fmt(w.startMinutes), endTime: fmt(w.endMinutes), type: 'neutral', color: '#facc15' }))
    .sort((a, b) => a.startMinute - b.startMinute);
  const timelineHtml = plain(renderToStaticMarkup(React.createElement(TimelineView, { windows: timelineWindows as any, currentMinuteOfDay: 317 })));
  check('Timeline: Abhijit row lists Gulika AND Rahu with partial coverage', timelineHtml.includes(`Overlaps ${PEAK_OVERLAPS}`), timelineHtml.match(/Overlaps [^|]{0,120}/g));
  const notes: string[] = timelineHtml.match(/Overlaps [A-Z][^|]*?partial\)(?: and [A-Z][^|]*?partial\))?/g) ?? [];
  check('Timeline: exactly three overlap notes (Gulika, Abhijit, Rahu rows)', notes.length === 3, notes);
  check('Timeline: Gulika row -> "Overlaps Abhijit Muhurtham (24 min, partial)"', notes.includes('Overlaps Abhijit Muhurtham (24 min, partial)'), notes);
  check('Timeline: Rahu row -> "Overlaps Abhijit Muhurtham (22 min, partial)" (Rahu was never shown before)', notes.includes('Overlaps Abhijit Muhurtham (22 min, partial)'), notes);
  check('Timeline: the old single "N min overlap with" note is gone', !/min overlap with/.test(timelineHtml));

  // ---- Explore Panchangam -----------------------------------------------------------------------
  const day = getPanchangForDate({ localDate: '2026-12-09', latitude: 13.0827, longitude: 80.2707, timezone: TZ });
  const abhijitOverlaps = panchangWindowOverlaps(day.windows, 'ABHIJIT');
  const abhijit = day.windows.find((w) => w.type === 'ABHIJIT')!;
  const exploreHtml = plain(renderToStaticMarkup(React.createElement(WindowRow, { window: abhijit, timezone: TZ, accent: '#4ade80', overlaps: abhijitOverlaps })));
  check('Explore: Abhijit row uses the shared wording for both overlaps', exploreHtml.includes(`overlaps ${PEAK_OVERLAPS}`), exploreHtml);
  check('Explore: shows the overlap spans, not the cautions\' full windows', exploreHtml.includes('11:38 AM–12:02 PM') && exploreHtml.includes('12:02 PM–12:24 PM'), exploreHtml);
  const rahuOverlaps = panchangWindowOverlaps(day.windows, 'RAHU_KALAM');
  check('Explore: Rahu Kalam row reports the favourable Abhijit overlap (22 min, partial)', rahuOverlaps.length === 1 && rahuOverlaps[0].type === 'ABHIJIT' && Math.round(rahuOverlaps[0].overlapLength / 60000) === 22 && rahuOverlaps[0].coverage === 'PARTIAL', rahuOverlaps);
  check('Explore: Brahma has no overlaps', panchangWindowOverlaps(day.windows, 'BRAHMA').length === 0);

  // ---- Find a Time card + Ask Aura for the SAME instant -----------------------------------------
  const context = { now: new Date('2026-12-08T23:47:00Z'), latitude: 13.0827, longitude: 80.2707, timezone: TZ, tzOffsetMinutes: 330 };
  const candidate = runTimingSearch({ mode: 'CHECK', activityId: 'workout', durationMinutes: 45, candidateStart: '2026-12-09T06:08:00Z', context }).requestedCandidate!;
  const cardHtml = plain(renderToStaticMarkup(React.createElement(TimingResultCard, { kicker: 'Your time', candidate, activityTitle: 'Workout', durationMinutes: 45, timezone: TZ, isSaving: false, isPlanned: false, onPlan: () => undefined })));
  check('Find a Time card: names both overlaps in the shared wording', cardHtml.includes('Overlaps Gulika Kalam (24 min, partial) and Rahu Kalam (21 min, partial)'), cardHtml);
  const parsed = parseAskAuraRequest('is 11:38 am today good for a workout', { now: context.now, timezone: TZ } as any);
  const ask = await orchestrateAskAura({ ...parsed, durationMinutes: 45 } as any, { userId: 'u', user: { id: 'u' } as any, context, activeWindow: 'BRAHMA' });
  const requested = (ask.cards?.[0] as any)?.requested ?? (ask.cards?.[0] as any)?.best;
  check('Ask Aura CHECK parsed for the same instant', parsed.intent === 'TIMING_CHECK' && requested?.start === candidate.start, { intent: parsed.intent, requested });
  check('Ask Aura card: identical overlap wording to Find a Time', requested?.overlapNote === 'Overlaps Gulika Kalam (24 min, partial) and Rahu Kalam (21 min, partial)', requested?.overlapNote);
  check('Ask Aura card: same activity-specific label as Find a Time', requested?.label === candidate.label, { ask: requested?.label, fat: candidate.label });

  console.log(failures === 0 ? '\nALL HOME-FIX-02 OVERLAP SURFACE CHECKS PASSED' : `\n${failures} HOME-FIX-02 OVERLAP SURFACE CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
