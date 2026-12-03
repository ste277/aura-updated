/**
 * AURA-STYLE-BUNDLE-01 -- the always-shipped part of Personal Style: the review
 * gate, the launch check and the one intentionally ungated reply text (R3
 * gemstone caveat, used by Ask Aura while the gate is closed).
 *
 * The gated content lives in styleContent.ts, which production builds replace
 * with an empty stand-in while the gate is not APPROVED
 * (apps/web/style-build-exclusion.js).
 */
import reviewStatus from './style-review-status.json';

export const STYLE_REVIEW: { status: string } = reviewStatus;

/** R3: the practitioner caveat is attributed to practitioners (SR-18 read; SR-19 snippets), not stated as fact. */
export const GEMSTONE_CAVEAT =
  'Some Jyotiṣa practitioners recommend considering the full birth chart before choosing a gemstone. Aura does not recommend personalised gemstones.';

/** Same launch-gate shape as isNumerologyAvailable / isPalmistryAvailable. */
export function isStyleGuidanceAvailable(status: string = STYLE_REVIEW.status, nodeEnv: string | undefined = process.env.NODE_ENV): boolean {
  return status === 'APPROVED' || nodeEnv !== 'production';
}
