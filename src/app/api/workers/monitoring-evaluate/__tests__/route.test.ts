/**
 * POST /api/workers/monitoring-evaluate (RFC #454 § 5.1, § 5.4, § 6; RFC
 * #398 § 5), with the database, the runtime and the run faked: the
 * scheduler's secret first, then the lease; nothing done without a run to
 * work in; every leased run settled, with its outcome and counts, whatever
 * happened; the heartbeat after a run that completed and never otherwise;
 * and each organization's scope loaded with the job's two services and
 * disposed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  service: { kind: "service-client" },
  lease: vi.fn(),
  settle: vi.fn(),
  run: vi.fn(),
  heartbeat: vi.fn(),
  composeWorker: vi.fn(),
  runtime: vi.fn(),
}));

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => mocks.service }));
vi.mock("@/lib/runtime/worker-lease", async (original) => ({
  ...(await original<typeof import("@/lib/runtime/worker-lease")>()),
  leaseWorkerRun: mocks.lease,
  settleWorkerRun: mocks.settle,
}));
vi.mock("@/lib/runtime/worker", () => ({ composeWorker: mocks.composeWorker }));
vi.mock("@/lib/runtime/root", () => ({ getMgmRuntime: mocks.runtime }));
vi.mock("@/lib/monitoring/run", () => ({ runMonitoringEvaluate: mocks.run }));
vi.mock("@/lib/monitoring/heartbeat", () => ({ requestMonitoringHeartbeat: mocks.heartbeat }));

import { POST, maxDuration } from "../route";
import { WORKER_LEASE_MARGIN_SECONDS, WorkerLeaseError, applicationJob, timeBoundSeconds } from "@/lib/runtime/worker-lease";
import { SITE_NOW_TIMEOUT_MS } from "@/lib/metering/openems-provider";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
import { MeteringPlugin } from "@/lib/metering/compose";
import { MonitoringPlugin } from "@/lib/monitoring/compose";

const SECRET = "scheduler-secret-for-tests";
const LEASE = {
  workerId: "11111111-1111-4111-8111-111111111111",
  job: "monitoring-evaluate",
  runId: "22222222-2222-4222-8222-222222222222",
  organizationId: null,
  leaseExpiresAt: "2026-12-09T10:01:45Z",
  deadline: 1_000_000,
};
const COUNTS = { microgrids_checked: 2 };

const post = (headers: Record<string, string> = { "x-mgm-scheduler-secret": SECRET }) =>
  POST(new Request("http://localhost/api/workers/monitoring-evaluate", { method: "POST", headers }));

beforeEach(() => {
  vi.stubEnv("MGM_SCHEDULER_SECRET", SECRET);
  mocks.lease.mockResolvedValue({ status: "leased", lease: LEASE });
  mocks.settle.mockResolvedValue(undefined);
  mocks.run.mockResolvedValue({ outcome: "succeeded", counts: COUNTS });
  mocks.heartbeat.mockResolvedValue("sent");
  mocks.runtime.mockResolvedValue({
    noticeTopics: { get: (id: string) => (id === "monitoring.incident" ? { facts: {}, labels: {} } : undefined) },
    monitoringDetectors: { list: () => [], resolve: () => undefined },
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("POST /api/workers/monitoring-evaluate", () => {
  it("refuses a request without the scheduler's secret, or with a bearer token in its place, before any lease", async () => {
    for (const headers of [{}, { authorization: `Bearer ${SECRET}` }, { "x-mgm-scheduler-secret": "wrong" }] as Record<string, string>[]) {
      const res = await post(headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await res.json()).toMatchObject({ code: "scheduler_refused" });
    }
    vi.stubEnv("MGM_SCHEDULER_SECRET", "");
    expect((await post()).status).toBe(503);
    expect(mocks.lease).not.toHaveBeenCalled();
  });

  it("does nothing while another run holds the lease, or the worker is paused, and records nothing itself", async () => {
    for (const answer of [
      { status: "busy", workerId: LEASE.workerId },
      { status: "paused", workerId: LEASE.workerId, runId: LEASE.runId },
    ]) {
      mocks.lease.mockResolvedValueOnce(answer);
      const res = await post();
      expect(await res.json()).toEqual({ status: answer.status });
    }
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("answers 503 when no lease could be taken", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.lease.mockRejectedValueOnce(new WorkerLeaseError("down", null));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "worker_lease_failed" });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("leases its own job on the service client, runs within the lease's deadline, settles with the counts, then requests the heartbeat", async () => {
    const res = await post();
    expect(await res.json()).toEqual({ status: "succeeded", counts: COUNTS });
    expect(mocks.lease).toHaveBeenCalledWith(mocks.service, "monitoring-evaluate");
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ deadline: LEASE.deadline });
    expect(mocks.settle).toHaveBeenCalledWith(mocks.service, LEASE, "succeeded", { counts: COUNTS });
    expect(mocks.settle.mock.invocationCallOrder[0]).toBeLessThan(mocks.heartbeat.mock.invocationCallOrder[0]);
  });

  it("settles a run with failed microgrids as failed, and still requests the heartbeat: the run completed", async () => {
    mocks.run.mockResolvedValueOnce({ outcome: "failed", errorCode: "microgrid_failed", counts: COUNTS });
    await post();
    expect(mocks.settle).toHaveBeenCalledWith(mocks.service, LEASE, "failed", { counts: COUNTS, errorCode: "microgrid_failed" });
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
  });

  it("settles a run that threw, or could not read what was due, as failed, and requests no heartbeat", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.run.mockRejectedValueOnce(new Error("boom"));
    expect(await (await post()).json()).toEqual({ status: "failed", counts: null });
    expect(mocks.settle).toHaveBeenLastCalledWith(mocks.service, LEASE, "failed", { counts: undefined, errorCode: "run_error" });

    mocks.run.mockResolvedValueOnce({ outcome: "failed", errorCode: "due_failed", counts: COUNTS });
    await post();
    expect(mocks.settle).toHaveBeenLastCalledWith(mocks.service, LEASE, "failed", { counts: COUNTS, errorCode: "due_failed" });
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("requests no heartbeat when the run could not be recorded", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.settle.mockRejectedValueOnce(new WorkerLeaseError("not open", "worker_run_not_open"));
    await post();
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("opens each organization's worker scope with Metering's reader and Monitoring's steps for that organization's microgrids, and disposes it", async () => {
    const loaded: [unknown, unknown][] = [];
    const dispose = vi.fn(async () => {});
    const services = { meteringSiteReader: { readSiteNow: vi.fn() }, monitoringWorker: { apply: vi.fn(), markAttempt: vi.fn() } };
    mocks.composeWorker.mockResolvedValue({
      ok: true,
      data: {
        scope: { load: async (plugin: unknown, config: unknown) => loaded.push([plugin, config]), ctx: { get: (name: keyof typeof services) => services[name] } },
        dispose,
      },
    });
    let inside: unknown;
    mocks.run.mockImplementationOnce(async (deps) => {
      const answer = await deps.withOrganization("33333333-3333-4333-8333-333333333333", ["m1"], async (work: unknown) => {
        inside = work;
      });
      expect(answer).toEqual({ ok: true });
      mocks.composeWorker.mockResolvedValueOnce({ ok: false, reason: "plugin_off" });
      expect(await deps.withOrganization("44444444-4444-4444-8444-444444444444", ["m2"], async () => {})).toEqual({ ok: false, reason: "plugin_off" });
      // A failure inside the work still disposes the scope.
      await expect(deps.withOrganization("33333333-3333-4333-8333-333333333333", ["m1"], async () => {
        throw new Error("work failed");
      })).rejects.toThrow("work failed");
      return { outcome: "succeeded", counts: COUNTS };
    });
    await post();
    expect(mocks.composeWorker.mock.calls[0][0]).toEqual({ supabase: mocks.service, lease: LEASE, organizationId: "33333333-3333-4333-8333-333333333333" });
    expect(loaded.map(([plugin]) => plugin)).toEqual([MeteringPlugin, MonitoringPlugin, MeteringPlugin, MonitoringPlugin]);
    expect(loaded[0][1]).toMatchObject({ siteReaderMicrogrids: ["m1"] });
    expect(loaded[1][1]).toMatchObject({ worker: { microgridIds: ["m1"] } });
    expect(inside).toEqual({ siteReader: services.meteringSiteReader, worker: services.monitoringWorker });
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("stops its work within the host's limit: the time bound and the lease fit maxDuration and the schedule", () => {
    const job = WORKER_JOBS["monitoring-evaluate"];
    expect(job.kind).toBe("application");
    const bound = timeBoundSeconds(applicationJob("monitoring-evaluate"));
    // A site read in flight at the time bound ends at its own deadline
    // (SITE_NOW_TIMEOUT_MS, which also bounds its configuration read) before
    // the run settles; the heartbeat follows the settle and is not counted.
    expect(bound + SITE_NOW_TIMEOUT_MS / 1000).toBeLessThan(maxDuration);
    // The host stops a stalled call before the lease ends, so no second run leases while it runs.
    expect(maxDuration).toBeLessThan(bound + WORKER_LEASE_MARGIN_SECONDS);
    // The lease ends before the next tick, two minutes on.
    expect(bound + WORKER_LEASE_MARGIN_SECONDS).toBeLessThan(120);
  });
});
