/**
 * Supabase implementation of `ErpnextRepository` (../repository.ts) on the
 * caller's own client, handed to it by composeErpnext. Nothing here builds a
 * service-role client: that is ./connection-secret.ts alone.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ERPNEXT_PLUGIN_NAME } from "@/lib/plugins/bundled";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type { ErpnextConnectionRecord, ErpnextRepository } from "../repository";
import { outcome } from "./outcome";

export const CONNECTION_COLUMNS = "org_id, base_url, company, api_key, version, verified_at, verified_version";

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
  };
}
