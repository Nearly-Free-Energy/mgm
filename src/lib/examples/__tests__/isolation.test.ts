/**
 * Isolation (docs/build/tutorial.md, step 4): two requests on one root each
 * get their own service, a request reads only through its own client, and
 * the capability answers only for microgrids of its request's organization.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fiber } from "cordis";
import { getMgmRuntime, requireActive, resetMgmRuntimeForTests } from "@/lib/runtime/root";
import { openOrganizationScope } from "@/lib/runtime/scope";
import { flatRateMeteringPlugin } from "../flat-rate/provider-plugin";
import { USAGE_ESTIMATE_SERVICE, UsageEstimatePlugin } from "../flat-rate/usage-estimate-plugin";
import { composeUsageEstimate } from "./compose-usage-estimate";
import {
  MICROGRID_A,
  MICROGRID_B,
  ORG_A,
  ORG_B,
  fakeClient,
  readRequest,
  servesVisibleMicrogrids,
  type FakeClient,
} from "./fakes";

const mocks = vi.hoisted(() => ({
  /** The client each selector call and each fallback read went through. */
  selectorCalls: [] as { client: unknown; microgridId: string }[],
  fallbackReads: [] as { client: unknown; microgridId: string }[],
}));

// The bundled OpenEMS source stays registered as the fallback; this stands in
// for its backend and records the client each read was bound to.
vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({
    getReadings: async (request: { microgridId: string; devices: { id: string }[]; startDate: string; endDate: string }) => {
      mocks.fallbackReads.push({ client: supabase, microgridId: request.microgridId });
      return request.devices.map((device) => ({
        deviceId: device.id,
        usageKwh: null,
        startDate: request.startDate,
        endDate: request.endDate,
      }));
    },
  }),
}));

const FlatRate = flatRateMeteringPlugin({
  kwhPerDay: 2.5,
  supports: async (supabase, microgridId) => {
    mocks.selectorCalls.push({ client: supabase, microgridId });
    return servesVisibleMicrogrids(supabase, microgridId);
  },
});

const NOT_THIS_ORGANIZATION = "This microgrid is not in the organization this request was made for";

let added: Fiber | null = null;
let managerOfA: FakeClient;
let managerOfB: FakeClient;

async function compose(supabase: FakeClient) {
  const composed = await composeUsageEstimate({ supabase, organizationId: supabase.person.organizationId });
  if (!composed.ok) throw new Error(composed.message);
  return composed.data;
}

// The root these tests build is the one MGM runs, which also registers the
// synthetic metering source when this setting is on (src/lib/runtime/root.ts).
// Pinned off, so the tests give one answer whatever the shell exports.
beforeEach(() => {
  vi.stubEnv("MGM_METERING_FIXTURES", "");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await added?.dispose();
  added = null;
  mocks.selectorCalls.length = 0;
  mocks.fallbackReads.length = 0;
  await resetMgmRuntimeForTests();
});

async function start() {
  const runtime = await getMgmRuntime();
  added = await requireActive(runtime.root.plugin(FlatRate), "example-flat-rate-metering");
  managerOfA = fakeClient({ userId: "user-a", organizationId: ORG_A, microgrids: [MICROGRID_A] });
  managerOfB = fakeClient({ userId: "user-b", organizationId: ORG_B, microgrids: [MICROGRID_B] });
}

describe("isolation", () => {
  it("gives two concurrent requests their own service, with their own state", async () => {
    await start();
    const [a, b] = await Promise.all([compose(managerOfA), compose(managerOfB)]);
    try {
      expect(a.estimate).not.toBe(b.estimate);
      expect(a.estimate.scope).toEqual({ organizationId: ORG_A, userId: "user-a" });
      expect(b.estimate.scope).toEqual({ organizationId: ORG_B, userId: "user-b" });

      await a.estimate.total(readRequest(MICROGRID_A));
      await a.estimate.total(readRequest(MICROGRID_A));
      expect(a.estimate.requests).toBe(2);
      // B's service did not see A's two requests.
      expect(b.estimate.requests).toBe(0);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  it("ends one request without touching the other", async () => {
    await start();
    const [a, b] = await Promise.all([compose(managerOfA), compose(managerOfB)]);
    try {
      await a.dispose();
      await expect(a.estimate.total(readRequest(MICROGRID_A))).rejects.toThrow("has ended");
      await expect(b.estimate.total(readRequest(MICROGRID_B))).resolves.toEqual({ totalKwh: 150, meters: 2 });
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  it("refuses a microgrid of another organization before any source is asked, and reads its own through its own client", async () => {
    await start();
    const [a, b] = await Promise.all([compose(managerOfA), compose(managerOfB)]);
    try {
      // A's manager asks about B's microgrid. The capability looks the
      // microgrid's organization up through A's client, finds none, and
      // refuses: no source's selector is asked and no source is read.
      await expect(a.estimate.total(readRequest(MICROGRID_B))).rejects.toThrow(NOT_THIS_ORGANIZATION);
      expect(mocks.selectorCalls).toEqual([]);
      expect(mocks.fallbackReads).toEqual([]);

      // B's own request, on the same root at the same time, gets B's figures through B's client.
      await expect(b.estimate.total(readRequest(MICROGRID_B))).resolves.toEqual({ totalKwh: 150, meters: 2 });
      expect(mocks.selectorCalls).toEqual([{ client: managerOfB, microgridId: MICROGRID_B }]);
      expect(mocks.fallbackReads).toEqual([]);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  it("refuses another organization's microgrid to a person who can see both, so one organization's request does not reach another's", async () => {
    await start();
    // Row-level security shows this person both microgrids, as it would a
    // manager of both organizations. The request was authorized and gated for
    // A alone, so B's microgrid is refused although the person could read it.
    const seesBoth = fakeClient({ userId: "user-a", organizationId: ORG_A, microgrids: [MICROGRID_A, MICROGRID_B] });
    const a = await compose(seesBoth);
    try {
      await expect(a.estimate.total(readRequest(MICROGRID_B))).rejects.toThrow(NOT_THIS_ORGANIZATION);
      expect(mocks.selectorCalls).toEqual([]);
      expect(mocks.fallbackReads).toEqual([]);

      await expect(a.estimate.total(readRequest(MICROGRID_A))).resolves.toEqual({ totalKwh: 150, meters: 2 });
      expect(mocks.selectorCalls).toEqual([{ client: seesBoth, microgridId: MICROGRID_A }]);
    } finally {
      await a.dispose();
    }
  });

  it("fails loudly, and leaks nothing, when a service name is not isolated", async () => {
    await start();
    // Without `isolate`, both requests would share one slot for the name.
    const a = await openOrganizationScope({ organizationId: ORG_A, userId: "user-a", roles: [], supabase: managerOfA });
    const b = await openOrganizationScope({ organizationId: ORG_B, userId: "user-b", roles: [], supabase: managerOfB });
    try {
      await a.load(UsageEstimatePlugin);
      await expect(b.load(UsageEstimatePlugin)).rejects.toThrow(
        `service "${USAGE_ESTIMATE_SERVICE}" has been registered`
      );
    } finally {
      await b.dispose();
      await a.dispose();
    }
  });

  it("refuses to load into a tenant's request, whose organization the caller need not be staff of", async () => {
    await start();
    const scope = await openOrganizationScope(
      { organizationId: ORG_A, userId: "user-a", roles: [], supabase: managerOfA },
      { isolate: [USAGE_ESTIMATE_SERVICE], audience: "tenant" }
    );
    try {
      await expect(scope.load(UsageEstimatePlugin)).rejects.toThrow(
        "The usage estimate example loads only into an organization's request"
      );
      expect(scope.ctx.get(USAGE_ESTIMATE_SERVICE)).toBeUndefined();
    } finally {
      await scope.dispose();
    }
  });
});
