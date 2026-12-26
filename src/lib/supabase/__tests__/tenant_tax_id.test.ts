/**
 * tenant_tax_id.test.ts (migration 20261212200000, RFC #494 § 10 item 4)
 *
 * Verifies, against a live local Supabase through PostgREST:
 *   - an org manager sets and clears a tenant's tax number, and another
 *     organization's manager changes nothing;
 *   - the column holds 1 to 40 characters with no space around them;
 *   - the tenant reads their own tax number and cannot write it;
 *   - an agent token cannot read the column, which is not granted to it.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  clientAs,
  mintAgentJwt,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[tenant_tax_id] SKIP_RLS_TESTS=1 — skipping suite.");
}

const FIXTURE = {
  org: "7a81d000-0000-4000-8000-00000000000a",
  orgOther: "7a81d000-0000-4000-8000-00000000000b",
  comm: "7a81d000-0000-4000-8001-00000000000a",
  mg: "7a81d000-0000-4000-8002-00000000000a",
  tenant: "7a81d000-0000-4000-8005-00000000000a",
};

const EMAIL_MANAGER = `taxid-orgmgr-${Date.now()}@test.local`;
const EMAIL_OTHER = `taxid-other-${Date.now()}@test.local`;
const EMAIL_TENANT = `taxid-tenant-${Date.now()}@test.local`;

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown>): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[tenant_tax_id] fixture insert failed on ${table}: ${error.message}`);
}

async function stored(): Promise<string | null> {
  const svc = await serviceClient();
  const { data, error } = await svc.from("tenants").select("tax_id").eq("id", FIXTURE.tenant).single();
  if (error) throw new Error(error.message);
  return (data as { tax_id: string | null }).tax_id;
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({
    orgIds: [FIXTURE.org, FIXTURE.orgOther],
    userEmails: [EMAIL_MANAGER, EMAIL_OTHER, EMAIL_TENANT],
  });
}

desc("20261212200000_tenant_tax_id.sql", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();
    await insertOrThrow(svc, "organizations", { id: FIXTURE.org, name: "Tax Id Org" });
    await insertOrThrow(svc, "organizations", { id: FIXTURE.orgOther, name: "Tax Id Other Org" });
    await insertOrThrow(svc, "communities", { id: FIXTURE.comm, org_id: FIXTURE.org, name: "Tax Id Comm" });
    await insertOrThrow(svc, "microgrids", { id: FIXTURE.mg, community_id: FIXTURE.comm, name: "Tax Id MG" });
    await insertOrThrow(svc, "tenants", {
      id: FIXTURE.tenant,
      microgrid_id: FIXTURE.mg,
      display_name: "Tax Id Tenant Ltd",
      primary_phone: "+256700000701",
    });
    manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: FIXTURE.org });
    other = await createTestUser({ email: EMAIL_OTHER, role: "org_manager", scopeId: FIXTURE.orgOther });
    tenantUser = await createTestUser({ email: EMAIL_TENANT, role: "tenant", scopeType: "tenant", scopeId: FIXTURE.tenant });
  }, 60_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  it("a tenant starts with no tax number", async () => {
    expect(await stored()).toBeNull();
  });

  it("an org manager sets it, and another organization's manager changes nothing", async () => {
    const set = await manager.client.from("tenants").update({ tax_id: "1000000001" }).eq("id", FIXTURE.tenant);
    expect(set.error).toBeNull();
    expect(await stored()).toBe("1000000001");

    const foreign = await other.client.from("tenants").update({ tax_id: "2222" }).eq("id", FIXTURE.tenant).select("id");
    expect(foreign.data ?? []).toEqual([]);
    expect(await stored()).toBe("1000000001");
  });

  it.each([
    ["an empty value", ""],
    ["a space before it", " 1000000001"],
    ["a space after it", "1000000001 "],
    ["41 characters", "9".repeat(41)],
  ])("refuses %s", async (_label, value) => {
    const { error } = await manager.client.from("tenants").update({ tax_id: value }).eq("id", FIXTURE.tenant);
    expect(error?.code).toBe("23514");
    expect(error?.message).toContain("tenants_tax_id_shape");
    expect(await stored()).toBe("1000000001");
  });

  it("takes 40 characters", async () => {
    const value = "9".repeat(40);
    const { error } = await manager.client.from("tenants").update({ tax_id: value }).eq("id", FIXTURE.tenant);
    expect(error).toBeNull();
    expect(await stored()).toBe(value);
  });

  it("the tenant reads their own tax number and cannot write it", async () => {
    const read = await tenantUser.client.from("tenants").select("tax_id").eq("id", FIXTURE.tenant);
    expect(read.error).toBeNull();
    expect(read.data).toEqual([{ tax_id: "9".repeat(40) }]);

    const write = await tenantUser.client.from("tenants").update({ tax_id: "1" }).eq("id", FIXTURE.tenant).select("id");
    expect(write.data ?? []).toEqual([]);
    expect(await stored()).toBe("9".repeat(40));
  });

  it("an agent token cannot read the column: it is not granted to mgm_agent", async () => {
    const agent = clientAs(await mintAgentJwt(manager.userId));
    const { data, error } = await agent.from("tenants").select("tax_id").eq("id", FIXTURE.tenant);
    expect(data).toBeNull();
    expect(error?.code).toBe("42501");
  });

  it("an org manager clears it", async () => {
    const { error } = await manager.client.from("tenants").update({ tax_id: null }).eq("id", FIXTURE.tenant);
    expect(error).toBeNull();
    expect(await stored()).toBeNull();
  });
});
