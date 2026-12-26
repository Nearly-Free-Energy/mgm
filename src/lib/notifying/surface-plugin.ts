/**
 * Registers Notifying's GUI contribution (./surface.ts) on the root surface
 * (docs/cordis-runtime.md § "GUI surface"; NTF 3, #470). A root plugin of
 * its own, beside Notifying's platform plugin (./platform-plugin.ts), as each
 * capability's contribution is.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { NOTIFYING_SURFACE } from "./surface";

export const NotifyingSurfacePlugin = {
  name: "notifying-surface",
  inject: ["mgmSurface"],
  apply(ctx: Context) {
    // The contribution is removed when this fiber unloads.
    ctx.effect(() => ctx.mgmSurface.contribute(NOTIFYING_SURFACE));
  },
} satisfies Plugin.Object<void>;
