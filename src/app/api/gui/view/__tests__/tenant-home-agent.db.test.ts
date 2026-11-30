/**
 * GET /api/gui/view serves `tenant.home` to the tenant's own agent client
 * (RFC #259 § 5, #302; ADR-007 decisions 6 and 10, ADR-008 decision 7):
 * the view is marked `agent: "read"` and listed on ASSISTANT_READS, and its
 * loader reads, under the token's role `mgm_agent`, only what
 * 20261130100000 and 20261130110000 grant it.
 *
 * The request's client is built on an agent token for the person
 * (mintAgentJwt), so PostgREST runs every read the host and the loader make
 * with it as `mgm_agent`, and recorded as an agent client, as createClient
 * records a client it builds on a bearer token. End to end through the
 * OAuth server and middleware, bearer-session.db.test.ts loads the same
 * view with a real agent client's token. MGM_METERING_FIXTURES is on, so the
 * synthetic provider answers the month so far for the unit's meter, whose
 * edge carries a `SYNTHETIC-EDGE-` id.
 *
 * Cases: the tenant's agent client reads its own unit, with its meter
 * labelled by component id and type and no device name anywhere in the
 * answer; the same tenant's browser session still sees the meter's name on
 * its page; another unit, named with `unit=`, is a page that does not
 * exist; a staff member's agent client reaches no tenant view, and its
 * agent token reads no devices row through the database API, an
 * organization manager's and a super admin's included, while one who also
 * rents a unit reads that unit's meter alone; and either plugin off for the
 * unit's organization refuses the read.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  clientAs,
  createTestUser,
  LOCAL_SUPABASE_URL,
  mintAgentJwt,
  mintServiceRoleJwt,
  serviceClient,
  shouldSkip,
  TEST_AGENT_CLIENT_ID,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";
import { recordCaller } from "@/lib/runtime/caller";

/** The client the route's createClient returns for this request. */
let client: SupabaseClient | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!client) throw new Error("[tenant-home-agent.db] no client");
    return client;
  },
}));

import { ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { _resetTenantUsageCacheForTests } from "@/lib/tenant-app/usage-throttle";
import { GET } from "../route";

const ORG = "e3020000-0000-4000-8000-000000000001";
const COMMUNITY = "e3020000-0000-4000-8001-000000000001";
const MICROGRID = "e3020000-0000-4000-8002-000000000001";
const EDGE = "e3020000-0000-4000-8003-000000000001";
const METER = "e3020000-0000-4000-8004-000000000001";
const OTHER_METER = "e3020000-0000-4000-8004-000000000002";
const UNIT = "e3020000-0000-4000-8005-000000000001";
const OTHER_UNIT = "e3020000-0000-4000-8005-000000000002";
const EMAIL_TENANT = "gui-tenant-home-agent@test.local";
const EMAIL_OTHER = "gui-tenant-home-agent-other@test.local";
const EMAIL_MANAGER = "gui-tenant-home-agent-manager@test.local";
const EMAIL_SUPER = "gui-tenant-home-agent-super@test.local";
const EMAIL_STAFF_RENTER = "gui-tenant-home-agent-staff-renter@test.local";
const EMAILS = [EMAIL_TENANT, EMAIL_OTHER, EMAIL_MANAGER, EMAIL_SUPER, EMAIL_STAFF_RENTER];
/** Names staff gave the meters, which may name the person: never in an assistant's answer. */
const METER_NAME = "Kitchen of the renter";
const OTHER_METER_NAME = "Kitchen of the neighbour";

let tenant: TestUser;
let other: TestUser;
let manager: TestUser;
let superAdmin: TestUser;
/** A manager of ORG who also rents OTHER_UNIT. */
let staffRenter: TestUser;

type As = "agent" | "browser";

/** GET /api/gui/view for `href`, as `user`'s agent client or browser session. */
async function view(user: TestUser, href: string, as: As = "agent") {
  if (as === "agent") {
    client = clientAs(await mintAgentJwt(user.userId));
    recordCaller(client, { kind: "agent", clientId: TEST_AGENT_CLIENT_ID });
  } else {
    client = user.client;
  }
  try {
    const res = await GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`));
    return { status: res.status, body: await res.json() };
  } finally {
    client = null;
  }
}

/** The fields of a record body, by key. */
type Field = { key: string; label: string; value: { t: string; text?: string; synthetic?: true } };
const fieldsOf = (model: { body: { sections: { fields: Field[] }[] } }) =>
  Object.fromEntries(model.body.sections.flatMap((s) => s.fields).map((f) => [f.key, f]));

async function setPlugin(plugin: string, enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: plugin, version: plugin === TENANT_APP_PLUGIN_NAME ? TENANT_APP_PLUGIN_VERSION : "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[tenant-home-agent.db] ${plugin}: ${error.message}`);
}

beforeAll(async () => {
  if (shouldSkip()) return;
  await assertEnvironmentReady();
  // As tenant-usage.db.test.ts sets them: the synthetic provider, and the
  // service-role client the usage source builds for the unit's edges.
  vi.stubEnv("MGM_METERING_FIXTURES", "1");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", await mintServiceRoleJwt());
  vi.stubEnv("MGM_PUBLIC_SUPABASE_URL", LOCAL_SUPABASE_URL);
  vi.stubEnv("SUPABASE_INTERNAL_URL", "");
  for (const name of ["MGM_OPENEMS_MICROGRID_ID", "MGM_OPENEMS_URL", "MGM_OPENEMS_USERNAME", "MGM_OPENEMS_PASSWORD"]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("OPENEMS_KEYCLOAK_TOKEN_URLS", "");
  await cleanupTestData({ orgIds: [ORG], userEmails: EMAILS });

  const svc = await serviceClient();
  const rows: [string, Record<string, unknown>][] = [
    ["organizations", { id: ORG, name: "GUI Tenant Home Agent Org" }],
    ["communities", { id: COMMUNITY, org_id: ORG, name: "GUI Tenant Home Agent Community" }],
    ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Agent home site", currency: "UGX", timezone: "Africa/Kampala" }],
    ["edges", { id: EDGE, microgrid_id: MICROGRID, name: "Agent home edge", openems_edge_id: `SYNTHETIC-EDGE-${MICROGRID}` }],
    ["devices", { id: METER, edge_id: EDGE, name: METER_NAME, device_type: "consumption_meter", openems_component_id: "meter1" }],
    ["devices", { id: OTHER_METER, edge_id: EDGE, name: OTHER_METER_NAME, device_type: "consumption_meter", openems_component_id: "meter2" }],
    ["tenants", { id: UNIT, microgrid_id: MICROGRID, display_name: "Agent renter", unit_label: "Unit 7", primary_phone: "+256700000307" }],
    ["tenants", { id: OTHER_UNIT, microgrid_id: MICROGRID, display_name: "Agent neighbour", unit_label: "Unit 8", primary_phone: "+256700000308" }],
    ["tenant_devices", { tenant_id: UNIT, device_id: METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null }],
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: OTHER_METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null }],
  ];
  for (const [table, row] of rows) {
    const { error } = await svc.from(table).insert(row);
    if (error) throw new Error(`[tenant-home-agent.db] ${table}: ${error.message}`);
  }
  tenant = await createTestUser({ email: EMAIL_TENANT, role: "tenant", scopeId: UNIT });
  other = await createTestUser({ email: EMAIL_OTHER, role: "tenant", scopeId: OTHER_UNIT });
  manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: ORG });
  superAdmin = await createTestUser({ email: EMAIL_SUPER, role: "super_admin" });
  staffRenter = await createTestUser({
    email: EMAIL_STAFF_RENTER,
    role: "org_manager",
    scopeId: ORG,
    extraRoles: [{ role: "tenant", scopeType: "tenant", scopeId: OTHER_UNIT }],
  });
}, 60_000);

afterAll(async () => {
  if (shouldSkip()) return;
  vi.unstubAllEnvs();
  client = null;
  await cleanupTestData({ orgIds: [ORG], userEmails: EMAILS });
}, 60_000);

beforeEach(async () => {
  if (shouldSkip()) return;
  _resetTenantUsageCacheForTests();
  // Both plugins are off without a row (defaultEnabled in src/lib/plugins/bundled.ts).
  await setPlugin(TENANT_APP_PLUGIN_NAME, true);
  await setPlugin(ASSISTANT_PLUGIN_NAME, true);
});

describe.skipIf(shouldSkip())("GET /api/gui/view: tenant.home for the tenant's own agent client", () => {
  it("reads the tenant's own unit, its meter labelled by component id and type, and no device name", async () => {
    const { status, body } = await view(tenant, "/my");
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      type: "assistant-view",
      view: "tenant.home",
      org: null,
      unit: UNIT,
      cost: "vendor",
      ext: null,
      attached: [],
    });
    expect(body.model).toMatchObject({ title: "Unit 7", entity: { kind: "tenant", id: UNIT, label: "Unit 7" } });
    const fields = fieldsOf(body.model);
    expect(Object.keys(fields).sort()).toEqual(["meters", "microgrid", "month", "today", "unit"].concat(fields.monthNote ? ["monthNote"] : []).sort());
    expect(fields.meters.value).toEqual({ t: "text", text: "meter1 (Consumption meter) · Primary meter" });
    expect(fields.unit.value).toEqual({ t: "text", text: "Unit 7" });
    expect(fields.microgrid.value).toEqual({ t: "text", text: "Agent home site" });
    // The month so far, from the synthetic provider through the usage source.
    expect(fields.month.value).toMatchObject({ t: "energy", synthetic: true });

    // No device's name, and nothing of the other unit or of the ids behind the unit.
    const text = JSON.stringify(body);
    for (const absent of [METER_NAME, OTHER_METER_NAME, "Unit 8", "Agent neighbour", "+2567", METER, OTHER_METER, EDGE, MICROGRID, ORG, "SYNTHETIC-EDGE", "meter2"]) {
      expect(text, absent).not.toContain(absent);
    }
  });

  it("still shows the tenant's own browser session the meter's name on the page", async () => {
    const { status, body } = await view(tenant, "/my", "browser");
    expect(status).toBe(200);
    expect(body).toMatchObject({ type: "view", view: "tenant.home" });
    expect(fieldsOf(body).meters.value).toEqual({ t: "text", text: `${METER_NAME} · Primary meter` });
  });

  it("answers another unit, named with unit=, as a page that does not exist", async () => {
    const { status, body } = await view(tenant, `/my?unit=${OTHER_UNIT}`);
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(JSON.stringify(body)).not.toContain(OTHER_METER_NAME);
    // The other unit's own agent client reads it, with its own meter.
    const own = await view(other, "/my");
    expect(own.status).toBe(200);
    expect(fieldsOf(own.body.model).meters.value).toEqual({ t: "text", text: "meter2 (Consumption meter) · Primary meter" });
  });

  it("gives a staff member's agent client no tenant view, the unit's own included", async () => {
    for (const href of ["/my", `/my?unit=${UNIT}`]) {
      const { status, body } = await view(manager, href);
      expect(status, href).toBe(404);
      expect(body, href).toMatchObject({ ok: false, code: "gui_not_found" });
    }
  });

  // 20261130110000 § 5: agent_can_read_device has no staff branch, so the
  // staff policy on devices, which names no role, gives an agent token
  // nothing; tenant.home needs only the tenant's own meters.
  it("gives a staff member's agent token no devices row through the database API, an organization manager's and a super admin's included", async () => {
    for (const [who, user] of [
      ["manager", manager],
      ["super admin", superAdmin],
    ] as const) {
      const agent = clientAs(await mintAgentJwt(user.userId));
      const named = await agent.from("devices").select("id, edge_id, device_type, openems_component_id").in("id", [METER, OTHER_METER]);
      expect(named.error, who).toBeNull();
      expect(named.data, who).toEqual([]);
      const any = await agent.from("devices").select("id").limit(1);
      expect(any.error, who).toBeNull();
      expect(any.data, who).toEqual([]);
      // The person's own browser session reads both, as staff.
      const browser = await user.client.from("devices").select("id").in("id", [METER, OTHER_METER]);
      expect(browser.data!.map((r) => r.id).sort(), who).toEqual([METER, OTHER_METER].sort());
    }
  });

  it("gives a staff member who also rents a unit that unit's meter alone, through the database API and the view", async () => {
    const agent = clientAs(await mintAgentJwt(staffRenter.userId));
    const { data, error } = await agent.from("devices").select("id, edge_id, device_type, openems_component_id").in("id", [METER, OTHER_METER]);
    expect(error).toBeNull();
    expect(data).toEqual([{ id: OTHER_METER, edge_id: EDGE, device_type: "consumption_meter", openems_component_id: "meter2" }]);

    const { status, body } = await view(staffRenter, "/my");
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ view: "tenant.home", unit: OTHER_UNIT });
    expect(fieldsOf(body.model).meters.value).toEqual({ t: "text", text: "meter2 (Consumption meter) · Primary meter" });
    for (const absent of [METER_NAME, OTHER_METER_NAME, "meter1"]) expect(JSON.stringify(body), absent).not.toContain(absent);
  });

  it.each([ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME])("refuses the read while %s is off for the unit's organization", async (plugin) => {
    await setPlugin(plugin, false);
    const { status, body } = await view(tenant, "/my");
    // fn_tenant_home answers an agent token nothing for a unit whose
    // organization has either plugin off (20261130100000), so the unit is
    // not found among the person's own, before any gate or loader runs.
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(JSON.stringify(body)).not.toContain("meter1");
    // The tenant's own page is unaffected by the assistant's switch.
    if (plugin === ASSISTANT_PLUGIN_NAME) expect((await view(tenant, "/my", "browser")).status).toBe(200);
  });
});
