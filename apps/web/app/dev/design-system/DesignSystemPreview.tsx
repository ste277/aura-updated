'use client';

import React, { useState } from 'react';
import { BottomSheet } from '../../../components/BottomSheet';
import { Icon, ICON_NAMES } from '../../../components/Icon';
import { NavDock, type NavSection } from '../../../components/NavDock';
import { LoadingBlock } from '../../../components/Skeleton';
import { radius, spacing, tokens, typography } from '../../../components/theme';
import { useThemeScope } from '../../../components/useThemeScope';
import {
  ActivityChip,
  BackLink,
  DestructiveButton,
  DurationChip,
  EmptyState,
  FieldLabel,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  SectionHeader,
  SegmentedControl,
  StatusBadge,
  SurfaceCard,
  TextButton,
  TextInput,
} from '../../../components/ui';

const SWATCHES: Array<[string, string]> = [
  ['Warm ivory', 'var(--as-brand-ivory)'],
  ['Soft sage', 'var(--as-brand-sage)'],
  ['Forest green', 'var(--as-brand-forest)'],
  ['Muted gold', 'var(--as-brand-gold)'],
  ['Slate', 'var(--as-brand-slate)'],
];

const ROLES: Array<[string, string]> = [
  ['Text', tokens.textPrimary],
  ['Secondary', tokens.textSecondary],
  ['Muted', tokens.textMuted],
  ['Accent', tokens.accent],
  ['Positive', tokens.positive],
  ['Caution', tokens.caution],
  ['Danger', tokens.danger],
  ['Info', tokens.info],
  ['People', tokens.relationship],
  ['Traditional', tokens.traditional],
];

export function DesignSystemPreview() {
  const [scope, setScope] = useState<'calm' | 'legacy'>('calm');
  const [segment, setSegment] = useState<'day' | 'week' | 'month'>('day');
  const [chip, setChip] = useState('Walk');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [section, setSection] = useState<NavSection>('home');
  useThemeScope(scope);

  return (
    <div
      style={{ minHeight: '100vh', background: tokens.bg, color: tokens.textPrimary, fontFamily: 'var(--as-font-body)', padding: `calc(env(safe-area-inset-top, 0px) + ${spacing.lg}px) ${spacing.lg}px 120px`, boxSizing: 'border-box' }}
    >
      <main style={{ maxWidth: 560, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: spacing.xxl }}>
        <PageHeader title="Aura design system" subtitle="UX-02 foundation · development preview" />
        <SegmentedControl
          ariaLabel="Theme scope"
          options={[{ value: 'calm', label: 'Calm (UX-02)' }, { value: 'legacy', label: 'Legacy dark' }]}
          value={scope}
          onChange={setScope}
        />

        <section>
          <SectionHeader label="Palette" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: spacing.sm }}>
            {SWATCHES.map(([name, value]) => (
              <div key={name} style={{ display: 'grid', gap: spacing.xs }}>
                <div style={{ height: 52, borderRadius: radius.md, background: value, border: `1px solid ${tokens.borderSubtle}` }} />
                <span style={typography.caption}>{name}</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md }}>
            {ROLES.map(([name, value]) => (
              <span key={name} style={{ ...typography.meta, color: value, fontWeight: 700 }}>{name}</span>
            ))}
          </div>
        </section>

        <section>
          <SectionHeader label="Type" />
          <SurfaceCard>
            <p style={{ ...typography.pageTitle, fontFamily: 'var(--as-font-display)' }}>Good morning, Meera</p>
            <p style={{ ...typography.sectionTitle, marginTop: spacing.md }}>Your day, gently planned</p>
            <p style={{ ...typography.body, marginTop: spacing.sm }}>Less time managing your life, more time living it. Body text sits at 14 px with a 1.45 line height.</p>
            <p style={{ ...typography.meta, marginTop: spacing.sm }}>Meta · 12 px muted</p>
          </SurfaceCard>
        </section>

        <section style={{ display: 'grid', gap: spacing.md }}>
          <SectionHeader label="Actions" />
          <BackLink label="You" onClick={() => undefined} />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm, alignItems: 'center' }}>
            <PrimaryButton>Plan my day</PrimaryButton>
            <SecondaryButton>Find a time</SecondaryButton>
            <TextButton>See all</TextButton>
          </div>
          <DestructiveButton>Sign out</DestructiveButton>
        </section>

        <section style={{ display: 'grid', gap: spacing.md }}>
          <SectionHeader label="Status and choices" />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            {(['positive', 'caution', 'danger', 'info', 'relationship', 'traditional', 'neutral'] as const).map((tone) => (
              <StatusBadge key={tone} label={tone} tone={tone} />
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: spacing.sm }}>
            {['Walk', 'Deep work', 'Call family'].map((label) => (
              <ActivityChip key={label} label={label} selected={chip === label} onClick={() => setChip(label)} />
            ))}
            <DurationChip label="30 min" selected />
          </div>
          <SegmentedControl
            ariaLabel="Range"
            options={[{ value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }]}
            value={segment}
            onChange={setSegment}
          />
          <div>
            <FieldLabel htmlFor="ds-note">Note</FieldLabel>
            <TextInput id="ds-note" placeholder="A thought for today" />
          </div>
        </section>

        <section style={{ display: 'grid', gap: spacing.md }}>
          <SectionHeader label="Surfaces" />
          <SurfaceCard>
            <p style={typography.cardTitle}>Right now</p>
            <p style={{ ...typography.body, marginTop: spacing.xs }}>A good window for focused work until 11:45.</p>
          </SurfaceCard>
          <SurfaceCard elevated>
            <EmptyState title="Nothing planned yet" description="Ask Aura to find a good time for what matters today." action={<SecondaryButton onClick={() => setSheetOpen(true)}>Open a sheet</SecondaryButton>} />
          </SurfaceCard>
          <SurfaceCard>
            <LoadingBlock label="Loading your day" />
          </SurfaceCard>
        </section>

        <section>
          <SectionHeader label="Line icons" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: spacing.md, color: tokens.textSecondary }}>
            {ICON_NAMES.map((name) => (
              <div key={name} style={{ display: 'grid', justifyItems: 'center', gap: 4 }}>
                <Icon name={name} />
                <span style={{ ...typography.caption, fontSize: 10 }}>{name}</span>
              </div>
            ))}
          </div>
        </section>
      </main>

      <BottomSheet
        isOpen={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="How are you feeling?"
        description="Bottom sheet: Escape, focus trap, safe-area padding."
        footer={<PrimaryButton onClick={() => setSheetOpen(false)} style={{ flex: 1 }}>Done</PrimaryButton>}
      >
        <p style={typography.body}>Sheets hold short, focused tasks such as a reflection or a quick choice.</p>
      </BottomSheet>

      <NavDock current={section} onSelect={setSection} />
    </div>
  );
}
