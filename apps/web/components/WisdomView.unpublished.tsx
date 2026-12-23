'use client';

import React from 'react';

/**
 * AURA-WISDOM-05 -- what every production build gets instead of ./WisdomView (wisdom-build-exclusion.js). Content-free;
 * must export exactly the names page.tsx imports from ./WisdomView (checked by test/wisdom05Reading.test.ts).
 */
export function isWisdomAvailable(): boolean {
  return false;
}

export const WISDOM_EXPLORE_CARD: { kicker: string; actionLabel: string; description: string } | null = null;

export function WisdomView(_props: { account: string; today: string; startWithEvening?: boolean; backLabel: string; onBack: () => void }): React.ReactElement | null {
  return null;
}

export function EveningReading(_props: { account: string; onOpen: () => void }): React.ReactElement | null {
  return null;
}
