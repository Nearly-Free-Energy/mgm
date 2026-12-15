/**
 * POST /api/workers/erpnext-sync (RFC #494 § 4.4, § 14 amendment 8; RFC
 * #398 § 5), with the database, the job and the scopes faked: the
 * scheduler's secret first, then the lease; nothing done without a run to
 * work in; every leased run settled, with its outcome and counts, whatever
 * happened; each organization's scope loaded with the job's three services
 * and disposed; nothing read from the request; and the time limits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  service: { kind: "service-client" },
  lease: vi.fn(),
  settle: vi.fn(),
  run: vi.fn(),
  composeWorker: vi.fn(),
}));

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => mocks.service }));
vi.mock("@/lib/runtime/worker-lease", async (original) => ({
  ...(await original<typeof import("@/lib/runtime/worker-lease")>()),
  leaseWorkerRun: mocks.lease,
  settleWorkerRun: mocks.settle,
}));
vi.mock("@/lib/runtime/worker", () => ({ composeWorker: mocks.composeWorker }));
vi.mock("@/lib/erpnext/sync-run", () => ({ runErpnextSync: mocks.run }));

import { POST, maxDuration } from "../route";
import { WORKER_LEASE_MARGIN_SECONDS, WorkerLeaseError, applicationJob, timeBoundSeconds } from "@/lib/runtime/worker-lease";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
import { scheduleIntervalSeconds } from "@/lib/runtime/worker-schedule";
import { BillingPlugin } from "@/lib/billing/compose";
import { CommunityManagementPlugin } from "@/lib/community-management/compose";
import { ErpnextPlugin } from "@/lib/erpnext/compose";
import { SYNC_TIMING } from "@/lib/erpnext/sync";

const SECRET = "scheduler-secret-for-tests";
const LEASE = {
  workerId: "11111111-1111-4111-8111-111111111111",
  job: "erpnext-sync",
  runId: "22222222-2222-4222-8222-222222222222",
  organizationId: null,
  leaseExpiresAt: "2026-12-15T10:02:00Z",
  deadline: 1_000_000,
};
const COUNTS = { organizations: 1 };
const ORG_A = "33333333-3333-4333-8333-333333333333";

const post = (headers: Record<string, string> = { "x-mgm-scheduler-secret": SECRET }, body?: string) =>
  POST(new Request("http://localhost/api/workers/erpnext-sync", { method: "POST", headers, body }));

beforeEach(() => {
  vi.stubEnv("MGM_SCHEDULER_SECRET", SECRET);
  mocks.lease.mockResolvedValue({ status: "leased", lease: LEASE });
  mocks.settle.mockResolvedValue(undefined);
  mocks.run.mockResolvedValue({ outcome: "succeeded", counts: COUNTS });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("POST /api/workers/erpnext-sync", () => {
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

  it("does nothing while another run holds the lease, or the worker is paused or ended, and records nothing itself", async () => {
    for (const answer of [
      { status: "busy", workerId: LEASE.workerId },
      { status: "paused", workerId: LEASE.workerId, runId: LEASE.runId },
      { status: "ended", workerId: LEASE.workerId, runId: LEASE.runId },
    ]) {
      mocks.lease.mockResolvedValueOnce(answer);
      const res = await post();
      expect(await res.json()).toEqual({ status: answer.status });
    }
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("answers 503 when no lease could be taken, logging only the code", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.lease.mockRejectedValueOnce(new WorkerLeaseError("could not reach https://db.internal", "worker_not_found"));
    const res = await post();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "worker_lease_failed" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("db.internal");
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("leases its own job on the service client, runs within the lease's deadline and settles with the counts", async () => {
    const res = await post();
    expect(await res.json()).toEqual({ status: "succeeded", counts: COUNTS });
    expect(mocks.lease).toHaveBeenCalledWith(mocks.service, "erpnext-sync");
    expect(mocks.run.mock.calls[0][0]).toMatchObject({ deadline: LEASE.deadline });
    expect(mocks.settle).toHaveBeenCalledWith(mocks.service, LEASE, "succeeded", { counts: COUNTS });
  });

  it("takes nothing from its request: a body naming organizations changes nothing", async () => {
    await post({ "x-mgm-scheduler-secret": SECRET, "content-type": "application/json" }, JSON.stringify({ organizations: [ORG_A] }));
    const deps = mocks.run.mock.calls[0][0];
    expect(Object.keys(deps).sort()).toEqual(["billUrl", "deadline", "repository", "withOrganization"]);
  });

  it("settles a failed run with its code, a run that threw with run_error, and survives a settle that fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.run.mockResolvedValueOnce({ outcome: "failed", errorCode: "organization_failed", counts: COUNTS });
    await post();
    expect(mocks.settle).toHaveBeenLastCalledWith(mocks.service, LEASE, "failed", { counts: COUNTS, errorCode: "organization_failed" });

    mocks.run.mockRejectedValueOnce(new Error("boom"));
    expect(await (await post()).json()).toEqual({ status: "failed", counts: null });
    expect(mocks.settle).toHaveBeenLastCalledWith(mocks.service, LEASE, "failed", { counts: undefined, errorCode: "run_error" });

    mocks.settle.mockRejectedValueOnce(new WorkerLeaseError("not open", "worker_run_not_open"));
    expect((await post()).status).toBe(200);
  });

  it("opens each organization's worker scope with billing's, community management's and ERPNext's services, and disposes it", async () => {
    const loaded: [unknown, unknown][] = [];
    const dispose = vi.fn(async () => {});
    const services = { issuedInvoices: { list: vi.fn() }, customerAccounts: { get: vi.fn() }, erpnextSync: { begin: vi.fn() } };
    mocks.composeWorker.mockResolvedValue({
      ok: true,
      data: {
        scope: {
          load: async (plugin: unknown, config: unknown) => loaded.push([plugin, config]),
          ctx: { get: (name: keyof typeof services) => services[name] },
        },
        dispose,
      },
    });
    let inside: unknown;
    mocks.run.mockImplementationOnce(async (deps) => {
      expect(await deps.withOrganization(ORG_A, async (work: unknown) => {
        inside = work;
      })).toEqual({ ok: true });
      mocks.composeWorker.mockResolvedValueOnce({ ok: false, reason: "plugin_off" });
      expect(await deps.withOrganization(ORG_A, async () => {})).toEqual({ ok: false, reason: "plugin_off" });
      // A failure inside the work still disposes the scope.
      await expect(
        deps.withOrganization(ORG_A, async () => {
          throw new Error("work failed");
        })
      ).rejects.toThrow("work failed");
      return { outcome: "succeeded", counts: COUNTS };
    });
    await post();
    expect(mocks.composeWorker.mock.calls[0][0]).toEqual({ supabase: mocks.service, lease: LEASE, organizationId: ORG_A });
    expect(loaded.map(([plugin]) => plugin)).toEqual([
      BillingPlugin,
      CommunityManagementPlugin,
      ErpnextPlugin,
      BillingPlugin,
      CommunityManagementPlugin,
      ErpnextPlugin,
    ]);
    expect(loaded[2][1]).toMatchObject({ sync: { repository: expect.any(Object) } });
    expect(inside).toEqual({ issuedInvoices: services.issuedInvoices, customerAccounts: services.customerAccounts, sync: services.erpnextSync });
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it("links an invoice's remarks to its bill's page when the application's URL is set, and leaves it out when not", async () => {
    await post();
    const { billUrl } = mocks.run.mock.calls[0][0];
    const bill = { microgridId: "m1", period: { id: "p1" } };
    vi.stubEnv("MGM_APP_URL", "https://mgm.example.test");
    expect(billUrl(bill)).toBe("https://mgm.example.test/microgrids/m1/billing/p1");
    vi.stubEnv("MGM_APP_URL", "");
    expect(billUrl(bill)).toBeUndefined();
  });

  it("stops its work within the host's limit: the time bound, the books' calls and the lease fit maxDuration and the schedule (§ 14 amendment 8)", () => {
    const job = WORKER_JOBS["erpnext-sync"];
    expect(job.kind).toBe("application");
    const bound = timeBoundSeconds(applicationJob("erpnext-sync"));
    const inFlight = Math.max(SYNC_TIMING.POSTING_MS, SYNC_TIMING.MAPPING_CHECK_MS) / 1000;
    // A posting or a mapping check in flight at the time bound ends at its
    // own deadline, and the run then has room to settle.
    expect(bound + inFlight + 10).toBeLessThanOrEqual(maxDuration);
    // The host stops a stalled call before the lease ends, so no second run leases while it runs.
    expect(maxDuration).toBeLessThan(bound + WORKER_LEASE_MARGIN_SECONDS);
    // Every limit on the books is below the lease's margin.
    for (const ms of Object.values(SYNC_TIMING)) expect(ms / 1000).toBeLessThan(WORKER_LEASE_MARGIN_SECONDS);
    expect(SYNC_TIMING.CALL_MS).toBeLessThanOrEqual(SYNC_TIMING.POSTING_MS);
    // The lease ends before the next tick, 15 minutes on.
    const interval = scheduleIntervalSeconds(job.schedule);
    expect(interval).toBe(15 * 60);
    expect(bound + WORKER_LEASE_MARGIN_SECONDS).toBeLessThan(interval!);
  });
});
