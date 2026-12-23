/**
 * AURA-UX-02 -- which app tabs have been modernized onto the calm theme.
 * A tab joins this list only once every component it renders reads theme
 * tokens (no hard-coded legacy colours), so it never shows a mixed palette.
 *
 *  - I2: Home, and You > My Rhythm (its card, paused note and weekly
 *    review modal read tokens only).
 *  - I3: You > My Reflections.
 *  - Insights (one page, replacing the four-tab dashboard).
 *  - Plan: Find a time, My plans and Moments.
 *  - Ask Aura.
 *  - Explore: its landing screen, Today's Rhythm ('timeline') and every
 *    screen opened from it, including Birth Chart and Wisdom (development only).
 *  - You: My Life, My Preferences and My Account, and every settings panel
 *    opened in place there.
 */
export const CALM_THEME_TABS: ReadonlySet<string> = new Set([
  'home',
  'plan',
  'ask',
  'rhythm',
  'reflections',
  'insights',
  'explore', 'timeline', 'panchang', 'muhurtham', 'palmistry', 'numerology', 'chart', 'wisdom',
  'you',
]);

export function calmThemeForTab(tab: string): boolean {
  return CALM_THEME_TABS.has(tab);
}

/**
 * AURA-UX-02-I2 -- first-paint theme hint. The landing screen of a signed-in
 * visit (Home) is calm, but whether the visitor is signed in is only known
 * after hydration, so the loading screen used to flash the legacy theme.
 * page.tsx records 'calm' (signed in) or 'legacy' (signed out) here, and the
 * inline script in app/layout.tsx applies it before first paint when the URL
 * lands on a calm tab. It holds no account data, only which palette to paint.
 */
export const THEME_HINT_KEY = 'aura-theme-hint';

/** The inline <head> script (kept dependency-free and tiny; tested). */
export const FIRST_PAINT_THEME_SCRIPT = `try{var h=localStorage.getItem('${THEME_HINT_KEY}');var t=new URLSearchParams(location.search).get('tab');if(t==='planner')t='plan';if(h==='calm'&&(!t||${JSON.stringify([...CALM_THEME_TABS])}.indexOf(t)>=0)&&location.pathname==='/')document.documentElement.setAttribute('data-as-theme','calm');}catch(e){}`;
