/**
 * Connected apps for the twice-sent cases that end one (#273):
 * org.end-user-app (./organization-directory.ts) and community.end-tenant-app
 * (./community-management.ts). A connected app is a consent in Supabase
 * Auth's auth.oauth_consents, with its sessions in auth.sessions and the
 * approval records MGM's consent page writes (mgm_client_approvals), none of
 * which the database API serves. So a module makes a client through
 * Supabase Auth's admin API, lists it in mgm_clients, and writes the
 * person's consent, two sessions and an unused approval as the database
 * owner; and the snapshot reads the people's rows the same way
 * (appRows, read by ./harness.ts for a fixture's `appUsers`).
 */
import { randomUUID } from "node:crypto";
import {
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
} from "@/lib/supabase/__tests__/rls.helpers";

const REDIRECT_URI = "http://127.0.0.1:3000/oauth/code";

function owner(sql: string): string {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[repeat connected-apps] ${result.output}`);
  return result.stdout;
}

async function authAdmin(method: string, path: string, json?: object): Promise<{ status: number; body: Record<string, unknown> }> {
  const key = await mintServiceRoleJwt();
  const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, ...(json ? { "Content-Type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

/** Supabase Auth's clients named `name`, by id. */
async function clientsNamed(name: string): Promise<string[]> {
  const listed = await authAdmin("GET", "/admin/oauth/clients");
  const clients = (listed.body.clients ?? []) as { client_id: string; client_name?: string }[];
  return clients.filter((c) => c.client_name === name).map((c) => c.client_id);
}

/** Removes the clients named `name`, from mgm_clients and Supabase Auth, with their consents and approvals. */
export async function removeApp(name: string): Promise<void> {
  const svc = await serviceClient();
  for (const id of await clientsNamed(name)) {
    owner(`DELETE FROM auth.oauth_consents WHERE client_id = '${id}'`);
    const { error } = await svc.from("mgm_clients").delete().eq("client_id", id);
    if (error) throw new Error(`[repeat connected-apps] mgm_clients: ${error.message}`);
    await authAdmin("DELETE", `/admin/oauth/clients/${id}`);
  }
}

/**
 * An operator client named `name`, listed in mgm_clients, that `userId` has
 * connected: a consent, two sessions and an unused approval record. Answers
 * the client's id.
 */
export async function connectApp(name: string, userId: string): Promise<string> {
  const created = await authAdmin("POST", "/admin/oauth/clients", {
    client_name: name,
    redirect_uris: [REDIRECT_URI],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
  });
  if (created.status !== 201) throw new Error(`[repeat connected-apps] client: ${JSON.stringify(created.body)}`);
  const clientId = created.body.client_id as string;
  const svc = await serviceClient();
  const { error } = await svc.from("mgm_clients").insert({ client_id: clientId, kind: "operator", label: name });
  if (error) throw new Error(`[repeat connected-apps] mgm_clients: ${error.message}`);
  // One command: the CLI runs each query as one prepared statement.
  owner(
    `DO $$ BEGIN
       INSERT INTO auth.oauth_consents (id, user_id, client_id, scopes, granted_at)
         VALUES ('${randomUUID()}', '${userId}', '${clientId}', 'email', now());
       INSERT INTO auth.sessions (id, user_id, oauth_client_id, created_at, updated_at, aal)
         VALUES ('${randomUUID()}', '${userId}', '${clientId}', now(), now(), 'aal1'),
                ('${randomUUID()}', '${userId}', '${clientId}', now(), now(), 'aal1');
       INSERT INTO public.mgm_client_approvals (user_id, client_id) VALUES ('${userId}', '${clientId}');
     END $$`,
  );
  return clientId;
}

type Row = Record<string, unknown>;

/**
 * The people's consents, sessions and approval records, each table's rows
 * sorted by id: what ending an app writes (fn_client_sessions_end). Empty
 * tables when no one is named, without asking the database.
 */
export function appRows(userIds: readonly string[]): Record<"auth.oauth_consents" | "auth.sessions" | "mgm_client_approvals", Row[]> {
  if (userIds.length === 0) return { "auth.oauth_consents": [], "auth.sessions": [], mgm_client_approvals: [] };
  const people = userIds.map((id) => `'${id}'`).join(", ");
  const [row] = JSON.parse(
    owner(
      `SELECT json_build_object(
         'consents', (SELECT coalesce(json_agg(c ORDER BY c.id), '[]'::json) FROM (
           SELECT id, user_id, client_id, scopes, granted_at, revoked_at FROM auth.oauth_consents WHERE user_id IN (${people})) c),
         'sessions', (SELECT coalesce(json_agg(s ORDER BY s.id), '[]'::json) FROM (
           SELECT id, user_id, oauth_client_id, not_after FROM auth.sessions WHERE user_id IN (${people})) s),
         'approvals', (SELECT coalesce(json_agg(a ORDER BY a.id), '[]'::json) FROM (
           SELECT id, user_id, client_id, created_at, used_at FROM public.mgm_client_approvals WHERE user_id IN (${people})) a)
       ) AS rows`,
    ),
  ) as { rows: { consents: Row[]; sessions: Row[]; approvals: Row[] } }[];
  return {
    "auth.oauth_consents": row.rows.consents,
    "auth.sessions": row.rows.sessions,
    mgm_client_approvals: row.rows.approvals,
  };
}
