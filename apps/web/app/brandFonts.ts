/**
 * AURA-UX-P0 -- self-hosted brand faces. tokens.css has always named Space
 * Grotesk / Inter / IBM Plex Mono, but nothing loaded them, so every screen
 * rendered in whatever the device had (Arial on most desktops, and the
 * default serif wherever no font-family was set). next/font downloads the
 * files at build time and serves them from this app's own origin (no
 * runtime request to Google), and exposes each face as a CSS variable that
 * tokens.css's --as-font-* stacks read, with system/Noto fallbacks for
 * scripts these faces don't cover.
 */
import { IBM_Plex_Mono, Inter, Space_Grotesk } from 'next/font/google';

const body = Inter({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--as-font-body-face',
});

const display = Space_Grotesk({
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  variable: '--as-font-display-face',
});

const mono = IBM_Plex_Mono({
  subsets: ['latin', 'latin-ext'],
  weight: ['400', '500', '600', '700'],
  display: 'swap',
  // Small uppercase labels only -- not worth four preloaded files on first paint.
  preload: false,
  variable: '--as-font-mono-face',
});

/** Class names that define the three --as-font-*-face variables; applied on <html>. */
export const brandFontVariables = `${body.variable} ${display.variable} ${mono.variable}`;
