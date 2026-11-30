/**
 * /oauth/apps — Connected apps for everyone (#273, ADR-008 decision 4): the
 * apps that are not a browser the signed-in person has approved, each with
 * Revoke. Staff also have Settings → Connected apps; a person whose rows are
 * all tenant rows cannot open Settings, so the tenant app's Connected apps
 * view (tenant.connected-apps, /my/apps) lists their apps and links here.
 *
 * Outside the (gui) group, like /oauth/consent, so it serves staff and a
 * person whose rows are all tenant rows alike: no interface shell, no
 * organization, no unit and no plugin, so it works whatever the tenant app's
 * state for the person's units and however many units they rent. A
 * signed-out person is sent to /login and back here once signed in.
 *
 * Read with the person's own client through fn_client_grants_list, which
 * answers for auth.uid() only; no service role. Revoke sends
 * DELETE /api/auth/connected-apps/[clientId] from this page with the
 * person's browser session (ConnectedAppsList).
 */
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { RETURN_PATH_PARAM } from "@/lib/auth/return-path";
import { CONNECTED_APPS_PAGE, listConnectedApps, type ConnectedApp } from "@/lib/auth/connected-apps";
import { ConnectedAppsList } from "@/components/connected-apps/ConnectedAppsList";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Connected apps",
  robots: { index: false, follow: false },
};

export default async function ConnectedAppsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    // Middleware sends a signed-out request to /login first; this catches a
    // session Supabase Auth has ended elsewhere, which middleware's claims
    // check still passes.
    redirect(`/login?${new URLSearchParams({ [RETURN_PATH_PARAM]: CONNECTED_APPS_PAGE })}`);
  }

  let apps: ConnectedApp[] | null;
  try {
    apps = await listConnectedApps(supabase);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "oauth.connected_apps.read",
        outcome: "error",
        error: error instanceof Error ? error.message : String(error),
      })
    );
    apps = null;
  }

  return (
    <main className="flex min-h-screen justify-center bg-muted px-4 py-8">
      <div className="w-full max-w-2xl space-y-4">
        <div className="rounded-lg bg-card p-4 shadow-elev-1 sm:p-6">
          <ConnectedAppsList apps={apps} headingLevel={1} />
          {user.email && (
            <p className="mt-3 break-words text-caption text-subtle-foreground">Signed in as {user.email}</p>
          )}
        </div>
        <Link
          href="/"
          className="flex min-h-11 w-full items-center justify-center rounded-md border border-border bg-card px-4 py-2 text-body font-medium text-foreground hover:bg-muted"
        >
          Go to MGM
        </Link>
      </div>
    </main>
  );
}
