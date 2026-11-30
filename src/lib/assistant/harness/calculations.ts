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
 * `investigate_stored` is the deterministic investigator (`investigate`) over
 * the stored evidence records that this run's reads returned as rows
 * (#133 A3-7, ADR-009 decision 3). It resolves nothing by id and reads no
 * table: the rows are the whole of its input, so what it can tell a model is
 * derived from what the read interface already let the model see. A row it
 * takes is `{ kind: "evidence_record", evidence: <evidence id>, snapshot:
 * <the stored site-day-evidence/1 snapshot> }`, one per stored record. A row
 * of any other kind, no record at all, or a snapshot the investigator refuses
 * stops the run (the runner reads a throw as `adapter_failed`), so the tool
 * fails closed and never answers from a partial input. The investigation
 * view's ext (A3-4) serves a snapshot's items as flat rows; whatever reads
 * that view for the harness (A3-6) hands this tool records in the shape above
 * or this adapter changes with it, in view of the boundary test. If the view
 * stops serving what the investigator needs to rebuild a record, revisit
 * both rather than let this tool read the database.
 *
 * Its answer's `evidenceIds` are the citations of the result it computed.
 * If a calculation is ever allowed to take anything but rows, revisit
 * `registry.ts` and the runner with it.
 *
 * Pure.
 */
import { investigate } from "@/lib/operations/investigator";
import type { SiteDayResult } from "@/lib/operations/site-day-result";
import type { CalculationAnswer, JsonValue, ReadRow } from "./ports";
import type { CalculationId } from "./registry";

export type Calculation = (rows: readonly ReadRow[]) => CalculationAnswer | Promise<CalculationAnswer>;

/** The kind of row `investigate_stored` takes: one stored evidence record with its snapshot. */
export const EVIDENCE_RECORD_ROW = "evidence_record";

/** Every distinct citation of a result, in the order it first appears. */
function citationsOf(result: SiteDayResult): string[] {
  const all = [
    ...result.findings.flatMap((finding) => finding.cites),
    ...result.hypotheses.flatMap((hypothesis) => [...hypothesis.supports, ...hypothesis.against]),
    ...result.unavailable.flatMap((entry) => entry.cites),
  ];
  return [...new Set(all)];
}

function investigateStored(rows: readonly ReadRow[]): CalculationAnswer {
  const records = rows.map((row) => {
    if (row.kind !== EVIDENCE_RECORD_ROW || typeof row.evidence !== "string") {
      throw new TypeError("investigate_stored takes evidence records only");
    }
    // `investigate` parses the snapshot through its schema and refuses one it cannot read.
    return { id: row.evidence, snapshot: row.snapshot as never };
  });
  const result = investigate(records);
  return { output: result as unknown as JsonValue, evidenceIds: citationsOf(result) };
}

export const CALCULATIONS: Readonly<Record<CalculationId, Calculation>> = Object.freeze({
  investigate_stored: investigateStored,
});
