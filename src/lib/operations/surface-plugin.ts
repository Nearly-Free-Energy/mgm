/**
 * Registers the operations plugin's GUI contribution (./surface.ts) on the
 * root surface (docs/cordis-runtime.md § "GUI surface"). A platform plugin,
 * not the request-scoped capability plugin: `mgmSurface` is a root service
 * and stays out of REQUEST_SERVICES.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { OPERATIONS_SURFACE } from "./surface";

export const OperationsSurfacePlugin = {
  name: "operations-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(OPERATIONS_SURFACE));
  },
} satisfies Plugin.Object<void>;
