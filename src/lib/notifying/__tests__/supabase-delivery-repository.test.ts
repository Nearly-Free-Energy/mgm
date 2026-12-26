/**
 * The delivery repository's calls (../infrastructure/supabase-delivery-repository.ts):
 * each worker function gets the leased worker and run, the claim's rows map
 * to claimed and settled deliveries, and a refusal keeps the DETAIL it was
 * raised with. The functions themselves are notifying_deliver.test.ts's.
 */
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));

import { NotifyingDeliveryError } from "../delivery";
import { createSupabaseDeliveryRepository } from "../infrastructure/supabase-delivery-repository";

const WORKER = { workerId: "w", job: "notifying-deliver", runId: "r" };

function client(answer: (fn: string, args: Record<string, unknown>) => { data: unknown; error: unknown }) {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => answer(fn, args));
  return { service: { rpc } as unknown as SupabaseClient, rpc };
}

const row = (over: Record<string, unknown>) => ({
  disposition: "claimed",
  delivery_id: "d1",
  channel: "email",
  error_code: null,
  attempt_count: 1,
  notice_id: "n1",
  topic: "zz.test",
  event: "opened",
  severity: "warn",
  source_id: "s1",
  facts: { a: 1 },
  labels: { b: "x" },
  notice_created_at: "2026-12-09T10:00:00Z",
  address: "p@example.test",
  organization_name: "Org",
  ...over,
});

describe("createSupabaseDeliveryRepository", () => {
  it("claims with the leased worker and run, and maps claimed and settled rows", async () => {
    const { service, rpc } = client(() => ({
      data: [row({}), row({ disposition: "dropped", delivery_id: "d2", error_code: "recipient_not_staff", address: null, topic: null })],
      error: null,
    }));
    const answer = await createSupabaseDeliveryRepository(service).claim(WORKER, "org", 10);
    expect(rpc).toHaveBeenCalledWith("fn_notifying_claim", { _worker: "w", _run: "r", _org: "org", _limit: 10 });
    expect(answer).toEqual({
      claimed: [
        {
          deliveryId: "d1",
          channel: "email",
          attemptCount: 1,
          noticeId: "n1",
          topic: "zz.test",
          event: "opened",
          severity: "warn",
          sourceId: "s1",
          facts: { a: 1 },
          labels: { b: "x" },
          noticeCreatedAt: "2026-12-09T10:00:00Z",
          address: "p@example.test",
          organizationName: "Org",
        },
      ],
      settled: [{ deliveryId: "d2", disposition: "dropped", code: "recipient_not_staff" }],
    });
  });

  it("refuses a claimed row without its address or with an unknown severity, and an unknown disposition", async () => {
    for (const bad of [row({ address: null }), row({ severity: "loud" }), row({ disposition: "lost" })]) {
      const { service } = client(() => ({ data: [bad], error: null }));
      await expect(createSupabaseDeliveryRepository(service).claim(WORKER, "org", 1)).rejects.toBeInstanceOf(NotifyingDeliveryError);
    }
  });

  it("settles with the leased run, sends no code for sent, and refuses a status it does not know", async () => {
    const { service, rpc } = client((_fn, args) => ({ data: args._outcome === "retry" ? "pending" : "sent", error: null }));
    const repo = createSupabaseDeliveryRepository(service);
    expect(await repo.settle(WORKER, "d1", "sent", null)).toBe("sent");
    expect(rpc).toHaveBeenLastCalledWith("fn_notifying_settle", { _worker: "w", _run: "r", _delivery: "d1", _outcome: "sent" });
    expect(await repo.settle(WORKER, "d1", "retry", "email_unreachable")).toBe("pending");
    expect(rpc).toHaveBeenLastCalledWith("fn_notifying_settle", {
      _worker: "w",
      _run: "r",
      _delivery: "d1",
      _outcome: "retry",
      _error_code: "email_unreachable",
    });
    const odd = client(() => ({ data: "lost", error: null }));
    await expect(createSupabaseDeliveryRepository(odd.service).settle(WORKER, "d1", "sent", null)).rejects.toBeInstanceOf(NotifyingDeliveryError);
  });

  it("reads the due list and the retention pass with the leased run", async () => {
    const { service, rpc } = client((fn) =>
      fn === "fn_notifying_due"
        ? { data: [{ org_id: "o", due: 2, oldest_due_at: "2026-12-09T10:00:00Z", overdue: true, failing: false }], error: null }
        : { data: [{ notices_deleted: 3, deliveries_dropped: 4 }], error: null },
    );
    const repo = createSupabaseDeliveryRepository(service);
    expect(await repo.due(WORKER)).toEqual([{ organizationId: "o", due: 2, oldestDueAt: "2026-12-09T10:00:00Z", overdue: true, failing: false }]);
    expect(rpc).toHaveBeenLastCalledWith("fn_notifying_due", { _worker: "w", _run: "r" });
    expect(await repo.prune(WORKER)).toEqual({ noticesDeleted: 3, deliveriesDropped: 4 });
    expect(rpc).toHaveBeenLastCalledWith("fn_notifying_prune", { _worker: "w", _run: "r" });
  });

  it("keeps the DETAIL a refusal was raised with", async () => {
    const { service } = client(() => ({ data: null, error: { message: "not live", details: "worker_lease_not_live" } }));
    const error = await createSupabaseDeliveryRepository(service).due(WORKER).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NotifyingDeliveryError);
    expect((error as NotifyingDeliveryError).code).toBe("worker_lease_not_live");
  });
});
