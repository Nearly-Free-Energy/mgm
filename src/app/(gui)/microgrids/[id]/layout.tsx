import { notFound } from "next/navigation";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { createClient } from "@/lib/supabase/server";
import type { MicrogridPublic } from "@/lib/types/microgrid-columns";
import { MICROGRID_PUBLIC_COLUMNS } from "@/lib/types/microgrid-columns";
import { TabNav } from "./tab-nav";
import { LocaleProvider } from "@/components/format/locale-context";
import { EditEntityButton } from "@/components/forms/EditEntityButton";
import { TimezoneNudge } from "@/components/forms/TimezoneNudge";
import { Timezone } from "@/components/format/timezone";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import { SITE_CHECKS_PLUGIN_NAME } from "@/lib/plugins/bundled";

// HierarchyNav is NOT placed here — a leaf page that wants an in-page path
// calls getHierarchyLevels() with its own scope depth, so at most ONE
// appears per route. The edge detail page draws none: its heading names the
// edge (#238).

export default async function MicrogridLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  // Before any read: a nested layout renders alongside the page on a
  // client-side navigation, so the page's own call is not enough (mgm#209).
  await keepTenantOnlyToTenantPages();
  const { id } = await params;
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("microgrids")
    .select(MICROGRID_PUBLIC_COLUMNS)
    .eq("id", id)
    .single();

  // Missing, or hidden by RLS. On a full page load the not-found page comes
  // with HTTP 200, not 404, because (gui)/loading.tsx and
  // microgrids/loading.tsx wrap this layout; if both go, it is a 404 again.
  if (error || !data) {
    notFound();
  }

  const microgrid = data as MicrogridPublic;

  // The Site checks tab shows while the plugin is on for the microgrid's
  // organization (RFC #525). A state that cannot be read hides the tab; the
  // pages themselves still load, since reads ask no gate.
  const siteChecks = await siteChecksOn(supabase, microgrid.community_id);

  // Build location label from structured columns (location TEXT was dropped in AB)
  const locationParts = [microgrid.address_city, microgrid.address_country].filter(Boolean);
  const locationLabel = locationParts.length > 0 ? locationParts.join(", ") : null;

  return (
    <LocaleProvider currency={microgrid.currency}>
      <div>
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-foreground">
              {microgrid.name}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {locationLabel && <>{locationLabel} · </>}
              {/* Current billing zone, always visible + settable via Edit
                  (#357: make the zone visible instead of silently UTC). */}
              <Timezone iana={microgrid.timezone} />
            </p>
          </div>
          <div className="flex items-center gap-2">
            <EditEntityButton entity="microgrid" initialValues={microgrid} />
          </div>
        </div>
        <TimezoneNudge microgrid={microgrid} />
        <TabNav microgridId={id} siteChecks={siteChecks} />
        <div className="mt-6">{children}</div>
      </div>
    </LocaleProvider>
  );
}

async function siteChecksOn(
  supabase: Awaited<ReturnType<typeof createClient>>,
  communityId: string,
): Promise<boolean> {
  try {
    const { data } = await supabase.from("communities").select("org_id").eq("id", communityId).maybeSingle<{ org_id: string }>();
    return data ? await isPluginEnabledForOrg(supabase, data.org_id, SITE_CHECKS_PLUGIN_NAME) : false;
  } catch {
    return false;
  }
}
