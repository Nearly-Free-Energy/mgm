/**
 * Supabase implementation of `MonitoringRepository` (../repository.ts): the
 * one place in the Monitoring capability that touches a Supabase client or
 * plugin state. It is handed the caller's own client by the composers;
 * nothing here builds a service-role client, and it writes only through
 * fn_monitoring_set_rule (`__tests__/boundary.test.ts`). Its reads of edges
 * and devices (hasBatterySource) are made under those tables' staff
 * policies, as a person reading the microgrid's setup sees them.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { MONITORING_PLUGIN_NAME } from "@/lib/plugins/bundled";
import type { MonitoringIncident, MonitoringRule } from "@/lib/types/domain";
import type { MonitoringDatabaseError } from "../errors";
import type { MonitoringOutcome, MonitoringRepository } from "../repository";

function outcome<T>(answer: {
  data: T | null;
  error: { code?: string; details?: string | null; hint?: string | null; message?: string } | null;
}): MonitoringOutcome<T> {
  if (answer.error) {
    const error: MonitoringDatabaseError = {
      code: answer.error.code,
      details: answer.error.details ?? null,
      hint: answer.error.hint ?? null,
      message: answer.error.message ?? "Unknown database error",
    };
    return { data: null, error };
  }
  if (answer.data === null || answer.data === undefined) {
    return { data: null, error: { message: "The database returned no value" } };
  }
  return { data: answer.data, error: null };
}

/**
 * A meter's own meter voltage incident is shown only on its summary's page
 * (MON 7, #474): the incidents list and the open-incidents watcher leave it
 * out, so one sag across 200 meters is one row and one signal, and their
 * limit is not spent on meters. The summary, about the site, stays.
 */
const NOT_A_METER = "detector.neq.meter-voltage,subject_device_id.is.null";

const RULE_COLUMNS = "id, microgrid_id, detector, enabled, params, created_at, updated_at, updated_by";
const INCIDENT_COLUMNS =
  "id, org_id, microgrid_id, detector, subject_edge_id, subject_device_id, severity, started_at, opened_at, escalated_at, resolved_at, resolution, facts";

export function createSupabaseMonitoringRepository(supabase: SupabaseClient): MonitoringRepository {
  return {
    isPluginEnabled: (organizationId) => isPluginEnabledForOrg(supabase, organizationId, MONITORING_PLUGIN_NAME),

    async getMicrogridOrganization(microgridId) {
      const { data, error } = await supabase
        .from("microgrids")
        .select("id, communities!inner(org_id)")
        .eq("id", microgridId)
        .maybeSingle();
      if (error) throw new Error("Monitoring could not read the microgrid");
      if (!data) return null;
      const row = data as unknown as { id: string; communities: { org_id: string } | { org_id: string }[] };
      const community = Array.isArray(row.communities) ? row.communities[0] : row.communities;
      return community ? { microgridId: row.id, orgId: community.org_id } : null;
    },

    async listRules(microgridId) {
      const answer = await supabase
        .from("monitoring_rules")
        .select(RULE_COLUMNS)
        .eq("microgrid_id", microgridId)
        .order("detector")
        .returns<MonitoringRule[]>();
      return outcome(answer);
    },

    async listOrganizationRules(organizationId) {
      // The organization is named through the microgrid's community, as
      // monitoring_rules holds no organization; the policy shows a super
      // admin every organization's rules, so the filter is explicit.
      const answer = await supabase
        .from("monitoring_rules")
        .select(`${RULE_COLUMNS}, microgrids!inner(communities!inner(org_id))`)
        .eq("microgrids.communities.org_id", organizationId)
        .order("microgrid_id")
        .order("detector")
        .returns<(MonitoringRule & { microgrids?: unknown })[]>();
      const rows = outcome(answer);
      if (rows.error) return rows;
      // The embedded organization only filters; each row is returned without it.
      return {
        data: rows.data.map((row) => {
          const { microgrids, ...rule } = row;
          void microgrids;
          return rule;
        }),
        error: null,
      };
    },

    async listIncidents(microgridId, options) {
      let query = supabase.from("monitoring_incidents").select(INCIDENT_COLUMNS).eq("microgrid_id", microgridId).or(NOT_A_METER);
      if (options.openOnly) query = query.is("resolved_at", null);
      const answer = await query
        // Open incidents first (no resolved_at), then the newest.
        .order("resolved_at", { ascending: false, nullsFirst: true })
        .order("opened_at", { ascending: false })
        .limit(options.limit)
        .returns<MonitoringIncident[]>();
      return outcome(answer);
    },

    async listOpenIncidents(organizationId, limit) {
      const answer = await supabase
        .from("monitoring_incidents")
        .select(INCIDENT_COLUMNS)
        .eq("org_id", organizationId)
        .is("resolved_at", null)
        .or(NOT_A_METER)
        // 'critical' sorts before 'warn', the two severities an incident
        // holds (monitoring_incidents' severity CHECK); if a third is added,
        // revisit. The reader orders again by rank, so this only decides
        // which incidents a limit keeps.
        .order("severity", { ascending: true })
        .order("opened_at", { ascending: true })
        .order("id", { ascending: true })
        .limit(limit)
        .returns<MonitoringIncident[]>();
      return outcome(answer);
    },

    async getIncident(incidentId) {
      const answer = await supabase
        .from("monitoring_incidents")
        .select(INCIDENT_COLUMNS)
        .eq("id", incidentId)
        .maybeSingle<MonitoringIncident>();
      if (answer.error) return outcome(answer);
      return { data: answer.data ?? null, error: null };
    },

    async listMeterIncidents(microgridId, span, limit) {
      let query = supabase
        .from("monitoring_incidents")
        .select(INCIDENT_COLUMNS)
        .eq("microgrid_id", microgridId)
        .eq("detector", "meter-voltage")
        .not("subject_device_id", "is", null)
        .or(`resolved_at.is.null,resolved_at.gte.${new Date(span.openedAt).toISOString()}`);
      if (span.resolvedAt !== null) query = query.lte("opened_at", new Date(span.resolvedAt).toISOString());
      // Open ones first (newest opened first), then the resolved ones, most
      // recently resolved first, so the limit drops the earliest resolved
      // ones of a long summary, never a meter still low.
      return outcome(
        await query
          .order("resolved_at", { ascending: false, nullsFirst: true })
          .order("opened_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(limit)
          .returns<MonitoringIncident[]>()
      );
    },

    async setRule(input) {
      return outcome<MonitoringRule>(
        await supabase.rpc("fn_monitoring_set_rule", {
          _microgrid_id: input.microgridId,
          _detector: input.detector,
          _enabled: input.enabled,
          _params: input.params as never,
        })
      );
    },

    async health(organizationId) {
      return outcome(await supabase.rpc("fn_monitoring_health", { _org_id: organizationId }));
    },

    async coverage(microgridId) {
      return outcome(await supabase.rpc("fn_monitoring_coverage", { _microgrid_id: microgridId }));
    },

    // A battery device the scheduled check reads: of type battery, with a
    // component id, on a gateway of the microgrid with its source id, the
    // devices Metering's pickSiteSources (and so pickSiteNowSources and
    // readSiteNow) counts as readable (isReadable in
    // src/lib/metering/capability.ts). If that choice changes (another
    // type, the storable-ids filter), change this with it.
    async hasBatterySource(microgridId) {
      const { data: edges, error: edgesError } = await supabase
        .from("edges")
        .select("id, openems_edge_id")
        .eq("microgrid_id", microgridId);
      if (edgesError) throw new Error("Monitoring could not read the microgrid's gateways");
      const readable = ((edges ?? []) as { id: string; openems_edge_id: string | null }[])
        .filter((edge) => edge.openems_edge_id)
        .map((edge) => edge.id);
      if (!readable.length) return false;
      const { data: devices, error: devicesError } = await supabase
        .from("devices")
        .select("id, openems_component_id")
        .in("edge_id", readable)
        .eq("device_type", "battery");
      if (devicesError) throw new Error("Monitoring could not read the microgrid's devices");
      return ((devices ?? []) as { openems_component_id: string | null }[]).some((device) => Boolean(device.openems_component_id));
    },
  };
}
