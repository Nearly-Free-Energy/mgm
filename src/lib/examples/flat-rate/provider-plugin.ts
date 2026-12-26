/**
 * The platform plugin that registers the tutorial's flat-rate source into
 * the root `meteringProviders` registry (docs/build/tutorial.md), shaped
 * like OpenEmsMeteringPlugin (src/lib/metering/providers-plugin.ts).
 *
 * It is not in PLATFORM_PLUGINS (src/lib/runtime/root.ts): the tests under
 * ../__tests__ load it themselves. If it is ever added there, revisit this
 * comment and the tutorial.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import type { MeteringProviderSelection } from "@/lib/runtime/services";
import { FLAT_RATE_PROVIDER, FlatRateMeteringProvider } from "./provider";

export type FlatRateOptions = {
  /** The energy every meter is given for each whole day. */
  kwhPerDay: number;
  /**
   * Whether the source serves a microgrid, read through the client the
   * registry is asked with: the caller's own, so row-level security applies.
   */
  supports: NonNullable<MeteringProviderSelection["supports"]>;
};

export function flatRateMeteringPlugin(options: FlatRateOptions) {
  return {
    name: "example-flat-rate-metering",
    inject: ["meteringProviders"],
    apply(ctx: Context) {
      // Registration is undone when this fiber unloads.
      ctx.effect(() =>
        ctx.meteringProviders.register(
          FLAT_RATE_PROVIDER,
          // A source that calls a vendor keeps this client and reads its own
          // configuration through it. This one has nothing to read.
          () => new FlatRateMeteringProvider(options.kwhPerDay),
          { supports: options.supports }
        )
      );
    },
  } satisfies Plugin.Object<void>;
}
