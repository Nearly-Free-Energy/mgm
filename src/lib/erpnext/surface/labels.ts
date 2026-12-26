/**
 * The labels the ERPNext pages show beside their own rows: a tenant's name
 * and microgrid, a bill's invoice number, issue date and tenant, and the
 * organization's microgrids. Each is read through its owner's contract
 * (RFC #494 § 3.2), which the composers hand on (`ErpnextPageContracts`,
 * ../compose.ts): billing's issued invoices and community management's
 * customer accounts and organization microgrids, each bound to the page's
 * organization and the person's own client, filtering to the organization
 * in its query and checking it again. The pages name no table of theirs
 * (src/lib/erpnext/__tests__/import-boundary.test.ts).
 */
import type { ErpnextPageContracts } from "../compose";
import { MAPPING_COST_CENTERS_MAX } from "../schemas";

export type TenantLabel = { name: string; microgridId: string };
export type BillLabel = { invoiceNumber: string | null; issueDate: string | null; tenantId: string };
export type MicrogridLabel = { id: string; name: string };

/** These tenants of the organization, by id; one not the organization's is left out. Throws when they cannot be read. */
export async function readTenantLabels(
  contracts: Pick<ErpnextPageContracts, "customerAccounts">,
  tenantIds: readonly string[]
): Promise<Map<string, TenantLabel>> {
  const ids = [...new Set(tenantIds)];
  if (!ids.length) return new Map();
  const accounts = await contracts.customerAccounts.get(ids);
  return new Map(accounts.map((a) => [a.tenantId, { name: a.name.trim() || "(unnamed)", microgridId: a.microgridId }]));
}

/**
 * These bills of the organization, by id; one not the organization's, or
 * not of a closed period (no posting names one), is left out. Throws when
 * they cannot be read.
 */
export async function readBillLabels(
  contracts: Pick<ErpnextPageContracts, "issuedInvoices">,
  billIds: readonly string[]
): Promise<Map<string, BillLabel>> {
  const ids = [...new Set(billIds)];
  if (!ids.length) return new Map();
  const invoices = await contracts.issuedInvoices.get(ids);
  return new Map(invoices.map((i) => [i.id, { invoiceNumber: i.number, issueDate: i.issueDate, tenantId: i.tenantId }]));
}

/** How many microgrids the organization has, however many. Throws when they cannot be counted. */
export async function countMicrogrids(contracts: Pick<ErpnextPageContracts, "organizationMicrogrids">): Promise<number> {
  return (await contracts.organizationMicrogrids.list({ limit: 1 })).total;
}

/**
 * The organization's microgrids by name, at most MAPPING_COST_CENTERS_MAX
 * (fn_erpnext_save_mapping takes no more cost centres) and one more to tell
 * there are more. Throws when they cannot be read.
 */
export async function readMicrogrids(contracts: Pick<ErpnextPageContracts, "organizationMicrogrids">): Promise<MicrogridLabel[]> {
  return (await contracts.organizationMicrogrids.list({ limit: MAPPING_COST_CENTERS_MAX + 1 })).microgrids;
}
