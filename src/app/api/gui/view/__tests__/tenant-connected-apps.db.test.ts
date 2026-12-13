/**
 * GET /api/gui/view serves a tenant their connected apps,
 * `tenant.connected-apps` at /my/apps (#273): the route checks the session,
 * the host picks the unit among the caller's tenant rows, and the loader
 * composes the tenant app and reads fn_client_grants_list with the caller's
 * own client. The list is the person's own: each row links to /oauth/apps
 * and carries no action; another tenant of the same unit sees none of it;
 * staff with no tenant row get no such page; and the view is refused while
 * the tenant app is off for the unit's organization (/oauth/apps still
 * serves them then).
 *
 * Consents and sessions are written as the database owner, for clients made
 * through Supabase Auth's admin API, as connected_apps.test.ts writes them.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[tenant-connected-apps.db] no caller");
    return caller.client;
  },
}));

import { TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { GET } from "../route";

const ORG = "e7a00000-0000-4000-8000-000000000001";
const COMMUNITY = "e7a00000-0000-4000-8001-000000000001";
const MICROGRID = "e7a00000-0000-4000-8002-000000000001";
const UNIT = "e7a00000-0000-4000-8005-000000000001";
const EMAIL_TENANT = "gui-tenant-apps-tenant@test.local";
const EMAIL_HOUSEMATE = "gui-tenant-apps-housemate@test.local";
const EMAIL_MANAGER = "gui-tenant-apps-manager@test.local";
const EMAILS = [EMAIL_TENANT, EMAIL_HOUSEMATE, EMAIL_MANAGER];
const REDIRECT_URI = "http://127.0.0.1:3000/oauth/code";

let tenant: TestUser;
let housemate: TestUser;
let manager: TestUser;
let cli = "";

function owner(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[owner] ${result.output}`);
}

async function authAdmin(method: string, path: string, json?: object) {
  const key = await mintServiceRoleJwt();
  const res = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1${path}`, {
    method,
    headers: { apikey: key, Authorization: `Bearer ${key}`, ...(json ? { "Content-Type": "application/json" } : {}) },
    body: json ? JSON.stringify(json) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

async function view(user: TestUser, href: string) {
  caller = user;
  try {
    const res = await GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`));
    return { status: res.status, body: await res.json() };
  } finally {
    caller = null;
  }
}

async function setTenantApp(enabled: boolean): Promise<void> {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert(
      { org_id: ORG, plugin_name: TENANT_APP_PLUGIN_NAME, version: TENANT_APP_PLUGIN_VERSION, enabled },
      { onConflict: "org_id,plugin_name" }
    );
  if (error) throw new Error(`[tenant-connected-apps.db] mgm_plugins: ${error.message}`);
}

describe.skipIf(shouldSkip())("GET /api/gui/view: a tenant's connected apps (#273)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG], userEmails: EMAILS });
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "GUI Tenant Apps Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "GUI Tenant Apps Community" }],
      ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Apps site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["tenants", { id: UNIT, microgrid_id: MICROGRID, display_name: "Unit Apps", primary_phone: "+256700000401" }],
    ];
    for (const [table, row] of rows) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[tenant-connected-apps.db] ${table}: ${error.message}`);
    }
    await setTenantApp(true);
    tenant = await createTestUser({ email: EMAIL_TENANT, role: "tenant", scopeType: "tenant", scopeId: UNIT });
    housemate = await createTestUser({ email: EMAIL_HOUSEMATE, role: "tenant", scopeType: "tenant", scopeId: UNIT });
    manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: ORG });

    const created = await authAdmin("POST", "/admin/oauth/clients", {
      client_name: "tenant-connected-apps-cli",
      redirect_uris: [REDIRECT_URI],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    cli = created.body.client_id as string;
    const { error } = await svc.from("mgm_clients").insert({ client_id: cli, kind: "operator", label: "Tenant apps CLI" });
    if (error) throw new Error(`[tenant-connected-apps.db] mgm_clients: ${error.message}`);
    owner(
      `INSERT INTO auth.oauth_consents (id, user_id, client_id, scopes, granted_at)
       VALUES ('${randomUUID()}', '${tenant.userId}', '${cli}', 'email', '2026-11-29T22:30:00Z')`
    );
    owner(
      `INSERT INTO auth.sessions (id, user_id, oauth_client_id, created_at, updated_at, aal)
       VALUES ('${randomUUID()}', '${tenant.userId}', '${cli}', now(), now(), 'aal1')`
    );
  }, 60_000);

  afterAll(async () => {
    caller = null;
    const svc = await serviceClient();
    if (cli) {
      await svc.from("mgm_clients").delete().eq("client_id", cli);
      await authAdmin("DELETE", `/admin/oauth/clients/${cli}`);
    }
    await cleanupTestData({ orgIds: [ORG], userEmails: EMAILS });
  }, 60_000);

  it("lists the tenant's own app, linking to /oauth/apps, with no action", async () => {
    const { status, body } = await view(tenant, "/my/apps");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      type: "view",
      view: "tenant.connected-apps",
      kind: "collection",
      title: "Connected apps",
      org: null,
      trail: [],
      actions: [],
      attached: [],
    });
    expect(body.body.rows).toEqual([
      {
        id: cli,
        href: "/oauth/apps",
        cells: {
          app: { t: "text", text: "Command line" },
          label: { t: "text", text: "Tenant apps CLI" },
          connected: expect.objectContaining({ t: "date", v: "2026-11-29" }),
          sessions: { t: "text", text: "1 session signed in" },
        },
        actions: [],
      },
    ]);
    expect(JSON.stringify(body)).not.toContain(ORG);
  });

  it("shows another tenant of the same unit none of it", async () => {
    const { status, body } = await view(housemate, "/my/apps");
    expect(status).toBe(200);
    expect(body.body.rows).toEqual([]);
    expect(body.body.empty.title).toBe("No apps are connected");
    expect(JSON.stringify(body)).not.toContain(cli);
  });

  it("gives staff with no tenant row no such page", async () => {
    const { status } = await view(manager, "/my/apps");
    expect(status).toBe(404);
  });

  it("is refused while the tenant app is off for the unit's organization", async () => {
    await setTenantApp(false);
    try {
      const { status, body } = await view(tenant, "/my/apps");
      expect(status).toBe(404);
      expect(body.code).toBe("gui_not_released");
    } finally {
      await setTenantApp(true);
    }
  });
});
