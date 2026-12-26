/**
 * Metering's searches (#415): "#" edges and devices, each read through the
 * person's own client, filtered to the request's organization, matched on
 * the name with the query escaped, in a fixed order and at most
 * SEARCH_LIMIT. An edge leads to its page; a device, which has no page, to
 * its edge's.
 */
import { describe, expect, it } from "vitest";
import { tableClient } from "@/lib/gui/host/server/__tests__/host-fakes";
import { SEARCH_LIMIT } from "@/lib/search/contains";
import { pageOf, searchRequest } from "@/lib/search/__tests__/search-fakes";
import { METERING_SURFACE } from "../../surface";
import { findDevices, findEdges } from "../search";

const ORG = "e7150000-0000-4000-8000-000000000001";
const MG = "e7150000-0000-4000-8000-0000000000a1";
const EDGE = "e7150000-0000-4000-8000-0000000000e1";
const DEVICE = "e7150000-0000-4000-8000-0000000000f1";

const ordered = [
  ["order", ["name", { ascending: true }]],
  ["order", ["id", { ascending: true }]],
  ["limit", [SEARCH_LIMIT]],
];

describe("metering's search contribution", () => {
  it("declares # edges and devices", () => {
    expect(METERING_SURFACE.search?.map((s) => [s.prefix, s.entity, s.find])).toEqual([
      ["#", "edge", findEdges],
      ["#", "device", findDevices],
    ]);
  });
});

describe("findEdges", () => {
  it("reads the organization's edges by name, with the query escaped, labels each with its microgrid, and leads to its page", async () => {
    const { client, calls } = tableClient({
      edges: { data: [{ id: EDGE, name: "pi\\2", microgrid_id: MG, microgrids: { name: "Site 1", communities: { org_id: ORG } } }] },
    });
    const hits = await findEdges(searchRequest(client, ORG), "pi\\");
    expect(calls).toEqual([
      {
        table: "edges",
        ops: [
          ["select", ["id, name, microgrid_id, microgrids!inner(name, communities!inner(org_id))"]],
          ["eq", ["microgrids.communities.org_id", ORG]],
          ["regexIMatch", ["name", "pi\\\\"]],
          ...ordered,
        ],
      },
    ]);
    expect(hits).toEqual([{ kind: "edge", id: EDGE, label: "pi\\2 · Site 1", href: `/microgrids/${MG}/setup/edges/${EDGE}` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "metering", kinds: { microgrid: MG, edge: EDGE } });
  });

  it("throws a fixed message when the read fails", async () => {
    const { client } = tableClient({ edges: { data: null, error: { message: "permission denied for table edges" } } });
    await expect(findEdges(searchRequest(client, ORG), "pi")).rejects.toThrow(/^edges could not be searched$/);
  });
});

describe("findDevices", () => {
  it("reads the organization's devices by name, with the query escaped, labels each with its edge, and leads to the edge's page", async () => {
    const { client, calls } = tableClient({
      devices: {
        data: [{ id: DEVICE, name: "meter_11", edges: { id: EDGE, name: "pi2", microgrid_id: MG, microgrids: { communities: { org_id: ORG } } } }],
      },
    });
    const hits = await findDevices(searchRequest(client, ORG), "meter_");
    expect(calls).toEqual([
      {
        table: "devices",
        ops: [
          ["select", ["id, name, edges!inner(id, name, microgrid_id, microgrids!inner(communities!inner(org_id)))"]],
          ["eq", ["edges.microgrids.communities.org_id", ORG]],
          ["regexIMatch", ["name", "meter_"]],
          ...ordered,
        ],
      },
    ]);
    expect(hits).toEqual([{ kind: "device", id: DEVICE, label: "meter_11 · pi2", href: `/microgrids/${MG}/setup/edges/${EDGE}` }]);
    expect(pageOf(hits[0].href)).toEqual({ released: true, owner: "metering", kinds: { microgrid: MG, edge: EDGE } });
  });

  it("leaves out a device whose edge did not come back", async () => {
    const { client } = tableClient({ devices: { data: [{ id: DEVICE, name: "meter", edges: null }] } });
    expect(await findDevices(searchRequest(client, ORG), "meter")).toEqual([]);
  });
});
