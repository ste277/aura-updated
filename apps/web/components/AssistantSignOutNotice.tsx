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
 * - One GET of the existing connections list, shared per session generation
 *   (every mount of the You screen in it, including React's development
 *   double-mount) and asked again only when the page becomes visible again
 *   (the user may have connected an assistant in another tab or app) or
 *   after an answer could not be had. No polling, no timer, no retry loop.
 *   A new sign-in is a new generation, so another account never sees this
 *   account's answer. 404 (MCP disabled at runtime), 401, 503, a network
 *   error or a malformed body all mean "show nothing".
 * - Asks only while the session is verified (`active`), but once shown stays
 *   visible through the sign-out itself (the session is locked meanwhile).
 * - Independent of sign-out: it never delays, blocks or changes it.
 */
import React, { useEffect } from 'react';
import { useSessionOperation, useSessionState, type SessionOperation } from '../lib/sessionOperation';
import { themedColors as colors, radius, spacing } from './theme';

export const ASSISTANT_SIGN_OUT_TITLE = 'Your assistants stay connected';
export const ASSISTANT_SIGN_OUT_BODY = 'Signing out of Aura does not disconnect your connected assistants. You can manage or revoke their access in Connected assistants.';
export const ASSISTANT_SIGN_OUT_LINK = 'Manage connected assistants';
export const CONNECTED_ASSISTANTS_PATH = '/connect/apps';

/** True for a listed connection, false for a definite "none / MCP off", null when no answer could be had. */
export async function hasAssistantConnections(fetcher: typeof fetch): Promise<boolean | null> {
  try {
    const res = await fetcher('/api/mcp/connections', { cache: 'no-store' });
    if (res.status === 404) return false; // MCP disabled at runtime
    if (!res.ok) return null;
    const data = (await res.json()) as { connections?: unknown };
    if (!Array.isArray(data?.connections)) return null;
    return data.connections.length > 0;
  } catch {
    return null;
  }
}

/** One answer per session generation (the operation object is per generation). */
const answers = new WeakMap<SessionOperation, Promise<boolean | null>>();

function answerFor(op: SessionOperation): Promise<boolean | null> {
  let answer = answers.get(op);
  if (!answer) {
    const asked = hasAssistantConnections(op.fetch);
    answer = asked;
    answers.set(op, asked);
    // No answer (outage, refused, malformed): not kept, so the next visit asks again.
    void asked.then((has) => {
      if (has === null && answers.get(op) === asked) answers.delete(op);
    });
  }
  return answer;
}

export function AssistantSignOutNotice({ active }: { active: boolean }) {
  const sessionOp = useSessionOperation();
  // Session-bound state (AUTH-SESSION-01 G6): an answer never lands in another session.
  const [show, setShow] = useSessionState(false);

  useEffect(() => {
    if (!active) return undefined;
    let mounted = true;
    const ask = () =>
      void answerFor(sessionOp).then((has) => {
        if (mounted && has !== null) setShow(has);
      });
    ask();
    // Back from another tab or app (where an assistant may have been connected): ask once more.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      answers.delete(sessionOp);
      ask();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      mounted = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sessionOp, active]);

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
