/**
 * The monitoring.set-rule body (MON 6, #473): its version and shape, which
 * the catalog serves as JSON Schema, and how a parsed body becomes the
 * capability's input. A change to the shape is a new version.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { gatewayOffline } from "../detectors/gateway-offline";
import { gridOutage } from "../detectors/grid-outage";
import { SET_RULE_BODY_VERSION, SetRuleBody, bodyFieldOf, bodyFieldsOf, ruleInputOf, type SetRuleInput } from "../schemas";

const shape = (schema: z.ZodType) => {
  const json = z.toJSONSchema(schema) as { properties?: Record<string, unknown>; required?: string[] };
  return { properties: Object.keys(json.properties ?? {}).sort(), required: [...(json.required ?? [])].sort() };
};

const GRID: SetRuleInput = { detector: "grid-outage", enabled: true, confirmations: 3, quiet_minutes: 30, floor_v: 50, restore_v: 100 };

describe("monitoring.set-rule's body", () => {
  it("pins its version's shape: flat fields, the grid outage's voltages optional", () => {
    expect([SET_RULE_BODY_VERSION, shape(SetRuleBody)]).toEqual([
      1,
      {
        properties: ["confirmations", "detector", "enabled", "floor_v", "quiet_minutes", "restore_v"],
        required: ["confirmations", "detector", "enabled", "quiet_minutes"],
      },
    ]);
  });

  it("holds each field to the detectors' own ranges and refuses other keys and detectors", () => {
    expect(SetRuleBody.safeParse(GRID).success).toBe(true);
    for (const bad of [
      { ...GRID, confirmations: 1 },
      { ...GRID, confirmations: 11 },
      { ...GRID, confirmations: 2.5 },
      { ...GRID, quiet_minutes: 4 },
      { ...GRID, floor_v: 0 },
      { ...GRID, restore_v: 401 },
      { ...GRID, detector: "battery-charge" },
      { ...GRID, enabled: "yes" },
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
    // A form started at a detector's defaults sends back what they hold.
    for (const detector of [gatewayOffline, gridOutage]) {
      const body = { detector: detector.name as SetRuleInput["detector"], enabled: true, ...bodyFieldsOf(detector.defaults as Record<string, number>) } as SetRuleInput;
      expect(SetRuleBody.safeParse(body).success, detector.name).toBe(true);
      const input = ruleInputOf(body);
      expect(input.ok && input.input.params, detector.name).toEqual(detector.defaults);
    }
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
    expect(["params.confirmations", "params.quietMinutes", "params.floorV", "params.restoreV", "detector", "params"].map(bodyFieldOf)).toEqual([
      "confirmations",
      "quiet_minutes",
      "floor_v",
      "restore_v",
      "detector",
      "params",
    ]);
  });
});
