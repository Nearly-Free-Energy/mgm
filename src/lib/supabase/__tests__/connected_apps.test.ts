/**
 * connected_apps.test.ts — #273 (ACM A7), migration 20261130120000: the
 * lists behind Connected apps, through the wrappers in
 * src/lib/auth/connected-apps.ts and the database API.
 *
 *   1. The catalogs: the three lists are SECURITY DEFINER with a pinned
 *      search_path and runnable by authenticated only (not PUBLIC, anon,
 *      service_role or mgm_agent); the two rule helpers are SECURITY
 *      INVOKER and runnable by no API role. The database API refuses the
 *      anon key and an agent client's token (42501 or PGRST202).
 *   2. fn_client_grants_list: the caller's own unrevoked consents with MGM's
 *      kind and label, NULL for a client mgm_clients no longer lists, and
 *      the count of sessions not yet ended (an expired session and a
 *      browser session are not counted).
 *   3. fn_client_grants_visible, the Users page's rule: a super admin
 *      reaches every other person the Users page lists, including another
 *      super admin, but no tenant-only person and no former tenant with no
 *      rows; an org manager reaches the org managers of their organization
 *      and never a super admin (one whose row carries a scope_id, or one who
 *      also holds an org_manager row), another organization's manager, a
 *      person with no rows, or a tenant; nobody reaches themselves; a
 *      tenant-only caller reaches nobody.
 *   4. fn_client_grants_of_tenant: named by access row, never a user id;
 *      only people whose rows are all tenant rows; refused to a caller who
 *      cannot access the unit's microgrid, an unknown unit for a super
 *      admin, and a unit whose organization has community management off.
 *
 * Consents and sessions are written as the database owner, for clients
 * made through Supabase Auth's admin API, so no sign-in is needed; the
 * shapes of auth.oauth_consents and auth.sessions are pinned by
 * client_sessions_end.test.ts, and not_after here.
 *
 * Opt-out: SKIP_RLS_TESTS=1, for running without a local Supabase.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  listConnectedApps,
  listStaffConnectedApps,
  listTenantConnectedApps,
  type ConnectedApp,
} from "@/lib/auth/connected-apps";

import {
  LOCAL_SUPABASE_URL,
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  mintAgentJwt,
  mintServiceRoleJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const REDIRECT_URI = "http://127.0.0.1:3000/oauth/code";

const F = {
  org: "7e4b0000-0000-4000-8000-000000000001",
  otherOrg: "7e4b0000-0000-4000-8000-000000000002",
  community: "7e4b0000-0000-4000-8001-000000000001",
  otherCommunity: "7e4b0000-0000-4000-8001-000000000002",
  microgrid: "7e4b0000-0000-4000-8002-000000000001",
  otherMicrogrid: "7e4b0000-0000-4000-8002-000000000002",
  unit: "7e4b0000-0000-4000-8005-000000000001",
  otherUnit: "7e4b0000-0000-4000-8005-000000000002",
  unknown: "7e4b0000-0000-4000-80ff-000000000001",
};
const ORG_IDS = [F.org, F.otherOrg];

const EMAIL = {
  superAdmin: "connected-apps-super-admin@test.local",
  scopedSuper: "connected-apps-scoped-super@test.local",
  superManager: "connected-apps-super-manager@test.local",
  manager: "connected-apps-manager@test.local",
  peer: "connected-apps-peer@test.local",
  otherManager: "connected-apps-other-manager@test.local",
  staffTenant: "connected-apps-staff-tenant@test.local",
  tenantOnly: "connected-apps-tenant-only@test.local",
  noRows: "connected-apps-no-rows@test.local",
  formerTenant: "connected-apps-former-tenant@test.local",
};
const ALL_EMAILS = Object.values(EMAIL);

const LISTS = ["fn_client_grants_list", "fn_client_grants_visible", "fn_client_grants_of_tenant"] as const;
const HELPERS = ["fn_client_app_staff_target", "fn_client_app_tenant_only"] as const;

type Users = Record<keyof typeof EMAIL, TestUser>;
let U: Users;
let listed = ""; // an operator client mgm_clients lists
let agentClient = ""; // an agent client mgm_clients lists
let unlisted = ""; // a client Supabase Auth has and mgm_clients does not list

function owner(sql: string): void {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[owner] ${result.output}`);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  expect(result.ok, result.output).toBe(true);
  return JSON.parse(result.stdout) as T[];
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

async function makeClient(name: string): Promise<string> {
  const created = await authAdmin("POST", "/admin/oauth/clients", {
    client_name: name,
    redirect_uris: [REDIRECT_URI],
    grant_types: ["authorization_code", "refresh_token"],
    token_endpoint_auth_method: "none",
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.client_id as string;
}

async function insert(svc: SupabaseClient, table: string, rows: Record<string, unknown>[]): Promise<void> {
  const { error } = await svc.from(table).insert(rows);
  if (error) throw new Error(`[fixture] ${table}: ${error.message}`);
}

/** A consent of `userId` for `clientId`, given `daysAgo` days ago; revoked when asked. */
function consent(userId: string, clientId: string, daysAgo: number, revoked = false): void {
  owner(
    `INSERT INTO auth.oauth_consents (id, user_id, client_id, scopes, granted_at, revoked_at)
     VALUES ('${randomUUID()}', '${userId}', '${clientId}', 'email', now() - interval '${daysAgo} days',
             ${revoked ? "now()" : "NULL"})`,
  );
}

/** A session of `userId`; of `clientId` when given, else a browser session; expired when asked. */
function session(userId: string, clientId: string | null, expired = false): void {
  owner(
    `INSERT INTO auth.sessions (id, user_id, oauth_client_id, created_at, updated_at, aal, not_after)
     VALUES ('${randomUUID()}', '${userId}', ${clientId ? `'${clientId}'` : "NULL"}, now(), now(), 'aal1',
             ${expired ? "now() - interval '1 hour'" : "NULL"})`,
  );
}

function expectRefused(error: { code?: string; message?: string } | null): void {
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    JSON.stringify(error),
  ).toBe(true);
}

const app = (over: Partial<ConnectedApp> & { clientId: string }): ConnectedApp => ({
  kind: "operator",
  label: "Connected apps CLI",
  grantedAt: expect.any(String) as unknown as string,
  sessions: 0,
  ...over,
});

async function removeFixture(): Promise<void> {
  await cleanupTestData({ orgIds: ORG_IDS, userEmails: ALL_EMAILS });
}

describe.skipIf(skip)("connected apps: the lists (#273)", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await removeFixture();
    const svc = await serviceClient();

    await insert(svc, "organizations", [
      { id: F.org, name: "Connected apps org" },
      { id: F.otherOrg, name: "Connected apps other org" },
    ]);
    await insert(svc, "communities", [
      { id: F.community, org_id: F.org, name: "Connected apps community" },
      { id: F.otherCommunity, org_id: F.otherOrg, name: "Connected apps other community" },
    ]);
    await insert(svc, "microgrids", [
      { id: F.microgrid, community_id: F.community, name: "Connected apps grid", currency: "UGX", timezone: "Africa/Kampala" },
      { id: F.otherMicrogrid, community_id: F.otherCommunity, name: "Connected apps other grid", currency: "UGX", timezone: "Africa/Kampala" },
    ]);
    await insert(svc, "tenants", [
      { id: F.unit, microgrid_id: F.microgrid, display_name: "Unit A", unit_label: "A1", primary_phone: "+256700000301" },
      { id: F.otherUnit, microgrid_id: F.otherMicrogrid, display_name: "Unit O", unit_label: "O1", primary_phone: "+256700000302" },
    ]);

    const [superAdmin, scopedSuper, superManager, manager, peer, otherManager, staffTenant, tenantOnly, noRows, formerTenant] =
      await Promise.all([
        createTestUser({ email: EMAIL.superAdmin, role: "super_admin" }),
        // The role and scope-type CHECK lets a super_admin row carry a scope_id.
        createTestUser({ email: EMAIL.scopedSuper, role: null, extraRoles: [{ role: "super_admin", scopeType: "org", scopeId: F.org }] }),
        createTestUser({
          email: EMAIL.superManager,
          role: "super_admin",
          extraRoles: [{ role: "org_manager", scopeType: "org", scopeId: F.org }],
        }),
        createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: F.org }),
        createTestUser({ email: EMAIL.peer, role: "org_manager", scopeId: F.org }),
        createTestUser({ email: EMAIL.otherManager, role: "org_manager", scopeId: F.otherOrg }),
        // Another organization's manager who rents a unit here.
        createTestUser({
          email: EMAIL.staffTenant,
          role: "org_manager",
          scopeId: F.otherOrg,
          extraRoles: [{ role: "tenant", scopeType: "tenant", scopeId: F.unit }],
        }),
        createTestUser({ email: EMAIL.tenantOnly, role: "tenant", scopeType: "tenant", scopeId: F.unit }),
        createTestUser({ email: EMAIL.noRows, role: null }),
        createTestUser({ email: EMAIL.formerTenant, role: "tenant", scopeType: "tenant", scopeId: F.otherUnit }),
      ]);
    U = { superAdmin, scopedSuper, superManager, manager, peer, otherManager, staffTenant, tenantOnly, noRows, formerTenant };
    // A former tenant: the row goes, the record of having held one stays.
    owner(`DELETE FROM public.user_roles WHERE user_id = '${formerTenant.userId}'`);

    listed = await makeClient("connected-apps-cli");
    agentClient = await makeClient("connected-apps-agent");
    unlisted = await makeClient("connected-apps-gone");
    await insert(svc, "mgm_clients", [
      { client_id: listed, kind: "operator", label: "Connected apps CLI" },
      { client_id: agentClient, kind: "agent", label: "Connected apps assistant" },
    ]);

    // Everyone has the CLI; the peer also has the assistant and an unlisted app.
    for (const user of Object.values(U)) consent(user.userId, listed, 3);
    consent(U.peer.userId, agentClient, 2);
    consent(U.peer.userId, unlisted, 1);
    // A revoked consent is no connected app.
    consent(U.manager.userId, agentClient, 2, true);
    // The peer: two live CLI sessions, one expired, and a browser session.
    session(U.peer.userId, listed);
    session(U.peer.userId, listed);
    session(U.peer.userId, listed, true);
    session(U.peer.userId, null);
    session(U.peer.userId, agentClient);
  }, 120_000);

  afterAll(async () => {
    const svc = await serviceClient();
    for (const id of [listed, agentClient, unlisted].filter(Boolean)) {
      await svc.from("mgm_clients").delete().eq("client_id", id);
      await authAdmin("DELETE", `/admin/oauth/clients/${id}`);
    }
    await removeFixture();
  }, 60_000);

  // ── 1. Catalogs and refusals ──────────────────────────────────────────────

  it("grants the lists to authenticated only and the helpers to no API role", () => {
    const rows = ownerRows<{
      fn: string;
      definer: boolean;
      config: string[] | null;
      volatility: string;
      public_execute: boolean;
      roles: Record<string, boolean | null>;
    }>(
      `SELECT p.proname AS fn, p.prosecdef AS definer, p.proconfig AS config, p.provolatile::text AS volatility,
              jsonb_build_object(
                'authenticated', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
                'anon', has_function_privilege('anon', p.oid, 'EXECUTE'),
                'service_role', has_function_privilege('service_role', p.oid, 'EXECUTE'),
                'supabase_auth_admin', has_function_privilege('supabase_auth_admin', p.oid, 'EXECUTE'),
                'mgm_agent', CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mgm_agent')
                                  THEN has_function_privilege('mgm_agent', p.oid, 'EXECUTE') END
              ) AS roles,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN (${[...LISTS, ...HELPERS].map((f) => `'${f}'`).join(", ")})
        ORDER BY p.proname`,
    );
    expect(rows.map((r) => r.fn)).toEqual([...LISTS, ...HELPERS].sort());
    for (const row of rows) {
      const isList = (LISTS as readonly string[]).includes(row.fn);
      expect(row.definer, row.fn).toBe(isList);
      expect(row.config, row.fn).toEqual(["search_path=public, pg_temp"]);
      expect(row.volatility, row.fn).toBe("s");
      expect(row.public_execute, row.fn).toBe(false);
      expect(row.roles.authenticated, row.fn).toBe(isList);
      expect(row.roles.anon, row.fn).toBe(false);
      expect(row.roles.service_role, row.fn).toBe(false);
      expect(row.roles.supabase_auth_admin, row.fn).toBe(false);
      expect(row.roles.mgm_agent === null || row.roles.mgm_agent === false, row.fn).toBe(true);
    }
  });

  it("reads auth.sessions.not_after as Supabase Auth defines it", () => {
    expect(
      ownerRows<{ udt_name: string }>(
        `SELECT udt_name FROM information_schema.columns
          WHERE table_schema = 'auth' AND table_name = 'sessions' AND column_name = 'not_after'`,
      ),
    ).toEqual([{ udt_name: "timestamptz" }]);
  });

  it("refuses the anon key, an agent client's token and the service role", async () => {
    const anon = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false } });
    const agent = clientAs(await mintAgentJwt(U.superAdmin.userId));
    const svc = await serviceClient();
    for (const db of [anon, agent, svc]) {
      for (const [fn, args] of [
        ["fn_client_grants_list", {}],
        ["fn_client_grants_visible", {}],
        ["fn_client_grants_of_tenant", { _tenant_id: F.unit }],
      ] as const) {
        const { data, error } = await db.rpc(fn, args);
        expect(data, fn).toBeNull();
        expectRefused(error);
      }
    }
    // Nor may a signed-in caller run the helpers.
    for (const fn of HELPERS) {
      const { error } = await U.superAdmin.client.rpc(fn, { _user_id: U.peer.userId });
      expectRefused(error);
    }
  });

  // ── 2. The caller's own ───────────────────────────────────────────────────

  it("lists the caller's own unrevoked apps with kind, label and live sessions", async () => {
    expect(await listConnectedApps(U.peer.client)).toEqual([
      app({ clientId: listed, sessions: 2 }),
      app({ clientId: agentClient, kind: "agent", label: "Connected apps assistant", sessions: 1 }),
      app({ clientId: unlisted, kind: null, label: null }),
    ]);
    // The revoked consent is left out.
    expect(await listConnectedApps(U.manager.client)).toEqual([app({ clientId: listed })]);
    // A tenant's own list works the same.
    expect(await listConnectedApps(U.tenantOnly.client)).toEqual([app({ clientId: listed })]);
  });

  // ── 3. The Users page's rule ──────────────────────────────────────────────

  async function reached(user: TestUser): Promise<string[]> {
    // A super admin reaches everyone's apps, other suites' people included,
    // so only this fixture's people are compared.
    const mine = new Set(Object.values(U).map((u) => u.userId));
    const byUser = await listStaffConnectedApps(user.client);
    return [...byUser.keys()].filter((id) => mine.has(id)).sort();
  }
  const ids = (...keys: (keyof typeof EMAIL)[]) => keys.map((k) => U[k].userId).sort();

  it("lets a super admin reach every other person the Users page lists", async () => {
    expect(await reached(U.superAdmin)).toEqual(
      ids("scopedSuper", "superManager", "manager", "peer", "otherManager", "staffTenant", "noRows"),
    );
    // Each person's rows carry the same fields as the caller's own list.
    const byUser = await listStaffConnectedApps(U.superAdmin.client);
    expect(byUser.get(U.peer.userId)).toEqual([
      { ...app({ clientId: listed, sessions: 2 }), userId: U.peer.userId },
      { ...app({ clientId: agentClient, kind: "agent", label: "Connected apps assistant", sessions: 1 }), userId: U.peer.userId },
      { ...app({ clientId: unlisted, kind: null, label: null }), userId: U.peer.userId },
    ]);
  });

  it("lets an org manager reach their organization's managers only, never a super admin", async () => {
    expect(await reached(U.manager)).toEqual(ids("peer"));
    expect(await reached(U.peer)).toEqual(ids("manager"));
    expect(await reached(U.otherManager)).toEqual(ids("staffTenant"));
    // A super admin who also manages the organization reaches as a super admin.
    expect(await reached(U.superManager)).toEqual(
      ids("superAdmin", "scopedSuper", "manager", "peer", "otherManager", "staffTenant", "noRows"),
    );
  });

  it("reaches nobody for a tenant-only caller or a person with no rows", async () => {
    expect(await reached(U.tenantOnly)).toEqual([]);
    expect(await reached(U.noRows)).toEqual([]);
    expect(await reached(U.formerTenant)).toEqual([]);
  });

  // ── 4. A unit's tenants ───────────────────────────────────────────────────

  function accessIdOf(userId: string, tenantId: string): string {
    const [row] = ownerRows<{ id: string }>(
      `SELECT id FROM public.user_roles WHERE user_id = '${userId}' AND role = 'tenant' AND scope_id = '${tenantId}'`,
    );
    return row.id;
  }

  it("lists a unit's tenant-only people by access row, and no user id", async () => {
    const tenantAccess = accessIdOf(U.tenantOnly.userId, F.unit);
    for (const caller of [U.manager, U.superAdmin]) {
      expect(await listTenantConnectedApps(caller.client, F.unit)).toEqual({
        outcome: "ok",
        apps: [{ ...app({ clientId: listed }), accessId: tenantAccess }],
      });
    }
    const { data, error } = await U.manager.client.rpc("fn_client_grants_of_tenant", { _tenant_id: F.unit });
    expect(error).toBeNull();
    for (const row of data as Record<string, unknown>[]) {
      expect(Object.keys(row).sort()).toEqual(["access_id", "client_id", "granted_at", "kind", "label", "sessions"]);
      expect(Object.values(row)).not.toContain(U.tenantOnly.userId);
    }
  });

  it("refuses a caller who cannot access the unit's microgrid, and an unknown unit", async () => {
    for (const caller of [U.otherManager, U.tenantOnly, U.staffTenant, U.noRows]) {
      expect(await listTenantConnectedApps(caller.client, F.unit)).toEqual({ outcome: "forbidden" });
    }
    expect(await listTenantConnectedApps(U.manager.client, F.unknown)).toEqual({ outcome: "forbidden" });
    expect(await listTenantConnectedApps(U.superAdmin.client, F.unknown)).toEqual({ outcome: "not_found" });
  });

  it("refuses while community management is off for the unit's organization", async () => {
    const svc = await serviceClient();
    await insert(svc, "mgm_plugins", [{ org_id: F.org, plugin_name: "community-management", version: "1", enabled: false }]);
    try {
      expect(await listTenantConnectedApps(U.manager.client, F.unit)).toEqual({ outcome: "disabled" });
      // Access is still asked first.
      expect(await listTenantConnectedApps(U.otherManager.client, F.unit)).toEqual({ outcome: "forbidden" });
      // The other organization is unaffected.
      expect(await listTenantConnectedApps(U.otherManager.client, F.otherUnit)).toEqual({ outcome: "ok", apps: [] });
    } finally {
      const { error } = await svc.from("mgm_plugins").delete().eq("org_id", F.org).eq("plugin_name", "community-management");
      expect(error).toBeNull();
    }
    expect((await listTenantConnectedApps(U.manager.client, F.unit)).outcome).toBe("ok");
  });
});
