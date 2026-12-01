/**
 * Connected apps (#273, ADR-008 decision 4): the clients that are not a
 * browser a person has approved, read from the database's connected-apps
 * functions (20261201100000).
 *
 * Every call takes the caller's own client (createClient from
 * @/lib/supabase/server). The functions decide who may see what from the
 * caller's token (auth.uid()) and are not granted to the service role, so a
 * service-role client would be refused. This module imports no client, so
 * importing it reaches nothing privileged (service-role-session-check.test.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { CLIENT_KINDS, type ClientKind } from "@/lib/auth/client-consent";

/** Where every signed-in person, staff or tenant, sees and revokes their own apps. */
export const CONNECTED_APPS_PAGE = "/oauth/apps";

/** One app a person has approved and not revoked. */
export type ConnectedApp = {
  clientId: string;
  /** NULL once MGM no longer lists the client (mgm_clients); it can still be revoked. */
  kind: ClientKind | null;
  label: string | null;
  grantedAt: string;
  /** The person's sessions of the app that have not ended. */
  sessions: number;
};

/** A staff member's app, as an administrator sees it on the Users page. */
export type StaffConnectedApp = ConnectedApp & { userId: string };

/** A tenant's app, named by the tenant's access row, never their user id. */
export type TenantConnectedApp = ConnectedApp & { accessId: string };

export type TenantAppsRead =
  | { outcome: "ok"; apps: TenantConnectedApp[] }
  | { outcome: "forbidden" | "not_found" | "disabled" };

/**
 * What an app is called on MGM's pages: its kind, as the command line names
 * it when it says to revoke it (CLIENT_KINDS), or, for a client MGM no
 * longer lists, a fixed phrase.
 */
export function connectedAppName(app: Pick<ConnectedApp, "kind">): string {
  return app.kind ? CLIENT_KINDS[app.kind].name : "An app MGM no longer accepts";
}

/**
 * Sessions, not devices: every session of the app not yet ended counts,
 * including one on a machine the person no longer uses, until it is revoked.
 */
export function sessionsText(sessions: number): string {
  if (sessions === 0) return "Not signed in now";
  return sessions === 1 ? "1 session signed in" : `${sessions} sessions signed in`;
}

type Row = {
  client_id: string;
  kind: string | null;
  label: string | null;
  granted_at: string;
  sessions: number;
};

function toApp(row: Row): ConnectedApp {
  return {
    clientId: row.client_id,
    kind: row.kind === "operator" || row.kind === "agent" ? row.kind : null,
    label: row.kind === "operator" || row.kind === "agent" ? row.label : null,
    grantedAt: row.granted_at,
    sessions: row.sessions,
  };
}

/** The caller's own connected apps, oldest first. */
export async function listConnectedApps(client: SupabaseClient): Promise<ConnectedApp[]> {
  const { data, error } = await client.rpc("fn_client_grants_list");
  if (error) throw new Error(`fn_client_grants_list: ${error.message}`);
  return ((data ?? []) as Row[]).map(toApp);
}

/**
 * The connected apps of the staff the caller reaches from the Users page
 * (a super admin: anyone else the page lists; an org manager: the org
 * managers of their organizations, never a super admin), grouped by person.
 * Empty for a caller who reaches nobody.
 */
export async function listStaffConnectedApps(client: SupabaseClient): Promise<Map<string, StaffConnectedApp[]>> {
  const { data, error } = await client.rpc("fn_client_grants_visible");
  if (error) throw new Error(`fn_client_grants_visible: ${error.message}`);
  const byUser = new Map<string, StaffConnectedApp[]>();
  for (const row of (data ?? []) as (Row & { user_id: string })[]) {
    const app: StaffConnectedApp = { ...toApp(row), userId: row.user_id };
    const apps = byUser.get(row.user_id);
    if (apps) apps.push(app);
    else byUser.set(row.user_id, [app]);
  }
  return byUser;
}

/**
 * The connected apps of a unit's tenants whose rows are all tenant rows.
 * Answers `forbidden` when the caller cannot access the unit's microgrid,
 * `not_found` for an unknown unit (to a caller who reaches every microgrid),
 * and `disabled` while community management is off for its organization.
 */
export async function listTenantConnectedApps(client: SupabaseClient, tenantId: string): Promise<TenantAppsRead> {
  const { data, error } = await client.rpc("fn_client_grants_of_tenant", { _tenant_id: tenantId });
  if (error) {
    if (error.code === "42501") return { outcome: "forbidden" };
    if (error.code === "P0002") return { outcome: "not_found" };
    if (error.code === "55000" && error.details === "community_management_disabled") return { outcome: "disabled" };
    throw new Error(`fn_client_grants_of_tenant: ${error.message}`);
  }
  return {
    outcome: "ok",
    apps: ((data ?? []) as (Row & { access_id: string })[]).map((row) => ({ ...toApp(row), accessId: row.access_id })),
  };
}
