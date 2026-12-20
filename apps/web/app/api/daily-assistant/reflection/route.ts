import { NextRequest, NextResponse } from 'next/server';
import { getDailyReflection, saveDailyReflection } from '../../../../lib/db';
import { SESSION_UNAVAILABLE, sessionUnavailableResponse, getSessionWithUserFromRequest } from '../../../../lib/session';
import { parseJsonObject } from '../../../../lib/request';
import { checkReflectionDate, checkReflectionPatch, isFutureReflectionDate } from '../../../../lib/reflectionRules';
import { markNotApplied } from '../../../../lib/writeOutcomeContract';

/**
 * One day's private check-in (rules: lib/reflectionRules.ts). `date` is a calendar day ("YYYY-MM-DD"); omitted, it is
 * today in the owner's Timing Location.
 *
 * The answers can hold journal text: they are never stored by a cache, and a failure logs only its error code (a
 * database error's own message can quote the row).
 */
const PRIVATE = { 'Cache-Control': 'private, no-store' };
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: PRIVATE });

function logFailure(action: 'read' | 'save', err: unknown) {
  const code = (err as { code?: unknown } | null)?.code;
  console.error(`[daily-reflection] ${action} failed (${typeof code === 'string' ? code : 'no code'})`);
}

export async function GET(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return answer({ error: 'Not authenticated.' }, 401);
  if (!session.user) return answer({ error: 'User not found.' }, 404);

  const date = checkReflectionDate(req.nextUrl.searchParams.get('date') ?? undefined, session.user.timezone);
  if (!date.ok) return answer({ error: date.error, code: date.code }, 400);
  try {
    return answer(await getDailyReflection(session.userId, date.value));
  } catch (err) {
    logFailure('read', err);
    return answer({ error: 'Could not load this reflection.' }, 500);
  }
}

/**
 * Saves the supplied fields of one day and leaves every omitted one as it is (`null` answered: the day has no record,
 * because only clearing was asked for). A journal text edited from an older
 * version is refused (409 NOTES_CHANGED, with the stored record) and nothing is saved then.
 */
export async function POST(req: NextRequest) {
  const session = await getSessionWithUserFromRequest(req);
  if (session === SESSION_UNAVAILABLE) return sessionUnavailableResponse();
  if (!session) return markNotApplied(answer({ error: 'Not authenticated.' }, 401));
  if (!session.user) return markNotApplied(answer({ error: 'User not found.' }, 404));

  const body = await parseJsonObject(req);
  if (!body) return markNotApplied(answer({ error: 'A valid JSON request body is required.' }, 400));
  const date = checkReflectionDate(body.date, session.user.timezone);
  if (!date.ok) return markNotApplied(answer({ error: date.error, code: date.code }, 400));
  const patch = checkReflectionPatch(body);
  if (!patch.ok) return markNotApplied(answer({ error: patch.error, code: patch.code }, 400));

  try {
    if (isFutureReflectionDate(date.value, session.user.timezone) && !(await getDailyReflection(session.userId, date.value))) {
      return markNotApplied(answer({ error: "You can't add a reflection for a future day.", code: 'FUTURE_DATE' }, 400));
    }
    const result = await saveDailyReflection(session.userId, date.value, patch.value);
    if (result.saved) return answer(result.record);
    return markNotApplied(answer({ error: 'This journal entry was changed somewhere else. Nothing was replaced.', code: 'NOTES_CHANGED', current: result.current }, 409));
  } catch (err) {
    logFailure('save', err);
    return answer({ error: 'Could not save this reflection.' }, 500);
  }
}
