/**
 * Notifying's opt-in to the worker audience (NTF 2, #469; RFC #454 § 5.2):
 * its plugin loads into a worker scope of the notifying-deliver job and no
 * other job's, and provides there only `notifyingDelivery`, bound to the
 * scope's organization and the leased run, never the person-facing
 * `notifying` or `notifyingScope`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { openOrganizationScope } from "@/lib/runtime/scope";
import { NotifyingPlugin } from "../compose";
import type { NotifyingDeliveryRepository } from "../delivery";

const ORG = "a4690000-0000-4000-8000-00000000000a";
const RUN = { workerId: "a4690000-0000-4000-8020-000000000001", job: "notifying-deliver", runId: "a4690000-0000-4000-8020-000000000002" };
const workerRequest = () => ({ organizationId: ORG, userId: null, roles: [], supabase: {} as never });

function repository() {
  const calls: unknown[][] = [];
  const repo: NotifyingDeliveryRepository = {
    due: async () => [],
    prune: async () => ({ noticesDeleted: 0, deliveriesDropped: 0 }),
    claim: async (worker, org, limit) => {
      calls.push(["claim", worker, org, limit]);
      return { claimed: [], settled: [] };
    },
    settle: async (worker, id, outcome, code) => {
      calls.push(["settle", worker, id, outcome, code]);
      return "sent";
    },
  };
  return { repo, calls };
}

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("Notifying in a worker scope", () => {
  it("loads for notifying-deliver and provides only notifyingDelivery, bound to the scope's organization and run", async () => {
    const { repo, calls } = repository();
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: { ...RUN } });
    try {
      await scope.load(NotifyingPlugin, { deliveryRepository: repo });
      expect(scope.ctx.get("notifying")).toBeUndefined();
      expect(scope.ctx.get("notifyingScope")).toBeUndefined();
      const delivery = scope.ctx.get("notifyingDelivery");
      expect(delivery?.organizationId).toBe(ORG);
      await delivery?.claim(10);
      await delivery?.settle("d1", "sent");
      expect(calls).toEqual([
        ["claim", RUN, ORG, 10],
        ["settle", RUN, "d1", "sent", null],
      ]);
      await expect(delivery!.claim(0)).rejects.toThrow("A claim takes 1 to 50 deliveries");
      await expect(delivery!.claim(51)).rejects.toThrow("A claim takes 1 to 50 deliveries");
    } finally {
      await scope.dispose();
    }
  });

  it("stops answering once the scope is disposed", async () => {
    const { repo } = repository();
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: { ...RUN } });
    await scope.load(NotifyingPlugin, { deliveryRepository: repo });
    const delivery = scope.ctx.get("notifyingDelivery")!;
    await scope.dispose();
    await expect(delivery.claim(1)).rejects.toThrow("has ended");
  });

  it("refuses another job's worker scope", async () => {
    const { repo } = repository();
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: { ...RUN, job: "monitoring-evaluate" } });
    try {
      await expect(scope.load(NotifyingPlugin, { deliveryRepository: repo })).rejects.toThrow(
        "Notifying loads only into an organization's request, not one for audience worker (job monitoring-evaluate)",
      );
    } finally {
      await scope.dispose();
    }
  });

  it("needs its delivery repository in the worker scope, and its person-facing repository in an organization's", async () => {
    const workerScope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: { ...RUN } });
    try {
      await expect(workerScope.load(NotifyingPlugin, { repository: {} as never })).rejects.toThrow("delivery repository");
    } finally {
      await workerScope.dispose();
    }
    const orgScope = await openOrganizationScope({ ...workerRequest(), userId: "user-1" });
    try {
      await expect(orgScope.load(NotifyingPlugin, { deliveryRepository: repository().repo })).rejects.toThrow("needs its repository");
      expect(orgScope.ctx.get("notifyingDelivery")).toBeUndefined();
    } finally {
      await orgScope.dispose();
    }
  });
});
