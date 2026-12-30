/**
 * The reads behind community management's customer-account contract
 * (../customer-accounts.ts, RFC #494 § 3.2).
 *
 * The reader is bound to one organization and one client. It is made for the
 * erpnext-sync job's scope, whose client is the job route's service client
 * and so reads past row-level security, and for a person's organization
 * scope, whose client is the person's own. In both the read is filtered to
 * the organization by id, so a tenant of another organization is never
 * returned, whatever id is asked for; with a person's own client row-level
 * security holds beside that filter. If the reader is provided anywhere
 * else, revisit this.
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

// The organization is a filter on the tenant's own joins, inward to its
// microgrid and that microgrid's community, so no list of communities or
// microgrids is read first: the database API would cut such a list off at
// its row limit (`max_rows` in supabase/config.toml) without saying so.
const SCOPE = "microgrids!inner ( communities!inner ( org_id ) )";
const BASE_COLUMNS = `id, microgrid_id, display_name, customer_type, tax_id, ${SCOPE}`;
const CONTACT_COLUMNS = `id, microgrid_id, display_name, customer_type, tax_id, primary_email, primary_phone, ${SCOPE}`;

type Joined<T> = T | T[] | null;
type ScopedRow = CustomerAccountSource & {
  microgrids: Joined<{ communities: Joined<{ org_id: string }> }>;
};

/** PostgREST returns a to-one join as an object or a one-element array. */
function one<T>(value: Joined<T> | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function createCustomerAccountReader(options: {
  client: SupabaseClient;
  organizationId: string;
}): CustomerAccountReader {
  const { client, organizationId } = options;

  return {
    async get(tenantIds, { withContact = false } = {}): Promise<CustomerAccount[]> {
      if (tenantIds.length === 0) return [];
      const { data, error } = await client
        .from("tenants")
        .select(withContact ? CONTACT_COLUMNS : BASE_COLUMNS)
        .in("id", [...tenantIds].slice(0, CUSTOMER_ACCOUNT_MAX))
        .eq("microgrids.communities.org_id", organizationId)
        .order("id", { ascending: true });
      if (error) throw new Error(`customer accounts: tenants: ${error.message}`);
      return ((data ?? []) as unknown as ScopedRow[]).map((row) => {
        // The inner joins and their filter already hold this. It is checked
        // again, as the issued-invoice reader checks it, so a tenant is never
        // returned on the join's word alone if the filter is ever moved.
        if (one(one(row.microgrids)?.communities)?.org_id !== organizationId) {
          throw new Error(`customer accounts: tenant ${row.id} is outside the organization`);
        }
        return toCustomerAccount(row, withContact);
      });
    },
  };
}
