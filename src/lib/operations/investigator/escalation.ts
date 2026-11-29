/**
 * When a result escalates: docs/investigation-cases.md § 3, rules R1 to R6,
 * decided by tushabe on 25 November 2026. Pure.
 *
 * Each rule is one entry, so a test can switch one off. When several apply
 * the result names one role, in the order the document gives: a defect in MGM
 * or in the data path can produce what looks like a site fault, so
 * `mgm_maintainer` first, then `ems_vendor`, then `field_technician`.
 */
import type { SiteDayRefusalReason } from "@/lib/metering/site-day-evidence";
import type { ResultCategory, ResultRole } from "../site-day-result";

/** R3's threshold, in minutes (evidence Q8): two hours without data from the whole site. */
export const NO_DATA_ESCALATION_MIN = 120;

/** What the rules read of a result in the making. */
export type EscalationFacts = {
  categories: ReadonlySet<ResultCategory>;
  /** Whether a `meter_no_reading` finding's `meter_comms_loss` hypothesis has an `against` citation. */
  commsLossContested: boolean;
  /** `summary.noDataMin`, null when the summary has none. */
  noDataMin: number | null;
  /** The reasons of the refused reads that the `refusal` finding covers. */
  refusalReasons: readonly SiteDayRefusalReason[];
};

/**
 * R6's reasons: a defect in MGM, or a provider code it does not know
 * (`request_invalid` only on the capture path, where only a defect in MGM
 * produces it). If a new refusal reason can only come from a defect, add it
 * here and to the document's R6 together.
 */
const MAINTAINER_REASONS: readonly SiteDayRefusalReason[] = [
  "calculation_failed",
  "internal_error",
  "request_invalid",
  "unknown_refusal",
];

type Rule = { id: string; role: ResultRole; applies: (facts: EscalationFacts) => boolean };

/** In the document's order of precedence, not in R's numbering. */
export const ESCALATION_RULES: readonly Rule[] = [
  {
    id: "R6",
    role: "mgm_maintainer",
    applies: (f) => f.refusalReasons.some((reason) => MAINTAINER_REASONS.includes(reason)),
  },
  { id: "R4", role: "ems_vendor", applies: (f) => f.categories.has("unreadable_timestamps") },
  { id: "R5", role: "ems_vendor", applies: (f) => f.refusalReasons.includes("provider_invalid_data") },
  { id: "R1", role: "field_technician", applies: (f) => f.categories.has("meter_backwards") },
  {
    id: "R2",
    role: "field_technician",
    applies: (f) => f.categories.has("meter_no_reading") && !f.commsLossContested,
  },
  {
    id: "R3",
    role: "field_technician",
    applies: (f) =>
      f.categories.has("no_data") && f.noDataMin !== null && f.noDataMin >= NO_DATA_ESCALATION_MIN,
  },
];

/** The one role the rules name, or null when none applies. */
export function escalationRole(facts: EscalationFacts): ResultRole | null {
  return ESCALATION_RULES.find((rule) => rule.applies(facts))?.role ?? null;
}
