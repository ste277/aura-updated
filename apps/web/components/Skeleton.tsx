import React from 'react';
import { radius, spacing } from './theme';

/**
 * AURA-UX-02-I1 -- the shared loading placeholder.
 *
 * `Skeleton` is one shimmering block (the sweep stops under
 * prefers-reduced-motion, see app/tokens.css). `LoadingBlock` wraps a few of
 * them for a card-shaped placeholder and carries the screen-reader
 * announcement, so a loading region is announced once ("Loading …") rather
 * than as a run of empty shapes.
 */
export function Skeleton({ width = '100%', height = 14, rounded = radius.sm, style }: { width?: number | string; height?: number | string; rounded?: number; style?: React.CSSProperties }) {
  return <span aria-hidden="true" className="as-skeleton" style={{ display: 'block', width, height, borderRadius: rounded, ...style }} />;
}

export function LoadingBlock({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div role="status" aria-live="polite" data-loading-block style={{ display: 'grid', gap: spacing.sm }}>
      <span style={visuallyHidden}>{label}</span>
      <Skeleton width="45%" height={16} />
      {Array.from({ length: Math.max(1, lines) }, (_, index) => (
        <Skeleton key={index} width={index === lines - 1 ? '70%' : '100%'} />
      ))}
    </div>
  );
}

const visuallyHidden: React.CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
};
