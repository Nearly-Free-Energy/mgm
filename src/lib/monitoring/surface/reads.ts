import "server-only";

/**
 * The reads Monitoring's loaders and watchers make beside the capability
 * (MON 6, #473), each through the person's own client (`req.supabase`), so
 * row-level security decides what is seen: a microgrid's name, zone and
 * whether a backend is set up, the names of the gateways incidents are
 * about, the names of the meters a meter voltage summary lists (MON 7,
 * #474), the organization's microgrids, a plugin's state, and an incident's
 * notice counts from Notifying.
 *
 * The microgrid columns are in MICROGRID_PUBLIC_COLUMNS, read through
 * microgridPublicColumns, so no credential column can be named here. The
 * organization filter is explicit, because a super admin's row-level
 * security shows every organization.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MgmPluginName } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { microgridPublicColumns } from "@/lib/types/microgrid-columns";
import type { NoticesShown, NoticeCounts } from "./incident-model";
import { INCIDENT_TOPIC } from "./names";

export type MicrogridRead = { id: string; name: string; timezone: string | null; hasGateway: boolean; createdAt: string };

type MicrogridRow = { id: string; name: string; timezone: string | null; created_at: string; edges: { id: string }[] | null };

/**
 * Whether the microgrid has a gateway: at least one edges row, the test
 * fn_monitoring_due (20261209140000, MON 5) takes a microgrid by ("EXISTS
 * (SELECT 1 FROM public.edges e WHERE e.microgrid_id = m.id)"), so a
 * microgrid is never both due and shown as having nothing to check. Read
 * with the person's own client, under the edges policy, which shows staff
 * every edge of a microgrid they can access, as the definer function sees
 * them. If fn_monitoring_due's test changes, revisit.
 */
const shape = (row: MicrogridRow): MicrogridRead => ({
  id: row.id,
  name: row.name,
  timezone: row.timezone,
  hasGateway: (row.edges ?? []).length > 0,
  createdAt: row.created_at,
});

/** The microgrid's columns, and one of its gateways at most: whether it has one is all that is read. */
const MICROGRID_COLUMNS = `${microgridPublicColumns("id", "name", "timezone", "created_at")}, edges(id)`;

/** One microgrid, or null when the caller cannot see it. Throws when it cannot be read. */
export async function readMicrogrid(supabase: SupabaseClient, microgridId: string): Promise<MicrogridRead | null> {
  const { data, error } = await supabase
    .from("microgrids")
    .select(MICROGRID_COLUMNS)
    .eq("id", microgridId)
    .limit(1, { referencedTable: "edges" })
    .maybeSingle<MicrogridRow>();
  if (error) throw new Error("monitoring: the microgrid could not be read");
  return data ? shape(data) : null;
}

/** The organization's microgrids, by name. Throws when they cannot be read. */
export async function readOrganizationMicrogrids(supabase: SupabaseClient, organizationId: string): Promise<MicrogridRead[]> {
  const { data, error } = await supabase
    .from("microgrids")
    .select(`${MICROGRID_COLUMNS}, communities!inner(org_id)`)
    .eq("communities.org_id", organizationId)
    .limit(1, { referencedTable: "edges" })
    .order("name", { ascending: true })
    .order("id", { ascending: true });
  if (error) throw new Error("monitoring: the microgrids could not be read");
  return ((data ?? []) as unknown as MicrogridRow[]).map(shape);
}

/** The MGM names of these gateways (edges), by id; one the caller cannot see is left out. Throws when they cannot be read. */
export async function readGatewayNames(supabase: SupabaseClient, edgeIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(edgeIds)];
  if (!ids.length) return new Map();
  const { data, error } = await supabase.from("edges").select("id, name").in("id", ids);
  if (error) throw new Error("monitoring: the gateways could not be read");
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((edge) => [edge.id, edge.name?.trim() || "(unnamed)"]));
}

/**
 * The MGM names of these meters (devices), by id; one the caller cannot see
 * is left out, and the page shows it as "(removed)". Read with the person's
 * own client under the devices staff policy (00002_rls.sql,
 * user_can_access_microgrid through the device's edge), the staff who may
 * read the incident: there is no tenant policy on monitoring_incidents, and
 * a tenant-only person never reaches the page (keepTenantOnlyToTenantPages).
 * Only `id` and `name` are selected. Never granted to mgm_agent (devices.name
 * is outside what an assistant reads, ADR-007 decision 6), and the view
 * carries no assistant mark: its `meter_` key prefix keeps one off. If the
 * view is ever marked, withhold these names first. Throws when they cannot
 * be read.
 */
export async function readDeviceNames(supabase: SupabaseClient, deviceIds: readonly string[]): Promise<Map<string, string>> {
  const ids = [...new Set(deviceIds)];
  if (!ids.length) return new Map();
  const { data, error } = await supabase.from("devices").select("id, name").in("id", ids);
  if (error) throw new Error("monitoring: the meters could not be read");
  return new Map(((data ?? []) as { id: string; name: string | null }[]).map((device) => [device.id, device.name?.trim() || "(unnamed)"]));
}

/** A plugin's state for the organization, or null when it cannot be read. */
export async function pluginOn(supabase: SupabaseClient, organizationId: string, plugin: MgmPluginName): Promise<boolean | null> {
  try {
    return await isPluginEnabledForOrg(supabase, organizationId, plugin);
  } catch {
    return null;
  }
}

/**
 * An incident's notices by event (RFC § 4.7, § 7.1): Notifying's counts,
 * read with the person's own client through fn_notifying_source_counts, the
 * one Notifying function Monitoring's code names (RFC § 3.3;
 * ../../__tests__/boundary.test.ts). It filters on the organization passed,
 * so an incident of another organization counts nothing. "off" while
 * Notifying is off for the organization (`notifyingOn` false), whatever was
 * sent before; "unreadable" when its state or the counts cannot be read.
 */
export async function readNotices(
  supabase: SupabaseClient,
  organizationId: string,
  incidentId: string,
  notifyingOn: boolean | null,
): Promise<NoticesShown> {
  if (notifyingOn === null) return { kind: "unreadable" };
  if (!notifyingOn) return { kind: "off" };
  const { data, error } = await supabase.rpc("fn_notifying_source_counts", {
    _org_id: organizationId,
    _topic: INCIDENT_TOPIC,
    _source_id: incidentId,
  });
  if (error) return { kind: "unreadable" };
  return { kind: "counts", rows: (data ?? []) as NoticeCounts[] };
}
