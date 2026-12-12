/**
 * POST /api/workers/notifying-deliver (NTF 2, #469; RFC #454 § 5.2, § 6;
 * RFC #398 § 5): the scheduler's secret first, one leased run, the run
 * settled whatever happened, and the heartbeat only after a run that settled
 * succeeded with deliveries not stuck. The database is an rpc double that
 * answers fn_worker_lease and fn_worker_lease_settle; the run itself
 * (src/lib/notifying/deliver-run.ts, tested on its own) is a double.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ service: vi.fn(), rpc: vi.fn(), run: vi.fn(), heartbeat: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: mocks.service }));
vi.mock("@/lib/notifying/deliver-run", () => ({ runNotifyingDelivery: mocks.run }));
vi.mock("@/lib/notifying/heartbeat", () => ({ requestNotifyingHeartbeat: mocks.heartbeat }));
vi.mock("@/lib/runtime/root", () => ({ getMgmRuntime: async () => ({ noticeTopics: { get: () => undefined }, noticeChannels: { get: () => undefined } }) }));

import { POST, maxDuration } from "../route";
import { SEND_TIMEOUT_MS } from "@/lib/email/smtp/transport";
import { WORKER_JOBS } from "@/lib/runtime/worker-jobs";
import { WORKER_LEASE_MARGIN_SECONDS, applicationJob, timeBoundSeconds } from "@/lib/runtime/worker-lease";

const SECRET = "test-scheduler-secret";
const URL = "https://mgm.test/api/workers/notifying-deliver";
const WORKER = "a4690000-0000-4000-8020-000000000001";
const RUN = "a4690000-0000-4000-8020-000000000002";

const counts = { organizations: 1, organizations_skipped: 0, organizations_failed: 0, claimed: 1, sent: 1, retried: 0, failed: 0, dropped: 0, notices_pruned: 0, deliveries_dropped_off: 0 };

function request(headers: Record<string, string> = { "x-mgm-scheduler-secret": SECRET }, body?: string) {
  return new NextRequest(URL, { method: "POST", headers, body });
}

function leaseAnswers(status: string) {
  mocks.rpc.mockImplementation(async (fn: string) => {
    if (fn === "fn_worker_lease") {
      return {
        data: [{ status, run_id: status === "busy" ? null : RUN, worker_id: WORKER, expires_at: status === "leased" ? "2026-12-09T10:01:45Z" : null }],
        error: null,
      };
    }
    if (fn === "fn_worker_lease_settle") return { data: RUN, error: null };
    throw new Error(`unexpected rpc ${fn}`);
  });
}

const settleCall = () => mocks.rpc.mock.calls.find(([fn]) => fn === "fn_worker_lease_settle")?.[1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MGM_SCHEDULER_SECRET", SECRET);
  mocks.service.mockReturnValue({ rpc: mocks.rpc });
  mocks.heartbeat.mockResolvedValue(true);
  mocks.run.mockResolvedValue({ outcome: "succeeded", errorCode: null, counts, stuck: false });
  leaseAnswers("leased");
});

afterEach(() => vi.unstubAllEnvs());

describe("the scheduler's secret comes first", () => {
  it("answers 503 and reads nothing while MGM_SCHEDULER_SECRET is unset", async () => {
    vi.stubEnv("MGM_SCHEDULER_SECRET", " ");
    const res = await POST(request());
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: "scheduler_not_configured" });
    expect(mocks.service).not.toHaveBeenCalled();
  });

  it.each([
    ["no header", {}],
    ["a wrong header", { "x-mgm-scheduler-secret": "wrong" }],
    ["the secret as a bearer token", { authorization: `Bearer ${SECRET}` }],
    ["the secret in another worker's header", { "x-payments-worker-secret": SECRET }],
  ])("answers 403 for %s, before any read", async (_what, headers) => {
    const res = await POST(request(headers as Record<string, string>));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "scheduler_refused" });
    expect(mocks.service).not.toHaveBeenCalled();
  });
});

describe("a leased run", () => {
  it("leases the job's run with its time bound, runs it, settles it succeeded with its counts and requests the heartbeat", async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "leased", outcome: "succeeded", counts });
    expect(mocks.rpc).toHaveBeenCalledWith("fn_worker_lease", { _job: "notifying-deliver", _time_bound_seconds: 45 });
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.run.mock.calls[0][0].lease).toMatchObject({ workerId: WORKER, runId: RUN, job: "notifying-deliver", organizationId: null });
    expect(settleCall()).toEqual({ _run_id: RUN, _outcome: "succeeded", _counts: counts, _error_code: null });
    expect(mocks.heartbeat).toHaveBeenCalledTimes(1);
  });

  it("takes nothing from the request: a body naming organizations or deliveries changes nothing", async () => {
    await POST(request({ "x-mgm-scheduler-secret": SECRET, "content-type": "application/json" }, JSON.stringify({ org: "x", delivery: "y" })));
    const input = mocks.run.mock.calls[0][0];
    expect(Object.keys(input).sort()).toEqual(["channels", "lease", "origin", "repository", "service", "topics"]);
    expect(JSON.stringify(input.lease)).not.toMatch(/"x"|"y"/);
  });

  it("requests no heartbeat while deliveries are stuck", async () => {
    mocks.run.mockResolvedValue({ outcome: "succeeded", errorCode: null, counts, stuck: true });
    expect((await POST(request())).status).toBe(200);
    expect(settleCall()).toMatchObject({ _outcome: "succeeded" });
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("settles a failed run with its code and requests no heartbeat", async () => {
    mocks.run.mockResolvedValue({ outcome: "failed", errorCode: "worker_lease_not_live", counts, stuck: false });
    expect((await POST(request())).status).toBe(200);
    expect(settleCall()).toEqual({ _run_id: RUN, _outcome: "failed", _counts: counts, _error_code: "worker_lease_not_live" });
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("settles a run that threw as failed with run_error, answers 500 and requests no heartbeat", async () => {
    mocks.run.mockRejectedValue(new Error("text that is not kept"));
    const res = await POST(request());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "The run stopped.", code: "run_error" });
    expect(settleCall()).toEqual({ _run_id: RUN, _outcome: "failed", _counts: null, _error_code: "run_error" });
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("answers 500 and requests no heartbeat when the run cannot be recorded", async () => {
    mocks.rpc.mockImplementation(async (fn: string) =>
      fn === "fn_worker_lease"
        ? { data: [{ status: "leased", run_id: RUN, worker_id: WORKER, expires_at: "2026-12-09T10:01:45Z" }], error: null }
        : { data: null, error: { message: "run is not open", details: "worker_run_not_open" } },
    );
    const res = await POST(request());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "worker_settle_failed" });
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });
});

describe("no run to work in", () => {
  it.each(["busy", "paused", "ended"])("answers %s with 200, runs nothing and settles nothing", async (status) => {
    leaseAnswers(status);
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status });
    expect(mocks.run).not.toHaveBeenCalled();
    expect(settleCall()).toBeUndefined();
    expect(mocks.heartbeat).not.toHaveBeenCalled();
  });

  it("answers 500 when the lease is refused, as before this job's migration", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "no worker", details: "worker_not_found" } });
    const res = await POST(request());
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ code: "worker_lease_failed" });
    expect(mocks.run).not.toHaveBeenCalled();
  });
});

describe("maxDuration", () => {
  it("lets a send in flight at the time bound finish and the run settle, and stops a stalled call before the lease ends", () => {
    expect(WORKER_JOBS["notifying-deliver"].kind).toBe("application");
    const bound = timeBoundSeconds(applicationJob("notifying-deliver"));
    // sendNotice (src/lib/email/notices.ts) tries the organization's server,
    // then the deployment's: two transport sends at most, each bounded by
    // SEND_TIMEOUT_MS. The heartbeat follows the settle, so the run is
    // recorded before it and it is not counted here.
    const sendInFlight = (2 * SEND_TIMEOUT_MS) / 1000;
    expect(bound + sendInFlight).toBeLessThan(maxDuration);
    expect(maxDuration).toBeLessThan(bound + WORKER_LEASE_MARGIN_SECONDS);
    expect(maxDuration).toBe(90);
  });
});
