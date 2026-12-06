/**
 * The composer of the tutorial's capability (docs/build/tutorial.md), shaped
 * like composeMetering (src/lib/metering/compose.ts): access, then the gate,
 * then the scope, then the plugin.
 *
 * It lives under __tests__, not beside the plugin, because only the modules
 * listed in COMPOSER_MODULES (src/lib/runtime/__tests__/scope-dispose.test.ts)
 * may call openOrganizationScope, and that list is for bundled plugins. A
 * bundled plugin's composer is its `compose.ts`, listed there. If this
 * example is ever bundled, move it and list it.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { METERING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { checkGate } from "@/lib/runtime/gate";
import { authorizeOrganization, openOrganizationScope } from "@/lib/runtime/scope";
import type { UsageEstimate } from "../flat-rate/usage-estimate";
import { USAGE_ESTIMATE_SERVICE, UsageEstimatePlugin } from "../flat-rate/usage-estimate-plugin";

export type UsageEstimateComposition =
  | { ok: true; data: { estimate: UsageEstimate; dispose(): Promise<void> } }
  | { ok: false; status: number; code: string; message: string };

const ACCESS_REFUSALS = {
  invalid_org: { status: 400, code: "example_invalid_org", message: "Invalid organization id." },
  unauthenticated: { status: 401, code: "example_unauthenticated", message: "Authentication required." },
  forbidden: { status: 403, code: "example_forbidden", message: "Not authorized to act on this organization." },
} as const;

export async function composeUsageEstimate(options: {
  supabase: SupabaseClient;
  organizationId: string;
}): Promise<UsageEstimateComposition> {
  // 1. Who is calling, and may they act on this organization?
  const access = await authorizeOrganization(options.supabase, options.organizationId);
  if (!access.ok) return { ok: false, ...ACCESS_REFUSALS[access.reason] };

  // 2. Is the plugin on for the organization? The capability calls a
  //    metering source, so it asks metering's gate, and as a write: a read
  //    that calls a plugin's outside integration is gated like one.
  const gate = await checkGate(options.supabase, {
    plugin: METERING_PLUGIN_NAME,
    target: { kind: "organization", id: options.organizationId },
    method: "GET",
    access: "write",
  });
  if (!gate.ok) return gate;

  // 3. Open the request's scope and load the capability into it.
  const scope = await openOrganizationScope(
    {
      organizationId: options.organizationId,
      userId: access.user.id,
      roles: access.roles,
      supabase: options.supabase,
    },
    { isolate: [USAGE_ESTIMATE_SERVICE] }
  );
  try {
    await scope.load(UsageEstimatePlugin);
    const estimate = scope.ctx.get(USAGE_ESTIMATE_SERVICE);
    if (!estimate) throw new Error("The usage estimate did not register");
    return { ok: true, data: { estimate, dispose: () => scope.dispose() } };
  } catch (error) {
    await scope.dispose();
    return {
      ok: false,
      status: 500,
      code: "example_composition_failed",
      message: error instanceof Error ? error.message : "Could not compose the usage estimate.",
    };
  }
}
