/**
 * Supabase implementation of `ErpnextRepository` (../repository.ts) on the
 * caller's own client, handed to it by composeErpnext. Nothing here builds a
 * service-role client: that is ./connection-secret.ts alone.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { StoredMapping } from "../mapping";
import type { ErpnextConnectionRecord, ErpnextRepository } from "../repository";
import { outcome } from "./outcome";

export const CONNECTION_COLUMNS = "org_id, base_url, company, api_key, version, verified_at, verified_version";

/** The mapping with its two lists, in one read under the three tables' staff read policies. */
export const MAPPING_COLUMNS =
  "version, receivable_account, income_account, tax_account, energy_item, service_charge_item, line_shape, " +
  "customer_group, territory, customer_contact, " +
  "erpnext_mapping_cost_centers(microgrid_id, cost_center), erpnext_mapping_tier_items(tier, item)";

export type MappingRead = {
  version: number;
  receivable_account: string;
  income_account: string;
  tax_account: string | null;
  energy_item: string;
  service_charge_item: string | null;
  line_shape: StoredMapping["lineShape"];
  customer_group: string | null;
  territory: string | null;
  customer_contact: boolean;
  erpnext_mapping_cost_centers: { microgrid_id: string; cost_center: string }[] | null;
  erpnext_mapping_tier_items: { tier: number; item: string }[] | null;
};

export function storedMapping(row: MappingRead): StoredMapping {
  return {
    version: row.version,
    receivableAccount: row.receivable_account,
    incomeAccount: row.income_account,
    taxAccount: row.tax_account,
    energyItem: row.energy_item,
    serviceChargeItem: row.service_charge_item,
    lineShape: row.line_shape,
    customerGroup: row.customer_group,
    territory: row.territory,
    customerContact: row.customer_contact,
    costCenters: Object.fromEntries((row.erpnext_mapping_cost_centers ?? []).map((c) => [c.microgrid_id, c.cost_center])),
    tierItems: Object.fromEntries((row.erpnext_mapping_tier_items ?? []).map((t) => [t.tier, t.item])),
  };
}

export function createSupabaseErpnextRepository(supabase: SupabaseClient): ErpnextRepository {
  return {
    isPluginEnabled: (organizationId) => isPluginEnabledForOrg(supabase, organizationId, ERPNEXT_PLUGIN_NAME),

    async readConnection(organizationId) {
      // Under the staff read policy: the caller's own organization only.
      const answer = await supabase
        .from("erpnext_connections")
        .select(CONNECTION_COLUMNS)
        .eq("org_id", organizationId)
        .maybeSingle<ErpnextConnectionRecord>();
      return outcome<ErpnextConnectionRecord | null>(answer, { nullable: true });
    },

    async saveConnection(organizationId, values) {
      const answer = await supabase.rpc("fn_erpnext_save_connection", {
        _org_id: organizationId,
        _base_url: values.baseUrl,
        _company: values.company,
        _api_key: values.apiKey,
        // Left out of the call, not sent as null, when the person typed no
        // new secret: the function's default keeps the saved one.
        ...(values.apiSecret === null ? {} : { _api_secret: values.apiSecret }),
      });
      const saved = outcome<ErpnextConnectionRecord>(answer);
      if (saved.error) return saved;
      const { org_id, base_url, company, api_key, version, verified_at, verified_version } = saved.data;
      return { data: { org_id, base_url, company, api_key, version, verified_at, verified_version }, error: null };
    },

    async readMapping(organizationId) {
      // Under the staff read policies: the caller's own organization only.
      const answer = await supabase
        .from("erpnext_mappings")
        .select(MAPPING_COLUMNS)
        .eq("org_id", organizationId)
        .maybeSingle<MappingRead>();
      const read = outcome<MappingRead | null>(answer, { nullable: true });
      if (read.error) return read;
      return { data: read.data ? storedMapping(read.data) : null, error: null };
    },

    async saveMapping(organizationId, values) {
      const answer = await supabase.rpc("fn_erpnext_save_mapping", {
        _org_id: organizationId,
        _receivable_account: values.receivableAccount,
        _income_account: values.incomeAccount,
        _tax_account: values.taxAccount,
        _energy_item: values.energyItem,
        _service_charge_item: values.serviceChargeItem,
        _line_shape: values.lineShape,
        _customer_group: values.customerGroup,
        _territory: values.territory,
        _customer_contact: values.customerContact,
        _cost_centers: values.costCenters.map((c) => ({ microgrid_id: c.microgridId, cost_center: c.costCenter })),
        _tier_items: values.tierItems.map((t) => ({ tier: t.tier, item: t.item })),
      });
      const saved = outcome<{ version: number }>(answer);
      if (saved.error) return saved;
      return { data: { version: saved.data.version }, error: null };
    },
  };
}
