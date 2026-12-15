/**
 * The read behind community management's organization-microgrids contract
 * (../organization-microgrids.ts).
 *
 * The reader is bound to one organization and one client. It is made for a
 * person's organization scope, whose client is their own, so row-level
 * security holds; a super admin's shows every organization, so the read is
 * filtered to the organization by id all the same, and a microgrid of
 * another organization is never returned, whatever the client may read.
 *
 * It is one query on `microgrids`, joined inward to its community with the
 * organization as a filter on that join, so no list of communities is read
 * first (the database API would cut such a list off at its row limit,
 * `max_rows` in supabase/config.toml, without saying so). The same query
 * counts the organization's microgrids exactly, under the same filter. It
 * selects the id and name only (no-microgrid-star-select.test.ts).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  toOrganizationMicrogrid,
  type OrganizationMicrogridReader,
  type OrganizationMicrogridSource,
} from "../organization-microgrids";

/** The most a page lists: the database API's row limit (`max_rows` in supabase/config.toml); if that changes, revisit. */
export const ORGANIZATION_MICROGRIDS_MAX = 1000;

type Joined<T> = T | T[] | null;
type ScopedRow = OrganizationMicrogridSource & { communities: Joined<{ org_id: string }> };

/** PostgREST returns a to-one join as an object or a one-element array. */
function one<T>(value: Joined<T> | undefined): T | null {
  if (value == null) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export function createOrganizationMicrogridReader(options: {
  client: SupabaseClient;
  organizationId: string;
}): OrganizationMicrogridReader {
  const { client, organizationId } = options;

  return {
    async list({ limit }) {
      const bounded = Math.max(1, Math.min(ORGANIZATION_MICROGRIDS_MAX, Math.trunc(limit) || 1));
      const { data, error, count } = await client
        .from("microgrids")
        .select("id, name, communities!inner ( org_id )", { count: "exact" })
        .eq("communities.org_id", organizationId)
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        .limit(bounded);
      if (error) throw new Error(`organization microgrids: ${error.message}`);
      const microgrids = ((data ?? []) as unknown as ScopedRow[]).map((row) => {
        // The inner join and its filter already hold this. It is checked
        // again, as the customer-account reader checks it, so a microgrid is
        // never returned on the join's word alone if the filter is ever moved.
        if (one(row.communities)?.org_id !== organizationId) {
          throw new Error(`organization microgrids: microgrid ${row.id} is outside the organization`);
        }
        return toOrganizationMicrogrid(row);
      });
      if (count == null) throw new Error("organization microgrids: the count did not come back");
      return { microgrids, total: count };
    },
  };
}
