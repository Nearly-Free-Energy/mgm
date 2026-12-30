/**
 * The ERPNext capability's only reach for the service role
 * (`ErpnextServiceStore`, ../repository.ts): decrypting the connection's
 * API secret and recording a connection test's result. Both functions are
 * granted to service_role alone (20261214100000, 20261214110000), because
 * the first decrypts and the second has no auth.uid() to trust.
 *
 * Its caller authorizes first, and nothing here does: the store is made by
 * composeErpnext after `authorizeOrganization` (a getUser()-backed check)
 * and the plugin gate, and the capability calls it only after reading the
 * connection with the person's own client under the staff read policy, and
 * passes the version, address and key it read, so a secret saved for
 * another address meanwhile is never returned (the function answers NULL).
 * The service client is built on the first call, never when the store is
 * made. Do not reorder this; a new caller of this module needs the same
 * order, as getEmsSecretForMicrogrid's do (src/lib/openems/config.ts).
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/service";
import type { ErpnextConnectionRecord, ErpnextServiceStore } from "../repository";
import { outcome } from "./outcome";

export function createServiceRoleErpnextStore(): ErpnextServiceStore {
  let service: SupabaseClient | null = null;
  const client = () => (service ??= createServiceClient());
  return {
    async readSecret(organizationId, connection) {
      const answer = await client().rpc("fn_erpnext_connection_secret", {
        _org_id: organizationId,
        _version: connection.version,
        _base_url: connection.base_url,
        _api_key: connection.api_key,
      });
      return outcome<string | null>(answer, { nullable: true });
    },

    async recordVerification(organizationId, version, ok, actorUserId) {
      const answer = await client().rpc("fn_erpnext_connection_verified", {
        _org_id: organizationId,
        _version: version,
        _ok: ok,
        _actor: actorUserId,
      });
      const recorded = outcome<ErpnextConnectionRecord>(answer);
      if (recorded.error) return recorded;
      const { org_id, base_url, company, api_key, verified_at, verified_version } = recorded.data;
      return {
        data: { org_id, base_url, company, api_key, version: recorded.data.version, verified_at, verified_version },
        error: null,
      };
    },
  };
}
