/**
 * What the Monitoring capability answers for the gate and for a refusal of
 * the database's functions (20261209110000 header item 6).
 *
 * The functions raise with DETAIL the code. PostgREST returns it as the
 * error's `details` and puts its own HTTP status on the answer (500 for
 * SQLSTATE class 55, `monitoring_disabled`), so the capability maps by the
 * DETAIL and never by that status: each known code gets a typed answer
 * here. An error with no known DETAIL is `monitoring_unavailable`.
 *
 * Pure: no clock, no database, no server-only import, and no import at all,
 * so the detector modules' purity rule (`__tests__/purity.test.ts`) holds
 * for it.
 */

export type MonitoringResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      status: 400 | 401 | 403 | 404 | 409 | 500 | 503;
      code: string;
      message: string;
      field?: string;
    };

export type MonitoringFailure = Extract<MonitoringResult<never>, { ok: false }>;

export function monitoringFailure(error: Omit<MonitoringFailure, "ok">): MonitoringFailure {
  return { ok: false, ...error };
}

/**
 * The gate's copy for a disabled Monitoring plugin (DISABLED_MESSAGES in
 * src/lib/runtime/disabled-messages.ts): compose-fail-closed.test.ts compares
 * the composer's refusal with the gate's, so change both together.
 */
export const MONITORING_DISABLED_MESSAGE =
  "Monitoring is turned off for this organization. An organization manager turns it on in Settings → Plugins; rules and incidents are preserved.";

/** The gate's 503 wording, with the catalog's display name (MgmGate.check). */
export const MONITORING_GATE_UNAVAILABLE_MESSAGE =
  "Could not verify whether Monitoring is enabled. Retry the request.";

export function monitoringDisabled(): MonitoringFailure {
  return monitoringFailure({ status: 409, code: "monitoring_disabled", message: MONITORING_DISABLED_MESSAGE });
}

export function monitoringGateUnavailable(): MonitoringFailure {
  return monitoringFailure({
    status: 503,
    code: "monitoring_gate_unavailable",
    message: MONITORING_GATE_UNAVAILABLE_MESSAGE,
  });
}

export function monitoringUnavailable(): MonitoringFailure {
  return monitoringFailure({
    status: 503,
    code: "monitoring_unavailable",
    message: "Could not reach Monitoring's records. Retry the request.",
  });
}

/**
 * A database error as the capability reads it: `details` is the DETAIL the
 * function raised, and `hint` its HINT (a refused rule's '<field>:<problem>').
 */
export type MonitoringDatabaseError = {
  code?: string;
  details?: string | null;
  hint?: string | null;
  message: string;
};

/**
 * Every DETAIL code the person-facing functions raise with. If the migration
 * adds a code, add it here: errors.test.ts reads the codes the Monitoring
 * migrations raise and fails while one is placed nowhere.
 */
export const MONITORING_REFUSALS: Readonly<Record<string, Omit<MonitoringFailure, "ok" | "code">>> = {
  monitoring_unauthenticated: { status: 401, message: "Authentication required." },
  monitoring_arguments: { status: 400, message: "The request is missing a value or has one of the wrong kind." },
  monitoring_forbidden: { status: 403, message: "Not authorized to act on this microgrid." },
  monitoring_disabled: { status: 409, message: MONITORING_DISABLED_MESSAGE },
  monitoring_detector_unknown: {
    status: 400,
    message: "No such detector, or none whose rules can be set yet.",
    field: "detector",
  },
  monitoring_params_invalid: { status: 400, message: "The rule's settings are not valid for this detector.", field: "params" },
};

/**
 * The codes of the guard triggers and the insert checks. No API role writes
 * the tables (20261209110000 header item 5), so no person meets one through
 * this capability; errors.test.ts lists them so that a new code in a
 * migration is placed in one of the three lists.
 */
export const MONITORING_GUARD_CODES = [
  "monitoring_rule_immutable",
  "monitoring_rule_time",
  "monitoring_state_immutable",
  "monitoring_state_time",
  "monitoring_incident_immutable",
  "monitoring_incident_resolved",
  "monitoring_incident_escalation",
  "monitoring_incident_facts",
  "monitoring_subject_elsewhere",
  "monitoring_org_mismatch",
] as const;

/**
 * The codes the monitoring-evaluate job's worker functions raise with
 * (20261209140000 header item 4): arguments the job's route built wrongly.
 * No person calls those functions, so none has a typed answer here; the
 * route records the microgrid as failed and logs the code
 * (src/lib/monitoring/run.ts). The lease's own refusal,
 * worker_lease_not_live, is the lease functions' code, not Monitoring's.
 */
export const MONITORING_WORKER_CODES = [
  "monitoring_due_arguments",
  "monitoring_apply_arguments",
  "monitoring_mark_attempt_arguments",
  "monitoring_retain_arguments",
] as const;

export function monitoringRefusal(error: MonitoringDatabaseError): MonitoringFailure {
  const detail = error.details ?? "";
  const known = MONITORING_REFUSALS[detail];
  if (!known) return monitoringUnavailable();
  if (detail === "monitoring_params_invalid") {
    // The HINT names the field the database refused first, as
    // '<field>:<problem>' (fn_monitoring_rule_params_error).
    const field = /^([A-Za-z]+):[a-z_]+$/.exec(error.hint ?? "")?.[1];
    // '<field>:<problem>' names a field of the params, except 'params:…',
    // which is about the params as a whole.
    return monitoringFailure({ code: detail, ...known, field: field && field !== "params" ? `params.${field}` : "params" });
  }
  return monitoringFailure({ code: detail, ...known });
}
