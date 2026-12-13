import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
const mocks = vi.hoisted(() => ({ service: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: mocks.service }));
vi.mock("@/lib/payments/compose", () => ({ composePaymentsPublic: vi.fn() }));
vi.mock("@/lib/security/constant-time", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/security/constant-time")>();
  return { ...actual, secretMatches: vi.fn(actual.secretMatches) };
});
import { secretMatches } from "@/lib/security/constant-time";
import { composePaymentsPublic } from "@/lib/payments/compose";
import { POST } from "../route";
beforeEach(() => { vi.clearAllMocks(); mocks.rpc.mockResolvedValue({ data: [], error: null }); mocks.service.mockReturnValue({ rpc: mocks.rpc, from: () => { const query = { select: () => query, in: () => query, not: () => query, limit: async () => ({ data: [] }) }; return query; } }); });
afterEach(() => vi.unstubAllEnvs());
it("fails closed when the worker secret is missing", async () => { vi.stubEnv("PAYMENTS_WORKER_SECRET", ""); expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST" }))).status).toBe(503); expect(mocks.service).not.toHaveBeenCalled(); });
it("rejects an incorrect header even for session callers", async () => { vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret"); expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": "wrong" } }))).status).toBe(403); expect(mocks.service).not.toHaveBeenCalled(); });
it("does not accept a secret exposed in the query string", async () => { vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret"); expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker?secret=test-worker-secret", { method: "POST" }))).status).toBe(403); });
it("leases notifications only after header authentication", async () => { vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret"); expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": "test-worker-secret" } }))).status).toBe(200); expect(mocks.rpc).toHaveBeenCalledWith("fn_payment_due_notifications", { _limit: 50 }); });
it("refuses a header longer or shorter than the configured secret", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret");
  for (const header of ["test-worker-secret-and-more", "test-worker-secre", "t"]) {
    expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": header } }))).status).toBe(403);
  }
  expect(mocks.service).not.toHaveBeenCalled();
});
it("refuses a header of the same length that differs from the configured secret", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret");
  expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": "test-worker-secreT" } }))).status).toBe(403);
  expect(mocks.service).not.toHaveBeenCalled();
});
it("refuses a request with no header", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret");
  expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST" }))).status).toBe(403);
  expect(mocks.service).not.toHaveBeenCalled();
});
it("accepts the configured secret with surrounding whitespace trimmed from the setting", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "  test-worker-secret\n");
  expect((await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": "test-worker-secret" } }))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("fn_payment_due_notifications", { _limit: 50 });
});
it("checks the header with the constant-time comparison", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret");
  for (const header of ["test-worker-secret-and-more", "test-worker-secreT", "test-worker-secret"]) {
    await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": header } }));
    expect(vi.mocked(secretMatches)).toHaveBeenLastCalledWith("test-worker-secret", header);
  }
  expect(vi.mocked(secretMatches)).toHaveBeenCalledTimes(3);
});
// One try per pass (#85): the lease counts the try, so neither the route nor
// the capability's failure write may count it again. The repository's side is
// supabase-repository-notification-tries.test.ts; both run together against a
// database in payment_notification_tries.test.ts.
it("leaves counting a pass's try to the lease, and writes no count of its own when the check fails", async () => {
  vi.stubEnv("PAYMENTS_WORKER_SECRET", "test-worker-secret");
  const writes: { table: string; op: string; values: Record<string, unknown> }[] = [];
  mocks.rpc.mockResolvedValue({ data: [{ id: "n1", tracking_id: "t1", merchant_reference: "r1", attempt_count: 1, raw_payload: { OrderTrackingId: "t1", OrderMerchantReference: "r1" } }], error: null });
  mocks.service.mockReturnValue({
    rpc: mocks.rpc,
    from: (table: string) => {
      const query = {
        select: () => query, in: () => query, not: () => query, eq: () => query,
        limit: async () => ({ data: [{ org_id: "o1", provider_tracking_id: "t1", merchant_reference: "r1" }] }),
        maybeSingle: async () => ({ data: { id: "a1", org_id: "o1" } }),
        upsert: async (values: Record<string, unknown>) => { writes.push({ table, op: "upsert", values }); return { error: null }; },
        update: (values: Record<string, unknown>) => { writes.push({ table, op: "update", values }); return query; },
      };
      return query;
    },
  });
  const handleNotification = vi.fn(async () => ({ ok: true as const, data: { processed: false, attemptId: "a1" } }));
  vi.mocked(composePaymentsPublic).mockResolvedValue({ ok: true, data: { payments: { handleNotification }, dispose: async () => {} } } as never);
  const response = await POST(new NextRequest("https://mgm.test/api/payments/reconcile-worker", { method: "POST", headers: { "x-payments-worker-secret": "test-worker-secret" } }));
  expect(await response.json()).toEqual({ processed: 0, failed: 1 });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(handleNotification).toHaveBeenCalledTimes(1);
  expect(writes.filter((w) => w.table === "payment_notifications" && w.op === "update")).toEqual([]);
  expect(writes.every((w) => !("attempt_count" in w.values))).toBe(true);
});
