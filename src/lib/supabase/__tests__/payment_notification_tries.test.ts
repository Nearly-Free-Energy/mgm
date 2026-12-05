/**
 * payment_notification_tries.test.ts (migration 20261010202643, #85)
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
 * Each lease asks for one row, and the fixture's row is due since 2000, so
 * it is the row leased: the lease orders by next_retry_at. The provider call
 * in between is not exercised; capability.test.ts covers it.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { assertEnvironmentReady, shouldSkip, serviceClient, cleanupTestData } from "./rls.helpers";
import {
  createSupabasePaymentsRepository,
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
    await cleanupTestData({ orgIds: [ORG], userEmails: [] });
    const svc = await serviceClient();
    const { error } = await svc.from("organizations").insert({ id: ORG, name: "Notification Tries Org" });
    if (error) throw new Error(`[payment_notification_tries] fixture insert failed: ${error.message}`);
  });

  afterAll(async () => {
    if (skip) return;
    await cleanupTestData({ orgIds: [ORG], userEmails: [] });
  });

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

    // The lease takes only received, failed and processing rows, so a
    // dead-lettered row stays as the twelfth pass left it.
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
});
