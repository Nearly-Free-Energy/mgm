/**
 * Supabase implementation of `MonitoringRepository` (../repository.ts): the
 * one place in the Monitoring capability that touches a Supabase client or
 * plugin state. It is handed the caller's own client by the composers;
 * nothing here builds a service-role client, and it writes only through
 * fn_monitoring_set_rule (`__tests__/boundary.test.ts`).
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
      let query = supabase.from("monitoring_incidents").select(INCIDENT_COLUMNS).eq("microgrid_id", microgridId);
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
  };
}
