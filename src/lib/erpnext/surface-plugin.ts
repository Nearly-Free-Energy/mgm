/**
 * Registers the ERPNext plugin's GUI contribution (./surface.ts) on the
 * root surface (docs/cordis-runtime.md § "GUI surface"; RFC #494 § 4.3). A
 * root plugin of its own, as each capability's contribution is.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { ERPNEXT_SURFACE } from "./surface";

export const ErpnextSurfacePlugin = {
  name: "erpnext-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(ERPNEXT_SURFACE));
  },
} satisfies Plugin.Object<void>;
