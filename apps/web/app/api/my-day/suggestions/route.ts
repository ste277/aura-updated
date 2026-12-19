import { NextRequest, NextResponse } from 'next/server';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../../lib/session';
import { getUserById } from '../../../../lib/db';
import { buildMyDay } from '../../../../lib/myDayOrchestrator';
import { buildIntentionalDaySuggestions, discoverDayBuilderIntentionCandidates } from '../../../../lib/dayBuilderOrchestrator';
import { buildBehavioralProfileForUser } from '../../../../lib/behavioralProfileFetch';
import { activityDurationByActivityId } from '../../../../lib/behavioralAffinity';
import { listUserActivityPreferences, preferredDurationByActivityId } from '../../../../lib/activityPreferences';
import { getMinuteOfDayInTimezone } from '../../../../lib/timezone';
import { resolveRequestNow } from '../../../../lib/testTimeOverride';
import { recordProductEvent } from '../../../../lib/productEvents';
import type { IntentionalDaySuggestion } from '../../../../lib/dayBuilder';

/**
 * Intentional Day Builder V1 (brief section 37) -- GET
 * /api/my-day/suggestions?date=YYYY-MM-DD, deliberately SEPARATE from
 * GET /api/my-day. Computing suggestions means calling the canonical
 * timing-search engines for a small handful of candidates (real, if cheap,
 * work) -- keeping that off GET /api/my-day preserves that route's own fast
 * render path unconditionally, on every load, for every user, whether or
 * not Day Builder ever renders anything. Reuses buildMyDay() for the
 * agenda itself (same bounded reads, not duplicated) rather than
 * re-fetching Plans/Moments/logs a second time.
 *
 * Behavior-aware Day Builder Duration V1 -- this route now uses the EXACT
 * SAME duration-resolution policy as Daily Guidance's own Day Builder
 * candidate pipeline (this feature's own architecture audit's merge-
 * critical "same activity + same user + same now/timezone -> same
 * resolved duration in both callers" rule): `discoverDayBuilderIntentionCandidates`
 * (dayBuilderOrchestrator.ts, cheap, pure, no DB beyond the already-
 * fetched `agenda`) decides whether raw Day Builder intent exists BEFORE
 * this route pays for a new HabitLog query -- zero raw intent means zero
 * new behavioral cost, unchanged from before this feature. A genuine
 * behavior-fetch failure propagates (matches Daily Guidance's own existing
 * precedent, see behavioralProfileFetch.ts's own doc comment) -- no
 * static-duration fallback, no empty-profile fallback.
 *
 * Explicit Duration Preferences Controls + Consumption V1 -- the
 * explicit-preference fetch (listUserActivityPreferences) is gated behind
 * the SAME raw-intent check as the behavioral fetch above, and the two
 * independent fetches run in parallel (Promise.all) -- zero raw Day
 * Builder intent means zero preference query too, same invariant as the
 * behavioral fetch.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });

  const user = session.user;
  if (!user) return NextResponse.json({ error: 'User not found.' }, { status: 404 });

  const rawDate = req.nextUrl.searchParams.get('date');
  if (rawDate && !DATE_RE.test(rawDate)) {
    return NextResponse.json({ error: 'date must be YYYY-MM-DD.' }, { status: 400 });
  }

  const now = resolveRequestNow(req);
  const startedAt = Date.now();
  const { agenda } = await buildMyDay(user, rawDate ?? undefined, now);
  const minuteOfDay = getMinuteOfDayInTimezone(user.timezone, now);

  const { intentionCandidates } = discoverDayBuilderIntentionCandidates(user, agenda, minuteOfDay);
  let suggestions: IntentionalDaySuggestion[] = [];
  if (intentionCandidates.length > 0) {
    const [behavioralProfile, preferences] = await Promise.all([
      buildBehavioralProfileForUser(user, now),
      listUserActivityPreferences(user.id),
    ]);
    const behavioralDurationByActivityId = activityDurationByActivityId(behavioralProfile);
    const preferredDurationMap = preferredDurationByActivityId(preferences);
    suggestions = await buildIntentionalDaySuggestions({ volunteeredOnHome: true, user, agenda, minuteOfDay, now, preferredDurationByActivityId: preferredDurationMap, behavioralDurationByActivityId });
  }
  const durationMs = Date.now() - startedAt;

  // 39312 (A4): a read the client issued before its account was known, and sent after the session check verified a
  // DIFFERENT account, was not a deliberate view by this account -- record no impression for it.
  const acrossTransition = req.headers.get('x-aura-account-transition') === '1';
  if (suggestions.length > 0 && !acrossTransition) {
    // suggestionCount is what's actually DISPLAYED (capped at 3, brief
    // section 18/19) -- suggestions itself may carry a small reserve pool
    // beyond that for the client's "Another idea" swap (see
    // dayBuilderOrchestrator.ts's own doc comment), which isn't a second
    // impression.
    void recordProductEvent({
      eventName: 'DAY_BUILDER_SUGGESTIONS_VIEWED',
      userId: session.userId,
      metadata: { suggestionCount: Math.min(3, suggestions.length) },
    });
  }

  return NextResponse.json({ suggestions, durationMs });
}
