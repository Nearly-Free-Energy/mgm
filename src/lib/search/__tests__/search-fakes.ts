/**
 * What the contributed searches' tests share (#415): a SurfaceRequest on a
 * fake client, and what the host makes of a hit's href.
 */
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createFmt } from "@/lib/gui/fmt";
import { managerOf } from "@/lib/gui/host/server/__tests__/host-fakes";
import { isPageHref } from "@/lib/gui/host/server/hrefs";
import type { SurfaceRequest } from "@/lib/gui/surface";
import { matchCatalogPage } from "@/lib/plugins/bundled";

export const fmt = createFmt({ locale: "en-GB" });

export const searchRequest = (client: SupabaseClient, organizationId: string): SurfaceRequest =>
  ({
    supabase: client,
    user: { id: "e7150000-0000-4000-8fff-000000000001" } as User,
    roles: [managerOf(organizationId)],
    organizationId,
    params: {},
    search: new URLSearchParams(),
    locale: "en-GB",
    now: new Date("2026-12-02T09:00:00Z"),
    fmt,
  }) as unknown as SurfaceRequest;

/**
 * The page a hit leads to as the host sees it: whether it is a released page
 * (the host drops a hit that is not, ../../gui/host/server/search.ts), the
 * plugin that owns it, and the record each path segment names, by its kind.
 */
export function pageOf(href: string) {
  const match = matchCatalogPage(href);
  const kinds = match ? Object.fromEntries(Object.entries(match.values).map(([name, value]) => [match.page.params[name], value])) : null;
  return { released: isPageHref(href), owner: match?.plugin.name ?? null, kinds };
}
