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
 * Client-safe and pure: the network call is passed in.
 */

export type SendOutcome = { ok: true } | { ok: false; problem: string };

export class LatestOnlySender<T> {
  private inFlight = false;
  private waiting: { value: T } | null = null;

  constructor(
    private readonly post: (value: T) => Promise<SendOutcome>,
    private readonly settled: (outcome: SendOutcome) => void,
    private readonly failed: (error: unknown) => SendOutcome = () => ({ ok: false, problem: "Not saved. Try again." }),
  ) {}

  /** Whether a send is in flight. */
  get busy(): boolean {
    return this.inFlight;
  }

  /** Sends `value` now, or after the send in flight answers, in place of any value already waiting. */
  send(value: T): void {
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
      outcome = await this.post(value);
    } catch (error) {
      outcome = this.failed(error);
    }
    this.inFlight = false;
    const next = this.waiting;
    this.waiting = null;
    if (next) {
      void this.run(next.value);
      return;
    }
    this.settled(outcome);
  }
}
