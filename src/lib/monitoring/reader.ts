/**
 * MonitoringReader — the read of stored incidents (#471; RFC #454 § 3.1,
 * § 4.9).
 *
 * Stored incidents stay readable while Monitoring is off (the incidents
 * table's `FOR SELECT` policy asks no plugin), so this read is a class of its
 * own, as the operations reader is: the capability extends it with its other
 * steps, and `composeMonitoringReader` (./compose.ts) hands out only these
 * two methods, with no gate, to a caller that must read while the plugin is
 * off (MON 6's incident pages). Each read goes through the caller's own
 * client, so the policy decides what is visible, and each checks the
 * microgrid or incident against this request's organization first.
 *
 * It keeps nothing between steps and imports the repository interface only
 * (`__tests__/boundary.test.ts`).
 */
import type { MonitoringIncident } from "@/lib/types/domain";
import { monitoringFailure, monitoringRefusal, monitoringUnavailable, type MonitoringFailure, type MonitoringResult } from "./errors";
import type { MonitoringReaderContract, MonitoringRepository, MonitoringScope } from "./repository";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_LIMIT_DEFAULT = 50;
const LIST_LIMIT_MAX = 200;

export class MonitoringReader implements MonitoringReaderContract {
  constructor(
    protected readonly repo: MonitoringRepository,
    protected readonly scope: MonitoringScope,
    protected readonly isActive: () => boolean
  ) {}

  protected inactive(): MonitoringFailure | null {
    if (this.isActive()) return null;
    return monitoringFailure({
      status: 500,
      code: "monitoring_scope_disposed",
      message: "This request's Monitoring capability has ended.",
    });
  }

  protected invalidId(field: string, what: string): MonitoringFailure {
    return monitoringFailure({
      status: 400,
      code: `monitoring_invalid_${field}`,
      message: `Invalid ${what} — expected UUID.`,
      field,
    });
  }

  protected scopeMismatch(): MonitoringFailure {
    return monitoringFailure({
      status: 403,
      code: "monitoring_scope_mismatch",
      message: "Not authorized to act on this organization.",
    });
  }

  /** The microgrid's organization checked against this request's. */
  protected async requireMicrogrid(microgridId: string): Promise<MonitoringFailure | null> {
    if (typeof microgridId !== "string" || !UUID_RE.test(microgridId)) return this.invalidId("microgrid_id", "microgrid id");
    let resolved: { microgridId: string; orgId: string } | null;
    try {
      resolved = await this.repo.getMicrogridOrganization(microgridId);
    } catch {
      // A failed lookup is not a microgrid the caller may not act on.
      return monitoringUnavailable();
    }
    if (!resolved || resolved.orgId !== this.scope.organizationId) return this.scopeMismatch();
    return null;
  }

  async listIncidents(
    microgridId: string,
    options: { openOnly?: boolean; limit?: number } = {}
  ): Promise<MonitoringResult<MonitoringIncident[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    const limit = options.limit ?? LIST_LIMIT_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > LIST_LIMIT_MAX) {
      return monitoringFailure({
        status: 400,
        code: "monitoring_invalid_limit",
        message: `Invalid limit — expected a whole number from 1 to ${LIST_LIMIT_MAX}.`,
        field: "limit",
      });
    }
    const refused = await this.requireMicrogrid(microgridId);
    if (refused) return refused;
    const answer = await this.repo.listIncidents(microgridId, { openOnly: options.openOnly ?? false, limit });
    if (answer.error) return monitoringRefusal(answer.error);
    // The policy shows a super admin every organization's rows, so the
    // organization is checked on each row too.
    return { ok: true, data: answer.data.filter((row) => row.org_id === this.scope.organizationId) };
  }

  async getIncident(incidentId: string): Promise<MonitoringResult<MonitoringIncident>> {
    const ended = this.inactive();
    if (ended) return ended;
    if (typeof incidentId !== "string" || !UUID_RE.test(incidentId)) return this.invalidId("incident_id", "incident id");
    const answer = await this.repo.getIncident(incidentId);
    if (answer.error) return monitoringRefusal(answer.error);
    if (!answer.data) {
      return monitoringFailure({ status: 404, code: "monitoring_not_found", message: "No such incident." });
    }
    if (answer.data.org_id !== this.scope.organizationId) return this.scopeMismatch();
    return { ok: true, data: answer.data };
  }
}
