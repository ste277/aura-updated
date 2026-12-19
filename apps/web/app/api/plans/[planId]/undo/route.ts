import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest, SESSION_UNAVAILABLE, sessionUnavailableResponse } from '../../../../../lib/session';
import { undoDone, undoMove, undoSkip, PlanUndoError, type PlanUndoErrorCode, type SkippedPlanLinks } from '../../../../../lib/planUndo';
import { markNotApplied } from '../../../../../lib/writeOutcomeContract';
import { parseJsonObject } from '../../../../../lib/request';

const STATUS_BY_CODE: Record<PlanUndoErrorCode, number> = { NOT_FOUND: 404, CHANGED: 409, TOO_OLD: 409, REPLANNED: 409, GOAL_WEEK_FULL: 409, GOAL_DAY_FULL: 409, GOAL_UNCLEAR: 409, SLOT_TAKEN: 409 };

const isIdOrNull = (value: unknown): value is string | null => value === null || (typeof value === 'string' && value.length > 0);
function parseLinks(value: unknown): SkippedPlanLinks | null {
  const links = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  return links && isIdOrNull(links.goalActivityId) && isIdOrNull(links.captureId) ? { goalActivityId: links.goalActivityId, captureId: links.captureId } : null;
}

/**
 * AURA-UX-02-I2 -- Undo of the Done, Skip or Move the user just made (lib/planUndo.ts). Body, by what is undone:
 *   { outcome: 'DONE' }
 *   { outcome: 'SKIPPED', links, allowOverlap? }        links: as the Skip answered
 *   { outcome: 'MOVED', successorId, allowOverlap? }    successorId: the plan the Move created
 * Idempotent on an already restored plan. A refusal names its reason (`code`) and, where another plan is in the way,
 * that plan (`other`); nothing has changed then.
 */
export async function POST(req: NextRequest, { params }: { params: { planId: string } }) {
  const session = await getSessionFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(NextResponse.json({ error: 'Not authenticated.' }, { status: 401 }));

  const body = (await parseJsonObject(req)) ?? {};
  const allowOverlap = body.allowOverlap === true;
  const links = body.outcome === 'SKIPPED' ? parseLinks(body.links) : null;
  const successorId = body.outcome === 'MOVED' && typeof body.successorId === 'string' && body.successorId ? body.successorId : null;
  if (body.outcome !== 'DONE' && !links && !successorId) {
    return markNotApplied(NextResponse.json({ error: 'outcome must be DONE, SKIPPED (with links) or MOVED (with successorId).' }, { status: 400 }));
  }

  try {
    const plan = links ? await undoSkip(session.userId, params.planId, links, allowOverlap)
      : successorId ? await undoMove(session.userId, params.planId, successorId, allowOverlap)
      : await undoDone(session.userId, params.planId);
    return NextResponse.json({ plan });
  } catch (err) {
    // As in the log route: only a refusal that was rolled back is attested; anything else may have committed.
    if (err instanceof PlanUndoError) {
      return markNotApplied(NextResponse.json({ error: err.message, code: err.code, other: err.other }, { status: STATUS_BY_CODE[err.code] }));
    }
    return NextResponse.json({ error: 'Could not undo that.' }, { status: 500 });
  }
}
