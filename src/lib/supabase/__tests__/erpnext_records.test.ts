/**
 * erpnext_records.test.ts (migrations 20261214100000 and 20261214110000, RFC
 * #494 § 3.1, § 4.3, § 5.1)
 *
 * Verifies, against a live local Supabase through PostgREST, the ERPNext
 * plugin's records:
 *   - the three tables' columns, privileges and policies: staff of the
 *     organization read the connection and the postings; nobody reads the
 *     secret through the API, the service role included; no API role writes
 *     any of them; anon and an agent token hold nothing;
 *   - fn_erpnext_save_connection checks the caller, the organization, the
 *     plugin and then its arguments, in that order; stores the secret
 *     encrypted; changes nothing when the same connection is saved again;
 *     makes a changed connection unverified; needs the secret again when
 *     the address changes; and refuses a change of address or company once
 *     something was posted;
 *   - fn_erpnext_connection_verified is the service role's, takes a staff
 *     actor, and marks only the version that was tested;
 *   - fn_erpnext_save_selection needs a connection, a verified one to turn
 *     anything on, customers for invoices, a cut-over date for invoices and,
 *     since 20261214120000, a cut-over date for customers too and a saved
 *     mapping for invoices, and takes neither a mode outside its list nor
 *     "post";
 *   - fn_erpnext_connection_secret (20261214110000) is the service role's
 *     alone, answers the secret only for the version, address and key that
 *     are stored, NULL otherwise, and refuses while the plugin is off.
 *
 * Self-fixturing; honors `SKIP_RLS_TESTS=1` for runs without local Supabase.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertEnvironmentReady,
  shouldSkip,
  serviceClient,
  cleanupTestData,
  createTestUser,
  clientAs,
  mintAgentJwt,
  runAsDatabaseOwner,
  testAnonKey,
  type TestUser,
} from "./rls.helpers";
import { ERPNEXT_PLUGIN_NAME, ERPNEXT_PLUGIN_VERSION } from "@/lib/plugins/bundled";

const skip = shouldSkip();
const desc = skip ? describe.skip : describe;

if (skip) {
  console.log("[erpnext_records] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `e2900000-0000-4000-80${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  org: id(0, 1),
  // On, with no connection saved.
  orgEmpty: id(0, 2),
  // The plugin is off (no row), with staff of its own.
  orgOff: id(0, 3),
  comm: id(1, 1),
  mg: id(2, 1),
  tenant: id(5, 1),
  bill: id(7, 1),
};

const EMAIL = {
  manager: `erp-mgr-${Date.now()}@test.local`,
  emptyManager: `erp-empty-${Date.now()}@test.local`,
  offManager: `erp-off-${Date.now()}@test.local`,
  tenant: `erp-tenant-${Date.now()}@test.local`,
};

let manager: TestUser;
let emptyManager: TestUser;
let offManager: TestUser;
let tenantUser: TestUser;
let svc: SupabaseClient;

type Connection = {
  org_id: string;
  base_url: string;
  company: string;
  api_key: string;
  version: number;
  verified_at: string | null;
  verified_version: number | null;
  customers_mode: string;
  invoices_mode: string;
  cutover_date: string | null;
};
type RpcError = { code?: string; message?: string; details?: string } | null;

const GOOD = {
  _base_url: "https://books.example.test",
  _company: "Example Company Ltd",
  _api_key: "abc123key",
  _api_secret: "s3cret-value",
};

function save(client: SupabaseClient, orgId: string, args: Record<string, unknown> = {}) {
  return client.rpc("fn_erpnext_save_connection", { _org_id: orgId, ...GOOD, ...args });
}

function select(client: SupabaseClient, orgId: string, customers: string, invoices: string, cutover: string | null = null) {
  return client.rpc("fn_erpnext_save_selection", {
    _org_id: orgId,
    _customers_mode: customers,
    _invoices_mode: invoices,
    _cutover_date: cutover,
  });
}

function verified(client: SupabaseClient, orgId: string, version: number, ok: boolean, actor: string) {
  return client.rpc("fn_erpnext_connection_verified", { _org_id: orgId, _version: version, _ok: ok, _actor: actor });
}

function secretOf(client: SupabaseClient, orgId: string, version: number, baseUrl: string, apiKey: string) {
  return client.rpc("fn_erpnext_connection_secret", {
    _org_id: orgId,
    _version: version,
    _base_url: baseUrl,
    _api_key: apiKey,
  });
}

async function connection(orgId: string): Promise<Connection | null> {
  const { data, error } = await svc.from("erpnext_connections").select("*").eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Connection | null;
}

function expectRefused(error: RpcError, code: string, detail: string) {
  expect(error?.details, JSON.stringify(error)).toBe(detail);
  expect(error?.code).toBe(code);
}

function expectDenied(error: RpcError) {
  expect(
    error?.code === "42501" || error?.code === "PGRST202" || error?.message?.toLowerCase().includes("permission denied"),
    JSON.stringify(error),
  ).toBe(true);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(result.output);
  const parsed = JSON.parse(result.stdout) as T[] | { rows?: T[] };
  return Array.isArray(parsed) ? parsed : (parsed.rows ?? []);
}

async function turnOn(orgId: string): Promise<void> {
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: orgId, plugin_name: ERPNEXT_PLUGIN_NAME, version: ERPNEXT_PLUGIN_VERSION, enabled: true }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[erpnext_records] plugin: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.org, F.orgEmpty, F.orgOff], userEmails: Object.values(EMAIL) });
}

desc("20261214100000_erpnext_records.sql", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();
    for (const [orgId, name] of [
      [F.org, "ERPNext Org"],
      [F.orgEmpty, "ERPNext Empty Org"],
      [F.orgOff, "ERPNext Off Org"],
    ]) {
      const { error } = await svc.from("organizations").insert({ id: orgId, name });
      if (error) throw new Error(error.message);
    }
    const rows: [string, Record<string, unknown>][] = [
      ["communities", { id: F.comm, org_id: F.org, name: "ERPNext Comm" }],
      ["microgrids", { id: F.mg, community_id: F.comm, name: "ERPNext MG" }],
      ["tenants", { id: F.tenant, microgrid_id: F.mg, display_name: "ERPNext Tenant", primary_phone: "+256700000901" }],
    ];
    for (const [table, row] of rows) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[erpnext_records] ${table}: ${error.message}`);
    }
    await turnOn(F.org);
    await turnOn(F.orgEmpty);
    manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: F.org });
    emptyManager = await createTestUser({ email: EMAIL.emptyManager, role: "org_manager", scopeId: F.orgEmpty });
    offManager = await createTestUser({ email: EMAIL.offManager, role: "org_manager", scopeId: F.orgOff });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.tenant });
  }, 90_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── The tables ─────────────────────────────────────────────────────────────

  // The sweeps read every erpnext_ table, so a new one fails here until it
  // is placed; the mapping's four (20261214120000) are pinned in detail by
  // erpnext_mapping.test.ts, and erpnext_sync_state (20261215100000) by
  // erpnext_sync.test.ts, which also pins the postings' columns that
  // migration added.
  it("pins the tables' columns, and that the mapping's four and the sync state are the only other erpnext_ tables", () => {
    const rows = ownerRows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name LIKE 'erpnext\\_%' ORDER BY table_name, column_name`,
    );
    const actual: Record<string, string[]> = {};
    for (const r of rows) (actual[r.table_name] ??= []).push(r.column_name);
    expect(Object.keys(actual)).toEqual([
      "erpnext_connection_secrets",
      "erpnext_connections",
      "erpnext_mapping_cost_centers",
      "erpnext_mapping_history",
      "erpnext_mapping_tier_items",
      "erpnext_mappings",
      "erpnext_postings",
      "erpnext_sync_state",
    ]);
    delete actual.erpnext_mapping_cost_centers;
    delete actual.erpnext_mapping_history;
    delete actual.erpnext_mapping_tier_items;
    delete actual.erpnext_mappings;
    expect(actual.erpnext_sync_state).toEqual(["last_attempt_at", "last_code", "last_ok_at", "org_id", "scan_after_id"]);
    delete actual.erpnext_sync_state;
    expect(actual).toEqual({
      erpnext_connection_secrets: ["org_id", "secret_encrypted"],
      erpnext_connections: [
        "api_key", "base_url", "company", "created_at", "customers_mode", "cutover_date", "invoices_mode",
        "org_id", "updated_at", "updated_by", "verified_at", "verified_version", "version",
      ],
      erpnext_postings: [
        "attempt_count", "connection_version", "create_base_url", "create_company", "created_at", "customer_posting_id",
        "id", "kind", "last_error_code", "lease_expires_at", "mapping_version", "next_retry_at", "org_id", "posted_at",
        "posted_total", "remote_doctype", "remote_name", "retried_at", "retried_by", "run_id", "source_id", "status",
        "updated_at",
      ],
    });
  });

  it("no API role writes the tables, nobody is granted the secrets, and anon and mgm_agent hold nothing", () => {
    const rows = ownerRows<{ table_name: string; grantee: string; privileges: string }>(
      `SELECT c.relname AS table_name, r.rolname AS grantee,
              string_agg(p.privilege, ',' ORDER BY p.privilege) AS privileges
         FROM pg_class c
         CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role'), ('mgm_agent')) AS r(rolname)
         CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(privilege)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'erpnext\\_%' AND c.relkind = 'r'
          AND has_table_privilege(r.rolname, c.oid, p.privilege)
        GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    expect(rows).toEqual([
      { table_name: "erpnext_connections", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_connections", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_mapping_cost_centers", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_mapping_cost_centers", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_mapping_history", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_mapping_history", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_mapping_tier_items", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_mapping_tier_items", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_mappings", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_mappings", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_postings", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_postings", grantee: "service_role", privileges: "SELECT" },
      { table_name: "erpnext_sync_state", grantee: "authenticated", privileges: "SELECT" },
      { table_name: "erpnext_sync_state", grantee: "service_role", privileges: "SELECT" },
    ]);
  });

  it("has row-level security on every erpnext_ table, one staff read policy on each but the secrets, and none on the secrets", () => {
    const rls = ownerRows<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'erpnext\\_%' AND relkind = 'r' ORDER BY 1`,
    );
    expect(rls.every((r) => r.relrowsecurity)).toBe(true);
    expect(rls).toHaveLength(8);
    const policies = ownerRows<{ tablename: string; cmd: string; roles: string }>(
      `SELECT tablename, cmd, array_to_string(roles, ',') AS roles FROM pg_policies
        WHERE schemaname = 'public' AND tablename LIKE 'erpnext\\_%' ORDER BY 1`,
    );
    expect(policies).toEqual([
      { tablename: "erpnext_connections", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_mapping_cost_centers", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_mapping_history", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_mapping_tier_items", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_mappings", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_postings", cmd: "SELECT", roles: "authenticated" },
      { tablename: "erpnext_sync_state", cmd: "SELECT", roles: "authenticated" },
    ]);
  });

  // ── Saving a connection ────────────────────────────────────────────────────

  it("refuses anon, a tenant, another organization's manager and a disabled plugin, in that order, and writes nothing", async () => {
    expectDenied((await save(clientAs(testAnonKey()!), F.org)).error);
    expectDenied((await save(clientAs(await mintAgentJwt(manager.userId)), F.org)).error);
    expectDenied((await save(svc, F.org)).error);

    expectRefused((await save(tenantUser.client, F.org)).error, "42501", "erpnext_forbidden");
    expectRefused((await save(emptyManager.client, F.org)).error, "42501", "erpnext_forbidden");
    // Not staff of an organization whose plugin is off: forbidden, not disabled.
    expectRefused((await save(manager.client, F.orgOff)).error, "42501", "erpnext_forbidden");
    // Its own staff, with the plugin off, and arguments that are also wrong.
    expectRefused((await save(offManager.client, F.orgOff, { _base_url: "http://x" })).error, "55000", "erpnext_disabled");

    expect(await connection(F.org)).toBeNull();
    expect(await connection(F.orgOff)).toBeNull();
  });

  it.each([
    ["an http address", { _base_url: "http://books.example.test" }, "erpnext_invalid_base_url"],
    ["an address with credentials", { _base_url: "https://user:pw@books.example.test" }, "erpnext_invalid_base_url"],
    ["an address with a query", { _base_url: "https://books.example.test/?a=1" }, "erpnext_invalid_base_url"],
    ["an address with a fragment", { _base_url: "https://books.example.test/#x" }, "erpnext_invalid_base_url"],
    ["an address with a space", { _base_url: "https://books.example .test" }, "erpnext_invalid_base_url"],
    ["no address", { _base_url: null }, "erpnext_invalid_base_url"],
    ["an empty company", { _company: "   " }, "erpnext_invalid_company"],
    ["a company over 140 characters", { _company: "c".repeat(141) }, "erpnext_invalid_company"],
    ["an empty key", { _api_key: "" }, "erpnext_invalid_api_key"],
    ["a key with a space", { _api_key: "abc 123" }, "erpnext_invalid_api_key"],
    ["an empty secret", { _api_secret: "" }, "erpnext_invalid_api_secret"],
    ["a secret over 200 characters", { _api_secret: "s".repeat(201) }, "erpnext_invalid_api_secret"],
    ["a secret with a trailing space", { _api_secret: "s3cret-value " }, "erpnext_invalid_api_secret"],
    ["a secret with a character outside a key's", { _api_secret: "s3cret/value" }, "erpnext_invalid_api_secret"],
    ["no secret on the first save", { _api_secret: null }, "erpnext_secret_required"],
  ])("refuses %s", async (_label, args, detail) => {
    const { error } = await save(manager.client, F.org, args as Record<string, unknown>);
    expectRefused(error, "22023", detail);
    expect(await connection(F.org)).toBeNull();
  });

  it("saves the first connection as version 1, unverified, with nothing selected, and the secret encrypted", async () => {
    const { data, error } = await save(manager.client, F.org, { _base_url: " https://books.example.test/ ", _company: " Example Company Ltd " });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      org_id: F.org,
      base_url: "https://books.example.test",
      company: "Example Company Ltd",
      api_key: "abc123key",
      version: 1,
      verified_at: null,
      verified_version: null,
      customers_mode: "off",
      invoices_mode: "off",
      cutover_date: null,
      updated_by: manager.userId,
    });
    const [stored] = ownerRows<{ plain: boolean; decrypted: string }>(
      `SELECT encode(secret_encrypted, 'escape') LIKE '%s3cret-value%' AS plain,
              public.fn_ems_decrypt_secret(secret_encrypted) AS decrypted
         FROM public.erpnext_connection_secrets WHERE org_id = '${F.org}'`,
    );
    expect(stored).toEqual({ plain: false, decrypted: "s3cret-value" });
  });

  it("staff read their own connection; the secret is read by nobody through the API", async () => {
    const own = await manager.client.from("erpnext_connections").select("org_id, api_key").eq("org_id", F.org);
    expect(own.data).toEqual([{ org_id: F.org, api_key: "abc123key" }]);
    for (const client of [emptyManager.client, tenantUser.client]) {
      const other = await client.from("erpnext_connections").select("org_id").eq("org_id", F.org);
      expect(other.data ?? []).toEqual([]);
    }
    expectDenied((await clientAs(await mintAgentJwt(manager.userId)).from("erpnext_connections").select("org_id")).error);
    for (const client of [manager.client, svc, clientAs(testAnonKey()!)]) {
      const secret = await client.from("erpnext_connection_secrets").select("org_id");
      expectDenied(secret.error);
    }
  });

  it("the same connection saved again changes nothing, with or without the secret left out", async () => {
    const before = await connection(F.org);
    const again = await save(manager.client, F.org, { _api_secret: null });
    expect(again.error).toBeNull();
    expect(await connection(F.org)).toEqual(before);
  });

  // ── Verifying ──────────────────────────────────────────────────────────────

  it("only the service role records a test's result, for a staff actor, the plugin on and the version tested", async () => {
    expectDenied((await verified(manager.client, F.org, 1, true, manager.userId)).error);
    expectRefused((await verified(svc, F.org, 1, true, tenantUser.userId)).error, "42501", "erpnext_forbidden");
    expectRefused((await verified(svc, F.org, 1, true, emptyManager.userId)).error, "42501", "erpnext_forbidden");
    expectRefused((await verified(svc, F.orgOff, 1, true, offManager.userId)).error, "55000", "erpnext_disabled");
    expectRefused((await verified(svc, F.orgEmpty, 1, true, emptyManager.userId)).error, "55000", "erpnext_not_connected");
    expectRefused((await verified(svc, F.org, 2, true, manager.userId)).error, "55000", "erpnext_connection_changed");
    expect((await connection(F.org))?.verified_version).toBeNull();
  });

  // ── Reading the secret ─────────────────────────────────────────────────────

  it("only the service role may run fn_erpnext_connection_secret", async () => {
    const [grants] = ownerRows<Record<string, boolean>>(
      `SELECT ${["anon", "authenticated", "service_role", "mgm_agent"]
        .map((r) => `has_function_privilege('${r}', 'public.fn_erpnext_connection_secret(uuid,integer,text,text)', 'EXECUTE') AS ${r}`)
        .join(", ")}`,
    );
    expect(grants).toEqual({ anon: false, authenticated: false, service_role: true, mgm_agent: false });
    const args: [number, string, string] = [1, GOOD._base_url, GOOD._api_key];
    expectDenied((await secretOf(manager.client, F.org, ...args)).error);
    expectDenied((await secretOf(clientAs(testAnonKey()!), F.org, ...args)).error);
    expectDenied((await secretOf(clientAs(await mintAgentJwt(manager.userId)), F.org, ...args)).error);
  });

  it("answers the secret for the stored version, address and key, and NULL for anything else", async () => {
    const stored = await connection(F.org);
    expect(stored).toMatchObject({ version: 1, base_url: GOOD._base_url, api_key: GOOD._api_key });
    const match = await secretOf(svc, F.org, 1, GOOD._base_url, GOOD._api_key);
    expect(match.error).toBeNull();
    expect(match.data).toBe(GOOD._api_secret);
    for (const [version, baseUrl, apiKey] of [
      [2, GOOD._base_url, GOOD._api_key],
      [1, "https://other.example.test", GOOD._api_key],
      [1, `${GOOD._base_url}/`, GOOD._api_key],
      [1, GOOD._base_url, "another-key"],
    ] as const) {
      const mismatch = await secretOf(svc, F.org, version, baseUrl, apiKey);
      expect(mismatch.error).toBeNull();
      expect(mismatch.data).toBeNull();
    }
    // An organization with the plugin on and no connection saved.
    const none = await secretOf(svc, F.orgEmpty, 1, GOOD._base_url, GOOD._api_key);
    expect(none.error).toBeNull();
    expect(none.data).toBeNull();
  });

  it("refuses while the plugin is off", async () => {
    expectRefused((await secretOf(svc, F.orgOff, 1, GOOD._base_url, GOOD._api_key)).error, "55000", "erpnext_disabled");
  });

  // ── The selection ──────────────────────────────────────────────────────────

  it("the selection needs a connection, and a verified one to turn anything on", async () => {
    expectRefused((await select(emptyManager.client, F.orgEmpty, "on", "off")).error, "55000", "erpnext_not_connected");
    expectRefused((await select(tenantUser.client, F.org, "on", "off")).error, "42501", "erpnext_forbidden");
    expectDenied((await select(svc, F.org, "on", "off")).error);
    expectRefused((await select(manager.client, F.org, "on", "off")).error, "55000", "erpnext_not_verified");
    // Everything off needs no test.
    expect((await select(manager.client, F.org, "off", "off")).error).toBeNull();
  });

  it("a passed test verifies the connection, and a failed one clears it", async () => {
    const ok = await verified(svc, F.org, 1, true, manager.userId);
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ verified_version: 1 });
    expect((ok.data as Connection).verified_at).not.toBeNull();

    const failed = await verified(svc, F.org, 1, false, manager.userId);
    expect(failed.data).toMatchObject({ verified_version: null, verified_at: null });

    expect((await verified(svc, F.org, 1, true, manager.userId)).error).toBeNull();
  });

  it.each([
    ["a mode outside the list", "maybe", "off", null, "22023", "erpnext_invalid_selection"],
    ["posting, which is not offered yet", "on", "post", "2026-11-01", "22023", "erpnext_invalid_selection"],
    ["invoices without customers", "off", "draft", "2026-11-01", "22023", "erpnext_invoices_need_customers"],
    ["invoices without a cut-over date", "on", "draft", null, "22023", "erpnext_cutover_required"],
    // Since 20261214120000 (decision D2 on #516): customers alone need it too.
    ["customers without a cut-over date", "on", "off", null, "22023", "erpnext_cutover_required"],
  ])("refuses %s", async (_label, customers, invoices, cutover, code, detail) => {
    expectRefused((await select(manager.client, F.org, customers, invoices, cutover)).error, code, detail);
    expect(await connection(F.org)).toMatchObject({ customers_mode: "off", invoices_mode: "off" });
  });

  it("invoices need a saved mapping (20261214120000); customers alone do not", async () => {
    expectRefused((await select(manager.client, F.org, "on", "draft", "2026-11-01")).error, "55000", "erpnext_mapping_required");
    expect(await connection(F.org)).toMatchObject({ customers_mode: "off", invoices_mode: "off" });
    const customers = await select(manager.client, F.org, "on", "off", "2026-11-01");
    expect(customers.error).toBeNull();
    expect(customers.data).toMatchObject({ customers_mode: "on", invoices_mode: "off", cutover_date: "2026-11-01" });
    const mapped = await manager.client.rpc("fn_erpnext_save_mapping", {
      _org_id: F.org,
      _receivable_account: "Debtors - EC",
      _income_account: "Electricity Sales - EC",
      _tax_account: null,
      _energy_item: "ELEC",
      _service_charge_item: null,
      _line_shape: "quantity",
      _customer_group: null,
      _territory: null,
      _customer_contact: false,
      _cost_centers: [{ microgrid_id: F.mg, cost_center: "Site - EC" }],
      _tier_items: [],
    });
    expect(mapped.error).toBeNull();
  });

  it("saves a selection, and the same one again changes nothing", async () => {
    const first = await select(manager.client, F.org, "on", "draft", "2026-11-01");
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ customers_mode: "on", invoices_mode: "draft", cutover_date: "2026-11-01" });
    const before = await connection(F.org);
    expect((await select(manager.client, F.org, "on", "draft", "2026-11-01")).error).toBeNull();
    expect(await connection(F.org)).toEqual(before);
  });

  // ── Changing a connection ──────────────────────────────────────────────────

  it("a new key makes the connection unverified and keeps the selection", async () => {
    const { data, error } = await save(manager.client, F.org, { _api_key: "newkey456", _api_secret: null });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      api_key: "newkey456",
      version: 2,
      verified_at: null,
      verified_version: null,
      customers_mode: "on",
      invoices_mode: "draft",
    });
    // A test of the old version no longer counts.
    expectRefused((await verified(svc, F.org, 1, true, manager.userId)).error, "55000", "erpnext_connection_changed");
  });

  it("a new address needs the secret again", async () => {
    const without = await save(manager.client, F.org, { _api_key: "newkey456", _base_url: "https://other.example.test", _api_secret: null });
    expectRefused(without.error, "22023", "erpnext_secret_required");
    const withSecret = await save(manager.client, F.org, { _api_key: "newkey456", _base_url: "https://other.example.test", _api_secret: "another" });
    expect(withSecret.error).toBeNull();
    expect(withSecret.data).toMatchObject({ base_url: "https://other.example.test", version: 3 });
  });

  it("once something was posted, the address and the company cannot change, and the key still can", async () => {
    const posted = runAsDatabaseOwner(
      `INSERT INTO public.erpnext_postings (org_id, kind, source_id, status, remote_doctype, remote_name)
       VALUES ('${F.org}', 'customer', '${F.tenant}', 'posted', 'Customer', 'ERPNext Tenant')`,
    );
    expect(posted.ok, posted.output).toBe(true);

    const base = { _api_key: "newkey456", _base_url: "https://other.example.test", _api_secret: "another" };
    expectRefused((await save(manager.client, F.org, { ...base, _base_url: "https://third.example.test" })).error, "23514", "erpnext_connection_in_use");
    expectRefused((await save(manager.client, F.org, { ...base, _company: "Another Company" })).error, "23514", "erpnext_connection_in_use");
    expect(await connection(F.org)).toMatchObject({ base_url: "https://other.example.test", company: "Example Company Ltd", version: 3 });

    const rotated = await save(manager.client, F.org, { ...base, _api_key: "rotated789", _api_secret: "rotated-secret" });
    expect(rotated.error).toBeNull();
    expect(rotated.data).toMatchObject({ api_key: "rotated789", version: 4 });
  });

  it("staff read their organization's postings, and nobody writes one through the API", async () => {
    const own = await manager.client.from("erpnext_postings").select("kind, status, remote_name").eq("org_id", F.org);
    expect(own.data).toEqual([{ kind: "customer", status: "posted", remote_name: "ERPNext Tenant" }]);
    expect((await emptyManager.client.from("erpnext_postings").select("id").eq("org_id", F.org)).data ?? []).toEqual([]);
    expect((await tenantUser.client.from("erpnext_postings").select("id").eq("org_id", F.org)).data ?? []).toEqual([]);
    for (const client of [manager.client, svc]) {
      const insert = await client.from("erpnext_postings").insert({ org_id: F.org, kind: "sales_invoice", source_id: F.bill });
      expectDenied(insert.error);
      const update = await client.from("erpnext_postings").update({ status: "failed" }).eq("org_id", F.org).select("id");
      expectDenied(update.error);
    }
  });

  it("a source has at most one posting of a kind", () => {
    const second = runAsDatabaseOwner(
      `INSERT INTO public.erpnext_postings (org_id, kind, source_id) VALUES ('${F.org}', 'customer', '${F.tenant}')`,
    );
    expect(second.ok).toBe(false);
    expect(second.output).toContain("erpnext_postings_source_once");
  });
});
