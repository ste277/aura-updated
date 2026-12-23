'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Runs `run` once React has put the next render on the page.
 *
 * For moving focus after work that ends outside a tap, such as a save that finishes later: the state set there is
 * rendered in a task of its own, so a `setTimeout(..., 0)` may fire first, focus an element of the page as it was,
 * and see it removed a moment later, leaving focus nowhere. An effect runs only after the page has been updated.
 * (A tap needs none of this: React renders before the tap's own timers.)
 */
export function useAfterNextCommit(): (run: () => void) => void {
  const pending = useRef<Array<() => void>>([]);
  const [, rendered] = useState(0);
  useEffect(() => {
    const runs = pending.current.splice(0);
    for (const run of runs) run();
  });
  return useCallback((run: () => void) => {
    pending.current.push(run);
    rendered((n) => n + 1);
  }, []);
}
