/**
 * AURA-UX-02-I2 (E) -- Home's Right Now leads with the personal, schedule-checked suggestion when
 * one exists; the general "Good Right Now" activity (with its Start now / Log now action) is one
 * tap away under "Other options" (a native <details data-home-right-now-more>). Browser suites that
 * exercise that action open the disclosure as a user would: this init script keeps it open on
 * every page load, so the suites' existing "Start now" flows and assertions are unchanged.
 */
export async function revealRightNowOptions(context: { addInitScript: (fn: () => void) => Promise<void> }): Promise<void> {
  await context.addInitScript(() => {
    const open = () => document.querySelectorAll('details[data-home-right-now-more]:not([open])').forEach((d) => { (d as HTMLDetailsElement).open = true; });
    new MutationObserver(open).observe(document, { subtree: true, childList: true });
  });
}
