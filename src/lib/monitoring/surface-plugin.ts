/**
 * Registers Monitoring's GUI contribution (./surface.ts) on the root surface
 * (docs/cordis-runtime.md § "GUI surface"; MON 6, #473). A root plugin of
 * its own, as each capability's contribution is. MON 5 (#472) adds the
 * platform plugin that registers the detectors and the notice topic; this
 * one registers only the surface.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { MONITORING_SURFACE } from "./surface";

export const MonitoringSurfacePlugin = {
  name: "monitoring-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(MONITORING_SURFACE));
  },
} satisfies Plugin.Object<void>;
