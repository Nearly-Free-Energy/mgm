/**
 * GET /api/gui/view serves `tenant.usage-month` to the tenant's own agent
 * client (RFC #259 § 5, #302; ADR-007 decisions 6 and 10, ADR-008 decision
 * 7): the view is marked `agent: "read"` and listed on ASSISTANT_READS, and
 * its loader reads, under the token's role `mgm_agent`, only what
 * 20261130100000 and 20261130110000 grant it: the unit through
 * fn_tenant_home, the unit's meter links in tenant_devices, the meters'
 * device rows by the granted columns (the usage source's read), and the
 * days a meter is shared through fn_tenant_shared_meter_days.
 *
 * The request's client is built on an agent token for the person
 * (mintAgentJwt), so PostgREST runs every read the host and the loader make
 * with it as `mgm_agent`, recorded as an agent client, as createClient
 * records a client it builds on a bearer token. bearer-session.db.test.ts
 * lists the view for a real agent client's token. MGM_METERING_FIXTURES is
 * on, so the synthetic provider answers for the unit's meter, whose edge
 * carries a `SYNTHETIC-EDGE-` id.
 *
 * The unit's meter is also the other unit's primary from 20 to 25 October
 * 2026, so those days carry the shared-use label, which never says which
 * unit.
 *
 * Cases: the tenant's agent client reads its own month, with the
 * generated figures, the shared-use label and the ext, and nothing of the
 * meters, the other unit or the ids behind the unit; the same tenant's
 * browser session still gets the page's view; another unit, named with
 * `unit=`, is a page that does not exist; a staff member's agent client
 * reaches no tenant view; and either plugin off for the unit's
 * organization refuses the read.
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
    if (!client) throw new Error("[tenant-usage-month-agent.db] no client");
    return client;
  },
}));

import { FixtureMeteringProvider } from "@/lib/metering/fixture-provider";
import { generateDeviceEnergySeries } from "@/lib/metering/fixture/meter-energy";
import { ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { SHARED_USE_NOTE } from "@/lib/tenant-app/surface/home-model";
import { _resetTenantUsageCacheForTests } from "@/lib/tenant-app/usage-throttle";
import { addDaysToDateKey } from "@/lib/timezone/day-key";
import { GET } from "../route";

const ORG = "e3030000-0000-4000-8000-000000000001";
const COMMUNITY = "e3030000-0000-4000-8001-000000000001";
const MICROGRID = "e3030000-0000-4000-8002-000000000001";
const EDGE = "e3030000-0000-4000-8003-000000000001";
const METER = "e3030000-0000-4000-8004-000000000001";
const OTHER_METER = "e3030000-0000-4000-8004-000000000002";
const UNIT = "e3030000-0000-4000-8005-000000000001";
const OTHER_UNIT = "e3030000-0000-4000-8005-000000000002";
const EMAIL_TENANT = "gui-tenant-usage-month-agent@test.local";
const EMAIL_OTHER = "gui-tenant-usage-month-agent-other@test.local";
const EMAIL_MANAGER = "gui-tenant-usage-month-agent-manager@test.local";
const EMAILS = [EMAIL_TENANT, EMAIL_OTHER, EMAIL_MANAGER];
const KAMPALA = "Africa/Kampala";
/** Names staff gave the meters, which may name the person: never in an assistant's answer. */
const METER_NAME = "Kitchen of the renter";
const OTHER_METER_NAME = "Kitchen of the neighbour";
const OCTOBER = Array.from({ length: 31 }, (_, i) => addDaysToDateKey("2026-10-01", i));
const SHARED_DAYS = OCTOBER.filter((date) => date >= "2026-10-20" && date < "2026-10-26");

let tenant: TestUser;
let other: TestUser;
let manager: TestUser;

const energySeries = vi.spyOn(FixtureMeteringProvider.prototype, "getDeviceEnergySeries");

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

type Cell = { t: string; text: string; v?: number; synthetic?: true };
type Row = { id: string; cells: Record<string, Cell> };

/** The unit's meter's generated figures for October, as the synthetic provider makes them. */
function generated(meter = { id: METER, componentId: "meter1" }) {
  return generateDeviceEnergySeries({
    microgridId: MICROGRID,
    devices: [{ id: meter.id, edgeOpenemsId: `SYNTHETIC-EDGE-${MICROGRID}`, componentId: meter.componentId }],
    startDate: "2026-10-01",
    endDate: "2026-10-31",
    resolution: "day",
    timezone: KAMPALA,
  }).kwh[meter.id];
}

async function setPlugin(plugin: string, enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: plugin, version: plugin === TENANT_APP_PLUGIN_NAME ? TENANT_APP_PLUGIN_VERSION : "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[tenant-usage-month-agent.db] ${plugin}: ${error.message}`);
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
    ["organizations", { id: ORG, name: "GUI Tenant Usage Month Agent Org" }],
    ["communities", { id: COMMUNITY, org_id: ORG, name: "GUI Tenant Usage Month Agent Community" }],
    ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Agent usage site", currency: "UGX", timezone: KAMPALA }],
    ["edges", { id: EDGE, microgrid_id: MICROGRID, name: "Agent usage edge", openems_edge_id: `SYNTHETIC-EDGE-${MICROGRID}` }],
    ["devices", { id: METER, edge_id: EDGE, name: METER_NAME, device_type: "consumption_meter", openems_component_id: "meter1" }],
    ["devices", { id: OTHER_METER, edge_id: EDGE, name: OTHER_METER_NAME, device_type: "consumption_meter", openems_component_id: "meter2" }],
    ["tenants", { id: UNIT, microgrid_id: MICROGRID, display_name: "Agent renter", unit_label: "Unit 7", primary_phone: "+256700000317" }],
    ["tenants", { id: OTHER_UNIT, microgrid_id: MICROGRID, display_name: "Agent neighbour", unit_label: "Unit 8", primary_phone: "+256700000318" }],
    ["tenant_devices", { tenant_id: UNIT, device_id: METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null }],
    // The unit's meter is also the other unit's primary for six days, in
    // place of the other unit's own (a unit holds one primary at a time).
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: OTHER_METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: "2026-10-20" }],
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: METER, role: "primary_consumption_meter", effective_from: "2026-10-20", effective_to: "2026-10-26" }],
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: OTHER_METER, role: "primary_consumption_meter", effective_from: "2026-10-26", effective_to: null }],
  ];
  for (const [table, row] of rows) {
    const { error } = await svc.from(table).insert(row);
    if (error) throw new Error(`[tenant-usage-month-agent.db] ${table}: ${error.message}`);
  }
  tenant = await createTestUser({ email: EMAIL_TENANT, role: "tenant", scopeId: UNIT });
  other = await createTestUser({ email: EMAIL_OTHER, role: "tenant", scopeId: OTHER_UNIT });
  manager = await createTestUser({ email: EMAIL_MANAGER, role: "org_manager", scopeId: ORG });
}, 60_000);

afterAll(async () => {
  if (shouldSkip()) return;
  vi.unstubAllEnvs();
  energySeries.mockRestore();
  client = null;
  await cleanupTestData({ orgIds: [ORG], userEmails: EMAILS });
}, 60_000);

beforeEach(async () => {
  if (shouldSkip()) return;
  _resetTenantUsageCacheForTests();
  energySeries.mockClear();
  // Both plugins are off without a row (defaultEnabled in src/lib/plugins/bundled.ts).
  await setPlugin(TENANT_APP_PLUGIN_NAME, true);
  await setPlugin(ASSISTANT_PLUGIN_NAME, true);
});

describe.skipIf(shouldSkip())("GET /api/gui/view: tenant.usage-month for the tenant's own agent client", () => {
  it("reads the tenant's own month, with its figures and shared days, and nothing of its meters", async () => {
    const { status, body } = await view(tenant, "/my/usage?month=2026-10");
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      type: "assistant-view",
      view: "tenant.usage-month",
      org: null,
      unit: UNIT,
      cost: "vendor",
      ext: "tenant.usage-month@1",
      attached: [],
      withheld: [],
    });
    expect(body.model).toMatchObject({
      title: "October 2026",
      entity: { kind: "tenant", id: UNIT, label: "Unit 7" },
      actions: [],
      ext: { schema: "tenant.usage-month@1", data: { month: "2026-10", timezone: KAMPALA, synthetic: true, problem: null, href: "/my/usage?month=2026-10" } },
    });
    expect(body.model.subtitle.startsWith("Unit 7")).toBe(true);

    // Every day of October, each the meter's generated figure, read under
    // mgm_agent through the usage source's device read.
    const rows = body.model.body.rows as Row[];
    expect(rows.map((r) => r.id)).toEqual(OCTOBER);
    const figures = generated();
    rows.forEach((row, i) => {
      const wanted = figures[i];
      if (wanted === null) expect(row.cells.usage.text, row.id).toBe("No data");
      else expect(row.cells.usage.v, row.id).toBeCloseTo(wanted, 9);
    });
    expect(energySeries).toHaveBeenCalledTimes(1);
    expect(energySeries.mock.calls[0][0]).toMatchObject({ microgridId: MICROGRID, startDate: "2026-10-01", endDate: "2026-10-31", resolution: "day" });
    expect(energySeries.mock.calls[0][0].devices.map((d: { id: string }) => d.id)).toEqual([METER]);

    // The days the meter is also the other unit's primary carry the label,
    // read through fn_tenant_shared_meter_days as mgm_agent: each of the
    // six that shows a figure (a day with none shows no use to label).
    const withFigure = SHARED_DAYS.filter((date) => figures[OCTOBER.indexOf(date)] !== null);
    expect(withFigure.length).toBeGreaterThan(0);
    const sharedRows = rows.filter((r) => r.cells.note?.text.includes(SHARED_USE_NOTE)).map((r) => r.id);
    expect(sharedRows).toEqual(withFigure);
    expect(body.model.ext.data.total.note).toContain(`${withFigure.length} days shared with another unit, not only yours`);

    // Nothing of the meters, the other unit or the ids behind the unit.
    const text = JSON.stringify(body);
    for (const absent of [
      METER_NAME, OTHER_METER_NAME, "Unit 8", "Agent neighbour", "Agent renter", "+2567",
      METER, OTHER_METER, OTHER_UNIT, EDGE, MICROGRID, ORG, COMMUNITY, "SYNTHETIC-EDGE", "meter1", "meter2",
    ]) {
      expect(text, absent).not.toContain(absent);
    }
  });

  it("still gives the tenant's own browser session the page's view", async () => {
    const { status, body } = await view(tenant, "/my/usage?month=2026-10", "browser");
    expect(status).toBe(200);
    expect(body).toMatchObject({ type: "view", view: "tenant.usage-month", title: "October 2026" });
  });

  it("answers another unit, named with unit=, as a page that does not exist", async () => {
    const { status, body } = await view(tenant, `/my/usage?month=2026-10&unit=${OTHER_UNIT}`);
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(energySeries).not.toHaveBeenCalled();
    // The other unit's own agent client reads it, with its own meters.
    const own = await view(other, "/my/usage?month=2026-10");
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body).toMatchObject({ view: "tenant.usage-month", unit: OTHER_UNIT, model: { entity: { kind: "tenant", id: OTHER_UNIT, label: "Unit 8" } } });
    expect(JSON.stringify(own.body)).not.toContain("Unit 7");
  });

  it("gives a staff member's agent client no tenant view, the unit's own included", async () => {
    for (const href of ["/my/usage", `/my/usage?unit=${UNIT}`]) {
      const { status, body } = await view(manager, href);
      expect(status, href).toBe(404);
      expect(body, href).toMatchObject({ ok: false, code: "gui_not_found" });
    }
    expect(energySeries).not.toHaveBeenCalled();
  });

  it.each([ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME])("refuses the read while %s is off for the unit's organization", async (plugin) => {
    await setPlugin(plugin, false);
    const { status, body } = await view(tenant, "/my/usage?month=2026-10");
    // fn_tenant_home answers an agent token nothing for a unit whose
    // organization has either plugin off (20261130100000), so the unit is
    // not found among the person's own, before any gate or loader runs.
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(energySeries).not.toHaveBeenCalled();
    // The tenant's own page is unaffected by the assistant's switch.
    if (plugin === ASSISTANT_PLUGIN_NAME) expect((await view(tenant, "/my/usage?month=2026-10", "browser")).status).toBe(200);
  });
});
