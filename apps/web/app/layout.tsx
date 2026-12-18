import { brandFontVariables } from './brandFonts';
import type { Metadata, Viewport } from 'next';
import './tokens.css';
import { AccountBoundaryRoot } from './AccountBoundaryRoot';
import { FIRST_PAINT_THEME_SCRIPT } from '../lib/uxThemeScope';

export const metadata: Metadata = {
  title: 'Aura',
  description: 'Solar Timing & Panchang Productivity System',
  // Without this link browsers never discover the manifest, so the PWA is
  // not installable even though public/manifest.json exists.
  manifest: '/manifest.json',
  icons: { icon: '/icon-192.png', apple: '/icon-192.png' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // AURA-UX-P0 -- no maximumScale/userScalable: pinch-zoom and browser text
  // scaling must stay available (WCAG 1.4.4).
  viewportFit: 'cover',
  themeColor: '#0b0f2e',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={brandFontVariables} suppressHydrationWarning>
      <head>
        {/* AURA-UX-02-I2 -- apply the calm theme before first paint for a signed-in landing on Home (lib/uxThemeScope.ts). */}
        <script dangerouslySetInnerHTML={{ __html: FIRST_PAINT_THEME_SCRIPT }} />
      </head>
      <body>
        {children}
        <AccountBoundaryRoot />
      </body>
    </html>
  );
}