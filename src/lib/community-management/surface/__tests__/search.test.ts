/**
 * Community management's searches (#415): "@" communities and microgrids,
 * "#" tenants, each read through the person's own client, filtered to the
 * request's organization, matched on the name with the query escaped, in a
 * fixed order and at most SEARCH_LIMIT; each hit leads to a released page
 * whose segments name the hit's own records.
 */
import { describe, expect, it } from "vitest";
import { tableClient } from "@/lib/gui/host/server/__tests__/host-fakes";
import { SEARCH_LIMIT } from "@/lib/search/contains";
import { pageOf, searchRequest } from "@/lib/search/__tests__/search-fakes";
import { COMMUNITY_MANAGEMENT_SURFACE } from "../../surface";
import { findCommunities, findMicrogrids, findTenants } from "../search";

const ORG = "e7150000-0000-4000-8000-000000000001";
const COMMUNITY = "e7150000-0000-4000-8000-0000000000c1";
const MG = "e7150000-0000-4000-8000-0000000000a1";
const TENANT = "e7150000-0000-4000-8000-0000000000d1";

const ordered = (column: string) => [
  ["order", [column, { ascending: true }]],
  ["order", ["id", { ascending: true }]],
  ["limit", [SEARCH_LIMIT]],
];

describe("community management's search contribution", () => {
  it("declares @ communities and microgrids and # tenants", () => {
    expect(COMMUNITY_MANAGEMENT_SURFACE.search?.map((s) => [s.prefix, s.entity, s.find])).toEqual([
      ["@", "community", findCommunities],
      ["@", "microgrid", findMicrogrids],
      ["#", "tenant", findTenants],
    ]);
  });
});

describe("findCommunities", () => {
  it("reads the organization's communities by name, with the query escaped, and leads to each one's page", async () => {
    const { client, calls } = tableClient({ communities: { data: [{ id: COMMUNITY, name: "North 50%" }] } });
    const hits = await findCommunities(searchRequest(client, ORG), "50%");
    expect(calls).toEqual([
      {
        table: "communities",
        ops: [["select", ["id, name"]], ["eq", ["org_id", ORG]], ["regexIMatch", ["name", "50%"]], ...ordered("name")],
      },
    ]);
    expect(hits).toEqual([{ kind: "community", id: COMMUNITY, label: "North 50%", href: `/communities/${COMMUNITY}` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "community-management", kinds: { community: COMMUNITY } });
  });

  it("throws a fixed message when the read fails, and skips a row without a name", async () => {
    const failing = tableClient({ communities: { data: null, error: { message: "permission denied" } } }).client;
    await expect(findCommunities(searchRequest(failing, ORG), "no")).rejects.toThrow(/^communities could not be searched$/);
    const odd = tableClient({ communities: { data: [{ id: COMMUNITY, name: null }] } }).client;
    expect(await findCommunities(searchRequest(odd, ORG), "no")).toEqual([]);
  });
});

describe("findMicrogrids", () => {
  it("reads only id and name of the organization's microgrids, labels each with its community, and leads to a page of this plugin's", async () => {
    const { client, calls } = tableClient({
      microgrids: { data: [{ id: MG, name: "Site_1", communities: { name: "North", org_id: ORG } }] },
    });
    const hits = await findMicrogrids(searchRequest(client, ORG), "site_");
    expect(calls).toEqual([
      {
        table: "microgrids",
        ops: [
          ["select", ["id, name, communities!inner(name, org_id)"]],
          ["eq", ["communities.org_id", ORG]],
          ["regexIMatch", ["name", "site_"]],
          ...ordered("name"),
        ],
      },
    ]);
    expect(hits).toEqual([{ kind: "microgrid", id: MG, label: "Site_1 · North", href: `/microgrids/${MG}/setup/tenants` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "community-management", kinds: { microgrid: MG } });
  });

  it("sends a * escaped, so the database matches it as itself", async () => {
    const { client, calls } = tableClient({ microgrids: { data: [] } });
    await findMicrogrids(searchRequest(client, ORG), "a*b");
    expect(calls[0].ops[2]).toEqual(["regexIMatch", ["name", "a\\*b"]]);
  });
});

describe("findTenants", () => {
  it("reads the organization's tenants by display name only, labels each with its microgrid, and leads to the tenant's page", async () => {
    const { client, calls } = tableClient({
      tenants: { data: [{ id: TENANT, display_name: "Arthur", microgrid_id: MG, microgrids: { name: "Site 1", communities: { org_id: ORG } } }] },
    });
    const hits = await findTenants(searchRequest(client, ORG), "ART");
    expect(calls).toEqual([
      {
        table: "tenants",
        ops: [
          ["select", ["id, display_name, microgrid_id, microgrids!inner(name, communities!inner(org_id))"]],
          ["eq", ["microgrids.communities.org_id", ORG]],
          ["regexIMatch", ["display_name", "ART"]],
          ...ordered("display_name"),
        ],
      },
    ]);
    expect(hits).toEqual([{ kind: "tenant", id: TENANT, label: "Arthur · Site 1", href: `/microgrids/${MG}/setup/tenants/${TENANT}` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "community-management", kinds: { microgrid: MG, tenant: TENANT } });
  });
});
