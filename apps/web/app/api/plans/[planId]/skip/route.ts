import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { PlanSkipError } from '../../../../../lib/db';
import { skipPlannedActivityWithLinks } from '../../../../../lib/planUndo';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';

/**
 * Skip is its own execution outcome ("I chose not to do this occurrence"):
 * never DELETE/cancel (removes the commitment) and never log (HabitLog is
 * execution evidence). Idempotent -- a repeat returns the original SKIPPED
 * row with its original skippedAt. `links` (null on a repeat) is what Undo sends back, so it can tell whether the
 * goal activity or captured task was planned again in between.
 */
export async function POST(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  try {
    return NextResponse.json(await skipPlannedActivityWithLinks(session.userId, params.planId));
  } catch (err) {
    // AURA-PLAN-WRITE-01 -- PlanSkipError is thrown only after the conditional UPDATE matched no row: attested.
    if (err instanceof PlanSkipError) {
      return markNotApplied(NextResponse.json({ error: err.message }, { status: err.code === 'NOT_FOUND' ? 404 : 409 }));
    }
    return NextResponse.json({ error: 'Could not skip plan.' }, { status: 500 });
  }
}
