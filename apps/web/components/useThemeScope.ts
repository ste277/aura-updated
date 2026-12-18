'use client';

import { useEffect } from 'react';
import { applyThemeScope, THEME_SCOPE_ATTRIBUTE, type ThemeScope } from './theme';

/**
 * AURA-UX-02-I1 -- a modernized screen opts into the calm theme with
 * `useThemeScope('calm')`. The scope is set on <html> (not a wrapper div) so
 * modals and bottom sheets, which portal into <body>, inherit it; the
 * previous scope is restored when the screen unmounts or changes scope.
 */
export function useThemeScope(scope: ThemeScope): void {
  useEffect(() => {
    const root = document.documentElement;
    const previous = applyThemeScope(scope, root);
    return () => {
      if (previous === null) root.removeAttribute(THEME_SCOPE_ATTRIBUTE);
      else root.setAttribute(THEME_SCOPE_ATTRIBUTE, previous);
    };
  }, [scope]);
}
