/**
 * The calculations a run may call, bound to their ids here and nowhere else
 * (#133 A3-1, ADR-007 decision 4; review of #378).
 *
 * A registry names a calculation by id alone (`registry.ts`: a calculation
 * tool carries no function), and the runner looks the implementation up in
 * this map. So code outside `src/lib/assistant/`, which the import-boundary
 * test does not reach, cannot register `investigate_stored` with a function
 * that reads MGM's records: it can only ask for the one written here, and a
 * change to what it does is a change to this file, in view of the boundary
 * test. Each takes the rows this run's reads returned and nothing else.
 *
 * `investigate_stored` is not bound yet: it is the deterministic
 * investigator (`investigate`) over the stored evidence the investigation
 * view's rows describe, and the shape of those rows is A3-4's. The pull
 * request that wires the orchestration (A3-7) replaces the body below; until
 * then it fails closed, so a run that reaches it stops as `adapter_failed`
 * rather than answering with nothing. If a calculation is ever allowed to
 * take anything but rows, revisit `registry.ts` and the runner with it.
 *
 * Pure.
 */
import type { CalculationAnswer, ReadRow } from "./ports";
import type { CalculationId } from "./registry";

export type Calculation = (rows: readonly ReadRow[]) => CalculationAnswer | Promise<CalculationAnswer>;

export const CALCULATIONS: Readonly<Record<CalculationId, Calculation>> = Object.freeze({
  investigate_stored: () => {
    throw new Error("investigate_stored is not bound yet (A3-7)");
  },
});
