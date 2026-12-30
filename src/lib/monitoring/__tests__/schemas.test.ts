/**
 * The monitoring.set-rule body (MON 6, #473): its version and shape, which
 * the catalog serves as JSON Schema, and how a parsed body becomes the
 * capability's input. A change to the shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { batteryCharge } from "../detectors/battery-charge";
import { batteryVoltage } from "../detectors/battery-voltage";
import { gatewayOffline } from "../detectors/gateway-offline";
import { gridOutage } from "../detectors/grid-outage";
import { meterVoltage } from "../detectors/meter-voltage";
import { SET_RULE_BODY_VERSION, SetRuleBody, bodyFieldOf, bodyFieldsOf, ruleInputOf, type SetRuleInput } from "../schemas";

const shape = (schema: z.ZodType) => {
  const json = z.toJSONSchema(schema) as { properties?: Record<string, unknown>; required?: string[] };
  return { properties: Object.keys(json.properties ?? {}).sort(), required: [...(json.required ?? [])].sort() };
};

const GRID: SetRuleInput = { detector: "grid-outage", enabled: true, confirmations: 3, quiet_minutes: 30, floor_v: 50, restore_v: 100 };
const PACK: SetRuleInput = { detector: "battery-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 48.5, critical_v: 46, cutoff_v: 44 };
const METERS: SetRuleInput = { detector: "meter-voltage", enabled: true, confirmations: 3, quiet_minutes: 30, warn_v: 207, critical_v: 196, restore_v: 216 };
const CHARGE: SetRuleInput = {
  detector: "battery-charge",
  enabled: true,
  confirmations: 2,
  quiet_minutes: 30,
  warn_levels: [{ level_pct: 60 }, { level_pct: 40 }, { level_pct: 30 }],
  reserve_pct: 20,
  cutoff_pct: 10,
  margin_pct: 5,
};

describe("monitoring.set-rule's body", () => {
  it("pins its version's shape: flat fields, each detector's own optional, battery charge's warn levels as rows", () => {
    expect([SET_RULE_BODY_VERSION, shape(SetRuleBody)]).toEqual([
      3,
      {
        properties: [
          "confirmations",
          "critical_v",
          "cutoff_pct",
          "cutoff_v",
          "detector",
          "enabled",
          "floor_v",
          "margin_pct",
          "quiet_minutes",
          "reserve_pct",
          "restore_v",
          "warn_levels",
          "warn_v",
        ],
        required: ["confirmations", "detector", "enabled", "quiet_minutes"],
      },
    ]);
    const levels = (z.toJSONSchema(SetRuleBody) as { properties: Record<string, unknown> }).properties.warn_levels;
    expect(levels).toMatchObject({ type: "array", maxItems: 5, items: { type: "object", properties: { level_pct: { type: "integer", minimum: 1, maximum: 99 } }, required: ["level_pct"] } });
  });

  it("holds each field to the detectors' own ranges and refuses other keys and detectors", () => {
    expect(SetRuleBody.safeParse(GRID).success).toBe(true);
    expect(SetRuleBody.safeParse(CHARGE).success).toBe(true);
    expect(SetRuleBody.safeParse(PACK).success).toBe(true);
    expect(SetRuleBody.safeParse(METERS).success).toBe(true);
    for (const bad of [
      { ...GRID, confirmations: 1 },
      { ...GRID, confirmations: 11 },
      { ...GRID, confirmations: 2.5 },
      { ...GRID, quiet_minutes: 4 },
      { ...GRID, floor_v: 0 },
      { ...GRID, restore_v: 401 },
      { ...GRID, detector: "no-such-detector" },
      { ...PACK, warn_v: 0 },
      { ...METERS, restore_v: 401 },
      { ...METERS, critical_v: 0.5 },
      { ...PACK, critical_v: 1001 },
      { ...PACK, cutoff_v: 0 },
      { ...PACK, warn_v: "48" },
      { ...GRID, enabled: "yes" },
      { ...CHARGE, reserve_pct: 20.5 },
      { ...CHARGE, cutoff_pct: 99 },
      { ...CHARGE, margin_pct: 21 },
      { ...CHARGE, warn_levels: [60, 40] },
      { ...CHARGE, warn_levels: [{ level_pct: 100 }] },
      { ...CHARGE, warn_levels: [{ level_pct: 60, extra: 1 }] },
      { ...CHARGE, warn_levels: [90, 80, 70, 60, 50, 40].map((level_pct) => ({ level_pct })) },
      { ...GRID, params: {} },
    ]) {
      expect(SetRuleBody.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("gives the capability the detector's own names, and its defaults pass the detector's check", () => {
    const grid = ruleInputOf(GRID);
    expect(grid).toEqual({ ok: true, input: { detector: "grid-outage", enabled: true, params: { confirmations: 3, quietMinutes: 30, floorV: 50, restoreV: 100 } } });
    if (grid.ok) expect(gridOutage.checkParams(grid.input.params).ok).toBe(true);
    const gateway = ruleInputOf({ detector: "gateway-offline", enabled: false, confirmations: 3, quiet_minutes: 30 });
    expect(gateway).toEqual({ ok: true, input: { detector: "gateway-offline", enabled: false, params: { confirmations: 3, quietMinutes: 30 } } });
    if (gateway.ok) expect(gatewayOffline.checkParams(gateway.input.params).ok).toBe(true);
    const charge = ruleInputOf(CHARGE);
    expect(charge).toEqual({
      ok: true,
      input: {
        detector: "battery-charge",
        enabled: true,
        params: { confirmations: 2, quietMinutes: 30, levelsPct: [60, 40, 30], reservePct: 20, cutoffPct: 10, marginPct: 5 },
      },
    });
    if (charge.ok) expect(batteryCharge.checkParams(charge.input.params).ok).toBe(true);
    const pack = ruleInputOf(PACK);
    expect(pack).toEqual({
      ok: true,
      input: { detector: "battery-voltage", enabled: true, params: { confirmations: 3, quietMinutes: 30, warnV: 48.5, criticalV: 46, cutoffV: 44 } },
    });
    if (pack.ok) {
      expect(batteryVoltage.checkParams(pack.input.params).ok).toBe(true);
      expect({ detector: "battery-voltage", enabled: true, ...bodyFieldsOf(pack.input.params) }).toEqual(PACK);
    }
    // Warn levels left out: the reserve alone.
    const { warn_levels: _levels, ...reserveOnly } = CHARGE;
    void _levels;
    const alone = ruleInputOf(reserveOnly);
    expect(alone.ok && alone.input.params.levelsPct).toEqual([]);
    // A stored rule's params give the form back the body it came from.
    if (charge.ok) expect({ detector: "battery-charge", enabled: true, ...bodyFieldsOf(charge.input.params) }).toEqual(CHARGE);
    // A form started at a detector's defaults sends back what they hold.
    for (const detector of [gatewayOffline, gridOutage]) {
      const body = { detector: detector.name as SetRuleInput["detector"], enabled: true, ...bodyFieldsOf(detector.defaults as Record<string, number>) } as SetRuleInput;
      expect(SetRuleBody.safeParse(body).success, detector.name).toBe(true);
      const input = ruleInputOf(body);
      expect(input.ok && input.input.params, detector.name).toEqual(detector.defaults);
    }
  });

  it("requires battery charge's levels but its warn levels, and refuses them for any other detector", () => {
    for (const field of ["reserve_pct", "cutoff_pct", "margin_pct"] as const) {
      expect(ruleInputOf({ ...CHARGE, [field]: undefined }), field).toMatchObject({ ok: false, problem: { field } });
    }
    expect(ruleInputOf({ ...CHARGE, floor_v: 50 })).toMatchObject({ ok: false, problem: { field: "floor_v" } });
    for (const field of ["reserve_pct", "cutoff_pct", "margin_pct"] as const) {
      expect(ruleInputOf({ ...GRID, [field]: 20 }), field).toMatchObject({ ok: false, problem: { field, message: "Only a battery charge rule takes charge levels." } });
    }
    expect(ruleInputOf({ ...GRID, warn_levels: [{ level_pct: 40 }] })).toMatchObject({
      ok: false,
      problem: { field: "warn_levels", message: "Only a battery charge rule takes warn levels." },
    });
    // An empty list is no field: the kit's form sends one for every detector.
    for (const body of [GRID, PACK, { ...GRID, detector: "gateway-offline" as const, floor_v: undefined, restore_v: undefined }]) {
      expect(ruleInputOf({ ...body, warn_levels: [] }), body.detector).toMatchObject({ ok: true });
    }
  });

  it("requires battery voltage's three levels, and refuses them for any other detector", () => {
    for (const field of ["warn_v", "critical_v", "cutoff_v"] as const) {
      expect(ruleInputOf({ ...PACK, [field]: undefined }), field).toMatchObject({ ok: false, problem: { field } });
      expect(ruleInputOf({ ...CHARGE, [field]: 40 }), field).toMatchObject({ ok: false, problem: { field } });
    }
    expect(ruleInputOf({ ...PACK, reserve_pct: 20 })).toMatchObject({ ok: false, problem: { field: "reserve_pct" } });
  });

  it("requires meter voltage's three levels in its own words, shares warn_v, critical_v and restore_v, and refuses the others' fields (#474)", () => {
    const meters = ruleInputOf(METERS);
    expect(meters).toEqual({
      ok: true,
      input: { detector: "meter-voltage", enabled: true, params: { confirmations: 3, quietMinutes: 30, warnV: 207, criticalV: 196, restoreV: 216 } },
    });
    if (meters.ok) {
      expect(meterVoltage.checkParams(meters.input.params).ok).toBe(true);
      expect({ detector: "meter-voltage", enabled: true, ...bodyFieldsOf(meters.input.params) }).toEqual(METERS);
    }
    expect(ruleInputOf({ ...METERS, warn_v: undefined })).toMatchObject({ ok: false, problem: { field: "warn_v", message: "A meter voltage rule needs the voltage it warns below." } });
    expect(ruleInputOf({ ...METERS, critical_v: undefined })).toMatchObject({ ok: false, problem: { field: "critical_v", message: "A meter voltage rule needs the voltage that is critical below." } });
    expect(ruleInputOf({ ...METERS, restore_v: undefined })).toMatchObject({ ok: false, problem: { field: "restore_v", message: "A meter voltage rule needs the voltage a meter is back at." } });
    for (const field of ["floor_v", "cutoff_v", "reserve_pct"] as const) {
      expect(ruleInputOf({ ...METERS, [field]: 20 }), field).toMatchObject({ ok: false, problem: { field } });
    }
    expect(ruleInputOf({ ...METERS, warn_levels: [{ level_pct: 40 }] })).toMatchObject({ ok: false, problem: { field: "warn_levels" } });
    // A grid outage's restore level stays its own, in its own words.
    expect(ruleInputOf({ ...GRID, restore_v: undefined })).toMatchObject({ ok: false, problem: { message: "A grid outage rule needs the voltage the grid is back at." } });
  });

  it("requires both voltages for a grid outage and refuses either for the gateway check", () => {
    expect(ruleInputOf({ ...GRID, floor_v: undefined })).toMatchObject({ ok: false, problem: { field: "floor_v" } });
    expect(ruleInputOf({ ...GRID, restore_v: undefined })).toMatchObject({ ok: false, problem: { field: "restore_v" } });
    expect(ruleInputOf({ detector: "gateway-offline", enabled: true, confirmations: 3, quiet_minutes: 30, restore_v: 100 })).toMatchObject({
      ok: false,
      problem: { field: "restore_v" },
    });
  });

  it("names a refused setting by the body's field", () => {
    expect(
      [
        "params.confirmations",
        "params.quietMinutes",
        "params.floorV",
        "params.restoreV",
        "params.levelsPct",
        "params.reservePct",
        "params.cutoffPct",
        "params.marginPct",
        "params.warnV",
        "params.criticalV",
        "params.cutoffV",
        "detector",
        "params",
      ].map(bodyFieldOf),
    ).toEqual([
      "confirmations",
      "quiet_minutes",
      "floor_v",
      "restore_v",
      "warn_levels",
      "reserve_pct",
      "cutoff_pct",
      "margin_pct",
      "warn_v",
      "critical_v",
      "cutoff_v",
      "detector",
      "params",
    ]);
  });
});
