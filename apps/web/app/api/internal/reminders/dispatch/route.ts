import { NextRequest, NextResponse } from 'next/server';
import { dispatchDueReminderPushes } from '../../../../../lib/reminderDelivery';
import { dispatchSecrets, isDispatchAuthorized } from '../../../../../lib/reminderDispatchAuth';
import { runDailyCleanup } from '../../../../../lib/dailyCleanup';

/**
 * Web Push V1 (brief section 19/32) -- the scheduler's trigger point.
 * Not a page, an internal API, gated by a shared secret compared in the
 * Authorization header, fail-closed like /api/internal/product-metrics
 * (this codebase's own existing internal-endpoint convention) -- a
 * missing/mismatched secret returns 404, not 401, so the route's existence
 * isn't revealed to an unauthenticated prober.
 *
 * Accepts `Authorization: Bearer <secret>` specifically because that is
 * Vercel's OWN documented convention for protecting Cron Jobs (set
 * CRON_SECRET in the Vercel dashboard's Cron Jobs settings to the same
 * value as INTERNAL_REMINDER_DISPATCH_SECRET here, and Vercel sends it
 * automatically on every scheduled invocation -- no custom header wiring
 * needed). An external scheduler (cron-job.org, a GitHub Actions
 * scheduled workflow, etc.) can send the identical header manually.
 *
 * Does NOT recalculate reminder eligibility, does NOT reimplement
 * deriveAuraReminders() -- see lib/reminderDelivery.ts's
 * dispatchDueReminderPushes(), which is the entire body of this route.
 */

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!isDispatchAuthorized(req.headers.get('authorization'), dispatchSecrets())) {
    return NextResponse.json({ error: 'Not found.' }, { status: 404 });
  }

  const startedAt = Date.now();
  const result = await dispatchDueReminderPushes(new Date());
  const durationMs = Date.now() - startedAt;

  // AURA-AUTH-SESSION-01-I2 (design §2.4), I2-R2 (Rev 4 B3) and AURA-MCP-REL-01
  // (O-6): the ONE daily, bounded, idempotent cleanup (lib/dailyCleanup.ts) --
  // AuthSession rows, expired MCP consent finalizations and, where MCP is
  // enabled, the MCP OAuth store, orphaned tokens, rate-limit windows and
  // durable audit events. Background only and independent of the dispatch
  // result: a failure is reported, never thrown.
  const { authSessionCleanup, mcpConsentCleanup, mcpStoreCleanup, accountDeletionPurge, accountDeletionReceipts } = await runDailyCleanup();

  // Brief section 48: the exact counts a performance report needs, plus
  // total wall-clock duration -- no Panchang/Muhurtham/Timing
  // Search/natal computation happens anywhere in this path.
  // AURA-REM-01: 503 (not 200) when Web Push isn't configured, so a
  // scheduler's run history shows the misconfiguration instead of "success".
  return NextResponse.json({ ...result, durationMs, authSessionCleanup, mcpConsentCleanup, mcpStoreCleanup, accountDeletionPurge, accountDeletionReceipts }, { status: result.configured ? 200 : 503 });
}

// Vercel Cron Jobs invoke via GET by default; support both so the same
// secret check protects whichever method the scheduler actually uses.
export async function GET(req: NextRequest) {
  return POST(req);
}
