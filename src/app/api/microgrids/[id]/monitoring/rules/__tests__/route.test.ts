/**
 * PUT /api/microgrids/[id]/monitoring/rules (MON 6, #473), with the session
 * and the composer replaced. The route's own work is what is tested: the id
 * and body checked first, the voltages held to the detector before anything
 * is read, a signed-in caller and the microgrid's organization read with the
 * caller's own client, composeMonitoring asked for that organization, its
 * refusals answered as { error, code, field? } in the body's own field
 * names, and the composition disposed after a write. One case runs the real
 * composeMonitoring, with only the caller's role rows replaced, to show a
 * person whose rows are all tenant rows is refused. The function itself is
 * monitoring_records.test.ts's, and the twice-sent cases send the real route
 * to a database; the view's database test sends it as a tenant-only person.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  compose: vi.fn(),
  realCompose: null as null | ((...args: unknown[]) => unknown),
  dispose: vi.fn(async () => {}),
  getUser: vi.fn(),
  maybeSingle: vi.fn(),
  rpc: vi.fn(),
  setRule: vi.fn(),
  hasBatterySource: vi.fn(),
  roles: [] as unknown[],
}));

vi.mock("@/lib/monitoring/compose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/monitoring/compose")>();
  mocks.realCompose = actual.composeMonitoring as (...args: unknown[]) => unknown;
  return { composeMonitoring: (...args: unknown[]) => mocks.compose(...args) };
});
// The caller's role rows, which the real composeMonitoring reads (authorizeOrganization).
vi.mock("@/lib/auth/access", () => ({
  getCurrentUserRoles: async () => mocks.roles,
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: mocks.getUser },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.maybeSingle }) }) }),
    rpc: mocks.rpc,
  }),
}));

import { PUT } from "../route";

const MG = "660e8400-e29b-41d4-a716-446655440001";
const ORG = "660e8400-e29b-41d4-a716-446655440099";
const TENANT = "660e8400-e29b-41d4-a716-446655440077";
const GRID = { detector: "grid-outage", enabled: true, confirmations: 3, quiet_minutes: 30, floor_v: 50, restore_v: 100 };
const GATEWAY = { detector: "gateway-offline", enabled: false, confirmations: 3, quiet_minutes: 30 };
const CHARGE = {
  detector: "battery-charge",
  enabled: true,
  confirmations: 2,
  quiet_minutes: 30,
  warn_levels: [{ level_pct: 60 }, { level_pct: 40 }],
  reserve_pct: 20,
  cutoff_pct: 10,
  margin_pct: 5,
};

const put = (body: unknown, id = MG) =>
  PUT(
    new NextRequest(`http://localhost/api/microgrids/${id}/monitoring/rules`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );

const stored = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  microgrid_id: MG,
  detector: "grid-outage",
  enabled: true,
  params: { floorV: 50, restoreV: 100, confirmations: 3, quietMinutes: 30 },
  created_at: "2026-12-09T10:00:00Z",
  updated_at: "2026-12-09T10:00:00Z",
  updated_by: "user-1",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.roles = [];
  mocks.getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  mocks.maybeSingle.mockResolvedValue({ data: { id: MG, communities: { org_id: ORG } }, error: null });
  mocks.compose.mockResolvedValue({ ok: true, data: { monitoring: { setRule: mocks.setRule, hasBatterySource: mocks.hasBatterySource }, dispose: mocks.dispose } });
  mocks.setRule.mockResolvedValue({ ok: true, data: stored() });
  mocks.hasBatterySource.mockResolvedValue({ ok: true, data: true });
});

describe("PUT /api/microgrids/[id]/monitoring/rules", () => {
  it("checks the id and the body's shape before reading anything", async () => {
    expect((await put(GRID, "nope")).status).toBe(400);
    expect(await (await put({ ...GRID, threshold: 1 })).json()).toMatchObject({ code: "invalid_body" });
    expect((await put({ ...GRID, confirmations: 1 })).status).toBe(400);
    expect((await put({ ...GRID, detector: "no-such-detector" })).status).toBe(400);
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("requires both voltages for a grid outage rule and refuses them for the gateway check, by field", async () => {
    const { restore_v: _r, ...noRestore } = GRID;
    void _r;
    const missing = await put(noRestore);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ code: "monitoring_params_invalid", field: "restore_v" });
    const extra = await put({ ...GATEWAY, floor_v: 50 });
    expect(await extra.json()).toMatchObject({ code: "monitoring_params_invalid", field: "floor_v" });
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("requires battery charge's levels and refuses them for another detector, by field, and sets its warn levels as a list", async () => {
    const { reserve_pct: _r, ...noReserve } = CHARGE;
    void _r;
    expect(await (await put(noReserve)).json()).toMatchObject({ code: "monitoring_params_invalid", field: "reserve_pct" });
    expect(await (await put({ ...GRID, warn_levels: [{ level_pct: 40 }] })).json()).toMatchObject({ code: "monitoring_params_invalid", field: "warn_levels" });
    expect(mocks.compose).not.toHaveBeenCalled();

    mocks.setRule.mockResolvedValueOnce({ ok: true, data: stored({ detector: "battery-charge" }) });
    const res = await put(CHARGE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ detector: "battery-charge", message: expect.stringContaining("low battery charge") });
    expect(mocks.hasBatterySource).toHaveBeenCalledWith(MG);
    expect(mocks.setRule).toHaveBeenCalledWith(MG, {
      detector: "battery-charge",
      enabled: true,
      params: { confirmations: 2, quietMinutes: 30, levelsPct: [60, 40], reservePct: 20, cutoffPct: 10, marginPct: 5 },
    });
    // A refusal of the list names the body's field.
    mocks.setRule.mockResolvedValueOnce({ ok: false, status: 400, code: "monitoring_params_invalid", message: "bad", field: "params.levelsPct" });
    expect(await (await put({ ...CHARGE, warn_levels: [{ level_pct: 40 }, { level_pct: 60 }] })).json()).toMatchObject({ field: "warn_levels" });
  });

  it("says at once, without refusing, when a battery rule is saved on a microgrid with no battery device the check can read (#456 note 2)", async () => {
    const PACK = { detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 48, critical_v: 46, cutoff_v: 44 };
    mocks.setRule.mockResolvedValue({ ok: true, data: stored({ detector: "battery-voltage" }) });
    mocks.hasBatterySource.mockResolvedValueOnce({ ok: true, data: false });
    const none = await put(PACK);
    expect(none.status).toBe(200);
    expect((await none.json()).message).toMatch(/no battery device MGM can read/);
    expect(mocks.setRule).toHaveBeenCalledWith(MG, { detector: "battery-voltage", enabled: true, params: { confirmations: 3, quietMinutes: 30, warnV: 48, criticalV: 46, cutoffV: 44 } });
    // With one: the rules page warns later if its readings are not usable.
    expect((await (await put(PACK)).json()).message).toMatch(/warns if the site gives no usable pack voltage/);
    // A read that fails says neither; the rule is saved all the same.
    mocks.hasBatterySource.mockResolvedValueOnce({ ok: false, status: 503, code: "monitoring_unavailable", message: "x" });
    expect((await (await put(PACK)).json()).message).not.toMatch(/no battery device/);
    // A rule saved off, or the grid outage, asks nothing.
    mocks.hasBatterySource.mockClear();
    mocks.setRule.mockResolvedValueOnce({ ok: true, data: stored({ detector: "battery-voltage", enabled: false }) });
    await put({ ...PACK, enabled: false });
    mocks.setRule.mockResolvedValueOnce({ ok: true, data: stored() });
    await put(GRID);
    expect(mocks.hasBatterySource).not.toHaveBeenCalled();
  });

  it("answers 401 without a session, and 404 or 503 for a microgrid it cannot see or read, before composing", async () => {
    mocks.getUser.mockResolvedValueOnce({ data: { user: null } });
    expect(await (await put(GRID)).json()).toMatchObject({ code: "monitoring_unauthenticated" });
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    expect((await put(GRID)).status).toBe(404);
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "down" } });
    expect((await put(GRID)).status).toBe(503);
    expect(mocks.compose).not.toHaveBeenCalled();
  });

  it("composes for the microgrid's organization, sets the rule in the detector's own names, and disposes", async () => {
    const res = await put(GRID);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ detector: "grid-outage", enabled: true, message: expect.stringContaining("grid outage") });
    expect(mocks.compose).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG }));
    expect(mocks.setRule).toHaveBeenCalledWith(MG, {
      detector: "grid-outage",
      enabled: true,
      params: { confirmations: 3, quietMinutes: 30, floorV: 50, restoreV: 100 },
    });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);

    mocks.setRule.mockResolvedValueOnce({ ok: true, data: stored({ detector: "gateway-offline", enabled: false }) });
    expect(await (await put(GATEWAY)).json()).toMatchObject({ enabled: false, message: expect.stringContaining("does not check") });
    expect(mocks.setRule).toHaveBeenLastCalledWith(MG, { detector: "gateway-offline", enabled: false, params: { confirmations: 3, quietMinutes: 30 } });
  });

  it("refuses a person whose rows are all tenant rows, and writes nothing", async () => {
    mocks.roles = [{ user_id: "user-1", role: "tenant", scope_type: "tenant", scope_id: TENANT }];
    // Row-level security shows a tenant no microgrid (no tenant policy on
    // microgrids), so the route answers 404 before it composes.
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const hidden = await put(GRID);
    expect(hidden.status).toBe(404);
    expect(mocks.compose).not.toHaveBeenCalled();

    // Were the microgrid shown, the real composeMonitoring refuses the
    // tenant-only person before any capability step runs.
    mocks.compose.mockImplementationOnce((...args: unknown[]) => mocks.realCompose!(...args));
    const refused = await put(GRID);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "monitoring_forbidden" });
    expect(mocks.compose).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG }));
    expect(mocks.setRule).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();

    // An org manager of the organization passes the same composer's role
    // check and reaches the plugin gate, here answering that Monitoring is off.
    mocks.roles = [{ user_id: "user-1", role: "org_manager", scope_type: "org", scope_id: ORG }];
    mocks.rpc.mockResolvedValueOnce({ data: false, error: null });
    mocks.compose.mockImplementationOnce((...args: unknown[]) => mocks.realCompose!(...args));
    const manager = await put(GRID);
    expect(manager.status).toBe(409);
    expect(await manager.json()).toMatchObject({ code: "monitoring_disabled" });
    expect(mocks.rpc).toHaveBeenCalledWith("mgm_plugin_enabled_for_org", expect.objectContaining({ _plugin_name: "monitoring" }));
  });

  it("answers the composer's and the capability's refusals in the body's field names", async () => {
    mocks.compose.mockResolvedValueOnce({ ok: false, status: 409, code: "monitoring_disabled", message: "off" });
    const off = await put(GRID);
    expect(off.status).toBe(409);
    expect(await off.json()).toEqual({ error: "off", code: "monitoring_disabled" });

    mocks.setRule.mockResolvedValueOnce({ ok: false, status: 400, code: "monitoring_params_invalid", message: "bad", field: "params.restoreV" });
    const order = await put({ ...GRID, restore_v: 40 });
    expect(order.status).toBe(400);
    expect(await order.json()).toEqual({ error: "bad", code: "monitoring_params_invalid", field: "restore_v" });
    expect(mocks.dispose).toHaveBeenCalledTimes(1);
  });
});
