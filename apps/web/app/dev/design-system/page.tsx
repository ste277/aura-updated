import { notFound } from 'next/navigation';
import { DesignSystemPreview } from './DesignSystemPreview';

/**
 * AURA-UX-02-I1 -- development-only design-system reference (tokens, shared
 * components, icons, dock) in the calm and legacy theme scopes. Never served
 * by a production build: it answers 404 there.
 */
export const dynamic = 'force-dynamic';

export default function DesignSystemPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <DesignSystemPreview />;
}
