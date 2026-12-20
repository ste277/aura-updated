import React from 'react';

/**
 * AURA-UX-02-I1 -- Aura's one line-icon set (no icon dependency).
 *
 * Every glyph is drawn on a 24x24 grid with a 1.75 px round stroke in
 * `currentColor`, so an icon always takes its colour from the text around
 * it and follows the active theme scope. Icons are decorative by default
 * (aria-hidden); pass `label` only when the icon is the sole content of a
 * control and there is no visible text.
 */
const PATHS = {
  home: 'M4 10.5 12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5.5h-5V20H5a1 1 0 0 1-1-1z',
  plan: 'M5 5.5h14a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1zM4 10h16M8.5 3.5v4M15.5 3.5v4M9 15l2 2 4-4',
  ask: 'M12 3.5 13.6 8.4 18.5 10 13.6 11.6 12 16.5 10.4 11.6 5.5 10 10.4 8.4zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  explore: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM15.5 8.5l-2 5-5 2 2-5z',
  you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20c.9-3.6 3.9-5.5 7.5-5.5s6.6 1.9 7.5 5.5',
  insights: 'M4 20h16M7 16.5V12M12 16.5V7.5M17 16.5v-6',
  rhythm: 'M3.5 12h3l2-5 3.5 10 2.5-7 1.5 2h4.5',
  reflection: 'M12 20.5s-7.5-4.4-7.5-10A4.5 4.5 0 0 1 12 7.6a4.5 4.5 0 0 1 7.5 2.9c0 5.6-7.5 10-7.5 10z',
  journal: 'M6.5 3.5H17a1.5 1.5 0 0 1 1.5 1.5v14a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5zM9 3.5v17M11.5 8h4M11.5 11.5h4',
  wisdom: 'M12 6.5C10.2 5 7.4 4.5 4 4.8V18c3.4-.3 6.2.2 8 1.7 1.8-1.5 4.6-2 8-1.7V4.8c-3.4-.3-6.2.2-8 1.7zM12 6.5v13.2',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 19.5c.6-3 3-4.8 6-4.8s5.4 1.8 6 4.8M15.5 4.3a3.5 3.5 0 0 1 0 6.4M17.5 14.9c1.9.6 3.1 2.2 3.5 4.6',
  goal: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4',
  sunrise: 'M4 17.5h16M7.5 17.5a4.5 4.5 0 0 1 9 0M12 6v4M5.6 10.6 7 12M18.4 10.6 17 12M9.5 7.5 12 5l2.5 2.5M3 21h18',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z',
  location: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  bell: 'M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3.9a7 7 0 0 0-2-1.2L14.2 3h-4.4l-.4 2.6a7 7 0 0 0-2 1.2l-2.3-.9-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-.9a7 7 0 0 0 2 1.2l.4 2.6h4.4l.4-2.6a7 7 0 0 0 2-1.2l2.3.9 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z',
  check: 'M5 12.5 10 17.5 19 7',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  chevronRight: 'M9.5 5.5 16 12l-6.5 6.5',
  chevronLeft: 'M14.5 5.5 8 12l6.5 6.5',
  chevronDown: 'M5.5 9.5 12 16l6.5-6.5',
  download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14',
  info: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 11v5.5M12 7.5v.5',
  help: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM9.6 9.4a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1.1.9-1.1 1.6v.4M12 16.8v.2',
  search: 'M10.5 17.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM15.5 15.5 20.5 20.5',
  // AURA-UX-02-I2 -- activity categories (components/activityIcon.ts).
  briefcase: 'M4 8h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM9 8V6a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 6v2M3 13h18',
  dumbbell: 'M6.5 8v8M17.5 8v8M4 10v4M20 10v4M6.5 12h11',
  car: 'M5 16.5h14M6 16.5V18M18 16.5V18M4.5 16.5v-4l2-5h11l2 5v4M4.5 12.5h15M8 14.5h.5M15.5 14.5h.5',
  coin: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM14.5 9.5c-.4-.9-1.4-1.5-2.5-1.5-1.4 0-2.5.9-2.5 2s1.1 1.7 2.5 2 2.5.9 2.5 2-1.1 2-2.5 2c-1.1 0-2.1-.6-2.5-1.5M12 6.5V8M12 16v1.5',
  cup: 'M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3.5v2.5M11 3.5v2.5',
  utensils: 'M7 3.5v6.5a2 2 0 0 0 4 0V3.5M9 10v10.5M16.5 20.5V3.5c-2 1-3 3.3-3 6.5 0 2 1 3 3 3',
  arrowRight: 'M4.5 12h15M13 5.5l6.5 6.5-6.5 6.5',
  // AURA-UX-02-I3 -- moods, as inner weather rather than a row of graded faces (one family).
  moodHeavy: 'M7 14.5a4 4 0 0 1 .4-8A5.5 5.5 0 0 1 18 8a3.3 3.3 0 0 1-.5 6.5zM8.5 17.5 7.7 20M12.3 17.5l-.8 2.5M16 17.5l-.8 2.5',
  moodLow: 'M7 17.5a4 4 0 0 1 .4-8A5.5 5.5 0 0 1 18 11a3.3 3.3 0 0 1-.5 6.5z',
  moodOkay: 'M8 19a3.5 3.5 0 0 1 .3-7 4.8 4.8 0 0 1 9.2 1.5A2.8 2.8 0 0 1 17 19zM8.6 9a3.7 3.7 0 0 1 7-.4M12 2.8v1.4M6.3 5.2l1 1M17.7 5.2l-1 1',
  moodGood: 'M3.5 18h17M7 18a5 5 0 0 1 10 0M12 7.5V10M5.2 11l1.7 1.6M18.8 11l-1.7 1.6',
  moodBright: 'M12 16.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4zM12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3 7 7M17 17l1.7 1.7M5.3 18.7 7 17M17 7l1.7-1.7',
  energy: 'M13.2 3 5.8 13.4h5.4L10.4 21l7.8-10.6h-5.6z',
  lock: 'M7.5 11V8a4.5 4.5 0 0 1 9 0v3M6.5 11h11a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V12a1 1 0 0 1 1-1z',
  leaf: 'M5 19c0-8 5-13.5 14-14 .5 9-5 14-13 14zM5 19l7-7',
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function Icon({
  name,
  size = 22,
  strokeWidth = 1.75,
  label,
  style,
}: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  /** Accessible name -- only when the icon stands alone (no visible text). */
  label?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      data-icon={name}
      style={{ display: 'block', flexShrink: 0, ...style }}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
