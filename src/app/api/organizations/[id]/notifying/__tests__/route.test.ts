/**
 * POST /api/organizations/[id]/notifying/{subscribe,unsubscribe,test-send}
 * (NTF 3, #470), with the session, the composer, the service client and the
 * runtime replaced. The routes' own work is what is tested: the id and body
 * checked first, composeNotifying asked before anything else, its refusals
 * answered as { error, code }, the composition disposed in every outcome,
 * and, for the test send, nothing sent and no service client made unless
 * the send was counted first. The functions themselves are
 * notifying_records.test.ts's and notifying_test_send.test.ts's, and the
 * twice-sent cases send the real routes to a database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  compose: vi.fn(),
  dispose: vi.fn(async () => {}),
  service: vi.fn(() => ({ service: true })),
  send: vi.fn(),
  from: vi.fn(),
  notifying: {
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    claimTestSend: vi.fn(),
  },
}));

vi.mock("@/lib/notifying/compose", () => ({
  composeNotifying: (...args: unknown[]) => mocks.compose(...args),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: mocks.from }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => mocks.service() }));
vi.mock("@/lib/runtime/root", () => ({
  getMgmRuntime: async () => ({ noticeChannels: { get: (id: string) => (id === "email" ? { id, send: mocks.send } : undefined) } }),
}));

import { POST as subscribe } from "../subscribe/route";
import { POST as unsubscribe } from "../unsubscribe/route";
import { POST as testSend } from "../test-send/route";

const ORG = "660e8400-e29b-41d4-a716-446655440099";
const post = (path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/organizations/${ORG}/notifying/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const call = (route: typeof subscribe, path: string, body: unknown, id = ORG) => route(post(path, body), { params: Promise.resolve({ id }) });

const claim = { recipients: [{ channel: "email", address: "me@example.test" }], sendsToday: 1, sendsPerDay: 5 };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("MGM_APP_URL", "https://mgm.example.test");
  mocks.compose.mockResolvedValue({ ok: true, data: { notifying: mocks.notifying, dispose: mocks.dispose } });
  mocks.from.mockImplementation(() => ({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { name: "Example Energy" }, error: null }) }) }),
  }));
  mocks.send.mockResolvedValue({ ok: true });
});

describe("the subscribe and unsubscribe routes", () => {
  it("check the id and body before composing", async () => {
    expect((await call(subscribe, "subscribe", { topic: "monitoring.incident", channel: "email", minimum_severity: "warn" }, "nope")).status).toBe(400);
    expect((await call(subscribe, "subscribe", { topic: "monitoring.incident", channel: "email" })).status).toBe(400);
    expect((await call(unsubscribe, "unsubscribe", { topic: "monitoring.incident", channel: "email", user_id: "x" })).status).toBe(400);
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("answer the composer's refusal, and dispose after a write", async () => {
    mocks.compose.mockResolvedValueOnce({ ok: false, status: 409, code: "notifying_disabled", message: "off" });
    const refused = await call(subscribe, "subscribe", { topic: "monitoring.incident", channel: "email", minimum_severity: "warn" });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "off", code: "notifying_disabled" });

    mocks.notifying.subscribe.mockResolvedValueOnce({
      ok: true,
      data: { topic: "monitoring.incident", channel: "email", minimum_severity: "warn", created_at: "x", updated_at: "x" },
    });
    const ok = await call(subscribe, "subscribe", { topic: "monitoring.incident", channel: "email", minimum_severity: "warn" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ topic: "monitoring.incident", minimum_severity: "warn", signals: true });
    expect(mocks.compose).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: ORG }));
    expect(mocks.dispose).toHaveBeenCalledTimes(1);

    mocks.notifying.unsubscribe.mockResolvedValueOnce({ ok: true, data: { removed: false } });
    const none = await call(unsubscribe, "unsubscribe", { topic: "monitoring.incident", channel: "email" });
    expect(await none.json()).toEqual({ removed: false, message: "You were not subscribed to this." });
    expect(mocks.dispose).toHaveBeenCalledTimes(2);
  });
});

describe("the test send route", () => {
  it("sends nothing and makes no service client when the composer or the count refuses", async () => {
    mocks.compose.mockResolvedValueOnce({ ok: false, status: 403, code: "notifying_forbidden", message: "no" });
    expect((await call(testSend, "test-send", {})).status).toBe(403);
    mocks.notifying.claimTestSend.mockResolvedValueOnce({ ok: false, status: 429, code: "notifying_test_limit", message: "spent" });
    const spent = await call(testSend, "test-send", {});
    expect(spent.status).toBe(429);
    expect(await spent.json()).toEqual({ error: "spent", code: "notifying_test_limit" });
    expect(mocks.service).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("sends the counted notice straight through the channel to the caller's own address", async () => {
    mocks.notifying.claimTestSend.mockResolvedValueOnce({ ok: true, data: claim });
    const res = await call(testSend, "test-send", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ results: [{ channel: "email", sent: true }], sends_today: 1, sends_per_day: 5 });
    expect(mocks.send).toHaveBeenCalledWith({
      service: { service: true },
      orgId: ORG,
      message: expect.objectContaining({
        to: "me@example.test",
        subject: "Test notice from MGM for Example Energy",
        text: expect.stringContaining(`https://mgm.example.test/organizations/${ORG}/notifications`),
      }),
    });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });

  it("answers 502 when the channel did not take it", async () => {
    mocks.notifying.claimTestSend.mockResolvedValueOnce({ ok: true, data: claim });
    mocks.send.mockResolvedValueOnce({ ok: false, code: "email_unreachable" });
    const res = await call(testSend, "test-send", {});
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ code: "notifying_test_not_sent", results: [{ channel: "email", sent: false, code: "email_unreachable" }] });
  });
});
