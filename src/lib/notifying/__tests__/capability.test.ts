/**
 * The Notifying capability over a fake repository: what it checks before it
 * calls the database (the request's shape, the plugin's state before a
 * write), what it hands out (a person's own subscriptions without their user
 * id), and how it answers a refusal (by the DETAIL the function raised).
 */
import { describe, expect, it, vi } from "vitest";
import type { NotifyingSubscription } from "@/lib/types/domain";
import { NotifyingCapability } from "../capability";
import { NOTIFYING_DISABLED_MESSAGE } from "../errors";
import type { NotifyingRepository, NotifyingScope } from "../repository";

const ORG = "550e8400-e29b-41d4-a716-44665544000a";
const SOURCE = "550e8400-e29b-41d4-a716-44665544000c";
const scope: NotifyingScope = { organizationId: ORG, userId: "user-1", roles: [] };

const row: NotifyingSubscription = {
  id: "550e8400-e29b-41d4-a716-44665544000d",
  user_id: "user-1",
  org_id: ORG,
  topic: "monitoring.incident",
  channel: "email",
  minimum_severity: "warn",
  created_at: "2026-12-08T10:00:00Z",
  updated_at: "2026-12-08T10:00:00Z",
};

function repo(overrides: Partial<NotifyingRepository> = {}): NotifyingRepository {
  return {
    isPluginEnabled: vi.fn(async () => true),
    listOwnSubscriptions: vi.fn(async () => ({ data: [row], error: null })),
    subscribe: vi.fn(async () => ({ data: row, error: null })),
    unsubscribe: vi.fn(async () => ({ data: true, error: null })),
    health: vi.fn(async () => ({ data: [], error: null })),
    sourceCounts: vi.fn(async () => ({ data: [], error: null })),
    claimTestSend: vi.fn(async () => ({
      data: [{ channel: "email", address: "me@example.test", sends_today: 1, sends_per_day: 5 }],
      error: null,
    })),
    ...overrides,
  };
}

const own = { topic: row.topic, channel: row.channel, minimum_severity: row.minimum_severity, created_at: row.created_at, updated_at: row.updated_at };

describe("NotifyingCapability", () => {
  it("hands out the caller's own subscriptions without their user id", async () => {
    const r = repo();
    const result = await new NotifyingCapability(r, scope, () => true).listOwnSubscriptions();
    expect(result).toEqual({ ok: true, data: [own] });
    expect(r.listOwnSubscriptions).toHaveBeenCalledWith(ORG);
  });

  it("subscribes with the scope's organization after checking the request and the plugin", async () => {
    const r = repo();
    const capability = new NotifyingCapability(r, scope, () => true);
    expect(await capability.subscribe({ topic: "monitoring.incident", channel: "email", minimum_severity: "warn" })).toEqual({
      ok: true,
      data: own,
    });
    expect(r.isPluginEnabled).toHaveBeenCalledWith(ORG);
    expect(r.subscribe).toHaveBeenCalledWith(ORG, { topic: "monitoring.incident", channel: "email" }, "warn");
  });

  it.each([
    [null, "topic"],
    [{ channel: "email", minimum_severity: "warn" }, "topic"],
    [{ topic: "monitoring.incident", minimum_severity: "warn" }, "channel"],
    [{ topic: "monitoring.incident", channel: "email", minimum_severity: "loud" }, "minimum_severity"],
  ])("refuses %j before the database, naming %s", async (input, field) => {
    const r = repo();
    const result = await new NotifyingCapability(r, scope, () => true).subscribe(input);
    expect(result).toMatchObject({ ok: false, status: 400, code: "notifying_invalid_request", field });
    expect(r.subscribe).not.toHaveBeenCalled();
  });

  it("refuses a write with the gate's 409 when the plugin is off, and its 503 when the state cannot be read", async () => {
    const off = repo({ isPluginEnabled: vi.fn(async () => false) });
    expect(await new NotifyingCapability(off, scope, () => true).unsubscribe({ topic: "t.t", channel: "email" })).toEqual({
      ok: false,
      status: 409,
      code: "notifying_disabled",
      message: NOTIFYING_DISABLED_MESSAGE,
    });
    expect(off.unsubscribe).not.toHaveBeenCalled();
    const unreadable = repo({ isPluginEnabled: vi.fn(async () => Promise.reject(new Error("down"))) });
    expect(await new NotifyingCapability(unreadable, scope, () => true).subscribe({})).toMatchObject({
      ok: false,
      status: 503,
      code: "notifying_gate_unavailable",
    });
  });

  it("reads health and counts with no plugin check, so they answer while Notifying is off", async () => {
    const r = repo({ isPluginEnabled: vi.fn(async () => false) });
    const capability = new NotifyingCapability(r, scope, () => true);
    expect(await capability.health()).toEqual({ ok: true, data: [] });
    expect(await capability.sourceCounts("monitoring.incident", SOURCE)).toEqual({ ok: true, data: [] });
    expect(r.isPluginEnabled).not.toHaveBeenCalled();
    expect(await capability.sourceCounts("monitoring.incident", "not-a-uuid")).toMatchObject({ ok: false, field: "source_id" });
  });

  it("answers a refusal by the DETAIL the function raised", async () => {
    const r = repo({
      subscribe: vi.fn(async () => ({
        data: null,
        error: { code: "22023", details: "notifying_topic_unknown", message: "notifying_topic_unknown: no such topic" },
      })),
    });
    expect(
      await new NotifyingCapability(r, scope, () => true).subscribe({ topic: "x.y", channel: "email", minimum_severity: "info" })
    ).toMatchObject({ ok: false, status: 400, code: "notifying_topic_unknown" });
  });

  it("refuses every call once its request has ended", async () => {
    const r = repo();
    const capability = new NotifyingCapability(r, scope, () => false);
    for (const result of [
      await capability.listOwnSubscriptions(),
      await capability.subscribe({ topic: "x.y", channel: "email", minimum_severity: "info" }),
      await capability.unsubscribe({ topic: "x.y", channel: "email" }),
      await capability.health(),
      await capability.sourceCounts("x.y", SOURCE),
      await capability.claimTestSend(),
    ]) {
      expect(result).toMatchObject({ ok: false, code: "notifying_scope_disposed" });
    }
    expect(r.isPluginEnabled).not.toHaveBeenCalled();
  });

  it("claims a test send after checking the plugin, and hands out where to send it with today's count", async () => {
    const r = repo();
    expect(await new NotifyingCapability(r, scope, () => true).claimTestSend()).toEqual({
      ok: true,
      data: { recipients: [{ channel: "email", address: "me@example.test" }], sendsToday: 1, sendsPerDay: 5 },
    });
    expect(r.isPluginEnabled).toHaveBeenCalledWith(ORG);
    expect(r.claimTestSend).toHaveBeenCalledWith(ORG);
  });

  it("claims no test send while the plugin is off, and answers the daily limit as 429", async () => {
    const off = repo({ isPluginEnabled: vi.fn(async () => false) });
    expect(await new NotifyingCapability(off, scope, () => true).claimTestSend()).toMatchObject({ status: 409, code: "notifying_disabled" });
    expect(off.claimTestSend).not.toHaveBeenCalled();
    const spent = repo({
      claimTestSend: vi.fn(async () => ({
        data: null,
        error: { code: "54000", details: "notifying_test_limit", message: "notifying_test_limit: spent" },
      })),
    });
    expect(await new NotifyingCapability(spent, scope, () => true).claimTestSend()).toMatchObject({
      ok: false,
      status: 429,
      code: "notifying_test_limit",
    });
  });
});
