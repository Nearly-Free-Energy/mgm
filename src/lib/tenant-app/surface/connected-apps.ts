import "server-only";

/**
 * The loader of the `tenant.connected-apps` view (#273): the apps that are
 * not a browser the caller has approved, for a tenant, who cannot open
 * Settings → Connected apps. The host picked the unit among the caller's
 * tenant rows (dispatchTenantView in @/lib/gui/host/server/view);
 * composeTenantApp authorizes it again with the caller's own session and
 * refuses while the tenant app is off for the unit's organization, before
 * anything is read, as every tenant view's loader must.
 *
 * The list is the person's, not the unit's: fn_client_grants_list answers
 * for auth.uid() alone, read with the caller's own client (req.supabase),
 * and reads no organization's record, so the view asks no other plugin's
 * gate. No service role. A person who cannot reach this view (the tenant
 * app off, or several units and none chosen) still has /oauth/apps, which
 * every row links to.
 *
 * A refusal carries fixed copy chosen by status, never a database message.
 */
import type { Loaded, LoadedModel, TenantRequest } from "@/lib/gui/surface";
import { listConnectedApps } from "@/lib/auth/connected-apps";
import { composeTenantApp } from "../compose";
import { buildConnectedAppsModel } from "./connected-apps-model";

type Refusal = Extract<Loaded<never>, { ok: false }>;

export const TENANT_CONNECTED_APPS_REFUSALS = {
  signedOut: { ok: false, status: 403, message: "Your session has ended. Sign in again to see your connected apps." },
  notFound: { ok: false, status: 404, message: "This unit could not be found." },
  disabled: { ok: false, status: 409, message: "The tenant app is not turned on for your unit yet." },
  failed: { ok: false, status: 500, message: "Your connected apps could not be loaded." },
  unavailable: {
    ok: false,
    status: 503,
    message: "Your connected apps could not be loaded right now. Try again shortly.",
  },
} as const satisfies Record<string, Refusal>;

/**
 * A composer refusal as this view's, mapped as the tenant home's
 * (tenantHomeRefusal in ./home.ts): a 401 is a session that ended after the
 * host checked it; a 400 or 403 is a unit no longer the caller's, which
 * reads as not found; a 409 is the plugin gate's refusal of the tenant app.
 */
export function tenantConnectedAppsRefusal(failure: { status: number }): Refusal {
  const { status } = failure;
  if (status === 401) return TENANT_CONNECTED_APPS_REFUSALS.signedOut;
  if (status === 409) return TENANT_CONNECTED_APPS_REFUSALS.disabled;
  if (status >= 400 && status < 500) return TENANT_CONNECTED_APPS_REFUSALS.notFound;
  if (status === 500) return TENANT_CONNECTED_APPS_REFUSALS.failed;
  return TENANT_CONNECTED_APPS_REFUSALS.unavailable;
}

export async function loadTenantConnectedApps(req: TenantRequest): Promise<Loaded<LoadedModel<"collection">>> {
  const composed = await composeTenantApp({
    supabase: req.supabase,
    tenantId: req.tenantId,
    now: () => req.now.getTime(),
  });
  if (!composed.ok) return tenantConnectedAppsRefusal(composed);
  try {
    let apps;
    try {
      apps = await listConnectedApps(req.supabase);
    } catch {
      console.error(JSON.stringify({ event: "tenant.connected_apps.read", outcome: "error" }));
      return TENANT_CONNECTED_APPS_REFUSALS.failed;
    }
    return { ok: true, model: buildConnectedAppsModel(apps, req.fmt) };
  } finally {
    await composed.data.dispose();
  }
}
