/**
 * organization-microgrids.ts — community management's contract for a plugin
 * that keeps something per microgrid of an organization and must list them
 * (RFC #494 § 3.2; the ERPNext mapping's cost centres, § 7).
 *
 * An organization microgrid is a microgrid's id and name and nothing else:
 * no address, no EMS settings, no currency, so a reader of this contract
 * learns which microgrids the organization has and what they are called. It
 * names no table, so a plugin that lists the microgrids reads this and
 * nothing else of community management's.
 *
 * This module is pure: it maps rows it is given. The reads are in
 * ./infrastructure/organization-microgrid-reader.ts.
 */

export type OrganizationMicrogrid = {
  /** The microgrid's id: stable, and the key a plugin keeps its own record under. */
  id: string;
  /** The microgrid's name, trimmed; "(unnamed)" when it has none. */
  name: string;
};

export type OrganizationMicrogridSource = { id: string; name: string | null };

export function toOrganizationMicrogrid(source: OrganizationMicrogridSource): OrganizationMicrogrid {
  return { id: source.id, name: source.name?.trim() || "(unnamed)" };
}

export type OrganizationMicrogridPage = {
  /** The first `limit` microgrids of the organization, by name and then id. */
  microgrids: OrganizationMicrogrid[];
  /** How many microgrids the organization has, however many were listed. */
  total: number;
};

export interface OrganizationMicrogridReader {
  /**
   * The organization's microgrids by name and then id, at most `limit`
   * (1 to ORGANIZATION_MICROGRIDS_MAX), with how many it has in all.
   */
  list(options: { limit: number }): Promise<OrganizationMicrogridPage>;
}
