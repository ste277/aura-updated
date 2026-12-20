import { formatPlanOverlapTime } from './schedulingEligibilityPresentation';
import type { UndoOtherPlan } from './homeCompletion';

/**
 * What Home and Plan say about undoing a Done, Skip or Move. The server
 * decides (POST /api/plans/:id/undo, lib/planUndo.ts); this is wording only.
 * planUndoRefusal is HomeDashboard's own text, moved here unchanged
 * (AURA-UX-02 Plan), so both screens explain a refusal in the same words.
 */
export type PlanUndoOutcome = 'DONE' | 'SKIPPED' | 'MOVED';
/** `overlap`: it can still be undone if the user accepts `other` at that time. `final`: it cannot. */
export type PlanUndoIssue = { text: string; overlap?: boolean; final?: boolean; other?: UndoOtherPlan };

export const planChangeSaid = (outcome: PlanUndoOutcome, title: string): string =>
  `${title} ${outcome === 'DONE' ? 'marked done' : outcome === 'SKIPPED' ? 'skipped' : 'moved'}.`;
export const planRestoredSaid = (title: string): string => `${title} is back in your plans.`;

export function planUndoRefusal(title: string, code: string | null, other: UndoOtherPlan | null, timezone: string): PlanUndoIssue {
  const at = other ? `“${other.title}” (${formatPlanOverlapTime(other, timezone)})` : 'another plan';
  switch (code) {
    case 'SLOT_TAKEN':
      return { text: `${title}'s time now overlaps ${at}. Other plans may overlap it too: undoing anyway accepts all of them.`, overlap: true, ...(other ? { other } : {}) };
    case 'REPLANNED':
      return { text: `${title} has been planned again since: ${at}. Bringing this one back would plan it twice, so it stays as it is.`, final: true, ...(other ? { other } : {}) };
    case 'GOAL_WEEK_FULL':
      return { text: `This week's sessions for ${title} are all planned already. Skip or move one, then undo this.` };
    case 'GOAL_DAY_FULL':
      return { text: `${title} is planned once a day, and that day has another one now. Skip or move it, then undo this.` };
    case 'GOAL_UNCLEAR':
      return { text: `Aura can't confirm that ${title} still fits its goal, so it stays as it is.`, final: true };
    case 'TOO_OLD':
      return { text: `${title} was changed too long ago to undo.`, final: true };
    default:
      return { text: `Aura can't undo this now: ${title}, or what it was for, has changed since. It stays as it is.` };
  }
}

export function parseUndoOtherPlan(value: unknown): UndoOtherPlan | null {
  const other = value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  return other && typeof other.planId === 'string' && typeof other.title === 'string' && typeof other.plannedStartAt === 'string' && typeof other.plannedEndAt === 'string'
    ? { planId: other.planId, title: other.title, plannedStartAt: other.plannedStartAt, plannedEndAt: other.plannedEndAt }
    : null;
}
