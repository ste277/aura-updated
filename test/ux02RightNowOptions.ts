/**
 * AURA-UX-02-I2 (E) -- Home's Right Now holds timing; ideas wait in its native disclosure
 * (<details data-home-right-now-more>): the personal suggestion first, the general activity (with its
 * Start now / Log now action) folded behind it in a second one. Browser suites that
 * exercise that action open the disclosure as a user would: this init script keeps it open on
 * every page load, so the suites' existing "Start now" flows and assertions are unchanged.
 */
export async function revealRightNowOptions(context: { addInitScript: (fn: () => void) => Promise<void> }): Promise<void> {
  await context.addInitScript(() => {
    const open = () => document.querySelectorAll('details[data-home-right-now-more]:not([open]), details[data-home-right-now-general-option]:not([open])').forEach((d) => { (d as HTMLDetailsElement).open = true; });
    new MutationObserver(open).observe(document, { subtree: true, childList: true });
  });
}
