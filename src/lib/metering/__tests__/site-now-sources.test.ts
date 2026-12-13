import { describe, expect, it } from "vitest";
import { pickSiteNowSources, pickSiteSources } from "../capability";
import type { ManagedDevice } from "../repository";

const device = (id: string, name: string, deviceType: string, edgeOpenemsId = "edge-a", componentId = id): ManagedDevice => ({
  id,
  name,
  deviceType,
  edgeId: `mgm-${edgeOpenemsId}`,
  edgeOpenemsId,
  componentId,
});

const DEVICES = [
  device("batteryInverter0", "b Battery inverter", "battery"),
  device("ess0", "a Battery", "battery"),
  device("meter0", "Grid", "grid_meter"),
  device("meter1", "House 1", "consumption_meter"),
  device("unreadable", "0 Grid without ids", "grid_meter", "", ""),
];

describe("pickSiteNowSources", () => {
  it("reads the battery and grid meter the daily operations view reads", () => {
    const now = pickSiteNowSources(DEVICES, []);
    const day = pickSiteSources(DEVICES);
    expect(now.battery).toEqual(day.battery);
    expect(now.gridMeter).toEqual(day.gridMeter);
    expect(now.battery?.componentId).toBe("ess0");
    expect(now.gridMeter?.componentId).toBe("meter0");
  });

  it("covers every gateway with a source id", () => {
    const now = pickSiteNowSources([], [
      { id: "mgm-a", openemsEdgeId: "edge-a" },
      { id: "mgm-b", openemsEdgeId: "" },
      { id: "mgm-c", openemsEdgeId: "edge-c" },
    ]);
    expect(now).toEqual({
      gateways: [
        { edgeId: "mgm-a", edgeOpenemsId: "edge-a" },
        { edgeId: "mgm-c", edgeOpenemsId: "edge-c" },
      ],
      battery: null,
      gridMeter: null,
    });
  });
});
