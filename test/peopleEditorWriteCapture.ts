/**
 * AURA-CI-DEBT-14 -- shared write capture for the jsdom People / My People editor DB tests.
 *
 * Root cause of the intermittent failures (AURA_CI_DEBT_14_MY_PEOPLE_EDITOR_RCA.md): these tests used to record a
 * write only AFTER the real route handler returned, then read that record after a FIXED ~180 ms. A server write
 * slower than that (row lock, slow commit on a loaded runner) left the record empty ("no save request captured")
 * although the editor had sent the request at once and the write later landed exactly once. A held row lock of
 * 400 ms reproduced CI occurrences 2, 5 and 6 exactly.
 *
 * This helper:
 *   1. records every write when it is DISPATCHED (status / response are filled in when the route answers);
 *   2. waits explicitly -- bounded by SAVE_WAIT_MS -- until every dispatched request has been answered AND the
 *      page has left its pending-save state ("Saving…" / "Removing…"), instead of a fixed delay. The wait never
 *      ends before MIN_OBSERVE_MS, the suites' original post-submit observation window, so a "no request" check
 *      watches at least as long as before (and now also sees a request that is still unanswered);
 *   3. FAILS EXPLICITLY (throws SaveWaitTimeoutError, stopping the suite) when a dispatched request is still
 *      unanswered at the bound, so a late write can never land inside a later scenario; assertQuiet() guards each
 *      scenario's start and the suite's end against any unfinished request;
 *   4. classifies the outcome so a failing check says which case it was:
 *        no_write   -- no save request was dispatched (an editor / product problem, never a timing one);
 *        unanswered -- a save request was dispatched but no response arrived within the bound (thrown, see 3);
 *        rejected   -- the server answered, but refused the save (status >= 400, or the route threw);
 *        confirmed  -- every save was confirmed (2xx): a failing check then means the expected UI or database
 *                      state was not reached despite a successful response.
 * It never retries, never changes what a test asserts, and never touches application code.
 */
import { act } from './jsdomReactHarness';

/** The explicit bound on waiting for a dispatched save to be answered and the page to settle. */
export const SAVE_WAIT_MS = 10_000;
/** The original fixed post-submit wait (30 ms) of these suites: the minimum time a submit is observed for. */
export const MIN_OBSERVE_MS = 30;
const POLL_MS = 10;

/**
 * At SAVE_WAIT_MS a dispatched request was still unanswered, or every request was answered but the page still showed
 * a pending save ("Saving…" / "Removing…"). Stops the suite.
 */
export class SaveWaitTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaveWaitTimeoutError';
  }
}

export interface CapturedWrite {
  method: string;
  url: string;
  body: any;
  /** HTTP status once the route answered; undefined while the request is still in flight. */
  status?: number;
  /** Parsed response body (only with `captureResponse`). */
  response?: any;
  /** The route handler threw instead of answering. */
  error?: string;
  /** ms since the capture was created. */
  dispatchedAt: number;
  answeredAt?: number;
}

export type SaveOutcomeKind = 'no_write' | 'unanswered' | 'rejected' | 'confirmed';
export interface SaveOutcome {
  kind: SaveOutcomeKind;
  /** The writes dispatched since the wait's starting index. */
  writes: CapturedWrite[];
  waitedMs: number;
  /** The bound was reached with a request in flight or the page still pending. */
  timedOut: boolean;
  /** Still showing a pending-save state when the wait ended. */
  pendingUi: boolean;
}

export type RouteHandler = (method: string, url: string, body: any, init: any) => Promise<Response>;

const PENDING_UI = /Saving…|Removing…/;
const pendingUi = () => PENDING_UI.test(document.body.textContent ?? '');
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, POLL_MS)); });

export function describeOutcome(o: SaveOutcome): string {
  const list = o.writes.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')} -> ${w.error ? `threw ${w.error}` : w.status ?? 'NO RESPONSE'}${w.answeredAt !== undefined ? ` in ${w.answeredAt - w.dispatchedAt}ms` : ` (no response when the wait ended after ${o.waitedMs}ms)`}`).join('; ');
  switch (o.kind) {
    case 'no_write':
      return `save diagnosis: NO SAVE REQUEST WAS DISPATCHED${o.pendingUi ? ` (the page still showed a pending save after ${o.waitedMs}ms)` : ''}`;
    case 'unanswered':
      return `save diagnosis: SAVE REQUEST DISPATCHED BUT NO RESPONSE within ${SAVE_WAIT_MS}ms [${list}]`;
    case 'rejected':
      return `save diagnosis: SERVER RESPONDED BUT THE SAVE WAS REJECTED [${list}]${o.writes.find((w) => w.response !== undefined) ? ` ${JSON.stringify(o.writes.map((w) => w.response)).slice(0, 200)}` : ''}`;
    case 'confirmed':
      return `save diagnosis: SAVE CONFIRMED [${list}]${o.pendingUi ? ' but the page still showed a pending save' : ''} -- if this check depends on that save, the expected UI or database state was not reached`;
  }
}

export function createWriteCapture(handle: RouteHandler, opts: { captureResponse?: boolean } = {}) {
  const t0 = Date.now();
  const writes: CapturedWrite[] = [];
  let inFlight = 0;
  let last: { label: string; outcome: SaveOutcome } | null = null;

  /** fetch double: routes in-process to the real handlers; every non-GET is recorded at dispatch. */
  const fetchImpl = async (url: string, init: any = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const write: CapturedWrite | null = method !== 'GET' ? { method, url, body, dispatchedAt: Date.now() - t0 } : null;
    if (write) writes.push(write);
    inFlight++;
    try {
      const res = await handle(method, url, body, init);
      if (write) {
        write.status = res.status;
        if (opts.captureResponse) write.response = await res.clone().json().catch(() => null);
        write.answeredAt = Date.now() - t0;
      }
      return res;
    } catch (err) {
      if (write) {
        write.error = err instanceof Error ? err.message : String(err);
        write.answeredAt = Date.now() - t0;
      }
      throw err;
    } finally {
      inFlight--;
    }
  };

  function classify(since: number, waitedMs: number, timedOut: boolean): SaveOutcome {
    const mine = writes.slice(since);
    const pending = pendingUi();
    let kind: SaveOutcomeKind;
    if (mine.length === 0) kind = 'no_write';
    else if (mine.some((w) => w.status === undefined && w.error === undefined)) kind = 'unanswered';
    else if (mine.some((w) => w.error !== undefined || (w.status ?? 0) >= 400)) kind = 'rejected';
    else kind = 'confirmed';
    return { kind, writes: mine, waitedMs, timedOut, pendingUi: pending };
  }

  /**
   * Waits at least MIN_OBSERVE_MS and until every request dispatched so far has been answered and the page has left
   * its pending-save state (bounded by SAVE_WAIT_MS), then classifies the writes dispatched since index `since`.
   * At the bound it THROWS (SaveWaitTimeoutError) with the diagnosis. Never retries anything.
   */
  async function awaitWrites(since: number, label = 'save'): Promise<SaveOutcome> {
    const start = Date.now();
    const busy = () => inFlight > 0 || pendingUi();
    do await tick();
    while ((Date.now() - start < MIN_OBSERVE_MS || busy()) && Date.now() - start < SAVE_WAIT_MS);
    const timedOut = busy();
    const outcome = classify(since, Date.now() - start, timedOut);
    last = { label, outcome };
    if (timedOut) throw new SaveWaitTimeoutError(`SAVE-WAIT BOUND REACHED (${label}, inFlight=${inFlight}${outcome.pendingUi ? ', page still pending' : ''}): ${describeOutcome(outcome)}`);
    return outcome;
  }

  /**
   * Contamination guard, called at the start of each scenario and at the end of each suite. A request still running
   * from the previous scenario (e.g. its list-reload GET) is waited for, bounded by SAVE_WAIT_MS; anything still
   * unanswered after that -- a write above all -- throws, so an unfinished write can never be attributed to (or land
   * during) another scenario.
   */
  async function assertQuiet(label: string): Promise<void> {
    const start = Date.now();
    while (inFlight > 0 && Date.now() - start < SAVE_WAIT_MS) await tick();
    const open = writes.filter((w) => w.status === undefined && w.error === undefined);
    if (inFlight > 0 || open.length > 0) {
      throw new Error(`${label}: ${inFlight} request(s) still in flight from an earlier step after ${Date.now() - start}ms [unanswered writes: ${open.map((w) => `${w.method} ${w.url.replace(/[0-9a-f-]{36}/g, ':id')}`).join('; ') || 'none'}]`);
    }
  }

  /**
   * Detail for a failing check: what happened to the most recent awaited UI save. It is context -- a failing check
   * that does not depend on a save (e.g. a direct API call) is reported with the latest save for reference only.
   */
  function diagnosis(): string {
    return last ? `most recent UI save [${last.label}]: ${describeOutcome(last.outcome)}` : 'save diagnosis: no UI save awaited yet';
  }

  return {
    writes,
    fetch: fetchImpl,
    awaitWrites,
    assertQuiet,
    diagnosis,
    get inFlight() { return inFlight; },
    get pendingUi() { return pendingUi(); },
  };
}
