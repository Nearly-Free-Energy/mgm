import "server-only";

/**
 * The loader of the `monitoring.rules` view: what Monitoring checks on one
 * microgrid (MON 6, #473; RFC #454 § 4.4, § 7.1).
 *
 * Read through `composeMonitoring`, the gated composer, as the rules are
 * what its one action changes: while Monitoring is off the page answers the
 * gate's 409 with its copy (rules and incidents are preserved), as setting a
 * rule would. The rules are read with the person's own client under the
 * rules table's `FOR SELECT` policy (the capability's listRules), and a
 * detector with no stored rule is shown with its defaults from the detector
 * registry, as the scheduled check reads a missing rule (20261209110000
 * header item 7). The microgrid (its zone and whether a backend is set up)
 * and Notifying's state are read with the person's own client (./reads.ts),
 * and when the microgrid was last checked through the capability's health.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { NOTIFYING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { composeMonitoring } from "../compose";
import { createDetectorRegistry } from "../registry";
import { pluginOn, readMicrogrid } from "./reads";
import { MONITORING_REFUSALS, monitoringLoadRefusal } from "./refusals";
import { buildRulesModel } from "./rules-model";

const registry = createDetectorRegistry();
const defaultsOf = (detector: string) => (registry.resolve(detector)?.defaults as Record<string, number> | null | undefined) ?? null;

export async function loadRules(req: SurfaceRequest): Promise<Loaded<LoadedModel<"record">>> {
  let microgrid;
  try {
    microgrid = await readMicrogrid(req.supabase, req.params.id);
  } catch {
    return MONITORING_REFUSALS.unavailable;
  }
  if (!microgrid) return MONITORING_REFUSALS.microgridNotFound;

  const composed = await composeMonitoring({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) return monitoringLoadRefusal(composed);
  try {
    const rules = await composed.data.monitoring.listRules(microgrid.id);
    if (!rules.ok) return monitoringLoadRefusal(rules);
    const health = await composed.data.monitoring.health();
    if (!health.ok) return monitoringLoadRefusal(health);
    const checked = health.data.find((row) => row.microgrid_id === microgrid.id);
    return {
      ok: true,
      model: buildRulesModel({
        organizationId: req.organizationId,
        microgridId: microgrid.id,
        timezone: microgrid.timezone,
        rules: rules.data,
        defaultsOf,
        // A state that cannot be read is shown as off: the page then says
        // incidents may show only in MGM, which errs toward telling.
        notifyingOn: (await pluginOn(req.supabase, req.organizationId, NOTIFYING_PLUGIN_NAME)) === true,
        backendConfigured: microgrid.backendConfigured,
        lastCheckedAt: checked?.last_evaluated_at ?? null,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
