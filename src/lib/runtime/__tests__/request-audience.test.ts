/**
 * The audience of a request scope (MgmRequest.audience): who the request
 * acts for. composeTenantApp opens its scope for a tenant, whose
 * organization id is only their unit's and whose roles are only their
 * tenant rows; every capability plugin that trusts organizationId or roles
 * refuses to load into such a scope, and the tenant app loads into no other.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Plugin } from "cordis";
import { BillingPlugin } from "@/lib/billing/compose";
import { CommunityManagementPlugin } from "@/lib/community-management/compose";
import { BillingReviewPlugin } from "@/lib/cordis/billing-review";
import { MeteringPlugin } from "@/lib/metering/compose";
import { OperationsPlugin } from "@/lib/operations/compose";
import { NotifyingPlugin } from "@/lib/notifying/compose";
import { MonitoringPlugin } from "@/lib/monitoring/compose";
import { ErpnextPlugin } from "@/lib/erpnext/compose";
import { PaymentsPlugin } from "@/lib/payments/compose";
import { TenantAppPlugin } from "@/lib/tenant-app/compose";
import type { TenantUnit } from "@/lib/tenant-app/types";
import { getMgmRuntime, resetMgmRuntimeForTests } from "../root";
import { openOrganizationScope } from "../scope";
import { requireOrganizationAudience, type MgmRequest } from "../services";
import { ERPNEXT_SYNC_JOB, MONITORING_EVALUATE_JOB } from "../worker-jobs";

const ORG = "550e8400-e29b-41d4-a716-44665544000a";
const UNIT = "550e8400-e29b-41d4-a716-4466554400a1";

const request = () => ({ organizationId: ORG, userId: "user-1", roles: [], supabase: {} as never });

/** A worker request's run (composeWorker opens it so; RFC #398 § 5). */
const RUN = {
  workerId: "550e8400-e29b-41d4-a716-4466554400b1",
  job: "example-job",
  runId: "550e8400-e29b-41d4-a716-4466554400b2",
};
const workerRequest = () => ({ ...request(), userId: null });

const unit: TenantUnit = {
  tenantId: UNIT,
  displayName: "Unit A tenant",
  unitLabel: null,
  microgridId: "550e8400-e29b-41d4-a716-446655440099",
  microgridName: "Kasana East",
  timezone: "Africa/Kampala",
  currency: "UGX",
  organizationId: ORG,
};

/** Every capability plugin that takes organizationId and roles as organization access, with a config that would do. */
const ORGANIZATION_PLUGINS: [string, Plugin.Object<never>, unknown][] = [
  ["community-management", CommunityManagementPlugin as Plugin.Object<never>, {}],
  ["metering", MeteringPlugin as Plugin.Object<never>, { repository: {} }],
  ["billing", BillingPlugin as Plugin.Object<never>, { repository: {} }],
  ["operations", OperationsPlugin as Plugin.Object<never>, { repository: {}, metering: {} }],
  ["notifying", NotifyingPlugin as Plugin.Object<never>, { repository: {} }],
  ["monitoring", MonitoringPlugin as Plugin.Object<never>, { repository: {}, detectors: {} }],
  ["erpnext", ErpnextPlugin as Plugin.Object<never>, { repository: {}, service: {} }],
  ["payments", PaymentsPlugin as Plugin.Object<never>, { repository: {} }],
  ["billing-review", BillingReviewPlugin as Plugin.Object<never>, {}],
];

afterEach(async () => {
  await resetMgmRuntimeForTests();
});

describe("openOrganizationScope's audience", () => {
  it("is the organization's unless the composer says otherwise", async () => {
    const scope = await openOrganizationScope(request());
    try {
      expect(scope.request.audience).toBe("organization");
      expect(scope.ctx.get("mgmRequest")).toBe(scope.request);
    } finally {
      await scope.dispose();
    }
  });

  it("is a tenant's when the composer opens it so", async () => {
    const scope = await openOrganizationScope(request(), { audience: "tenant" });
    try {
      expect(scope.ctx.get("mgmRequest")?.audience).toBe("tenant");
    } finally {
      await scope.dispose();
    }
  });

  it("never reopens a tenant's request as an organization's", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const tenantScope = await openOrganizationScope(request(), { audience: "tenant" });
    try {
      await expect(openOrganizationScope(tenantScope.request)).rejects.toThrow(
        "A request for the tenant audience cannot open as one for the organization audience"
      );
    } finally {
      await tenantScope.dispose();
    }
    expect(runtime.root.registry.size).toBe(before);
  });
});

describe("openOrganizationScope's worker", () => {
  it("opens a worker's request with the worker and run it is given, frozen", async () => {
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: { ...RUN } });
    try {
      expect(scope.request.audience).toBe("worker");
      expect(scope.request.worker).toEqual(RUN);
      expect(Object.isFrozen(scope.request.worker)).toBe(true);
    } finally {
      await scope.dispose();
    }
  });

  it("names a worker for the worker audience only", async () => {
    await expect(openOrganizationScope(workerRequest(), { audience: "worker" })).rejects.toThrow(
      "A worker request names its worker and run, and no other request does"
    );
    for (const audience of [undefined, "organization", "tenant"] as const) {
      await expect(openOrganizationScope(request(), { audience, worker: RUN }), String(audience)).rejects.toThrow(
        "A worker request names its worker and run, and no other request does"
      );
    }
  });

  it("gives no other request a worker, and never reopens one for another worker or run", async () => {
    const scope = await openOrganizationScope(request());
    try {
      expect(scope.request).not.toHaveProperty("worker");
    } finally {
      await scope.dispose();
    }
    const workerScope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: RUN });
    try {
      await expect(openOrganizationScope(workerScope.request)).rejects.toThrow(
        "A request for the worker audience cannot open as one for the organization audience"
      );
      await expect(
        openOrganizationScope(workerScope.request, { audience: "worker", worker: { ...RUN, runId: "550e8400-e29b-41d4-a716-4466554400b3" } })
      ).rejects.toThrow("A worker request cannot open for another worker or run");
      const again = await openOrganizationScope(workerScope.request, { audience: "worker", worker: { ...RUN } });
      await again.dispose();
    } finally {
      await workerScope.dispose();
    }
  });
});

describe("capability plugins in a worker's scope", () => {
  it.each(ORGANIZATION_PLUGINS)("refuses to load %s into it, since none opts in for a job", async (_name, plugin, config) => {
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: RUN });
    try {
      await expect(scope.load(plugin, config as never)).rejects.toThrow(
        "loads only into an organization's request, not one for audience worker (job example-job)"
      );
    } finally {
      await scope.dispose();
    }
  });

  it("loads Metering and Monitoring into the monitoring-evaluate job's scope, each with its one narrow service and no capability", async () => {
    const scope = await openOrganizationScope(workerRequest(), {
      audience: "worker",
      worker: { ...RUN, job: MONITORING_EVALUATE_JOB },
    });
    try {
      await scope.load(MeteringPlugin, { repository: {} as never, siteReaderMicrogrids: [] });
      await scope.load(MonitoringPlugin, {
        detectors: { resolve: () => undefined },
        worker: { repository: { apply: async () => ({}) as never, markAttempt: async () => 0 }, microgridIds: [] },
      });
      expect(scope.ctx.get("meteringSiteReader")).toBeDefined();
      expect(scope.ctx.get("monitoringWorker")).toBeDefined();
      // Neither capability: each needs a person (RFC #454 § 5.1).
      for (const name of ["metering", "meteringScope", "meteringRegistry", "monitoring", "monitoringScope"] as const) {
        expect(scope.ctx.get(name), name).toBeUndefined();
      }
      // A microgrid the run did not take is not read, and not written.
      await expect(scope.ctx.get("meteringSiteReader")!.readSiteNow("550e8400-e29b-41d4-a716-4466554400c1")).resolves.toEqual({
        status: "skipped",
        reason: "not_in_run",
      });
      await expect(scope.ctx.get("monitoringWorker")!.markAttempt("550e8400-e29b-41d4-a716-4466554400c1")).rejects.toThrow(
        "not one this run took"
      );
    } finally {
      await scope.dispose();
    }
  });

  it.each(ORGANIZATION_PLUGINS.filter(([name]) => name !== "metering" && name !== "monitoring"))(
    "refuses %s in the monitoring-evaluate job's scope, Notifying included",
    async (_name, plugin, config) => {
      const scope = await openOrganizationScope(workerRequest(), {
        audience: "worker",
        worker: { ...RUN, job: MONITORING_EVALUATE_JOB },
      });
      try {
        await expect(scope.load(plugin, config as never)).rejects.toThrow("not one for audience worker (job monitoring-evaluate)");
      } finally {
        await scope.dispose();
      }
    }
  );

  it("loads billing, community management and ERPNext into the erpnext-sync job's scope, each with its one narrow service and no capability", async () => {
    const supabase = { from: () => ({}) } as never;
    const scope = await openOrganizationScope({ ...workerRequest(), supabase }, {
      audience: "worker",
      worker: { ...RUN, job: ERPNEXT_SYNC_JOB },
    });
    let reader: unknown;
    try {
      await scope.load(BillingPlugin, {});
      await scope.load(CommunityManagementPlugin, {});
      await scope.load(ErpnextPlugin, { sync: { repository: {} as never } });
      reader = scope.ctx.get("issuedInvoices");
      expect(reader).toBeDefined();
      expect(scope.ctx.get("customerAccounts")).toBeDefined();
      expect(scope.ctx.get("erpnextSync")?.organizationId).toBe(ORG);
      // A posting this scope did not claim is not written.
      await expect(scope.ctx.get("erpnextSync")!.settle("p1", { outcome: "release", code: null })).rejects.toThrow(
        "not one this scope claimed"
      );
      // No capability: each needs a person (RFC #494 § 3.2). Nor the
      // microgrids, which only a person's pages list.
      for (const name of ["billing", "billingScope", "communityManagement", "organizationScope", "erpnext", "erpnextScope", "organizationMicrogrids"] as const) {
        expect(scope.ctx.get(name), name).toBeUndefined();
      }
    } finally {
      await scope.dispose();
    }
    // A reader kept past its scope answers nothing.
    await expect((reader as { get(ids: string[]): Promise<unknown> }).get(["x"])).rejects.toThrow("scope has ended");
  });

  it.each(ORGANIZATION_PLUGINS.filter(([name]) => !["billing", "community-management", "erpnext"].includes(name)))(
    "refuses %s in the erpnext-sync job's scope",
    async (_name, plugin, config) => {
      const scope = await openOrganizationScope(workerRequest(), {
        audience: "worker",
        worker: { ...RUN, job: ERPNEXT_SYNC_JOB },
      });
      try {
        await expect(scope.load(plugin, config as never)).rejects.toThrow("not one for audience worker (job erpnext-sync)");
      } finally {
        await scope.dispose();
      }
    }
  );

  it("refuses the tenant app too", async () => {
    const scope = await openOrganizationScope(workerRequest(), { audience: "worker", worker: RUN });
    try {
      await expect(scope.load(TenantAppPlugin, { repository: {} as never, unit })).rejects.toThrow(
        "The tenant app acts only for a tenant's request"
      );
    } finally {
      await scope.dispose();
    }
  });
});

describe("capability plugins in a tenant's scope", () => {
  it.each(ORGANIZATION_PLUGINS)("refuses to load %s into it", async (_name, plugin, config) => {
    const scope = await openOrganizationScope(request(), { audience: "tenant" });
    try {
      await expect(scope.load(plugin, config as never)).rejects.toThrow("loads only into an organization's request, not one for audience tenant");
    } finally {
      await scope.dispose();
    }
  });

  it.each(ORGANIZATION_PLUGINS)("still loads %s into an organization's scope", async (_name, plugin, config) => {
    const scope = await openOrganizationScope(request());
    try {
      await expect(scope.load(plugin, config as never)).resolves.toBeDefined();
    } finally {
      await scope.dispose();
    }
  });

  it("provides billing's and community management's contracts into an organization's scope, and with contractsOnly nothing else", async () => {
    const supabase = { from: () => ({}) } as never;
    const scope = await openOrganizationScope({ ...request(), supabase });
    let microgrids: unknown;
    try {
      await scope.load(BillingPlugin, { contractsOnly: true });
      await scope.load(CommunityManagementPlugin, { contractsOnly: true });
      expect(scope.ctx.get("issuedInvoices")).toBeDefined();
      expect(scope.ctx.get("customerAccounts")).toBeDefined();
      microgrids = scope.ctx.get("organizationMicrogrids");
      expect(microgrids).toBeDefined();
      for (const name of ["billing", "billingScope", "communityManagement", "organizationScope"] as const) {
        expect(scope.ctx.get(name), name).toBeUndefined();
      }
    } finally {
      await scope.dispose();
    }
    // A reader kept past its scope answers nothing.
    await expect((microgrids as { list(o: { limit: number }): Promise<unknown> }).list({ limit: 1 })).rejects.toThrow("scope has ended");

    // Without contractsOnly, the capabilities and the contracts both.
    const full = await openOrganizationScope({ ...request(), supabase });
    try {
      await full.load(BillingPlugin, { repository: {} as never });
      await full.load(CommunityManagementPlugin, {});
      for (const name of ["billing", "communityManagement", "issuedInvoices", "customerAccounts", "organizationMicrogrids"] as const) {
        expect(full.ctx.get(name), name).toBeDefined();
      }
    } finally {
      await full.dispose();
    }
  });

  it("loads the tenant app into a tenant's scope only", async () => {
    const tenantScope = await openOrganizationScope(request(), { audience: "tenant" });
    try {
      await expect(tenantScope.load(TenantAppPlugin, { repository: {} as never, unit })).resolves.toBeDefined();
      expect(tenantScope.ctx.get("tenantApp")).toBeDefined();
    } finally {
      await tenantScope.dispose();
    }

    const organizationScope = await openOrganizationScope(request());
    try {
      await expect(organizationScope.load(TenantAppPlugin, { repository: {} as never, unit })).rejects.toThrow(
        "The tenant app acts only for a tenant's request"
      );
      expect(organizationScope.ctx.get("tenantApp")).toBeUndefined();
    } finally {
      await organizationScope.dispose();
    }
  });
});

describe("requireOrganizationAudience", () => {
  it("fails closed for a request built without openOrganizationScope", () => {
    const built = { ...request() } as unknown as MgmRequest;
    expect(() => requireOrganizationAudience(built, "Billing")).toThrow(
      "Billing loads only into an organization's request, not one for audience undefined"
    );
    expect(() => requireOrganizationAudience({ ...built, audience: "organization" }, "Billing")).not.toThrow();
  });

  it("admits a worker request only for a job the plugin names", () => {
    const worker = { ...request(), userId: null, audience: "worker", worker: RUN } as unknown as MgmRequest;
    expect(() => requireOrganizationAudience(worker, "Billing")).toThrow(
      "Billing loads only into an organization's request, not one for audience worker (job example-job)"
    );
    expect(() => requireOrganizationAudience(worker, "Billing", { workerJobs: ["other-job"] })).toThrow(/audience worker/);
    expect(() => requireOrganizationAudience(worker, "Billing", { workerJobs: ["other-job", "example-job"] })).not.toThrow();
    const unnamed = { ...worker, worker: undefined } as MgmRequest;
    expect(() => requireOrganizationAudience(unnamed, "Billing", { workerJobs: ["example-job"] })).toThrow(
      "Billing loads only into an organization's request, not one for audience worker (job undefined)"
    );
    // An opt-in for a job does not admit a tenant's request.
    expect(() => requireOrganizationAudience({ ...worker, audience: "tenant" } as MgmRequest, "Billing", { workerJobs: ["example-job"] })).toThrow(
      /audience tenant/
    );
  });
});
