/**
 * AURA-NUM-C3 (53025) -- stand-in for published.ts in PRODUCTION builds while
 * the numerology review gate (packages/numerology/src/review-status.json) is
 * not APPROVED. Swapped in by apps/web/numerology-build-exclusion.js, so the
 * approved interpretation text is not bundled until the gate opens.
 * `next dev` and tests use the real module.
 */
import type { InterpretationEntry } from './types';

export const PUBLISHED_CONTENT_VERSION = 'NUM_CONTENT_WITHHELD_GATE_PENDING' as const;

export const PUBLISHED_INTERPRETATIONS: readonly InterpretationEntry[] = [];
