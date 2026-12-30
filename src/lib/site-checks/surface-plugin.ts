/**
 * Registers the site checks plugin's GUI contribution (./surface.ts) on the
 * root surface (docs/cordis-runtime.md § "GUI surface"; RFC #525). A root
 * plugin of its own, as each capability's contribution is.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { SITE_CHECKS_SURFACE } from "./surface";

export const SiteChecksSurfacePlugin = {
  name: "site-checks-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(SITE_CHECKS_SURFACE));
  },
} satisfies Plugin.Object<void>;
