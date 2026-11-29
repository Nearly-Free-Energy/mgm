import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { composeOperations, OperationsPlugin } from "../compose";
import { openOrganizationScope } from "@/lib/runtime/scope";

let user: { id: string } | null = { id: "user-1" };
let roles: unknown[] = [];
let pluginRead: "on" | "off" | "unreadable" = "on";
/** Plugins the mocked state read was asked about, in order. */
const asked: string[] = [];

// The real scope opener, wrapped so one test can make it throw.
vi.mock("@/lib/runtime/scope", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime/scope")>();
  return { ...actual, openOrganizationScope: vi.fn(actual.openOrganizationScope) };
});

vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => roles,
}));

vi.mock("@/lib/plugins/state", () => ({
  isPluginEnabledForOrg: async (_supabase: unknown, _org: string, plugin: string) => {
    asked.push(plugin);
    if (pluginRead === "unreadable") throw new Error("db down");
    // Metering is off throughout: investigations record its refusal as
    // evidence (case C14), so composing operations must not ask for it.
    if (plugin === "metering") return false;
    return pluginRead === "on";
  },
}));

const ORG_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_ORG_ID = "550e8400-e29b-41d4-a716-4466554400ff";

const supabase = () => ({ auth: { getUser: async () => ({ data: { user } }) } }) as never;

const manager = (org = ORG_ID) => ({ user_id: "user-1", role: "org_manager", scope_type: "org", scope_id: org });

describe("composeOperations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    asked.length = 0;
    user = { id: "user-1" };
    roles = [manager()];
    pluginRead = "on";
  });

  afterEach(async () => {
    await resetMgmRuntimeForTests();
  });

  it("rejects malformed organization ids", async () => {
    expect(await composeOperations({ supabase: supabase(), organizationId: "not-a-uuid" })).toMatchObject({
      ok: false,
      status: 400,
      code: "operations_invalid_org",
    });
  });

  it("requires authentication", async () => {
    user = null;
    expect(await composeOperations({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 401,
      code: "operations_unauthenticated",
    });
    expect(asked).toEqual([]);
  });

  it.each([
    ["no role at all", []],
    ["a tenant-only account", [{ user_id: "user-1", role: "tenant", scope_type: "tenant", scope_id: ORG_ID }]],
    ["a tenant row whose unit id happens to be the organization's", [{ user_id: "user-1", role: "tenant", scope_type: "org", scope_id: ORG_ID }]],
    ["an org manager of another organization", [manager(OTHER_ORG_ID)]],
  ])("refuses %s with 403 before asking about the plugin", async (_name, held) => {
    roles = held;
    expect(await composeOperations({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_forbidden",
    });
    // A caller without access learns nothing about the organization's plugins.
    expect(asked).toEqual([]);
  });

  it("accepts a super admin", async () => {
    roles = [{ user_id: "user-1", role: "super_admin", scope_type: "org", scope_id: OTHER_ORG_ID }];
    const result = await composeOperations({ supabase: supabase(), organizationId: ORG_ID });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) await result.data.dispose();
  });

  it("refuses with 409 while the operations plugin is off, without opening a scope", async () => {
    pluginRead = "off";
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    expect(await composeOperations({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 409,
      code: "operations_disabled",
    });
    expect(runtime.root.registry.size).toBe(before);
    expect(asked).toEqual(["operations"]);
  });

  it("answers 503, never 409, when the plugin's state cannot be read", async () => {
    pluginRead = "unreadable";
    expect(await composeOperations({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 503,
      code: "operations_gate_unavailable",
    });
  });

  // What a plugin or the database threw while loading can carry text that is
  // not the caller's to read, and a route will serialize this failure.
  it("answers a failed composition with a fixed message and logs only the error's name", async () => {
    const secret = "relation operations_secret_table does not exist (host db.internal.example)";
    vi.mocked(openOrganizationScope).mockRejectedValueOnce(new TypeError(secret));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await composeOperations({ supabase: supabase(), organizationId: ORG_ID });
      expect(result).toMatchObject({ ok: false, status: 500, code: "operations_composition_failed", message: "Could not compose operations." });
      expect(JSON.stringify(result)).not.toContain("operations_secret_table");
      expect(JSON.stringify(log.mock.calls)).not.toContain("operations_secret_table");
      expect(log).toHaveBeenCalledWith("MGM operations composition failed", { name: "TypeError" });
    } finally {
      log.mockRestore();
    }
  });

  it("composes while metering is off: its refusal is evidence, not a refusal to compose", async () => {
    const result = await composeOperations({ supabase: supabase(), organizationId: ORG_ID });
    expect(result).toMatchObject({ ok: true });
    expect(asked).toEqual(["operations"]);
    if (result.ok) await result.data.dispose();
  });

  it("provides a scoped capability and deactivates it on dispose", async () => {
    const result = await composeOperations({ supabase: supabase(), organizationId: ORG_ID });
    if (!result.ok) throw new Error("expected composition");
    expect(result.data.scope).toMatchObject({ organizationId: ORG_ID, userId: "user-1" });

    await result.data.dispose();
    expect(await result.data.operations.cancelInvestigation("550e8400-e29b-41d4-a716-446655440010")).toMatchObject({
      ok: false,
      code: "operations_composition_disposed",
    });
  });

  it("leaves the root as it found it once disposed", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const result = await composeOperations({ supabase: supabase(), organizationId: ORG_ID });
    if (!result.ok) throw new Error("expected composition");
    expect(runtime.root.registry.size).toBeGreaterThan(before);
    await result.data.dispose();
    expect(runtime.root.registry.size).toBe(before);
  });
});

describe("OperationsPlugin", () => {
  afterEach(async () => {
    await resetMgmRuntimeForTests();
  });

  it("refuses a request that carries no user", async () => {
    const scope = await openOrganizationScope({ organizationId: ORG_ID, userId: null, roles: [], supabase: {} as never });
    try {
      await expect(scope.load(OperationsPlugin, { repository: {} as never, metering: {} as never })).rejects.toThrow(
        "Operations requires an authenticated user"
      );
    } finally {
      await scope.dispose();
    }
  });
});
