/**
 * The `tenant.connected-apps` view's model (#273): the apps that are not a
 * browser the tenant has approved, one row each, from fn_client_grants_list
 * (ConnectedApp in @/lib/auth/connected-apps). A tenant view offers no
 * action (dispatchTenantView), so Revoke is not here: every row opens
 * /oauth/apps, the host page where the person revokes an app with their
 * browser session. The row's href names no app: a fragment is lost when a
 * signed-out person goes through /login?next=, so nothing relies on one.
 * It is a row href, not a LinkRef, because a LinkRef must lead to a page of
 * the view's own plugin (gui-surface.test.ts, check 7) and /oauth/apps is a
 * host page; the row href is held to a released page (parse.ts).
 *
 * It shows only what the person's own list gives them: no organization,
 * unit or microgrid, and no IP, device or scope.
 */
import type { Fmt, LoadedModel } from "@/lib/gui/surface";
import {
  CONNECTED_APPS_PAGE,
  connectedAppName,
  sessionsText,
  type ConnectedApp,
} from "@/lib/auth/connected-apps";

export const TENANT_CONNECTED_APPS_PATH = "/my/apps";
/** Every cell key the view emits. */
export const TENANT_CONNECTED_APPS_KEYS = ["app", "label", "connected", "sessions"] as const;

/** The UTC day of a timestamp, whatever offset the database wrote it with. */
function utcDay(at: string): string {
  return new Date(at).toISOString().slice(0, 10);
}

export function buildConnectedAppsModel(apps: readonly ConnectedApp[], fmt: Fmt): LoadedModel<"collection"> {
  return {
    title: "Connected apps",
    ...(apps.length > 0 ? { subtitle: "These apps can sign in to MGM as you. Open one to revoke it." } : {}),
    actions: [],
    body: {
      columns: [
        { key: "app", label: "App", type: "text", priority: 1 },
        { key: "label", label: "Name", type: "text", priority: 2 },
        // The UTC day it was approved, as Settings → Connected apps shows it.
        { key: "connected", label: "Connected", type: "date", priority: 2 },
        { key: "sessions", label: "Signed in", type: "text", priority: 1 },
      ],
      rows: apps.map((app) => ({
        id: app.clientId,
        href: CONNECTED_APPS_PAGE,
        cells: {
          app: fmt.text(connectedAppName(app)),
          label: app.label ? fmt.text(app.label) : fmt.empty(),
          connected: fmt.date(utcDay(app.grantedAt)),
          sessions: fmt.text(sessionsText(app.sessions)),
        },
        actions: [],
      })),
      empty: {
        title: "No apps are connected",
        text: "When you sign in with the MGM command line (mgm login) or connect the MGM assistant bridge, the app appears here.",
      },
    },
  };
}
