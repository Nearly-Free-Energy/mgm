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
import { requireOrganizationAudience } from "@/lib/runtime/services";
import { UsageEstimate } from "./usage-estimate";

export const USAGE_ESTIMATE_SERVICE = "exampleUsageEstimate" as const;

declare module "cordis" {
  interface Context {
    exampleUsageEstimate?: UsageEstimate;
  }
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
      () => active
    );
    ctx.provide(USAGE_ESTIMATE_SERVICE, estimate);
    ctx.effect(() => () => {
      active = false;
    });
  },
} satisfies Plugin.Object<void>;
