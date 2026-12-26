/**
 * POST /api/workers/notifying-deliver against a live local Supabase (NTF 2,
 * #469; RFC #454 § 5.2, § 8 "The routes"): the real lease, the job's real
 * worker functions through the real repository, and the run recorded on the
 * job's worker.
 *   - a run with nothing due is leased, prunes, reads the due list, settles
 *     succeeded with its counts and requests the heartbeat;
 *   - a second run while one holds a live lease is answered `busy` and
 *     records nothing;
 *   - a paused worker is answered `paused`, with a skipped run recorded;
 *   - refused without the scheduler's header, or with it as a bearer token,
 *     before any run is leased.
 *
 * No topic is registered yet, so nothing can be due here: claiming,
 * rendering and settling a delivery are notifying_deliver.test.ts's (the SQL,
 * in rolled-back owner blocks) and ../../../../../lib/notifying/__tests__
 * (the TypeScript, with a test topic).
 *
 * The route's service client is the suite's own, minted from the JWT secret,
 * so it runs in CI, which exports no service-role key. The heartbeat is a
 * spy.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let svc: SupabaseClient | null = null;
const heartbeat = vi.hoisted(() => vi.fn(async () => true));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    if (!svc) throw new Error("[notifying-deliver route] no service client");
    return svc;
  },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/notifying/heartbeat", () => ({ requestNotifyingHeartbeat: heartbeat }));

import { POST } from "../route";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

const SECRET = "route-db-scheduler-secret";
const JOB = "notifying-deliver";
const EMAIL = { superAdmin: `deliver-route-sa-${Date.now()}@test.local` };
let superAdmin: TestUser;

const request = (headers: Record<string, string> = { "x-mgm-scheduler-secret": SECRET }) =>
  new NextRequest("https://mgm.test/api/workers/notifying-deliver", { method: "POST", headers });

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[notifying-deliver route] owner query failed: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

type RunRow = { id: string; outcome: string | null; counts: Record<string, number> | null; error_code: string | null };

const runs = () =>
  ownerRows<RunRow>(
    `SELECT r.id, r.outcome, r.counts, r.error_code FROM public.mgm_worker_runs r
       JOIN public.mgm_workers w ON w.id = r.worker_id WHERE w.job = '${JOB}' ORDER BY r.started_at, r.ended_at NULLS LAST`,
  );

desc("POST /api/workers/notifying-deliver (database)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupTestData({ orgIds: [], userEmails: Object.values(EMAIL) });
    superAdmin = await createTestUser({ email: EMAIL.superAdmin, role: "super_admin" });
  }, 120_000);

  afterAll(async () => {
    if (skip) return;
    // Leave the worker unpaused for every other suite.
    await superAdmin.client.rpc("fn_worker_resume", { _job: JOB });
    await cleanupTestData({ orgIds: [], userEmails: Object.values(EMAIL) });
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv("MGM_SCHEDULER_SECRET", SECRET);
    heartbeat.mockClear();
  });

  afterEach(() => vi.unstubAllEnvs());

  it("refuses a request without the scheduler's header, or with the secret as a bearer token, before leasing", async () => {
    const before = runs().length;
    expect((await POST(request({}))).status).toBe(403);
    expect((await POST(request({ authorization: `Bearer ${SECRET}` }))).status).toBe(403);
    expect(runs().length).toBe(before);
  });

  it("leases a run with nothing due, prunes, settles it succeeded with its counts and requests the heartbeat", async () => {
    const before = runs().length;
    const res = await POST(request());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ status: "leased", outcome: "succeeded", counts: { organizations: 0, claimed: 0, sent: 0 } });
    const after = runs();
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatchObject({ outcome: "succeeded", error_code: null, counts: body.counts });
    expect(heartbeat).toHaveBeenCalledTimes(1);
  });

  it("answers busy, recording nothing, while another run holds a live lease", async () => {
    const held = await svc!.rpc("fn_worker_lease", { _job: JOB, _time_bound_seconds: 30 });
    expect(held.error).toBeNull();
    const heldRun = (held.data as { status: string; run_id: string }[])[0];
    expect(heldRun.status).toBe("leased");
    try {
      const before = runs().length;
      const res = await POST(request());
      expect(await res.json()).toEqual({ status: "busy" });
      expect(runs().length).toBe(before);
      expect(heartbeat).not.toHaveBeenCalled();
    } finally {
      const settled = await svc!.rpc("fn_worker_lease_settle", { _run_id: heldRun.run_id, _outcome: "succeeded" });
      expect(settled.error).toBeNull();
    }
  });

  it("answers paused for a paused worker, with a skipped run recorded, and works again once resumed", async () => {
    const paused = await superAdmin.client.rpc("fn_worker_pause", { _job: JOB, _hours: 1 });
    expect(paused.error).toBeNull();
    try {
      const before = runs().length;
      expect(await (await POST(request())).json()).toEqual({ status: "paused" });
      const after = runs();
      expect(after.length).toBe(before + 1);
      expect(after.at(-1)).toMatchObject({ outcome: "skipped" });
      expect(heartbeat).not.toHaveBeenCalled();
    } finally {
      const resumed = await superAdmin.client.rpc("fn_worker_resume", { _job: JOB });
      expect(resumed.error).toBeNull();
    }
    expect(await (await POST(request())).json()).toMatchObject({ status: "leased", outcome: "succeeded" });
  });
});
