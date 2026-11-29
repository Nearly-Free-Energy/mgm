/**
 * The MGM plugin gate — one place that decides whether a plugin is live for
 * the organization a request targets.
 *
 * Provided on the root context as `mgmGate` (see `root.ts`). Routes whose
 * bodies still query Supabase directly call `gateRoute()` before doing any
 * work; capability routes are gated inside their composer instead.
 *
 * Policy (docs/cordis-runtime.md § "The gate"):
 *   - writes on a disabled non-core plugin → 409 `<plugin>_disabled`
 *   - reads always pass (disabling preserves data)
 *   - unresolvable target → pass; the route's own 404/403 applies and RLS
 *     stays the authority
 *   - organization or plugin state unreadable on a write → 503, fail closed
 */
import "server-only";

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MgmPluginName } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { getMgmRuntime } from "./root";
import type { MgmCatalog } from "./services";

/**
 * The records a route can gate on, one case per kind in CORE_ENTITY_KINDS
 * (src/lib/plugins/bundled.ts). gate.test.ts fails while the two lists
 * differ, so a kind is added to both in the same change.
 */
export type GateTarget =
  | { kind: "organization"; id: string }
  | { kind: "community"; id: string }
  | { kind: "microgrid"; id: string }
  | { kind: "edge"; id: string }
  | { kind: "device"; id: string }
  | { kind: "tenant"; id: string }
  | { kind: "billingPeriod"; id: string }
  | { kind: "lineItem"; id: string }
  | { kind: "rateSchedule"; id: string }
  | { kind: "paymentAttempt"; id: string };

export type GateRequest = {
  plugin: MgmPluginName;
  target: GateTarget;
  /** HTTP method of the route. Only writes are gated. */
  method: string;
  /**
   * Overrides the method-derived classification. `write` gates a request
   * that changes data or calls the plugin's external integration even when
   * it is a GET; `read` exempts a POST that only computes a preview.
   */
  access?: "read" | "write";
};

export type GateDecision =
  | { ok: true; organizationId: string | null }
  | { ok: false; status: 409 | 503; code: string; message: string };

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Copy shown when a plugin is off. It is repeated, with the 409/503 policy
 * and the 503 wording in `check` below, by code that refuses without calling
 * the gate: the composers (`composeBilling`, `composeMetering`,
 * `composeCommunityManagement`, `composeOperations`), the capabilities'
 * re-checks before a write (`requirePlugin` in billing/, metering/ and
 * operations/capability.ts, `requireCommunityPlugin` in
 * community-management/operations/shared.ts) and
 * the Payments checkout (`requirePlugins` in payments/capability.ts). If the
 * copy or the policy changes, change each of them too; the refusals are
 * compared with this gate's in runtime/__tests__/compose-fail-closed.test.ts
 * and payments/__tests__/capability-gating.test.ts.
 */
const DISABLED_MESSAGES: Partial<Record<MgmPluginName, string>> = {
  "community-management":
    "Community management is disabled for this organization. Enable it in Settings → Plugins; existing records are preserved.",
  metering:
    "Metering is disabled for this organization. Enable it in Settings → Plugins; configuration, assignments, and readings are preserved.",
  billing:
    "Billing is disabled for this organization. Enable it in Settings → Plugins; tariffs, periods, bills, and payment history are preserved.",
  payments:
    "Payments are disabled for this organization. Enable them in Settings → Plugins; history is preserved, and verification and reconciliation stay available.",
  pesapal:
    "The Pesapal provider is disabled for this organization. Enable it in Settings → Plugins; history is preserved.",
  // Read by tenants as well as staff (composeTenantApp), so it names who
  // turns it on rather than telling the reader to.
  "tenant-app":
    "The tenant app is not turned on for this organization. An organization manager turns it on in Settings → Plugins; tenant access is preserved.",
  // Off by default, like the tenant app, so it says who turns it on.
  // OPERATIONS_DISABLED_MESSAGE in src/lib/operations/errors.ts repeats it.
  operations:
    "Investigations are turned off for this organization. An organization manager turns them on in Settings → Plugins; stored investigations are preserved.",
};

/**
 * Error-code prefix per plugin: its name with hyphens as underscores, e.g.
 * `billing_disabled`, `community_management_disabled`, `tenant_app_disabled`.
 * Exported so the GUI host names a gate that throws with the code of the
 * gate's own 503 (gateRefusal in src/lib/gui/host/server/availability.ts).
 */
export function codePrefix(plugin: MgmPluginName): string {
  return plugin.replaceAll("-", "_");
}

type Embedded<T> = T | T[] | null | undefined;

function one<T>(value: Embedded<T>): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

type OrgRow = { org_id: string };
type MicrogridRow = { communities: Embedded<OrgRow> };
type EdgeRow = { microgrids: Embedded<MicrogridRow> };

/**
 * Resolve the organization that owns a target, through the caller's
 * RLS-scoped client. `null` means not visible (or not found). Throws when
 * the query itself fails.
 */
export async function resolveTargetOrganization(
  supabase: SupabaseClient,
  target: GateTarget
): Promise<string | null> {
  const single = async <T>(table: string, columns: string, id: string): Promise<T | null> => {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as T | null) ?? null;
  };

  switch (target.kind) {
    case "organization":
      return target.id;
    case "community": {
      const row = await single<OrgRow>("communities", "id, org_id", target.id);
      return row?.org_id ?? null;
    }
    case "microgrid": {
      const row = await single<MicrogridRow>(
        "microgrids",
        "id, communities!inner(org_id)",
        target.id
      );
      return one(row?.communities)?.org_id ?? null;
    }
    case "edge": {
      const row = await single<EdgeRow>(
        "edges",
        "id, microgrids!inner(communities!inner(org_id))",
        target.id
      );
      return one(one(row?.microgrids)?.communities)?.org_id ?? null;
    }
    case "device": {
      // A tenant sees their own devices through "Tenants can read their own
      // devices" (20261118100100) but not the edge, so the inner join drops
      // the row and this returns null for them, as for a device they cannot
      // see: the gate then decides nothing and the route's own access check
      // refuses. That holds while no tenant policy exists on edges,
      // microgrids or communities; if one is added, revisit.
      const row = await single<{ edges: Embedded<EdgeRow> }>(
        "devices",
        "id, edges!inner(microgrids!inner(communities!inner(org_id)))",
        target.id
      );
      return one(one(one(row?.edges)?.microgrids)?.communities)?.org_id ?? null;
    }
    case "tenant": {
      // "Authorized users can access tenants" (00002_rls.sql) shows a
      // tenant through user_can_access_microgrid(microgrid_id). The
      // microgrid policy (00057_mgm_pilot_schema_bridge.sql) and the
      // community policy (00002) decide on the same organization, so this
      // join finds every tenant a member of staff can see. If any of the
      // three policies stops deciding on that organization, revisit.
      //
      // A tenant also sees their own row, through "Tenants can read their own
      // tenant" (20261118100100), which does not decide on the organization:
      // they cannot see its microgrid, so the join drops the row and this
      // returns null. A null here can therefore mean "the caller's own unit",
      // and every route that targets a tenant must still refuse on the
      // microgrid or organization check that follows. That holds while no
      // tenant policy exists on microgrids or communities; if one is added,
      // revisit.
      const row = await single<{ microgrids: Embedded<MicrogridRow> }>(
        "tenants",
        "id, microgrids!inner(communities!inner(org_id))",
        target.id
      );
      return one(one(row?.microgrids)?.communities)?.org_id ?? null;
    }
    case "billingPeriod": {
      const row = await single<{ microgrids: Embedded<MicrogridRow> }>(
        "billing_periods",
        "id, microgrids!inner(communities!inner(org_id))",
        target.id
      );
      return one(one(row?.microgrids)?.communities)?.org_id ?? null;
    }
    case "lineItem": {
      const row = await single<{ billing_periods: Embedded<{ microgrids: Embedded<MicrogridRow> }> }>(
        "billing_line_items",
        "id, billing_periods!inner(microgrids!inner(communities!inner(org_id)))",
        target.id
      );
      return (
        one(one(one(row?.billing_periods)?.microgrids)?.communities)?.org_id ?? null
      );
    }
    case "rateSchedule": {
      const row = await single<{ microgrids: Embedded<MicrogridRow> }>(
        "rate_schedules",
        "id, microgrids!inner(communities!inner(org_id))",
        target.id
      );
      return one(one(row?.microgrids)?.communities)?.org_id ?? null;
    }
    case "paymentAttempt": {
      // payment_attempts_all (00065_payments_capability.sql) shows an attempt
      // through user_can_access_org(org_id), so the gate reads that column
      // rather than joining through the bill: it then names the organization
      // the policy decides on. The payment_attempt_scope trigger
      // (20261010202643_payments_integrity.sql) checks that org_id is the
      // bill's organization when an attempt is written, and refuses changing
      // it afterwards. If that policy stops deciding on org_id, change this
      // lookup with it.
      const row = await single<OrgRow>("payment_attempts", "id, org_id", target.id);
      return row?.org_id ?? null;
    }
  }
}

export class MgmGate {
  constructor(private readonly catalog: MgmCatalog) {}

  disabledMessage(plugin: MgmPluginName): string {
    const displayName = this.catalog.get(plugin)?.displayName ?? plugin;
    return (
      DISABLED_MESSAGES[plugin] ??
      `${displayName} is disabled for this organization. Enable it in Settings → Plugins.`
    );
  }

  async check(supabase: SupabaseClient, request: GateRequest): Promise<GateDecision> {
    if (!this.catalog.get(request.plugin)) {
      throw new Error(`Unknown MGM plugin "${request.plugin}"`);
    }
    const isWrite =
      request.access === undefined
        ? WRITE_METHODS.has(request.method.toUpperCase())
        : request.access === "write";
    if (!isWrite || this.catalog.isCore(request.plugin)) {
      return { ok: true, organizationId: null };
    }

    const prefix = codePrefix(request.plugin);
    const unavailable: GateDecision = {
      ok: false,
      status: 503,
      code: `${prefix}_gate_unavailable`,
      message: `Could not verify whether ${
        this.catalog.get(request.plugin)?.displayName ?? request.plugin
      } is enabled. Retry the request.`,
    };

    let organizationId: string | null;
    try {
      organizationId = await resolveTargetOrganization(supabase, request.target);
    } catch {
      return unavailable;
    }
    if (!organizationId) return { ok: true, organizationId: null };

    let enabled: boolean;
    try {
      enabled = await isPluginEnabledForOrg(supabase, organizationId, request.plugin);
    } catch {
      return unavailable;
    }
    if (!enabled) {
      return {
        ok: false,
        status: 409,
        code: `${prefix}_disabled`,
        message: this.disabledMessage(request.plugin),
      };
    }
    return { ok: true, organizationId };
  }
}

/** Run the root gate for one request and return its decision. */
export async function checkGate(
  supabase: SupabaseClient,
  request: GateRequest
): Promise<GateDecision> {
  const runtime = await getMgmRuntime();
  return runtime.gate.check(supabase, request);
}

/** The JSON response a blocked request returns. */
export function gateResponse(
  decision: Extract<GateDecision, { ok: false }>
): NextResponse {
  return NextResponse.json(
    { error: decision.message, code: decision.code },
    { status: decision.status }
  );
}

/**
 * Route entry point: returns a response to send when the gate blocks the
 * request, or `null` to continue.
 */
export async function gateRoute(
  supabase: SupabaseClient,
  request: GateRequest
): Promise<NextResponse | null> {
  const decision = await checkGate(supabase, request);
  return decision.ok ? null : gateResponse(decision);
}
