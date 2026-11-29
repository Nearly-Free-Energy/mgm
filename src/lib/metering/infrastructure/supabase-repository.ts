/**
 * Supabase implementation of `MeteringRepository`.
 *
 * Composition-root module: the ONLY place in the metering plugin allowed to
 * touch the Supabase client, auth access helpers, plugin state, hierarchy
 * reads, and device projections. The capability consumes the repository
 * interface from `../repository` — see
 * `__tests__/import-boundary.test.ts`.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrentUserRoles } from "@/lib/auth/access";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type {
  AssignmentLink,
  ManagedDevice,
  MeteringRepository,
  RepositoryError,
  StoredConnection,
} from "../repository";

/** A calendar day, as `getHouseMeterIds` puts it into a PostgREST filter. */
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Tenant link roles whose meter measures what the house itself used. */
const HOUSE_METER_ROLES = ["primary_consumption_meter", "secondary_meter"];

function toError(error: { code?: string; message?: string }): RepositoryError {
  return { code: error.code, message: error.message ?? "Unknown database error" };
}

/** A failed read as the error a repository method throws. */
function readFailed(what: string, error: { code?: string; message?: string }): Error {
  const { code, message } = toError(error);
  return new Error(`Could not read ${what}: ${message}${code ? ` (${code})` : ""}`);
}

export function createSupabaseMeteringRepository(
  supabase: SupabaseClient
): MeteringRepository {
  return {
    async getAuthenticatedUserId() {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      return user?.id ?? null;
    },

    async getUserRoles() {
      return getCurrentUserRoles(supabase);
    },

    // Rejects when plugin state cannot be read, a database error included,
    // so the capability can tell "off" from "unknown" and fail closed.
    async isPluginEnabled(organizationId: string) {
      return isPluginEnabledForOrg(supabase, organizationId, "metering");
    },

    // The three lookups below throw when a select fails and return null only
    // for a row that is not there, so a database that did not answer is not
    // mistaken for a refusal of the person (the capability answers 503 for a
    // throw, 403 for null). If a lookup is changed to return null on an
    // error, every caller that treats null as "not in your organization"
    // starts refusing people for read failures; revisit them together.
    async getMicrogridOrganization(microgridId: string) {
      const { data: microgrid, error: microgridError } = await supabase
        .from("microgrids")
        .select("id, community_id")
        .eq("id", microgridId)
        .maybeSingle<{ id: string; community_id: string }>();
      if (microgridError) throw readFailed("the microgrid", microgridError);
      if (!microgrid) return null;
      const { data: community, error: communityError } = await supabase
        .from("communities")
        .select("id, org_id")
        .eq("id", microgrid.community_id)
        .maybeSingle<{ id: string; org_id: string }>();
      if (communityError) throw readFailed("the microgrid's community", communityError);
      if (!community) return null;
      return {
        microgridId: microgrid.id,
        communityId: community.id,
        orgId: community.org_id,
      };
    },

    async getTenantOrganization(tenantId: string) {
      const { data: tenant, error } = await supabase
        .from("tenants")
        .select("id, microgrid_id")
        .eq("id", tenantId)
        .maybeSingle<{ id: string; microgrid_id: string }>();
      if (error) throw readFailed("the tenant", error);
      if (!tenant) return null;
      const org = await this.getMicrogridOrganization(tenant.microgrid_id);
      if (!org) return null;
      return {
        tenantId: tenant.id,
        microgridId: tenant.microgrid_id,
        orgId: org.orgId,
      };
    },

    async getDeviceOrganization(deviceId: string) {
      const { data: device, error: deviceError } = await supabase
        .from("devices")
        .select("id, edge_id")
        .eq("id", deviceId)
        .maybeSingle<{ id: string; edge_id: string }>();
      if (deviceError) throw readFailed("the device", deviceError);
      if (!device) return null;
      const { data: edge, error: edgeError } = await supabase
        .from("edges")
        .select("id, microgrid_id")
        .eq("id", device.edge_id)
        .maybeSingle<{ id: string; microgrid_id: string }>();
      if (edgeError) throw readFailed("the device's edge", edgeError);
      if (!edge) return null;
      const org = await this.getMicrogridOrganization(edge.microgrid_id);
      if (!org) return null;
      return {
        deviceId: device.id,
        microgridId: edge.microgrid_id,
        orgId: org.orgId,
      };
    },

    async getStoredConnection(microgridId: string) {
      const { data: mg } = await supabase
        .from("microgrids")
        .select(
          "ems_type, ems_backend_url, ems_aws_region, ems_aws_access_key_id, ems_basic_auth_username, ems_basic_auth_password_encrypted, ems_known_edge_ids, ems_last_discover_at, ems_last_discover_status"
        )
        .eq("id", microgridId)
        .maybeSingle<{
          ems_type: "cloud_aws" | "direct_url" | null;
          ems_backend_url: string | null;
          ems_aws_region: string | null;
          ems_aws_access_key_id: string | null;
          ems_basic_auth_username: string | null;
          ems_basic_auth_password_encrypted: unknown;
          ems_known_edge_ids: string[] | null;
          ems_last_discover_at: string | null;
          ems_last_discover_status: string | null;
        }>();
      if (!mg || !mg.ems_type) return null;
      return {
        type: mg.ems_type,
        backendUrl: mg.ems_backend_url ?? "",
        region: mg.ems_aws_region,
        accessKeyId: mg.ems_aws_access_key_id,
        basicAuthUsername: mg.ems_basic_auth_username,
        hasBasicAuthPassword: mg.ems_basic_auth_password_encrypted != null,
        knownEdgeIds: mg.ems_known_edge_ids ?? [],
        lastDiscoverAt: mg.ems_last_discover_at,
        lastDiscoverStatus: mg.ems_last_discover_status,
      } satisfies StoredConnection;
    },

    async getMicrogridTimezone(microgridId: string) {
      const { data, error } = await supabase
        .from("microgrids")
        .select("timezone")
        .eq("id", microgridId)
        .maybeSingle<{ timezone: string | null }>();
      if (error) throw readFailed("the microgrid's timezone", error);
      return data?.timezone ?? null;
    },

    async getManagedDevices(microgridId: string) {
      const { data: edges, error: edgesError } = await supabase
        .from("edges")
        .select("id, openems_edge_id")
        .eq("microgrid_id", microgridId);
      if (edgesError) throw readFailed("edges", edgesError);
      const edgeIds = (edges ?? []).map((e) => e.id);
      if (edgeIds.length === 0) return [];
      const { data: devices, error: devicesError } = await supabase
        .from("devices")
        .select("id, edge_id, name, device_type, openems_component_id")
        .in("edge_id", edgeIds);
      if (devicesError) throw readFailed("devices", devicesError);
      const edgeOpenemsById = new Map(
        (edges ?? []).map((e) => [e.id, e.openems_edge_id as string])
      );
      return ((devices ?? []) as {
        id: string;
        edge_id: string;
        name: string;
        device_type: string;
        openems_component_id: string | null;
      }[]).map((d) => ({
        id: d.id,
        name: d.name,
        edgeId: d.edge_id,
        deviceType: d.device_type,
        edgeOpenemsId: edgeOpenemsById.get(d.edge_id) ?? "",
        componentId: d.openems_component_id ?? "",
      })) satisfies ManagedDevice[];
    },

    async getHouseMeterIds(microgridId: string, date: string) {
      if (!DATE_KEY_RE.test(date)) throw new Error(`Invalid date key: ${date}`);
      const { data: edges, error: edgesError } = await supabase
        .from("edges")
        .select("id")
        .eq("microgrid_id", microgridId);
      if (edgesError) throw readFailed("edges", edgesError);
      const edgeIds = (edges ?? []).map((e) => e.id as string);
      if (edgeIds.length === 0) return [];
      const { data: devices, error: devicesError } = await supabase
        .from("devices")
        .select("id")
        .in("edge_id", edgeIds);
      if (devicesError) throw readFailed("devices", devicesError);
      const deviceIds = (devices ?? []).map((d) => d.id as string);
      if (deviceIds.length === 0) return [];
      // Links in force on `date`: half-open periods, as 00058 defines them.
      const { data: links, error: linksError } = await supabase
        .from("tenant_devices")
        .select("device_id")
        .in("device_id", deviceIds)
        .in("role", HOUSE_METER_ROLES)
        .lte("effective_from", date)
        .or(`effective_to.is.null,effective_to.gt.${date}`);
      if (linksError) throw readFailed("tenant meter links", linksError);
      return [...new Set(((links ?? []) as { device_id: string }[]).map((l) => l.device_id))];
    },

    async getMicrogridEdges(microgridId: string) {
      const { data } = await supabase
        .from("edges")
        .select("id, name, openems_edge_id")
        .eq("microgrid_id", microgridId);
      return ((data ?? []) as {
        id: string;
        name: string;
        openems_edge_id: string | null;
      }[])
        .filter((e) => e.openems_edge_id)
        .map((e) => ({
          id: e.id,
          openemsEdgeId: e.openems_edge_id as string,
          name: e.name,
        }));
    },

    async getKnownEdgeIds(microgridId: string) {
      const { data } = await supabase
        .from("microgrids")
        .select("ems_known_edge_ids")
        .eq("id", microgridId)
        .maybeSingle<{ ems_known_edge_ids: string[] | null }>();
      return data?.ems_known_edge_ids ?? [];
    },

    async getAssignmentLinks(tenantId: string) {
      const { data } = await supabase
        .from("tenant_devices")
        .select("id, tenant_id, device_id, role, effective_from, effective_to")
        .eq("tenant_id", tenantId)
        .order("effective_from", { ascending: true });
      return ((data ?? []) as {
        id: string;
        tenant_id: string;
        device_id: string;
        role: string;
        effective_from: string;
        effective_to: string | null;
      }[]).map((row) => ({
        id: row.id,
        tenantId: row.tenant_id,
        deviceId: row.device_id,
        role: row.role,
        effectiveFrom: row.effective_from,
        effectiveTo: row.effective_to,
      })) satisfies AssignmentLink[];
    },

    async insertMeterReading(input: {
      deviceId: string;
      readingKwh: number;
      readAt: string;
    }) {
      const { data, error } = await supabase
        .from("meter_readings")
        .insert({
          device_id: input.deviceId,
          reading_kwh: input.readingKwh,
          read_at: input.readAt,
        })
        .select("id")
        .single<{ id: string }>();
      if (error) return { id: null, error: toError(error) };
      return { id: data.id, error: null };
    },

    async findMeterReadingAt(deviceId: string, readAt: string) {
      const { data } = await supabase
        .from("meter_readings")
        .select("id")
        .eq("device_id", deviceId)
        .eq("read_at", readAt)
        .maybeSingle<{ id: string }>();
      return data ?? null;
    },
  };
}
