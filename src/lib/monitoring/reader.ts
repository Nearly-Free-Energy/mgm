/**
 * MonitoringReader — the read of stored incidents and of when each
 * microgrid was last checked (#471, #473; RFC #454 § 3.1, § 4.9).
 *
 * Stored incidents stay readable while Monitoring is off (the incidents
 * table's `FOR SELECT` policy asks no plugin, and neither does
 * fn_monitoring_health), so this read is a class of its own, as the
 * operations reader is: the capability extends it with its other steps, and
 * `composeMonitoringReader` (./compose.ts) hands out only these five
 * methods, with no gate, to a caller that must read while the plugin is off
 * (MON 6's incident pages and watchers, #473). The organization's stored
 * rules are among them because the rules policy asks no plugin either, and
 * the monitoring.checking watcher needs them (../rules-on.ts). Each read goes through the caller's own
 * client, so the policy decides what is visible, and each checks the
 * microgrid or incident against this request's organization first.
 *
 * It keeps nothing between steps and imports the repository interface only
 * (`__tests__/boundary.test.ts`).
 */
import type { MonitoringHealthRow, MonitoringIncident, MonitoringRule } from "@/lib/types/domain";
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

  async listOpenIncidents(options: { limit?: number } = {}): Promise<MonitoringResult<MonitoringIncident[]>> {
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
    const answer = await this.repo.listOpenIncidents(this.scope.organizationId, limit);
    if (answer.error) return monitoringRefusal(answer.error);
    // The policy shows a super admin every organization's rows; the query
    // names the organization, and each row is checked against it too.
    const rank = (severity: string) => (severity === "critical" ? 0 : severity === "warn" ? 1 : 2);
    return {
      ok: true,
      data: answer.data
        .filter((row) => row.org_id === this.scope.organizationId && row.resolved_at === null)
        .sort((a, b) => rank(a.severity) - rank(b.severity) || a.opened_at.localeCompare(b.opened_at) || a.id.localeCompare(b.id)),
    };
  }

  /**
   * Each microgrid's last evaluation and attempt, times only
   * (fn_monitoring_health, which asks no plugin): so an open incident is
   * shown with the time it was last checked while the plugin is off too
   * (RFC #454 § 4.9), and the monitoring.checking watcher reads it.
   */
  async health(): Promise<MonitoringResult<MonitoringHealthRow[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    const answer = await this.repo.health(this.scope.organizationId);
    if (answer.error) return monitoringRefusal(answer.error);
    return { ok: true, data: answer.data };
  }

  /**
   * The stored rules of every microgrid of this request's organization. The
   * repository names the organization through each rule's microgrid, under
   * the rules table's `FOR SELECT` policy, which asks no plugin.
   */
  async listOrganizationRules(): Promise<MonitoringResult<MonitoringRule[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    const answer = await this.repo.listOrganizationRules(this.scope.organizationId);
    if (answer.error) return monitoringRefusal(answer.error);
    return { ok: true, data: answer.data };
  }

  /**
   * A meter voltage summary's meters' own incidents (MON 7, #474): the
   * incidents of the summary's microgrid and detector about a device whose
   * open span overlaps the summary's (opened by its end, if it has one, and
   * not resolved before it opened). Overlap rather than a parent column, so
   * a meter whose incident opened inside the summary's quiet period, before
   * the summary itself, is listed with it: the summary is open whenever a
   * meter that gives a usable voltage is open, but for its quiet period
   * (src/lib/monitoring/detectors/meter-voltage.ts). A meter's incident
   * that outlives its summary (a meter gone silent) overlaps every later
   * summary too, until #493 ends it. If the summary's rule changes, revisit.
   */
  async listMeterIncidents(summary: MonitoringIncident): Promise<MonitoringResult<MonitoringIncident[]>> {
    const ended = this.inactive();
    if (ended) return ended;
    if (summary.detector !== "meter-voltage" || summary.subject_device_id !== null || summary.subject_edge_id !== null) {
      return { ok: true, data: [] };
    }
    if (summary.org_id !== this.scope.organizationId) return this.scopeMismatch();
    const answer = await this.repo.listMeterIncidents(
      summary.microgrid_id,
      { openedAt: summary.opened_at, resolvedAt: summary.resolved_at },
      LIST_LIMIT_MAX
    );
    if (answer.error) return monitoringRefusal(answer.error);
    // The policy shows a super admin every organization's rows.
    return { ok: true, data: answer.data.filter((row) => row.org_id === this.scope.organizationId && row.subject_device_id !== null) };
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
