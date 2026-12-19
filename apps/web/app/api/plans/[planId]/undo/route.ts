import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { undoPlannedActivityOutcome, PlanNotChangedError } from '../../../../../lib/db';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';
import { parseJsonObject } from '../../../../../lib/request';

/**
 * AURA-UX-02-I2 -- Undo of the Done or Skip the user just recorded. Body: { outcome: 'DONE' | 'SKIPPED' }, the
 * outcome being undone, so a plan that changed since is never altered. Idempotent on an already restored plan.
 */
export async function POST(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  const body = await parseJsonObject(req);
  const outcome = body?.outcome;
  if (outcome !== 'DONE' && outcome !== 'SKIPPED') {
    return markNotApplied(NextResponse.json({ error: 'outcome must be DONE or SKIPPED.' }, { status: 400 }));
  }

  try {
    const plan = await undoPlannedActivityOutcome(session.userId, params.planId, outcome);
    return NextResponse.json({ plan });
  } catch (err) {
    // As in the log route: only a refusal that was rolled back is attested; anything else may have committed.
    if (err instanceof PlanNotChangedError) {
      return markNotApplied(NextResponse.json({ error: err.message }, { status: err.code === 'NOT_FOUND' ? 404 : 409 }));
    }
    return NextResponse.json({ error: 'Could not undo that.' }, { status: 500 });
  }
}
