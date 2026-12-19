import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { parseJsonObject } from '../../../../../lib/request';
import { movePlannedActivity, previewMove, MovePlanError, type MovePlanErrorCode } from '../../../../../lib/planMove';
import { getUserById } from '../../../../../lib/db';
import { describeIntervalCautionOverlaps } from '../../../../../lib/cautionOverlapText';
import { getDatePartsInTimezone, getMinuteOfDayInTimezone } from '../../../../../lib/timezone';
import { getPanchangForDate } from '../../../../../../../packages/panchang/src/panchangDay';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';

const STATUS_BY_CODE: Record<MovePlanErrorCode, number> = {
  NOT_FOUND: 404,
  INVALID_DESTINATION: 400,
  INVALID_STATE: 409,
  ALREADY_MOVED: 409,
  CONFLICT: 409,
  HAS_LINKED_MOMENT: 409,
  CAPACITY_EXCEEDED: 409,
  // HPG3-A2 -- same 409 family as CAPACITY_EXCEEDED: a conflict with
  // existing state, not a malformed request.
  DAILY_CAPACITY_EXCEEDED: 409,
  DAILY_ATTRIBUTION_UNRESOLVED: 409,
};

/**
 * Move is its own lifecycle outcome ("same intention, different time"): never
 * DELETE/cancel + create. Success returns the MOVED original and its UPCOMING
 * successor; a retry of an already-successful Move returns the same pair. `allowOverlap: true` is the user's explicit
 * choice of a time that overlaps another plan (the 409 CONFLICT names it); no other rule is lifted.
 */
export async function POST(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  const body = await parseJsonObject(req);
  const raw = body?.newStartAt;
  const newStartAt = typeof raw === 'string' ? new Date(raw) : null;
  if (!newStartAt || !Number.isFinite(newStartAt.getTime())) {
    return markNotApplied(NextResponse.json({ error: 'newStartAt must be a valid ISO instant.', code: 'INVALID_DESTINATION' }, { status: 400 }));
  }

  try {
    const { from, to } = await movePlannedActivity(session.userId, params.planId, { newStartAt, allowOverlap: body?.allowOverlap === true });
    return NextResponse.json({ from, plan: to });
  } catch (err) {
    // AURA-PLAN-WRITE-01 -- a MovePlanError is thrown before COMMIT and reaches here only after a SUCCESSFUL
    // rollback (lib/planMove.ts, rollbackOrDiscard): attested not-applied. Anything else is an unattested 500.
    if (err instanceof MovePlanError) {
      return markNotApplied(NextResponse.json({ error: err.message, code: err.code, ...(err.conflict ? { conflict: err.conflict } : {}) }, { status: STATUS_BY_CODE[err.code] }));
    }
    return NextResponse.json({ error: 'Could not move plan.' }, { status: 500 });
  }
}

/**
 * AURA-UX-02-I2 -- GET ?newStartAt=<ISO>: what the Move picker shows while a time is being chosen. Read-only.
 *   cautions: the caution periods that time overlaps ('' for none); null when they cannot be said -- the plan has its
 *             own event location, or this place has no solar windows that day. Never guessed.
 *   overlap:  the plan already at that time, by Move's own rule (null for none)
 *   blocked:  a rule that would refuse this time whatever the user confirms (null for none)
 */
export async function GET(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return NextResponse.json({ error: 'Not authenticated.' }, { status: 401 });
  const newStartAt = new Date(req.nextUrl.searchParams.get('newStartAt') ?? '');
  if (!Number.isFinite(newStartAt.getTime())) return NextResponse.json({ error: 'newStartAt must be a valid ISO instant.' }, { status: 400 });
  try {
    const [{ plan, overlap, blocked }, user] = await Promise.all([previewMove(session.userId, params.planId, newStartAt), getUserById(session.userId)]);
    let cautions: string | null = null;
    if (user && !plan.eventTimezone && !plan.eventLocationName) {
      try {
        const end = new Date(newStartAt.getTime() + plan.durationMinutes * 60_000);
        const day = getPanchangForDate({ localDate: getDatePartsInTimezone(user.timezone, newStartAt).dateStr, latitude: user.latitude, longitude: user.longitude, timezone: user.timezone });
        const minute = (iso: string) => getMinuteOfDayInTimezone(user.timezone, new Date(iso));
        cautions = describeIntervalCautionOverlaps(newStartAt.toISOString(), end.toISOString(), user.timezone, day.windows.map((w) => ({ name: w.type, startMinute: minute(w.start), endMinute: minute(w.end) })));
      } catch {
        cautions = null;
      }
    }
    return NextResponse.json({ cautions, overlap, blocked }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } });
  } catch (err) {
    if (err instanceof MovePlanError) return NextResponse.json({ error: err.message, code: err.code }, { status: STATUS_BY_CODE[err.code] });
    return NextResponse.json({ error: 'Could not check that time.' }, { status: 500 });
  }
}
