import "server-only";

/**
 * Community management's searches (#415): "@" finds the organization's
 * communities and microgrids by name, "#" its tenants by display name.
 *
 * Each reads through the person's own client (row-level security) and is
 * filtered to the request's organization explicitly, since a super admin's
 * row-level security shows every organization. The match and its escaping
 * are ../../search/contains.ts. A read that fails throws a fixed message,
 * so the host leaves this search out and logs only its plugin.
 */
import type { EntityHit } from "@/lib/gui/contract";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { microgridHref } from "@/lib/microgrid-links";
import { SEARCH_LIMIT, containsPattern, labelOf, one, recheck, rowsOf, text } from "@/lib/search/contains";

/** The organization's communities whose name contains `q`, each leading to its page. */
export async function findCommunities(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("communities")
    .select("id, name")
    .eq("org_id", req.organizationId)
    .ilike("name", containsPattern(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return recheck(rowsOf(read, "communities"), q, (r) => text(r.name) ?? "").flatMap((r) => {
    const [id, name] = [text(r.id), text(r.name)];
    return id && name ? [{ kind: "community" as const, id, label: name, href: `/communities/${id}` as const }] : [];
  });
}

/**
 * The organization's microgrids whose name contains `q`, labelled with their
 * community, each leading where a link to a microgrid lands (microgridHref).
 * The select names only `id` and `name`, both in MICROGRID_PUBLIC_COLUMNS
 * (src/lib/types/microgrid-columns.ts); if either leaves it, revisit.
 */
export async function findMicrogrids(req: SurfaceRequest, q: string): Promise<EntityHit[]> {
  const read = await req.supabase
    .from("microgrids")
    .select("id, name, communities!inner(name, org_id)")
    .eq("communities.org_id", req.organizationId)
    .ilike("name", containsPattern(q))
    .order("name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return recheck(rowsOf(read, "microgrids"), q, (r) => text(r.name) ?? "").flatMap((r) => {
    const [id, name] = [text(r.id), text(r.name)];
    if (!id || !name) return [];
    return [{ kind: "microgrid" as const, id, label: labelOf(name, text(one(r.communities)?.name)), href: microgridHref(id) as `/${string}` }];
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
    .ilike("display_name", containsPattern(q))
    .order("display_name", { ascending: true })
    .order("id", { ascending: true })
    .limit(SEARCH_LIMIT);
  return recheck(rowsOf(read, "tenants"), q, (r) => text(r.display_name) ?? "").flatMap((r) => {
    const [id, name, microgridId] = [text(r.id), text(r.display_name), text(r.microgrid_id)];
    if (!id || !name || !microgridId) return [];
    const href = `/microgrids/${microgridId}/setup/tenants/${id}` as const;
    return [{ kind: "tenant" as const, id, label: labelOf(name, text(one(r.microgrids)?.name)), href }];
  });
}
