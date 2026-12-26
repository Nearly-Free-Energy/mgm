/**
 * Notifying's platform plugin (RFC #454 § 3.2): registers the built-in
 * `email` channel into the root `noticeChannels` registry. Notifying's surface
 * contribution (NTF 3, #470) is registered by its own root plugin,
 * ./surface-plugin.ts. A root plugin, never a request one:
 * it holds no request data and loads whatever any organization's switches
 * say, as the registries do.
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { createEmailChannel } from "./email-channel";

export const NotifyingPlatformPlugin = {
  name: "notifying-platform",
  inject: ["noticeChannels", "mailTransports"],
  apply(ctx: Context) {
    // Registration is undone when this fiber unloads.
    ctx.effect(() => ctx.noticeChannels.register(createEmailChannel(ctx.mailTransports)));
  },
} satisfies Plugin.Object<void>;
