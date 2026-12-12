/**
 * GET /api/gui/view serves Monitoring's pages (MON 6, #473), and GET
 * /api/gui/signals runs its two watchers, against a live database: the
 * route checks the session, the host resolves the microgrid and the
 * incident through the person's own client, and the loaders read through
 * composeMonitoringReader (the incidents) and composeMonitoring (the rules).
 *
 * No scheduled check writes incidents yet (MON 5, #472), so the fixture
 * inserts them as the database owner: an open gateway incident and a
 * recovered grid outage. It holds that:
 *   - the incidents list shows both, open first, and the incident page its
 *     facts, when the microgrid was last checked, its notices (none yet, or
 *     "Notifying is off"), and references to that day's Operations page, the
 *     investigations and, while Notifying is on, the person's subscriptions;
 *   - both stay readable while Monitoring is off, with the gate's notice,
 *     where the rules page answers the gate's 409;
 *   - the rules page offers monitoring.set-rule for the gateway check and
 *     the grid outage only, says incidents show only in MGM while
 *     Notifying is off, and counts the microgrid's gateway (an edges row,
 *     the test MON 5's fn_monitoring_due takes a microgrid by);
 *   - another organization's manager and a tenant-only person get a plain
 *     404, and an incident is not found under another microgrid's path;
 *     a tenant-only person's PUT to the set-rule route is a 404 that writes
 *     no rule;
 *   - while Monitoring is on, monitoring.incidents reports the open incident
 *     and monitoring.checking the microgrid with a gateway as not checked
 *     yet and the one without as having none;
 *   - with both of a microgrid's rules turned off, the rules page says
 *     Monitoring is off for it and monitoring.checking reports nothing for
 *     it.
 *
 * Requires a running local Supabase (same harness as rls.test.ts).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertEnvironmentReady,
  cleanupTestData,
  createTestUser,
  runAsDatabaseOwner,
  serviceClient,
  shouldSkip,
  type TestUser,
} from "@/lib/supabase/__tests__/rls.helpers";

let caller: TestUser | null = null;
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    if (!caller) throw new Error("[monitoring.db] no caller");
    return caller.client;
  },
}));

import { PUT as setRuleRoute } from "@/app/api/microgrids/[id]/monitoring/rules/route";
import { MONITORING_DISABLED_MESSAGE } from "@/lib/monitoring/errors";
import { NOTIFYING_OFF_TEXT } from "@/lib/monitoring/surface/incident-model";
import {
  ALL_RULES_OFF_NOTICE,
  NO_BATTERY_DEVICE_NOTICE,
  NO_GATEWAY_NOTICE,
  noUsableWarning,
  NOTIFYING_OFF_NOTICE,
} from "@/lib/monitoring/surface/rules-model";
import { GET as signalsRoute } from "../../signals/route";
import { GET } from "../route";

const ORG = "e4730000-0000-4000-8100-000000000001";
const OTHER_ORG = "e4730000-0000-4000-8100-000000000002";
const COMMUNITY = "e4730000-0000-4000-8101-000000000001";
const MG = "e4730000-0000-4000-8102-000000000001";
const OTHER_MG = "e4730000-0000-4000-8102-000000000002";
const EDGE = "e4730000-0000-4000-8103-000000000001";
const TENANT = "e4730000-0000-4000-8104-000000000001";
const OPEN = "e4730000-0000-4000-8105-000000000001";
const RECOVERED = "e4730000-0000-4000-8105-000000000002";
const EMAILS = {
  manager: "gui-monitoring-manager@test.local",
  other: "gui-monitoring-other@test.local",
  tenant: "gui-monitoring-tenant@test.local",
};

let manager: TestUser;
let other: TestUser;
let tenantUser: TestUser;

type Field = { key: string; value: { t: string; text: string; ref?: { href?: string } } };
type Model = {
  view: string;
  org: string;
  notice?: { tone: string; text: string };
  entity?: { kind: string; id: string };
  title: string;
  links: { href: string }[];
  actions: { action: string; enabled: boolean; prefill?: Record<string, unknown> }[];
  body: { rows?: { id: string; cells: Record<string, { text: string }> }[]; sections?: { title?: string; fields: Field[] }[] };
};

const headers = { "accept-language": "en-GB" };
const view = async (user: TestUser, href: string) => {
  caller = user;
  return GET(new NextRequest(`http://localhost/api/gui/view?href=${encodeURIComponent(href)}`, { headers }));
};
const fields = (model: Model) => new Map((model.body.sections ?? []).flatMap((s) => s.fields).map((f) => [f.key, f.value]));

async function setPlugin(plugin: "monitoring" | "notifying", enabled: boolean | null) {
  const svc = await serviceClient();
  if (enabled === null) {
    await svc.from("mgm_plugins").delete().eq("org_id", ORG).eq("plugin_name", plugin);
    return;
  }
  const { error } = await svc
    .from("mgm_plugins")
    .upsert({ org_id: ORG, plugin_name: plugin, version: "0.1.0", enabled }, { onConflict: "org_id,plugin_name" });
  if (error) throw new Error(`[monitoring.db] mgm_plugins: ${error.message}`);
}

function owner(sql: string) {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring.db] owner SQL: ${result.output}`);
}

function ownerRows<T>(sql: string): T[] {
  const result = runAsDatabaseOwner(sql);
  if (!result.ok) throw new Error(`[monitoring.db] owner SQL: ${result.output}`);
  return JSON.parse(result.stdout) as T[];
}

const putRule = async (user: TestUser, microgridId: string, body: Record<string, unknown>) => {
  caller = user;
  return setRuleRoute(
    new NextRequest(`http://localhost/api/microgrids/${microgridId}/monitoring/rules`, {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json", origin: "http://localhost" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: microgridId }) },
  );
};

const checkingSignals = async (user: TestUser) => {
  caller = user;
  const res = await signalsRoute(new NextRequest(`http://localhost/api/gui/signals?org=${ORG}`, { headers }));
  expect(res.status).toBe(200);
  return (await res.json()) as { checked: string[]; unchecked: string[]; top: { id: string; source: string; title: string; href: string }[] };
};

describe.skipIf(shouldSkip())("GET /api/gui/view: Monitoring's pages (live database)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await assertEnvironmentReady();
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAILS) });
    const svc = await serviceClient();
    const rows: [string, Record<string, unknown>][] = [
      ["organizations", { id: ORG, name: "Monitoring GUI Org" }],
      ["organizations", { id: OTHER_ORG, name: "Monitoring GUI Other Org" }],
      ["communities", { id: COMMUNITY, org_id: ORG, name: "Monitoring GUI Community" }],
      ["microgrids", { id: MG, community_id: COMMUNITY, name: "Monitoring GUI Site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["microgrids", { id: OTHER_MG, community_id: COMMUNITY, name: "Monitoring GUI Other Site", currency: "UGX", timezone: "Africa/Kampala" }],
      ["edges", { id: EDGE, microgrid_id: MG, name: "pi2", openems_edge_id: "monitoring-gui-edge" }],
      ["tenants", { id: TENANT, microgrid_id: MG, display_name: "Monitoring GUI Tenant", primary_phone: "+256700000473" }],
    ];
    for (const [table, value] of rows) {
      const { error } = await svc.from(table).insert(value);
      if (error) throw new Error(`[monitoring.db] ${table}: ${error.message}`);
    }
    // No API role writes incidents (MON 5's worker functions will); the owner does here.
    owner(
      `INSERT INTO public.monitoring_incidents
         (id, org_id, microgrid_id, detector, subject_edge_id, severity, started_at, opened_at, facts)
       VALUES
         ('${OPEN}', '${ORG}', '${MG}', 'gateway-offline', '${EDGE}', 'critical',
          '2026-12-09T09:54:00Z', '2026-12-09T10:00:00Z', '{"readings": 3}'),
         ('${RECOVERED}', '${ORG}', '${MG}', 'grid-outage', NULL, 'warn',
          '2026-12-08T17:02:00Z', '2026-12-08T17:08:00Z', '{"voltageV": 0, "floorV": 50, "readings": 3}')`,
    );
    owner(
      `UPDATE public.monitoring_incidents SET resolved_at = '2026-12-08T19:13:00Z', resolution = 'recovered',
              facts = '{"voltageV": 231.4, "restoreV": 100, "readings": 3, "durationMs": 7500000}'
        WHERE id = '${RECOVERED}'`,
    );
    manager = await createTestUser({ email: EMAILS.manager, role: "org_manager", scopeId: ORG });
    other = await createTestUser({ email: EMAILS.other, role: "org_manager", scopeId: OTHER_ORG });
    tenantUser = await createTestUser({ email: EMAILS.tenant, role: "tenant", scopeId: TENANT });
  }, 120_000);

  afterAll(async () => {
    caller = null;
    await setPlugin("monitoring", null);
    await setPlugin("notifying", null);
    // The incidents go with the microgrid (ON DELETE CASCADE).
    await cleanupTestData({ orgIds: [ORG, OTHER_ORG], userEmails: Object.values(EMAILS) });
  }, 60_000);

  it("lists the microgrid's incidents, open first, each leading to its page, with a link to the rules", async () => {
    await setPlugin("monitoring", true);
    const res = await view(manager, `/microgrids/${MG}/incidents`);
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model).toMatchObject({ view: "monitoring.incidents", org: ORG, entity: { kind: "microgrid", id: MG } });
    expect(model.notice).toBeUndefined();
    expect(model.body.rows?.map((r) => [r.id, r.cells.condition.text, r.cells.state.text])).toEqual([
      [OPEN, "Gateway pi2 offline", "Open"],
      [RECOVERED, "Grid outage", "Recovered"],
    ]);
    expect(model.links.map((l) => l.href)).toEqual([`/microgrids/${MG}/setup/monitoring`]);
  });

  it("shows one incident with its facts, last check, notices and where to look, Notifying off and on", async () => {
    await setPlugin("notifying", null);
    const off = (await (await view(manager, `/microgrids/${MG}/incidents/${OPEN}`)).json()) as Model;
    expect(off).toMatchObject({ view: "monitoring.incident", entity: { kind: "monitoring.incident", id: OPEN }, title: "Gateway pi2 offline" });
    const offFields = fields(off);
    expect(offFields.get("last_checked")?.text).toBe("Not checked yet");
    expect(offFields.get("readings")?.text).toBe("3");
    expect(offFields.get("notices")?.text).toBe(NOTIFYING_OFF_TEXT);
    expect(offFields.has("subscriptions")).toBe(false);
    expect(offFields.get("day")?.ref?.href).toBe(`/microgrids/${MG}/operations?date=2026-12-09`);
    expect(offFields.get("investigations")?.ref?.href).toBe(`/microgrids/${MG}/investigations`);

    await setPlugin("notifying", true);
    const on = fields((await (await view(manager, `/microgrids/${MG}/incidents/${RECOVERED}`)).json()) as Model);
    expect(on.get("notices")?.text).toBe("No notices were handed over for this incident.");
    expect(on.get("subscriptions")?.ref?.href).toBe(`/organizations/${ORG}/notifications`);
    expect(on.get("length")?.text).toBe("2 h 5 min");
    expect(on.has("last_checked")).toBe(false);
  });

  it("offers the rule action for each detector the database accepts, battery charge off with no levels, and says when incidents show only in MGM", async () => {
    await setPlugin("notifying", null);
    const res = await view(manager, `/microgrids/${MG}/setup/monitoring`);
    expect(res.status).toBe(200);
    const model = (await res.json()) as Model;
    expect(model.view).toBe("monitoring.rules");
    expect(model.actions.map((a) => [a.action, a.enabled, a.prefill?.detector])).toEqual([
      ["monitoring.set-rule", true, "gateway-offline"],
      ["monitoring.set-rule", true, "grid-outage"],
      ["monitoring.set-rule", true, "battery-charge"],
      ["monitoring.set-rule", true, "battery-voltage"],
      ["monitoring.set-rule", true, "meter-voltage"],
    ]);
    expect(fields(model).get("battery_charge_checked")?.text).toBe("Off: no levels entered");
    expect(fields(model).get("meter_voltage_checked")?.text).toBe("Off: no levels entered");
    // The microgrid has a gateway (pi2), its rules are their defaults, and Notifying is off.
    expect(model.notice?.text).toBe(NOTIFYING_OFF_NOTICE);
    expect(fields(model).get("gateways")?.ref?.href).toBe(`/microgrids/${MG}/setup/openems-backend`);
    expect(fields(model).get("gateways")?.text).toBe("Added");
    // The other microgrid has none, so Monitoring has nothing to check there.
    const other = (await (await view(manager, `/microgrids/${OTHER_MG}/setup/monitoring`)).json()) as Model;
    expect(other.notice?.text).toContain(NO_GATEWAY_NOTICE);
  });

  it("keeps the incident pages readable while Monitoring is off, with the gate's notice, and refuses the rules page", async () => {
    await setPlugin("monitoring", null);
    const list = (await (await view(manager, `/microgrids/${MG}/incidents`)).json()) as Model;
    expect(list.notice).toEqual({ tone: "warning", text: MONITORING_DISABLED_MESSAGE });
    expect(list.body.rows).toHaveLength(2);
    const one = await view(manager, `/microgrids/${MG}/incidents/${OPEN}`);
    expect(one.status).toBe(200);
    expect(((await one.json()) as Model).notice?.text).toBe(MONITORING_DISABLED_MESSAGE);
    expect((await view(manager, `/microgrids/${MG}/setup/monitoring`)).status).toBe(409);
  });

  it("is a plain 404 to another organization's manager, to a tenant-only person, and for an incident under another microgrid", async () => {
    await setPlugin("monitoring", true);
    for (const href of [`/microgrids/${MG}/incidents`, `/microgrids/${MG}/incidents/${OPEN}`, `/microgrids/${MG}/setup/monitoring`]) {
      expect((await view(other, href)).status, href).toBe(404);
      expect((await view(tenantUser, href)).status, href).toBe(404);
    }
    expect((await view(manager, `/microgrids/${OTHER_MG}/incidents/${OPEN}`)).status).toBe(404);
  });

  it("refuses a tenant-only person's PUT to the set-rule route with a plain 404, writing no rule", async () => {
    await setPlugin("monitoring", true);
    const res = await putRule(tenantUser, MG, { detector: "gateway-offline", enabled: false, confirmations: 3, quiet_minutes: 30 });
    expect(res.status).toBe(404);
    expect(ownerRows<{ n: number }>(`SELECT count(*)::int AS n FROM public.monitoring_rules WHERE microgrid_id = '${MG}'`)).toEqual([{ n: 0 }]);
  });

  it("runs both watchers while Monitoring is on: the open incident, and each microgrid not checked yet or with no gateway", async () => {
    await setPlugin("monitoring", true);
    const signals = await checkingSignals(manager);
    expect(signals.checked).toEqual(expect.arrayContaining(["monitoring.incidents", "monitoring.checking"]));
    expect(signals.unchecked).not.toContain("monitoring.incidents");
    expect(signals.unchecked).not.toContain("monitoring.checking");
    expect(signals.top.filter((s) => s.source === "monitoring.incidents").map((s) => [s.title, s.href])).toEqual([
      ["Monitoring GUI Site: Gateway pi2 offline", `/microgrids/${MG}/incidents/${OPEN}`],
    ]);
    // The microgrid with a gateway has not been checked yet; the other has no gateway, so the check never takes it.
    expect(
      signals.top
        .filter((s) => s.source === "monitoring.checking")
        .map((s) => [s.title, s.href])
        .sort(),
    ).toEqual(
      [
        ["Monitoring GUI Site: not checked yet", `/microgrids/${MG}/setup/monitoring`],
        ["Monitoring GUI Other Site: cannot be checked until it has a gateway", `/microgrids/${OTHER_MG}/setup/monitoring`],
      ].sort(),
    );
  });

  it("says Monitoring is off for a microgrid with both rules off, and reports nothing about its checking", async () => {
    await setPlugin("monitoring", true);
    for (const body of [
      { detector: "gateway-offline", enabled: false, confirmations: 3, quiet_minutes: 30 },
      { detector: "grid-outage", enabled: false, confirmations: 3, quiet_minutes: 30, floor_v: 50, restore_v: 100 },
    ]) {
      expect((await putRule(manager, MG, body)).status, body.detector).toBe(200);
    }
    const rules = (await (await view(manager, `/microgrids/${MG}/setup/monitoring`)).json()) as Model;
    expect(rules.notice?.text).toContain(ALL_RULES_OFF_NOTICE);
    const signals = await checkingSignals(manager);
    expect(signals.top.filter((s) => s.source === "monitoring.checking").map((s) => s.href)).toEqual([`/microgrids/${OTHER_MG}/setup/monitoring`]);

    // One rule on again: the microgrid is reported as not checked yet.
    expect((await putRule(manager, MG, { detector: "gateway-offline", enabled: true, confirmations: 3, quiet_minutes: 30 })).status).toBe(200);
    const again = await checkingSignals(manager);
    expect(again.top.filter((s) => s.source === "monitoring.checking").map((s) => s.href).sort()).toEqual(
      [`/microgrids/${MG}/setup/monitoring`, `/microgrids/${OTHER_MG}/setup/monitoring`].sort(),
    );
  });

  it("warns about a battery rule saved on a microgrid with no readable battery device at once, and about one with no usable pack voltage once checked, and refuses neither (#474)", async () => {
    await setPlugin("monitoring", true);
    const body = { detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 48, critical_v: 46, cutoff_v: 44 };
    // No battery device: saved, and said so at once, on the answer and on the page.
    const saved = await putRule(manager, MG, body);
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { message: string }).message).toMatch(/no battery device MGM can read/);
    const before = (await (await view(manager, `/microgrids/${MG}/setup/monitoring`)).json()) as Model;
    expect(before.notice?.text).toContain(NO_BATTERY_DEVICE_NOTICE);
    // A battery device with its component id on the gateway: that warning goes, under the person's own read.
    owner(
      `INSERT INTO public.devices (id, edge_id, name, device_type, openems_component_id)
         VALUES ('e4730000-0000-4000-8106-000000000001', '${EDGE}', 'Battery', 'battery', 'ess0')`,
    );
    const withDevice = await putRule(manager, MG, body);
    expect(((await withDevice.json()) as { message: string }).message).toMatch(/warns if the site gives no usable pack voltage/);
    expect(((await (await view(manager, `/microgrids/${MG}/setup/monitoring`)).json()) as Model).notice?.text ?? "").not.toContain(
      NO_BATTERY_DEVICE_NOTICE,
    );
    // The check has read the site for 30 minutes since the rule was saved and found nothing usable.
    owner(
      `INSERT INTO public.monitoring_detector_state (microgrid_id, detector, last_reading_at, last_usable_at, last_evaluated_at, last_attempt_at)
         SELECT '${MG}', 'battery-voltage', r.updated_at + interval '31 minutes', NULL, now(), now()
           FROM public.monitoring_rules r WHERE r.microgrid_id = '${MG}' AND r.detector = 'battery-voltage'`,
    );
    const after = (await (await view(manager, `/microgrids/${MG}/setup/monitoring`)).json()) as Model;
    expect(after.notice?.text).toContain(noUsableWarning("battery-voltage"));
    expect(fields(after).get("battery_voltage_checked")?.text).toBe("On");
  });

  it("shows a meter voltage summary alone in the list and the watcher, and lists its overlapping meters by name on its page, a meter opened in its quiet period included (#474)", async () => {
    await setPlugin("monitoring", true);
    const METER_MG = "e4730000-0000-4000-8102-000000000003";
    const METER_EDGE = "e4730000-0000-4000-8103-000000000003";
    const device = (n: number) => `e4730000-0000-4000-8107-00000000000${n}`;
    const SUMMARY = "e4730000-0000-4000-8105-000000000010";
    const meterIncident = (n: number) => `e4730000-0000-4000-8105-00000000001${n}`;
    owner(
      `INSERT INTO public.microgrids (id, community_id, name, currency, timezone) VALUES ('${METER_MG}', '${COMMUNITY}', 'Monitoring GUI Meter Site', 'UGX', 'Africa/Kampala')`,
    );
    owner(
      `INSERT INTO public.edges (id, microgrid_id, name, openems_edge_id) VALUES ('${METER_EDGE}', '${METER_MG}', 'pi3', 'monitoring-gui-edge-3')`,
    );
    owner(
      `INSERT INTO public.devices (id, edge_id, name, device_type, openems_component_id) VALUES
         ('${device(1)}', '${METER_EDGE}', 'House meter 1', 'consumption_meter', 'meter11'),
         ('${device(2)}', '${METER_EDGE}', 'House meter 2', 'consumption_meter', 'meter12'),
         ('${device(3)}', '${METER_EDGE}', 'House meter 3', 'consumption_meter', 'meter13')`,
    );
    owner(
      `INSERT INTO public.monitoring_incidents (id, org_id, microgrid_id, detector, subject_device_id, severity, started_at, opened_at, facts) VALUES
         ('${SUMMARY}', '${ORG}', '${METER_MG}', 'meter-voltage', NULL, 'warn', '2026-12-09T09:46:00Z', '2026-12-09T10:00:00Z', '{"meters": 2, "voltageV": 201, "levelV": 207, "readings": 2}'),
         -- Opened inside the summary's quiet period, before the summary itself.
         ('${meterIncident(1)}', '${ORG}', '${METER_MG}', 'meter-voltage', '${device(1)}', 'warn', '2026-12-09T09:46:00Z', '2026-12-09T09:50:00Z', '{"voltageV": 201, "levelV": 207, "readings": 2}'),
         ('${meterIncident(2)}', '${ORG}', '${METER_MG}', 'meter-voltage', '${device(2)}', 'warn', '2026-12-09T09:56:00Z', '2026-12-09T10:00:00Z', '{"voltageV": 204, "levelV": 207, "readings": 2}'),
         -- A day earlier, over before this summary began.
         ('${meterIncident(3)}', '${ORG}', '${METER_MG}', 'meter-voltage', '${device(3)}', 'warn', '2026-12-08T09:56:00Z', '2026-12-08T10:00:00Z', '{"voltageV": 204, "levelV": 207, "readings": 2}')`,
    );
    owner(
      `UPDATE public.monitoring_incidents SET resolved_at = '2026-12-08T11:00:00Z', resolution = 'recovered',
              facts = '{"voltageV": 220, "restoreV": 216, "readings": 2, "durationMs": 3600000}'
        WHERE id = '${meterIncident(3)}'`,
    );
    // Meter 2 recovers inside the summary and goes low again: two incidents of one meter in one summary.
    owner(
      `UPDATE public.monitoring_incidents SET resolved_at = '2026-12-09T10:20:00Z', resolution = 'recovered',
              facts = '{"voltageV": 220, "restoreV": 216, "readings": 2, "durationMs": 1440000}'
        WHERE id = '${meterIncident(2)}'`,
    );
    owner(
      `INSERT INTO public.monitoring_incidents (id, org_id, microgrid_id, detector, subject_device_id, severity, started_at, opened_at, facts) VALUES
         ('${meterIncident(4)}', '${ORG}', '${METER_MG}', 'meter-voltage', '${device(2)}', 'warn', '2026-12-09T10:36:00Z', '2026-12-09T10:40:00Z', '{"voltageV": 203, "levelV": 207, "readings": 2}')`,
    );
    // The list: the summary alone.
    const list = (await (await view(manager, `/microgrids/${METER_MG}/incidents`)).json()) as Model;
    expect(list.body.rows?.map((r) => [r.id, r.cells.condition.text])).toEqual([[SUMMARY, "Low meter voltage"]]);
    // The watcher: the summary, never a meter's own incident.
    const signals = await checkingSignals(manager);
    const ids = signals.top.filter((s) => s.source === "monitoring.incidents").map((s) => s.href);
    expect(ids).toContain(`/microgrids/${METER_MG}/incidents/${SUMMARY}`);
    for (const n of [1, 2, 3, 4]) expect(ids.join(" ")).not.toContain(meterIncident(n));
    // The summary's page: its overlapping meter incidents, by name, read with the person's own client,
    // keyed by incident (meter 2 has two), open ones first, then the newest.
    const page = (await (await view(manager, `/microgrids/${METER_MG}/incidents/${SUMMARY}`)).json()) as Model;
    expect(page.title).toBe("Low meter voltage");
    const meters = page.body.sections?.find((s) => s.title === "Meters")?.fields ?? [];
    expect(meters.map((f) => [f.key, (f as unknown as { label: string }).label])).toEqual([
      [`meter_${meterIncident(4)}`, "House meter 2"],
      [`meter_${meterIncident(1)}`, "House meter 1"],
      [`meter_${meterIncident(2)}`, "House meter 2"],
    ]);
    expect(fields(page).get("meters_low")?.text).toBe("2");
    // A meter's own incident, reached by its URL, names its meter.
    const own = (await (await view(manager, `/microgrids/${METER_MG}/incidents/${meterIncident(1)}`)).json()) as Model;
    expect(fields(own).get(`meter_${device(1)}`)?.text).toBe("House meter 1");
    // Neither another organization's manager nor a tenant-only person reaches the page.
    expect((await view(other, `/microgrids/${METER_MG}/incidents/${SUMMARY}`)).status).toBe(404);
    expect((await view(tenantUser, `/microgrids/${METER_MG}/incidents/${SUMMARY}`)).status).toBe(404);
  });
});
