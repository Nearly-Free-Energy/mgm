/**
 * composeOperationsReader (#133 A2-13, docs/investigation-evidence.md § 10):
 * the composer that reads stored investigations while the operations plugin
 * is off. It authorizes the organization first, asks the plugin gate never,
 * and hands out the capability's read steps and nothing that writes.
 *
 * The database-backed half (the real policies, the plugin off in the
 * database) is in operations.db.test.ts.
 */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { Operation } from "@/lib/types/domain";
import { composeOperationsReader, type OperationsReaderComposition } from "../compose";
import type { OperationsCapabilityContract, OperationsReaderContract, OperationsRepository } from "../repository";

let user: { id: string } | null = { id: "user-1" };
let roles: unknown[] = [];
/** Plugin states the mocked read was asked about: a read composer asks none. */
const asked: string[] = [];
/** Every repository method called, by name. */
const called: string[] = [];

vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => roles,
}));

vi.mock("@/lib/plugins/state", () => ({
  isPluginEnabledForOrg: async (_supabase: unknown, _org: string, plugin: string) => {
    asked.push(plugin);
    return false;
  },
}));

const ORG_ID = "550e8400-e29b-41d4-a716-446655440000";
const OTHER_ORG_ID = "550e8400-e29b-41d4-a716-4466554400ff";
const MICROGRID = "550e8400-e29b-41d4-a716-446655440002";
const OP = "550e8400-e29b-41d4-a716-446655440010";

const row = (over: Partial<Operation> = {}): Operation => ({
  id: OP,
  microgrid_id: MICROGRID,
  org_id: ORG_ID,
  window_date: "2026-11-10",
  window_tz: "Africa/Kampala",
  window_zone: "microgrid",
  status: "completed",
  failure_code: null,
  result: null,
  result_size: null,
  created_by: "user-1",
  created_at: "2026-11-11T08:00:00Z",
  ended_by: "user-1",
  ended_at: "2026-11-11T08:01:00Z",
  ...over,
});

// The Supabase repository, replaced by one that records what is called on
// it: the plugin is off throughout, so a read that reaches `isPluginEnabled`
// or any write function shows here.
vi.mock("../infrastructure/supabase-repository", () => {
  const track = <T>(name: string, value: T) =>
    vi.fn(async () => {
      called.push(name);
      return value;
    });
  return {
    createSupabaseOperationsRepository: (): OperationsRepository =>
      ({
        isPluginEnabled: track("isPluginEnabled", false),
        getMicrogridOrganization: track("getMicrogridOrganization", { microgridId: MICROGRID, orgId: ORG_ID }),
        getMicrogridTimezone: track("getMicrogridTimezone", "Africa/Kampala"),
        getOperation: track("getOperation", row()),
        getEvidenceSummaries: track("getEvidenceSummaries", []),
        getEvidence: track("getEvidence", []),
        listOperations: track("listOperations", [row()]),
        getAgentRun: track("getAgentRun", null),
        countAgentRunsSince: track("countAgentRunsSince", 0),
        reserveAgentRun: track("reserveAgentRun", { data: null, error: { message: "x" } }),
        finishAgentRun: track("finishAgentRun", { data: null, error: { message: "x" } }),
        createOperation: track("createOperation", { data: row(), error: null }),
        captureEvidence: track("captureEvidence", { data: null, error: { message: "x" } }),
        recordResult: track("recordResult", { data: row(), error: null }),
        transition: track("transition", { data: row(), error: null }),
      }) as never,
  };
});

const supabase = () => ({ auth: { getUser: async () => ({ data: { user } }) } }) as never;
const manager = (org = ORG_ID) => ({ user_id: "user-1", role: "org_manager", scope_type: "org", scope_id: org });

const WRITES = [
  "createInvestigation",
  "captureEvidence",
  "writeResult",
  "cancelInvestigation",
  "reserveAssistantRun",
  "finishAssistantRun",
] as const;
const REPO_WRITES = ["createOperation", "captureEvidence", "recordResult", "transition", "reserveAgentRun", "finishAgentRun"];

async function compose(organizationId = ORG_ID): Promise<OperationsReaderComposition> {
  const composed = await composeOperationsReader({ supabase: supabase(), organizationId });
  if (!composed.ok) throw new Error(`refused: ${composed.code}`);
  return composed.data;
}

describe("composeOperationsReader", () => {
  beforeEach(() => {
    asked.length = 0;
    called.length = 0;
    user = { id: "user-1" };
    roles = [manager()];
  });

  afterEach(() => vi.clearAllMocks());

  it("rejects a malformed organization id and a missing session before reading anything", async () => {
    expect(await composeOperationsReader({ supabase: supabase(), organizationId: "not-a-uuid" })).toMatchObject({
      ok: false,
      status: 400,
      code: "operations_invalid_org",
    });
    user = null;
    expect(await composeOperationsReader({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 401,
      code: "operations_unauthenticated",
    });
    expect(asked).toEqual([]);
    expect(called).toEqual([]);
  });

  it.each([
    ["no role at all", []],
    ["a tenant-only account", [{ user_id: "user-1", role: "tenant", scope_type: "tenant", scope_id: ORG_ID }]],
    [
      "a tenant row whose unit id happens to be the organization's",
      [{ user_id: "user-1", role: "tenant", scope_type: "org", scope_id: ORG_ID }],
    ],
    ["an org manager of another organization", [manager(OTHER_ORG_ID)]],
  ])("refuses %s with 403, as composeOperations does, and reads nothing", async (_name, held) => {
    roles = held;
    expect(await composeOperationsReader({ supabase: supabase(), organizationId: ORG_ID })).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_forbidden",
      reason: "forbidden",
    });
    expect(asked).toEqual([]);
    expect(called).toEqual([]);
  });

  it("answers while the plugin is off, and never asks the plugin gate", async () => {
    const reader = await compose();
    const one = await reader.operations.getInvestigation(OP);
    expect(one).toMatchObject({ ok: true, data: { investigation: { id: OP, status: "completed" }, evidence: [] } });
    const list = await reader.operations.listInvestigations(MICROGRID);
    expect(list).toMatchObject({ ok: true, data: [{ id: OP }] });
    // The state read the write composer makes (and every writing step makes
    // again) is never made: the plugin is off in this test and the reads work.
    expect(asked).toEqual([]);
    expect(called).not.toContain("isPluginEnabled");
    expect(called.sort()).toEqual(["getEvidence", "getMicrogridOrganization", "getOperation", "listOperations"]);
  });

  it("serves a super admin acting for the organization it was composed for, and refuses another organization's investigation", async () => {
    roles = [{ user_id: "user-1", role: "super_admin", scope_type: "org", scope_id: ORG_ID }];
    const reader = await compose();
    expect(await reader.operations.getInvestigation(OP)).toMatchObject({ ok: true });
    // The same operation read through a composition for another organization
    // is a scope mismatch, as through the write composer.
    roles = [{ user_id: "user-1", role: "super_admin", scope_type: "org", scope_id: OTHER_ORG_ID }];
    const other = await compose(OTHER_ORG_ID);
    expect(await other.operations.getInvestigation(OP)).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
    expect(await other.operations.listInvestigations(MICROGRID)).toMatchObject({
      ok: false,
      status: 403,
      code: "operations_scope_mismatch",
    });
  });

  it("hands out the read steps and no write step, on the object and on its type", async () => {
    const reader = await compose();
    expect(Object.keys(reader.operations).sort()).toEqual(["getAssistantRunHistory", "getInvestigation", "listInvestigations"]);
    for (const write of WRITES) {
      expect(Object.hasOwn(reader.operations, write), write).toBe(false);
      expect((reader.operations as unknown as Record<string, unknown>)[write], write).toBeUndefined();
      // Not on the prototype either: a method inherited from a class would be called.
      expect(write in reader.operations, write).toBe(false);
    }
    // The type is the capability's read members and no other. Adding a
    // write step to OperationsReaderContract fails these lines at tsc (and
    // the runtime checks above, once the object carries it).
    expectTypeOf<keyof OperationsReaderContract>().toEqualTypeOf<
      "getInvestigation" | "listInvestigations" | "getAssistantRunHistory"
    >();
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("createInvestigation");
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("captureEvidence");
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("writeResult");
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("cancelInvestigation");
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("reserveAssistantRun");
    expectTypeOf<OperationsReaderContract>().not.toHaveProperty("finishAssistantRun");
    // And every one of its members is a member of the capability, with the capability's signature.
    expectTypeOf<OperationsReaderContract["getInvestigation"]>().toEqualTypeOf<OperationsCapabilityContract["getInvestigation"]>();
    expectTypeOf<OperationsReaderContract["listInvestigations"]>().toEqualTypeOf<OperationsCapabilityContract["listInvestigations"]>();
    expectTypeOf<OperationsReaderContract["getAssistantRunHistory"]>().toEqualTypeOf<OperationsCapabilityContract["getAssistantRunHistory"]>();
    // @ts-expect-error a reader composition has no write step to call
    void reader.operations.cancelInvestigation;
    // @ts-expect-error nor a creation
    void reader.operations.createInvestigation;
    // The write functions of the repository are never reached by what it hands out.
    await reader.operations.getInvestigation(OP);
    await reader.operations.listInvestigations(MICROGRID);
    // The run history is read-only too: the run and the count, and nothing of the reserve or finish.
    await reader.operations.getAssistantRunHistory(OP);
    expect(called).toContain("getAgentRun");
    expect(called).toContain("countAgentRunsSince");
    expect(called.filter((name) => REPO_WRITES.includes(name))).toEqual([]);
  });

  it("refuses its steps after dispose, with the capability's own code", async () => {
    const reader = await compose();
    await reader.dispose();
    expect(await reader.operations.getInvestigation(OP)).toMatchObject({
      ok: false,
      status: 500,
      code: "operations_composition_disposed",
    });
    expect(await reader.operations.listInvestigations(MICROGRID)).toMatchObject({
      ok: false,
      code: "operations_composition_disposed",
    });
    expect(await reader.operations.getAssistantRunHistory(OP)).toMatchObject({
      ok: false,
      code: "operations_composition_disposed",
    });
    expect(called).toEqual([]);
  });
});
