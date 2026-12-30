/**
 * erpnext_mapping.test.ts (migration 20261214120000, RFC #494 § 7; the
 * decisions of 14 December 2026 on #494, item 3)
 *
 * Verifies, against a live local Supabase through PostgREST, the ERPNext
 * account mapping:
 *   - the four tables' columns, privileges and policies: staff of the
 *     organization read the mapping, its cost centres, its tier items and
 *     its history; no API role writes any of them; anon, a tenant, another
 *     organization's manager and an agent token read nothing;
 *   - fn_erpnext_mapping_snapshot, the mapping as every read takes it,
 *     answers staff of the organization only, and leaves out a cost centre
 *     whose microgrid has moved to another organization; the save deletes
 *     such a row without a new version;
 *   - the history: one row per new version, written by the save (none for
 *     an unchanged mapping) and by a microgrid's deletion, each with the
 *     snapshot of its version; append-only but for its author's account
 *     being deleted and its organization's own deletion;
 *   - fn_erpnext_save_mapping is granted to authenticated alone, and checks
 *     the caller, the organization, the plugin, then its arguments, then the
 *     connection, in that order, writing nothing when it refuses;
 *   - a cost centre names a microgrid of the organization: an unknown
 *     microgrid and another organization's are refused with one code, and a
 *     trigger refuses a mismatched row whoever writes it;
 *   - the first save is version 1; the same mapping again changes nothing,
 *     not its version, its time or who changed it, nor any child row; a
 *     change adds 1 to the version and replaces the lists whole;
 *   - the bounds: 500 cost centres and 20 tier items, and one over each;
 *   - a microgrid's deletion takes its cost centre and makes a new version,
 *     and the connection's deletion the whole mapping, after which a new
 *     mapping starts after the last version its history holds.
 * That invoices need a saved mapping and customers a cut-over date
 * (fn_erpnext_save_selection, re-issued here) is erpnext_records.test.ts's,
 * beside the selection's other rules.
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
  console.log("[erpnext_mapping] SKIP_RLS_TESTS=1 — skipping suite.");
}

const id = (group: number, n: number) => `e2910000-0000-4000-80${String(group).padStart(2, "0")}-${String(n).padStart(12, "0")}`;

const F = {
  org: id(0, 1),
  // On, with no connection saved.
  orgEmpty: id(0, 2),
  // The plugin is off (no row), with staff of its own.
  orgOff: id(0, 3),
  // Another organization, on, with a microgrid of its own.
  orgOther: id(0, 4),
  comm: id(1, 1),
  commOther: id(1, 2),
  mg1: id(2, 1),
  mg2: id(2, 2),
  mgOther: id(2, 3),
  // A microgrid that moves from the organization to the other one.
  mgMoving: id(2, 4),
  tenant: id(5, 1),
  unknownMg: id(9, 1),
};

const EMAIL = {
  manager: `erp-map-mgr-${Date.now()}@test.local`,
  emptyManager: `erp-map-empty-${Date.now()}@test.local`,
  offManager: `erp-map-off-${Date.now()}@test.local`,
  otherManager: `erp-map-other-${Date.now()}@test.local`,
  tenant: `erp-map-tenant-${Date.now()}@test.local`,
};

let manager: TestUser;
let emptyManager: TestUser;
let offManager: TestUser;
let otherManager: TestUser;
let tenantUser: TestUser;
let svc: SupabaseClient;

type Mapping = {
  org_id: string;
  receivable_account: string;
  income_account: string;
  tax_account: string | null;
  energy_item: string;
  service_charge_item: string | null;
  line_shape: string;
  customer_group: string | null;
  territory: string | null;
  customer_contact: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  updated_by: string | null;
};
type RpcError = { code?: string; message?: string; details?: string } | null;

const GOOD = {
  _receivable_account: "Debtors - EC",
  _income_account: "Electricity Sales - EC",
  _tax_account: "VAT - EC",
  _energy_item: "ELEC",
  _service_charge_item: "ELEC-SERVICE",
  _line_shape: "quantity",
  _customer_group: "Electricity Customers",
  _territory: "Uganda",
  _customer_contact: false,
  _cost_centers: [] as unknown[],
  _tier_items: [] as unknown[],
};

function saveMapping(client: SupabaseClient, orgId: string, args: Record<string, unknown> = {}) {
  return client.rpc("fn_erpnext_save_mapping", { _org_id: orgId, ...GOOD, ...args });
}

async function mapping(orgId: string): Promise<Mapping | null> {
  const { data, error } = await svc.from("erpnext_mappings").select("*").eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Mapping | null;
}

type History = {
  org_id: string;
  version: number;
  changed_by: string | null;
  reason: string;
  snapshot: Record<string, unknown> & { version: number; cost_centers: unknown[]; tier_items: unknown[] };
};

async function history(orgId: string): Promise<History[]> {
  const { data, error } = await svc
    .from("erpnext_mapping_history")
    .select("org_id, version, changed_by, reason, snapshot")
    .eq("org_id", orgId)
    .order("version");
  if (error) throw new Error(error.message);
  return data as History[];
}

async function snapshot(client: SupabaseClient, orgId: string) {
  return client.rpc("fn_erpnext_mapping_snapshot", { _org_id: orgId });
}

async function children(orgId: string) {
  const cc = await svc.from("erpnext_mapping_cost_centers").select("microgrid_id, cost_center").eq("org_id", orgId).order("microgrid_id");
  const tiers = await svc.from("erpnext_mapping_tier_items").select("tier, item").eq("org_id", orgId).order("tier");
  if (cc.error || tiers.error) throw new Error((cc.error ?? tiers.error)!.message);
  return { costCenters: cc.data, tierItems: tiers.data };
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
  if (error) throw new Error(`[erpnext_mapping] plugin: ${error.message}`);
}

async function cleanupFixtures(): Promise<void> {
  await cleanupTestData({ orgIds: [F.org, F.orgEmpty, F.orgOff, F.orgOther], userEmails: Object.values(EMAIL) });
}

const MAPPING_TABLES = ["erpnext_mapping_cost_centers", "erpnext_mapping_history", "erpnext_mapping_tier_items", "erpnext_mappings"];
const inTables = MAPPING_TABLES.map((t) => `'${t}'`).join(", ");

desc("20261214120000_erpnext_mapping.sql", () => {
  beforeAll(async () => {
    if (skip) return;
    await assertEnvironmentReady();
    svc = await serviceClient();
    await cleanupFixtures();
    for (const [orgId, name] of [
      [F.org, "ERPNext Mapping Org"],
      [F.orgEmpty, "ERPNext Mapping Empty Org"],
      [F.orgOff, "ERPNext Mapping Off Org"],
      [F.orgOther, "ERPNext Mapping Other Org"],
    ]) {
      const { error } = await svc.from("organizations").insert({ id: orgId, name });
      if (error) throw new Error(error.message);
    }
    const rows: [string, Record<string, unknown>][] = [
      ["communities", { id: F.comm, org_id: F.org, name: "ERPNext Mapping Comm" }],
      ["communities", { id: F.commOther, org_id: F.orgOther, name: "ERPNext Mapping Other Comm" }],
      ["microgrids", { id: F.mg1, community_id: F.comm, name: "ERPNext Mapping MG 1" }],
      ["microgrids", { id: F.mg2, community_id: F.comm, name: "ERPNext Mapping MG 2" }],
      ["microgrids", { id: F.mgOther, community_id: F.commOther, name: "ERPNext Mapping Other MG" }],
      ["microgrids", { id: F.mgMoving, community_id: F.comm, name: "ERPNext Mapping Moving MG" }],
      ["tenants", { id: F.tenant, microgrid_id: F.mg1, display_name: "ERPNext Mapping Tenant", primary_phone: "+256700000911" }],
    ];
    for (const [table, row] of rows) {
      const { error } = await svc.from(table).insert(row);
      if (error) throw new Error(`[erpnext_mapping] ${table}: ${error.message}`);
    }
    for (const org of [F.org, F.orgEmpty, F.orgOther]) await turnOn(org);
    manager = await createTestUser({ email: EMAIL.manager, role: "org_manager", scopeId: F.org });
    emptyManager = await createTestUser({ email: EMAIL.emptyManager, role: "org_manager", scopeId: F.orgEmpty });
    offManager = await createTestUser({ email: EMAIL.offManager, role: "org_manager", scopeId: F.orgOff });
    otherManager = await createTestUser({ email: EMAIL.otherManager, role: "org_manager", scopeId: F.orgOther });
    tenantUser = await createTestUser({ email: EMAIL.tenant, role: "tenant", scopeType: "tenant", scopeId: F.tenant });
    // The connection the mapping belongs to, saved as a person saves it.
    const saved = await manager.client.rpc("fn_erpnext_save_connection", {
      _org_id: F.org,
      _base_url: "https://books.example.test",
      _company: "Example Company Ltd",
      _api_key: "abc123key",
      _api_secret: "s3cret-value",
    });
    if (saved.error) throw new Error(`[erpnext_mapping] connection: ${saved.error.message}`);
  }, 90_000);

  afterAll(async () => {
    if (skip) return;
    await cleanupFixtures();
  }, 60_000);

  // ── The tables ─────────────────────────────────────────────────────────────

  it("pins the four tables' columns", () => {
    const rows = ownerRows<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN (${inTables}) ORDER BY table_name, column_name`,
    );
    const actual: Record<string, string[]> = {};
    for (const r of rows) (actual[r.table_name] ??= []).push(r.column_name);
    expect(actual).toEqual({
      erpnext_mapping_cost_centers: ["cost_center", "microgrid_id", "org_id"],
      erpnext_mapping_history: ["changed_at", "changed_by", "id", "org_id", "reason", "snapshot", "version"],
      erpnext_mapping_tier_items: ["item", "org_id", "tier"],
      erpnext_mappings: [
        "created_at", "customer_contact", "customer_group", "energy_item", "income_account", "line_shape", "org_id",
        "receivable_account", "service_charge_item", "tax_account", "territory", "updated_at", "updated_by", "version",
      ],
    });
  });

  it("no API role writes the tables, and anon and mgm_agent hold nothing", () => {
    const rows = ownerRows<{ table_name: string; grantee: string; privileges: string }>(
      `SELECT c.relname AS table_name, r.rolname AS grantee,
              string_agg(p.privilege, ',' ORDER BY p.privilege) AS privileges
         FROM pg_class c
         CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role'), ('mgm_agent')) AS r(rolname)
         CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(privilege)
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN (${inTables})
          AND has_table_privilege(r.rolname, c.oid, p.privilege)
        GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    expect(rows).toEqual(
      MAPPING_TABLES.flatMap((table_name) => [
        { table_name, grantee: "authenticated", privileges: "SELECT" },
        { table_name, grantee: "service_role", privileges: "SELECT" },
      ]),
    );
  });

  it("has row-level security on all four, and one staff read policy on each", () => {
    const rls = ownerRows<{ relname: string; relrowsecurity: boolean }>(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname IN (${inTables}) ORDER BY 1`,
    );
    expect(rls).toEqual(MAPPING_TABLES.map((relname) => ({ relname, relrowsecurity: true })));
    const policies = ownerRows<{ tablename: string; cmd: string; roles: string; qual: string }>(
      `SELECT tablename, cmd, array_to_string(roles, ',') AS roles, qual FROM pg_policies
        WHERE schemaname = 'public' AND tablename IN (${inTables}) ORDER BY 1`,
    );
    expect(policies).toEqual(
      MAPPING_TABLES.map((tablename) => ({ tablename, cmd: "SELECT", roles: "authenticated", qual: "user_can_access_org(org_id)" })),
    );
  });

  it("grants the save to authenticated alone, the snapshot to authenticated and the service role, and its helpers to no API role", () => {
    const fns = [
      "public.fn_erpnext_save_mapping(uuid,text,text,text,text,text,text,text,text,boolean,jsonb,jsonb)",
      "public.fn_erpnext_mapping_name(text,boolean,text)",
      "public.fn_erpnext_cost_center_org_guard()",
      "public.fn_erpnext_mapping_snapshot(uuid)",
      "public.fn_erpnext_mapping_history_guard()",
      "public.fn_erpnext_cost_centers_deleted()",
    ];
    const roles = ["anon", "authenticated", "service_role", "mgm_agent"];
    const rows = ownerRows<Record<string, boolean>>(
      fns
        .map((fn, i) => `SELECT ${i} AS n, ${roles.map((r) => `has_function_privilege('${r}', '${fn}', 'EXECUTE') AS ${r}`).join(", ")}`)
        .join(" UNION ALL ") + " ORDER BY n",
    );
    expect(rows).toEqual([
      { n: 0, anon: false, authenticated: true, service_role: false, mgm_agent: false },
      { n: 1, anon: false, authenticated: false, service_role: false, mgm_agent: false },
      { n: 2, anon: false, authenticated: false, service_role: false, mgm_agent: false },
      { n: 3, anon: false, authenticated: true, service_role: true, mgm_agent: false },
      { n: 4, anon: false, authenticated: false, service_role: false, mgm_agent: false },
      { n: 5, anon: false, authenticated: false, service_role: false, mgm_agent: false },
    ]);
    const kinds = ownerRows<{ n: number; prosecdef: boolean; config: string }>(
      fns
        .map((fn, i) => `SELECT ${i} AS n, prosecdef, array_to_string(proconfig, ',') AS config FROM pg_proc WHERE oid = '${fn}'::regprocedure`)
        .join(" UNION ALL ") + " ORDER BY n",
    );
    // The save and the deletion trigger run as the owner; the snapshot reads as its caller.
    expect(kinds.map((k) => k.prosecdef)).toEqual([true, false, false, false, false, true]);
    for (const k of kinds) expect(k.config).toBe("search_path=public, pg_temp");
  });

  // ── Refusals ───────────────────────────────────────────────────────────────

  it("refuses anon, an agent, the service role, a tenant, another organization's manager and a disabled plugin, in that order, and writes nothing", async () => {
    expectDenied((await saveMapping(clientAs(testAnonKey()!), F.org)).error);
    expectDenied((await saveMapping(clientAs(await mintAgentJwt(manager.userId)), F.org)).error);
    expectDenied((await saveMapping(svc, F.org)).error);

    expectRefused((await saveMapping(tenantUser.client, F.org)).error, "42501", "erpnext_forbidden");
    expectRefused((await saveMapping(otherManager.client, F.org)).error, "42501", "erpnext_forbidden");
    // Not staff of an organization whose plugin is off: forbidden, not disabled.
    expectRefused((await saveMapping(manager.client, F.orgOff)).error, "42501", "erpnext_forbidden");
    // Its own staff, with the plugin off, and arguments that are also wrong.
    expectRefused((await saveMapping(offManager.client, F.orgOff, { _line_shape: "both" })).error, "55000", "erpnext_disabled");
    // Arguments come before the connection, and with good ones the connection is needed.
    expectRefused((await saveMapping(emptyManager.client, F.orgEmpty, { _line_shape: "both" })).error, "22023", "erpnext_invalid_line_shape");
    expectRefused((await saveMapping(emptyManager.client, F.orgEmpty)).error, "55000", "erpnext_not_connected");

    for (const org of [F.org, F.orgOff, F.orgEmpty]) expect(await mapping(org)).toBeNull();
  });

  const tierEntry = (tier: unknown, item: unknown = "ITEM") => ({ tier, item });
  it.each([
    ["no receivable account", { _receivable_account: null }, "erpnext_invalid_receivable_account"],
    ["a blank receivable account", { _receivable_account: "   " }, "erpnext_invalid_receivable_account"],
    ["an income account over 140 characters", { _income_account: "a".repeat(141) }, "erpnext_invalid_income_account"],
    ["a tax account with a line break", { _tax_account: "VAT\n- EC" }, "erpnext_invalid_tax_account"],
    ["no energy item", { _energy_item: "" }, "erpnext_invalid_energy_item"],
    ["a service charge item over 140 characters", { _service_charge_item: "s".repeat(141) }, "erpnext_invalid_service_charge_item"],
    ["a customer group with a tab", { _customer_group: "a\tb" }, "erpnext_invalid_customer_group"],
    ["a territory over 140 characters", { _territory: "t".repeat(141) }, "erpnext_invalid_territory"],
    ["no line shape", { _line_shape: null }, "erpnext_invalid_line_shape"],
    ["a line shape outside the list", { _line_shape: "Quantity" }, "erpnext_invalid_line_shape"],
    ["cost centres that are not a list", { _cost_centers: { [F.mg1]: "Site" } }, "erpnext_invalid_cost_centers"],
    ["no cost centre list", { _cost_centers: null }, "erpnext_invalid_cost_centers"],
    ["a cost centre with no microgrid", { _cost_centers: [{ cost_center: "Site" }] }, "erpnext_invalid_cost_centers"],
    ["a cost centre with another key", { _cost_centers: [{ microgrid_id: F.mg1, cost_center: "Site", org_id: F.org }] }, "erpnext_invalid_cost_centers"],
    ["a cost centre whose microgrid is not an id", { _cost_centers: [{ microgrid_id: "mg-1", cost_center: "Site" }] }, "erpnext_invalid_cost_centers"],
    ["a blank cost centre", { _cost_centers: [{ microgrid_id: F.mg1, cost_center: " " }] }, "erpnext_invalid_cost_centers"],
    ["a cost centre that is not text", { _cost_centers: [{ microgrid_id: F.mg1, cost_center: 3 }] }, "erpnext_invalid_cost_centers"],
    ["a microgrid twice", { _cost_centers: [{ microgrid_id: F.mg1, cost_center: "A" }, { microgrid_id: F.mg1, cost_center: "B" }] }, "erpnext_invalid_cost_centers"],
    ["501 cost centres", { _cost_centers: Array.from({ length: 501 }, (_, n) => ({ microgrid_id: id(9, n + 100), cost_center: "C" })) }, "erpnext_invalid_cost_centers"],
    ["an unknown microgrid", { _cost_centers: [{ microgrid_id: F.unknownMg, cost_center: "Site" }] }, "erpnext_microgrid_not_in_org"],
    ["another organization's microgrid", { _cost_centers: [{ microgrid_id: F.mgOther, cost_center: "Site" }] }, "erpnext_microgrid_not_in_org"],
    // 500 passes the list's bound: what refuses it is that none is the organization's.
    ["500 cost centres of no organization", { _cost_centers: Array.from({ length: 500 }, (_, n) => ({ microgrid_id: id(9, n + 100), cost_center: "C" })) }, "erpnext_microgrid_not_in_org"],
    ["tier items that are not a list", { _tier_items: { 1: "ITEM" } }, "erpnext_invalid_tier_items"],
    ["tier 0", { _tier_items: [tierEntry(0)] }, "erpnext_invalid_tier_items"],
    ["tier 21", { _tier_items: [tierEntry(21)] }, "erpnext_invalid_tier_items"],
    ["a tier that is not whole", { _tier_items: [tierEntry(1.5)] }, "erpnext_invalid_tier_items"],
    ["a tier as text", { _tier_items: [tierEntry("1")] }, "erpnext_invalid_tier_items"],
    ["a tier with no item", { _tier_items: [{ tier: 1 }] }, "erpnext_invalid_tier_items"],
    ["a blank tier item", { _tier_items: [tierEntry(1, "")] }, "erpnext_invalid_tier_items"],
    ["a tier twice", { _tier_items: [tierEntry(1, "A"), tierEntry(1, "B")] }, "erpnext_invalid_tier_items"],
    ["21 tier items", { _tier_items: Array.from({ length: 21 }, (_, n) => tierEntry((n % 20) + 1)) }, "erpnext_invalid_tier_items"],
  ])("refuses %s", async (_label, args, detail) => {
    const { error } = await saveMapping(manager.client, F.org, args as Record<string, unknown>);
    expectRefused(error, "22023", detail);
    expect(await mapping(F.org)).toBeNull();
  });

  // ── Saving ─────────────────────────────────────────────────────────────────

  const FIRST = {
    _receivable_account: " Debtors - EC ",
    _tax_account: "",
    _service_charge_item: "   ",
    _customer_contact: null,
    _cost_centers: [
      { microgrid_id: F.mg1, cost_center: "Site One - EC" },
      { microgrid_id: F.mg2.toUpperCase(), cost_center: " Site Two - EC " },
    ],
    _tier_items: Array.from({ length: 20 }, (_, n) => tierEntry(n + 1, `ELEC-T${n + 1}`)),
  };

  it("saves the first mapping as version 1, trimmed, with blank optional names as none and contact details off", async () => {
    const { data, error } = await saveMapping(manager.client, F.org, FIRST);
    expect(error).toBeNull();
    expect(data).toMatchObject({
      org_id: F.org,
      receivable_account: "Debtors - EC",
      income_account: "Electricity Sales - EC",
      tax_account: null,
      energy_item: "ELEC",
      service_charge_item: null,
      line_shape: "quantity",
      customer_group: "Electricity Customers",
      territory: "Uganda",
      customer_contact: false,
      version: 1,
      updated_by: manager.userId,
    });
    expect(await children(F.org)).toEqual({
      costCenters: [
        { microgrid_id: F.mg1, cost_center: "Site One - EC" },
        { microgrid_id: F.mg2, cost_center: "Site Two - EC" },
      ],
      tierItems: Array.from({ length: 20 }, (_, n) => ({ tier: n + 1, item: `ELEC-T${n + 1}` })),
    });
    // Its history: one row, by the manager, with the mapping as the snapshot function reads it.
    const read = await snapshot(manager.client, F.org);
    expect(read.error).toBeNull();
    expect(read.data).toMatchObject({
      version: 1,
      receivable_account: "Debtors - EC",
      tax_account: null,
      cost_centers: [
        { microgrid_id: F.mg1, cost_center: "Site One - EC" },
        { microgrid_id: F.mg2, cost_center: "Site Two - EC" },
      ],
    });
    expect((read.data as { tier_items: unknown[] }).tier_items).toHaveLength(20);
    expect(await history(F.org)).toEqual([
      { org_id: F.org, version: 1, changed_by: manager.userId, reason: "saved", snapshot: read.data },
    ]);
  });

  it("the snapshot answers staff of the organization only", async () => {
    for (const client of [otherManager.client, tenantUser.client]) {
      const other = await snapshot(client, F.org);
      expect(other.error).toBeNull();
      expect(other.data).toBeNull();
    }
    expectDenied((await snapshot(clientAs(await mintAgentJwt(manager.userId)), F.org)).error);
    expectDenied((await snapshot(clientAs(testAnonKey()!), F.org)).error);
    // The service role reads it, as the posting job will.
    expect(((await snapshot(svc, F.org)).data as { version: number }).version).toBe(1);
  });

  it("the same mapping saved again changes nothing, not its version, its time or who changed it", async () => {
    const before = { mapping: await mapping(F.org), children: await children(F.org), history: await history(F.org) };
    // The same values, written differently: padded, reordered and blank for none.
    const again = await saveMapping(manager.client, F.org, {
      ...FIRST,
      _tax_account: null,
      _customer_contact: false,
      _cost_centers: [...FIRST._cost_centers].reverse(),
      _tier_items: [...FIRST._tier_items].reverse(),
    });
    expect(again.error).toBeNull();
    expect(again.data).toEqual(before.mapping);
    // Nor its history: no row for a save that changed nothing.
    expect({ mapping: await mapping(F.org), children: await children(F.org), history: await history(F.org) }).toEqual(before);
  });

  it("staff read their own mapping; another organization's manager, a tenant and an agent token read none", async () => {
    const own = await manager.client
      .from("erpnext_mappings")
      .select("org_id, energy_item, erpnext_mapping_cost_centers(microgrid_id), erpnext_mapping_tier_items(tier)")
      .eq("org_id", F.org);
    expect(own.error).toBeNull();
    expect(own.data).toHaveLength(1);
    expect(own.data?.[0].erpnext_mapping_cost_centers).toHaveLength(2);
    expect(own.data?.[0].erpnext_mapping_tier_items).toHaveLength(20);
    for (const client of [otherManager.client, tenantUser.client]) {
      for (const table of MAPPING_TABLES) {
        const other = await client.from(table).select("org_id").eq("org_id", F.org);
        expect(other.data ?? [], `${table}`).toEqual([]);
      }
    }
    const agent = clientAs(await mintAgentJwt(manager.userId));
    for (const table of MAPPING_TABLES) expectDenied((await agent.from(table).select("org_id")).error);
    expectDenied((await clientAs(testAnonKey()!).from("erpnext_mappings").select("org_id")).error);
  });

  it("nobody writes the tables through the API", async () => {
    for (const client of [manager.client, svc]) {
      expectDenied((await client.from("erpnext_mappings").update({ energy_item: "X" }).eq("org_id", F.org).select("org_id")).error);
      expectDenied((await client.from("erpnext_mapping_cost_centers").insert({ org_id: F.org, microgrid_id: F.mg1, cost_center: "X" })).error);
      expectDenied((await client.from("erpnext_mapping_tier_items").delete().eq("org_id", F.org).select("tier")).error);
      expectDenied(
        (await client.from("erpnext_mapping_history").insert({ org_id: F.org, version: 99, reason: "saved", snapshot: { version: 99 } })).error,
      );
      expectDenied((await client.from("erpnext_mapping_history").delete().eq("org_id", F.org).select("id")).error);
    }
    expect((await mapping(F.org))?.energy_item).toBe("ELEC");
  });

  it("a change adds 1 to the version and replaces the lists whole", async () => {
    const before = await mapping(F.org);
    const { data, error } = await saveMapping(manager.client, F.org, {
      _line_shape: "amount",
      _customer_contact: true,
      _cost_centers: [{ microgrid_id: F.mg2, cost_center: "Site Two (moved) - EC" }],
      _tier_items: [tierEntry(1, "ELEC-LIFELINE"), tierEntry(3, "ELEC-T3")],
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({
      version: 2,
      line_shape: "amount",
      customer_contact: true,
      tax_account: "VAT - EC",
      service_charge_item: "ELEC-SERVICE",
      updated_by: manager.userId,
    });
    expect((data as Mapping).created_at).toBe(before?.created_at);
    // One history row for the new version, with the lists as saved.
    const rows = await history(F.org);
    expect(rows.map((r) => [r.version, r.reason, r.changed_by])).toEqual([
      [1, "saved", manager.userId],
      [2, "saved", manager.userId],
    ]);
    expect(rows[1].snapshot).toMatchObject({
      version: 2,
      line_shape: "amount",
      customer_contact: true,
      cost_centers: [{ microgrid_id: F.mg2, cost_center: "Site Two (moved) - EC" }],
      tier_items: [
        { tier: 1, item: "ELEC-LIFELINE" },
        { tier: 3, item: "ELEC-T3" },
      ],
    });
    expect(await children(F.org)).toEqual({
      costCenters: [{ microgrid_id: F.mg2, cost_center: "Site Two (moved) - EC" }],
      tierItems: [
        { tier: 1, item: "ELEC-LIFELINE" },
        { tier: 3, item: "ELEC-T3" },
      ],
    });
  });

  it("a change to one list alone is a change", async () => {
    const { data, error } = await saveMapping(manager.client, F.org, {
      _line_shape: "amount",
      _customer_contact: true,
      _cost_centers: [{ microgrid_id: F.mg2, cost_center: "Site Two (moved) - EC" }],
      _tier_items: [tierEntry(1, "ELEC-LIFELINE"), tierEntry(3, "ELEC-T3-NEW")],
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ version: 3 });
    expect((await children(F.org)).tierItems).toEqual([
      { tier: 1, item: "ELEC-LIFELINE" },
      { tier: 3, item: "ELEC-T3-NEW" },
    ]);
  });

  it("empty lists remove every cost centre and tier item", async () => {
    const { data, error } = await saveMapping(manager.client, F.org, { _line_shape: "amount", _customer_contact: true });
    expect(error).toBeNull();
    expect(data).toMatchObject({ version: 4 });
    expect(await children(F.org)).toEqual({ costCenters: [], tierItems: [] });
    expect((await history(F.org)).map((r) => r.version)).toEqual([1, 2, 3, 4]);
  });

  it("the history takes no change, but its author's account being deleted and its organization's own deletion", () => {
    const changed = runAsDatabaseOwner(`UPDATE public.erpnext_mapping_history SET reason = 'microgrid_deleted', changed_by = NULL WHERE org_id = '${F.org}' AND version = 1`);
    expect(changed.ok).toBe(false);
    expect(changed.output).toContain("erpnext_mapping_history_append_only");
    const removed = runAsDatabaseOwner(`DELETE FROM public.erpnext_mapping_history WHERE org_id = '${F.org}' AND version = 1`);
    expect(removed.ok).toBe(false);
    expect(removed.output).toContain("erpnext_mapping_history_append_only");
    // The author's account deleted: ON DELETE SET NULL, every other column unchanged.
    const anonymised = runAsDatabaseOwner(
      `UPDATE public.erpnext_mapping_history SET changed_by = NULL WHERE org_id = '${F.org}' AND version = 1`,
    );
    expect(anonymised.ok, anonymised.output).toBe(true);
    // An organization deleted with its microgrid, connection, mapping and history.
    const gone = id(8, 1);
    const deleted = runAsDatabaseOwner(
      `DO $$ BEGIN
         INSERT INTO public.organizations (id, name) VALUES ('${gone}', 'ERPNext Mapping Gone Org');
         INSERT INTO public.communities (id, org_id, name) VALUES ('${id(8, 2)}', '${gone}', 'Gone Comm');
         INSERT INTO public.microgrids (id, community_id, name) VALUES ('${id(8, 3)}', '${id(8, 2)}', 'Gone MG');
         INSERT INTO public.erpnext_connections (org_id, base_url, company, api_key) VALUES ('${gone}', 'https://books.example.test', 'Gone Ltd', 'k');
         INSERT INTO public.erpnext_mappings (org_id, receivable_account, income_account, energy_item, line_shape)
         VALUES ('${gone}', 'Debtors', 'Sales', 'ELEC', 'quantity');
         INSERT INTO public.erpnext_mapping_cost_centers (org_id, microgrid_id, cost_center) VALUES ('${gone}', '${id(8, 3)}', 'Site');
         INSERT INTO public.erpnext_mapping_history (org_id, version, reason, snapshot)
         VALUES ('${gone}', 1, 'saved', public.fn_erpnext_mapping_snapshot('${gone}'));
         DELETE FROM public.organizations WHERE id = '${gone}';
         IF EXISTS (SELECT 1 FROM public.erpnext_mapping_history WHERE org_id = '${gone}') THEN
           RAISE EXCEPTION 'history left behind';
         END IF;
       END $$`,
    );
    expect(deleted.ok, deleted.output).toBe(true);
  }, 60_000);

  it("a microgrid moved to another organization is left out of the mapping, and the next save deletes its row without a new version", async () => {
    const saved = await saveMapping(manager.client, F.org, {
      _cost_centers: [
        { microgrid_id: F.mg1, cost_center: "Site One - EC" },
        { microgrid_id: F.mgMoving, cost_center: "Moving Site - EC" },
      ],
    });
    expect(saved.error).toBeNull();
    const version = (saved.data as Mapping).version;
    // A staff member of both moves it, as the microgrids policy lets them.
    const moved = await svc.from("microgrids").update({ community_id: F.commOther }).eq("id", F.mgMoving).select("id");
    expect(moved.error).toBeNull();

    // Read without it, as the person and as the service role; the table still holds the row.
    for (const client of [manager.client, svc]) {
      const read = await snapshot(client, F.org);
      expect((read.data as { cost_centers: unknown[] }).cost_centers).toEqual([{ microgrid_id: F.mg1, cost_center: "Site One - EC" }]);
    }
    expect((await children(F.org)).costCenters).toHaveLength(2);

    // The mapping as read, saved again: unchanged, and the row is gone.
    const again = await saveMapping(manager.client, F.org, { _cost_centers: [{ microgrid_id: F.mg1, cost_center: "Site One - EC" }] });
    expect(again.error).toBeNull();
    expect((again.data as Mapping).version).toBe(version);
    expect((await children(F.org)).costCenters).toEqual([{ microgrid_id: F.mg1, cost_center: "Site One - EC" }]);
    expect((await history(F.org)).at(-1)?.version).toBe(version);
    // A change saves as usual; the moved microgrid is now the other organization's.
    const changed = await saveMapping(manager.client, F.org, { _cost_centers: [{ microgrid_id: F.mg1, cost_center: "Site One (new) - EC" }] });
    expect(changed.error).toBeNull();
    expect((changed.data as Mapping).version).toBe(version + 1);
    expectRefused(
      (await saveMapping(manager.client, F.org, { _cost_centers: [{ microgrid_id: F.mgMoving, cost_center: "X" }] })).error,
      "22023",
      "erpnext_microgrid_not_in_org",
    );
  }, 60_000);

  // ── The organization's microgrids ──────────────────────────────────────────

  it("a trigger refuses a cost centre on another organization's microgrid, whoever writes it", () => {
    const wrong = runAsDatabaseOwner(
      `INSERT INTO public.erpnext_mapping_cost_centers (org_id, microgrid_id, cost_center)
       VALUES ('${F.org}', '${F.mgOther}', 'Elsewhere')`,
    );
    expect(wrong.ok).toBe(false);
    expect(wrong.output).toContain("erpnext_microgrid_not_in_org");
    const right = runAsDatabaseOwner(
      `DO $$ BEGIN
         INSERT INTO public.erpnext_mapping_cost_centers (org_id, microgrid_id, cost_center)
         VALUES ('${F.org}', '${F.mg2}', 'Site Two - EC');
         UPDATE public.erpnext_mapping_cost_centers SET microgrid_id = '${F.mgOther}'
          WHERE org_id = '${F.org}' AND microgrid_id = '${F.mg2}';
       END $$`,
    );
    // The insert is the organization's own; the update moving it elsewhere is refused, and with it the block.
    expect(right.ok).toBe(false);
    expect(right.output).toContain("erpnext_microgrid_not_in_org");
  }, 60_000);

  it("a microgrid's deletion takes its cost centre and makes a new version, and the connection's the whole mapping", async () => {
    const saved = await saveMapping(manager.client, F.org, {
      _cost_centers: [
        { microgrid_id: F.mg1, cost_center: "Site One - EC" },
        { microgrid_id: F.mg2, cost_center: "Site Two - EC" },
      ],
      _tier_items: [tierEntry(2, "ELEC-T2")],
    });
    expect(saved.error).toBeNull();
    const version = (saved.data as Mapping).version;
    const gone = runAsDatabaseOwner(`DELETE FROM public.microgrids WHERE id = '${F.mg2}'`);
    expect(gone.ok, gone.output).toBe(true);
    expect((await children(F.org)).costCenters).toEqual([{ microgrid_id: F.mg1, cost_center: "Site One - EC" }]);
    // A new version, by no one, with its history row.
    expect(await mapping(F.org)).toMatchObject({ version: version + 1, updated_by: null });
    const last = (await history(F.org)).at(-1);
    expect(last).toMatchObject({ version: version + 1, reason: "microgrid_deleted", changed_by: null });
    expect(last?.snapshot.cost_centers).toEqual([{ microgrid_id: F.mg1, cost_center: "Site One - EC" }]);
    expect(last?.snapshot.tier_items).toEqual([{ tier: 2, item: "ELEC-T2" }]);

    const disconnected = runAsDatabaseOwner(`DELETE FROM public.erpnext_connections WHERE org_id = '${F.org}'`);
    expect(disconnected.ok, disconnected.output).toBe(true);
    expect(await mapping(F.org)).toBeNull();
    expect(await children(F.org)).toEqual({ costCenters: [], tierItems: [] });
    // The history stays, with no row for the mapping's removal.
    expect((await history(F.org)).at(-1)?.version).toBe(version + 1);

    // Connected and mapped again: the new mapping starts after the last version.
    const reconnected = await manager.client.rpc("fn_erpnext_save_connection", {
      _org_id: F.org,
      _base_url: "https://books.example.test",
      _company: "Example Company Ltd",
      _api_key: "abc123key",
      _api_secret: "s3cret-value",
    });
    expect(reconnected.error).toBeNull();
    const remapped = await saveMapping(manager.client, F.org);
    expect(remapped.error).toBeNull();
    expect((remapped.data as Mapping).version).toBe(version + 2);
    expect((await history(F.org)).at(-1)).toMatchObject({ version: version + 2, reason: "saved" });
  }, 60_000);
});
