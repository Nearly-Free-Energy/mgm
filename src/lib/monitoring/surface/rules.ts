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
 * header item 7); the registry's detectors also decide whether the check
 * runs any of them on the microgrid (../rules-on.ts). The registry is the
 * runtime root's `monitoringDetectors`, which the scheduled check plans
 * with too (../registered.ts). The microgrid (its zone and whether it has a
 * gateway) and Notifying's state are read with the person's own client
 * (./reads.ts), and when the microgrid was last checked through the
 * capability's health; what each detector has read there (coverage) and
 * whether it has a battery device the check can read (hasBatterySource),
 * for the battery rules' warnings, through the capability too.
 */
import type { Loaded, LoadedModel, SurfaceRequest } from "@/lib/gui/surface";
import { NOTIFYING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { composeMonitoring } from "../compose";
import { registeredDetectors } from "../registered";
import { pluginOn, readMicrogrid } from "./reads";
import { MONITORING_REFUSALS, monitoringLoadRefusal } from "./refusals";
import { buildRulesModel } from "./rules-model";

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
    // The battery rules' warnings (./rules-model.ts): a read that fails
    // shows no warning rather than failing the page.
    const coverage = await composed.data.monitoring.coverage(microgrid.id);
    const batterySource = await composed.data.monitoring.hasBatterySource(microgrid.id);
    return {
      ok: true,
      model: buildRulesModel({
        organizationId: req.organizationId,
        microgridId: microgrid.id,
        timezone: microgrid.timezone,
        rules: rules.data,
        detectors: await registeredDetectors(),
        // A state that cannot be read is shown as off: the page then says
        // incidents may show only in MGM, which errs toward telling.
        notifyingOn: (await pluginOn(req.supabase, req.organizationId, NOTIFYING_PLUGIN_NAME)) === true,
        hasGateway: microgrid.hasGateway,
        lastCheckedAt: checked?.last_evaluated_at ?? null,
        coverage: coverage.ok ? coverage.data : null,
        batterySource: batterySource.ok ? batterySource.data : null,
        fmt: req.fmt,
      }),
    };
  } finally {
    await composed.data.dispose();
  }
}
