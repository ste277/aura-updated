/**
 * AURA-MG-01-I1 (63002) -- the My Groups feature switches (design AURA-MG-01,
 * MG-D8). Same two-function pattern as lib/myPeopleGate.ts.
 *
 * 1. AURA_MY_GROUPS_ENABLED -- AUTHORITATIVE, server-only, read from the
 *    runtime environment on every request (never NEXT_PUBLIC_, never inlined).
 *    Enabled ONLY for the exact value "1", AND only while My People is
 *    enabled on the server (AURA_MY_PEOPLE_ENABLED = "1"): groups are made of
 *    My People records, so Groups can never be on while My People is off.
 *    Unset or anything else means DISABLED in every environment. Both
 *    switches are therefore enforced server-side.
 *
 * 2. NEXT_PUBLIC_AURA_MY_GROUPS -- PRESENTATION ONLY (build-time inlined). It
 *    can only HIDE Groups UI; the client shows Groups only when it is "1" AND
 *    the server confirms with `x-aura-my-groups: enabled`. MG-1 has no UI;
 *    the client functions exist so MG-2 uses the same contract.
 *
 * While disabled every /api/groups route answers 404 before any database
 * read, so a switched-off deployment exposes no group data. Group data is
 * still exported, and still removed by person / account deletion (database
 * cascades), whatever the switch says.
 */
import { isMyPeopleServerEnabled } from './myPeopleGate';

export interface MyGroupsServerEnv {
  AURA_MY_GROUPS_ENABLED?: string;
  AURA_MY_PEOPLE_ENABLED?: string;
}

/** Authoritative server-side switch. Server code only. */
export function isMyGroupsServerEnabled(
  env: MyGroupsServerEnv = {
    AURA_MY_GROUPS_ENABLED: process.env.AURA_MY_GROUPS_ENABLED,
    AURA_MY_PEOPLE_ENABLED: process.env.AURA_MY_PEOPLE_ENABLED,
  }
): boolean {
  return env.AURA_MY_GROUPS_ENABLED === '1' && isMyPeopleServerEnabled({ AURA_MY_PEOPLE_ENABLED: env.AURA_MY_PEOPLE_ENABLED });
}

/** The response header through which the server tells the client its state. */
export const MY_GROUPS_CAPABILITY_HEADER = 'x-aura-my-groups';

export function myGroupsCapabilityHeaderValue(serverEnabled: boolean): 'enabled' | 'disabled' {
  return serverEnabled ? 'enabled' : 'disabled';
}

/** Client presentation flag. The default parameter must reference
 * `process.env.NEXT_PUBLIC_AURA_MY_GROUPS` literally for Next.js to inline it. */
export function isMyGroupsPresentationEnabled(
  value: string | undefined = process.env.NEXT_PUBLIC_AURA_MY_GROUPS
): boolean {
  return value === '1';
}

/** What the client may show: the public flag AND the server's confirmation. */
export function isMyGroupsClientEffective(presentationEnabled: boolean, serverHeader: string | null | undefined): boolean {
  return presentationEnabled && serverHeader === 'enabled';
}
