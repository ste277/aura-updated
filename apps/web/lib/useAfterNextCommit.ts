'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Runs `run` once React has put the next render on the page.
 *
 * For moving focus after work that ends outside a tap, such as a save that finishes later: the state set there is
 * rendered in a task of its own, so a `setTimeout(..., 0)` may fire first, focus an element of the page as it was,
 * and see it removed a moment later, leaving focus nowhere. An effect runs only after the page has been updated.
 * (A tap needs none of this: React renders before the tap's own timers.)
 *
 * Each request waits for the render it asked for, not merely the next effect: an earlier render's effect may still
 * be to come when the request is made.
 */
export function useAfterNextCommit(): (run: () => void) => void {
  const pending = useRef<Array<{ render: number; run: () => void }>>([]);
  const requested = useRef(0);
  const [rendered, setRendered] = useState(0);
  useEffect(() => {
    const due = pending.current.filter((p) => p.render <= rendered);
    pending.current = pending.current.filter((p) => p.render > rendered);
    for (const p of due) p.run();
  });
  return useCallback((run: () => void) => {
    requested.current += 1;
    pending.current.push({ render: requested.current, run });
    setRendered(requested.current);
  }, []);
}
