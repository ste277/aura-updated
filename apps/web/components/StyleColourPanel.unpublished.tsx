'use client';

import React from 'react';

/**
 * AURA-STYLE-BUNDLE-01 -- production stand-in for ./StyleColourPanel while the Personal
 * Style review gate (packages/numerology/src/style-review-status.json) is not
 * APPROVED. Swapped in by apps/web/style-build-exclusion.js so none of the
 * component's Personal Style copy is bundled. It must stay content-free and
 * export exactly the names ./StyleColourPanel exports (checked by
 * test/styleBundleExclusion.test.ts).
 */
export function StyleColourPanel(_props: { birthDate: unknown; today: unknown; userId?: string }): React.ReactElement | null {
  return null;
}
