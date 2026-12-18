/**
 * AURA-UX-02 -- which app tabs have been modernized onto the calm theme.
 * A tab joins this list only once every component it renders reads theme
 * tokens (no hard-coded legacy colours), so it never shows a mixed palette.
 *
 *  - I2: Home.
 */
export const CALM_THEME_TABS: ReadonlySet<string> = new Set(['home']);

export function calmThemeForTab(tab: string): boolean {
  return CALM_THEME_TABS.has(tab);
}
