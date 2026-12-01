/**
 * What the operations capability answers for a refusal of the database's
 * write functions and for the gate (docs/investigation-evidence.md § 3, § 6).
 *
 * The write functions raise with DETAIL the code (20261126190000 to
 * 20261126210000, the refusal tables in their headers). PostgREST returns it
 * as the error's `details`, and puts its own HTTP status on the answer: 503
 * for SQLSTATE class 53 (`evidence_budget_full`), 500 for 54
 * (`result_too_large`) and for most of class 55 (`operations_disabled`,
 * `operation_not_running`, ...). Those are refusals of a request by a healthy
 * database, so the capability maps by the DETAIL and never by that status or
 * the SQLSTATE class alone: each known code gets a typed answer here, and an
 * unknown DETAIL in those classes is a refusal too (`operations_refused`),
 * not a fault. Only an error with no DETAIL, or one a code below names as a
 * database condition, is `operations_unavailable`.
 *
 * Pure: no clock, no database, no server-only import.
 */
import { operationsFailure, type OperationsFailure, type RepositoryError } from "./repository";

export const OPERATIONS_PLUGIN_DISPLAY_NAME = "Investigations";

/**
 * The gate's copy for a disabled operations plugin (DISABLED_MESSAGES in
 * src/lib/runtime/disabled-messages.ts): compose-fail-closed.test.ts compares the
 * composer's refusal with the gate's, so change both together.
 */
export const OPERATIONS_DISABLED_MESSAGE =
  "Investigations are turned off for this organization. An organization manager turns them on in Settings → Plugins; stored investigations are preserved.";

export const OPERATIONS_GATE_UNAVAILABLE_MESSAGE =
  "Could not verify whether Investigations is enabled. Retry the request.";

export function operationsDisabled(): OperationsFailure {
  return operationsFailure({
    status: 409,
    code: "operations_disabled",
    message: OPERATIONS_DISABLED_MESSAGE,
  });
}

export function operationsGateUnavailable(): OperationsFailure {
  return operationsFailure({
    status: 503,
    code: "operations_gate_unavailable",
    message: OPERATIONS_GATE_UNAVAILABLE_MESSAGE,
  });
}

type Refusal = { status: OperationsFailure["status"]; message: string; reason?: string };

/**
 * Every DETAIL code the write functions raise with, by its meaning. The
 * `code` of the answer is the DETAIL itself, so a caller that reads the
 * database's own codes (evidence § 3, § 6) reads the same ones here. If a
 * migration adds a code, add it here: error-codes.test.ts-style coverage in
 * errors.test.ts walks the codes the migrations raise and fails while one is
 * missing.
 */
const REFUSALS: Readonly<Record<string, Refusal>> = {
  operations_unauthenticated: { status: 401, message: "Authentication required." },
  operation_request_invalid: {
    status: 400,
    message: "The request is missing a value the investigation step needs.",
    reason: "request_invalid",
  },
  operations_forbidden: { status: 403, message: "No such investigation, or not authorized to act on it." },
  operations_disabled: { status: 409, message: OPERATIONS_DISABLED_MESSAGE },
  operation_not_running: {
    status: 409,
    message: "The investigation has ended, so it takes no further evidence, result or cancellation.",
  },
  operation_read_captured: {
    status: 409,
    message: "The investigation already holds its successful read; write its result or cancel it.",
  },
  operation_capture_limit: {
    status: 409,
    message: "The investigation already holds its three records; cancel it and start a new one.",
  },
  // MGM's defect: the step built the snapshot, so a database that refuses its
  // shape found a defect in MGM (evidence E7). The operation stays running.
  evidence_shape_invalid: {
    status: 500,
    message: "The captured evidence did not have the form the database stores. The investigation is unchanged.",
    reason: "calculation_failed",
  },
  window_zone_stale: {
    status: 409,
    message: "The microgrid's time zone changed while the investigation was being started. Try again.",
    reason: "window_zone_stale",
  },
  // The zone passed validateTimezone but not the database's tzdata: MGM's
  // defect, reported as internal_error, not a reason (evidence § 6).
  window_zone_unrecognised: {
    status: 500,
    message: "The database does not know this microgrid's time zone.",
    reason: "internal_error",
  },
  window_not_closed: {
    status: 422,
    message: "That day has not ended in the microgrid's time zone. Investigate a finished day.",
    reason: "window_not_closed",
  },
  window_too_early: {
    status: 422,
    message: "Investigations start from 1 January 2000.",
    reason: "window_too_early",
  },
  operation_running_limit: {
    status: 409,
    message: "This microgrid already has 10 running investigations. Cancel or finish one first.",
  },
  result_evidence_missing: {
    status: 409,
    message: "The investigation holds no evidence yet, so there is nothing for a result to rest on.",
  },
  // Within the result's caps this is MGM's defect, not the site's (evidence
  // O3): the investigation stays running and can be cancelled or written
  // again once the defect is fixed. A refusal of the request, not a fault of
  // the database, so 422.
  result_too_large: {
    status: 422,
    message: "The result is larger than a result may be. The investigation is unchanged.",
  },
  result_shape_invalid: {
    status: 422,
    message: "The result does not have the form of a site-day-result/1 document. The investigation is unchanged.",
  },
  result_citation_invalid: {
    status: 422,
    message: "The result cites evidence this investigation does not hold. The investigation is unchanged.",
  },
  // The assistant's run record (20261130120000, ADR-009 decision 6). The
  // database holds each assisted run to one per investigation and to a cap
  // per organization per day; a stop never writes a failure code, so these
  // are refusals of the step, with the investigation unchanged.
  agent_run_exists: {
    status: 409,
    message:
      "The assistant has already had its one run on this investigation. Continue it to store the standard result, or cancel it.",
  },
  agent_run_cap_reached: {
    status: 409,
    message:
      "This organization has reached its limit of assisted runs for the day. Continue the investigation to store the standard result, or ask the assistant again later, on a new investigation.",
  },
  agent_run_not_running: {
    status: 409,
    message: "The assistant's run has already ended, so its record is not changed again.",
  },
  // The shared evidence allowance is full (evidence § 8, Q5). It clears as
  // retention deletes, so the person retries later or cancels.
  evidence_budget_full: {
    status: 409,
    message:
      "The evidence allowance shared by every organization's investigations is full. Write the result again later, or cancel the investigation.",
  },
};

/** Names a check after the code: `result_shape_invalid: outcome_limited`. */
const CHECK_RE = /^[a-z][a-z0-9_]{0,47}$/;
const CHECKED_CODES: ReadonlySet<string> = new Set([
  "evidence_shape_invalid",
  "result_shape_invalid",
  "result_citation_invalid",
]);

/** The codes this module maps, for the migration-coverage test. */
export const MAPPED_REFUSAL_CODES: readonly string[] = Object.keys(REFUSALS);

function detailOf(error: RepositoryError): string | null {
  if (error.details && /^[a-z][a-z0-9_]{2,63}$/.test(error.details)) return error.details;
  // A message starts with its code (the migrations' convention), the only
  // trace when a layer between drops DETAIL. Read only a code this module
  // knows, so free text is never taken for one.
  const match = /^([a-z][a-z0-9_]{2,63}):/.exec(error.message);
  return match && Object.hasOwn(REFUSALS, match[1]) ? match[1] : null;
}

/**
 * The typed answer for one of the codes above, as a step gives it when it
 * checks what the database would check (the capture function's state
 * checks, the creation date). `message` is the database's message, from which
 * a shape or citation refusal takes the name of its failed check.
 */
export function refusal(detail: string, message?: string): OperationsFailure {
  const known = Object.hasOwn(REFUSALS, detail) ? REFUSALS[detail] : undefined;
  if (!known) throw new Error(`Unknown operations refusal "${detail}"`);
  // The shape and citation refusals name the failed check after the code;
  // it is one lowercase word, so it is safe to return as the reason.
  const check = CHECKED_CODES.has(detail) && message ? /^[a-z_]+: ([a-z0-9_]+)$/.exec(message)?.[1] : undefined;
  const reason = check && CHECK_RE.test(check) ? check : known.reason;
  return operationsFailure({
    status: known.status,
    code: detail,
    message: known.message,
    ...(reason ? { reason } : {}),
  });
}

/**
 * A database error as a typed answer. Called for the error a write function
 * raised; a read that failed is `unavailable` (operationsUnavailable).
 */
export function fromDatabaseRefusal(error: RepositoryError): OperationsFailure {
  const detail = detailOf(error);
  if (detail && Object.hasOwn(REFUSALS, detail)) return refusal(detail, error.message);
  const sqlstate = error.code ?? "";
  // The lock the write functions wait on for 15 seconds (lock_timeout):
  // another step holds the operation. Nothing was written; retry.
  if (sqlstate === "55P03") {
    return operationsFailure({
      status: 409,
      code: "operation_busy",
      message: "Another step is changing this investigation. Try again in a moment.",
    });
  }
  // A DETAIL this module does not know, from the classes the write functions
  // refuse in (22 invalid input, 53 and 54 limits, 55 state): a refusal a
  // newer migration added, not a fault, so it is not an outage.
  const refusedClass = /^(22|53|54|55)/.exec(sqlstate)?.[1];
  if (refusedClass && error.details && /^[a-z][a-z0-9_]{2,63}$/.test(error.details)) {
    return operationsFailure({
      status: refusedClass === "22" ? 422 : 409,
      code: "operations_refused",
      message: "The database refused the request. The investigation is unchanged.",
      reason: error.details,
    });
  }
  return operationsUnavailable(error);
}

/** The database could not answer: a read that failed, or an error with no refusal code. */
export function operationsUnavailable(error?: RepositoryError): OperationsFailure {
  const sqlstate = error?.code ?? "";
  // No code at all is a request that never completed (the network, a
  // timeout); classes 08, 53, 57 and 58 are connection, resource and
  // operator conditions. All are worth retrying: 503. Any other is a fault
  // the caller cannot fix: 500.
  const transient = sqlstate === "" || /^(08|53|57|58)/.test(sqlstate);
  return operationsFailure({
    status: transient ? 503 : 500,
    code: "operations_unavailable",
    message: "The investigation could not be read or written right now. Retry the request.",
  });
}
