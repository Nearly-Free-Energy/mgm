/**
 * One notifying-deliver run between its lease and its settle (NTF 2, #469;
 * RFC #454 § 4.7, § 5.2, § 5.4, § 6): ../deliver-run.ts with a repository
 * double, the real composeWorker and Notifying's plugin, the plugin state
 * answered by a stub, and a test topic registered in this file only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({ enabled: vi.fn() }));
vi.mock("@/lib/plugins/state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugins/state")>()),
  isPluginEnabledForOrg: state.enabled,
}));

import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import type { WorkerIdentity } from "@/lib/runtime/services";
import type { WorkerLease } from "@/lib/runtime/worker-lease";
import { NoticeChannelRegistry } from "../channels";
import { runNotifyingDelivery } from "../deliver-run";
import {
  NotifyingDeliveryError,
  type ClaimAnswer,
  type ClaimedDelivery,
  type DueOrganization,
  type NotifyingDeliveryRepository,
} from "../delivery";
import { NoticeTopicRegistry } from "../topics";

const ORG_A = "a4690000-0000-4000-8000-00000000000a";
const ORG_B = "a4690000-0000-4000-8000-00000000000b";
const ORG_C = "a4690000-0000-4000-8000-00000000000c";
const service = { auth: {} } as unknown as SupabaseClient;

const lease = (over: Partial<WorkerLease> = {}): WorkerLease => ({
  workerId: "a4690000-0000-4000-8020-000000000001",
  job: "notifying-deliver",
  runId: "a4690000-0000-4000-8020-000000000002",
  organizationId: null,
  leaseExpiresAt: "2026-12-09T10:01:45Z",
  deadline: Number.MAX_SAFE_INTEGER,
  ...over,
});

const topics = new NoticeTopicRegistry();
topics.register({
  id: "notifying.run-test",
  title: "Run test",
  plugin: "notifying",
  audience: "staff",
  events: ["opened"],
  facts: z.object({}).strict(),
  labels: z.object({}).strict(),
  render: () => ({ subject: "Subject", body: "Body", linkPath: "/x" }),
});

const claimed = (n: number): ClaimedDelivery => ({
  deliveryId: `d${n}`,
  channel: "email",
  attemptCount: 1,
  noticeId: `n${n}`,
  topic: "notifying.run-test",
  event: "opened",
  severity: "critical",
  sourceId: "s",
  facts: {},
  labels: {},
  noticeCreatedAt: "2026-12-09T10:00:00Z",
  address: `p${n}@example.test`,
  organizationName: "Org",
});

const due = (org: string, overdue = false): DueOrganization => ({
  organizationId: org,
  due: 1,
  oldestDueAt: "2026-12-09T10:00:00Z",
  overdue,
  failing: false,
});
/** An organization whose only deliveries wait in their backoff after failing. */
const failingOnly = (org: string): DueOrganization => ({ organizationId: org, due: 0, oldestDueAt: null, overdue: false, failing: true });

/** A repository double: due answers in turn, claims by organization in turn. */
function repository(options: {
  due: DueOrganization[][];
  claims?: Record<string, ClaimAnswer[]>;
  prune?: () => Promise<{ noticesDeleted: number; deliveriesDropped: number }>;
  settleFails?: string;
}) {
  const calls: { fn: string; worker: WorkerIdentity; args: unknown[] }[] = [];
  const repo: NotifyingDeliveryRepository = {
    async due(worker) {
      calls.push({ fn: "due", worker, args: [] });
      return options.due.shift() ?? [];
    },
    async prune(worker) {
      calls.push({ fn: "prune", worker, args: [] });
      return options.prune ? options.prune() : { noticesDeleted: 3, deliveriesDropped: 1 };
    },
    async claim(worker, org, limit) {
      calls.push({ fn: "claim", worker, args: [org, limit] });
      return options.claims?.[org]?.shift() ?? { claimed: [], settled: [] };
    },
    async settle(worker, id, outcome, code) {
      calls.push({ fn: "settle", worker, args: [id, outcome, code] });
      if (options.settleFails === id) throw new NotifyingDeliveryError("refused", "worker_lease_not_live");
      return outcome === "retry" ? "pending" : outcome === "sent" ? "sent" : outcome;
    },
  };
  return { repo, calls };
}

const okChannels = () => {
  const registry = new NoticeChannelRegistry();
  registry.register({ id: "email", send: async () => ({ ok: true }) });
  return registry;
};

beforeEach(() => {
  state.enabled.mockReset();
  state.enabled.mockResolvedValue(true);
});

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("runNotifyingDelivery", () => {
  it("prunes first, then delivers each organization due in order, each in a worker scope for the leased run, and is not stuck", async () => {
    const { repo, calls } = repository({
      due: [[due(ORG_C), due(ORG_A)], []],
      claims: { [ORG_C]: [{ claimed: [claimed(1)], settled: [] }], [ORG_A]: [{ claimed: [claimed(2)], settled: [{ deliveryId: "x", disposition: "dropped", code: "subscription_gone" }] }] },
    });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toEqual({
      outcome: "succeeded",
      errorCode: null,
      stuck: false,
      counts: {
        organizations: 2,
        organizations_skipped: 0,
        organizations_failed: 0,
        claimed: 2,
        sent: 2,
        retried: 0,
        failed: 0,
        dropped: 1,
        notices_pruned: 3,
        deliveries_dropped_off: 1,
      },
    });
    expect(calls.map((c) => [c.fn, ...c.args])).toEqual([
      ["prune"],
      ["due"],
      ["claim", ORG_C, 10],
      ["settle", "d1", "sent", null],
      ["claim", ORG_C, 10],
      ["claim", ORG_A, 10],
      ["settle", "d2", "sent", null],
      ["claim", ORG_A, 10],
      ["due"],
    ]);
    // Every call passes the leased worker and run, never anything from a request.
    for (const call of calls) expect(call.worker).toMatchObject({ workerId: lease().workerId, runId: lease().runId, job: "notifying-deliver" });
  });

  it("takes no work from an organization whose plugin turned off since the due list, and goes on to the next", async () => {
    state.enabled.mockImplementation(async (_client: unknown, org: string) => org !== ORG_B);
    const { repo, calls } = repository({ due: [[due(ORG_B), due(ORG_A)], []], claims: { [ORG_A]: [{ claimed: [claimed(1)], settled: [] }] } });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result.counts).toMatchObject({ organizations: 1, organizations_skipped: 1, sent: 1 });
    expect(calls.filter((c) => c.fn === "claim").map((c) => c.args[0])).toEqual([ORG_A, ORG_A]);
    expect(result.outcome).toBe("succeeded");
  });

  it("records an organization whose part is refused as failed, fails the run with the refusal's code, and goes on to the next", async () => {
    const { repo } = repository({
      due: [[due(ORG_A), due(ORG_C)], []],
      claims: { [ORG_A]: [{ claimed: [claimed(1)], settled: [] }], [ORG_C]: [{ claimed: [claimed(2)], settled: [] }] },
      settleFails: "d1",
    });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "failed", errorCode: "worker_lease_not_live" });
    expect(result.counts).toMatchObject({ organizations: 2, organizations_failed: 1, claimed: 2, sent: 1 });
  });

  it("still delivers when the retention pass fails, and fails the run", async () => {
    const { repo } = repository({
      due: [[due(ORG_A)], []],
      claims: { [ORG_A]: [{ claimed: [claimed(1)], settled: [] }] },
      prune: async () => {
        throw new NotifyingDeliveryError("x", null);
      },
    });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "failed", errorCode: "prune_failed" });
    expect(result.counts.sent).toBe(1);
  });

  it("is stuck when a delivery is still due for more than ten minutes after the run", async () => {
    const { repo } = repository({ due: [[], [due(ORG_A, true)]] });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "succeeded", stuck: true });
  });

  it("is stuck while a delivery is failing in its backoff, with nothing due to claim, and claims nothing for that organization", async () => {
    const { repo, calls } = repository({ due: [[failingOnly(ORG_A)], [failingOnly(ORG_A)]] });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "succeeded", stuck: true });
    expect(result.counts).toMatchObject({ organizations: 0, claimed: 0 });
    expect(calls.filter((c) => c.fn === "claim")).toEqual([]);
  });

  it("is stuck when it handed sends to a channel and sent none", async () => {
    const failing = new NoticeChannelRegistry();
    failing.register({ id: "email", send: async () => ({ ok: false, code: "email_unreachable" }) });
    const { repo } = repository({ due: [[due(ORG_A)], []], claims: { [ORG_A]: [{ claimed: [claimed(1)], settled: [] }] } });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: failing, origin: null });
    expect(result).toMatchObject({ outcome: "succeeded", stuck: true });
    expect(result.counts).toMatchObject({ retried: 1, sent: 0 });
  });

  it("is not stuck for a run with nothing to send", async () => {
    const { repo } = repository({ due: [[], []] });
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "succeeded", stuck: false });
  });

  it("fails and is stuck when the due list cannot be read", async () => {
    const repo: NotifyingDeliveryRepository = {
      ...repository({ due: [] }).repo,
      due: async () => {
        throw new NotifyingDeliveryError("refused", "worker_lease_not_live");
      },
    };
    const result = await runNotifyingDelivery({ service, lease: lease(), repository: repo, topics, channels: okChannels(), origin: null });
    expect(result).toMatchObject({ outcome: "failed", errorCode: "worker_lease_not_live", stuck: true });
  });

  it("opens no scope past the time bound, and keeps to the run's cap across organizations", async () => {
    let clock = 0;
    const { repo, calls } = repository({
      due: [[due(ORG_A), due(ORG_C)], []],
      claims: { [ORG_A]: [{ claimed: [claimed(1), claimed(2)], settled: [] }] },
    });
    const result = await runNotifyingDelivery({
      service,
      lease: lease({ deadline: 100 }),
      repository: repo,
      topics,
      channels: okChannels(),
      origin: null,
      limits: { batch: 5, perOrganization: 5, perRun: 2 },
      now: () => clock++,
    });
    expect(calls.filter((c) => c.fn === "claim").map((c) => c.args)).toEqual([[ORG_A, 2]]);
    expect(result.counts).toMatchObject({ organizations: 1, claimed: 2, sent: 2 });

    clock = 1_000;
    const late = repository({ due: [[due(ORG_A)], []] });
    const lateResult = await runNotifyingDelivery({ service, lease: lease({ deadline: 100 }), repository: late.repo, topics, channels: okChannels(), origin: null, now: () => clock });
    expect(late.calls.filter((c) => c.fn === "claim")).toEqual([]);
    expect(lateResult.counts.organizations).toBe(0);
  });
});
