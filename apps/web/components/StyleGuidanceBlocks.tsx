'use client';

/**
 * Personal Style Guidance -- shared rendering of the three separately
 * labelled layers, always in order: (a) traditions, (b) based on, (c)
 * practical notes. Presentational only: the content comes from
 * packages/numerology/src/styleGuidance.ts. Each tradition row carries its
 * method id and source ids for traceability.
 */
import React from 'react';
import type { StyleGuidance } from '../../../packages/numerology/src';
import * as theme from './theme';
import { typography } from './theme';

export function StyleGuidanceBlocks({ guidance, compact = false }: { guidance: StyleGuidance; compact?: boolean }) {
  return (
    <div data-style-id={guidance.id} style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, fontFamily: 'sans-serif' }}>
      {guidance.traditions.length > 0 && (
        <section aria-label="What traditions associate" style={blockStyle}>
          <p style={headingStyle}>Traditions</p>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {guidance.traditions.map((r) => (
              <li key={r.id} data-style-row={r.id} data-source-ids={r.sourceIds.join(' ')} style={{ ...typography.body, overflowWrap: 'anywhere' }}>
                {r.text}
              </li>
            ))}
          </ul>
          {guidance.conflictSummary && <p style={{ ...typography.meta, marginTop: 6 }}>{guidance.conflictSummary} Aura doesn’t choose between traditions.</p>}
          {guidance.occasionNote && <p style={{ ...typography.meta, marginTop: 4 }}>{guidance.occasionNote}</p>}
          {guidance.civilMidnightNote && !compact && <p style={{ ...typography.caption, marginTop: 4 }}>{guidance.civilMidnightNote}</p>}
        </section>
      )}
      <section aria-label="What was used" style={blockStyle}>
        <p style={headingStyle}>What was used</p>
        <p style={{ ...typography.body, marginTop: 2 }}>{guidance.basedOn}</p>
        <p style={{ ...typography.caption, marginTop: 2 }}>{guidance.notUsed}</p>
      </section>
      {guidance.practical && (
        <section aria-label="Practical dress notes" style={blockStyle}>
          {'absent' in guidance.practical ? (
            <>
              <p style={typography.body}>{guidance.practical.absent}</p>
              {guidance.practical.preferenceLine && <p style={{ ...typography.meta, marginTop: 4 }}>{guidance.practical.preferenceLine}</p>}
            </>
          ) : (
            <>
              <p style={headingStyle}>{guidance.practical.heading}</p>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }} data-source-ids={guidance.practical.sourceIds.join(' ')}>
                {guidance.practical.notes.map((n) => (
                  <li key={n} style={typography.body}>{n}</li>
                ))}
              </ul>
              {guidance.practical.preferenceLine && <p style={{ ...typography.meta, marginTop: 4 }}>{guidance.practical.preferenceLine}</p>}
              <p style={{ ...typography.meta, marginTop: 4 }}>{guidance.practical.closingLine}</p>
            </>
          )}
        </section>
      )}
    </div>
  );
}

const blockStyle: React.CSSProperties = {
  border: `1px solid ${theme.themedColors.borderSubtle}`,
  borderRadius: 10,
  padding: '8px 10px',
  minWidth: 0,
};
const headingStyle: React.CSSProperties = { ...typography.bodyStrong, fontSize: 13 };
