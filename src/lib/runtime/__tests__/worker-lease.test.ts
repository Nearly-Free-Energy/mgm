/**
 * A worker route's calls to the lease functions (../worker-lease.ts,
 * migration 20261208170000), with the database answered by a stub. The
 * functions themselves are tested against a database in
 * src/lib/supabase/__tests__/worker_lease.test.ts. WORKER_JOBS is replaced
 * with test jobs here, so the cases do not move with the real jobs.
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("../worker-jobs", async () => {
  const { TEST_WORKER_JOBS } = await import("./worker-test-jobs");
  // One more job, whose bound fn_worker_lease would refuse.
  const tooLong = { ...TEST_WORKER_JOBS["example-duty"], route: "/api/workers/example-too-long", timeBound: "901s" };
  return { WORKER_JOBS: { ...TEST_WORKER_JOBS, "example-too-long": tooLong } };
});

import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import {
  MAX_APPLICATION_TIME_BOUND_SECONDS,
  WORKER_LEASE_MARGIN_SECONDS,
  WorkerLeaseError,
  applicationJob,
  leaseWorkerRun,
  settleWorkerRun,
  timeBoundSeconds,
} from "../worker-lease";

const MIGRATIONS = path.resolve(__dirname, "../../../../supabase/migrations");

const WORKER = "550e8400-e29b-41d4-a716-446655440001";
const RUN = "550e8400-e29b-41d4-a716-446655440002";
const ORG = "550e8400-e29b-41d4-a716-44665544000a";

function stub(answer: { data?: unknown; error?: { message: string; details?: string } | null }) {
  const rpc = vi.fn(async () => ({ data: answer.data ?? null, error: answer.error ?? null }));
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("applicationJob", () => {
  it("answers an application job and refuses a database job, an unknown name and an inherited key", () => {
    expect(applicationJob("example-duty").route).toBe("/api/workers/example-duty");
    for (const name of ["example-database", "no-such-job", "toString", "__proto__"]) {
      expect(() => applicationJob(name), name).toThrow(WorkerLeaseError);
    }
  });

  it("reads a time bound in whole seconds, and refuses one over fn_worker_lease's cap", () => {
    expect(timeBoundSeconds(applicationJob("example-duty"))).toBe(90);
    expect(timeBoundSeconds({ ...applicationJob("example-duty"), timeBound: "900s" })).toBe(900);
    expect(() => timeBoundSeconds(applicationJob("example-too-long"))).toThrow(WorkerLeaseError);
  });

  const newestLeaseMigration = () =>
    readdirSync(MIGRATIONS)
      .filter((file) => file.endsWith(".sql"))
      .sort()
      .map((file) => readFileSync(path.join(MIGRATIONS, file), "utf8"))
      .filter((text) => /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_worker_lease\s*\(/.test(text))
      .at(-1);

  it("holds the cap the newest migration that defines fn_worker_lease refuses past", () => {
    const newest = newestLeaseMigration();
    expect(newest, "a migration defines fn_worker_lease").toBeDefined();
    const caps = [...(newest ?? "").matchAll(/_time_bound_seconds\s+NOT\s+BETWEEN\s+1\s+AND\s+(\d+)/g)].map((m) => Number(m[1]));
    expect(caps).toEqual([MAX_APPLICATION_TIME_BOUND_SECONDS]);
  });

  it("holds the margin by which the newest fn_worker_lease's lease outlives the time bound", () => {
    const newest = newestLeaseMigration();
    expect(newest, "a migration defines fn_worker_lease").toBeDefined();
    const margins = [...(newest ?? "").matchAll(/make_interval\(\s*secs\s*=>\s*_time_bound_seconds\s*\+\s*(\d+)\s*\)/g)].map((m) => Number(m[1]));
    expect(margins).toEqual([WORKER_LEASE_MARGIN_SECONDS]);
  });
});

describe("leaseWorkerRun", () => {
  it("asks fn_worker_lease with the job's time bound, and answers the lease with its deadline", async () => {
    const { client, rpc } = stub({
      data: [{ status: "leased", run_id: RUN, worker_id: WORKER, expires_at: "2026-12-08T10:02:30Z" }],
    });
    const answer = await leaseWorkerRun(client, "example-duty", { now: () => 1_000 });
    expect(rpc).toHaveBeenCalledWith("fn_worker_lease", { _job: "example-duty", _time_bound_seconds: 90 });
    expect(answer).toEqual({
      status: "leased",
      lease: {
        workerId: WORKER,
        job: "example-duty",
        runId: RUN,
        organizationId: null,
        leaseExpiresAt: "2026-12-08T10:02:30Z",
        deadline: 91_000,
      },
    });
  });

  it("names the organization for an organization job", async () => {
    const { client, rpc } = stub({ data: [{ status: "leased", run_id: RUN, worker_id: WORKER, expires_at: "2026-12-08T10:01:30Z" }] });
    const answer = await leaseWorkerRun(client, "example-org", { organizationId: ORG, now: () => 0 });
    expect(rpc).toHaveBeenCalledWith("fn_worker_lease", { _job: "example-org", _time_bound_seconds: 30, _org_id: ORG });
    expect(answer.status === "leased" && answer.lease.organizationId).toBe(ORG);
  });

  it("answers busy, paused and ended without a lease", async () => {
    expect(await leaseWorkerRun(stub({ data: [{ status: "busy", run_id: null, worker_id: WORKER, expires_at: null }] }).client, "example-duty")).toEqual({
      status: "busy",
      workerId: WORKER,
    });
    for (const status of ["paused", "ended"] as const) {
      expect(await leaseWorkerRun(stub({ data: [{ status, run_id: RUN, worker_id: WORKER, expires_at: null }] }).client, "example-duty")).toEqual({
        status,
        workerId: WORKER,
        runId: RUN,
      });
    }
  });

  it("throws with the function's code when the database refuses, and on an answer it cannot read", async () => {
    await expect(
      leaseWorkerRun(stub({ error: { message: "worker_not_found: no worker", details: "worker_not_found" } }).client, "example-duty"),
    ).rejects.toMatchObject({ name: "WorkerLeaseError", code: "worker_not_found" });
    for (const data of [[], null, [{ status: "leased", run_id: null, worker_id: WORKER, expires_at: null }], [{ status: "odd", run_id: RUN, worker_id: WORKER, expires_at: null }]]) {
      await expect(leaseWorkerRun(stub({ data }).client, "example-duty"), JSON.stringify(data)).rejects.toBeInstanceOf(WorkerLeaseError);
    }
  });

  it("leases nothing for a job whose time bound is over the cap", async () => {
    const { client, rpc } = stub({ data: [] });
    await expect(leaseWorkerRun(client, "example-too-long")).rejects.toMatchObject({ code: "worker_lease_arguments" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("leases nothing for a name that is not an application job", async () => {
    const { client, rpc } = stub({ data: [] });
    await expect(leaseWorkerRun(client, "example-database")).rejects.toMatchObject({ code: "worker_job_not_leasable" });
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("settleWorkerRun", () => {
  it("ends the run with its outcome, counts and error code", async () => {
    const { client, rpc } = stub({ data: RUN });
    await settleWorkerRun(client, { runId: RUN }, "failed", { counts: { organizations: 2 }, errorCode: "pull_failed" });
    expect(rpc).toHaveBeenCalledWith("fn_worker_lease_settle", {
      _run_id: RUN,
      _outcome: "failed",
      _counts: { organizations: 2 },
      _error_code: "pull_failed",
    });
    await settleWorkerRun(client, { runId: RUN }, "succeeded");
    expect(rpc).toHaveBeenLastCalledWith("fn_worker_lease_settle", { _run_id: RUN, _outcome: "succeeded", _counts: null, _error_code: null });
  });

  it("throws with the function's code when the run is no longer open", async () => {
    await expect(
      settleWorkerRun(stub({ error: { message: "worker_run_not_open", details: "worker_run_not_open" } }).client, { runId: RUN }, "succeeded"),
    ).rejects.toMatchObject({ code: "worker_run_not_open" });
  });
});
