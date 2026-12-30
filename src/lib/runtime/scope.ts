/**
 * Per-request organization scopes on the MGM runtime
 * (docs/cordis-runtime.md § "Two lifetimes").
 *
 * `openOrganizationScope` creates an isolated child of the root, provides
 * `mgmRequest` in it, and lets the caller load capability plugins that
 * inject it. Isolation gives every request its own slot for each
 * request-level service, so concurrent requests on one warm instance never
 * collide or see each other's capability. `dispose()` unloads the
 * capabilities and the request fiber in reverse order.
 */
import "server-only";

import type { Context, Fiber, Plugin } from "cordis";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getCurrentUserRoles } from "@/lib/auth/access";
import { ORG_MANAGER, SCOPE_ORG, SCOPE_TENANT, SUPER_ADMIN, TENANT } from "@/lib/roles";
import type { TenantUnit } from "@/lib/tenant-app/types";
import type { UserRoleRecord } from "@/lib/types/domain";
import { callerOf } from "./caller";
import { getMgmRuntime, requireActive, type MgmRuntime } from "./root";
import type { MgmRequest, RequestAudience, WorkerIdentity } from "./services";

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Every service a request may provide. Each gets a fresh isolation key per
 * request. A capability plugin that provides a name missing here would
 * share one slot across concurrent requests — Cordis rejects the second
 * provide, so the omission fails loudly rather than leaking.
 */
export const REQUEST_SERVICES = [
  "mgmRequest",
  "organizationScope",
  "communityManagement",
  "meteringScope",
  "meteringRegistry",
  "metering",
  // Metering's site reader, provided into the monitoring-evaluate job's
  // worker scope only (RFC #454 § 5.1).
  "meteringSiteReader",
  "billingScope",
  "billing",
  // Billing's issued invoices and community management's customer
  // accounts and organization microgrids: their contracts (RFC #494 § 3.2),
  // provided into an organization's request, and the first two into the
  // erpnext-sync job's worker scope.
  "issuedInvoices",
  "customerAccounts",
  "organizationMicrogrids",
  "billingReview",
  "paymentsScope",
  "paymentProviders",
  "payments",
  "tenantAppScope",
  "tenantApp",
  "operationsScope",
  "operations",
  "notifyingScope",
  "notifying",
  "notifyingDelivery",
  "monitoringScope",
  "monitoring",
  // Monitoring's worker steps, provided into the monitoring-evaluate job's
  // worker scope only (RFC #454 § 5.1).
  "monitoringWorker",
  "erpnextScope",
  "erpnext",
  // The ERPNext job's steps for one organization, provided into the
  // erpnext-sync job's worker scope only (RFC #494 § 4.4).
  "erpnextSync",
] as const;

export type OrganizationAccess =
  | { ok: true; user: User; roles: UserRoleRecord[] }
  | { ok: false; reason: "invalid_org" | "unauthenticated" | "forbidden" };

/**
 * The shared authorization step every organization-scoped composer runs:
 * UUID check, authenticated user, super_admin or org_manager of the org.
 * RLS stays authoritative; this produces actionable errors before a query.
 */
export async function authorizeOrganization(
  supabase: SupabaseClient,
  organizationId: string
): Promise<OrganizationAccess> {
  if (!UUID_RE.test(organizationId)) return { ok: false, reason: "invalid_org" };
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, reason: "unauthenticated" };
  const roles = await getCurrentUserRoles(supabase, user);
  const canAccess =
    roles.some((role) => role.role === SUPER_ADMIN) ||
    roles.some(
      (role) =>
        role.role === ORG_MANAGER &&
        role.scope_type === SCOPE_ORG &&
        role.scope_id === organizationId
    );
  if (!canAccess) return { ok: false, reason: "forbidden" };
  return { ok: true, user, roles };
}

export type TenantAccess =
  | { ok: true; user: User; roles: UserRoleRecord[]; unit: TenantUnit }
  | { ok: false; reason: "invalid_tenant" | "unauthenticated" | "forbidden" | "unavailable" };

/** A row of `fn_tenant_home` (20261118100100_tenant_role_access.sql). */
type TenantHomeRow = {
  tenant_id: string;
  display_name: string;
  unit_label: string | null;
  microgrid_id: string;
  microgrid_name: string;
  timezone: string;
  currency: string;
  organization_id: string;
};

/**
 * The authorization step of a tenant's request (RFC mgm#197 § 3): UUID
 * check, authenticated user, the caller's own `tenant` row for this tenant,
 * then the unit from `fn_tenant_home`, which names its organization. Staff
 * rows do not count: a super admin or org manager reads a unit through the
 * staff pages, never as its tenant, as `user_can_access_tenant` decides.
 *
 * Everything is read with the caller's own client. The role row comes
 * through "Users can view their own roles" (00002_rls.sql), and the unit
 * through `fn_tenant_home`, which answers only a caller who holds a tenant
 * row for it; it is the tenant's only view of the microgrid, since no tenant
 * policy exists on `microgrids`. If either stops answering the tenant, this
 * refuses every tenant. A failed read of either answers "unavailable", so a
 * transient error is never read as a unit the caller does not hold.
 *
 * The plugin gate is the composer's next step (composeTenantApp), as it is
 * after authorizeOrganization, so its codes and copy stay the gate's own.
 */
export async function authorizeTenant(
  supabase: SupabaseClient,
  tenantId: string
): Promise<TenantAccess> {
  if (!UUID_RE.test(tenantId)) return { ok: false, reason: "invalid_tenant" };
  // Postgres returns uuids in lower case; an id from a URL may not be.
  const unitId = tenantId.toLowerCase();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, reason: "unauthenticated" };
  // Read here, not through getCurrentUserRoles, which answers a failed read
  // with no rows: a tenant must be asked to retry, not told the unit is gone.
  let roles: UserRoleRecord[];
  try {
    const { data, error } = await supabase
      .from("user_roles")
      .select("*")
      .eq("user_id", user.id)
      .returns<UserRoleRecord[]>();
    if (error) return { ok: false, reason: "unavailable" };
    roles = data ?? [];
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  const holdsUnit = roles.some(
    (role) =>
      role.role === TENANT &&
      role.scope_type === SCOPE_TENANT &&
      role.scope_id?.toLowerCase() === unitId
  );
  if (!holdsUnit) return { ok: false, reason: "forbidden" };

  let rows: unknown;
  try {
    const { data, error } = await supabase.rpc("fn_tenant_home", { _tenant_id: unitId });
    if (error) return { ok: false, reason: "unavailable" };
    rows = data;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  const row = (Array.isArray(rows) ? rows[0] : null) as TenantHomeRow | null | undefined;
  // No row: the access was removed, or the unit deleted, since the role read.
  if (!row || row.tenant_id.toLowerCase() !== unitId) return { ok: false, reason: "forbidden" };
  return {
    ok: true,
    user,
    roles,
    unit: {
      tenantId: row.tenant_id,
      displayName: row.display_name,
      unitLabel: row.unit_label,
      microgridId: row.microgrid_id,
      microgridName: row.microgrid_name,
      timezone: row.timezone,
      currency: row.currency,
      organizationId: row.organization_id,
    },
  };
}

export const RequestScopePlugin = {
  name: "mgm-request",
  apply(ctx: Context, request: MgmRequest) {
    ctx.provide("mgmRequest", request);
  },
} satisfies Plugin.Object<MgmRequest>;

export type OrganizationScope = {
  runtime: MgmRuntime;
  /** The isolated request context. */
  ctx: Context;
  request: MgmRequest;
  /** Load a capability plugin into this request and wait until it is active. */
  load<T>(plugin: Plugin.Object<T>, config: T): Promise<Fiber>;
  load(plugin: Plugin.Object<void>): Promise<Fiber>;
  /** Unload every plugin loaded for this request, newest first. */
  dispose(): Promise<void>;
};

/**
 * Low-level constructor: callers must authorize the request before opening
 * it. For every composer but three, `request.organizationId` and `roles` are
 * organization access the composer authorized with authorizeOrganization,
 * and the capability plugins (community-management, metering, billing,
 * payments) rely on that. composeBillingReview opens one with the caller's
 * id and no roles, and its plugin reads only through RLS.
 * composePaymentsPublic opens one with no user for the payment the request
 * names. composeTenantApp opens one for a tenant, who may hold no access to
 * the organization, with only their tenant rows and `audience: "tenant"`.
 * Every capability plugin but the tenant app refuses to load into such a
 * scope (requireOrganizationAudience), and the tenant app into any other.
 * composeWorker (./worker.ts) opens one for one run of an application job,
 * with no user, no roles, the service client and `audience: "worker"`, and
 * names the worker and run in `options.worker`; every capability plugin
 * refuses that scope unless it opts in for the job by name.
 *
 * The caller (MgmRequest.caller) is read from `request.supabase`: who the
 * client createClient made on this request acts for.
 *
 * The audience comes from `options`, "organization" by default. A request
 * object that already carries a different one is refused rather than
 * relabelled, so a tenant's request never reopens as an organization's. The
 * worker comes from `options.worker`, required for the "worker" audience
 * and refused for any other, and a request object that already names
 * another worker or run is refused in the same way.
 */
export async function openOrganizationScope(
  request: Omit<MgmRequest, "audience" | "caller" | "worker"> & { audience?: RequestAudience; worker?: WorkerIdentity },
  options: {
    /** Extra request-level service names to isolate (tests, new plugins). */
    isolate?: readonly string[];
    /** Who the request acts for (MgmRequest.audience); "organization" when omitted. */
    audience?: RequestAudience;
    /** The worker and run of a "worker" request (MgmRequest.worker); only with that audience. */
    worker?: WorkerIdentity;
  } = {}
): Promise<OrganizationScope> {
  const audience = options.audience ?? "organization";
  if (request.audience !== undefined && request.audience !== audience) {
    throw new Error(`A request for the ${request.audience} audience cannot open as one for the ${audience} audience`);
  }
  if ((audience === "worker") !== (options.worker !== undefined)) {
    throw new Error("A worker request names its worker and run, and no other request does");
  }
  const worker = options.worker === undefined ? undefined : Object.freeze({ ...options.worker });
  if (
    request.worker !== undefined &&
    (worker === undefined ||
      request.worker.workerId !== worker.workerId ||
      request.worker.job !== worker.job ||
      request.worker.runId !== worker.runId)
  ) {
    throw new Error("A worker request cannot open for another worker or run");
  }
  // The caller is always read from the client, never taken from the
  // composer, so no composer can relabel a client's request. For a worker
  // request the client is the service client createClient did not make, so
  // the caller reads as a browser session (callerOf); nothing grants by it,
  // and the audience, not the caller, is what tells a worker's request apart.
  const { worker: _given, ...rest } = request;
  void _given;
  const scoped: MgmRequest = {
    ...rest,
    audience,
    ...(worker === undefined ? {} : { worker }),
    caller: callerOf(request.supabase),
  };
  const runtime = await getMgmRuntime();
  let ctx = runtime.root;
  for (const name of [...REQUEST_SERVICES, ...(options.isolate ?? [])]) {
    ctx = ctx.isolate(name);
  }

  const fibers: Fiber[] = [];
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    for (const fiber of [...fibers].reverse()) {
      try {
        await fiber.dispose();
      } catch {
        // Keep unloading the rest; a failed unload must not pin others.
      }
    }
  };

  const load = async (plugin: Plugin.Object<unknown>, config?: unknown) => {
    if (disposed) throw new Error("Request scope has been disposed");
    const fiber = ctx.plugin(plugin, config);
    fibers.push(fiber);
    return requireActive(fiber, plugin.name ?? "anonymous");
  };

  try {
    await load(RequestScopePlugin, scoped);
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    runtime,
    ctx,
    request: scoped,
    load: load as OrganizationScope["load"],
    dispose,
  };
}
