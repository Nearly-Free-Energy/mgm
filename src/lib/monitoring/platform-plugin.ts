/**
 * Monitoring's platform plugin (RFC #454 § 3.1, § 4.2, § 4.6): registers the
 * bundled detectors into the root's `monitoringDetectors` and the
 * `monitoring.incident` topic into the root's `noticeTopics`. A root plugin,
 * never a request one: it holds no request data and loads whatever any
 * organization's switches say, as the registries do. Monitoring's surface
 * contribution (MON 6, #473) is registered by its own root plugin.
 *
 * The topic is registered whatever Notifying's state: a topic is a contract,
 * and fn_monitoring_apply hands a notice over only while Notifying is on for
 * the organization (RFC § 5.3).
 */
import "server-only";

import type { Context, Plugin } from "cordis";
import "@/lib/runtime/services";
import { monitoringIncidentTopic } from "./incident-topic";
import { BUNDLED_DETECTORS } from "./registry";

export const MonitoringPlatformPlugin = {
  name: "monitoring-platform",
  inject: ["monitoringDetectors", "noticeTopics"],
  apply(ctx: Context) {
    // Each registration is undone when this fiber unloads.
    for (const detector of Object.values(BUNDLED_DETECTORS)) {
      ctx.effect(() => ctx.monitoringDetectors.register(detector));
    }
    ctx.effect(() => ctx.noticeTopics.register(monitoringIncidentTopic));
  },
} satisfies Plugin.Object<void>;
