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
 *  3. Runs the injected harness on the operation's own microgrid and id,
 *     chosen here and never by a model. The gate is asked again before every
 *     model call, and the operation is read again each time, so a Cancel
 *     stops the next call. The harness's reads go through its own `ReadPort`:
 *     this module reads no evidence for it and hands it none.
 *  4. Asks the gate once more and reads the operation's state again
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
import type { Investigation } from "./types";

export type AssistedStepDeps = {
  /** The person's own capability, composed for this request. */
  operations: OperationsCapabilityContract;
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

export type AssistedStepRun = { usage: Usage; trace: readonly TraceEvent[] };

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

export async function runAssistedStep(deps: AssistedStepDeps, operationId: string): Promise<AssistedStepResult> {
  const { operations } = deps;
  const detail = await operations.getInvestigation(operationId);
  if (!detail.ok) return { ok: false, failure: detail, investigationId: null };
  const { investigation } = detail.data;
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
    return stopped(
      operationsFailure({
        status: 500,
        code: "operations_assist_failed",
        message: "The assistant's step could not run. The investigation is unchanged.",
        reason: "internal_error",
      })
    );
  }

  /** The investigation as the database holds it now, with why and how the step stopped. */
  const stoppedAnswer = async (reason: AssistedStepStopReason, code: string | null): Promise<AssistedStepResult> => {
    const current = await operations.getInvestigation(id);
    if (!current.ok) return stopped(current);
    return {
      ok: true,
      data: {
        outcome: "stopped",
        reason,
        refusal: code,
        investigation: current.data.investigation,
        run: { usage: outcome.usage, trace: outcome.trace },
      },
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
  if (!current.ok) return stopped(current);
  if (current.data.investigation.status !== "running") return notRunning();

  // The caller's abort may arrive while the gate or the read above is pending,
  // after the harness has stopped observing it: an aborted step stores nothing.
  if (signal.aborted) return stoppedAnswer("aborted", null);

  const written = await operations.writeResult(id, outcome.proposal);
  if (!written.ok) {
    // Another request completed or cancelled it between the read and the
    // write; it is not running, so the answer carries no id (as a continue's).
    if (written.code === "operation_not_running") return { ok: false, failure: written, investigationId: null };
    if (PROPOSAL_REFUSALS.includes(written.code)) return stoppedAnswer("proposal_refused", written.code);
    return stopped(written);
  }
  return {
    ok: true,
    data: { outcome: "completed", investigation: written.data, run: { usage: outcome.usage, trace: outcome.trace } },
  };
}
