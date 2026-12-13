/**
 * repository.ts — persistence boundary for the operations plugin (#133 A2-11).
 *
 * The operations capability and its domain logic consume ONLY this interface.
 * The Supabase/PostgREST implementation lives in `infrastructure/`; an
 * import-boundary test fails the build if domain files import a database
 * client, server helper or framework module directly. Every write is one of
 * the database's write functions, called with the caller's own client
 * (docs/investigation-evidence.md E1): the tables take no direct write from
 * any API role, and nothing here uses the service role.
 */
import type {
  Operation,
  OperationAgentRun,
  OperationCaptureResult,
  OperationEvidence,
  OperationEvidenceOutcome,
  OperationFailureCode,
  OperationStatus,
  OperationWindowZone,
  UserRoleRecord,
} from "@/lib/types/domain";
import type { SiteDayEvidence } from "@/lib/metering/site-day-evidence";
import type {
  AssistantRun,
  AssistantRunFigures,
  AssistantRunHistory,
  AssistantRunIdentity,
  CaptureOutcome,
  Investigation,
  InvestigationDetail,
} from "./types";

export type OperationsScope = {
  organizationId: string;
  userId: string;
  roles: UserRoleRecord[];
};

export type OperationsResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 422 | 428 | 500 | 503;
      code: string;
      message: string;
      field?: string;
      reason?: string;
    };

export type OperationsFailure = Extract<OperationsResult<never>, { ok: false }>;

export function operationsFailure(error: Omit<OperationsFailure, "ok">): OperationsFailure {
  return { ok: false, ...error };
}

/**
 * A database error as the capability reads it. `details` is the refusal's
 * DETAIL, the code a write function raises with (PostgREST's `details`); the
 * capability maps by it, never by the HTTP status PostgREST put on the
 * answer, which turns SQLSTATE classes 53, 54 and 55 into server errors.
 */
export type RepositoryError = { code?: string; details?: string | null; message: string };

/** A write function's answer: its value, or the refusal it raised. */
export type RepositoryOutcome<T> =
  | { data: T; error: null }
  | { data: null; error: RepositoryError };

/**
 * An agent run's row as the page reads it: every closed column but the one
 * that names a person (`started_by`). The trace is `jsonb`, read only to find
 * why the run stopped (./assistant-run.ts) and never served.
 */
export type AgentRunRow = Omit<OperationAgentRun, "started_by" | "operation_id" | "microgrid_id" | "org_id">;

/** A capture's stored record without its content, for the step's checks. */
export type EvidenceSummary = Pick<OperationEvidence, "id" | "attempt_key" | "outcome" | "size">;

export interface OperationsRepository {
  /** Rejects when plugin state cannot be read; the capability answers 503, never 409. */
  isPluginEnabled(organizationId: string): Promise<boolean>;
  /**
   * The microgrid's organization, null when it is not visible to the caller
   * or does not exist. Throws when a read fails, so a failed read is not
   * mistaken for a microgrid the caller may not act on.
   */
  getMicrogridOrganization(microgridId: string): Promise<{ microgridId: string; orgId: string } | null>;
  /**
   * The microgrid's stored zone as stored (not validated); null when it has
   * none or is not found. Throws when the read fails, so a failed read is
   * not mistaken for a microgrid without a zone.
   */
  getMicrogridTimezone(microgridId: string): Promise<string | null>;
  /** Reads below go through the tables' own `FOR SELECT` policies; they throw when a read fails. */
  getOperation(operationId: string): Promise<Operation | null>;
  getEvidenceSummaries(operationId: string): Promise<EvidenceSummary[]>;
  /** The operation's evidence, oldest first, with its content. */
  getEvidence(operationId: string): Promise<OperationEvidence[]>;
  /** The microgrid's operations, newest first. */
  listOperations(microgridId: string, limit: number): Promise<Operation[]>;
  /**
   * The operation's agent run, null when it has none: the table's closed
   * columns, without `started_by` (the one personal datum the row holds).
   */
  getAgentRun(operationId: string): Promise<AgentRunRow | null>;
  /**
   * How many runs the organization started after `since` (an ISO timestamp),
   * whatever their status: what the reserve function's cap counts. Read
   * through the table's policy, which shows the caller the runs of the
   * microgrids they can access: all of an organization's, for a manager of it.
   */
  countAgentRunsSince(organizationId: string, since: string): Promise<number>;
  /** `fn_operation_create` */
  createOperation(input: {
    microgridId: string;
    windowDate: string;
    windowTz: string;
    windowZone: OperationWindowZone;
  }): Promise<RepositoryOutcome<Operation>>;
  /** `fn_operation_capture` */
  captureEvidence(input: {
    operationId: string;
    attemptKey: string;
    outcome: OperationEvidenceOutcome;
    content: SiteDayEvidence;
  }): Promise<RepositoryOutcome<OperationCaptureResult>>;
  /** `fn_operation_result` */
  recordResult(operationId: string, result: unknown): Promise<RepositoryOutcome<Operation>>;
  /** `fn_operation_agent_run_reserve` (the assistant's one run of an investigation, ADR-009 decision 6). */
  reserveAgentRun(input: { operationId: string } & AssistantRunIdentity): Promise<RepositoryOutcome<OperationAgentRun>>;
  /** `fn_operation_agent_run_finish` */
  finishAgentRun(input: { runId: string } & AssistantRunFigures): Promise<RepositoryOutcome<OperationAgentRun>>;
  /** `fn_operation_transition`: cancel, or fail with `access_refused` (the two it takes from a step). */
  transition(
    operationId: string,
    to: Extract<OperationStatus, "cancelled" | "failed">,
    failureCode: Extract<OperationFailureCode, "access_refused"> | null
  ): Promise<RepositoryOutcome<Operation>>;
}

export interface OperationsCapabilityContract {
  /**
   * Starts an investigation of one microgrid's finished local day. Query
   * `{ microgrid_id, date: "YYYY-MM-DD" }`. Resolves the window's zone as
   * `openSiteQuery` does, refuses a date that has not ended in it, and
   * creates the operation through `fn_operation_create`.
   */
  createInvestigation(query: unknown): Promise<OperationsResult<Investigation>>;
  /**
   * One capture step of an investigation: reads the day through metering's
   * `captureSiteDay` in the operation's window and stores the snapshot
   * through `fn_operation_capture` (evidence § 3, § 6, § 7). `attemptKey` is
   * the step's idempotency key (E4): a retry of one request passes the same
   * key and gets the stored record; omitted, the step makes a new attempt.
   */
  captureEvidence(
    operationId: string,
    options?: { attemptKey?: string }
  ): Promise<OperationsResult<CaptureOutcome>>;
  /** Completes the investigation with a `site-day-result/1` document, through `fn_operation_result`. */
  writeResult(operationId: string, result: unknown): Promise<OperationsResult<Investigation>>;
  /**
   * Reserves the assistant's one run of a running investigation, through
   * `fn_operation_agent_run_reserve`, before the first model call: the
   * database refuses a second run of the operation (`agent_run_exists`), a
   * run past the organization's 24-hour cap (`agent_run_cap_reached`) and an
   * investigation that is not running, in one lock (ADR-009 decision 6).
   */
  reserveAssistantRun(operationId: string, identity: AssistantRunIdentity): Promise<OperationsResult<AssistantRun>>;
  /**
   * Ends a reserved run with its figures, through
   * `fn_operation_agent_run_finish`. Not refused for a cancelled operation:
   * the run that was in flight is recorded as stopped by the cancel.
   */
  finishAssistantRun(runId: string, figures: AssistantRunFigures): Promise<OperationsResult<AssistantRun>>;
  /** Cancels a running investigation, through `fn_operation_transition`. */
  cancelInvestigation(operationId: string): Promise<OperationsResult<Investigation>>;
  /** One investigation with its evidence and result. */
  getInvestigation(operationId: string): Promise<OperationsResult<InvestigationDetail>>;
  /**
   * The assistant's run of an investigation, if it has one, and the count of
   * runs its organization started in the last 24 hours, for the page that
   * shows them (#133 A3-10). A read: it asks no plugin gate, so the history
   * stays readable while the plugin is off, as the investigation is.
   */
  getAssistantRunHistory(operationId: string): Promise<OperationsResult<AssistantRunHistory>>;
  /** A microgrid's investigations, newest first (`limit` 1 to 200, 50 by default). */
  listInvestigations(
    microgridId: string,
    options?: { limit?: number }
  ): Promise<OperationsResult<Investigation[]>>;
}

/**
 * What `composeOperationsReader` hands out: the read steps of the
 * capability and nothing else, so a caller that reads while the plugin is off
 * (evidence § 10) holds no method that writes. A type of the capability's own
 * members, so a read step's signature has one home; the object it is given is
 * built from those two methods alone (compose.ts), so a cast cannot reach a
 * write either. If a write step is ever added to this union, revisit
 * `composeOperationsReader`, which asks no gate.
 */
export type OperationsReaderContract = Pick<
  OperationsCapabilityContract,
  "getInvestigation" | "listInvestigations" | "getAssistantRunHistory"
>;
