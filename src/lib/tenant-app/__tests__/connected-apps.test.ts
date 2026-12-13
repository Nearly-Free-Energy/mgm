/**
 * The `tenant.connected-apps` view (#273): its model lists the person's own
 * apps, one row each, every row linking to /oauth/apps with no fragment and
 * no action; its examples pass the view's strict parse; and its loader
 * composes the tenant app first, reads fn_client_grants_list with the
 * caller's own client only after composeTenantApp has authorized the unit,
 * always disposes the composition, and answers a refusal or a failed read
 * with fixed copy.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createFmt } from "@/lib/gui/fmt";
import { strictParseModel } from "@/lib/gui/host/server/parse";
import type { TenantRequest, ViewDef } from "@/lib/gui/surface";
import type { UserRoleRecord } from "@/lib/types/domain";

const composeTenantApp = vi.fn();
vi.mock("../compose", () => ({ composeTenantApp: (...args: unknown[]) => composeTenantApp(...args) }));

import { TENANT_APP_SURFACE } from "../surface";
import {
  loadTenantConnectedApps,
  TENANT_CONNECTED_APPS_REFUSALS,
  tenantConnectedAppsRefusal,
} from "../surface/connected-apps";
import {
  TENANT_CONNECTED_APPS_EXAMPLES,
  TENANT_CONNECTED_APPS_LOADED_EXAMPLES,
} from "../surface/connected-apps-examples";
import { buildConnectedAppsModel } from "../surface/connected-apps-model";

const view = TENANT_APP_SURFACE.views?.find((v) => v.id === "tenant.connected-apps") as ViewDef;
const UNIT = "550e8400-e29b-41d4-a716-4466554400a1";
const CLIENT = "7c0f3a5e-1b2d-4e8f-9a6b-3c4d5e6f7a8b";
const fmt = createFmt({ locale: "en-GB" });

const ROW = { client_id: CLIENT, kind: "agent", label: "Claude bridge", granted_at: "2026-11-29T22:30:00+00:00", sessions: 1 };

const order: string[] = [];
const rpc = vi.fn();
const dispose = vi.fn(async () => {
  order.push("dispose");
});

function request(): TenantRequest {
  return {
    supabase: { rpc } as unknown as SupabaseClient,
    user: { id: "u" } as User,
    roles: [{ user_id: "u", role: "tenant", scope_type: "tenant", scope_id: UNIT } as UserRoleRecord],
    organizationId: null,
    tenantId: UNIT,
    params: {},
    search: new URLSearchParams(),
    locale: "en-GB",
    now: new Date("2026-11-30T09:00:00Z"),
    fmt,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  composeTenantApp.mockImplementation(async () => {
    order.push("compose");
    return { ok: true, data: { dispose } };
  });
  rpc.mockImplementation(async (name: string) => {
    order.push(name);
    return { data: [ROW], error: null };
  });
});

describe("the tenant.connected-apps model", () => {
  it("lists each app by its kind, label, UTC day and sessions, every row opening /oauth/apps with no action", () => {
    const model = buildConnectedAppsModel(
      [
        { clientId: CLIENT, kind: "operator", label: "MGM CLI", grantedAt: "2026-11-30T01:15:00+03:00", sessions: 2 },
        { clientId: "c-2", kind: null, label: null, grantedAt: "2026-10-02T14:05:00Z", sessions: 0 },
      ],
      fmt
    );
    expect(model.title).toBe("Connected apps");
    expect(model.actions).toEqual([]);
    expect(model.links).toBeUndefined();
    expect(model.body.columns.map((c) => c.key)).toEqual(["app", "label", "connected", "sessions"]);
    expect(model.body.rows).toEqual([
      {
        id: CLIENT,
        href: "/oauth/apps",
        cells: {
          app: fmt.text("Command line"),
          label: fmt.text("MGM CLI"),
          // 01:15 in Kampala is the evening before in UTC.
          connected: fmt.date("2026-11-29"),
          sessions: fmt.text("2 sessions signed in"),
        },
        actions: [],
      },
      {
        id: "c-2",
        href: "/oauth/apps",
        cells: {
          app: fmt.text("An app MGM no longer accepts"),
          label: fmt.empty(),
          connected: fmt.date("2026-10-02"),
          sessions: fmt.text("Not signed in now"),
        },
        actions: [],
      },
    ]);
    // No fragment: it is lost when a signed-out person signs in first.
    for (const row of model.body.rows) expect(row.href).not.toContain("#");
  });

  it("says nothing is connected, with no subtitle, when the list is empty", () => {
    const model = buildConnectedAppsModel([], fmt);
    expect(model.body.rows).toEqual([]);
    expect(model.body.empty.title).toBe("No apps are connected");
    expect(model).not.toHaveProperty("subtitle");
  });

  it("has examples, one with apps and one with none, that pass the view's strict parse as the loader returns them", () => {
    expect(TENANT_CONNECTED_APPS_LOADED_EXAMPLES.map((m) => m.body.rows.length)).toEqual([2, 0]);
    for (const model of TENANT_CONNECTED_APPS_LOADED_EXAMPLES) expect(strictParseModel(view, model)).toMatchObject({ ok: true });
    for (const model of TENANT_CONNECTED_APPS_EXAMPLES) {
      expect(model).toMatchObject({
        type: "view",
        view: "tenant.connected-apps",
        kind: "collection",
        org: null,
        trail: [],
        attached: [],
        actions: [],
        links: [],
      });
    }
  });

  it("is refused by the strict parse when a row links to an unreleased page", () => {
    const [loaded] = TENANT_CONNECTED_APPS_LOADED_EXAMPLES;
    const bad = { ...loaded, body: { ...loaded.body, rows: [{ ...loaded.body.rows[0], href: "/oauth/elsewhere" }] } };
    expect(strictParseModel(view, bad)).toMatchObject({ ok: false });
  });
});

describe("loadTenantConnectedApps", () => {
  it("composes the tenant app for the request's unit first, then reads the caller's own list with their client, and disposes", async () => {
    const out = await loadTenantConnectedApps(request());
    expect(composeTenantApp).toHaveBeenCalledWith(expect.objectContaining({ supabase: { rpc }, tenantId: UNIT }));
    expect(order).toEqual(["compose", "fn_client_grants_list", "dispose"]);
    expect(rpc).toHaveBeenCalledWith("fn_client_grants_list");
    expect(out).toMatchObject({ ok: true });
    if (!out.ok) return;
    expect(out.model.body.rows.map((r) => [r.id, r.cells.app.text, r.cells.label.text])).toEqual([
      [CLIENT, "Assistant", "Claude bridge"],
    ]);
    expect(strictParseModel(view, out.model)).toMatchObject({ ok: true });
  });

  it.each([
    [401, TENANT_CONNECTED_APPS_REFUSALS.signedOut],
    [403, TENANT_CONNECTED_APPS_REFUSALS.notFound],
    [404, TENANT_CONNECTED_APPS_REFUSALS.notFound],
    [409, TENANT_CONNECTED_APPS_REFUSALS.disabled],
    [500, TENANT_CONNECTED_APPS_REFUSALS.failed],
    [503, TENANT_CONNECTED_APPS_REFUSALS.unavailable],
  ])("answers a composer refusal %s with fixed copy and reads nothing", async (status, refusal) => {
    composeTenantApp.mockResolvedValue({ ok: false, status, error: "the capability's own words" });
    expect(await loadTenantConnectedApps(request())).toEqual(refusal);
    expect(tenantConnectedAppsRefusal({ status })).toEqual(refusal);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers a failed read with fixed copy, logs no database message, and still disposes", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValue({ data: null, error: { message: "relation secret_table does not exist" } });
    expect(await loadTenantConnectedApps(request())).toEqual(TENANT_CONNECTED_APPS_REFUSALS.failed);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret_table");
    error.mockRestore();
  });
});
