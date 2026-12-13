/**
 * POST /api/users/[id]/apps/end — route tests (#273).
 *
 * The caller's client and role rows are mocked. The route reads with the
 * caller's own client only; who may end whose app is the database
 * function's (client_app_end.test.ts holds that against a database).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const CALLER_ID = "7e570000-0000-4000-8009-000000000001";
const TARGET_ID = "7e570000-0000-4000-8009-000000000002";
const CLIENT_ID = "7e570000-0000-4000-800c-000000000001";

type Role = { role: string; scope_type: string; scope_id: string | null };
type PgError = { code?: string; details?: string; message: string };

let currentUser: { id: string } | null;
let roleRows: Role[];
let endResult: { data: unknown; error: PgError | null };

const rpcSpy = vi.fn();
const fromSpy = vi.fn();
const createServiceSpy = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      fromSpy(table);
      throw new Error(`Unexpected table: ${table}`);
    },
    rpc: async (fn: string, args: unknown) => {
      rpcSpy(fn, args);
      return endResult;
    },
    auth: { getUser: async () => ({ data: { user: currentUser }, error: null }) },
  }),
}));

vi.mock("@/lib/supabase/service", () => ({
  createServiceClient: () => {
    createServiceSpy();
    throw new Error("the end route must not use the service role");
  },
}));

vi.mock("@/lib/auth/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/access")>()),
  getCurrentUserRoles: async () => roleRows,
}));

import { POST } from "../route";

async function call(id = TARGET_ID, body: unknown = { client_id: CLIENT_ID }) {
  const res = await POST(
    new NextRequest(`http://localhost/api/users/${id}/apps/end`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) }
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  currentUser = { id: CALLER_ID };
  roleRows = [{ role: "super_admin", scope_type: "org", scope_id: null }];
  endResult = { data: [{ outcome: "ended", sessions_ended: 2, consent_revoked: true }], error: null };
});

describe("POST /api/users/[id]/apps/end", () => {
  it("ends the app with the caller's own client and answers what it ended", async () => {
    const out = await call();
    expect(out).toEqual({ status: 200, body: { sessions_ended: 2, consent_revoked: true } });
    expect(rpcSpy).toHaveBeenCalledWith("fn_client_app_end_for_user", { _user_id: TARGET_ID, _client_id: CLIENT_ID });
    expect(createServiceSpy).not.toHaveBeenCalled();
  });

  it("answers a second end, which ends nothing, with 200", async () => {
    endResult = { data: [{ outcome: "ended", sessions_ended: 0, consent_revoked: false }], error: null };
    expect(await call()).toEqual({ status: 200, body: { sessions_ended: 0, consent_revoked: false } });
  });

  it("accepts the host's ceremony confirmation", async () => {
    expect((await call(TARGET_ID, { client_id: CLIENT_ID, confirmation: { acknowledged: [] } })).status).toBe(200);
  });

  it("refuses a caller who is not signed in with 401, before anything else", async () => {
    currentUser = null;
    expect(await call("not-a-uuid", {})).toEqual({ status: 401, body: { error: "Authentication required.", code: "unauthenticated" } });
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["whose rows are all tenant rows", [{ role: "tenant", scope_type: "tenant", scope_id: "7e570000-0000-4000-8005-000000000001" }]],
    ["who holds no row", []],
  ])("refuses a caller %s with 403 before reading anything", async (_what, rows) => {
    roleRows = rows;
    expect(await call()).toEqual({
      status: 403,
      body: { error: "You do not have permission to end this person's apps.", code: "forbidden" },
    });
    expect(rpcSpy).not.toHaveBeenCalled();
    expect(fromSpy).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a UUID and a body that is not EndUserAppBody with 400", async () => {
    expect((await call("not-a-uuid")).body).toMatchObject({ code: "invalid_id" });
    expect((await call("not-a-uuid")).status).toBe(400);
    for (const body of [{}, { client_id: "nope" }, { client_id: CLIENT_ID, extra: 1 }, "not json"]) {
      const out = await call(TARGET_ID, body);
      expect(out.status, JSON.stringify(body)).toBe(400);
      expect(out.body.code).toBe("invalid_body");
    }
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("answers the caller's own id with 409 own_app", async () => {
    endResult = { data: null, error: { code: "42501", details: "self", message: "Revoke your own apps from Connected apps." } };
    expect(await call()).toEqual({ status: 409, body: { error: "Revoke your own apps from Connected apps.", code: "own_app" } });
  });

  it("answers a person the caller may not reach with 403", async () => {
    endResult = { data: null, error: { code: "42501", message: "no" } };
    expect(await call()).toEqual({
      status: 403,
      body: { error: "You do not have permission to end this person's apps.", code: "forbidden" },
    });
  });

  it("answers anything else with 500 end_app_failed", async () => {
    endResult = { data: null, error: { code: "XX000", message: "boom" } };
    expect(await call()).toEqual({ status: 500, body: { error: "Could not end this app. Retry the request.", code: "end_app_failed" } });
  });
});
