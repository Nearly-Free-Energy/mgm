/**
 * One try per worker pass (#85). The worker's lease
 * (fn_payment_due_notifications) counts a try when it leases a notification,
 * so markNotification records a failure without counting it again: the
 * limit of NOTIFICATION_TRY_LIMIT means that many passes, not half as many.
 * payment_notification_tries.test.ts runs the lease and this write together
 * against a database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createSupabasePaymentsRepository,
  NOTIFICATION_TRY_LIMIT,
  notificationRetryDelaySeconds,
} from "../infrastructure/supabase-repository";

const NOW = new Date("2026-12-05T10:00:00.000Z");

function client(stored: { attempt_count: number } | null) {
  const updates: Record<string, unknown>[] = [];
  const from = vi.fn(() => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data: stored, error: null }),
      update: (values: Record<string, unknown>) => {
        updates.push(values);
        return { eq: async () => ({ error: null }) };
      },
    };
    return builder;
  });
  return { client: { from } as unknown as SupabaseClient, updates, from };
}

describe("markNotification counts no try of its own", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it("leaves the count the lease wrote and keeps retrying below the limit", async () => {
    const c = client({ attempt_count: 3 });
    const error = await createSupabasePaymentsRepository(c.client, c.client).markNotification({
      id: "n1", status: "failed", lastError: "confirmation_pending", retryInSeconds: 300,
    });
    expect(error).toBeNull();
    expect(c.updates).toHaveLength(1);
    expect(c.updates[0]).not.toHaveProperty("attempt_count");
    expect(c.updates[0]).toMatchObject({ status: "failed", last_error: "confirmation_pending" });
    expect(c.updates[0].next_retry_at).toBe(new Date(NOW.getTime() + 480_000).toISOString());
  });

  it("dead-letters on the pass that reaches the limit, and not on the one before", async () => {
    const before = client({ attempt_count: NOTIFICATION_TRY_LIMIT - 1 });
    await createSupabasePaymentsRepository(before.client, before.client).markNotification({ id: "n1", status: "failed" });
    expect(before.updates[0].status).toBe("failed");

    const at = client({ attempt_count: NOTIFICATION_TRY_LIMIT });
    await createSupabasePaymentsRepository(at.client, at.client).markNotification({ id: "n1", status: "failed" });
    expect(at.updates[0].status).toBe("dead_letter");
    expect(at.updates[0]).not.toHaveProperty("attempt_count");
  });

  it("counts nothing for a failure handled inline on a notification no pass has leased", async () => {
    const c = client({ attempt_count: 0 });
    await createSupabasePaymentsRepository(c.client, c.client).markNotification({ id: "n1", status: "failed", lastError: "confirmation_pending", retryInSeconds: 300 });
    expect(c.updates[0]).toMatchObject({ status: "failed" });
    expect(c.updates[0]).not.toHaveProperty("attempt_count");
    expect(c.updates[0].next_retry_at).toBe(new Date(NOW.getTime() + 300_000).toISOString());
  });

  it("marks a processed notification without reading its count", async () => {
    const c = client({ attempt_count: 5 });
    await createSupabasePaymentsRepository(c.client, c.client).markNotification({ id: "n1", status: "processed", processedAttemptId: "a1" });
    expect(c.from).toHaveBeenCalledTimes(1);
    expect(c.updates[0]).toEqual({ status: "processed", last_error: null, processed_attempt_id: "a1" });
  });
});

describe("the retry schedule with one try per pass", () => {
  it("waits at least the caller's interval, doubles from a minute and stops at an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 11].map((tries) => notificationRetryDelaySeconds(tries, 300))).toEqual([300, 300, 480, 960, 1920, 3600, 3600]);
    expect(notificationRetryDelaySeconds(1)).toBe(300);
    expect(notificationRetryDelaySeconds(1, 3600)).toBe(3600);
  });

  it("gives an open checkout about seven hours of checks before it is dead-lettered", () => {
    // The waits after passes 1 to 11; pass 12 is the last.
    let seconds = 0;
    for (let tries = 1; tries < NOTIFICATION_TRY_LIMIT; tries += 1) seconds += notificationRetryDelaySeconds(tries, 300);
    expect(seconds).toBe(25_560);
  });
});
