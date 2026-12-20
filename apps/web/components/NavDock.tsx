'use client';

import React from 'react';
import { Icon, type IconName } from './Icon';

/**
 * AURA-UX-02-I1 -- the five-section primary navigation (UX-PV01 rev 2
 * structure, fifth section "You"): Home · Plan · Ask Aura (centre) ·
 * Explore · You.
 *
 * The dock is slate in every theme scope (tokens --as-dock-*), so it reads
 * the same over legacy dark screens and modernized calm ones. Insights is no
 * longer a dock section (owner decision D-2): it lives under You, and the
 * You section stays current while Insights is open.
 */
export type NavSection = 'home' | 'plan' | 'ask' | 'explore' | 'you';

export const NAV_SECTIONS: ReadonlyArray<{ id: NavSection; label: string; icon: IconName }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'plan', label: 'Plan', icon: 'plan' },
  { id: 'ask', label: 'Ask Aura', icon: 'ask' },
  { id: 'explore', label: 'Explore', icon: 'explore' },
  { id: 'you', label: 'You', icon: 'you' },
];

const SECTION_OF_TAB: Record<string, NavSection> = {
  home: 'home',
  updates: 'home',
  plan: 'plan',
  ask: 'ask',
  explore: 'explore',
  timeline: 'explore',
  panchang: 'explore',
  muhurtham: 'explore',
  planner: 'explore',
  palmistry: 'explore',
  numerology: 'explore',
  wisdom: 'explore',
  you: 'you',
  chart: 'you',
  activity: 'you',
  reflections: 'you',
  insights: 'you',
  rhythm: 'you',
};

/** The dock section a tab belongs to. People (from Home, Plan or You) and
 * Insights (from You, or Home's shortcut) keep the section they were opened from. */
export function navSectionForTab(tab: string, peopleReturnTo: 'home' | 'plan' | 'you' = 'you', insightsReturnTo: 'home' | 'you' = 'you', reflectionsReturnTo: 'home' | 'you' = 'you'): NavSection | null {
  if (tab === 'people') return peopleReturnTo;
  if (tab === 'insights') return insightsReturnTo;
  if (tab === 'reflections') return reflectionsReturnTo;
  return SECTION_OF_TAB[tab] ?? null;
}

export function NavDock({ current, onSelect }: { current: NavSection | null; onSelect: (section: NavSection) => void }) {
  return (
    <nav
      aria-label="Primary"
      data-nav-dock
      style={{
        position: 'fixed',
        bottom: 0,
        left: 0,
        right: 0,
        background: 'var(--as-dock-bg)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        borderTop: '1px solid var(--as-dock-border)',
        padding: '4px 8px calc(env(safe-area-inset-bottom, 0px) + 4px)',
        zIndex: 9999,
      }}
    >
      <ul style={{ listStyle: 'none', margin: '0 auto', padding: 0, maxWidth: 560, display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', alignItems: 'end' }}>
        {NAV_SECTIONS.map((section) => (
          <li key={section.id} style={{ display: 'flex', justifyContent: 'center' }}>
            <NavDockButton section={section} active={current === section.id} onSelect={onSelect} />
          </li>
        ))}
      </ul>
    </nav>
  );
}

const NavDockButton = React.memo(function NavDockButton({
  section,
  active,
  onSelect,
}: {
  section: (typeof NAV_SECTIONS)[number];
  active: boolean;
  onSelect: (section: NavSection) => void;
}) {
  const centre = section.id === 'ask';
  return (
    <button
      type="button"
      onClick={() => onSelect(section.id)}
      aria-current={active ? 'page' : undefined}
      data-nav-section={section.id}
      style={{
        minWidth: 56,
        minHeight: 48,
        padding: '2px 4px',
        border: 'none',
        background: 'transparent',
        color: active ? 'var(--as-dock-ink-active)' : 'var(--as-dock-ink)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 3,
        cursor: 'pointer',
        fontFamily: 'var(--as-font-body)',
        fontSize: 'min(0.6875rem, 13px)', // grows with the text size, up to what five labels can hold
        fontWeight: active ? 700 : 500,
        letterSpacing: '0.01em',
        whiteSpace: 'nowrap',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      {centre ? (
        <span
          style={{
            width: 44,
            height: 44,
            marginTop: -14,
            borderRadius: 999,
            background: 'var(--as-dock-ask-bg)',
            color: 'var(--as-dock-ask-ink)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxShadow: active ? 'var(--as-dock-ask-ring)' : 'var(--as-dock-ask-shadow)',
            transition: 'box-shadow 160ms ease',
          }}
        >
          <Icon name={section.icon} size={22} />
        </span>
      ) : (
        <Icon name={section.icon} size={22} strokeWidth={active ? 2 : 1.75} />
      )}
      <span>{section.label}</span>
      <span
        aria-hidden="true"
        style={{ width: 16, height: 2, borderRadius: 2, background: active && !centre ? 'var(--as-dock-indicator)' : 'transparent', transition: 'background 160ms ease' }}
      />
    </button>
  );
});
