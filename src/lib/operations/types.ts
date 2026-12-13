/**
 * What the operations capability returns (docs/investigation-evidence.md § 3):
 * an investigation (the operation row, without the staff user ids it holds),
 * the evidence it captured and the answer of a capture step. Pure types: no
 * database, no clock.
 */
import type { StopReason } from "@/lib/assistant/harness/ports";
import type { SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import type {
  OperationAgentRunStatus,
  OperationEvidenceOutcome,
  OperationFailureCode,
  OperationStatus,
  OperationWindowZone,
} from "@/lib/types/domain";

/**
 * One investigation: an operation, the investigation of one microgrid's
 * finished day (evidence O1 to O4). `result` is the stored `site-day-result/1`
 * document of a completed investigation, as stored. The row's `created_by`
 * and `ended_by` stay in the database: no step needs them, and a person is
 * traced through them there (evidence § 2).
 */
export type Investigation = {
  id: string;
  microgridId: string;
  organizationId: string;
  windowDate: string;
  windowTz: string;
  windowZone: OperationWindowZone;
  status: OperationStatus;
  failureCode: OperationFailureCode | null;
  result: unknown;
  resultSize: number | null;
  createdAt: string;
  endedAt: string | null;
};

/**
 * One captured read (evidence E6). `snapshot` is the stored content parsed
 * through `siteDayEvidenceSchema`, or null when it does not parse: a stored
 * snapshot is `site-day-evidence/1` only once it has been (evidence E7), so
 * a reader that serves one as such, the investigation view and a model in
 * particular, serves `snapshot` and never the raw column. The capturer
 * stays in the database, as above.
 */
export type InvestigationEvidence = {
  id: string;
  attemptKey: string;
  schemaName: string;
  outcome: OperationEvidenceOutcome;
  size: number;
  capturedAt: string;
  snapshot: SiteDayEvidence | null;
};

export type InvestigationDetail = {
  investigation: Investigation;
  /** Oldest first. */
  evidence: InvestigationEvidence[];
};

/** An investigation's status after a step (the failure code only when `failed`). */
export type InvestigationState = {
  status: OperationStatus;
  failureCode: OperationFailureCode | null;
};

/**
 * What a capture step did (evidence O2, O4, E4):
 *  - `stored`: a record was stored; the investigation is `running`, or
 *    `failed` with `no_successful_read` when it was the third record without
 *    a read;
 *  - `repeated`: the attempt key had a stored record, returned as it was,
 *    whatever the investigation's state;
 *  - `operation_failed`: nothing was stored and the investigation ended
 *    `failed`: the capture function's own `window_changed`,
 *    `evidence_too_large` and `evidence_budget_full`, or `access_refused`
 *    when metering refused the person (O4). It is returned, not raised, as
 *    the database returns it, since a refusal would roll the status change
 *    back;
 *  - `waiting`: the day had not ended when the read did (`window_not_closed`,
 *    E4); nothing was stored or changed, and the step reads again later.
 */
export type CaptureOutcome =
  | {
      disposition: "stored" | "repeated";
      evidence: { id: string; outcome: OperationEvidenceOutcome; size: number };
      investigation: InvestigationState;
    }
  | { disposition: "operation_failed"; investigation: InvestigationState }
  | { disposition: "waiting"; investigation: InvestigationState };

/**
 * The record of one assisted run of an investigation, as the capability
 * answers a reservation or the end of one (migration 20261130120000; ADR-009
 * decision 6). Only what a step needs: the run's id, the operation it is on,
 * its status and its start. The starter, the figures and the trace stay in
 * the database; A3-10's view reads them there.
 */
export type AssistantRun = {
  id: string;
  operationId: string;
  status: OperationAgentRunStatus;
  startedAt: string;
};

/** Who ran the assistant: the three tokens the run record keeps (harness, its version, the model configuration). */
export type AssistantRunIdentity = { harnessId: string; harnessVersion: string; modelConfigId: string };

/**
 * What a run reports when it ends. The status is one a caller may write; the
 * database records anything out of bounds as `error` rather than refusing
 * it, so a figure of the wrong size never loses a run's cost or its place in
 * the cap (the migration's item 8).
 */
export type AssistantRunFigures = {
  status: Extract<OperationAgentRunStatus, "completed" | "stopped_budget" | "stopped_cancel" | "error">;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicro: number;
  latencyMs: number;
  /** Closed events only (src/lib/assistant/harness/trace.ts); the database checks its shape and size. */
  trace: unknown;
};

/**
 * What a run's own stop was, as the view says it: the harness's closed
 * reasons, and the one the harness does not know of, a proposal that was made
 * and not stored (`proposal_not_stored`: the database refused it, or the
 * investigation had ended, or the write failed). Read from the last event of
 * the run's closed trace (./assistant-run.ts); null for a run that stored its
 * result, one that is still running, and one whose trace holds no last event.
 */
export type AssistantRunStop = StopReason | "proposal_not_stored";

/**
 * One assisted run as the investigation page shows it (#133 A3-10): the run
 * record's closed columns and nothing that names a person. `started_by` is not
 * read, and the trace is read only to find `stop`. Every figure is a number the
 * run counted and every identity a token (migration 20261130120000, items 3
 * and 9); no prompt, model text or tool answer is stored to read.
 */
export type AssistantRunRecord = {
  id: string;
  status: OperationAgentRunStatus;
  harnessId: string;
  harnessVersion: string;
  modelConfigId: string;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Millionths of the provider's currency unit. */
  costMicro: number;
  latencyMs: number;
  startedAt: string;
  endedAt: string | null;
  stop: AssistantRunStop | null;
};

/**
 * An investigation (the operation row, as `Investigation` has it), its run if
 * any, and the organization's count of runs that
 * started in the last 24 hours (the table's own cap counts every one,
 * whatever its status). `cap` is not here: the database holds it and
 * ./assistant-run.ts mirrors it.
 */
export type AssistantRunHistory = {
  investigation: Investigation;
  run: AssistantRunRecord | null;
  startedLast24h: number;
};
