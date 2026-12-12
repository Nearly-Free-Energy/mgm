/**
 * Rendering and sending one organization's deliveries (NTF 2, #469; RFC #454
 * § 4.6, § 4.7, § 5.2): ../render-notice.ts and ../deliver.ts, with a test
 * topic registered in this file only (no producer registers one yet; MON 5
 * adds monitoring.incident), a channel double and a delivery double.
 */
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NoticeChannelRegistry, type NoticeChannel, type NoticeChannelSend } from "../channels";
import { deliverOrganization, emptyTally } from "../deliver";
import type { ClaimAnswer, ClaimedDelivery, NotifyingDeliveryContract, SettleOutcome } from "../delivery";
import { renderDelivery } from "../render-notice";
import { NoticeTopicRegistry, type NoticeTopic } from "../topics";

vi.mock("server-only", () => ({}));

const ORG = "a4690000-0000-4000-8000-00000000000a";
const SERVICE = {} as SupabaseClient;

/** A test topic, namespaced by Notifying's own alias so the registry takes it. */
const TEST_TOPIC: NoticeTopic<{ level: number }, { site: string }> = {
  id: "notifying.delivery-test",
  title: "Delivery test",
  plugin: "notifying",
  audience: "staff",
  events: ["opened", "resolved"],
  facts: z.object({ level: z.number() }).strict(),
  labels: z.object({ site: z.string() }).strict(),
  render: ({ event, severity, facts, labels }) => ({
    subject: `${labels.site}: level ${facts.level} ${event}`,
    body: `The level at ${labels.site} is ${facts.level} (${severity}).`,
    linkPath: `/things/${facts.level}`,
  }),
};

function topics(...extra: NoticeTopic<never, never>[]): NoticeTopicRegistry {
  const registry = new NoticeTopicRegistry();
  registry.register(TEST_TOPIC);
  for (const topic of extra) registry.register(topic);
  return registry;
}

function claimed(n: number, over: Partial<ClaimedDelivery> = {}): ClaimedDelivery {
  return {
    deliveryId: `d${n}`,
    channel: "email",
    attemptCount: 1,
    noticeId: `n${n}`,
    topic: TEST_TOPIC.id,
    event: "opened",
    severity: "warn",
    sourceId: "s1",
    facts: { level: n },
    labels: { site: "Kasana" },
    noticeCreatedAt: "2026-12-09T10:00:00Z",
    address: `person${n}@example.test`,
    organizationName: "Org A",
    ...over,
  };
}

describe("renderDelivery", () => {
  it("renders the topic's copy with the link and Notifying's footer", () => {
    const answer = renderDelivery({ delivery: claimed(3), topics: topics(), origin: "https://mgm.example.test", organizationId: ORG });
    expect(answer).toEqual({
      ok: true,
      message: {
        to: "person3@example.test",
        subject: "Kasana: level 3 opened",
        text: [
          "The level at Kasana is 3 (warn).",
          "",
          "Open in MGM: https://mgm.example.test/things/3",
          "",
          "--",
          'You got this because you subscribed to "Delivery test" for Org A in MGM (Microgrid Manager).',
          `Your subscriptions: https://mgm.example.test/organizations/${ORG}/notifications`,
        ].join("\n"),
      },
    });
  });

  it("leaves both links out when MGM's origin is not configured, and names an organization without a name", () => {
    const answer = renderDelivery({ delivery: claimed(3, { organizationName: null }), topics: topics(), origin: null, organizationId: ORG });
    expect(answer.ok && answer.message.text).toBe(
      [
        "The level at Kasana is 3 (warn).",
        "",
        "--",
        'You got this because you subscribed to "Delivery test" for your organization in MGM (Microgrid Manager).',
      ].join("\n"),
    );
  });

  it("answers notice_topic_unknown for a topic this deployment does not register", () => {
    expect(renderDelivery({ delivery: claimed(1, { topic: "other.topic" }), topics: topics(), origin: null, organizationId: ORG })).toEqual({
      ok: false,
      code: "notice_topic_unknown",
    });
  });

  it.each([
    ["an event the topic does not declare", { event: "escalated" }],
    ["facts that do not parse", { facts: { level: "high" } }],
    ["facts with a key the shape does not have", { facts: { level: 1, tenant: "Name" } }],
    ["labels that do not parse", { labels: {} }],
  ])("answers notice_invalid for %s, never sending partial copy", (_what, over) => {
    expect(renderDelivery({ delivery: claimed(1, over as Partial<ClaimedDelivery>), topics: topics(), origin: null, organizationId: ORG })).toEqual({
      ok: false,
      code: "notice_invalid",
    });
  });

  it.each([
    ["throws", () => { throw new Error("boom"); }],
    ["links off MGM's origin", () => ({ subject: "s", body: "b", linkPath: "https://elsewhere.test/x" })],
    ["links to a protocol-relative host", () => ({ subject: "s", body: "b", linkPath: "//elsewhere.test/x" })],
    ["links with a backslash", () => ({ subject: "s", body: "b", linkPath: "/\\elsewhere.test" })],
    ["links with whitespace", () => ({ subject: "s", body: "b", linkPath: "/a b" })],
    ["writes an empty subject", () => ({ subject: " ", body: "b", linkPath: "/a" })],
    ["writes an empty body", () => ({ subject: "s", body: "", linkPath: "/a" })],
  ])("answers notice_invalid for a renderer that %s", (_what, render) => {
    const bad = { ...TEST_TOPIC, id: "notifying.bad-render", render } as unknown as NoticeTopic<never, never>;
    expect(
      renderDelivery({ delivery: claimed(1, { topic: bad.id }), topics: topics(bad), origin: "https://mgm.example.test", organizationId: ORG }),
    ).toEqual({ ok: false, code: "notice_invalid" });
  });

  it("writes the subject on one line", () => {
    const multi = { ...TEST_TOPIC, id: "notifying.multi", render: () => ({ subject: "a\nb\r\n c", body: "b", linkPath: "/a" }) };
    const answer = renderDelivery({ delivery: claimed(1, { topic: multi.id }), topics: topics(multi as never), origin: null, organizationId: ORG });
    expect(answer.ok && answer.message.subject).toBe("a b c");
  });
});

/** A delivery double: hands out `batches` in turn, records settles, answers `retryAnswer` for a retry. */
function deliveryDouble(batches: ClaimAnswer[], retryAnswer: "pending" | "failed" = "pending") {
  const settles: [string, SettleOutcome, string | null][] = [];
  const limits: number[] = [];
  const delivery: NotifyingDeliveryContract = {
    organizationId: ORG,
    claim: async (limit) => {
      limits.push(limit);
      return batches.shift() ?? { claimed: [], settled: [] };
    },
    settle: async (id, outcome, code = null) => {
      settles.push([id, outcome, code]);
      if (outcome === "retry") return retryAnswer;
      return outcome === "sent" ? "sent" : outcome;
    },
  };
  return { delivery, settles, limits };
}

function channels(send: NoticeChannel["send"]): NoticeChannelRegistry {
  const registry = new NoticeChannelRegistry();
  registry.register({ id: "email", send });
  return registry;
}

const base = { service: SERVICE, origin: "https://mgm.example.test", batch: 10, cap: 50, deadline: Number.MAX_SAFE_INTEGER };

describe("deliverOrganization", () => {
  it("sends each claimed delivery through its channel and settles it sent, counting what the claim settled itself", async () => {
    const sent: NoticeChannelSend[] = [];
    const { delivery, settles, limits } = deliveryDouble([
      {
        claimed: [claimed(1), claimed(2)],
        settled: [
          { deliveryId: "x1", disposition: "dropped", code: "recipient_not_staff" },
          { deliveryId: "x2", disposition: "failed", code: "attempts_exhausted" },
        ],
      },
    ]);
    const tally = await deliverOrganization({
      ...base,
      delivery,
      topics: topics(),
      channels: channels(async (input) => {
        sent.push(input);
        return { ok: true };
      }),
    });
    expect(tally).toEqual({ claimed: 2, sent: 2, retried: 0, failed: 1, dropped: 1, attempted: 2 });
    expect(settles).toEqual([
      ["d1", "sent", null],
      ["d2", "sent", null],
    ]);
    expect(sent.map((s) => [s.orgId, s.service, s.message.to])).toEqual([
      [ORG, SERVICE, "person1@example.test"],
      [ORG, SERVICE, "person2@example.test"],
    ]);
    expect(limits).toEqual([10, 10]);
  });

  it("settles a notice that does not render as failed without sending it", async () => {
    const send = vi.fn();
    const { delivery, settles } = deliveryDouble([{ claimed: [claimed(1, { facts: { level: "x" } }), claimed(2, { topic: "gone.topic" })], settled: [] }]);
    const tally = await deliverOrganization({ ...base, delivery, topics: topics(), channels: channels(send) });
    expect(send).not.toHaveBeenCalled();
    expect(settles).toEqual([
      ["d1", "failed", "notice_invalid"],
      ["d2", "failed", "notice_topic_unknown"],
    ]);
    expect(tally).toMatchObject({ claimed: 2, failed: 2, sent: 0, attempted: 0 });
  });

  it("retries a channel's failure with its code, a throw as channel_error, and a channel this deployment lacks as channel_unavailable", async () => {
    const { delivery, settles } = deliveryDouble([
      { claimed: [claimed(1), claimed(2), claimed(3, { channel: "sms" }), claimed(4)], settled: [] },
    ]);
    let n = 0;
    const tally = await deliverOrganization({
      ...base,
      delivery,
      topics: topics(),
      channels: channels(async () => {
        n += 1;
        if (n === 1) return { ok: false, code: "email_unreachable" };
        if (n === 2) throw new Error("socket text that is not recorded");
        return { ok: false, code: "Not A Code!" };
      }),
    });
    expect(settles).toEqual([
      ["d1", "retry", "email_unreachable"],
      ["d2", "retry", "channel_error"],
      ["d3", "retry", "channel_unavailable"],
      ["d4", "retry", "channel_error"],
    ]);
    expect(tally).toEqual({ claimed: 4, sent: 0, retried: 4, failed: 0, dropped: 0, attempted: 3 });
  });

  it("counts a retry the database ended for good as failed", async () => {
    const { delivery } = deliveryDouble([{ claimed: [claimed(1, { attemptCount: 8 })], settled: [] }], "failed");
    const tally = await deliverOrganization({ ...base, delivery, topics: topics(), channels: channels(async () => ({ ok: false, code: "email_rejected" })) });
    expect(tally).toMatchObject({ failed: 1, retried: 0 });
  });

  it("claims again after a batch of only settled rows, and stops when nothing is claimed", async () => {
    const { delivery, limits } = deliveryDouble([
      { claimed: [], settled: [{ deliveryId: "x", disposition: "dropped", code: "notifying_turned_on_since" }] },
      { claimed: [claimed(1)], settled: [] },
    ]);
    const tally = await deliverOrganization({ ...base, delivery, topics: topics(), channels: channels(async () => ({ ok: true })) });
    expect(tally).toMatchObject({ claimed: 1, sent: 1, dropped: 1 });
    expect(limits).toEqual([10, 10, 10]);
  });

  it("claims no more than the organization's cap", async () => {
    const { delivery, limits } = deliveryDouble([
      { claimed: [claimed(1), claimed(2)], settled: [] },
      { claimed: [claimed(3)], settled: [] },
    ]);
    const tally = await deliverOrganization({ ...base, cap: 3, batch: 2, delivery, topics: topics(), channels: channels(async () => ({ ok: true })) });
    expect(limits).toEqual([2, 1]);
    expect(tally.claimed).toBe(3);
  });

  it("sends nothing more once the time bound has passed, leaving the rest to their lease", async () => {
    let clock = 0;
    const { delivery, settles } = deliveryDouble([{ claimed: [claimed(1), claimed(2)], settled: [] }]);
    const tally = await deliverOrganization({
      ...base,
      deadline: 10,
      now: () => clock,
      delivery,
      topics: topics(),
      channels: channels(async () => {
        clock = 10;
        return { ok: true };
      }),
    });
    expect(settles).toEqual([["d1", "sent", null]]);
    expect(tally).toMatchObject({ claimed: 1, sent: 1 });
  });

  it("lets a refusal of the database through, after counting what it did into the tally it was given", async () => {
    const tally = emptyTally();
    const delivery: NotifyingDeliveryContract = {
      organizationId: ORG,
      claim: async () => ({ claimed: [claimed(1), claimed(2)], settled: [] }),
      settle: async (id) => {
        if (id === "d2") throw new Error("worker_lease_not_live");
        return "sent";
      },
    };
    await expect(
      deliverOrganization({ ...base, delivery, topics: topics(), channels: channels(async () => ({ ok: true })), tally }),
    ).rejects.toThrow("worker_lease_not_live");
    expect(tally).toMatchObject({ claimed: 2, sent: 1, attempted: 2 });
  });
});
