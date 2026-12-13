/**
 * Starting an investigation from the person's own session (#133 A2-13;
 * docs/investigation-evidence.md § 3, § 6, ADR-007 decision 2): create the
 * operation, capture the day through metering, run the deterministic
 * investigator on what was stored and write its result, each step through
 * the capability, so every step checks the gate, the person's access and the
 * database's own rules again.
 *
 * The steps run in one request here because the investigator is a pure
 * function and the capture is one read; each step still rebuilds everything
 * from the database (the capability keeps nothing between steps), so a step
 * that fails leaves a state a later step, in this or another process, can
 * continue from. Failures are recorded as the evidence document says:
 *
 *  - Metering refusing the person ends the operation `failed` with
 *    `access_refused` (the capture step records it); the answer is that
 *    ended investigation, not an error: the operation exists and says why.
 *  - The capture function's own `window_changed`, `evidence_too_large` and
 *    `evidence_budget_full` end it `failed` the same way.
 *  - A day that has not ended when it is read (`waiting`) stores nothing and
 *    leaves the operation running; nothing here waits for it.
 *  - A refused read is evidence like any other: it is stored, and the
 *    investigator answers from it (its `refusal` finding, § 7). One attempt
 *    is made; the person starts another for a day the source could not give.
 *  - Anything else a step refuses (a database fault, a result the database
 *    will not take, evidence that is not a stored snapshot) leaves the
 *    operation running and unchanged, as § 3 says of each, and is returned
 *    with the operation's id, so the person finds it in the list and
 *    continues it (`continueInvestigation`, below) or cancels it. Nothing
 *    here cancels on the person's behalf. If the person should never be left
 *    with a running investigation after a failed start, cancel it here
 *    instead and revisit.
 *
 * Continuing (#133 A2-15) picks a running investigation up where it stopped,
 * from what the database holds, not from what the failed request knew: with
 * no record stored it captures (a day that was waiting, or a capture that
 * failed), and with one it goes straight to the result, so it never makes a
 * second record when one exists. A refused read is a record, so it is not
 * read again: a source that refused is a finding (§ 7), and the person starts
 * another investigation for a day it should now give. If the capture
 * function ever accepts a new read after a refused one without a new
 * investigation, revisit.
 *
 * One continue after another never captures twice: once a record is stored
 * the next goes straight to the result, so the second and third records the
 * capture function allows (E4, `no_successful_read`) are not reached by
 * continuing in turn. Only two continues of one investigation at once could
 * reach them: both see no record and both capture, since the check and the
 * capture are two requests, not one transaction. The capture of a continue
 * therefore carries a key that is the investigation's own
 * (`continueAttemptKey`), so the capture function's repeated-key rule (E4),
 * decided under the operation's lock, gives the second the first's record
 * and the two make one. A start's capture keeps its random key: a start creates its investigation,
 * so nothing else holds it. If a continue is ever offered for an
 * investigation that already holds records of other keys and is meant to
 * capture again, this key must change with it.
 *
 * Starting for an assistant (#133 A3-7, ADR-009 decision 1): `stopAfterCapture`
 * makes a start stop once a record is stored, leaving the result to the
 * assisted step (`./assisted-step.ts`), which proposes one and has it written
 * through the same capability. The investigator's result is not written, and
 * the operation stays running for whoever takes it from there; it is never
 * the fallback of a stopped assistant run, which is a person's choice to
 * continue. The option changes nothing a start without it does.
 *
 * No clock, no database and no framework import of its own: it takes the
 * capability and runs the investigator, whose own purity test holds.
 */
import { createHash } from "node:crypto";
import { refusal } from "./errors";
import { investigate, InvalidEvidenceError, type EvidenceRecord } from "./investigator";
import {
  operationsFailure,
  type OperationsCapabilityContract,
  type OperationsFailure,
} from "./repository";
import type { Investigation, InvestigationEvidence } from "./types";

export type StartedInvestigation = {
  investigation: Investigation;
  /**
   * `completed`: a result was written. `failed`: the operation ended, with
   * the code on `investigation.failureCode`. `waiting`: the day had not
   * ended when it was read; the operation is running with nothing stored.
   */
  outcome: "completed" | "failed" | "waiting";
};

export type StartResult =
  | { ok: true; data: StartedInvestigation }
  | { ok: false; failure: OperationsFailure; investigationId: string | null };

const evidenceUnusable = (): OperationsFailure =>
  operationsFailure({
    status: 500,
    code: "operations_evidence_unusable",
    message: "What was captured could not be read back as site-day evidence. The investigation is unchanged.",
    reason: "calculation_failed",
  });

/**
 * What a start with `stopAfterCapture` answers where a start would have
 * written the result: the investigation as it stands, running with its
 * record stored. A start that ended or paused at the capture answers as a
 * start does (`failed`, `waiting`).
 */
export type CapturedInvestigation = { investigation: Investigation; outcome: "captured" };

export type CaptureStopResult = StartResult | { ok: true; data: CapturedInvestigation };

export type StartOptions = {
  /** Stop once a record is stored, without writing the investigator's result. */
  stopAfterCapture?: boolean;
};

export async function startInvestigation(
  operations: OperationsCapabilityContract,
  query: { microgrid_id: string; date: string }
): Promise<StartResult>;
export async function startInvestigation(
  operations: OperationsCapabilityContract,
  query: { microgrid_id: string; date: string },
  options: StartOptions
): Promise<CaptureStopResult>;
export async function startInvestigation(
  operations: OperationsCapabilityContract,
  query: { microgrid_id: string; date: string },
  options: StartOptions = {}
): Promise<CaptureStopResult> {
  const created = await operations.createInvestigation(query);
  if (!created.ok) return { ok: false, failure: created, investigationId: null };
  return captureStep(operations, created.data.id, undefined, options.stopAfterCapture === true);
}

/**
 * Continues a running investigation (#133 A2-15): what a start does after the
 * creation, from the investigation as the database holds it. An ended
 * investigation, or one the caller cannot read, is refused with no
 * investigation id (nothing was started or left running by this request);
 * every refusal after that carries the id.
 */
export async function continueInvestigation(
  operations: OperationsCapabilityContract,
  operationId: string
): Promise<StartResult> {
  const detail = await operations.getInvestigation(operationId);
  if (!detail.ok) return { ok: false, failure: detail, investigationId: null };
  const { investigation, evidence } = detail.data;
  if (investigation.status !== "running") {
    return { ok: false, failure: refusal("operation_not_running"), investigationId: null };
  }
  if (evidence.length === 0) {
    return captureAndFinish(operations, investigation.id, continueAttemptKey(investigation.id));
  }
  return resultFrom(operations, investigation.id, evidence);
}

/**
 * The attempt key of a continue's capture: a version 5 style uuid of the
 * investigation's id, so every continue of one investigation sends the same
 * key. A capture that stored nothing (a waiting day, a failure) leaves the
 * key unused, so a later continue with it reads again.
 */
export function continueAttemptKey(operationId: string): string {
  const h = createHash("sha256").update(`mgm.operation-continue:${operationId.toLowerCase()}`).digest("hex");
  const variant = ((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

/** The capture step, then the result from what it stored: a start's second half, and a continue's when nothing is stored. */
async function captureAndFinish(
  operations: OperationsCapabilityContract,
  id: string,
  attemptKey?: string
): Promise<StartResult> {
  // Without `stopAfterCapture` the step never answers `captured`.
  return (await captureStep(operations, id, attemptKey, false)) as StartResult;
}

/**
 * The capture step of a start or a continue, and what follows it: the
 * investigator's result from what was stored, or, with `stopAfterCapture`,
 * the investigation as it stands. The assisted step takes its capture here
 * too, with a continue's attempt key, so repeated or overlapping assisted
 * steps make one record, as continues do.
 */
export async function captureStep(
  operations: OperationsCapabilityContract,
  id: string,
  attemptKey: string | undefined,
  stopAfterCapture: boolean
): Promise<CaptureStopResult> {
  const stopped = (failure: OperationsFailure): StartResult => ({ ok: false, failure, investigationId: id });
  const captured = await operations.captureEvidence(id, attemptKey === undefined ? undefined : { attemptKey });
  if (!captured.ok) return stopped(captured);
  if (captured.data.disposition === "operation_failed") {
    return finished(operations, id, "failed");
  }
  if (captured.data.disposition === "waiting") {
    return finished(operations, id, "waiting");
  }

  // `stored` or `repeated`: at least one record now, read back through the
  // capability, which parses each snapshot through its schema (E7).
  const detail = await operations.getInvestigation(id);
  if (!detail.ok) return stopped(detail);
  if (stopAfterCapture) return { ok: true, data: { investigation: detail.data.investigation, outcome: "captured" } };
  return resultFrom(operations, id, detail.data.evidence);
}

/** The investigator on the stored records, and its result written. */
async function resultFrom(
  operations: OperationsCapabilityContract,
  id: string,
  stored: InvestigationEvidence[]
): Promise<StartResult> {
  const stopped = (failure: OperationsFailure): StartResult => ({ ok: false, failure, investigationId: id });
  const records: EvidenceRecord[] = [];
  for (const record of stored) {
    if (record.snapshot === null) return stopped(evidenceUnusable());
    records.push({ id: record.id, snapshot: record.snapshot });
  }
  let result;
  try {
    result = investigate(records);
  } catch (error) {
    // Evidence a result cannot rest on, or none at all: a defect in what was
    // stored, not the site's. The class is logged, never its message.
    if (error instanceof InvalidEvidenceError) return stopped(evidenceUnusable());
    throw error;
  }
  const written = await operations.writeResult(id, result);
  if (!written.ok) {
    // The result function refuses an ended operation, so another request
    // completed or cancelled it between this one's read and its write
    // (E3). It is not running, so the failure carries no id: an answer that
    // names the investigation says it is still running (the route's
    // wording), which is false here. If the function ever refuses a running
    // operation with this code, revisit.
    if (written.code === "operation_not_running") return { ok: false, failure: written, investigationId: null };
    return stopped(written);
  }
  return { ok: true, data: { investigation: written.data, outcome: "completed" } };
}

/** The operation as it stands after a step that ended or paused it. */
async function finished(
  operations: OperationsCapabilityContract,
  id: string,
  outcome: "failed" | "waiting"
): Promise<StartResult> {
  const detail = await operations.getInvestigation(id);
  if (!detail.ok) return { ok: false, failure: detail, investigationId: id };
  return { ok: true, data: { investigation: detail.data.investigation, outcome } };
}
