/**
 * The capability plugin of the tutorial (docs/build/tutorial.md), shaped
 * like MeteringPlugin (src/lib/metering/compose.ts): loaded into one
 * request's scope, it provides `exampleUsageEstimate` for that request.
 *
 * The service name is not in REQUEST_SERVICES (src/lib/runtime/scope.ts),
 * because the example is not a bundled plugin, so whoever opens a scope for
 * it passes the name in `isolate`. A bundled plugin adds its service names
 * to that list instead; if this plugin is ever bundled, do that and revisit
 * this comment.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { UsageEstimate } from "./usage-estimate";

export const USAGE_ESTIMATE_SERVICE = "exampleUsageEstimate" as const;

declare module "cordis" {
  interface Context {
    exampleUsageEstimate?: UsageEstimate;
  }
}

/**
 * The organization a microgrid belongs to, read through the request's own
 * client as metering's repository reads it (getMicrogridOrganization in
 * src/lib/metering/infrastructure/supabase-repository.ts). Null means the
 * caller cannot see the microgrid; a read that fails throws, so a database
 * that did not answer is not mistaken for "not yours".
 */
function organizationOfMicrogrid(supabase: SupabaseClient) {
  return async (microgridId: string): Promise<string | null> => {
    const { data: microgrid, error: microgridError } = await supabase
      .from("microgrids")
      .select("id, community_id")
      .eq("id", microgridId)
      .maybeSingle<{ id: string; community_id: string }>();
    if (microgridError) throw new Error(`Could not read the microgrid: ${microgridError.message}`);
    if (!microgrid) return null;
    const { data: community, error: communityError } = await supabase
      .from("communities")
      .select("id, org_id")
      .eq("id", microgrid.community_id)
      .maybeSingle<{ id: string; org_id: string }>();
    if (communityError) throw new Error(`Could not read the microgrid's community: ${communityError.message}`);
    return community?.org_id ?? null;
  };
}

export const UsageEstimatePlugin = {
  name: "example-usage-estimate",
  inject: ["mgmRequest", "meteringProviders"],
  apply(ctx: Context) {
    const request = ctx.mgmRequest;
    requireOrganizationAudience(request, "The usage estimate example");
    if (!request.userId) throw new Error("The usage estimate example requires an authenticated user");
    let active = true;
    const estimate = new UsageEstimate(
      { organizationId: request.organizationId, userId: request.userId },
      // Bound to this request's client: the registry asks each source's
      // selector through it, so the caller's row-level security applies.
      ctx.meteringProviders.forRequest(request.supabase),
      () => active,
      organizationOfMicrogrid(request.supabase)
    );
    ctx.provide(USAGE_ESTIMATE_SERVICE, estimate);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<void>;
