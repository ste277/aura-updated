'use client';

import React from 'react';

/**
 * AURA-STYLE-BUNDLE-01 -- production stand-in for ./StyleGuidanceBlocks while the Personal
 * Style review gate (packages/numerology/src/style-review-status.json) is not
 * APPROVED. Swapped in by apps/web/style-build-exclusion.js so none of the
 * component's Personal Style copy is bundled. It must stay content-free and
 * export exactly the names ./StyleGuidanceBlocks exports (checked by
 * test/styleBundleExclusion.test.ts).
 */
export function StyleGuidanceBlocks(_props: { guidance: unknown; compact?: boolean }): React.ReactElement | null {
  return null;
}
