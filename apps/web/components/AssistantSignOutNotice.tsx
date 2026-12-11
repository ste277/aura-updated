'use client';

/**
 * AURA-MCP-REL-01-I1 (O-7) -- shown next to the existing Sign out control
 * when the signed-in user has at least one connected assistant: signing out
 * of Aura does not disconnect assistants (by design; see the consent page and
 * Connected assistants).
 *
 * - Rendered only in a build that can serve MCP (YouView guards it with the
 *   same inlined build-time literal as /api/mcp/connections), so a
 *   Production build has no message and makes no request.
 * - At most ONE GET of the existing connections list per session generation
 *   (shared by every mount of the You screen in it, including React's
 *   development double-mount): no polling, no retry. A new sign-in is a new
 *   generation, so another account never sees this account's answer. 404
 *   (MCP disabled at runtime), 401, 503, a network error or a malformed body
 *   all mean "show nothing".
 * - Independent of sign-out: it never delays, blocks or changes it.
 */
import React, { useEffect, useState } from 'react';
import { useSessionOperation, type SessionOperation } from '../lib/sessionOperation';
import { colors, radius, spacing } from './theme';

export const ASSISTANT_SIGN_OUT_TITLE = 'Your assistants stay connected';
export const ASSISTANT_SIGN_OUT_BODY = 'Signing out of Aura does not disconnect your connected assistants. You can manage or revoke their access in Connected assistants.';
export const ASSISTANT_SIGN_OUT_LINK = 'Manage connected assistants';
export const CONNECTED_ASSISTANTS_PATH = '/connect/apps';

/** True only for a successful response listing at least one connection. */
export async function hasAssistantConnections(fetcher: typeof fetch): Promise<boolean> {
  try {
    const res = await fetcher('/api/mcp/connections', { cache: 'no-store' });
    if (!res.ok) return false;
    const data = (await res.json()) as { connections?: unknown };
    return Array.isArray(data?.connections) && data.connections.length > 0;
  } catch {
    return false;
  }
}

/** One answer per session generation (the operation object is per generation). */
const answers = new WeakMap<SessionOperation, Promise<boolean>>();

export function AssistantSignOutNotice() {
  const sessionOp = useSessionOperation();
  const [show, setShow] = useState(false);

  useEffect(() => {
    let mounted = true;
    let answer = answers.get(sessionOp);
    if (!answer) {
      answer = hasAssistantConnections(sessionOp.fetch);
      answers.set(sessionOp, answer);
    }
    void answer.then((has) => {
      if (mounted && has) setShow(true);
    });
    return () => {
      mounted = false;
    };
  }, [sessionOp]);

  if (!show) return null;
  return (
    <section
      role="note"
      aria-labelledby="assistant-sign-out-title"
      data-testid="assistant-sign-out-notice"
      style={{
        boxSizing: 'border-box',
        width: '100%',
        padding: `${spacing.md}px ${spacing.lg}px`,
        borderRadius: radius.md,
        border: `1px solid ${colors.borderDefault}`,
        background: colors.infoSoft,
        overflowWrap: 'anywhere',
      }}
    >
      <h3 id="assistant-sign-out-title" style={{ margin: 0, color: colors.textPrimary, fontSize: 14, fontWeight: 800, lineHeight: 1.35 }}>
        {ASSISTANT_SIGN_OUT_TITLE}
      </h3>
      <p style={{ margin: `${spacing.xs}px 0 0`, color: colors.textSecondary, fontSize: 13, lineHeight: 1.5 }}>{ASSISTANT_SIGN_OUT_BODY}</p>
      <a
        href={CONNECTED_ASSISTANTS_PATH}
        style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, color: colors.info, fontSize: 13, fontWeight: 700, textDecoration: 'underline' }}
      >
        {ASSISTANT_SIGN_OUT_LINK}
      </a>
    </section>
  );
}
