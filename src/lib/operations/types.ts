/**
 * What the operations capability returns (docs/investigation-evidence.md § 3):
 * an investigation (the operation row, without the staff user ids it holds),
 * the evidence it captured and the answer of a capture step. Pure types: no
 * database, no clock.
 */
import type { SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import type {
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
