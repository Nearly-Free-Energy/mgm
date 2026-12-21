/**
 * The long-lived MGM root context (docs/cordis-runtime.md).
 *
 * One root per module instance — one per warm server process. It loads the
 * platform plugins: the catalog, the plugin gate, the GUI surface with the
 * compiled-in GUIs and each capability's contribution, and the provider
 * registries with the providers that register into them. Platform plugins
 * hold no request data; requests run in isolated children (`scope.ts`).
 */
import "server-only";

import { Context, type Fiber, type Plugin } from "cordis";
import {
  MGM_BUNDLED_PLUGINS,
  getBundledPlugin,
  type MgmPluginName,
} from "@/lib/plugins/bundled";
import { OpenEmsMeteringPlugin } from "@/lib/metering/providers-plugin";
import { FixtureMeteringPlugin } from "@/lib/metering/fixture/plugin";
import { GUI_META } from "@/gui/meta";
import type { GuiMeta } from "@/lib/gui/contract";
import { SurfaceRegistry } from "@/lib/gui/host/server/surface-registry";
import { PesapalProviderPlugin } from "@/lib/payments/providers/pesapal/plugin";
import { SmtpTransportPlugin } from "@/lib/email/smtp/plugin";
import { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import { AnthropicModelPlugin } from "@/lib/assistant-models/anthropic-plugin";
import { OrganizationDirectorySurfacePlugin } from "@/lib/organization-directory/surface-plugin";
import { CommunityManagementSurfacePlugin } from "@/lib/community-management/surface-plugin";
import { MeteringSurfacePlugin } from "@/lib/metering/surface-plugin";
import { BillingSurfacePlugin } from "@/lib/billing/surface-plugin";
import { PaymentsSurfacePlugin } from "@/lib/payments/surface-plugin";
import { TenantAppSurfacePlugin } from "@/lib/tenant-app/surface-plugin";
import { OperationsSurfacePlugin } from "@/lib/operations/surface-plugin";
import { NoticeTopicRegistry } from "@/lib/notifying/topics";
import { NoticeChannelRegistry } from "@/lib/notifying/channels";
import { NotifyingPlatformPlugin } from "@/lib/notifying/platform-plugin";
import { NotifyingSurfacePlugin } from "@/lib/notifying/surface-plugin";
import { DetectorRegistry } from "@/lib/monitoring/registry";
import { MonitoringPlatformPlugin } from "@/lib/monitoring/platform-plugin";
import { MonitoringSurfacePlugin } from "@/lib/monitoring/surface-plugin";
import { ErpnextSurfacePlugin } from "@/lib/erpnext/surface-plugin";
import { SiteChecksSurfacePlugin } from "@/lib/site-checks/surface-plugin";
import { MgmGate } from "./gate";
import {
  MailTransportRegistry,
  MeteringProviderFactories,
  PaymentProviderRegistry,
  type MgmCatalog,
} from "./services";

export const CatalogPlugin = {
  name: "mgm-catalog",
  apply(ctx: Context) {
    const catalog: MgmCatalog = {
      plugins: MGM_BUNDLED_PLUGINS,
      get: (name) => getBundledPlugin(name),
      isCore: (name: MgmPluginName) => getBundledPlugin(name)?.core ?? false,
    };
    ctx.provide("mgmCatalog", catalog);
  },
} satisfies Plugin.Object<void>;

export const GatePlugin = {
  name: "mgm-gate",
  inject: ["mgmCatalog"],
  apply(ctx: Context) {
    ctx.provide("mgmGate", new MgmGate(ctx.mgmCatalog));
  },
} satisfies Plugin.Object<void>;

/**
 * The GUI surface: capability contributions and installed GUIs, checked when
 * they register. A root service, never a request one (docs/cordis-runtime.md
 * § "GUI surface").
 */
export const SurfacePlugin = {
  name: "mgm-surface",
  inject: ["mgmCatalog"],
  apply(ctx: Context) {
    ctx.provide("mgmSurface", new SurfaceRegistry(ctx.mgmCatalog));
  },
} satisfies Plugin.Object<void>;

/** Installs one compiled-in GUI's metadata. The Cordis plugin name is the GUI's name. */
export function guiInstallPlugin(name: string, meta: GuiMeta) {
  return {
    name,
    inject: ["mgmSurface"],
    apply(ctx: Context) {
      if (meta.name !== name) {
        throw new Error(`GUI "${name}" names itself "${meta.name}" in its metadata`);
      }
      // Installation is undone when this fiber unloads.
      ctx.effect(() => ctx.mgmSurface.install(meta));
    },
  } satisfies Plugin.Object<void>;
}

export const MeteringProvidersPlugin = {
  name: "metering-providers",
  apply(ctx: Context) {
    ctx.provide("meteringProviders", new MeteringProviderFactories());
  },
} satisfies Plugin.Object<void>;

export const PaymentProvidersPlugin = {
  name: "payment-providers",
  apply(ctx: Context) {
    ctx.provide("paymentProviderRegistry", new PaymentProviderRegistry());
  },
} satisfies Plugin.Object<void>;

export const MailTransportsPlugin = {
  name: "mail-transports",
  apply(ctx: Context) {
    ctx.provide("mailTransports", new MailTransportRegistry());
  },
} satisfies Plugin.Object<void>;

/**
 * The registry of notice topics (RFC #454 § 4.6). A root service, never a
 * request one: producers' platform plugins register their topics here, and
 * it exists whatever any organization's switches say. Monitoring's platform
 * plugin registers monitoring.incident.
 */
export const NoticeTopicsPlugin = {
  name: "notice-topics",
  apply(ctx: Context) {
    ctx.provide("noticeTopics", new NoticeTopicRegistry());
  },
} satisfies Plugin.Object<void>;

/**
 * The registry of notice channels (RFC #454 § 4.7). A root service, never a
 * request one; Notifying's platform plugin registers `email`.
 */
export const NoticeChannelsPlugin = {
  name: "notice-channels",
  apply(ctx: Context) {
    ctx.provide("noticeChannels", new NoticeChannelRegistry());
  },
} satisfies Plugin.Object<void>;

/**
 * The registry of Monitoring's detectors (RFC #454 § 4.2). A root service,
 * never a request one: Monitoring's platform plugin registers the bundled
 * detectors, and a later detector is a plugin that registers here, so no
 * route changes for it.
 */
export const MonitoringDetectorsPlugin = {
  name: "monitoring-detectors",
  apply(ctx: Context) {
    ctx.provide("monitoringDetectors", new DetectorRegistry());
  },
} satisfies Plugin.Object<void>;

/**
 * The registry of model providers (ADR-007 decision 5). A root service, never
 * a request one; it starts empty, and a provider is there only because its
 * plugin registered it.
 */
export const ModelProvidersPlugin = {
  name: "model-providers",
  apply(ctx: Context) {
    ctx.provide("modelProviders", new ModelProviderRegistry());
  },
} satisfies Plugin.Object<void>;

/** Load order matters only for readability; Cordis resolves `inject`. */
export const PLATFORM_PLUGINS: readonly Plugin.Object<void>[] = [
  CatalogPlugin,
  GatePlugin,
  SurfacePlugin,
  ...Object.entries(GUI_META).map(([name, meta]) => guiInstallPlugin(name, meta)),
  OrganizationDirectorySurfacePlugin,
  CommunityManagementSurfacePlugin,
  MeteringSurfacePlugin,
  BillingSurfacePlugin,
  PaymentsSurfacePlugin,
  TenantAppSurfacePlugin,
  OperationsSurfacePlugin,
  NotifyingSurfacePlugin,
  MonitoringSurfacePlugin,
  ErpnextSurfacePlugin,
  SiteChecksSurfacePlugin,
  MeteringProvidersPlugin,
  OpenEmsMeteringPlugin,
  FixtureMeteringPlugin,
  PaymentProvidersPlugin,
  PesapalProviderPlugin,
  MailTransportsPlugin,
  SmtpTransportPlugin,
  NoticeTopicsPlugin,
  NoticeChannelsPlugin,
  NotifyingPlatformPlugin,
  MonitoringDetectorsPlugin,
  MonitoringPlatformPlugin,
  ModelProvidersPlugin,
  AnthropicModelPlugin,
];

export type MgmRuntime = {
  root: Context;
  catalog: MgmCatalog;
  gate: MgmGate;
  /** The registry itself, for the host's reads; plugins see `ctx.mgmSurface`, typed MgmSurface. */
  mgmSurface: SurfaceRegistry;
  meteringProviders: MeteringProviderFactories;
  paymentProviders: PaymentProviderRegistry;
  mailTransports: MailTransportRegistry;
  noticeTopics: NoticeTopicRegistry;
  noticeChannels: NoticeChannelRegistry;
  monitoringDetectors: DetectorRegistry;
  modelProviders: ModelProviderRegistry;
  /** Platform plugin fibers, for diagnostics and tests. */
  fibers: readonly Fiber[];
};

/**
 * `FiberState.ACTIVE`. Cordis declares `FiberState` as an ambient const enum,
 * which `isolatedModules` cannot read — if Cordis renumbers it, revisit.
 * `runtime.test.ts` compares it with the value Cordis exports at runtime.
 */
export const FIBER_ACTIVE = 2;

/** Wait for a fiber and fail if it is not active (missing inject, error). */
export async function requireActive(fiber: Fiber, label: string): Promise<Fiber> {
  await fiber;
  if (fiber.state !== FIBER_ACTIVE) {
    throw new Error(`Cordis plugin "${label}" did not activate`);
  }
  return fiber;
}

/**
 * Loads `plugins` into `root` in order. If one fails, unloads those already
 * loaded, newest first, and rethrows its error. getMgmRuntime loads
 * PLATFORM_PLUGINS through it; tests pass their own lists.
 */
export async function loadPlatformPlugins(
  root: Context,
  plugins: readonly Plugin.Object<void>[]
): Promise<Fiber[]> {
  const fibers: Fiber[] = [];
  try {
    for (const plugin of plugins) {
      fibers.push(await requireActive(root.plugin(plugin), plugin.name ?? "anonymous"));
    }
  } catch (error) {
    await Promise.allSettled([...fibers].reverse().map((fiber) => fiber.dispose()));
    throw error;
  }
  return fibers;
}

async function createRuntime(): Promise<MgmRuntime> {
  const root = new Context();
  const fibers = await loadPlatformPlugins(root, PLATFORM_PLUGINS);
  return {
    root,
    catalog: root.get("mgmCatalog") as MgmCatalog,
    gate: root.get("mgmGate") as MgmGate,
    mgmSurface: root.get("mgmSurface") as SurfaceRegistry,
    meteringProviders: root.get("meteringProviders") as MeteringProviderFactories,
    paymentProviders: root.get("paymentProviderRegistry") as PaymentProviderRegistry,
    mailTransports: root.get("mailTransports") as MailTransportRegistry,
    noticeTopics: root.get("noticeTopics") as NoticeTopicRegistry,
    noticeChannels: root.get("noticeChannels") as NoticeChannelRegistry,
    monitoringDetectors: root.get("monitoringDetectors") as DetectorRegistry,
    modelProviders: root.get("modelProviders") as ModelProviderRegistry,
    fibers,
  };
}

let runtime: Promise<MgmRuntime> | null = null;

export function getMgmRuntime(): Promise<MgmRuntime> {
  if (!runtime) {
    runtime = createRuntime().catch((error) => {
      // Do not cache a failed start; the next request retries.
      runtime = null;
      throw error;
    });
  }
  return runtime;
}

/** Tests only: dispose the root so the next call builds a fresh one. */
export async function resetMgmRuntimeForTests(): Promise<void> {
  const current = runtime;
  runtime = null;
  if (!current) return;
  try {
    const { fibers } = await current;
    for (const fiber of [...fibers].reverse()) await fiber.dispose();
  } catch {
    // A failed start has nothing to dispose.
  }
}
