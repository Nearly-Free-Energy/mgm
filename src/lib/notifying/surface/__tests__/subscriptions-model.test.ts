/**
 * The subscriptions page's model (NTF 3, #470): which rows it shows, what
 * each offers, and its empty state.
 */
import { describe, expect, it } from "vitest";
import { createFmt } from "@/lib/gui/fmt";
import type { OwnSubscription } from "../../capability";
import { buildSubscriptionsModel, SUBSCRIPTIONS_KEYS } from "../subscriptions-model";

const fmt = createFmt({ locale: "en-GB" });
const ORG = "0e700000-0000-4000-8000-000000000001";
const at = "2026-12-08T10:00:00Z";
const sub = (topic: string, minimum_severity: OwnSubscription["minimum_severity"]): OwnSubscription => ({
  topic,
  channel: "email",
  minimum_severity,
  created_at: at,
  updated_at: at,
});

describe("buildSubscriptionsModel", () => {
  it("lists the topics whose producer is on, on every channel, with Subscribe from warnings", () => {
    const model = buildSubscriptionsModel({
      organizationId: ORG,
      topics: [
        { id: "monitoring.incident", title: "Site incidents", producerOn: true },
        { id: "monitoring.digest", title: "Daily digest", producerOn: false },
      ],
      channels: ["email"],
      subscriptions: [],
      fmt,
    });
    expect(model.body.rows.map((r) => r.id)).toEqual(["monitoring.incident:email"]);
    const [row] = model.body.rows;
    expect(row.cells.topic.text).toBe("Site incidents");
    expect(row.cells.subscription).toMatchObject({ t: "status", v: "not_subscribed" });
    expect(row.cells.from.t).toBe("empty");
    expect(row.actions).toEqual([
      {
        action: "notifying.subscribe",
        params: { id: ORG },
        prefill: { topic: "monitoring.incident", channel: "email", minimum_severity: "warn" },
      },
    ]);
    expect(model.actions).toEqual([{ action: "notifying.send-test", params: { id: ORG } }]);
    expect(Object.keys(row.cells).sort()).toEqual([...SUBSCRIPTIONS_KEYS].sort());
  });

  it("offers Change and Unsubscribe on a held subscription, and keeps a held one whose producer is off, paused", () => {
    const model = buildSubscriptionsModel({
      organizationId: ORG,
      topics: [
        { id: "monitoring.incident", title: "Site incidents", producerOn: true },
        { id: "monitoring.digest", title: "Daily digest", producerOn: false },
      ],
      channels: ["email"],
      subscriptions: [sub("monitoring.incident", "critical"), sub("monitoring.digest", "info"), sub("gone.topic", "warn")],
      fmt,
    });
    expect(model.body.rows.map((r) => [r.id, r.cells.subscription.t === "status" ? r.cells.subscription.v : null])).toEqual([
      ["monitoring.incident:email", "subscribed"],
      ["gone.topic:email", "paused"],
      ["monitoring.digest:email", "paused"],
    ]);
    const [held, gone] = model.body.rows;
    expect(held.cells.from).toMatchObject({ t: "status", v: "critical" });
    expect(held.actions.map((a) => [a.action, a.label ?? null])).toEqual([
      ["notifying.subscribe", "Change"],
      ["notifying.unsubscribe", null],
    ]);
    expect(held.actions[0].prefill).toEqual({ topic: "monitoring.incident", channel: "email", minimum_severity: "critical" });
    // A topic no producer registers any more is named by its id, and can only be removed.
    expect(gone.cells.topic.text).toBe("gone.topic");
    expect(gone.actions).toEqual([{ action: "notifying.unsubscribe", params: { id: ORG }, prefill: { topic: "gone.topic", channel: "email" } }]);
  });

  it("shows the empty state, which keeps the test send, when no topic is registered", () => {
    const model = buildSubscriptionsModel({ organizationId: ORG, topics: [], channels: ["email"], subscriptions: [], fmt });
    expect(model.body.rows).toEqual([]);
    expect(model.body.empty.title).toBe("Nothing to subscribe to yet");
    expect(model.body.empty.action).toEqual({ action: "notifying.send-test", params: { id: ORG } });
  });
});
