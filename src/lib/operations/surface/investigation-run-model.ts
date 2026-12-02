/**
 * investigation-run-model.ts — the assistant's run of one investigation, as a
 * `record` view model (`operations.investigation-run`, #133 A3-10; ADR-009
 * decisions 5 and 6).
 *
 * Pure: no server-only import, no clock (the loader passes `nowMs`), no I/O.
 *
 * What it shows is the run record's closed columns: the harness and its
 * version, the model configuration, the steps and tool calls the run counted,
 * the tokens, the cost, the latency (all of them only once the run has
 * reported an end: a run in progress, or one that never did, holds zeros that
 * are not what it spent, so the page says they are not recorded), the times,
 * an outcome in fixed copy
 * chosen by the run's status and by why it stopped (../copy.ts), where the
 * stored result came from, and how many runs the organization has started in
 * the last 24 hours against the cap. No model prose is stored, so none is
 * shown (ADR-009): every string is a Value from the format primitives, a
 * status from STATUS_MAPS or a fixed line chosen by a closed code. The person
 * who started the run is not read.
 *
 * It is a view of its own, attached as a section under
 * `operations.investigation`, and it is NOT on the assistant read list
 * (src/lib/gui/assistant-reads.ts): the read interface withholds an attached
 * view that is not listed, so what an assistant reads of the investigation is
 * what it was before this view existed, plus the line that says a section of
 * this title was withheld. If this view is ever marked `agent: "read"`, its
 * entry needs the same review as the investigation's (ADR-007 decision 8).
 */
import { OPERATION_ENTITY_KIND } from "@/lib/plugins/bundled";
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import {
  ASSISTANT_RUN_CAP,
  ASSISTANT_RUN_WINDOW_HOURS,
  capReached,
  effectiveRunStatus,
  resultSource,
} from "../assistant-run";
import {
  COMPLETED_RUN_STATUS_WORDS,
  NO_RUN_ASSISTANT_OFF_NEXT_STEP,
  NO_RUN_NEXT_STEP,
  NO_RUN_WORDS,
  RESULT_SOURCE_NOTES,
  RESULT_SOURCE_WORDS,
  RUN_CAP_SPENT_WORDS,
  RUN_ENDED_WHILE_WORKING_WORDS,
  RUN_FIGURES_NOT_RECORDED_WORDS,
  RUN_NEXT_STEP,
  RUN_STATUS_WORDS,
  RUN_STOP_WORDS,
  UNKNOWN_RUN_STATUS_WORDS,
  UNKNOWN_RUN_STOP_WORDS,
  wordsFor,
} from "../copy";
import type { AssistantRunHistory } from "../types";
import { zoneOf } from "./investigation-model";
import { investigationRunHref } from "./names";

/** Every field key the view emits, written out (a view declares its keys). */
export const INVESTIGATION_RUN_KEYS = [
  "run_status",
  "run_note",
  "run_stop",
  "run_next",
  "run_harness",
  "run_model",
  "run_figures",
  "run_steps",
  "run_tool_calls",
  "run_usage_in",
  "run_usage_out",
  "run_cost",
  "run_latency",
  "run_started",
  "run_ended",
  "result_source",
  "result_source_note",
  "run_cap",
] as const;

type Section = LoadedModel<"record">["body"]["sections"][number];
type Field = Section["fields"][number];

export const RUN_TITLE = "Assistant run";

export function buildInvestigationRunModel({
  history,
  assistant = true,
  nowMs,
  fmt,
}: {
  history: AssistantRunHistory;
  /**
   * Whether the assistant plugin is on for the organization, read by the
   * loader as the investigation's loader reads it. With it off, a running
   * investigation with no run is not told to ask the assistant, since the
   * page does not offer it. Defaults to on for a caller that does not say.
   */
  assistant?: boolean;
  /** Milliseconds since the epoch, from which a stale reservation reads as expired. */
  nowMs: number;
  fmt: Fmt;
}): LoadedModel<"record"> {
  const { investigation: inv, run } = history;
  const tz = zoneOf(inv.windowTz);
  const running = inv.status === "running";
  const spent = capReached(history.startedLast24h);

  const sections: Section[] = [];

  if (run === null) {
    // Said in the order the page offers Ask: not while the assistant is off, not while the cap is spent.
    const next = running ? (!assistant ? NO_RUN_ASSISTANT_OFF_NEXT_STEP : spent ? RUN_CAP_SPENT_WORDS : NO_RUN_NEXT_STEP) : null;
    sections.push({
      title: RUN_TITLE,
      fields: [
        { key: "run_note", label: "Run", value: fmt.text(NO_RUN_WORDS) },
        ...(next === null ? [] : [{ key: "run_next", label: "Next", value: fmt.text(next) }]),
      ],
    });
  } else {
    const status = effectiveRunStatus(run, nowMs);
    // A completed investigation whose run cannot say whether its proposal was stored (it never reported an end, or ended in an
    // error that leaves one possible) is not told "will not be stored" or "wrote no result": the record does not know.
    const completedUnknown = inv.status === "completed" && resultSource({ status, stop: run.stop }) === "unknown";
    // A run still in flight on an investigation that already ended: its record is not written yet, the page says what is true now.
    const note =
      (completedUnknown ? COMPLETED_RUN_STATUS_WORDS[status] : undefined) ??
      (status === "running" && !running ? RUN_ENDED_WHILE_WORKING_WORDS : wordsFor(RUN_STATUS_WORDS, status, UNKNOWN_RUN_STATUS_WORDS));
    // A run writes its figures when it ends; a running or expired row holds zeros that are not what it spent.
    const figuresKnown = status !== "running" && status !== "expired";
    const fields: Field[] = [
      { key: "run_status", label: "Status", value: fmt.status("assistantRun", status) },
      { key: "run_note", label: "What happened", value: fmt.text(note) },
    ];
    // "The result it proposed was not stored" is not said of a completed investigation: the record cannot tell it from a stored one.
    if (run.stop !== null && !(completedUnknown && run.stop === "proposal_not_stored")) {
      fields.push({ key: "run_stop", label: "Why it stopped", value: fmt.text(wordsFor(RUN_STOP_WORDS, run.stop, UNKNOWN_RUN_STOP_WORDS)) });
    }
    // A run that ended without a result leaves the investigation running, for Continue or Cancel (ADR-009 decision 1).
    if (running && status !== "running" && status !== "completed") {
      fields.push({ key: "run_next", label: "Next", value: fmt.text(RUN_NEXT_STEP) });
    }
    fields.push(
      { key: "run_harness", label: "Harness", value: fmt.text(`${run.harnessId} ${run.harnessVersion}`) },
      { key: "run_model", label: "Model configuration", value: fmt.text(run.modelConfigId) }
    );
    if (figuresKnown) {
      fields.push(
        { key: "run_steps", label: "Steps", value: fmt.number(run.steps) },
        { key: "run_tool_calls", label: "Tool calls", value: fmt.number(run.toolCalls) },
        { key: "run_usage_in", label: "Tokens in", value: fmt.number(run.inputTokens) },
        { key: "run_usage_out", label: "Tokens out", value: fmt.number(run.outputTokens) },
        // Millionths of the provider's currency unit, as the record keeps them: no currency is stored with it.
        { key: "run_cost", label: "Cost (millionths of the provider's unit)", value: fmt.number(run.costMicro) },
        { key: "run_latency", label: "Time taken", value: fmt.number(run.latencyMs / 1000, "s") }
      );
    } else {
      fields.push({ key: "run_figures", label: "Steps, tokens, cost and time", value: fmt.text(RUN_FIGURES_NOT_RECORDED_WORDS) });
    }
    fields.push({ key: "run_started", label: "Started", value: fmt.datetime(run.startedAt, tz) });
    if (run.endedAt !== null) fields.push({ key: "run_ended", label: "Ended", value: fmt.datetime(run.endedAt, tz) });
    sections.push({ title: RUN_TITLE, fields });
  }

  // Where a stored result came from; only a completed investigation has one.
  if (inv.status === "completed") {
    const source = resultSource(run === null ? null : { status: effectiveRunStatus(run, nowMs), stop: run.stop });
    sections.push({
      title: "Source of the result",
      fields: [
        { key: "result_source", label: "Source", value: fmt.text(RESULT_SOURCE_WORDS[source]) },
        { key: "result_source_note", label: "What it means", value: fmt.text(RESULT_SOURCE_NOTES[source]) },
      ],
    });
  }

  // The limit is the organization's (the database counts it, and refuses a run at it); a spent one is said under Next. The figure is
  // advisory: it is read when the page loads, and the database decides again when Ask is sent.
  sections.push({
    title: "Run limit",
    fields: [
      {
        key: "run_cap",
        label: `Runs started in the last ${ASSISTANT_RUN_WINDOW_HOURS} hours`,
        value: fmt.text(`${history.startedLast24h} of ${ASSISTANT_RUN_CAP}`),
      },
    ],
  });

  return {
    title: RUN_TITLE,
    entity: {
      kind: OPERATION_ENTITY_KIND,
      id: inv.id,
      label: RUN_TITLE,
      href: investigationRunHref(inv.microgridId, inv.id),
    },
    links: [],
    // Asking, continuing and cancelling are the investigation's own actions, on its page (./investigation-model.ts).
    actions: [],
    body: { sections },
  };
}
