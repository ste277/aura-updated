import { NextResponse } from 'next/server';
import { MY_GROUPS_CAPABILITY_HEADER, myGroupsCapabilityHeaderValue } from './myGroupsGate';

/** AURA-MG-01-I1 -- shared /api/groups route helpers (route files may only
 * export handlers). */
export function withGroupsCapability(res: NextResponse, enabled: boolean): NextResponse {
  res.headers.set(MY_GROUPS_CAPABILITY_HEADER, myGroupsCapabilityHeaderValue(enabled));
  return res;
}

/** The only response a route gives while Groups is disabled on the server:
 * no session check, no database read, no group data. */
export const notFoundWhileDisabled = () =>
  withGroupsCapability(NextResponse.json({ error: 'Not found.' }, { status: 404 }), false);
