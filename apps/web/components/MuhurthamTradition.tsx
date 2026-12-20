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
  const avoided = [
    { label: 'Tithi', names: pack.tithi.avoid.map(tithiName) },
    { label: 'Nakshatra', names: pack.nakshatra.avoid },
    { label: 'Yoga', names: pack.yoga.avoid },
    { label: 'Karana', names: pack.karana.avoid },
    { label: 'Time of day', names: [CANONICAL_WINDOW_LABEL.RAHU_KALAM!, CANONICAL_WINDOW_LABEL.YAMA!] },
    { label: 'Combustion', names: (pack.combustionRules ?? []).map((graha) => GRAHA_NAME[graha] ?? graha) },
  ].filter((row) => row.names.length > 0);

  return (
    <SurfaceCard>
      <section aria-label={`What tradition considers for ${title}`} data-muhurtham-tradition={activityId}>
        <h2 style={{ ...typography.sectionTitle }}>What tradition considers</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>{traditionalCoverageExplanation(deriveTraditionalCoverageLevel(pack))}</p>
        <Factors heading="Favored" rows={favored} />
        <details style={{ marginTop: spacing.md, borderTop: `1px solid ${tokens.borderSubtle}` }}>
          <summary style={{ display: 'flex', alignItems: 'center', gap: spacing.md, minHeight: 48, cursor: 'pointer', listStyle: 'none' }}>
            <span style={{ ...typography.bodyStrong, flex: 1 }}>Avoided, and why</span>
            <span data-disclosure-chevron aria-hidden="true"><Icon name="chevronDown" size={18} /></span>
          </summary>
          <Factors rows={avoided} />
          {periods.map((key) => (
            <p key={key} style={{ ...typography.meta, marginTop: spacing.md, lineHeight: 1.5 }}>
              <strong style={{ color: tokens.textPrimary }}>{PERIOD_NAME[key]}. </strong>
              {PANCHANG_EXPLANATIONS[key]}
            </p>
          ))}
          <p style={{ ...typography.meta, marginTop: spacing.md, lineHeight: 1.5 }}>{PANCHANG_EXPLANATIONS.RAHU_KALAM}</p>
          <p style={{ ...typography.meta, marginTop: spacing.sm, lineHeight: 1.5 }}>{PANCHANG_EXPLANATIONS.YAMA}</p>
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
