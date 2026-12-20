'use client';

import React from 'react';
import { isInauspiciousCommencementWindow, type SolarWindowType } from '../../../packages/panchang/src/windows';

/**
 * AURA-UX-02 Explore -- the Panchang Dial: one local day as a 24-hour ring
 * (midnight at the top, noon at the bottom), drawn only from the windows it
 * is given. It computes no timing of its own.
 *
 * Supportive periods sit on the outer ring and caution periods on the inner
 * ring, so two periods that overlap are both visible (a single ring painted
 * one over the other), and the kind of period never depends on colour alone.
 *
 * Interactive use (`onSelect`): each named period is a real control (Tab,
 * Enter/Space, accessible name with its times). The unnamed stretches
 * between them can be tapped too; they are left out of the tab order
 * because the list view next to the dial offers the same choice. Without
 * `onSelect` the dial is a decorative preview.
 */
export interface DialSegment {
  key: string;
  /** null = an unnamed (steady) stretch. */
  type: SolarWindowType | null;
  startMinute: number;
  endMinute: number;
  /** Accessible name, e.g. "Rahu Kalam, 9:00 AM – 10:30 AM, upcoming". */
  label: string;
}

const SIZE = 320;
const C = SIZE / 2;
const OUTER_R = 122;
const INNER_R = 100;
const BAND = 16;

export const DIAL_COLOR: Partial<Record<SolarWindowType, string>> = {
  BRAHMA: 'var(--as-traditional, #a78bfa)',
  ABHIJIT: 'var(--as-abhijit, #4ade80)',
  RAHU_KALAM: 'var(--as-rahu, #fb6b6b)',
  GULIKA: 'var(--as-gulika, #a78bfa)',
  YAMA: 'var(--as-yama, #fbbf24)',
};

function point(radius: number, minute: number): { x: number; y: number } {
  const rad = ((minute / 1440) * 360 - 90) * (Math.PI / 180);
  return { x: Math.round((C + radius * Math.cos(rad)) * 100) / 100, y: Math.round((C + radius * Math.sin(rad)) * 100) / 100 };
}

/** SVG arc from start to end (clockwise); an end at or before the start runs past midnight. */
export function dialArcPath(radius: number, startMinute: number, endMinute: number): string {
  const span = Math.min(1439.5, endMinute > startMinute ? endMinute - startMinute : endMinute + 1440 - startMinute);
  const from = point(radius, startMinute);
  const to = point(radius, startMinute + span);
  return `M ${from.x} ${from.y} A ${radius} ${radius} 0 ${span > 720 ? 1 : 0} 1 ${to.x} ${to.y}`;
}

const HOUR_LABELS: ReadonlyArray<{ minute: number; text: string; anchor: 'start' | 'middle' | 'end' }> = [
  { minute: 0, text: '12 AM', anchor: 'middle' },
  { minute: 360, text: '6 AM', anchor: 'start' },
  { minute: 720, text: '12 PM', anchor: 'middle' },
  { minute: 1080, text: '6 PM', anchor: 'end' },
];

export function Dial({
  segments,
  nowMinute,
  selectedKey = null,
  onSelect,
  ariaLabel,
  children,
}: {
  segments: DialSegment[];
  /** null = another date: no "now" marker. */
  nowMinute: number | null;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  /** Names the dial for assistive tech, including which day it shows. */
  ariaLabel?: string;
  /** Centre content (never interactive: taps go to the rings). */
  children?: React.ReactNode;
}) {
  const interactive = Boolean(onSelect);
  const named = segments.filter((s) => s.type !== null && DIAL_COLOR[s.type]);
  const steady = segments.filter((s) => s.type === null);
  const now = nowMinute === null ? null : point((OUTER_R + INNER_R) / 2, nowMinute);

  return (
    <div data-panchang-dial style={{ position: 'relative', width: '100%', maxWidth: interactive ? 360 : 132, margin: interactive ? '0 auto' : 0, aspectRatio: interactive ? '348 / 320' : '1' }}>
      <svg
        viewBox={interactive ? '-14 0 348 320' : '24 24 272 272'}
        role={interactive ? 'group' : undefined}
        aria-label={interactive ? ariaLabel : undefined}
        aria-hidden={interactive ? undefined : true}
        style={{ display: 'block', width: '100%', height: '100%', overflow: 'visible' }}
      >
        {interactive && <style>{'.as-dial-window:focus-visible .as-dial-focus{stroke:var(--as-border-focus)!important;stroke-width:34px}'}</style>}
        <circle cx={C} cy={C} r={OUTER_R} fill="none" style={{ stroke: 'var(--as-neutral-arc, #262c57)' }} strokeWidth={BAND} />
        <circle cx={C} cy={C} r={INNER_R} fill="none" style={{ stroke: 'var(--as-neutral-arc, #262c57)' }} strokeWidth={BAND} opacity={0.6} />

        {steady.map((s) => (
          <path
            key={s.key}
            data-dial-steady={s.key}
            aria-hidden="true"
            d={dialArcPath((OUTER_R + INNER_R) / 2, s.startMinute, s.endMinute)}
            fill="none"
            strokeWidth={OUTER_R - INNER_R + BAND}
            style={{ stroke: selectedKey === s.key ? 'var(--as-accent-border)' : 'transparent', cursor: interactive ? 'pointer' : undefined }}
            pointerEvents={interactive ? 'stroke' : 'none'}
            onClick={interactive ? () => onSelect!(s.key) : undefined}
          />
        ))}

        {interactive && Array.from({ length: 24 }, (_, h) => {
          const p = point(INNER_R - BAND / 2 - 7, h * 60);
          return <circle key={h} cx={p.x} cy={p.y} r={h % 6 === 0 ? 2 : 1} style={{ fill: 'var(--as-text-subtle)' }} aria-hidden="true" />;
        })}
        {interactive && HOUR_LABELS.map(({ minute, text, anchor }) => {
          const p = point(OUTER_R + BAND / 2 + (anchor === 'middle' ? 13 : 5), minute);
          return <text key={minute} aria-hidden="true" x={p.x} y={p.y} textAnchor={anchor} dominantBaseline="central" fontSize="12" style={{ fill: 'var(--as-text-subtle)' }}>{text}</text>;
        })}

        {named.map((s) => {
          const radius = isInauspiciousCommencementWindow(s.type!) ? INNER_R : OUTER_R;
          const d = dialArcPath(radius, s.startMinute, s.endMinute);
          const selected = selectedKey === s.key;
          const choose = () => onSelect!(s.key);
          return (
            <g
              key={s.key}
              data-dial-window={s.type}
              className={interactive ? 'as-dial-window' : undefined}
              role={interactive ? 'button' : undefined}
              tabIndex={interactive ? 0 : undefined}
              aria-label={interactive ? s.label : undefined}
              aria-pressed={interactive ? selected : undefined}
              onClick={interactive ? choose : undefined}
              onKeyDown={interactive ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } } : undefined}
              style={{ cursor: interactive ? 'pointer' : undefined, outline: 'none', WebkitTapHighlightColor: 'transparent' }}
            >
              {interactive && <path className="as-dial-focus" d={d} fill="none" strokeWidth={BAND + 10} strokeLinecap="round" style={{ stroke: selected ? 'var(--as-text-strong)' : 'transparent' }} />}
              {interactive && selected && <path d={d} fill="none" strokeWidth={BAND + 6} strokeLinecap="round" style={{ stroke: 'var(--as-bg)' }} />}
              <path d={d} fill="none" strokeWidth={BAND} style={{ stroke: DIAL_COLOR[s.type!] }} />
              {/* Finger-sized target, biased away from the other ring so neighbours stay separately tappable. */}
              {interactive && <path d={dialArcPath(radius === OUTER_R ? OUTER_R + 10 : INNER_R - 10, s.startMinute, s.endMinute)} fill="none" stroke="transparent" strokeWidth={BAND + 22} pointerEvents="stroke" />}
            </g>
          );
        })}

        {now && <circle cx={now.x} cy={now.y} r={interactive ? 9 : 14} strokeWidth={3} pointerEvents="none" data-dial-now style={{ fill: 'var(--as-text-strong)', stroke: 'var(--as-bg)' }} />}
      </svg>
      {children && (
        <div style={{ position: 'absolute', inset: '25%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', pointerEvents: 'none' }}>
          {children}
        </div>
      )}
    </div>
  );
}
