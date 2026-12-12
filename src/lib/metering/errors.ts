/**
 * Errors crossing from a metering integration into the billing domain.
 * Provider-specific error types must be translated before they reach billing.
 */

/**
 * Every code a MeteringError carries, as a list so tests can walk them: the
 * metering.site-day view maps each to a reason it shows
 * (src/lib/metering/surface/site-day-model.ts).
 */
export const METERING_ERROR_CODES = [
  "METERING_UNAVAILABLE",
  "METERING_UNAUTHORIZED",
  "METERING_CONFIGURATION",
  "METERING_INVALID_DATA",
  /**
   * A site read refused because most of the instants the source sent could
   * not be read, so the day cannot be placed on its bins. Its own code so it
   * is told apart from other data the source sent that MGM could not use.
   */
  "METERING_UNREADABLE_TIMESTAMPS",
] as const;

export type MeteringErrorCode = (typeof METERING_ERROR_CODES)[number];

export class MeteringError extends Error {
  constructor(
    message: string,
    public readonly code: MeteringErrorCode,
    public readonly statusCode: number,
    public readonly details?: unknown
  ) {
    super(message);
    this.name = "MeteringError";
  }
}

/**
 * `details.reason` on a METERING_CONFIGURATION refusal, where its source
 * tells the refusal apart (MeteringErrorReason). A refusal without one is
 * some other configuration error: a connection that is set up and cannot be
 * used, or providers that cannot be chosen between.
 *   - "no_connection": the microgrid has no metering connection set up at
 *     all (no provider claims it, or the OpenEMS provider finds no stored
 *     connection for it).
 *   - "no_present_values": the source gives no present values (the fixture
 *     provider registered without them).
 * Monitoring's site reader (./site-reader.ts) skips a microgrid for these two
 * and counts every other configuration error as MGM's own failure.
 */
export type MeteringErrorReason = "no_connection" | "no_present_values";

/** The reason a MeteringError's details carry, if it carries one of MeteringErrorReason. */
export function meteringErrorReason(error: unknown): MeteringErrorReason | null {
  if (!(error instanceof MeteringError)) return null;
  const reason = (error.details as { reason?: unknown } | null | undefined)?.reason;
  return reason === "no_connection" || reason === "no_present_values" ? reason : null;
}
