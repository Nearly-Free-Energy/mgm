import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingDeviceOption } from "@/components/TenantTable";

/**
 * The billing-meter options the tenant Edit dialog offers, shared by the
 * Tenants list (its row menu's Edit) and a tenant's own page (#238 § 7), so
 * both offer the same meters with the same "linked" marks.
 */

type DeviceInput = { id: string; name: string; device_type: string; edge_id: string };

/**
 * Every consumption meter on the microgrid's edges, with its edge's name and,
 * when it is some tenant's open primary meter, that tenant's name (the Edit
 * dialog greys those). A tenant the caller cannot read is named by its id.
 */
export function buildBillingDevices(input: {
  devices: readonly DeviceInput[];
  edges: readonly { id: string; name: string | null }[];
  tenants: readonly { id: string; display_name: string }[];
  /** Open primary_consumption_meter links (effective_to IS NULL). */
  primaryAssignments: readonly { tenant_id: string; device_id: string }[];
}): BillingDeviceOption[] {
  const edgeNameById = new Map(input.edges.map((e) => [e.id, e.name ?? ""]));
  const tenantNameById = new Map(input.tenants.map((t) => [t.id, t.display_name]));
  const linkedTenantName = new Map(
    input.primaryAssignments.map((r) => [r.device_id, tenantNameById.get(r.tenant_id) ?? r.tenant_id]),
  );
  return input.devices
    .filter((d) => d.device_type === "consumption_meter")
    .map((d) => ({
      id: d.id,
      name: d.name,
      device_type: d.device_type,
      edge_id: d.edge_id,
      edge_name: edgeNameById.get(d.edge_id) ?? "",
      linkedToTenantName: linkedTenantName.get(d.id) ?? null,
    }));
}

/**
 * What one tenant's Edit dialog needs, read with the caller's own client
 * (RLS decides the rows): the microgrid's billing meters, each other
 * tenant's meter marked as linked and the tenant's own left unmarked, as
 * TenantTable's devicesForTenant does, and the tenant's current meter.
 * Null when a read fails, so the page offers no Edit it could not fill.
 */
export async function loadTenantEditOptions(
  supabase: SupabaseClient,
  microgridId: string,
  tenantId: string,
): Promise<{ availableDevices: BillingDeviceOption[]; currentDeviceId: string | null } | null> {
  const { data: edges, error: edgesError } = await supabase.from("edges").select("id, name").eq("microgrid_id", microgridId);
  if (edgesError) return null;
  const edgeIds = (edges ?? []).map((e: { id: string }) => e.id);
  const [devicesRes, tenantsRes] = await Promise.all([
    edgeIds.length === 0
      ? Promise.resolve({ data: [] as DeviceInput[], error: null })
      : supabase.from("devices").select("id, name, device_type, edge_id").in("edge_id", edgeIds).order("name"),
    supabase.from("tenants").select("id, display_name").eq("microgrid_id", microgridId),
  ]);
  if (devicesRes.error || tenantsRes.error) return null;
  // Only this microgrid's meters' open links, so a large deployment's other
  // links cannot push this tenant's own past the read's row cap (#418 review).
  // A link from a tenant on another microgrid still marks the meter linked.
  const deviceIds = ((devicesRes.data ?? []) as DeviceInput[]).map((d) => d.id);
  const assignmentsRes =
    deviceIds.length === 0
      ? { data: [] as { tenant_id: string; device_id: string }[], error: null }
      : await supabase
          .from("tenant_devices")
          .select("tenant_id, device_id")
          .eq("role", "primary_consumption_meter")
          // Open links only: a replaced meter is assignable again (issue #4).
          .is("effective_to", null)
          .in("device_id", deviceIds);
  if (assignmentsRes.error) return null;
  const primaryAssignments = (assignmentsRes.data ?? []) as { tenant_id: string; device_id: string }[];
  const currentDeviceId = primaryAssignments.find((r) => r.tenant_id === tenantId)?.device_id ?? null;
  const availableDevices = buildBillingDevices({
    devices: (devicesRes.data ?? []) as DeviceInput[],
    edges: (edges ?? []) as { id: string; name: string | null }[],
    tenants: (tenantsRes.data ?? []) as { id: string; display_name: string }[],
    primaryAssignments,
  }).map((d) => (d.id === currentDeviceId ? { ...d, linkedToTenantName: null } : d));
  return { availableDevices, currentDeviceId };
}
