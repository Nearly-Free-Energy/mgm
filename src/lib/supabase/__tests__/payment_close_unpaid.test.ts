/**
 * payment_close_unpaid.test.ts (migration 20261206110000)
 *
 * Verifies fn_payment_close_unpaid against a live local Supabase through
 * PostgREST: who may call it, what it refuses (by DETAIL, which
 * PaymentsCapability.closeUnpaidAttempt maps), that it closes an open
 * checkout without touching the bill, that a second close changes nothing,
 * that the bill can take a new checkout afterwards, and that a payment the
 * provider reports on the closed checkout later is still recorded.
 *
 * The provider call before the close is not exercised; capability.test.ts
 * covers what the capability does with the provider's answer.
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
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[payment_close_unpaid] SKIP_RLS_TESTS=1 — skipping suite.");
}

const ID = (block: string, n: number) => `c105ed00-0000-4000-${block}-${String(n).padStart(12, "0")}`;
const FIXTURE = {
  org: ID("8000", 1),
  otherOrg: ID("8000", 2),
  community: ID("8001", 1),
  microgrid: ID("8002", 1),
  period: ID("8006", 1),
  merchant: ID("8008", 1),
};
const tenant = (n: number) => ID("8005", n);
const bill = (n: number) => ID("8007", n);
const attempt = (n: number) => ID("8009", n);
const AMOUNT = 4000;

/** Bill 1: pending with a tracking id, to close. */
const OPEN = 1;
/** Bill 2: waiting for confirmation, to close and pay late. */
const WAITING = 2;
/** Bill 3: pending with no tracking id. */
const UNTRACKED = 3;
/** Bill 4: verified. */
const VERIFIED = 4;
/** Bill 5: pending, with a completed receipt not yet committed. */
const RECEIPTED = 5;

const MANAGER = "close-unpaid-manager@test.local";
const OUTSIDER = "close-unpaid-outsider@test.local";
const SUPER = "close-unpaid-super@test.local";

let manager: TestUser;
let outsider: TestUser;
let superAdmin: TestUser;

async function insertOrThrow(client: SupabaseClient, table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await client.from(table).insert(rows as any);
  if (error) throw new Error(`[payment_close_unpaid] fixture insert failed on ${table}: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from("payment_merchant_versions").delete().eq("org_id", FIXTURE.org);
  if (error) throw new Error(`[payment_close_unpaid] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [FIXTURE.org, FIXTURE.otherOrg], userEmails: [MANAGER, OUTSIDER, SUPER] });
}

async function close(n: number, actor: string, client?: SupabaseClient) {
  const c = client ?? (await serviceClient());
  return c.rpc("fn_payment_close_unpaid", { _attempt_id: attempt(n), _actor: actor });
}

async function attemptRow(n: number) {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("payment_attempts")
    .select("status, failure_code, failure_message, resolved_by, resolved_at, resolve_notes")
    .eq("id", attempt(n))
    .single();
  if (error || !data) throw new Error(`[payment_close_unpaid] attempt read failed: ${error?.message}`);
  return data;
}

async function billStatus(n: number): Promise<string> {
  const svc = await serviceClient();
  const { data } = await svc.from("billing_line_items").select("payment_status").eq("id", bill(n)).single<{ payment_status: string }>();
  return data?.payment_status ?? "";
}

desc("fn_payment_close_unpaid", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    const svc = await serviceClient();
    await cleanupFixtures();

    await insertOrThrow(svc, "organizations", [
      { id: FIXTURE.org, name: "Close Unpaid Org" },
      { id: FIXTURE.otherOrg, name: "Close Unpaid Other Org" },
    ]);
    await insertOrThrow(svc, "communities", { id: FIXTURE.community, org_id: FIXTURE.org, name: "CU Comm" });
    await insertOrThrow(svc, "microgrids", { id: FIXTURE.microgrid, community_id: FIXTURE.community, name: "CU MG", currency: "UGX" });
    const bills = [OPEN, WAITING, UNTRACKED, VERIFIED, RECEIPTED];
    await insertOrThrow(
      svc,
      "tenants",
      bills.map((n) => ({ id: tenant(n), microgrid_id: FIXTURE.microgrid, display_name: `CU tenant ${n}`, primary_phone: `+25670000${String(500 + n)}` })),
    );
    await insertOrThrow(svc, "billing_periods", {
      id: FIXTURE.period,
      microgrid_id: FIXTURE.microgrid,
      start_date: "2026-02-01",
      end_date: "2026-02-28",
      status: "draft",
      closed_at: null,
    });
    await insertOrThrow(
      svc,
      "billing_line_items",
      bills.map((n) => ({
        id: bill(n),
        billing_period_id: FIXTURE.period,
        tenant_id: tenant(n),
        usage_kwh: 8,
        total_amount: AMOUNT,
        payment_status: "unpaid",
        paid_at: null,
      })),
    );
    const { data: revisions, error: revisionError } = await svc.from("billing_line_items").select("id, updated_at").eq("billing_period_id", FIXTURE.period);
    if (revisionError) throw new Error(`[payment_close_unpaid] revisions: ${revisionError.message}`);
    const revision = new Map((revisions ?? []).map((r) => [r.id as string, r.updated_at as string]));

    await insertOrThrow(svc, "payment_merchant_accounts", { id: FIXTURE.merchant, org_id: FIXTURE.org, display_name: "CU merchant", is_default: true, last_test_status: "success", ipn_id: "cu-ipn" });
    const checkout = (n: number, status: string, tracking: string | null) => ({
      id: attempt(n),
      org_id: FIXTURE.org,
      line_item_id: bill(n),
      community_id: FIXTURE.community,
      merchant_account_id: FIXTURE.merchant,
      merchant_account_version: 1,
      amount: AMOUNT,
      currency: "UGX",
      bill_revision_total: AMOUNT,
      bill_revision_updated_at: revision.get(bill(n)),
      merchant_reference: `CU-${n}`,
      provider_tracking_id: tracking,
      status,
    });
    await insertOrThrow(svc, "payment_attempts", [
      checkout(OPEN, "pending", "cu-trk-1"),
      checkout(WAITING, "confirmation_pending", "cu-trk-2"),
      checkout(UNTRACKED, "pending", null),
      checkout(VERIFIED, "verified", "cu-trk-4"),
      checkout(RECEIPTED, "pending", "cu-trk-5"),
    ]);
    await insertOrThrow(svc, "payment_receipts", {
      org_id: FIXTURE.org,
      attempt_id: attempt(RECEIPTED),
      amount: AMOUNT,
      currency: "UGX",
      provider: "pesapal",
      provider_status: "completed",
      provider_tracking_id: "cu-trk-5",
      raw_payload: {},
    });

    manager = await createTestUser({ email: MANAGER, role: "org_manager", scopeId: FIXTURE.org });
    outsider = await createTestUser({ email: OUTSIDER, role: "org_manager", scopeId: FIXTURE.otherOrg });
    superAdmin = await createTestUser({ email: SUPER, role: "super_admin", scopeId: null });
  }, 60_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  it("is the service role's only: a signed-in or anonymous caller cannot run it", async () => {
    const anon = clientAs(testAnonKey() ?? "");
    for (const client of [manager.client, anon]) {
      const { error } = await close(OPEN, manager.userId, client);
      expect(error).not.toBeNull();
      expect(
        error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
        JSON.stringify(error),
      ).toBe(true);
    }
    expect((await attemptRow(OPEN)).status).toBe("pending");
  });

  it("refuses an actor who manages another organization, or none", async () => {
    for (const actor of [outsider.userId, "c105ed00-0000-4000-9999-000000000001"]) {
      const { error } = await close(OPEN, actor);
      expect(error?.code).toBe("42501");
      expect(error?.details).toBe("forbidden");
    }
    expect((await attemptRow(OPEN)).status).toBe("pending");
  });

  it("refuses an attempt it cannot find", async () => {
    const svc = await serviceClient();
    const { error } = await svc.rpc("fn_payment_close_unpaid", { _attempt_id: "c105ed00-0000-4000-9999-000000000002", _actor: manager.userId });
    expect(error?.code).toBe("P0002");
    expect(error?.details).toBe("attempt_not_found");
  });

  it.each([
    ["an attempt that is not open", VERIFIED, "attempt_not_open"],
    ["an attempt with no tracking id", UNTRACKED, "unknown_outcome"],
    ["an attempt holding a completed receipt", RECEIPTED, "attempt_paid"],
  ])("refuses %s", async (_label, n, detail) => {
    const before = await attemptRow(n);
    const { error } = await close(n, manager.userId);
    expect(error?.details).toBe(detail);
    expect(await attemptRow(n)).toEqual(before);
  });

  it("closes an open checkout without touching the bill, and records who closed it", async () => {
    const { data, error } = await close(OPEN, manager.userId);
    expect(error).toBeNull();
    expect(data).toBe("closed");
    const row = await attemptRow(OPEN);
    expect(row).toMatchObject({ status: "failed", failure_code: "closed_unpaid", failure_message: null, resolved_by: manager.userId });
    expect(row.resolved_at).not.toBeNull();
    expect(JSON.parse(row.resolve_notes as string)).toEqual({ action: "close_unpaid", actor_client_id: null });
    expect(await billStatus(OPEN)).toBe("unpaid");
  });

  it("answers already_closed to a second close, and changes nothing", async () => {
    const before = await attemptRow(OPEN);
    const { data, error } = await close(OPEN, manager.userId);
    expect(error).toBeNull();
    expect(data).toBe("already_closed");
    expect(await attemptRow(OPEN)).toEqual(before);
  });

  it("lets the bill take a new checkout once its open one is closed", async () => {
    const svc = await serviceClient();
    const { data: revisionRow } = await svc.from("billing_line_items").select("updated_at").eq("id", bill(OPEN)).single<{ updated_at: string }>();
    const { error } = await svc.rpc("fn_payment_reserve_checkout", {
      _org_id: FIXTURE.org,
      _line_item_id: bill(OPEN),
      _community_id: FIXTURE.community,
      _account_id: FIXTURE.merchant,
      _account_version: 1,
      _amount: AMOUNT,
      _currency: "UGX",
      _reference: "CU-1-again",
      _revision: revisionRow?.updated_at ?? "",
    });
    expect(error).toBeNull();
    const { count } = await svc.from("payment_attempts").select("id", { count: "exact", head: true }).eq("line_item_id", bill(OPEN));
    expect(count).toBe(2);
  });

  it("lets a super admin close a checkout waiting for confirmation, and still records a payment reported on it later", async () => {
    const { data, error } = await close(WAITING, superAdmin.userId);
    expect(error).toBeNull();
    expect(data).toBe("closed");
    expect(await billStatus(WAITING)).toBe("unpaid");

    const svc = await serviceClient();
    const { error: commitError } = await svc.rpc("fn_payment_commit_verification", {
      _attempt_id: attempt(WAITING),
      _amount: AMOUNT,
      _currency: "UGX",
      _status: "completed",
      _tracking: "cu-trk-2",
      _confirmation: "CU-LATE",
      _method: "MobileMoney",
      _payload: { status: "completed" },
    });
    expect(commitError).toBeNull();
    expect(await billStatus(WAITING)).toBe("paid");
    const { count } = await svc.from("payment_receipts").select("id", { count: "exact", head: true }).eq("attempt_id", attempt(WAITING));
    expect(count).toBe(1);
  });
});
