/**
 * client_app_end.test.ts — #273 (ACM A7), migration 20261201110000: an
 * administrator ends another person's connected app, through the wrappers
 * in src/lib/auth/connected-apps.ts and the database API.
 *
 *   1. The catalogs: both functions are SECURITY DEFINER, VOLATILE, with a
 *      pinned search_path, runnable by authenticated only (not PUBLIC, anon,
 *      service_role, supabase_auth_admin or mgm_agent); the database API
 *      refuses the anon key, an agent client's token and the service role.
 *   2. What an end does: every session of the app goes, the consent is
 *      revoked and an unused approval record is used up, and nothing of the
 *      person's other app or browser session; a second end answers
 *      ('ended', 0, false).
 *   3. The per-user rule (fn_client_app_end_for_user): a super admin ends
 *      the app of every other person the Users page lists, another super
 *      admin included; an org manager ends only another org manager of their
 *      organization, never a super admin (one whose row carries a scope_id,
 *      or one who also holds an org_manager row), another organization's
 *      manager, a person with no rows or a tenant; nobody ends their own
 *      (42501, DETAIL self); a tenant-only caller ends nobody's. A refusal
 *      ends nothing.
 *   4. The unit path (fn_client_app_end_for_tenant_access): by access row,
 *      only a person whose rows are all tenant rows, on a unit whose
 *      microgrid the caller can access, while community management is on;
 *      the caller's own row is refused with DETAIL self.
 *
 * Consents, sessions and approval records are written as the database
 * owner, for clients made through Supabase Auth's admin API, so no sign-in
 * is needed; client_sessions_end.test.ts pins the shapes of auth.sessions
 * and auth.oauth_consents.
 *
 * Opt-out: SKIP_RLS_TESTS=1, for running without a local Supabase.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { endStaffConnectedApp, endTenantConnectedApp } from "@/lib/auth/connected-apps";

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
  org: "7e4c0000-0000-4000-8000-000000000001",
  otherOrg: "7e4c0000-0000-4000-8000-000000000002",
  community: "7e4c0000-0000-4000-8001-000000000001",
  otherCommunity: "7e4c0000-0000-4000-8001-000000000002",
  microgrid: "7e4c0000-0000-4000-8002-000000000001",
  otherMicrogrid: "7e4c0000-0000-4000-8002-000000000002",
  unit: "7e4c0000-0000-4000-8005-000000000001",
  otherUnit: "7e4c0000-0000-4000-8005-000000000002",
  unknown: "7e4c0000-0000-4000-80ff-000000000001",
};
const ORG_IDS = [F.org, F.otherOrg];

const EMAIL = {
  superAdmin: "client-app-end-super-admin@test.local",
  otherSuper: "client-app-end-other-super@test.local",
  scopedSuper: "client-app-end-scoped-super@test.local",
  superManager: "client-app-end-super-manager@test.local",
  manager: "client-app-end-manager@test.local",
  peer: "client-app-end-peer@test.local",
  otherManager: "client-app-end-other-manager@test.local",
  staffTenant: "client-app-end-staff-tenant@test.local",
  rentingManager: "client-app-end-renting-manager@test.local",
  tenantOnly: "client-app-end-tenant-only@test.local",
  otherTenant: "client-app-end-other-tenant@test.local",
  noRows: "client-app-end-no-rows@test.local",
};
const ALL_EMAILS = Object.values(EMAIL);
const FUNCTIONS = ["fn_client_app_end_for_tenant_access", "fn_client_app_end_for_user"] as const;

type Who = keyof typeof EMAIL;
let U: Record<Who, TestUser>;
let app = ""; // the operator client every person has connected
let other = ""; // a second client, which an end of the first leaves alone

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

const ids = (who: readonly Who[]) => who.map((w) => `'${U[w].userId}'`).join(", ");

/**
 * Every person connected to both clients afresh: an unrevoked consent each,
 * two sessions of `app`, one of `other`, a browser session, and an unused
 * approval record for `app`.
 */
function connectEveryone(): void {
  const people = Object.keys(U) as Who[];
  const values = (fn: (id: string) => string) => people.map((w) => fn(U[w].userId)).join(", ");
  // One command: the CLI runs each query as one prepared statement.
  owner(
    `DO $$ BEGIN
     DELETE FROM auth.sessions WHERE user_id IN (${ids(people)});
     DELETE FROM auth.oauth_consents WHERE user_id IN (${ids(people)});
     DELETE FROM public.mgm_client_approvals WHERE user_id IN (${ids(people)});
     INSERT INTO auth.oauth_consents (id, user_id, client_id, scopes, granted_at)
       VALUES ${values((u) => `('${randomUUID()}', '${u}', '${app}', 'email', now()), ('${randomUUID()}', '${u}', '${other}', 'email', now())`)};
     INSERT INTO auth.sessions (id, user_id, oauth_client_id, created_at, updated_at, aal)
       VALUES ${values(
         (u) =>
           `('${randomUUID()}', '${u}', '${app}', now(), now(), 'aal1'), ('${randomUUID()}', '${u}', '${app}', now(), now(), 'aal1'),
            ('${randomUUID()}', '${u}', '${other}', now(), now(), 'aal1'), ('${randomUUID()}', '${u}', NULL, now(), now(), 'aal1')`,
       )};
     INSERT INTO public.mgm_client_approvals (user_id, client_id) VALUES ${values((u) => `('${u}', '${app}')`)};
     END $$`,
  );
}

type State = { appSessions: number; otherSessions: number; browserSessions: number; appConsent: boolean; otherConsent: boolean; unusedApprovals: number };

/** What `who` still has: sessions of each client and of the browser, live consents, unused approvals of `app`. */
function stateOf(who: Who): State {
  const id = U[who].userId;
  const [row] = ownerRows<State>(
    `SELECT
       (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${id}' AND oauth_client_id = '${app}') AS "appSessions",
       (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${id}' AND oauth_client_id = '${other}') AS "otherSessions",
       (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${id}' AND oauth_client_id IS NULL) AS "browserSessions",
       EXISTS (SELECT 1 FROM auth.oauth_consents WHERE user_id = '${id}' AND client_id = '${app}' AND revoked_at IS NULL) AS "appConsent",
       EXISTS (SELECT 1 FROM auth.oauth_consents WHERE user_id = '${id}' AND client_id = '${other}' AND revoked_at IS NULL) AS "otherConsent",
       (SELECT count(*)::int FROM public.mgm_client_approvals WHERE user_id = '${id}' AND client_id = '${app}' AND used_at IS NULL) AS "unusedApprovals"`,
  );
  return row;
}

const UNTOUCHED: State = { appSessions: 2, otherSessions: 1, browserSessions: 1, appConsent: true, otherConsent: true, unusedApprovals: 1 };
const ENDED: State = { appSessions: 0, otherSessions: 1, browserSessions: 1, appConsent: false, otherConsent: true, unusedApprovals: 0 };

function accessIdOf(who: Who, tenantId: string): string {
  const [row] = ownerRows<{ id: string }>(
    `SELECT id FROM public.user_roles WHERE user_id = '${U[who].userId}' AND role = 'tenant' AND scope_id = '${tenantId}'`,
  );
  return row.id;
}

function expectRefused(error: { code?: string; message?: string } | null): void {
  expect(
    error?.code === "42501" || error?.message?.toLowerCase().includes("permission denied") || error?.code === "PGRST202",
    JSON.stringify(error),
  ).toBe(true);
}

async function removeFixture(): Promise<void> {
  await cleanupTestData({ orgIds: ORG_IDS, userEmails: ALL_EMAILS });
}

describe.skipIf(skip)("connected apps: an administrator ends another person's app (#273)", { timeout: 240_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await removeFixture();
    const svc = await serviceClient();

    await insert(svc, "organizations", [
      { id: F.org, name: "Client app end org" },
      { id: F.otherOrg, name: "Client app end other org" },
    ]);
    await insert(svc, "communities", [
      { id: F.community, org_id: F.org, name: "Client app end community" },
      { id: F.otherCommunity, org_id: F.otherOrg, name: "Client app end other community" },
    ]);
    await insert(svc, "microgrids", [
      { id: F.microgrid, community_id: F.community, name: "Client app end grid", currency: "UGX", timezone: "Africa/Kampala" },
      { id: F.otherMicrogrid, community_id: F.otherCommunity, name: "Client app end other grid", currency: "UGX", timezone: "Africa/Kampala" },
    ]);
    await insert(svc, "tenants", [
      { id: F.unit, microgrid_id: F.microgrid, display_name: "Unit A", unit_label: "A1", primary_phone: "+256700000401" },
      { id: F.otherUnit, microgrid_id: F.otherMicrogrid, display_name: "Unit O", unit_label: "O1", primary_phone: "+256700000402" },
    ]);

    const made = await Promise.all([
      createTestUser({ email: EMAIL.superAdmin, role: "super_admin" }),
      createTestUser({ email: EMAIL.otherSuper, role: "super_admin" }),
      // The role and scope-type CHECK lets a super_admin row carry a scope_id.
      createTestUser({ email: EMAIL.scopedSuper, role: null, extraRoles: [{ role: "super_admin", scopeType: "org", scopeId: F.org }] }),
      createTestUser({ email: EMAIL.superManager, role: "super_admin", extraRoles: [{ role: "org_manager", scopeType: "org", scopeId: F.org }] }),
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
      // A manager of this organization who rents a unit here.
      createTestUser({
        email: EMAIL.rentingManager,
        role: "org_manager",
        scopeId: F.org,
        extraRoles: [{ role: "tenant", scopeType: "tenant", scopeId: F.unit }],
      }),
      createTestUser({ email: EMAIL.tenantOnly, role: "tenant", scopeType: "tenant", scopeId: F.unit }),
      createTestUser({ email: EMAIL.otherTenant, role: "tenant", scopeType: "tenant", scopeId: F.otherUnit }),
      createTestUser({ email: EMAIL.noRows, role: null }),
    ]);
    const keys = Object.keys(EMAIL) as Who[];
    U = Object.fromEntries(keys.map((k, i) => [k, made[i]])) as Record<Who, TestUser>;

    app = await makeClient("client-app-end-cli");
    other = await makeClient("client-app-end-assistant");
    await insert(svc, "mgm_clients", [
      { client_id: app, kind: "operator", label: "Client app end CLI" },
      { client_id: other, kind: "agent", label: "Client app end assistant" },
    ]);
  }, 180_000);

  beforeEach(() => connectEveryone(), 60_000);

  afterAll(async () => {
    const svc = await serviceClient();
    if (U) {
      owner(`DELETE FROM auth.oauth_consents WHERE user_id IN (${ids(Object.keys(U) as Who[])})`);
    }
    for (const id of [app, other].filter(Boolean)) {
      await svc.from("mgm_clients").delete().eq("client_id", id);
      await authAdmin("DELETE", `/admin/oauth/clients/${id}`);
    }
    await removeFixture();
  }, 60_000);

  // ── 1. Catalogs and refusals ──────────────────────────────────────────────

  it("grants both functions to authenticated only", () => {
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
        WHERE n.nspname = 'public' AND p.proname IN (${FUNCTIONS.map((f) => `'${f}'`).join(", ")})
        ORDER BY p.proname`,
    );
    expect(rows.map((r) => r.fn)).toEqual([...FUNCTIONS]);
    for (const row of rows) {
      expect(row.definer, row.fn).toBe(true);
      expect(row.config, row.fn).toEqual(["search_path=public, pg_temp"]);
      expect(row.volatility, row.fn).toBe("v");
      expect(row.public_execute, row.fn).toBe(false);
      expect(row.roles.authenticated, row.fn).toBe(true);
      expect(row.roles.anon, row.fn).toBe(false);
      expect(row.roles.service_role, row.fn).toBe(false);
      expect(row.roles.supabase_auth_admin, row.fn).toBe(false);
      expect(row.roles.mgm_agent === null || row.roles.mgm_agent === false, row.fn).toBe(true);
    }
    // fn_client_sessions_end stays the service role's alone.
    const [ends] = ownerRows<{ authenticated: boolean; service_role: boolean }>(
      `SELECT has_function_privilege('authenticated', 'public.fn_client_sessions_end(uuid, uuid, uuid)', 'EXECUTE') AS authenticated,
              has_function_privilege('service_role', 'public.fn_client_sessions_end(uuid, uuid, uuid)', 'EXECUTE') AS service_role`,
    );
    expect(ends).toEqual({ authenticated: false, service_role: true });
  });

  it("refuses the anon key, an agent client's token and the service role, and ends nothing", async () => {
    const anon = createClient(LOCAL_SUPABASE_URL, testAnonKey()!, { auth: { persistSession: false } });
    const agent = clientAs(await mintAgentJwt(U.superAdmin.userId));
    const svc = await serviceClient();
    const access = accessIdOf("tenantOnly", F.unit);
    for (const db of [anon, agent, svc]) {
      const byUser = await db.rpc("fn_client_app_end_for_user", { _user_id: U.peer.userId, _client_id: app });
      expect(byUser.data).toBeNull();
      expectRefused(byUser.error);
      const byAccess = await db.rpc("fn_client_app_end_for_tenant_access", { _tenant_id: F.unit, _access_id: access, _client_id: app });
      expect(byAccess.data).toBeNull();
      expectRefused(byAccess.error);
    }
    expect(stateOf("peer")).toEqual(UNTOUCHED);
    expect(stateOf("tenantOnly")).toEqual(UNTOUCHED);
  });

  // ── 2. What an end does ──────────────────────────────────────────────────

  it("ends every session of the app, revokes its consent and uses up its approval, and nothing else", async () => {
    expect(await endStaffConnectedApp(U.manager.client, U.peer.userId, app)).toEqual({
      outcome: "ended",
      sessionsEnded: 2,
      consentRevoked: true,
    });
    expect(stateOf("peer")).toEqual(ENDED);
    // A second end finds nothing left to end.
    expect(await endStaffConnectedApp(U.manager.client, U.peer.userId, app)).toEqual({
      outcome: "ended",
      sessionsEnded: 0,
      consentRevoked: false,
    });
    expect(stateOf("peer")).toEqual(ENDED);
    // The caller's own are untouched.
    expect(stateOf("manager")).toEqual(UNTOUCHED);
  });

  it("refuses a NULL person or client with 22004", async () => {
    for (const args of [
      { _user_id: null, _client_id: app },
      { _user_id: U.peer.userId, _client_id: null },
    ]) {
      const { error } = await U.superAdmin.client.rpc("fn_client_app_end_for_user", args as never);
      expect(error?.code).toBe("22004");
    }
    const { error } = await U.manager.client.rpc("fn_client_app_end_for_tenant_access", {
      _tenant_id: F.unit,
      _access_id: null,
      _client_id: app,
    } as never);
    expect(error?.code).toBe("22004");
    expect(stateOf("peer")).toEqual(UNTOUCHED);
  });

  // ── 3. The per-user rule ─────────────────────────────────────────────────

  const MATRIX: [caller: Who, ends: Who[], refused: Who[]][] = [
    [
      "superAdmin",
      ["otherSuper", "scopedSuper", "superManager", "manager", "peer", "otherManager", "staffTenant", "rentingManager", "noRows"],
      ["tenantOnly", "otherTenant"],
    ],
    // A super admin who also manages the organization reaches as a super admin.
    ["superManager", ["superAdmin", "scopedSuper", "otherManager", "noRows"], ["tenantOnly"]],
    ["manager", ["peer", "rentingManager"], ["superAdmin", "otherSuper", "scopedSuper", "superManager", "otherManager", "staffTenant", "tenantOnly", "noRows"]],
    ["otherManager", ["staffTenant"], ["manager", "peer", "superAdmin", "tenantOnly"]],
    ["tenantOnly", [], ["peer", "manager", "otherTenant", "superAdmin"]],
    ["noRows", [], ["peer", "manager", "tenantOnly"]],
  ];

  it.each(MATRIX)("lets %s end the apps of exactly the people the rule reaches", async (caller, ends, refused) => {
    for (const target of refused) {
      expect(await endStaffConnectedApp(U[caller].client, U[target].userId, app), `${caller} → ${target}`).toEqual({
        outcome: "forbidden",
      });
      expect(stateOf(target), `${caller} → ${target}`).toEqual(UNTOUCHED);
    }
    for (const target of ends) {
      expect(await endStaffConnectedApp(U[caller].client, U[target].userId, app), `${caller} → ${target}`).toMatchObject({
        outcome: "ended",
        sessionsEnded: 2,
        consentRevoked: true,
      });
      expect(stateOf(target), `${caller} → ${target}`).toEqual(ENDED);
    }
  });

  it("refuses everyone their own id with DETAIL self, and a person who does not exist like any other refusal", async () => {
    for (const who of ["superAdmin", "manager", "tenantOnly"] as const) {
      const { error } = await U[who].client.rpc("fn_client_app_end_for_user", { _user_id: U[who].userId, _client_id: app });
      expect(error?.code, who).toBe("42501");
      expect(error?.details, who).toBe("self");
      expect(stateOf(who)).toEqual(UNTOUCHED);
    }
    expect(await endStaffConnectedApp(U.superAdmin.client, F.unknown, app)).toEqual({ outcome: "forbidden" });
  });

  // ── 4. The unit path ─────────────────────────────────────────────────────

  it("ends a tenant-only person's app by their access row, for a manager or a super admin", async () => {
    const access = accessIdOf("tenantOnly", F.unit);
    expect(await endTenantConnectedApp(U.manager.client, F.unit, access, app)).toEqual({
      outcome: "ended",
      sessionsEnded: 2,
      consentRevoked: true,
    });
    expect(stateOf("tenantOnly")).toEqual(ENDED);
    expect(await endTenantConnectedApp(U.manager.client, F.unit, access, app)).toEqual({
      outcome: "ended",
      sessionsEnded: 0,
      consentRevoked: false,
    });
    connectEveryone();
    expect(await endTenantConnectedApp(U.superAdmin.client, F.unit, access, app)).toMatchObject({ outcome: "ended", sessionsEnded: 2 });
  });

  it("ends nothing for a person who holds a staff row, answering as for nothing connected, and refuses the caller's own row with DETAIL self", async () => {
    // The answer a tenant-only person with nothing connected gets, so it does not say who holds a staff row.
    expect(await endTenantConnectedApp(U.manager.client, F.unit, accessIdOf("staffTenant", F.unit), app)).toEqual({
      outcome: "ended",
      sessionsEnded: 0,
      consentRevoked: false,
    });
    expect(stateOf("staffTenant")).toEqual(UNTOUCHED);
    // Self is answered before the staff rule: the renting manager is not tenant-only either.
    expect(await endTenantConnectedApp(U.rentingManager.client, F.unit, accessIdOf("rentingManager", F.unit), app)).toEqual({
      outcome: "self",
    });
    expect(stateOf("rentingManager")).toEqual(UNTOUCHED);
  });

  it("refuses a caller who cannot access the unit's microgrid before anything else", async () => {
    const access = accessIdOf("tenantOnly", F.unit);
    for (const caller of ["otherManager", "staffTenant", "tenantOnly", "noRows"] as const) {
      expect(await endTenantConnectedApp(U[caller].client, F.unit, access, app), caller).toEqual({ outcome: "forbidden" });
    }
    // An unknown unit answers alike to them, and as not found to a super admin.
    expect(await endTenantConnectedApp(U.manager.client, F.unknown, access, app)).toEqual({ outcome: "forbidden" });
    expect(await endTenantConnectedApp(U.superAdmin.client, F.unknown, access, app)).toEqual({ outcome: "tenant_not_found" });
    expect(stateOf("tenantOnly")).toEqual(UNTOUCHED);
  });

  it("refuses an access row that is not a tenant row of that unit", async () => {
    // Another unit's tenant, named beside this unit.
    expect(await endTenantConnectedApp(U.superAdmin.client, F.unit, accessIdOf("otherTenant", F.otherUnit), app)).toEqual({
      outcome: "access_not_found",
    });
    // A staff row's id.
    const [staffRow] = ownerRows<{ id: string }>(`SELECT id FROM public.user_roles WHERE user_id = '${U.peer.userId}'`);
    expect(await endTenantConnectedApp(U.manager.client, F.unit, staffRow.id, app)).toEqual({ outcome: "access_not_found" });
    expect(await endTenantConnectedApp(U.manager.client, F.unit, F.unknown, app)).toEqual({ outcome: "access_not_found" });
    expect(stateOf("otherTenant")).toEqual(UNTOUCHED);
    expect(stateOf("peer")).toEqual(UNTOUCHED);
  });

  it("refuses while community management is off for the unit's organization", async () => {
    const svc = await serviceClient();
    const access = accessIdOf("tenantOnly", F.unit);
    await insert(svc, "mgm_plugins", [{ org_id: F.org, plugin_name: "community-management", version: "1", enabled: false }]);
    try {
      expect(await endTenantConnectedApp(U.manager.client, F.unit, access, app)).toEqual({ outcome: "disabled" });
      // Access is still asked first.
      expect(await endTenantConnectedApp(U.otherManager.client, F.unit, access, app)).toEqual({ outcome: "forbidden" });
      expect(stateOf("tenantOnly")).toEqual(UNTOUCHED);
    } finally {
      const { error } = await svc.from("mgm_plugins").delete().eq("org_id", F.org).eq("plugin_name", "community-management");
      expect(error).toBeNull();
    }
    // The per-user path asks no plugin: the organization directory is core.
    await insert(svc, "mgm_plugins", [{ org_id: F.org, plugin_name: "community-management", version: "1", enabled: false }]);
    try {
      expect(await endStaffConnectedApp(U.manager.client, U.peer.userId, app)).toMatchObject({ outcome: "ended" });
    } finally {
      await svc.from("mgm_plugins").delete().eq("org_id", F.org).eq("plugin_name", "community-management");
    }
  });
});
