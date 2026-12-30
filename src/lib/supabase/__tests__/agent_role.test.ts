/**
 * agent_role.test.ts — #274, ADR-008 decisions 7 and 8, ADR-007 decision 1;
 * migration 20261126160000 (mgm_agent, the role an agent client's token
 * runs as).
 *
 * 1. The guard: what mgm_agent may do, read from the catalogs (pg_class,
 *    pg_attribute, pg_proc, pg_namespace, pg_auth_members, pg_policy,
 *    pg_depend, pg_default_acl and pg_publication_tables, through aclexplode and the
 *    has_*_privilege functions), not from
 *    information_schema.column_privileges, which also lists every column of
 *    a table granted whole. The lists below are the role's whole reach. A
 *    pull request that grants the role anything moves them in the same
 *    commit (CLAUDE.md, "The assistant's role").
 * 2. As an agent token through the database API: the caller's own role
 *    rows, the ids and names of the caller's organizations, the ids, names
 *    and parents of the communities, microgrids and edges they reach in the
 *    organizations where the assistant plugin is on (the agent listing,
 *    20261129100000), the plugin gate, and a refusal of every
 *    write, of every table and column not granted and of every definer
 *    function not listed.
 * 3. As an agent token signed in as a tenant (RFC #259 § 5, #302;
 *    20261130100000 and 20261130110000): its own unit through
 *    fn_tenant_home, which the agent listing reads, only while the assistant
 *    and the tenant app are both on for the unit's organization; the reads
 *    tenant.home's loader makes, for the tenant's own unit, by column and
 *    never a device's name; nothing of another unit; and, for a tenant-only
 *    person, no tenants row, its own included. A staff member's agent token
 *    gets no row from fn_tenant_home (section 2), and no tenant row, no
 *    tenant_devices row and no devices row but those of a unit the person
 *    also rents, read by the granted columns only: no device it reaches as
 *    staff, a super admin's included. The reads of a unit return nothing
 *    while the assistant or the tenant app is off for its organization
 *    (20261130110000 §§ 4 and 5).
 *
 * The hook that gives an agent client's token this role is tested in
 * auth_access_token_hook_clients.test.ts, end to end included.
 *
 * Opt-out: SKIP_RLS_TESTS=1, for running without a local Supabase.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  mintAgentJwt,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "./rls.helpers";

const skip = shouldSkip();
const ROLE = "mgm_agent";

// ── The role's reach ───────────────────────────────────────────────────────
//
// Every grant to mgm_agent is listed here. A migration that grants it more
// adds the grant to these lists in the same commit, with a test that loads
// the view needing it with an agent token (ADR-008 decision 7).

/** Table privileges granted to mgm_agent itself, in any schema. */
const TABLE_GRANTS = [{ relation: "public.user_roles", privilege: "SELECT" }];

/**
 * Column privileges granted to mgm_agent itself, in any schema. The GUI
 * host reads the caller's organizations by id and name before it asks the
 * assistant's gate (visibleOrganizations); the address columns stay out
 * (ADR-007 decision 6). The agent listing (GET /api/gui/agent/places,
 * 20261129100000) reads the ids and names of the communities, microgrids
 * and edges, with the column linking each to its parent; a microgrid's
 * address, coordinates and connection settings and an edge's OpenEMS id stay
 * out. tenant.home's loader (20261130110000) reads a tenant's own meter
 * assignments and the devices' ids, edges, types and component ids, never
 * devices.name or devices.config; tenants is granted only the two columns
 * the staff policy on tenant_devices reads as the caller, never a tenant's
 * name, unit label, phone or notes (ADR-008 decision 7). Site checks'
 * views (20261221120000, #525) read the runs, results, checklist lines,
 * versions and names and the photos' ids by column, and microgrids.timezone;
 * never a run's title, a comment, a person, a photo's storage path or a
 * result's history.
 */
const COLUMN_GRANTS: { relation: string; column: string; privilege: string }[] = [
  { relation: "public.check_lines", column: "id", privilege: "SELECT" },
  { relation: "public.check_lines", column: "look_for", privilege: "SELECT" },
  { relation: "public.check_lines", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_lines", column: "position", privilege: "SELECT" },
  { relation: "public.check_lines", column: "reading_max", privilege: "SELECT" },
  { relation: "public.check_lines", column: "reading_min", privilege: "SELECT" },
  { relation: "public.check_lines", column: "reading_unit", privilege: "SELECT" },
  { relation: "public.check_lines", column: "ref", privilege: "SELECT" },
  { relation: "public.check_lines", column: "section", privilege: "SELECT" },
  { relation: "public.check_lines", column: "title", privilege: "SELECT" },
  { relation: "public.check_lines", column: "version_id", privilege: "SELECT" },
  { relation: "public.check_lines", column: "what", privilege: "SELECT" },
  { relation: "public.check_list_versions", column: "check_list_id", privilege: "SELECT" },
  { relation: "public.check_list_versions", column: "id", privilege: "SELECT" },
  { relation: "public.check_list_versions", column: "line_count", privilege: "SELECT" },
  { relation: "public.check_list_versions", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_list_versions", column: "version", privilege: "SELECT" },
  { relation: "public.check_lists", column: "id", privilege: "SELECT" },
  { relation: "public.check_lists", column: "name", privilege: "SELECT" },
  { relation: "public.check_lists", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_photos", column: "id", privilege: "SELECT" },
  { relation: "public.check_photos", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_photos", column: "result_id", privilege: "SELECT" },
  { relation: "public.check_results", column: "id", privilege: "SELECT" },
  { relation: "public.check_results", column: "line_id", privilege: "SELECT" },
  { relation: "public.check_results", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_results", column: "reading_unit", privilege: "SELECT" },
  { relation: "public.check_results", column: "reading_value", privilege: "SELECT" },
  { relation: "public.check_results", column: "recorded_at", privilege: "SELECT" },
  { relation: "public.check_results", column: "run_id", privilege: "SELECT" },
  { relation: "public.check_results", column: "status", privilege: "SELECT" },
  { relation: "public.check_runs", column: "id", privilege: "SELECT" },
  { relation: "public.check_runs", column: "microgrid_id", privilege: "SELECT" },
  { relation: "public.check_runs", column: "org_id", privilege: "SELECT" },
  { relation: "public.check_runs", column: "started_at", privilege: "SELECT" },
  { relation: "public.check_runs", column: "status", privilege: "SELECT" },
  { relation: "public.check_runs", column: "submitted_at", privilege: "SELECT" },
  { relation: "public.check_runs", column: "version_id", privilege: "SELECT" },
  { relation: "public.communities", column: "id", privilege: "SELECT" },
  { relation: "public.communities", column: "name", privilege: "SELECT" },
  { relation: "public.communities", column: "org_id", privilege: "SELECT" },
  { relation: "public.devices", column: "device_type", privilege: "SELECT" },
  { relation: "public.devices", column: "edge_id", privilege: "SELECT" },
  { relation: "public.devices", column: "id", privilege: "SELECT" },
  { relation: "public.devices", column: "openems_component_id", privilege: "SELECT" },
  { relation: "public.edges", column: "id", privilege: "SELECT" },
  { relation: "public.edges", column: "microgrid_id", privilege: "SELECT" },
  { relation: "public.edges", column: "name", privilege: "SELECT" },
  { relation: "public.microgrids", column: "community_id", privilege: "SELECT" },
  { relation: "public.microgrids", column: "id", privilege: "SELECT" },
  { relation: "public.microgrids", column: "name", privilege: "SELECT" },
  { relation: "public.microgrids", column: "timezone", privilege: "SELECT" },
  { relation: "public.organizations", column: "id", privilege: "SELECT" },
  { relation: "public.organizations", column: "name", privilege: "SELECT" },
  { relation: "public.tenant_devices", column: "device_id", privilege: "SELECT" },
  { relation: "public.tenant_devices", column: "effective_from", privilege: "SELECT" },
  { relation: "public.tenant_devices", column: "effective_to", privilege: "SELECT" },
  { relation: "public.tenant_devices", column: "role", privilege: "SELECT" },
  { relation: "public.tenant_devices", column: "tenant_id", privilege: "SELECT" },
  { relation: "public.tenants", column: "id", privilege: "SELECT" },
  { relation: "public.tenants", column: "microgrid_id", privilege: "SELECT" },
];

/**
 * The definer functions in public that mgm_agent may run, through any grant.
 * is_super_admin: the super-admin policy on user_roles calls it as the
 * caller. user_can_access_org: the policies on organizations and
 * communities call it as the caller. user_can_access_community and
 * user_can_access_microgrid: the policies on microgrids and edges call them
 * as the caller. mgm_plugin_enabled_for_org: the plugin gate and the
 * composers. fn_tenant_home: the host's units, which the agent listing
 * reads for a tenant's own assistant (20261130100000), answered to this
 * role only where the assistant and the tenant app are both on.
 * user_can_access_tenant and user_is_tenant_of_device: the tenant policies'
 * twins and the RESTRICTIVE policies on tenants and tenant_devices, which
 * also call fn_tenant_home for the unit's organization.
 * fn_tenant_shared_meter_days: tenant.home's month so far (20261130110000),
 * answered to this role only where the assistant is on (its § 6).
 * agent_can_read_device: the RESTRICTIVE policy on devices (20261130110000),
 * granted to this role alone.
 */
/**
 * The invoker functions granted to mgm_agent by name: each runs as the
 * role, under its grants and policies. fn_site_checks_run_counts: the
 * Site checks runs view's counts (20261221120000), reading check_runs and
 * check_results by granted columns.
 */
const INVOKER_FUNCTIONS = ["public.fn_site_checks_run_counts(uuid)"];

const DEFINER_FUNCTIONS = [
  "public.agent_can_read_device(uuid)",
  "public.fn_tenant_home(uuid)",
  "public.fn_tenant_shared_meter_days(uuid, date, date)",
  "public.is_super_admin()",
  "public.mgm_plugin_enabled_for_org(uuid, text)",
  "public.user_can_access_community(uuid)",
  "public.user_can_access_microgrid(uuid)",
  "public.user_can_access_org(uuid)",
  "public.user_can_access_tenant(uuid)",
  "public.user_is_tenant_of_device(uuid)",
];

/**
 * The policies that name mgm_agent: one RESTRICTIVE policy on each of
 * organizations and user_roles, so a policy added later that names no role,
 * which applies to the role too, cannot widen what an assistant reads on
 * those two tables; and one RESTRICTIVE read policy on each of communities,
 * microgrids and edges (20261129100000), so an agent token reads a place
 * only in an organization where the assistant plugin is on (ADR-007
 * decision 5), through a microgrid's community and an edge's microgrid and
 * community. On tenants and tenant_devices, a RESTRICTIVE read policy each
 * limits the role to the person's own units in organizations where the
 * assistant and the tenant app are both on (ADR-008 decision 8), on devices
 * a RESTRICTIVE read policy limits it to the devices of those units, with
 * no staff branch, and on tenant_devices and devices a twin of the tenant policy
 * tenant.home reads (20261130110000); tenants has no twin, so no agent token reads its own
 * tenant row (decided on #302). A table granted later gets a RESTRICTIVE policy only where
 * CLAUDE.md asks for one (tenants and tenant_devices, checked through
 * RESTRICTED_ON_FIRST_GRANT, and the assistant's switch on place tables);
 * otherwise it gets twins TO mgm_agent of its TO authenticated policies. If
 * CLAUDE.md's grant rule changes, revisit. Site checks' six tables
 * (20261221120000, #525) have twins of their staff read policies and a
 * RESTRICTIVE read policy each requiring the assistant and Site checks on
 * for the row's organization, as the place tables require the assistant.
 */
const SITE_CHECKS_ON =
  "(mgm_plugin_enabled_for_org(org_id, 'assistant'::text) AND mgm_plugin_enabled_for_org(org_id, 'site-checks'::text))";

const POLICIES = [
  {
    table: "check_lines",
    name: "Agent tokens read checklist lines only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_lines",
    name: "Agent tokens read their organization's checklist lines",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "check_list_versions",
    name: "Agent tokens read checklist versions only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_list_versions",
    name: "Agent tokens read their organization's checklist versions",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "check_lists",
    name: "Agent tokens read checklists only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_lists",
    name: "Agent tokens read their organization's checklists",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "check_photos",
    name: "Agent tokens read check photos only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_photos",
    name: "Agent tokens read their organization's check photos",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "check_results",
    name: "Agent tokens read check results only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_results",
    name: "Agent tokens read their organization's check results",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "check_runs",
    name: "Agent tokens read check runs only while both are on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: SITE_CHECKS_ON,
    with_check: null,
  },
  {
    table: "check_runs",
    name: "Agent tokens read their organization's check runs",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_org(org_id)",
    with_check: null,
  },
  {
    table: "communities",
    name: "Agent tokens read only communities where the assistant is on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: "mgm_plugin_enabled_for_org(org_id, 'assistant'::text)",
    with_check: null,
  },
  {
    table: "devices",
    name: "Agent tokens read only the caller's own units' devices",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: "agent_can_read_device(id)",
    with_check: null,
  },
  {
    table: "devices",
    name: "Agent tokens read their tenant's own devices",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_is_tenant_of_device(id)",
    with_check: null,
  },
  {
    table: "edges",
    name: "Agent tokens read only edges where the assistant is on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: [
      "(EXISTS ( SELECT 1",
      "   FROM (microgrids m",
      "     JOIN communities c ON ((c.id = m.community_id)))",
      "  WHERE ((m.id = edges.microgrid_id) AND mgm_plugin_enabled_for_org(c.org_id, 'assistant'::text))))",
    ].join("\n"),
    with_check: null,
  },
  {
    table: "microgrids",
    name: "Agent tokens read only microgrids where the assistant is on",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: [
      "(EXISTS ( SELECT 1",
      "   FROM communities c",
      "  WHERE ((c.id = microgrids.community_id) AND mgm_plugin_enabled_for_org(c.org_id, 'assistant'::text))))",
    ].join("\n"),
    with_check: null,
  },
  {
    table: "organizations",
    name: "Agent tokens read only the caller's organizations",
    permissive: "RESTRICTIVE",
    cmd: "ALL",
    qual: "user_can_access_org(id)",
    with_check: "user_can_access_org(id)",
  },
  {
    table: "tenant_devices",
    name: "Agent tokens read only the caller's own meter assignments",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: [
      "(user_can_access_tenant(tenant_id) AND (EXISTS ( SELECT 1",
      "   FROM fn_tenant_home(tenant_devices.tenant_id) h(tenant_id, display_name, unit_label, microgrid_id, microgrid_name, timezone, currency, organization_id)",
      "  WHERE (mgm_plugin_enabled_for_org(h.organization_id, 'assistant'::text) AND mgm_plugin_enabled_for_org(h.organization_id, 'tenant-app'::text)))))",
    ].join("\n"),
    with_check: null,
  },
  {
    table: "tenant_devices",
    name: "Agent tokens read their tenant's own meter assignments",
    permissive: "PERMISSIVE",
    cmd: "SELECT",
    qual: "user_can_access_tenant(tenant_id)",
    with_check: null,
  },
  {
    table: "tenants",
    name: "Agent tokens read only the caller's own units",
    permissive: "RESTRICTIVE",
    cmd: "SELECT",
    qual: [
      "(user_can_access_tenant(id) AND (EXISTS ( SELECT 1",
      "   FROM fn_tenant_home(tenants.id) h(tenant_id, display_name, unit_label, microgrid_id, microgrid_name, timezone, currency, organization_id)",
      "  WHERE (mgm_plugin_enabled_for_org(h.organization_id, 'assistant'::text) AND mgm_plugin_enabled_for_org(h.organization_id, 'tenant-app'::text)))))",
    ].join("\n"),
    with_check: null,
  },
  {
    table: "user_roles",
    name: "Agent tokens read only the caller's own role rows",
    permissive: "RESTRICTIVE",
    cmd: "ALL",
    qual: "(user_id = auth.uid())",
    with_check: "(user_id = auth.uid())",
  },
];

/**
 * The schemas the role may use, through any grant. pg_catalog and
 * information_schema are every role's; net is pg_net's, which the extension
 * opens to PUBLIC (PUBLIC_WRITES). auth is not on the list: a policy may
 * call auth.uid(), since a stored expression looks up no names, but an
 * invoker function whose body names auth.* fails for the role unless a
 * migration grants it USAGE on auth.
 */
const USABLE_SCHEMAS = ["information_schema", "net", "pg_catalog", "public"];

/**
 * What the role may write in those schemas, all of it through PUBLIC: what
 * pg_net grants PUBLIC on its queue and responses, and pg_settings, which
 * Postgres opens to every role (it is SET). anon and authenticated hold the
 * same. The database API serves public and graphql_public only
 * (supabase/config.toml, [api] schemas), so no token reaches net; if it
 * ever serves net, or a function in public the role may run reads or
 * writes it, revisit.
 */
const PUBLIC_WRITES: Record<string, string[]> = {
  "net._http_response": ["DELETE", "INSERT", "REFERENCES", "TRIGGER", "TRUNCATE", "UPDATE"],
  "net.http_request_queue": ["DELETE", "INSERT", "REFERENCES", "TRIGGER", "TRUNCATE", "UPDATE"],
  "net.http_request_queue_id_seq": ["sequence SELECT", "sequence UPDATE", "sequence USAGE"],
  "pg_catalog.pg_settings": ["UPDATE"],
};

/** Schemas Supabase serves that the role must not reach (#268). */
const CLOSED_SCHEMAS = ["storage", "graphql_public", "realtime"];

/**
 * user_roles' columns. The role reads the table whole, which is safe only
 * while no column names a person other than the row's own user_id
 * (20261126160000). A new column fails this until someone decides whether
 * an assistant may read it; if it names another person, or holds anything
 * else outside ADR-007 decision 6, grant the table by column instead.
 */
const USER_ROLES_COLUMNS = [
  "id",
  "user_id",
  "role",
  "scope_type",
  "scope_id",
  "created_at",
  "scope_org_id",
  "scope_microgrid_id",
  "scope_tenant_id",
];

/**
 * Tables whose first grant to the role brings RESTRICTIVE policies TO
 * mgm_agent with it (ADR-008 decision 8): without them the staff policies,
 * which name no role, would show a staff member's assistant every tenant of
 * the organization.
 */
const RESTRICTED_ON_FIRST_GRANT = ["public.tenants", "public.tenant_devices"];

// ── Helpers ────────────────────────────────────────────────────────────────

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  expect(result.ok, result.output).toBe(true);
  return JSON.parse(result.stdout) as T[];
}

/** A relation's or a function's name, schema-qualified whatever the search path. */
const RELATION = (c: string) => `${c}.relnamespace::regnamespace::text || '.' || ${c}.relname`;
const FUNCTION = (p: string) =>
  `${p}.pronamespace::regnamespace::text || '.' || ${p}.proname || '(' || oidvectortypes(${p}.proargtypes) || ')'`;

const PUBLIC_RELATIONS = `
  SELECT c.oid, c.relname, c.relkind
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')`;

/** A PostgREST refusal of a privilege: 42501, or a function left out of the schema cache. */
function expectRefused(error: { code?: string; message?: string } | null, what: string) {
  expect(error, what).not.toBeNull();
  const refused =
    error!.code === "42501" ||
    error!.message?.toLowerCase().includes("permission denied") ||
    error!.code === "PGRST202";
  expect(refused, `${what}: ${JSON.stringify(error)}`).toBe(true);
}

// ── Fixtures ───────────────────────────────────────────────────────────────

const RUN = randomUUID().slice(0, 8);
const EMAILS = {
  superAdmin: `agent-role-super-${RUN}@test.local`,
  manager: `agent-role-manager-${RUN}@test.local`,
  otherManager: `agent-role-other-${RUN}@test.local`,
  tenant: `agent-role-tenant-${RUN}@test.local`,
  staffTenant: `agent-role-staff-tenant-${RUN}@test.local`,
};
const ORG = randomUUID();
const OTHER_ORG = randomUUID();
/** An organization every user here reaches, where the assistant plugin stays off. */
const OFF_ORG = randomUUID();
/** One community, microgrid and edge in each organization. */
const PLACES = {
  [ORG]: { community: randomUUID(), microgrid: randomUUID(), edge: randomUUID() },
  [OTHER_ORG]: { community: randomUUID(), microgrid: randomUUID(), edge: randomUUID() },
  [OFF_ORG]: { community: randomUUID(), microgrid: randomUUID(), edge: randomUUID() },
};

let superAdmin: TestUser;
let manager: TestUser;
let otherManager: TestUser;
let tenant: TestUser;
/** A manager of OTHER_ORG who also rents the own unit there. */
let staffTenant: TestUser;

/**
 * Two units on OTHER_ORG's microgrid, where the assistant and the tenant app
 * are on: the tenant's own and another tenant's, each with its primary
 * consumption meter (20261130100000, 20261130110000).
 */
const UNITS = { own: randomUUID(), other: randomUUID() };
const METERS = { own: randomUUID(), other: randomUUID() };
/** A device on OFF_ORG's edge, where the assistant stays off; every manager here reaches it. */
const OFF_DEVICE = randomUUID();

describe.skipIf(skip)("mgm_agent, the assistant's database role (#274)", { timeout: 120_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    const svc = await serviceClient();
    for (const [id, name] of [
      [ORG, "Agent role org"],
      [OTHER_ORG, "Agent role other org"],
      [OFF_ORG, "Agent role off org"],
    ]) {
      const { error } = await svc.from("organizations").insert({ id, name });
      expect(error).toBeNull();
    }
    for (const [org, place] of Object.entries(PLACES)) {
      for (const [table, row] of [
        ["communities", { id: place.community, org_id: org, name: `Community ${org.slice(0, 4)}` }],
        [
          "microgrids",
          { id: place.microgrid, community_id: place.community, name: `Microgrid ${org.slice(0, 4)}`, currency: "UGX", address_city: "Kampala" },
        ],
        ["edges", { id: place.edge, microgrid_id: place.microgrid, name: `Edge ${org.slice(0, 4)}`, openems_edge_id: "edge0" }],
      ] as const) {
        const { error } = await svc.from(table).insert(row);
        expect(error, table).toBeNull();
      }
    }
    // Billing turned off for ORG, and the assistant turned on for ORG and
    // OTHER_ORG; every other plugin answers its default, so the assistant
    // stays off for OFF_ORG.
    const { error: pluginError } = await svc.from("mgm_plugins").insert([
      { org_id: ORG, plugin_name: "billing", version: "1", enabled: false },
      { org_id: ORG, plugin_name: "assistant", version: "1", enabled: true },
      { org_id: OTHER_ORG, plugin_name: "assistant", version: "1", enabled: true },
      { org_id: OTHER_ORG, plugin_name: "tenant-app", version: "1", enabled: true },
    ]);
    expect(pluginError).toBeNull();

    const place = PLACES[OTHER_ORG];
    for (const [table, rows] of [
      [
        "tenants",
        [
          { id: UNITS.own, microgrid_id: place.microgrid, display_name: "Own renter", unit_label: "A1", primary_phone: "+256700000302" },
          { id: UNITS.other, microgrid_id: place.microgrid, display_name: "Other renter", unit_label: "B2", primary_phone: "+256700000303" },
        ],
      ],
      [
        "devices",
        [
          { id: METERS.own, edge_id: place.edge, name: "Meter named after its renter", device_type: "consumption_meter", openems_component_id: "meter1" },
          { id: METERS.other, edge_id: place.edge, name: "Meter named after the other renter", device_type: "consumption_meter", openems_component_id: "meter2" },
          { id: OFF_DEVICE, edge_id: PLACES[OFF_ORG].edge, name: "Meter where the assistant is off", device_type: "consumption_meter", openems_component_id: "meter3" },
        ],
      ],
      [
        "tenant_devices",
        [
          { tenant_id: UNITS.own, device_id: METERS.own, role: "primary_consumption_meter", effective_from: "2026-01-01" },
          { tenant_id: UNITS.other, device_id: METERS.other, role: "primary_consumption_meter", effective_from: "2026-01-01" },
        ],
      ],
    ] as const) {
      const { error } = await svc.from(table).insert(rows as never);
      expect(error, table).toBeNull();
    }

    superAdmin = await createTestUser({ email: EMAILS.superAdmin, role: "super_admin" });
    manager = await createTestUser({
      email: EMAILS.manager,
      role: "org_manager",
      scopeId: ORG,
      extraRoles: [
        { role: "org_manager", scopeType: "org", scopeId: OTHER_ORG },
        { role: "org_manager", scopeType: "org", scopeId: OFF_ORG },
      ],
    });
    otherManager = await createTestUser({
      email: EMAILS.otherManager,
      role: "org_manager",
      scopeId: OTHER_ORG,
      extraRoles: [{ role: "org_manager", scopeType: "org", scopeId: OFF_ORG }],
    });
    tenant = await createTestUser({ email: EMAILS.tenant, role: "tenant", scopeId: UNITS.own });
    staffTenant = await createTestUser({
      email: EMAILS.staffTenant,
      role: "org_manager",
      scopeId: OTHER_ORG,
      extraRoles: [{ role: "tenant", scopeType: "tenant", scopeId: UNITS.own }],
    });
  }, 60_000);

  afterAll(async () => {
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG, OFF_ORG], userEmails: Object.values(EMAILS) });
  }, 60_000);

  // ── 1. The guard ─────────────────────────────────────────────────────────

  describe("the role's grants, from the catalogs", () => {
    it("is NOLOGIN and holds no attribute beyond a plain role", () => {
      const [role] = ownerRows<Record<string, boolean>>(
        `SELECT rolcanlogin, rolinherit, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
           FROM pg_roles WHERE rolname = '${ROLE}'`
      );
      expect(role).toEqual({
        rolcanlogin: false,
        rolinherit: false,
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
      });
    });

    it("is a member of no role, and only authenticator may switch to it", () => {
      const memberOf = ownerRows<{ role: string }>(
        `SELECT pg_get_userbyid(roleid) AS role FROM pg_auth_members WHERE member = '${ROLE}'::regrole`
      );
      expect(memberOf).toEqual([]);

      // The role that created it holds ADMIN OPTION on it, with neither SET
      // nor INHERIT, as Postgres 16 and later give a role's creator; that
      // lets it grant the role, not use it.
      const members = ownerRows<{ member: string; admin: boolean; inherit: boolean; set: boolean }>(
        `SELECT pg_get_userbyid(member) AS member, admin_option AS admin,
                inherit_option AS inherit, set_option AS set
           FROM pg_auth_members WHERE roleid = '${ROLE}'::regrole ORDER BY 1`
      );
      expect(members.filter((m) => m.set || m.inherit)).toEqual([
        { member: "authenticator", admin: false, inherit: false, set: true },
      ]);
      for (const m of members.filter((m) => !m.set && !m.inherit)) {
        expect(m.member, "only the role's creator may hold ADMIN OPTION alone").toBe("postgres");
      }

      const [reach] = ownerRows<Record<string, boolean>>(
        `SELECT pg_has_role('authenticated', '${ROLE}', 'MEMBER') AS authenticated_is_agent,
                pg_has_role('${ROLE}', 'authenticated', 'MEMBER') AS agent_is_authenticated,
                pg_has_role('${ROLE}', 'service_role', 'MEMBER') AS agent_is_service_role,
                pg_has_role('${ROLE}', 'anon', 'MEMBER') AS agent_is_anon`
      );
      expect(reach).toEqual({
        authenticated_is_agent: false,
        agent_is_authenticated: false,
        agent_is_service_role: false,
        agent_is_anon: false,
      });
    });

    it("holds exactly the listed table and column grants, in every schema", () => {
      const tables = ownerRows<{ relation: string; privilege: string }>(
        `SELECT ${RELATION("c")} AS relation, a.privilege_type AS privilege
           FROM pg_class c, aclexplode(c.relacl) a
          WHERE a.grantee = '${ROLE}'::regrole
          ORDER BY 1, 2`
      );
      expect(tables).toEqual(TABLE_GRANTS);

      const columns = ownerRows<{ relation: string; column: string; privilege: string }>(
        `SELECT ${RELATION("c")} AS relation, at.attname AS column, a.privilege_type AS privilege
           FROM pg_attribute at
           JOIN pg_class c ON c.oid = at.attrelid,
                aclexplode(at.attacl) a
          WHERE a.grantee = '${ROLE}'::regrole
          ORDER BY 1, 2, 3`
      );
      expect(columns).toEqual(COLUMN_GRANTS);
    });

    // A default privilege takes effect at the next CREATE, in whatever pull
    // request makes the next table or function, so it is pinned here, in
    // the commit that adds it. None names the role, and none names PUBLIC
    // (Supabase sets none today). Postgres's own default, EXECUTE for PUBLIC
    // on every new function, is stored here only in a global entry
    // (ALTER DEFAULT PRIVILEGES with no IN SCHEMA), which repeats it; the
    // query leaves that one case out, and the definer-function check below
    // covers it.
    it("is named by no default privilege, and neither is PUBLIC", () => {
      const defaults = ownerRows<{ owner: string; schema: string | null; type: string; privilege: string; grantee: string }>(
        `SELECT d.defaclrole::regrole::text AS owner, d.defaclnamespace::regnamespace::text AS schema,
                d.defaclobjtype::text AS type, a.privilege_type AS privilege,
                CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS grantee
           FROM pg_default_acl d, aclexplode(d.defaclacl) a
          WHERE a.grantee IN ('${ROLE}'::regrole, 0)
            AND NOT (a.grantee = 0 AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f' AND a.privilege_type = 'EXECUTE')
          ORDER BY 1, 2, 3, 4, 5`
      );
      expect(defaults).toEqual([]);
    });

    it("may use exactly the listed schemas", () => {
      const usable = ownerRows<{ schema: string }>(
        `SELECT nspname AS schema FROM pg_namespace
          WHERE has_schema_privilege('${ROLE}', oid, 'USAGE')`
      );
      expect(usable.map((r) => r.schema).sort()).toEqual([...USABLE_SCHEMAS].sort());
    });

    it("may write nothing in the schemas it may use but what PUBLIC holds, and read only the listed tables in public", () => {
      const writable = ownerRows<{ relation: string; privilege: string }>(
        `WITH rel AS (
           SELECT c.oid, ${RELATION("c")} AS relation, c.relkind
             FROM pg_class c
            WHERE has_schema_privilege('${ROLE}', c.relnamespace, 'USAGE')
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
         )
         SELECT relation, p AS privilege
           FROM rel, unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
          WHERE relkind <> 'S' AND has_table_privilege('${ROLE}', oid, p)
         UNION ALL
         SELECT relation, 'column ' || p
           FROM rel, unnest(ARRAY['INSERT', 'UPDATE', 'REFERENCES']) p
          WHERE relkind <> 'S' AND NOT has_table_privilege('${ROLE}', oid, p)
            AND has_any_column_privilege('${ROLE}', oid, p)
         UNION ALL
         SELECT relation, 'sequence ' || p
           FROM rel, unnest(ARRAY['USAGE', 'SELECT', 'UPDATE']) p
          WHERE relkind = 'S' AND has_sequence_privilege('${ROLE}', oid, p)`
      );
      const byRelation: Record<string, string[]> = {};
      for (const { relation, privilege } of writable) (byRelation[relation] ??= []).push(privilege);
      for (const privileges of Object.values(byRelation)) privileges.sort();
      expect(byRelation).toEqual(PUBLIC_WRITES);

      const readable = ownerRows<{ relation: string }>(
        `SELECT 'public.' || r.relname AS relation FROM (${PUBLIC_RELATIONS}) r
          WHERE r.relkind <> 'S' AND has_any_column_privilege('${ROLE}', r.oid, 'SELECT')
          ORDER BY 1`
      );
      expect(readable.map((r) => r.relation)).toEqual(
        [...new Set([...TABLE_GRANTS, ...COLUMN_GRANTS].map((g) => g.relation))].sort()
      );
    });

    // Postgres makes every new function executable through PUBLIC; a definer
    // function is closed to the role only by its own REVOKE … FROM PUBLIC.
    // Invoker functions run as the role, so they are not listed (ADR-008
    // decision 7).
    it("may run exactly the listed definer functions, in every schema it may use", () => {
      const runnable = ownerRows<{ fn: string }>(
        `SELECT ${FUNCTION("p")} AS fn
           FROM pg_proc p
          WHERE has_schema_privilege('${ROLE}', p.pronamespace, 'USAGE')
            AND p.prosecdef
            AND has_function_privilege('${ROLE}', p.oid, 'EXECUTE')
          ORDER BY 1`
      );
      expect(runnable.map((r) => r.fn)).toEqual([...DEFINER_FUNCTIONS].sort());

      const granted = ownerRows<{ fn: string }>(
        `SELECT ${FUNCTION("p")} AS fn
           FROM pg_proc p, aclexplode(p.proacl) a
          WHERE a.grantee = '${ROLE}'::regrole
          ORDER BY 1`
      );
      expect(granted.map((r) => r.fn)).toEqual([...DEFINER_FUNCTIONS, ...INVOKER_FUNCTIONS].sort());
    });

    it("has no usage on storage, graphql_public or realtime, and no schema grant of its own", () => {
      const open = ownerRows<{ schema: string }>(
        `SELECT s AS schema FROM unnest(ARRAY[${CLOSED_SCHEMAS.map((s) => `'${s}'`).join(", ")}]) s
          WHERE has_schema_privilege('${ROLE}', s, 'USAGE') OR has_schema_privilege('${ROLE}', s, 'CREATE')`
      );
      expect(open).toEqual([]);
      const granted = ownerRows<{ schema: string }>(
        `SELECT n.nspname AS schema FROM pg_namespace n, aclexplode(n.nspacl) a
          WHERE a.grantee = '${ROLE}'::regrole`
      );
      expect(granted).toEqual([]);
      const [db] = ownerRows<{ create: boolean }>(
        `SELECT has_database_privilege('${ROLE}', current_database(), 'CREATE') AS create`
      );
      expect(db.create).toBe(false);
    });

    it("is named by exactly the listed policies, and no policy names it on any other table", () => {
      const policies = ownerRows<Record<string, string | null>>(
        `SELECT tablename AS table, policyname AS name, permissive, cmd, qual, with_check
           FROM pg_policies
          WHERE '${ROLE}' = ANY (roles)
          ORDER BY schemaname, tablename, policyname`
      );
      expect(policies).toEqual(POLICIES);
    });

    // A policy that names no role applies to mgm_agent. One is added here
    // inside a transaction that the final RAISE rolls back: it widens what a
    // browser token reads, and not what an agent token reads.
    // On communities the policy widens the agent token's read to ORG, which
    // otherManager does not manage (place tables follow the person's access,
    // 20261129100000 § 3), but never to OFF_ORG, where the assistant is off.
    it("reads no more of organizations or user_roles, and no place where the assistant is off, when a policy that names no role is added", () => {
      const places = [ORG, OTHER_ORG, OFF_ORG].map((o) => `'${PLACES[o].community}'`).join(", ");
      const cases: [string, string, number, number][] = [
        ["public.organizations", `id IN ('${ORG}', '${OTHER_ORG}')`, 2, 1],
        ["public.user_roles", `user_id IN ('${manager.userId}', '${otherManager.userId}')`, 5, 2],
        ["public.communities", `id IN (${places})`, 3, 2],
        // otherManager reaches both devices as staff and rents neither, so its
        // agent token reads none (20261130110000 § 5).
        ["public.devices", `id IN ('${METERS.own}', '${OFF_DEVICE}')`, 2, 0],
      ];
      for (const [table, rows, browser, agent] of cases) {
        const claims = (role: string) => JSON.stringify({ sub: otherManager.userId, role });
        const result = runAsDatabaseOwner(
          [
            "DO $t$",
            "DECLARE",
            "  v_browser int;",
            "  v_agent int;",
            "BEGIN",
            `  CREATE POLICY "agent role probe: every row" ON ${table} FOR SELECT USING (true);`,
            `  GRANT ${ROLE} TO CURRENT_USER WITH SET TRUE;`,
            `  PERFORM set_config('request.jwt.claims', '${claims("authenticated")}', true);`,
            "  SET LOCAL ROLE authenticated;",
            `  SELECT count(*) INTO v_browser FROM ${table} WHERE ${rows};`,
            "  RESET ROLE;",
            `  PERFORM set_config('request.jwt.claims', '${claims(ROLE)}', true);`,
            `  SET LOCAL ROLE ${ROLE};`,
            `  SELECT count(*) INTO v_agent FROM ${table} WHERE ${rows};`,
            "  RAISE EXCEPTION 'wide-policy-probe browser=% agent=%', v_browser, v_agent;",
            "END",
            "$t$",
          ].join("\n")
        );
        expect(result.ok, result.output).toBe(false);
        expect(result.output, table).toMatch(new RegExp(`wide-policy-probe browser=${browser} agent=${agent}\\b`));
      }
    });

    it("reads user_roles, granted whole, only while its columns are the listed ones", () => {
      const columns = ownerRows<{ column: string }>(
        `SELECT attname AS column FROM pg_attribute
          WHERE attrelid = 'public.user_roles'::regclass AND attnum > 0 AND NOT attisdropped
          ORDER BY attnum`
      );
      expect(columns.map((c) => c.column)).toEqual(USER_ROLES_COLUMNS);
    });

    it("reads tenants or tenant_devices only together with a RESTRICTIVE read policy TO mgm_agent on that table", () => {
      const unrestricted = ownerRows<{ relation: string }>(
        `SELECT t AS relation
           FROM unnest(ARRAY[${RESTRICTED_ON_FIRST_GRANT.map((t) => `'${t}'`).join(", ")}]) t
          WHERE has_any_column_privilege('${ROLE}', t::regclass, 'SELECT')
            AND NOT EXISTS (
              SELECT 1 FROM pg_policy pol
               WHERE pol.polrelid = t::regclass
                 AND NOT pol.polpermissive
                 AND '${ROLE}'::regrole = ANY (pol.polroles)
                 AND pol.polcmd IN ('r', '*'))`
      );
      expect(unrestricted).toEqual([]);
    });

    // A table in the publication sends its changes to subscribers as the
    // role their token names, under that role's grants and policies. Adding
    // one needs a decision about this role at the same time (CLAUDE.md).
    it("finds no table in the supabase_realtime publication", () => {
      const published = ownerRows<{ relation: string }>(
        `SELECT schemaname || '.' || tablename AS relation
           FROM pg_publication_tables WHERE pubname = 'supabase_realtime'`
      );
      expect(published).toEqual([]);
    });

    // A read fails as a whole when a policy that applies to it calls a
    // function, or reads a table, the role may not (#268: a nested read
    // failed until the role could run the helper its policy called). So every
    // table the role may read is readable without error. Postgres records a
    // policy's read of another table per column (refobjsubid is the
    // column's number) and only a reference with no column on the table
    // itself, so the check follows it: a grant by column must cover each
    // column a policy reads.
    it("may run every function, and read every table, that a policy on a table it reads calls as it", () => {
      const missing = ownerRows<{ relation: string; policy: string; needs: string }>(
        `WITH readable AS (
           SELECT r.oid FROM (${PUBLIC_RELATIONS}) r
            WHERE r.relkind <> 'S' AND has_any_column_privilege('${ROLE}', r.oid, 'SELECT')
         ), applies AS (
           SELECT pol.oid, pol.polrelid, pol.polname
             FROM pg_policy pol
            WHERE pol.polrelid IN (SELECT oid FROM readable)
              AND pol.polcmd IN ('r', '*')
              AND (0::oid = ANY (pol.polroles) OR '${ROLE}'::regrole = ANY (pol.polroles))
         )
         SELECT a.polrelid::regclass::text AS relation, a.polname AS policy,
                p.oid::regprocedure::text AS needs
           FROM applies a
           JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = a.oid
                            AND d.refclassid = 'pg_proc'::regclass
           JOIN pg_proc p ON p.oid = d.refobjid
          WHERE NOT has_function_privilege('${ROLE}', p.oid, 'EXECUTE')
         UNION
         SELECT a.polrelid::regclass::text, a.polname,
                d.refobjid::regclass::text
                  || CASE WHEN d.refobjsubid = 0 THEN ''
                          ELSE '.' || (SELECT attname FROM pg_attribute
                                        WHERE attrelid = d.refobjid AND attnum = d.refobjsubid) END
           FROM applies a
           JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.objid = a.oid
                            AND d.refclassid = 'pg_class'::regclass AND d.refobjid <> a.polrelid
          WHERE NOT CASE WHEN d.refobjsubid = 0
                         THEN has_any_column_privilege('${ROLE}', d.refobjid, 'SELECT')
                         ELSE has_column_privilege('${ROLE}', d.refobjid, d.refobjsubid::int2, 'SELECT') END`
      );
      expect(missing).toEqual([]);
    });
  });

  // ── 2. As an agent token ─────────────────────────────────────────────────

  describe("through the database API, as an agent token", () => {
    const agentOf = async (user: TestUser) => clientAs(await mintAgentJwt(user.userId));

    it("reads the caller's own role rows, every column", async () => {
      const agent = await agentOf(manager);
      const { data, error } = await agent.from("user_roles").select("*").order("scope_id");
      expect(error).toBeNull();
      expect(data).toHaveLength(3);
      for (const row of data!) {
        expect(row.user_id).toBe(manager.userId);
        expect(row.role).toBe("org_manager");
      }
      expect(new Set(data!.map((row) => row.scope_id))).toEqual(new Set([ORG, OTHER_ORG, OFF_ORG]));
    });

    it("gives a super admin's agent token their own rows and no one else's", async () => {
      // The same person's browser token reads every role row (00002).
      const { data: everyone, error: browserError } = await superAdmin.client
        .from("user_roles")
        .select("user_id")
        .in("user_id", [superAdmin.userId, manager.userId, otherManager.userId]);
      expect(browserError).toBeNull();
      expect(new Set(everyone!.map((r) => r.user_id))).toEqual(
        new Set([superAdmin.userId, manager.userId, otherManager.userId])
      );

      const agent = await agentOf(superAdmin);
      const { data, error } = await agent.from("user_roles").select("user_id, role, scope_type, scope_id");
      expect(error).toBeNull();
      expect(data).toEqual([{ user_id: superAdmin.userId, role: "super_admin", scope_type: "org", scope_id: null }]);

      const { data: asked, error: askedError } = await agent
        .from("user_roles")
        .select("id")
        .in("user_id", [manager.userId, otherManager.userId]);
      expect(askedError).toBeNull();
      expect(asked).toEqual([]);
    });

    it("reads the ids and names of the caller's own organizations, and no other column", async () => {
      const both = [ORG, OTHER_ORG];
      const cases: [string, TestUser, string[]][] = [
        ["manager of both", manager, [ORG, OTHER_ORG]],
        ["manager of one", otherManager, [OTHER_ORG]],
        ["super admin", superAdmin, [ORG, OTHER_ORG]],
      ];
      for (const [who, user, expected] of cases) {
        const agent = await agentOf(user);
        // The read visibleOrganizations makes (src/lib/gui/host/server/organization.ts).
        const { data, error } = await agent.from("organizations").select("id, name").in("id", both).order("name");
        expect(error, who).toBeNull();
        expect(data!.map((r) => r.id).sort(), who).toEqual([...expected].sort());
        // The same person's browser token reads the same rows.
        const { data: browser } = await user.client.from("organizations").select("id").in("id", both);
        expect(browser!.map((r) => r.id).sort(), who).toEqual([...expected].sort());
      }
      const agent = await agentOf(superAdmin);
      for (const columns of ["address_city", "*"]) {
        const { error } = await agent.from("organizations").select(columns).limit(1);
        expect(error?.code, columns).toBe("42501");
      }
    });

    it("reads the ids, names and parents of the caller's communities, microgrids and edges where the assistant is on, and no other column", async () => {
      // [who, user, organizations their browser token reaches, those where the assistant is on]
      const cases: [string, TestUser, string[], string[]][] = [
        ["manager of all three", manager, [ORG, OTHER_ORG, OFF_ORG], [ORG, OTHER_ORG]],
        ["manager of two", otherManager, [OTHER_ORG, OFF_ORG], [OTHER_ORG]],
        ["super admin", superAdmin, [ORG, OTHER_ORG, OFF_ORG], [ORG, OTHER_ORG]],
      ];
      const ids = (kind: "community" | "microgrid" | "edge", orgs: string[]) => orgs.map((o) => PLACES[o][kind]).sort();
      const all = [ORG, OTHER_ORG, OFF_ORG];
      for (const [who, user, reached, expected] of cases) {
        const agent = await agentOf(user);
        // The reads the agent listing makes (src/lib/gui/host/server/agent-places.ts),
        // here without its filter to the organizations where the assistant is on.
        const communities = await agent.from("communities").select("id, name, org_id").in("id", ids("community", all));
        expect(communities.error, who).toBeNull();
        expect(communities.data!.map((r) => r.id).sort(), who).toEqual(ids("community", expected));
        const microgrids = await agent
          .from("microgrids")
          .select("id, name, community_id, communities!inner(org_id)")
          .in("id", ids("microgrid", all));
        expect(microgrids.error, who).toBeNull();
        expect(microgrids.data!.map((r) => r.id).sort(), who).toEqual(ids("microgrid", expected));
        const edges = await agent.from("edges").select("id, name, microgrid_id").in("id", ids("edge", all));
        expect(edges.error, who).toBeNull();
        expect(edges.data!.map((r) => r.id).sort(), who).toEqual(ids("edge", expected));
        // Asked for OFF_ORG's places by id, the agent token reads none.
        for (const [table, id] of [
          ["communities", PLACES[OFF_ORG].community],
          ["microgrids", PLACES[OFF_ORG].microgrid],
          ["edges", PLACES[OFF_ORG].edge],
        ] as const) {
          const off = await agent.from(table).select("id, name").eq("id", id);
          expect(off.error, `${who} ${table}`).toBeNull();
          expect(off.data, `${who} ${table}`).toEqual([]);
        }
        // The same person's browser token reads every place they reach.
        for (const [table, kind] of [
          ["communities", "community"],
          ["microgrids", "microgrid"],
          ["edges", "edge"],
        ] as const) {
          const { data: browser } = await user.client.from(table).select("id").in("id", ids(kind, all));
          expect(browser!.map((r) => r.id).sort(), `${who} ${table}`).toEqual(ids(kind, reached));
        }
      }

      // Turning the assistant on for OFF_ORG opens its places to the agent token, and off again closes them.
      const svc = await serviceClient();
      const agent = await agentOf(otherManager);
      const read = async () => (await agent.from("edges").select("id").eq("id", PLACES[OFF_ORG].edge)).data;
      const { error: onError } = await svc.from("mgm_plugins").insert({ org_id: OFF_ORG, plugin_name: "assistant", version: "1", enabled: true });
      expect(onError).toBeNull();
      try {
        expect(await read()).toEqual([{ id: PLACES[OFF_ORG].edge }]);
        await svc.from("mgm_plugins").update({ enabled: false }).eq("org_id", OFF_ORG).eq("plugin_name", "assistant");
        expect(await read()).toEqual([]);
      } finally {
        await svc.from("mgm_plugins").delete().eq("org_id", OFF_ORG).eq("plugin_name", "assistant");
      }
    });

    it("refuses every other column of communities, microgrids and edges", async () => {
      const agent = await agentOf(superAdmin);
      for (const [table, columns] of [
        ["communities", "*"],
        ["microgrids", "address_city"],
        ["microgrids", "lat"],
        ["microgrids", "ems_backend_url"],
        ["microgrids", "*"],
        ["edges", "openems_edge_id"],
        ["edges", "*"],
      ] as const) {
        const { error } = await agent.from(table).select(columns).limit(1);
        expect(error?.code, `${table} ${columns}`).toBe("42501");
      }
    });

    it("gets the plugin gate's answers, the same as the browser token", async () => {
      const agent = await agentOf(manager);
      const cases: [string, string, boolean][] = [
        [ORG, "billing", false], // its row turns it off
        [ORG, "metering", true], // no row: on by default
        [ORG, "tenant-app", false], // no row: off by default
        [ORG, "assistant", true], // its row turns it on
        [OFF_ORG, "assistant", false], // no row: off by default
        [OTHER_ORG, "billing", true],
      ];
      for (const [org, plugin, expected] of cases) {
        for (const db of [agent, manager.client]) {
          const { data, error } = await db.rpc("mgm_plugin_enabled_for_org", {
            _org_id: org,
            _plugin_name: plugin,
          });
          expect(error, `${plugin}`).toBeNull();
          expect(data, `${org} ${plugin}`).toBe(expected);
        }
      }
    });

    it("is refused every insert, update and delete, on every table in public", async () => {
      const tables = ownerRows<{ relation: string; column: string }>(
        `SELECT r.relname AS relation,
                (SELECT a.attname FROM pg_attribute a
                  WHERE a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
                    AND a.attidentity = '' AND a.attgenerated = ''
                  ORDER BY a.attnum LIMIT 1) AS column
           FROM (${PUBLIC_RELATIONS}) r
          WHERE r.relkind IN ('r', 'p')
          ORDER BY 1`
      );
      expect(tables.map((t) => t.relation)).toContain("user_roles");
      const agent = await agentOf(superAdmin);
      for (const { relation, column } of tables) {
        const insert = await agent.from(relation).insert({});
        expectRefused(insert.error, `insert into ${relation}`);
        const update = await agent
          .from(relation)
          .update({ [column]: null })
          .is(column, null);
        expectRefused(update.error, `update ${relation}`);
        const remove = await agent.from(relation).delete().is(column, null);
        expectRefused(remove.error, `delete from ${relation}`);
      }
      // A super admin's own role row, which the agent token reads, stays as it was.
      const { data } = await agent.from("user_roles").select("role");
      expect(data).toEqual([{ role: "super_admin" }]);
    });

    it("is refused, with 42501, a table or column it is not granted, where the browser token reads it", async () => {
      const agent = await agentOf(superAdmin);
      for (const [table, columns] of [
        ["mgm_plugins", "id"],
        ["tenants", "display_name"],
        ["tenants", "unit_label"],
        ["tenants", "*"],
        ["tenant_devices", "id"],
        ["tenant_devices", "*"],
        ["devices", "name"],
        ["devices", "config"],
        ["devices", "*"],
      ] as const) {
        const { error } = await agent.from(table).select(columns).limit(1);
        expect(error?.code, `${table} ${columns}`).toBe("42501");
      }
      const { data, error } = await superAdmin.client.from("mgm_plugins").select("org_id").eq("org_id", ORG).eq("plugin_name", "billing");
      expect(error).toBeNull();
      expect(data).toEqual([{ org_id: ORG }]);
    });

    it("is refused a definer function that is not listed", async () => {
      const agent = await agentOf(superAdmin);
      const calls: [string, Record<string, unknown>][] = [
        ["fn_list_visible_users", { _target_user_ids: null }],
        ["fn_tenant_access_list", { _tenant_id: randomUUID() }],
        ["fn_tenant_access_count", { _tenant_ids: [randomUUID()] }],
      ];
      for (const [fn, args] of calls) {
        const { error } = await agent.rpc(fn, args);
        expectRefused(error, fn);
      }
      // The same call with the browser token is answered.
      const { error } = await superAdmin.client.rpc("fn_tenant_access_list", { _tenant_id: UNITS.own });
      expect(error).toBeNull();
    });

    it("gets no row from fn_tenant_home, a super admin's and a manager of the unit's organization included", async () => {
      // fn_tenant_home answers only a caller holding a tenant row for the
      // unit (user_can_access_tenant, which has no staff branch), and both
      // plugins are on for the unit's organization, OTHER_ORG, so nothing
      // but the tenant row decides this.
      for (const [label, user] of [
        ["super admin", superAdmin],
        ["manager", manager],
      ] as const) {
        const agent = await agentOf(user);
        const { data, error } = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
        expect(error, label).toBeNull();
        expect(data, label).toEqual([]);
      }
    });

    // The staff policy on devices names no role, so it applies to an agent
    // token, and a super admin passes it for every device. Only the
    // RESTRICTIVE policy on devices (20261130110000 § 5), which has no staff
    // branch, keeps a staff member's agent token from the devices the person
    // reaches as staff: tenant.home needs a tenant's own meters alone.
    it("reads no device it reaches as staff, wherever the assistant is on", async () => {
      const all = [METERS.own, METERS.other, OFF_DEVICE];
      const svc = await serviceClient();
      const { error: onError } = await svc.from("mgm_plugins").insert({ org_id: OFF_ORG, plugin_name: "assistant", version: "1", enabled: true });
      expect(onError).toBeNull();
      try {
        for (const [who, user] of [
          ["manager of all three", manager],
          ["manager of two", otherManager],
          ["super admin", superAdmin],
        ] as const) {
          const agent = await agentOf(user);
          const { data, error } = await agent.from("devices").select("id, edge_id").in("id", all);
          expect(error, who).toBeNull();
          expect(data, who).toEqual([]);
          const unfiltered = await agent.from("devices").select("id").limit(1);
          expect(unfiltered.error, who).toBeNull();
          expect(unfiltered.data, who).toEqual([]);
          const browser = await user.client.from("devices").select("id").in("id", all);
          expect(browser.data!.map((r) => r.id).sort(), who).toEqual([...all].sort());
        }
      } finally {
        await svc.from("mgm_plugins").delete().eq("org_id", OFF_ORG).eq("plugin_name", "assistant");
      }
    });

    it("reads, for a staff member who also rents a unit, that unit's meters and no other device", async () => {
      const agent = await agentOf(staffTenant);
      const { data, error } = await agent.from("devices").select("id, edge_id").in("id", [METERS.own, METERS.other, OFF_DEVICE]);
      expect(error).toBeNull();
      expect(data).toEqual([{ id: METERS.own, edge_id: PLACES[OTHER_ORG].edge }]);
      const browser = await staffTenant.client.from("devices").select("id").in("id", [METERS.own, METERS.other]);
      expect(browser.data!.map((r) => r.id).sort()).toEqual([METERS.own, METERS.other].sort());
    });
  });

  // ── 3. A tenant's own assistant (#302) ──────────────────────────────────

  describe("through the database API, as an agent token signed in as a tenant", () => {
    const agentOf = async (user: TestUser) => clientAs(await mintAgentJwt(user.userId));

    it("reads its own unit through fn_tenant_home, as the agent listing does, and nothing of another unit", async () => {
      const agent = await agentOf(tenant);
      const own = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
      expect(own.error).toBeNull();
      expect(own.data).toEqual([expect.objectContaining({ tenant_id: UNITS.own, organization_id: OTHER_ORG })]);
      const other = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.other });
      expect(other.error).toBeNull();
      expect(other.data).toEqual([]);
    });

    it("gets no row from fn_tenant_home while the assistant or the tenant app is off for the unit's organization", async () => {
      const svc = await serviceClient();
      const agent = await agentOf(tenant);
      for (const plugin of ["assistant", "tenant-app"]) {
        const off = await svc.from("mgm_plugins").update({ enabled: false }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
        expect(off.error, plugin).toBeNull();
        try {
          const { data, error } = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
          expect(error, plugin).toBeNull();
          expect(data, plugin).toEqual([]);
          // The tenant's own browser token is answered as before.
          const browser = await tenant.client.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
          expect(browser.data, plugin).toEqual([expect.objectContaining({ tenant_id: UNITS.own })]);
        } finally {
          const on = await svc.from("mgm_plugins").update({ enabled: true }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
          expect(on.error, plugin).toBeNull();
        }
      }
      const { data } = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
      expect(data).toEqual([expect.objectContaining({ tenant_id: UNITS.own })]);
    });

    // 20261130110000 §§ 4 and 5: the database refuses these reads itself,
    // whatever route or direct database API call makes them.
    it("reads none of its unit's tenant row, meter assignments or devices while the assistant or the tenant app is off for the unit's organization, and reads them again once both are on", async () => {
      const svc = await serviceClient();
      const asTenant = await agentOf(tenant);
      const asStaffTenant = await agentOf(staffTenant);
      const links = async (agent: Awaited<ReturnType<typeof agentOf>>) =>
        (await agent.from("tenant_devices").select("tenant_id, device_id").eq("tenant_id", UNITS.own)).data;
      const devices = async (agent: Awaited<ReturnType<typeof agentOf>>) =>
        (await agent.from("devices").select("id").in("id", [METERS.own, METERS.other])).data!.map((r) => r.id).sort();
      const unit = async (agent: Awaited<ReturnType<typeof agentOf>>) =>
        (await agent.from("tenants").select("id").eq("id", UNITS.own)).data;
      const own = [{ tenant_id: UNITS.own, device_id: METERS.own }];

      expect(await links(asTenant)).toEqual(own);
      expect(await devices(asTenant)).toEqual([METERS.own]);
      expect(await unit(asStaffTenant)).toEqual([{ id: UNITS.own }]);
      expect(await links(asStaffTenant)).toEqual(own);
      expect(await devices(asStaffTenant)).toEqual([METERS.own]);

      for (const plugin of ["assistant", "tenant-app"]) {
        const off = await svc.from("mgm_plugins").update({ enabled: false }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
        expect(off.error, plugin).toBeNull();
        try {
          expect(await links(asTenant), plugin).toEqual([]);
          expect(await devices(asTenant), plugin).toEqual([]);
          expect(await unit(asStaffTenant), plugin).toEqual([]);
          expect(await links(asStaffTenant), plugin).toEqual([]);
          // Being a manager of OTHER_ORG reads no device either.
          expect(await devices(asStaffTenant), plugin).toEqual([]);
          // The tenant's own browser token reads as before.
          const browser = await tenant.client.from("tenant_devices").select("device_id").eq("tenant_id", UNITS.own);
          expect(browser.data, plugin).toEqual([{ device_id: METERS.own }]);
        } finally {
          const on = await svc.from("mgm_plugins").update({ enabled: true }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
          expect(on.error, plugin).toBeNull();
        }
      }

      expect(await links(asTenant)).toEqual(own);
      expect(await devices(asTenant)).toEqual([METERS.own]);
      expect(await unit(asStaffTenant)).toEqual([{ id: UNITS.own }]);
      expect(await links(asStaffTenant)).toEqual(own);
      expect(await devices(asStaffTenant)).toEqual([METERS.own]);
    });

    it("reads only its own role row, the one the host's units start from", async () => {
      const agent = await agentOf(tenant);
      const { data, error } = await agent.from("user_roles").select("user_id, role, scope_type, scope_id");
      expect(error).toBeNull();
      expect(data).toEqual([{ user_id: tenant.userId, role: "tenant", scope_type: "tenant", scope_id: UNITS.own }]);
    });

    it("reads its own meter assignments with their devices, as tenant.home's loader does, and nothing of another unit", async () => {
      const agent = await agentOf(tenant);
      // The loader's read for an agent client
      // (src/lib/tenant-app/infrastructure/supabase-repository.ts),
      // labelling a meter by component id and type rather than by name.
      const { data, error } = await agent
        .from("tenant_devices")
        .select("tenant_id, device_id, role, effective_from, effective_to, devices!inner(id, openems_component_id, device_type)")
        .in("tenant_id", [UNITS.own, UNITS.other])
        .eq("role", "primary_consumption_meter")
        .eq("devices.device_type", "consumption_meter");
      expect(error).toBeNull();
      expect(data).toEqual([
        {
          tenant_id: UNITS.own,
          device_id: METERS.own,
          role: "primary_consumption_meter",
          effective_from: "2026-01-01",
          effective_to: null,
          devices: { id: METERS.own, openems_component_id: "meter1", device_type: "consumption_meter" },
        },
      ]);
      // Asked for the other unit alone, it reads nothing.
      const other = await agent.from("tenant_devices").select("device_id").eq("tenant_id", UNITS.other);
      expect(other.error).toBeNull();
      expect(other.data).toEqual([]);
      // The browser loader's read, with the device's name, is refused.
      const named = await agent.from("tenant_devices").select("device_id, devices!inner(id, name, device_type)").eq("tenant_id", UNITS.own);
      expect(named.error?.code).toBe("42501");
    });

    it("reads its own devices' ids, edges and component ids, the usage source's read, and never a device's name or config", async () => {
      const agent = await agentOf(tenant);
      const { data, error } = await agent
        .from("devices")
        .select("id, edge_id, openems_component_id")
        .in("id", [METERS.own, METERS.other])
        .eq("device_type", "consumption_meter");
      expect(error).toBeNull();
      expect(data).toEqual([{ id: METERS.own, edge_id: PLACES[OTHER_ORG].edge, openems_component_id: "meter1" }]);
      for (const columns of ["name", "config", "id, name", "*"]) {
        const refused = await agent.from("devices").select(columns).eq("id", METERS.own);
        expect(refused.error?.code, columns).toBe("42501");
      }
    });

    it("reads no tenants row, its own included, and gets its unit's names only through fn_tenant_home", async () => {
      const agent = await agentOf(tenant);
      const rows = await agent.from("tenants").select("id, microgrid_id").in("id", [UNITS.own, UNITS.other]);
      expect(rows.error).toBeNull();
      expect(rows.data).toEqual([]);
      for (const columns of ["display_name", "unit_label", "*"]) {
        const named = await agent.from("tenants").select(columns).eq("id", UNITS.own);
        expect(named.error?.code, columns).toBe("42501");
      }
      const own = await agent.rpc("fn_tenant_home", { _tenant_id: UNITS.own });
      expect(own.data).toEqual([expect.objectContaining({ tenant_id: UNITS.own, display_name: "Own renter", unit_label: "A1" })]);
      const browser = await tenant.client.from("tenants").select("id");
      expect(browser.data).toEqual([{ id: UNITS.own }]);
    });

    it("asks fn_tenant_shared_meter_days about its own unit only", async () => {
      const agent = await agentOf(tenant);
      const own = await agent.rpc("fn_tenant_shared_meter_days", { _tenant_id: UNITS.own, _from_date: "2026-11-01", _to_date: "2026-11-30" });
      expect(own.error).toBeNull();
      expect(own.data).toEqual([]);
      const other = await agent.rpc("fn_tenant_shared_meter_days", { _tenant_id: UNITS.other, _from_date: "2026-11-01", _to_date: "2026-11-30" });
      expectRefused(other.error, "another unit's shared days");
    });

    // 20261130110000 § 6: the shared days are refused to an agent token
    // while the assistant is off, as fn_tenant_home's answer is, and to
    // every caller while the tenant app is off, as before.
    it("is refused fn_tenant_shared_meter_days while the assistant or the tenant app is off for the unit's organization, and answered again once both are on", async () => {
      const svc = await serviceClient();
      // A third unit that holds the tenant's meter as its primary in
      // January, so the own unit's answer is not empty.
      const sharer = randomUUID();
      const place = PLACES[OTHER_ORG];
      const unitInsert = await svc
        .from("tenants")
        .insert({ id: sharer, microgrid_id: place.microgrid, display_name: "Sharing renter", unit_label: "C3", primary_phone: "+256700000304" });
      expect(unitInsert.error).toBeNull();
      const linkInsert = await svc.from("tenant_devices").insert({
        tenant_id: sharer,
        device_id: METERS.own,
        role: "primary_consumption_meter",
        effective_from: "2026-01-01",
        effective_to: "2026-02-01",
      });
      expect(linkInsert.error).toBeNull();
      const range = { _tenant_id: UNITS.own, _from_date: "2026-01-01", _to_date: "2026-03-01" };
      const shared = [{ device_id: METERS.own, effective_from: "2026-01-01", effective_to: "2026-02-01" }];
      const agents: [string, Awaited<ReturnType<typeof agentOf>>][] = [
        ["tenant", await agentOf(tenant)],
        ["staff member who rents", await agentOf(staffTenant)],
      ];
      try {
        for (const [who, agent] of agents) {
          const on = await agent.rpc("fn_tenant_shared_meter_days", range);
          expect(on.error, who).toBeNull();
          expect(on.data, who).toEqual(shared);
        }
        for (const plugin of ["assistant", "tenant-app"]) {
          const off = await svc.from("mgm_plugins").update({ enabled: false }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
          expect(off.error, plugin).toBeNull();
          try {
            for (const [who, agent] of agents) {
              const refused = await agent.rpc("fn_tenant_shared_meter_days", range);
              expectRefused(refused.error, `${who}, ${plugin} off`);
              expect(refused.data, `${who}, ${plugin} off`).toBeNull();
            }
            // The tenant's own browser token is answered as before: while
            // only the assistant is off, and not while the tenant app is.
            const browser = await tenant.client.rpc("fn_tenant_shared_meter_days", range);
            if (plugin === "assistant") {
              expect(browser.error, plugin).toBeNull();
              expect(browser.data, plugin).toEqual(shared);
            } else {
              expectRefused(browser.error, `browser, ${plugin} off`);
            }
          } finally {
            const on = await svc.from("mgm_plugins").update({ enabled: true }).eq("org_id", OTHER_ORG).eq("plugin_name", plugin);
            expect(on.error, plugin).toBeNull();
          }
        }
        for (const [who, agent] of agents) {
          const again = await agent.rpc("fn_tenant_shared_meter_days", range);
          expect(again.error, who).toBeNull();
          expect(again.data, who).toEqual(shared);
        }
      } finally {
        await svc.from("tenant_devices").delete().eq("tenant_id", sharer);
        await svc.from("tenants").delete().eq("id", sharer);
      }
    });

    it("gives a staff member's agent token no tenant row and no tenant_devices row, where its browser token reads both", async () => {
      const both = [UNITS.own, UNITS.other];
      for (const [who, user] of [
        ["manager", manager],
        ["super admin", superAdmin],
      ] as const) {
        const agent = await agentOf(user);
        const tenants = await agent.from("tenants").select("id, microgrid_id").in("id", both);
        expect(tenants.error, who).toBeNull();
        expect(tenants.data, who).toEqual([]);
        const links = await agent.from("tenant_devices").select("tenant_id, device_id").in("tenant_id", both);
        expect(links.error, who).toBeNull();
        expect(links.data, who).toEqual([]);

        const browserTenants = await user.client.from("tenants").select("id").in("id", both);
        expect(browserTenants.data?.map((r) => r.id).sort(), who).toEqual([...both].sort());
        const browserLinks = await user.client.from("tenant_devices").select("tenant_id").in("tenant_id", both);
        expect(browserLinks.data, who).toHaveLength(2);

        // Its devices read by id, type and component id only, never a name.
        const named = await agent.from("devices").select("name").in("id", [METERS.own, METERS.other]);
        expect(named.error?.code, who).toBe("42501");
      }
    });

    it("gives a staff member who also rents a unit that unit's tenant row and links by the granted columns, and nothing of another unit", async () => {
      // The staff policies on tenants and tenant_devices name no role and
      // pass for a manager of the unit's organization, and the RESTRICTIVE
      // policies pass for the unit the person rents, so the person's own
      // unit is read, by id and microgrid_id alone, both of which they reach.
      const both = [UNITS.own, UNITS.other];
      const agent = await agentOf(staffTenant);
      const tenants = await agent.from("tenants").select("id, microgrid_id").in("id", both);
      expect(tenants.error).toBeNull();
      expect(tenants.data).toEqual([{ id: UNITS.own, microgrid_id: PLACES[OTHER_ORG].microgrid }]);
      for (const columns of ["display_name", "unit_label", "primary_phone", "*"]) {
        const named = await agent.from("tenants").select(columns).eq("id", UNITS.own);
        expect(named.error?.code, columns).toBe("42501");
      }
      const links = await agent.from("tenant_devices").select("tenant_id, device_id").in("tenant_id", both);
      expect(links.error).toBeNull();
      expect(links.data).toEqual([{ tenant_id: UNITS.own, device_id: METERS.own }]);

      // Its browser token, as a manager, reads both units.
      const browser = await staffTenant.client.from("tenants").select("id").in("id", both);
      expect(browser.data?.map((r) => r.id).sort()).toEqual([...both].sort());
    });
  });
});
