/**
 * Connected apps (#273, ADR-008 decision 4): the clients that are not a
 * browser a person has approved, read from the database's connected-apps
 * functions (20261130120000).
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

/**
 * What ending another person's app answered (20261130130000): `ended` with
 * what it ended (a second end answers 0 sessions and no consent), or why it
 * was refused. `self`: the caller named themselves, who revoke their own
 * apps from Connected apps. `forbidden`: the caller may not reach the
 * person, or the unit. `tenant_not_found` and `access_not_found`: the unit
 * path's unknown unit (to a caller who reaches every microgrid) and an
 * access that is not one of that unit's tenant rows. `disabled`: community
 * management is off for the unit's organization.
 */
export type EndAppOutcome =
  | { outcome: "ended"; sessionsEnded: number; consentRevoked: boolean }
  | { outcome: "self" | "forbidden" | "tenant_not_found" | "access_not_found" | "disabled" };

type EndRow = { outcome: string; sessions_ended: number; consent_revoked: boolean };
type DbError = { code?: string; details?: string | null; message: string };

function endOutcome(fn: string, data: unknown, error: DbError | null): EndAppOutcome {
  if (error) {
    if (error.code === "42501") return { outcome: error.details === "self" ? "self" : "forbidden" };
    if (error.code === "P0002") return { outcome: error.details === "tenant_not_found" ? "tenant_not_found" : "access_not_found" };
    if (error.code === "55000" && error.details === "community_management_disabled") return { outcome: "disabled" };
    throw new Error(`${fn}: ${error.message}`);
  }
  const [row] = (data ?? []) as EndRow[];
  if (!row || row.outcome !== "ended") throw new Error(`${fn}: no answer`);
  return { outcome: "ended", sessionsEnded: row.sessions_ended, consentRevoked: row.consent_revoked };
}

/**
 * Ends `userId`'s app `clientId` for an administrator on the Users page:
 * every session of it, and the consent (fn_client_app_end_for_user). The
 * rule is fn_client_grants_visible's, so an app that list shows the caller
 * is one they may end.
 */
export async function endStaffConnectedApp(client: SupabaseClient, userId: string, clientId: string): Promise<EndAppOutcome> {
  const { data, error } = await client.rpc("fn_client_app_end_for_user", { _user_id: userId, _client_id: clientId });
  return endOutcome("fn_client_app_end_for_user", data, error);
}

/**
 * Ends the app `clientId` of the person holding the tenant row `accessId` of
 * unit `tenantId`, from the unit's access list
 * (fn_client_app_end_for_tenant_access): a tenant is named by their access
 * row, never a user id. The rule is fn_client_grants_of_tenant's.
 */
export async function endTenantConnectedApp(
  client: SupabaseClient,
  tenantId: string,
  accessId: string,
  clientId: string,
): Promise<EndAppOutcome> {
  const { data, error } = await client.rpc("fn_client_app_end_for_tenant_access", {
    _tenant_id: tenantId,
    _access_id: accessId,
    _client_id: clientId,
  });
  return endOutcome("fn_client_app_end_for_tenant_access", data, error);
}
