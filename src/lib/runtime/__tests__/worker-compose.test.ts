/**
 * composeWorker (../worker.ts, RFC #398 § 4.5 and § 5): one scope for one
 * leased run, one worker and one organization, with the worker audience. No
 * job exists yet, so WORKER_JOBS is replaced with test jobs, and the
 * plugin's state is answered by a stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Context, Plugin } from "cordis";

vi.mock("../worker-jobs", async () => ({ WORKER_JOBS: (await import("./worker-test-jobs")).TEST_WORKER_JOBS }));
const state = vi.hoisted(() => ({ enabled: vi.fn() }));
vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: state.enabled,
}));

import { resetMgmRuntimeForTests } from "../root";
import { requireOrganizationAudience } from "../services";
import { composeWorker } from "../worker";
import type { WorkerLease } from "../worker-lease";

const ORG = "550e8400-e29b-41d4-a716-44665544000a";
const OTHER_ORG = "550e8400-e29b-41d4-a716-44665544000b";
const client = { auth: {} } as unknown as SupabaseClient;

const lease = (job: string, over: Partial<WorkerLease> = {}): WorkerLease => ({
  workerId: "550e8400-e29b-41d4-a716-446655440001",
  job,
  runId: "550e8400-e29b-41d4-a716-446655440002",
  organizationId: null,
  leaseExpiresAt: "2026-12-08T10:02:30Z",
  deadline: 10_000,
  ...over,
});

beforeEach(() => {
  state.enabled.mockReset();
  state.enabled.mockResolvedValue(true);
});

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("composeWorker", () => {
  it("opens a worker scope for the leased run's worker and the organization, with no person and no roles", async () => {
    const result = await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: ORG, now: () => 0 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      const request = result.data.scope.request;
      expect(request).toMatchObject({
        organizationId: ORG,
        userId: null,
        roles: [],
        audience: "worker",
        worker: { workerId: lease("x").workerId, job: "example-duty", runId: lease("x").runId },
      });
      expect(request.supabase).toBe(client);
      expect(Object.isFrozen(request.worker)).toBe(true);
      expect(result.data.scope.ctx.get("mgmRequest")).toBe(request);
    } finally {
      await result.data.dispose();
    }
    expect(state.enabled).toHaveBeenCalledWith(client, ORG, "operations");
  });

  it("takes no work from an organization whose plugin is off, or whose state cannot be read, for a job that skips", async () => {
    state.enabled.mockResolvedValueOnce(false);
    expect(await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: ORG, now: () => 0 })).toEqual({
      ok: false,
      reason: "plugin_off",
    });
    state.enabled.mockRejectedValueOnce(new Error("read failed"));
    expect(await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: ORG, now: () => 0 })).toEqual({
      ok: false,
      reason: "plugin_state_unavailable",
    });
  });

  it("does not ask the plugin's state for a job that runs while it is off", async () => {
    state.enabled.mockResolvedValue(false);
    const result = await composeWorker({ supabase: client, lease: lease("example-remove"), organizationId: ORG, now: () => 0 });
    expect(result.ok).toBe(true);
    if (result.ok) await result.data.dispose();
    expect(state.enabled).not.toHaveBeenCalled();
  });

  it("refuses an organization id that is not a UUID, a lease of no application job, and a run past its time bound", async () => {
    expect(await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: "org-a", now: () => 0 })).toEqual({
      ok: false,
      reason: "invalid_org",
    });
    for (const job of ["example-database", "no-such-job"]) {
      expect(await composeWorker({ supabase: client, lease: lease(job), organizationId: ORG, now: () => 0 }), job).toEqual({
        ok: false,
        reason: "not_application_job",
      });
    }
    expect(await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: ORG, now: () => 10_000 })).toEqual({
      ok: false,
      reason: "time_bound_passed",
    });
    expect(state.enabled).not.toHaveBeenCalled();
  });

  it("opens an organization job's scope for its worker's own organization only", async () => {
    const own = await composeWorker({ supabase: client, lease: lease("example-org", { organizationId: ORG }), organizationId: ORG.toUpperCase(), now: () => 0 });
    expect(own.ok).toBe(true);
    if (own.ok) await own.data.dispose();
    expect(
      await composeWorker({ supabase: client, lease: lease("example-org", { organizationId: ORG }), organizationId: OTHER_ORG, now: () => 0 }),
    ).toEqual({ ok: false, reason: "other_organization" });
  });

  it("loads a plugin into the scope only when it opts in for the run's job by name", async () => {
    const optIn = (jobs: readonly string[]) =>
      ({
        name: `example-opt-in-${jobs.join("-") || "none"}`,
        inject: ["mgmRequest"],
        apply(ctx: Context) {
          requireOrganizationAudience(ctx.mgmRequest, "The example", { workerJobs: jobs });
        },
      }) satisfies Plugin.Object<void>;
    const result = await composeWorker({ supabase: client, lease: lease("example-duty"), organizationId: ORG, now: () => 0 });
    if (!result.ok) throw new Error("no scope");
    try {
      await expect(result.data.scope.load(optIn([]))).rejects.toThrow(
        "The example loads only into an organization's request, not one for audience worker (job example-duty)",
      );
      await expect(result.data.scope.load(optIn(["example-remove"]))).rejects.toThrow("not one for audience worker");
      await expect(result.data.scope.load(optIn(["example-duty"]))).resolves.toBeDefined();
    } finally {
      await result.data.dispose();
    }
  });
});
