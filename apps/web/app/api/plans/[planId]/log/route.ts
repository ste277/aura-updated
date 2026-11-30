import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { logPlannedActivity, PlanNotChangedError } from '../../../../../lib/db';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';
import { parseJsonObject } from '../../../../../lib/request';

export async function POST(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  // Goals V2 G2.2.2 -- OPTIONAL body. parseJsonObject returns null for no
  // body / an empty body / malformed JSON (request.ts's own established
  // behavior), which every existing caller (Home/Right Now's
  // createPlanExecutor, the Plan tab) already sends -- all continue exactly
  // as before. Only a basic shape check happens here (finite number); the
  // real semantic validation ("is this value valid for THIS Goal
  // activity's completion requirement?") lives entirely in
  // resolveCompletionActualValue/logPlannedActivity, never duplicated here.
  const body = await parseJsonObject(req);
  let actualValue: number | undefined;
  if (body && body.actualValue !== undefined && body.actualValue !== null) {
    if (typeof body.actualValue !== 'number' || !Number.isFinite(body.actualValue)) {
      return markNotApplied(NextResponse.json({ error: 'actualValue must be a finite number.' }, { status: 400 }));
    }
    actualValue = body.actualValue;
  }

  try {
    const result = await logPlannedActivity(session.userId, params.planId, actualValue !== undefined ? { actualValue } : undefined);
    return NextResponse.json(result);
  } catch (err) {
    // AURA-PLAN-WRITE-01 -- only a refusal thrown before COMMIT (rolled back) is an attested 400. Any other
    // error (driver, pool, COMMIT) may follow a committed completion: an unattested 500, never "not logged".
    if (err instanceof PlanNotChangedError) return markNotApplied(NextResponse.json({ error: err.message }, { status: 400 }));
    return NextResponse.json({ error: 'Could not log plan.' }, { status: 500 });
  }
}
