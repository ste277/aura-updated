'use client';

import React from 'react';
import { getActivityDefinition } from '../../../packages/recommendation/src/activityDefinitions';
import { deriveTraditionalCoverageLevel, resolveMuhurtaRulePack } from '../../../packages/muhurta/src/muhurtaRulePacks';
import { CANONICAL_WINDOW_LABEL } from '../lib/cautionOverlapText';
import { traditionalCoverageExplanation } from '../lib/muhurthamTraditionalCoverageText';
import { PANCHANG_EXPLANATIONS, type PanchangExplanationKey } from '../lib/panchangCalendarExplanations';
import { SurfaceCard } from './ui';
import { Icon } from './Icon';
import { spacing, tokens, typography } from './theme';

/**
 * AURA-UX-02 Explore -- what tradition considers for one occasion: the rule
 * pack the Muhurtham search itself applies, read out as text. Display only --
 * the same resolveMuhurtaRulePack() data, no second rule table, and the same
 * coverage wording the results carry (no claim of completeness).
 */

/** Rule packs match Tithi names by pattern ("/^Amavasya$/"); this is the name inside it. */
export const tithiName = (pattern: RegExp): string => pattern.source.replace(/[\^$]/g, '');

const GRAHA_NAME: Record<string, string> = { Jupiter: 'Jupiter (Guru)', Venus: 'Venus (Shukra)' };

export function MuhurthamTradition({ activityId, title }: { activityId: string; title: string }) {
  const definition = getActivityDefinition(activityId);
  if (!definition) return null;
  const pack = resolveMuhurtaRulePack(definition.muhurta);
  const periods: PanchangExplanationKey[] = [
    ...(pack.periodRules?.kharmasRashiIndices.length ? (['KHARMAS'] as const) : []),
    ...(pack.periodRules?.chaturmas ? (['CHATURMAS'] as const) : []),
    ...(pack.periodRules?.adhikaMasa ? (['ADHIKA_MASA'] as const) : []),
  ];
  const favored = [
    { label: 'Tithi', names: pack.tithi.favorable.map(tithiName) },
    { label: 'Nakshatra', names: pack.nakshatra.favorable },
    { label: 'Yoga', names: pack.yoga.favorable },
    { label: 'Karana', names: pack.karana.favorable },
  ].filter((row) => row.names.length > 0);
  // The finder excludes a factor only where the pack's own data is authoritative for the occasion
  // (isAuthoritativeAvoid*); otherwise the same list only lowers a date's rating. The three caution
  // periods are always excluded (isInauspiciousCommencementWindow).
  const factors = [
    { label: 'Tithi', names: pack.tithi.avoid.map(tithiName), excludes: pack.coverage.tithi === 'IMPLEMENTED' },
    { label: 'Nakshatra', names: pack.nakshatra.avoid, excludes: pack.coverage.nakshatra === 'IMPLEMENTED' },
    { label: 'Yoga', names: pack.yoga.avoid, excludes: pack.coverage.yogaAuthoritative === 'IMPLEMENTED' },
    { label: 'Karana', names: pack.karana.avoid, excludes: pack.coverage.karanaAuthoritative === 'IMPLEMENTED' },
  ].filter((row) => row.names.length > 0);
  const avoided = [
    { label: 'Time of day', names: [CANONICAL_WINDOW_LABEL.RAHU_KALAM!, CANONICAL_WINDOW_LABEL.YAMA!, CANONICAL_WINDOW_LABEL.GULIKA!] },
    ...factors.filter((row) => row.excludes),
    ...(pack.combustionRules?.length ? [{ label: 'Combustion', names: pack.combustionRules.map((graha) => GRAHA_NAME[graha] ?? graha) }] : []),
  ];
  const lessFavored = factors.filter((row) => !row.excludes);

  return (
    <SurfaceCard>
      <section aria-label={`What tradition considers for ${title}`} data-muhurtham-tradition={activityId}>
        <h2 style={{ ...typography.sectionTitle }}>What tradition considers</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>{traditionalCoverageExplanation(deriveTraditionalCoverageLevel(pack))}</p>
        <Factors heading="Favored" rows={favored} />
        <details style={{ marginTop: spacing.md, borderTop: `1px solid ${tokens.borderSubtle}` }}>
          <summary style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 48, cursor: 'pointer', listStyle: 'none' }}>
            <span style={{ ...typography.bodyStrong, flex: 1 }}>What is avoided, and why</span>
            <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
          </summary>
          <Factors heading="Avoided" rows={avoided} />
          {lessFavored.length > 0 && <Factors heading="Less favored (lowers a date’s rating)" rows={lessFavored} />}
          {/* Where the occasion's own Yoga and Karana lists are exclusions, they already cover these. */}
          {pack.coverage.yogaAuthoritative !== 'IMPLEMENTED' && (
            <p style={{ ...typography.meta, marginTop: spacing.sm, lineHeight: 1.5 }}>Difficult Yogas and Vishti Karana also lower a date’s rating.</p>
          )}
          {periods.map((key) => (
            <p key={key} style={{ ...typography.meta, marginTop: spacing.md, lineHeight: 1.5 }}>
              <strong style={{ color: tokens.textPrimary }}>{PERIOD_NAME[key]}. </strong>
              {PANCHANG_EXPLANATIONS[key]}
            </p>
          ))}
          <p style={{ ...typography.meta, marginTop: spacing.md, lineHeight: 1.5 }}>{PANCHANG_EXPLANATIONS.RAHU_KALAM}</p>
          <p style={{ ...typography.meta, marginTop: spacing.sm, lineHeight: 1.5 }}>{PANCHANG_EXPLANATIONS.YAMA}</p>
          <p style={{ ...typography.meta, marginTop: spacing.sm, lineHeight: 1.5 }}>{CANONICAL_WINDOW_LABEL.GULIKA}. {PANCHANG_EXPLANATIONS.GULIKA}</p>
        </details>
      </section>
    </SurfaceCard>
  );
}

const PERIOD_NAME: Partial<Record<PanchangExplanationKey, string>> = { KHARMAS: 'Kharmas', CHATURMAS: 'Chaturmas', ADHIKA_MASA: 'Adhika Masa' };

function Factors({ heading, rows }: { heading?: string; rows: Array<{ label: string; names: string[] }> }) {
  return (
    <>
      {heading && <h3 style={{ ...typography.sectionEyebrow, marginTop: spacing.md }}>{heading}</h3>}
      <dl style={{ margin: `${spacing.xs}px 0 0` }}>
        {rows.map((row) => (
          <div key={row.label} style={{ display: 'flex', gap: spacing.md, padding: '6px 0' }}>
            <dt style={{ ...typography.meta, width: 84, flexShrink: 0 }}>{row.label}</dt>
            <dd style={{ ...typography.meta, margin: 0, color: tokens.textPrimary, minWidth: 0 }}>{row.names.join(', ')}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}
