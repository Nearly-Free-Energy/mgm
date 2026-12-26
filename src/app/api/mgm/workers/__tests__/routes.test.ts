/**
 * POST /api/mgm/workers/pause and POST /api/mgm/workers/resume — route
 * tests (#462).
 *
 * The caller's client and role rows are mocked. The routes write only
 * through fn_worker_pause and fn_worker_resume with the caller's own client;
 * who may pause or resume what is the functions' (worker_pause_and_view.test.ts
 * holds that against a database, and repeat/organization-directory.ts sends
 * each action twice to its route).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Role = { role: string; scope_type: string; scope_id: string | null };
type PgError = { code?: string; details?: string; message: string };

let currentUser: { id: string } | null;
let roleRows: Role[];
let result: { data: unknown; error: PgError | null };

const rpcSpy = vi.fn();
const createServiceSpy = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (fn: string, args: unknown) => {
      rpcSpy(fn, args);
      return result;
    },
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
  }),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    createServiceSpy();
    throw new Error("the worker routes must not use the service role");
  },
}));

vi.mock("@/lib/auth/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/access")>()),
  getCurrentUserRoles: async () => roleRows,
}));

import { POST as pause } from "../pause/route";
import { POST as resume } from "../resume/route";

async function call(route: typeof pause, path: string, body: unknown) {
  const res = await route(
    new NextRequest(`http://localhost/api/mgm/workers/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const UNTIL = "2026-12-09T12:00:00+00:00";

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = { id: "e6e60000-0000-4000-8009-000000000001" };
  roleRows = [{ role: "super_admin", scope_type: "org", scope_id: null }];
  result = { data: [{ outcome: "paused", paused_until: UNTIL }], error: null };
});

describe("POST /api/mgm/workers/pause", () => {
  it("pauses the job's duty with the caller's own client and answers its end", async () => {
    expect(await call(pause, "pause", { job: "a-duty", hours: 2 })).toEqual({
      status: 200,
      body: { outcome: "paused", paused_until: UNTIL },
    });
    expect(rpcSpy).toHaveBeenCalledWith("fn_worker_pause", { _job: "a-duty", _hours: 2 });
    expect(createServiceSpy).not.toHaveBeenCalled();
  });

  it("answers 200 already_paused for a duty already paused", async () => {
    result = { data: [{ outcome: "already_paused", paused_until: UNTIL }], error: null };
    expect(await call(pause, "pause", { job: "a-duty", hours: 2 })).toEqual({
      status: 200,
      body: { outcome: "already_paused", paused_until: UNTIL },
    });
  });

  it("refuses no session (401) and anyone but a super admin (403) before the body is read or the database asked", async () => {
    currentUser = null;
    expect(await call(pause, "pause", "not json")).toMatchObject({ status: 401, body: { code: "unauthenticated" } });
    currentUser = { id: "e6e60000-0000-4000-8009-000000000002" };
    for (const rows of [
      [{ role: "org_manager", scope_type: "org", scope_id: "e6e60000-0000-4000-8000-00000000000a" }],
      [{ role: "tenant", scope_type: "tenant", scope_id: "e6e60000-0000-4000-8005-00000000000a" }],
      [],
    ]) {
      roleRows = rows;
      expect(await call(pause, "pause", "not json")).toMatchObject({ status: 403, body: { code: "forbidden" } });
    }
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("refuses a body its schema refuses with 400, before the database is asked", async () => {
    for (const body of [{ job: "a-duty", hours: 0 }, { job: "a-duty" }, { job: "a-duty", hours: 1, org_id: "x" }, "[]"]) {
      expect((await call(pause, "pause", body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("maps the function's refusals by DETAIL and SQLSTATE, never by the HTTP status", async () => {
    const cases: [PgError, number, string][] = [
      [{ code: "P0002", details: "worker_not_found", message: "x" }, 404, "worker_not_found"],
      [{ code: "55000", details: "worker_ended", message: "x" }, 409, "worker_ended"],
      [{ code: "55000", details: "worker_plugin_disabled", message: "x" }, 409, "worker_plugin_disabled"],
      [{ code: "22023", details: "worker_pause_hours", message: "x" }, 400, "worker_pause_hours"],
      [{ code: "42501", message: "x" }, 403, "forbidden"],
      [{ code: "XX000", message: "x" }, 500, "worker_pause_failed"],
    ];
    for (const [error, status, code] of cases) {
      result = { data: null, error };
      expect(await call(pause, "pause", { job: "a-duty", hours: 1 }), code).toMatchObject({ status, body: { code } });
    }
  });
});

describe("POST /api/mgm/workers/resume", () => {
  it("resumes the job's duty, and answers not_paused for one that is not paused", async () => {
    result = { data: [{ outcome: "resumed" }], error: null };
    expect(await call(resume, "resume", { job: "a-duty" })).toEqual({ status: 200, body: { outcome: "resumed" } });
    expect(rpcSpy).toHaveBeenCalledWith("fn_worker_resume", { _job: "a-duty" });
    result = { data: [{ outcome: "not_paused" }], error: null };
    expect(await call(resume, "resume", { job: "a-duty" })).toEqual({ status: 200, body: { outcome: "not_paused" } });
    expect(createServiceSpy).not.toHaveBeenCalled();
  });

  it("refuses anyone but a super admin, a body with hours, and maps an unknown job to 404", async () => {
    roleRows = [{ role: "org_manager", scope_type: "org", scope_id: "e6e60000-0000-4000-8000-00000000000a" }];
    expect(await call(resume, "resume", { job: "a-duty" })).toMatchObject({ status: 403, body: { code: "forbidden" } });
    roleRows = [{ role: "super_admin", scope_type: "org", scope_id: null }];
    expect((await call(resume, "resume", { job: "a-duty", hours: 1 })).status).toBe(400);
    result = { data: null, error: { code: "P0002", details: "worker_not_found", message: "x" } };
    expect(await call(resume, "resume", { job: "a-duty" })).toMatchObject({ status: 404, body: { code: "worker_not_found" } });
    result = { data: [], error: null };
    expect(await call(resume, "resume", { job: "a-duty" })).toMatchObject({ status: 500, body: { code: "worker_resume_failed" } });
  });
});
