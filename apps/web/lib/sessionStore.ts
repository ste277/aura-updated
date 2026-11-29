/**
 * AURA-AUTH-SESSION-01-I2-R8 (39276) -- THE client session authority: one
 * store per tab (`sessionStore`), shared by every authenticated surface.
 *
 *   unverified  -- initially, and after a sign-out the server did not confirm,
 *                  until a definitive session check;
 *   active      -- a definitive session check said "signed in";
 *   signing_out -- a sign-out is in flight;
 *   signed_out  -- the server confirmed the sign-out, or a definitive check
 *                  said "signed out".
 *
 * Authenticated work may dispatch, and its outcome may be delivered, only
 * while `active` in the generation it was called in (lib/apiTransport.ts).
 * The generation advances exactly when a session ends, or when a new one is
 * confirmed after an end; a failed sign-out keeps it (the signed-in
 * presentation stays). Every transition is SYNCHRONOUS and notifies its
 * listeners synchronously, so a waiting request is re-checked and dispatched
 * (or refused) in the same turn as the transition -- never after an await.
 * When a generation ends its AbortSignal fires: in-flight requests are
 * aborted on the client (the server may still have committed them).
 *
 * Only the designated paths transition the store: the session check
 * (`confirmSignedIn` / `confirmSignedOut`) and logout (`startSignOut` /
 * `endSignOut`). Framework-free and directly testable: `new SessionStore()`.
 */
export type AuthLifecycle = 'unverified' | 'active' | 'signing_out' | 'signed_out';
export type SignOutOutcome = 'signed_out' | 'failed';
/** One definitive-or-not session check (the designated verification path). */
export type SessionVerifier = () => Promise<'signed_in' | 'signed_out' | 'unknown'>;

export class SessionStore {
  private _lifecycle: AuthLifecycle = 'unverified';
  private _generation = 0;
  private _signingOut = false;
  private _epoch = 0;
  private controller = new AbortController();
  private listeners = new Set<() => void>();
  private owners = 0;
  private verifying: Promise<void> | null = null;
  private verifier: SessionVerifier | null = null;

  get lifecycle(): AuthLifecycle {
    return this._lifecycle;
  }
  get generation(): number {
    return this._generation;
  }
  get signingOut(): boolean {
    return this._signingOut;
  }
  /** `lifecycle === 'active'`: authenticated work may dispatch / be delivered / be navigated to. */
  get usable(): boolean {
    return this._lifecycle === 'active';
  }
  /** True only while `active` in `generation` -- the synchronous authorization used at every dispatch and delivery. */
  isUsableIn(generation: number): boolean {
    return this._lifecycle === 'active' && this._generation === generation;
  }
  /** True once `generation` can never become usable again (it ended, or a newer one exists). */
  hasEnded(generation: number): boolean {
    return this._generation !== generation || this._lifecycle === 'signed_out';
  }
  /** Aborted when the CURRENT generation ends. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  /** Runs `effect` synchronously only while `generation` is current; for state-changing effects outside React. */
  runIfCurrent(generation: number, effect: () => void): boolean {
    if (!this.isUsableIn(generation)) return false;
    effect();
    return true;
  }

  // ---- R1 (39246-05) refresh tickets: preserved unchanged --------------------------------------
  begin(): number | null {
    return this._signingOut ? null : this._epoch;
  }
  isCurrent(ticket: number | null): boolean {
    return ticket !== null && ticket === this._epoch && !this._signingOut;
  }

  // ---- designated transitions --------------------------------------------------------------------
  startSignOut(): void {
    this._signingOut = true;
    this._epoch++;
    this.transition('signing_out', false);
  }
  /** `outcome` is REQUIRED; anything but 'signed_out' (including a missing outcome) leaves the session `unverified`. */
  endSignOut(outcome: SignOutOutcome): void {
    this._signingOut = false;
    this._epoch++;
    if (outcome === 'signed_out') this.transition('signed_out', this._lifecycle !== 'signed_out');
    else this.transition('unverified', false);
  }
  /** A definitive session check said "signed in" (ignored while a sign-out is in flight). */
  confirmSignedIn(): void {
    if (this._signingOut) return;
    this.transition('active', this._lifecycle === 'signed_out');
  }
  /** A definitive session check said "signed out" (ignored while a sign-out is in flight). */
  confirmSignedOut(): void {
    if (this._signingOut) return;
    this.transition('signed_out', this._lifecycle !== 'signed_out');
  }

  /** Synchronous notification after every transition; returns the unsubscribe function. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  /** Resolves at the next transition (diagnostics/tests; the transport never awaits this). */
  nextChange(): Promise<void> {
    return new Promise<void>((resolve) => {
      const off = this.subscribe(() => {
        off();
        resolve();
      });
    });
  }

  // ---- verification ownership --------------------------------------------------------------------
  /**
   * A surface that runs its own session checks and bounded retries (Home)
   * registers as the owner. Without an owner, the transport asks the store to
   * verify once (single flight) through the designated verifier, so
   * standalone pages that share authenticated helpers are not held forever.
   */
  attachOwner(): () => void {
    this.owners++;
    let attached = true;
    return () => {
      if (attached) this.owners--;
      attached = false;
    };
  }
  get hasOwner(): boolean {
    return this.owners > 0;
  }
  setVerifier(verifier: SessionVerifier | null): void {
    this.verifier = verifier;
  }
  /** Ownerless only: one shared verification while `unverified`. Returns false when it could not run. */
  ensureVerified(): boolean {
    if (this.owners > 0 || this._lifecycle !== 'unverified' || this._signingOut || !this.verifier) return false;
    if (this.verifying) return true;
    const run = this.verifier;
    this.verifying = run()
      .then((answer) => {
        if (answer === 'signed_in') this.confirmSignedIn();
        else if (answer === 'signed_out') this.confirmSignedOut();
        else this.transition(this._lifecycle, false, true); // unknown: wake waiters so they can refuse
      })
      .catch(() => this.transition(this._lifecycle, false, true))
      .finally(() => {
        this.verifying = null;
      });
    return true;
  }
  /** True while an ownerless verification answered "unknown" most recently (waiters then refuse). */
  get lastVerificationUnknown(): boolean {
    return this._lastUnknown;
  }
  private _lastUnknown = false;

  private transition(next: AuthLifecycle, newGeneration: boolean, unknownAnswer = false): void {
    this._lastUnknown = unknownAnswer;
    if (next === this._lifecycle && !newGeneration && !unknownAnswer) return;
    const ended = newGeneration || (next === 'signed_out' && this._lifecycle !== 'signed_out');
    this._lifecycle = next;
    if (newGeneration) this._generation++;
    if (ended) {
      const old = this.controller;
      this.controller = new AbortController();
      old.abort();
    }
    for (const l of [...this.listeners]) l();
  }
}

/** The per-tab session authority. */
export const sessionStore = new SessionStore();

/** Test-only: a fresh state for the shared store (listeners and owners are kept). */
export function __resetSessionStoreForTests(): void {
  const s = sessionStore as unknown as Record<string, unknown>;
  s._lifecycle = 'unverified';
  s._generation = 0;
  s._signingOut = false;
  s._epoch = 0;
  s._lastUnknown = false;
  s.verifying = null;
  s.controller = new AbortController();
}
