/**
 * tenant_access_notice_cap.test.ts — migration 20261205110000 (#227).
 *
 * 1. fn_auth_account_by_email finds an account by its address, whatever
 *    role rows it holds, and answers NULL for an address with none.
 * 2. fn_tenant_access_notice_claim allows 100 access notices an hour per
 *    organization, counted in the database, and records nothing it refuses.
 * 3. Only the service role reaches any of it.
 *
 * Opt-out: SKIP_RLS_TESTS=1, for running without a local Supabase.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

import {
  LOCAL_SUPABASE_URL,
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  serviceClient,
  shouldSkip,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const ORG = "a5a50000-aaaa-4000-8000-0000000227a1";
const OTHER_ORG = "a5a50000-aaaa-4000-8000-0000000227a2";
const EMAILS = ["notice-cap-mgr@test.local", "notice-cap-norole@test.local"];
const CAP = 100;

describe.skipIf(skip)("tenant access: account lookup and notice cap (#227)", () => {
  let MGR: TestUser;
  let noRoleId: string;

  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: EMAILS });
    const svc = await serviceClient();
    await svc.from("organizations").upsert([
      { id: ORG, name: "Notice Cap Org" },
      { id: OTHER_ORG, name: "Notice Cap Other Org" },
    ]);
    MGR = await createTestUser({ email: EMAILS[0], role: "org_manager", scopeId: ORG });
    const { data, error } = await svc.auth.admin.createUser({ email: EMAILS[1], email_confirm: false });
    if (error) throw error;
    noRoleId = data.user.id;
  }, 60_000);

  beforeEach(async () => {
    const svc = await serviceClient();
    await svc.from("tenant_access_notices").delete().in("org_id", [ORG, OTHER_ORG]);
  });

  afterAll(async () => {
    const svc = await serviceClient();
    await svc.from("tenant_access_notices").delete().in("org_id", [ORG, OTHER_ORG]);
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: EMAILS });
    if (noRoleId) await svc.auth.admin.deleteUser(noRoleId);
  });

  const claim = async (orgId: string) => {
    const svc = await serviceClient();
    const { data, error } = await svc.rpc("fn_tenant_access_notice_claim", { _org_id: orgId });
    expect(error).toBeNull();
    return data;
  };

  const count = async (orgId: string) => {
    const svc = await serviceClient();
    const { count: n, error } = await svc
      .from("tenant_access_notices")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId);
    expect(error).toBeNull();
    return n;
  };

  it("finds an account by address whatever its case and role rows, and NULL for none", async () => {
    const svc = await serviceClient();
    expect((await svc.rpc("fn_auth_account_by_email", { _email: EMAILS[0].toUpperCase() })).data).toBe(MGR.userId);
    expect((await svc.rpc("fn_auth_account_by_email", { _email: ` ${EMAILS[1]} ` })).data).toBe(noRoleId);
    const none = await svc.rpc("fn_auth_account_by_email", { _email: "nobody-227@test.local" });
    expect(none.error).toBeNull();
    expect(none.data).toBeNull();
  });

  it("records a claim and allows it while the organization is under the cap", async () => {
    expect(await claim(ORG)).toBe(true);
    expect(await count(ORG)).toBe(1);
  });

  it("refuses the claim at the cap, records nothing, and counts each organization apart", async () => {
    const svc = await serviceClient();
    const earlier = Array.from({ length: CAP }, (_, i) => ({
      org_id: ORG,
      created_at: new Date(Date.now() - (i + 1) * 20_000).toISOString(),
    }));
    expect((await svc.from("tenant_access_notices").insert(earlier)).error).toBeNull();

    expect(await claim(ORG)).toBe(false);
    expect(await count(ORG)).toBe(CAP);
    expect(await claim(OTHER_ORG)).toBe(true);
  });

  it("counts only the past hour", async () => {
    const svc = await serviceClient();
    const older = Array.from({ length: CAP }, () => ({
      org_id: ORG,
      created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    }));
    expect((await svc.from("tenant_access_notices").insert(older)).error).toBeNull();
    expect(await claim(ORG)).toBe(true);
  });

  it("deletes rows older than a day as new claims arrive", async () => {
    const svc = await serviceClient();
    const stale = { org_id: ORG, created_at: new Date(Date.now() - 2 * 86_400_000).toISOString() };
    expect((await svc.from("tenant_access_notices").insert(stale)).error).toBeNull();
    expect(await claim(OTHER_ORG)).toBe(true);
    expect(await count(ORG)).toBe(0);
  });

  it("is out of reach of signed-in and anonymous callers", async () => {
    const anon = createClient(LOCAL_SUPABASE_URL, testAnonKey() ?? "", { auth: { persistSession: false } });
    const denied = (error: { code?: string; message?: string } | null) =>
      error !== null &&
      (error.code === "42501" ||
        error.code === "PGRST202" ||
        error.message?.toLowerCase().includes("permission denied") === true);
    for (const client of [MGR.client, anon]) {
      const read = await client.from("tenant_access_notices").select("id").limit(1);
      expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
      const write = await client.from("tenant_access_notices").insert({ org_id: ORG });
      expect(write.error).not.toBeNull();
      expect(denied((await client.rpc("fn_tenant_access_notice_claim", { _org_id: ORG })).error)).toBe(true);
      expect(denied((await client.rpc("fn_auth_account_by_email", { _email: EMAILS[0] })).error)).toBe(true);
    }
    expect(await count(ORG)).toBe(0);
  });
});
