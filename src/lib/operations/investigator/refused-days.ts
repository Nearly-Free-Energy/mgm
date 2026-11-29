/**
 * The findings of an investigation with no successful read: its refused
 * records (docs/investigation-evidence.md § 5, § 6). Pure.
 */
import type { SiteDayEvidenceRefused } from "@/lib/metering/site-day-evidence";
import type { ResultFinding } from "../site-day-result";
import type { Analysis } from "./analysis";
import { cite } from "./citations";

/**
 * A refused read's `read` item is what limits the answer, so it is in the
 * `unavailable` list. A refusal for unreadable timestamps is the category
 * `unreadable_timestamps` and any other the category `refusal`, never both
 * for one record (§ 4, item keys). `records` are in evidence-id order, so the
 * citations are.
 */
export function analyseRefused(records: readonly { id: string; snapshot: SiteDayEvidenceRefused }[]): Analysis {
  const timestamps: string[] = [];
  const refusals: string[] = [];
  const refusalReasons: Analysis["refusalReasons"] = [];
  for (const { id, snapshot } of records) {
    const { reason } = snapshot.items.read;
    if (reason === "provider_unreadable_timestamps") {
      timestamps.push(cite(id, "read"));
    } else {
      refusals.push(cite(id, "read"));
      refusalReasons.push(reason);
    }
  }
  const findings: ResultFinding[] = [];
  if (timestamps.length > 0) findings.push({ cat: "unreadable_timestamps", cites: timestamps });
  if (refusals.length > 0) findings.push({ cat: "refusal", cites: refusals });
  return {
    findings,
    hypotheses: [],
    unavailable: records.map(({ id }) => cite(id, "read")),
    commsLossUncovered: false,
    noDataMin: null,
    refusalReasons,
  };
}
