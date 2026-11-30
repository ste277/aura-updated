import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { cancelPlannedActivity, deletePlannedActivity, PlanNotChangedError } from '../../../../lib/db';
import { markNotApplied } from '../../../../lib/writeOutcomeContract';

/**
 * "Remove this plan" from the UI's point of view -- the actual DB effect
 * depends on the plan's current status: an UPCOMING plan is cancelled
 * (cancelPlannedActivity, unchanged, soft state transition), while a
 * LOGGED/CANCELLED plan is permanently removed (deletePlannedActivity) so
 * "Recently Completed" doesn't only ever grow. Tries cancel first (the
 * common case) and falls back to delete rather than looking the plan up
 * twice.
 *
 * AURA-PLAN-WRITE-01 -- the fallback runs ONLY when cancel matched no row
 * (PlanNotChangedError: nothing was written). Any other cancel error may
 * follow a committed cancel (e.g. the answer was lost), so it never falls
 * through to a hard delete of the now-CANCELLED plan: it is a 500, never
 * attested. The 400 is attested only when BOTH conditional statements matched
 * no row (lib/writeOutcomeContract.ts).
 */
export async function DELETE(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  try {
    const plan = await cancelPlannedActivity(session.userId, params.planId);
    return NextResponse.json(plan);
  } catch (cancelErr) {
    if (!(cancelErr instanceof PlanNotChangedError)) return NextResponse.json({ error: 'Could not remove plan.' }, { status: 500 });
    try {
      await deletePlannedActivity(session.userId, params.planId);
      return new NextResponse(null, { status: 204 });
    } catch (err) {
      if (err instanceof PlanNotChangedError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
      return NextResponse.json({ error: 'Could not remove plan.' }, { status: 500 });
    }
  }
}
