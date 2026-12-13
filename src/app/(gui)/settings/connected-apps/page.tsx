import { createClient } from "@/lib/supabase/server";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { listConnectedApps, type ConnectedApp } from "@/lib/auth/connected-apps";
import { ConnectedAppsList } from "@/components/connected-apps/ConnectedAppsList";

/**
 * /settings/connected-apps — the apps that are not a browser the signed-in
 * person has approved, with Revoke (#273, ADR-008 decision 4).
 *
 * Read with the person's own client through fn_client_grants_list, which
 * answers for auth.uid() only; no service role. A person whose rows are all
 * tenant rows never reaches this page (keepTenantOnlyToTenantPages).
 */
export default async function SettingsConnectedAppsPage() {
  await keepTenantOnlyToTenantPages();
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    // The (gui) layout already redirects to /login — belt-and-braces.
    return null;
  }

  let apps: ConnectedApp[] | null;
  try {
    apps = await listConnectedApps(supabase);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "settings.connected_apps.read",
        outcome: "error",
        error: error instanceof Error ? error.message : String(error),
      })
    );
    apps = null;
  }

  return (
    <div className="max-w-2xl">
      <ConnectedAppsList apps={apps} />
    </div>
  );
}
