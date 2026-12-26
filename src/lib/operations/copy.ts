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
import type { OperationAgentRunStatus, OperationFailureCode } from "@/lib/types/domain";
import type { AssistantRunStop } from "./types";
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
  adapter_failed: "its model, its reading of the records or its calculation could not go on",
  proposal_invalid: "it proposed a result that was not in the form of a result",
  proposal_refused: "the result it proposed did not pass the checks of its form and citations",
};
export const UNKNOWN_STOP_WORDS = "it stopped for a reason this version of MGM does not describe";

/**
 * What the investigation page says of the assistant's one run (#133 A3-10),
 * by the run record's status and the stop read from its trace
 * (./assistant-run.ts). Fixed text chosen by a closed code: the record holds
 * no model prose (ADR-009), so nothing a model wrote can reach the page
 * through these. A run that did not store a result leaves the investigation
 * running, for Continue or Cancel (ADR-009 decision 1), and the lines say so.
 *
 * `stopped_cancel` is the run's status when the investigation ended while
 * the run was in flight, whichever way it ended (a Cancel, or a Continue from
 * another tab that stored the standard result first), so its words name the
 * end and not a cancel.
 */
export const RUN_STATUS_WORDS: Readonly<Record<OperationAgentRunStatus, string>> = {
  running: "The assistant is working on this investigation now.",
  completed: "The assistant's run ended after it proposed a result. A result's form and citations are checked before it is stored.",
  stopped_budget: "The assistant stopped at one of its limits before it wrote a result.",
  stopped_cancel: "The investigation ended while the assistant was working, so its proposal was not stored.",
  error: "The assistant's run ended in an error and wrote no result.",
  expired: "The assistant's run did not report an end in time, so it is counted as ended. It wrote no result.",
};
export const UNKNOWN_RUN_STATUS_WORDS = "The assistant's run is in a state this version of MGM does not describe.";

/** Why a run stopped, as a sentence; `STOP_WORDS` above says the same facts as clauses for an answer's text. */
export const RUN_STOP_WORDS: Readonly<Record<AssistantRunStop, string>> = {
  budget_model_calls: "It reached its limit of model calls.",
  budget_tool_calls: "It reached its limit of tool calls.",
  budget_wall_clock: "It ran out of time.",
  budget_tokens: "It reached its limit of tokens.",
  budget_cost: "It reached its limit of cost.",
  aborted: "The request was interrupted.",
  gate_denied:
    "It was no longer allowed to go on: the assistant or Investigations was turned off, access changed, or the investigation ended.",
  tool_refused: "It asked for something it may not use.",
  read_refused: "It was refused the investigation's readings.",
  adapter_failed: "It failed before it wrote a result: its model, its reading of the records or its calculation could not go on.",
  proposal_invalid: "It proposed a result that was not in the form of a result.",
  proposal_not_stored: "The result it proposed was not stored.",
};
export const UNKNOWN_RUN_STOP_WORDS = "It stopped for a reason this version of MGM does not describe.";

/**
 * Where a stored result came from, as the run record can vouch for it. The
 * line says an assisted run is recorded for the investigation, and that the
 * result's form and citations were checked, not that they were right and not
 * that the assistant is the result's source: nothing ties the stored result to
 * the run (ADR-009 decisions 1 and 6; the wording is the assist route's,
 * `responses.ts`). It never says "checked by the database", "produced by the
 * assistant" or "verified". If a result gains a source of its own, revisit it.
 */
export const RESULT_SOURCE_WORDS = {
  assistant: "An assisted run is recorded for this investigation; form and citations checked",
  investigator: "Investigator",
  unknown: "Not known yet",
} as const;
export const RESULT_SOURCE_NOTES = {
  assistant:
    "The record shows an assisted run that ended after proposing a result. The database checked the stored result's form and that each citation points at a stored record. It does not check that the result is right, and nothing in the record ties the stored result to the run.",
  investigator: "MGM's own investigator wrote the standard result from the stored records.",
  unknown:
    "The assistant's run record does not settle whether the assistant's proposal or MGM's investigator's result was stored: the run has not reported a clean end.",
} as const;

/**
 * The run lines for an investigation that has already completed, in place of
 * the ones above that read as if it had not: a run that never reported its end
 * (or ended in an error that leaves a proposal possible) beside a stored
 * result, which may be the assistant's proposal (the end was refused or lost
 * after the write) or the investigator's (a Continue from another tab). They
 * say neither that a proposal "will not be stored" nor that the run "wrote no
 * result", since the record does not know. Chosen by `resultSource` being
 * `unknown`.
 */
export const COMPLETED_RUN_STATUS_WORDS: Readonly<Partial<Record<OperationAgentRunStatus, string>>> = {
  running: "The investigation is complete, and the assistant's run has not reported an end yet. The record does not show what the run did.",
  expired: "The assistant's run did not report an end in time, so it is counted as ended. The record does not show what it did.",
  error: "The assistant's run ended in an error. The record does not show whether a result it proposed was stored.",
};

/** What a run that stopped, or never started, leaves the person to do, while the investigation is running. */
export const RUN_NEXT_STEP =
  "The assistant has had its one run on this investigation. Continue stores the standard result, or cancel.";
export const NO_RUN_WORDS = "The assistant has not been asked about this investigation.";
export const NO_RUN_NEXT_STEP = "Ask the assistant to propose the result, or continue to store the standard one.";
/** The same step while the assistant is off (or its state could not be read), when Ask is not offered. */
export const NO_RUN_ASSISTANT_OFF_NEXT_STEP = "Continue stores the standard result, or cancel.";
/**
 * A run still `running` on an investigation that has already ended (a Continue
 * or a Cancel from another tab): its proposal can no longer be stored, and its
 * record says so once it reports its end (`stopped_cancel`).
 */
export const RUN_ENDED_WHILE_WORKING_WORDS =
  "The investigation ended while the assistant was working. Its run has not reported an end yet, and its proposal will not be stored.";
/** Said in place of the figures of a run that has not reported an end: the record holds zeros there, not what was spent. */
export const RUN_FIGURES_NOT_RECORDED_WORDS =
  "Not recorded: a run writes its figures when it ends, and this one has not reported an end.";
/** The reasons Ask the assistant is not available while the assistant is on (./surface.ts, `available()`). */
export const ASSIST_RUN_EXISTS_REASON =
  "The assistant has already had its one run on this investigation. Continue stores the standard result, or cancel.";
export const ASSIST_RUN_UNKNOWN_REASON = "Could not check whether the assistant has already run on this investigation. Retry in a moment.";
export const RUN_CAP_SPENT_WORDS =
  "This organization has reached its limit of assistant runs for now, so the assistant cannot be asked. Continue stores the standard result.";

/** The words for a code, or the generic line for one a newer version added. */
export function wordsFor<K extends string>(table: Readonly<Record<K, string>>, code: string, generic: string): string {
  return Object.hasOwn(table, code) ? table[code as K] : generic;
}
