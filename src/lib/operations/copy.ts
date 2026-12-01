/**
 * The words the investigation views and the start route use for the closed
 * codes of docs/investigation-evidence.md: an operation's failure codes
 * (§ 6), a refused read's reasons (§ 6), the result's categories,
 * hypotheses, roles and `confirmBy` (§ 5, § 7).
 *
 * Every string is fixed here and chosen by a closed code. A stored snapshot
 * holds no message text (E7), and the views show no text a vendor or a
 * database wrote: a code this module does not know shows as a generic line,
 * never as itself, so nothing outside these lists reaches a person's screen
 * through a stored record.
 *
 * Pure: no server-only import. If a code is added to one of the lists in
 * src/lib/metering/site-day-evidence.ts or ./site-day-result.ts, the
 * `Record` types here fail to compile until it has words.
 */
import type { StopReason } from "@/lib/assistant/harness/ports";
import type { SiteDayRefusalReason } from "@/lib/metering/site-day-evidence";
import type { OperationFailureCode } from "@/lib/types/domain";
import type { ResultCategory, ResultHypothesisCode, ResultRole } from "./site-day-result";

export const FAILURE_WORDS: Readonly<Record<OperationFailureCode, string>> = {
  access_refused: "Metering refused your access to this microgrid's readings, so nothing was read.",
  evidence_too_large: "The day's readings were larger than an investigation may keep.",
  evidence_budget_full: "The evidence allowance shared by every organization's investigations was full, so the day could not be kept.",
  no_successful_read: "Three attempts to read the day were refused, so there is nothing to answer from.",
  window_changed: "The microgrid's time zone changed after the investigation started. Start a new one for the day.",
  expired: "The investigation was still running 90 days after it started, and was ended.",
};
export const UNKNOWN_FAILURE_WORDS = "The investigation failed for a reason this version of MGM does not describe.";

/** Evidence § 6's reasons for a refused read, in the document's words. */
export const REFUSAL_WORDS: Readonly<Record<SiteDayRefusalReason, string>> = {
  provider_unauthorized: "The metering source, or MGM's stored credential for it, refused the read.",
  mixed_edges: "The microgrid has both synthetic and real edges, which one read cannot mix.",
  provider_not_configured: "The metering source is not set up for this microgrid.",
  provider_unsupported: "The metering source cannot read site samples at all.",
  provider_unavailable: "The metering source could not be reached.",
  provider_unreadable_timestamps: "More than half of the timestamps the metering source sent could not be read.",
  provider_invalid_data: "The metering source sent data MGM could not use.",
  no_site_devices: "The microgrid has no devices registered to read.",
  site_devices_unavailable: "The microgrid's devices could not be read.",
  metering_disabled: "Metering was turned off for this organization when the day was read.",
  gate_unavailable: "Whether metering is turned on could not be checked when the day was read.",
  zone_unavailable: "The microgrid's time zone could not be read.",
  request_invalid: "The request to read the day was not valid.",
  calculation_failed: "The day could not be calculated from what was read.",
  internal_error: "MGM failed while reading the day.",
  unknown_refusal: "The read was refused for a reason MGM does not recognise.",
};
export const UNKNOWN_REFUSAL_WORDS = "The read was refused for a reason this version of MGM does not describe.";

export const FINDING_LABELS: Readonly<Record<ResultCategory, string>> = {
  dark_known_cut: "Dark after a known grid cut",
  dark_low_battery: "Dark after the battery reached its floor",
  no_data: "No data for part of the day",
  meter_no_reading: "A meter with no reading near the start or end",
  meter_backwards: "A meter whose counter went backwards",
  unreadable_timestamps: "Timestamps that could not be read",
  source_unreadable: "A site source that could not be read",
  meter_unreadable: "A meter that could not be read",
  refusal: "The read was refused",
};

export const HYPOTHESIS_LABELS: Readonly<Record<ResultHypothesisCode, string>> = {
  gateway_or_link_down: "The gateway or its link was down",
  meter_comms_loss: "The meter lost communication",
  meter_counter_reset_or_replaced: "The meter's counter was reset or the meter replaced",
  gap_from_unreadable_timestamps: "The gap comes from timestamps that could not be read",
};

export const CONFIRM_BY_LABELS: Readonly<Record<"field_check" | "ems_vendor" | "provider_history", string>> = {
  field_check: "check on site",
  ems_vendor: "ask the EMS vendor",
  provider_history: "check the metering source's history",
};

export const ESCALATE_LABELS: Readonly<Record<ResultRole, string>> = {
  field_technician: "Needs a field technician.",
  ems_vendor: "Needs the EMS vendor.",
  mgm_maintainer: "Needs an MGM maintainer.",
};

export const OUTCOME_NOTES = {
  answered: "The stored readings answer the day; nothing is left to check.",
  evidence_limited: "The stored readings do not settle everything: something limits the answer or is contested.",
  escalation: "The stored readings point to someone who has to look.",
} as const;

export const ZONE_FALLBACK_NOTE =
  "The microgrid had no valid time zone saved, so the day was read in UTC. Set the zone and start a new investigation for the local day.";

/**
 * Why an assisted step stopped, in the words of the closed reasons of the
 * harness (`StopReason`) and of the database refusing a proposal
 * (`proposal_refused`). Fixed text chosen by a code: nothing a model or a
 * vendor wrote reaches a person through it. A stop leaves the investigation
 * running (ADR-009 decision 1), which the answers that use these say.
 */
export const STOP_WORDS: Readonly<Record<StopReason | "proposal_refused", string>> = {
  budget_model_calls: "it reached its limit of model calls",
  budget_tool_calls: "it reached its limit of tool calls",
  budget_wall_clock: "it ran out of time",
  budget_tokens: "it reached its limit of tokens",
  budget_cost: "it reached its limit of cost",
  aborted: "the request was interrupted",
  gate_denied: "it was no longer allowed to go on: the assistant or Investigations was turned off, your access changed, or the investigation ended",
  tool_refused: "it asked for something it may not use",
  read_refused: "it was refused the investigation's readings",
  adapter_failed: "it failed",
  proposal_invalid: "it proposed a result that was not in the form of a result",
  proposal_refused: "the result it proposed did not pass the checks of its form and citations",
};
export const UNKNOWN_STOP_WORDS = "it stopped for a reason this version of MGM does not describe";

/** The words for a code, or the generic line for one a newer version added. */
export function wordsFor<K extends string>(table: Readonly<Record<K, string>>, code: string, generic: string): string {
  return Object.hasOwn(table, code) ? table[code as K] : generic;
}
