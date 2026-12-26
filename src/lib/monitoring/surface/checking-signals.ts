import "server-only";

/**
 * The `monitoring.checking` watcher's load (MON 6, #473; RFC #454 § 6). The
 * host runs it only for staff of the organization and only while Monitoring
 * is on for it. It reads stored rows only: each microgrid's last evaluation
 * and attempt through `composeMonitoringReader` (fn_monitoring_health,
 * times only, with the person's own client), and the organization's stored
 * rules through the same reader, the organization's microgrids and whether
 * each has a gateway (./reads.ts) and Metering's state for the
 * organization. The runtime root's registered detectors, which the
 * scheduled check plans with too (../registered.ts), decide with the rules
 * whether it runs any detector on a microgrid (../rules-on.ts). A read that fails
 * throws, so the host lists the watcher as unchecked rather than as nothing
 * to do.
 */
import type { SignalOut, SurfaceRequest } from "@/lib/gui/surface";
import { METERING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { composeMonitoringReader } from "../compose";
import { registeredDetectors } from "../registered";
import { buildCheckingSignals } from "./checking-signals-model";
import { CHECKING_SIGNAL } from "./names";
import { readOrganizationMicrogrids } from "./reads";

export async function loadCheckingSignals(req: SurfaceRequest): Promise<SignalOut[]> {
  const composed = await composeMonitoringReader({ supabase: req.supabase, organizationId: req.organizationId });
  if (!composed.ok) throw new Error(`${CHECKING_SIGNAL}: ${composed.code}`);
  try {
    const health = await composed.data.monitoring.health();
    if (!health.ok) throw new Error(`${CHECKING_SIGNAL}: ${health.code}`);
    const microgrids = await readOrganizationMicrogrids(req.supabase, req.organizationId);
    if (!microgrids.length) return [];
    const rules = await composed.data.monitoring.listOrganizationRules();
    if (!rules.ok) throw new Error(`${CHECKING_SIGNAL}: ${rules.code}`);
    return buildCheckingSignals({
      microgrids,
      health: health.data,
      rules: rules.data,
      detectors: await registeredDetectors(),
      // Throws when it cannot be read: a guess either way would be a wrong signal.
      meteringOn: await isPluginEnabledForOrg(req.supabase, req.organizationId, METERING_PLUGIN_NAME),
      now: req.now,
      fmt: req.fmt,
    });
  } finally {
    await composed.data.dispose();
  }
}
