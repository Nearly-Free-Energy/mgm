/**
 * Service declarations for the MGM Cordis runtime.
 *
 * Platform services live on the long-lived root context and hold no request
 * data. `mgmRequest` is provided once per request inside an isolated child
 * context (see `scope.ts`). Capability services (`metering`, `billing`, …)
 * keep their existing declarations next to their plugins.
 */
import "server-only";

import type { Context } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BundledPlugin, MgmPluginName } from "@/lib/plugins/bundled";
import type { MgmSurface } from "@/lib/gui/surface";
import type { ModelProviderRegistry } from "@/lib/assistant/model/providers";
import type { MeteringProvider } from "@/lib/metering/types";
import { MeteringError, type MeteringErrorReason } from "@/lib/metering/errors";
import type { MeteringProviderName } from "@/lib/metering/registry";
import type { ProviderFactory } from "@/lib/payments/repository";
import type { MailSenderSettings, MailTransport, MailTransportFactory } from "@/lib/email/types";
import type { NoticeTopicRegistry } from "@/lib/notifying/topics";
import type { NoticeChannelRegistry } from "@/lib/notifying/channels";
import type { DetectorRegistry } from "@/lib/monitoring/registry";
import type { UserRoleRecord } from "@/lib/types/domain";
import type { Caller } from "./caller";
import type { MgmGate } from "./gate";

/**
 * Who a request acts for. "organization": `organizationId` and `roles` are
 * what the composer authorized for the organization (or, for billing-review
 * and the public payment surfaces, what that composer says they are).
 * "tenant": a tenant-app request (composeTenantApp), where the organization
 * is only the tenant's unit's and the roles only the tenant's rows, so
 * neither is access to the organization. "worker": one run of an
 * application job (composeWorker, ./worker.ts; RFC #398 § 5), for one
 * worker and one organization, with no person, no roles and the service
 * client, so neither is access a person was given. openOrganizationScope
 * sets it.
 */
export type RequestAudience = "organization" | "tenant" | "worker";

/**
 * The run a worker request acts for (MgmRequest.worker): the worker, its
 * job in WORKER_JOBS and the leased run (fn_worker_lease, migration
 * 20261208170000). composeWorker takes it from the lease; nothing in a
 * request supplies it.
 */
export type WorkerIdentity = {
  workerId: string;
  job: string;
  runId: string;
};

/**
 * The caller and organization one request acts for. The community
 * management, metering, billing and payments capability plugins take
 * `organizationId` and `roles` as access their composer has already
 * authorized with authorizeOrganization; billing-review gets no roles and
 * reads only through RLS (composeBillingReview). Each of them, and
 * billing-review, refuses to load into a request whose audience is not
 * "organization" (requireOrganizationAudience); the tenant app loads only
 * into one whose audience is "tenant".
 */
export type MgmRequest = {
  organizationId: string;
  /** Null only for public payment surfaces (webhook, customer redirect). */
  userId: string | null;
  roles: UserRoleRecord[];
  /** The caller's RLS-scoped client (service-role only for public payments). */
  supabase: SupabaseClient;
  /** Set by openOrganizationScope from its options; "organization" unless the composer says otherwise. */
  audience: RequestAudience;
  /**
   * The worker and run a "worker" request acts for, set by
   * openOrganizationScope from its options for that audience only, and
   * absent for every other.
   */
  worker?: WorkerIdentity;
  /**
   * Who is calling (RFC #259 § 2): the person's browser session, or a
   * client acting as them, the CLI (operator) or the assistant bridge
   * (agent). Set by openOrganizationScope from the client createClient made
   * on this request (callerOf in ./caller.ts), so it comes from the token's
   * claims, which the composer's getUser() check has accepted. A client
   * createClient did not make, such as the public payment surfaces' service
   * client, reads as a browser session. Nothing grants anything by it: an
   * operator client holds the person's access. An agent client reaches a
   * scope through two of AGENT_ROUTES (./agent-routes.ts): the view route
   * (GET /api/gui/view, a view's loader) and the signals route (GET
   * /api/gui/signals, watchers), and only for ASSISTANT_READS entries
   * (src/lib/gui/assistant-reads.ts) that set `agentClient`, after
   * assistantGate (src/lib/gui/host/server/agent.ts) has let the step
   * through for that organization. No entry sets `agentClient` yet, so
   * today no scope carries an agent caller. When an entry sets it,
   * capability plugins in the scope see caller.kind === "agent"; revisit
   * whether scopes or plugins must read it.
   */
  caller: Caller;
};

/**
 * Throws unless `request` acts for an organization. A capability plugin
 * that trusts `organizationId` or `roles` calls it first in `apply`, so it
 * never loads into a tenant-app request, whose organization the caller need
 * not be staff of. Anything but "organization" is refused, so a request
 * built without openOrganizationScope fails closed.
 *
 * A worker request (composeWorker) is refused too, unless the plugin opts
 * in for the request's job by name in `options.workerJobs` (RFC #398 § 5).
 * A worker request carries no person and no roles, so a plugin that opts in
 * reads `request.audience` and provides into a worker scope only what that
 * job needs and what does not rest on `userId` or `roles` (RFC #454 § 5.1:
 * Metering provides only a narrow site reader into `monitoring-evaluate`'s
 * scope). Metering and Monitoring opt in for `monitoring-evaluate`;
 * Notifying for `notifying-deliver`; billing, community management and
 * ERPNext for `erpnext-sync` (RFC #494 § 3.2). Each later job's work adds
 * its plugins' opt-ins.
 */
export function requireOrganizationAudience(
  request: MgmRequest,
  plugin: string,
  options: { workerJobs?: readonly string[] } = {}
): void {
  if (request.audience === "organization") return;
  if (
    request.audience === "worker" &&
    request.worker !== undefined &&
    (options.workerJobs ?? []).includes(request.worker.job)
  ) {
    return;
  }
  const job = request.audience === "worker" ? ` (job ${String(request.worker?.job)})` : "";
  throw new Error(`${plugin} loads only into an organization's request, not one for audience ${String(request.audience)}${job}`);
}

export type MeteringProviderFactory = (supabase: SupabaseClient) => MeteringProvider;

/**
 * Root registry of metering sources. Factories bind to a request's client.
 * The tenant app's usage source binds them to a service client instead,
 * after composeTenantApp has authorized the unit, for the microgrid
 * `fn_tenant_home` named (src/lib/tenant-app/infrastructure/usage-source.ts);
 * if another caller does, it needs the same reasoning.
 */
export type MeteringProviderSelection = {
  /** Provider-owned lookup of configuration; no vendor knowledge in consumers. */
  supports?: (supabase: SupabaseClient, microgridId: string) => Promise<boolean>;
  /** Compatibility source for existing microgrids without a provider selection. */
  fallback?: boolean;
};

export class MeteringProviderFactories {
  private readonly factories = new Map<MeteringProviderName, {
    factory: MeteringProviderFactory; selection: MeteringProviderSelection;
  }>();

  register(name: MeteringProviderName, factory: MeteringProviderFactory,
    selection: MeteringProviderSelection = {}): () => void {
    if (this.factories.has(name)) throw new Error(`Metering provider "${name}" is already registered`);
    const entry = { factory, selection };
    this.factories.set(name, entry);
    return () => { if (this.factories.get(name) === entry) this.factories.delete(name); };
  }

  has(name: MeteringProviderName): boolean { return this.factories.has(name); }
  names(): MeteringProviderName[] { return [...this.factories.keys()]; }

  create(name: MeteringProviderName, supabase: SupabaseClient): MeteringProvider {
    const entry = this.factories.get(name);
    if (!entry) throw new Error(`Metering provider "${name}" is not registered`);
    return entry.factory(supabase);
  }

  /**
   * The one provider for this microgrid: a provider whose `supports` matches
   * comes ahead of a fallback. None → MeteringError 503 whose details say
   * `no_connection` (MeteringErrorReason); several → 503 without one; an error
   * a selector throws (a MeteringError such as the synthetic mixed-edge 409,
   * or a failed lookup) passes through, so selection never falls back silently.
   */
  async select(supabase: SupabaseClient, microgridId: string): Promise<MeteringProviderName> {
    const matches: MeteringProviderName[] = [];
    const fallbacks: MeteringProviderName[] = [];
    for (const [name, { selection }] of this.factories) {
      if (selection.supports && !await selection.supports(supabase, microgridId)) continue;
      (selection.fallback ? fallbacks : matches).push(name);
    }
    const selected = matches.length ? matches : fallbacks;
    if (selected.length > 1) {
      throw new MeteringError("Ambiguous metering provider configuration", "METERING_CONFIGURATION", 503, { microgridId });
    }
    if (selected.length === 0) {
      throw new MeteringError("No metering provider configured", "METERING_CONFIGURATION", 503, {
        microgridId,
        reason: "no_connection" satisfies MeteringErrorReason,
      });
    }
    return selected[0];
  }

  /** Bind routing to the caller, resolving each microgrid through provider plugins. */
  forRequest(supabase: SupabaseClient): MeteringProvider {
    return { getReadings: async (request) =>
      this.create(await this.select(supabase, request.microgridId), supabase).getReadings(request) };
  }
}

/** Root registry of payment providers, keyed by merchant-account provider. */
export class PaymentProviderRegistry implements ProviderFactory {
  private readonly factories = new Map<string, ProviderFactory>();

  register(provider: string, factory: ProviderFactory): () => void {
    if (this.factories.has(provider)) {
      throw new Error(`Payment provider "${provider}" is already registered`);
    }
    this.factories.set(provider, factory);
    return () => {
      if (this.factories.get(provider) === factory) this.factories.delete(provider);
    };
  }

  has(provider: string): boolean {
    return this.factories.has(provider);
  }

  names(): string[] {
    return [...this.factories.keys()];
  }

  testConfiguration: ProviderFactory["testConfiguration"] = async (input) => {
    const factory = this.factories.get(input.provider);
    if (!factory) {
      return { ok: false, reason: "payments_unknown_provider", message: `Unknown provider: ${input.provider}` };
    }
    return factory.testConfiguration(input);
  };

  forAccount: ProviderFactory["forAccount"] = async (account) => {
    const factory = this.factories.get(account.provider);
    if (!factory) {
      return {
        ok: false,
        code: "payments_unknown_provider",
        message: `Unknown provider: ${account.provider}`,
      };
    }
    return factory.forAccount(account);
  };
}

/**
 * Root registry of mail transports, keyed by the settings' `kind` (RFC #186).
 * A transport is built per send from settings the caller has already
 * authorized and decrypted; the registry holds factories only.
 */
export class MailTransportRegistry {
  private readonly factories = new Map<MailSenderSettings["kind"], MailTransportFactory>();

  register(kind: MailSenderSettings["kind"], factory: MailTransportFactory): () => void {
    if (this.factories.has(kind)) {
      throw new Error(`Mail transport "${kind}" is already registered`);
    }
    this.factories.set(kind, factory);
    return () => {
      if (this.factories.get(kind) === factory) this.factories.delete(kind);
    };
  }

  has(kind: MailSenderSettings["kind"]): boolean {
    return this.factories.has(kind);
  }

  create(settings: MailSenderSettings): MailTransport {
    const factory = this.factories.get(settings.kind);
    if (!factory) throw new Error(`Mail transport "${settings.kind}" is not registered`);
    return factory(settings);
  }
}

export type MgmCatalog = {
  plugins: readonly BundledPlugin[];
  get(name: string): BundledPlugin | undefined;
  isCore(name: MgmPluginName): boolean;
};

declare module "cordis" {
  interface Context {
    mgmCatalog: MgmCatalog;
    mgmGate: MgmGate;
    /** The write side only; the host reads through MgmRuntime.mgmSurface. */
    mgmSurface: MgmSurface;
    meteringProviders: MeteringProviderFactories;
    paymentProviderRegistry: PaymentProviderRegistry;
    mailTransports: MailTransportRegistry;
    /** Root services (RFC #454 § 4.6, § 4.7): no request data, so not in REQUEST_SERVICES. */
    noticeTopics: NoticeTopicRegistry;
    noticeChannels: NoticeChannelRegistry;
    /** Root service (RFC #454 § 4.2): no request data, so not in REQUEST_SERVICES. */
    monitoringDetectors: DetectorRegistry;
    /** A root service: no request data, so it is not in REQUEST_SERVICES. */
    modelProviders: ModelProviderRegistry;
    mgmRequest: MgmRequest;
  }
}

export type CordisContext = Context;
