/**
 * The workers view's model (../workers-model.ts, #462): each worker's
 * state, its flags as RFC #398 § 4.8 and § 4.11 set them, worked out
 * against the database's now(), and the actions on a duty's row; and the
 * loader's refusal of anyone but a super admin (../surface/workers.ts).
 */
import { describe, expect, it, vi } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { InstallationRequest } from "@/lib/gui/surface";
import type { UserRoleRecord } from "@/lib/types/domain";
import { loadWorkers, WORKERS_REFUSED, workerInInstallation, workerOrganization } from "../surface/workers";
import {
  buildWorkersModel,
  eligibleAgeAtCheck,
  PAUSE_WORKER_ACTION,
  RESUME_WORKER_ACTION,
  span,
  workerCheck,
  workerFlags,
  workerState,
  WORKERS_KEYS,
  type WorkerStatusRow,
} from "../workers-model";

const fmt = createFmt({ locale: "en-GB" });
const NOW = "2026-12-09T10:00:00.000Z";
const before = (seconds: number) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();
const after = (seconds: number) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();

const row = (o: Partial<WorkerStatusRow> = {}): WorkerStatusRow => ({
  worker_id: "e6e6e6e6-0000-4000-8000-000000000001",
  job: "a-duty",
  scope_type: "installation",
  org_id: null,
  label: "A duty",
  created_at: before(86_400),
  paused_at: null,
  paused_until: null,
  ended_at: null,
  failures_in_a_row: 0,
  failure_limit: 3,
  last_run_started_at: before(60),
  last_run_ended_at: before(60),
  last_run_outcome: "succeeded",
  last_run_error_code: null,
  oldest_eligible_seconds: null,
  oldest_eligible_at: null,
  checked_at: NOW,
  ...o,
});
const EVERY_FIVE = { schedule: "*/5 * * * *" };

describe("workerState", () => {
  it("counts a pause only while its end is ahead of the database's now", () => {
    expect(workerState(row())).toBe("active");
    expect(workerState(row({ paused_at: before(60), paused_until: after(1) }))).toBe("paused");
    expect(workerState(row({ paused_at: before(60), paused_until: NOW }))).toBe("pause_lapsed");
    expect(workerState(row({ ended_at: before(10), scope_type: "org" }))).toBe("ended");
  });
});

describe("workerFlags", () => {
  it("flags failures in a row at the job's limit, not below it, and not without a limit", () => {
    expect(workerFlags(row({ failures_in_a_row: 2 }), EVERY_FIVE).failing).toBe(false);
    expect(workerFlags(row({ failures_in_a_row: 3 }), EVERY_FIVE).failing).toBe(true);
    expect(workerFlags(row({ failures_in_a_row: 9, failure_limit: null }), EVERY_FIVE).failing).toBe(false);
  });

  it("flags no recorded run within three schedule intervals, from the last run's end or else the worker's creation", () => {
    expect(workerFlags(row({ last_run_ended_at: before(15 * 60) }), EVERY_FIVE)).toMatchObject({ stopped: false, interval: 300 });
    expect(workerFlags(row({ last_run_ended_at: before(15 * 60 + 1) }), EVERY_FIVE)).toMatchObject({ stopped: true, stoppedFor: 901 });
    expect(workerFlags(row({ last_run_ended_at: null, created_at: before(10 * 60) }), EVERY_FIVE).stopped).toBe(false);
    expect(workerFlags(row({ last_run_ended_at: null, created_at: before(16 * 60) }), EVERY_FIVE).stopped).toBe(true);
  });

  it("does not judge a job WORKER_JOBS does not list, a schedule it cannot read, or an ended worker", () => {
    const old = { last_run_ended_at: before(86_400) };
    expect(workerFlags(row(old), undefined)).toMatchObject({ stopped: false, stoppedFor: null, interval: null });
    expect(workerFlags(row(old), { schedule: "@hourly" })).toMatchObject({ stopped: false, interval: null });
    expect(workerFlags(row({ ...old, ended_at: before(10) }), EVERY_FIVE)).toMatchObject({ stopped: false, stoppedFor: null });
  });

  it("flags the oldest eligible row over a day old at the check, not at a day", () => {
    const reported = (seconds: number, endedAgo: number) =>
      row({ oldest_eligible_seconds: seconds, oldest_eligible_at: before(endedAgo) });
    expect(workerFlags(reported(86_400, 0), EVERY_FIVE)).toMatchObject({ behind: false, eligibleAge: 86_400 });
    expect(workerFlags(reported(86_401, 0), EVERY_FIVE)).toMatchObject({ behind: true, eligibleAge: 86_401 });
    expect(workerFlags(row(), EVERY_FIVE)).toMatchObject({ behind: false, eligibleAge: null });
  });

  it("ages the reported row by the time since its run ended, so a backlog that builds while the worker is paused or skipping is flagged", () => {
    // 23 hours old when the last succeeded run ended; every run since skipped.
    const skipping = (endedAgo: number) =>
      row({ oldest_eligible_seconds: 82_800, oldest_eligible_at: before(endedAgo), last_run_outcome: "skipped" });
    expect(workerFlags(skipping(3_600), EVERY_FIVE)).toMatchObject({ behind: false, eligibleAge: 86_400 });
    expect(workerFlags(skipping(3_601), EVERY_FIVE)).toMatchObject({ behind: true, eligibleAge: 86_401 });
    expect(eligibleAgeAtCheck(row({ oldest_eligible_seconds: 82_800, oldest_eligible_at: before(7_200) }))).toBe(90_000);
  });

  it("names the most urgent flag", () => {
    const flags = { failing: false, stopped: false, behind: false, stoppedFor: null, interval: null, eligibleAge: null };
    expect(workerCheck(flags)).toBe("ok");
    expect(workerCheck({ ...flags, behind: true })).toBe("behind");
    expect(workerCheck({ ...flags, behind: true, stopped: true })).toBe("stopped");
    expect(workerCheck({ ...flags, behind: true, stopped: true, failing: true })).toBe("failing");
  });
});

describe("span", () => {
  it.each([
    [0, "0 s"],
    [59, "59 s"],
    [60, "1 min"],
    [3_599, "59 min"],
    [3_600, "1 h"],
    [3_900, "1 h 5 min"],
    [86_400, "1 d"],
    [90_000, "1 d 1 h"],
  ])("%i seconds read %s", (seconds, text) => expect(span(seconds)).toBe(text));
});

describe("buildWorkersModel", () => {
  const JOBS = { "a-duty": EVERY_FIVE, "an-org-job": EVERY_FIVE };
  const build = (workers: WorkerStatusRow[]) => buildWorkersModel({ workers, jobs: JOBS, fmt });

  it("offers Pause on an active duty and Resume on a paused one, each with its job, and nothing on an organization worker", () => {
    const model = build([
      row(),
      row({ worker_id: "e6e6e6e6-0000-4000-8000-000000000002", paused_at: before(60), paused_until: after(3_600) }),
      row({ worker_id: "e6e6e6e6-0000-4000-8000-000000000003", paused_at: before(7_200), paused_until: before(60) }),
      row({ worker_id: "e6e6e6e6-0000-4000-8000-000000000004", job: "an-org-job", scope_type: "org", org_id: "o" }),
    ]);
    expect(model.body.rows.map((r) => r.actions)).toEqual([
      [{ action: PAUSE_WORKER_ACTION, params: {}, prefill: { job: "a-duty", hours: 1 } }],
      [{ action: RESUME_WORKER_ACTION, params: {}, prefill: { job: "a-duty" } }],
      [{ action: PAUSE_WORKER_ACTION, params: {}, prefill: { job: "a-duty", hours: 1 } }],
      [],
    ]);
    expect(model.body.rows.map((r) => r.cells.state.text)).toEqual(["Active", "Paused", "Pause ended", "Active"]);
  });

  it("emits only its declared keys, and every flag in words", () => {
    const model = build([
      row({
        failures_in_a_row: 4,
        last_run_outcome: "failed",
        last_run_error_code: "statement_timeout",
        last_run_ended_at: before(3_600),
        // A day old when its run ended an hour before the check.
        oldest_eligible_seconds: 86_400,
        oldest_eligible_at: before(3_600),
        paused_at: before(60),
        paused_until: "2026-12-09T12:00:00.000Z",
      }),
    ]);
    const [only] = model.body.rows;
    expect(Object.keys(only.cells).sort()).toEqual([...WORKERS_KEYS].sort());
    expect(only.cells.check).toMatchObject({ t: "status", v: "failing", text: "Failing" });
    expect(only.cells.outcome).toMatchObject({ t: "status", v: "failed" });
    expect(only.cells.failures).toMatchObject({ t: "number", v: 4 });
    expect(only.cells.flags.text).toBe(
      "4 failed runs in a row (limit 3). No recorded run in 1 h; it runs every 5 min. " +
        "Oldest eligible row 1 d 1 h old (limit 1 d). Paused until 9 Dec 2026, 12:00 UTC.",
    );
    expect(model.subtitle).toBe("Checked 9 Dec 2026, 10:00 UTC");
  });

  it("shows an empty state with no action when the installation has no worker", () => {
    const model = build([]);
    expect(model.body.rows).toEqual([]);
    expect(model.body.empty.action).toBeUndefined();
    expect(model.body.empty.title).toBe("No workers yet");
    expect(model.subtitle).toBeUndefined();
  });
});

describe("the loader and the org.worker kind", () => {
  const roles = (role: string) => [{ role, scope_type: "org", scope_id: null }] as unknown as UserRoleRecord[];
  const request = (role: string, client: Record<string, unknown>) =>
    ({ roles: roles(role), supabase: client, fmt }) as unknown as InstallationRequest;

  it("refuses anyone but a super admin before it reads", async () => {
    const rpc = vi.fn();
    expect(await loadWorkers(request("org_manager", { rpc }))).toEqual({ ok: false, status: 403, message: WORKERS_REFUSED });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reads through fn_worker_status for a super admin, and answers 503 when it cannot", async () => {
    const rpc = vi.fn(async () => ({ data: [row()], error: null }));
    const loaded = await loadWorkers(request("super_admin", { rpc }));
    expect(rpc).toHaveBeenCalledWith("fn_worker_status");
    expect(loaded.ok && loaded.model.body.rows).toHaveLength(1);
    const failing = vi.fn(async () => ({ data: null, error: { message: "x" } }));
    expect(await loadWorkers(request("super_admin", { rpc: failing }))).toMatchObject({ ok: false, status: 503 });
  });

  it("resolves a worker to its organization, and holds a duty in the installation for a super admin only", async () => {
    const client = (data: unknown) => {
      const maybeSingle = vi.fn(async () => ({ data, error: null }));
      const eq = vi.fn(() => ({ maybeSingle }));
      return { from: vi.fn(() => ({ select: vi.fn(() => ({ eq })) })) };
    };
    const id = "e6e6e6e6-0000-4000-8000-000000000001";
    expect(await workerOrganization(request("org_manager", client({ scope_type: "org", org_id: "o" })), id)).toBe("o");
    expect(await workerOrganization(request("super_admin", client({ scope_type: "installation", org_id: null })), id)).toBeNull();
    expect(await workerOrganization(request("super_admin", client(null)), "not-a-uuid")).toBeNull();
    expect(await workerInInstallation(request("super_admin", client({ scope_type: "installation", org_id: null })), id)).toBe(true);
    expect(await workerInInstallation(request("super_admin", client({ scope_type: "org", org_id: "o" })), id)).toBe(false);
    expect(await workerInInstallation(request("org_manager", client({ scope_type: "installation", org_id: null })), id)).toBe(false);
  });
});
