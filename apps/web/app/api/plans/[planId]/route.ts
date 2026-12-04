import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../lib/session';
import { cancelPlannedActivity, deletePlannedActivity, PlanNotChangedError } from '../../../../lib/db';
import { markNotApplied } from '../../../../lib/writeOutcomeContract';

/**
 * DELETE /api/plans/:id -- two explicit intents (AURA-PLAN-WRITE-01, F1):
 *
 *   (default)        CANCEL: UPCOMING -> CANCELLED (soft state transition, every linked record kept).
 *                    Idempotent: an already-CANCELLED plan answers 200 with the unchanged row.
 *   ?intent=remove   REMOVE: permanently deletes a LOGGED or CANCELLED plan (clearing "Recently
 *                    Completed"). Never an UPCOMING plan.
 *
 * There is NO fallback from one to the other: a cancel never turns into a hard delete, whatever
 * happened (a repeat, a concurrent cancel, a lost database answer). Refusals that changed nothing
 * (PlanNotChangedError) are attested not-applied (lib/writeOutcomeContract.ts): 404 not found,
 * 400 INVALID_STATE (the documented V1 answer for e.g. a SKIPPED plan, skipPlannedActivityDb #25),
 * 409 REMOVE_INTENT_REQUIRED (a LOGGED plan without ?intent=remove). Any other error may follow a
 * committed change: an unattested 500.
 */
const PLAN_REMOVE_INTENT = 'remove'; // lib/planWriteOutcome.ts planRemoveUrl sends it

function intentOf(req: NextRequest): 'cancel' | 'remove' | null {
  let raw: string | null = null;
  try {
    raw = (req.nextUrl ?? new URL(req.url)).searchParams.get('intent');
  } catch {
    raw = null;
  }
  if (raw === null || raw === 'cancel') return 'cancel';
  return raw === PLAN_REMOVE_INTENT ? 'remove' : null;
}

function refusal(err: PlanNotChangedError) {
  const status = err.code === 'NOT_FOUND' ? 404 : err.code === 'INVALID_STATE' ? 400 : 409;
  return markNotApplied(NextResponse.json({ error: err.message, code: err.code }, { status }));
}

export async function DELETE(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  const intent = intentOf(req);
  if (!intent) return markNotApplied(NextResponse.json({ error: 'intent must be cancel or remove.', code: 'INVALID_INTENT' }, { status: 400 }));

  try {
    if (intent === 'cancel') {
      const plan = await cancelPlannedActivity(session.userId, params.planId);
      return NextResponse.json(plan);
    }
    await deletePlannedActivity(session.userId, params.planId);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    if (err instanceof PlanNotChangedError) return refusal(err);
    return NextResponse.json({ error: 'Could not remove plan.' }, { status: 500 });
  }
}
