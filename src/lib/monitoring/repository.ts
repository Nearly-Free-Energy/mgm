/**
 * repository.ts — persistence boundary for the Monitoring capability (#471).
 *
 * The capability and its reader consume ONLY this interface; the Supabase
 * implementation lives in `infrastructure/`. Every call is made with the
 * caller's own client: the rules and incidents are read under their `FOR
 * SELECT` policies (user_can_access_microgrid), and the one write and the
 * health read are the person-facing functions, which decide their caller by
 * auth.uid() and are granted to authenticated alone (20261209110000 header
 * item 6), so nothing here uses the service role. MON 5's worker reads and
 * writes through its own functions, not this interface.
 */
import type { MonitoringCoverageRow, MonitoringHealthRow, MonitoringIncident, MonitoringRule, UserRoleRecord } from "@/lib/types/domain";
import type { MonitoringDatabaseError, MonitoringResult } from "./errors";

export type MonitoringScope = {
  organizationId: string;
  userId: string;
  roles: UserRoleRecord[];
};

/** A read's or function's answer: its value, or the refusal it raised. */
export type MonitoringOutcome<T> =
  | { data: T; error: null }
  | { data: null; error: MonitoringDatabaseError };

export type SetRuleInput = {
  microgridId: string;
  detector: string;
  enabled: boolean;
  params: Record<string, unknown>;
};

/**
 * What a staff member does with Monitoring in one request (./capability.ts).
 * Every member is declared here, so gui-surface.test.ts's LOADER_READS
 * names each one a contribution may call; setRule is the only write.
 */
export interface MonitoringCapabilityContract {
  /** A microgrid's incidents, open first, then newest first; `openOnly` leaves out resolved ones. */
  listIncidents(
    microgridId: string,
    options?: { openOnly?: boolean; limit?: number }
  ): Promise<MonitoringResult<MonitoringIncident[]>>;
  /** One incident of this request's organization. */
  getIncident(incidentId: string): Promise<MonitoringResult<MonitoringIncident>>;
  /**
   * For a meter voltage summary incident (MON 7, #474): the meters' own
   * incidents behind it, those whose open span overlaps the summary's,
   * open ones first (newest opened first), then the resolved ones, most
   * recently resolved first, at most 200 (so the limit drops the earliest
   * resolved ones, never a meter still low); none for any other incident.
   * Stored rows under the incidents policy, as getIncident reads them.
   */
  listMeterIncidents(summary: MonitoringIncident): Promise<MonitoringResult<MonitoringIncident[]>>;
  /**
   * The organization's open incidents across its microgrids, critical first,
   * then the longest open first (MON 6, #473: the monitoring.incidents
   * watcher, RFC #454 § 7.1).
   */
  listOpenIncidents(options?: { limit?: number }): Promise<MonitoringResult<MonitoringIncident[]>>;
  /**
   * A microgrid's stored rules, by detector. Stored rows only: MON 5's job
   * (#472) runs a detector with none on its defaults, if it has any.
   */
  listRules(microgridId: string): Promise<MonitoringResult<MonitoringRule[]>>;
  /** Sets one detector's rule for a microgrid: `{ detector, enabled, params }`. */
  setRule(microgridId: string, input: unknown): Promise<MonitoringResult<MonitoringRule>>;
  /** Each microgrid's last evaluation and attempt, times only. */
  health(): Promise<MonitoringResult<MonitoringHealthRow[]>>;
  /**
   * What each detector has read on one microgrid since Monitoring was last
   * turned on (fn_monitoring_coverage, 20261213100000): per detector, its
   * subjects, how many had a usable reading, and the latest reading and
   * usable reading; counts and times only. The rules page warns from it
   * while a battery rule has had no usable reading (MON 7, #474).
   */
  coverage(microgridId: string): Promise<MonitoringResult<MonitoringCoverageRow[]>>;
  /**
   * Whether the microgrid has a battery device the scheduled check can read
   * (MON 7, #474): the cheap check behind the warning shown as soon as a
   * battery rule is saved on a microgrid without one, with no vendor read.
   */
  hasBatterySource(microgridId: string): Promise<MonitoringResult<boolean>>;
  /**
   * The stored rules of every microgrid of the organization, so the
   * monitoring.checking watcher (MON 6, #473) can leave out a microgrid the
   * scheduled check runs no detector on (../rules-on.ts). Stored rows only,
   * as listRules.
   */
  listOrganizationRules(): Promise<MonitoringResult<MonitoringRule[]>>;
}

/**
 * The read of stored incidents (a meter voltage summary's meters' among
 * them), of when each microgrid was last checked
 * (times only) and of the organization's stored rules, and nothing that
 * writes: what composeMonitoringReader hands out (./compose.ts), with no
 * gate. Every member reads rows that stay readable while Monitoring is off
 * (20261209110000 header items 4 and 6: the rules and incidents policies and
 * fn_monitoring_health ask no plugin).
 */
export type MonitoringReaderContract = Pick<
  MonitoringCapabilityContract,
  "listIncidents" | "getIncident" | "listMeterIncidents" | "listOpenIncidents" | "health" | "listOrganizationRules"
>;

export interface MonitoringRepository {
  /** Monitoring's plugin state for the organization; throws when it cannot be read. */
  isPluginEnabled(organizationId: string): Promise<boolean>;
  /** The microgrid's organization, or null when the caller cannot see it; throws when it cannot be read. */
  getMicrogridOrganization(microgridId: string): Promise<{ microgridId: string; orgId: string } | null>;
  /** A microgrid's rules, by detector. */
  listRules(microgridId: string): Promise<MonitoringOutcome<MonitoringRule[]>>;
  /** The rules of every microgrid of an organization, by microgrid and detector. */
  listOrganizationRules(organizationId: string): Promise<MonitoringOutcome<MonitoringRule[]>>;
  /** A microgrid's incidents, open first, then newest first. */
  listIncidents(
    microgridId: string,
    options: { openOnly: boolean; limit: number }
  ): Promise<MonitoringOutcome<MonitoringIncident[]>>;
  /** An organization's open incidents, critical first, then the longest open first. */
  listOpenIncidents(organizationId: string, limit: number): Promise<MonitoringOutcome<MonitoringIncident[]>>;
  /** One incident, or null when there is none the caller can see. */
  getIncident(incidentId: string): Promise<MonitoringOutcome<MonitoringIncident | null>>;
  /**
   * The meters' own meter voltage incidents of a microgrid whose open span
   * overlaps [openedAt, resolvedAt] (resolvedAt null: still open), open
   * ones first (newest opened first), then the resolved ones, most recently
   * resolved first, at most `limit`.
   */
  listMeterIncidents(
    microgridId: string,
    span: { openedAt: string; resolvedAt: string | null },
    limit: number
  ): Promise<MonitoringOutcome<MonitoringIncident[]>>;
  setRule(input: SetRuleInput): Promise<MonitoringOutcome<MonitoringRule>>;
  health(organizationId: string): Promise<MonitoringOutcome<MonitoringHealthRow[]>>;
  coverage(microgridId: string): Promise<MonitoringOutcome<MonitoringCoverageRow[]>>;
  /** Whether the microgrid has a readable battery device; throws when it cannot be read. */
  hasBatterySource(microgridId: string): Promise<boolean>;
}
