/**
 * The reads behind community management's customer-account contract
 * (../customer-accounts.ts, RFC #494 § 3.2).
 *
 * The reader is bound to one organization and one client. It is made for a
 * scheduled job's scope, whose client is the job route's service client and
 * so reads past row-level security: the read is therefore filtered to the
 * organization by id, walking its communities and their microgrids, and a
 * tenant of another organization is never returned, whatever id is asked
 * for.
 *
 * It selects only the columns the contract carries. Without `withContact`
 * the email address and phone number are not read at all, so they cannot
 * reach a recorder that was not given them.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  toCustomerAccount,
  type CustomerAccount,
  type CustomerAccountReader,
  type CustomerAccountSource,
} from "../customer-accounts";

export const CUSTOMER_ACCOUNT_MAX = 500;

const BASE_COLUMNS = "id, microgrid_id, display_name, customer_type, tax_id";
const CONTACT_COLUMNS = `${BASE_COLUMNS}, primary_email, primary_phone`;

export function createCustomerAccountReader(options: {
  client: SupabaseClient;
  organizationId: string;
}): CustomerAccountReader {
  const { client, organizationId } = options;

  async function organizationMicrogrids(): Promise<string[]> {
    const communities = await client.from("communities").select("id").eq("org_id", organizationId);
    if (communities.error) throw new Error(`customer accounts: communities: ${communities.error.message}`);
    const communityIds = ((communities.data ?? []) as { id: string }[]).map((c) => c.id);
    if (communityIds.length === 0) return [];
    const microgrids = await client.from("microgrids").select("id").in("community_id", communityIds);
    if (microgrids.error) throw new Error(`customer accounts: microgrids: ${microgrids.error.message}`);
    return ((microgrids.data ?? []) as { id: string }[]).map((m) => m.id);
  }

  return {
    async get(tenantIds, { withContact = false } = {}): Promise<CustomerAccount[]> {
      if (tenantIds.length === 0) return [];
      const microgridIds = await organizationMicrogrids();
      if (microgridIds.length === 0) return [];
      const { data, error } = await client
        .from("tenants")
        .select(withContact ? CONTACT_COLUMNS : BASE_COLUMNS)
        .in("id", [...tenantIds].slice(0, CUSTOMER_ACCOUNT_MAX))
        .in("microgrid_id", microgridIds)
        .order("id", { ascending: true });
      if (error) throw new Error(`customer accounts: tenants: ${error.message}`);
      return ((data ?? []) as unknown as CustomerAccountSource[]).map((row) => toCustomerAccount(row, withContact));
    },
  };
}
