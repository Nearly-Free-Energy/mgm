import "server-only";

/**
 * Examples of the `operations.investigation-run` view, so every GUI can be
 * tested against it: no run yet (with room under the cap, with the cap spent,
 * and with the assistant off), a run in progress, a run in flight on an
 * investigation that has ended, one whose reservation is stale and reads as
 * expired, a completed run with the result it proposed, and the runs that
 * stopped: at a limit, in an error, and by the investigation ending, the last
 * with the standard result of a Continue from another tab. Built at import the
 * way the loader builds them, with a fixed clock and the figures of the
 * scripted double (three steps, two tool calls, no tokens, no cost).
 */
import type { ModelOf } from "@/lib/gui/contract";
import { createFmt } from "@/lib/gui/fmt";
import type { LoadedModel } from "@/lib/gui/surface";
import { ASSISTANT_RUN_CAP } from "../assistant-run";
import type { AssistantRunHistory, AssistantRunRecord } from "../types";
import { ANSWERED_RESULT, EXAMPLE_NOW, IDS, hostFields, investigation } from "./examples";
import { buildInvestigationRunModel } from "./investigation-run-model";
import { INVESTIGATION_RUN_VIEW } from "./names";

const fmt = createFmt({ locale: "en-GB" });
const nowMs = EXAMPLE_NOW.getTime();
const ended = { endedAt: "2026-11-21T08:30:09Z" } as const;

/** A run as the reader returns it: the scripted double's own tokens and figures. */
export const run = (n: number, over: Partial<AssistantRunRecord> = {}): AssistantRunRecord => ({
  id: `00000000-0000-4000-8000-0000000000f${n}`,
  status: "completed",
  harnessId: "scripted",
  harnessVersion: "1",
  modelConfigId: "scripted-echo",
  steps: 3,
  toolCalls: 2,
  inputTokens: 0,
  outputTokens: 0,
  costMicro: 0,
  latencyMs: 1_840,
  startedAt: "2026-11-21T08:30:05Z",
  endedAt: "2026-11-21T08:30:07Z",
  stop: null,
  ...over,
});

const history = (investigationRow: AssistantRunHistory["investigation"], runRow: AssistantRunRecord | null, startedLast24h = 4): AssistantRunHistory => ({
  investigation: investigationRow,
  run: runRow,
  startedLast24h,
});

const build = (h: AssistantRunHistory, at = nowMs, assistant = true) =>
  buildInvestigationRunModel({ history: h, assistant, nowMs: at, fmt });

/** The models as the loader returns them, before the host fills its fields. */
export const INVESTIGATION_RUN_LOADED_EXAMPLES: readonly LoadedModel<"record">[] = [
  // No run yet, room under the cap.
  build(history(investigation(0, { status: "running" }), null)),
  // No run yet, and the organization's cap spent.
  build(history(investigation(1, { status: "running" }), null, ASSISTANT_RUN_CAP)),
  // In progress.
  build(history(investigation(2, { status: "running" }), run(2, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(nowMs - 2 * 60_000).toISOString() }), 5)),
  // A reservation that never ended, stale at the clock: expired.
  build(history(investigation(3, { status: "running" }), run(3, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: "2026-11-25T05:00:00Z" }), 6)),
  // Completed: the assistant's proposal stored.
  build(history(investigation(4, { status: "completed", result: ANSWERED_RESULT(IDS.ev(4)), resultSize: 300, ...ended }), run(4), 7)),
  // Stopped at a limit: the investigation is left running for Continue.
  build(history(investigation(5, { status: "running" }), run(5, { status: "stopped_budget", steps: 12, toolCalls: 3, stop: "budget_model_calls" }), 8)),
  // An error: the harness failed.
  build(history(investigation(6, { status: "running" }), run(6, { status: "error", steps: 1, toolCalls: 0, stop: "adapter_failed" }), 9)),
  // The investigation ended while the run was in flight; another tab's Continue stored the standard result.
  build(history(investigation(7, { status: "completed", result: ANSWERED_RESULT(IDS.ev(7)), resultSize: 300, ...ended }), run(7, { status: "stopped_cancel", steps: 2, toolCalls: 1, stop: "gate_denied" }), 10)),
  // A completed result stored by Continue, no run.
  build(history(investigation(8, { status: "completed", result: ANSWERED_RESULT(IDS.ev(8)), resultSize: 300, ...ended }), null, 0)),
  // Cancelled with no run.
  build(history(investigation(9, { status: "cancelled", ...ended }), null, 0)),
  // No run yet with the assistant off: the page does not tell a person to ask it.
  build(history(investigation(10, { status: "running" }), null), nowMs, false),
  // A run still in flight on an investigation another tab's Continue already completed.
  build(
    history(
      investigation(11, { status: "completed", result: ANSWERED_RESULT(IDS.ev(11)), resultSize: 300, ...ended }),
      run(11, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: new Date(nowMs - 2 * 60_000).toISOString() }),
      11
    )
  ),
  // The same, a stale reservation: expired, the source of the stored result not known.
  build(
    history(
      investigation(12, { status: "completed", result: ANSWERED_RESULT(IDS.ev(12)), resultSize: 300, ...ended }),
      run(12, { status: "running", steps: 0, toolCalls: 0, latencyMs: 0, endedAt: null, startedAt: "2026-11-25T05:00:00Z" }),
      12
    )
  ),
  // An error on a completed investigation, whose trace ends at the proposal: whether it was stored is not known.
  build(history(investigation(13, { status: "completed", result: ANSWERED_RESULT(IDS.ev(13)), resultSize: 300, ...ended }), run(13, { status: "error", stop: "proposal_not_stored" }), 13)),
];

function asReceived(loaded: LoadedModel<"record">, disabled = false): ModelOf<"record"> {
  return {
    ...loaded,
    ...hostFields(INVESTIGATION_RUN_VIEW, "record", loaded, disabled),
    actions: [],
    entity: loaded.entity,
  };
}

export const INVESTIGATION_RUN_EXAMPLES: readonly ModelOf<"record">[] = [
  ...INVESTIGATION_RUN_LOADED_EXAMPLES.map((loaded) => asReceived(loaded)),
  // A stored run read while the plugin is off, under the gate's notice.
  asReceived(INVESTIGATION_RUN_LOADED_EXAMPLES[5], true),
];
