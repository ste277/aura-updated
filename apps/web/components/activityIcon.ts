import type { ActivityCategory } from '../../../packages/recommendation/src/personalizedTasks';
import { getActivityProfileById } from '../../../packages/recommendation/src/personalizedTasks';
import type { IconName } from './Icon';

/**
 * AURA-UX-02-I2 (D) -- Home shows a shared line icon per activity instead of
 * the catalogue's emoji. Presentation only: the icon is looked up from the
 * activity's EXISTING category (the catalogue's data and classification are
 * not changed); anything unknown falls back to the neutral sparkle.
 */
const ICON_BY_CATEGORY: Record<ActivityCategory, IconName> = {
  WORK: 'briefcase',
  FOCUS: 'goal',
  WORKOUT: 'dumbbell',
  TRAVEL: 'car',
  RELATIONSHIP: 'reflection',
  SOCIAL: 'people',
  LEARNING: 'wisdom',
  FINANCE: 'coin',
  SPIRITUAL: 'leaf',
  HOME: 'home',
  MEAL: 'utensils',
  MICRO_BREAK: 'cup',
  REST: 'moon',
  ROUTINE: 'check',
  NEW_BEGINNING: 'sunrise',
};

export const FALLBACK_ACTIVITY_ICON: IconName = 'ask';

export function activityIconForCategory(category: string | null | undefined): IconName {
  return (category && (ICON_BY_CATEGORY as Record<string, IconName>)[category]) || FALLBACK_ACTIVITY_ICON;
}

export function activityIconForActivityId(activityId: string | null | undefined): IconName {
  return activityIconForCategory(activityId ? getActivityProfileById(activityId)?.category : undefined);
}
