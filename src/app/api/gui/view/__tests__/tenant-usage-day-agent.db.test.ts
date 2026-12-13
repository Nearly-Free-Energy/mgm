/**
 * GET /api/gui/view serves `tenant.usage-day` to the tenant's own agent
 * client (RFC #259 § 5, #302; ADR-007 decisions 6 and 10, ADR-008 decision
 * 7): the view is marked `agent: "read"` and listed on ASSISTANT_READS, and
 * its loader reads, under the token's role `mgm_agent`, only what
 * 20261130100000 and 20261130110000 grant it: the unit through
 * fn_tenant_home, the unit's meter links in tenant_devices, the meters'
 * device rows by the granted columns (the usage source's read), and the
 * days a meter is shared through fn_tenant_shared_meter_days, the month's
 * reads for one day.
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
 * 2026, so a day among them carries the shared-use label in its total,
 * which never says which unit, and a day outside them does not.
 *
 * Cases: the tenant's agent client reads its own day, with the generated
 * hourly figures, the count of its meters and the ext, and nothing of the
 * meters, the other unit or the ids behind the unit; a day the meter is
 * shared carries the label; the same tenant's browser session still gets
 * the page's view; another unit, named with `unit=`, is a page that does
 * not exist; a staff member's agent client reaches no tenant view; and
 * either plugin off for the unit's organization refuses the read.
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
    if (!client) throw new Error("[tenant-usage-day-agent.db] no client");
    return client;
  },
}));

import { FixtureMeteringProvider } from "@/lib/metering/fixture-provider";
import { generateDeviceEnergySeries } from "@/lib/metering/fixture/meter-energy";
import { ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME, TENANT_APP_PLUGIN_VERSION } from "@/lib/plugins/bundled";
import { SHARED_USE_NOTE } from "@/lib/tenant-app/surface/home-model";
import { _resetTenantUsageCacheForTests } from "@/lib/tenant-app/usage-throttle";
import { GET } from "../route";

const ORG = "e3040000-0000-4000-8000-000000000001";
const COMMUNITY = "e3040000-0000-4000-8001-000000000001";
const MICROGRID = "e3040000-0000-4000-8002-000000000001";
const EDGE = "e3040000-0000-4000-8003-000000000001";
const METER = "e3040000-0000-4000-8004-000000000001";
const OTHER_METER = "e3040000-0000-4000-8004-000000000002";
const UNIT = "e3040000-0000-4000-8005-000000000001";
const OTHER_UNIT = "e3040000-0000-4000-8005-000000000002";
const EMAIL_TENANT = "gui-tenant-usage-day-agent@test.local";
const EMAIL_OTHER = "gui-tenant-usage-day-agent-other@test.local";
const EMAIL_MANAGER = "gui-tenant-usage-day-agent-manager@test.local";
const EMAILS = [EMAIL_TENANT, EMAIL_OTHER, EMAIL_MANAGER];
const KAMPALA = "Africa/Kampala";
/** Names staff gave the meters, which may name the person: never in an assistant's answer. */
const METER_NAME = "Kitchen of the renter";
const OTHER_METER_NAME = "Kitchen of the neighbour";
/** A day the meter is also the other unit's primary, and one it is not. */
const SHARED_DAY = "2026-10-22";
const OWN_DAY = "2026-10-10";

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

/** The unit's meter's generated figures for each hour of `date`, as the synthetic provider makes them. */
function generated(date: string, meter = { id: METER, componentId: "meter1" }) {
  return generateDeviceEnergySeries({
    microgridId: MICROGRID,
    devices: [{ id: meter.id, edgeOpenemsId: `SYNTHETIC-EDGE-${MICROGRID}`, componentId: meter.componentId }],
    startDate: date,
    endDate: date,
    resolution: "hour",
    timezone: KAMPALA,
  }).kwh[meter.id];
}

async function setPlugin(plugin: string, enabled: boolean) {
  const svc = await serviceClient();
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: plugin, version: plugin === TENANT_APP_PLUGIN_NAME ? TENANT_APP_PLUGIN_VERSION : "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[tenant-usage-day-agent.db] ${plugin}: ${error.message}`);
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
    ["organizations", { id: ORG, name: "GUI Tenant Usage Day Agent Org" }],
    ["communities", { id: COMMUNITY, org_id: ORG, name: "GUI Tenant Usage Day Agent Community" }],
    ["microgrids", { id: MICROGRID, community_id: COMMUNITY, name: "Agent usage site", currency: "UGX", timezone: KAMPALA }],
    ["edges", { id: EDGE, microgrid_id: MICROGRID, name: "Agent usage edge", openems_edge_id: `SYNTHETIC-EDGE-${MICROGRID}` }],
    ["devices", { id: METER, edge_id: EDGE, name: METER_NAME, device_type: "consumption_meter", openems_component_id: "meter1" }],
    ["devices", { id: OTHER_METER, edge_id: EDGE, name: OTHER_METER_NAME, device_type: "consumption_meter", openems_component_id: "meter2" }],
    ["tenants", { id: UNIT, microgrid_id: MICROGRID, display_name: "Agent renter", unit_label: "Unit 7", primary_phone: "+256700000417" }],
    ["tenants", { id: OTHER_UNIT, microgrid_id: MICROGRID, display_name: "Agent neighbour", unit_label: "Unit 8", primary_phone: "+256700000418" }],
    ["tenant_devices", { tenant_id: UNIT, device_id: METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: null }],
    // The unit's meter is also the other unit's primary for six days, in
    // place of the other unit's own (a unit holds one primary at a time).
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: OTHER_METER, role: "primary_consumption_meter", effective_from: "2026-01-01", effective_to: "2026-10-20" }],
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: METER, role: "primary_consumption_meter", effective_from: "2026-10-20", effective_to: "2026-10-26" }],
    ["tenant_devices", { tenant_id: OTHER_UNIT, device_id: OTHER_METER, role: "primary_consumption_meter", effective_from: "2026-10-26", effective_to: null }],
  ];
  for (const [table, row] of rows) {
    const { error } = await svc.from(table).insert(row);
    if (error) throw new Error(`[tenant-usage-day-agent.db] ${table}: ${error.message}`);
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

describe.skipIf(shouldSkip())("GET /api/gui/view: tenant.usage-day for the tenant's own agent client", () => {
  it("reads the tenant's own day, with its hourly figures, and nothing of its meters", async () => {
    const { status, body } = await view(tenant, `/my/usage/day?date=${OWN_DAY}`);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      type: "assistant-view",
      view: "tenant.usage-day",
      org: null,
      unit: UNIT,
      cost: "vendor",
      ext: "tenant.usage-day@1",
      attached: [],
      withheld: [],
    });
    // The date, as the request's locale prints it ("Saturday 10 October 2026").
    expect(body.model.title).toMatch(/Saturday.*October.*2026|Saturday.*10.*2026/);
    expect(body.model).toMatchObject({
      entity: { kind: "tenant", id: UNIT, label: "Unit 7" },
      actions: [],
      ext: {
        schema: "tenant.usage-day@1",
        data: {
          date: OWN_DAY,
          timezone: KAMPALA,
          meters: 1,
          synthetic: true,
          problem: null,
          href: `/my/usage/day?date=${OWN_DAY}`,
          month: { month: "2026-10", href: "/my/usage?month=2026-10" },
        },
      },
    });
    expect(body.model.subtitle.startsWith("Unit 7")).toBe(true);

    // Every hour of the day in the microgrid's zone, each the meter's
    // generated figure, read under mgm_agent through the usage source's
    // device read.
    const rows = body.model.body.rows as Row[];
    expect(rows).toHaveLength(24);
    expect(rows[0].cells.hour.text).toBe("00:00");
    expect(body.model.ext.data.hours.map((h: { start: string }) => h.start)).toEqual(rows.map((r) => r.id));
    const figures = generated(OWN_DAY);
    rows.forEach((row, i) => {
      const wanted = figures[i];
      if (wanted === null) expect(row.cells.usage.text, row.id).toBe("No data");
      else expect(row.cells.usage.v, row.id).toBeCloseTo(wanted, 9);
    });
    expect(energySeries).toHaveBeenCalledTimes(1);
    expect(energySeries.mock.calls[0][0]).toMatchObject({ microgridId: MICROGRID, startDate: OWN_DAY, endDate: OWN_DAY, resolution: "hour" });
    expect(energySeries.mock.calls[0][0].devices.map((d: { id: string }) => d.id)).toEqual([METER]);
    // A day outside the other unit's links carries no shared-use label.
    expect(JSON.stringify(body)).not.toContain(SHARED_USE_NOTE);

    // Nothing of the meters, the other unit or the ids behind the unit.
    const text = JSON.stringify(body);
    for (const absent of [
      METER_NAME, OTHER_METER_NAME, "Unit 8", "Agent neighbour", "Agent renter", "+2567",
      METER, OTHER_METER, OTHER_UNIT, EDGE, MICROGRID, ORG, COMMUNITY, "SYNTHETIC-EDGE", "meter1", "meter2",
    ]) {
      expect(text, absent).not.toContain(absent);
    }
  });

  it("labels a day on which the meter is also another unit's primary, never naming the unit", async () => {
    const { status, body } = await view(tenant, `/my/usage/day?date=${SHARED_DAY}`);
    expect(status, JSON.stringify(body)).toBe(200);
    expect(generated(SHARED_DAY).some((kwh) => kwh !== null)).toBe(true);
    // Read through fn_tenant_shared_meter_days as mgm_agent: the day's
    // total carries the label, in the rows' footer and in the ext.
    expect(body.model.body.totals.note.text).toContain(SHARED_USE_NOTE);
    expect(body.model.ext.data.total.note).toContain(SHARED_USE_NOTE);
    const text = JSON.stringify(body);
    for (const absent of ["Unit 8", "Agent neighbour", OTHER_UNIT, OTHER_METER, METER]) expect(text, absent).not.toContain(absent);
  });

  it("still gives the tenant's own browser session the page's view", async () => {
    const { status, body } = await view(tenant, `/my/usage/day?date=${OWN_DAY}`, "browser");
    expect(status).toBe(200);
    expect(body).toMatchObject({ type: "view", view: "tenant.usage-day", entity: { kind: "tenant", id: UNIT, label: "Unit 7" } });
  });

  it("answers another unit, named with unit=, as a page that does not exist", async () => {
    const { status, body } = await view(tenant, `/my/usage/day?date=${OWN_DAY}&unit=${OTHER_UNIT}`);
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(energySeries).not.toHaveBeenCalled();
    // The other unit's own agent client reads it, with its own meters.
    const own = await view(other, `/my/usage/day?date=${OWN_DAY}`);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(own.body).toMatchObject({ view: "tenant.usage-day", unit: OTHER_UNIT, model: { entity: { kind: "tenant", id: OTHER_UNIT, label: "Unit 8" } } });
    expect(JSON.stringify(own.body)).not.toContain("Unit 7");
  });

  it("gives a staff member's agent client no tenant view, the unit's own included", async () => {
    for (const href of ["/my/usage/day", `/my/usage/day?unit=${UNIT}`]) {
      const { status, body } = await view(manager, href);
      expect(status, href).toBe(404);
      expect(body, href).toMatchObject({ ok: false, code: "gui_not_found" });
    }
    expect(energySeries).not.toHaveBeenCalled();
  });

  it.each([ASSISTANT_PLUGIN_NAME, TENANT_APP_PLUGIN_NAME])("refuses the read while %s is off for the unit's organization", async (plugin) => {
    await setPlugin(plugin, false);
    const { status, body } = await view(tenant, `/my/usage/day?date=${OWN_DAY}`);
    // fn_tenant_home answers an agent token nothing for a unit whose
    // organization has either plugin off (20261130100000), so the unit is
    // not found among the person's own, before any gate or loader runs.
    expect(status).toBe(404);
    expect(body).toMatchObject({ ok: false, code: "gui_not_found" });
    expect(energySeries).not.toHaveBeenCalled();
    // The tenant's own page is unaffected by the assistant's switch.
    if (plugin === ASSISTANT_PLUGIN_NAME) expect((await view(tenant, `/my/usage/day?date=${OWN_DAY}`, "browser")).status).toBe(200);
  });
});
