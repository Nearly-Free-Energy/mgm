/**
 * What the investigation page needs to know about an assisted run (#133
 * A3-10), as pure rules over the run record's closed columns: when a
 * reservation that never ended is read as expired, what stopped a run, where a
 * stored result came from, and whether the organization's cap is spent.
 *
 * Pure: no server-only import, no clock (the caller passes `now`), no I/O.
 *
 * The three constants mirror `fn_operation_agent_run_reserve`
 * (supabase/migrations/20261130120000_operation_agent_runs.sql, items 6a and
 * 6c: `c_stale`, `c_cap`, `c_cap_span`), which decides every one of them; the
 * page only shows them and offers Ask the assistant by them. They are wrong
 * when a later migration changes the function's constants: `assistant-run.test.ts`
 * reads the newest migration that defines the function and fails while the
 * two differ.
 */
import { traceEventSchema, type TraceEvent } from "@/lib/assistant/harness/trace";
import type { OperationAgentRunStatus } from "@/lib/types/domain";
import type { AssistantRunRecord, AssistantRunStop } from "./types";

/** Runs an organization may start in `ASSISTANT_RUN_WINDOW_HOURS` (`c_cap`). */
export const ASSISTANT_RUN_CAP = 50;
/** The span the cap counts over, in hours (`c_cap_span`). */
export const ASSISTANT_RUN_WINDOW_HOURS = 24;
/** A reservation still `running` this long after it started is expired (`c_stale`). */
export const ASSISTANT_RUN_STALE_MINUTES = 10;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The start of the window the cap counts over, as an ISO timestamp (the table counts `started_at` after it). */
export const runWindowStart = (nowMs: number): string => new Date(nowMs - ASSISTANT_RUN_WINDOW_HOURS * HOUR_MS).toISOString();

/**
 * The status the page shows: the stored one, except that a reservation still
 * `running` at or past the stale margin is `expired`, as the next reserve of
 * the organization will write it (the migration's item 6: the expiry is
 * persisted only by a reserve that succeeds, so a stale row can read `running`
 * until then, and finish refuses it either way).
 */
export function effectiveRunStatus(run: Pick<AssistantRunRecord, "status" | "startedAt">, nowMs: number): OperationAgentRunStatus {
  if (run.status !== "running") return run.status;
  const started = Date.parse(run.startedAt);
  return Number.isFinite(started) && started <= nowMs - ASSISTANT_RUN_STALE_MINUTES * MINUTE_MS ? "expired" : "running";
}

/** Whether the organization has started as many runs as the cap lets it in the window. */
export const capReached = (startedInWindow: number): boolean => startedInWindow >= ASSISTANT_RUN_CAP;

/**
 * Whether the assistant can be asked about a running investigation, as far as
 * its run record says: `none` (no run, and the cap has room), `exists` (the
 * investigation's one run was started: the database refuses another, whatever
 * its status), `spent` (the organization's cap is reached) or `unknown` (the
 * record could not be read, so nothing is offered on a guess). The database
 * decides each again when Ask is sent (`fn_operation_agent_run_reserve`); this
 * only decides what a page offers.
 */
export type AskState = "none" | "exists" | "spent" | "unknown";

export function askStateOf(history: { run: unknown; startedLast24h: number } | null): AskState {
  if (history === null) return "unknown";
  if (history.run !== null) return "exists";
  return capReached(history.startedLast24h) ? "spent" : "none";
}

/**
 * Why a run stopped, from the last event of its stored trace: the harness
 * records the stop as the final event (`budget_stop`, `aborted`,
 * `gate_denied`, ...). A trace that is not a list of closed events, or an
 * empty one, says nothing (null): the database stores no other kind, and a
 * run that threw before it could record one stores an empty trace.
 *
 * A last event of `proposed_result` is a proposal: the run stored it (status
 * `completed`, null), or did not (an `error` is `proposal_not_stored`; a
 * `stopped_cancel` is the investigation ending, whose status line says so).
 */
export function stopOf(trace: unknown, status: OperationAgentRunStatus): AssistantRunStop | null {
  if (!Array.isArray(trace) || trace.length === 0) return null;
  const parsed = traceEventSchema.safeParse(trace[trace.length - 1]);
  if (!parsed.success) return null;
  const last: TraceEvent = parsed.data;
  switch (last.kind) {
    case "budget_stop":
      return `budget_${last.budget}`;
    case "aborted":
    case "gate_denied":
    case "tool_refused":
    case "read_refused":
    case "adapter_failed":
    case "proposal_invalid":
      return last.kind;
    case "proposed_result":
      return status === "error" ? "proposal_not_stored" : null;
    case "step_start":
    case "tool_call":
      return null;
  }
}

/**
 * Where a stored result came from. A run that ended `completed` wrote its
 * proposal; none, or one that ended stopped without storing it, means the
 * result of a Continue, the investigator's own. Two kinds of run cannot say
 * (`unknown`):
 *
 * - One that has not reported its end (`running`, or the `expired` a stale
 *   reservation is read as): the step stores the result before it records the
 *   run's end, so a refused or lost end (the finish call swallows a refusal;
 *   a process can die between the two) leaves an assistant's stored proposal
 *   beside a run still `running`, and a Continue from another tab leaves an
 *   investigator's result beside one.
 * - One recorded `error` whose trace does not rule a proposal out: no stop
 *   (the trace is empty, which is what a run that threw early or whose trace
 *   the database could not take leaves) or `proposal_not_stored` (the last
 *   event is the proposal itself). Migration item 8 records a run as `error`
 *   when its end is refused for a status, a figure or a trace, and a step that
 *   throws after the write was sent, say on a lost answer, ends `error` too, so
 *   a proposal may be stored beside such a run. An `error` whose last event is
 *   any other stop (a failed adapter, a refused read, an invalid proposal)
 *   ended before a proposal was made, so the stored result is the
 *   investigator's.
 *
 * This is the run record's attestation and no more: the result carries no
 * source of its own, and nothing ties a stored result to a run beyond the
 * session that wrote both (ADR-009 decision 6; the migration's item 8). If a
 * result gains a source of its own, or the finish function stops recording a
 * refused end as `error`, revisit "unknown".
 */
export const resultSource = (
  run: Pick<AssistantRunRecord, "status" | "stop"> | null,
): "assistant" | "investigator" | "unknown" => {
  if (run === null) return "investigator";
  if (run.status === "completed") return "assistant";
  if (run.status === "running" || run.status === "expired") return "unknown";
  if (run.status === "error" && (run.stop === null || run.stop === "proposal_not_stored")) return "unknown";
  // Only the statuses this version knows to end without a stored proposal are the investigator's; a status it
  // does not know (a newer migration's) cannot vouch for the source.
  if (run.status === "stopped_budget" || run.status === "stopped_cancel" || run.status === "error") return "investigator";
  return "unknown";
};
