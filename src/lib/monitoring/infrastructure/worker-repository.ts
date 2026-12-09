/**
 * The monitoring-evaluate job's database calls (#472, MON 5; RFC #454 § 4.3,
 * § 5.1, § 5.3): the four worker functions of migration 20261209140000, each
 * of which checks a live lease of the job's worker and its run before it
 * reads or writes anything (fn_worker_lease_live):
 *
 *   fn_monitoring_due           what a run takes, with what is stored for it
 *   fn_monitoring_apply         one microgrid's evaluation and its hand-over
 *   fn_monitoring_mark_attempt  a microgrid not evaluated, to the back
 *   fn_monitoring_retain        resolved incidents after 400 days
 *
 * The client is the job route's own (src/app/api/workers/monitoring-evaluate/
 * route.ts), the only one the functions are granted to, and every call names
 * the leased worker and run, so nothing here is a person's. This module
 * converts between the database's rows and the detectors' DetectorState
 * (epoch milliseconds, ../types.ts) and nothing else; what to write is
 * planned by ../evaluate.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PlannedEvaluation, StoredCondition, StoredRule } from "../evaluate";
import type { DetectorState, Severity } from "../types";

/** A database call that failed or was refused; `code` is the DETAIL it raised (worker_lease_not_live, …), or null. */
export class MonitoringWorkerError extends Error {
  constructor(
    message: string,
    readonly code: string | null
  ) {
    super(message);
    this.name = "MonitoringWorkerError";
  }
}

export type IncidentLabels = { microgridName: string; timeZone: string };

/** One microgrid a run takes, as fn_monitoring_due answered it. */
export type DueMicrogrid = {
  microgridId: string;
  orgId: string;
  labels: IncidentLabels;
  /** When Monitoring was last turned on for the organization, as the database printed it; handed back to apply. */
  turnedOnAt: string | null;
  conditions: StoredCondition[];
  rules: StoredRule[];
};

export type ApplyAnswer = {
  disposition: "applied" | "stale" | "plugin_off";
  opened: number;
  escalated: number;
  resolved: number;
  unchecked: number;
  notices: number;
};

export type RetainAnswer = { deleted: number; oldestEligibleSeconds: number | null };

export interface MonitoringWorkerRepository {
  due(limit: number): Promise<DueMicrogrid[]>;
  apply(input: {
    microgridId: string;
    turnedOnAt: string | null;
    labels: IncidentLabels;
    evaluations: readonly PlannedEvaluation[];
  }): Promise<ApplyAnswer>;
  markAttempt(microgridId: string): Promise<number>;
  retain(limit: number): Promise<RetainAnswer>;
}

type StateRow = {
  detector: string;
  subject_edge_id: string | null;
  subject_device_id: string | null;
  open_depth: number | null;
  open_severity: Severity | null;
  open_opened_at: string | null;
  open_since: string | null;
  run_toward: "open" | "escalate" | "resolve" | null;
  run_count: number | null;
  run_depth: number | null;
  run_since: string | null;
  last_reading_at: string | null;
  last_usable_at: string | null;
  resolved_at: string | null;
  last_evaluated_at: string;
  open_incident_id: string | null;
};

type DueRow = {
  microgrid_id: string;
  org_id: string;
  microgrid_name: string;
  timezone: string;
  turned_on_at: string | null;
  states: StateRow[] | null;
  rules: { detector: string; enabled: boolean; params: unknown }[] | null;
};

const ms = (value: string | null): number | null => {
  if (value === null) return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new MonitoringWorkerError(`Unreadable time ${value}`, "monitoring_due_shape");
  return parsed;
};

const iso = (value: number | null): string | null => (value === null ? null : new Date(value).toISOString());

/** A stored row as the detector's state. */
export function stateFromRow(row: StateRow): DetectorState {
  return {
    open:
      row.open_depth !== null && row.open_severity !== null && row.open_opened_at !== null && row.open_since !== null
        ? { depth: row.open_depth, severity: row.open_severity, openedAt: ms(row.open_opened_at)!, since: ms(row.open_since)! }
        : null,
    run:
      row.run_toward !== null && row.run_count !== null && row.run_depth !== null && row.run_since !== null
        ? { toward: row.run_toward, count: row.run_count, depth: row.run_depth, since: ms(row.run_since)! }
        : null,
    lastAt: ms(row.last_reading_at),
    lastUsableAt: ms(row.last_usable_at),
    resolvedAt: ms(row.resolved_at),
  };
}

/** The detector's state as the row's columns, times as ISO 8601. */
export function stateToRow(state: DetectorState): Record<string, string | number | null> {
  return {
    open_depth: state.open?.depth ?? null,
    open_severity: state.open?.severity ?? null,
    open_opened_at: iso(state.open?.openedAt ?? null),
    open_since: iso(state.open?.since ?? null),
    run_toward: state.run?.toward ?? null,
    run_count: state.run?.count ?? null,
    run_depth: state.run?.depth ?? null,
    run_since: iso(state.run?.since ?? null),
    last_reading_at: iso(state.lastAt),
    last_usable_at: iso(state.lastUsableAt),
    resolved_at: iso(state.resolvedAt),
  };
}

/**
 * A stored condition, its state treated as absent when it was last evaluated
 * before Monitoring was last turned on (RFC § 4.9; fn_monitoring_apply
 * resolves its open incident as unchecked in the same evaluation).
 */
export function conditionFromRow(row: StateRow, turnedOnAt: string | null): StoredCondition {
  const reset = turnedOnAt !== null && ms(row.last_evaluated_at)! < ms(turnedOnAt)!;
  return {
    detector: row.detector,
    subjectEdgeId: row.subject_edge_id,
    subjectDeviceId: row.subject_device_id,
    state: reset ? null : stateFromRow(row),
    readEvaluatedAt: row.last_evaluated_at,
    openIncidentId: reset ? null : row.open_incident_id,
  };
}

/** An evaluation as fn_monitoring_apply takes it (its header item 4b). */
export function evaluationToJson(evaluation: PlannedEvaluation): Record<string, unknown> {
  const t = evaluation.transition;
  return {
    detector: evaluation.detector,
    subject_edge_id: evaluation.subjectEdgeId,
    subject_device_id: evaluation.subjectDeviceId,
    read_evaluated_at: evaluation.readEvaluatedAt,
    state: stateToRow(evaluation.state),
    transition: t
      ? {
          kind: t.kind,
          severity: t.severity,
          at: iso(t.at),
          since: iso(t.since),
          facts: t.facts,
          incident_id: t.incidentId,
          notice_facts: t.noticeFacts,
        }
      : null,
  };
}

const one = <T>(data: unknown): T | undefined => (Array.isArray(data) ? (data[0] as T | undefined) : (data as T | undefined));

export function createMonitoringWorkerRepository(
  client: SupabaseClient,
  run: { workerId: string; runId: string }
): MonitoringWorkerRepository {
  const fail = (what: string, error: { message: string; details?: string | null }) =>
    new MonitoringWorkerError(`${what}: ${error.message}`, error.details ?? null);
  const lease = { _worker: run.workerId, _run: run.runId };

  return {
    async due(limit) {
      const { data, error } = await client.rpc("fn_monitoring_due", { ...lease, _limit: limit });
      if (error) throw fail("fn_monitoring_due", error);
      return ((data ?? []) as DueRow[]).map((row) => ({
        microgridId: row.microgrid_id,
        orgId: row.org_id,
        labels: { microgridName: row.microgrid_name, timeZone: row.timezone },
        turnedOnAt: row.turned_on_at,
        conditions: (row.states ?? []).map((state) => conditionFromRow(state, row.turned_on_at)),
        rules: (row.rules ?? []).map((rule) => ({ detector: rule.detector, enabled: rule.enabled, params: rule.params })),
      }));
    },

    async apply({ microgridId, turnedOnAt, labels, evaluations }) {
      const { data, error } = await client.rpc("fn_monitoring_apply", {
        ...lease,
        _microgrid: microgridId,
        // A NULL turned-on time is sent as NULL, which the function compares
        // with IS DISTINCT FROM.
        _turned_on_at: turnedOnAt as string,
        _labels: labels,
        _evaluations: evaluations.map(evaluationToJson),
      });
      if (error) throw fail("fn_monitoring_apply", error);
      const row = one<ApplyAnswer>(data);
      if (!row || !["applied", "stale", "plugin_off"].includes(row.disposition)) {
        throw new MonitoringWorkerError("fn_monitoring_apply answered nothing it knows", null);
      }
      return row;
    },

    async markAttempt(microgridId) {
      const { data, error } = await client.rpc("fn_monitoring_mark_attempt", { ...lease, _microgrid: microgridId });
      if (error) throw fail("fn_monitoring_mark_attempt", error);
      return typeof data === "number" ? data : 0;
    },

    async retain(limit) {
      const { data, error } = await client.rpc("fn_monitoring_retain", { ...lease, _limit: limit });
      if (error) throw fail("fn_monitoring_retain", error);
      const row = one<{ deleted: number; oldest_eligible_seconds: number | null }>(data);
      return { deleted: row?.deleted ?? 0, oldestEligibleSeconds: row?.oldest_eligible_seconds ?? null };
    },
  };
}
