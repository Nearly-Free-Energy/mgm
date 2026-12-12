/**
 * The Monitoring capability for one organization-scoped request (#471; RFC
 * #454 § 3.1, § 4.3, § 4.4, § 6). What a signed-in staff member does with
 * Monitoring: read a microgrid's incidents and rules, set one detector's
 * rule, and read the organization's checking health. The views, watchers and
 * action that call it are MON 6 (#473); the worker that evaluates rules and
 * writes incidents is MON 5 (#472) and does not use it.
 *
 * Every call runs on the caller's own client through the repository; the
 * database functions decide the caller by auth.uid() and check
 * user_can_access_microgrid or user_can_access_org and, for the write, the
 * plugin themselves. The capability re-reads the plugin state before the
 * write, with the gate's codes and copy, as the operations capability does,
 * so a plugin turned off since composition refuses exactly as the gate
 * would. Before it calls the database it holds a rule's params to the
 * detector's own check (`checkParams`), so a person is told which field is
 * wrong in the detector's words; the database's check function, the SQL
 * mirror of the same rules (monitoring_records.test.ts), refuses again whatever
 * reaches it.
 */
import type { MonitoringCoverageRow, MonitoringRule } from "@/lib/types/domain";
import {
  monitoringDisabled,
  monitoringFailure,
  monitoringGateUnavailable,
  monitoringRefusal,
  monitoringUnavailable,
  type MonitoringFailure,
  type MonitoringResult,
} from "./errors";
import { MonitoringReader } from "./reader";
import type { MonitoringCapabilityContract, MonitoringRepository, MonitoringScope } from "./repository";
import type { Detector } from "./types";

/** Where the capability finds a detector by name (the registry, ./registry.ts). */
export type DetectorLookup = { resolve(name: string): Detector<unknown> | undefined };

export type { MonitoringCapabilityContract };

function invalid(field: string, message: string): MonitoringFailure {
  return monitoringFailure({ status: 400, code: "monitoring_invalid_request", message, field });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export class MonitoringCapability extends MonitoringReader implements MonitoringCapabilityContract {
  constructor(
    repo: MonitoringRepository,
    scope: MonitoringScope,
    private readonly detectors: DetectorLookup,
    isActive: () => boolean
  ) {
    super(repo, scope, isActive);
  }

  private async requirePlugin(): Promise<MonitoringFailure | null> {
    let enabled: boolean;
    try {
      enabled = await this.repo.isPluginEnabled(this.scope.organizationId);
    } catch {
      return monitoringGateUnavailable();
    }
    return enabled ? null : monitoringDisabled();
  }

  async listRules(microgridId: string): Promise<MonitoringResult<MonitoringRule[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    const refused = await this.requireMicrogrid(microgridId);
    if (refused) return refused;
    const answer = await this.repo.listRules(microgridId);
    if (answer.error) return monitoringRefusal(answer.error);
    return { ok: true, data: answer.data };
  }

  async coverage(microgridId: string): Promise<MonitoringResult<MonitoringCoverageRow[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    const refused = await this.requireMicrogrid(microgridId);
    if (refused) return refused;
    const answer = await this.repo.coverage(microgridId);
    if (answer.error) return monitoringRefusal(answer.error);
    return { ok: true, data: answer.data };
  }

  async hasBatterySource(microgridId: string): Promise<MonitoringResult<boolean>> {
    const ended = this.inactive();
    if (ended) return ended;
    const refused = await this.requireMicrogrid(microgridId);
    if (refused) return refused;
    try {
      return { ok: true, data: await this.repo.hasBatterySource(microgridId) };
    } catch {
      return monitoringUnavailable();
    }
  }

  async setRule(microgridId: string, input: unknown): Promise<MonitoringResult<MonitoringRule>> {
    const ended = this.inactive();
    if (ended) return ended;
    const gated = await this.requirePlugin();
    if (gated) return gated;
    if (!isRecord(input)) return invalid("detector", "Expected a detector, whether it is enabled, and its settings.");
    const { detector, enabled, params } = input;
    if (typeof detector !== "string" || !detector) return invalid("detector", "Expected a detector.");
    if (typeof enabled !== "boolean") return invalid("enabled", "Expected whether the detector is enabled.");
    if (!isRecord(params)) return invalid("params", "Expected the detector's settings.");
    const found = this.detectors.resolve(detector);
    if (!found) {
      return monitoringFailure({
        status: 400,
        code: "monitoring_detector_unknown",
        message: "No such detector, or none whose rules can be set yet.",
        field: "detector",
      });
    }
    const checked = found.checkParams(params);
    if (!checked.ok) {
      const first = checked.problems[0];
      return monitoringFailure({
        status: 400,
        code: "monitoring_params_invalid",
        message: "The rule's settings are not valid for this detector.",
        field: first ? `params.${first.field}` : "params",
      });
    }
    const refused = await this.requireMicrogrid(microgridId);
    if (refused) return refused;
    const answer = await this.repo.setRule({ microgridId, detector, enabled, params });
    if (answer.error) return monitoringRefusal(answer.error);
    return { ok: true, data: answer.data };
  }
}
