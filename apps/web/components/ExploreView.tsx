'use client';

import React from 'react';
import { SUPPORTED_MUHURTHAM_ACTIVITY_IDS } from '../../../packages/recommendation/src/muhurthamFinder';
import { FULL_ACTIVITY_CATALOG } from '../../../packages/recommendation/src/personalizedTasks';
import { Dial, type DialSegment } from './Dial';
import { Icon, type IconName } from './Icon';
import { rem, spacing, tokens, typography } from './theme';
import { PageHeader, SectionHeader, TextButton } from './ui';

/**
 * Product Structure V2 -- Explore owns Panchang + Muhurtham (brief section
 * 23). Deliberately does NOT mix in "Your Moments" (that lives in Plan).
 *
 * AURA-UX-02 -- one calm landing screen in three parts:
 *   1. Today's Rhythm, the live Panchang dial (the primary entry);
 *   2. Panchang and Muhurtham: Panchang Calendar, Muhurtham Finder, and
 *      shortcuts into the finder with an occasion preselected;
 *   3. Know yourself: Birth Chart, Palmistry, Numerology;
 *   4. Reading: Wisdom (development only, AURA-WISDOM-05).
 *
 * Parts 3 and 4 are gated by its callers: an entry exists only when page.tsx passes
 * both its handler and (for gated guides) its card copy, so a closed launch
 * gate leaves no trace here -- no "coming soon" text. A later tradition
 * (Kabala) joins by adding one gated ExploreRow to that list.
 *
 * Explore is for discovery and knowledge (Product decision, 2026-12-20):
 * finding a time for an everyday activity, planning it and logging it belong
 * to Home and Plan, so nothing here opens them.
 *
 * The occasion list is never a second catalog -- it's
 * SUPPORTED_MUHURTHAM_ACTIVITY_IDS, the exact same list Muhurtham Finder's
 * own "What are you planning?" dropdown uses.
 */
interface ExploreViewProps {
  /** Used only to format today's date in the owner's own timezone. */
  timezone: string;
  /** Today's windows, the current one and the minute of day -- already computed by page.tsx. */
  rhythm?: { segments: DialSegment[]; nowMinute: number; title: string; detail: string };
  onOpenRhythm?: () => void;
  /** Opens the existing Birth Chart screen (no gate: it is already available under You). */
  onOpenBirthChart?: () => void;
  onOpenPanchang: () => void;
  onOpenMuhurtham: () => void;
  /** Quick Explore shortcuts: open Muhurtham Finder with this occasion
   * already selected (see MuhurthamFinderView's initialActivityId/Key). */
  onOpenMuhurthamWithActivity: (activityId: string) => void;
  /** AURA-PALM-01-I1 -- opens the educational Palmistry guide (the fourth
   * card). Purely educational and independent of every timing engine:
   * it never touches Panchang, Muhurtham or Plan Ahead state. Omitted
   * (card hidden) while the launch gate is closed -- see
   * isPalmistryAvailable, exported next to the guide component. */
  onOpenPalmistry?: () => void;
  /** AURA-PALM-01-P1 -- the card's copy is supplied by the guide's own module
   * (not hard-coded here) so production builds that exclude unapproved
   * Palmistry content ship none of its text. Card renders only when both
   * this and onOpenPalmistry are present. */
  palmistryCard?: { kicker: string; actionLabel: string; description: string; footer: string } | null;
  /** AURA-NUM-03-I1 -- opens the calculation-only Numerology profile. Card
   * renders only when both this and numerologyCard are present; page.tsx
   * passes undefined while the launch gate is closed (isNumerologyAvailable). */
  onOpenNumerology?: () => void;
  numerologyCard?: { kicker: string; actionLabel: string; description: string; footer: string } | null;
  /** AURA-WISDOM-05 -- development only: production builds pass neither (WisdomView.unpublished). */
  onOpenWisdom?: () => void;
  wisdomCard?: { kicker: string; actionLabel: string; description: string } | null;
}

type ExploreCardCopy = { kicker: string; actionLabel: string; description: string; footer?: string };

const FIRST_OCCASIONS = 4;

export function ExploreView({ timezone, rhythm, onOpenRhythm, onOpenBirthChart, onOpenPanchang, onOpenMuhurtham, onOpenMuhurthamWithActivity, onOpenPalmistry, palmistryCard, onOpenNumerology, numerologyCard, onOpenWisdom, wisdomCard }: ExploreViewProps) {
  const todayLabel = new Date().toLocaleDateString('en-US', { timeZone: timezone, weekday: 'long', month: 'long', day: 'numeric' });
  const [showAllOccasions, setShowAllOccasions] = React.useState(false);

  // Reuses the SAME occasion list Muhurtham Finder's own dropdown is built
  // from -- no duplicate catalog, and no invented occasions (there's no
  // "Marriage" entry in the real catalog, so it isn't offered here either).
  const occasions = SUPPORTED_MUHURTHAM_ACTIVITY_IDS
    .map((id) => FULL_ACTIVITY_CATALOG.find((activity) => activity.id === id))
    .filter((activity): activity is NonNullable<typeof activity> => Boolean(activity));
  const visibleOccasions = showAllOccasions ? occasions : occasions.slice(0, FIRST_OCCASIONS);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: spacing.xxl, paddingBottom: spacing.xxl, fontFamily: 'var(--as-font-body)', color: tokens.textPrimary }}>
      <PageHeader title="Explore" subtitle="Understand the day, the traditions and yourself." />

      {onOpenRhythm && (
        <button type="button" data-explore-rhythm aria-label={`Today’s Rhythm${rhythm ? `: ${rhythm.title}, ${rhythm.detail}` : ''}`} onClick={onOpenRhythm} style={{ ...groupStyle, display: 'flex', alignItems: 'center', gap: spacing.lg, padding: spacing.lg, width: '100%', textAlign: 'left', cursor: 'pointer', color: tokens.textPrimary }}>
          {rhythm && (
            <span style={{ width: 104, flexShrink: 0 }}>
              <Dial segments={rhythm.segments} nowMinute={rhythm.nowMinute} />
            </span>
          )}
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={{ ...typography.meta, display: 'block' }}>{todayLabel}</span>
            <span style={{ ...typography.sectionTitle, display: 'block', marginTop: 4, fontFamily: 'var(--as-title-font, inherit)', fontWeight: 700 }}>Today’s Rhythm</span>
            {rhythm && (
              <span style={{ ...typography.body, display: 'block', marginTop: 4 }}>
                {rhythm.title}<br />{rhythm.detail}
              </span>
            )}
          </span>
          <Icon name="chevronRight" size={18} />
        </button>
      )}

      <section>
        <SectionHeader label="Panchang and Muhurtham" />
        <div style={groupStyle}>
          <ExploreRow icon="plan" copy={{ kicker: 'Panchang Calendar', actionLabel: 'Explore the day', description: 'Tithi, Nakshatra, Yoga and Karana for any date.' }} onClick={onOpenPanchang} first />
          <ExploreRow icon="sunrise" copy={{ kicker: 'Muhurtham Finder', actionLabel: 'Find an auspicious time', description: 'Favorable dates for an important occasion.' }} onClick={onOpenMuhurtham} />
        </div>

        <h3 style={{ ...typography.sectionEyebrow, margin: `${spacing.lg}px 0 ${spacing.sm}px` }}>Start with an occasion</h3>
        <div id="explore-occasions" style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
          {visibleOccasions.map((activity) => (
            <button key={activity.id} type="button" onClick={() => onOpenMuhurthamWithActivity(activity.id)} style={occasionStyle}>
              {activity.title}
            </button>
          ))}
        </div>
        {occasions.length > FIRST_OCCASIONS && (
          <TextButton aria-expanded={showAllOccasions} onClick={() => setShowAllOccasions((v) => !v)} style={{ minHeight: 44 }}>
            {showAllOccasions ? 'Show fewer' : `Show all ${occasions.length} occasions`}
          </TextButton>
        )}
      </section>

      {(onOpenBirthChart || (onOpenPalmistry && palmistryCard) || (onOpenNumerology && numerologyCard)) && (
        <section>
          <SectionHeader label="Know yourself" />
          <div style={groupStyle}>
            {onOpenBirthChart && (
              <ExploreRow icon="moon" copy={{ kicker: 'Birth Chart', actionLabel: 'See your chart', description: 'Your Janma Rashi, Nakshatra and today’s transits.' }} onClick={onOpenBirthChart} first />
            )}
            {onOpenPalmistry && palmistryCard && <ExploreRow icon="leaf" copy={palmistryCard} onClick={onOpenPalmistry} first={!onOpenBirthChart} />}
            {onOpenNumerology && numerologyCard && <ExploreRow icon="insights" copy={numerologyCard} onClick={onOpenNumerology} first={!onOpenBirthChart && !(onOpenPalmistry && palmistryCard)} />}
          </div>
        </section>
      )}

      {onOpenWisdom && wisdomCard && (
        <section>
          <SectionHeader label="Reading" />
          <div style={groupStyle}>
            <ExploreRow icon="wisdom" copy={wisdomCard} onClick={onOpenWisdom} first />
          </div>
        </section>
      )}
    </div>
  );
}

/** One destination: icon, name, one line, chevron -- the same for every part of Explore. */
function ExploreRow({ icon, copy, onClick, first = false }: { icon: IconName; copy: ExploreCardCopy; onClick: () => void; first?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${copy.kicker} — ${copy.actionLabel}`}
      style={{ display: 'flex', alignItems: 'center', gap: spacing.md, width: '100%', boxSizing: 'border-box', minHeight: 68, padding: `${spacing.md}px ${spacing.lg}px`, border: 'none', borderTop: first ? 'none' : `1px solid ${tokens.borderSubtle}`, background: 'transparent', color: tokens.textPrimary, textAlign: 'left', cursor: 'pointer' }}
    >
      <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 20, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: tokens.positiveSoft, color: tokens.accent }}>
        <Icon name={icon} size={20} />
      </span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ ...typography.bodyStrong, display: 'block', fontSize: rem(15) }}>{copy.kicker}</span>
        <span style={{ ...typography.meta, display: 'block', marginTop: 2 }}>{copy.description}</span>
        {copy.footer && <span style={{ ...typography.meta, display: 'block', marginTop: 4, fontWeight: 600 }}>{copy.footer}</span>}
      </span>
      <span style={{ color: tokens.textMuted }}><Icon name="chevronRight" size={18} /></span>
    </button>
  );
}

const groupStyle: React.CSSProperties = {
  background: tokens.cardBg,
  border: `1px solid ${tokens.cardBorder}`,
  borderRadius: 16,
  boxShadow: tokens.cardShadow,
  boxSizing: 'border-box',
  overflow: 'hidden',
};

const occasionStyle: React.CSSProperties = {
  minHeight: 44,
  border: `1px solid ${tokens.borderDefault}`,
  borderRadius: 999,
  background: tokens.controlBg,
  color: tokens.textPrimary,
  padding: '0 16px',
  fontSize: rem(13),
  fontWeight: 600,
  cursor: 'pointer',
};
