/**
 * Sends one line's result so that the server always ends on the newest
 * state the page asked for (RFC #525 review of #527, must-fix 2).
 *
 * Without it, a status sent at once and a comment sent a moment later can
 * reach the server in the other order on a weak link: the older send
 * commits last and overwrites the newer, while the page marks the newer
 * one saved. So each line keeps at most one send in flight. A change made
 * while one is in flight waits, replacing any change already waiting, and
 * goes as soon as the send in flight answers, whatever that answer was.
 * Only the answer to the newest state is reported, so "Saved" means the
 * server holds what the page shows.
 *
 * Every send carries the whole result (status, reading and comment), so
 * the waiting change alone is enough to bring the server up to date.
 *
 * Each send also carries the line's revision as this page last saw it
 * (ADR-013 decision 3 as accepted): the revision the page opened with, then
 * the one each saved answer gives. A change made on another device since
 * is refused by the server as a conflict. A conflict is not a failure to
 * retry: the waiting change is dropped, and every later change is reported
 * as the same conflict without being sent, until the page is reloaded.
 *
 * Client-safe and pure: the network call is passed in.
 */

export type SendOutcome =
  | { ok: true; /** The line's revision after the save. */ revision?: number }
  | { ok: false; problem: string; /** Changed elsewhere since: shown, never retried. */ conflict?: boolean };

export class LatestOnlySender<T> {
  private inFlight = false;
  private waiting: { value: T } | null = null;
  private conflict: SendOutcome | null = null;
  private seen: number;

  constructor(
    private readonly post: (value: T, revision: number) => Promise<SendOutcome>,
    private readonly settled: (outcome: SendOutcome) => void,
    private readonly failed: (error: unknown) => SendOutcome = () => ({ ok: false, problem: "Not saved. Try again." }),
    revision = 0,
  ) {
    this.seen = revision;
  }

  /** The line's revision as the page last saw it, which the next send carries. */
  get revision(): number {
    return this.seen;
  }

  /** Whether a send is in flight. */
  get busy(): boolean {
    return this.inFlight;
  }

  /** Sends `value` now, or after the send in flight answers, in place of any value already waiting. */
  send(value: T): void {
    if (this.conflict) {
      this.settled(this.conflict);
      return;
    }
    if (this.inFlight) {
      this.waiting = { value };
      return;
    }
    void this.run(value);
  }

  private async run(value: T): Promise<void> {
    this.inFlight = true;
    let outcome: SendOutcome;
    try {
      outcome = await this.post(value, this.seen);
    } catch (error) {
      outcome = this.failed(error);
    }
    this.inFlight = false;
    if (outcome.ok && outcome.revision !== undefined) this.seen = outcome.revision;
    if (!outcome.ok && outcome.conflict) {
      this.conflict = outcome;
      this.waiting = null;
      this.settled(outcome);
      return;
    }
    const next = this.waiting;
    this.waiting = null;
    if (next) {
      void this.run(next.value);
      return;
    }
    this.settled(outcome);
  }
}
