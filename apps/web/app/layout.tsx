import { brandFontVariables } from './brandFonts';
import type { Metadata, Viewport } from 'next';
import './tokens.css';
import { AccountBoundaryRoot } from './AccountBoundaryRoot';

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
  themeColor: '#090d16',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={brandFontVariables}>
      <body>
        {children}
        <AccountBoundaryRoot />
      </body>
    </html>
  );
}