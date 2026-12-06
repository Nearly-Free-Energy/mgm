/**
 * payment_notification_tries.test.ts (migrations 20261010202643 and 20261206100000, #85)
 *
 * Verifies, against a live local Supabase, that each reconcile-worker pass
 * counts one try. A pass leases a due notification through
 * fn_payment_due_notifications, which counts the try, and, while Pesapal
 * reports the checkout as not final, the Payments capability records the
 * failure through the repository's markNotification
 * (src/lib/payments/infrastructure/supabase-repository.ts), which must not
 * count it again. Here that pair runs pass after pass on one notification,
 * as the worker makes it, and the suite checks the count rises by one a pass
 * and the notification is dead-lettered on the twelfth pass, not the sixth.
 * If the worker's calls change, change these with them.
 *
 * After the limit, the lease takes a dead-lettered row once a day while the
 * attempt it names is still open and the row is under 14 days old
 * (20261206100000); the last suite checks each of those conditions.
 *
 * Each lease asks for one row, and the fixture's row is due since 2000 (the
 * slow checks' rows since 1999), so it is the row leased: the lease orders by
 * next_retry_at. The provider call in between is not exercised;
 * capability.test.ts covers it.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { assertEnvironmentReady, shouldSkip, serviceClient, cleanupTestData } from "./rls.helpers";
import {
  createSupabasePaymentsRepository,
  NOTIFICATION_RECHECK_DAYS,
  NOTIFICATION_RECHECK_SECONDS,
  NOTIFICATION_TRY_LIMIT,
  notificationRetryDelaySeconds,
} from "@/lib/payments/infrastructure/supabase-repository";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[payment_notification_tries] SKIP_RLS_TESTS=1 — skipping suite.");
}

const ORG = "ca11bac0-0000-4000-8000-00000000085a";
const LONG_DUE = "2000-01-01T00:00:00.000Z";
const LONGER_DUE = "1999-01-01T00:00:00.000Z";
const F = {
  community: "ca11bac0-0000-4000-8001-00000000085a",
  microgrid: "ca11bac0-0000-4000-8002-00000000085a",
  tenant: "ca11bac0-0000-4000-8003-00000000085a",
  period: "ca11bac0-0000-4000-8004-00000000085a",
  line: "ca11bac0-0000-4000-8005-00000000085a",
  merchant: "ca11bac0-0000-4000-8006-00000000085a",
  attempt: "ca11bac0-0000-4000-8007-00000000085a",
};
const ATTEMPT_REF = `NT-${F.attempt}`;

type Row = { id: string; status: string; attempt_count: number; next_retry_at: string; last_error: string | null };

async function readRow(id: string): Promise<Row> {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("payment_notifications")
    .select("id, status, attempt_count, next_retry_at, last_error")
    .eq("id", id)
    .single<Row>();
  if (error || !data) throw new Error(`[payment_notification_tries] read failed: ${error?.message}`);
  return data;
}

async function makeDue(id: string): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from("payment_notifications").update({ next_retry_at: LONG_DUE }).eq("id", id);
  if (error) throw new Error(`[payment_notification_tries] could not make the row due: ${error.message}`);
}

async function insertOrThrow(table: string, rows: Record<string, unknown> | Record<string, unknown>[]): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from(table).insert(rows);
  if (error) throw new Error(`[payment_notification_tries] fixture insert into ${table} failed: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc.from("payment_merchant_versions").delete().eq("org_id", ORG);
  if (error) throw new Error(`[payment_notification_tries] cleanup failed: ${error.message}`);
  await cleanupTestData({ orgIds: [ORG], userEmails: [] });
}

async function leaseOne(): Promise<string[]> {
  const svc = await serviceClient();
  const { data, error } = await svc.rpc("fn_payment_due_notifications", { _limit: 1 });
  expect(error).toBeNull();
  return (data ?? []).map((row: { id: string }) => row.id);
}

async function insertNotification(tracking: string, values: Record<string, unknown> = {}): Promise<string> {
  const svc = await serviceClient();
  const { data, error } = await svc
    .from("payment_notifications")
    .insert({
      org_id: ORG,
      provider: "pesapal",
      tracking_id: tracking,
      merchant_reference: `NT-${tracking}`,
      raw_payload: {},
      next_retry_at: LONG_DUE,
      ...values,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) throw new Error(`[payment_notification_tries] fixture insert failed: ${error?.message}`);
  return data.id;
}

desc("one try per reconcile-worker pass", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    await cleanupFixtures();
    await insertOrThrow("organizations", { id: ORG, name: "Notification Tries Org" });
    await insertOrThrow("communities", { id: F.community, org_id: ORG, name: "NT Comm" });
    await insertOrThrow("microgrids", { id: F.microgrid, community_id: F.community, name: "NT MG", currency: "UGX" });
    await insertOrThrow("tenants", { id: F.tenant, microgrid_id: F.microgrid, display_name: "NT Tenant", primary_phone: "+256700000085" });
    await insertOrThrow("billing_periods", { id: F.period, microgrid_id: F.microgrid, start_date: "2025-01-01", end_date: "2025-01-31", status: "draft" });
    await insertOrThrow("billing_line_items", { id: F.line, billing_period_id: F.period, tenant_id: F.tenant, usage_kwh: 10, total_amount: 5000, payment_status: "unpaid" });
    await insertOrThrow("payment_merchant_accounts", { id: F.merchant, org_id: ORG, display_name: "NT merchant" });
    await insertOrThrow("payment_attempts", {
      id: F.attempt,
      org_id: ORG,
      line_item_id: F.line,
      community_id: F.community,
      merchant_account_id: F.merchant,
      merchant_account_version: 1,
      amount: 5000,
      merchant_reference: ATTEMPT_REF,
      status: "confirmation_pending",
    });
  }, 60_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  it("counts one try a pass and dead-letters on the twelfth pass", async () => {
    const svc = await serviceClient();
    const repo = createSupabasePaymentsRepository(svc, svc);
    const id = await insertNotification("ca11bac0-tries-0001");

    for (let pass = 1; pass <= NOTIFICATION_TRY_LIMIT; pass += 1) {
      const { data: leased, error } = await svc.rpc("fn_payment_due_notifications", { _limit: 1 });
      expect(error).toBeNull();
      expect((leased ?? []).map((row: { id: string }) => row.id)).toEqual([id]);
      expect((leased as { attempt_count: number }[])[0].attempt_count).toBe(pass);

      const before = Date.now();
      expect(await repo.markNotification({ id, status: "failed", lastError: "confirmation_pending", retryInSeconds: 300 })).toBeNull();
      const row = await readRow(id);
      expect(row.attempt_count).toBe(pass);
      expect(row.status).toBe(pass < NOTIFICATION_TRY_LIMIT ? "failed" : "dead_letter");
      expect(row.last_error).toBe("confirmation_pending");
      const wait = new Date(row.next_retry_at).getTime() - before;
      expect(wait).toBeGreaterThanOrEqual(notificationRetryDelaySeconds(pass, 300) * 1000 - 1000);
      expect(wait).toBeLessThanOrEqual(notificationRetryDelaySeconds(pass, 300) * 1000 + 60_000);

      await makeDue(id);
    }

    // The fixture's row names no attempt, so the slow checks do not take it:
    // a dead-lettered row stays as the twelfth pass left it.
    expect(await leaseOne()).not.toContain(id);
    const row = await readRow(id);
    expect(row.status).toBe("dead_letter");
    expect(row.attempt_count).toBe(NOTIFICATION_TRY_LIMIT);
  });

  it("counts no try for a failure handled inline, outside a worker pass", async () => {
    const svc = await serviceClient();
    const repo = createSupabasePaymentsRepository(svc, svc);
    const id = await insertNotification("ca11bac0-tries-0002", { status: "failed", attempt_count: 3, next_retry_at: "2999-01-01T00:00:00.000Z" });

    expect(await repo.markNotification({ id, status: "failed", lastError: "confirmation_pending", retryInSeconds: 300 })).toBeNull();
    const row = await readRow(id);
    expect(row.attempt_count).toBe(3);
    expect(row.status).toBe("failed");
  });

  describe("slow checks after the limit, while the attempt is open", () => {
    it("leases a dead-lettered row whose attempt is open, counts the try, and puts it back a day ahead", async () => {
      const svc = await serviceClient();
      const repo = createSupabasePaymentsRepository(svc, svc);
      const id = await insertNotification("ca11bac0-tries-0003", {
        merchant_reference: ATTEMPT_REF,
        status: "dead_letter",
        attempt_count: NOTIFICATION_TRY_LIMIT,
        last_error: "confirmation_pending",
        next_retry_at: LONGER_DUE,
      });

      for (let check = 1; check <= 3; check += 1) {
        expect(await leaseOne()).toEqual([id]);
        const leased = await readRow(id);
        expect(leased.status).toBe("processing");
        expect(leased.attempt_count).toBe(NOTIFICATION_TRY_LIMIT + check);

        const before = Date.now();
        expect(await repo.markNotification({ id, status: "failed", lastError: "confirmation_pending", retryInSeconds: 300 })).toBeNull();
        const row = await readRow(id);
        expect(row.status).toBe("dead_letter");
        expect(row.attempt_count).toBe(NOTIFICATION_TRY_LIMIT + check);
        const wait = new Date(row.next_retry_at).getTime() - before;
        expect(wait).toBeGreaterThanOrEqual(NOTIFICATION_RECHECK_SECONDS * 1000 - 1000);
        expect(wait).toBeLessThanOrEqual(NOTIFICATION_RECHECK_SECONDS * 1000 + 60_000);
        // Not due yet: the next lease leaves it.
        expect(await leaseOne()).not.toContain(id);
        await svc.from("payment_notifications").update({ next_retry_at: LONGER_DUE }).eq("id", id);
      }

      // A payment that lands is recorded and the row leaves the slow checks.
      expect(await leaseOne()).toEqual([id]);
      expect(await repo.markNotification({ id, status: "processed" })).toBeNull();
      expect((await readRow(id)).status).toBe("processed");
    });

    it("leaves a dead-lettered row alone once its attempt has ended, whichever way", async () => {
      // An ended attempt does not reopen (fn_payment_check_scope keeps a verified, reversed,
      // needs_reconciliation or resolved attempt as it is), so each ended state is its own attempt.
      const ended = ["verified", "failed", "reversed", "needs_reconciliation", "resolved"];
      for (const [i, status] of ended.entries()) {
        const attempt = `ca11bac0-0000-4000-8008-00000000085${i}`;
        await insertOrThrow("payment_attempts", {
          id: attempt,
          org_id: ORG,
          line_item_id: F.line,
          community_id: F.community,
          merchant_account_id: F.merchant,
          merchant_account_version: 1,
          amount: 5000,
          merchant_reference: `NT-${attempt}`,
          status,
        });
        const id = await insertNotification(`ca11bac0-tries-ended-${i}`, {
          merchant_reference: `NT-${attempt}`,
          status: "dead_letter",
          attempt_count: NOTIFICATION_TRY_LIMIT,
          last_error: "confirmation_pending",
          next_retry_at: LONGER_DUE,
        });
        expect(await leaseOne(), status).not.toContain(id);
        const row = await readRow(id);
        expect(row.status, status).toBe("dead_letter");
        expect(row.attempt_count, status).toBe(NOTIFICATION_TRY_LIMIT);
      }
    });

    it("takes a dead-lettered row whose attempt is pending as well as awaiting confirmation", async () => {
      const attempt = "ca11bac0-0000-4000-8009-00000000085a";
      await insertOrThrow("payment_attempts", {
        id: attempt,
        org_id: ORG,
        line_item_id: F.line,
        community_id: F.community,
        merchant_account_id: F.merchant,
        merchant_account_version: 1,
        amount: 5000,
        merchant_reference: `NT-${attempt}`,
        status: "pending",
      });
      const id = await insertNotification("ca11bac0-tries-pending", {
        merchant_reference: `NT-${attempt}`,
        status: "dead_letter",
        attempt_count: NOTIFICATION_TRY_LIMIT,
        last_error: "confirmation_pending",
        next_retry_at: LONGER_DUE,
      });
      expect(await leaseOne()).toEqual([id]);
    });

    it(`stops the slow checks once the row is ${NOTIFICATION_RECHECK_DAYS} days old`, async () => {
      const svc = await serviceClient();
      const day = 86_400_000;
      const justInside = new Date(Date.now() - (NOTIFICATION_RECHECK_DAYS * day - 3_600_000)).toISOString();
      const justOutside = new Date(Date.now() - (NOTIFICATION_RECHECK_DAYS * day + 3_600_000)).toISOString();
      const old = await insertNotification("ca11bac0-tries-0005", {
        merchant_reference: ATTEMPT_REF,
        status: "dead_letter",
        attempt_count: NOTIFICATION_TRY_LIMIT + 13,
        last_error: "confirmation_pending",
        next_retry_at: LONGER_DUE,
        created_at: justOutside,
      });
      expect(await leaseOne()).not.toContain(old);
      expect((await readRow(old)).status).toBe("dead_letter");

      const { error } = await svc.from("payment_notifications").update({ created_at: justInside }).eq("id", old);
      expect(error).toBeNull();
      expect(await leaseOne()).toEqual([old]);
    });

    it("dead-letters a row a crashed pass left at the limit with its next check a day ahead", async () => {
      const id = await insertNotification("ca11bac0-tries-0006", {
        merchant_reference: ATTEMPT_REF,
        status: "processing",
        attempt_count: NOTIFICATION_TRY_LIMIT,
        last_error: "confirmation_pending",
        next_retry_at: LONGER_DUE,
      });
      const before = Date.now();
      expect(await leaseOne()).not.toContain(id);
      const row = await readRow(id);
      expect(row.status).toBe("dead_letter");
      expect(row.last_error).toBe("confirmation_pending");
      expect(new Date(row.next_retry_at).getTime() - before).toBeGreaterThanOrEqual(NOTIFICATION_RECHECK_SECONDS * 1000 - 1000);
    });
  });
});
