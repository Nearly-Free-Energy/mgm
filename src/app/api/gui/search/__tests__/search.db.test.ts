/**
 * GET /api/gui/search runs the contributed searches (#415) through the host
 * against the local database, with the caller's own session: "@" finds an
 * organization's communities and microgrids, "#" its tenants, edges, devices
 * and billing periods. Real PostgREST and row-level security show that:
 *   - an organization's manager finds its records and none of another
 *     organization's, even when asking for that organization by id;
 *   - a super admin, whose row-level security shows every organization,
 *     finds only the organization they act in, through each search's own
 *     organization filter;
 *   - LIKE's wildcards and regular-expression metacharacters in a query
 *     match only themselves;
 *   - every hit leads to a released page;
 *   - while billing is off its search is skipped;
 *   - a person whose rows are all tenant rows is refused.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintServiceRoleJwt,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[search.db] no caller");
    return caller.client;
  },
}));

import { GET } from "../route";

const ORG = "e8150000-0000-4000-8000-000000000001";
const OTHER_ORG = "e8150000-0000-4000-8000-000000000002";
const COMMUNITY = "e8150000-0000-4000-8001-000000000001";
const OTHER_COMMUNITY = "e8150000-0000-4000-8001-000000000002";
/** Named with a literal %, to show the query's % matches only it. */
const PERCENT_SITE = "e8150000-0000-4000-8002-000000000001";
const PLAIN_SITE = "e8150000-0000-4000-8002-000000000002";
const OTHER_SITE = "e8150000-0000-4000-8002-000000000003";
const EDGE = "e8150000-0000-4000-8003-000000000001";
const DEVICE = "e8150000-0000-4000-8004-000000000001";
const OTHER_EDGE = "e8150000-0000-4000-8003-000000000002";
const OTHER_DEVICE = "e8150000-0000-4000-8004-000000000002";
const UNDERSCORE_TENANT = "e8150000-0000-4000-8005-000000000001";
const PLAIN_TENANT = "e8150000-0000-4000-8005-000000000002";
const STAR_TENANT = "e8150000-0000-4000-8005-000000000003";
const OTHER_TENANT = "e8150000-0000-4000-8005-000000000004";
const PERIOD = "e8150000-0000-4000-8006-000000000001";
const OTHER_PERIOD = "e8150000-0000-4000-8006-000000000002";

const EMAIL = "gui-search-manager@test.local";
const OTHER_EMAIL = "gui-search-other@test.local";
const ADMIN_EMAIL = "gui-search-admin@test.local";
const TENANT_EMAIL = "gui-search-tenant@test.local";

let manager: TestUser;
let other: TestUser;
let admin: TestUser;
let tenantUser: TestUser;

type Hit = { kind: string; id: string; label: string; href: string };

async function search(user: TestUser, prefix: "@" | "#", q: string, org?: string): Promise<{ status: number; hits: Hit[] }> {
  caller = user;
  const params = new URLSearchParams({ q, prefix, ...(org ? { org } : {}) });
  const res = await GET(new NextRequest(`http://localhost/api/gui/search?${params}`, { headers: { "accept-language": "en-GB" } }));
  const text = await res.text();
  return { status: res.status, hits: res.status === 200 ? (JSON.parse(text) as Hit[]) : [] };
}
const ids = (hits: Hit[]) => hits.map((h) => h.id).sort();

async function setPlugin(plugin: "billing", enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc.from("mgm_plugins").upsert({ org_id: ORG, plugin_name: plugin, version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[search.db] mgm_plugins: ${error.message}`);
}

async function cleanup() {
  const svc = await serviceClient();
  await svc.from("mgm_plugins").delete().in("org_id", [ORG, OTHER_ORG]);
  await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: [EMAIL, OTHER_EMAIL, ADMIN_EMAIL, TENANT_EMAIL] });
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  await cleanup();
  const svc = await serviceClient();
  const tenant = (id: string, microgrid_id: string, display_name: string) => ({ id, microgrid_id, display_name, primary_phone: "+256700008150" });
  const rows: [string, Record<string, unknown> | Record<string, unknown>[]][] = [
    ["organizations", [{ id: ORG, name: "GUI Search Org" }, { id: OTHER_ORG, name: "GUI Search Other Org" }]],
    [
      "communities",
      [
        { id: COMMUNITY, org_id: ORG, name: "Searchable North" },
        { id: OTHER_COMMUNITY, org_id: OTHER_ORG, name: "Searchable Other" },
      ],
    ],
    [
      "microgrids",
      [
        { id: PERCENT_SITE, community_id: COMMUNITY, name: "Searchable 50% Site", currency: "UGX" },
        { id: PLAIN_SITE, community_id: COMMUNITY, name: "Searchable 500 Site", currency: "UGX" },
        { id: OTHER_SITE, community_id: OTHER_COMMUNITY, name: "Searchable 50% Other", currency: "UGX" },
      ],
    ],
    [
      "edges",
      [
        { id: EDGE, microgrid_id: PERCENT_SITE, name: "Searchable pi2", openems_edge_id: "gui-search-edge" },
        { id: OTHER_EDGE, microgrid_id: OTHER_SITE, name: "Searchable pi2 elsewhere", openems_edge_id: "gui-search-edge-other" },
      ],
    ],
    [
      "devices",
      [
        { id: DEVICE, edge_id: EDGE, name: "Searchable meter11", device_type: "consumption_meter", openems_component_id: "meter11" },
        { id: OTHER_DEVICE, edge_id: OTHER_EDGE, name: "Searchable meter11 elsewhere", device_type: "consumption_meter", openems_component_id: "meter12" },
      ],
    ],
    [
      "tenants",
      [
        tenant(UNDERSCORE_TENANT, PERCENT_SITE, "Searchable unit_1"),
        tenant(PLAIN_TENANT, PERCENT_SITE, "Searchable unitX1"),
        tenant(STAR_TENANT, PLAIN_SITE, "Searchable a*b"),
        tenant(OTHER_TENANT, OTHER_SITE, "Searchable unit_1 elsewhere"),
      ],
    ],
    [
      "billing_periods",
      [
        { id: PERIOD, microgrid_id: PERCENT_SITE, start_date: "2026-10-01", end_date: "2026-10-31", status: "draft" },
        { id: OTHER_PERIOD, microgrid_id: OTHER_SITE, start_date: "2026-10-01", end_date: "2026-10-31", status: "draft" },
      ],
    ],
  ];
  for (const [table, value] of rows) {
    const { error } = await svc.from(table).insert(value);
    if (error) throw new Error(`[search.db] ${table}: ${error.message}`);
  }
  manager = await createTestUser({ email: EMAIL, role: "org_manager", scopeId: ORG });
  other = await createTestUser({ email: OTHER_EMAIL, role: "org_manager", scopeId: OTHER_ORG });
  admin = await createTestUser({ email: ADMIN_EMAIL, role: "super_admin", scopeId: null });
  tenantUser = await createTestUser({ email: TENANT_EMAIL, role: "tenant", scopeId: UNDERSCORE_TENANT });
}, 120_000);

afterAll(async () => {
  if (shouldSkip()) return;
  caller = null;
  await cleanup();
  vi.unstubAllEnvs();
}, 120_000);

describe.skipIf(shouldSkip())("GET /api/gui/search against the database", () => {
  it("finds the manager's own communities and microgrids after @, and leads each to a released page", async () => {
    const { status, hits } = await search(manager, "@", "searchable");
    expect(status).toBe(200);
    expect(ids(hits)).toEqual([COMMUNITY, PERCENT_SITE, PLAIN_SITE].sort());
    expect(hits.find((h) => h.id === PERCENT_SITE)).toEqual({
      kind: "microgrid",
      id: PERCENT_SITE,
      label: "Searchable 50% Site · Searchable North",
      href: `/microgrids/${PERCENT_SITE}/setup/tenants`,
    });
    for (const hit of hits) expect(isReleasedRoute(hit.href), hit.href).toBe(true);
  });

  it("finds the manager's own tenants, edges, devices and billing periods after #", async () => {
    const { hits } = await search(manager, "#", "searchable");
    // The period is found by its microgrid's name.
    expect(ids(hits)).toEqual([UNDERSCORE_TENANT, PLAIN_TENANT, STAR_TENANT, EDGE, DEVICE, PERIOD].sort());
    expect((await search(manager, "#", "october")).hits).toEqual([
      { kind: "billingPeriod", id: PERIOD, label: "October 2026 · Searchable 50% Site", href: `/microgrids/${PERCENT_SITE}/billing/${PERIOD}` },
    ]);
    expect((await search(manager, "#", "meter11")).hits).toEqual([
      { kind: "device", id: DEVICE, label: "Searchable meter11 · Searchable pi2", href: `/microgrids/${PERCENT_SITE}/setup/edges/${EDGE}` },
    ]);
  });

  it("matches LIKE's wildcards and regular-expression metacharacters only as themselves", async () => {
    expect(ids((await search(manager, "@", "50%")).hits)).toEqual([PERCENT_SITE]);
    expect(ids((await search(manager, "#", "unit_1")).hits)).toEqual([UNDERSCORE_TENANT]);
    expect(ids((await search(manager, "#", "a*b")).hits)).toEqual([STAR_TENANT]);
    expect((await search(manager, "#", "%%")).hits).toEqual([]);
    expect((await search(manager, "#", "**")).hits).toEqual([]);
    expect((await search(manager, "#", ".*")).hits).toEqual([]);
    expect((await search(manager, "@", "(.+)")).hits).toEqual([]);
  });

  it("gives another organization's manager none of these, even asking for this organization", async () => {
    expect(ids((await search(other, "@", "searchable", ORG)).hits)).toEqual([OTHER_COMMUNITY, OTHER_SITE].sort());
    expect(ids((await search(other, "#", "unit_1", ORG)).hits)).toEqual([OTHER_TENANT]);
    expect(ids((await search(other, "#", "october", ORG)).hits)).toEqual([OTHER_PERIOD]);
  });

  // Row-level security shows a super admin every organization, so these show each search's own organization filter.
  it("gives a super admin only the organization they act in, from every search", async () => {
    expect(ids((await search(admin, "@", "searchable", ORG)).hits)).toEqual([COMMUNITY, PERCENT_SITE, PLAIN_SITE].sort());
    expect(ids((await search(admin, "@", "searchable", OTHER_ORG)).hits)).toEqual([OTHER_COMMUNITY, OTHER_SITE].sort());
    expect(ids((await search(admin, "#", "searchable", ORG)).hits)).toEqual(
      [UNDERSCORE_TENANT, PLAIN_TENANT, STAR_TENANT, EDGE, DEVICE, PERIOD].sort(),
    );
    expect(ids((await search(admin, "#", "searchable", OTHER_ORG)).hits)).toEqual([OTHER_TENANT, OTHER_EDGE, OTHER_DEVICE, OTHER_PERIOD].sort());
    expect(ids((await search(admin, "#", "october", ORG)).hits)).toEqual([PERIOD]);
    expect(ids((await search(admin, "#", "meter11", OTHER_ORG)).hits)).toEqual([OTHER_DEVICE]);
  });

  it("skips billing's search while billing is off", async () => {
    await setPlugin("billing", false);
    try {
      expect((await search(manager, "#", "october")).hits).toEqual([]);
      expect(ids((await search(manager, "#", "meter11")).hits)).toEqual([DEVICE]);
    } finally {
      await setPlugin("billing", true);
    }
  });

  it("refuses a person whose rows are all tenant rows", async () => {
    const { status, hits } = await search(tenantUser, "#", "searchable");
    expect(status).toBe(403);
    expect(hits).toEqual([]);
  });
});
