/**
 * POST /api/tenants/[id]/access/[accessId]/apps/end — route tests (#273).
 *
 * The caller's client, the role rows and the plugin state are mocked;
 * composeCommunityManagement runs for real on them. The route uses the
 * caller's own client only; who may end whose app is the database
 * function's (client_app_end.test.ts holds that against a database).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const TENANT_ID = "7e580000-0000-4000-8005-000000000001";
const MG_ID = "7e580000-0000-4000-8002-000000000001";
const ORG_ID = "7e580000-0000-4000-8000-000000000001";
const MANAGER_ID = "7e580000-0000-4000-8009-000000000001";
const ACCESS_ID = "7e580000-0000-4000-8008-000000000001";
const CLIENT_ID = "7e580000-0000-4000-800c-000000000001";

type Role = { role: string; scope_type: string; scope_id: string | null };
type PgError = { code?: string; details?: string; message: string };

let currentUser: { id: string } | null;
let roleRows: Role[];
let plugins: Record<string, boolean>;
let tenantRow: { id: string; microgrid_id: string } | null;
let microgridRow: { id: string; communities: { org_id: string } } | null;
let endResult: { data: unknown; error: PgError | null };

const rpcSpy = vi.fn();
const fromSpy = vi.fn();
const createServiceSpy = vi.fn();

function maybeSingleOf<T>(read: () => T) {
  return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: read(), error: null }) }) }) };
}

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      fromSpy(table);
      if (table === "tenants") return maybeSingleOf(() => tenantRow);
      if (table === "microgrids") return maybeSingleOf(() => microgridRow);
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

vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: async (_client: unknown, _org: string, name: string) => plugins[name] ?? true,
}));

import { POST } from "../route";

async function call(id = TENANT_ID, accessId = ACCESS_ID, body: unknown = { client_id: CLIENT_ID }) {
  const res = await POST(
    new NextRequest(`http://localhost/api/tenants/${id}/access/${accessId}/apps/end`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ id, accessId }) }
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  currentUser = { id: MANAGER_ID };
  roleRows = [{ role: "org_manager", scope_type: "org", scope_id: ORG_ID }];
  plugins = { "community-management": true, "tenant-app": true };
  tenantRow = { id: TENANT_ID, microgrid_id: MG_ID };
  microgridRow = { id: MG_ID, communities: { org_id: ORG_ID } };
  endResult = { data: [{ outcome: "ended", sessions_ended: 1, consent_revoked: true }], error: null };
});

const FORBIDDEN = {
  error: "You do not have permission to manage access to this unit.",
  code: "forbidden",
  reason: "forbidden",
};

describe("POST /api/tenants/[id]/access/[accessId]/apps/end", () => {
  it("ends the app by the access row with the caller's own client", async () => {
    expect(await call()).toEqual({ status: 200, body: { sessions_ended: 1, consent_revoked: true } });
    expect(rpcSpy).toHaveBeenCalledWith("fn_client_app_end_for_tenant_access", {
      _tenant_id: TENANT_ID,
      _access_id: ACCESS_ID,
      _client_id: CLIENT_ID,
    });
    expect(createServiceSpy).not.toHaveBeenCalled();
  });

  it("answers a second end, which ends nothing, with 200, and works while the tenant app is off", async () => {
    plugins["tenant-app"] = false;
    endResult = { data: [{ outcome: "ended", sessions_ended: 0, consent_revoked: false }], error: null };
    expect(await call()).toEqual({ status: 200, body: { sessions_ended: 0, consent_revoked: false } });
  });

  it("refuses a caller who is not signed in with 401, before anything else", async () => {
    currentUser = null;
    expect((await call("not-a-uuid")).status).toBe(401);
    expect(fromSpy).not.toHaveBeenCalled();
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["whose rows are all tenant rows", [{ role: "tenant", scope_type: "tenant", scope_id: TENANT_ID }]],
    ["who holds no row", []],
  ])("refuses a caller %s with 403 before reading anything", async (_what, rows) => {
    roleRows = rows;
    expect(await call()).toEqual({ status: 403, body: FORBIDDEN });
    expect(fromSpy).not.toHaveBeenCalled();
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it.each([
    ["not-a-uuid", ACCESS_ID, "tenant_invalid_id"],
    [TENANT_ID, "not-a-uuid", "tenant_access_invalid_id"],
  ])("refuses %s / %s with 400", async (id, accessId, code) => {
    const out = await call(id, accessId);
    expect(out.status).toBe(400);
    expect(out.body.code).toBe(code);
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("refuses a body that is not EndTenantAppBody with 400", async () => {
    for (const body of [{}, { client_id: "nope" }, { client_id: CLIENT_ID, confirmation: { typed: "x", acknowledged: [] } }]) {
      const out = await call(TENANT_ID, ACCESS_ID, body);
      expect(out.status, JSON.stringify(body)).toBe(400);
    }
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("answers an unknown unit with 404 and a microgrid the caller cannot read with 403", async () => {
    tenantRow = null;
    expect(await call()).toEqual({ status: 404, body: { error: "Tenant not found", code: "tenant_not_found" } });
    tenantRow = { id: TENANT_ID, microgrid_id: MG_ID };
    microgridRow = null;
    expect(await call()).toEqual({ status: 403, body: FORBIDDEN });
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("is refused by the community-management gate while that plugin is off", async () => {
    plugins["community-management"] = false;
    const out = await call();
    expect(out.status).toBe(409);
    expect(out.body.code).toBe("community_management_disabled");
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "42501", details: "self", message: "x" }, 409, "tenant_own_app"],
    [{ code: "42501", message: "x" }, 403, "forbidden"],
    [{ code: "P0002", details: "tenant_not_found", message: "x" }, 404, "tenant_not_found"],
    [{ code: "P0002", details: "access_not_found", message: "x" }, 404, "access_not_found"],
    [{ code: "55000", details: "community_management_disabled", message: "x" }, 409, "community_management_disabled"],
    [{ code: "XX000", message: "boom" }, 500, "tenant_end_app_failed"],
  ])("maps the function's %o to %i %s", async (error, status, code) => {
    endResult = { data: null, error };
    const out = await call();
    expect(out.status).toBe(status);
    expect(out.body.code).toBe(code);
  });
});
