'use client';

import React, { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { radius, spacing, tokens, typography } from './theme';
import { useModalA11y } from './ui';

/**
 * AURA-UX-02-I1 -- the shared mobile bottom sheet.
 *
 * Reuses the existing modal behaviour (useModalA11y: Escape, Tab focus trap,
 * body scroll lock, focus restore, Android hardware back) and the token
 * scope it renders in. It rises from the bottom edge, never exceeds 85% of
 * the dynamic viewport, scrolls its own body, and pads for the home
 * indicator (safe-area inset). On wide screens it becomes a centred card.
 */
export function BottomSheet({
  isOpen,
  onClose,
  title,
  description,
  footer,
  children,
  initialFocusRef,
}: {
  isOpen: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  useModalA11y({ isOpen, onClose, dialogRef, initialFocusRef: initialFocusRef ?? closeRef });
  const [mounted, setMounted] = React.useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || !isOpen) return null;

  return createPortal(
    <div
      data-bottom-sheet-scrim
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        background: tokens.scrim,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        className="as-sheet"
        onClick={(event) => event.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: 560,
          maxHeight: '85vh',
          display: 'flex',
          flexDirection: 'column',
          background: tokens.surfaceRaised,
          color: tokens.textPrimary,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          boxShadow: 'var(--as-shadow-sheet)',
          boxSizing: 'border-box',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        }}
      >
        <div aria-hidden="true" style={{ alignSelf: 'center', width: 40, height: 4, borderRadius: radius.pill, background: tokens.borderDefault, marginTop: spacing.sm }} />
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: spacing.md, padding: `${spacing.md}px ${spacing.xl}px 0` }}>
          <div style={{ minWidth: 0 }}>
            <h2 id={titleId} style={typography.sectionTitle}>{title}</h2>
            {description && <p id={descriptionId} style={{ ...typography.meta, marginTop: spacing.xs }}>{description}</p>}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{ width: 44, height: 44, margin: -10, borderRadius: radius.pill, border: 'none', background: 'transparent', color: tokens.textMuted, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div style={{ overflowY: 'auto', overscrollBehavior: 'contain', padding: `${spacing.lg}px ${spacing.xl}px ${spacing.xl}px`, flex: '1 1 auto' }}>{children}</div>
        {footer && <div style={{ display: 'flex', gap: spacing.sm, padding: `0 ${spacing.xl}px ${spacing.xl}px` }}>{footer}</div>}
      </div>
    </div>,
    document.body
  );
}
