import { afterEach, describe, expect, it, vi } from "vitest";
import * as cordis from "cordis";
import { Context, type Fiber, type Plugin } from "cordis";
import { MGM_BUNDLED_PLUGINS } from "@/lib/plugins/bundled";
import { GRIDTOP_META } from "@/gui/gridtop/meta";
import { GUI_CONTRACT, type GuiMeta } from "@/lib/gui/contract";
import type { Contribution } from "@/lib/gui/surface";
import type { SurfaceRegistry } from "@/lib/gui/host/server/surface-registry";
import { BILLING_SURFACE } from "@/lib/gui/__tests__/fixtures/billing-surface";
import {
  CatalogPlugin,
  FIBER_ACTIVE,
  SurfacePlugin,
  getMgmRuntime,
  guiInstallPlugin,
  loadPlatformPlugins,
  resetMgmRuntimeForTests,
} from "../root";
import { openOrganizationScope, REQUEST_SERVICES } from "../scope";
import { MailTransportRegistry, PaymentProviderRegistry, type MgmRequest } from "../services";
import "../services";

vi.mock("@/lib/metering/openems-provider", () => ({
  createOpenEmsMeteringProvider: (supabase: unknown) => ({ kind: "openems", supabase }),
}));

const ORG_A = "550e8400-e29b-41d4-a716-44665544000a";
const ORG_B = "550e8400-e29b-41d4-a716-44665544000b";

declare module "cordis" {
  interface Context {
    probe?: { organizationId: string; active(): boolean };
    decoy?: string;
  }
}

// The runtime object behind Cordis's ambient const enum (see FIBER_ACTIVE).
const FiberState = (cordis as unknown as { FiberState: Record<string, number> }).FiberState;

/** Listeners registered on the root's event bus, for leak checks. */
function rootListenerCount(root: Context): number {
  const hooks = (root.events as unknown as { _hooks: Record<string, unknown[]> })._hooks;
  return Object.values(hooks).reduce((total, list) => total + list.length, 0);
}

const ProbePlugin = {
  name: "probe",
  inject: ["mgmRequest"],
  apply(ctx: Context) {
    let active = true;
    ctx.provide("probe", {
      organizationId: ctx.mgmRequest.organizationId,
      active: () => active,
    });
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<void>;

function request(organizationId: string) {
  return { organizationId, userId: "user-1", roles: [], supabase: { id: organizationId } as never };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await resetMgmRuntimeForTests();
});

describe("MGM root runtime", () => {
  it("loads the platform plugins once and reuses the root", async () => {
    // The assertion below that no model provider registers holds only without the installation's key.
    vi.stubEnv("MGM_ANTHROPIC_API_KEY", "");
    const runtime = await getMgmRuntime();
    expect(await getMgmRuntime()).toBe(runtime);
    expect(runtime.fibers.map((fiber) => fiber.name)).toEqual([
      "mgm-catalog",
      "mgm-gate",
      "mgm-surface",
      "gridtop",
      "organization-directory-surface",
      "community-management-surface",
      "metering-surface",
      "billing-surface",
      "payments-surface",
      "tenant-app-surface",
      "operations-surface",
      "notifying-surface",
      "monitoring-surface",
      "erpnext-surface",
      "site-checks-surface",
      "metering-providers",
      "openems-metering",
      "fixture-metering",
      "payment-providers",
      "pesapal",
      "mail-transports",
      "smtp",
      "notice-topics",
      "notice-channels",
      "notifying-platform",
      "monitoring-detectors",
      "monitoring-platform",
      "model-providers",
      "anthropic-model",
    ]);
    expect(runtime.catalog.plugins).toBe(MGM_BUNDLED_PLUGINS);
    expect(runtime.meteringProviders.names()).toEqual(["openems"]);
    expect(runtime.paymentProviders.names()).toEqual(["pesapal"]);
    expect(runtime.mailTransports.has("smtp")).toBe(true);
    // Monitoring registers its topic (MON 5); email is built in (RFC #454 § 4.7).
    expect(runtime.noticeTopics.ids()).toEqual(["monitoring.incident"]);
    // The bundled detectors, registered by Monitoring's platform plugin (RFC #454 § 4.2).
    expect(runtime.monitoringDetectors.list().map((detector) => detector.name).sort()).toEqual([
      "battery-charge",
      "battery-voltage",
      "gateway-offline",
      "grid-outage",
      "meter-voltage",
    ]);
    expect(runtime.noticeChannels.ids()).toEqual(["email"]);
    // No model provider without the installation's credential (ADR-007 decision 5).
    expect(runtime.modelProviders.names()).toEqual([]);
    // Each contribution or compiled-in GUI added later shows up here.
    expect(runtime.mgmSurface.snapshot().views.map((v) => `${v.plugin} ${v.def.id}`)).toEqual([
      "organization-directory org.today",
      "organization-directory org.workers",
      "metering metering.site-day",
      "billing billing.periods",
      "billing billing.period-review",
      "billing billing.not-billed",
      "billing billing.period-history",
      "billing billing.close-checklist",
      "billing billing.send-queue",
      "billing billing.savings",
      "billing billing.invoice-settings",
      "billing billing.current-periods",
      "payments payments.bill-attempts",
      "payments payments.payment-setup",
      "tenant-app tenant.home",
      "tenant-app tenant.usage-month",
      "tenant-app tenant.usage-day",
      "tenant-app tenant.connected-apps",
      "operations operations.investigations",
      "operations operations.investigation",
      "operations operations.investigation-run",
      "notifying notifying.subscriptions",
      "monitoring monitoring.incidents",
      "monitoring monitoring.incident",
      "monitoring monitoring.rules",
      "erpnext erpnext.setup",
      "erpnext erpnext.mapping",
      "erpnext erpnext.postings",
      "site-checks checks.runs",
      "site-checks checks.run",
    ]);
    expect([...new Set(runtime.mgmSurface.snapshot().nav.map((entry) => entry.plugin))]).toEqual([
      "organization-directory",
      "community-management",
      "metering",
      "billing",
      "payments",
      "tenant-app",
      "notifying",
      "erpnext",
      "site-checks",
    ]);
    expect(runtime.mgmSurface.snapshot().guis).toEqual([GRIDTOP_META]);
  });

  it("registers the synthetic metering provider only while MGM_METERING_FIXTURES is on", async () => {
    vi.stubEnv("MGM_METERING_FIXTURES", "");
    expect((await getMgmRuntime()).meteringProviders.names()).toEqual(["openems"]);
    vi.stubEnv("MGM_METERING_FIXTURES", "1");
    // The setting is read when the root loads, so it takes a new root.
    expect((await getMgmRuntime()).meteringProviders.names()).toEqual(["openems"]);
    await resetMgmRuntimeForTests();
    const runtime = await getMgmRuntime();
    expect(runtime.meteringProviders.names()).toEqual(["openems", "synthetic"]);
    // The tenant usage views read meter energy from it.
    expect(runtime.meteringProviders.create("synthetic", {} as never).getDeviceEnergySeries).toBeTypeOf("function");
  });

  it("binds metering factories to the caller's client", async () => {
    const runtime = await getMgmRuntime();
    const supabase = { caller: "a" } as never;
    expect(runtime.meteringProviders.create("openems", supabase)).toEqual({
      kind: "openems",
      supabase,
    });
  });

  it("unregisters providers when the platform plugin unloads", async () => {
    const runtime = await getMgmRuntime();
    const pesapal = runtime.fibers.find((fiber) => fiber.name === "pesapal");
    await pesapal?.dispose();
    expect(runtime.paymentProviders.names()).toEqual([]);
  });

  it("removes a capability's contribution when its surface plugin unloads", async () => {
    const runtime = await getMgmRuntime();
    const metering = runtime.fibers.find((fiber) => fiber.name === "metering-surface");
    await metering?.dispose();
    expect(runtime.mgmSurface.snapshot().nav.some((entry) => entry.plugin === "metering")).toBe(false);
  });

  it("builds a fresh root after reset", async () => {
    const first = await getMgmRuntime();
    await resetMgmRuntimeForTests();
    const second = await getMgmRuntime();
    expect(second).not.toBe(first);
    expect(second.root).not.toBe(first.root);
  });
});

const META: GuiMeta = {
  name: "probe",
  title: "Probe",
  version: "0.1.0",
  contract: "^0.2",
  styles: "./styles.css",
  dependencies: [],
};

describe("the GUI surface on the root", () => {
  it("is the root's service in a request scope, never a request service", async () => {
    const runtime = await getMgmRuntime();
    const scope = await openOrganizationScope(request(ORG_A));
    try {
      expect(scope.ctx.get("mgmSurface")).toBe(runtime.root.get("mgmSurface"));
      expect(scope.ctx.get("mgmSurface")).toBe(runtime.mgmSurface);
      expect(REQUEST_SERVICES).not.toContain("mgmSurface");
    } finally {
      await scope.dispose();
    }
  });

  it("stops a root whose contribution is refused, naming the plugin and the path", async () => {
    const unprepared: Record<string, unknown> = { ...BILLING_SURFACE.actions?.[2] };
    delete unprepared.prepare;
    const BrokenSurface = {
      name: "billing-surface",
      inject: ["mgmSurface"],
      apply(ctx: Context) {
        ctx.effect(() => ctx.mgmSurface.contribute({ plugin: "billing", actions: [unprepared] } as Contribution));
      },
    } satisfies Plugin.Object<void>;
    const root = new Context();
    await expect(loadPlatformPlugins(root, [CatalogPlugin, SurfacePlugin, BrokenSurface])).rejects.toThrow(
      /"billing"[\s\S]*actions\[0\]\.prepare/
    );
    // The plugins loaded before it were unloaded.
    expect(root.get("mgmSurface")).toBeUndefined();
    expect(root.get("mgmCatalog")).toBeUndefined();
  });

  it("installs a compiled-in GUI from its plugin and removes it on unload", async () => {
    const root = new Context();
    const [, surface, probe] = await loadPlatformPlugins(root, [
      CatalogPlugin,
      SurfacePlugin,
      guiInstallPlugin("probe", META),
    ]);
    const registry = root.get("mgmSurface") as SurfaceRegistry;
    expect(registry.gui("probe")).toEqual(META);
    await probe.dispose();
    expect(registry.gui("probe")).toBeUndefined();
    await surface.dispose();
  });

  it("refuses a GUI whose range excludes the contract, or whose key differs from its name", async () => {
    await expect(
      loadPlatformPlugins(new Context(), [CatalogPlugin, SurfacePlugin, guiInstallPlugin("probe", { ...META, contract: "^0.3" })])
    ).rejects.toThrow(`GUI "probe" supports GUI contract ^0.3; this MGM provides ${GUI_CONTRACT}`);
    await expect(
      loadPlatformPlugins(new Context(), [CatalogPlugin, SurfacePlugin, guiInstallPlugin("other", META)])
    ).rejects.toThrow('GUI "other" names itself "probe" in its metadata');
  });
});

describe("organization request scopes", () => {
  it("isolates concurrent requests and cascades disposal", async () => {
    const [a, b] = await Promise.all([
      openOrganizationScope(request(ORG_A), { isolate: ["probe"] }),
      openOrganizationScope(request(ORG_B), { isolate: ["probe"] }),
    ]);
    await Promise.all([a.load(ProbePlugin), b.load(ProbePlugin)]);

    const probeA = a.ctx.get("probe");
    const probeB = b.ctx.get("probe");
    expect(probeA?.organizationId).toBe(ORG_A);
    expect(probeB?.organizationId).toBe(ORG_B);
    expect(a.ctx.get("mgmRequest")?.organizationId).toBe(ORG_A);

    await a.dispose();
    expect(probeA?.active()).toBe(false);
    expect(probeB?.active()).toBe(true);
    expect(b.ctx.get("probe")?.organizationId).toBe(ORG_B);

    await b.dispose();
    expect(probeB?.active()).toBe(false);
  });

  it("fails loudly when a request service is not isolated", async () => {
    const a = await openOrganizationScope(request(ORG_A));
    const b = await openOrganizationScope(request(ORG_B));
    await a.load(ProbePlugin);
    await expect(b.load(ProbePlugin)).rejects.toThrow('service "probe" has been registered');
    await b.dispose();
    await a.dispose();
  });

  it("leaves no request fibers registered after dispose", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    for (let i = 0; i < 5; i++) {
      const scope = await openOrganizationScope(request(ORG_A), { isolate: ["probe"] });
      await scope.load(ProbePlugin);
      await scope.dispose();
    }
    expect(runtime.root.registry.size).toBe(before);
  });

  it("rejects a plugin whose injected service is missing", async () => {
    const scope = await openOrganizationScope(request(ORG_A));
    const Needy = { name: "needy", inject: ["notProvided"], apply() {} };
    await expect(scope.load(Needy)).rejects.toThrow('Cordis plugin "needy" did not activate');
    await scope.dispose();
  });

  it("unloads everything when a capability load fails and the scope is disposed", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const scope = await openOrganizationScope(request(ORG_A), { isolate: ["probe", "broken"] });
    const probeFiber = await scope.load(ProbePlugin);
    const probe = scope.ctx.get("probe");

    // Provides a request service, then fails — the composers' failure path.
    let brokenFiber: Fiber | undefined;
    const Broken = {
      name: "broken",
      inject: ["probe"],
      apply(ctx: Context) {
        brokenFiber = ctx.fiber;
        ctx.provide("broken", {});
        throw new Error("capability failed to start");
      },
    };
    await expect(scope.load(Broken)).rejects.toThrow("capability failed to start");

    // Between the rejected load and dispose: the half-provided service is not
    // served, and the capabilities that did start are untouched.
    expect(brokenFiber).toBeDefined();
    expect(brokenFiber?.state).toBe(FiberState.FAILED);
    expect(scope.ctx.get("broken")).toBeUndefined();
    expect(probe?.active()).toBe(true);
    expect(scope.ctx.get("mgmRequest")?.organizationId).toBe(ORG_A);

    await scope.dispose();

    expect(probe?.active()).toBe(false);
    expect(scope.ctx.get("mgmRequest")).toBeUndefined();
    expect(scope.ctx.get("broken")).toBeUndefined();
    expect(runtime.root.registry.size).toBe(before);
    // cordiverse/cordis#133: a failed fiber settles to DISPOSED too (rc.10 left it FAILED).
    expect(brokenFiber?.state).toBe(FiberState.DISPOSED);
    expect(probeFiber.state).toBe(FiberState.DISPOSED);

    // The next request on the same root starts clean.
    const next = await openOrganizationScope(request(ORG_B), { isolate: ["probe"] });
    await next.load(ProbePlugin);
    expect(next.ctx.get("probe")?.organizationId).toBe(ORG_B);
    await next.dispose();
    expect(runtime.root.registry.size).toBe(before);
  });

  it("keeps mgmRequest private across many concurrent scopes", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const requests = Array.from({ length: 40 }, (_, i) => ({
      ...request(i % 2 ? ORG_A : ORG_B),
      userId: `user-${i}`,
    }));

    // Reads mgmRequest again after yielding. Fixed delays of 0–6 ms by position
    // make the reads resume in a different order from the loads, every run.
    // Keyed by user: openOrganizationScope provides its own copy of each
    // request, with its audience set.
    const mismatches: MgmRequest[] = [];
    const delay = new Map<string | null, number>(requests.map((r, i) => [r.userId, (requests.length - i) % 7]));
    const Reader = {
      name: "reader",
      inject: ["mgmRequest"],
      async apply(ctx: Context, expected: MgmRequest) {
        await new Promise((resolve) => setTimeout(resolve, delay.get(expected.userId)));
        if (ctx.mgmRequest !== expected) mismatches.push(expected);
      },
    } satisfies Plugin.Object<MgmRequest>;

    const scopes = await Promise.all(
      requests.map((r) => openOrganizationScope(r, { isolate: ["probe"] }))
    );
    await Promise.all(
      scopes.map((scope) => Promise.all([scope.load(ProbePlugin), scope.load(Reader, scope.request)]))
    );
    expect(mismatches).toEqual([]);

    const check = (live: typeof scopes) => {
      for (const scope of live) {
        expect(scope.ctx.get("mgmRequest")).toBe(scope.request);
        expect(scope.ctx.get("probe")?.organizationId).toBe(scope.request.organizationId);
      }
    };
    check(scopes);

    // Dispose every third scope concurrently; the rest still see only their own request.
    const [gone, kept] = [scopes.filter((_, i) => i % 3 === 0), scopes.filter((_, i) => i % 3 !== 0)];
    await Promise.all(gone.map((scope) => scope.dispose()));
    for (const scope of gone) expect(scope.ctx.get("mgmRequest")).toBeUndefined();
    check(kept);

    await Promise.all(kept.map((scope) => scope.dispose()));
    expect(runtime.root.registry.size).toBe(before);
  });

  it("refuses loads after dispose", async () => {
    const scope = await openOrganizationScope(request(ORG_A));
    await scope.dispose();
    await expect(scope.load(ProbePlugin)).rejects.toThrow("disposed");
  });

  it("isolates every request-level service name", () => {
    expect(new Set(REQUEST_SERVICES).size).toBe(REQUEST_SERVICES.length);
    expect(REQUEST_SERVICES).toContain("mgmRequest");
  });
});

describe("Cordis guarantees the request scopes rely on", () => {
  it("gates on the ACTIVE state Cordis exports", () => {
    // The state assertions below compare against these; a missing key would pass vacuously.
    for (const state of ["ACTIVE", "FAILED", "DISPOSED"]) {
      expect(FiberState[state]).toEqual(expect.any(Number));
    }
    expect(FIBER_ACTIVE).toBe(FiberState.ACTIVE);
  });

  it("does not serve a root service through a name the scope isolates", async () => {
    const runtime = await getMgmRuntime();
    const decoy = await loadRootDecoy(runtime.root);
    try {
      const scope = await openOrganizationScope(request(ORG_A), { isolate: ["decoy"] });
      try {
        expect(scope.ctx.get("decoy")).toBeUndefined();
        const Wants = { name: "wants-decoy", inject: ["decoy"], apply() {} };
        await expect(scope.load(Wants)).rejects.toThrow('Cordis plugin "wants-decoy" did not activate');
        expect(runtime.root.get("decoy")).toBe("SENTINEL");
      } finally {
        await scope.dispose();
      }
    } finally {
      await decoy.dispose();
    }
  });

  async function loadProviderAndDependent(order: string[]) {
    const scope = await openOrganizationScope(request(ORG_A), { isolate: ["shared"] });
    // Effects unwind in reverse, so this one, registered before provide(),
    // records the provider only once its provision has been released.
    const provider = await scope.load({
      name: "provider",
      apply(ctx: Context) {
        ctx.effect(() => () => void order.push("provider"));
        ctx.provide("shared", {});
      },
    });
    await scope.load({
      name: "dependent",
      inject: ["shared"],
      apply(ctx: Context) {
        ctx.effect(() => () => void order.push("dependent"));
      },
    });
    return { scope, provider };
  }

  it("disposes a dependent before the provider it injects", async () => {
    const order: string[] = [];
    const { scope, provider } = await loadProviderAndDependent(order);
    // cordiverse/cordis#196: rc.10 tore the provider down first.
    await provider.dispose();
    expect(order).toEqual(["dependent", "provider"]);
    await scope.dispose();
  });

  it("disposes a dependent before its provider through scope.dispose()", async () => {
    const order: string[] = [];
    const { scope } = await loadProviderAndDependent(order);
    await scope.dispose();
    expect(order).toEqual(["dependent", "provider"]);
  });

  it("removes a request plugin's listeners when the scope is disposed", async () => {
    const runtime = await getMgmRuntime();
    const before = rootListenerCount(runtime.root);
    const scope = await openOrganizationScope(request(ORG_A));
    const listener = await scope.load({
      name: "listener",
      apply(ctx: Context) {
        ctx.on("internal/update", () => {});
        ctx.on("mgm/test-event" as never, (() => {}) as never);
      },
    });
    expect(rootListenerCount(runtime.root)).toBe(before + 1);
    expect(listener._hooks["internal/update"]).toHaveLength(1);

    await scope.dispose();
    expect(rootListenerCount(runtime.root)).toBe(before);
    // cordiverse/cordis#56: rc.10 kept the internal/update hook after dispose.
    expect(listener._hooks["internal/update"]).toHaveLength(0);
  });

  it("disposes a scope once, however many callers ask", async () => {
    const runtime = await getMgmRuntime();
    const before = runtime.root.registry.size;
    const scope = await openOrganizationScope(request(ORG_A), { isolate: ["probe"] });
    const fiber = await scope.load(ProbePlugin);
    const probe = scope.ctx.get("probe");

    await Promise.all([scope.dispose(), scope.dispose()]);
    await scope.dispose();

    expect(probe?.active()).toBe(false);
    expect(fiber.state).toBe(FiberState.DISPOSED);
    expect(runtime.root.registry.size).toBe(before);
  });
});

async function loadRootDecoy(root: Context): Promise<Fiber> {
  const fiber = root.plugin({
    name: "decoy",
    apply(ctx: Context) {
      ctx.provide("decoy", "SENTINEL");
    },
  });
  await fiber;
  return fiber;
}

describe("PaymentProviderRegistry", () => {
  it("returns payments_unknown_provider for an unregistered provider", async () => {
    const registry = new PaymentProviderRegistry();
    await expect(
      registry.forAccount({ provider: "pesapal" } as never)
    ).resolves.toMatchObject({ ok: false, code: "payments_unknown_provider" });
  });

  it("answers payments_unknown_provider to a configuration test for an unregistered provider", async () => {
    const registry = new PaymentProviderRegistry();
    await expect(
      registry.testConfiguration({ provider: "pesapal", consumerKey: "k", consumerSecret: "s", sandbox: true })
    ).resolves.toMatchObject({ ok: false, reason: "payments_unknown_provider" });
  });

  it("hands a configuration test to the provider's factory", async () => {
    const registry = new PaymentProviderRegistry();
    const testConfiguration = vi.fn(async () => ({ ok: true as const, baseUrl: "b", ipnId: "i", ipnUrl: "u" }));
    registry.register("pesapal", { forAccount: vi.fn(), testConfiguration });
    const input = { provider: "pesapal" as const, consumerKey: "k", consumerSecret: "s", sandbox: true };
    await expect(registry.testConfiguration(input)).resolves.toMatchObject({ ok: true, ipnId: "i" });
    expect(testConfiguration).toHaveBeenCalledWith(input);
  });

  it("rejects duplicate registration", () => {
    const registry = new PaymentProviderRegistry();
    const factory = { forAccount: vi.fn(), testConfiguration: vi.fn() };
    registry.register("pesapal", factory);
    expect(() => registry.register("pesapal", factory)).toThrow("already registered");
  });
});

describe("MailTransportRegistry", () => {
  const settings = {
    kind: "smtp" as const,
    host: "smtp.example.com",
    port: 587 as const,
    username: "u",
    password: "p",
    fromAddress: "notices@example.com",
    fromName: null,
    replyTo: null,
  };

  it("refuses a kind nothing registered", () => {
    expect(() => new MailTransportRegistry().create(settings)).toThrow("not registered");
  });

  it("rejects duplicate registration, and unregisters only its own factory", () => {
    const registry = new MailTransportRegistry();
    const transport = { send: vi.fn() };
    const unregister = registry.register("smtp", () => transport);
    expect(() => registry.register("smtp", () => transport)).toThrow("already registered");
    expect(registry.create(settings)).toBe(transport);
    unregister();
    expect(registry.has("smtp")).toBe(false);
  });
});
