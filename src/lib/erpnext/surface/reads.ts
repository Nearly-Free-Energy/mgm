import "server-only";

/**
 * The reads the ERPNext pages make beside the capability, each through the
 * person's own client (`req.supabase`), so row-level security decides what
 * is seen, and each filtered by the organization explicitly, because a
 * super admin's row-level security shows every organization (ADR-012 D22).
 *
 * These are other plugins' tables, read for labels only: a tenant's display
 * name and microgrid, a bill's invoice number, issue date and tenant, and
 * the organization's microgrids. The job reads the same records through
 * their owners' contracts (ADR-012 decision 3), which are provided into its
 * worker scope only; a person's page reads only these columns, and only
 * here: src/lib/erpnext/__tests__/import-boundary.test.ts holds every
 * other ERPNext file to the plugin's own tables. If billing's or community
 * management's contracts are provided into a person's scope, read through
 * them instead.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

/** The most microgrids the mapping page lists, as fn_erpnext_save_mapping takes at most 500 cost centres. */
export const MICROGRIDS_MAX = 500;

export type TenantLabel = { name: string; microgridId: string };
export type BillLabel = { invoiceNumber: string | null; issueDate: string | null; tenantId: string };
export type MicrogridLabel = { id: string; name: string };

/** These tenants of the organization, by id; one the caller cannot see is left out. Throws when they cannot be read. */
export async function readTenantLabels(
  supabase: SupabaseClient,
  organizationId: string,
  tenantIds: readonly string[]
): Promise<Map<string, TenantLabel>> {
  const ids = [...new Set(tenantIds)];
  if (!ids.length) return new Map();
  const { data, error } = await supabase
    .from("tenants")
    .select("id, display_name, microgrid_id, microgrids!inner(communities!inner(org_id))")
    .eq("microgrids.communities.org_id", organizationId)
    .in("id", ids);
  if (error) throw new Error("erpnext: the tenants could not be read");
  return new Map(
    ((data ?? []) as unknown as { id: string; display_name: string | null; microgrid_id: string }[]).map((t) => [
      t.id,
      { name: t.display_name?.trim() || "(unnamed)", microgridId: t.microgrid_id },
    ])
  );
}

/** These bills of the organization, by id; one the caller cannot see is left out. Throws when they cannot be read. */
export async function readBillLabels(
  supabase: SupabaseClient,
  organizationId: string,
  billIds: readonly string[]
): Promise<Map<string, BillLabel>> {
  const ids = [...new Set(billIds)];
  if (!ids.length) return new Map();
  const { data, error } = await supabase
    .from("billing_line_items")
    .select("id, invoice_number, issue_date, tenant_id, billing_periods!inner(microgrids!inner(communities!inner(org_id)))")
    .eq("billing_periods.microgrids.communities.org_id", organizationId)
    .in("id", ids);
  if (error) throw new Error("erpnext: the bills could not be read");
  return new Map(
    ((data ?? []) as unknown as { id: string; invoice_number: string | null; issue_date: string | null; tenant_id: string }[]).map(
      (b) => [b.id, { invoiceNumber: b.invoice_number, issueDate: b.issue_date, tenantId: b.tenant_id }]
    )
  );
}

/** How many microgrids the organization has, however many. Throws when they cannot be counted. */
export async function countMicrogrids(supabase: SupabaseClient, organizationId: string): Promise<number> {
  const { count, error } = await supabase
    .from("microgrids")
    .select("id, communities!inner(org_id)", { count: "exact", head: true })
    .eq("communities.org_id", organizationId);
  if (error) throw new Error("erpnext: the microgrids could not be counted");
  return count ?? 0;
}

/** The organization's microgrids by name, at most MICROGRIDS_MAX and one more to tell there are more. Throws when they cannot be read. */
export async function readMicrogrids(supabase: SupabaseClient, organizationId: string): Promise<MicrogridLabel[]> {
  const { data, error } = await supabase
    .from("microgrids")
    .select("id, name, communities!inner(org_id)")
    .eq("communities.org_id", organizationId)
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(MICROGRIDS_MAX + 1);
  if (error) throw new Error("erpnext: the microgrids could not be read");
  return ((data ?? []) as unknown as { id: string; name: string | null }[]).map((m) => ({
    id: m.id,
    name: m.name?.trim() || "(unnamed)",
  }));
}
