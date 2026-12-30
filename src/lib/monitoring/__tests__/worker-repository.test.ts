/**
 * The job's conversions between the database's rows and DetectorState
 * (../infrastructure/worker-repository.ts): times round-trip to the
 * millisecond, the stale token is handed back unchanged, and a state from
 * before Monitoring was last turned on is treated as absent (RFC #454 § 4.9).
 */
import { describe, expect, it, vi } from "vitest";
import {
  conditionFromRow,
  createMonitoringWorkerRepository,
  evaluationToJson,
  stateFromRow,
  stateToRow,
} from "../infrastructure/worker-repository";
import type { DetectorState } from "../types";

const T = Date.UTC(2026, 11, 9, 9, 0, 0, 123);
const STATE: DetectorState = {
  open: { depth: 1, severity: "critical", openedAt: T + 240_000, since: T },
  run: { toward: "resolve", count: 2, depth: 0, since: T + 360_000 },
  lastAt: T + 480_000,
  lastUsableAt: T + 480_000,
  resolvedAt: null,
};

const row = (over: Record<string, unknown> = {}) => ({
  detector: "gateway-offline",
  subject_edge_id: null,
  subject_device_id: null,
  ...(stateToRow(STATE) as Record<string, never>),
  last_evaluated_at: "2026-12-09T09:08:00.123456+00:00",
  open_incident_id: "11111111-1111-4111-8111-111111111111",
  ...over,
});

describe("the job's state conversions", () => {
  it("round-trips a detector's state through the row's columns", () => {
    expect(stateFromRow(row() as never)).toEqual(STATE);
    expect(stateToRow({ open: null, run: null, lastAt: null, lastUsableAt: null, resolvedAt: null })).toEqual({
      open_depth: null,
      open_severity: null,
      open_opened_at: null,
      open_since: null,
      run_toward: null,
      run_count: null,
      run_depth: null,
      run_since: null,
      last_reading_at: null,
      last_usable_at: null,
      resolved_at: null,
    });
  });

  it("hands the row's evaluation time back unchanged, and treats a state from before the plugin was last turned on as absent", () => {
    const kept = conditionFromRow(row() as never, "2026-12-09T09:00:00+00:00");
    expect(kept).toMatchObject({ readEvaluatedAt: "2026-12-09T09:08:00.123456+00:00", state: STATE, openIncidentId: "11111111-1111-4111-8111-111111111111" });
    const reset = conditionFromRow(row() as never, "2026-12-09T09:10:00+00:00");
    expect(reset).toMatchObject({ readEvaluatedAt: "2026-12-09T09:08:00.123456+00:00", state: null, openIncidentId: null });
    expect(conditionFromRow(row() as never, null).state).toEqual(STATE);
  });

  it("writes an evaluation in the shape fn_monitoring_apply takes", () => {
    expect(
      evaluationToJson({
        detector: "gateway-offline",
        subjectEdgeId: null,
        subjectDeviceId: null,
        readEvaluatedAt: null,
        state: STATE,
        transition: {
          kind: "opened",
          severity: "critical",
          at: T + 240_000,
          since: T,
          facts: { readings: 3 },
          incidentId: "22222222-2222-4222-8222-222222222222",
          noticeFacts: { readings: 3 },
        },
      })
    ).toEqual({
      detector: "gateway-offline",
      subject_edge_id: null,
      subject_device_id: null,
      read_evaluated_at: null,
      state: stateToRow(STATE),
      transition: {
        kind: "opened",
        severity: "critical",
        at: new Date(T + 240_000).toISOString(),
        since: new Date(T).toISOString(),
        facts: { readings: 3 },
        incident_id: "22222222-2222-4222-8222-222222222222",
        notice_facts: { readings: 3 },
      },
    });
  });

  it("writes a meter's transition with its device and its notice facts as JSON null, so apply hands none over (#474)", () => {
    const json = evaluationToJson({
      detector: "meter-voltage",
      subjectEdgeId: null,
      subjectDeviceId: "33333333-3333-4333-8333-333333333333",
      readEvaluatedAt: null,
      state: STATE,
      transition: {
        kind: "opened",
        severity: "warn",
        at: T + 240_000,
        since: T,
        facts: { readings: 3, voltageV: 190, levelV: 207 },
        incidentId: "22222222-2222-4222-8222-222222222222",
        noticeFacts: null,
      },
    });
    expect(json).toMatchObject({ subject_device_id: "33333333-3333-4333-8333-333333333333", transition: { notice_facts: null } });
    expect(JSON.parse(JSON.stringify(json)).transition).toHaveProperty("notice_facts", null);
  });

  it("names the leased worker and run in every call, and raises a refusal with its DETAIL", async () => {
    const rpc = vi.fn(async () => ({ data: null, error: { message: "no", details: "worker_lease_not_live" } }));
    const repository = createMonitoringWorkerRepository({ rpc } as never, { workerId: "w", runId: "r" });
    await expect(repository.markAttempt("m")).rejects.toMatchObject({ name: "MonitoringWorkerError", code: "worker_lease_not_live" });
    await expect(repository.retain(500)).rejects.toMatchObject({ code: "worker_lease_not_live" });
    expect(rpc.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      { _worker: "w", _run: "r", _microgrid: "m" },
      { _worker: "w", _run: "r", _limit: 500 },
    ]);
  });
});
