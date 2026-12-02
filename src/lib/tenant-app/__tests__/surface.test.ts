/**
 * The tenant app's GUI contribution (RFC mgm#197 § 3–5): `tenant.home`, a
 * tenant view of the caller's own unit at /my, and `tenant.usage-month` and
 * `tenant.usage-day`, its use at /my/usage and /my/usage/day, with nav
 * entries for the tenant audience, accepted by the registry, read by an
 * assistant only as the tenant's own agent client (all three are marked and
 * listed, #302), with examples a GUI can be tested against; and the home's
 * loader, which reads through composeTenantApp and always disposes it. The
 * usage views' models and loaders have tests of their own
 * (usage-model.test.ts, usage-loader.test.ts), as does tenant.connected-apps
 * at /my/apps (connected-apps.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { formatLocalDate } from "@/components/format/local-date";
import { createFmt } from "@/lib/gui/fmt";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import { SurfaceRegistry } from "@/lib/gui/host/server/surface-registry";
import type { TenantRequest, ViewDef } from "@/lib/gui/surface";
import { SYNTHETIC_NOTICE } from "@/lib/gui/host/server/view";
import { MGM_BUNDLED_PLUGINS, matchCatalogPage } from "@/lib/plugins/bundled";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import type { TenantAppCapabilityContract, TenantAppResult, TenantHome, TenantUsageMonth } from "../types";

const composeTenantApp = vi.fn();
vi.mock("../compose", () => ({ composeTenantApp: (...args: unknown[]) => composeTenantApp(...args) }));

import { TENANT_APP_SURFACE } from "../surface";
import { loadTenantConnectedApps } from "../surface/connected-apps";
import { TENANT_CONNECTED_APPS_EXAMPLES } from "../surface/connected-apps-examples";
import { TENANT_CONNECTED_APPS_KEYS } from "../surface/connected-apps-model";
import { TENANT_HOME_EXAMPLES, TENANT_HOME_LOADED_EXAMPLES } from "../surface/examples";
import { loadTenantHome, TENANT_HOME_REFUSALS, tenantHomeRefusal } from "../surface/home";
import { buildTenantHomeModel, meterLabel, TENANT_HOME_KEYS } from "../surface/home-model";
import { loadTenantUsageDay, loadTenantUsageMonth } from "../surface/usage";
import { TenantUsageDayExt, TenantUsageMonthExt } from "../surface/usage-ext";
import {
  EXAMPLE_HIDDEN_IDS,
  EXAMPLE_MONTHS_SO_FAR,
  EXAMPLE_SYNTHETIC_NOTICE,
  TENANT_USAGE_DAY_EXAMPLES,
  TENANT_USAGE_DAY_LOADED_EXAMPLES,
  TENANT_USAGE_MONTH_EXAMPLES,
  TENANT_USAGE_MONTH_LOADED_EXAMPLES,
} from "../surface/usage-examples";
import {
  monthSoFar,
  TENANT_USAGE_DAY_EXT_SCHEMA,
  TENANT_USAGE_DAY_KEYS,
  TENANT_USAGE_MONTH_EXT_SCHEMA,
  TENANT_USAGE_MONTH_KEYS,
  TENANT_USAGE_PROBLEMS,
} from "../surface/usage-model";

const view = TENANT_APP_SURFACE.views?.[0] as ViewDef;
const viewById = (id: string) => TENANT_APP_SURFACE.views?.find((v) => v.id === id) as ViewDef;
const UNIT = "550e8400-e29b-41d4-a716-4466554400a1";
const fmt = createFmt({ locale: "en-GB" });

const HOME: TenantHome = {
  tenant: { id: UNIT, displayName: "Nakato Grace", unitLabel: "Unit 4" },
  microgrid: { name: "Kasana East", timezone: "Africa/Kampala", currency: "UGX" },
  date: "2026-11-19",
  meters: [
    {
      deviceId: "550e8400-e29b-41d4-a716-4466554400d1",
      name: "House meter",
      deviceType: "consumption_meter",
      role: "primary_consumption_meter",
      effectiveFrom: "2026-03-01",
      effectiveTo: null,
    },
  ],
};

/** The month as getUsageMonth returns it; monthSoFar reads only its total, read info and zone. */
function usageMonth(total: TenantUsageMonth["total"], read: Partial<TenantUsageMonth["read"]> = {}): TenantUsageMonth {
  return {
    tenant: HOME.tenant,
    timezone: "Africa/Kampala",
    month: "2026-11",
    today: "2026-11-19",
    previousMonth: "2026-10",
    nextMonth: null,
    days: [],
    total,
    read: { readAt: Date.parse("2026-11-19T11:05:00Z"), stale: false, synthetic: false, problem: null, ...read },
  };
}
describe("TENANT_APP_SURFACE", () => {
  it("contributes the tenant's home as a tenant record view at /my, read from the database and the metering source", () => {
    expect(TENANT_APP_SURFACE.plugin).toBe("tenant-app");
    // The home stays first: contribution-schema.test.ts edits views[0] and nav[0].
    expect(TENANT_APP_SURFACE.views?.map((v) => v.id)).toEqual([
      "tenant.home",
      "tenant.usage-month",
      "tenant.usage-day",
      "tenant.connected-apps",
    ]);
    expect(view).toMatchObject({
      kind: "record",
      scope: "tenant",
      path: "/my",
      params: {},
      // The month's use so far reads the metering source (RFC mgm#197 § 3).
      cost: "vendor",
      declares: { keys: TENANT_HOME_KEYS },
      load: loadTenantHome,
      // Read by the tenant's own agent client (ADR-007 decision 10), so its
      // keys are fixed: no prefix (decided on #302).
      agent: "read",
    });
    expect(view.declares).not.toHaveProperty("prefixes");
    // Never attached, never polled, no query.
    for (const key of ["attach", "live", "query", "ext", "entity"]) expect(view).not.toHaveProperty(key);
  });

  it.each([
    ["tenant.usage-month", "/my/usage", "month", TENANT_USAGE_MONTH_KEYS, TENANT_USAGE_MONTH_EXT_SCHEMA, TenantUsageMonthExt, loadTenantUsageMonth],
    ["tenant.usage-day", "/my/usage/day", "date", TENANT_USAGE_DAY_KEYS, TENANT_USAGE_DAY_EXT_SCHEMA, TenantUsageDayExt, loadTenantUsageDay],
  ] as const)("contributes %s as a tenant collection at %s, read from the metering source by its one parameter", (id, path, param, keys, schema, zod, load) => {
    expect(viewById(id)).toMatchObject({
      kind: "collection",
      scope: "tenant",
      path,
      params: {},
      query: [param],
      cost: "vendor",
      declares: { keys },
      ext: { schema, zod },
      load,
    });
    // Never attached, never polled, no entity segment, and no key prefix.
    for (const key of ["attach", "live", "entity"]) expect(viewById(id)).not.toHaveProperty(key);
    expect(viewById(id).declares).not.toHaveProperty("prefixes");
    // Read by the tenant's own agent client (ADR-007 decision 10, #302).
    expect(viewById(id)).toHaveProperty("agent", "read");
  });

  it("contributes tenant.connected-apps as a tenant collection at /my/apps, read from the database", () => {
    expect(viewById("tenant.connected-apps")).toMatchObject({
      kind: "collection",
      scope: "tenant",
      path: "/my/apps",
      params: {},
      cost: "db",
      declares: { keys: TENANT_CONNECTED_APPS_KEYS },
      examples: TENANT_CONNECTED_APPS_EXAMPLES,
      load: loadTenantConnectedApps,
    });
    for (const key of ["attach", "live", "agent", "entity", "query", "ext"]) {
      expect(viewById("tenant.connected-apps")).not.toHaveProperty(key);
    }
  });

  it("names the home, the month and the connected apps from tenant nav entries, on released catalog pages served by their views", () => {
    expect(TENANT_APP_SURFACE.nav).toEqual([
      { id: "tenant.home", title: "My home", icon: "tenants", group: "operate", order: 80, view: "tenant.home", audience: "tenant" },
      { id: "tenant.usage", title: "My usage", icon: "readings", group: "operate", order: 81, view: "tenant.usage-month", audience: "tenant" },
      { id: "tenant.apps", title: "Connected apps", icon: "accounts", group: "operate", order: 82, view: "tenant.connected-apps", audience: "tenant" },
    ]);
    for (const path of ["/my", "/my/usage", "/my/usage/day", "/my/apps"]) {
      expect(matchCatalogPage(path), path).toMatchObject({ plugin: { name: "tenant-app" }, page: { path, params: {}, servedBy: "view" } });
      expect(isReleasedRoute(path), path).toBe(true);
    }
  });

  it("contributes nothing else: no action, signal, status, search or entity", () => {
    expect(Object.keys(TENANT_APP_SURFACE).sort()).toEqual(["nav", "plugin", "views"]);
  });

  it("is accepted by the registry, and removed when its plugin unloads", () => {
    const registry = new SurfaceRegistry({ plugins: MGM_BUNDLED_PLUGINS });
    const remove = registry.contribute(TENANT_APP_SURFACE);
    expect(registry.snapshot().views.map((v) => [v.plugin, v.def.id])).toEqual([
      ["tenant-app", "tenant.home"],
      ["tenant-app", "tenant.usage-month"],
      ["tenant-app", "tenant.usage-day"],
      ["tenant-app", "tenant.connected-apps"],
    ]);
    expect(registry.snapshot().nav.map((n) => n.def.id)).toEqual(["tenant.home", "tenant.usage", "tenant.apps"]);
    remove();
    expect(registry.snapshot().views).toEqual([]);
    expect(registry.snapshot().nav).toEqual([]);
  });
});

describe("the tenant.home model and examples", () => {
  it("shows the unit, its site, the month's use so far and each meter, in a tenant's words (#238)", () => {
    const month = monthSoFar(usageMonth({ kwh: 312.44, withoutData: 2 }), { fmt, locale: "en-GB" });
    expect(buildTenantHomeModel(HOME, fmt, month)).toEqual({
      // The unit label, not the tenant's own name, which their units share.
      title: "Unit 4",
      entity: { kind: "tenant", id: UNIT, label: "Unit 4" },
      actions: [],
      body: {
        sections: [
          {
            fields: [
              { key: "unit", label: "Unit", value: { t: "text", text: "Unit 4" } },
              { key: "microgrid", label: "Site", value: { t: "text", text: "Kasana East" } },
              { key: "month", label: "This month so far", value: fmt.energy(312_440, { digits: 1 }) },
              { key: "monthNote", label: "Note", value: { t: "text", text: "2 days missing" } },
            ],
          },
          {
            title: "Meters",
            fields: [{ key: "meters", label: "Meters", value: { t: "text", text: "House meter" } }],
          },
        ],
      },
    });
  });

  it("says when no meter is assigned today, shows a missing unit label as empty, and no figure when the month could not be read", () => {
    const model = buildTenantHomeModel({ ...HOME, tenant: { ...HOME.tenant, unitLabel: null }, meters: [] }, fmt, null);
    expect(model.body.sections[0].fields[0].value).toEqual(fmt.empty());
    expect(model.body.sections[0].fields.slice(2)).toEqual([
      { key: "month", label: "This month so far", value: { t: "text", text: "No data" } },
    ]);
    expect(model.body.sections[1].fields).toEqual([
      { key: "meters", label: "Meters", value: { t: "text", text: "No meter is assigned to this unit today" } },
    ]);
  });

  it("are a unit with two meters and one with none, which pass the view's strict parse as the loader returns them", () => {
    expect(TENANT_HOME_LOADED_EXAMPLES.map((m) => m.body.sections[1].fields)).toEqual([
      [{ key: "meters", label: "Meters", value: { t: "text", text: "House meter; Shop meter" } }],
      [{ key: "meters", label: "Meters", value: { t: "text", text: "No meter is assigned to this unit today" } }],
    ]);
    for (const model of TENANT_HOME_LOADED_EXAMPLES) expect(strictParseModel(view, model)).toMatchObject({ ok: true });
    for (const model of TENANT_HOME_EXAMPLES) {
      expect(model).toMatchObject({ type: "view", view: "tenant.home", kind: "record", org: null, trail: [], attached: [], actions: [] });
    }
    // The first shows a generated month so far, with the day its old meter
    // did not report, and carries the host's notice; the second reads nothing.
    const fields = TENANT_HOME_EXAMPLES.map((m) => Object.fromEntries(m.body.sections[0].fields.map((f) => [f.key, f.value])));
    expect(fields[0].month).toMatchObject({ t: "energy", synthetic: true });
    // The missing day by its date, as the example's month gives it.
    const [missing] = EXAMPLE_MONTHS_SO_FAR.november.days.filter((d) => d.state === "no-data");
    const named = formatLocalDate(new Date(`${missing.date}T12:00:00Z`), "en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    expect(fields[0].monthNote).toEqual({ t: "text", text: `1 day missing: ${named}` });
    expect(TENANT_HOME_EXAMPLES[0].notice).toEqual(SYNTHETIC_NOTICE);
    expect(fields[1].month).toEqual({ t: "text", text: "No meter in use this month" });
    expect(TENANT_HOME_EXAMPLES[1].notice).toBeUndefined();
    expect(EXAMPLE_MONTHS_SO_FAR.november.total.withoutData).toBe(1);
  });
});

describe("the home's meters", () => {
  it("labels a meter that is also another unit's primary today (D12)", () => {
    const [first] = HOME.meters;
    const plain = buildTenantHomeModel({ ...HOME, meters: [first] }, fmt, null);
    const shared = buildTenantHomeModel({ ...HOME, meters: [{ ...first, shared: true }] }, fmt, null);
    const field = (model: typeof plain) => model.body.sections[1].fields[0];
    expect(field(shared).value).toEqual({
      t: "text",
      text: `${field(plain).value.text} · Shared with another unit, not only yours`,
    });
  });

  it("lists every meter under the one key `meters`, whatever their number (decided on #302)", () => {
    const [first] = HOME.meters;
    const second = { ...first, deviceId: "550e8400-e29b-41d4-a716-4466554400d2", name: "Shop meter", shared: true as const };
    const model = buildTenantHomeModel({ ...HOME, meters: [first, second] }, fmt, null);
    expect(model.body.sections[1].fields).toEqual([
      {
        key: "meters",
        label: "Meters",
        value: { t: "text", text: "House meter; Shop meter · Shared with another unit, not only yours" },
      },
    ]);
    const keys = model.body.sections.flatMap((section) => section.fields.map((f) => f.key));
    for (const key of keys) expect(TENANT_HOME_KEYS).toContain(key);
  });

  it("labels an agent client's meter by component id and type, as the repository reads it with no name", () => {
    const [first] = HOME.meters;
    const unnamed = { ...first };
    delete unnamed.name;
    const byComponent = { ...unnamed, componentId: "meter1" };
    expect(meterLabel(byComponent)).toBe("meter1 (Consumption meter)");
    expect(meterLabel({ ...unnamed, componentId: null })).toBe("Consumption meter");
    expect(meterLabel({ ...unnamed, componentId: "  " })).toBe("Consumption meter");
    const model = buildTenantHomeModel({ ...HOME, meters: [byComponent] }, fmt, null);
    expect(model.body.sections[1].fields[0].value).toEqual({ t: "text", text: "meter1 (Consumption meter)" });
    expect(JSON.stringify(model)).not.toContain("House meter");
  });

  it("labels a person's own meter by its name, or by its type when the name is blank", () => {
    expect(meterLabel(HOME.meters[0])).toBe("House meter");
    expect(meterLabel({ ...HOME.meters[0], name: " " })).toBe("Consumption meter");
  });
});

describe("monthSoFar: the home's month", () => {
  const o = { fmt, locale: "en-GB" };

  it("says how many days of the month are shared with another unit, or just that it is when all are (D12)", () => {
    const day = (date: string) => ({ date, state: "data" as const, kwh: 2 });
    const days = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"].map(day);
    expect(monthSoFar({ ...usageMonth({ kwh: 10, withoutData: 1, shared: 3 }), days }, o)).toEqual({
      value: fmt.energy(10_000, { digits: 1 }),
      note: "1 day missing · 3 days shared with another unit, not only yours",
    });
    expect(monthSoFar({ ...usageMonth({ kwh: 10, withoutData: 0, shared: 5 }), days }, o).note).toBe(
      "Shared with another unit, not only yours"
    );
  });

  it("shows the total, marked synthetic when generated, with no note when nothing is missing", () => {
    expect(monthSoFar(usageMonth({ kwh: 41.25, withoutData: 0 }, { synthetic: true }), o)).toEqual({
      value: fmt.energy(41_250, { digits: 1, synthetic: true }),
      note: null,
    });
  });

  it("shows a total under 1 kWh to 2 decimals, so a small month never reads 0.0", () => {
    expect(monthSoFar(usageMonth({ kwh: 0.36, withoutData: 0 }), o)).toEqual({
      value: fmt.energy(360, { digits: 2 }),
      note: null,
    });
    expect(monthSoFar(usageMonth({ kwh: 0.36, withoutData: 0 }), o).value.text).toBe("0.36 kWh");
  });

  it("shows a total with gaps as the sum of the rest, saying how many days it leaves out and when a kept read was made", () => {
    expect(monthSoFar(usageMonth({ kwh: 41.25, withoutData: 1 }, { stale: true }), o)).toEqual({
      value: fmt.energy(41_250, { digits: 1 }),
      note: "1 day missing · As read at 14:05.",
    });
  });

  describe("names the days a month's total leaves out, since the home has no calendar (#238)", () => {
    const days = (missing: string[], read: string[] = ["2026-11-02"]) =>
      [...missing.map((date) => ({ date, state: "no-data" as const, kwh: null })), ...read.map((date) => ({ date, state: "data" as const, kwh: 2 }))].sort(
        (a, b) => a.date.localeCompare(b.date)
      );

    it("names one missing day", () => {
      expect(monthSoFar({ ...usageMonth({ kwh: 2, withoutData: 1 }), days: days(["2026-11-17"]) }, o).note).toBe("1 day missing: 17 Nov");
    });

    it("names two missing days in date order", () => {
      expect(monthSoFar({ ...usageMonth({ kwh: 2, withoutData: 2 }), days: days(["2026-11-17", "2026-11-03"]) }, o).note).toBe(
        "2 days missing: 3 Nov, 17 Nov"
      );
    });

    it("names three, then says how many more", () => {
      const missing = ["2026-11-03", "2026-11-07", "2026-11-09", "2026-11-11", "2026-11-12"];
      expect(monthSoFar({ ...usageMonth({ kwh: 2, withoutData: 5 }), days: days(missing) }, o).note).toBe(
        "5 days missing: 3 Nov, 7 Nov, 9 Nov and 2 more"
      );
    });

    it("names the days when none has a figure", () => {
      expect(monthSoFar({ ...usageMonth({ kwh: null, withoutData: 2 }), days: days(["2026-11-01", "2026-11-02"], []) }, o).note).toBe(
        "No data for 2 days: 1 Nov, 2 Nov"
      );
    });

    it("keeps the count alone when the days do not account for it", () => {
      expect(monthSoFar({ ...usageMonth({ kwh: 2, withoutData: 2 }), days: days(["2026-11-17"]) }, o).note).toBe("2 days missing");
    });
  });

  it("says No data when no day has a figure, and why on a problem, in the month view's copy", () => {
    expect(monthSoFar(usageMonth({ kwh: null, withoutData: 19 }), o)).toEqual({
      value: { t: "text", text: "No data" },
      note: "No data for 19 days",
    });
    for (const problem of ["unavailable", "limited", "not-offered"] as const) {
      expect(monthSoFar(usageMonth({ kwh: null, withoutData: 0 }, { readAt: null, problem }), o)).toEqual({
        value: { t: "text", text: "No data" },
        note: TENANT_USAGE_PROBLEMS[problem].message,
      });
    }
  });

  it("says when no meter of the unit was in use this month, for which nothing was read", () => {
    expect(monthSoFar(usageMonth({ kwh: null, withoutData: 0 }, { readAt: null }), o)).toEqual({
      value: { t: "text", text: "No meter in use this month" },
      note: null,
    });
  });
});

describe("the usage views' examples", () => {
  const sets = [
    ["tenant.usage-month", TENANT_USAGE_MONTH_LOADED_EXAMPLES, TENANT_USAGE_MONTH_EXAMPLES, TenantUsageMonthExt],
    ["tenant.usage-day", TENANT_USAGE_DAY_LOADED_EXAMPLES, TENANT_USAGE_DAY_EXAMPLES, TenantUsageDayExt],
  ] as const;

  it.each(sets)("%s: pass the view's strict parse as the loader returns them, ext included", (id, loaded, received, zod) => {
    expect(loaded.length).toBeGreaterThan(3);
    for (const model of loaded) {
      expect(strictParseModel(viewById(id), model)).toMatchObject({ ok: true });
      expect(zod.safeParse(model.ext?.data).success).toBe(true);
    }
    for (const model of received) {
      expect(model).toMatchObject({ type: "view", view: id, kind: "collection", org: null, trail: [], attached: [], actions: [], links: [] });
      expect(model.body.rows.every((row) => row.actions.length === 0 && row.href === undefined)).toBe(true);
    }
  });

  it.each(sets)("%s: carry the host's synthetic notice exactly when a figure is generated", (_id, loaded, received) => {
    expect(EXAMPLE_SYNTHETIC_NOTICE).toEqual(SYNTHETIC_NOTICE);
    received.forEach((model, i) => {
      const cells = [...loaded[i].body.rows.flatMap((r) => Object.values(r.cells)), ...Object.values(loaded[i].body.totals ?? {})];
      expect(model.notice).toEqual(cells.some((c) => c.synthetic) ? SYNTHETIC_NOTICE : undefined);
      // Only figures are marked: never a "No data" text or a note.
      for (const cell of cells) if (cell.synthetic) expect(cell.t).toBe("energy");
    });
    expect(received.filter((m) => m.notice).length).toBeGreaterThan(0);
  });

  it("cover every state and problem a tenant can meet", () => {
    const months = TENANT_USAGE_MONTH_LOADED_EXAMPLES.map((m) => m.ext!.data as { days: { state: string }[]; problem: { kind: string } | null; stale: boolean; total: { kwh: number | null } });
    const days = TENANT_USAGE_DAY_LOADED_EXAMPLES.map((m) => m.ext!.data as { hours: { state: string }[]; problem: { kind: string } | null; total: { kwh: number | null } });
    const states = new Set([...months.flatMap((m) => m.days.map((d) => d.state)), ...days.flatMap((d) => d.hours.map((h) => h.state))]);
    expect([...states].sort()).toEqual(["data", "future", "no-data", "no-meter", "partial"]);
    expect(new Set(months.map((m) => m.problem?.kind ?? null))).toEqual(new Set([null, "unavailable", "limited"]));
    expect(months.some((m) => m.stale)).toBe(true);
    expect(months.some((m) => m.total.kwh !== null)).toBe(true);
    expect(days.some((d) => d.problem?.kind === "unavailable")).toBe(true);
    // An empty state for each view: a period before the unit's first meter.
    expect(TENANT_USAGE_MONTH_LOADED_EXAMPLES.some((m) => m.body.rows.length === 0)).toBe(true);
    expect(TENANT_USAGE_DAY_LOADED_EXAMPLES.some((m) => m.body.rows.length === 0)).toBe(true);
  });

  it("show none of the meters' or the microgrid's ids, only the unit's", () => {
    const text = JSON.stringify([...TENANT_USAGE_MONTH_EXAMPLES, ...TENANT_USAGE_DAY_EXAMPLES]);
    expect(EXAMPLE_HIDDEN_IDS.length).toBe(4);
    for (const id of EXAMPLE_HIDDEN_IDS) expect(text).not.toContain(id);
    expect(text).not.toMatch(/SYNTHETIC-EDGE|meter1|openems/i);
  });
});

describe("loadTenantHome", () => {
  const dispose = vi.fn(async () => {});
  const getHome = vi.fn<TenantAppCapabilityContract["getHome"]>();
  const getUsageMonth = vi.fn<TenantAppCapabilityContract["getUsageMonth"]>();
  const MONTH = usageMonth({ kwh: 312.44, withoutData: 0 });
  const supabase = { caller: "tenant" } as unknown as SupabaseClient;
  const req: TenantRequest = {
    supabase,
    user: { id: "u" } as User,
    roles: [],
    organizationId: null,
    tenantId: UNIT,
    params: {},
    search: new URLSearchParams(),
    locale: "en-GB",
    now: new Date("2026-11-18T22:30:00Z"),
    fmt,
  };

  beforeEach(() => {
    dispose.mockClear();
    getHome.mockReset();
    getUsageMonth.mockReset();
    getUsageMonth.mockResolvedValue({ ok: true, data: MONTH });
    composeTenantApp.mockReset();
    composeTenantApp.mockResolvedValue({ ok: true, data: { scope: {}, tenantApp: { getHome, getUsageMonth }, dispose } });
  });

  it("composes for the request's unit on the caller's client and clock, reads the current month, and disposes after reading", async () => {
    getHome.mockResolvedValue({ ok: true, data: HOME });
    expect(await loadTenantHome(req)).toEqual({
      ok: true,
      model: buildTenantHomeModel(HOME, fmt, monthSoFar(MONTH, { fmt, locale: "en-GB" })),
    });
    // The current month, as /my/usage reads it with no parameter, so both share one cached read.
    expect(getUsageMonth).toHaveBeenCalledWith();
    const options = composeTenantApp.mock.calls[0][0] as { supabase: unknown; tenantId: string; now: () => number };
    expect(options.supabase).toBe(supabase);
    expect(options.tenantId).toBe(UNIT);
    expect(options.now()).toBe(req.now.getTime());
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("still loads the home, with no figure, when the month's meter links cannot be read", async () => {
    getHome.mockResolvedValue({ ok: true, data: HOME });
    getUsageMonth.mockResolvedValue({ ok: false, status: 503, code: "tenant_app_unavailable", message: "x" });
    expect(await loadTenantHome(req)).toEqual({ ok: true, model: buildTenantHomeModel(HOME, fmt, null) });
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("disposes when the read fails or throws, without reading the month", async () => {
    getHome.mockResolvedValue({ ok: false, status: 503, code: "tenant_app_unavailable", message: "x" });
    expect(await loadTenantHome(req)).toEqual(TENANT_HOME_REFUSALS.unavailable);
    expect(getUsageMonth).not.toHaveBeenCalled();
    getHome.mockRejectedValue(new Error("boom"));
    await expect(loadTenantHome(req)).rejects.toThrow("boom");
    expect(dispose).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, "tenant_app_unauthenticated", TENANT_HOME_REFUSALS.signedOut],
    [400, "tenant_app_invalid_tenant", TENANT_HOME_REFUSALS.notFound],
    [403, "tenant_app_forbidden", TENANT_HOME_REFUSALS.notFound],
    [409, "tenant_app_disabled", TENANT_HOME_REFUSALS.disabled],
    [500, "tenant_app_composition_failed", TENANT_HOME_REFUSALS.failed],
    [503, "tenant_app_gate_unavailable", TENANT_HOME_REFUSALS.unavailable],
  ])("answers a composer refusal %i (%s) with fixed copy, opening nothing", async (status, code, refusal) => {
    const failure: TenantAppResult<never> = { ok: false, status: status as 400, code, message: "the capability's own words" };
    composeTenantApp.mockResolvedValue(failure);
    expect(await loadTenantHome(req)).toEqual(refusal);
    expect(tenantHomeRefusal(failure)).toEqual(refusal);
    expect(getHome).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });
});
