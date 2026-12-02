import "server-only";

/**
 * Metering's searches (#415): "#" finds the organization's edges and devices
 * by name. An edge leads to its page under the microgrid's setup. A device
 * has no page of its own, so it leads to its edge's page, which lists it.
 *
 * Each reads through the person's own client (row-level security) and is
 * filtered to the request's organization explicitly, since a super admin's
 * row-level security shows every organization. The embedded microgrid is
 * read for its name only (in MICROGRID_PUBLIC_COLUMNS,
 * src/lib/types/microgrid-columns.ts; if it leaves that projection, revisit).
 * The match and its escaping are ../../search/contains.ts. A read that
 * fails throws a fixed message, which names no record, so it is safe for
 * the host to log; if the host ever passes a search's error to the person,
 * revisit what it says.
 */
import type { EntityHit } from "@/lib/gui/contract";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { SEARCH_LIMIT, containsRegex, labelOf, one, rowsOf, text } from "@/lib/search/contains";

const edgeHref = (microgridId: string, edgeId: string) => `/microgrids/${microgridId}/setup/edges/${edgeId}` as const;

/** The organization's edges whose name contains `q`, labelled with their microgrid. */
export async function findEdges(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("edges")
    .select("id, name, microgrid_id, microgrids!inner(name, communities!inner(org_id))")
    .eq("microgrids.communities.org_id", req.organizationId)
    .regexIMatch("name", containsRegex(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return rowsOf(read, "edges").flatMap((r) => {
    const [id, name, microgridId] = [text(r.id), text(r.name), text(r.microgrid_id)];
    if (!id || !name || !microgridId) return [];
    return [{ kind: "edge" as const, id, label: labelOf(name, text(one(r.microgrids)?.name)), href: edgeHref(microgridId, id) }];
  });
}

/** The organization's devices whose name contains `q`, labelled with their edge. */
export async function findDevices(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("devices")
    .select("id, name, edges!inner(id, name, microgrid_id, microgrids!inner(communities!inner(org_id)))")
    .eq("edges.microgrids.communities.org_id", req.organizationId)
    .regexIMatch("name", containsRegex(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return rowsOf(read, "devices").flatMap((r) => {
    const edge = one(r.edges);
    const [id, name, edgeId, microgridId] = [text(r.id), text(r.name), text(edge?.id), text(edge?.microgrid_id)];
    if (!id || !name || !edgeId || !microgridId) return [];
    return [{ kind: "device" as const, id, label: labelOf(name, text(edge?.name)), href: edgeHref(microgridId, edgeId) }];
  });
}
