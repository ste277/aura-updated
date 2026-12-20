import type { CSSProperties } from 'react';

/**
 * Shared visual theme -- the single source of truth for panel/card styling
 * and accent colors across every screen. Before this file existed, each
 * screen defined its own near-duplicate `cardStyle`/`backButtonStyle`/etc.
 * consts, and two visually distinct "families" had drifted apart: Plan and
 * Home used a gradient panel with a blue-tinted border, while every other
 * screen (Panchang, Muhurtham, People, Your Moments, You, Explore, Updates)
 * used a flat panel background instead. This file standardizes on Plan's
 * look -- the gradient panel -- as the one canonical style; every screen
 * now imports from here instead of defining its own variant.
 *
 * Aura UI Experience V2 -- extended with the fuller semantic system
 * (spacing/radius scale, typography primitives, quiet surface style) that
 * components/ui.tsx's shared primitives are built from. `colors` keeps its
 * original flat keys (still imported by name across many existing files)
 * and gains the new named semantic/soft pairs alongside them, rather than
 * being restructured into nested objects -- avoids a repo-wide rename for
 * a presentation-only pass.
 *
 * AURA-UX-02-I1 -- app/tokens.css is the single authoritative token source.
 * `colors` below keeps the LEGACY (dark) literal values -- still needed for
 * SVG presentation attributes and string-built colours on screens not yet
 * modernized -- and each must equal its tokens.css :root value (enforced by
 * test/ux02I1DesignFoundation.test.ts). `tokens` holds var() references; the
 * shared primitives (components/ui.tsx) and the style objects in this file
 * read `tokens`, so they render in whichever theme scope encloses them
 * (legacy :root or [data-as-theme='calm']). Modernized screens use `tokens`.
 */

export const colors = {
  accent: '#4ade80', // primary CTA / positive / supportive
  accentBorder: 'rgba(74, 222, 128, 0.35)',
  accentDim: 'rgba(74, 222, 128, 0.08)',
  info: '#38bdf8', // secondary / informational links
  danger: '#fb6b6b',
  dangerAlt: '#fb7185',
  warning: '#facc15',
  purple: '#a78bfa',
  textPrimary: '#f8fafc',
  textSecondary: '#dbe7f4',
  textMuted: '#94a3b8',
  textFaint: '#aab7d2',

  // Named semantic colors + "soft" (low-opacity fill, for badges/chips)
  // variants (brief section 2/6) -- one meaning per color, used
  // consistently instead of picking a fresh accent per screen.
  positive: '#4ade80',
  positiveSoft: 'rgba(74, 222, 128, 0.12)',
  caution: '#facc15',
  cautionSoft: 'rgba(250, 204, 21, 0.12)',
  dangerSoft: 'rgba(251, 107, 107, 0.12)',
  infoSoft: 'rgba(56, 189, 248, 0.12)',
  relationship: '#f472b6', // shared/relationship moments
  relationshipSoft: 'rgba(244, 114, 182, 0.12)',
  traditional: '#a78bfa', // Aura / planning / traditional-astrology accents
  traditionalSoft: 'rgba(167, 139, 250, 0.12)',

  borderSubtle: 'rgba(148, 163, 184, 0.14)',
  borderDefault: 'rgba(148, 163, 184, 0.22)',
  borderFocus: '#60a5fa',
  surfaceSubtle: 'rgba(255, 255, 255, 0.03)',
  surfaceSelected: 'rgba(74, 222, 128, 0.14)',
  textInverse: '#02150c',
};

/** AURA-UX-02-I1 -- CSS custom property name for each `colors` key (the
 * single mapping between theme.ts and app/tokens.css). */
export const COLOR_TOKEN_VARS = {
  accent: '--as-accent',
  accentBorder: '--as-accent-border',
  accentDim: '--as-accent-dim',
  info: '--as-info',
  danger: '--as-danger',
  dangerAlt: '--as-danger-alt',
  warning: '--as-caution',
  purple: '--as-traditional',
  textPrimary: '--as-text-strong',
  textSecondary: '--as-text-secondary',
  textMuted: '--as-text-subtle',
  textFaint: '--as-text-faint',
  positive: '--as-positive',
  positiveSoft: '--as-positive-soft',
  caution: '--as-caution',
  cautionSoft: '--as-caution-soft',
  dangerSoft: '--as-danger-soft',
  infoSoft: '--as-info-soft',
  relationship: '--as-relationship',
  relationshipSoft: '--as-relationship-soft',
  traditional: '--as-traditional',
  traditionalSoft: '--as-traditional-soft',
  borderSubtle: '--as-border-subtle',
  borderDefault: '--as-border-default',
  borderFocus: '--as-border-focus',
  surfaceSubtle: '--as-surface-subtle',
  surfaceSelected: '--as-surface-selected',
  textInverse: '--as-text-inverse',
} as const satisfies Record<keyof typeof colors, string>;

/** AURA-UX-02-I1 -- theme-following colour references (var()), one per
 * `colors` key plus the surface/brand roles only tokens.css defines. */
export const tokens = {
  ...(Object.fromEntries(Object.entries(COLOR_TOKEN_VARS).map(([key, name]) => [key, `var(${name})`])) as Record<keyof typeof colors, string>),
  bg: 'var(--as-bg)',
  bgSecondary: 'var(--as-bg-secondary)',
  surface: 'var(--as-surface)',
  surfaceRaised: 'var(--as-surface-raised)',
  controlBg: 'var(--as-control-bg)',
  backBg: 'var(--as-back-bg)',
  dangerOutline: 'var(--as-danger-outline)',
  cellBg: 'var(--as-cell-bg)',
  cardBg: 'var(--as-card-bg)',
  cardBorder: 'var(--as-card-border)',
  cardShadow: 'var(--as-card-shadow)',
  trackBg: 'var(--as-track-bg)',
  neutralSoft: 'var(--as-neutral-soft)',
  panelBg: 'var(--as-panel-bg)',
  panelBorder: 'var(--as-panel-border)',
  scrim: 'var(--as-scrim)',
  onAccent: 'var(--as-on-accent)',
  border: 'var(--as-border)',
  brandIvory: 'var(--as-brand-ivory)',
  brandSage: 'var(--as-brand-sage)',
  brandForest: 'var(--as-brand-forest)',
  brandGold: 'var(--as-brand-gold)',
  brandSlate: 'var(--as-brand-slate)',
};

/** AURA-UX-02 Explore -- the same keys as `colors`, theme-following, each with its legacy literal as the
 * fallback, so a component also used where app/tokens.css is not loaded (test harnesses) looks unchanged there.
 * A screen moves to the calm theme by importing this in place of `colors`. */
export const themedColors = Object.fromEntries(
  Object.entries(COLOR_TOKEN_VARS).map(([key, name]) => [key, `var(${name}, ${colors[key as keyof typeof colors]})`])
) as Record<keyof typeof colors, string>;

/** AURA-UX-02-I1 -- `color` at `alpha` (0-255). A 6-digit hex literal keeps
 * the exact `#rrggbbaa` string the legacy screens always produced; a token
 * (var()) is mixed with color-mix() so it still follows the theme scope. */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(255, Math.round(alpha)));
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return `${color}${a.toString(16).padStart(2, '0')}`;
  return `color-mix(in srgb, ${color} ${Math.round((a / 255) * 100)}%, transparent)`;
}

/** Spacing scale (brief section 3) -- every page padding/section gap/card
 * padding/row gap should resolve to one of these instead of an arbitrary
 * pixel value. */
export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
  huge: 40,
};

/** Radius scale (brief section 4). */
export const radius = {
  sm: 10,
  md: 12,
  lg: 16,
  pill: 999,
};

/** AURA-UX-02-I2 -- a size in px at the default text size that follows the user's own text-size setting. */
export const rem = (px: number): string => `${px / 16}rem`;

/** Typography primitives (brief section 5) -- named styles instead of a
 * fresh fontSize/fontWeight/color combination per heading. Uppercase
 * monospace is reserved for `sectionEyebrow` (short section labels like
 * GOOD RIGHT NOW / STARTING SOON) -- never applied to real headings, so
 * the app doesn't read like a terminal. */
export const typography: Record<string, CSSProperties> = {
  pageTitle: { margin: 0, fontFamily: 'var(--as-title-font, inherit)', fontSize: 'min(1.625rem, 7.4vw)', lineHeight: 1.1, fontWeight: 'var(--as-title-weight, 900)' as unknown as number, color: tokens.textPrimary, letterSpacing: 0 },
  pageSubtitle: { margin: '6px 0 0', fontSize: rem(14), lineHeight: 1.4, color: tokens.textFaint },
  sectionTitle: { margin: 0, fontSize: rem(18), lineHeight: 1.25, fontWeight: 800, color: tokens.textPrimary },
  sectionEyebrow: { margin: 0, fontFamily: 'var(--as-eyebrow-font, var(--as-font-mono))', fontSize: 'var(--as-eyebrow-size, 11px)', fontWeight: 'var(--as-eyebrow-weight, 900)' as unknown as number, textTransform: 'var(--as-eyebrow-transform, uppercase)' as CSSProperties['textTransform'], letterSpacing: 'var(--as-eyebrow-tracking, 0.05em)', color: tokens.textFaint },
  cardTitle: { margin: 0, fontSize: rem(14), fontWeight: 800, color: tokens.textPrimary },
  body: { margin: 0, fontSize: rem(14), lineHeight: 1.45, color: tokens.textFaint },
  bodyStrong: { margin: 0, fontSize: rem(14), lineHeight: 1.4, fontWeight: 'var(--as-strong-weight, 750)' as unknown as number, color: tokens.textPrimary },
  meta: { margin: 0, fontSize: rem(12), lineHeight: 1.4, color: tokens.textMuted },
  caption: { margin: 0, fontSize: 'var(--as-caption-size, 11px)', lineHeight: 1.35, color: tokens.textMuted },
  badgeText: { margin: 0, fontSize: 'var(--as-badge-size, 10px)', fontWeight: 'var(--as-control-weight, 850)' as unknown as number, letterSpacing: '0.02em' },
};

/** The canonical card/panel background -- Plan's own gradient. Every screen
 * that previously had its own flat `cardStyle` now imports this. */
export const panelStyle: CSSProperties = {
  background: tokens.panelBg,
  border: `1px solid ${tokens.panelBorder}`,
  borderRadius: 16,
  boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.03)',
  padding: 16,
};

/** A quieter surface than panelStyle -- flat, one subtle border, no
 * gradient/glow (brief section 10: "use glow only for genuinely
 * selected/current states"). This is the DEFAULT card surface for Aura UI
 * Experience V2; panelStyle above remains available for the few spots that
 * still want the gradient (e.g. a genuinely current/selected state). */
export const surfaceCardStyle: CSSProperties = {
  background: tokens.surfaceSubtle,
  border: `1px solid ${tokens.borderSubtle}`,
  borderRadius: radius.lg,
  padding: spacing.lg,
};

export const backButtonStyle: CSSProperties = {
  minHeight: 34,
  borderRadius: 17,
  border: `1px solid ${tokens.borderDefault}`,
  background: tokens.backBg,
  color: tokens.textPrimary,
  fontSize: 12,
  cursor: 'pointer',
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '0 10px',
  fontWeight: 800,
};

export const sectionKickerStyle: CSSProperties = {
  color: tokens.accent,
  fontSize: 'var(--as-eyebrow-size, 11px)',
  fontFamily: 'var(--as-eyebrow-font, var(--as-font-mono))',
  fontWeight: 'var(--as-eyebrow-weight, 900)' as unknown as number,
  textTransform: 'var(--as-eyebrow-transform, uppercase)' as CSSProperties['textTransform'],
  letterSpacing: '0.04em',
};

export const errorBoxStyle: CSSProperties = {
  color: tokens.danger,
  fontSize: 12,
  lineHeight: 1.45,
};

export const linkButtonStyle: CSSProperties = {
  border: 'none',
  background: 'transparent',
  color: tokens.info,
  fontSize: 13,
  fontWeight: 850,
  cursor: 'pointer',
  padding: 0,
  textDecoration: 'none',
};

/** A small nested cell/row within a panel (a Panchang summary line, a
 * suggested-alternative row, etc). */
export const cellStyle: CSSProperties = {
  background: tokens.cellBg,
  border: `1px solid ${tokens.borderSubtle}`,
  borderRadius: 10,
  padding: '9px 11px',
};

/** A small outline button -- confirm/secondary actions. */
export const outlineButtonStyle: CSSProperties = {
  minHeight: 40,
  borderRadius: 12,
  border: `1px solid ${tokens.accentBorder}`,
  background: tokens.accentDim,
  color: tokens.accent,
  fontSize: 12,
  fontWeight: 800,
  cursor: 'pointer',
};

/** AURA-UX-02-I1 -- the theme scope attribute app/tokens.css keys on. */
export const THEME_SCOPE_ATTRIBUTE = 'data-as-theme';
export type ThemeScope = 'calm' | 'legacy';

/** Applies `scope` to the document root (<html>) and returns the previous
 * value, so portalled layers (ModalShell, BottomSheet) and the page chrome
 * render in the same scope as the screen that opened them. 'legacy' removes
 * the attribute (the :root tokens). */
export function applyThemeScope(scope: ThemeScope, root: HTMLElement = document.documentElement): string | null {
  const previous = root.getAttribute(THEME_SCOPE_ATTRIBUTE);
  if (scope === 'calm') root.setAttribute(THEME_SCOPE_ATTRIBUTE, 'calm');
  else root.removeAttribute(THEME_SCOPE_ATTRIBUTE);
  return previous;
}

/** AURA-UX-02-I2 -- the legacy semantic hex values that logic still keys on
 * (e.g. Home's Right Now tone, toneToStatusTone) mapped to their theme token,
 * for rendering only. Unknown values pass through unchanged. */
const TONE_TOKEN_BY_HEX: Record<string, string> = {
  '#4ade80': 'var(--as-positive)',
  '#facc15': 'var(--as-caution)',
  '#fb6b6b': 'var(--as-danger)',
  '#38bdf8': 'var(--as-info)',
  '#a78bfa': 'var(--as-traditional)',
  '#f472b6': 'var(--as-relationship)',
  '#94a3b8': 'var(--as-text-subtle)',
};
export function toneToken(color: string): string {
  return TONE_TOKEN_BY_HEX[color.toLowerCase()] ?? color;
}

/** AURA-UX-02-I2 -- the soft border for an accent: hex keeps the exact legacy
 * `#rrggbbaa`; a semantic token uses its per-scope `-border` token (never
 * color-mix(), unsupported before iOS 16.2); anything else falls back to the
 * quiet card border. */
const ACCENT_BORDER_TOKENS = new Set(['positive', 'caution', 'danger', 'info', 'relationship', 'traditional']);
export function accentBorder(accent: string, alpha: number): string {
  if (/^#[0-9a-fA-F]{6}$/.test(accent)) return withAlpha(accent, alpha);
  const name = accent.match(/^var\(--as-([a-z]+)\)$/)?.[1];
  return name && ACCENT_BORDER_TOKENS.has(name) ? `var(--as-${name}-border)` : 'var(--as-card-border)';
}

