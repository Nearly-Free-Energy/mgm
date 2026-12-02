import "server-only";

/**
 * Community management's searches (#415): "@" finds the organization's
 * communities and microgrids by name, "#" its tenants by display name.
 *
 * Each reads through the person's own client (row-level security) and is
 * filtered to the request's organization explicitly, since a super admin's
 * row-level security shows every organization. The match and its escaping
 * are ../../search/contains.ts. A read that fails throws a fixed message,
 * which names no record, so it is safe for the host to log; if the host
 * ever passes a search's error to the person, revisit what it says.
 */
import type { EntityHit } from "@/lib/gui/contract";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { SEARCH_LIMIT, containsRegex, labelOf, one, rowsOf, text } from "@/lib/search/contains";

/** The organization's communities whose name contains `q`, each leading to its page. */
export async function findCommunities(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("communities")
    .select("id, name")
    .eq("org_id", req.organizationId)
    .regexIMatch("name", containsRegex(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return rowsOf(read, "communities").flatMap((r) => {
    const [id, name] = [text(r.id), text(r.name)];
    return id && name ? [{ kind: "community" as const, id, label: name, href: `/communities/${id}` as const }] : [];
  });
}

/**
 * The organization's microgrids whose name contains `q`, labelled with their
 * community, each leading to its Tenants setup tab. Not to where other links
 * to a microgrid land (microgridHref, its Operations day): that page is
 * metering's (src/lib/plugins/bundled.ts), and the host checks only this
 * plugin's gate before this search runs, so with metering off the hit would
 * lead to a page that is not served. If the host comes to check the gate of
 * the page a hit leads to, link to microgridHref instead.
 * The select names only `id` and `name`, both in MICROGRID_PUBLIC_COLUMNS
 * (src/lib/types/microgrid-columns.ts); if either leaves it, revisit.
 */
export async function findMicrogrids(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("microgrids")
    .select("id, name, communities!inner(name, org_id)")
    .eq("communities.org_id", req.organizationId)
    .regexIMatch("name", containsRegex(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return rowsOf(read, "microgrids").flatMap((r) => {
    const [id, name] = [text(r.id), text(r.name)];
    if (!id || !name) return [];
    return [{ kind: "microgrid" as const, id, label: labelOf(name, text(one(r.communities)?.name)), href: `/microgrids/${id}/setup/tenants` as const }];
  });
}

/**
 * The organization's tenants whose display name contains `q`, labelled with
 * their microgrid, each leading to the tenant's page under the microgrid's
 * setup. Only the display name is matched and shown: a tenant's phone,
 * address and email are not searched.
 */
export async function findTenants(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("tenants")
    .select("id, display_name, microgrid_id, microgrids!inner(name, communities!inner(org_id))")
    .eq("microgrids.communities.org_id", req.organizationId)
    .regexIMatch("display_name", containsRegex(q))
    .order("display_name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return rowsOf(read, "tenants").flatMap((r) => {
    const [id, name, microgridId] = [text(r.id), text(r.display_name), text(r.microgrid_id)];
    if (!id || !name || !microgridId) return [];
    const href = `/microgrids/${microgridId}/setup/tenants/${id}` as const;
    return [{ kind: "tenant" as const, id, label: labelOf(name, text(one(r.microgrids)?.name)), href }];
  });
}
