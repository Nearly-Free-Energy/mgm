/** What reading one kind of evidence yields, before the result is assembled. Pure types. */
import type { SiteDayRefusalReason } from "@/lib/metering/site-day-evidence";
import type { ResultFinding, ResultHypothesis, ResultHypothesisCode } from "../site-day-result";

/** A hypothesis before it is tied to its finding: the finding is the one of the category its code explains. */
export type HypothesisDraft = Omit<ResultHypothesis, "finding" | "code"> & { code: ResultHypothesisCode };

export type Analysis = {
  findings: ResultFinding[];
  hypotheses: HypothesisDraft[];
  /** One citation per entry of the result's `unavailable` list, in item-key order. */
  unavailable: string[];
  /**
   * Whether any missing meter side was searched and no gap covers its window:
   * a meter the site's gaps do not explain (R2). False with no `meter_comms_loss` hypothesis.
   */
  commsLossUncovered: boolean;
  /** `summary.noDataMin`; null for evidence with no summary. */
  noDataMin: number | null;
  /** The reasons of the refused reads a `refusal` finding covers. */
  refusalReasons: SiteDayRefusalReason[];
};
