'use client';

/**
 * Personal Style Guidance -- Explore panel inside the gated NumerologyView.
 * Shows only rows A1/A2 for the birth number (no weekday, no occasion), the
 * "based on" block, and an optional education section (weekday lords and
 * their Phaladeepika garment descriptions, plus gemstone education E1).
 * Rendered only while the style review gate is open (PENDING -> hidden in
 * production). No arithmetic, no storage, no network.
 */
import React, { useState } from 'react';
import {
  buildStyleGuidance,
  CIVIL_MIDNIGHT_NOTE,
  GEMSTONE_EDUCATION,
  PHALADEEPIKA_GARMENT,
  VARA_LORDS,
  VARA_ORDER,
  isStyleGuidanceAvailable,
  type GregorianDate,
} from '../../../packages/numerology/src';
import * as theme from './theme';
import { typography } from './theme';
import { SurfaceCard } from './ui';
import { StyleGuidanceBlocks } from './StyleGuidanceBlocks';
import { isStyleLineHidden, setStyleLineHidden } from '../lib/styleLineViewState';

export function StyleColourPanel({ birthDate, today, userId }: { birthDate: GregorianDate; today: GregorianDate; userId?: string }) {
  const [showEducation, setShowEducation] = useState(false);
  const [homeLineHidden, setHomeLineHidden] = useState(() => (userId ? isStyleLineHidden(userId) : false));
  if (!isStyleGuidanceAvailable()) return null;
  const guidance = buildStyleGuidance({ birthDate, today });
  return (
    <section aria-labelledby="num-style" style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
      <div>
        <h2 id="num-style" style={typography.sectionTitle}>Colour in tradition</h2>
        <p style={{ ...typography.meta, marginTop: 4 }}>Traditions, not advice. For practical dress notes, ask Aura about an occasion.</p>
      </div>
      <SurfaceCard>
        <StyleGuidanceBlocks guidance={guidance} />
        <button
          type="button"
          aria-expanded={showEducation}
          onClick={() => setShowEducation((v) => !v)}
          style={{ ...theme.linkButtonStyle, marginTop: 10 }}
        >
          {showEducation ? 'Hide how traditions differ' : 'Learn how traditions differ'}
        </button>
        {showEducation && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 8 }}>
            <div>
              <p style={typography.bodyStrong}>Weekdays and their lords</p>
              {/* R10: the civil-midnight explanation is visible text here; Home keeps only a compact line. */}
              <p data-civil-midnight-note style={{ ...typography.caption, marginTop: 2 }}>{CIVIL_MIDNIGHT_NOTE}</p>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                {VARA_ORDER.map((v) => {
                  const { weekday, lord } = VARA_LORDS[v];
                  const g = PHALADEEPIKA_GARMENT[lord];
                  return (
                    <li key={v} style={typography.caption}>
                      {weekday} ({v}) is named for {lord === 'Sun' || lord === 'Moon' ? `the ${lord}` : lord}.{' '}
                      {g ? `The Phaladeepika describes this planet's garment as ${g}.` : 'The Phaladeepika gives no garment colour for it.'}
                    </li>
                  );
                })}
              </ul>
            </div>
            <div data-style-id={GEMSTONE_EDUCATION.id} data-source-ids={GEMSTONE_EDUCATION.sourceIds.join(' ')}>
              <p style={typography.bodyStrong}>Stones in tradition</p>
              {GEMSTONE_EDUCATION.paragraphs.map((t) => (
                <p key={t} style={{ ...typography.caption, marginTop: 4 }}>{t}</p>
              ))}
            </div>
          </div>
        )}
        {userId && homeLineHidden && (
          <p style={{ ...typography.caption, marginTop: 10 }}>
            The daily colour line on Home is hidden on this device (this setting isn’t synced to your other devices).{' '}
            <button
              type="button"
              onClick={() => {
                setStyleLineHidden(userId, false);
                setHomeLineHidden(false);
              }}
              style={{ ...theme.linkButtonStyle, fontSize: 11, padding: 0, minHeight: 0 }}
            >
              Show it again on Home
            </button>
          </p>
        )}
      </SurfaceCard>
    </section>
  );
}
