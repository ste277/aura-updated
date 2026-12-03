/**
 * AURA-STYLE-BUNDLE-01 -- stand-in for styleContent.ts in PRODUCTION builds
 * while the Personal Style review gate (style-review-status.json) is not
 * APPROVED. Swapped in by apps/web/style-build-exclusion.js, so no gated
 * Personal Style text is bundled until the gate opens. `next dev` and tests
 * use the real module.
 *
 * It must stay content-free and export every runtime name styleContent.ts
 * exports (checked by test/styleBundleExclusion.test.ts). The runtime gate
 * keeps these from being called; if that guard ever failed, the builders
 * return nothing or throw rather than show anything.
 */
import type { GregorianDate } from './types';
import type { StyleGuidance, StyleGuidanceInput, StyleTraditionRow } from './styleContent';

export const STYLE_CONTENT_WITHHELD = 'NUM_STYLE_WITHHELD_GATE_PENDING' as const;

export const STYLE_IDS = Object.freeze({
  BUNDLE: STYLE_CONTENT_WITHHELD,
  CHEIRO_PRINCIPAL_COLOUR: STYLE_CONTENT_WITHHELD,
  INDIAN_TABLE_GARMENT: STYLE_CONTENT_WITHHELD,
  VARA_LORD_CIVIL: STYLE_CONTENT_WITHHELD,
  VARA_LORD_GARMENT: STYLE_CONTENT_WITHHELD,
  PRACTICAL_OCCASION: STYLE_CONTENT_WITHHELD,
  EDU_GEMSTONE: STYLE_CONTENT_WITHHELD,
});
export const STYLE_SOURCES = Object.freeze({});
export const CHEIRO_PRINCIPAL_COLOURS = Object.freeze({});
export const PHALADEEPIKA_GARMENT = Object.freeze({});
export const INDIAN_TABLE_PLANETS = Object.freeze({});
export const VARA_LORDS = Object.freeze({});
export const VARA_ORDER: readonly string[] = Object.freeze([]);
export function varaNameForCivilDate(_d: GregorianDate): string {
  return '';
}
export const CIVIL_MIDNIGHT_NOTE = '';
export const PRACTICAL_NOTES = Object.freeze({});
export const PRACTICAL_CLOSING_LINE = '';
export const PRACTICAL_HEADING = '';
export const NO_PREFERENCE_OVERRIDE_LINE = '';
export const PREFERENCE_FIRST_LINE = '';
export const EVERYDAY_ABSENT_LINE = '';
export function buildStyleGuidance(_input: StyleGuidanceInput): StyleGuidance {
  throw new Error(`Personal Style guidance is not in this build (${STYLE_CONTENT_WITHHELD}).`);
}
export function summariseConflicts(_rows: StyleTraditionRow[]): string | null {
  return null;
}
export function buildDailyStyleLine(_varaName: string | undefined): { text: string; id: string; sourceIds: string[] } | null {
  return null;
}
export const GEMSTONE_EDUCATION = Object.freeze({ id: STYLE_CONTENT_WITHHELD, sourceIds: [] as string[], paragraphs: [] as string[] });
export const GEMSTONE_QUESTION_REPLY = '';
