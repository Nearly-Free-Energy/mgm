/**
 * The assisted step (#133 A3-7, ADR-009 decisions 1, 3 and 6): one run of the
 * assistant harness over a running investigation, from the person's own
 * session, and the write of what it proposes.
 *
 * What a step does, each part through the capability so that the gate, the
 * person's access and the database's own rules apply again:
 *
 *  1. Loads the investigation and refuses one that is not running, as a
 *     continue does. Nothing is read, captured or sent before that.
 *  2. Asks the injected gate once before anything is captured (step 0), so a
 *     step that is refused spends nothing, then captures the day if no record
 *     is stored, with the continue attempt key (`continueAttemptKey`):
 *     repeated or overlapping steps make one record, as continues do.
 *  3. Reserves the assistant's one run of the investigation in the database
 *     (`reserveAssistantRun`, ADR-009 decision 6) before the first model
 *     call: the database refuses a second run of the operation (two tabs, a
 *     second click) and one past the organization's cap, in one lock, before
 *     anything is spent. Whatever happens next, the run is ended with its
 *     figures and a closed trace (`finishAssistantRun`), so the record exists
 *     for a success, a limit, a cancel, a refusal and a harness that threw.
 *     Once the harness has returned, its figures and trace are in the record
 *     on every path, a throw of this module's own included; a harness that
 *     threw itself leaves none to record, and the run ends as an error with
 *     zero figures.
 *  4. Runs the injected harness on the operation's own microgrid and id,
 *     chosen here and never by a model. The gate is asked again before every
 *     model call, and the operation is read again each time, so a Cancel
 *     stops the next call. The harness's reads go through its own `ReadPort`:
 *     this module reads no evidence for it and hands it none.
 *  5. Asks the gate once more and reads the operation's state again
 *     immediately before the write (a call in flight when consent is
 *     withdrawn finishes, but its proposal is not stored), and writes the proposal through `writeResult`, which checks its shape and
 *     that each citation resolves in the operation's own evidence.
 *
 * Any stop leaves the operation running (ADR-009 decision 1): a limit, an
 * abort, a gate that says no, a provider or port that failed, a tool or read
 * that was refused, a proposal the schema or the database refuses. There is
 * no new failure code and no fallback to the deterministic investigator; the
 * answer says why it stopped and the operation's own state, so the person
 * continues it (which stores the deterministic result) or cancels it. What the
 * database vouches for is form and citations, not correctness: a well-formed
 * proposal of the wrong category that cites a real item is stored, and the
 * result is written once (ADR-009 decision 1).
 *
 * The step's state lives in the database and nowhere else. It is one request
 * of the person's session: no worker, no queue, no state that survives it.
 *
 * Pure apart from the injected capability, harness and gate: no clock of its
 * own, no database and no framework import (import-boundary test).
 */
import type { Budgets, Usage } from "@/lib/assistant/harness/budgets";
import type { GateCheck, Harness, StopReason } from "@/lib/assistant/harness/ports";
import type { TraceEvent } from "@/lib/assistant/harness/trace";
import { refusal } from "./errors";
import { operationsFailure, type OperationsCapabilityContract, type OperationsFailure } from "./repository";
import { captureStep, continueAttemptKey } from "./start";
import type { AssistantRunFigures, AssistantRunIdentity, Investigation } from "./types";

export type AssistedStepDeps = {
  /** The person's own capability, composed for this request. */
  operations: OperationsCapabilityContract;
  /** What the run record names as who ran: the harness, its version and the model configuration. */
  identity: AssistantRunIdentity;
  /**
   * The microgrid the request's path names. The investigation must belong to
   * it (404 `operations_not_found` otherwise, as continue answers): an
   * investigation is never reachable under another microgrid's path. Omitted
   * by a caller that has no path to check.
   */
  microgridId?: string;
  /** Whatever answers the run's model and reads: the scripted double, today. */
  harness: Harness;
  budgets: Budgets;
  /**
   * Asked at step 0 and before every model call. It asks the assistant
   * plugin's gate for the organization with `access: "write"` and reads the
   * person's access again (`assist-gate.ts`): a request's own context froze
   * both when it began, so a check that reused it would not see a plugin
   * turned off or a role removed partway. A throw counts as `deny`.
   */
  gate: GateCheck;
  signal?: AbortSignal;
  /** Milliseconds since any fixed point; passed to the harness for its wall clock. */
  now?: () => number;
};

/** Why a step that did not finish stopped: the harness's reasons, and a proposal the database refused. */
export type AssistedStepStopReason = StopReason | "proposal_refused";

/**
 * What the run reported. `recorded` is whether the database holds the run's
 * end: false when `finishAssistantRun` was refused (the plugin turned off
 * during the run, say), in which case the reservation expires by itself
 * (migration 20261130120000, item 6) and still counts toward the cap.
 */
export type AssistedStepRun = { usage: Usage; trace: readonly TraceEvent[]; recorded: boolean };

export type AssistedStepResult =
  | {
      ok: true;
      data:
        /** The proposal was written; the investigation is completed. */
        | { outcome: "completed"; investigation: Investigation; run: AssistedStepRun }
        /** The capture ended the investigation (`failed`) or found the day not over (`waiting`). */
        | { outcome: "failed" | "waiting"; investigation: Investigation }
        /**
         * The step stopped and the investigation is as the database holds it
         * (running, or cancelled if that is why). `refusal` is the database's
         * own code when it refused the proposal.
         */
        | {
            outcome: "stopped";
            reason: AssistedStepStopReason;
            refusal: string | null;
            investigation: Investigation;
            run: AssistedStepRun;
          };
    }
  | { ok: false; failure: OperationsFailure; investigationId: string | null };

/** The codes with which the database refuses a proposal it holds against its own rules. */
const PROPOSAL_REFUSALS: readonly string[] = ["result_shape_invalid", "result_citation_invalid", "result_too_large"];

/**
 * The refusal of a step whose gate said no before anything was captured.
 * Fixed text, not the gate's: the gate answers allow or deny only. The
 * entry point that asks the gate for its codes (`assisted-compose.ts`)
 * answers with those first.
 */
export function assistantStepRefused(): OperationsFailure {
  return operationsFailure({
    status: 409,
    code: "operations_assistant_unavailable",
    message:
      "The assistant cannot take this step now: it is turned off for this organization, or you no longer have access. The investigation is unchanged; continue or cancel it.",
    reason: "assistant_unavailable",
  });
}

const notRunning = (): AssistedStepResult => ({ ok: false, failure: refusal("operation_not_running"), investigationId: null });

const notFound = (): AssistedStepResult => ({
  ok: false,
  failure: operationsFailure({ status: 404, code: "operations_not_found", message: "No such investigation." }),
  investigationId: null,
});

/**
 * The run record's bounds (migration 20261130120000, item 9). A figure past
 * its bound is not refused by the database: the run is recorded as `error`
 * with the figure cut, so a run that did succeed would be recorded as a
 * failure. The step cuts each figure to its bound itself, so what the record
 * says is the run's own outcome. If the table's bounds change, change these.
 */
const RUN_BOUNDS = { steps: 12, toolCalls: 8, tokens: 1_000_000_000, costMicro: 1_000_000_000, latencyMs: 300_000 } as const;
/**
 * The stored trace's size bound, in bytes of the text Postgres prints for the
 * jsonb value (`octet_length(_trace::text)`, the migration's item 7, whose own
 * bound is 16384). That text is longer than compact JSON: jsonb puts a space
 * after every `:` and `,`. The 384 bytes between this bound and the
 * migration's leave room for what the printing differs in beyond that (a
 * number's form), so a trace this measures as fitting is not refused.
 */
const TRACE_MAX_BYTES = 16_000;

/** A figure rounded and held between zero and its bound; a figure that is not a number is zero, one past any number is the bound. */
const cut = (value: number, max: number): number => (Number.isNaN(value) ? 0 : Math.min(max, Math.max(0, Math.round(value))));

/** Millionths in one unit of the provider's currency: the run record's cost is kept in them (`cost_micro`). */
const MICRO_PER_UNIT = 1_000_000;

/** The text Postgres prints for a jsonb value: JSON with `": "` and `", "` separators. */
function jsonbText(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(", ")}]`;
  if (value !== null && typeof value === "object") {
    const members = Object.entries(value).filter(([, member]) => member !== undefined);
    return `{${members.map(([key, member]) => `${JSON.stringify(key)}: ${jsonbText(member)}`).join(", ")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The size the database measures a trace by, in bytes. If Postgres's jsonb
 * output changes its separators, or the migration measures another form,
 * revisit this and the test that compares it with the database.
 */
export const traceStoredBytes = (trace: readonly TraceEvent[]): number => new TextEncoder().encode(jsonbText(trace)).length;

/**
 * The trace as the run record stores it: whole when it fits, otherwise with
 * the evidence pointers of its tool calls left out (the one part that grows
 * with the investigation: a result's citations), so a large result does not
 * turn a completed run into an `error` record. The kinds, steps and tool ids
 * stay.
 */
export function fitTrace(trace: readonly TraceEvent[]): readonly TraceEvent[] {
  if (traceStoredBytes(trace) <= TRACE_MAX_BYTES) return trace;
  return trace.map((event) => (event.kind === "tool_call" ? { ...event, evidence: [] } : event));
}

/** How a reserved run ended, as the run record says it. */
type Ending = { status: AssistantRunFigures["status"]; usage?: Usage; trace?: readonly TraceEvent[] };

/** The status a stop is recorded under: a limit is `stopped_budget`, a cancel `stopped_cancel`, the rest `error`. */
function stopStatus(reason: AssistedStepStopReason, ended: boolean): AssistantRunFigures["status"] {
  if (ended) return "stopped_cancel";
  return reason.startsWith("budget_") ? "stopped_budget" : "error";
}

export async function runAssistedStep(deps: AssistedStepDeps, operationId: string): Promise<AssistedStepResult> {
  const { operations } = deps;
  const detail = await operations.getInvestigation(operationId);
  if (!detail.ok) return { ok: false, failure: detail, investigationId: null };
  const { investigation } = detail.data;
  if (deps.microgridId !== undefined && investigation.microgridId !== deps.microgridId.toLowerCase()) return notFound();
  if (investigation.status !== "running") return notRunning();
  const id = investigation.id;
  const stopped = (failure: OperationsFailure): AssistedStepResult => ({ ok: false, failure, investigationId: id });
  const signal = deps.signal ?? new AbortController().signal;

  // A check that throws denies, as the runner reads it.
  const asked = async (step: number): Promise<boolean> => {
    try {
      return (await deps.gate(step, signal)) === "allow";
    } catch {
      return false;
    }
  };

  if (!(await asked(0))) return stopped(assistantStepRefused());

  if (detail.data.evidence.length === 0) {
    const captured = await captureStep(operations, id, continueAttemptKey(id), true);
    if (!captured.ok) return captured;
    if (captured.data.outcome === "failed" || captured.data.outcome === "waiting") {
      return { ok: true, data: { outcome: captured.data.outcome, investigation: captured.data.investigation } };
    }
  }

  // The run is reserved after the capture (a day that was refused, or is not
  // over, spends no run) and before the first model call. The database's
  // answers stand as they are: a second run of the investigation, the cap, or
  // an investigation that ended in between.
  const reserved = await operations.reserveAssistantRun(id, deps.identity);
  if (!reserved.ok) {
    return reserved.code === "operation_not_running" ? { ok: false, failure: reserved, investigationId: null } : stopped(reserved);
  }
  const runId = reserved.data.id;
  const clock = deps.now ?? Date.now;
  const startedAt = clock();

  // How the run ends if the step throws. Until the harness returns it is an
  // error with no figures; from then on it carries the harness's own usage
  // and trace (`runReserved` sets it), so a throw after the harness returned
  // (a read of the investigation, the write of the proposal) still records
  // what the run spent and did.
  let ending: Ending = { status: "error" };
  let produced: AssistedStepResult;
  try {
    ({ result: produced, ending } = await runReserved());
  } catch (error) {
    // Whatever threw leaves the run recorded as an error, and is not hidden.
    await finish(ending);
    throw error;
  }
  const recorded = await finish(ending);
  if (produced.ok && "run" in produced.data) produced.data.run.recorded = recorded;
  return produced;

  /** Ends the run with its figures. Never throws: a refused end leaves the reservation to expire. */
  async function finish(end: Ending): Promise<boolean> {
    const usage = end.usage ?? { modelCalls: 0, toolCalls: 0, tokens: 0, cost: 0 };
    try {
      const done = await operations.finishAssistantRun(runId, {
        status: end.status,
        steps: cut(usage.modelCalls, RUN_BOUNDS.steps),
        toolCalls: cut(usage.toolCalls, RUN_BOUNDS.toolCalls),
        // The runner counts one token figure, `tokens`, and an adapter that reports its output tokens apart (A3-12) adds them
        // as `outputTokens`, a part of it: the record keeps the input as the rest. The double reports none, so both are zero.
        // If `Usage` comes to carry cache tokens apart, they are input here until the record has columns for them.
        inputTokens: cut(usage.tokens - (usage.outputTokens ?? 0), RUN_BOUNDS.tokens),
        outputTokens: cut(usage.outputTokens ?? 0, RUN_BOUNDS.tokens),
        // The runner's cost is a plain amount in the provider's unit
        // (`Budgets.cost`); the record keeps millionths of it, so 0.37 is
        // stored as 370000. Zero for the double. If the harness's cost
        // changes its unit, change this with it (A3-12).
        costMicro: cut(usage.cost * MICRO_PER_UNIT, RUN_BOUNDS.costMicro),
        latencyMs: cut(clock() - startedAt, RUN_BOUNDS.latencyMs),
        trace: end.trace ? fitTrace(end.trace) : [],
      });
      return done.ok;
    } catch {
      return false;
    }
  }

  async function runReserved(): Promise<{ result: AssistedStepResult; ending: Ending }> {
    // Before each model call: the caller's gate, then the operation's own state
    // (cooperative cancel: a call already in flight finishes, ADR-009 decision 6).
    const gate: GateCheck = async (step, callSignal) => {
      if ((await deps.gate(step, callSignal)) !== "allow") return "deny";
      const current = await operations.getInvestigation(id);
      return current.ok && current.data.investigation.status === "running" ? "allow" : "deny";
    };

    let outcome: Awaited<ReturnType<Harness["run"]>>;
    try {
      outcome = await deps.harness.run(
        { scope: { microgridId: investigation.microgridId, operationId: id } },
        { budgets: deps.budgets, signal, gate, ...(deps.now ? { now: deps.now } : {}) }
      );
    } catch (error) {
      // The runner turns a port's or a model's failure into a stop; what reaches
      // here is a misconfigured run (budgets, scope) or a defect. Nothing was
      // written. The class is logged, never its message.
      console.error("MGM assisted step failed", { name: error instanceof Error ? error.name : typeof error });
      return {
        result: stopped(
          operationsFailure({
            status: 500,
            code: "operations_assist_failed",
            message: "The assistant's step could not run. The investigation is unchanged.",
            reason: "internal_error",
          })
        ),
        ending: { status: "error" },
      };
    }
    const run = { usage: outcome.usage, trace: outcome.trace };
    ending = { status: "error", ...run };

    /** The investigation as the database holds it now, with why and how the step stopped. */
    const stoppedAnswer = async (reason: AssistedStepStopReason, code: string | null) => {
      const current = await operations.getInvestigation(id);
      if (!current.ok) return { result: stopped(current), ending: { status: "error" as const, ...run } };
      return {
        result: {
          ok: true as const,
          data: {
            outcome: "stopped" as const,
            reason,
            refusal: code,
            investigation: current.data.investigation,
            run: { ...run, recorded: false },
          },
        },
        // A cancel (or any other end) of the investigation while the run was in flight is the run's `stopped_cancel`.
        ending: { status: stopStatus(reason, current.data.investigation.status !== "running"), ...run },
      };
    };

    if (outcome.status === "stopped") return stoppedAnswer(outcome.reason, null);

    // The gate once more before the write, so consent withdrawn or access lost
    // during the last model call (which is allowed to finish) does not store a
    // proposal. The step number is the next model call's, which is not made.
    if (!(await asked(outcome.usage.modelCalls + 1))) return stoppedAnswer("gate_denied", null);

    // Immediately before the write: a cancel or another request that ended the
    // investigation while the model ran. The database refuses a result for an
    // ended one too (`operation_not_running`), so this saves a write, and is
    // not what makes a late proposal safe.
    const current = await operations.getInvestigation(id);
    if (!current.ok) return { result: stopped(current), ending: { status: "error" as const, ...run } };
    if (current.data.investigation.status !== "running") {
      return { result: notRunning(), ending: { status: "stopped_cancel" as const, ...run } };
    }

    // The caller's abort may arrive while the gate or the read above is pending,
    // after the harness has stopped observing it: an aborted step stores nothing.
    if (signal.aborted) return stoppedAnswer("aborted", null);

    const written = await operations.writeResult(id, outcome.proposal);
    if (!written.ok) {
      // Another request completed or cancelled it between the read and the
      // write; it is not running, so the answer carries no id (as a continue's).
      if (written.code === "operation_not_running") {
        return { result: { ok: false, failure: written, investigationId: null }, ending: { status: "stopped_cancel" as const, ...run } };
      }
      if (PROPOSAL_REFUSALS.includes(written.code)) return stoppedAnswer("proposal_refused", written.code);
      return { result: stopped(written), ending: { status: "error" as const, ...run } };
    }
    return {
      result: { ok: true, data: { outcome: "completed", investigation: written.data, run: { ...run, recorded: false } } },
      ending: { status: "completed" as const, ...run },
    };
  }
}
