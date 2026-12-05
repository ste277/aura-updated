/**
 * AURA-PLAN-WRITE-01 (F6) -- the AUTH 40717 refresh rule for a CONFIRMED Plan write that may complete late
 * (after Back, a tab switch, or an account change). Framework-free so it is tested directly.
 *
 *   - refreshed NOW only while the originating session is current AND a destination view is active;
 *   - otherwise the destination is marked STALE and loaded fresh ONCE when one becomes active again;
 *   - a write from an ended / replaced session does nothing (the replacement session's views load
 *     themselves); nothing here navigates or reopens anything.
 */
export interface PlanWriteRefreshDeps {
  /** The originating session is still current (sessionOperation.isCurrent). */
  isCurrent(): boolean;
  /** A view that shows what the write changed is the active one. */
  isDestinationActive(): boolean;
  /** The read-only refresh of those destinations. Must never reject the caller. */
  refresh(): Promise<void>;
}

export interface PlanWriteRefreshRule {
  /** A confirmed Plan write completed (possibly late). */
  confirmedWrite(): Promise<'refreshed' | 'marked_stale' | 'ignored'>;
  /** A destination became active: loads once if it was marked stale. */
  destinationActivated(): Promise<'refreshed' | 'not_stale' | 'ignored'>;
  readonly stale: boolean;
}

export function createPlanWriteRefreshRule(deps: PlanWriteRefreshDeps): PlanWriteRefreshRule {
  let stale = false;
  const run = async () => {
    try {
      await deps.refresh();
    } catch {
      // last known state stays (a refresh never fails the write)
    }
  };
  return {
    get stale() {
      return stale;
    },
    async confirmedWrite() {
      if (!deps.isCurrent()) return 'ignored';
      if (!deps.isDestinationActive()) {
        stale = true;
        return 'marked_stale';
      }
      stale = false;
      await run();
      return 'refreshed';
    },
    async destinationActivated() {
      if (!deps.isCurrent()) return 'ignored';
      if (!stale || !deps.isDestinationActive()) return 'not_stale';
      stale = false;
      await run();
      return 'refreshed';
    },
  };
}
